// speech-gate — ONE server-side gate for every speech route (#67):
//   1. live say entries (WorldLog.afterWrite → broadcastEntries, zero live bytes when withheld, `after` cursor on next send)
//   2. live voice RTP fanout (Sfu.setSpeechGate)
//   3. live voice captions & typing (server/messages.ts caption, typing)
//   4. history / catch_up / readableSays / performed (WorldLog + authority/reads.js via sayAudible; readChat keeps full access)
//   5. mentions / chimes (only fire on delivered says)
//   6. script `on: ["say"]` triggers (same speechGain / prevGeos / flood law at script worldPose; booths blocked even inside unless sponsor holds readChat)
//   7. speech-state presence updates (event-driven + 250 ms zone debounce; honest notice on private & attenuated rooms)

import type { Client, World } from "./world.ts";
import { wireEntry } from "./world-log.ts";
import { opsOf } from "../shared/protocol/fold.js";
import { audioVolumesOf, audioVolumesNow, audioVolumesAt } from "../shared/zone.js";
import { TAPER_START } from "../shared/sound.js";
import { liveWorldPose } from "../shared/protocol/sim-layer.js";
import { heldQNow, qAxisAngle } from "../shared/rot.js";
import { UNSEEN_ZONE, roomWords, speechConfigOf, speechGain, audioVolumeNotice, readChatRolesOf, clampMaxHearingRadius, SPEECH_DEFAULTS } from "../shared/speech.js";

/** What a speech-state calls a booth its listener doesn't perceive. */

const ZONE_DEBOUNCE_MS = 250;
export const PRIVACY_LOST_GRACE_MS = 1000;
const MAX_AUDIENCE_MEMORY = 2048;

const round2 = (n: number) => Math.round(n * 100) / 100;
const pos3 = (p: unknown): [number, number, number] | null =>
  Array.isArray(p) && p.length >= 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2])
    ? [p[0], p[1], p[2]] : null;

/** ONE full resolved volume signature used by geoKey, volSigList, and zoneHold.sig so fields can never drift (MUST #1).
 *  Serializes EVERY resolved field `audioVolumesOf()` puts on `v` (skipping only `toLocal`), rounding float vectors to
 *  1 µm / 1e-8 so matrix-multiply float noise never triggers spurious edits while keeping 1 km room rotations exact. */
const volSigOne = (v: any) => JSON.stringify(v, (k, val) => {
  if ((k === "center" || k === "size") && Array.isArray(val)) return val.map((n) => Math.round(n * 1e6));
  if (k === "q" && Array.isArray(val)) return val.map((n) => Math.round(n * 1e8));
  return val;
});
const volSigList = (vols: any[]) => JSON.stringify(vols.map(volSigOne));

export class SpeechGate {
  private cacheSeq = -1;
  private cfg = { ...SPEECH_DEFAULTS };
  private volumes: any[] = [];
  private spawnPos: [number, number, number] = [0, 0, 0];
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  /** Earliest log seq at which this world had proximity speech or any audio-volume (null = never active, pure legacy). */
  private activeSince: number | null = null;
  private scannedHistory = false;
  /** listener client → (`${mode}:${speakerKey}` → wasInRange) for 1.10× distance exit hysteresis */
  private inRange = new WeakMap<Client, Map<string, boolean>>();
  /** listener client → debounced zone state (`sig` uses the exact same `volSigOne` as `geoKey`) */
  private zoneHold = new WeakMap<Client, { id: string | null; sig: string | null; pendingId: string | null; pendingAt: number }>();
  /** Previous geometry snapshots held for PRIVACY_LOST_GRACE_MS on any cfg/volume edit (never evicted: overflow sets
   *  per-client `clientFloodUntil`, `scriptFloodUntil`, or `worldFloodUntil` so innocent pairs elsewhere are never muted). */
  private prevGeos: { cfg: any; volumes: any[]; until: number }[] = [];
  private worldFloodUntil = 0;
  private clientFloodUntil = new Map<Client, number>();
  private scriptFloodUntil = new Map<string, number>();
  private floodNoticed = new WeakSet<Client>();
  private floodTimer: ReturnType<typeof setTimeout> | null = null;
  private geoKey = "";
  private readChatRoles: string[] | null = null;
  private readersKey = "";
  private pendingGeoChange = false;
  private pendingCfgChanged = false;
  private pendingChangedClients = new Set<Client>();
  private pendingReadersChanged = new Set<Client>();
  private geoSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private moveTimer: ReturnType<typeof setInterval> | null = null;
  private volsNowCache: { seq: number; ts: number; vols: any[] } | null = null;
  /** speaker client → last sent zone info so a world edit removing/neutralizing a room emits an honest reach line */
  private lastZoneInfo = new WeakMap<Client, { id: string; label: string; notice: string | null; enteredNotice: string | null }>();
  /** speaker client → `inOut === 0` volume ids from the last `speech-state` actually sent (N-flicker fail-private) */
  private lastSentPrivate = new WeakMap<Client, string[]>();
  /** speaker client → short grace hold after `privacyLost` so in-flight says sent before the notice landed stay withheld */
  private privacyGrace = new WeakMap<Client, { ids: string[]; until: number }>();
  /** speaker client → cached set of embodied listener ids currently in range (O(N) row+column pose updates) */
  private inRangeSets = new WeakMap<Client, Set<string>>();
  /** listener client → actorIds whose first log entry was withheld from this client so their display name is sent on next deliverable entry */
  private deferredNames = new WeakMap<Client, Map<string, string>>();
  /** say seq → set of actorIds who were eligible to hear it live */
  private audience = new Map<number, Set<string>>();

  constructor(private w: World) {}

  dispose() {
    if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null; }
    if (this.geoSyncTimer) { clearTimeout(this.geoSyncTimer); this.geoSyncTimer = null; }
    if (this.floodTimer) { clearTimeout(this.floodTimer); this.floodTimer = null; }
    if (this.moveTimer) { clearInterval(this.moveTimer); this.moveTimer = null; }
  }

  /** Drop expired and disconnected entries from flood maps and clear stale floodNoticed flags (NIT #1 + #2). */
  private pruneFloods(now = Date.now()) {
    if (this.worldFloodUntil && now >= this.worldFloodUntil) {
      this.worldFloodUntil = 0;
      for (const c of this.w.clients) {
        if ((this.clientFloodUntil.get(c) ?? 0) <= now) this.floodNoticed.delete(c);
      }
    }
    for (const [c, until] of this.clientFloodUntil) {
      if (now >= until || !this.w.clients.has(c)) {
        this.clientFloodUntil.delete(c);
        this.floodNoticed.delete(c);
      }
    }
    for (const [sk, until] of this.scriptFloodUntil) {
      if (now >= until) this.scriptFloodUntil.delete(sk);
    }
    for (const c of this.pendingChangedClients) {
      if (!this.w.clients.has(c)) this.pendingChangedClients.delete(c);
    }
    for (const c of this.pendingReadersChanged) {
      if (!this.w.clients.has(c)) this.pendingReadersChanged.delete(c);
    }
  }

  /** Arm a single timer at the earliest flood end so flooded clients automatically recover their live `inRange` list (MUST #2). */
  private scheduleFloodResync(now = Date.now()) {
    this.pruneFloods(now);
    let earliest = Infinity;
    if (this.worldFloodUntil > now) earliest = Math.min(earliest, this.worldFloodUntil);
    for (const until of this.clientFloodUntil.values()) {
      if (until > now) earliest = Math.min(earliest, until);
    }
    if (this.floodTimer) { clearTimeout(this.floodTimer); this.floodTimer = null; }
    if (!Number.isFinite(earliest)) return;
    const delay = Math.max(10, earliest - now + 15);
    this.floodTimer = setTimeout(() => {
      this.floodTimer = null;
      const t = Date.now();
      this.pruneFloods(t);
      this.syncStates(t, false);
      this.scheduleFloodResync(t);
    }, delay);
    if (typeof (this.floodTimer as any)?.unref === "function") (this.floodTimer as any).unref();
  }

  private scanActiveSince() {
    const entries: any[] | undefined = this.w.log?.live?.entries;
    if (!Array.isArray(entries)) return;
    for (let seq = 0; seq < entries.length; seq++) {
      const e = entries[seq];
      if (!e || typeof e !== "object") continue;
      if (e.kind === "genesis" && e.body?.speech?.proximity === true) { this.activeSince = 0; return; }
      if (e.kind !== "change") continue;
      let ops: any[] = [];
      try { ops = opsOf(e); } catch {}
      for (const o of ops) {
        if (!o || typeof o !== "object") continue;
        const { id, comp, value } = o;
        if (id === "@world" && comp === "speech" && value?.proximity === true) { this.activeSince = seq; return; }
        if (comp === "audio-volume" && value && typeof value === "object") { this.activeSince = seq; return; }
      }
    }
  }

  /** Live audio volumes at `now`: O(1) cached array when all volumes are static or for the same `now` tick. */
  private volsNow(now = Date.now()): any[] {
    if (!this.volumes.some((v) => v.moving)) return this.volumes;
    if (this.volsNowCache && this.volsNowCache.seq === this.cacheSeq && this.volsNowCache.ts === now) return this.volsNowCache.vols;
    const st = this.w.log?.live?.state?.();
    const vols = st ? audioVolumesNow(st, this.volumes, now) : this.volumes;
    this.volsNowCache = { seq: this.cacheSeq, ts: now, vols };
    return vols;
  }

  /** Keep a slow ZONE_DEBOUNCE_MS timer running while any audio volume moves so standing listeners learn when a room drifts off them. */
  private syncMoveTimer() {
    const hasMoving = this.volumes.some((v) => v.moving);
    if (hasMoving && !this.moveTimer) {
      this.moveTimer = setInterval(() => {
        if (!this.w.clients.size) return;
        this.syncStates(Date.now(), false);
      }, ZONE_DEBOUNCE_MS);
      if (typeof (this.moveTimer as any)?.unref === "function") (this.moveTimer as any).unref();
    } else if (!hasMoving && this.moveTimer) {
      clearInterval(this.moveTimer);
      this.moveTimer = null;
    }
  }

  /** Refresh cached speech config & audio-volumes from the folded world state. Returns true when cfg or volumes changed. */
  private refresh(): boolean {
    const live = this.w.log?.live;
    if (typeof live?.speechActiveSince === "function") {
      const idxSince = live.speechActiveSince();
      if (idxSince !== null && (this.activeSince === null || idxSince < this.activeSince)) this.activeSince = idxSince;
      this.scannedHistory = true;
    } else if (!this.scannedHistory && Array.isArray(live?.entries)) {
      this.scannedHistory = true;
      this.scanActiveSince();
    }
    const seq = this.w.log?.seq ?? -1;
    if (seq === this.cacheSeq) return false;
    const initial = this.cacheSeq === -1;
    this.cacheSeq = seq;
    const st = live?.state?.();
    if (!st) { this.cfg = { ...SPEECH_DEFAULTS }; this.volumes = []; this.spawnPos = [0, 0, 0]; this.geoKey = ""; this.readChatRoles = null; this.readersKey = ""; return false; }
    const nextCfg = speechConfigOf(st);
    const nextVolumes = audioVolumesOf(st);
    const nextReaders = readChatRolesOf(st);
    const nextReadersKey = JSON.stringify(nextReaders);
    if (!initial && nextReadersKey !== this.readersKey) {
      for (const c of this.w.clients) this.pendingReadersChanged.add(c);
    }
    this.readChatRoles = nextReaders;
    this.readersKey = nextReadersKey;
    const nextGeoKey = JSON.stringify([nextCfg, nextVolumes.map(volSigOne)]);
    const changed = !initial && nextGeoKey !== this.geoKey;
    const prevCfg = this.cfg;
    const prevVolumes = this.volumes;
    if (changed) {
      const now = Date.now();
      this.pruneFloods(now);
      this.pendingGeoChange = true;
      // Classify changed clients & script speakers directly from old vs new volumes at CURRENT world positions
      // and clear hysteresis synchronously at the edit (fixes COAL1, HC1, HC2, walked-in W2/W6, aux legs, parented scripts).
      const cfgChanged = JSON.stringify(prevCfg) !== JSON.stringify(nextCfg);
      const changedNow: Client[] = [];
      const changedScriptsNow: string[] = [];
      if (cfgChanged) {
        this.pendingCfgChanged = true;
        this.inRange = new WeakMap();
      } else {
        const changedSpeakers = new Set<string>();
        const changedClientSet = new Set<Client>();
        for (const c of this.w.clients) {
          if (c.spectator || (c.surface ?? "world") !== "world") continue;
          const p = this.posOf(c);
          const oldSig = p ? volSigList(audioVolumesAt(prevVolumes, p)) : "";
          const newSig = p ? volSigList(audioVolumesAt(nextVolumes, p)) : "";
          if (oldSig !== newSig) {
            changedNow.push(c);
            changedClientSet.add(c);
            this.pendingChangedClients.add(c);
            this.inRange.delete(c);
            changedSpeakers.add(c.actorId ?? c.id);
          }
        }
        // Also classify script entities using their resolved LIVE world position (holds -> engine -> log).
        const ents = st?.entities ?? {};
        const liveOf = this.liveThingResolver();
        for (const [eid, ent] of Object.entries(ents) as [string, any][]) {
          const comps = ent?.c;
          if (!comps) continue;
          const hasScript = Object.keys(comps).some((k) => k.startsWith("script:"));
          if (!hasScript) continue;
          const p = this.thingPosOf(st, eid, liveOf);
          if (!p) continue;
          if (volSigList(audioVolumesAt(prevVolumes, p)) !== volSigList(audioVolumesAt(nextVolumes, p))) {
            const sk = `script:${eid}`;
            changedSpeakers.add(sk);
            changedScriptsNow.push(sk);
          }
        }
        if (changedSpeakers.size || changedClientSet.size) {
          for (const c of this.w.clients) {
            if ((c.surface ?? "world") !== "world") {
              const pri = this.primaryFor(c.id, c.actorId);
              if (pri && changedClientSet.has(pri)) { this.inRange.delete(c); continue; }
            }
            const m = this.inRange.get(c);
            if (!m) continue;
            for (const sk of changedSpeakers) { m.delete(`text:${sk}`); m.delete(`voice:${sk}`); }
          }
        }
      }
      // Keep prevGeos[0..15] intact (NEVER evict an owed snapshot!). On overflow, fail closed ONLY for clients whose
      // geometry changed on the unrecorded edit OR whose zone hold is unsettled (flicker race, SHOULD #1), plus affected scripts.
      this.prevGeos = this.prevGeos.filter((g) => now < g.until);
      let floodSet = false;
      if (this.prevGeos.length >= 16) {
        if (cfgChanged) {
          this.worldFloodUntil = now + PRIVACY_LOST_GRACE_MS;
          floodSet = true;
        } else {
          for (const c of changedNow) {
            this.clientFloodUntil.set(c, now + PRIVACY_LOST_GRACE_MS);
            floodSet = true;
          }
          for (const sk of changedScriptsNow) this.scriptFloodUntil.set(sk, now + PRIVACY_LOST_GRACE_MS);
          // Narrowed unsettled-hold rule (R9): on overflow, flood an unsettled client ONLY if their held, pending,
          // or current raw volume actually changed on this edit (never mutes an unrelated walker 500 m away).
          const prevById = new Map(prevVolumes.map((v) => [v.id, volSigOne(v)]));
          const nextById = new Map(nextVolumes.map((v) => [v.id, volSigOne(v)]));
          const changedVolIds = new Set<string>();
          for (const [id, sig] of prevById) if (nextById.get(id) !== sig) changedVolIds.add(id);
          for (const [id, sig] of nextById) if (prevById.get(id) !== sig) changedVolIds.add(id);
          if (changedVolIds.size) {
            for (const c of this.w.clients) {
              if (c.spectator || (c.surface ?? "world") !== "world") continue;
              const hold = this.zoneHold.get(c);
              if (!hold) continue;
              const p = this.posOf(c);
              const rawVols = p ? audioVolumesAt(nextVolumes, p) : [];
              const rawId = (rawVols.find((v) => v.inOut === 0) ?? rawVols[0])?.id ?? null;
              const unsettled = hold.pendingId !== hold.id || hold.id !== rawId;
              const touchesMe = (hold.id != null && changedVolIds.has(hold.id))
                || (hold.pendingId != null && changedVolIds.has(hold.pendingId))
                || (rawId != null && changedVolIds.has(rawId));
              if (unsettled && touchesMe) {
                this.clientFloodUntil.set(c, now + PRIVACY_LOST_GRACE_MS);
                this.pendingChangedClients.add(c);
                floodSet = true;
              }
            }
          }
        }
      } else {
        this.prevGeos.push({ cfg: prevCfg, volumes: prevVolumes, until: now + PRIVACY_LOST_GRACE_MS });
        if (cfgChanged && now < this.worldFloodUntil) { this.worldFloodUntil = now + PRIVACY_LOST_GRACE_MS; floodSet = true; }
        for (const c of changedNow) {
          if ((this.clientFloodUntil.get(c) ?? 0) > now) { this.clientFloodUntil.set(c, now + PRIVACY_LOST_GRACE_MS); floodSet = true; }
        }
        for (const sk of changedScriptsNow) {
          if ((this.scriptFloodUntil.get(sk) ?? 0) > now) this.scriptFloodUntil.set(sk, now + PRIVACY_LOST_GRACE_MS);
        }
      }
      if (floodSet) this.scheduleFloodResync(now);
    }
    this.cfg = nextCfg;
    this.volumes = nextVolumes;
    this.volsNowCache = null;
    this.geoKey = nextGeoKey;
    this.syncMoveTimer();
    const sp = st.entities?.["@world"]?.c?.spawn?.pos;
    this.spawnPos = pos3(sp) ?? [0, 0, 0];
    if ((this.cfg.proximity || this.volumes.length > 0) && this.activeSince === null) {
      // If already active on initial boot without finding the turning-on op (e.g. mock without index), fail closed from 0.
      this.activeSince = initial ? 0 : Math.max(0, seq);
    }
    return changed;
  }

  /** Whether proximity speech, any audio-volume, OR any live grace snapshot / flood hold is active (MUST #2). */
  isActive(): boolean {
    this.refresh();
    if (this.cfg.proximity || this.volumes.length > 0) return true;
    const now = Date.now();
    this.pruneFloods(now);
    if (now < this.worldFloodUntil) return true;
    for (const g of this.prevGeos) if (now < g.until) return true;
    if (this.clientFloodUntil.size > 0 || this.scriptFloodUntil.size > 0) return true;
    return false;
  }

  private isClientFlooded(c: Client | null, now = Date.now()): boolean {
    if (now < this.worldFloodUntil) return true;
    if (this.worldFloodUntil && now >= this.worldFloodUntil) this.pruneFloods(now);
    if (!c) return false;
    const until = this.clientFloodUntil.get(c) ?? 0;
    if (now < until) return true;
    if (until) { this.clientFloodUntil.delete(c); this.floodNoticed.delete(c); }
    return false;
  }

  private isScriptFlooded(speakerKey: string, now = Date.now()): boolean {
    if (!speakerKey.startsWith("script:")) return false;
    const until = this.scriptFloodUntil.get(speakerKey) ?? 0;
    if (now < until) return true;
    if (until) this.scriptFloodUntil.delete(speakerKey);
    return false;
  }

  /** Authoritative world position of an embodied client's body.
   *  PA (#67): spectators return null (never spawn); aux legs inherit ONLY their primary embodied body's position (or null). */
  posOf(c: Client): [number, number, number] | null {
    if ((c.surface ?? "world") !== "world") {
      const primary = this.primaryFor(c.id, c.actorId);
      return primary ? this.posOf(primary) : null;
    }
    if (c.spectator) return null;
    return pos3(c.lastPose?.p) ?? this.spawnPos;
  }

  private primaryFor(id?: string, actorId?: string): Client | null {
    for (const o of this.w.clients) {
      if (o.spectator || (o.surface ?? "world") !== "world") continue;
      if ((actorId && o.actorId === actorId) || (id && o.id === id)) return o;
    }
    return null;
  }

  private speakerClientOf(actor: string | null): Client | null {
    if (!actor) return null;
    for (const o of this.w.clients) {
      if (!o.spectator && (o.surface ?? "world") === "world" && o.actorId === actor) return o;
    }
    return null;
  }

  /** Build one per-call `liveOf(k)` resolver (holds with holder-turn `heldQNow` -> physics engine -> log)
   *  for `liveWorldPose()`. Reads `simPeek()` only so the speech gate never advances physics from a read path
   *  (the server's FRAME_MS physics loop keeps `simPeek()` current). */
  private liveThingResolver() {
    const live = this.w.log?.live as any;
    const holds = live?.presence?.holds ?? null;
    const simFrame = live?.simPeek?.() ?? null;
    let facingByActor: Map<string, number> | null | undefined;
    const facingOf = (actor: string): number | null => {
      if (facingByActor === undefined) {
        const list = live?.present?.();
        facingByActor = Array.isArray(list) ? new Map() : null;
        if (facingByActor) for (const p of list) if (p && typeof p.id === "string" && Number.isFinite(p.yaw)) facingByActor.set(p.id, p.yaw);
      }
      return facingByActor?.get(actor) ?? null;
    };
    return (k: string) => {
      const h = holds?.[k];
      if (h?.pose && Array.isArray(h.pose.pos)) {
        return { pos: h.pose.pos, q: heldQNow(h, facingOf(h.by)), scale: h.pose.scale };
      }
      const eb = simFrame?.launched?.[k] ? simFrame.sim?.bodies?.[k] : null;
      if (eb && Array.isArray(eb.p)) {
        const q = Array.isArray(eb.q) ? eb.q : typeof eb.yaw === "number" ? qAxisAngle([0, 1, 0], eb.yaw) : undefined;
        return { pos: eb.p, q };
      }
      return null;
    };
  }

  /** Live world position of a thing (holds -> physics engine -> logged transform), shared by
   *  refresh() flood classification, speakerPosOf(), and scriptHearsSay() (#505). */
  private thingPosOf(st: any, id: string, liveOf = this.liveThingResolver()): [number, number, number] | null {
    if (!st || !id) return null;
    return pos3(liveWorldPose(st, id, liveOf)?.pos);
  }

  /** Authoritative speaker position for a log actor (embodied client, or script:<entityId>). */
  speakerPosOf(actor: string, st?: any): [number, number, number] | null {
    const c = this.speakerClientOf(actor);
    if (c) return this.posOf(c);
    if (actor.startsWith("script:")) {
      const s = st ?? this.w.log?.live?.state?.();
      return s ? this.thingPosOf(s, actor.slice(7)) : null;
    }
    return null;
  }

  /** Fail-narrow check across every unexpired `prevGeos` snapshot (pruning expired entries in place). */
  private allowedByPrevGeos(
    speakerPos: [number, number, number] | null,
    listenerPos: [number, number, number] | null,
    opts: { mode: "text" | "voice"; wasInRange?: boolean; maxHearingRadius?: number | null; bodilessListener?: boolean },
    now: number,
  ): boolean {
    if (!this.prevGeos.length) return true;
    let liveCount = 0;
    let ok = true;
    for (let i = 0; i < this.prevGeos.length; i++) {
      const g = this.prevGeos[i];
      if (now >= g.until) continue;
      this.prevGeos[liveCount++] = g;
      if (!speechGain(g.cfg, g.volumes, speakerPos, listenerPos, opts).audible) ok = false;
    }
    this.prevGeos.length = liveCount;
    return ok;
  }

  private wasIn(listener: Client, mode: "text" | "voice", speakerKey: string): boolean {
    return this.inRange.get(listener)?.get(`${mode}:${speakerKey}`) === true;
  }

  private setIn(listener: Client, mode: "text" | "voice", speakerKey: string, val: boolean) {
    let row = this.inRange.get(listener);
    if (!row) { row = new Map(); this.inRange.set(listener, row); }
    const k = `${mode}:${speakerKey}`;
    if (val) row.set(k, true); else row.delete(k);
  }

  /** Active fail-private volume IDs for `c` (either last-sent private state or unexpired `privacyLost` grace hold). */
  private heldPrivateIds(c: Client | null, now = Date.now()): string[] | null {
    if (!c) return null;
    const sent = this.lastSentPrivate.get(c);
    if (sent?.length) return sent;
    const g = this.privacyGrace.get(c);
    if (g) {
      if (now < g.until) return g.ids;
      this.privacyGrace.delete(c);
    }
    return null;
  }

  /** Evaluate whether `listener` hears a speaker at `speakerPos` (same-actor always hears self).
   *  `ignorePrevGeos`: used ONLY when computing the display `inRange` list in `syncClient` so rapid edits stay O(N² × 1) instead of O(N² × 17). */
  evalSpeech(
    speakerActor: string | null,
    speakerKey: string,
    speakerPos: [number, number, number] | null,
    listener: Client,
    mode: "text" | "voice" = "text",
    updateHysteresis = true,
    ignorePrevGeos = false,
  ) {
    this.refresh();
    const vols = this.volsNow();
    if (speakerActor && listener.actorId && speakerActor === listener.actorId) {
      const sp = speakerPos ?? this.posOf(listener);
      const z = sp ? (audioVolumesAt(vols, sp)[0] ?? null) : null;
      return { audible: true, gain: 1, distance: 0, speakerZone: z, listenerZone: z, effectiveRadius: Infinity };
    }
    const isAux = (listener.surface ?? "world") !== "world";
    const primary = isAux ? this.primaryFor(listener.id, listener.actorId) : null;
    const bodiless = isAux ? !primary : Boolean(listener.spectator);
    // PA (#67): a readChat spectator / unbound aux leg (e.g. owner observer, chatbridge with readChat) hears all text.
    if (bodiless && mode === "text" && this.w.isAdmin(listener)) {
      const spkVol = speakerPos ? (audioVolumesAt(vols, speakerPos)[0] ?? null) : null;
      return { audible: true, gain: 1, distance: null, speakerZone: spkVol, listenerZone: null, effectiveRadius: Infinity };
    }
    const listenerPos = isAux ? (primary ? this.posOf(primary) : null) : this.posOf(listener);
    const was = this.wasIn(listener, mode, speakerKey);
    const v = speechGain(this.cfg, vols, speakerPos, listenerPos, {
      mode,
      wasInRange: was,
      maxHearingRadius: (isAux ? primary?.maxHearingRadius : listener.maxHearingRadius) ?? null,
      bodilessListener: bodiless,
    });
    // N-flicker + privacyLost grace (#67): fail private while the speaker's last-sent speech-state still reports private
    // OR during the 1 s grace window after `privacyLost` so in-flight says sent before the notice landed stay withheld.
    if (v.audible && speakerActor) {
      const heldPriv = this.heldPrivateIds(this.speakerClientOf(speakerActor));
      if (heldPriv?.length) {
        for (const vid of heldPriv) {
          const vol = vols.find((x) => x.id === vid);
          if (!vol || !listenerPos || !audioVolumesAt([vol], listenerPos).length) {
            v.audible = false;
            v.gain = 0;
            break;
          }
        }
      }
    }
    // Reach-widening grace hold (#67 MUST #1 + CAP3): during the 1 s window after ANY cfg or audio-volume change, fail
    // narrow (require audibility under BOTH old and new geometry); on per-client, script, or world overflow fail closed.
    if (v.audible && !ignorePrevGeos) {
      const now = Date.now();
      const spkClient = speakerActor ? this.speakerClientOf(speakerActor) : null;
      const lisTarget = isAux ? primary : listener;
      if (this.isClientFlooded(spkClient, now) || this.isClientFlooded(lisTarget, now) || this.isScriptFlooded(speakerKey, now)) {
        v.audible = false;
        v.gain = 0;
      } else if (!this.allowedByPrevGeos(speakerPos, listenerPos, {
        mode,
        wasInRange: was,
        maxHearingRadius: (isAux ? primary?.maxHearingRadius : listener.maxHearingRadius) ?? null,
        bodilessListener: bodiless,
      }, now)) {
        v.audible = false;
        v.gain = 0;
      }
    }
    if (updateHysteresis) this.setIn(listener, mode, speakerKey, v.audible);
    return v;
  }

  /** Voice SFU gate callback: who the listener asked not to hear (their voice leg follows their body's), authoritative pose + audio-volume + max hearing radius (replaces hard-coded 20 m + client sfu-pos). */
  canHearVoice(listenerId: string, speakerId: string): boolean { return this.voiceRankOf(listenerId, speakerId)?.audible ?? false; }

  /** Authoritative voice audibility + ranking for SFU speaker-cap selection (gain, then effectiveRadius, then distance).
   *  Null for somebody the listener asked not to hear: no voice, and none of the listener's places taken. */
  voiceRankOf(listenerId: string, speakerId: string, updateHysteresis = true) {
    const listener = this.primaryFor(listenerId);
    const speaker = this.primaryFor(speakerId);
    if (!listener || !speaker || (speaker.actorId && listener.unheard?.has(speaker.actorId))) return null;
    const v = this.evalSpeech(speaker.actorId ?? null, speaker.actorId ?? speaker.id, this.posOf(speaker), listener, "voice", updateHysteresis);
    const d = typeof v.distance === "number" && Number.isFinite(v.distance) ? v.distance : null;
    return {
      audible: v.audible,
      gain: Number.isFinite(v.gain) ? v.gain : 0,
      effectiveRadius: typeof v.effectiveRadius === "number" ? v.effectiveRadius : 0,
      distSq: d !== null ? d * d : null,
    };
  }

  /** A caption or a typing cue (`server/messages.ts`), to those who'd hear it said. */
  broadcastSpeech(sender: Client, msg: Record<string, unknown>) {
    const pos = this.posOf(sender), actor = sender.actorId ?? null;
    this.w.broadcast(msg, sender, this.isActive() ? { to: (c) => this.evalSpeech(actor, actor ?? sender.id, pos, c, "text", msg.type === "caption").audible } : {});
  }

  private deferName(c: Client, id: string, name: string) {
    let m = this.deferredNames.get(c);
    if (!m) { m = new Map(); this.deferredNames.set(c, m); }
    m.set(id, name);
  }

  private takeName(c: Client, id: unknown, allNames: Record<string, string> | null): string | undefined {
    if (typeof id !== "string" || !id) return undefined;
    const def = this.deferredNames.get(c);
    if (allNames && id in allNames) { def?.delete(id); return allNames[id]; }
    if (def?.has(id)) { const n = def.get(id)!; def.delete(id); return n; }
    return undefined;
  }

  /** Collect display names referenced by a single non-say entry (actor + any @world roles:<id> ops). */
  private addEntryNames(c: Client, e: any, allNames: Record<string, string> | null, into: Record<string, string> | null): Record<string, string> | null {
    const add = (id: unknown) => {
      const n = this.takeName(c, id, allNames);
      if (n) (into ??= {})[String(id)] = n;
    };
    add(e?.actor);
    if (e?.kind === "change") {
      let ops: any[] = [];
      try { ops = opsOf(e); } catch {}
      for (const o of ops) if (o?.id === "@world" && String(o.comp ?? "").startsWith("roles:")) add(String(o.comp).slice(6));
    }
    return into;
  }

  /** Per-client log broadcast (`WorldLog.afterWrite`):
   *  - Legacy worlds without @world.speech or audio-volumes broadcast identically to main (zero audience tracking).
   *  - Active worlds send 0 live bytes on withheld says and attach `after: c.sentSeq` on next deliverable batch.
   *  - Audible says carry per-listener `speech: {[seq]: {loudness, distance}}`. */
  broadcastEntries(from: number, entries: any[], allNames: Record<string, string> | null, sightOf?: (c: Client, wired: any[]) => (any | null)[]) {
    const active = this.isActive();
    const wired = entries.map(wireEntry);
    // what each connection may perceive (server/sight.ts): the same array for one who inspects; else a filtered copy,
    // where null is an entry this connection isn't sent (a fresh cut of the world is on its way to it)
    const mineOf = (c: Client) => (sightOf ? sightOf(c, wired) : wired);

    if (!active) {
      // If the world was ever active (N-evict), record live audience for any new global says so post-booth global says
      // stay readable while evicted booth says at >= activeSince still fail closed.
      if (this.activeSince !== null) {
        for (let i = 0; i < entries.length; i++) {
          const e = entries[i];
          if (e?.kind !== "say") continue;
          const set = new Set<string>();
          if (e.actor) set.add(String(e.actor));
          for (const c of this.w.clients) if (c.actorId) set.add(c.actorId);
          this.recordAudience(from + i, set);
        }
      }
      const basePayload = { type: "log", world: this.w.name, from, entries: wired, ...(allNames ? { names: allNames } : {}) };
      const raw = JSON.stringify(basePayload);
      for (const c of this.w.clients) {
        const mine = mineOf(c);
        if (mine !== wired) { this.sendRuns(c, from, entries, mine, allNames); continue; }
        const needsAfter = c.sentSeq !== undefined && c.sentSeq < from - 1;
        if (needsAfter || this.deferredNames.get(c)?.size) {
          let sendNames: Record<string, string> | null = allNames && Object.keys(allNames).length ? { ...allNames } : null;
          for (const e of entries) sendNames = this.addEntryNames(c, e, allNames, sendNames);
          const payload = {
            type: "log", world: this.w.name, from,
            ...(needsAfter ? { after: c.sentSeq } : {}),
            entries: wired,
            ...(sendNames ? { names: sendNames } : {}),
          };
          try { c.ws.send(JSON.stringify(payload)); } catch {}
        } else {
          try { c.ws.send(raw); } catch {}
        }
        c.sentSeq = from + entries.length - 1;
      }
      return;
    }

    const hasSay = entries.some((e) => e?.kind === "say");
    // Record per-say audience before sending so concurrent/subsequent history reads see it immediately.
    const sayAudienceByIdx = new Map<number, Set<string>>();
    const sayPosByIdx = new Map<number, [number, number, number] | null>();
    if (hasSay) {
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (e?.kind !== "say") continue;
        const actor = String(e.actor ?? "");
        sayPosByIdx.set(i, this.speakerPosOf(actor));
        const set = new Set<string>();
        if (actor) set.add(actor);
        sayAudienceByIdx.set(i, set);
        this.recordAudience(from + i, set);
      }
    }

    for (const c of this.w.clients) {
      const mine = mineOf(c);
      if (!hasSay && mine !== wired) { this.sendRuns(c, from, entries, mine, allNames); continue; }
      if (!hasSay) {
        let sendNames: Record<string, string> | null = allNames && Object.keys(allNames).length ? { ...allNames } : null;
        if (this.deferredNames.get(c)?.size) {
          for (const e of entries) sendNames = this.addEntryNames(c, e, allNames, sendNames);
        }
        const after = c.sentSeq !== undefined && c.sentSeq < from - 1 ? c.sentSeq : undefined;
        const payload: Record<string, unknown> = {
          type: "log", world: this.w.name, from,
          ...(after !== undefined ? { after } : {}),
          entries: wired,
          ...(sendNames ? { names: sendNames } : {}),
        };
        try { c.ws.send(JSON.stringify(payload)); } catch {}
        c.sentSeq = from + entries.length - 1;
        continue;
      }

      // Split into contiguous runs of deliverable entries for this client; skip withheld says completely.
      let runStart = -1;
      let runEntries: any[] = [];
      let runSpeech: Record<string, { loudness: number; distance: number | null }> | null = null;
      let runNames: Record<string, string> | null = null;

      const addName = (id: unknown) => {
        const n = this.takeName(c, id, allNames);
        if (n) (runNames ??= {})[String(id)] = n;
      };

      const flush = () => {
        if (!runEntries.length) return;
        const after = c.sentSeq !== undefined && c.sentSeq < runStart - 1 ? c.sentSeq : undefined;
        const payload: Record<string, unknown> = {
          type: "log", world: this.w.name, from: runStart,
          ...(after !== undefined ? { after } : {}),
          entries: runEntries,
          ...(runNames ? { names: runNames } : {}),
          ...(runSpeech ? { speech: runSpeech } : {}),
        };
        try { c.ws.send(JSON.stringify(payload)); } catch {}
        c.sentSeq = runStart + runEntries.length - 1;
        runStart = -1; runEntries = []; runSpeech = null; runNames = null;
      };

      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        const seq = from + i;
        if (mine[i] === null) { flush(); continue; }
        if (e?.kind === "say") {
          const actor = String(e.actor ?? "");
          const v = this.evalSpeech(actor || null, actor || `seq:${seq}`, sayPosByIdx.get(i) ?? null, c, "text", true);
          if (!v.audible) {
            if (actor && allNames && actor in allNames && allNames[actor]) this.deferName(c, actor, allNames[actor]);
            flush();
            continue;
          }
          if (c.actorId) sayAudienceByIdx.get(i)?.add(c.actorId);
          if (runStart < 0) runStart = seq;
          runEntries.push(mine[i]);   // as this connection may be told it (a hidden thing's script speaks as the world)
          addName(actor);
          if (typeof e.body?.to === "string") addName(e.body.to);
          if (!(actor && c.actorId && actor === c.actorId)) {
            (runSpeech ??= {})[String(seq)] = {
              loudness: round2(v.gain),
              distance: v.distance !== null ? round2(v.distance) : null,
            };
          }
        } else {
          if (runStart < 0) runStart = seq;
          runEntries.push(mine[i]);
          runNames = this.addEntryNames(c, e, allNames, runNames);
        }
      }
      flush();
    }
  }

  /** One connection's entries in contiguous runs, skipping those it isn't sent (null), each run carrying `after` when
   *  something before it was skipped (the replica then knows the gap is on purpose). Says go through as they are here:
   *  in a world without proximity speech, every connection hears every say. */
  private sendRuns(c: Client, from: number, entries: any[], mine: (any | null)[], allNames: Record<string, string> | null) {
    let start = -1, run: any[] = [], names: Record<string, string> | null = null;
    const flush = () => {
      if (!run.length) return;
      const after = c.sentSeq !== undefined && c.sentSeq < start - 1 ? c.sentSeq : undefined;
      try { c.ws.send(JSON.stringify({ type: "log", world: this.w.name, from: start, ...(after !== undefined ? { after } : {}), entries: run, ...(names ? { names } : {}) })); } catch {}
      c.sentSeq = start + run.length - 1; start = -1; run = []; names = null;
    };
    for (let i = 0; i < mine.length; i++) {
      if (mine[i] === null) { flush(); continue; }
      if (start < 0) { start = from + i; names = allNames && Object.keys(allNames).length ? { ...allNames } : null; }
      run.push(mine[i]); names = this.addEntryNames(c, entries[i], allNames, names);
    }
    flush();
  }

  private recordAudience(seq: number, set: Set<string>) {
    if (this.activeSince === null) this.activeSince = seq;
    this.audience.set(seq, set);
    if (this.audience.size > MAX_AUDIENCE_MEMORY) {
      const oldest = this.audience.keys().next().value;
      if (oldest !== undefined) this.audience.delete(oldest);
    }
  }

  /** History / catch_up / readableSays / script-ring / attest filter for non-readChat readers.
   *  - Seqs before `activeSince` (or worlds never active) stay readable (legacy exact-main parity + N-gain).
   *  - Seqs at or after `activeSince` with no live audience record fail closed forever, even after booth deletion (N-evict). */
  sayAudible(actor: string | null, seq: number): boolean {
    const set = this.audience.get(seq);
    if (set !== undefined) return !!actor && set.has(actor);
    this.refresh();
    if (this.activeSince === null || seq < this.activeSince) return true;
    return false;
  }

  /** Whether `speakerActor` is currently inside ANY `inOut === 0` privacy booth, OR their last-sent speech-state is
   *  still private / in its post-privacyLost grace hold (PB-safe + N-flicker fail-private). */
  sayIsPrivate(speakerActor: string): boolean {
    this.refresh();
    const sp = this.speakerPosOf(speakerActor);
    if (sp && audioVolumesAt(this.volsNow(), sp).some((v) => v.inOut === 0)) return true;
    return (this.heldPrivateIds(this.speakerClientOf(speakerActor))?.length ?? 0) > 0;
  }

  /** Script `on: ["say"]` gate (#67 PD + PB, #505):
   *  - A `readChat`-sponsored script hears every say (booth triggers are still anonymized by `script-run.js`).
   *  - Inside ANY `inOut === 0` privacy booth (or fail-private grace hold), NO non-`readChat` script hears it (even one placed inside).
   *  - In a pure legacy world (no proximity, no `audio-volume`s, no live grace/flood holds), all scripts hear open-air speech.
   *  - Otherwise a non-`readChat` script hears what a listener at its entity's `worldPose` would hear under the exact same
   *    `speechGain` law, `prevGeos` narrow hold, and flood holds (`@world` has no entity position: bodiless, fails closed). */
  scriptHearsSay(st: any, scriptEntityId: string, sponsorActor: string | null, speakerActor: string): boolean {
    this.refresh();
    if (sponsorActor && this.w.log?.may(sponsorActor, "readChat")) return true;
    if (this.sayIsPrivate(speakerActor)) return false;
    if (!this.isActive()) return true;
    const isWorldScript = scriptEntityId === "@world";
    const worldSt = st ?? this.w.log?.live?.state?.();
    const listenerPos = !isWorldScript && worldSt ? this.thingPosOf(worldSt, scriptEntityId) : null;
    const bodiless = isWorldScript || !listenerPos;
    const speakerPos = this.speakerPosOf(speakerActor, worldSt);
    const opts = { mode: "text" as const, bodilessListener: bodiless };
    const now = Date.now();
    if (!speechGain(this.cfg, this.volsNow(now), speakerPos, listenerPos, opts).audible) return false;
    const spkClient = this.speakerClientOf(speakerActor);
    const listenerKey = `script:${scriptEntityId}`;
    if (this.isClientFlooded(spkClient, now) || this.isScriptFlooded(speakerActor, now) || this.isScriptFlooded(listenerKey, now)) {
      return false;
    }
    return this.allowedByPrevGeos(speakerPos, listenerPos, opts, now);
  }

  /** Set listener max hearing radius (m) or null to disable; never widens past world/volume rules.
   *  S2: clears this listener's hysteresis rows immediately; S4: never bypasses zoneHold; S5a: updates speakers' inRange columns. */
  setMaxHearingRadius(c: Client, radius: unknown) {
    c.maxHearingRadius = clampMaxHearingRadius(radius);
    this.inRange.delete(c);
    const now = Date.now();
    this.refresh();
    const embodied = [...this.w.clients].filter((o) => !o.spectator && (o.surface ?? "world") === "world");
    let hasPendingZone = this.syncClient(c, embodied, now, false);
    if (!c.spectator && (c.surface ?? "world") === "world") {
      for (const o of embodied) {
        if (o === c) continue;
        const cached = this.inRangeSets.get(o);
        if (!cached) {
          if (this.syncClient(o, embodied, now, false)) hasPendingZone = true;
          continue;
        }
        const audible = this.evalSpeech(o.actorId ?? null, o.actorId ?? o.id, this.posOf(o), c, "text", false).audible;
        if (audible !== cached.has(c.id)) {
          if (audible) cached.add(c.id); else cached.delete(c.id);
          if (this.syncClient(o, embodied, now, false, cached)) hasPendingZone = true;
        }
      }
    }
    if (hasPendingZone) this.scheduleDebounce();
  }

  /** World speech/volume config changed (S2 + R6): `refresh()` snapshots `prevGeos`, classifies changed clients, and clears
   *  their hysteresis synchronously; only the `speech-state` broadcast coalesces to one flush per 16 ms tick. */
  onWorldSpeechChanged() {
    this.refresh();
    if (!this.pendingGeoChange) return;
    if (this.geoSyncTimer) return;
    this.geoSyncTimer = setTimeout(() => {
      this.geoSyncTimer = null;
      this.flushWorldSpeechChanged();
    }, 16);
  }

  private flushWorldSpeechChanged() {
    this.refresh();
    if (!this.pendingGeoChange) return;
    this.pendingGeoChange = false;
    const allChanged = this.pendingCfgChanged;
    const changed = this.pendingChangedClients;
    this.pendingCfgChanged = false;
    this.pendingChangedClients = new Set();
    const now = Date.now();
    const embodied = [...this.w.clients].filter((o) => !o.spectator && (o.surface ?? "world") === "world");
    let hasPendingZone = false;
    for (const c of embodied) {
      const cChanged = allChanged || changed.has(c);
      if (cChanged) {
        if (this.syncClient(c, embodied, now, true)) hasPendingZone = true;
      } else {
        // NIT #1: reuse cached display inRange for unchanged clients, updating only columns for changed clients.
        const cached = this.inRangeSets.get(c);
        if (cached) {
          const myPos = this.posOf(c);
          for (const o of changed) {
            if (o === c || o.spectator || (o.surface ?? "world") !== "world") continue;
            const audible = this.evalSpeech(c.actorId ?? null, c.actorId ?? c.id, myPos, o, "text", false, true).audible;
            if (audible) cached.add(o.id); else cached.delete(o.id);
          }
          if (this.syncClient(c, embodied, now, false, cached)) hasPendingZone = true;
        } else {
          if (this.syncClient(c, embodied, now, false)) hasPendingZone = true;
        }
      }
    }
    if (hasPendingZone) this.scheduleDebounce();
  }

  private scheduleDebounce() {
    if (!this.debounceTimer) {
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.syncStates(Date.now());
      }, ZONE_DEBOUNCE_MS);
    }
  }

  /** Recompute & send `speech-state` for one embodied client (`geoChanged`: world/volume edit, not pose move). */
  private syncClient(c: Client, embodied: Client[], now: number, geoChanged: boolean, cachedInRange?: Set<string>): boolean {
    if (c.spectator || (c.surface ?? "world") !== "world") return false;
    const myPos = this.posOf(c);
    const vols = this.volsNow(now);
    const rawVols = myPos ? audioVolumesAt(vols, myPos) : [];
    // PB (#67): any containing inOut===0 booth keeps priority for private state & notice even under an enclosing higher-priority volume.
    const rawPriv = rawVols.find((v) => v.inOut === 0) ?? null;
    const rawZone = rawPriv ?? rawVols[0] ?? null;
    const rawId = rawZone?.id ?? null;

    let hasPendingZone = false;
    let hold = this.zoneHold.get(c);
    // MUST #1 (#67 R7): on a geometry change, snap the hold ONLY if the held volume is gone or changed (edited),
    // OR the occupant was in open air and a volume just appeared over them. Compare rest-pose signatures (`this.volumes`)
    // so a moving volume's live pose drift never breaks the 250 ms anti-flicker hold.
    const heldRest = hold?.id != null ? (this.volumes.find((v) => v.id === hold!.id) ?? null) : null;
    const heldGone = hold?.id != null && !heldRest;
    const heldEdited = !!heldRest && hold!.sig !== volSigOne(heldRest);
    const appearedOverOpen = geoChanged && hold?.id == null && rawId != null;
    const rawRest = rawId != null ? (this.volumes.find((v) => v.id === rawId) ?? null) : null;
    const rawSig = rawRest ? volSigOne(rawRest) : null;
    if (!hold || heldGone || heldEdited || appearedOverOpen) {
      hold = { id: rawId, sig: rawSig, pendingId: rawId, pendingAt: now };
      this.zoneHold.set(c, hold);
    } else if (rawId !== hold.id) {
      if (hold.pendingId !== rawId) {
        hold.pendingId = rawId; hold.pendingAt = now;
        hasPendingZone = true;
      } else if (now - hold.pendingAt >= ZONE_DEBOUNCE_MS) {
        hold.id = rawId; hold.sig = rawSig;
      } else {
        hasPendingZone = true;
      }
    } else {
      hold.pendingId = rawId; hold.pendingAt = now;
      if (heldRest) hold.sig = volSigOne(heldRest);
    }

    // a booth this listener doesn't perceive (a proxy: its id goes, its label doesn't, perceive.js PROXY_FIELDS) is named
    // as a place in what they're told, never by its label or name; its privacy notice still goes (server/sight.ts).
    // A World always has its sight; only a suite's fake World (presence-check) comes without one
    const named = (v: any) => (v && this.w.sight && !this.w.sight.perceives(c, v.id) ? { ...v, label: UNSEEN_ZONE } : v);
    const activeZone = named(hold.id ? (vols.find((v) => v.id === hold!.id) ?? null) : null);
    const activeVols = (activeZone ? (rawVols.some((v) => v.id === activeZone.id) ? rawVols : [activeZone]) : []).map(named);
    const nowPrivateVols = activeVols.filter((v) => v.inOut === 0);
    const nowPrivate = nowPrivateVols.length > 0;
    const prevPrivIds = this.lastSentPrivate.get(c) ?? [];
    const wasPrivate = prevPrivIds.length > 0;
    const privacyLost = wasPrivate && !nowPrivate;
    const prevZoneInfo = this.lastZoneInfo.get(c) ?? null;
    this.pendingReadersChanged.delete(c);
    const sameZone = !!prevZoneInfo && !!activeZone && activeZone.id === prevZoneInfo.id;
    const nextEnteredNotice = audioVolumeNotice(activeZone, this.cfg, activeVols, true, this.readChatRoles);
    const noticeChanged = sameZone && nextEnteredNotice !== prevZoneInfo.enteredNotice;
    const zoneNotice = sameZone
      ? (noticeChanged
        ? audioVolumeNotice(activeZone, this.cfg, activeVols, false, this.readChatRoles)
        : prevZoneInfo.notice)
      : nextEnteredNotice;
    const flooded = this.isClientFlooded(c, now);
    let geomNotice: string | null = null;
    if (privacyLost) {
      geomNotice = "This room is no longer private — people outside can hear you now.";
    } else if (geoChanged && prevZoneInfo && prevZoneInfo.notice && !zoneNotice) {
      // MUST #2 + NIT #1: covers removed, disabled, moved, neutralized, AND inner nested room gone leaving a neutral outer room!
      const nowReach = this.cfg.proximity ? `within ${this.cfg.radius} m` : "across the whole world";
      if (!activeZone || activeZone.id !== prevZoneInfo.id) {
        geomNotice = `${roomWords(prevZoneInfo.label)} no longer applies here — you're heard ${nowReach} now.`;
      } else {
        geomNotice = `${roomWords(prevZoneInfo.label)} changed — you're heard ${nowReach} now.`;
      }
    }
    const floodNotice = flooded && !this.floodNoticed.has(c)
      ? "Room edits are happening too fast — your speech is paused for a moment until they settle."
      : null;
    // MUST #2 (R8): NEVER let the flood notice hide a simultaneous geometry/reach notice!
    const changeNotice = floodNotice && geomNotice ? `${floodNotice} ${geomNotice}` : (geomNotice ?? floodNotice);
    if (!flooded) this.floodNoticed.delete(c);

    let set = flooded ? new Set<string>() : cachedInRange;
    if (!set) {
      set = new Set<string>();
      for (const o of embodied) {
        if (o === c) continue;
        // Display-only inRange list skips prevGeos so 50-client sync stays O(N²) × 1 (during a 1 s non-flood grace hold
        // it may briefly over-claim; during a flood it reports [] since delivery is paused).
        if (this.evalSpeech(c.actorId ?? null, c.actorId ?? c.id, myPos, o, "text", false, true).audible) set.add(o.id);
      }
      this.inRangeSets.set(c, set);
    }
    const inRange = [...set].sort();

    const speakingRadius = activeZone?.audioRadius ?? (this.cfg.proximity ? this.cfg.radius : null);
    const baseR = activeZone?.audioRadius ?? this.cfg.radius;
    const baseNear = Math.min(activeZone?.audioNear ?? this.cfg.near, TAPER_START * baseR);
    const cap = c.maxHearingRadius ?? null;
    const hearingRadius = (this.cfg.proximity || cap != null)
      ? Math.min(this.cfg.proximity ? this.cfg.radius : Infinity, cap ?? Infinity)
      : null;

    const msg = {
      type: "speech-state",
      proximity: this.cfg.proximity,
      near: baseNear,
      radius: baseR,
      speakingRadius,
      effectiveRadius: hearingRadius,
      maxHearingRadius: cap,
      earmuffs: cap,
      inRange,
      ...(privacyLost ? { privacyLost: true } : {}),
      ...(changeNotice ? { notice: changeNotice } : {}),
      zone: activeZone ? {
        id: activeZone.id,
        label: activeZone.label,
        private: nowPrivate,
        inOut: activeZone.inOut,
        outIn: activeZone.outIn,
        ...(activeZone.audioNear != null ? { near: Math.min(activeZone.audioNear, TAPER_START * baseR) } : {}),
        ...(activeZone.audioRadius != null ? { radius: activeZone.audioRadius } : {}),
        ...(zoneNotice ? { notice: zoneNotice } : {}),
      } : null,
    };
    const key = JSON.stringify(msg);
    if (key !== c.speechStateKey) {
      c.speechStateKey = key;
      try { c.ws.send(key); } catch {}
      // Update fail-private hold ONLY once the state transition has actually been sent (N-flicker).
      // On private → public, keep a short grace hold so in-flight says sent before the notice landed stay withheld.
      if (nowPrivate) {
        this.lastSentPrivate.set(c, nowPrivateVols.map((v) => v.id));
        this.privacyGrace.delete(c);
      } else {
        if (privacyLost && prevPrivIds.length) this.privacyGrace.set(c, { ids: prevPrivIds, until: now + PRIVACY_LOST_GRACE_MS });
        this.lastSentPrivate.delete(c);
      }
      if (flooded) this.floodNoticed.add(c);
      if (activeZone) this.lastZoneInfo.set(c, { id: activeZone.id, label: activeZone.label || activeZone.id, notice: zoneNotice, enteredNotice: nextEnteredNotice });
      else this.lastZoneInfo.delete(c);
    }
    return hasPendingZone;
  }

  /** Event-driven O(N) pose hook: recomputes ONLY the mover's row (who hears mover) and column (who mover hears).
   *  Consumes any pending geo-change for `mover` so a walking speaker inside the 16 ms coalescing window still gets
   *  their room-deleted / room-changed notice! */
  onPoseMoved(mover: Client) {
    if (!this.isActive()) return;
    if (mover.spectator || (mover.surface ?? "world") !== "world") return;
    const now = Date.now();
    this.refresh();
    const moverGeoChanged = this.pendingCfgChanged || this.pendingChangedClients.delete(mover);
    const embodied = [...this.w.clients].filter((o) => !o.spectator && (o.surface ?? "world") === "world");
    let hasPendingZone = this.syncClient(mover, embodied, now, moverGeoChanged);
    for (const o of embodied) {
      if (o === mover) continue;
      const cached = this.inRangeSets.get(o);
      if (!cached) {
        if (this.syncClient(o, embodied, now, this.pendingCfgChanged || this.pendingChangedClients.delete(o))) hasPendingZone = true;
        continue;
      }
      const audible = this.evalSpeech(o.actorId ?? null, o.actorId ?? o.id, this.posOf(o), mover, "text", false, true).audible;
      const had = cached.has(mover.id);
      if (audible !== had) {
        if (audible) cached.add(mover.id); else cached.delete(mover.id);
        if (this.syncClient(o, embodied, now, this.pendingCfgChanged || this.pendingChangedClients.delete(o), cached)) hasPendingZone = true;
      }
    }
    if (hasPendingZone) this.scheduleDebounce();
  }

  /** Refresh privacy-booth readChat-holder notices when @world role-defs change (without triggering geo flood). */
  onWorldRightsChanged() {
    this.refresh();
    if (!this.pendingReadersChanged.size) return;
    if (!this.isActive()) { this.pendingReadersChanged.clear(); return; }
    this.syncStates(Date.now(), false);
  }

  /** Push debounced `speech-state` updates on joins, leaves, world config/zone edits, or debounce flush. */
  syncStates(now = Date.now(), geoChanged = false) {
    this.refresh();
    const embodied = [...this.w.clients].filter((o) => !o.spectator && (o.surface ?? "world") === "world");
    let hasPendingZone = false;
    for (const c of embodied) {
      const cGeo = geoChanged || this.pendingCfgChanged || this.pendingChangedClients.delete(c);
      if (this.syncClient(c, embodied, now, cGeo)) hasPendingZone = true;
    }
    if (hasPendingZone) this.scheduleDebounce();
  }
}

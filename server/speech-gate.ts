// speech-gate — ONE server-side gate for every speech route (#67):
//   1. live say entries (WorldLog.afterWrite → broadcastEntries, zero live bytes when withheld, `after` cursor on next send)
//   2. live voice RTP fanout (Sfu.setSpeechGate)
//   3. live voice captions & typing (server/messages.ts caption, typing)
//   4. history / catch_up / readableSays / performed (WorldLog + authority/reads.js via sayAudible; readChat keeps full access)
//   5. mentions / chimes (only fire on delivered says)
//   6. script `on: ["say"]` triggers (blocked inside any inOut===0 booth unless sponsor holds readChat; booth triggers anonymized)
//   7. speech-state presence updates (event-driven + 250 ms zone debounce; honest notice on private & attenuated rooms)

import type { Client, World } from "./world.ts";
import { wireEntry } from "./worldlog.ts";
import { opsOf } from "../shared/protocol/fold.js";
import { audioVolumesOf, audioVolumesAt } from "../shared/zone.js";
import { worldPose } from "../shared/protocol/simlayer.js";
import { speechConfigOf, speechGain, audioVolumeNotice, clampEarmuffs, SPEECH_DEFAULTS } from "../shared/speech.js";

const ZONE_DEBOUNCE_MS = 250;
const MAX_AUDIENCE_MEMORY = 2048;

const round2 = (n: number) => Math.round(n * 100) / 100;
const pos3 = (p: unknown): [number, number, number] | null =>
  Array.isArray(p) && p.length >= 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2])
    ? [p[0], p[1], p[2]] : null;

export class SpeechGate {
  private cacheSeq = -1;
  private cfg = { ...SPEECH_DEFAULTS };
  private volumes: any[] = [];
  private spawnPos: [number, number, number] = [0, 0, 0];
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  /** listener client → (`${mode}:${speakerKey}` → wasInRange) for 1.10× distance exit hysteresis */
  private inRange = new WeakMap<Client, Map<string, boolean>>();
  /** listener client → debounced zone state so threshold steps don't flap */
  private zoneHold = new WeakMap<Client, { id: string | null; pendingId: string | null; pendingAt: number }>();
  /** listener client → actorIds whose first log entry was withheld from this client so their display name is sent on next deliverable entry */
  private deferredNames = new WeakMap<Client, Map<string, string>>();
  /** say seq → set of actorIds who were eligible to hear it live */
  private audience = new Map<number, Set<string>>();

  constructor(private w: World) {}

  dispose() {
    if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null; }
  }

  private refresh() {
    const seq = this.w.log?.seq ?? -1;
    if (seq === this.cacheSeq) return;
    this.cacheSeq = seq;
    const st = this.w.log?.live?.state?.();
    if (!st) { this.cfg = { ...SPEECH_DEFAULTS }; this.volumes = []; this.spawnPos = [0, 0, 0]; return; }
    this.cfg = speechConfigOf(st);
    this.volumes = audioVolumesOf(st);
    const sp = st.entities?.["@world"]?.c?.spawn?.pos;
    this.spawnPos = pos3(sp) ?? [0, 0, 0];
  }

  /** Whether proximity speech or any audio-volume is active in this world (false = exact legacy global behavior). */
  isActive(): boolean {
    this.refresh();
    return this.cfg.proximity || this.volumes.length > 0;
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

  /** Authoritative speaker position for a log actor (embodied client, or script:<entityId>). */
  speakerPosOf(actor: string): [number, number, number] | null {
    for (const o of this.w.clients) {
      if (!o.spectator && (o.surface ?? "world") === "world" && o.actorId === actor) return this.posOf(o);
    }
    if (actor.startsWith("script:")) {
      const st = this.w.log?.live?.state?.();
      const pose = st ? worldPose(st, actor.slice(7)) : null;
      return pos3(pose?.pos);
    }
    return null;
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

  /** Evaluate whether `listener` hears a speaker at `speakerPos` (same-actor always hears self). */
  evalSpeech(
    speakerActor: string | null,
    speakerKey: string,
    speakerPos: [number, number, number] | null,
    listener: Client,
    mode: "text" | "voice" = "text",
    updateHysteresis = true,
  ) {
    this.refresh();
    if (speakerActor && listener.actorId && speakerActor === listener.actorId) {
      const sp = speakerPos ?? this.posOf(listener);
      const z = sp ? (audioVolumesAt(this.volumes, sp)[0] ?? null) : null;
      return { audible: true, gain: 1, distance: 0, speakerZone: z, listenerZone: z, effectiveRadius: Infinity };
    }
    const isAux = (listener.surface ?? "world") !== "world";
    const primary = isAux ? this.primaryFor(listener.id, listener.actorId) : null;
    const bodiless = isAux ? !primary : Boolean(listener.spectator);
    // PA (#67): a readChat spectator / unbound aux leg (e.g. owner observer, chatbridge with readChat) hears all text.
    if (bodiless && mode === "text" && this.w.isAdmin(listener)) {
      const spkVol = speakerPos ? (audioVolumesAt(this.volumes, speakerPos)[0] ?? null) : null;
      return { audible: true, gain: 1, distance: null, speakerZone: spkVol, listenerZone: null, effectiveRadius: Infinity };
    }
    const listenerPos = isAux ? (primary ? this.posOf(primary) : null) : this.posOf(listener);
    const was = this.wasIn(listener, mode, speakerKey);
    const v = speechGain(this.cfg, this.volumes, speakerPos, listenerPos, {
      mode,
      wasInRange: was,
      earmuffs: (isAux ? primary?.earmuffsRadius : listener.earmuffsRadius) ?? null,
      bodilessListener: bodiless,
    });
    if (updateHysteresis) this.setIn(listener, mode, speakerKey, v.audible);
    return v;
  }

  /** Voice SFU gate callback: authoritative pose + audio-volume + earmuffs (replaces hard-coded 20 m + client sfu-pos). */
  canHearVoice(listenerId: string, speakerId: string): boolean {
    const listener = this.primaryFor(listenerId);
    const speaker = this.primaryFor(speakerId);
    if (!listener || !speaker) return false;
    return this.evalSpeech(speaker.actorId ?? null, speaker.actorId ?? speaker.id, this.posOf(speaker), listener, "voice", true).audible;
  }

  /** Live caption filter (`server/messages.ts`). */
  broadcastCaption(sender: Client, msg: Record<string, unknown>) {
    if (!this.isActive()) { this.w.broadcast(msg, sender); return; }
    const speakerPos = this.posOf(sender);
    const speakerActor = sender.actorId ?? null;
    const speakerKey = speakerActor ?? sender.id;
    const raw = JSON.stringify(msg);
    for (const c of this.w.clients) {
      if (c === sender) continue;
      if (this.evalSpeech(speakerActor, speakerKey, speakerPos, c, "text", true).audible) {
        try { c.ws.send(raw); } catch {}
      }
    }
  }

  /** Live typing filter (`server/messages.ts`, PF): follows the exact same speech gate as say in proximity/volume worlds. */
  broadcastTyping(sender: Client, msg: Record<string, unknown>) {
    if (!this.isActive()) { this.w.broadcast(msg, sender); return; }
    const speakerPos = this.posOf(sender);
    const speakerActor = sender.actorId ?? null;
    const speakerKey = speakerActor ?? sender.id;
    const raw = JSON.stringify(msg);
    for (const c of this.w.clients) {
      if (c === sender) continue;
      if (this.evalSpeech(speakerActor, speakerKey, speakerPos, c, "text", false).audible) {
        try { c.ws.send(raw); } catch {}
      }
    }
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
  broadcastEntries(from: number, entries: any[], allNames: Record<string, string> | null) {
    const active = this.isActive();
    const wired = entries.map(wireEntry);

    if (!active) {
      const basePayload = { type: "log", world: this.w.name, from, entries: wired, ...(allNames ? { names: allNames } : {}) };
      const raw = JSON.stringify(basePayload);
      for (const c of this.w.clients) {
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
          runEntries.push(wired[i]);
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
          runEntries.push(wired[i]);
          runNames = this.addEntryNames(c, e, allNames, runNames);
        }
      }
      flush();
    }
  }

  private recordAudience(seq: number, set: Set<string>) {
    this.audience.set(seq, set);
    if (this.audience.size > MAX_AUDIENCE_MEMORY) {
      const oldest = this.audience.keys().next().value;
      if (oldest !== undefined) this.audience.delete(oldest);
    }
  }

  /** History / catch_up / readableSays / script-ring / attest filter for non-readChat readers.
   *  Legacy worlds without @world.speech or audio-volumes (and no recorded booth says) behave identically to main.
   *  Active worlds fail closed on unrecorded/evicted seqs so eviction never leaks private or out-of-range says. */
  sayAudible(actor: string | null, seq: number): boolean {
    const set = this.audience.get(seq);
    if (set !== undefined) return !!actor && set.has(actor);
    if (!this.isActive()) return true;
    return false;
  }

  /** Whether `speakerActor` is currently inside ANY `inOut === 0` privacy booth (PB-safe across nested volumes). */
  sayIsPrivate(speakerActor: string): boolean {
    this.refresh();
    const sp = this.speakerPosOf(speakerActor);
    return !!sp && audioVolumesAt(this.volumes, sp).some((v) => v.inOut === 0);
  }

  /** Script `on: ["say"]` gate (PD + PB): inside ANY `inOut === 0` booth, NO script hears booth speech
   *  unless its sponsor holds `readChat` (even if the script entity sits inside the booth). */
  scriptHearsSay(_st: any, _scriptEntityId: string, sponsorActor: string | null, speakerActor: string): boolean {
    if (!this.sayIsPrivate(speakerActor)) return true;
    return !!(sponsorActor && this.w.log?.may(sponsorActor, "readChat"));
  }

  /** Set listener earmuffs radius (m) or null to disable; never widens past world/volume rules. */
  setEarmuffs(c: Client, radius: unknown) {
    c.earmuffsRadius = clampEarmuffs(radius);
    this.syncStates(Date.now(), c);
  }

  /** Event-driven hook on pose position change (replaces global 250 ms polling). */
  onPoseMoved(_c: Client) {
    if (!this.isActive()) return;
    this.syncStates(Date.now());
  }

  /** Push debounced `speech-state` updates when a client's active audio-volume, effective radius, or audible set changes. */
  syncStates(now = Date.now(), forceClient?: Client) {
    this.refresh();
    const embodied = [...this.w.clients].filter((o) => !o.spectator && (o.surface ?? "world") === "world");
    const targets = forceClient ? [forceClient] : embodied;
    let hasPendingZone = false;
    for (const c of targets) {
      if (c.spectator || (c.surface ?? "world") !== "world") continue;
      const myPos = this.posOf(c);
      const rawVols = myPos ? audioVolumesAt(this.volumes, myPos) : [];
      // PB (#67): any containing inOut===0 booth keeps priority for private state & notice even under an enclosing higher-priority volume.
      const rawPriv = rawVols.find((v) => v.inOut === 0) ?? null;
      const rawZone = rawPriv ?? rawVols[0] ?? null;
      const rawId = rawZone?.id ?? null;

      let hold = this.zoneHold.get(c);
      if (!hold || forceClient === c) {
        hold = { id: rawId, pendingId: rawId, pendingAt: now };
        this.zoneHold.set(c, hold);
      } else if (rawId !== hold.id) {
        if (hold.pendingId !== rawId) {
          hold.pendingId = rawId; hold.pendingAt = now;
          hasPendingZone = true;
        } else if (now - hold.pendingAt >= ZONE_DEBOUNCE_MS) {
          hold.id = rawId;
        } else {
          hasPendingZone = true;
        }
      } else {
        hold.pendingId = rawId; hold.pendingAt = now;
      }

      const activeZone = hold.id ? (this.volumes.find((v) => v.id === hold!.id) ?? null) : null;
      const activeVols = activeZone ? (rawVols.some((v) => v.id === activeZone.id) ? rawVols : [activeZone]) : [];
      const notice = audioVolumeNotice(activeZone, this.cfg, activeVols);
      const inRange: string[] = [];
      for (const o of embodied) {
        if (o === c) continue;
        // Who can hear ME right now? (legibility: speaker = c, listener = o)
        const v = this.evalSpeech(c.actorId ?? null, c.actorId ?? c.id, myPos, o, "text", false);
        if (v.audible) inRange.push(o.id);
      }
      inRange.sort();

      const speakingRadius = activeZone?.audioRadius ?? (this.cfg.proximity ? this.cfg.radius : null);
      const baseR = activeZone?.audioRadius ?? this.cfg.radius;
      const baseNear = Math.min(activeZone?.audioNear ?? this.cfg.near, baseR);
      const ear = c.earmuffsRadius ?? null;
      const hearingRadius = (this.cfg.proximity || ear != null)
        ? Math.min(this.cfg.proximity ? this.cfg.radius : Infinity, ear ?? Infinity)
        : null;

      const msg = {
        type: "speech-state",
        proximity: this.cfg.proximity,
        near: baseNear,
        radius: baseR,
        speakingRadius,
        effectiveRadius: hearingRadius,
        earmuffs: ear,
        inRange,
        zone: activeZone ? {
          id: activeZone.id,
          label: activeZone.label,
          private: activeVols.some((v) => v.inOut === 0),
          inOut: activeZone.inOut,
          outIn: activeZone.outIn,
          ...(activeZone.audioNear != null ? { near: activeZone.audioNear } : {}),
          ...(activeZone.audioRadius != null ? { radius: activeZone.audioRadius } : {}),
          ...(notice ? { notice } : {}),
        } : null,
      };
      const key = JSON.stringify(msg);
      if (key !== c.speechStateKey) {
        c.speechStateKey = key;
        try { c.ws.send(key); } catch {}
      }
    }
    if (hasPendingZone && !this.debounceTimer) {
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.syncStates(Date.now());
      }, ZONE_DEBOUNCE_MS);
    }
  }
}

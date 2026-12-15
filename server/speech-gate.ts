// speechgate — ONE server-side gate for every speech route (#67):
//   1. live say entries (WorldLog.afterWrite → broadcastEntries, zero live bytes when withheld, `after` cursor on next send)
//   2. live voice RTP fanout (Sfu.setSpeechGate)
//   3. live voice captions (server/messages.ts caption)
//   4. history / catch_up readback (WorldLog.readHistory + authority/reads.js via sayAudible; readChat keeps full access)
//   5. mentions / chimes (only fire on delivered says)
//   6. script `on: ["say"]` triggers (blocked outside an inOut===0 audio-volume unless script entity is inside or sponsor holds readChat)
//   7. speech-state presence updates (honest privacy entry notice strictly when inOut===0 + live inRange list)

import type { Client, World } from "./world.ts";
import { wireEntry } from "./worldlog.ts";
import { opsOf } from "../shared/protocol/fold.js";
import { audioVolumesOf, audioVolumeAt, inZoneShape } from "../shared/zone.js";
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
  /** listener client → (`${mode}:${speakerKey}` → wasInRange) for 1.10× distance exit hysteresis */
  private inRange = new WeakMap<Client, Map<string, boolean>>();
  /** listener client → debounced zone state so threshold steps don't flap */
  private zoneHold = new WeakMap<Client, { id: string | null; pendingId: string | null; pendingAt: number }>();
  /** listener client → actorIds whose first log entry was withheld from this client so their display name is sent on next deliverable entry */
  private deferredNames = new WeakMap<Client, Map<string, string>>();
  /** say seq → set of actorIds who were eligible to hear it live */
  private audience = new Map<number, Set<string>>();

  constructor(private w: World) {}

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

  /** Authoritative world position of a client's body (or spawn anchor for a bodiless spectator). */
  posOf(c: Client): [number, number, number] | null {
    if (c.spectator) {
      if (c.surface === "voice" && c.auxBound) {
        const primary = this.primaryFor(c.id, c.actorId);
        return primary ? this.posOf(primary) : this.spawnPos;
      }
      return this.spawnPos;
    }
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
      const z = sp ? audioVolumeAt(this.volumes, sp) : null;
      return { audible: true, gain: 1, distance: 0, speakerZone: z, listenerZone: z, effectiveRadius: Infinity };
    }
    const listenerPos = this.posOf(listener);
    const was = this.wasIn(listener, mode, speakerKey);
    const v = speechGain(this.cfg, this.volumes, speakerPos, listenerPos, {
      mode,
      wasInRange: was,
      earmuffs: listener.earmuffsRadius ?? null,
      bodilessListener: Boolean(listener.spectator && !(listener.surface === "voice" && listener.auxBound)),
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
    const speakerPos = this.posOf(sender);
    const speakerActor = sender.actorId ?? null;
    const speakerKey = speakerActor ?? sender.id;
    const raw = JSON.stringify(msg);
    for (const c of this.w.clients) {
      if (c === sender) continue;
      const v = this.evalSpeech(speakerActor, speakerKey, speakerPos, c, "text", true);
      if (v.audible) {
        try { c.ws.send(raw); } catch {}
      }
    }
  }

  /** Live typing filter (`server/messages.ts`): keeps open-air typing global while isolating `inOut === 0` privacy booths. */
  broadcastTyping(sender: Client, msg: Record<string, unknown>) {
    this.refresh();
    const speakerPos = this.posOf(sender);
    const speakerZone = speakerPos ? audioVolumeAt(this.volumes, speakerPos) : null;
    const raw = JSON.stringify(msg);
    const isolated = !!(speakerZone && speakerZone.inOut === 0);
    for (const c of this.w.clients) {
      if (c === sender) continue;
      if (isolated && !(sender.actorId && c.actorId && sender.actorId === c.actorId)) {
        const bodiless = Boolean(c.spectator && !(c.surface === "voice" && c.auxBound));
        const lp = bodiless ? null : this.posOf(c);
        const lz = lp ? audioVolumeAt(this.volumes, lp) : null;
        if (!lz || lz.id !== speakerZone.id) continue;
      }
      try { c.ws.send(raw); } catch {}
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

  /** Per-client log broadcast (`WorldLog.afterWrite`):
   *  - Withheld says send 0 bytes live (no timing side-channel, no speaker name leak).
   *  - Next deliverable batch carries `after: c.sentSeq` so `replica.js` advances cleanly while preserving dropped-packet detection.
   *  - Audible says carry per-listener `speech: {[seq]: {loudness, distance}}`. */
  broadcastEntries(from: number, entries: any[], allNames: Record<string, string> | null, nameOf: (id: string) => string | undefined) {
    this.refresh();
    const hasSay = entries.some((e) => e?.kind === "say");
    const wired = entries.map(wireEntry);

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
          for (const e of entries) {
            const n1 = this.takeName(c, e?.actor, allNames);
            if (n1) (sendNames ??= {})[String(e.actor)] = n1;
            if (e?.kind === "change") {
              let ops: any[] = [];
              try { ops = opsOf(e); } catch {}
              for (const o of ops) if (o?.id === "@world" && String(o.comp ?? "").startsWith("roles:")) {
                const rid = String(o.comp).slice(6);
                const n2 = this.takeName(c, rid, allNames);
                if (n2) (sendNames ??= {})[rid] = n2;
              }
            }
          }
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
            if (actor) {
              const nm = allNames?.[actor] ?? (this.deferredNames.get(c)?.has(actor) ? undefined : nameOf(actor));
              if (allNames && actor in allNames && nm) this.deferName(c, actor, nm);
            }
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
          addName(e?.actor);
          if (e?.kind === "change") {
            let ops: any[] = [];
            try { ops = opsOf(e); } catch {}
            for (const o of ops) if (o?.id === "@world" && String(o.comp ?? "").startsWith("roles:")) addName(String(o.comp).slice(6));
          }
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

  /** History / catch_up / script-ring / attest filter for non-readChat readers (owners / readChat pass floor === null and bypass this).
   *  Fails closed on unrecorded or evicted seqs so >MAX_AUDIENCE_MEMORY eviction never leaks private-booth or out-of-range says. */
  sayAudible(actor: string | null, seq: number): boolean {
    const set = this.audience.get(seq);
    if (set === undefined) return false;
    return !!actor && set.has(actor);
  }

  /** Script `on: ["say"]` gate: blocks scripts outside an inOut===0 audio-volume unless their host entity is inside that
   *  exact volume (respecting nested higher-priority volumes) or their sponsor holds `readChat`. */
  scriptHearsSay(st: any, scriptEntityId: string, sponsorActor: string | null, speakerActor: string): boolean {
    this.refresh();
    const sp = this.speakerPosOf(speakerActor);
    if (!sp) return true;
    const vz = audioVolumeAt(this.volumes, sp);
    if (!vz || vz.inOut > 0) return true;
    if (scriptEntityId === vz.id) return true;
    if (sponsorActor && this.w.log?.may(sponsorActor, "readChat")) return true;
    if (scriptEntityId !== "@world") {
      const pose = worldPose(st, scriptEntityId);
      if (pose?.pos && audioVolumeAt(this.volumes, pose.pos)?.id === vz.id) return true;
    }
    return false;
  }

  /** Set listener earmuffs radius (m) or null to disable; never widens past world/volume rules. */
  setEarmuffs(c: Client, radius: unknown) {
    c.earmuffsRadius = clampEarmuffs(radius);
    this.syncStates(Date.now(), c);
  }

  /** Push debounced `speech-state` updates when a client's active audio-volume, effective radius, or audible set changes. */
  syncStates(now = Date.now(), forceClient?: Client) {
    this.refresh();
    const embodied = [...this.w.clients].filter((o) => !o.spectator && (o.surface ?? "world") === "world");
    const targets = forceClient ? [forceClient] : embodied;
    for (const c of targets) {
      if (c.spectator || (c.surface ?? "world") !== "world") continue;
      const myPos = this.posOf(c);
      const rawZone = myPos ? audioVolumeAt(this.volumes, myPos) : null;
      const rawId = rawZone?.id ?? null;

      let hold = this.zoneHold.get(c);
      if (!hold || forceClient === c) {
        hold = { id: rawId, pendingId: rawId, pendingAt: now };
        this.zoneHold.set(c, hold);
      } else if (rawId !== hold.id) {
        if (hold.pendingId !== rawId) {
          hold.pendingId = rawId; hold.pendingAt = now;
        } else if (now - hold.pendingAt >= ZONE_DEBOUNCE_MS) {
          hold.id = rawId;
        }
      } else {
        hold.pendingId = rawId; hold.pendingAt = now;
      }

      const activeZone = hold.id ? (this.volumes.find((v) => v.id === hold!.id) ?? null) : null;
      const notice = audioVolumeNotice(activeZone);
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
          private: activeZone.inOut === 0,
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
  }
}

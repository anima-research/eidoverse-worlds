import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { FRAME_SKIP_BUFFERED, WORLDS_DIR } from "./config.ts";
import type { FrameRecorder } from "./frames.ts";
import { WorldLog, isWorldSaved, resetWorld } from "./world-log.ts";
import { WorldScripts, type ScriptHost } from "./scripts.ts";
import { gateReach, reachHitsOf, type ReachTold } from "./reach-gate.ts";
import { LIMITS, WORLD_NAME_RE } from "./limits.ts";
import { admitMessage, newBucket, type MsgBucket } from "./msg-rate.ts";
import { accessTrace, lookup } from "./world-index.ts";
import { roleConflictVisitorText, caseConflictOperatorText } from "./role-conflict.ts";
import { SpeechGate } from "./speech-gate.ts";
import { Sight } from "./sight.ts";
import { setSfuSpeechGate } from "./sfu-adapter.ts";
import type { BodyBounds } from "../shared/contact.js";
import { commitRelayedPose, type RangeTrack } from "./range-track.ts";
import { TriggerEngine } from "./triggers.ts";
import { RuleEngine } from "./rules.ts";
import { TimerEngine } from "./timers.ts";
import { StateMachineEngine } from "./state-machines.ts";
import { TimelineEngine } from "./timelines.ts";
import { StopsEngine } from "./stops.ts";
import { sweepCheckpointsAndTeleporters } from "../shared/teleporter.js";
import { plotsOf, sweepEmptyPlotCreators } from "../shared/plot.js";
export { worldDirConflict } from "./live-host.ts";

let settle: (pose: unknown) => Record<string, unknown> | null = () => {
  throw new Error("settledPose not wired — server.ts wires it at boot");
};
export function wireSettledPose(fn: typeof settle) { settle = fn; }

let onRightsChanged: (w: World) => void = () => {};
export function wireRights(rights: typeof onRightsChanged) { onRightsChanged = rights; }

export type Client = {
  renamed?: boolean; renameRefused?: { tried: string; until: number };
  id: string;
  ws: { send(data: string): void; close?(code?: number, reason?: string): void; getBufferedAmount?(): number; readyState?: number };
  world: World | null;
  lastPose: ({ p?: [number, number, number] } & Record<string, unknown>) | null | undefined;
  drags?: Map<number, { by: number; at: number }>;
  avatar: string;
  spectator: boolean;
  declares?: string;   // a status the participant declared at join (PROTOCOL §6a: its own word, e.g. "ai"); absent = undeclared. Never inferred
  sid?: string | null;
  sub?: string;
  superseded?: boolean;
  sfuMuted?: boolean; sanctionKey?: string;
  tokenVerified?: boolean;
  trustedRenderer?: boolean;
  auxBound?: boolean;
  ownsRelayLeg?: boolean;
  gen?: number;
  legGen?: number;
  presenceSession?: string;
  surface?: string;
  renderer?: boolean;
  roam?: boolean;
  capture?: import("./screenshots.ts").CaptureCapability;
  account?: string | null;
  addr?: string | null;
  anonymous?: boolean;
  actorId?: string;
  replica?: boolean;
  bcRing?: unknown[];
  msgs: import("./msg-rate.ts").MsgBucket;
  joins?: import("./msg-rate.ts").MsgBucket;
  heldRejoin?: string;
  heldRejoinTimer?: ReturnType<typeof setTimeout>;
  verbQueue?: Promise<void>;
  queued?: number;
  arrivedSeq?: number;
  /** Last log seq delivered to this connection (#67): used to emit `after` when withheld says were skipped. */
  sentSeq?: number;
  /** Listener-side narrow-only hearing cap in metres (#67), presence-only, never logged. */
  maxHearingRadius?: number | null;
  /** who this participant hides, and those and the ones they muted, whose voice isn't sent to them (`unheard`); in memory, never told to anyone */
  hides?: Set<string>; unheard?: Set<string>;
  /** its address's bucket (an IPv6 /64 is one), hashed: what a guest's reports are counted by */
  addrBucket?: string | null;
  /** the open-report count last told to this connection; null once it may no longer read them */
  reportsTold?: number | null;
  speechStateKey?: string;
  /** Does this connection inspect (server/sight.ts)? Set at each snapshot; a change sends it a fresh cut. */
  sightAll?: boolean;
  contacts?: Record<string, any>;
  bounds?: BodyBounds | null;
  reachLimbs?: Set<string> | null;
  /** What this leg was last told about each limb it reaches with (reach-gate.ts). */
  reachTold?: Map<string, ReachTold>;
  reachPoints?: number[];   // when it was last answered about a bare point (reach-gate.ts)
  /** Server-derived connection liveness (#530): wall-clock ms of last inbound WS frame, probe timestamp, and stalled state. */
  lastHeardAt?: number;
  stallProbedAt?: number;
  stalled?: boolean;
  /** Upstream MCPL server↔host liveness (#530): reported via `host-stalled`, OR'd with `stalled` for broadcast/snapshot. */
  hostStalled?: boolean;
  hostStalledAt?: number;
  /** Server-held kinematic position for relay body-range checks (#344). */
  rangeTrack?: RangeTrack;
};

/** A debug line about one connection's act, stamped with who and whether they inspected then (server/messages.ts debug). */
export function debugFor(w: Pick<World, "debug"> & { sight?: Sight }, c: Client, kind: string, detail: Record<string, unknown>): void {
  w.debug(kind, { who: c.id, actor: c.actorId ?? null, inspects: w.sight ? w.sight.inspects(c) : true, ...detail });
}
export class World {
  name: string;
  debugLog: Record<string, unknown>[] = [];
  debug(kind: string, detail: Record<string, unknown>): void {
    this.debugLog.push({ ts: Date.now(), kind, ...detail });
    if (this.debugLog.length > 300) this.debugLog.splice(0, this.debugLog.length - 300);
  }

  scripts!: ScriptHost;
  log: WorldLog;
  clients = new Set<Client>();
  dirty = new Map<string, unknown>();
  frameSeq = 0;
  rec: FrameRecorder | null = null;

  readonly openSeq: number;
  private legCount = 0;
  legGen(): number {
    if (this.legCount >= 1_000_000) throw new Error(`world "${this.name}": a million legs admitted since opening — restart the sequencer to open a new generation space`);
    return this.openSeq * 1_000_000 + (++this.legCount);
  }

  modStateKey?: string;
  sfuMutedIds?: Set<string>;
  speechGate!: SpeechGate;
  triggers!: TriggerEngine;
  timers!: TimerEngine;
  timelines!: TimelineEngine;
  stops!: StopsEngine;
  stateMachines!: StateMachineEngine;
  rules!: RuleEngine;
  private wirePlayEngines(): void {
    this.timers = new TimerEngine(this.log.live);
    this.timelines = new TimelineEngine(this.log.live);
    this.stops = new StopsEngine(this.log.live);
    this.stateMachines = new StateMachineEngine(this.log.live);
    this.rules = new RuleEngine(this.log.live, {
      timers: this.timers,
      timelines: this.timelines,
      stops: this.stops,
      stateMachines: this.stateMachines,
      onTell: (actorId: string, msg: unknown) => {
        const d = JSON.stringify(msg);
        for (const c of this.clients) {
          if (c.actorId === actorId && !c.spectator && (c.surface ?? "world") === "world") {
            try { c.ws.send(d); } catch { }
          }
        }
      },
    });
    this.log.live.debug = (kind: string, detail: Record<string, unknown>) => this.debug(kind, detail);
    this.log.live.onNote = (msg: Record<string, unknown>) => {
      const d = JSON.stringify({ type: "note", ...msg });
      for (const c of this.clients) {
        if ((c.surface ?? "world") !== "world") continue;
        try { c.ws.send(d); } catch { }
      }
    };
    this.stateMachines.rules = this.rules;
    this.log.live.onEvent = (ev: any) => {
      this.rules.onEvent(ev);
      this.broadcastPlay();
    };
    this.triggers = new TriggerEngine(this.log.live);
    try { this.timers.step(); } catch (err) { this.debug("rule", { code: "error", reason: String((err as any)?.message ?? err) }); }
    try { this.stateMachines.syncStart(); } catch (err) { this.debug("rule", { code: "error", reason: String((err as any)?.message ?? err) }); }
    try { this.timelines.syncAuto(); } catch (err) { this.debug("rule", { code: "error", reason: String((err as any)?.message ?? err) }); }
    try { this.triggers.emitWake(); } catch (err) { this.debug("rule", { code: "error", reason: String((err as any)?.message ?? err) }); }
    this.broadcastPlay();
  }
  /** Advance One-Clock timers, state-machine after timers, timelines & stops and broadcast play deltas. */
  stepTimers(now = Date.now()): void {
    if (!this.timers || !this.rules || !this.log?.live) return;
    this.timers.step(now);
    this.stateMachines?.step(now);
    this.timelines?.step(now);
    this.stops?.step(now);
    this.broadcastPlay();
  }
  /** Advance 10 Hz swept trigger zones over dirty bodies & moving things and broadcast play deltas. */
  stepTriggers(now = Date.now()): void {
    if (!this.triggers || !this.log?.live) return;
    const bodies: { id: string; at: [number, number, number] }[] = [];
    for (const c of this.clients) {
      if (c.spectator || (c.surface ?? "world") !== "world" || !c.actorId) continue;
      const p = c.rangeTrack?.at ?? c.lastPose?.p;
      if (Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) {
        bodies.push({ id: c.actorId, at: [p[0], p[1], p[2]] });
      }
    }
    this.triggers.sweepWorld(now, bodies);
    const { teleports } = sweepCheckpointsAndTeleporters(this.log.live, now, bodies);
    const onlineActors = new Set<string>();
    for (const c of this.clients) if (c.actorId) onlineActors.add(c.actorId);
    for (const p of plotsOf(this.log.live.state())) {
      if (p.plot.clearEmptyAfter > 0) {
        try { sweepEmptyPlotCreators(this.log.live, p.id, now, onlineActors); } catch { }
      }
    }
    if (teleports.length > 0) {
      for (const tp of teleports) {
        for (const c of this.clients) {
          if (c.actorId !== tp.actorId || (c.surface ?? "world") !== "world") continue;
          try { c.ws.send(JSON.stringify({ type: "teleport", ...tp.teleport, teleporter: tp.teleporterId })); } catch { }
        }
      }
    }
    this.broadcastPlay();
  }
  /** Send pending play-overlay deltas to each connected client, filtered by mayRead. */
  broadcastPlay(): void {
    const play = this.log?.live?.play;
    if (!play?.hasPending?.()) return;
    const pending = play.takePending();
    const st = this.log.live.state();
    // Persist dirty keep:"world" play values before broadcasting so a crash or Windows hard-kill never drops flushed scores.
    try { this.log.live.playValues?.flush?.(st); } catch { }
    for (const c of this.clients) {
      if ((c.surface ?? "world") !== "world") continue;
      const values = play.filterPendingFor(pending, c.actorId ?? null, st, !!c.anonymous);
      if (values.length > 0) {
        try { c.ws.send(JSON.stringify({ type: "play", values })); } catch { }
      }
    }
  }
  /** Re-send full mayRead-filtered play snapshot to all connected clients after role/rights changes. */
  resyncPlay(): void {
    if (!this.log?.live?.play) return;
    for (const c of this.clients) {
      if ((c.surface ?? "world") !== "world") continue;
      try { c.ws.send(JSON.stringify(this.log.playSnapshotFor(c.actorId ?? null, !!c.anonymous))); } catch { }
    }
  }
  /** What each connection may perceive of this world, on the wire (server/sight.ts). */
  sight = new Sight(this);
  /** Per-speaker monotonic caption rate buckets (#33), keyed by actorId ?? id so reconnects and voice legs share one budget. */
  private captionBuckets = new Map<string, MsgBucket>();
  admitCaption(speakerKey: string, terminal: boolean, monoNow = performance.now()): boolean {
    if (this.captionBuckets.size > 64) {
      for (const [k, b] of this.captionBuckets) {
        if (b.at >= 0 && monoNow - b.at > 10_000) this.captionBuckets.delete(k);
      }
    }
    let b = this.captionBuckets.get(speakerKey);
    if (!b) { b = newBucket(LIMITS.CAPTION_BURST); this.captionBuckets.set(speakerKey, b); }
    if (admitMessage(b, monoNow, LIMITS.CAPTION_RATE, LIMITS.CAPTION_BURST) === "run") return true;
    // One terminal-seam grace token so an immediate `aborted` after a burst lands.
    if (terminal && b.tokens >= 0) { b.tokens -= 1; return true; }
    return false;
  }
  /** Target-side reach barriers (#183): keyed by `reacherActor\0targetActor\0limb`. Holds until the reacher's same leg
   *  sends a pose without that limb aimed at the target, or disconnects/reconnects on a new leg generation. */
  private reachBarriers = new Map<string, { reacherActor: string; targetActor: string; limb: string; legGen: number; at: number }>();
  private static barrierKey(reacher: string, target: string, limb: string) { return `${reacher}\0${target}\0${limb}`; }
  private static legOf(c: Client) { return c.legGen ?? c.gen ?? 0; }
  private gcBarriers(): void {
    if (!this.reachBarriers.size) return;
    const live = new Set<string>();
    for (const c of this.clients) if (c.actorId) live.add(`${c.actorId}\0${World.legOf(c)}`);
    for (const [k, b] of this.reachBarriers) if (!live.has(`${b.reacherActor}\0${b.legGen}`)) this.reachBarriers.delete(k);
  }
  reachBlockedByBarrier(c: Client, targetActor: string, limb: string): boolean {
    if (!c.actorId) return false;
    const key = World.barrierKey(c.actorId, targetActor, limb);
    const b = this.reachBarriers.get(key);
    if (!b) return false;
    if (b.legGen !== World.legOf(c)) { this.reachBarriers.delete(key); return false; }
    return true;
  }
  pruneReachBarriers(c: Client, rawLimbs: Set<string>): void {
    if (!c.actorId || !this.reachBarriers.size) return;
    const leg = World.legOf(c);
    for (const [k, b] of this.reachBarriers) {
      if (b.reacherActor !== c.actorId) continue;
      if (b.legGen !== leg) { this.reachBarriers.delete(k); continue; }
      if (!rawLimbs.has(b.limb)) this.reachBarriers.delete(k);
    }
  }
  /** Target-authored immediate clear of active incoming reaches (#183). Never mutates standing consent. */
  clearIncomingReaches(targetActor: string, fromRaw: string | null, limbFilter: string | null) {
    this.gcBarriers();
    const cleared: { from: string; name: string; target: string; limb: string; point: string | null; state: "released" }[] = [];
    const now = Date.now();
    const fromLow = fromRaw !== null ? fromRaw.toLowerCase() : null;
    for (const c of this.clients) {
      if (c.spectator || (c.surface ?? "world") !== "world" || !c.actorId || c.actorId === targetActor) continue;
      if (fromRaw !== null && c.actorId !== fromRaw && c.id.toLowerCase() !== fromLow) continue;
      const hits = reachHitsOf(c, c.lastPose);
      let clearedAnyForClient = false;
      let keptTargetForClient = false;
      for (const [limb, list] of hits) {
        for (const h of list) {
          if (h.tc.actorId !== targetActor) continue;
          if (limbFilter !== null && limb !== limbFilter) { keptTargetForClient = true; continue; }
          this.reachBarriers.set(World.barrierKey(c.actorId, targetActor, limb), {
            reacherActor: c.actorId, targetActor, limb, legGen: World.legOf(c), at: now,
          });
          cleared.push({ from: c.actorId, name: c.id, target: targetActor, limb, point: h.point ?? null, state: "released" });
          clearedAnyForClient = true;
        }
      }
      if (clearedAnyForClient && !keptTargetForClient) {
        const rec = this.log.live?.presence?.reaches?.[c.actorId];
        if (rec?.to === targetActor) delete this.log.live.presence.reaches[c.actorId];
      }
    }
    return cleared;
  }
  regateReaches(): void {
    this.gcBarriers();
    for (const c of this.clients) {
      if (!c.lastPose?.reach) continue;
      const p = structuredClone(c.lastPose) as Record<string, unknown>; gateReach(c, p, { quiet: true });
      if (JSON.stringify(p.reach ?? null) === JSON.stringify(c.lastPose.reach)) continue;
      c.lastPose = p as Client["lastPose"]; this.dirty.set(c.id, p);
    }
  }
  /** Commit speed-bounded range positions for every client whose pose just went out on stage-frames (#344). */
  commitRelayedPoses(ids: Iterable<string>): void {
    const sent = ids instanceof Set ? ids : new Set(ids);
    for (const c of this.clients) {
      if (!c.spectator && (c.surface ?? "world") === "world" && sent.has(c.id)) commitRelayedPose(c);
    }
  }
  /** Recently departed range tracks keyed by actorId so leave/rejoin cannot reset kinematic range tracking (#344). */
  private departedRanges = new Map<string, RangeTrack>();
  saveDepartedRange(actorId: string, rt: RangeTrack): void {
    this.departedRanges.delete(actorId);
    this.departedRanges.set(actorId, { ...rt, at: [rt.at[0], rt.at[1], rt.at[2]], relayed: null, shown: null });
    if (this.departedRanges.size > 512) this.departedRanges.delete(this.departedRanges.keys().next().value!);
  }
  takeDepartedRange(actorId: string, now: number): RangeTrack | null {
    const rt = this.departedRanges.get(actorId);
    if (!rt) return null;
    this.departedRanges.delete(actorId);
    if (now - rt.ts > 120_000) return null;
    return rt;
  }

  /** Speech is arrival-only (PROTOCOL §5): the log keeps every say, people receive speech only for the time they were
   *  present, and only whoever holds the readChat permission (owners hold every one) reads it back past their arrival. */
  isAdmin(c: Client): boolean { return !!c.actorId && this.log.may(c.actorId, "readChat"); }
  /** The log seq at or below which this identity may not read a say back: null for an admin (no floor), else the
   *  earliest arrival among its connections here now; nobody here under it = Infinity (every say hidden). */
  sayFloor(actor: string): number | null {
    let floor = Infinity;
    for (const c of this.clients) if (c.actorId === actor) { if (this.isAdmin(c)) return null; if (Number.isInteger(c.arrivedSeq)) floor = Math.min(floor, c.arrivedSeq!); }
    return floor;
  }
  /** …for one connection (a connection with no identity: its own arrival). */
  sayFloorFor(c: Client): number | null {
    if (this.isAdmin(c)) return null;
    return c.actorId ? this.sayFloor(c.actorId) : (Number.isInteger(c.arrivedSeq) ? c.arrivedSeq! : Infinity);
  }
  private logHost(log: WorldLog) {
    return {
      broadcast: (msg: unknown) => this.broadcast(msg),
      broadcastEntries: (from: number, entries: any[], names: Record<string, string> | null) =>
        this.speechGate.broadcastEntries(from, entries, names, this.sight.prepare(entries)),
      broadcastPlay: () => this.broadcastPlay(),
      rightsChanged: () => { onRightsChanged(this); this.speechGate.onWorldRightsChanged(); this.resyncPlay(); },
      speechChanged: () => this.speechGate.onWorldSpeechChanged(),
      debug: (kind: string, detail: Record<string, unknown>) => this.debug(kind, detail),
      present: () => [...this.clients].filter((c) => !c.spectator && c.actorId && (c.surface ?? "world") === "world").map((c) => ({ id: c.actorId!, at: Array.isArray(c.lastPose?.p) ? c.lastPose!.p! : null, ...(Number.isFinite(c.lastPose?.yaw) ? { yaw: c.lastPose!.yaw as number } : {}) })),
      toActor: (actor: string, msg: unknown) => { const d = JSON.stringify(msg); let n = 0;
        for (const c of this.clients) if (c.actorId === actor && !c.spectator && (c.surface ?? "world") === "world") { try { c.ws.send(d); n++; } catch { } }
        return n > 0; },
      sayFloor: (actor: string) => this.sayFloor(actor),
      sayAudible: (actor: string | null, seq: number) => this.speechGate.sayAudible(actor, seq),
      scriptHearsSay: (st: any, sid: string, sponsor: string | null, actor: string) => this.speechGate.scriptHearsSay(st, sid, sponsor, actor),
      sayIsPrivate: (actor: string) => this.speechGate.sayIsPrivate(actor),
      bodyProfileOf: (actor: string) => {
        for (const c of this.clients) {
          if (!c.spectator && (c.surface ?? "world") === "world" && c.actorId === actor) {
            return { contacts: c.contacts ?? null, bounds: c.bounds ?? null, pose: c.lastPose ?? null };
          }
        }
        return null;
      },
      clearIncomingReaches: (target: string, from: string | null, limb: string | null) => this.clearIncomingReaches(target, from, limb),
      regateReaches: () => this.regateReaches(),
      resync: (why: string) => { for (const c of this.clients) try { c.ws.close?.(1012, why); } catch { } },
    };
  }

  constructor(name: string) {
    this.name = name;
    this.speechGate = new SpeechGate(this);
    if (!isWorldSaved(name)) throw new Error(`world "${name}" holds no log here (a world saved by the old protocol is translated once, in place: bun tools/world.ts translate <its name>)`);
    { const e = lookup(name);
      if (e.kind === "role-conflict") throw new Error(roleConflictVisitorText(name, e.ids));
      if (e.kind === "case-conflict") throw new Error(caseConflictOperatorText(name, e.siblings)); }   // §7 / case-conflict: not served, nothing deleted
    this.log = this.openLog();
    this.openSeq = this.log.snapSeq + 1;
    setSfuSpeechGate(this.name, (l, s) => this.speechGate.canHearVoice(l, s), (l, s, h) => this.speechGate.voiceRankOf(l, s, h));
    this.scripts = new WorldScripts(this.log);
    this.scripts.sync();
    this.wirePlayEngines();
    console.log(`[world:${name}] loaded — ${Object.keys(this.state.entities).length} things, seq ${this.log.seq}, `
      + `${Object.keys(this.poses).length} remembered poses`);
  }
  private openLog(): WorldLog {
    const log = new WorldLog(this.name);
    log.attach(this.logHost(log));
    log.live.presence.hides = (who: string, from: string) => { for (const c of this.clients) if (c.actorId === who && c.hides?.has(from)) return true; return false; };
    return log;
  }

  get state() { return this.log.state; }
  get recentSays() { return this.log.recentSays; }
  get poses() { return this.log.poses; }

  /** To everyone, or everyone but `sender`, whose doing the message then says it is (`byActor`: shared/hidden.js drops on it).
   *  `to`: only these. `skipSlow`: a passing sample, which a socket with a backlog does without (the next one says it all again). */
  broadcast(msg: any, sender?: Client, { skipSlow = false, to = null as ((c: Client) => boolean) | null } = {}) {
    if (sender?.actorId) msg = { ...msg, byActor: sender.actorId };
    const data = JSON.stringify(msg);
    // a frame that names things (holds, drag, drive) goes to each connection as its sight allows (server/sight.ts)
    for (const c of this.clients) { if (c === sender || (to && !to(c)) || (skipSlow && (c.ws.getBufferedAmount?.() ?? 0) > FRAME_SKIP_BUFFERED)) continue; const m = this.sight.frameFor(c, msg);
      if (m === msg) c.ws.send(data); else if (m) c.ws.send(JSON.stringify(m)); }
  }
  readHistory(opts: { before?: number; after?: number; limit?: number; verbs?: Set<string> | null; floor?: number | null; actor?: string | null }) {
    return this.log.readHistory(opts);
  }
  rememberPose(id: string, pose: unknown) { this.log.rememberPose(id, pose, settle); }

  /** Erase the world back to zero (server/world-log.ts resetWorld: archived beside it, founded again by the same owners);
   *  the fresh log replaces this one in place, so the people present rejoin the new world on their reload. Returns
   *  the archive directory. */
  resetWorld(): string {
    let arch: string;
    this.log.savePoses();   // the archive takes the places as they are now
    try { arch = resetWorld(this.log); } catch (e: any) { if (e?.logMoved) this.log.retire(WorldLog.HALF_RESET); throw e; }
    let opened = false;
    try {
      this.log.retire();
      this.scripts.disposeAll();
      this.speechGate.dispose();
      this.speechGate = new SpeechGate(this);
      this.log = this.openLog(); opened = true;
      this.scripts = new WorldScripts(this.log);
      this.scripts.sync();
      this.wirePlayEngines();
    } catch (e) { throw Object.assign(new Error(String((e as Error)?.message ?? e)), { resetDone: arch, opened, cause: e }); }
    return arch;
  }
}

export const worlds = new Map<string, World>();

/** Does this world exist (in memory, or on disk in exact case: worldDirNamed)? getWorld() opens, and throws on a miss.
 *  Exact-case only so a case-insensitive filesystem never opens a second authority over one log; creation/fork/translate
 *  use worldDirConflict to forbid case-only duplicates on every OS. */
export function worldExists(name: string): boolean {
  if (!WORLD_NAME_RE.test(name)) return false;
  return worlds.has(name) || worldDirNamed(name);
}
/** Is there a world directory spelled exactly `name`? A case-insensitive filesystem finds "commons" for "Commons", and a
 *  second World over one log is a second authority: a name is served in its own case only. */
export function worldDirNamed(name: string): boolean {
  if (!existsSync(join(WORLDS_DIR, name))) return false;
  const now = Date.now();
  if (now - dirsAt > 5000 || !dirs.has(name)) { try { dirs = new Set(readdirSync(WORLDS_DIR)); } catch { dirs = new Set(); } dirsAt = now; }
  return dirs.has(name);
}
let dirs = new Set<string>(), dirsAt = 0;

export function getWorld(name: string): World {
  if (!WORLD_NAME_RE.test(name)) throw new Error(`bad world name: ${name}`);
  let w = worlds.get(name);
  if (!w) { accessTrace("load", name); w = new World(name); worlds.set(name, w); }
  return w;
}

/** The world's authority clock (spec/PHYSICS.md §5.1): livehost's now(), never behind its log's last ts and never
 *  backwards, the clock that stamps entries' ts. Frames and clock replies carry it; wall time only for a world with no log. */
export const authorityNow = (w: any): number => { try { const t = w?.log?.live?.now?.(); if (typeof t === "number" && Number.isFinite(t)) return t; } catch {} return Date.now(); };

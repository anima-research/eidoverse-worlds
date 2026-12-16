import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { WORLDS_DIR } from "./config.ts";
import type { FrameRecorder } from "./frames.ts";
import { WorldLog, isWorldSaved, resetWorld } from "./worldlog.ts";
import { WorldScripts, type ScriptHost } from "./scripts.ts";
import type { HnSession } from "./auth.ts";
import { gateReach, reachHitsOf } from "./reachgate.ts";
import { LIMITS, WORLD_NAME_RE } from "./limits.ts";
import { accessTrace, lookup } from "./worldindex.ts";
import { collidedVisitorText, caseCollidedOperatorText } from "./collided.ts";
import { SpeechGate } from "./speech-gate.ts";
import { setSfuSpeechGate } from "./sfuadapter.ts";
export { worldDirConflict } from "./livehost.ts";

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
  declares?: string;   // a status the participant declared at join (PROTOCOL §6a: its own word, e.g. "agent" or "ai"); absent = undeclared. Never inferred
  auth?: HnSession;
  sub?: string;
  superseded?: boolean;
  sfuMuted?: boolean; sanctionKey?: string;
  tokenVerified?: boolean;
  trustedRenderer?: boolean;
  auxBound?: boolean;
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
  msgs: import("./msgrate.ts").MsgBucket;
  joins?: import("./msgrate.ts").MsgBucket;
  heldRejoin?: string;
  heldRejoinTimer?: ReturnType<typeof setTimeout>;
  verbQueue?: Promise<void>;
  queued?: number;
  arrivedSeq?: number;
  /** Last log seq delivered to this connection (#67): used to emit `after` when withheld says were skipped. */
  sentSeq?: number;
  /** Listener-side narrow-only hearing cap in metres (#67), presence-only, never logged. */
  earmuffsRadius?: number | null;
  speechStateKey?: string;
};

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
  /** Per-speaker monotonic caption rate buckets (#33), keyed by actorId ?? id so reconnects and voice legs share one budget. */
  private captionBuckets = new Map<string, { tokens: number; at: number }>();
  admitCaption(speakerKey: string, terminal: boolean, monoNow = performance.now()): boolean {
    if (this.captionBuckets.size > 64) {
      for (const [k, b] of this.captionBuckets) {
        const refilled = b.tokens + Math.max(0, (monoNow - b.at) / 1000) * LIMITS.CAPTION_RATE;
        if (refilled >= LIMITS.CAPTION_BURST && monoNow - b.at > 10_000) this.captionBuckets.delete(k);
      }
    }
    let b = this.captionBuckets.get(speakerKey);
    if (!b) { b = { tokens: LIMITS.CAPTION_BURST, at: monoNow }; this.captionBuckets.set(speakerKey, b); }
    b.tokens = Math.min(LIMITS.CAPTION_BURST, b.tokens + Math.max(0, (monoNow - b.at) / 1000) * LIMITS.CAPTION_RATE);
    b.at = monoNow;
    if (b.tokens < (terminal ? 0 : 1)) return false;
    b.tokens -= 1;
    return true;
  }
  /** Active streaming caption utterances per client (#33): supports multiple concurrent awaiting streams per turn
   *  (RFC-017 §4.5: `last: true` extends wait to CAPTION_CALL_WAIT_MS without aborting prior streams), auto-aborted on
   *  server watchdog or disconnect, and closed silently when the matching durable `say` commits to the world log. */
  private openStreams = new Map<Client, Map<number, ReturnType<typeof setTimeout>>>();
  /** Bounded per-speaker set of streaming utterance IDs opened on this world (#33 S7): a plain durable `say` may
   *  persist `utt` only when it matches a stream that speaker opened here within `[1, high + 16]` (consumed once). */
  private static readonly STREAM_UTT_WINDOW = 16;
  private openedStreamUtts = new Map<string, Set<number>>();
  private streamUttHigh = new Map<string, number>();
  private bumpStreamUttHigh(actor: string, utt: number): void {
    const high = this.streamUttHigh.get(actor) ?? 0;
    if (utt <= high) return;
    this.streamUttHigh.delete(actor);
    this.streamUttHigh.set(actor, utt);
    if (this.streamUttHigh.size > 256) {
      const oldest = this.streamUttHigh.keys().next().value;
      if (oldest !== undefined) this.streamUttHigh.delete(oldest);
    }
  }
  private recordOpenedStreamUtt(actor: string, utt: number): void {
    const high = this.streamUttHigh.get(actor) ?? 0;
    if (!Number.isSafeInteger(utt) || utt < 1 || utt > high + World.STREAM_UTT_WINDOW) return;
    this.bumpStreamUttHigh(actor, utt);
    let set = this.openedStreamUtts.get(actor);
    if (!set) {
      set = new Set<number>();
      this.openedStreamUtts.set(actor, set);
      if (this.openedStreamUtts.size > 64) {
        const oldest = this.openedStreamUtts.keys().next().value;
        if (oldest !== undefined) this.openedStreamUtts.delete(oldest);
      }
    }
    set.delete(utt);
    set.add(utt);
    if (set.size > 16) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
  }
  admitStreamUtt(actor: string, utt: number): boolean {
    const high = this.streamUttHigh.get(actor) ?? 0;
    if (!Number.isSafeInteger(utt) || utt < 1 || utt > high + World.STREAM_UTT_WINDOW) return false;
    const set = this.openedStreamUtts.get(actor);
    if (!set || !set.has(utt)) return false;
    set.delete(utt);
    if (!set.size) this.openedStreamUtts.delete(actor);
    this.bumpStreamUttHigh(actor, utt);
    return true;
  }
  trackCaptionStream(c: Client, utt: number, state: "streaming" | "aborted" | null, isLast = false): void {
    if (state === "streaming") {
      if (utt < 1) return;
      if (c.actorId) this.recordOpenedStreamUtt(c.actorId, utt);
      let map = this.openStreams.get(c);
      if (!map) { map = new Map(); this.openStreams.set(c, map); }
      const prev = map.get(utt);
      if (prev !== undefined) clearTimeout(prev);
      const waitMs = isLast ? LIMITS.CAPTION_CALL_WAIT_MS : LIMITS.CAPTION_IDLE_MS;
      const timer = setTimeout(() => this.abortCaptionStream(c, utt), waitMs);
      (timer as { unref?: () => void }).unref?.();
      map.delete(utt);
      map.set(utt, timer);
      if (map.size > 16) {
        const oldestUtt = map.keys().next().value as number | undefined;
        if (oldestUtt !== undefined) this.abortCaptionStream(c, oldestUtt);
      }
    } else if (state === "aborted") {
      const map = this.openStreams.get(c);
      if (!map) return;
      if (utt === 0) {
        for (const t of map.values()) clearTimeout(t);
        this.openStreams.delete(c);
      } else {
        const t = map.get(utt);
        if (t !== undefined) {
          clearTimeout(t);
          map.delete(utt);
          if (!map.size) this.openStreams.delete(c);
        }
      }
    }
  }
  /** Abort open streaming utterance(s) on watchdog timeout or client departure, routing through `speechGate` (never logged). */
  abortCaptionStream(c: Client, onlyUtt?: number): void {
    const map = this.openStreams.get(c);
    if (!map) return;
    if (onlyUtt !== undefined) {
      const t = map.get(onlyUtt);
      if (t === undefined) return;
      clearTimeout(t);
      map.delete(onlyUtt);
      if (!map.size) this.openStreams.delete(c);
      this.speechGate.broadcastCaption(c, { type: "caption", id: c.id, text: "", utt: onlyUtt, state: "aborted" });
      return;
    }
    const utts = [...map.keys()];
    for (const t of map.values()) clearTimeout(t);
    this.openStreams.delete(c);
    for (const u of utts) {
      this.speechGate.broadcastCaption(c, { type: "caption", id: c.id, text: "", utt: u, state: "aborted" });
    }
  }
  /** Close any open streaming utterance whose durable `say` just committed, so the watchdog timer never fires late. */
  closeCaptionStreamsForSays(entries: any[]): void {
    if (!this.openStreams.size) return;
    for (const e of entries) {
      if (e?.kind !== "say") continue;
      const bodyUtt = Number.isSafeInteger(e.body?.utt) ? e.body.utt : undefined;
      if (bodyUtt === undefined) continue;
      for (const [c, map] of [...this.openStreams]) {
        if (c.actorId !== e.actor) continue;
        const t = map.get(bodyUtt);
        if (t !== undefined) {
          clearTimeout(t);
          map.delete(bodyUtt);
          if (!map.size) this.openStreams.delete(c);
        }
      }
    }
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
      broadcastEntries: (from: number, entries: any[], names: Record<string, string> | null) => {
        this.closeCaptionStreamsForSays(entries);
        this.speechGate.broadcastEntries(from, entries, names);
      },
      rightsChanged: () => onRightsChanged(this),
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
      admitStreamUtt: (actor: string, utt: number) => this.admitStreamUtt(actor, utt),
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
      if (e.kind === "collided") throw new Error(collidedVisitorText(name, e.ids));
      if (e.kind === "case-collided") throw new Error(caseCollidedOperatorText(name, e.siblings)); }   // §7 / case-collision: not served, nothing deleted
    this.log = this.openLog();
    this.openSeq = this.log.snapSeq + 1;
    setSfuSpeechGate(this.name, (l, s) => this.speechGate.canHearVoice(l, s));
    this.scripts = new WorldScripts(this.log);
    this.scripts.sync();
    console.log(`[world:${name}] loaded — ${Object.keys(this.state.entities).length} things, seq ${this.log.seq}, `
      + `${Object.keys(this.poses).length} remembered poses`);
  }
  private openLog(): WorldLog {
    const log = new WorldLog(this.name);
    log.attach(this.logHost(log));
    return log;
  }

  get state() { return this.log.state; }
  get recentSays() { return this.log.recentSays; }
  get poses() { return this.log.poses; }

  broadcast(msg: unknown, except?: Client) {
    const data = JSON.stringify(msg);
    for (const c of this.clients) if (c !== except) c.ws.send(data);
  }
  readHistory(opts: { before?: number; after?: number; limit?: number; verbs?: Set<string> | null; floor?: number | null; actor?: string | null }) {
    return this.log.readHistory(opts);
  }
  rememberPose(id: string, pose: unknown) { this.log.rememberPose(id, pose, settle); }

  /** Erase the world back to zero (server/worldlog.ts resetWorld: archived beside it, founded again by the same owners);
   *  the fresh log replaces this one in place, so the people present rejoin the new world on their reload. Returns
   *  the archive directory. */
  resetWorld(): string {
    let arch: string;
    try { arch = resetWorld(this.log); } catch (e: any) { if (e?.logMoved) this.log.retire(WorldLog.HALF_RESET); throw e; }
    let opened = false;
    try {
      this.log.retire();
      this.scripts.disposeAll();
      for (const map of this.openStreams.values()) for (const t of map.values()) clearTimeout(t);
      this.openStreams.clear();
      this.openedStreamUtts.clear();
      this.speechGate.dispose();
      this.speechGate = new SpeechGate(this);
      this.log = this.openLog(); opened = true;
      this.scripts = new WorldScripts(this.log);
      this.scripts.sync();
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

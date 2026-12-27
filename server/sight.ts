// What each connection is sent of a world (shared/protocol/perceive.js, layer B): someone who may inspect gets the log as
// it is; anyone else gets only what they may perceive, with the proxies their body's simulation needs. A thing that
// becomes hidden or shown, or a person whose rights change, can't be fixed up by later ops (they can't add what was
// never sent, or take back what was), so that connection gets a fresh cut of the world instead: a `view` message, at
// most one per connection per VIEW_MS however many flips land in between.
import { enc } from "../shared/protocol/names.js";
import { opsOf } from "../shared/protocol/fold.js";
import { actorSeen, baseKinds, entryFor, flipsBetween, inspects, kindFor, levelFor, physicsFor, touchesSight, wireStateFor } from "../shared/protocol/perceive.js";
import { effectiveState } from "../shared/protocol/play.js";
import type { Client, World } from "./world.ts";
import { wireEntry } from "./world-log.ts";

type Any = any;
/** The pose fields that name a thing, each with where its id is: a seat (`seat.to`, a socket), a held thing pressed use
 *  on (`use.id`), a climbed route (`climb.host`). server/pose-check.ts lets these through; the client fills them. */
const POSE_THINGS: Record<string, (v: Any) => unknown> = { seat: (v) => v?.to, use: (v) => v?.id, climb: (v) => v?.host };
const namesThing = (p: Any) => !!p && typeof p === "object" && Object.keys(POSE_THINGS).some((k) => p[k] != null);
/** A pose without the fields naming a thing `sees` says no to (or that name nothing it can read); the same object when
 *  nothing goes. */
function poseSeen(p: Any, sees: (id: string) => boolean): Any {
  if (!namesThing(p)) return p;
  let out: Any = null;
  for (const [k, idOf] of Object.entries(POSE_THINGS)) { if (p[k] == null) continue; const id = idOf(p[k]); if (typeof id !== "string" || !sees(id)) delete (out ??= { ...p })[k]; }
  return out ?? p;
}
/** The model files a wire fold names (the join's geom follow-up: only what that connection was sent). */
export const modelsOf = (state: Record<string, Any>) => new Set<string>(Object.values<Any>(state ?? {}).map((e) => e?.c?.model?.v).filter((m) => typeof m === "string"));
/** How long flips gather before the fresh cuts go out: about one presence frame (~15 Hz). */
export const VIEW_MS = 66;

export class Sight {
  private base: Map<string, string> | null = null;
  /** connections owed a fresh cut, and the timer that sends them */
  private owed = new Set<Client>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** how many fresh cuts went out (a suite counts them) */
  stats = { views: 0 };
  constructor(private w: World) {}

  /** Does this connection inspect? An identity's resolved inspect permission here (perceive.js inspects); a
   *  connection with no identity never does. */
  inspects(c: Client): boolean { return !!c.actorId && inspects(this.w.log.rightsOf(c.actorId)); }
  private effectiveNow() { return effectiveState(this.w.log.live.state(), this.w.log.live.play ?? null); }
  private kinds(): Map<string, string> { return (this.base ??= baseKinds(this.effectiveNow())); }

  /** Refresh `Sight.base` when an off-log `w.play` write flips `disabled` or `collider.enabled`,
   *  and queue a fresh `view` cut (`66 ms` coalesce) for non-inspecting connections if visibility flipped. */
  onPlaySolidFlip(_id?: string): number {
    const before = this.kinds();
    const after = (this.base = baseKinds(this.effectiveNow()));
    const flips = flipsBetween(before, after);
    if (flips.length) {
      for (const c of this.w.clients) if (c.sightAll === false) this.owe(c);
    }
    return flips.length;
  }

  /** The join snapshot (server/world-log.ts clientSnapshot) as this connection is sent it: its fold, and its physics
   *  snapshot (perceive.js physicsFor), through the same rule as the log. */
  snapshotFor(c: Client, snap: Any): Any {
    c.sightAll = this.inspects(c);
    if (c.sightAll) return snap;
    const st = this.w.log.live.state(), base = this.kinds(), actor = c.actorId ?? null;
    const has = (id: string) => kindFor(base, id), ph = snap.physics, state = wireStateFor(st, base);
    const physics = physicsFor(ph, this.gets(), (id: string) => has(id) === "seen", (e: Any) => wireEntry(entryFor(e, actor, has, has, st)), modelsOf(state));
    return { ...snap, state, ...(ph !== undefined ? { physics } : {}), ...(snap.holds ? { holds: this.holdsFor(c, snap.holds) } : {}) };
  }

  /** The thing ids a connection may be told of in a frame beside the log (holds, drag, drive):
   *  the log's own rule (kindFor), so a thing it gets no op on is never named to it here either. null: every id. */
  private idsFor(c: Client): ((id: string) => boolean) | null { return this.inspects(c) ? null : this.gets(); }
  /** Is anything of this thing sent to a connection without inspect (kindFor)? The same for every such connection. */
  private gets(): (id: string) => boolean { const base = this.kinds(); return (id) => kindFor(base, id) !== undefined; }
  /** Who holds what, as this connection is told it: only things it gets on the log, and always what it holds itself (a
   *  thing hidden in your hand is still yours to put down). */
  holdsFor(c: Client, holds: Record<string, Any>): Record<string, Any> {
    const sees = this.idsFor(c); if (!sees) return holds;
    return Object.fromEntries(Object.entries(holds ?? {}).filter(([id, h]) => sees(id) || (!!c.actorId && h?.by === c.actorId)));
  }
  /** A frame beside the log as this connection is sent it, or null when it isn't (it names a thing the connection gets
   *  nothing of): holds, a builder's live drag and a hull's drive. Any other frame goes as it is. */
  frameFor(c: Client, msg: Any): Any | null {
    if (!msg || typeof msg !== "object") return msg;
    if (msg.type === "holds") { const h = this.holdsFor(c, msg.holds); return h === msg.holds ? msg : { ...msg, holds: h }; }
    if (msg.type === "drag" && msg.ops) { if (this.inspects(c)) return msg; const ops = this.valuesSeen(msg.ops); return ops.length || msg.end ? { ...msg, ops } : null; }
    if (msg.type === "drag" || msg.type === "drive") { const sees = this.idsFor(c); return !sees || sees(enc(String(msg.id))) ? msg : null; }
    return msg;
  }
  /** Values being dragged ([{id, comp, value}]) as a connection without inspect is told them: as the log would tell it the write. */
  private valuesSeen(ops: Any[]): Any[] {
    const base = this.kinds(), has = (id: string) => kindFor(base, id);
    return opsOf(entryFor({ kind: "change", op: "batch", body: { ops: ops.map((o) => ({ op: "set", ...o })) } }, null, has, has, this.w.log.live.state()))
      .filter((o: Any) => o.op === "set").map(({ id, comp, value }: Any) => ({ id, comp, value }));
  }
  /** This connection's per-thing access level ("none" | "see" | "inspect" | "edit", perceive.js levelFor). */
  levelFor(c: Client, id: string): "none" | "see" | "inspect" | "edit" {
    const st = this.w.log.live.state();
    const eff = c.actorId ? this.w.log.rightsOf(c.actorId) : null;
    return levelFor(st, eff, id, c.actorId ?? null);
  }
  /** Does this connection perceive this thing (inspects, or it is seen: not a proxy, not withheld)? A frame's words
   *  about a thing (a booth's label in speech-state) go only for these. */
  perceives(c: Client, id: string): boolean { return this.levelFor(c, id) !== "none"; }
  /** A person's pose as this connection is told it (the join's `present`): a seat, a held thing pressed use on, or a
   *  climbed route that names a thing it gets nothing of on the log goes, by the same rule as idsFor (proxies stay). */
  poseFor(c: Client, pose: Any): Any { const sees = this.idsFor(c); return sees ? poseSeen(pose, sees) : pose; }
  /** Poses (the frame broadcast) as every connection without inspect is told them. kindFor doesn't depend on who reads
   *  beyond inspect, so one copy serves them all; the same object when nothing goes. */
  posesSeen(poses: Record<string, Any>): Record<string, Any> {
    const sees = this.gets();
    let out: Record<string, Any> | null = null;
    for (const [id, p] of Object.entries(poses)) { const q = poseSeen(p, sees); if (q !== p) (out ??= { ...poses })[id] = q; }
    return out ?? poses;
  }

  /** Chat lines (the history message) as this connection is told them: a script speaking from a thing it can't perceive
   *  is the world. */
  chatFor(c: Client, lines: Any[]): Any[] {
    const sees = this.idsFor(c); if (!sees) return lines;
    const base = this.kinds(), seen = (id: string) => base.get(id) === "seen";
    return lines.map((l) => { const a = actorSeen(l?.actor, seen); if (a === l?.actor) return l; const { by: _, ...rest } = l; return { ...rest, actor: a }; });
  }

  /** Per connection, these fresh entries as it is sent them: the same array for someone who inspects, else each entry
   *  filtered (null = not sent: a fresh cut is on its way, and a say still goes). Call once per write, before sending. */
  prepare(entries: Any[]): (c: Client, wired: Any[]) => (Any | null)[] {
    const before = this.kinds();
    let after = before;
    if (entries.some((e) => { if (e?.kind !== "change") return false; try { return touchesSight(opsOf(e), before); } catch { return false; } })) {
      after = this.base = baseKinds(this.w.log.live.state());
      if (flipsBetween(before, after).length) for (const c of this.w.clients) if (c.sightAll === false) this.owe(c);
    }
    // filtered from the stored entries, not the wired ones: a request body's commitment needs its salt, which the wire
    // drops (an unsalted hash of a short body could be confirmed by guessing). Every viewer without inspection is sent
    // the same, except that their own request bodies go as their own (perceive.js entryFor)
    let shared: (Any | null)[] | null = null; const st = this.w.log.live.state();
    const was = (id: string) => kindFor(before, id), now = (id: string) => kindFor(after, id);
    const filtered = () => (shared ??= entries.map((e) => (e?.kind === "request" ? null : wireEntry(entryFor(e, null, was, now, st)))));
    const saysOnly = () => filtered().map((e, i) => (entries[i]?.kind === "say" ? e : null));
    return (c, wired) => {
      // owed a fresh cut, or rights that changed since its last one (a demotion, a grant that ran out): only says until
      // the cut goes; a connection that never had a snapshot takes its rights as they are now
      if (this.owed.has(c)) return saysOnly();
      const all = this.inspects(c);
      if (c.sightAll === undefined) c.sightAll = all;
      else if (all !== c.sightAll) { this.owe(c); return saysOnly(); }
      if (all) return wired;
      return entries.map((e, i) => (e?.kind === "request" ? wireEntry(entryFor(e, c.actorId ?? null, was, now)) : filtered()[i]));
    };
  }

  /** A connection leaves: nothing is owed it. */
  forget(c: Client) { this.owed.delete(c); }

  private owe(c: Client) {
    this.owed.add(c);
    this.timer ??= setTimeout(() => this.flush(), VIEW_MS);
  }
  /** Send every owed connection its fresh cut now. */
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const owed = [...this.owed]; this.owed.clear();
    for (const c of owed) { if (!this.w.clients.has(c)) continue;
      const snap = this.snapshotFor(c, this.w.log.clientSnapshot(c.actorId ?? ""));
      try { c.ws.send(JSON.stringify({ type: "view", ...snap })); } catch { }
      c.sentSeq = snap.seq; this.stats.views++; }
  }
}

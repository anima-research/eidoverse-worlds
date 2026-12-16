// What each connection is sent of a world (shared/protocol/perceive.js, layer B): someone who may inspect gets the log as
// it is; anyone else gets only what they may perceive, with the proxies their body's simulation needs. A thing that
// becomes hidden or shown, or a person whose rights change, can't be fixed up by later ops (they can't add what was
// never sent, or take back what was), so that connection gets a fresh cut of the world instead: a `view` message, at
// most one per connection per VIEW_MS however many flips land in between.
import { opsOf } from "../shared/protocol/fold.js";
import { actorSeen, baseKinds, entryFor, flipsBetween, inspects, kindFor, touchesSight, wireStateFor } from "../shared/protocol/perceive.js";
import type { Client, World } from "./world.ts";
import { wireEntry } from "./worldlog.ts";

type Any = any;
/** The pose fields that name a thing, each with where its id is: a seat (`seat.to`, a socket), a held thing pressed use
 *  on (`use.id`), a climbed route (`climb.host`). server/posecheck.ts lets these through; the client fills them. */
const POSE_THINGS: Record<string, (v: Any) => unknown> = { seat: (v) => v?.to, use: (v) => v?.id, climb: (v) => v?.host };
const namesThing = (p: Any) => !!p && typeof p === "object" && Object.keys(POSE_THINGS).some((k) => p[k] != null);
/** Does any of these poses carry a field that names a thing? The frame broadcast's fast path: when none does, every
 *  connection is sent the one shared frame. */
export const posesNameThings = (poses: Record<string, Any>): boolean => Object.values(poses).some(namesThing);
/** A pose without the fields naming a thing `sees` says no to (or that name nothing it can read); the same object when
 *  nothing goes. */
function poseSeen(p: Any, sees: (id: string) => boolean): Any {
  if (!namesThing(p)) return p;
  let out: Any = null;
  for (const [k, idOf] of Object.entries(POSE_THINGS)) { if (p[k] == null) continue; const id = idOf(p[k]); if (typeof id !== "string" || !sees(id)) delete (out ??= { ...p })[k]; }
  return out ?? p;
}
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

  /** Does this connection inspect? An identity's rights here (the inspect permission, build or editOthers); a
   *  connection with no identity never does. */
  inspects(c: Client): boolean { return !!c.actorId && inspects(this.w.log.rightsOf(c.actorId)); }
  private kinds(): Map<string, string> { return (this.base ??= baseKinds(this.w.log.live.state())); }

  /** The join snapshot (server/worldlog.ts clientSnapshot) as this connection is sent it: its fold, and the physics
   *  snapshot's flights (which bodies fly, and the launch entries that threw them), through the same rule as the log. */
  snapshotFor(c: Client, snap: Any): Any {
    c.sightAll = this.inspects(c);
    if (c.sightAll) return snap;
    const st = this.w.log.live.state(), base = this.kinds(), viewer = { all: false, actor: c.actorId ?? null };
    const has = (id: string) => kindFor(viewer, base, id), keep = (o: Any) => (o && typeof o === "object" ? Object.fromEntries(Object.entries(o).filter(([id]) => has(id))) : o);
    const ph = snap.physics;
    const physics = ph && typeof ph === "object" ? { ...ph, launched: keep(ph.launched),
      launches: Object.fromEntries(Object.entries(ph.launches ?? {}).map(([q, e]) => [q, wireEntry(entryFor(e, viewer, has, has, st))])),
      ...(ph.sim?.bodies ? { sim: { ...ph.sim, bodies: keep(ph.sim.bodies) } } : {}) } : ph;
    return { ...snap, state: wireStateFor(st, viewer, base), ...(ph !== undefined ? { physics } : {}), ...(snap.holds ? { holds: this.holdsFor(c, snap.holds) } : {}) };
  }

  /** The thing ids a connection may be told of in a frame beside the log (holds, drag, drive, the join's model files):
   *  the log's own rule (kindFor), so a thing it gets no op on is never named to it here either. null: every id. */
  private idsFor(c: Client): ((id: string) => boolean) | null {
    if (this.inspects(c)) return null;
    const base = this.kinds(), viewer = { all: false, actor: c.actorId ?? null };
    return (id) => kindFor(viewer, base, id) !== undefined;
  }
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
    if (msg.type === "drag" || msg.type === "drive") { const sees = this.idsFor(c); return !sees || sees(String(msg.id)) ? msg : null; }
    return msg;
  }
  /** The model files this connection's fold names (the join's geom follow-up): what wireStateFor sends it. */
  modelsFor(c: Client): Set<string> {
    const st = this.w.log.live.state(), out = new Set<string>();
    if (this.idsFor(c) === null) { for (const e of Object.values<Any>(st.entities)) if (typeof e?.c?.model === "string") out.add(e.c.model); return out; }
    for (const e of Object.values<Any>(wireStateFor(st, { all: false, actor: c.actorId ?? null }, this.kinds()))) { const m = e?.c?.model?.v; if (typeof m === "string") out.add(m); }
    return out;
  }
  /** Does this connection perceive this thing (inspects, or it is seen: not a proxy, not withheld)? A frame's words
   *  about a thing (a booth's label in speech-state) go only for these. */
  perceives(c: Client, id: string): boolean { return this.inspects(c) || kindFor({ all: false, actor: null }, this.kinds(), id) === "seen"; }
  /** A person's pose as this connection is told it (the join's `present`): a seat, a held thing pressed use on, or a
   *  climbed route that names a thing it gets nothing of on the log goes, by the same rule as idsFor (proxies stay). */
  poseFor(c: Client, pose: Any): Any { const sees = this.idsFor(c); return sees ? poseSeen(pose, sees) : pose; }
  /** Poses (the frame broadcast) as every connection without inspect is told them. kindFor doesn't depend on who reads
   *  beyond inspect, so one copy serves them all; the same object when nothing goes. */
  posesSeen(poses: Record<string, Any>): Record<string, Any> {
    const base = this.kinds(), viewer = { all: false, actor: null }, sees = (id: string) => kindFor(viewer, base, id) !== undefined;
    let out: Record<string, Any> | null = null;
    for (const [id, p] of Object.entries(poses)) { const q = poseSeen(p, sees); if (q !== p) (out ??= { ...poses })[id] = q; }
    return out ?? poses;
  }

  /** Chat lines (the history message) as this connection is told them: a script speaking from a thing it can't perceive
   *  is the world. */
  chatFor(c: Client, lines: Any[]): Any[] {
    const sees = this.idsFor(c); if (!sees) return lines;
    const base = this.kinds(), seen = (id: string) => base.get(id) === "seen";
    return lines.map((l) => { const a = actorSeen(l?.actor, seen); return a === l?.actor ? l : { ...l, actor: a }; });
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
    const viewer0 = { all: false, actor: null as string | null };
    const was = (id: string) => kindFor(viewer0, before, id), now = (id: string) => kindFor(viewer0, after, id);
    const filtered = () => (shared ??= entries.map((e) => (e?.kind === "request" ? null : wireEntry(entryFor(e, viewer0, was, now, st)))));
    const saysOnly = () => filtered().map((e, i) => (entries[i]?.kind === "say" ? e : null));
    return (c, wired) => {
      // owed a fresh cut, or rights that changed since its last one (a demotion, a grant that ran out): only says until
      // the cut goes; a connection that never had a snapshot takes its rights as they are now
      if (this.owed.has(c)) return saysOnly();
      const all = this.inspects(c);
      if (c.sightAll === undefined) c.sightAll = all;
      else if (all !== c.sightAll) { this.owe(c); return saysOnly(); }
      if (all) return wired;
      const viewer = { all: false, actor: c.actorId ?? null };
      return entries.map((e, i) => (e?.kind === "request" ? wireEntry(entryFor(e, viewer, was, now)) : filtered()[i]));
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

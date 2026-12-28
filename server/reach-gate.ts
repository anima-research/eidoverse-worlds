import { CONTACT_POINTS } from "../shared/contact.js";
import { DEFAULT_SPACE_M, namedPointClass, reachHitClass } from "../shared/protocol/consent.js";
import { clampBodyScale } from "../shared/presence-wire.js";
import { limbEnd, meetingLimb } from "../shared/reach-order.js";
import { isReachLimbName, MAX_REACH_LIMBS, normalizeReachTarget, REACH_LIMBS } from "../shared/reach-wire.js";
import { bodyBreakOf, bodyRangeOf, BODY_REACH, HAND_Y } from "../shared/protocol/phys-const.js";
import { worldToBodyLocal } from "../shared/rot.js";
import { bodyOf } from "../shared/socket-body.js";
import type { Client } from "./world.ts";
import { rangeDistBetween, rangeDistToPoint, rangePairOf } from "./range-track.ts";

type Cls = "near" | "touch" | "intimate";
type Hit = { tc: Client; cls: Cls; point: string | null; at?: number[] };

const DEFAULT_REACH_LIMBS: ReadonlySet<string> = new Set(REACH_LIMBS);
const fin3 = (p: unknown): p is number[] => Array.isArray(p) && p.length === 3 && p.every((n) => typeof n === "number" && Number.isFinite(n));
const bodyLeg = (o: Client) => !o.spectator && (o.surface ?? "world") === "world";
const sameBody = (c: Client, o: Client) => o === c || (!!c.actorId && o.actorId === c.actorId);
const spaceLocalOf = (o: Client) => {
  const m = o.world?.log && o.actorId ? o.world.log.consentSpaceOf(o.actorId) : DEFAULT_SPACE_M;
  return m / clampBodyScale(o.lastPose?.scale);
};
function frameToWorld(origin: readonly number[] | null, pose: any, local: number[]): number[] | null {
  if (!fin3(origin)) return null;
  const p = origin, l = local;
  const q = pose?.q;
  if (Array.isArray(q) && q.length === 4 && q.every((n: unknown) => typeof n === "number" && Number.isFinite(n))) {
    const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1, x = q[0] / n, y = q[1] / n, z = q[2] / n, w = q[3] / n;
    const cx = y * l[2] - z * l[1], cy = z * l[0] - x * l[2], cz = x * l[1] - y * l[0];
    const dx = y * cz - z * cy, dy = z * cx - x * cz, dz = x * cy - y * cx;
    return [p[0] + l[0] + 2 * (w * cx + dx), p[1] + l[1] + 2 * (w * cy + dy), p[2] + l[2] + 2 * (w * cz + dz)];
  }
  const yaw = Number(pose?.yaw) || 0, c = Math.cos(yaw), sn = Math.sin(yaw);
  return [p[0] + l[0] * c + l[2] * sn, p[1] + l[1], p[2] - l[0] * sn + l[2] * c];
}
/** `o`'s pose with what the relay knows besides: whether something plays on it still, and the clip of the seat it is on. */
export function poseNow(o: Client): Record<string, any> | null {
  const pose = o.lastPose as Record<string, any> | null | undefined; if (!pose) return null;
  const seat = pose.seat?.to, on = seat ? bodyOf(o.world?.log?.live?.state?.()?.entities?.[seat]?.c?.station) : null;
  return { ...pose, playing: Date.now() < (o.playingUntil ?? 0), ...(seat ? { clip: pose.seat.pose || typeof on?.pose !== "string" ? "seat" : on.pose } : {}) };
}
function bodiesAt(c: Client, pt: number[]): Hit[] {
  const out: Hit[] = [];
  for (const o of c.world?.clients ?? []) {
    const op = rangePairOf(o)?.shown ?? null;
    if (!bodyLeg(o) || sameBody(c, o) || !op) continue;
    const pose = poseNow(o), local = worldToBodyLocal(op, pt, pose);
    const cls = reachHitClass([0, 0, 0], local, o.bounds ?? null, spaceLocalOf(o), pose) as Cls | null;
    if (cls) out.push({ tc: o, cls, point: null, at: pt });
  }
  return out;
}
/** The world's range (@world.body-default.range), asked before consent so an answer out of range reads the same whatever
 *  `tc`'s gates. Measures the farther of each body's speed-bounded `tracked` and peer-visible `shown` positions so both
 *  must be in range. `held`: a drag under way, measured against the break distance instead (phys-const.js BODY_BREAK). */
export function rangeRefusal(c: Client, tc: Client, held = false): string | null {
  const bd = c.world?.log?.live?.state?.()?.entities?.["@world"]?.c?.["body-default"];
  const r = held ? bodyBreakOf(bd) : bodyRangeOf(bd);
  if (r == null) return null;
  const m = rangeDistBetween(rangePairOf(c), rangePairOf(tc));
  if (m == null) return `can't tell where you and ${tc.id} are yet — try again in a moment`;
  if (!Number.isFinite(m)) return `${tc.id} is too far away (this world's range is ${r} m) — get closer`;
  return m <= r ? null : `${tc.id} is ${m.toFixed(1)} m away (this world's range is ${r} m) — get closer`;
}
/** Why a limb isn't relayed: `code` is for the program, `why` (and a consent no's `fix`) for the person who reached. */
type No = { code: "consent" | "let-go" | "out-of-range" | "not-here" | "shape"; to?: string; class?: Cls; point?: string; why?: string; fix?: string };
/** What a leg was last told about one limb, and the try that was about (`n`: the reacher's own number for it). */
export type ReachTold = { aim: string; n?: number; verdict: string; /** let in only because their hand was held out */ meets?: boolean };
/** Answers about bare points one leg gets per window, a yes and a no alike: a no that came slower than a yes would be told by
 *  the wait. Answered every packet, a hand moved about would trace the edge of somebody's personal space in seconds. */
const POINT_ANSWERS = 4, POINT_MS = 15_000;
function pointAnswer(c: Client): boolean {
  const now = Date.now(), at = (c.reachPoints ??= []);
  while (at.length && now - at[0] >= POINT_MS) at.shift();
  return at.length < POINT_ANSWERS && !!at.push(now);
}
const legNamed = (c: Client, name: string) => [...(c.world?.clients ?? [])].find((o) => o.id === name && bodyLeg(o)) ?? null;

export type ReachHit = Hit;

/** The bodies a target rests on, or why there is no such place. A named point is on its owner, by its own class. Every target is
 *  also a place, whoever's frame it is given in, and whoever is at that place is touched too: a point an avatar's maker put
 *  beside the body (`at`, shared/contact.js) may lie on somebody else. */
function touched(c: Client, pose: any, t: any): Hit[] | string {
  if (t.who === undefined && t.space === undefined) return bodiesAt(c, t.p);
  const whose = t.who ?? t.space, me = whose === c.id || (t.who === undefined && whose === "self"), tc = me ? c : legNamed(c, whose);
  if (!tc) return `nobody called ${whose} is here`;
  const hits: Hit[] = [], theirs = me ? pose : tc.lastPose; let p = t.p;
  if (t.who !== undefined) {
    const np = namedPointClass(t.point, tc.contacts ?? CONTACT_POINTS); if (!np) return `${me ? "your" : `${tc.id}'s`} body has no ${t.point}`;
    if (!sameBody(c, tc)) hits.push({ tc, cls: np.cls as Cls, point: np.point });
    p = (tc.contacts as any)?.[np.point]?.at?.map((v: number) => v * clampBodyScale(theirs?.scale));
    if (!p) return hits;
  }
  const at = frameToWorld(rangePairOf(tc)?.shown ?? null, theirs, p);
  if (!at) return `the world doesn't know where ${me ? "you are" : `${tc.id} is`} yet`;
  return [...hits, ...bodiesAt(c, at).filter((h) => t.who === undefined || (h.tc !== tc && h.cls !== "near"))];
}

/** Which bodies each valid limb in `pose.reach` currently touches (direct body/named hits, excluding `near` keep-away buffers). */
export function reachHitsOf(c: Client, pose: Record<string, unknown> | null | undefined): Map<string, Hit[]> {
  const out = new Map<string, Hit[]>();
  const bag = pose?.reach as Record<string, any> | null | undefined;
  if (!bag || typeof bag !== "object" || Array.isArray(bag)) return out;
  const allowed = c.reachLimbs ?? DEFAULT_REACH_LIMBS;
  let seen = 0;
  for (const limb of Object.keys(bag)) {
    if (!isReachLimbName(limb) || !allowed.has(limb) || seen >= MAX_REACH_LIMBS) continue;
    seen++;
    const t = normalizeReachTarget(bag[limb]?.t);
    const at = t ? touched(c, pose, t) : "", hits = typeof at === "string" ? [] : at.filter((h) => h.cls !== "near");
    if (hits.length) out.set(limb, hits);
  }
  return out;
}

/** Is `h` a hand that's held out to `c`'s `limb`? Reaching for somebody's hand says yes to that hand, until they turn touch off:
 *  then only a hand held out anew does. */
function heldOut(c: Client, limb: string, t: any, h: Hit): boolean {
  if (h.cls !== "touch" || h.point === null) return false;
  const limbAt = (who: string, point: string) => limbEnd(point, (who === c.id ? c : h.tc).contacts ?? CONTACT_POINTS);
  return !!meetingLimb(c.id, limb, t, (_who: string, theirs: string) =>
    h.tc.stopped?.has(theirs) && h.tc.stopped.get(theirs) === h.tc.reachTold?.get(theirs)?.aim ? undefined : (h.tc.lastPose as any)?.reach?.[theirs]?.t, limbAt);
}

/** Why the relay may not show `limb` resting on `h`, or null when it may. Range comes before consent, so an answer out of
 *  range reads the same whatever that body's gates. */
function noTo(c: Client, h: Hit, limb: string, quiet: boolean, by: { meets: boolean }): No | null {
  const world = c.world, log = world?.log, to = h.tc.actorId, on = { ...(to ? { to } : {}), ...(h.point ? { point: h.point } : {}) };
  if (!log || !c.actorId || !to) return { code: "not-here", why: "the world can't tell yet whose body that is" };
  if (world?.reachBlockedByBarrier?.(c, to, limb)) return { code: "let-go", ...on };
  if (h.cls !== "near") {
    const far = rangeRefusal(c, h.tc);
    if (far) return { code: "out-of-range", ...on, why: far };
  } else if (bodyRangeOf(log.live?.state?.()?.entities?.["@world"]?.c?.["body-default"]) != null) {
    const from = rangePairOf(c), sc = clampBodyScale(c.lastPose?.scale);
    const d = from && rangePairOf(h.tc) && h.at ? rangeDistToPoint(from, h.at, HAND_Y * sc) : null;
    if (d == null || !Number.isFinite(d) || d > (BODY_REACH + 0.5) * sc) return { code: "out-of-range", why: "that point is too far from you" };
  }
  const met = !!c.reachTold?.get(limb)?.meets;   // it was let in by a hand held out: when that hand goes, they let go, and nobody was refused
  const v = log.reachAdmits(c.actorId, to, h.cls, { quiet: quiet || met, meets: by.meets });
  by.meets = v.ok && v.consent === "held out";
  return v.ok ? null : met ? { code: "let-go", ...on } : { code: "consent", ...on, class: h.cls, why: v.reason, fix: v.fix };
}

/** Takes out of `pose.reach` (in place) every limb that may not be shown, and tells the reacher what became of each limb
 *  whenever that changes: `reach-shown`, `reach-refused` (`code` says which kind of no) or `reach-revoked` (they let go of it).
 *  A new try (another `n`, or for a reach without one another aim) is always answered, so nobody has to read an answer out of
 *  silence; about a bare point the answer may wait (POINT_ANSWERS). A reach without `n` comes from a client that knows no yes and
 *  takes every `reach-refused` for a consent no, so it hears nothing else. Then tells the authority which bodies a relayed limb
 *  rests on: a touch on record ends on the first packet without its hand (an absent reach is "nobody is reaching", reach-
 *  wire.js).
 *
 *  `quiet`: the server judging a standing pose again (a gate closed, someone moved), not a packet the reacher sent: a limb
 *  that no longer may rest is taken out and its reacher told, but no attempt is recorded, no touch record is let go, and
 *  no target-side barrier is lifted here. */
export function gateReach(c: Client, pose: Record<string, unknown>, { quiet = false } = {}): void {
  const world = c.world, log = world?.log, aimed = new Set<string>(), rawLimbs = new Set<string>(), news: Record<string, unknown>[] = [];
  const before = c.reachTold, told: Map<string, ReachTold> = quiet && before ? before : new Map();
  const finish = () => {
    if (!quiet) { c.reachTold = told; world?.pruneReachBarriers?.(c, rawLimbs);
      for (const [limb, aim] of c.stopped ?? []) if (told.get(limb)?.aim !== aim) c.stopped!.delete(limb); }
    if (log && c.actorId && !quiet) log.reachLetGo(c.actorId, aimed);
    if (news.length) try { c.ws.send(JSON.stringify({ type: "body-inbox", world: world?.name, messages: news })); } catch { /* gone */ }
  };
  const bag = pose.reach as Record<string, any> | null | undefined;
  if (bag == null) return finish();
  if (typeof bag !== "object" || Array.isArray(bag)) { delete pose.reach; return finish(); }
  const allowed = c.reachLimbs ?? DEFAULT_REACH_LIMBS;
  let seen = 0;
  for (const limb of Object.keys(bag)) {
    const valid = isReachLimbName(limb), mine = valid && allowed.has(limb);
    if (!valid || (mine ? seen : told.size) >= MAX_REACH_LIMBS) { delete bag[limb]; continue; }
    if (mine) { seen++; rawLimbs.add(limb); }
    const t = normalizeReachTarget(bag[limb]?.t), at = mine && t ? touched(c, pose, t) : null;
    // a standing pose is the relay's own copy, without the sender's `n`: it is still the try that was last answered
    const last = before?.get(limb), n = Number.isSafeInteger(bag[limb]?.n) ? bag[limb].n as number : undefined;
    const now: ReachTold = quiet && last ? { ...last } : { aim: n !== undefined ? `#${n}` : JSON.stringify(t), n, verdict: "" };
    // a hand let in by an open gate goes when the gate shuts, even if theirs is still out: they said stop
    const byGate = last?.aim === now.aim && last.verdict === "shown" && !last.meets;
    let no: No | null = null; const by = { meets: false };
    if (!mine) no = { code: "shape", why: `your body has no limb called ${limb}` };
    else if (at === null) no = { code: "shape", why: "the reach names nothing to aim at" };
    else if (typeof at === "string") no = { code: "not-here", why: at };
    else for (const h of at) { by.meets = !byGate && heldOut(c, limb, t, h); if ((no = noTo(c, h, limb, quiet, by))) break; }

    now.verdict = no ? `${no.code} ${no.to ?? ""}` : "shown"; now.meets = !no && by.meets;
    told.set(limb, now);
    if (quiet ? last && last.verdict !== now.verdict : last?.aim !== now.aim || last.verdict !== now.verdict) {
      const heard = now.n !== undefined || no?.code === "consent" || no?.code === "let-go";
      if (heard && t && (t.who === undefined || t.who === c.id) && !pointAnswer(c)) {   // said by a later packet, as it stands then
        told.set(limb, last?.aim === now.aim ? last : { ...now, verdict: "" });
      } else if (heard) {
        const about = { limb, ...(now.n !== undefined ? { n: now.n } : {}) };
        news.push(!no ? { type: "reach-shown", ...about }
          : no.code === "let-go" ? { type: "reach-revoked", by: no.to, ...about, ...(no.point ? { point: no.point } : {}) }
          : { type: "reach-refused", ...about, ...no });
      }
    }
    if (no) { delete bag[limb]; continue; }
    delete bag[limb].n;   // between the reacher and the relay
    const hits = at as Hit[];
    if (t!.who !== undefined && hits[0]?.point) bag[limb].t = { ...t, point: hits[0].point };
    for (const h of hits) if (h.cls !== "near" && h.tc.actorId) aimed.add(h.tc.actorId);
  }
  if (!Object.keys(bag).length) delete pose.reach;
  finish();
}

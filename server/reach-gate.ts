import { CONTACT_POINTS } from "../shared/contact.js";
import { DEFAULT_SPACE_M, namedPointClass, reachHitClass } from "../shared/protocol/consent.js";
import { clampBodyScale } from "../shared/presence-wire.js";
import { isReachLimbName, MAX_REACH_LIMBS, normalizeReachTarget, REACH_LIMBS } from "../shared/reach-wire.js";
import { bodyBreakOf, bodyRangeOf, BODY_REACH, HAND_Y } from "../shared/protocol/phys-const.js";
import { worldToBodyLocal } from "../shared/rot.js";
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
function bodiesAt(c: Client, pt: number[]): Hit[] {
  const out: Hit[] = [];
  for (const o of c.world?.clients ?? []) {
    const op = rangePairOf(o)?.shown ?? null;
    if (!bodyLeg(o) || sameBody(c, o) || !op) continue;
    const local = worldToBodyLocal(op, pt, o.lastPose);
    const cls = reachHitClass([0, 0, 0], local, o.bounds ?? null, spaceLocalOf(o)) as Cls | null;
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
const legNamed = (c: Client, name: string) => [...(c.world?.clients ?? [])].find((o) => o.id === name && bodyLeg(o)) ?? null;

export type ReachHit = Hit;

function touched(c: Client, pose: any, t: any): Hit[] | null {
  if (t.who !== undefined) {
    if (t.who === c.id) return [];
    const tc = legNamed(c, t.who); if (!tc) return null;
    if (sameBody(c, tc)) return [];
    const np = namedPointClass(t.point, tc.contacts ?? CONTACT_POINTS); if (!np) return null;
    return [{ tc, cls: np.cls as Cls, point: np.point }];
  }
  if (t.space === undefined) return bodiesAt(c, t.p);
  if (t.space === "self" || t.space === c.id) {
    const at = frameToWorld(rangePairOf(c)?.shown ?? null, pose, t.p);
    return at ? bodiesAt(c, at) : null;
  }
  const tc = legNamed(c, t.space); if (!tc) return null;
  if (sameBody(c, tc)) return [];
  const local = worldToBodyLocal([0, 0, 0], t.p, { scale: tc.lastPose?.scale });
  const at = frameToWorld(rangePairOf(tc)?.shown ?? null, tc.lastPose, t.p);
  const cls = reachHitClass([0, 0, 0], local, tc.bounds ?? null, spaceLocalOf(tc)) as Cls | null;
  const own: Hit[] = cls ? [{ tc, cls, point: null, ...(at ? { at } : {}) }] : [];
  return at ? [...own, ...bodiesAt(c, at).filter((h) => h.tc !== tc && !sameBody(tc, h.tc))] : own;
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
    const hits = t ? touched(c, pose, t)?.filter((h) => h.cls !== "near") : null;
    if (hits?.length) out.set(limb, hits);
  }
  return out;
}

/** Takes out of `pose.reach` (in place) every limb aimed at a body out of range, cleared by a target-side barrier, or
 *  that hasn't consented to it. Then tells the authority which bodies a relayed limb rests on: a touch on record ends
 *  on the first packet without its hand (an absent reach is "nobody is reaching", reach-wire.js).
 *
 *  `quiet`: the server re-holding a standing pose to the tables (after a request), not a packet the reacher sent: a limb that
 *  no longer may rest is taken out without a refusal said or an attempt recorded, no touch record is let go, and no
 *  target-side barrier is lifted here.
 *
 *  Every new try that is refused is answered, however soon after the last (an agent's door reads silence as a yes); a reach
 *  that is only sent again is answered once per REACH_NOTE_MS. */
export function gateReach(c: Client, pose: Record<string, unknown>, { quiet = false } = {}): void {
  const world = c.world, log = world?.log, aimed = new Set<string>(), rawLimbs = new Set<string>(), tried = new Map<string, string>();
  const finish = () => {
    if (!quiet) c.reachTried = tried;
    if (!quiet) world?.pruneReachBarriers?.(c, rawLimbs);
    if (log && c.actorId && !quiet) log.reachLetGo(c.actorId, aimed);
  };
  const bag = pose.reach as Record<string, any> | null | undefined;
  if (bag == null) return finish();
  if (typeof bag !== "object" || Array.isArray(bag)) { delete pose.reach; return finish(); }
  const allowed = c.reachLimbs ?? DEFAULT_REACH_LIMBS;
  let seen = 0;
  for (const limb of Object.keys(bag)) {
    if (!isReachLimbName(limb) || !allowed.has(limb) || seen >= MAX_REACH_LIMBS) { delete bag[limb]; continue; }
    seen++;
    rawLimbs.add(limb);
    const t = normalizeReachTarget(bag[limb]?.t);
    const aim = JSON.stringify(t), anew = c.reachTried?.get(limb) !== aim;
    tried.set(limb, aim);
    const hits = t ? touched(c, pose, t) : null;
    if (!hits) { delete bag[limb]; continue; }
    let admitted = true;
    for (const h of hits) {
      if (h.tc.actorId && world?.reachBlockedByBarrier?.(c, h.tc.actorId, limb)) { delete bag[limb]; admitted = false; break; }
      if (h.cls !== "near") {
        if (rangeRefusal(c, h.tc)) { delete bag[limb]; admitted = false; break; }
      } else {
        const bd = world?.log?.live?.state?.()?.entities?.["@world"]?.c?.["body-default"];
        if (bodyRangeOf(bd) != null) {
          const from = rangePairOf(c), b = rangePairOf(h.tc);
          if (!from || !b) { delete bag[limb]; admitted = false; break; }
          const sc = clampBodyScale(c.lastPose?.scale);
          const d = h.at ? rangeDistToPoint(from, h.at, HAND_Y * sc) : null;
          if (d == null || !Number.isFinite(d) || d > (BODY_REACH + 0.5) * sc) {
            delete bag[limb]; admitted = false; break;
          }
        }
      }
      const v = log && c.actorId && h.tc.actorId ? log.reachAdmits(c.actorId, h.tc.actorId, h.cls, { point: h.point, limb, quiet, anew }) : { ok: false };
      if (!v.ok) { delete bag[limb]; admitted = false; break; }
    }
    if (admitted) {
      if (t!.who !== undefined && hits[0]?.point && bag[limb]?.t && typeof bag[limb].t === "object") {
        bag[limb].t = { ...t, point: hits[0].point };
      }
      for (const h of hits) if (h.cls !== "near" && h.tc.actorId) aimed.add(h.tc.actorId);
    }
  }
  if (!Object.keys(bag).length) delete pose.reach;
  finish();
}

import { evalWholeMotion, openPose, qMul, qApply, qAxisAngle, yawOfQuat } from "../shared/motioneval.js";
import { seatGateCore, applySeatCorrection } from "../shared/seatcore.js";

export type EffectiveView = {
  /** The folded entity, or undefined when `id` is not a thing (a body, or unknown). */
  entity(id: string): { pos: number[]; yaw?: number; scale?: number; scale3?: number[]; q?: number[]; comp?: Record<string, any> } | undefined;
  /** The live mount record for `id` (thing OR body), or undefined when unmounted. A body's seat is a socket entity
   *  ({to: <socket id>}); a thing's mount is its fold parent (offset/q local to it). */
  mount(id: string): { to: string; offset?: number[]; yaw?: number; q?: number[] } | undefined;
  /** The SERVER-JUDGED seat verdict for this body's avatar (as /avatars serves it). Absent reads as "no profile":
   *  this module never defaults or rederives a contact. */
  seatVerdict?(id: string): { pose?: string; status: string; contactY?: number; refusal?: string; which?: string } | undefined;
  /** A seated BODY's chosen size (presence `pose.scale`, clamped; absent = 1) —
   *  the browser's occupantScalar input (occupants.js: root scale × avatar.bodyScale()).
   *  Absent method reads as 1. */
  occupantScale?(id: string): number;
};

export type Effective =
  | { ok: true; pos: [number, number, number]; yaw: number;
      quat: [number, number, number, number]; scale: number;
      /** the per-axis scale a stretched link carries (a uniform one: three of `scale`) */
      scale3: [number, number, number];
      /** the motion type of the nearest moving link, or null when the chain stands still */
      moving: string | null;
      /** seated BODIES only: whether the profile correction is applied, or why not */
      seat?: { state: "profiled" | "approximate"; reason?: string };
      /** a turned mount on an unequally stretched parent (here or up the chain): the true shape is a shear, so `scale3` is
       *  its diagonal (approximate); pos and quat are exact */
      sheared?: true;
      /** the exact 3×3 linear part (rows) of a mounted link's frame, shear included: what a descendant's offset goes through */
      lin?: number[][] }
  | { ok: false; why: string; link: string };

const fin3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const fin4 = (v: unknown): v is [number, number, number, number] =>
  Array.isArray(v) && v.length === 4 && v.every(Number.isFinite);
const scale3Of = (e: { scale?: number; scale3?: number[] }, s: number): [number, number, number] =>
  fin3(e.scale3) ? [e.scale3[0], e.scale3[1], e.scale3[2]] : [s, s, s];

const linQS = (q: number[], s: number[]): number[][] => { const c = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((v) => qApply(q, v));
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => c[j][i] * s[j])); };
const mulM = (A: number[][], B: number[][]) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const applyM = (M: number[][], v: number[]): [number, number, number] => [0, 1, 2].map((i) => M[i][0] * v[0] + M[i][1] * v[1] + M[i][2] * v[2]) as [number, number, number];

const DEFAULT_OFFSET: [number, number, number] = [0, 0, 0];
/** Marks a refusal on a part-riding socket, so partHint can tell the agent that retrying won't help. */
export const PART_UNAVAILABLE = "part geometry unavailable here";
export const partHint = (why: string) => (why.includes(PART_UNAVAILABLE)
  ? "; asking again won't change that (this door can't place a model's parts), but a point near it will: face {x, z} or move {to: [x, z]} at coordinates beside it"
  : "");
const socketOf = (e: { comp?: Record<string, any> } | undefined) => {
  const s = e?.socket; return s && typeof s === "object" && !Array.isArray(s) ? s : undefined; };

type Swing = { ok: true; pos: number[]; quat: number[]; yaw: number; rot: boolean; moving: string | null } | { ok: false; why: string };
const ownSwing = (e: any, base: { pos: number[]; yaw: number; q?: number[] }, s3: number[], nowMs: number): Swing | null => {
  const pv = e?.pivot?.pos; const pivot = Array.isArray(pv) && pv.length === 3 ? pv : null;
  const motion = e?.motion;
  if (motion && motion.type != null) {
    const r = evalWholeMotion({ ...base, ...(pivot ? { pivot: pivot.map((v: number, i: number) => v * s3[i]) } : {}) }, motion, nowMs);
    if (!r.ok) return { ok: false, why: r.why };
    return { ok: true, pos: r.pos, quat: r.quat, yaw: r.yaw, rot: !!r.rot, moving: typeof motion.part !== "string" ? String(motion.type) : null };
  }
  const o = e?.openable;
  if (!o || typeof o !== "object" || Array.isArray(o) || o.open !== true || typeof o.part === "string" || e.livePose) return null;
  const p = openPose(base, o, 1, pivot ?? [0, 0, 0], s3);
  if (!fin3(p.pos) || !fin4(p.q)) return { ok: false, why: "openable produced a non-finite transform" };
  return { ok: true, pos: p.pos, quat: p.q, yaw: yawOfQuat(p.q), rot: true, moving: null };
};

export function effectiveWorldTransform(
  id: string, view: EffectiveView, nowMs: number, maxDepth = 8,
): Effective {
  return resolve(id, view, nowMs, maxDepth, new Set());
}

function resolve(id: string, view: EffectiveView, nowMs: number, depth: number, seen: Set<string>): Effective {
  if (seen.has(id)) return { ok: false, why: `mount cycle (${[...seen, id].join(" → ")})`, link: id };
  if (depth <= 0) return { ok: false, why: "mount chain deeper than supported", link: id };
  seen.add(id);

  const e = view.entity(id);
  const m = view.mount(id);

  const ownSock = socketOf(e);
  if (ownSock && typeof ownSock.part === "string")
    return { ok: false, why: `socket "${ownSock.name}" rides part "${ownSock.part}" of ${m?.to ?? "its host"} — ${PART_UNAVAILABLE}`, link: m?.to ?? id };

  if (m) {
    if (!m.to || m.to === id) return { ok: false, why: "malformed mount (no parent)", link: id };
    const parent = resolve(m.to, view, nowMs, depth - 1, seen);
    if (!parent.ok) return parent;


    const isBody = !e;
    const rawOff = m.offset ?? DEFAULT_OFFSET;
    if (!fin3(rawOff)) return { ok: false, why: "non-finite mount/socket offset", link: id };
    const rawYaw = m.yaw ?? 0;
    if (!Number.isFinite(rawYaw)) return { ok: false, why: "non-finite mount/socket yaw", link: id };
    const rawQ = Array.isArray(m.q) && m.q.length === 4 ? m.q : null;
    if (rawQ && !rawQ.every(Number.isFinite)) return { ok: false, why: "non-finite mount rotation", link: id };
    const ownScale = e?.scale ?? 1;
    if (!Number.isFinite(ownScale)) return { ok: false, why: "non-finite scale", link: id };
    const own3 = e ? scale3Of(e, ownScale) : [1, 1, 1];
    let off: number[] = rawOff, localQ = rawQ ?? qAxisAngle([0, 1, 0], rawYaw), moving = parent.moving;
    if (!isBody) {
      const sw = ownSwing(e, { pos: rawOff, yaw: rawYaw, q: localQ }, own3, nowMs);
      if (sw && !sw.ok) return { ok: false, why: sw.why, link: id };
      if (sw) { off = sw.pos; if (sw.rot) localQ = sw.quat; moving = sw.moving ?? parent.moving; }
    }

    const PL = parent.lin ?? linQS(parent.quat, parent.scale3);
    const d = applyM(PL, off);
    let pos: [number, number, number] = [parent.pos[0] + d[0], parent.pos[1] + d[1], parent.pos[2] + d[2]];
    let seat: { state: "profiled" | "approximate"; reason?: string } | undefined;
    if (isBody) {
      const station = (view.entity(m.to) as any)?.station;
      const g = seatGateCore({ sock: station, verdict: view.seatVerdict?.(id), pose: typeof (station?.anim ?? station?.pose) === "string" ? (station.anim ?? station.pose) : "sitchair" });
      if (g.apply) {
        const rs = view.occupantScale?.(id) ?? 1;
        const c = applySeatCorrection(pos, g.contactY, Number.isFinite(rs) && rs > 0 ? rs : 1);
        if (c) { pos = c as [number, number, number]; seat = { state: "profiled" }; }
        else seat = { state: "approximate", reason: "non-finite correction" };
      } else seat = { state: "approximate", reason: g.reason };
    }
    const quat = qMul(parent.quat, localQ) as [number, number, number, number];
    const yaw = yawOfQuat(quat);
    if (!fin3(pos) || !Number.isFinite(yaw)) return { ok: false, why: "composed transform is non-finite", link: id };
    const ax = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((v) => qApply(localQ, v));
    const sp = (i: number, j: number) => ax[i][0] * ax[j][0] * parent.scale3[0] + ax[i][1] * ax[j][1] * parent.scale3[1] + ax[i][2] * ax[j][2] * parent.scale3[2];
    const big = Math.max(...parent.scale3.map(Math.abs));
    const sheared = !!e && [[0, 1], [0, 2], [1, 2]].some(([i, j]) => Math.abs(sp(i, j)) > 1e-6 * big);
    const scale3: [number, number, number] = [sp(0, 0) * own3[0], sp(1, 1) * own3[1], sp(2, 2) * own3[2]];
    if (!fin3(scale3)) return { ok: false, why: "non-finite scale", link: id };
    const lin = mulM(PL, linQS(localQ, own3));
    return { ok: true, pos, yaw, quat, scale: parent.scale * ownScale, scale3, moving, ...(seat ? { seat } : {}), ...(sheared || parent.sheared ? { sheared: true } : {}), lin };
  }

  if (!e) return { ok: false, why: "unknown id (not a thing, and not mounted)", link: id };
  if (!fin3(e.pos)) return { ok: false, why: "non-finite folded position", link: id };
  const yaw0 = e.yaw ?? 0;
  const scale = e.scale ?? 1;
  if (!Number.isFinite(yaw0) || !Number.isFinite(scale)) return { ok: false, why: "non-finite folded transform", link: id };
  const scale3 = scale3Of(e, scale);
  if (!fin3(scale3)) return { ok: false, why: "non-finite folded transform", link: id };

  const sw = ownSwing(e, { pos: e.pos, yaw: yaw0, ...(fin4(e.q) ? { q: e.q } : {}) }, scale3, nowMs);
  if (sw && !sw.ok) return { ok: false, why: sw.why, link: id };
  if (sw) return { ok: true, pos: sw.pos as [number, number, number], yaw: sw.yaw,
    quat: sw.quat as [number, number, number, number], scale, scale3, moving: sw.moving };

  const leased = fin4(e.livePose?.q) ? e.livePose.q as [number, number, number, number] : null;
  const stored = fin4(e.q) ? [e.q[0], e.q[1], e.q[2], e.q[3]] as [number, number, number, number] : null;
  const q0 = leased ?? stored ?? qAxisAngle([0, 1, 0], yaw0) as [number, number, number, number];
  return { ok: true, pos: [e.pos[0], e.pos[1], e.pos[2]], yaw: leased || stored ? yawOfQuat(q0) : yaw0,
    quat: q0, scale, scale3, moving: e.livePose ? "leased" : null };
}

import { solidOff } from '../../shared/protocol/sim-layer.js';
import { qNorm, qFromYaw, qRotate } from '../../shared/rot.js';
import { scale3 } from '../../shared/scale3.js';

/** How near the circle around a model's footprint has to come to the body to matter (m, across the ground). */
export const NEAR = 16;

/** Whether a tracked model still has initial arrival work pending (stand-in load/residency or queued collider tail).
 *  Once realized and fitted, fetching another tier stays arrived because its collider already stands. */
export function stillArriving(t, obj, { tailPending = false, resident = false, backingOff = false } = {}) {
  if (!t || t.kind !== 'model') return false;
  if (tailPending) return true;
  const standIn = obj === null || Boolean(obj?.userData?.placeholder);
  if (t.loading) return standIn;
  return standIn && resident && !backingOff;
}

/** A placed value as the realizer renders it: three.js takes a numeric string
 *  as its number. Absent or empty is NaN. */
const num = (v) => (v == null || v === '' ? NaN : Number(v));

/** Ground-plane bounding circle { x, z, r } for a model at its WORLD pose (parent chain folded) using geom.bbox.
 *  Returns r: Infinity until geom.bbox.size and finite pos are available, so unknown models cannot be ruled out. */
export function footprintOf(pose, geom) {
  const [px, , pz] = Array.isArray(pose?.pos) ? pose.pos.map(num) : [NaN, NaN, NaN];
  const b = geom?.bbox;
  if (!Number.isFinite(px) || !Number.isFinite(pz) || !Array.isArray(b?.size)) return { x: px, z: pz, r: Infinity };
  const yw = num(pose.yaw);
  const q = qNorm(pose.q) ?? qFromYaw(Number.isFinite(yw) ? yw : 0);
  const s = scale3(pose.scale).map((v) => (num(v) > 0 ? num(v) : 1));
  const size = [0, 1, 2].map((i) => num(b.size[i]) || 0);
  const c = Array.isArray(b.center) ? [0, 1, 2].map((i) => num(b.center[i]) || 0) : [0, size[1] / 2, 0];
  const at = (v) => qRotate(q, [v[0] * s[0], v[1] * s[1], v[2] * s[2]]);
  const o = at(c);
  let r = 0;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const k = at([c[0] + sx * size[0] / 2, c[1] + sy * size[1] / 2, c[2] + sz * size[2] / 2]);
    r = Math.max(r, Math.hypot(k[0] - o[0], k[2] - o[2]));
  }
  return { x: px + o[0], z: pz + o[2], r };
}

/** The solid placed models still on their way whose footprint's circle comes
 *  within NEAR of (x, z). Lights and collision off (collider.enabled: false) never will be solid.
 *  arriving(id) and footprint(id, ent) are the realizer's (realize/models.js
 *  modelArriving, modelFootprint). With `first`, stops at the first. */
export function arrivingNear(x, z, entities, arriving, footprint, first = false) {
  const ids = [];
  for (const [id, e] of Object.entries(entities ?? {})) {
    if (!e || !e.model || solidOff(e, 'bodies') || !Array.isArray(e.pos) || !arriving(id)) continue;
    const f = footprint(id, e);
    if (Math.hypot(f.x - x, f.z - z) > NEAR + f.r) continue;
    ids.push(id);
    if (first) break;
  }
  return ids;
}

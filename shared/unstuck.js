import { MOVER } from "./mover.js";

export const SHOVE_EPS = 1e-3;
export const HEADROOM = 20.0;
export const SCAN = 0.25;
export const RINGS = [0.75, 1.5, 2.5, MOVER.track.cap];
export const SPOKES = 12;
export const INSIDE_RAY = 200;

function standsFree(probe, x, y, z) {
  const p = probe(x, y, z);
  if (!Number.isFinite(p.ground)) return null;
  if (Math.hypot(p.x - x, p.z - z) > SHOVE_EPS) return null;
  return p.ground;
}
const roomy = (headroom, x, y, z) => !headroom || headroom(x, y, z);

/** Is a body standing at `pos` free: not shoved, its feet within `step` of the ground, nothing over its head?
 *  `probe(x, y, z)` → {x, z, ground}: what the walker's collider resolver does to a body stood there (x/z moved: a
 *  wall shoved it). `headroom(x, y, z)` → true when nothing is above a body standing at y, for its height. */
export function isFree(probe, pos, step = MOVER.body.step, headroom = null) {
  const g = standsFree(probe, pos.x, pos.y, pos.z);
  return g !== null && g <= pos.y + 1e-6 && pos.y - g <= step + 1e-6 && roomy(headroom, pos.x, pos.y, pos.z);
}

/** Where to put a body that is stuck at `pos`. → {x, y, z, how} or null (nowhere near: the caller offers a respawn).
 *  how 'on-top': the nearest roof or slab above you that a body can stand on (within HEADROOM), checked first, since a
 *  body that fell through a roof is free but walled in; 'free': you aren't stuck, left where you are; 'nearby': the
 *  nearest free spot at your own height, out to the last of RINGS (the authority's longest one-step walk). `reach`
 *  limits how far up the roof search looks; `onTop: false` skips it. */
export function findFreeSpot(probe, pos, { step = MOVER.body.step, headroom = null, onTop = true, reach = HEADROOM } = {}) {
  if (onTop) {
    for (let h = pos.y + step + SCAN; h <= pos.y + reach; h += SCAN) {
      const top = standsFree(probe, pos.x, h, pos.z);
      if (top !== null && top > pos.y + step && roomy(headroom, pos.x, top, pos.z)) return { x: pos.x, y: top, z: pos.z, how: 'on-top' };
    }
  }
  if (isFree(probe, pos, step, headroom)) return { x: pos.x, y: pos.y, z: pos.z, how: 'free' };
  for (const r of RINGS) {
    for (let k = 0; k < SPOKES; k++) {
      const a = (k / SPOKES) * Math.PI * 2;
      const x = pos.x + r * Math.cos(a), z = pos.z + r * Math.sin(a);
      const g = standsFree(probe, x, pos.y + step, z);
      if (g !== null && roomy(headroom, x, g, z)) return { x, y: g, z, how: 'nearby' };
    }
  }
  return null;
}

/** The probe and headroom findFreeSpot needs, read from client/lib/colliders.js (the walker's own resolver, which the
 *  browser and an agent's headless body both load). `C` = {resolveColliders, raySegment}; `V` = THREE.Vector3;
 *  `cap` = {r, tall}, the body's capsule (shared/bodyscale.js colliderFor). → {probe, headroom}, ready to pass as
 *  findFreeSpot's options. headroom is false under anything within the body's height, and inside a closed mesh thicker
 *  than that, which a ray from inside answers two-sided: an odd count of faces crossed going up (INSIDE_RAY m). The
 *  probe never moves a live body. */
export function colliderProbes(C, V, heightAt, cap) {
  const v = new V(), o = new V(), up = new V(0, 1, 0);
  return {
    probe: (x, y, z) => { v.set(x, y, z); const ground = C.resolveColliders(v, heightAt, cap.r, cap.tall, true); return { x: v.x, z: v.z, ground }; },
    headroom: (x, y, z) => {
      o.set(x, y + 0.05, z);
      let t = C.raySegment(o, up, INSIDE_RAY), left = INSIDE_RAY, crossed = 0;
      if (t !== null && t < cap.tall - 0.05) return false;
      while (t !== null && crossed < 64) { crossed++; o.y += t + 1e-3; left -= t + 1e-3; t = left > 0 ? C.raySegment(o, up, left) : null; }
      return crossed % 2 === 0;
    },
  };
}

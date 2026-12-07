import { MOVER } from "./mover.js";

export const SHOVE_EPS = 1e-3;
export const REACH = MOVER.track.cap;
export const SCAN = 0.25;
export const RINGS = [0.75, 1.5, 2.5, REACH];
export const SPOKES = 12;

function standsFree(probe, x, y, z) {
  const p = probe(x, y, z);
  if (!Number.isFinite(p.ground)) return null;
  if (Math.hypot(p.x - x, p.z - z) > SHOVE_EPS) return null;
  return p.ground;
}
const roomy = (room, x, y, z) => !room || room(x, y, z);

function isFree(probe, pos, step, room) {
  const g = standsFree(probe, pos.x, pos.y, pos.z);
  return g !== null && g <= pos.y + 1e-6 && pos.y - g <= step + 1e-6 && roomy(room, pos.x, pos.y, pos.z);
}

/** Where to put a body that is stuck at `pos`. `probe(x, y, z)` → {x, z, ground}: what the walker's collider resolver
 *  does to a body stood there (x/z moved: a wall shoved it). `room(x, y, z)` → true when a body standing there is
 *  inside nothing solid and has room for its height. → {x, y, z, how} or null (nothing near is free: the caller offers
 *  a respawn). how 'free': not shoved, feet within `step` of the ground, room: you stay where you are, walled in or
 *  not; 'on-top': you are inside something, and this is the nearest top above you a body can stand on, no more than
 *  REACH up (the authority's one-step walk); 'nearby': the nearest free spot within a step of your height, out to the
 *  last of RINGS. */
export function findFreeSpot(probe, pos, { step = MOVER.body.step, room = null } = {}) {
  if (isFree(probe, pos, step, room)) return { x: pos.x, y: pos.y, z: pos.z, how: 'free' };
  for (let h = pos.y + step + SCAN; h <= pos.y + REACH; h += SCAN) {
    const top = standsFree(probe, pos.x, h, pos.z);
    if (top !== null && top > pos.y + step && top <= pos.y + REACH && roomy(room, pos.x, top, pos.z)) return { x: pos.x, y: top, z: pos.z, how: 'on-top' };
  }
  for (const r of RINGS) {
    for (let k = 0; k < SPOKES; k++) {
      const a = (k / SPOKES) * Math.PI * 2;
      const x = pos.x + r * Math.cos(a), z = pos.z + r * Math.sin(a);
      const g = standsFree(probe, x, pos.y + step, z);
      if (g !== null && g >= pos.y - step && roomy(room, x, g, z)) return { x, y: g, z, how: 'nearby' };
    }
  }
  return null;
}

/** The probe and room findFreeSpot needs, read from client/lib/colliders.js (the walker's own resolver, which the
 *  browser and an agent's headless body both load): `C` = {resolveColliders, bodyRoom}; `V` = THREE.Vector3; `cap` =
 *  {r, tall}, the body's capsule (shared/bodyscale.js colliderFor). → {probe, room}, ready to pass as findFreeSpot's
 *  options. The probe never moves a live body. */
export function colliderProbes(C, V, heightAt, cap) {
  const v = new V();
  return {
    probe: (x, y, z) => { v.set(x, y, z); const ground = C.resolveColliders(v, heightAt, cap.r, cap.tall, true); return { x: v.x, z: v.z, ground }; },
    room: (x, y, z) => { const b = C.bodyRoom(x, y, z, cap.tall); return b.room && !b.inside; },
  };
}

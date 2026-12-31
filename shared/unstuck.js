import { MOVER } from "./mover.js";

export const SHOVE_EPS = 1e-3;
/** One authority walk (MOVER.track.cap, 4 m, measured in 3D), less a centimetre for the millimetre rounding on the wire. */
export const REACH = MOVER.track.cap - 0.01;
export const SCAN = 0.25;
/** The last ring sits where a spot a whole step up or down is still within REACH (3.91 m at scale 1). */
export const RINGS = [0.75, 1.5, 2.5, Math.sqrt(REACH ** 2 - MOVER.body.clear ** 2)];
export const SPOKES = 12;

function standsFree(probe, x, y, z) {
  const p = probe(x, y, z);
  if (!Number.isFinite(p.ground)) return null;
  if (Math.hypot(p.x - x, p.z - z) > SHOVE_EPS) return null;
  return p.ground;
}
const roomy = (room, x, y, z) => !room || room(x, y, z);

function isFree(probe, pos, step, inside) {
  const g = standsFree(probe, pos.x, pos.y, pos.z);
  return g !== null && g <= pos.y + 1e-6 && pos.y - g <= step + 1e-6 && !(inside && inside(pos.x, pos.y, pos.z));
}

/** Find an unstuck spot for `pos` within 3D `REACH` of `from` (default `pos`, accounting for authority lag).
 *  `probe(x,y,z)` -> `{x,z,ground}`; `inside`/`room` test solid overlap and headroom.
 *  Returns `{x, y, z, how: 'free'|'on-top'|'nearby'}` (checks current spot, straight up, then rings/spokes), or null. */
export function findFreeSpot(probe, pos, { step = MOVER.body.clear, inside = null, room = null, from = null } = {}) {
  if (isFree(probe, pos, step, inside)) return { x: pos.x, y: pos.y, z: pos.z, how: 'free' };
  const o = from ?? pos, near = (x, y, z) => Math.hypot(x - o.x, y - o.y, z - o.z) <= REACH;
  for (let h = pos.y + SCAN; h <= pos.y + REACH; h += SCAN) {
    const top = standsFree(probe, pos.x, h, pos.z);
    if (top !== null && top > pos.y + 1e-6 && near(pos.x, top, pos.z) && roomy(room, pos.x, top, pos.z)) return { x: pos.x, y: top, z: pos.z, how: 'on-top' };
  }
  for (const r of RINGS) {
    for (let k = 0; k < SPOKES; k++) {
      const a = (k / SPOKES) * Math.PI * 2;
      const x = pos.x + r * Math.cos(a), z = pos.z + r * Math.sin(a);
      const g = standsFree(probe, x, pos.y + step, z);
      if (g !== null && g >= pos.y - step && g <= pos.y + step && near(x, g, z) && roomy(room, x, g, z)) return { x, y: g, z, how: 'nearby' };
    }
  }
  return null;
}

/** The probe, inside and room findFreeSpot needs, read from client/lib/colliders.js (the walker's own resolver, which
 *  the browser and an agent's headless body both load): `C` = {resolveColliders, bodyRoom}; `V` = THREE.Vector3; `cap`
 *  = {r, tall}, the body's capsule (shared/body-scale.js colliderFor). → {probe, step, inside, room}, ready to pass as
 *  findFreeSpot's options; step (how far up or down a spot may be) is scaled with the body. `inside` is
 *  bodyRoom's: feet within a box, never a mesh. The probe never moves a live body. */
export function colliderProbes(C, V, heightAt, cap) {
  const v = new V();
  return {
    probe: (x, y, z) => { v.set(x, y, z); const ground = C.resolveColliders(v, heightAt, cap.r, cap.tall, true); return { x: v.x, z: v.z, ground }; },
    step: MOVER.body.clear * (cap.tall / MOVER.body.height),
    inside: (x, y, z) => C.bodyRoom(x, y, z, cap.tall).inside,
    room: (x, y, z) => { const b = C.bodyRoom(x, y, z, cap.tall); return b.room && !b.inside; },
  };
}

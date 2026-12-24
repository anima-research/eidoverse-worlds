import { bus, CONFIG } from '../base.js';
import { entities, componentMapOf } from '../world.js';
import { avatarMounts } from './mounts.js';
import { sendDrive } from '../net.js';
import { readActions } from './input.js';
import { reindexCollider } from '../colliders.js';
import { driveOf, isHelmC, stepDrive } from '../../../shared/drive.js';

const SEND_MS = 66;
let vel = [0, 0, 0], lastSent = 0, level = 0, driving = null, local = null;

/** The hull my seat drives (its id), or null: my mount is a helm (station.input {move: 'drive'}) on a thing with drive. */
export function helmHull() {
  const m = avatarMounts.get(CONFIG.name), c = m ? componentMapOf(m.to) : null;
  const host = c && isHelmC(c) ? c.parent?.to : null;
  return host && driveOf(componentMapOf(host)) ? host : null;
}
const _act = {};

/** One frame at the helm: W/S thrust (or set the throttle), A/D steer, Space/C rise and sink (Space leaves a helm whose leaveBy lets a jump). */
export function updateHelm(dt) {
  const id = helmHull(), o = id ? entities.get(id) : null, spec = id ? driveOf(componentMapOf(id)) : null;
  if (!o || !spec) { leaveHelm(); return false; }
  if (driving !== id) { driving = id; vel = [0, 0, 0]; level = 0; lastSent = 0; local = { pos: o.position.toArray(), q: o.quaternion.toArray() }; }
  const act = readActions(_act), push = -act.axisZ;
  if (spec.throttle) level = Math.max(-1, Math.min(1, level + push * dt * 0.5));
  const n = stepDrive(local, vel,
    { throttle: spec.throttle ? level : push, steer: -act.axisX, rise: Number(act.rise) - Number(act.dive) }, spec, dt);
  vel = n.vel; local = { pos: n.pos, q: n.q }; o.position.fromArray(n.pos); o.quaternion.fromArray(n.q); o.updateMatrixWorld(true); reindexCollider(id);
  const now = performance.now(); if (now - lastSent >= SEND_MS) { lastSent = now; sendDrive(id, n.pos, n.q); }
  return true;
}
function leaveHelm() { if (driving) { driving = null; vel = [0, 0, 0]; level = 0; local = null; } }
bus.on('mount', ({ id, to }) => { if (id === CONFIG.name && !to) leaveHelm(); });
bus.on('drive', ({ id, pos, q, by, snap }) => {
  const o = entities.get(id); if (!o || !Array.isArray(pos) || pos.length !== 3 || !Array.isArray(q) || q.length !== 4) return;
  if (!snap && driving === id) return;
  o.position.fromArray(pos); o.quaternion.fromArray(q); o.updateMatrixWorld(true); reindexCollider(id);
  if (snap && driving === id) { vel = [0, 0, 0]; local = { pos: pos.slice(), q: q.slice() }; }
});

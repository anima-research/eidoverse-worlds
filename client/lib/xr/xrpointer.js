import * as THREE from 'three';
import { bookNow } from '../../../shared/book.js';

export const POINTER_VIS_MODES = ['always', 'never', 'contextual'];
export const POINTER_VIS_DEFAULT = 'contextual';
export const pointerVisibilityMode = (v) => (POINTER_VIS_MODES.includes(v) ? v : POINTER_VIS_DEFAULT);
/** Is the beam drawn this frame? `target`: the ray rests on a panel, a nameplate or an interactable entity. `grip`/`trig`: held. */
export function pointerVisible(mode, { target = false, grip = false, trig = false } = {}) {
  const m = pointerVisibilityMode(mode);
  if (m === 'never') return false;
  if (m === 'always') return true;
  return !!(target || grip || trig);
}
/** The surface dot's own setting, the same three words. `target`: a panel, nameplate or interactable entity;
 *  `surface`: anything at all under the laser. */
export function dotVisible(mode, { target = false, surface = false } = {}) {
  const m = pointerVisibilityMode(mode);
  if (m === 'never') return false;
  if (m === 'always') return !!(target || surface);
  return !!target;
}
/** Does a plain world entity count for the beam's length this frame? Only while a button is held or the beam is
 *  always drawn, so an idle hand doesn't reach out to every wall. An interactable entity (below) is always a target. */
export const looksAtWorld = (mode, { grip = false, trig = false } = {}) => pointerVisibilityMode(mode) === 'always' || !!(grip || trig);
/** An entity that does something when trigger-clicked: it has sockets (sit / mount; `sockets` = how many, world.js
 *  socketsOn) or reactions (use). Selecting for edit is not an affordance, so a plain wall is not a target.
 *  `comp`: the entity's component bag. */
export const interactable = (comp, sockets = 0) => !!comp && (sockets > 0 || !!bookNow(comp.book) || (!!comp.reactions && typeof comp.reactions === 'object' && Object.keys(comp.reactions).length > 0));

export const POINTER_TAU = 0.03;
export const POINTER_SNAP_RAD = 0.6;
const POINTER_SNAP_M = 0.5;
const smoothAlpha = (dt, tau = POINTER_TAU) => (!(dt > 0) ? 0 : !(tau > 0) ? 1 : 1 - Math.exp(-dt / tau));
/** One frame: `out` ({position, quaternion}) moves toward `to`. `st` is the caller's per-hand state ({init}).
 *  Returns 'snap' or the alpha used. */
export function smoothPose(out, to, dt, st, tau = POINTER_TAU) {
  if (!st.init || out.position.distanceTo(to.position) > POINTER_SNAP_M || out.quaternion.angleTo(to.quaternion) > POINTER_SNAP_RAD) {
    out.position.copy(to.position); out.quaternion.copy(to.quaternion); st.init = true;
    return 'snap';
  }
  const a = smoothAlpha(dt, tau);
  out.position.lerp(to.position, a); out.quaternion.slerp(to.quaternion, a);
  return a;
}

export const PLATE_GETON_RAD = 0.01;
export const STICK_STAY_RAD = 0.025;
export const STICK_YIELD_RAD = 0.008;
/** The held target for the next frame. `held` / `raw`: {key, …} or null (raw = what the unbent ray is on now);
 *  `angle`: radians between the unbent ray and the held target's last point (NaN when there is none, or the held
 *  target has gone). → { held, bend }: bend = draw and pick toward held's point instead of along the ray. */
export function stickStep(held, raw, angle) {
  if (raw && held && raw.key === held.key) return { held: raw, bend: false };
  if (held && Number.isFinite(angle) && angle <= (raw ? STICK_YIELD_RAD : STICK_STAY_RAD)) return { held, bend: true };
  return { held: raw ?? null, bend: false };
}

const _d = new THREE.Vector3(), _q = new THREE.Quaternion(), _one = new THREE.Vector3(1, 1, 1), _fwd = new THREE.Vector3(0, 0, -1);
/** Angle (rad) between the ray (origin, unit dir) and the direction to `point`. */
export const angleTo = (origin, dir, point) => { _d.subVectors(point, origin); return _d.lengthSq() < 1e-12 ? 0 : dir.angleTo(_d); };
/** A ray matrix from `origin` looking at `point` (−Z forward, the controllers' convention). Writes `out`. */
export function rayMatrixTo(out, origin, point) {
  _d.subVectors(point, origin).normalize();
  _q.setFromUnitVectors(_fwd, _d);
  return out.compose(origin, _q, _one);
}

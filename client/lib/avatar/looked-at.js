// looked-at — who the viewer looks at, for the names that show only then (name-reveal.js): the mouse on somebody, the crosshair
// (the middle of the screen, also on a phone), or a headset's gaze. One person at a time, the nearest of those in line.
import { THREE, camera, canvas, renderer } from '../core.js';

let mouse = null;   // where on the screen, -1..1; false: over a panel or away; null: no mouse has moved here
globalThis.addEventListener?.('pointermove', (e) => { if (e.pointerType !== 'mouse') return;
  const r = canvas.getBoundingClientRect(); mouse = e.target === canvas && r.width ? { x: (e.clientX - r.left) / r.width * 2 - 1, y: 1 - (e.clientY - r.top) / r.height * 2 } : false; }, { passive: true });
globalThis.document?.addEventListener?.('pointerleave', () => { mouse = false; });

const BESIDE = 0.35, GAZE = Math.tan(5 * Math.PI / 180);   // m beside a body's middle; a head points less exactly than a mouse
const _c = new THREE.Raycaster(), _mid = new THREE.Vector2(), _q = new THREE.Quaternion();
let frame = null, on = false, wide = 0, who = null, next = null, nextD = Infinity;
function aim(now) {
  if (now === frame) return;
  frame = now; who = next; next = null; nextD = Infinity;
  const xr = !!renderer?.xr?.isPresenting, at = xr || !mouse || globalThis.document?.pointerLockElement ? _mid : mouse;
  on = xr || !!globalThis.document?.pointerLockElement || mouse !== false; wide = xr ? GAZE : 0; if (!on) return;
  if (xr) { camera.getWorldPosition(_c.ray.origin); _c.ray.direction.set(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(_q)); }
  else _c.setFromCamera(at, camera);
}
/** Is `body` the one looked at? Asked by every plate each frame (`now`), with its feet and its name in the world: the answer is the
 *  last whole frame's, when all of them had asked. */
export function lookedAt(body, feet, name, d, scale, now) {
  aim(now);
  const r = BESIDE * scale + d * wide;
  if (on && d < nextD && _c.ray.distanceSqToSegment(feet, name) < r * r) { next = body; nextD = d; }
  return who === body;
}

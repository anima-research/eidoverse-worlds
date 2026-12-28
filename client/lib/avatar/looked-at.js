// looked-at — who the viewer looks at, for the names that show only then (name-reveal.js): the mouse on somebody, the crosshair
// (the middle of the screen, also on a phone), or a headset's gaze. One person at a time, the nearest of those in line.
import { THREE, camera } from '../core.js';
import { bus } from '../base.js';

let xr = false; bus.on('xr:state', (on) => { xr = !!on; });
let mouse = null;   // where on the picture, -1..1; false: over a panel or away; null: no mouse has moved here
globalThis.addEventListener?.('pointermove', (e) => { if (e.pointerType !== 'mouse') return;
  const r = e.target?.localName === 'canvas' ? e.target.getBoundingClientRect() : null; mouse = r?.width ? { x: (e.clientX - r.left) / r.width * 2 - 1, y: 1 - (e.clientY - r.top) / r.height * 2 } : false; }, { passive: true });
globalThis.document?.addEventListener?.('pointerleave', () => { mouse = false; });

const BESIDE = 0.35, GAZE = Math.tan(5 * Math.PI / 180);   // m beside a body's middle; a head points less exactly than a mouse
const GONE_MS = 250;   // longer than a far body goes without updating
const _c = new THREE.Raycaster(), _mid = new THREE.Vector2(), _q = new THREE.Quaternion();
let frame = null, on = false, who = null, whoD = Infinity, seen = 0;
function aim(now) {
  if (now === frame) return;
  frame = now; if (now - seen > GONE_MS) who = null;   // they left, or are no longer drawn
  const middle = xr || !!globalThis.document?.pointerLockElement || mouse === null;
  on = middle || !!mouse; if (!on) return;
  if (xr) { camera.getWorldPosition(_c.ray.origin); _c.ray.direction.set(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(_q)); }
  else _c.setFromCamera(middle ? _mid : mouse, camera);
}
/** Is `body` the one looked at? Asked by a plate each time it updates (a far one not every frame: remotes.js), with its feet and its
 *  name in the world. One body holds the look: a nearer one takes it, and it lets go when it is no longer in line. */
export function lookedAt(body, feet, name, d, scale, now) {
  aim(now);
  const r = BESIDE * scale + (xr ? d * GAZE : 0), hit = on && _c.ray.distanceSqToSegment(feet, name) < r * r;
  if (hit && (!who || who === body || d < whoD)) { who = body; whoD = d; seen = now; }
  else if (!hit && who === body) who = null;
  return who === body;
}

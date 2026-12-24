import { THREE, camera, renderer } from '../core.js';
import { isCasting } from './light-rig.js';
import { ovalOfHost } from './oval-spot.js';

// The shapes say what a light is and where it points, as Blender's and Unity's do: a cone at its own angle for a spotlight, an
// arrow in a ring of rays for a sun, spikes all round for a lamp. All look down -Z, the way a light shines.
const TAU = Math.PI * 2, CONE = 0.7;
const ring = (n, at) => { const out = []; for (let i = 0; i < n; i++) out.push(...at(i / n * TAU), ...at((i + 1) / n * TAU)); return out; };
/** A cone of half-angle `a` whose edge is `r` long, `spokes` lines to its rim: line segments, xyz each. An oval's sides (oval-spot.js) are each `r` long too. */
const cone = (a, r, spokes, oval) => { const rim = (t) => { const p = [Math.cos(t) * Math.sin(a) * (oval?.[0] ?? 1), Math.sin(t) * Math.sin(a) * (oval?.[1] ?? 1), -Math.cos(a)], k = oval ? r / Math.hypot(...p) : r; return p.map((v) => v * k); }, out = ring(32, rim); for (let i = 0; i < spokes; i++) out.push(0, 0, 0, ...rim(i / spokes * TAU)); return out; };
const spikes = () => { const out = []; for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) { const l = Math.hypot(x, y, z); if (l) out.push(...[x, y, z].map((v) => v / l * 0.15), ...[x, y, z].map((v) => v / l * 0.28)); } return out; };
const arrow = () => { const out = []; for (let i = 0; i < 8; i++) { const c = Math.cos(i / 8 * TAU), s = Math.sin(i / 8 * TAU); out.push(c * 0.16, s * 0.16, 0, c * 0.3, s * 0.3, 0); } for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) out.push(0, 0, -1.4, x * 0.12, y * 0.12, -1.15); return [...out, 0, 0, 0, 0, 0, -1.4]; };
/** The line segments of a light's shape; `reach`: how far it lights, at its real size, shown while it is selected. Pure. */
export function lightLines({ kind = 'point', angle = Math.PI / 6, range = 0, oval = null } = {}, reach = false) {
  if (reach) return kind === 'directional' || !(range > 0) ? [] : kind === 'spot' ? cone(angle, range, 4, oval) : [...ring(48, (t) => [Math.cos(t) * range, Math.sin(t) * range, 0]), ...ring(48, (t) => [Math.cos(t) * range, 0, Math.sin(t) * range]), ...ring(48, (t) => [0, Math.cos(t) * range, Math.sin(t) * range])];
  return kind === 'spot' ? cone(angle, CONE, 8, oval) : kind === 'directional' ? arrow() : spikes();
}
const FLAGS = { perfscopeIgnore: true, noCamCollide: true, noWet: true, noCloudShadow: true, isGizmo: true, noMaterialOverride: true };
const lineMat = (color, opacity) => new THREE.LineBasicNodeMaterial({ color: new THREE.Color(color), toneMapped: false, fog: false, transparent: opacity < 1, opacity });
/** Give gizmo `m` the shape of light `L`, and its reach while `selected`. Built again only when the shape is another. */
export function shapeLightGizmo(m, L, selected = false) {
  const oval = L.kind === 'spot' ? ovalOfHost(m.parent) : null; m.userData.worn = [L, selected];
  const key = [L.kind, L.angle, selected && L.range, oval].join(), col = L.color ?? 0xffd9a0;
  if (m.userData.shape !== key) {
    m.userData.shape = key; dropLines(m);
    for (const reach of selected ? [false, true] : [false]) {
      const pts = lightLines({ ...L, oval }, reach); if (!pts.length) continue;
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const l = new THREE.LineSegments(g, lineMat(col, reach ? 0.45 : 1)); l.userData = { ...FLAGS, noPick: true }; l.raycast = () => {}; l.castShadow = l.receiveShadow = false; l.userData.reach = reach; m.add(l);
    }
  }
  for (const l of m.children) l.material.color.set(col);
}
const dropLines = (m) => { for (const l of m.children.filter((c) => c !== m.userData.dot)) { m.remove(l); l.geometry.dispose(); l.material.dispose(); } };
export function dropLightGizmo(m) { m.parent?.remove(m); dropLines(m); m.userData.dot.geometry.dispose(); m.userData.dot.material.dispose(); }

const DOT_PX = 14, DOT_XR = 0.008, _at = new THREE.Vector3(), _s = new THREE.Vector3();
/** Scaling a light sizes its shape evenly and nothing else (Maya's light icons), but for a spot stretched unevenly, whose beam is an
 *  oval and whose shape shows it. The reach stays real. */
export function sizeShape(m) {
  if (!m.parent) return;
  if (m.userData.worn?.[0].kind === 'spot') shapeLightGizmo(m, ...m.userData.worn);   // an uneven scale is an oval beam: another shape while it is dragged
  const s = m.parent.getWorldScale(_s); m.scale.set(1 / (s.x || 1), 1 / (s.y || 1), 1 / (s.z || 1));
  const k = Math.max(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z)) || 1; for (const l of m.children) if (l.userData.reach === false) l.scale.setScalar(k);
}
/** The world radius that draws `px` pixels wide at `depth` metres from a camera whose projection's [5] is `p5`, on a page `h` high. Pure. */
export const radiusFor = (px, depth, p5, h) => px * 2 * Math.max(0.2, depth) / (p5 * h);
/** The dot at one size on the screen however far it is, as Unity's and Godot's light icons; in a headset, one angle. Its matrix
 *  is the real one, so a click lands on what is seen. Another camera (a mirror's, a probe's) finds it as the viewer's left it. */
function sizeDot(_r, _s, cam) {
  const xr = renderer.xr?.isPresenting === true; if (!xr && cam !== camera) return;
  _at.setFromMatrixPosition(this.matrixWorld).applyMatrix4(cam.matrixWorldInverse);
  const r = xr ? Math.max(0.2, _at.length()) * DOT_XR : radiusFor(DOT_PX, -_at.z, cam.projectionMatrix.elements[5], innerHeight);
  if (Math.abs(this.scale.x - r) > r * 0.002) { this.scale.setScalar(r); this.updateMatrix(); }
  this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
}
/** A light's handle while building: a dot to click, wearing its light's shape. Also the placement ghost (a lamp). */
export function makeLightGizmo(color = 0xffd9a0) {
  const m = new THREE.Object3D(), dot = new THREE.Mesh(
    new THREE.SphereGeometry(1, 16, 12),
    new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(color), toneMapped: false, fog: false }),   // an editor aid: unfogged, as Godot's gizmos (taa-pixels TZ1)
  );
  // sized as the scene's matrices are, before anything is drawn: sized while drawing, a new or scaling shape showed one frame at the wrong size
  m.updateMatrixWorld = function (force) { sizeShape(this); THREE.Object3D.prototype.updateMatrixWorld.call(this, force); };
  dot.scale.setScalar(0.05); dot.onBeforeRender = sizeDot; dot.castShadow = dot.receiveShadow = false;
  Object.assign(dot.userData, FLAGS); Object.assign(m.userData, FLAGS, { dot }); m.add(dot);
  shapeLightGizmo(m, { kind: 'point', color });
  return m;
}

export const lightCasting = (id) => isCasting(`complight:${id}`);

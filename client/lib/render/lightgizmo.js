import { THREE } from '../core.js';
import { isCasting } from './lightrig.js';

// The shapes say what a light is and where it points, as Blender's and Unity's do: a cone at its own angle for a spotlight, an
// arrow in a ring of rays for a sun, spikes all round for a lamp. All look down -Z, the way a light shines.
const TAU = Math.PI * 2, CONE = 0.7;
const ring = (n, at) => { const out = []; for (let i = 0; i < n; i++) out.push(...at(i / n * TAU), ...at((i + 1) / n * TAU)); return out; };
/** A cone of half-angle `a` whose edge is `r` long, `spokes` lines to its rim: line segments, xyz each. */
const cone = (a, r, spokes) => { const rim = (t) => [Math.cos(t) * Math.sin(a) * r, Math.sin(t) * Math.sin(a) * r, -Math.cos(a) * r], out = ring(32, rim); for (let i = 0; i < spokes; i++) out.push(0, 0, 0, ...rim(i / spokes * TAU)); return out; };
const spikes = () => { const out = []; for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) { const l = Math.hypot(x, y, z); if (l) out.push(...[x, y, z].map((v) => v / l * 0.15), ...[x, y, z].map((v) => v / l * 0.28)); } return out; };
const arrow = () => { const out = []; for (let i = 0; i < 8; i++) { const c = Math.cos(i / 8 * TAU), s = Math.sin(i / 8 * TAU); out.push(c * 0.16, s * 0.16, 0, c * 0.3, s * 0.3, 0); } for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) out.push(0, 0, -1.4, x * 0.12, y * 0.12, -1.15); return [...out, 0, 0, 0, 0, 0, -1.4]; };
/** The line segments of a light's shape; `reach`: how far it lights, at its real size, shown while it is selected. Pure. */
export function lightLines({ kind = 'point', angle = Math.PI / 6, range = 0 } = {}, reach = false) {
  if (reach) return kind === 'directional' || !(range > 0) ? [] : kind === 'spot' ? cone(angle, range, 4) : [...ring(48, (t) => [Math.cos(t) * range, Math.sin(t) * range, 0]), ...ring(48, (t) => [Math.cos(t) * range, 0, Math.sin(t) * range]), ...ring(48, (t) => [0, Math.cos(t) * range, Math.sin(t) * range])];
  return kind === 'spot' ? cone(angle, CONE, 8) : kind === 'directional' ? arrow() : spikes();
}
const FLAGS = { perfscopeIgnore: true, noCamCollide: true, noWet: true, noCloudShadow: true, isGizmo: true, noMaterialOverride: true };
const lineMat = (color, opacity) => new THREE.LineBasicNodeMaterial({ color: new THREE.Color(color), toneMapped: false, fog: false, transparent: opacity < 1, opacity });
/** Give gizmo `m` the shape of light `L`, and its reach while `selected`. Built again only when the shape is another. */
export function shapeLightGizmo(m, L, selected = false) {
  const key = [L.kind, L.angle, selected && L.range].join(), col = L.color ?? 0xffd9a0;
  if (m.userData.shape !== key) {
    m.userData.shape = key; dropLines(m);
    for (const reach of selected ? [false, true] : [false]) {
      const pts = lightLines(L, reach); if (!pts.length) continue;
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const l = new THREE.LineSegments(g, lineMat(col, reach ? 0.45 : 1)); l.userData = { ...FLAGS, noPick: true }; l.raycast = () => {}; l.castShadow = l.receiveShadow = false; m.add(l);
    }
  }
  m.material.color.set(col); for (const l of m.children) l.material.color.set(col);
}
const dropLines = (m) => { for (const l of [...m.children]) { m.remove(l); l.geometry.dispose(); l.material.dispose(); } };
export function dropLightGizmo(m) { m.parent?.remove(m); dropLines(m); m.geometry.dispose(); m.material.dispose(); }

/** A light's handle while building: a small ball to click, wearing its light's shape. Also the placement ghost (a lamp). */
export function makeLightGizmo(color = 0xffd9a0) {
  const m = new THREE.Mesh(
    new THREE.SphereGeometry(0.1, 16, 12),
    new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(color), toneMapped: false, fog: false }),   // an editor aid: unfogged, as Godot's gizmos (taa-pixels TZ1)
  );
  Object.assign(m.userData, FLAGS);
  m.castShadow = m.receiveShadow = false;
  shapeLightGizmo(m, { kind: 'point', color });
  return m;
}

export const lightCasting = (id) => isCasting(`complight:${id}`);

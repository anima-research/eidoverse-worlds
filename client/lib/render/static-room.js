// static-room — what stands still in a room and lights it: what a bake sees (the bounce light of gi.js, the reflections of
// reflection-probe.js). Never the live scene, whose people, gizmos and hundred systems are no part of a still picture.
import { THREE } from '../core.js';
import { state } from '../state.js';
import { worldLights } from './light-rig.js';
import { moves as movesIn, movingParts, LOOK_DRAFT } from '../../../shared/gi-bake.js';

let objects = () => new Map();
/** The world's live objects by id (main.js). */
export function setRoomObjects(fn) { objects = fn; }
export const roomObjects = () => objects();

/** World → the frame of a volume ({center, q, size}: a gi-volume, a reflection-probe): its shift and turn, never its scale (the size has that). */
export const toLocalOf = (v) => new THREE.Matrix4().compose(new THREE.Vector3(...v.center), new THREE.Quaternion(...v.q).normalize(), new THREE.Vector3(1, 1, 1)).invert();
/** The world box that holds a volume's turned one. */
export const worldBox = (v) => new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(...v.size)).applyMatrix4(toLocalOf(v).invert());

// What moves is no part of a still picture, by the components that move it (shared/gi-bake.js movesWhole): the thing itself or
// anything it hangs under. A lamp counts as the thing that holds it, so the light of a carried lantern is never left on the
// walls it was baked beside.
/** A part by name under `root`: its first descendant so named (world.js findPart's rule). */
function partNode(root, name) { let hit = null; root.traverse((c) => { if (!hit && c !== root && c.name === name) hit = c; }); return hit; }
/** Visit `o` and what hangs under it, visible only (Object3D.traverseVisible), never entering a node `cut` says to leave. */
function walk(o, cut, visit) { if (!o.visible) return; visit(o); for (const c of o.children) if (!cut(c)) walk(c, cut, visit); }
export const moves = (id) => movesIn(state.st.entities, id);
const READS = new Set(['zone', 'light', 'model', 'mesh', 'material', 'disabled', 'hidden']);
/** May a world change alter how a still room looks? */
export function touchesRoom(ev) {
  if (ev?.type === 'hydrated' || ev?.type === 'reset') return true;
  const { type, what, comp: name } = ev ?? {};   // the event names a component (state.js), not a bag
  return type === 'change' && (what !== 'comp' || READS.has(name) || LOOK_DRAFT.test(name));   // else born, gone, pose, parent
}

const _sz = new THREE.Vector3();
const matsOf = (x) => (Array.isArray(x.material) ? x.material : [x.material]);
/** The still, opaque, unskinned meshes near the `boxes` (never an editor gizmo: a light's bulb) and the still placed lights that
 *  reach one (the rig's requests, not its slots: the pool lights ~8 of a room's lamps at a time), each list cut to `bounds`: the
 *  largest meshes (a room's walls and floor carry its bounce), the strongest lights there. `takes(L)`: may this light be in it? */
export function staticSet(boxes, bounds, takes = () => true) {
  const wide = boxes.map((bx) => bx.clone().expandByScalar(1)), b = new THREE.Box3(), found = [];
  // A thing's object holds its children's objects (models.js execMount), so each thing is walked from its own root and the walk
  // never enters another thing's (each its own), a mover's, or a moving part; a thing hanging under a mover or a moving part is out.
  const es = state.st.entities ?? {}, roots = new Set(), out = new Set();
  for (const [id, obj] of objects()) { if (!obj) continue; roots.add(obj); if (moves(id)) out.add(obj); else for (const name of movingParts(es[id])) { const n = partNode(obj, name); if (n) out.add(n); } }
  const under = (o) => { for (let p = o.parent; p; p = p.parent) if (out.has(p)) return true; return false; };
  for (const [, obj] of objects()) {
    if (!obj?.parent || out.has(obj) || under(obj)) continue;
    obj.updateMatrixWorld(true);
    walk(obj, (x) => roots.has(x) || out.has(x), (x) => {
      if (!(x.isMesh || x.isInstancedMesh) || x.isSkinnedMesh || !x.geometry || !x.material || x.userData?.isGizmo) return;
      if (matsOf(x).every((m) => m.transparent)) return;
      if (!wide.some((bx) => bx.intersectsBox(b.setFromObject(x, false)))) return;
      found.push({ x, size: b.getSize(_sz).lengthSq() });
    });
  }
  const meshes = top(found, bounds.meshes, (f) => f.size).map((f) => f.x);
  const near = worldLights().filter((L) => takes(L) && !(L.obj && (out.has(L.obj) || under(L.obj))) && wide.some((bx) => bx.distanceToPoint(L.pos) <= L.range));
  const lights = top(near, bounds.lights, (L) => (Number.isFinite(L.intensity) ? L.intensity : 0) / (1 + Math.min(...boxes.map((bx) => bx.distanceToPoint(L.pos))) ** 2));
  return { meshes, lights, cut: { meshes: found.length - meshes.length, lights: near.length - lights.length } };
}
/** The `n` of `xs` that score highest (ties: the earlier), in their own order. */
function top(xs, n, score) {
  if (xs.length <= n) return xs;
  const keep = new Set(xs.map((x, i) => [score(x), i]).sort((a, c) => c[0] - a[0] || a[1] - c[1]).slice(0, n).map(([, i]) => i));
  return xs.filter((_, i) => keep.has(i));
}
const r4 = (v) => Math.round(v * 1e4) / 1e4;
/** The set as it stands on this page, to tell a room that changed: each mesh's geometry, materials (which, and how they look now:
 *  an edit writes into the one that is there) and world matrix (an instanced one's count and instance version), each light. */
export const signatureOf = ({ meshes, lights }) => JSON.stringify([
  meshes.map((x) => [x.geometry.uuid, matsOf(x).map((m) => [m.uuid, m.color?.getHex?.() ?? 0, m.emissive?.getHex?.() ?? 0, m.emissiveIntensity ?? 0]), x.matrixWorld.elements.map(r4),
    x.isInstancedMesh ? [x.count, x.instanceMatrix.version] : 0]),
  lights.map((L) => [L.key, L.pos.toArray().map(r4), L.color, L.intensity, L.range, L.decay, L.spot?.angle ?? null, L.spot?.inner ?? null, L.dir ? L.dir.toArray().map(r4) : null, L.oval ? [...L.oval, ...L.turn.toArray()].map(r4) : null])]);

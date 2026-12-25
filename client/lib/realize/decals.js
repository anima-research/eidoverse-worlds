// decals — draws the `decal` component (shared/decal.js; Godot's Decal): a picture laid on whatever solid thing its box holds.
//
// How: the triangles inside the box that face the projector are cut out of the things there (render/decal-patch.js) and drawn again
// just in front of themselves with the picture, lit as any surface is. Godot instead mixes a decal into the surface as it is
// shaded, which would cost every lit material here two texture units and a loop; three's DecalGeometry is this way too. So a
// decal's roughness is its own, not what is under it, and a transparent thing under one takes none.
//
// People never wear one (Godot's cull mask, held at that; so does the shadow patch under a body): skinned bodies and what they carry
// on the body layer are left out. A decal that hangs under a moving thing moves with it; over a thing that moves by itself the
// patch is cut again as it goes, one decal a frame.
import { THREE, ground as plainGround } from '../core.js';
import { bus } from '../base.js';
import { uv, texture, uniform, float, pow, abs, smoothstep, attribute, vec3 } from 'three/tsl';
import { entities, bags, drawnBagOf } from '../world.js';
import { getTerrainMesh, flatGroundY } from '../terrain.js';
import { RENDER_LAYER_BODY } from '../render/casters.js';
import { prepareMaterial } from '../render/materials.js';
import { giBoxLines, disposeGiBoxLines } from '../render/gi-outline.js';
import { boxesWanted } from '../edit/view-prefs.js';
import { isSelected } from '../edit/selection.js';
import { clipInto, patchGeometry } from '../render/decal-patch.js';
import { imageTexture } from './pictures.js';
import { decalOf } from '../../../shared/decal.js';
import { clientMayFetch } from '../../../shared/media-src.js';
import { allowUntrusted } from '../media-prefs.js';

const FADE = 0.3;                // Godot's upper_fade and lower_fade defaults: toward the top and bottom of the box
const SQUARE = [0.05, 0.35];     // it fades out as a surface turns edge-on, so a picture does not smear down the side of a thing
const LOOK_MS = 250;             // how often the things around are listed again (one that arrived, left or swapped its model)
const made = new Map();          // id → what is drawn for it
let editing = false, list = [], listedAt = -Infinity, turn = 0;
const _rel = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _c = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1);
const _sphere = new THREE.Sphere(), _im = new THREE.Matrix4(), _w = new THREE.Matrix4();

// a decal's pixels are the surface's own, so a click on both should land on the decal (Godot picks one by its box); only while building
const pick = function (ray, hits) { if (!editing) return; const from = hits.length; THREE.Mesh.prototype.raycast.call(this, ray, hits); for (let i = from; i < hits.length; i++) hits[i].distance -= 0.003; };

/** `order`: a fixed place among decals that overlap, the same on every page (by id): all of them before glass and water. */
const orderOf = (id) => { let h = 7; for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 9973; return -1 + h / 20000; };
function materialOf(d, tex) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const tint = uniform(new THREE.Color(d.modulate)), solid = uniform(d.opacity), t = texture(tex, uv()), at = attribute('uv1', 'vec2');
  m.userData.look = (n) => { tint.value.set(n.modulate); solid.value = n.opacity; };
  m.colorNode = t.rgb.mul(vec3(tint));
  m.opacityNode = t.a.mul(solid).mul(pow(float(1).sub(abs(at.x)).max(0), FADE)).mul(smoothstep(SQUARE[0], SQUARE[1], at.y));
  m.userData.onSurface = true;   // the occlusion of the surface under it is its own (render/ao.js)
  return m;
}
/** A picture that lies on something is its thing's own mark; with nothing under it, its thing wears the empty's (models.js syncMarker). */
function sees(e, on) { e.mesh.visible = on; if (e.root.userData.pictured !== on) { e.root.userData.pictured = on; bus.emit('pictured', e.id); } }
function drop(id) {
  const e = made.get(id); if (!e) return; made.delete(id); sees(e, false);
  e.mesh.removeFromParent(); e.mesh.geometry.dispose(); e.mesh.material.dispose(); if (e.tex?.userData?.owned) e.tex.dispose();
  if (e.lines) { e.lines.removeFromParent(); disposeGiBoxLines(e.lines); }
}
/** The box a decal paints into: what a selected one is marked with, as in Unity and Godot (build.js drawOutlines), and every one's for whoever asked for boxes. */
function syncLines(e) {
  const how = !editing ? null : isSelected(e.id) ? 'picked' : boxesWanted() ? 'none' : null; if (how === (e.lines?.userData.giOutline ?? null)) return;
  if (e.lines) { e.lines.removeFromParent(); disposeGiBoxLines(e.lines); e.lines = null; }
  if (how) { e.lines = giBoxLines(e.d.size, how); e.root.add(e.lines); }
}
async function put(id, data) {
  const root = entities.get(id), d = decalOf(data), had = made.get(id);
  // the same picture on the same thing: a value being dragged, so what is there is changed where it stands
  if (had && d && had.root === root && had.d.texture === d.texture && had.why !== 'image' && had.why !== 'untrusted') {
    had.d = d; had.key = null; had.look = true; had.mesh.material.userData.look?.(d); if (had.lines) { had.lines.removeFromParent(); disposeGiBoxLines(had.lines); had.lines = null; } syncLines(had); return;
  }
  drop(id); if (!root || !d) return;
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicNodeMaterial({ visible: false }));
  mesh.name = 'decal'; mesh.renderOrder = orderOf(id); mesh.raycast = pick; mesh.visible = false;   // until a patch is cut: three keeps the program a mesh first draws with, and one made for no vertices draws none after (seen on WebGL 2)
  mesh.userData = { decal: true, collision: false, noCamCollide: true, noWet: true, noCloudShadow: true };
  Object.defineProperty(mesh, 'castShadow', { get: () => false, set() {} });   // the surface under it casts already (render/casters.js marks a thing's meshes)
  const e = { id, d, root, mesh, tex: null, key: null, on: [], lines: null, why: null, ms: 0, at: 0, look: true };   // look: what lies in its box is to be found again, at its next turn
  root.add(mesh); made.set(id, e); syncLines(e);
  if (!clientMayFetch(d.texture, 'image', allowUntrusted())) { e.why = 'untrusted'; return; }
  let tex; try { tex = await imageTexture(d.texture, true); } catch (err) { if (made.get(id) === e) e.why = 'image'; console.warn(`[decals] ${id}: ${d.texture} could not be loaded`, err?.message ?? err); return; }
  if (made.get(id) !== e) { if (tex.userData?.owned) tex.dispose(); return; }
  e.tex = tex; mesh.material.dispose(); mesh.material = materialOf(e.d, tex); prepareMaterial(mesh.material, mesh); mesh.receiveShadow = true;
}

const shown = (o) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
const opaque = (m) => [].concat(m).some((x) => x && x.visible !== false && !x.transparent);
/** Everything a decal may lie on, with a sphere round each: the ground, and the solid meshes of placed things. */
function takeList() {
  list = [];
  const add = (o) => {
    const ud = o.userData ?? {};
    if (!o.isMesh || o.isSkinnedMesh || !o.geometry?.attributes?.position || ud.decal || ud.isBody || ud.isGizmo || ud.emptyMarker || ud.selectOutline || ud.noPick || ((ud.renderLayers ?? 1) & RENDER_LAYER_BODY)) return;
    if (!opaque(o.material) || !shown(o)) return;
    if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
    if (o.isInstancedMesh && !o.boundingSphere) o.computeBoundingSphere();
    list.push(o);
  };
  getTerrainMesh()?.traverse(add);
  for (const [, obj] of entities) { if (!obj || obj.userData?.placeholder || obj.userData?.isBody) continue; obj.traverse(add); }
}
// the bare world's floor is drawn round the eye, not a mesh that stays: a decal takes it as the plane it is
const FLOOR = new THREE.PlaneGeometry(400, 400, 1, 1).rotateX(-Math.PI / 2);
const floorAt = (x, z) => (!getTerrainMesh() && plainGround ? _w.makeTranslation(x, flatGroundY(), z) : null);

/** The decal's own frame in metres, in the world: its thing's place and turn, the thing's scale taken into the box. */
function frameOf(e, half) {
  e.root.matrixWorld.decompose(_p, _q, _s);
  half.set(Math.abs(_s.x) * e.d.size[0] / 2, Math.abs(_s.y) * e.d.size[1] / 2, Math.abs(_s.z) * e.d.size[2] / 2);
  return new THREE.Matrix4().compose(_p, _q, _one);
}
const near = (o, at, r) => { _sphere.copy(o.isInstancedMesh ? o.boundingSphere : o.geometry.boundingSphere).applyMatrix4(o.matrixWorld); return _sphere.center.distanceTo(at) <= _sphere.radius + r; };
// what a patch was cut from, to the millimetre, as a flat list: compared every frame for every decal, so no strings are built
const _key = [], mm = (v) => _key.push(Math.round(v * 1000) || 0);
const keyMatrix = (m) => { for (let i = 0; i < 16; i++) mm(m.elements[i]); };
function keyOf(half, inv, floor, on) {
  _key.length = 0; mm(half.x); mm(half.y); mm(half.z);
  if (floor) keyMatrix(_rel.multiplyMatrices(inv, floor));
  for (const o of on) {
    _key.push(o.uuid, o.geometry.uuid, o.geometry.attributes.position.version, o.isInstancedMesh ? o.count : -1, o.isInstancedMesh ? o.instanceMatrix.version : -1);
    keyMatrix(_rel.multiplyMatrices(inv, o.matrixWorld));
  }
  return _key;
}
const sameKey = (a, b) => { if (a?.length !== b.length) return false; for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false; return true; };

function step(e, relist) {
  const half = new THREE.Vector3(), world = frameOf(e, half), inv = world.clone().invert(), at = _c.setFromMatrixPosition(world), r = half.length();
  if (relist) e.on = list.filter((o) => near(o, at, r));
  const floor = floorAt(at.x, at.z);
  const now = keyOf(half, inv, floor, e.on); if (sameKey(e.key, now)) return false;
  const key = now.slice();
  const t0 = performance.now(), flat = []; e.why = null;
  let fits = !floor || clipInto(flat, FLOOR, inv.clone().multiply(floor), half);
  for (const o of e.on) {
    if (!fits) break;
    const rel = inv.clone().multiply(o.matrixWorld);
    if (!o.isInstancedMesh) fits = clipInto(flat, o.geometry, rel, half);
    else for (let i = 0; i < o.count && fits; i++) { o.getMatrixAt(i, _im); _sphere.copy(o.geometry.boundingSphere).applyMatrix4(_im.premultiply(o.matrixWorld)); if (_sphere.center.distanceTo(at) <= _sphere.radius + r) fits = clipInto(flat, o.geometry, inv.clone().multiply(_im), half); }
  }
  if (!fits) { flat.length = 0; e.why = 'detail'; console.warn(`[decals] ${e.id}: what is in its box is too finely modelled to lay a picture on (over 20,000 triangles). A smaller or shallower box takes less`); }
  const back = _inv.copy(e.root.matrixWorld).invert().multiply(world);
  e.mesh.geometry.dispose(); e.mesh.geometry = patchGeometry(flat, half, back); sees(e, flat.length > 0);
  e.key = key; e.ms = performance.now() - t0; e.at = t0;
  return true;
}
/** The frame's step: each decal is held against what stands round it, and at most one is cut again. One that takes long waits its turn longer. */
export function tickDecals(now = performance.now()) {
  if (!made.size) return;
  const relist = now - listedAt > LOOK_MS; if (relist) { listedAt = now; takeList(); }
  const all = [...made.values()]; let cut = false;
  for (let i = 0; i < all.length; i++) {
    const e = all[(turn + i) % all.length]; if (relist) e.look = true;
    if (cut || !e.tex || now - e.at < e.ms * 10) continue;
    const look = e.look; e.look = false; if (step(e, look)) { cut = true; turn = (turn + i + 1) % all.length; }
  }
}

bus.on('comp', ({ id, type, data }) => { if (type === 'decal') void put(id, data); });
bus.on('entity', ({ id, kind }) => {
  if (kind === 'remove' || kind === 'demote') drop(id);
  else if (kind === 'spawn') { const c = drawnBagOf(id); if (c?.decal || made.has(id)) void put(id, c?.decal); }
});
bus.on('world-reset', () => { for (const id of [...made.keys()]) drop(id); });
bus.on('media:trust', () => { for (const [id, c] of bags()) if (c?.decal) void put(id, c.decal); });
const allLines = () => { for (const e of made.values()) syncLines(e); };
bus.on('build-mode', (on) => { editing = !!on; allLines(); }); bus.on('view-prefs', allLines); bus.on('selection', allLines);

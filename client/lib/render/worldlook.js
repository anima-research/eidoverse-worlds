// worldlook — the world's authored look (shared/zone.js lookOf): @world.sky.gradient as a dome, and the sun, the first directional
// light by id (Godot's DirectionalLight3D: the light is the sun). The one writer of the sun's colour, intensity and direction while a
// directional light stands; the sky (sky.js) writes it otherwise. Moved out of realize/watervolumes.js (10-17), where it lived
// beside the water. Each frame, after the sky (main.js 'sky' system): the light's direction from its thing's pose (+Z toward
// the light, the realized host's when there is one), so a turning thing turns the sun. When the last one goes, the sun goes
// back to whatever wrote it since our last write, else to what it was before the light came (a world with no sky: rest).
import { THREE, TSL, scene, camera, sun } from '../core.js';
import { state, onWorldChange } from '../state.js';
import { bus } from '../base.js';
import { foldOfView, lookOf, lookChangeTouches } from '../../../shared/zone.js';
import { worldPose } from '../../../shared/protocol/simlayer.js';

let objects = () => new Map();
/** The realized things by id (main.js: world.js entities), for the sun thing's live pose. */
export function setLookObjects(fn) { objects = fn; }

let dirty = true, fold = { entities: {} }, light = null, dome = null, skySun = null, wrote = null, preview = null;
const ids = new Set();
onWorldChange((ev) => { if (lookChangeTouches(ev, ids)) dirty = true; });
// a Light card's drag on the sun thing (models.js previewLight), until the commit's change or the card's restore
bus.on?.('sun-preview', (p) => { preview = p; });

const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _d = new THREE.Vector3();
function poseFor(f, id) {
  const obj = objects().get(id);
  if (!obj) return worldPose(f, id);
  obj.updateWorldMatrix(true, false); obj.matrixWorld.decompose(_p, _q, _s);
  return { pos: _p.toArray(), q: _q.toArray(), scale: _s.toArray() };
}
function setDome(g) {
  if (dome) { scene.remove(dome); dome.geometry.dispose(); dome.material.dispose(); dome = null; }
  if (!g) return;
  const c = (v) => new THREE.Color().setRGB(v[0], v[1], v[2], THREE.LinearSRGBColorSpace);
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false }), y = TSL.positionLocal.y.div(18000);
  mat.colorNode = TSL.mix(TSL.mix(TSL.color(c(g.horizon)), TSL.color(c(g.top)), y.max(0).pow(0.45)), TSL.color(c(g.bottom ?? g.horizon)), y.negate().max(0).pow(0.45));
  dome = new THREE.Mesh(new THREE.SphereGeometry(18000, 32, 16), mat);
  dome.userData.skyExempt = true; dome.userData.noWet = true; dome.userData.noCloudShadow = true; dome.renderOrder = -100;
  scene.add(dome);
}
const snap = (L) => ({ color: L.color.getHex(), intensity: L.intensity, pos: L.position.toArray() });
const same = (a, b) => !!a && !!b && a.color === b.color && a.intensity === b.intensity && a.pos.every((v, i) => v === b.pos[i]);

/** The frame's step (`L`: the scene's sun; a test may pass its own). Returns the sun thing's id, or null. */
export function applyWorldLook(L = sun) {
  if (dirty) {
    dirty = false; preview = null; fold = foldOfView(state.st);
    const look = lookOf(fold, state.st?.sky, { poseOf: (id) => poseFor(fold, id) });
    ids.clear(); if (look.sun) ids.add(look.sun.id);
    setDome(look.gradient); light = look.sun;
  }
  if (dome) dome.position.copy(camera.position);
  const pose = light ? poseFor(fold, light.id) : null;
  if (!light || !pose) {
    if (skySun && same(snap(L), wrote)) { L.color.setHex(skySun.color); L.intensity = skySun.intensity; L.position.fromArray(skySun.pos); }
    skySun = wrote = null; return null;
  }
  if (!same(snap(L), wrote)) skySun = snap(L);   // written since by someone else (the sky): that is what to hand back
  _d.set(0, 0, 1).applyQuaternion(_q.fromArray(pose.q ?? [0, 0, 0, 1]));
  L.position.copy(_d.normalize()).multiplyScalar(60);   // toward the light, 60 m out: the sky's convention (sky.js renderSkyMesh)
  const pv = preview?.id === light.id ? preview : null;
  L.color.setHex(light.color); L.intensity = Math.max(0, Number.isFinite(pv?.intensity) ? pv.intensity : light.intensity);
  wrote = snap(L);
  return light.id;
}
/** EW / tests: the sun thing now, and whether a dome is drawn. */
export const worldLookDebug = () => ({ sun: light?.id ?? null, dome: !!dome, handingBack: !!skySun });

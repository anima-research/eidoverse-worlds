// worldlook — the world's authored sun (shared/zone.js lookOf): the first directional light by id that lights (Godot's DirectionalLight3D: the
// light is the sun; light.skyMode says whether the sky's drawn sun follows one too, followSky). @world.sky.gradient is drawn by the sky (sky/sky-gradient.js). The one writer of the sun's colour, intensity and direction while a
// directional light stands; the sky (sky.js) writes it otherwise. Moved out of realize/watervolumes.js (10-17), where it lived
// beside the water. Each frame, after the sky (main.js 'sky' system): the light's direction from its thing's pose (+Z toward
// the light, the realized host's when there is one), so a turning thing turns the sun. When the last one goes, the sun goes
// back to whatever wrote it since our last write, else to what it was before the light came (a world with no sky: rest).
import { THREE, sun } from '../core.js';
import { state, onWorldChange } from '../state.js';
import { bus, CONFIG } from '../base.js';
import { RIGS, RIG_ID } from '../../../shared/defaultrig.js';
// ?rig=studio|space|matte: another of the founding looks drawn over the founded light, in this viewer alone, while Rab chooses (shared/defaultrig.js)
const RIG_TRY = RIGS[CONFIG.params?.get?.('rig')] ?? null;
import { foldOfView, lookOf, lookChangeTouches } from '../../../shared/zone.js';
import { worldPose } from '../../../shared/protocol/simlayer.js';

let objects = () => new Map();
/** The realized things by id (main.js: world.js entities), for the sun thing's live pose. */
export function setLookObjects(fn) { objects = fn; }

let dirty = true, fold = { entities: {} }, light = null, follow = null, sent = null, skySun = null, wrote = null, preview = null;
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
const snap = (L) => ({ color: L.color.getHex(), intensity: L.intensity, pos: L.position.toArray() });
const same = (a, b) => !!a && !!b && a.color === b.color && a.intensity === b.intensity && a.pos.every((v, i) => v === b.pos[i]);

/** The frame's step (`L`: the scene's sun; a test may pass its own). Returns the sun thing's id, or null. */
export function applyWorldLook(L = sun) {
  if (dirty) {
    dirty = false; preview = null; fold = foldOfView(state.st);
    const look = lookOf(fold, state.st?.sky, { poseOf: (id) => poseFor(fold, id) });
    ids.clear(); if (look.sun) ids.add(look.sun.id); if (look.skySun) ids.add(look.skySun.id);
    light = look.sun; follow = look.skySun;
  }
  followSky();
  const pose = light ? poseFor(fold, light.id) : null;
  if (!light || !pose) {
    if (skySun && same(snap(L), wrote)) { L.color.setHex(skySun.color); L.intensity = skySun.intensity; L.position.fromArray(skySun.pos); }
    skySun = wrote = null; return null;
  }
  if (!same(snap(L), wrote)) skySun = snap(L);   // written since by someone else (the sky): that is what to hand back
  const tryRig = RIG_TRY && light.id === RIG_ID ? RIG_TRY : null;
  if (tryRig) _d.fromArray(tryRig.toward); else _d.set(0, 0, 1).applyQuaternion(_q.fromArray(pose.q ?? [0, 0, 0, 1]));
  L.position.copy(_d.normalize()).multiplyScalar(60);   // toward the light, 60 m out: the sky's convention (sky.js renderSkyMesh)
  const pv = preview?.id === light.id ? preview : null;
  L.color.setHex(tryRig ? tryRig.color : light.color); L.intensity = Math.max(0, Number.isFinite(pv?.intensity) ? pv.intensity : tryRig ? tryRig.intensity : light.intensity);
  wrote = snap(L);
  return light.id;
}
// The light the sky draws its sun at (light.skyMode), told to the sky when it comes, goes or turns by more than half a degree.
function followSky() {
  const pose = follow ? poseFor(fold, follow.id) : null;
  const to = pose ? _d.set(0, 0, 1).applyQuaternion(_q.fromArray(pose.q ?? [0, 0, 0, 1])).normalize().toArray() : null;
  if (to && sent ? to[0] * sent[0] + to[1] * sent[1] + to[2] * sent[2] > 0.99996 : to === sent) return;
  sent = to; bus.emit?.('sky-follow', { id: follow?.id ?? null, toward: to });
}
/** EW / tests: the sun thing now, the light the sky follows, and whether the sky's own sun is held to hand back. */
export const worldLookDebug = () => ({ sun: light?.id ?? null, sky: sent ? follow?.id ?? null : null, handingBack: !!skySun });

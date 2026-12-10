// sunlight — a world's directional light is the renderer's sun, as Godot's DirectionalLight3D is (there the sky draws no
// light of its own; here the sky's sun stands until a world places one). The first by id lights the world: its colour,
// its intensity (three's units, the sky's noon sun ≈ 2.6) and its -Z, read every frame from its thing, so a turning thing
// turns the sun. It casts through the sun's own cascades (sunatlas.js), under each viewer's shadow settings. The sky dome,
// its fill light and its ambient stay the sky's (Godot's sky reads the light's direction for its disc: not done here).
// Called each frame after the sky writes the sun (main.js 'sky' system); whatever wrote it since our last write (the
// sky, a weather change, rest) is what the sun goes back to when the last directional light goes.
import { THREE, sun } from '../core.js';

const lights = new Map();   // id -> { color, intensity, toward(out: Vector3) → out | null }
let skySun = null, wrote = null;
const _d = new THREE.Vector3();
const snap = (L) => ({ color: L.color.getHex(), intensity: L.intensity, pos: L.position.toArray() });
const same = (a, b) => a && b && a.color === b.color && a.intensity === b.intensity && a.pos.every((v, i) => v === b.pos[i]);

/** A directional light component (models.js syncCompLight), or null when it goes. */
export function setDirectional(id, spec) { if (spec) lights.set(id, spec); else lights.delete(id); }
/** The id whose light is the sun now (the first by id), or null. */
export const sunLightId = () => { let best = null; for (const id of lights.keys()) if (best === null || id < best) best = id; return best; };

/** Put the first directional light on the sun (`L`: the scene's sun; a test passes its own), or hand the sun back. */
export function applySunLight(L = sun) {
  const id = sunLightId(), s = id === null ? null : lights.get(id);
  const dir = s?.toward(_d);
  if (!s || !dir || dir.lengthSq() < 1e-12) {
    if (skySun && same(snap(L), wrote)) { L.color.setHex(skySun.color); L.intensity = skySun.intensity; L.position.fromArray(skySun.pos); }
    skySun = wrote = null; return null;
  }
  if (!same(snap(L), wrote)) skySun = snap(L);   // someone else wrote it since: that is the sky's sun now
  L.position.copy(dir.normalize()).multiplyScalar(60);   // toward the light, 60 m: the sky's convention (sky.js renderSkyMesh)
  L.target.position.set(0, 0, 0);
  L.color.setHex(s.color); L.intensity = s.intensity;
  wrote = snap(L);
  return id;
}

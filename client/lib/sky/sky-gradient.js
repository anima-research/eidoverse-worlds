// Engine's built-in OMI_environment_sky gradient sky dome (no -extras modules required).
// Renders { top, horizon, bottom? } (linear [r, g, b] in 0..1; absent bottom defaults to horizon)
// on the far plane via sky-far.js so world geometry always draws cleanly in front of it.
import { THREE, TSL, scene, camera } from '../core.js';
import { normalizeGradient } from '../../../shared/zone.js';
import { atFarPlane } from './sky-far.js';

const R = 10000;
const _eye = new THREE.Vector3();
let mesh = null;
let lastKey = '';

/** Normalize an OMI_environment_sky gradient ({ top, horizon, bottom? }), or null if absent/invalid. */
export const validGradient = normalizeGradient;

function paint(g) {
  if (!mesh || !g) return;
  const key = `${g.top.map((v) => v.toFixed(4)).join(',')}|${g.horizon.map((v) => v.toFixed(4)).join(',')}|${g.bottom.map((v) => v.toFixed(4)).join(',')}`;
  if (key === lastKey) return;
  lastKey = key;
  const pos = mesh.geometry.attributes.position;
  const col = mesh.geometry.attributes.color;
  const { top, horizon, bottom } = g;
  for (let i = 0; i < pos.count; i++) {
    const up = Math.max(-1, Math.min(1, pos.getY(i) / R));
    if (up >= 0) {
      const k = Math.sqrt(up);
      col.setXYZ(i, horizon[0] + (top[0] - horizon[0]) * k, horizon[1] + (top[1] - horizon[1]) * k, horizon[2] + (top[2] - horizon[2]) * k);
    } else {
      const k = Math.sqrt(-up);
      col.setXYZ(i, horizon[0] + (bottom[0] - horizon[0]) * k, horizon[1] + (bottom[1] - horizon[1]) * k, horizon[2] + (bottom[2] - horizon[2]) * k);
    }
  }
  col.needsUpdate = true;
}

let uTop = null, uHorizon = null, node = null;
/** The gradient over the horizon as one colour node by world direction (paint's curve), for the reflections (sky.js). */
export function gradientColor(g) {
  if (!TSL?.uniform) return null;   // a test's core
  if (!node) { uTop = TSL.uniform(new THREE.Vector3()); uHorizon = TSL.uniform(new THREE.Vector3());
    node = TSL.vec4(TSL.mix(uHorizon, uTop, TSL.sqrt(TSL.max(TSL.positionWorld.normalize().y, 0))), 1); }
  uTop.value.set(...g.top); uHorizon.value.set(...g.horizon);
  return node;
}

/** The active built-in gradient dome, when shown (for hideSkyForWater). */
export const gradientSkyObject = () => mesh;

/** Show (or repaint) the engine's built-in gradient sky dome. */
export function showGradientSky(gradient) {
  const g = validGradient(gradient);
  if (!g) return false;
  if (!mesh) {
    const geo = new THREE.SphereGeometry(R, 32, 16);
    geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3));
    const Mat = THREE.MeshBasicNodeMaterial ?? THREE.MeshBasicMaterial;
    const mat = new Mat({ vertexColors: true, side: THREE.BackSide, depthWrite: false, fog: false });
    if (atFarPlane && 'vertexNode' in mat) mat.vertexNode = atFarPlane;
    mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'gradient sky';
    mesh.renderOrder = -101;
    mesh.frustumCulled = false;
    mesh.userData.noCamCollide = true;
    mesh.userData.noSupportCheck = true;
    mesh.userData.noWet = true;
    mesh.userData.noCloudShadow = true;
    lastKey = '';
  }
  mesh.position.copy(camera.getWorldPosition(_eye));
  if (!mesh.parent) scene.add(mesh);
  paint(g);
  return true;
}

/** Keep the gradient dome centered on the camera eye each frame. */
export function updateGradientSky() {
  if (!mesh?.parent) return;
  mesh.position.copy(camera.getWorldPosition(_eye));
}

/** Tear down and dispose the gradient dome when switching to another sky implementation. */
export function hideGradientSky() {
  if (!mesh) return;
  mesh.removeFromParent();
  mesh.geometry?.dispose?.();
  mesh.material?.dispose?.();
  mesh = null;
  lastKey = '';
}

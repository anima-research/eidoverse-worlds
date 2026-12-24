import { THREE, scene, camera } from '../core.js';
import { bus } from '../base.js';
import { atFarPlane } from './sky-far.js';
import { skyColorOn, skyColorKey, paintedAt } from './sky-color.js';

const R = 14000;
let mesh = null, uni = null, lastKey = '', own = false;

// the world's own colour, on the same painted dome (finer rings): this is what is left when a card's shader limit refused the
// sky, so it asks for no more shader than the two colours do
function paintOwn() {
  const at = paintedAt(), key = `${skyColorKey()} ${at.bright.map((v) => v.toFixed(3))}`;
  if (key === lastKey) return;
  lastKey = key;
  const pos = mesh.geometry.attributes.position, col = mesh.geometry.attributes.color;
  for (let i = 0; i < pos.count; i++) { const y = pos.getY(i) / R, c = at.color(y), dim = y < -1e-3 ? 0.55 : 1; col.setXYZ(i, c[0] * dim, c[1] * dim, c[2] * dim); }
  col.needsUpdate = true;
}

function paint() {
  const zen = uni?.zenith?.value, hor = uni?.horizon?.value;
  if (mesh && own) return paintOwn();
  if (!mesh || !zen || !hor) return;
  const key = `${zen.x.toFixed(3)},${zen.y.toFixed(3)},${zen.z.toFixed(3)}|${hor.x.toFixed(3)},${hor.y.toFixed(3)},${hor.z.toFixed(3)}`;
  if (key === lastKey) return;
  lastKey = key;
  const pos = mesh.geometry.attributes.position, col = mesh.geometry.attributes.color;
  for (let i = 0; i < pos.count; i++) {
    const up = pos.getY(i) / R;
    const k = up > 0 ? Math.sqrt(up) : 0;
    const dim = up < 0 ? 0.55 : 1;
    col.setXYZ(i, (hor.x + (zen.x - hor.x) * k) * dim, (hor.y + (zen.y - hor.y) * k) * dim, (hor.z + (zen.z - hor.z) * k) * dim);
  }
  col.needsUpdate = true;
}

/** The interim gradient mesh, when built (unfogged — hidden under the world's water). */
export const interimSkyObject = () => mesh;
/** Show the stand-in, fed by the sky system's {zenith, horizon} vec3 uniforms. */
export function showInterimSky(uniforms) {
  uni = uniforms ?? null;
  if (mesh && own !== skyColorOn()) { mesh.removeFromParent(); mesh.geometry.dispose(); mesh.material.dispose(); mesh = null; }   // the world's colour came or went
  if (!mesh) {
    own = skyColorOn();
    const g = new THREE.SphereGeometry(R, 32, own ? 64 : 16);
    g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3));
    mesh = new THREE.Mesh(g, new THREE.MeshBasicNodeMaterial({ vertexColors: true, side: THREE.BackSide, depthWrite: false, fog: false }));
    mesh.material.vertexNode = atFarPlane;
    mesh.name = 'interim sky'; mesh.renderOrder = -101; mesh.frustumCulled = false; mesh.userData.noCamCollide = true;
    mesh.userData.noSupportCheck = true;
    lastKey = '';
  }
  if (!mesh.parent) { scene.add(mesh); bus.emit('sky-interim', true); }
  paint();
}

/** Per frame while shown: follow the eye, repaint when the palette moved. */
export function updateInterimSky() {
  if (!mesh?.parent) return;
  camera.getWorldPosition(mesh.position); mesh.position.y = 0;
  paint();
}

export function hideInterimSky() {
  if (!mesh) return;
  const was = !!mesh.parent;
  mesh.removeFromParent(); mesh.geometry.dispose(); mesh.material.dispose(); mesh = null; uni = null;
  if (was) bus.emit('sky-interim', false);
}
export const interimSkyShown = () => !!mesh?.parent;

// farboxes — everything too far away to load, as one draw: a solid box each, the size of its model. A box apiece was a draw
// apiece, about 2,600 a frame in a world of ten thousand things over 2 km. realize/models.js holds the box of each stand-in
// here: it is drawn while it is visible. The box itself stays in the scene, undrawn, for what clicks, frames or measures the thing.
import { THREE, scene } from '../core.js';

/** What a far thing's own mesh wears: never drawn, still hit by a ray. */
export const UNDRAWN = new THREE.MeshBasicNodeMaterial({ visible: false });

const held = new Set(), fresh = new Set();   // fresh: not placed in the world yet
let boxes = null, geometry = null, material = null;

function room(n) {
  if (boxes && n <= boxes.instanceMatrix.count) return;
  // three keeps few matrices in a uniform block and many in an attribute: 2048 is past the usual limit, so one program does
  let size = 2048; while (size < n) size *= 2;
  geometry ??= new THREE.BoxGeometry(1, 1, 1);
  material ??= new THREE.MeshStandardNodeMaterial({ color: 0x8a9099, roughness: 1, metalness: 0 });
  if (boxes) { scene.remove(boxes); boxes.dispose(); }
  boxes = new THREE.InstancedMesh(geometry, material, size);
  boxes.name = 'far boxes'; boxes.count = 0;
  boxes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  boxes.frustumCulled = false;   // they stand all round you
  boxes.castShadow = boxes.receiveShadow = false;
  boxes.raycast = () => {};
  boxes.userData = { noWet: true, noCloudShadow: true, noCamCollide: true, noSupportCheck: true, noPick: true, noMaterialOverride: true, skyExempt: true, collision: false };
  scene.add(boxes);
}

/** Draw `mesh` (a unit box, scaled and placed) as a far box from the next frame on, whenever it is visible, until it leaves the scene. */
export function holdFarBox(mesh) { held.add(mesh); fresh.add(mesh); }

/** Each frame, after what moves has moved: copy the places that changed. */
export function tickFarBoxes() {
  if (!held.size && !boxes?.count) return;
  room(held.size);
  const to = boxes.instanceMatrix.array; let n = 0, changed = false;
  for (const mesh of held) {
    let top = mesh, shown = mesh.visible; for (; top.parent; top = top.parent) shown &&= top.visible;
    if (top !== scene) { held.delete(mesh); fresh.delete(mesh); continue; }
    if (!shown) continue;
    if (fresh.delete(mesh)) mesh.updateWorldMatrix(true, false);
    const from = mesh.matrixWorld.elements, at = n++ * 16;
    for (let k = 0; k < 16; k++) if (to[at + k] !== Math.fround(from[k])) { to.set(from, at); changed = true; break; }
  }
  boxes.count = n; boxes.visible = n > 0;
  if (changed) { boxes.instanceMatrix.clearUpdateRanges(); boxes.instanceMatrix.addUpdateRange(0, n * 16); boxes.instanceMatrix.needsUpdate = true; }
}
export const farBoxStats = () => ({ held: held.size, drawn: boxes?.count ?? 0 });

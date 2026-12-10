import { THREE } from '../core.js';
import { isCasting } from './lightrig.js';

/** A bare gizmo mesh — the visible, always-cheap part. Used both for a placed
 *  light and as the placement ghost. */
export function makeLightGizmo(color = 0xffd9a0) {
  const m = new THREE.Mesh(
    new THREE.SphereGeometry(0.13, 16, 12),
    new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(color), toneMapped: false, fog: false }),   // an editor aid: unfogged, as Godot's gizmos (taa-pixels TZ1)
  );
  m.userData.perfscopeIgnore = true;
  m.userData.noCamCollide = true;
  m.castShadow = m.receiveShadow = false;
  m.userData.noWet = true;
  m.userData.noCloudShadow = true;
  m.userData.isGizmo = true;
  m.userData.noMaterialOverride = true;
  return m;
}

export const lightCasting = (id) => isCasting(`complight:${id}`);

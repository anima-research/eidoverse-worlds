// gioutline — a gi-volume's box as the builder sees it, apart from the bake (render/gi.js), so the editor can draw and
// place one without loading three's grid code or the renderer.
import { THREE } from '../core.js';
import { markHelper } from './layers.js';
import { ROOM_BOX } from '../../../shared/zone.js';

/** What Create ▸ GI volume places: a room-sized box standing on the click. */
export const GI_PLACE = Object.freeze({ size: ROOM_BOX, label: 'GI volume' });
/** A volume's outline in builder mode, by where its stored bake stands (render/gi.js bakeStatus). */
export const GI_OUTLINE = Object.freeze({ baked: 0xffc070, baking: 0x66ccff, stale: 0xff7a6a, refused: 0xff7a6a, none: 0x8a8a8a });
/** How bright the part behind walls is, of the part in front: Godot's unselected-gizmo alpha (EditorNode3DGizmoPlugin::create_material, × 0.3). */
export const GI_BEHIND = 0.3;
const OPACITY = 0.85;
const quiet = (m) => { m.raycast = () => {}; m.castShadow = m.receiveShadow = false; return m; };
/** A box's edges, never picked or baked (three's Line raycast would catch every click inside the room): full where nothing is
 *  in front of them, dimmed to GI_BEHIND where a wall is (a child drawn only where the depth test fails, as Unity's handles do). */
export function giBoxLines(size, status) {
  const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(...size)), color = GI_OUTLINE[status] ?? GI_OUTLINE.none;
  const m = quiet(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: OPACITY, depthWrite: false, fog: false })));
  const behind = quiet(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: OPACITY * GI_BEHIND, depthWrite: false, depthFunc: THREE.GreaterDepth, fog: false })));
  m.renderOrder = 998; behind.renderOrder = 997; behind.userData = { isGizmo: true, noPick: true, noCamCollide: true, perfscopeIgnore: true, noWet: true, noCloudShadow: true, giBehind: true };
  m.add(behind);
  m.userData = { isGizmo: true, noPick: true, noCamCollide: true, perfscopeIgnore: true, noWet: true, noCloudShadow: true, giOutline: status };
  return markHelper(m);
}
/** Frees what giBoxLines made (one geometry, two materials). */
export function disposeGiBoxLines(m) { m.geometry.dispose(); m.material.dispose(); for (const c of m.children) c.material?.dispose(); }

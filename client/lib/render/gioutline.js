// gioutline — a gi-volume's box as the builder sees it, apart from the bake (render/gi.js), so the editor can draw and
// place one without loading three's grid code or the renderer.
import { THREE } from '../core.js';
import { ROOM_BOX } from '../../../shared/zone.js';

/** What Create ▸ GI volume places: a room-sized box standing on the click. */
export const GI_PLACE = Object.freeze({ size: ROOM_BOX, label: 'GI volume' });
/** A volume's state on this viewer, as its builder-mode outline shows it. */
export const GI_OUTLINE = Object.freeze({ ghost: 0xffffff, baked: 0xffc070, baking: 0x66ccff, stale: 0x66ccff, off: 0x8a8a8a });
/** Each volume's state as its outline last showed it (render/gi.js writes it in builder mode; the Inspector's status line reads it). */
export const giStatus = new Map();
/** A box's edges, never picked or baked (three's Line raycast would catch every click inside the room). */
export function giBoxLines(size, status) {
  const m = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(...size)),
    new THREE.LineBasicMaterial({ color: GI_OUTLINE[status] ?? GI_OUTLINE.off, transparent: true, opacity: 0.85, depthTest: false, fog: false }));
  m.raycast = () => {};
  m.renderOrder = 998; m.castShadow = m.receiveShadow = false;
  m.userData = { isGizmo: true, noPick: true, noCamCollide: true, perfscopeIgnore: true, noWet: true, noCloudShadow: true, giOutline: status };
  return m;
}

import * as TSL from 'three/tsl';
import { THREE, scene, REST } from '../core.js';
import { cameraPositionPrevious } from '../render/velocity.js';

let dome = null;

function build() {
  const up = TSL.positionGeometry.normalize().y;
  const sky = TSL.mix(TSL.color(REST.dark), TSL.reference('color', 'color', scene.fog), TSL.exp(TSL.max(up, 0).mul(-16)));
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  mat.name = 'construct sky'; mat.colorNode = sky;
  mat.positionNode = TSL.positionLocal.add(TSL.cameraPosition);
  mat.positionPreviousNode = TSL.positionLocal.add(cameraPositionPrevious);         // …last frame round last frame's eye (render/velocity.js)
  const m = new THREE.Mesh(new THREE.SphereGeometry(9000, 48, 24), mat);
  m.name = 'construct sky'; m.renderOrder = -100; m.frustumCulled = false; m.raycast = () => {};
  m.userData = { noPick: true, skyExempt: true, noCamCollide: true, noSupportCheck: true, perfscopeIgnore: true, noWet: true, noCloudShadow: true };
  return m;
}

let wanted = false, underWater = false;
const apply = () => { if (wanted && !underWater && !dome) { dome = build(); scene.add(dome); } if (dome) dome.visible = wanted && !underWater; };
export function showConstructSky(on) { wanted = !!on; apply(); }
/** Hidden while the eye is under water, whatever was asked (sky.js hideSkyForWater); what was asked holds again after. */
export function hideConstructForWater(hide) { underWater = !!hide; apply(); }
export const constructSkyShown = () => !!dome?.visible;

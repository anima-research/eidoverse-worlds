// construct — what stands above the default ground when a world has no sky of its own: the scene's dark, and a low glow along
// the horizon in the fog's colour (core.js REST.haze, unless the world sets environment.fogLightColor: the ground fades into
// that same colour, so the two meet without a line). One shader on one dome that travels with the eye. sky.js shows it when it
// takes a sky down (clearSky) and hides it before it draws one, and hides it with the rest of the sky while the eye is
// under water: it is not seen under an authored sky or under water.
import * as TSL from 'three/tsl';
import { THREE, scene, REST } from '../core.js';
import { cameraPositionPrevious } from '../render/velocity.js';

let dome = null;

function build() {
  const up = TSL.positionGeometry.normalize().y;
  // the glow: the fog's colour (the haze, unless the world sets its own) at and under the horizon, thinning into the dark with height
  const sky = TSL.mix(TSL.color(REST.dark), TSL.reference('color', 'color', scene.fog), TSL.exp(TSL.max(up, 0).mul(-16)));
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  mat.name = 'construct sky'; mat.colorNode = sky;
  mat.positionNode = TSL.positionLocal.add(TSL.cameraPosition);                     // it travels with the eye
  mat.positionPreviousNode = TSL.positionLocal.add(cameraPositionPrevious);         // …last frame round last frame's eye (render/velocity.js)
  const m = new THREE.Mesh(new THREE.SphereGeometry(9000, 48, 24), mat);
  m.name = 'construct sky'; m.renderOrder = -100; m.frustumCulled = false; m.raycast = () => {};
  m.userData = { noPick: true, skyExempt: true, noCamCollide: true, noSupportCheck: true, perfscopeIgnore: true, noWet: true, noCloudShadow: true };
  return m;
}

let wanted = false, underWater = false;
const apply = () => { if (wanted && !underWater && !dome) { dome = build(); scene.add(dome); } if (dome) dome.visible = wanted && !underWater; };
/** Show or hide the construct's sky (sky.js: shown when no sky is drawn). Built on first show. */
export function showConstructSky(on) { wanted = !!on; apply(); }
/** Hidden while the eye is under water, whatever was asked (sky.js hideSkyForWater); what was asked holds again after. */
export function hideConstructForWater(hide) { underWater = !!hide; apply(); }
export const constructSkyShown = () => !!dome?.visible;

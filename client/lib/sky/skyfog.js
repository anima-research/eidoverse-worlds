// skyfog — the world's fog layer (environment.fogHeight, render/airfog.js) over the sky. The skies are not fogged by
// distance, and never were; but a layer you stand in hides the horizon and thins towards overhead, and one you look down
// on reaches out to the horizon, and a clear sky down to the ground would cut it off in a line. So one dome is drawn over
// whichever sky is up, in the fog's colour, as thick as the layer is along that way out to FAR. There is none until a world asks.
import * as TSL from 'three/tsl';
import { THREE, scene, camera } from '../core.js';
import { fogLayerOn, fogLayerShare, muteFogLayer } from '../render/airfog.js';
import { atFarPlane } from './sky-far.js';

const FAR = 400;   // metres a look at the sky goes on through the layer: a little past the ground's own end, so a layer seen from above softens into the horizon
let dome = null, hidden = false;

function build() {
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false, fog: false });
  mat.name = 'sky fog'; mat.vertexNode = atFarPlane;
  mat.colorNode = TSL.reference('color', 'color', scene.fog);
  mat.opacityNode = fogLayerShare(TSL.cameraPosition.add(TSL.positionLocal.normalize().mul(FAR)));
  const m = new THREE.Mesh(new THREE.SphereGeometry(10000, 48, 24), mat);
  // see-through, so after every solid thing and behind them all; before the ground's thinning rim (−10), water and glass,
  // after the detailed sky's see-through cloud dome (−98)
  m.name = 'sky fog'; m.renderOrder = -50; m.frustumCulled = false; m.raycast = () => {};
  m.userData = { noPick: true, skyExempt: true, noCamCollide: true, noSupportCheck: true, perfscopeIgnore: true, noWet: true, noCloudShadow: true };
  return m;
}
/** Every frame (sky.js updateSky): the dome rides the eye, and is drawn while a layer has any density. */
export function updateSkyFog(perMetre) {
  if (!fogLayerOn()) return;
  if (!dome) scene.add(dome = build());
  camera.getWorldPosition(dome.position);
  dome.visible = !hidden && perMetre !== 0;
}
/** Under water the sky is not seen, and neither is this, nor the layer on anything else. */
export function hideSkyFogForWater(hide) { hidden = !!hide; muteFogLayer(hidden); if (dome && hide) dome.visible = false; }

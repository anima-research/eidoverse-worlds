// construct — what stands above the default ground when a world has no sky of its own: the scene's dark, a still field of
// faint stars, and a low glow along the horizon in the haze's colour (core.js REST.haze: the ground fades into that same
// colour, so the two meet without a line). One shader on one dome that travels with the eye. sky.js shows it when it
// takes a sky down (clearSky) and hides it before it draws one, so nothing of it is seen under an authored sky.
import * as TSL from 'three/tsl';
import { THREE, scene, REST } from '../core.js';

export const CONSTRUCT = Object.freeze({ radius: 9000, glowFall: 16, cells: 96, share: 0.04, starPx: 1.3, star: 0xdfeee9, lowest: 0.035 });
let dome = null;

const hash3 = (p) => TSL.fract(TSL.sin(TSL.dot(p, TSL.vec3(127.1, 311.7, 74.7))).mul(43758.5453));

function build() {
  const dir = TSL.positionGeometry.normalize(), up = dir.y;
  // the glow: the haze's colour at and under the horizon, thinning into the dark with height
  const sky = TSL.mix(TSL.color(REST.dark), TSL.color(REST.haze), TSL.exp(TSL.max(up, 0).mul(-CONSTRUCT.glowFall)));
  // the stars: the sphere of directions cut into cells, a star in a few of them, at a place and a strength its cell's
  // number decides. Nothing moves and nothing depends on time, so a star stays where it is and does not twinkle.
  const at = dir.mul(CONSTRUCT.cells), cell = TSL.floor(at);
  const lit = TSL.step(1 - CONSTRUCT.share, hash3(cell));
  const offset = TSL.vec3(hash3(cell.add(11.3)), hash3(cell.add(23.7)), hash3(cell.add(37.1))).mul(0.5).add(0.25);   // kept off the cell's faces, so no star is cut
  const away = at.sub(cell.add(offset)).length();
  const px = TSL.fwidth(at).length().mul(0.58);                                    // one pixel, in cells
  const dot = TSL.float(1).sub(TSL.smoothstep(px.mul(CONSTRUCT.starPx * 0.4), px.mul(CONSTRUCT.starPx), away));
  const strength = TSL.pow(hash3(cell.add(51.9)), 3).mul(0.55).add(0.05);          // most are dim; a few stand out
  const stars = dot.mul(lit).mul(strength).mul(TSL.smoothstep(CONSTRUCT.lowest, CONSTRUCT.lowest * 4, up));
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  mat.name = 'construct sky'; mat.colorNode = sky.add(TSL.color(CONSTRUCT.star).mul(stars));
  mat.positionNode = TSL.positionLocal.add(TSL.cameraPosition);                     // it travels with the eye: no star is ever nearer
  const m = new THREE.Mesh(new THREE.SphereGeometry(CONSTRUCT.radius, 48, 24), mat);
  m.name = 'construct sky'; m.renderOrder = -100; m.frustumCulled = false; m.raycast = () => {};
  m.userData = { noPick: true, skyExempt: true, noCamCollide: true, noSupportCheck: true, perfscopeIgnore: true, noWet: true, noCloudShadow: true };
  return m;
}

/** Show or hide the construct's sky. Built on first show. */
export function showConstructSky(on) {
  if (!on) { if (dome) dome.visible = false; return; }
  if (!dome) { dome = build(); scene.add(dome); }
  dome.visible = true;
}
export const constructSkyShown = () => !!dome?.visible;

// construct — what stands above the default ground when a world has no sky of its own: the scene's dark, a still field of
// faint stars, and a low glow along the horizon in the fog's colour (core.js REST.haze, unless the world sets
// environment.fogLightColor: the ground fades into that same colour, so the two meet without a line). One shader on one dome that travels with the eye. sky.js shows it when it
// takes a sky down (clearSky) and hides it before it draws one, and hides it with the rest of the sky while the eye is
// under water: it is not seen under an authored sky or under water.
import * as TSL from 'three/tsl';
import { THREE, scene, REST } from '../core.js';
import { cameraPositionPrevious } from '../render/velocity.js';

// `stars: false` leaves the dark and the glow alone: the one line to change for a plain void
export const CONSTRUCT = Object.freeze({ stars: false, radius: 9000, glowFall: 16, cells: 96, share: 0.04, starPx: 1.3, star: 0xdfeee9, lowest: 0.035 });
let dome = null;

// a cell's number, 0..1, by integer arithmetic (multiply, xor, shift): exact on every GPU. A sin-based hash loses its
// low bits on phone and headset GPUs and comes out in bands, and the float hashes tried in its place were not even.
const U = (n) => TSL.uint(n);
const hash3 = TSL.Fn(([p]) => { const c = TSL.uvec3(TSL.ivec3(p));
  const a = c.x.mul(U(73856093)).bitXor(c.y.mul(U(19349663))).bitXor(c.z.mul(U(83492791))).toVar();
  a.assign(a.bitXor(a.shiftRight(U(13))).mul(U(1274126177))); a.assign(a.bitXor(a.shiftRight(U(16))));
  return TSL.float(a.bitAnd(U(0xffffff))).div(16777216); });

function build() {
  const dir = TSL.positionGeometry.normalize(), up = dir.y;
  // the glow: the fog's colour (the haze, unless the world sets its own) at and under the horizon, thinning into the dark with height
  const sky = TSL.mix(TSL.color(REST.dark), TSL.reference('color', 'color', scene.fog), TSL.exp(TSL.max(up, 0).mul(-CONSTRUCT.glowFall)));
  // the stars: the sphere of directions cut into cells, a star in a few of them, at a place and a strength its cell's
  // number decides. Nothing moves and nothing depends on time, so a star stays where it is and does not twinkle.
  const at = dir.mul(CONSTRUCT.cells), cell = TSL.floor(at);
  // one number per cell does it all: the top `share` of cells hold a star, and how far into that share a cell falls
  // (0..1) places the star and sets its strength. (Three more hashes of shifted cells came out tied to the first.)
  const h = hash3(cell), lit = TSL.step(1 - CONSTRUCT.share, h), t = h.sub(1 - CONSTRUCT.share).div(CONSTRUCT.share).clamp(0, 1);
  const offset = TSL.fract(TSL.vec3(t.mul(7.31), t.mul(13.73), t.mul(29.17))).mul(0.5).add(0.25);   // kept off the cell's faces, so no star is cut
  const away = at.sub(cell.add(offset)).length();
  const px = TSL.fwidth(at).length().mul(0.58);                                    // one pixel, in cells
  const dot = TSL.float(1).sub(TSL.smoothstep(px.mul(CONSTRUCT.starPx * 0.4), px.mul(CONSTRUCT.starPx), away));
  const strength = TSL.pow(t, 3).mul(0.55).add(0.05);                              // most are dim; a few stand out
  const stars = dot.mul(lit).mul(strength).mul(TSL.smoothstep(CONSTRUCT.lowest, CONSTRUCT.lowest * 4, up));
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  mat.name = 'construct sky'; mat.colorNode = CONSTRUCT.stars ? sky.add(TSL.color(CONSTRUCT.star).mul(stars)) : sky;
  mat.positionNode = TSL.positionLocal.add(TSL.cameraPosition);                     // it travels with the eye: no star is ever nearer
  mat.positionPreviousNode = TSL.positionLocal.add(cameraPositionPrevious);         // …last frame round last frame's eye (render/velocity.js)
  const m = new THREE.Mesh(new THREE.SphereGeometry(CONSTRUCT.radius, 48, 24), mat);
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

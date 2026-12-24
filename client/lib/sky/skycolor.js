// skycolor — a world's own sky colour (@world.sky.color: a flat colour or a gradient, shared/gradient.js), one ramp read by
// all three skies: the detailed sky (dressDetailedSky: the asset library's own shader, unedited, handed the ramp through its
// hooks), the built-in sky (a dome of ours in SkyMesh's place, with a sun and SkyMesh's clouds) and the plain stand-in of a
// weak card (sky_interim.js, the ramp painted on its dome). How bright it is at an hour is one rule, shared/gradient.js skyBrightness.
import { THREE, TSL, scene, camera } from '../core.js';
import { atFarPlane } from './sky-far.js';
import { gradientRamp, skyBrightness } from '../../../shared/gradient.js';

const N = 256, R = 10000;
let on = false, key = '', ramp = null, soft = [0, 0, 0], tex = null, G = null;
const vec = (a) => new THREE.Vector3(...a);

/** Take the world's colour (null: the sky's own). True when it changed. */
export function setSkyColor(color) {
  const k = color == null ? '' : JSON.stringify(color);
  if (k === key) return false;
  const next = color == null ? null : gradientRamp(color, N);   // before anything is taken: a colour that can't be read changes nothing
  key = k; on = next !== null;
  if (!on) return true;
  ramp = next;
  // the soft light a colour all round gives level ground: its mean over the half sphere, by the cosine of the angle from up
  soft = [0, 0, 0]; let w = 0;
  for (let i = 0; i < N; i++) { const e = (i / (N - 1)) * Math.PI / 2, x = Math.sin(e) * Math.cos(e); w += x; for (let c = 0; c < 3; c++) soft[c] += ramp[i * 4 + c] * x; }
  soft = soft.map((v) => v / w);
  if (!THREE.DataTexture) return true;   // a test's core
  const half = Uint16Array.from(ramp, (v) => THREE.DataUtils.toHalfFloat(v));   // half float: filtered on every card, where 32-bit is not
  if (!tex) { tex = new THREE.DataTexture(half, N, 1, THREE.RGBAFormat, THREE.HalfFloatType); tex.name = 'sky colour ramp'; tex.minFilter = tex.magFilter = THREE.LinearFilter; }
  else tex.image.data.set(half);
  tex.needsUpdate = true;
  return true;
}
export const skyColorOn = () => on;
export const skyColorKey = () => key;
/** The horizon's colour and the sky's soft light at a brightness, linear [r, g, b]. */
export const horizonAt = (k) => [0, 1, 2].map((c) => ramp[c] * k);
export const softAt = (k) => soft.map((v) => v * k);

/** The brightness before a sky has worked out its own (the stand-in while the detailed sky is built). */
export const setBrightness = (k) => { if (TSL?.uniform) uniforms().bright.value.set(k, k, k); };
const uniforms = () => (G ??= { bright: TSL.uniform(vec([1, 1, 1])), sunDir: TSL.uniform(vec([0, 1, 0])), sunColor: TSL.uniform(vec([1, 1, 1])), soft: TSL.uniform(vec([0, 0, 0])), cover: TSL.uniform(0),
  // the detailed sky's weather on it: x grey, y dark, z the horizon's own darkening, w how much of our hook the library lets through
  weather: TSL.uniform(new THREE.Vector4(0, 1, 1, 1)), tint: TSL.uniform(vec([1, 1, 1])), baseLow: TSL.uniform(vec([0, 0, 0])), baseHigh: TSL.uniform(vec([0, 0, 0])) });
// 0 at the horizon and under it, 1 straight up, by the angle: 0.5 is 45° up (Godot's ProceduralSky measures it the same way)
const heightOf = (dir) => TSL.asin(TSL.clamp(dir.y, 0, 1)).mul(2 / Math.PI);
const rampAt = (at) => TSL.texture(tex, TSL.vec2(at.mul((N - 1) / N).add(0.5 / N), 0.5)).level(0).rgb.mul(uniforms().bright);
/** The colour alone along a direction node, at the brightness of the hour. */
export const skyColorNode = (dir) => rampAt(heightOf(dir));

// ---- the detailed sky -----------------------------------------------------------------------------------------------
/** The options the library's sky is built with, so that its own shader draws our colour: `celestial` is its hook over the
 *  background, under the sun's disc and the clouds, in the picture and in its reflection bake alike. It takes the library's
 *  two-colour blend out and puts the ramp in, greyed and darkened as weather_system.js does the blend (mixG). */
export function detailedSkyOptions() {
  const u = uniforms();
  return { paletteTint: {}, celestial: (dir, col) => {
    const at = heightOf(dir), c = rampAt(at).toVar(), s = TSL.mix(u.weather.z, 1, at);
    const grey = TSL.dot(c, TSL.vec3(0.35, 0.5, 0.15)).mul(s).mul(u.tint);
    const ours = TSL.mix(c, grey, u.weather.x).mul(u.weather.y).mul(s);
    const theirs = TSL.mix(u.baseLow, u.baseHigh, TSL.pow(TSL.clamp(dir.y.mul(1.35).add(0.02), 0, 1), 0.55));
    // the library fades this hook out under thick cloud (celestialVisibility): divided out, so only its darkest storm, which hides the sky whole, falls back to the blend
    return col.add(ours.sub(theirs).div(TSL.max(u.weather.w, 0.02)));
  } };
}
const mixG = (rgb, s, w, k, tint) => { const g = (w.grey ?? 0) * k, d = 1 - (1 - (w.dark ?? 1)) * k, l = (rgb[0] * 0.35 + rgb[1] * 0.5 + rgb[2] * 0.15) * s;
  return rgb.map((v, i) => (v + (l * tint[i] - v) * g) * d * s); };
/** Hand a library sky built with detailedSkyOptions() our colours wherever it works out the hour's: its horizon and overhead
 *  colours, and so its fog, its soft light, the clouds' shaded sides and the rain. `tint` is the paletteTint it was built with;
 *  weatherOf() its weather system, born after it. Returns what to call after the library's own update, every frame. */
export function dressDetailedSky(sys, weatherOf, tint) {
  if (!sys?.setSun || !sys.state) return null;
  const setSun = sys.setSun.bind(sys), u = uniforms();
  Object.assign(sys.uniforms, { ourBright: u.bright, ourWeather: u.weather, ourTint: u.tint, ourLow: u.baseLow, ourHigh: u.baseHigh });   // held still with the library's own while a bake is drawn in slices (sky_baked.js skySnapshot)
  sys.setSun = (az, el) => {
    delete tint.zen; delete tint.hor; setSun(az, el);
    if (!on || !sys.state.palette) return;
    const own = sys.getColors?.().sky ?? [1, 1, 1], k = skyBrightness(el * 180 / Math.PI), p = sys.state.palette;
    u.bright.value.set(...own.map((v) => v * k));
    // the library multiplies its palette by this tint, so the tint that lands on our colour is ours over its own
    tint.zen = softAt(k).map((v, i) => v * own[i] / Math.max(p.zen[i], 1e-6)); tint.hor = horizonAt(k).map((v, i) => v * own[i] / Math.max(p.hor[i], 1e-6));
    setSun(az, el);
  };
  return () => {
    const wx = weatherOf()?.state, p = sys.state.palette, w = wx?.def ?? {}, k = wx?.k ?? 0, vis = sys.uniforms.celestialVisibility?.value ?? 1; if (!p) return;
    const own = sys.getColors?.().sky ?? [1, 1, 1], t = (w.greyTint ?? [1, 1, 1]).map((v, i) => v * own[i]), hor = 1 - (1 - (w.horMul ?? 1)) * k;
    const low = mixG(p.hor, hor, w, k, t), high = mixG(p.zen, 1, w, k, t);
    u.baseLow.value.set(...low); u.baseHigh.value.set(...high); u.tint.value.set(...t);
    u.weather.value.set((w.grey ?? 0) * k, 1 - (1 - (w.dark ?? 1)) * k, hor, Math.min(1, Math.max(0, vis)));
    if (!on) {   // the colour was taken away: nothing out, nothing in
      u.bright.value.set(0, 0, 0); u.baseLow.value.set(0, 0, 0); u.baseHigh.value.set(0, 0, 0);
    }
  };
}

// ---- the built-in sky -----------------------------------------------------------------------------------------------
// SkyMesh's cloud layer (three.js examples/jsm/objects/SkyMesh.js, MIT), which blends into its own atmosphere and so can't be
// had without it: the same noise and shapes, lit by our sun and soft light. Returns vec4(cloud colour, how much covers).
function cloudsOver(dir, u) {
  const { Fn, vec2, vec3, vec4, float, fract, floor, dot, mix, clamp, smoothstep, exp, max, time } = TSL;
  const corner = Fn(([i]) => { const p = fract(i.xyx.mul(vec3(0.1031, 0.1030, 0.0973))).toVar(); p.addAssign(dot(p, p.yzx.add(33.33))); return fract(p.xx.add(p.yz).mul(p.zy)).mul(2).sub(1); });
  const noise = Fn(([p]) => { const i = floor(p), f = fract(p), q = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10)), at = (x, y) => dot(corner(i.add(vec2(x, y))), f.sub(vec2(x, y)));
    return mix(mix(at(0, 0), at(1, 0), q.x), mix(at(0, 1), at(1, 1), q.x), q.y).mul(1.6); });
  const uv = dir.xz.div(max(dir.y, 0.001).mul(0.55)).mul(0.0002).add(time.mul(0.00002)).toVar(), drift = time.mul(0.006);
  let n = float(0), p = uv.mul(1000); for (let o = 0, a = 1; o < 4; o++, a /= 2) { n = n.add(noise(p).mul(a)); p = p.mul(2).add(drift); }
  n = clamp(n.mul(0.7).add(0.5), 0, 1).toVar();
  const cover = clamp(u.cover.add(noise(uv.mul(300)).mul(0.37 * 0.6)), 0, 1), depth = max(0, n.sub(float(1).sub(cover))).toVar(), beer = exp(depth.mul(-4)).toVar();
  const shade = mix(0.45, 1, clamp(beer.mul(float(1).sub(beer.mul(beer))).mul(2.6), 0, 1));
  const alpha = float(1).sub(exp(depth.mul(-4.8))).mul(smoothstep(0, 0.06, dir.y)).mul(smoothstep(0, 0.02, u.cover));
  return vec4(u.soft.mul(0.6).add(u.sunColor.mul(shade).mul(0.75)), alpha);
}
/** The built-in sky's colour along a direction: the ramp, the sun on it (not in reflections: its light has a highlight already), the clouds over both. */
const plainSky = (dir, withSun) => TSL.Fn(() => {
  const u = uniforms(), c = skyColorNode(dir).toVar(), mu = TSL.max(TSL.dot(dir, u.sunDir), 0);
  if (withSun) c.addAssign(u.sunColor.mul(TSL.smoothstep(0.99995, 0.999985, mu).mul(30).add(TSL.pow(mu, 900).mul(2)).add(TSL.pow(mu, 60).mul(0.2))).mul(TSL.smoothstep(-0.01, 0.01, dir.y)));
  const cl = cloudsOver(dir, u).toVar();
  return TSL.vec4(TSL.mix(c, cl.rgb, cl.a), 1);
})();

const COVER = { clear: 0, cirrus: 0.28, cumulus: 0.4, stratus: 0.6 };
const _eye = new THREE.Vector3();
let mesh = null, reflected = null;
/** Show the built-in sky in the world's colour. `sunPos` (a unit direction), `sunColor` (linear), `bright` (skyBrightness), `clouds` (the world's word). */
export function showColorSky({ sunPos, sunColor, bright, clouds }) {
  if (!mesh) {
    const mat = new (THREE.MeshBasicNodeMaterial ?? THREE.MeshBasicMaterial)({ side: THREE.BackSide, depthWrite: false, fog: false });
    mat.name = 'colour sky';
    if (atFarPlane && 'vertexNode' in mat) mat.vertexNode = atFarPlane;
    if (TSL?.uniform) mat.colorNode = plainSky(TSL.positionLocal.normalize(), true);
    mesh = new THREE.Mesh(new THREE.SphereGeometry(R, 32, 16), mat);
    mesh.name = 'colour sky'; mesh.renderOrder = -101; mesh.frustumCulled = false;
    Object.assign(mesh.userData, { noCamCollide: true, noSupportCheck: true, noWet: true, noCloudShadow: true });
  }
  if (TSL?.uniform) { const u = uniforms();
    u.bright.value.set(bright, bright, bright); u.soft.value.set(...softAt(bright)); u.sunDir.value.copy(sunPos);
    u.sunColor.value.set(...sunColor.map((v) => v * bright)); u.cover.value = COVER[clouds] ?? COVER.cumulus; }
  updateColorSky();
  if (!mesh.parent) scene.add(mesh);
}
/** What the built-in sky puts in the reflection map, by world direction (render/envmap.js paintSkyEnvironment). */
export const colorSkyReflected = () => (TSL?.uniform ? (reflected ??= plainSky(TSL.positionWorld.normalize(), false)) : null);
export const colorSkyObject = () => mesh;
/** Each frame: the dome rides the eye. */
export function updateColorSky() { mesh?.position.copy(camera.getWorldPosition(_eye)); }
export function hideColorSky() {
  if (!mesh) return;
  mesh.removeFromParent(); mesh.geometry?.dispose?.(); mesh.material?.dispose?.(); mesh = null;
}

// ---- the stand-in (sky_interim.js) ------------------------------------------------------------------------------------
/** For a painted dome: the brightness now, and the colour (linear, at that brightness) at a height y = -1..1 on a unit sphere. */
export function paintedAt() {
  const bright = TSL?.uniform ? uniforms().bright.value.toArray() : [1, 1, 1];
  return { bright, color: (y) => { const i = Math.round(Math.asin(Math.min(1, Math.max(0, y))) * (2 / Math.PI) * (N - 1)) * 4; return bright.map((b, c) => ramp[i + c] * b); } };
}
let uTop = null, uHorizon = null, twoColor = null;
/** What a weak card's stand-in reflects, by world direction: our ramp, or the library's two colours of the hour as sky_interim.js paints them. */
export function standInReflected(top, horizon) {
  if (!TSL?.uniform) return null;
  if (on) return TSL.vec4(skyColorNode(TSL.positionWorld.normalize()), 1);
  if (!twoColor) { uTop = TSL.uniform(vec([0, 0, 0])); uHorizon = TSL.uniform(vec([0, 0, 0]));
    twoColor = TSL.vec4(TSL.mix(uHorizon, uTop, TSL.sqrt(TSL.max(TSL.positionWorld.normalize().y, 0))), 1); }
  uTop.value.set(...top); uHorizon.value.set(...horizon);
  return twoColor;
}

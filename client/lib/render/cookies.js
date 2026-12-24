// cookies — the pictures spotlights shine through (light.projector, Godot's light_projector; a cookie in Unity and Resonite, a gobo on
// a stage): leaf shadows, a window frame, stained glass. All of them are layers of ONE array texture, so however many lamps have
// one a lit material spends one texture unit (Godot and Unity keep an atlas; three's SpotLight.map would spend one a lamp).
//
// The picture fills the square round the cone, as Godot's does, upright with the lamp's +Y, read as someone looking out from the
// lamp sees it. White lets the light through, black stops it, a colour tints it, and what is transparent stops it. It costs
// nothing until a world has one (light-features.js 'cookies'), and works whether or not the lamp casts shadows (Godot's needs
// them), in the pool or in the grid past it (cluster-lights.js), on both renderers.
//
// Spotlights only: a point lamp's picture would need a whole sphere of it (Godot folds one in two halves), another mapping to
// draw and to explain. light.projector is refused on one.
import { THREE, renderer } from '../core.js';
import { Fn, If, dFdx, dFdy, float, int, log2, max, positionWorld, renderGroup, texture, uniform, vec2, vec4 } from 'three/tsl';

/** Each picture's side in pixels, and how many different pictures are kept: lamps that share one share its layer. */
const COOKIE_PX = 512;
export const COOKIES = 16;
let array = null, load = null, inUse = () => new Set();
const layers = new Map();   // picture → {layer, ready}; a picture whose load failed or may not be fetched is in `failed`
const failed = new Set(), leftOut = new Set();   // leftOut: those there was no room for, each said once

/** The array, made when the first lamp asks. */
function arrayTexture() {
  if (array) return array;
  array = new THREE.DataArrayTexture(new Uint8Array(COOKIE_PX * COOKIE_PX * 4 * COOKIES), COOKIE_PX, COOKIE_PX, COOKIES);
  array.name = 'cookies'; array.colorSpace = THREE.SRGBColorSpace; array.generateMipmaps = true;
  array.minFilter = THREE.LinearMipmapLinearFilter; array.magFilter = THREE.LinearFilter; array.needsUpdate = true;
  return array;
}
/** realize/pictures.js: `fn(src)` gives a drawable image, or throws when this viewer may not have it. `users()`: the pictures lamps have now. */
export function setCookieSource(fn) { load = fn; }
export function setCookieUsers(fn) { inUse = fn; }
/** Ask again for what could not be had (the viewer now allows untrusted links). */
export function retryCookies() { failed.clear(); }

async function fill(src, e) {
  try {
    const img = await load(src), cv = document.createElement('canvas'); cv.width = cv.height = COOKIE_PX;
    const g = cv.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#000'; g.fillRect(0, 0, COOKIE_PX, COOKIE_PX); g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, COOKIE_PX, COOKIE_PX); img.close?.();
    if (layers.get(src) !== e) return;
    const t = arrayTexture(); t.image.data.set(g.getImageData(0, 0, COOKIE_PX, COOKIE_PX).data, e.layer * COOKIE_PX * COOKIE_PX * 4);
    t.addLayerUpdate(e.layer); t.needsUpdate = true; renderer._textures?.updateTexture?.(t);   // by hand, as the lamp grid's (cluster-lights.js): a still object asks for nothing
    e.ready = true;
  } catch (err) { if (layers.get(src) === e) layers.delete(src); failed.add(src); console.warn(`[cookies] ${src} could not be had: its lamp shines without it`, err?.message ?? err); }
}
/** The layer of a picture, or -1 while it is not here (the lamp shines plain). */
export function cookieLayer(src) {
  if (!src) return -1;
  const e = layers.get(src); if (e) return e.ready ? e.layer : -1;
  if (!load || failed.has(src)) return -1;
  let free = -1; const taken = new Set([...layers.values()].map((x) => x.layer));
  for (let i = 0; i < COOKIES && free < 0; i++) if (!taken.has(i)) free = i;
  if (free < 0) { const now = inUse(); for (const [s, x] of layers) if (!now.has(s)) { layers.delete(s); free = x.layer; break; } }
  if (free < 0) { if (!leftOut.has(src)) { leftOut.add(src); console.warn(`[cookies] more than ${COOKIES} different pictures on lamps: ${src} is left out until one of them goes`); } return -1; }
  const made = { layer: free, ready: false }; layers.set(src, made); void fill(src, made); return -1;
}
export const cookieDebug = () => ({ px: COOKIE_PX, max: COOKIES, layers: Object.fromEntries([...layers].map(([s, e]) => [s, { ...e }])), failed: [...failed] });

// ---- a lamp's frame: where the picture's right and up are ----
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _a = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3();
/** A pool spot's cookie this frame (squeezed with an oval beam): its layer, and world → the picture (x right, y down, both × the cone's width, z along the beam). */
export function aimCookie(light, src, q, oval = null) {
  const c = light.userData.cookie ??= { layer: -1, toUv: new THREE.Matrix4() };
  c.layer = cookieLayer(src); if (c.layer < 0) return;
  const k = 0.5 / Math.tan(Math.min(light.angle, 1.55)), p = light.position;
  _x.set(1, 0, 0).applyQuaternion(q).multiplyScalar(k / (oval?.[0] ?? 1)); _y.set(0, -1, 0).applyQuaternion(q).multiplyScalar(k / (oval?.[1] ?? 1)); _z.set(0, 0, -1).applyQuaternion(q);
  c.toUv.set(_x.x, _x.y, _x.z, -_x.dot(p), _y.x, _y.y, _y.z, -_y.dot(p), _z.x, _z.y, _z.z, -_z.dot(p), 0, 0, 0, 1);
}
/** A grid lamp's: its layer + 1, and its turn about the beam from the frame the axis alone gives (for a picture or an oval). */
export function gridTurn(src, q, oval, out) {
  const layer = cookieLayer(src); out[0] = layer + 1; out[1] = 1; out[2] = 0; if (layer < 0 && !oval) return out;
  _a.set(0, 0, 1).applyQuaternion(q); frame(_a, _r, _u); _x.set(1, 0, 0).applyQuaternion(q);
  out[1] = _x.dot(_r); out[2] = _x.dot(_u); return out;
}
const UP_MAX = 0.99;
const frame = (axis, right, up) => { if (Math.abs(axis.y) < UP_MAX) right.set(axis.z, 0, -axis.x); else right.set(0, -axis.z, axis.y); right.normalize(); up.crossVectors(axis, right); };   // Y × axis, or X × axis when the lamp looks straight up or down

// ---- the shader ----
const sample = (layer, uv, foot, across) => texture(arrayTexture(), uv).depth(layer).level(log2(max(foot.mul(COOKIE_PX).div(across), 1))).rgb;
/** How much ground one pixel covers, m: call it outside any loop. */
export const footprint = () => max(dFdx(positionWorld).length(), dFdy(positionWorld).length()).toVar();
/** What a pool spot's light is multiplied by here. */
export const poolCookie = (light, foot) => Fn(() => {
  const c = light.userData.cookie ??= { layer: -1, toUv: new THREE.Matrix4() }, out = vec4(1).toVar();
  const layer = uniform(0, 'int').setGroup(renderGroup).onRenderUpdate(() => c.layer), M = uniform(new THREE.Matrix4()).setGroup(renderGroup).onRenderUpdate(() => c.toUv);
  const k = uniform(1).setGroup(renderGroup).onRenderUpdate(() => 2 * Math.tan(Math.min(light.angle, 1.55)));
  If(layer.greaterThanEqual(0), () => { const p = M.mul(vec4(positionWorld, 1)).xyz.toVar(), z = p.z.max(1e-3); out.assign(vec4(sample(layer, p.xy.div(z).add(0.5), foot, z.mul(k)), 1)); });
  return out.rgb;
})();
/** A grid lamp's right and up: `axis` toward the lamp, `d` = [_, _, turn cos, turn sin]. */
export function loopFrame(axis, d) {
  const steep = axis.y.abs().greaterThanEqual(UP_MAX), r = steep.select(vec4(0, axis.z.negate(), axis.y, 0), vec4(axis.z, 0, axis.x.negate(), 0)).xyz.normalize().toVar(), u = axis.cross(r).toVar();
  return [r.mul(d.z).add(u.mul(d.w)), u.mul(d.z).sub(r.mul(d.w))];
}
/** The same for a lamp of the grid: `cone` cos of its half-angle, `d` = [_, layer + 1, turn], `off` lamp → here, `share` its oval's (null: no program has ovals). */
export const loopCookie = (axis, cone, d, off, foot, share) => Fn(() => {
  const out = vec4(1).toVar();
  If(d.y.greaterThan(0.5), () => {
    const [X, Y] = loopFrame(axis, d), z = off.dot(axis).negate().max(1e-3).toVar();
    const w = z.mul(2).mul(float(1).sub(cone.mul(cone)).max(0).sqrt()).div(cone.max(0.02)).toVar();
    out.assign(vec4(sample(int(d.y.sub(0.5)), (share ? vec2(off.dot(X), off.dot(Y).negate()).div(share) : vec2(off.dot(X), off.dot(Y).negate())).div(w).add(0.5), foot, w), 1));
  });
  return out.rgb;
})();

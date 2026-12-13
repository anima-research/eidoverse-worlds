import { THREE, TSL, sun, ground, renderer } from '../core.js';
import { report, CONFIG, bus } from '../base.js';
import { serverNow } from '../serverclock.js';
import { registerFoliage } from '../vegetation/foliage.js';
import { state } from '../state.js';
import { effectiveSky } from '../../../shared/forecast.js';
import { mulberry32 } from '../../../shared/rand.js';

const {
  Fn, If, uniform, texture, float, vec2, vec3, vec4, mix, clamp, smoothstep,
  fract, floor, dot, length, positionWorld, positionView, normalWorld,
  materialColor, materialRoughness, materialMetalness, screenCoordinate, bool,
} = TSL;

const uShadowFade = uniform(1).onObjectUpdate(({ object }) => object?.userData?.shadowFade ?? 1);
const FADE_MASK = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715))))).lessThan(uShadowFade);

const U = {
  wet: uniform(0),
  wetTint: uniform(new THREE.Color(1, 1, 1)),
  puddleK: uniform(1),
  cloudStrength: uniform(0),
  cloudLo: uniform(0.7),
  cloudHi: uniform(1.0),
  cloudOff: uniform(new THREE.Vector2(0, 0)),
  scroll1: uniform(new THREE.Vector2(0, 0)),
  scroll2: uniform(new THREE.Vector2(0, 0)),
};

function makeCloudNoise(size = 256) {
  const rand = mulberry32(0x9e3779b9);
  const OCT = [{ cells: 4, amp: 0.5 }, { cells: 8, amp: 0.3 }, { cells: 16, amp: 0.2 }];
  const lattices = OCT.map((o) => {
    const arr = new Float32Array(o.cells * o.cells);
    for (let i = 0; i < arr.length; i++) arr[i] = rand();
    return arr;
  });
  const smooth = (t) => t * t * (3 - 2 * t);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0;
      for (let o = 0; o < OCT.length; o++) {
        const { cells, amp } = OCT[o];
        const lat = lattices[o];
        const fx = (x / size) * cells, fy = (y / size) * cells;
        const ix = Math.floor(fx), iy = Math.floor(fy);
        const tx = smooth(fx - ix), ty = smooth(fy - iy);
        const w = (cx, cy) => lat[(cy % cells) * cells + (cx % cells)];
        v += amp * ((w(ix, iy) * (1 - tx) + w(ix + 1, iy) * tx) * (1 - ty)
          + (w(ix, iy + 1) * (1 - tx) + w(ix + 1, iy + 1) * tx) * ty);
      }
      const b = Math.max(0, Math.min(255, Math.round(v * 255)));
      const k = (y * size + x) * 4;
      data[k] = data[k + 1] = data[k + 2] = b;
      data[k + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

const noiseTex = makeCloudNoise();
try { renderer.initTexture(noiseTex); } catch { }
const CLOUD_SCALE1 = 1 / 420;
const CLOUD_SCALE2 = 1 / 97;
const CLOUD_H = 300;

// hash2 / vnoise2 are Fn() layouts, so TSL emits each as one called function instead of inlining it at every call
// site (seconds of source generation per material). docs/research/material-factory.md.
const hash2 = Fn(([p]) => {
  const a = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  const d = dot(a, vec3(a.y, a.z, a.x).add(33.33));
  const b = a.add(d);
  return fract(b.x.add(b.y).mul(b.z));
}, { name: 'ewHash2', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });
const vnoise2 = Fn(([p]) => {
  const i = floor(p), f = fract(p);
  const sm = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10));
  const a = hash2(i), b = hash2(i.add(vec2(1, 0)));
  const c = hash2(i.add(vec2(0, 1))), d = hash2(i.add(vec2(1, 1)));
  return mix(mix(a, b, sm.x), mix(c, d, sm.x), sm.y);
}, { name: 'ewVnoise2', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

function cloudShade() {
  const p = positionWorld.xz.add(U.cloudOff);
  const n1 = texture(noiseTex, p.add(U.scroll1).mul(CLOUD_SCALE1)).r;
  const n2 = texture(noiseTex, p.add(U.scroll2).mul(CLOUD_SCALE2)).r;
  const n = n1.mul(0.72).add(n2.mul(0.28));
  return float(1).sub(smoothstep(U.cloudLo, U.cloudHi, n).mul(U.cloudStrength));
}

function pnUngated() {
  const warp = vec2(
    vnoise2(positionWorld.xz.mul(0.045)),
    vnoise2(positionWorld.xz.mul(0.045).add(vec2(37.7, 11.3))),
  ).sub(0.5).mul(2.2);
  return vnoise2(positionWorld.xz.mul(0.35).add(warp))
    .add(vnoise2(positionWorld.xz.mul(0.09)).mul(0.6));
}

function wrapMaterial(mat, receiver, pbr) {
  const upMask = clamp(normalWorld.y, 0, 1).pow(2).mul(U.wet);
  const puddleGate = (mat.userData?.noPuddles || receiver?.userData?.noPuddles)
    ? float(0) : float(1);
  const flat = smoothstep(0.985, 0.998, normalWorld.y);
  const gates = CONFIG.params.get('pudgate') !== '0';
  const noPud = gates && (!pbr || !!(mat.userData?.noPuddles || receiver?.userData?.noPuddles));
  const pnNode = noPud ? null : !gates ? pnUngated() : Fn(() => {
    const pnv = float(0).toVar();
    If(U.wet.greaterThan(0.35), () => {
      const warp = vec2(
        vnoise2(positionWorld.xz.mul(0.045)),
        vnoise2(positionWorld.xz.mul(0.045).add(vec2(37.7, 11.3))),
      ).sub(0.5).mul(2.2);
      const pn = vnoise2(positionWorld.xz.mul(0.35).add(warp))
        .add(vnoise2(positionWorld.xz.mul(0.09)).mul(0.6));
      pnv.assign(pn);
    });
    return pnv;
  })();
  // distance-faded: procedural noise has no mips, so far wet ground reads as uniform sheen, not swamp. Non-PBR (MToon
  // bodies) never builds the puddle term. The eye distance is view-space length: `cameraPosition` has no camera under
  // stereo rendering, and the program would fail to build in a headset.
  const pDist = pbr ? length(positionView) : null;
  const pShape = (pbr && !noPud)
    ? smoothstep(0.97, 1.13, pnNode).mul(flat).mul(U.puddleK).mul(puddleGate).mul(float(1).sub(smoothstep(160, 450, pDist)))
    : float(0);
  const puddle = pbr ? smoothstep(0.25, 0.6, pShape).mul(smoothstep(0.35, 0.9, U.wet)) : float(0);
  const baseColor4 = vec4(mat.colorNode ?? materialColor);
  const baseRgb = baseColor4.rgb;
  const darkened = baseRgb.mul(mix(float(1), float(0.68), upMask.mul(0.85)));
  const wetCol = darkened.mul(mix(vec3(1, 1, 1), U.wetTint, upMask.mul(0.6)));
  const pDepth = smoothstep(0.3, 1.0, pShape);
  const waterFloor = wetCol.mul(mix(float(0.96), float(0.62), pDepth))
    .mul(mix(vec3(1, 1, 1), vec3(0.84, 0.91, 1.0), pDepth.mul(0.7)));
  const finalWetRgb = mix(wetCol, waterFloor, puddle);
  const rgb = pbr ? finalWetRgb.mul(cloudShade()) : finalWetRgb;
  mat.colorNode = vec4(rgb, baseColor4.a);
  if (pbr) {
    const baseRough = mat.roughnessNode ?? materialRoughness;
    mat.roughnessNode = mix(mix(baseRough, float(0.10), upMask.mul(0.8)), float(0.045), puddle);
    const baseMetal = mat.metalnessNode ?? materialMetalness;
    mat.metalnessNode = mix(baseMetal, float(0), puddle);
  }
  mat.needsUpdate = true;
}

const preparedMats = new WeakSet();
const stats = { meshes: 0, wrapped: 0, unlit: 0 };

const TRANSMISSIVE_REPLACEMENT = new WeakMap();
const TRANSMISSIVE_UPGRADED = new WeakSet();
/** Upgrade a transmissive material to the node class, or it draws nothing: only MeshPhysicalNodeMaterial builds the
 *  graph that reads the transmission backdrop, and GLTFLoader produces a plain MeshPhysicalMaterial. Copies by
 *  property name; textures are shared. Non-transmissive materials are left alone. docs/research/material-factory.md. */
function upgradeTransmissive(mesh, m) {
  if (!m || m.isNodeMaterial || TRANSMISSIVE_UPGRADED.has(m)) return m;
  const shared = TRANSMISSIVE_REPLACEMENT.get(m);
  if (shared) return shared;
  if (!(m.transmission > 0)) return m;
  const Node = THREE.MeshPhysicalNodeMaterial;
  if (!Node) return m;
  let nm;
  try {
    nm = new Node();
    const SKIP = new Set(['uuid', 'id', 'type', 'version', 'isMeshPhysicalMaterial',
                          'isMeshStandardMaterial', 'isMaterial', '_listeners']);
    // own properties and prototype accessors: `transmission` itself is a prototype getter/setter
    const keys = new Set(Object.keys(m));
    for (let proto = Object.getPrototypeOf(m); proto && proto !== Object.prototype;
         proto = Object.getPrototypeOf(proto)) {
      for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(proto))) {
        if (typeof d.get === 'function' && typeof d.set === 'function') keys.add(k);
      }
    }
    for (const k of keys) {
      if (SKIP.has(k) || k.startsWith('is') || k.startsWith('_')) continue;
      const v = m[k];
      if (v === undefined) continue;
      if (nm[k]?.isColor && v?.isColor) nm[k].copy(v);
      else if (nm[k]?.isVector2 && v?.isVector2) nm[k].copy(v);
      else if (nm[k]?.isVector3 && v?.isVector3) nm[k].copy(v);
      else nm[k] = v;
    }
    nm.name = m.name;
    // transmission composites against the backdrop, so the material must be in the transparent pass (warmqueue.js
    // already treats transmission > 0 as transparent)
    nm.transparent = true;
    nm.needsUpdate = true;
  } catch (e) {
    report?.('transmission upgrade', e);
    return m;
  }
  TRANSMISSIVE_UPGRADED.add(nm);
  TRANSMISSIVE_REPLACEMENT.set(m, nm);
  stats.transmissive = (stats.transmissive ?? 0) + 1;
  return nm;
}

/** Wrap one material, once, and mark `receiver` (the mesh drawing it) so the toolkit's sweeps skip it. Basic (unlit)
 *  materials are not wrapped: a stand-in box and a light gizmo have no business getting wet. Returns whether the
 *  material was wrapped. */
export function prepareMaterial(mat, receiver = null) {
  if (!mat?.isNodeMaterial) return false;
  // the mesh is dressed here, so the toolkit's sweeps must skip it, whoever hands it in (a mesh component's part never
  // passes prepareObject: unmarked, the sky added its 16-step cloud march and the weather re-wrapped our wetness, so
  // both applied twice and the program grew 66 KB -> 171 KB). Marked even when the material was prepared already: an
  // unmarked second mesh sharing it would bring the sweep onto the shared material just the same.
  if (receiver?.userData) receiver.userData.noWet = receiver.userData.noCloudShadow = true;
  if (preparedMats.has(mat)) return false;
  preparedMats.add(mat);
  if (mat.isMeshBasicNodeMaterial) { stats.unlit++; return false; }
  const pbr = mat.isMeshStandardNodeMaterial || mat.isMeshPhysicalNodeMaterial
    || (mat.roughness !== undefined && mat.metalness !== undefined);
  if (!mat.userData.envWrapped) { wrapMaterial(mat, receiver, pbr); mat.userData.envWrapped = true; }
  if (!mat.userData.shadowFade) {
    const mask = mat.maskShadowNode ?? mat.maskNode;   // maskShadowNode wins over maskNode in three's depth pass
    mat.maskShadowNode = mask ? FADE_MASK.and(bool(mask)) : FADE_MASK;
    mat.userData.shadowFade = true;
  }
  stats.wrapped++;
  return true;
}

export const BODY_NO_CAST = /^(GOLD|wings)/;

export function setBodyShadows(root, on = true) {
  if (!root?.traverse) return 0;
  let n = 0;
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.receiveShadow = on;
    o.castShadow = on && !BODY_NO_CAST.test(o.name || '');
    n++;
  });
  return n;
}

const PREF_MY_SHADOW = 'ew-my-shadow';
export function myShadowPref() { try { return localStorage.getItem(PREF_MY_SHADOW) === '1'; } catch { return false; } }
export function setMyShadowPref(on) {
  try { localStorage.setItem(PREF_MY_SHADOW, on ? '1' : '0'); } catch { /* private window */ }
  bus.emit('my-shadow', !!on);
}
/** Decide and apply the own body's shadows: the pref or its lamp. Before a flip on, `lit(label, getMeshes)` warms
 *  the lit+shadow pipelines and `warm(label, getMeshes)` the depth pass, both off the frame. `pref` may be a getter:
 *  the decision is re-read after the warms; `still()` says whether the body is still the one worn. */
export async function applyOwnBodyShadow(av, { pref = myShadowPref, warm = null, lit = null, still = () => true } = {}) {
  const root = av?.vrm?.scene;
  if (!root?.traverse) return false;
  const read = () => (typeof pref === 'function' ? !!pref() : !!pref) || !!av._lamps?.length;
  if (read() && !av._bodyWarm && (warm || lit)) {
    const meshes = [];
    root.traverse((o) => { if (o.isMesh && !BODY_NO_CAST.test(o.name || '')) meshes.push(o); });
    let ran = false;
    const get = () => { if (!still()) return []; ran = true; return meshes; };
    if (lit) await lit('lit me', get);
    if (warm) await warm('depth me', get);
    if (ran) av._bodyWarm = true;
    if (!still()) return false;
  }
  const want = read();
  setBodyShadows(root, want);
  return want;
}

/** Pass a whole object through the factory: marks every mesh so the toolkit's sweeps skip it, applies the
 *  shadow-receiving policy for its kind, and wraps every material. Idempotent; call before the first compile. */
export function prepareObject(root, { kind = 'model', foliage = true } = {}) {
  if (!root?.traverse) return;
  const receive = kind === 'model' || kind === 'terrain';
  const grass = kind === 'grass';
  root.traverse((o) => {
    if (!o.isMesh) return;
    stats.meshes++;
    o.userData.noWet = true;
    o.userData.noCloudShadow = true;
    o.receiveShadow = receive;
    if (grass) o.castShadow = false;
    if (Array.isArray(o.material)) {
      for (let i = 0; i < o.material.length; i++) {
        const up = upgradeTransmissive(o, o.material[i]);
        if (up !== o.material[i]) o.material[i] = up;
      }
    } else if (o.material) {
      const up = upgradeTransmissive(o, o.material);
      if (up !== o.material) o.material = up;
    }
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      if (grass) m.userData.noPuddles = true;
      prepareMaterial(m, o);
    }
  });
  if (kind === 'model' && foliage) registerFoliage(root);
  return root;
}

const WET = { clear: 0, fair: 0, sunshower: 0.55, overcast: 0.15, rain: 0.85, storm: 1, cyclone: 1, darkstorm: 1 };
const WX_COVER = { clear: 0, fair: 0.18, sunshower: 0.35, overcast: 0.85, rain: 0.9, storm: 0.92, cyclone: 0.96, darkstorm: 1 };
const CLOUD_COVER = { clear: 0, cumulus: 0.38, stratus: 0.6, cirrus: 0.15 };
const WIND1 = { x: 1.9, y: 0.55 };
const WIND2 = { x: -0.7, y: 1.3 };

let cursor = null;
let lastDerive = 0;
let lastTick = 0;
let smoothTargetCover = 0;
const target = { wet: 0, cover: 0 };
const _dir = new THREE.Vector3();

function deriveTargets() {
  const a = state.st?.sky;
  if (!a) { target.wet = 0; target.cover = 0; return; }
  const eff = effectiveSky(a, serverNow(), cursor);
  cursor = eff.cursor;
  const w = eff.weather && WET[eff.weather] !== undefined ? eff.weather : 'clear';
  const k = eff.k ?? 1;
  target.wet = (WET[w] ?? 0) * k;
  target.cover = Math.max(CLOUD_COVER[a.clouds] ?? 0, (WX_COVER[w] ?? 0) * k);
}

const approach = (cur, goal, dt, tau) => cur + (goal - cur) * Math.min(1, dt / tau);

export function updateMaterials(nowMs) {
  const dt = lastTick ? Math.min(0.25, (nowMs - lastTick) / 1000) : 0.016;
  lastTick = nowMs;
  if (nowMs - lastDerive > 1000) { lastDerive = nowMs; deriveTargets(); }

  U.wet.value = approach(U.wet.value, target.wet, dt, target.wet > U.wet.value ? 10 : 40);

  const windK = 1 + target.cover * 2.5;
  U.scroll1.value.x += WIND1.x * windK * dt;
  U.scroll1.value.y += WIND1.y * windK * dt;
  U.scroll2.value.x += WIND2.x * windK * dt;
  U.scroll2.value.y += WIND2.y * windK * dt;

  _dir.copy(sun.position).normalize();
  const off = CLOUD_H / Math.max(0.25, _dir.y);
  U.cloudOff.value.set(_dir.x * off, _dir.z * off);

  const cover = approach(smoothTargetCover, target.cover, dt, 15);
  smoothTargetCover = cover;
  const lo = 1.02 - 0.72 * cover;
  U.cloudLo.value = lo;
  U.cloudHi.value = lo + 0.22;
  const sunUp = Math.max(0, Math.min(1, _dir.y * 4));
  const patchy = 1 - Math.max(0, Math.min(1, (cover - 0.8) / 0.17));
  U.cloudStrength.value = 0.5 * sunUp * patchy * Math.min(1, cover * 3);
}

export const materialsDebug = () => ({
  ...stats,
  wet: +U.wet.value.toFixed(3),
  cover: +smoothTargetCover.toFixed(3),
  strength: +U.cloudStrength.value.toFixed(3),
  target: { ...target },
});

prepareObject(ground, { kind: 'terrain' });

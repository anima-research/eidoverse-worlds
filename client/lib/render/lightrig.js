import { THREE, TSL, scene, camera, renderer, sun } from '../core.js';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { CONFIG, tee, bus } from '../base.js';
import { warmDepth } from './warmqueue.js';
import { leanPointShadow } from './pointshadow.js';

const _slotsParam = Number(CONFIG.params.get('slots') ?? 8);
const N_SLOTS = Number.isFinite(_slotsParam) ? Math.max(0, Math.min(16, Math.round(_slotsParam))) : 8;

const rigGroup = new THREE.Group();
rigGroup.name = 'lightrig';
const slots = [];
const SHADOW_SLOT = 0;
const SHADOW_MAP = 256;
const SHADOW_WORK_DIST = 12;
const SHADOW_BIAS_TEXELS = 8;
const SHADOW_FORWARD = -0.02;
const SHADOW_UP = 0.15;
const SHADOW_SIDE = 0;
const shadowTexel = (n = SHADOW_MAP) => (2 * SHADOW_WORK_DIST) / n;
// three's cube shadow depth is perspective (near 0.03 here), so a fixed depth bias grows with distance squared: -0.0005
// is ~12 cm at 2.7 m, which floats a room's contact shadows; a world lamp's is far smaller.
const BODY_DEPTH_BIAS = -0.0005;
const WORLD_DEPTH_BIAS = -0.00002;
const WORLD_BIAS_TEXELS = 1.5;
const WORLD_BIAS_DIST = 3;
let _biasTexels = SHADOW_BIAS_TEXELS;
let _workDist = SHADOW_WORK_DIST;
const _nudge = new THREE.Vector3(SHADOW_SIDE, SHADOW_UP, -SHADOW_FORWARD);
const SH_KEY = 'ew-shadows';
const stored = (k) => { try { return localStorage.getItem(k); } catch { return null; } };   // storage can throw (site data blocked)
const LAMP_SHADOWS_KEY = 'ew-lamp-shadows';
export const LAMP_SHADOW_CHOICES = [1, 2, 4, 8];
export const LAMP_SHADOWS_DEFAULT = 1;
export const lampShadowCount = () => { const v = +stored(LAMP_SHADOWS_KEY); return LAMP_SHADOW_CHOICES.includes(v) ? v : LAMP_SHADOWS_DEFAULT; };
export function setLampShadowCount(n) {
  if (!LAMP_SHADOW_CHOICES.includes(+n)) return;
  try { localStorage.setItem(LAMP_SHADOWS_KEY, String(+n)); } catch { }
}
const _spotRaw = CONFIG.params.get('spots');
const _spotParam = _spotRaw == null || _spotRaw === '' ? NaN : Number(_spotRaw);
const N_SPOT = Number.isFinite(_spotParam) && _spotParam >= 0 ? Math.min(8, Math.round(_spotParam)) : 2;
const _spotShadowsParam = CONFIG.params.get('spotshadows');
// Every casting light's map is a sampler in every lit material: past the context's fragment texture units a program
// fails to link (WebGL 2) or to get its bind group (WebGPU). MATERIAL_SAMPLERS is a fully mapped glTF material.
const MATERIAL_SAMPLERS = 5;
const FIXED_SAMPLERS = 2 + Math.max(1, Math.min(4, Math.max(0, +CONFIG.params.get('csm') || 0)));
function readTextureUnits() {
  const o = Number(CONFIG.params.get('texunits'));
  if (Number.isFinite(o) && o > 0) return Math.round(o);
  try {
    const b = renderer.backend;
    if (b?.isWebGLBackend && b.gl) { const n = b.gl.getParameter(b.gl.MAX_TEXTURE_IMAGE_UNITS); if (n > 0) return n; }
    const l = b?.device?.limits;
    if (l?.maxSampledTexturesPerShaderStage > 0) return Math.min(l.maxSampledTexturesPerShaderStage, l.maxSamplersPerShaderStage ?? Infinity);
  } catch { }
  return 16;
}
const TEXTURE_UNITS = readTextureUnits();
const samplersAt = (c) => Math.min(N_SLOTS, c) + (_spotShadowsParam === '0' ? 0 : Math.min(N_SPOT, c)) + FIXED_SAMPLERS + MATERIAL_SAMPLERS;
export const lampShadowFit = () => LAMP_SHADOW_CHOICES.filter((c, i) => i === 0 || samplersAt(c) <= TEXTURE_UNITS).at(-1);
const N_SHADOWED = Math.min(lampShadowCount(), lampShadowFit());
if (N_SHADOWED < lampShadowCount()) tee(`[lightrig] shadowed lamps ${lampShadowCount()} capped at ${N_SHADOWED}: ${TEXTURE_UNITS} texture units here`);
const N_CAST = Math.min(N_SLOTS, N_SHADOWED);
let _prefShadows = stored(SH_KEY) !== 'off';
for (let i = 0; i < N_SLOTS; i++) {
  const pl = new THREE.PointLight(0xffffff, 0, 10, 1.7);
  pl.name = `slot${i}`;
  pl.castShadow = i < N_CAST;
  if (i < N_CAST) {
    pl.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
    pl.shadow.camera.near = 0.03;
    pl.shadow.camera.far = Math.max(2, pl.distance || 10);
    pl.shadow.camera.updateProjectionMatrix();
    pl.shadow.bias = BODY_DEPTH_BIAS;
    pl.shadow.normalBias = SHADOW_BIAS_TEXELS * shadowTexel();
    const lean = leanPointShadow(THREE, TSL, pl);   // frees three r186's pinned builders (pointshadow.js)
    if (lean) pl.shadow.shadowNode = lean;
    bornDrawn(pl);
  }
  slots.push(pl);
  rigGroup.add(pl);
}
const N_SCAST = _spotShadowsParam === '0' ? 0 : Math.min(N_SPOT, N_SHADOWED);
const N_SCAST_BORN = _spotShadowsParam === '1' ? N_SCAST : 0;
const SPOT_MAP = 2 * SHADOW_MAP;
const spotSlots = [];
for (let i = 0; i < N_SPOT; i++) {
  const sl = new THREE.SpotLight(0xffffff, 0, 10, Math.PI / 4, 0, 1.7);
  sl.name = `spot${i}`;
  sl.castShadow = false;
  if (i < N_SCAST) sl.shadow.mapSize.set(SPOT_MAP, SPOT_MAP);
  if (i < N_SCAST_BORN) shapeSpotCaster(sl);
  rigGroup.add(sl); rigGroup.add(sl.target);
  spotSlots.push(sl);
}
let _spotShape = N_SCAST_BORN;
// castShadow is in three's lights cache key: shaping a spot slot rebuilds every lit material's program once.
function shapeSpotCaster(sl) {
  sl.castShadow = true;
  sl.shadow.camera.near = 0.03;
  sl.shadow.camera.updateProjectionMatrix();
  sl.shadow.bias = WORLD_DEPTH_BIAS;
  bornDrawn(sl);
}
const _spotShaped = [];
const _spotAskers = new Set();
let _rigFrames = 0;
function convertSpots(need, key) {
  while (_spotShape < Math.min(need, N_SCAST)) {
    const i = _spotShape++;
    shapeSpotCaster(spotSlots[i]);
    _spotShaped.push({ slot: i, key, at: _rigNow, frame: _rigFrames });
    tee(`[lightrig] spot slot ${i} is now casting-shaped (${key} casts): lit materials recompile once`);
  }
}
export function declareSpotCaster(key) {
  if (_spotAskers.has(key)) return;
  _spotAskers.add(key);
  convertSpots(_spotAskers.size, key);
}
scene.add(rigGroup);
// three r186 recreates a shadow map's depth texture at the map's first render, and bind groups built before that keep the
// destroyed texture (black on WebGPU, refused draws on WebGL 2): a casting-shaped map is drawn at birth, before anything
// samples it. three keeps needsUpdate set after a draw that changed the depth texture's version.
function bornDrawn(l) { l.shadow.needsUpdate = true; }
// three r186's NodeMaterialObserver refreshes a material's shadow binding when light.shadow.mapSize changes, but the new
// texture comes at the map's next draw: a resized casting-shaped map is drawn in the same frame. The observer records the
// size per render object only when it draws, so a size changed and changed back while a model is not drawn still leaves
// that model on the destroyed texture.
function sizeShadowMap(l, n) {
  if (l.shadow.mapSize.x === n && l.shadow.mapSize.y === n) return false;
  l.shadow.mapSize.set(n, n);
  // a cube map: three r186's RenderTarget.setSize writes the size onto the cube texture's image array but not onto its
  // six faces, which are recreated at their birth size, so the faces are given the new size here too
  if (l.isPointLight && l.shadow.map) for (const t of [l.shadow.map.texture, l.shadow.map.depthTexture]) { const f = Array.isArray(t?.image) ? t.image[0] : null; if (f) { f.width = n; f.height = n; } }
  if (l.castShadow) bornDrawn(l);
  return true;
}

export const shadowsOn = () => _prefShadows;
export function setLampShadow({ map, texels, dist, forward, up, side } = {}) {
  if (!slots[SHADOW_SLOT] || N_CAST === 0) return null;
  if (Number.isFinite(map)) {
    const n = Math.max(16, Math.min(2048, Math.round(map)));
    // no dispose: three resizes a target at its next draw (RenderTarget.setSize disposes on a size change; a cube's faces
    // need sizeShadowMap's help), and a dispose with no size change for its observer to see was the same break
    for (let k = 0; k < N_CAST; k++) sizeShadowMap(slots[k], n);
  }
  if (Number.isFinite(texels)) _biasTexels = Math.max(0, texels);
  if (Number.isFinite(dist)) _workDist = Math.max(0.01, dist);
  const clamp = (v) => Math.max(-0.5, Math.min(0.5, v));
  if (Number.isFinite(forward)) _nudge.z = -clamp(forward);
  if (Number.isFinite(up)) _nudge.y = clamp(up);
  if (Number.isFinite(side)) _nudge.x = clamp(side);
  for (let k = 0; k < N_CAST; k++) tuneSlot(k, _tunedFor[k]);
  return lampShadowState();
}
const _tunedFor = new Array(N_CAST).fill(null);
const bodyNormalBias = (n) => _biasTexels * ((2 * _workDist) / n);
function tuneSlot(k, r) {
  const pl = slots[k];
  if (!pl?.castShadow) return;
  _tunedFor[k] = r ?? null;
  const n = pl.shadow.mapSize.x || SHADOW_MAP;
  if (!r || r.body) {
    pl.shadow.bias = BODY_DEPTH_BIAS;
    pl.shadow.normalBias = bodyNormalBias(n);
  } else {
    pl.shadow.bias = WORLD_DEPTH_BIAS;
    pl.shadow.normalBias = WORLD_BIAS_TEXELS * ((2 * Math.min(WORLD_BIAS_DIST, pl.distance || 10)) / n);
  }
}
function chestSlot() {
  let idle = -1;
  for (let k = 0; k < N_CAST; k++) { const r = _tunedFor[k]; if (r?.body) return k; if (!r && idle < 0) idle = k; }
  return idle;
}
export const lampShadowState = () => {
  if (!slots[SHADOW_SLOT] || N_CAST === 0) return null;
  const k = chestSlot();
  const pl = slots[k >= 0 ? k : SHADOW_SLOT];
  const n = pl.shadow.mapSize.x || SHADOW_MAP;
  return {
    map: n, texels: _biasTexels, workDist: _workDist,
    texelMM: +((2 * _workDist / n) * 1000).toFixed(2),
    forward: +(-_nudge.z).toFixed(4), up: +_nudge.y.toFixed(4), side: +_nudge.x.toFixed(4),
    normalBias: +(k >= 0 ? pl.shadow.normalBias : bodyNormalBias(n)).toFixed(5),
    bias: k >= 0 ? pl.shadow.bias : BODY_DEPTH_BIAS,
    near: pl.shadow.camera.near, far: pl.shadow.camera.far,
  };
};

// three redraws a shadow map every frame while shadow.autoUpdate is on; off, needsUpdate draws it once and three's
// ShadowNode clears the flag after that draw, which is how a cached slot's hand-off is confirmed (c.draws).
const SHADOW_CACHE = CONFIG.params.get('shadowcache') !== '0';
export const shadowCacheOn = () => SHADOW_CACHE;
export const SHADOW_UPDATE_BUDGET = 2;
const _budgetParam = Number(CONFIG.params.get('shadowbudget') ?? NaN);
let _shadowBudget = Number.isFinite(_budgetParam) && _budgetParam >= 1 ? Math.round(_budgetParam) : SHADOW_UPDATE_BUDGET;
export function setShadowUpdateBudget(k) { if (Number.isFinite(+k)) _shadowBudget = Math.max(1, Math.round(+k)); }
export const shadowUpdateBudget = () => _shadowBudget;
const _cl = [...slots.slice(0, N_CAST), ...spotSlots.slice(0, N_SCAST)];
const _sc = Array.from({ length: _cl.length }, () => ({
  drawn: null, drawnMarks: [], cur: [], marks: [], force: 'first', staleSince: -1, reason: null, deforming: false,
  pending: false, handoffs: 0, draws: 0, deferred: 0, outOfView: 0, times: [], deferTimes: [],
}));
const _cachedLights = new Set(SHADOW_CACHE ? _cl : []);
let _cacheHold = 0, _cacheArmed = false, _cacheFrame = 0, _rigNow = 0;
export function holdShadowCache(on) {
  if (on) { _cacheHold++; return; }
  if (_cacheHold === 0) return;
  if (--_cacheHold === 0) for (const c of _sc) c.force ??= 'release';
}

// The shadow switch is uniform-level: shadowMap.enabled and castShadow are in every lit material's pipeline key, so
// they are fixed on at boot and 'off' is shadow.intensity 0 with the depth pass stopped. The sun's depth pass is
// autoUpdate; a cached casting slot's autoUpdate is always false, so for it "casting" is the uniform half alone.
const castsNow = (l) => Boolean(l?.castShadow && renderer.shadowMap.enabled && l.shadow && l.shadow.intensity > 0 && (_cachedLights.has(l) || l.shadow.autoUpdate !== false));
function gateShadow(l, on) {
  if (!l?.shadow) return;
  l.shadow.intensity = on ? 1 : 0;
  const cached = _cachedLights.has(l);
  l.shadow.autoUpdate = cached ? false : on;
  if (on) l.shadow.needsUpdate = true;
}
const _holderWants = new Array(N_CAST).fill(false);
const _spotWants = new Array(N_SCAST).fill(false);
function applyShadowPref(on) {
  gateShadow(sun, on);
  for (let k = 0; k < N_CAST; k++) gateShadow(slots[k], on && _holderWants[k]);
  for (let s = 0; s < N_SCAST; s++) gateShadow(spotSlots[s], on && _spotWants[s]);
}
/** Put the shadow preference's uniform half back (after a probe held shadow maps across frames). */
export const reassertShadowPref = () => applyShadowPref(_prefShadows);
export function setShadows(on) {
  localStorage.setItem(SH_KEY, on ? 'on' : 'off');
  _prefShadows = on;
  applyShadowPref(on);
}
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = ({ basic: THREE.BasicShadowMap, pcf: THREE.PCFShadowMap, soft: THREE.PCFSoftShadowMap })[CONFIG.params.get('shadowtype')] ?? THREE.PCFSoftShadowMap;
sun.castShadow = true;
bornDrawn(sun);
applyShadowPref(shadowsOn());
const RES_KEY = 'ew-shadow-res';
export const SHADOW_RES = [1024, 2048, 4096];
export const shadowRes = () => { const v = +stored(RES_KEY); return SHADOW_RES.includes(v) ? v : 2048; };
const lampMapFor = (n) => Math.round(SHADOW_MAP * (n / 2048));
const sizeSpotMaps = (n) => { const m = 2 * lampMapFor(n); for (let i = 0; i < N_SCAST; i++) sizeShadowMap(spotSlots[i], m); };
export function setShadowRes(n) {
  localStorage.setItem(RES_KEY, String(n));
  sizeShadowMap(sun, n);
  sizeSpotMaps(n);
  if (slots[SHADOW_SLOT] && slots[SHADOW_SLOT].shadow.mapSize.x !== lampMapFor(n)) setLampShadow({ map: lampMapFor(n) });
}
sun.shadow.mapSize.set(shadowRes(), shadowRes());
if (lampMapFor(shadowRes()) !== SHADOW_MAP) setLampShadow({ map: lampMapFor(shadowRes()) });
sizeSpotMaps(shadowRes());
const CSM_N = Math.min(4, Math.max(0, +CONFIG.params.get('csm') || 0));
let csm = null;
const CSM_FAR = +CONFIG.params.get('csmfar') || 150;
const CSM_MARGIN = 100;
if (CSM_N >= 2) {
  csm = new CSMShadowNode(sun, { cascades: CSM_N, maxFar: CSM_FAR, mode: CONFIG.params.get('csmmode') || 'practical', lightMargin: CSM_MARGIN });
  sun.shadow.shadowNode = csm;
  addEventListener('resize', () => { if (csm.camera) csm.updateFrustums(); });   // no camera until the first compiled frame (CSMShadowNode._init): a resize before that would throw
}
if (CONFIG.params.has('shadowfloat')) sun.shadow.mapType = THREE.FloatType;
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.02;
if (CONFIG.params.has('shadowdebug')) setTimeout(() => { try { const d = sun.position.clone().normalize(); tee(`[shadows] csm=${csm ? csm.cascades : 0} pref=${shadowsOn() ? 'on' : 'off'} map=${renderer.shadowMap.enabled} type=${renderer.shadowMap.type} size=${sun.shadow.mapSize.x} sun=(${d.x.toFixed(2)},${d.y.toFixed(2)},${d.z.toFixed(2)}) intensity=${sun.intensity.toFixed(2)} casters=${casters.size} casting=${[...casters.values()].filter((c) => c.casting).length}`);
  const m = sun.shadow.map; const dt = m?.depthTexture; const gl = renderer.backend?.gl; const ext = (n) => gl ? (gl.getExtension(n) ? 1 : 0) : '?';
  tee(`[shadows] map=${m ? `${m.width}x${m.height}` : 'none'} depthTex=${dt ? `type:${dt.type} fmt:${dt.format} cmp:${dt.compareFunction} ver:${dt.version}` : 'none'} glError=${gl ? gl.getError() : '?'} parallelCompile=${ext('KHR_parallel_shader_compile')} clipControl=${ext('EXT_clip_control')} depthClamp=${ext('EXT_depth_clamp')} renderer=${(() => { try { const d = gl.getExtension('WEBGL_debug_renderer_info'); return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL).slice(0, 60) : gl.getParameter(gl.RENDERER).slice(0, 60); } catch { return '?'; } })()}`);
  } catch (e) { tee(`[shadows] probe threw: ${e?.message ?? e}`); } }, 20000);

const requests = new Map();
let assignDirty = true;

export function requestLight(key, spec) {
  requests.set(key, {
    obj: null, offset: null, pos: null, mirror: null,
    color: 0xffd9a0, intensity: 16, range: 10, decay: 1.7,
    keep: false, authored: false, dayAware: false, owner: null,
    shadows: false,
    body: false,
    spot: null,
    ...spec, key, slot: -1, sslot: -1,
  });
  const r = requests.get(key);
  r.rankIntensity = r.intensity;
  assignDirty = true;
  if (r.spot && r.shadows) declareSpotCaster(key);
}
const ORDERING_KEYS = ['keep', 'authored', 'obj', 'offset', 'pos', 'mirror', 'owner', 'spot', 'shadows'];
export function updateRequest(key, patch) {
  const r = requests.get(key);
  if (!r) return;
  Object.assign(r, patch);
  if ('obj' in patch || 'offset' in patch) delete r._joint;
  if (ORDERING_KEYS.some((k) => k in patch)) { r.rankIntensity = r.intensity; assignDirty = true; }
  if (r.spot && r.shadows) declareSpotCaster(key);
}
export function releaseLight(key) {
  if (requests.delete(key)) assignDirty = true;
}
export function releaseOwner(owner) {
  for (const [k, r] of requests) if (r.owner === owner) requests.delete(k);
  assignDirty = true;
}
export const isCasting = (key) => (requests.get(key)?.slot ?? -1) >= 0;


function emitterGlow(m) {
  const glow = (m?.emissiveIntensity ?? 1) * Math.max(m?.emissive?.r ?? 0, m?.emissive?.g ?? 0, m?.emissive?.b ?? 0);
  if ((!m?.emissiveMap && glow > 0.5) || (m?.emissiveMap && (m?.emissiveIntensity ?? 1) > 1)) return Math.max(glow, m?.emissiveIntensity ?? 1);
  return 0;
}

/** Request a light at each emissive mesh's centre (<=2 per object). `opts.shadows` asks for a casting slot and
 *  defaults to FALSE: only avatar.js passes true, and its lamps are body lamps (the chest dial's tuning, tuneSlot).
 *  @returns {{key:string, intensity:number}[]} the requests made (a caller animating a lamp needs both). */
export function attachLamps(root, owner, { shadows = false } = {}) {
  const made = [];
  const emissive = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    const glow = emitterGlow(o.material);
    if (glow > 0) emissive.push({ mesh: o, glow });
  });
  emissive.slice(0, 2).forEach(({ mesh, glow }, i) => {
    mesh.geometry.computeBoundingSphere();
    const ec = mesh.material.emissive;
    const sat = Math.max(ec.r, ec.g, ec.b) - Math.min(ec.r, ec.g, ec.b);
    const intensity = Math.min(40, 6 + 2.6 * glow);
    const key = `lamp:${owner}:${i}`;
    requestLight(key, {
      obj: mesh,
      offset: mesh.geometry.boundingSphere.center.clone(),
      color: sat > 0.25 ? ec.clone() : 0xffd9a0,
      intensity,
      range: 12,
      shadows,
      body: shadows,
      dayAware: true, owner,
    });
    made.push({ key, intensity });
  });
  return made;
}

let dayness = null;
export function setDayness(d) { dayness = d; }
const dayGlow = () => (dayness == null ? 1 : Math.pow(1 - dayness, 2));
/** The same curve for emissive surfaces, so a surface and its light dim together. */
export const glowScale = () => dayGlow();


let slotCap = N_SLOTS;
export function setSlotCap(n) {
  slotCap = Math.max(0, Math.min(N_SLOTS, n));
  assignDirty = true;
}
export const getSlotCap = () => slotCap;
export const maxSlots = () => N_SLOTS;

const _wp = new THREE.Vector3();
const _lastCam = new THREE.Vector3(Infinity, Infinity, Infinity);
let lastAssign = 0;

// A SkinnedMesh's bounding-sphere centre (the offset attachLamps stores) is in bind-pose coordinates, so rotating it
// by the node's quaternion swings the light in an arc; a skinned lamp is located through its dominant bone instead.
function worldPosOf(r, out) {
  if (r.mirror) return out.copy(r.mirror.position);
  if (r.obj) {
    if (r.offset && r.obj.isSkinnedMesh) return skinnedPosOf(r, out);
    r.obj.getWorldPosition(out);
    if (r.offset) out.add(_wp.copy(r.offset).applyQuaternion(r.obj.getWorldQuaternion(_q)).multiplyScalar(r.obj.getWorldScale(_s).x || 1));
    return out;
  }
  return out.set(...(r.pos ?? [0, 1, 0]));
}

const _bindM = new THREE.Matrix4();
function lampJointOf(mesh, centre) {
  const geo = mesh.geometry, skel = mesh.skeleton;
  const pos = geo.getAttribute('position'), sk = geo.getAttribute('skinIndex'), sw = geo.getAttribute('skinWeight');
  if (!pos || !sk || !sw || !skel) return -1;
  let best = -1, bestD = Infinity;
  for (let i = 0; i < pos.count; i++) {
    const d = (pos.getX(i) - centre.x) ** 2 + (pos.getY(i) - centre.y) ** 2 + (pos.getZ(i) - centre.z) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  if (best < 0) return -1;
  let j = sk.getX(best), w = sw.getX(best);
  for (const [gi, gw] of [[sk.getY(best), sw.getY(best)], [sk.getZ(best), sw.getZ(best)], [sk.getW(best), sw.getW(best)]]) {
    if (gw > w) { w = gw; j = gi; }
  }
  return w > 0 ? j : -1;
}

function skinnedPosOf(r, out) {
  const mesh = r.obj;
  if (r._joint === undefined) r._joint = lampJointOf(mesh, r.offset);
  const skel = mesh.skeleton, j = r._joint;
  if (j < 0 || !skel?.bones?.[j]) {
    return out.copy(r.offset).applyMatrix4(mesh.matrixWorld);
  }
  _bindM.multiplyMatrices(skel.bones[j].matrixWorld, skel.boneInverses[j]);
  out.copy(r.offset).applyMatrix4(_bindM);
  if (r.shadows && (_nudge.x || _nudge.y || _nudge.z)) {
    out.add(_wp.copy(_nudge).applyQuaternion(skel.bones[j].getWorldQuaternion(_q)));
  }
  return out;
}
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();

const _eye = new THREE.Vector3();
// The view frustum three culls with, from the camera's world matrix (matrixWorldInverse is only refreshed by a render;
// in XR the renderer writes both eyes' combined projection into camera.projectionMatrix).
const _frustum = new THREE.Frustum();
const _vp = new THREE.Matrix4();
function viewFrustum() {
  _vp.copy(camera.matrixWorld).invert().premultiply(camera.projectionMatrix);
  _frustum.setFromProjectionMatrix(_vp, camera.coordinateSystem, camera.reversedDepth);
}
function outsideView(p) {
  let out = 0;
  for (const pl of _frustum.planes) out = Math.max(out, -pl.distanceToPoint(p));
  return out;
}
const OFFSCREEN_WEIGHT = 3;
const REACH_DEPTH = 2;
// three's punctual falloff window (getDistanceAttenuation): (1 - (d / range)^4)^2, 1 with no cutoff
const rangeWindow = (d, range) => (range === Infinity ? 1 : Math.max(0, 1 - (d / range) ** 4) ** 2);
const RANK_NEAR = 0.5;
const INCUMBENT = 1 / (0.85 * 0.85);
function rankOf(r, incumbent) {
  const p = worldPosOf(r, _p);
  const out = outsideView(p);
  const range = (r.mirror ? r.mirror.distance : r.range) || Infinity;   // 0 = no cutoff in three
  const lum = r.mirror ? r.mirror.intensity : (r.rankIntensity ?? r.intensity) * (r.dayAware ? dayGlow() : 1);
  const d = p.distanceTo(_eye) + OFFSCREEN_WEIGHT * out;
  return {
    r,
    tier: r.keep ? 0 : r.authored ? 1 : 2,
    miss: out > range ? 1 : 0,
    score: (lum * rangeWindow(REACH_DEPTH * out, range) / Math.max(RANK_NEAR, d) ** 2) * (incumbent ? INCUMBENT : 1),
    d,
  };
}
const byRank = (a, b) => a.tier - b.tier || a.miss - b.miss || b.score - a.score || a.d - b.d || (a.r.key < b.r.key ? -1 : 1);
const MIRROR_HOLD_MS = 1000;
const mirrorLit = (r, now) => r.mirror.intensity > 0 || now - (r._litAt ?? -Infinity) < MIRROR_HOLD_MS;

function assign(now) {
  lastAssign = now;
  camera.getWorldPosition(_eye);   // also brings camera.matrixWorld up to date for the frustum
  _lastCam.copy(_eye);
  viewFrustum();
  assignDirty = false;
  const spotWin = assignSpots();
  const ranked = [...requests.values()].filter((r) => !r.spot && (!r.mirror || mirrorLit(r, now)))
    .map((r) => rankOf(r, r.slot >= 0)).sort(byRank);
  const mirrors = ranked.filter((x) => x.r.mirror).slice(0, N_SLOTS).map((x) => x.r);
  const nonMirror = ranked.filter((x) => !x.r.mirror);
  const keeps = nonMirror.filter((x) => x.r.keep)
    .slice(0, Math.max(0, N_SLOTS - mirrors.length))
    .map((x) => x.r);
  const rest = nonMirror.filter((x) => !x.r.keep)
    .slice(0, Math.max(0, Math.min(slotCap, N_SLOTS - mirrors.length - keeps.length)))
    .map((x) => x.r);
  const winners = [...mirrors, ...keeps, ...rest];
  const winnerSet = new Set(winners);
  for (const r of requests.values()) {
    if (r.slot >= 0 && !winnerSet.has(r)) r.slot = -1;
  }
  const used = new Set(winners.map((r) => r.slot).filter((i) => i >= 0));
  const { points: wanting, spots: spotCasting } = castingChoice(winners, spotWin);
  seatSpots(spotCasting, spotWin);
  const castHeld = new Set(wanting.filter((r) => r.slot >= 0 && r.slot < N_CAST).map((r) => r.slot));
  for (const wants of wanting) {
    if (wants.slot >= 0 && wants.slot < N_CAST) continue;
    let k = 0;
    while (castHeld.has(k)) k++;
    castHeld.add(k);
    const incumbent = winners.find((r) => r !== wants && r.slot === k);
    const vacated = wants.slot;
    wants.slot = k;
    used.add(k);
    if (incumbent) incumbent.slot = vacated;
    else if (vacated >= 0) used.delete(vacated);
  }
  let free = 0;
  for (const r of winners) {
    if (r.slot >= 0) continue;
    while (used.has(free)) free++;
    if (free >= N_SLOTS) break;
    r.slot = free;
    used.add(free);
  }
  const wantsNow = new Array(N_CAST).fill(false);
  for (const r of wanting) if (r.slot >= 0 && r.slot < N_CAST) wantsNow[r.slot] = true;
  for (let k = 0; k < N_CAST; k++) {
    if (wantsNow[k] === _holderWants[k]) continue;
    _holderWants[k] = wantsNow[k];
    gateShadow(slots[k], _prefShadows && wantsNow[k]);
  }
  for (let sl = 0; sl < N_SCAST; sl++) {
    const w = spotCasting.some((r) => r.sslot === sl);
    if (w === _spotWants[sl]) continue;
    _spotWants[sl] = w;
    gateShadow(spotSlots[sl], _prefShadows && w);
  }
}
const tierOf = (r) => (r.keep ? 0 : r.authored ? 1 : 2);
function castingChoice(pointWinners, spotWinners) {
  const askers = [...spotWinners.filter((r) => r.shadows && r.sslot >= 0), ...pointWinners.filter((r) => r.shadows)]
    .sort((a, b) => tierOf(a) - tierOf(b));
  const points = [], spots = [];
  for (const r of askers) {
    if (points.length + spots.length >= N_SHADOWED) break;
    if (r.spot) { if (spots.length < N_SCAST) spots.push(r); } else if (points.length < N_CAST) points.push(r);
  }
  return { points, spots };
}
function seatSpots(chosen, spotWinners) {
  const held = new Set(chosen.filter((r) => r.sslot >= 0 && r.sslot < _spotShape).map((r) => r.sslot));
  for (const w of chosen) {
    if (w.sslot >= 0 && w.sslot < _spotShape) continue;
    let s = 0;
    while (held.has(s)) s++;
    held.add(s);
    const incumbent = spotWinners.find((r) => r !== w && r.sslot === s);
    const vacated = w.sslot;
    w.sslot = s;
    if (incumbent) incumbent.sslot = vacated;
  }
}

const SHADOW_HALF = 46;
const SHADOW_DEPTH = 90;
const _sm = new THREE.Matrix4();
const _sx = new THREE.Vector3(), _sy = new THREE.Vector3(), _sz = new THREE.Vector3();
const _rel = new THREE.Vector3(), _cw = new THREE.Vector3();
const _ZERO = new THREE.Vector3();

function updateShadow() {
  if (csm) return;
  const cam = sun.shadow.camera;
  _rel.copy(camera.getWorldPosition(_cw)).sub(sun.position);
  _sm.lookAt(sun.position, _ZERO, THREE.Object3D.DEFAULT_UP);
  _sm.extractBasis(_sx, _sy, _sz);
  const texel = (2 * SHADOW_HALF) / (sun.shadow.mapSize.x || 2048);
  const fx = Math.round(_rel.dot(_sx) / texel) * texel;
  const fy = Math.round(_rel.dot(_sy) / texel) * texel;
  cam.left = fx - SHADOW_HALF;
  cam.right = fx + SHADOW_HALF;
  cam.top = fy + SHADOW_HALF;
  cam.bottom = fy - SHADOW_HALF;
  const dist = -_rel.dot(_sz);
  cam.near = dist - SHADOW_DEPTH;
  cam.far = dist + SHADOW_DEPTH;
  cam.updateProjectionMatrix();
}


const casters = new Map();
export const CASTER_CHOICES = [6, 12, 24, 48, 96];
let casterCeiling = (() => { try { const v = +localStorage.getItem('ew-shadow-casters'); return CASTER_CHOICES.includes(v) ? v : 24; } catch { return 24; } })();
let casterBudget = casterCeiling;
export const getCasterCeiling = () => casterCeiling;
export function setCasterCeiling(k) { if (!CASTER_CHOICES.includes(+k)) return; casterCeiling = +k; casterBudget = casterCeiling; try { localStorage.setItem('ew-shadow-casters', String(k)); } catch { } }
let lastCasterPass = 0;

const SIZELESS_RADIUS = 0.05;
const _bRel = new THREE.Matrix4(), _bS = new THREE.Sphere();
function localBounds(obj, meshes) {
  obj.updateWorldMatrix(false, true);
  const all = new THREE.Sphere();
  for (const m of meshes) {
    let s;
    if (m.isInstancedMesh) { if (!m.boundingSphere) m.computeBoundingSphere(); s = m.boundingSphere; }
    else if (m.geometry) { if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere(); s = m.geometry.boundingSphere; }
    if (!s || s.isEmpty() || !Number.isFinite(s.radius)) continue;
    if (m === obj) _bRel.identity();
    else { _bRel.copy(m.matrix); for (let p = m.parent; p && p !== obj; p = p.parent) _bRel.premultiply(p.matrix); }
    all.union(_bS.copy(s).applyMatrix4(_bRel));
  }
  return all.isEmpty() ? { centre: null, radius: SIZELESS_RADIUS } : { centre: all.center.clone(), radius: all.radius };
}

export function registerCaster(id, obj) {
  const meshes = [];
  obj.traverse((o) => { if (o.isMesh) { o.castShadow = false; meshes.push(o); } });
  casters.set(id, { id, obj, meshes, casting: false, warm: 'none', released: false, fade: 0, ...localBounds(obj, meshes) });
}
export function releaseCaster(id) {
  const c = casters.get(id);
  if (c) { c.released = true; fading.delete(c); }
  casters.delete(id);
}
bus.on('realized', ({ id, owner }) => { releaseCaster(id); releaseOwner(owner); });
export const casterCount = () => casters.size;
export function setCasterBudget(k) { casterBudget = Math.max(0, Math.min(casterCeiling, k)); }
export const getCasterBudget = () => casterBudget;

export const FADE_MS = 300;
const fading = new Set();
let lastFadeTick = 0;
const canFade = (m) => {
  const ms = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
  return ms.length > 0 && ms.every((x) => x?.userData?.shadowFade === true);
};
function writeFade(c) {
  for (const m of c.meshes) if (canFade(m)) m.userData.shadowFade = c.fade;
}
function beginFade(c) {
  if (fading.has(c)) return;
  fading.add(c);
  for (const m of c.meshes) if (!m.userData.noDrawBatch) { m.userData.noDrawBatch = true; (c.unbatched ??= []).push(m); }
}
function endFade(c) {
  fading.delete(c);
  for (const m of c.unbatched ?? []) delete m.userData.noDrawBatch;
  c.unbatched = null;
  if (c.fade === 0) for (const m of c.meshes) m.castShadow = false;
}
function stepFades(now) {
  const dt = lastFadeTick ? Math.min(100, Math.max(0, now - lastFadeTick)) : 0;
  lastFadeTick = now;
  if (!fading.size) return;
  for (const c of fading) {
    const target = c.casting ? 1 : 0;
    c.fade = target > c.fade ? Math.min(1, c.fade + dt / FADE_MS) : Math.max(0, c.fade - dt / FADE_MS);
    writeFade(c);
    if (c.fade === target) endFade(c);
  }
}
export const fadingCount = () => fading.size;

const _at = new THREE.Vector3();
function placeOf(c) {
  c.obj.updateWorldMatrix(true, false);
  const mw = c.obj.matrixWorld;
  if (c.centre) _at.copy(c.centre).applyMatrix4(mw); else _at.setFromMatrixPosition(mw);
  return c.radius * mw.getMaxScaleOnAxis();
}
function inShadowReach(at, r, eye) {
  _rel.copy(at).sub(eye);
  if (csm) { if (_rel.length() - r <= CSM_FAR + CSM_MARGIN) return true; }
  else if (Math.abs(_rel.dot(_sx)) - r <= SHADOW_HALF && Math.abs(_rel.dot(_sy)) - r <= SHADOW_HALF && Math.abs(_rel.dot(_sz)) - r <= SHADOW_DEPTH) return true;
  for (let k = 0; k < N_CAST; k++) {
    const pl = slots[k];
    if (pl.intensity > 0 && castsNow(pl) && at.distanceTo(pl.position) - r <= (pl.distance || Infinity)) return true;
  }
  for (let k = 0; k < N_SCAST; k++) {
    const sl = spotSlots[k];
    if (sl.intensity > 0 && castsNow(sl) && at.distanceTo(sl.position) - r <= (sl.distance || Infinity)) return true;
  }
  return false;
}
const GLOW_BODY_MARGIN = 0.03;
// three draws a caster's depth without its opacity (only map.a against alphaTest), so a blended pane would stamp a solid
// shadow; a cut-out casts, as in Godot's casts_shadows.
const OPAQUE_UNIFORM = 0.99;
const materialCasts = (m) => !m || (!(m.transmission > 0) && !m.transmissionNode?.isNode
  && !(m.transparent && !(m.alphaTest > 0) && !m.alphaHash && (m.opacity ?? 1) < OPAQUE_UNIFORM));
const surfaceCasts = (m) => (Array.isArray(m.material) ? m.material.some(materialCasts) : materialCasts(m.material));
const isGlowBody = (c) => c.meshes.length > 0 && c.meshes.every((m) => emitterGlow(m.material) > 0);
const _lightAt = [];
function casterPass() {
  const eye = camera.getWorldPosition(_cw);
  let nLights = 0;
  for (const q of requests.values()) worldPosOf(q, _lightAt[nLights++] ??= new THREE.Vector3());
  const holdsALight = (at, r) => { for (let i = 0; i < nLights; i++) if (_lightAt[i].distanceTo(at) <= r + GLOW_BODY_MARGIN) return true; return false; };
  const ranked = [...casters.values()]
    .map((c) => {
      const r = placeOf(c);
      if (nLights && holdsALight(_at, r) && isGlowBody(c)) return { c, s: -1 };
      if (!c.meshes.some(surfaceCasts)) return { c, s: -1 };
      return { c, s: inShadowReach(_at, r, eye) ? (r * r) / Math.max(1e-4, _at.distanceToSquared(eye)) : 0 };
    })
    .sort((a, b) => b.s - a.s);
  let enables = 0;
  const edge = casterBudget === 0 ? Infinity : ranked.length >= casterBudget ? ranked[casterBudget - 1].s / 1.5625 : 0;
  for (let i = 0; i < ranked.length; i++) {
    const { c, s } = ranked[i];
    const want = s >= 0 && (i < casterBudget || (c.casting && s >= edge && i < casterBudget + 4));
    if (want && c.casting) { for (const m of c.meshes) { const k = surfaceCasts(m); if (m.castShadow !== k) m.castShadow = k; } continue; }
    if (want === c.casting) continue;
    if (!want) {
      c.casting = false;
      beginFade(c);
      continue;
    }
    if (c.warm === 'none') {
      c.warm = 'pending';
      warmDepth(`depth ${String(c.id).slice(0, 24)}`, () => (c.released ? [] : c.meshes))
        .then(() => { c.warm = 'done'; });
      continue;
    }
    if (c.warm !== 'done') continue;
    if (c.fade > 0) { c.casting = true; beginFade(c); continue; }
    if (enables >= 2) continue;
    enables++;
    c.casting = true;
    writeFade(c);
    for (const m of c.meshes) m.castShadow = surfaceCasts(m);
    beginFade(c);
  }
}


const _SHADOW_FAR_EPS = 1e-4;
// three's PointShadowNode draws and samples with light.distance || shadow.camera.far.
function trackShadowFar(pl) {
  if (!pl.castShadow) return;
  const want = pl.distance || pl.shadow.camera.far;
  if (Math.abs(pl.shadow.camera.far - want) < _SHADOW_FAR_EPS) return;
  pl.shadow.camera.far = want;
  pl.shadow.camera.updateProjectionMatrix();
}

const _ckP = new THREE.Vector3(), _ckS = new THREE.Sphere(), _ckV = new THREE.Frustum(), _ckM = new THREE.Matrix4();
const _lightP = Array.from({ length: _cl.length }, () => new THREE.Vector3());
const _lightR = new Array(_cl.length).fill(Infinity);
const _ckT = new THREE.Vector3();
const _onK = [];
function mark(c, tag) { c.marks.push(c.cur.length, tag); }
function pushMaterial(c, m) {
  if (!m) { c.cur.push(null); return; }
  c.cur.push(m, m.version, m.side, m.shadowSide, m.visible, m.alphaTest);
  if (m.positionNode || m.castShadowPositionNode) c.deforming = true;
}
function pushCaster(c, o) {
  mark(c, 'casters'); c.cur.push(o);
  const g = o.geometry, pos = g.attributes?.position;
  mark(c, 'geometry'); c.cur.push(g, pos ? pos.version : -1, g.index ? g.index.version : -1, g.drawRange.start, g.drawRange.count);
  mark(c, 'matrix'); const e = o.matrixWorld.elements; for (let i = 0; i < 16; i++) c.cur.push(e[i]);
  mark(c, 'material');
  if (Array.isArray(o.material)) { c.cur.push(o.material.length); for (const m of o.material) pushMaterial(c, m); } else pushMaterial(c, o.material);
  mark(c, 'fade'); c.cur.push(o.userData.shadowFade);
  if (o.isInstancedMesh) { mark(c, 'instances'); c.cur.push(o.count, o.instanceMatrix.version); }
  if (o.morphTargetInfluences) { mark(c, 'morph'); for (const v of o.morphTargetInfluences) c.cur.push(v); }
  if (o.isSkinnedMesh) c.deforming = true;
}
function boundsOf(o) {
  let s = o.boundingSphere;
  if (s === null && o.computeBoundingSphere) { o.computeBoundingSphere(); s = o.boundingSphere; }
  if (!s) { if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere(); s = o.geometry.boundingSphere; }
  if (!s || s.isEmpty() || !Number.isFinite(s.radius)) { _ckS.radius = Infinity; return; }
  _ckS.copy(s).applyMatrix4(o.matrixWorld);
  if (o.isSkinnedMesh) _ckS.radius *= 2;
}
let _seenMask = 1, _nOn = 0;
// What three's shadow pass draws: its _projectObject skips an invisible object's subtree, and a shadow camera left on
// layer 0 borrows the frame camera's layer mask.
function visitCasters(o) {
  if (!o.visible || o === rigGroup) return;
  if (o.castShadow && o.geometry && (o.isMesh || o.isLine || o.isPoints) && (o.layers.mask & _seenMask) !== 0) {
    boundsOf(o);
    for (let i = 0; i < _nOn; i++) {
      const k = _onK[i];
      if (_ckS.center.distanceTo(_lightP[k]) - _ckS.radius > _lightR[k]) continue;
      pushCaster(_sc[k], o);
    }
  }
  const ch = o.children;
  for (let i = 0; i < ch.length; i++) visitCasters(ch[i]);
}
function diffReason(c) {
  const a = c.drawn, b = c.cur;
  if (!a) return 'first';
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  if (i === n && a.length === b.length) return null;
  let tag = 'casters';
  for (let j = 0; j < c.marks.length && c.marks[j] <= i; j += 2) tag = c.marks[j + 1];
  return tag;
}
function handOff(c, pl) {
  pl.shadow.needsUpdate = true;
  c.handoffs++; c.times.push(_rigNow); c.pending = true;
  const d = c.drawn ?? [], dm = c.drawnMarks;
  c.drawn = c.cur; c.drawnMarks = c.marks; c.cur = d; c.marks = dm;
  c.force = null; c.staleSince = -1;
}
const _dirtyK = [];
function shadowCacheCheck(cam) {
  _cacheFrame++;
  _nOn = 0;
  for (let k = 0; k < _cl.length; k++) {
    const pl = _cl[k], c = _sc[k];
    if (c.pending && !pl.shadow.needsUpdate) c.draws++;
    c.pending = false;
    while (c.times.length && _rigNow - c.times[0] > 1000) c.times.shift();
    while (c.deferTimes.length && _rigNow - c.deferTimes[0] > 1000) c.deferTimes.shift();
    if (!castsNow(pl)) continue;
    _onK[_nOn++] = k;
  }
  if (!_nOn || _cacheHold > 0) return;
  _seenMask = cam?.layers?.mask ?? 1;
  for (let i = 0; i < _nOn; i++) {
    const k = _onK[i], pl = _cl[k], c = _sc[k];
    c.cur.length = 0; c.marks.length = 0; c.deforming = false;
    _lightP[k].setFromMatrixPosition(pl.matrixWorld);
    _lightR[k] = pl.distance || pl.shadow.camera.far;
    mark(c, 'holder'); c.cur.push((k < N_CAST ? shown[k] : _spotShown[k - N_CAST])?.key ?? null);
    if (pl.isSpotLight) {
      mark(c, 'cone'); _ckT.setFromMatrixPosition(pl.target.matrixWorld); c.cur.push(_ckT.x, _ckT.y, _ckT.z, pl.angle, pl.shadow.focus);
    }
    mark(c, 'light'); c.cur.push(_lightP[k].x, _lightP[k].y, _lightP[k].z);
    mark(c, 'range'); c.cur.push(pl.distance, pl.shadow.camera.near, pl.shadow.camera.far);
    mark(c, 'map'); c.cur.push(pl.shadow.mapSize.x, pl.shadow.mapSize.y, pl.shadow.map, renderer.shadowMap.type);
    mark(c, 'layers'); c.cur.push(_seenMask, pl.shadow.camera.layers.mask);
  }
  if (scene.children) visitCasters(scene);
  const view = cam?.projectionMatrix && cam.matrixWorldInverse;
  if (view) _ckV.setFromProjectionMatrix(_ckM.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), cam.coordinateSystem, cam.reversedDepth);
  let used = 0, nDirty = 0;
  for (let i = 0; i < _nOn; i++) {
    const k = _onK[i], pl = _cl[k], c = _sc[k];
    const reason = c.force ?? (c.deforming ? 'deforming' : diffReason(c));
    if (pl.shadow.needsUpdate) { c.reason = reason ?? 'gate'; handOff(c, pl); used++; continue; }
    if (!reason) { c.staleSince = -1; continue; }
    c.reason = reason;
    if (c.staleSince < 0) c.staleSince = _cacheFrame;
    if (view && !_ckV.intersectsSphere(_ckS.set(_lightP[k], _lightR[k]))) { c.outOfView++; continue; }
    _dirtyK[nDirty++] = k;
  }
  const order = _dirtyK.slice(0, nDirty).sort((a, b) => _sc[a].staleSince - _sc[b].staleSince || a - b);
  for (const k of order) {
    const c = _sc[k];
    if (used < _shadowBudget) { handOff(c, _cl[k]); used++; } else { c.deferred++; c.deferTimes.push(_rigNow); }
  }
}
if (SHADOW_CACHE && _cl.length > 0) {
  const before = scene.onBeforeRender;
  scene.onBeforeRender = function (r, sc, cam, ...rest) {
    if (typeof before === 'function') before.call(this, r, sc, cam, ...rest);
    if (!_cacheArmed || sc !== scene || scene.overrideMaterial) return;
    _cacheArmed = false;
    shadowCacheCheck(cam);
  };
}

function assignSpots() {
  const ranked = [...requests.values()].filter((r) => r.spot).map((r) => rankOf(r, r.sslot >= 0)).sort(byRank);
  const winners = ranked.slice(0, N_SPOT).map((x) => x.r);
  const win = new Set(winners);
  for (const r of requests.values()) if (r.sslot >= 0 && (!win.has(r) || !r.spot)) r.sslot = -1;
  const used = new Set([...win].map((r) => r.sslot).filter((i) => i >= 0));
  let free = 0;
  for (const r of win) { if (r.sslot >= 0) continue; while (used.has(free)) free++; if (free >= N_SPOT) break; r.sslot = free; used.add(free); }
  for (const r of win) if (r.slot >= 0) r.slot = -1;
  return winners;
}
const _sq = new THREE.Quaternion(), _sfwd = new THREE.Vector3();
const _spotShown = new Array(N_SPOT).fill(null);
function writeSpots() {
  const lit = new Array(N_SPOT).fill(null);
  for (const r of requests.values()) if (r.spot && r.sslot >= 0) lit[r.sslot] = r;
  for (let i = 0; i < N_SPOT; i++) {
    const sl = spotSlots[i], r = lit[i];
    _spotShown[i] = r;
    if (!r) { sl.intensity = 0; continue; }
    worldPosOf(r, sl.position);
    if (r.obj) r.obj.getWorldQuaternion(_sq); else if (r.q) _sq.set(r.q[0], r.q[1], r.q[2], r.q[3]); else _sq.identity();
    _sfwd.set(0, 0, -1).applyQuaternion(_sq);   // glTF/Godot: a spot shines down its local -Z
    sl.target.position.copy(sl.position).add(_sfwd);
    sl.target.updateMatrixWorld();
    sl.color.set(r.color);
    sl.intensity = r.intensity * (r.dayAware ? dayGlow() : 1);
    sl.distance = r.range; sl.decay = r.decay;
    sl.angle = r.spot.angle;
    sl.penumbra = r.spot.angle > 0 ? Math.min(1, Math.max(0, (r.spot.angle - (r.spot.inner ?? 0)) / r.spot.angle)) : 0;   // as three's GLTFLoader maps it
    if (i < N_SCAST) tuneSpot(sl);
  }
}
// three's spot shadow camera covers the cone (fov = 2 angle * focus): a texel at distance d spans about 2 d tan(angle) / n.
function tuneSpot(sl) {
  const n = sl.shadow.mapSize.x || SPOT_MAP;
  sl.shadow.bias = WORLD_DEPTH_BIAS;
  sl.shadow.normalBias = WORLD_BIAS_TEXELS * (2 * Math.min(WORLD_BIAS_DIST, sl.distance || 10) * Math.tan(Math.min(sl.angle, 1.5))) / n;
}

export const HANDOVER_MS = 150;
const shown = new Array(N_SLOTS).fill(null);
const gain = new Array(N_SLOTS).fill(0);
let lastWrite = 0;
function handOver(i, want, dt) {
  let r = shown[i];
  if (r !== want) {
    if (!r || r.mirror || want?.mirror || requests.get(r.key) !== r) { r = shown[i] = want; gain[i] = 0; }
    else if ((gain[i] -= dt / HANDOVER_MS) <= 0) { r = shown[i] = want; gain[i] = 0; }
    else return r;
  }
  if (r) gain[i] = Math.min(1, gain[i] + dt / HANDOVER_MS);
  return r;
}

/** Call once per frame. Reassigns when needed; writes every slot's uniforms. */
export function updateRig(now) {
  _rigNow = now;
  _rigFrames++;
  _cacheArmed = true;
  updateShadow();
  stepFades(now);
  if (now - lastCasterPass > 300) { lastCasterPass = now; casterPass(); }
  for (const r of requests.values()) {
    if (!r.mirror || !(r.mirror.intensity > 0)) continue;
    r._litAt = now;
    if (r.slot < 0 && N_SLOTS > 0) assignDirty = true;
  }
  if (assignDirty || now - lastAssign > 600 || _lastCam.distanceToSquared(camera.getWorldPosition(_eye)) > 2.25) {
    assign(now);
  }
  writeSpots();
  const lit = new Array(N_SLOTS).fill(null);
  for (const r of requests.values()) if (r.slot >= 0 && !r.spot) lit[r.slot] = r;
  const dt = lastWrite ? Math.max(0, now - lastWrite) : 0;
  lastWrite = now;
  for (let i = 0; i < N_SLOTS; i++) {
    const pl = slots[i], r = handOver(i, lit[i], dt);
    if (!r) { pl.intensity = 0; continue; }
    if (r.mirror) {
      pl.position.copy(r.mirror.position);
      pl.color.copy(r.mirror.color);
      pl.intensity = r.mirror.intensity;
      pl.distance = r.mirror.distance;
      pl.decay = r.mirror.decay;
      trackShadowFar(pl);
      continue;
    }
    worldPosOf(r, pl.position);
    pl.color.set(r.color);
    pl.intensity = r.intensity * (r.dayAware ? dayGlow() : 1) * gain[i];
    pl.distance = r.range;
    pl.decay = r.decay;
    trackShadowFar(pl);
    if (i < N_CAST) tuneSlot(i, r);
  }
}

export const litCount = () => {
  let n = 0;
  for (const r of requests.values()) if (r.slot >= 0) n++;
  return n;
};
export function shedALight() {
  if (slotCap === 0 || litCount() === 0) return false;
  setSlotCap(slotCap - 1);
  return true;
}

const cacheRow = (j) => { const c = _sc[j]; return { handoffs: c.handoffs, redraws1s: c.times.length, draws: c.draws, deferred: c.deferred,
  deferred1s: c.deferTimes.length, outOfView: c.outOfView, reason: c.reason, stale: c.staleSince >= 0, deforming: c.deforming }; };
export const rigDebug = () => ({
  spots: spotSlots.map((sl) => ({ intensity: +sl.intensity.toFixed(3), angle: +sl.angle.toFixed(4), penumbra: +sl.penumbra.toFixed(4),
    pos: sl.position.toArray().map((x) => +x.toFixed(3)), dir: sl.target.position.clone().sub(sl.position).toArray().map((x) => +x.toFixed(3)) })),
  slots: N_SLOTS, cap: slotCap, dayness: dayness == null ? null : +dayness.toFixed(3),
  assignDirty,
  shadows: (() => {
    const want = [...requests.values()].filter((r) => r.shadows);
    const held = want.filter((r) => r.slot >= 0);
    const holder = new Array(N_CAST).fill(null);
    for (const r of requests.values()) if (r.slot >= 0 && r.slot < N_CAST && !r.spot) holder[r.slot] = r;
    return {
      pref: shadowsOn(), map: renderer.shadowMap.enabled, sun: sun.castShadow, sunCasting: castsNow(sun),
      castingSlot: SHADOW_SLOT,
      castingSlots: N_CAST,
      textureUnits: TEXTURE_UNITS, lampShadowFit: lampShadowFit(), lampShadowsAsked: lampShadowCount(),
      slotIsCaster: slots.slice(0, N_CAST).some(castsNow),
      slots: holder.map((r, k) => ({
        slot: k, holder: r?.key ?? null, asked: _holderWants[k], body: Boolean(r?.body), drawing: castsNow(slots[k]),
        map: slots[k].shadow.mapSize.x, bias: slots[k].shadow.bias, normalBias: +slots[k].shadow.normalBias.toFixed(5),
        tunedFor: _tunedFor[k]?.key ?? null,
        cache: cacheRow(k),
      })),
      castingSpots: _spotShape,
      spotCapacity: N_SCAST,
      spotShaped: _spotShaped.map((x) => ({ ...x })),
      spotSlots: spotSlots.slice(0, _spotShape).map((sl, s) => ({
        slot: s, holder: _spotShown[s]?.key ?? null, asked: _spotWants[s], drawing: castsNow(sl), map: sl.shadow.mapSize.x,
        bias: sl.shadow.bias, normalBias: +sl.shadow.normalBias.toFixed(5), near: sl.shadow.camera.near, cache: cacheRow(N_CAST + s),
      })),
      cache: { on: SHADOW_CACHE, budget: _shadowBudget, held: _cacheHold },
      wantsShadows: want.map((r) => ({
        key: r.key, slot: r.slot,
        casting: r.spot ? r.sslot >= 0 && castsNow(spotSlots[r.sslot]) : r.slot >= 0 && castsNow(slots[r.slot]),
        intensity: r.slot >= 0 ? +(slots[r.slot]?.intensity ?? 0).toFixed(3) : 0,
      })),
      anyCasting: held.some((r) => castsNow(slots[r.slot])) || want.some((r) => r.spot && r.sslot >= 0 && castsNow(spotSlots[r.sslot])),
      lamp: lampShadowState(),
    };
  })(),
  slotState: slots.map((pl, i) => ({
    i, casting: pl.castShadow, intensity: +pl.intensity.toFixed(3),
    shown: shown[i]?.key ?? null,
  })),
  _spotSlots: spotSlots,
  _slots: slots,
  casters: casters.size, casterBudget,
  casting: [...casters.values()].filter((c) => c.casting).length,
  casterList: [...casters.values()].map((c) => ({ id: String(c.id).slice(0, 24), casting: c.casting, warm: c.warm, fade: +c.fade.toFixed(3), meshes: c.meshes.length })),
  requests: [...requests.values()].map((r) => ({
    key: r.key, slot: r.slot, keep: r.keep, authored: r.authored,
    mirror: Boolean(r.mirror), dayAware: r.dayAware,
  })),
});

const sceneProxies = new WeakMap();
function proxyFor(realScene) {
  let p = sceneProxies.get(realScene);
  if (p) return p;
  p = new Proxy(realScene, {
    get(t, prop) {
      if (prop === 'add') {
        return (...objs) => {
          for (const o of objs) {
            if (o?.isLight) adoptForeign(o);
            else t.add(o);
          }
          return p;
        };
      }
      if (prop === 'remove') {
        return (...objs) => {
          for (const o of objs) {
            if (o?.isLight) unadoptForeign(o);
            else t.remove(o);
          }
          return p;
        };
      }
      const v = t[prop];
      return typeof v === 'function' ? v.bind(t) : v;
    },
    set(t, prop, val) { t[prop] = val; return true; },
  });
  sceneProxies.set(realScene, p);
  return p;
}

function adoptForeign(light) {
  requestLight(`foreign:${light.uuid}`, { mirror: light, keep: true, authored: true });
}
function unadoptForeign(light) {
  releaseLight(`foreign:${light.uuid}`);
}

/** Release every adopted foreign light. The sky's teardown calls this: its scene-diff cannot see the bolt (the seam
 *  kept it out of the scene), and a dead mirror would hold a reserved slot forever. */
export function releaseForeignLights() {
  for (const k of [...requests.keys()]) {
    if (k.startsWith('foreign:')) releaseLight(k);
  }
}

let _realMakeWeatherSystem = null;
Object.defineProperty(globalThis, 'makeWeatherSystem', {
  configurable: true,
  get() {
    if (!_realMakeWeatherSystem) return undefined;
    return (args = {}) => _realMakeWeatherSystem(
      args?.scene ? { ...args, scene: proxyFor(args.scene) } : args,
    );
  },
  set(fn) { _realMakeWeatherSystem = fn; },
});

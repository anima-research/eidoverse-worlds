import { THREE, TSL, scene, camera, renderer, sun } from '../core.js';
import { CascadedSunShadowNode, splitEnds } from './sunatlas.js';
import { CONFIG, tee, bus } from '../base.js';
import { leanPointShadow } from './pointshadow.js';
import { pcf5, pointPcf5, spotBiasNode, REACH_TEXELS } from './shadowfilter.js';
import { softSpot, softPoint, softenSlot, askSoft } from './softshadow.js';
import { lightFeatures, stepLightFeatures, wantLightFeature } from './lightfeatures.js';
import { aimCookie, gridTurn, setCookieUsers } from './cookies.js';
import { ovalOfHost, aimOval } from './ovalspot.js';
import { settings, SETTINGS, lightBudget } from '../settings.js';
import { countRoom, takeUnit, aoWanted, giWanted } from './textureroom.js';
import { initShadowCache, armShadowCache, isCached, cacheRow, cacheState } from './shadowcache.js';
import { emitterGlow, casterPass, casterDebug, stepFades, releaseCaster, RENDER_LAYER_BODY, FADE_MS } from './casters.js';
import { shadowCuts } from './layers.js';
import { makeClusterLights } from './clusterlights.js';
import { warmTwin } from './twin-warm.js';
// Godot's Light3D.shadow_caster_mask for every point slot: a body that wears no lamp casts from the sun and spots only
// (an animated body re-dirties all six cube faces every frame; lead 12-07). The mask is read by POINT lamps only: the
// lean point node honours it (pointshadow.js) and the shadow cache reads it for point lights alone, so the two agree; the
// sun's and spots' stock three nodes draw every layer, and a mask set on one of them would be ignored by both.
export const POINT_CASTER_MASK = (0xFFFFFFFF & ~RENDER_LAYER_BODY) >>> 0;

export { shadowCacheOn, SHADOW_UPDATE_BUDGET, setShadowUpdateBudget, shadowUpdateBudget, holdShadowCache } from './shadowcache.js';
export { registerCaster, releaseCaster, casterCasting, casterCount, getCasterCeiling, setCasterBudget,
  getCasterBudget, FADE_MS, fadingCount } from './casters.js';

const _slotsParam = Number(CONFIG.params.get('slots') ?? lightBudget().lamps);   // ?slots= is the lab's: any count to 16
const N_SLOTS = Number.isFinite(_slotsParam) ? Math.max(0, Math.min(16, Math.round(_slotsParam))) : 8;

// Lamps past the pool light through the cluster grid (clusterlights.js): the pool below is no longer all that is lit, only
// what is lit at full cost everywhere and what can cast. ?clusters=0 is the pool alone, as it was (the lab's A/B).
const clusters = CONFIG.params.get('clusters') === '0' ? null : makeClusterLights(THREE, TSL, scene, { features: lightFeatures });
if (clusters?.lighting) renderer.lighting = clusters.lighting;
const rigGroup = new THREE.Group();
rigGroup.name = 'lightrig';
const slots = [];
// Point slots 0..N_CAST-1 are born casting (flipping castShadow on a live slot is a recompile). A request that wants
// shadows is assigned to one (see assign), and a slot draws shadows only for a holder that asked (applyShadowPref).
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
export const LAMP_SHADOW_CHOICES = SETTINGS['shadows.lampCount'].values;
export const lampShadowCount = () => settings.get('shadows.lampCount');
const _spotRaw = CONFIG.params.get('spots');
const _spotParam = _spotRaw == null || _spotRaw === '' ? NaN : Number(_spotRaw);
const N_SPOT = Number.isFinite(_spotParam) && _spotParam >= 0 ? Math.min(8, Math.round(_spotParam)) : lightBudget().spots;
const _spotShadowsParam = CONFIG.params.get('spotshadows');
// Every casting light's map is a sampler in every lit material: past the context's fragment texture units a program
// fails to link (WebGL 2) or to get its bind group (WebGPU). MATERIAL_SAMPLERS is a fully mapped material: colour, normal, roughness, metalness (glTF
// packs those two in one, other makers don't), occlusion, emissive.
const MATERIAL_SAMPLERS = 6;
// The sun's shadow is Godot's PSSM at its default, 4 splits (DirectionalLight3D.SHADOW_PARALLEL_4_SPLITS), the cascades
// tiles of ONE atlas as Godot's (sunatlas.js): one sampler however many cascades. With three's CSMShadowNode (a sampler
// per cascade) 2 splits was what the 16-unit budget allowed, and its far split, 10 to 100 m, was one 212 m map of 10 cm
// texels at ultra (R 12-09, "worse than most": everything past 10 m popped in 10 cm steps). ?csm=2 is Godot's 2 splits,
// ?csm=1 the single follow map.
const _csmParam = CONFIG.params.get('csm');
export const SUN_CASCADES = _csmParam == null || _csmParam === '' ? 4 : [1, 2, 4].includes(Math.round(+_csmParam)) ? Math.round(+_csmParam) : 4;
// the sun's atlas, the sky's reflection, three's reflectance table and the clouds' shadow noise (materials.js); then one each for
// the cluster grid, the world's ambient occlusion where this viewer lets it draw (ao.js) and bounce light where they have it on (gi.js)
const GI_AT_BOOT = giWanted(), AO_AT_BOOT = aoWanted();
const FIXED_SAMPLERS = 4 + (clusters ? 1 : 0) + (AO_AT_BOOT ? 1 : 0) + (GI_AT_BOOT ? 1 : 0);
// Godot's soft shadow filter at its default quality, Soft Low (rendering/lights_and_shadows/{directional,positional}_shadow/
// soft_shadow_filter_quality = 2): a disk of radius quality_radius 2.0 × Light3D.shadow_blur 1.0 texels of the light's own
// map, for every light type alike (renderer_scene_render_rd.cpp:1194-1197, :1241-1244; scene_forward_lights_inc.glsl:312-408).
// three r186's default radius is 1, and its point filter reads radius over mapSize in cube-direction units, where a face
// texel spans 2 / mapSize: so a point lamp's disk was half a texel wide, the blockiest of the three kinds.
export const SHADOW_KERNEL_TEXELS = 2;
export const kernelRadius = (l) => (l.isPointLight ? 2 : 1) * SHADOW_KERNEL_TEXELS;
/** A light's PCF disk radius in texels of its own map, as three's filters read shadow.radius (the rows of render-shadow-test). */
export const kernelTexels = (l) => (l.isPointLight ? l.shadow.radius / 2 : l.shadow.radius);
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
/** How many shadowed lamps the texture units hold: any count from 1 up, not only the dial's. */
export const lampShadowFit = () => { let c = LAMP_SHADOW_CHOICES.at(-1); while (c > 1 && samplersAt(c) > TEXTURE_UNITS) c--; return c; };
const N_SHADOWED = Math.min(lampShadowCount(), lampShadowFit());
if (N_SHADOWED < lampShadowCount()) tee(`[lightrig] shadowed lamps ${lampShadowCount()} capped at ${N_SHADOWED}: ${TEXTURE_UNITS} texture units here`);
countRoom({ ao: AO_AT_BOOT, gi: GI_AT_BOOT, units: TEXTURE_UNITS - samplersAt(N_SHADOWED) });
const N_CAST = Math.min(N_SLOTS, N_SHADOWED);
// The pictures lamps shine through (cookies.js) are one more texture in every lit material, from the first lamp that has one. With
// none to spare, the last casting point slot stops casting and its shadow map's unit is theirs.
let _pointSeats = N_CAST, _cookies = false;
function askCookies() {
  if (_cookies) return;
  const full = !takeUnit();
  if (full && _pointSeats === 0) return;
  _cookies = true;
  if (full) { slots[--_pointSeats].castShadow = false; assignDirty = true; tee(`[lightrig] a lamp has a cookie: ${_pointSeats} point lamps cast now, one fewer, on ${TEXTURE_UNITS} texture units`); }
  wantLightFeature('cookies', true, { now: full });   // the programs change with the slot, so there is no making them ahead
}
let _prefShadows = settings.get('shadows.enabled');
for (let i = 0; i < N_SLOTS; i++) {
  const pl = new THREE.PointLight(0xffffff, 0, 10, 1.7);
  pl.name = `slot${i}`;
  pl.userData.shadowCasterMask = POINT_CASTER_MASK;
  pl.castShadow = i < N_CAST;
  if (i < N_CAST) {
    pl.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
    pl.shadow.camera.near = 0.03;
    pl.shadow.camera.far = Math.max(2, pl.distance || 10);
    pl.shadow.camera.updateProjectionMatrix();
    pl.shadow.bias = BODY_DEPTH_BIAS;
    pl.shadow.normalBias = SHADOW_BIAS_TEXELS * shadowTexel();
    pl.shadow.radius = kernelRadius(pl);
    const lean = leanPointShadow(THREE, TSL, pl);   // frees three r186's pinned builders (pointshadow.js)
    if (lean) pl.shadow.shadowNode = lean;
    bornDrawn(pl);
  }
  slots.push(pl);
  rigGroup.add(pl);
}
const N_SCAST = _spotShadowsParam === '0' ? 0 : Math.min(N_SPOT, N_SHADOWED);
const N_SCAST_BORN = _spotShadowsParam === '1' ? N_SCAST : 0;
// A spot's map size is its own registry row, not the sun's: Godot 4.5's default positional shadow atlas (4096, quadrant
// subdivisions 4/4/16/64) gives its largest cells 1024, which is the medium tier here (lead, 12-07).
const spotRes = () => settings.get('shadows.spotResolution');
const spotSlots = [];
for (let i = 0; i < N_SPOT; i++) {
  const sl = new THREE.SpotLight(0xffffff, 0, 10, Math.PI / 4, 0, 1.7);
  sl.name = `spot${i}`;
  sl.castShadow = false;
  sl.shadow.radius = kernelRadius(sl);
  if (i < N_SCAST) sl.shadow.mapSize.set(spotRes(), spotRes());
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
let _rigFrames = 0, _rigNow = 0;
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
  // a body's own lamp draws every layer (a carried lantern throws its carrier's shadow); a world lamp leaves bodies out
  pl.userData.shadowCasterMask = r?.body ? 0xFFFFFFFF : POINT_CASTER_MASK;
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

const _cl = [...slots.slice(0, N_CAST), ...spotSlots.slice(0, N_SCAST)];

// The shadow switch is uniform-level: shadowMap.enabled and castShadow are in every lit material's pipeline key, so
// they are fixed on at boot and 'off' is shadow.intensity 0 with the depth pass stopped. The sun's depth pass is
// autoUpdate; a cached casting slot's autoUpdate is always false, so for it "casting" is the uniform half alone.
const castsNow = (l) => Boolean(l?.castShadow && renderer.shadowMap.enabled && l.shadow && l.shadow.intensity > 0 && (isCached(l) || l.shadow.autoUpdate !== false));
function gateShadow(l, on) {
  if (!l?.shadow) return;
  _seatFades.delete(l);
  l.shadow.intensity = on ? 1 : 0;
  const cached = isCached(l);
  l.shadow.autoUpdate = cached ? false : on;
  if (on) l.shadow.needsUpdate = true;
}
// A lamp that gains or loses a casting seat (the budget, the ranking as the view moves) fades its shadow in or out over
// the casters' FADE_MS, as Unreal's Max Distance Fade Range and Godot's distance_fade_shadow fade one rather than cut it
// (R 12-09: "can they fade in and out rather than popping in"). A shadow lives and dies with the lamp that threw it: its
// slot keeps that lamp until the shadow has faded, and a lamp that is itself gone in a frame takes its shadow with it
// (handOver). The viewer's switch and the governor's shed are switches, and cut at once (gateShadow).
const _seatFades = new Map();   // light → the intensity it is fading to
function seatShadow(l, on) {
  if (!l?.shadow) return;
  if (on) { l.shadow.autoUpdate = isCached(l) ? false : true; l.shadow.needsUpdate = true; }
  if (l.shadow.intensity === (on ? 1 : 0)) { gateShadow(l, on); return; }
  _seatFades.set(l, on ? 1 : 0);
}
function stepSeatFades(dt) {
  for (const [l, to] of _seatFades) {
    const v = to > l.shadow.intensity ? Math.min(1, l.shadow.intensity + dt / FADE_MS) : Math.max(0, l.shadow.intensity - dt / FADE_MS);
    if (v === to) gateShadow(l, to === 1); else l.shadow.intensity = v;
  }
}
const seatFadingOut = (l) => _seatFades.get(l) === 0;
const _holderWants = new Array(N_CAST).fill(false);
const _spotWants = new Array(N_SCAST).fill(false);
// The governor's coarse last rung (governor.js 'lampshadows'): every lamp's shadow off at once, never one lamp at a time
// on frame time. That is what engines with a frame-time governor do (Unity Adaptive Performance drops additional-light
// shadows as one switch; research note 12-07). The sun's shadow is the viewer's switch alone.
let _lampShed = false;
const lampOn = () => _prefShadows && !_lampShed;
export const lampShadowsShed = () => _lampShed;
export const lampShadowsWanted = () => _holderWants.some(Boolean) || _spotWants.some(Boolean);
export const spotShadowsWanted = () => _spotWants.some(Boolean);
export function shedLampShadows(on) {
  if (_lampShed === !!on) return false;
  _lampShed = !!on;
  applyShadowPref(_prefShadows);
  return true;
}
function applyShadowPref(on) {
  gateShadow(sun, on);
  for (let k = 0; k < N_CAST; k++) gateShadow(slots[k], on && !_lampShed && _holderWants[k]);
  for (let s = 0; s < N_SCAST; s++) gateShadow(spotSlots[s], on && !_lampShed && _spotWants[s]);
}
/** Put the shadow preference's uniform half back (after a probe held shadow maps across frames). */
export const reassertShadowPref = () => applyShadowPref(_prefShadows);
export function setShadows(on) {
  _prefShadows = on;
  applyShadowPref(on);
}
renderer.shadowMap.enabled = true;
// Godot draws a caster into shadow maps with its own culling (Light3D.shadow_reverse_cull_face false: front faces); three
// draws the opposite side unless material.shadowSide is set, so it follows the material's side, set where three reads it
// (Renderer.js calls _getShadowNodes just before it picks the shadow side; warmqueue.js configureFor too)
// (the one place every caster's material passes: materials.js prepareObject never sees bodies, capsules, stems or editor
// meshes). A blended surface with a map and no alphaTest (foliage.js's class) casts cut by its alpha (map.a × opacity) at
// 0.1, as Godot casts a glTF BLEND material (imported as alpha with a depth pre-pass, whose shadow pass discards under 0.1):
// three's depth pass discards on alphaTest only, so it would stamp the whole quad. Decided again whenever the material's
// version moves (three keys its own shadow-node cache on it), so a map or transparency set later is seen.
const _sideFollows = new WeakSet(), _cut = new WeakMap(), _ours = shadowCuts, _shadowNodes = renderer._getShadowNodes?.bind(renderer);   // _ours: each cut we made → the mask under it
const blendedCut = (m) => m.transparent && m.map?.isTexture && !(m.alphaTest > 0) && !m.alphaHash && !m.alphaTestNode;
if (_shadowNodes) renderer._getShadowNodes = (m) => {
  if (m.shadowSide === null || _sideFollows.has(m)) { _sideFollows.add(m); m.shadowSide = m.side; }
  const c = _cut.get(m);
  if (!c || c.version !== m.version) {
    // the shadow mask that is not ours: ours on this material, or one a clone copied from another (NodeMaterial.copy), gives way to what was under it
    const base = c && m.maskShadowNode === c.mine ? c.base : _ours.has(m.maskShadowNode) ? _ours.get(m.maskShadowNode) : (m.maskShadowNode ?? null);
    let mine = null;
    if (blendedCut(m)) { const a = TSL.reference('map', 'texture', m).a.mul(TSL.reference('opacity', 'float', m)).greaterThan(0.1), had = base ?? m.maskNode; mine = had ? had.and(a) : a; _ours.set(mine, base); }
    m.maskShadowNode = mine ?? base;
    _cut.set(m, { version: m.version, base, mine });
  }
  return _shadowNodes(m);
}; else tee('[lightrig] this three has no renderer._getShadowNodes: casters draw their back faces (render-real SC1)');
// The filter is shadowfilter.js's fixed 5×5 for every light; ?shadowtype=pcf is three's own (IGN-rotated, for TAA), basic none.
const _shadowType = CONFIG.params.get('shadowtype');
renderer.shadowMap.type = _shadowType === 'basic' ? THREE.BasicShadowMap : THREE.PCFShadowMap;
export const FIXED_KERNEL = _shadowType !== 'basic' && _shadowType !== 'pcf';
if (FIXED_KERNEL) {
  sun.shadow.filterNode = pcf5; sun.shadow.softSize = 0;
  for (const sl of spotSlots) { sl.shadow.filterNode = softSpot(pcf5); sl.shadow.softSize = 0; sl.shadow.kernelReach = REACH_TEXELS; sl.shadow.biasNode = spotBiasNode(sl); }
  for (const pl of slots) if (pl.castShadow) { pl.shadow.filterNode = softPoint(pointPcf5); pl.shadow.softSize = 0; pl.shadow.kernelReach = REACH_TEXELS; }
}
sun.castShadow = true;
bornDrawn(sun);
applyShadowPref(shadowsOn());
settings.subscribe('shadows.enabled', setShadows);
export const shadowRes = () => settings.get('shadows.sunResolution');
const lampMapFor = (n) => Math.round(SHADOW_MAP * (n / 2048));
const sizeSpotMaps = (m) => { for (let i = 0; i < N_SCAST; i++) sizeShadowMap(spotSlots[i], m); };
// The sun's normal bias in texels of the map, as Godot's (light_storage.cpp: normal_bias × shadow_texel_size), so it follows
// the resolution: 1.5 measured flush here (Godot's default 2.0). No depth bias, where Godot keeps a small one (shadow_bias
// 0.1 / 100 × the split's range): none was needed with front faces (notes/eidoverse/PR-PIPELINE.md "Shadow contact gap")
const SUN_BIAS_TEXELS = 2;   // Godot's DirectionalLight3D shadow_normal_bias default (light_3d.cpp:638); 1.5 was measured under a 1-texel disk
const SHADOW_HALF = 46;   // the sun map's half-width, m (updateShadow)
const tuneSun = (n) => { sun.shadow.bias = 0; sun.shadow.normalBias = SUN_BIAS_TEXELS * (2 * SHADOW_HALF) / n; };
export function setShadowRes(n) {
  sizeShadowMap(sun, n); tuneSun(n);
  if (slots[SHADOW_SLOT] && slots[SHADOW_SLOT].shadow.mapSize.x !== lampMapFor(n)) setLampShadow({ map: lampMapFor(n) });
}
sun.shadow.mapSize.set(shadowRes(), shadowRes());
if (lampMapFor(shadowRes()) !== SHADOW_MAP) setLampShadow({ map: lampMapFor(shadowRes()) });
settings.subscribe('shadows.sunResolution', setShadowRes);
settings.subscribe('shadows.spotResolution', sizeSpotMaps);
// The cascades (sunatlas.js): Godot's splits of directional_shadow_max_distance 100 m, a bounding sphere per split
// snapped to its texel grid, the last 10% of each split blended into the next and the shadow faded out from 80 m, the
// disk shadows.sunResolution's 2 texels in every tile, normal bias 2 texels of the tile and Godot's depth bias.
let csm = null;
const CSM_FAR = +CONFIG.params.get('csmfar') || settings.get('shadows.sunDistance');
const CSM_MARGIN = 100;
sun.shadow.radius = kernelRadius(sun);
if (SUN_CASCADES >= 2) {
  csm = new CascadedSunShadowNode(sun, { cascades: SUN_CASCADES, maxFar: CSM_FAR, margin: CSM_MARGIN, normalBiasTexels: SUN_BIAS_TEXELS });
  csm.fitCamera = camera;   // the view's, not whatever camera renders first (a thumbnail, a mirror)
  sun.shadow.shadowNode = csm;
}
/** The sun's maps as drawn: the cascade atlas, or the single map (late-caster counts samplers from this). */
export const sunShadowMaps = () => [sun.shadow];
/** The sun's cascades as last fitted ({begin, end, blendFrom, width, texel, normalBias, bias}), [] for the single map. */
export function sunCascades() {
  if (!csm) return [];
  csm.fit(csm.fitCamera);
  return csm.cams.map((c, i) => ({ begin: csm.data[i].x, end: csm.data[i].y, blendFrom: csm.data[i].z, width: c.right - c.left,
    texel: csm.texel[i], tile: csm.tile(), normalBias: csm.data[i].w, bias: csm.bias[i] }));
}
export { splitEnds };
if (CONFIG.params.has('shadowfloat')) sun.shadow.mapType = THREE.FloatType;
tuneSun(sun.shadow.mapSize.x);
if (CONFIG.params.has('shadowdebug')) setTimeout(() => { try { const d = sun.position.clone().normalize(); tee(`[shadows] csm=${csm ? csm.cascades : 0} pref=${shadowsOn() ? 'on' : 'off'} map=${renderer.shadowMap.enabled} type=${renderer.shadowMap.type} size=${sun.shadow.mapSize.x} sun=(${d.x.toFixed(2)},${d.y.toFixed(2)},${d.z.toFixed(2)}) intensity=${sun.intensity.toFixed(2)} casters=${casterDebug().casters} casting=${casterDebug().casting}`);
  const m = sun.shadow.map; const dt = m?.depthTexture; const gl = renderer.backend?.gl; const ext = (n) => gl ? (gl.getExtension(n) ? 1 : 0) : '?';
  tee(`[shadows] map=${m ? `${m.width}x${m.height}` : 'none'} depthTex=${dt ? `type:${dt.type} fmt:${dt.format} cmp:${dt.compareFunction} ver:${dt.version}` : 'none'} glError=${gl ? gl.getError() : '?'} parallelCompile=${ext('KHR_parallel_shader_compile')} clipControl=${ext('EXT_clip_control')} depthClamp=${ext('EXT_depth_clamp')} renderer=${(() => { try { const d = gl.getExtension('WEBGL_debug_renderer_info'); return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL).slice(0, 60) : gl.getParameter(gl.RENDERER).slice(0, 60); } catch { return '?'; } })()}`);
  } catch (e) { tee(`[shadows] probe threw: ${e?.message ?? e}`); } }, 20000);

const requests = new Map();
/** A spot request's oval now, or null (ovalspot.js); the first one puts ovals in the lit programs. */
function ovalNow(r) { const o = r.spot ? ovalOfHost(r.obj, r.scale) : null; if (o) wantLightFeature('oval'); return o; }
setCookieUsers(() => new Set([...requests.values()].map((r) => r.projector).filter(Boolean)));
let assignDirty = true;
// ---- lamps a shown bake holds (render/gi.js): static lamps whose light this viewer already has from the bake's light probes ----
// Such a lamp takes no pool slot, casts no live shadow and is in no cluster: it costs this viewer nothing. gi.js names them only
// while the bake that holds them is in the scene, so with no bake shown every lamp is live.
let _baked = null;   // the requests' keys, or null
export function setBakedLamps(keys) { const next = keys?.size ? keys : null; if (next === _baked) return; _baked = next; assignDirty = true; }
const live = (r) => _baked === null || !(r.authored && !r.mirror && _baked.has(r.key));
export const lampBaked = (key) => { const r = requests.get(key); return !!r && !live(r); };
// A slot costs every lit pixel whether or not a lamp burns in it (11-28, Intel UHD: all lamps baked and 4 slots drew as 4 live
// lamps did), so baking a lamp saves a viewer nothing unless the pool shrinks with it. While a bake holds lamps the pool is as
// many slots as there are live lamps to fill them: the rest are PARKED, out of the scene, and three compiles for those left.
// It shrinks after PARK_AFTER_MS of needing fewer, with the programs made ahead (twin-warm.js): no frame over 150 ms (12-23,
// RTX 4080). It does NOT grow back while the page lives, as the dark grid of gi.js stays: a light put back into the scene
// froze the room 0.9 to 1.6 s each time, programs made ahead or not (Global illumination switched off, a person carrying a
// lantern walking in). A lamp with no slot is lit by the cluster grid, without a shadow of its own, which is why nothing is
// parked without one. No bake ever shown, nothing parked: the rig as it always was. A reload brings every slot back.
export const PARK_AFTER_MS = 20000;
const _park = { points: 0, spots: 0, less: [0, 0], busy: false, moves: 0, held: CONFIG.params.get('park') === '0' };   // held: nothing is parked (?park=0, the lab's A/B)   // how many of each pool are out of the scene (from the top); since when each has needed fewer
const poolN = () => N_SLOTS - _park.points, spotN = () => N_SPOT - _park.spots;
function unseatParked() { for (const r of requests.values()) { if (r.slot >= poolN()) r.slot = -1; if (r.sslot >= spotN()) r.sslot = -1; } }
/** The frame loop's step (updateRig): start the one change the pools need, if any. */
function fitPools(now) {
  if (_park.busy || !clusters || (_baked === null && !_park.points && !_park.spots)) return;
  let points = 0, spotsWanted = 0; for (const r of requests.values()) if (live(r)) { if (r.spot) spotsWanted++; else points++; }
  const have = [poolN(), spotN()], pools = [slots, spotSlots], to = [...have];
  const want = _park.held ? [N_SLOTS, N_SPOT] : _baked === null ? have : [Math.min(have[0], points), Math.min(have[1], spotsWanted)];
  for (let k = 0; k < 2; k++) {
    if (want[k] >= have[k]) _park.less[k] = 0; else _park.less[k] ||= now;
    if (want[k] > have[k] || (want[k] < have[k] && now - _park.less[k] >= PARK_AFTER_MS)) to[k] = want[k];
  }
  if (to[0] === have[0] && to[1] === have[1]) return;
  const come = [], gone = []; for (let k = 0; k < 2; k++) for (let i = Math.min(to[k], have[k]); i < Math.max(to[k], have[k]); i++) (to[k] > have[k] ? come : gone).push(pools[k][i]);
  _park.busy = true;
  const done = () => {
    for (const l of come) { l.intensity = 0; rigGroup.add(l); if (l.castShadow) bornDrawn(l); }
    for (const l of gone) { l.intensity = 0; if (l.shadow) gateShadow(l, false); rigGroup.remove(l); }
    _park.points = N_SLOTS - to[0]; _park.spots = N_SPOT - to[1]; _park.less = [0, 0]; _park.busy = false; _park.moves++;
    for (let k = to[0]; k < N_CAST; k++) _holderWants[k] = false; for (let s = to[1]; s < N_SCAST; s++) _spotWants[s] = false;
    unseatParked(); assignDirty = true;
  };
  void warmTwin({ light: come, without: gone }, () => true).catch(() => {}).then(done);
}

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
  declareExtras(r);
}
/** What a request asks of every lit program (each of the first of its kind makes them again: lightfeatures.js). */
function declareExtras(r) {
  if (r.spot && r.shadows) declareSpotCaster(r.key);
  if (r.shadows && r.size > 0) askSoft(r.spot ? 'spot' : 'point');
  if (r.spot && r.projector) askCookies();
}
const ORDERING_KEYS = ['keep', 'authored', 'obj', 'offset', 'pos', 'mirror', 'owner', 'spot', 'shadows'];
export function updateRequest(key, patch) {
  const r = requests.get(key);
  if (!r) return;
  Object.assign(r, patch);
  if ('obj' in patch || 'offset' in patch) delete r._joint;
  if (ORDERING_KEYS.some((k) => k in patch)) { r.rankIntensity = r.intensity; assignDirty = true; }
  declareExtras(r);
}
export function releaseLight(key) {
  if (requests.delete(key)) assignDirty = true;
}
export function releaseOwner(owner) {
  for (const [k, r] of requests) if (r.owner === owner) requests.delete(k);
  assignDirty = true;
}
export const isCasting = (key) => (requests.get(key)?.slot ?? -1) >= 0;
/** Whether the sun (casting and lit) or a casting spot can hold a sphere at `at` (radius r) now: where a body's own shadow falls. */
export const sunOrSpotReaches = (at, r) => inShadowReach(at, r, camera.getWorldPosition(_eyeAt), 'sunspot');
const _eyeAt = new THREE.Vector3();
/** Whether this request's shadow is drawn now (it holds a casting slot, lamp shadows on): what rigDebug reports as casting. */
export const lampCasts = (key) => { const r = requests.get(key); return !!r && (r.spot ? r.sslot >= 0 && castsNow(spotSlots[r.sslot]) : r.slot >= 0 && castsNow(slots[r.slot])); };
/** Every placed light as it stands ({key, pos, color, intensity, range, decay, spot, dir, turn, oval, dayAware, bakeMode}), slotted or not: what a
 *  bake lights a room with (render/gi.js), where the pool lights only the best few. Authored requests only: no body lamps,
 *  no adopted lightning. intensity is the request's own, before the day curve. */
export function worldLights() {
  const out = [];
  for (const r of requests.values()) {
    if (!r.authored || r.mirror) continue;
    let dir = null, turn = null;
    if (r.spot) {   // a spot shines down its -Z (writeSpots): its host's, or a parked one's folded q
      const q = r.obj ? r.obj.getWorldQuaternion(new THREE.Quaternion()) : r.q ? new THREE.Quaternion(r.q[0], r.q[1], r.q[2], r.q[3]) : new THREE.Quaternion();
      dir = new THREE.Vector3(0, 0, -1).applyQuaternion(q); turn = q;
    }
    out.push({ key: r.key, pos: worldPosOf(r, new THREE.Vector3()), color: r.color, intensity: r.intensity, range: r.range, decay: r.decay,
      spot: r.spot, dir, turn, oval: r.spot ? ovalOfHost(r.obj, r.scale) : null, dayAware: r.dayAware, bakeMode: r.bakeMode, obj: r.obj });   // obj: what holds it (static-room.js)
  }
  return out;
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
const tierOf = (r) => (r.keep ? 0 : r.authored ? 1 : 2);
const reachOf = (r) => (r.mirror ? r.mirror.distance : r.range) || Infinity;   // 0 = no cutoff in three
function rankOf(r, incumbent) {
  const p = worldPosOf(r, _p);
  const out = outsideView(p);
  const range = reachOf(r);
  const lum = r.mirror ? r.mirror.intensity : (r.rankIntensity ?? r.intensity) * (r.dayAware ? dayGlow() : 1);
  const d = p.distanceTo(_eye) + OFFSCREEN_WEIGHT * out;
  return {
    r,
    tier: tierOf(r),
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
  unseatParked();
  const spotWin = assignSpots();
  const ranked = [...requests.values()].filter((r) => !r.spot && live(r) && (!r.mirror || mirrorLit(r, now)))
    .map((r) => rankOf(r, r.slot >= 0)).sort(byRank);
  _ranked = clusters ? [...ranked, ..._spotRanked].sort(byRank).map((x) => x.r) : [];
  const mirrors = ranked.filter((x) => x.r.mirror).slice(0, poolN()).map((x) => x.r);
  const nonMirror = ranked.filter((x) => !x.r.mirror);
  const keeps = nonMirror.filter((x) => x.r.keep)
    .slice(0, Math.max(0, poolN() - mirrors.length))
    .map((x) => x.r);
  const rest = nonMirror.filter((x) => !x.r.keep)
    .slice(0, Math.max(0, poolN() - mirrors.length - keeps.length))
    .map((x) => x.r);
  const winners = [...mirrors, ...keeps, ...rest];
  const winnerSet = new Set(winners);
  for (const r of requests.values()) {
    if (r.slot >= 0 && !winnerSet.has(r)) r.slot = -1;
  }
  const used = new Set(winners.map((r) => r.slot).filter((i) => i >= 0));
  const { points: wanting, spots: spotCasting } = castingChoice(winners, spotWin);
  seatSpots(spotCasting, spotWin);
  const castHeld = new Set(wanting.filter((r) => r.slot >= 0 && r.slot < _pointSeats).map((r) => r.slot));
  for (const wants of wanting) {
    if (wants.slot >= 0 && wants.slot < _pointSeats) continue;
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
    seatShadow(slots[k], lampOn() && wantsNow[k]);
  }
  for (let sl = 0; sl < N_SCAST; sl++) {
    const w = spotCasting.some((r) => r.sslot === sl);
    if (w === _spotWants[sl]) continue;
    _spotWants[sl] = w;
    seatShadow(spotSlots[sl], lampOn() && w);
  }
}
const missOf = (r) => (outsideView(worldPosOf(r, _p)) > reachOf(r) ? 1 : 0);
// reach before tier, by the pool's own reach test: an asker lighting the view casts before an off-screen spot or important lamp
function castingChoice(pointWinners, spotWinners) {
  const askers = [...spotWinners.filter((r) => r.shadows && r.sslot >= 0), ...pointWinners.filter((r) => r.shadows)]
    .sort((a, b) => missOf(a) - missOf(b) || tierOf(a) - tierOf(b));
  const points = [], spots = [];
  for (const r of askers) {
    if (points.length + spots.length >= N_SHADOWED) break;
    if (r.spot) { if (spots.length < Math.min(N_SCAST, spotN())) spots.push(r); } else if (points.length < Math.min(_pointSeats, poolN())) points.push(r);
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

const SHADOW_DEPTH = 90;
const _sm = new THREE.Matrix4();
const _sx = new THREE.Vector3(), _sy = new THREE.Vector3(), _sz = new THREE.Vector3();
const _rel = new THREE.Vector3(), _cw = new THREE.Vector3();
const _ZERO = new THREE.Vector3();

function updateShadow() {
  _sm.lookAt(sun.position, _ZERO, THREE.Object3D.DEFAULT_UP);
  _sm.extractBasis(_sx, _sy, _sz);   // the sun's basis, +z toward the sun: inShadowReach reads it in both shapes
  if (csm) return;
  const cam = sun.shadow.camera;
  _rel.copy(camera.getWorldPosition(_cw)).sub(sun.position);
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

let lastCasterPass = 0;
// The sun counts as a shadow for a body only while it casts and is bright enough to be seen (a night sky's sun does not).
const SUN_SHADOW_MIN = 0.1;
/** Whether any shadow map can hold a sphere at `at` (radius `r`): the sun's box, a casting point lamp or spot. `kinds`
 *  'sunspot' asks for the sun (casting, lit) or a spot only: what a body casts from (POINT_CASTER_MASK). */
function inShadowReach(at, r, eye, kinds = 'all') {
  _rel.copy(at).sub(eye);
  const sunOn = kinds !== 'sunspot' || (castsNow(sun) && sun.intensity >= SUN_SHADOW_MIN);
  if (sunOn) {
    // cascaded: what the far cascade can hold, as Godot culls a split's casters (renderer_scene_cull.cpp:2359-2370): within the
    // shadow distance across the light and away from it, and any distance toward the sun up to the light margin
    if (csm) { const z = _rel.dot(_sz); if (Math.abs(_rel.dot(_sx)) - r <= CSM_FAR && Math.abs(_rel.dot(_sy)) - r <= CSM_FAR && z + r >= -CSM_FAR && z - r <= CSM_FAR + CSM_MARGIN) return true; }
    else if (Math.abs(_rel.dot(_sx)) - r <= SHADOW_HALF && Math.abs(_rel.dot(_sy)) - r <= SHADOW_HALF && Math.abs(_rel.dot(_sz)) - r <= SHADOW_DEPTH) return true;
  }
  if (kinds !== 'sunspot') for (let k = 0; k < N_CAST; k++) {
    const pl = slots[k];
    if (pl.intensity > 0 && castsNow(pl) && at.distanceTo(pl.position) - r <= (pl.distance || Infinity)) return true;
  }
  for (let k = 0; k < N_SCAST; k++) {
    const sl = spotSlots[k];
    if (sl.intensity > 0 && castsNow(sl) && at.distanceTo(sl.position) - r <= (sl.distance || Infinity) && inCone(sl, at, r)) return true;
  }
  return false;
}
const _cv = new THREE.Vector3(), _ca = new THREE.Vector3();
/** Whether a sphere at `at` (radius r) meets a spot's cone: its angle off the axis, less its own angular radius, within the spot's angle. */
function inCone(sl, at, r) {
  const d = _cv.copy(at).sub(sl.position).length();
  if (d <= r) return true;
  const axis = _ca.copy(sl.target.position).sub(sl.position).normalize();
  return Math.acos(Math.max(-1, Math.min(1, _cv.dot(axis) / d))) - Math.asin(Math.min(1, r / d)) <= sl.angle;
}
bus.on('realized', ({ id, owner }) => { releaseCaster(id); releaseOwner(owner); });
const _lightAt = [];
const _SHADOW_FAR_EPS = 1e-4;
// three's PointShadowNode draws and samples with light.distance || shadow.camera.far.
function trackShadowFar(pl) {
  if (!pl.castShadow) return;
  const want = pl.distance || pl.shadow.camera.far;
  if (Math.abs(pl.shadow.camera.far - want) < _SHADOW_FAR_EPS) return;
  pl.shadow.camera.far = want;
  pl.shadow.camera.updateProjectionMatrix();
}

initShadowCache({ lights: _cl, castsNow: (l) => castsNow(l), skip: rigGroup,
  holderOf: (k) => (k < N_CAST ? shown[k] : _spotShown[k - N_CAST])?.key ?? null });

let _ranked = [], _spotRanked = [];   // every lamp by rank at the last assign: what the cluster grid is filled from, best first
function assignSpots() {
  const ranked = _spotRanked = [...requests.values()].filter((r) => r.spot && live(r)).map((r) => rankOf(r, r.sslot >= 0)).sort(byRank);
  const winners = ranked.slice(0, spotN()).map((x) => x.r);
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
    const oval = ovalNow(r); if (lightFeatures.has('oval')) aimOval(sl, oval, _sq);
    if (_cookies) aimCookie(sl, r.projector, _sq, oval);
    if (i < N_SCAST) { tuneSpot(sl); softenSlot(sl, r); }
  }
}
// three's spot shadow camera covers the cone (fov = 2 angle * focus): a texel at distance d spans about 2 d tan(angle) / n.
function tuneSpot(sl) {
  const n = sl.shadow.mapSize.x || spotRes();
  sl.shadow.bias = WORLD_DEPTH_BIAS;
  sl.shadow.normalBias = WORLD_BIAS_TEXELS * (2 * Math.min(WORLD_BIAS_DIST, sl.distance || 10) * Math.tan(Math.min(sl.angle, 1.5))) / n;
}

let _lastSeatTick = 0;
export const HANDOVER_MS = 150;
const shown = new Array(N_SLOTS).fill(null);
const gain = new Array(N_SLOTS).fill(0);
let lastWrite = 0;
function handOver(i, want, dt) {
  let r = shown[i];
  if (r !== want) {
    if (!r || r.mirror || want?.mirror || requests.get(r.key) !== r) {
      if (seatFadingOut(slots[i])) gateShadow(slots[i], false);   // the lamp that threw it is gone at once: so is its shadow
      r = shown[i] = want; gain[i] = 0;
    }
    else if (seatFadingOut(slots[i])) return r;   // its shadow fades out on the lamp that threw it
    // with the cluster grid a lamp leaving the pool goes on lighting from the grid, and one arriving from it was lit already: no fade either way
    else if (clusters) { r = shown[i] = want; gain[i] = want && want._litAtFrame === _rigFrames - 1 ? 1 : 0; }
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
  armShadowCache(now);
  stepLightFeatures();
  updateShadow();
  stepFades(now);
  if (now - lastCasterPass > 300) {
    lastCasterPass = now;
    let n = 0;
    for (const q of requests.values()) worldPosOf(q, _lightAt[n++] ??= new THREE.Vector3());
    casterPass(camera.getWorldPosition(_cw), _lightAt, n, inShadowReach);
  }
  for (const r of requests.values()) {
    if (!r.mirror || !(r.mirror.intensity > 0)) continue;
    r._litAt = now;
    if (r.slot < 0 && N_SLOTS > 0) assignDirty = true;
  }
  fitPools(now);
  if (assignDirty || now - lastAssign > 600 || _lastCam.distanceToSquared(camera.getWorldPosition(_eye)) > 2.25) {
    assign(now);
  }
  // after assign: the frame a seat is given its shadow is already fading in, so its map draws that frame
  stepSeatFades(_lastSeatTick ? Math.max(0, now - _lastSeatTick) : 16); _lastSeatTick = now;   // no frame before: one frame's step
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
    if (i < N_CAST) { tuneSlot(i, r); softenSlot(pl, r); }
  }
  writeClusters();
}
// Every lamp no pool light is showing this frame, best first, into the cluster grid (the first clusters.max of them).
const _cluster = [], _cq = new THREE.Quaternion();
function writeClusters() {
  for (const r of shown) if (r) r._litAtFrame = _rigFrames;
  for (const r of _spotShown) if (r) r._litAtFrame = _rigFrames;
  if (!clusters) return;
  let n = 0;
  for (const r of _ranked) {
    if (n >= clusters.max) break;
    if (r._litAtFrame === _rigFrames || requests.get(r.key) !== r) continue;
    const m = r.mirror, intensity = m ? m.intensity : r.intensity * (r.dayAware ? dayGlow() : 1);
    if (!(intensity > 0)) continue;
    const e = _cluster[n] ??= { key: null, pos: new THREE.Vector3(), color: new THREE.Color(), intensity: 0, range: 0, decay: 0, spot: null, _spot: { dir: new THREE.Vector3(), angle: 0, penumbra: 0, turn: [0, 1, 0], oval: null } };
    if (m) { e.pos.copy(m.position); e.color.copy(m.color); e.range = m.distance; e.decay = m.decay; e.spot = null; }
    else {
      worldPosOf(r, e.pos); e.color.set(r.color); e.range = r.range; e.decay = r.decay; e.spot = null;
      if (r.spot) {   // as writeSpots: it shines down its -Z, the penumbra as three's GLTFLoader maps the inner cone
        if (r.obj) r.obj.getWorldQuaternion(_cq); else if (r.q) _cq.set(r.q[0], r.q[1], r.q[2], r.q[3]); else _cq.identity();
        e._spot.oval = ovalNow(r); gridTurn(_cookies ? r.projector : null, _cq, e._spot.oval, e._spot.turn);
        e.spot = e._spot; e.spot.dir.set(0, 0, -1).applyQuaternion(_cq); e.spot.angle = r.spot.angle;
        e.spot.penumbra = r.spot.angle > 0 ? Math.min(1, Math.max(0, (r.spot.angle - (r.spot.inner ?? 0)) / r.spot.angle)) : 0;
      }
    }
    e.intensity = intensity; e.key = r.key; r._litAtFrame = _rigFrames; n++;
  }
  clusters.write(n === _cluster.length ? _cluster : _cluster.slice(0, n));
}
/** How a request is lit this frame: 'pool' (a slot shows it), 'grid' (the cluster grid), or null (dark). */
export const litBy = (key) => { const r = requests.get(key); return !r || r._litAtFrame !== _rigFrames ? null : (shown.includes(r) || _spotShown.includes(r)) ? 'pool' : 'grid'; };

export const rigDebug = () => ({
  spots: spotSlots.map((sl) => ({ intensity: +sl.intensity.toFixed(3), angle: +sl.angle.toFixed(4), penumbra: +sl.penumbra.toFixed(4),
    pos: sl.position.toArray().map((x) => +x.toFixed(3)), dir: sl.target.position.clone().sub(sl.position).toArray().map((x) => +x.toFixed(3)) })),
  slots: N_SLOTS, slotsLive: [poolN(), spotN()], poolMoves: _park.moves, holdPools: (on) => { _park.held = !!on; if (!on) _park.less = [1, 1]; },   // the lab's: every slot back, or parked again at once
  dayness: dayness == null ? null : +dayness.toFixed(3),
  clusters: clusters ? { ...clusters.state(), keys: _cluster.slice(0, clusters.state().lamps).map((e) => e.key) } : null,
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
        casterMask: slots[k].userData.shadowCasterMask >>> 0,
        cache: cacheRow(k),
      })),
      castingSpots: _spotShape,
      spotCapacity: N_SCAST,
      spotShaped: _spotShaped.map((x) => ({ ...x })),
      spotSlots: spotSlots.slice(0, _spotShape).map((sl, s) => ({
        slot: s, holder: _spotShown[s]?.key ?? null, asked: _spotWants[s], drawing: castsNow(sl), map: sl.shadow.mapSize.x,
        bias: sl.shadow.bias, normalBias: +sl.shadow.normalBias.toFixed(5), near: sl.shadow.camera.near, cache: cacheRow(N_CAST + s),
      })),
      cache: cacheState(),
      wantsShadows: want.map((r) => ({
        key: r.key, slot: r.slot,
        casting: lampCasts(r.key),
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
  ...casterDebug(),
  requests: [...requests.values()].map((r) => ({
    key: r.key, slot: r.slot, keep: r.keep, authored: r.authored, lit: litBy(r.key), baked: !live(r),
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

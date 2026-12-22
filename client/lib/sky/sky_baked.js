import { THREE, TSL, scene, camera, renderer } from '../core.js';
import { tee, bus, CONFIG } from '../base.js';
import { warm, P_AMBIENT } from '../render/warmqueue.js';
import { bandCuts } from './sky_bands.js';
import { atFarPlane } from './sky-far.js';
import { ask, spent, turn } from '../render/framebudget.js';

let dome = null;
let mat = null;
let parked = null;
let xrHeld = null;

/** Hold the live domes (the full per-eye cloud march) out of the scene until the baked dome attaches; the sky meanwhile
 *  is the atmosphere without clouds. Idempotent. */
export function holdLiveDomes(skyApi, why = 'in a headset until the baked dome is ready') {
  if (dome || xrHeld) return false;
  const s = skyApi?._internals?.sky;
  const live = (s?.domes ?? []).filter((d) => d?.parent);
  if (!live.length) return false;
  xrHeld = live.map((d) => [d, d.parent]);
  for (const [d, p] of xrHeld) p.remove(d);
  tee(`[sky] ${xrHeld.length} live sky dome(s) held out ${why}`);
  return true;
}
/** Put held domes back (the baked dome is attaching, the sky is being torn down, or the session ended). */
export function releaseLiveDomes() {
  if (!xrHeld) return;
  for (const [d, p] of xrHeld) if (!d.parent) p.add(d);
  xrHeld = null;
}
export const liveDomesHeld = () => !!xrHeld;
/** Teardown: hand back the held domes without re-adding them (held from birth they may be uncompiled). */
export function takeHeldDomes() { const out = (xrHeld ?? []).map(([d]) => d); xrHeld = null; return out; }
export const holdLiveDomesInXR = (skyApi) => holdLiveDomes(skyApi);
let sys = null;
let targets = null;
let blendU = null;
let front = 0;
let bakeGen = 0;
export const bakeGeneration = () => bakeGen;
let bandScene = null;
let bandMeshes = null;
let bandGeos = null;
let bakeCam = null;
let pinnedCloudsOn = null;
/** Whether the pinned bake graph has a cloud branch (nothing in client/ reads it; sky.js's fence respells 'clear'
 *  eagerly on cloud-capable tiers, so the cloud graph pins at the boot bake). */
export const bakedCloudsPinned = () => pinnedCloudsOn === true;

let _bakeReadyResolve = null;
const _bakeReady = new Promise((r) => { _bakeReadyResolve = r; });
export const whenBakeReady = () => _bakeReady;
function resolveBakeReady() { _bakeReadyResolve?.(); _bakeReadyResolve = null; }
// scene.environment is a dedicated small target each fresh bake is blitted into (PMREM from the full bake stalled).
// Persistent, never replaced: a different texture object on scene.environment recompiles every PBR material.
let envRT = null;
let blitScene = null;
let blitTexNode = null;
let blitGeo = null;
let blitMat = null;
let blitCam = null;

function ensureEnvRig() {
  if (envRT) return;
  envRT = new THREE.RenderTarget(512, 256, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat,
    depthBuffer: false, stencilBuffer: false,
  });
  envRT.texture.mapping = THREE.EquirectangularReflectionMapping;
  envRT.texture.minFilter = THREE.LinearFilter;
  envRT.texture.magFilter = THREE.LinearFilter;
  envRT.texture.colorSpace = THREE.LinearSRGBColorSpace;
  envRT.texture.name = 'sky_baked_env';
  envRT.texture.userData._pmremPreInit = true;
  blitCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  blitCam.position.z = 0.5;
  blitScene = new THREE.Scene();
  blitGeo = new THREE.PlaneGeometry(2, 2);
  // three samples a render-target texture top-down on both backends: uv v reads what was drawn at clip y = 1 − 2v. A
  // texel drawn at clip y must sample its source at that v, or the copy is upside down (test/client/sky-env-upright-test.mjs)
  const uv = blitGeo.attributes.uv;
  for (let j = 0; j < uv.count; j++) uv.setY(j, 1 - uv.getY(j));
  blitMat = new THREE.MeshBasicNodeMaterial();
  blitMat.toneMapped = false;
  blitTexNode = TSL.texture(envRT.texture);
  blitMat.colorNode = blitTexNode;
  blitScene.add(new THREE.Mesh(blitGeo, blitMat));
}

/** The persistent environment texture: assign it to scene.environment at boot and never assign anything else. */
export function envTexture() {
  ensureEnvRig();
  return envRT.texture;
}

/** The environment of a world with no sky (sky.js clearSky): a dim gradient painted into the same texture, `top` overhead,
 *  `horizon` at the horizon, `bottom` underfoot (each a linear [r, g, b]), so that ambient light and reflections have
 *  something to come from. The object stays; only its content changes. */
let paintScene = null, paintTop = null, paintHorizon = null, paintBottom = null;
export function paintEnvironment(top, horizon, bottom) {
  ensureEnvRig();
  if (!paintScene) {
    paintTop = TSL.uniform(new THREE.Vector3()); paintHorizon = TSL.uniform(new THREE.Vector3()); paintBottom = TSL.uniform(new THREE.Vector3());
    // equirectangular, and drawn the way the blit above is: three samples a render target top-down, so overhead is the
    // quad's v = 0 edge and underfoot its v = 1
    const up = TSL.sin(TSL.float(0.5).sub(TSL.uv().y).mul(Math.PI));
    const mat = new THREE.MeshBasicNodeMaterial(); mat.toneMapped = false; mat.name = 'construct env';
    // (1 − smoothstep with its edges in order: a smoothstep whose first edge is the greater is undefined in GLSL ES)
    mat.colorNode = TSL.mix(TSL.mix(paintHorizon, paintTop, TSL.smoothstep(0, 0.6, up)), paintBottom, TSL.float(1).sub(TSL.smoothstep(-0.08, 0, up)));
    paintScene = new THREE.Scene(); paintScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  }
  paintTop.value.set(...top); paintHorizon.value.set(...horizon); paintBottom.value.set(...bottom);
  const prev = renderer.getRenderTarget();
  try { renderer.setRenderTarget(envRT); renderer.render(paintScene, blitCam); }
  finally { renderer.setRenderTarget(prev ?? null); }   // a throw must not leave the renderer drawing into the environment
  envRT.texture.needsPMREMUpdate = true;
  scene.environment = envRT.texture;
}

// The basic skies' reflections (sky.js reflectSky): the sky as it is drawn, painted into the same texture. `color` is the
// sky's own colour node, read by world direction: the mesh is a sphere of directions, laid flat on the target by its vertex
// stage, so a sky's shader is used as it stands and nothing is written twice. `first` runs the sky's own vertex node, where
// three's SkyMesh works out its sun. Under the horizon is `below`, a linear [r, g, b]. The brightest channel is held to 1, its
// hue kept: SkyMesh's dome is 9 to 20 at noon, many times the light it casts, and a rough metal under that is a lamp.
const skyPaints = new Map();
export function paintSkyEnvironment(name, color, { first = null, below }) {
  ensureEnvRig();
  let p = skyPaints.get(name);
  if (p && p.color !== color) { p.m.geometry.dispose(); p.m.material.dispose(); p = null; }   // a sky mesh made anew has nodes of its own
  if (!p) {
    const geo = new THREE.PlaneGeometry(2, 2, 32, 32), at = geo.attributes.position, uv = geo.attributes.uv, map = new Float32Array(at.count * 2);
    // the inverse of three's equirectUV (u = atan2(z, x) / 2π + 0.5, v = asin(y) / π + 0.5), drawn at clip y = 1 − 2v (ensureEnvRig)
    for (let i = 0; i < at.count; i++) { const u = uv.getX(i), v = uv.getY(i), a = (u - 0.5) * 2 * Math.PI, e = (v - 0.5) * Math.PI;
      map[2 * i] = 2 * u - 1; map[2 * i + 1] = 1 - 2 * v; at.setXYZ(i, Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)); }
    geo.setAttribute('mapAt', new THREE.BufferAttribute(map, 2));
    const uBelow = TSL.uniform(new THREE.Vector3());
    const mat = new THREE.NodeMaterial(); mat.name = `${name} env`; mat.toneMapped = mat.fog = mat.depthTest = mat.depthWrite = false; mat.side = THREE.DoubleSide;
    mat.vertexNode = TSL.Fn(() => { if (first) first.toVar(); return TSL.vec4(TSL.attribute('mapAt', 'vec2'), 0, 1); })();
    const c = color.rgb.toVar(), top = TSL.max(c.r, TSL.max(c.g, c.b));
    mat.colorNode = TSL.vec4(TSL.mix(uBelow, c.div(TSL.max(top, 1)), TSL.smoothstep(-0.02, 0.02, TSL.positionWorld.normalize().y)), 1);
    const m = new THREE.Mesh(geo, mat); m.frustumCulled = false;
    p = { m, color, sc: new THREE.Scene().add(m), uBelow, cam: new THREE.PerspectiveCamera() }; skyPaints.set(name, p);
  }
  p.uBelow.value.set(...below);
  const xr = renderer.xr, was = xr?.enabled, prev = renderer.getRenderTarget();
  if (xr?.isPresenting) xr.enabled = false;   // while presenting, three would draw this from the eyes (render.js renderAside)
  try { renderer.setRenderTarget(envRT); renderer.render(p.sc, p.cam); }
  finally { renderer.setRenderTarget(prev ?? null); if (xr?.isPresenting) xr.enabled = was; }
  envRT.texture.needsPMREMUpdate = true;
  scene.environment = envRT.texture;
}

/** What the environment holds, read the way a material reads it: [overhead, horizon, underfoot], each a linear [r, g, b],
 *  sampled from the texture at the equirectangular v of looking up, level and down (not rows read off the target, whose
 *  order differs by backend). For tests: a paint that is missing, or upside down, shows here. */
let probeScene = null, probeRT = null;
export async function environmentProbe() {
  ensureEnvRig();
  if (!probeScene) {
    const x = TSL.uv().x, v = TSL.select(x.lessThan(1 / 3), 0.97, TSL.select(x.lessThan(2 / 3), 0.5, 0.03));
    const mat = new THREE.MeshBasicNodeMaterial(); mat.toneMapped = false; mat.name = 'env probe';
    mat.colorNode = TSL.texture(envRT.texture, TSL.vec2(0.5, v));
    probeScene = new THREE.Scene(); probeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
    probeRT = new THREE.RenderTarget(3, 1, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false });
    probeRT.texture.colorSpace = THREE.LinearSRGBColorSpace; probeRT.texture.minFilter = probeRT.texture.magFilter = THREE.NearestFilter;
  }
  const prev = renderer.getRenderTarget();
  try { renderer.setRenderTarget(probeRT); renderer.render(probeScene, blitCam); }
  finally { renderer.setRenderTarget(prev ?? null); }
  const px = await renderer.readRenderTargetPixelsAsync(probeRT, 0, 0, 3, 1);
  const f = (i) => (px instanceof Uint16Array ? THREE.DataUtils.fromHalfFloat(px[i]) : px[i]);
  return [0, 1, 2].map((k) => [f(k * 4), f(k * 4 + 1), f(k * 4 + 2)]);
}

/** If anything assigned a different texture to scene.environment, blit its content into the persistent target and put
 *  the persistent texture back, so the material graphs never see the object change. Idempotent. */
export function adoptEnvironment() {
  ensureEnvRig();
  const cur = scene.environment;
  if (!cur) { scene.environment = envRT.texture; return; }
  if (cur === envRT.texture) return;
  blitTexNode.value = cur;
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(envRT);
  renderer.render(blitScene, blitCam);
  renderer.setRenderTarget(prev ?? null);
  envRT.texture.needsPMREMUpdate = true;
  scene.environment = envRT.texture;
}

let state = 'idle';
let bandIdx = 0;
let cycleStart = 0;
let cycleForced = false;
let fade = null;
let nextAt = 0;
let lastCycleMs = 0;
let refreshing = false;
export const bakedRefreshing = () => refreshing;
const DRIFT = CONFIG.params.get('skydrift') === '1';
let sysRef = null, cycleSkyT = 0, cycleSnap = null;
const bakeSkyT = [0, 0];
let driftDt = null;
const skyTimeNow = () => sysRef?.uniforms?.time?.value ?? 0;
function skySnapshot(sys) {
  const U = sys?.uniforms; if (!U) return null;
  const snap = [];
  for (const [k, u] of Object.entries(U)) {
    const v = u?.value;
    if (typeof v === 'number' || typeof v === 'boolean') snap.push([u, v, false]);
    else if (v && (v.isVector2 || v.isVector3 || v.isVector4 || v.isColor || v.isQuaternion)) snap.push([u, v.clone(), true]);
  }
  return snap;
}
function atSkySnapshot(snap, draw) {
  if (!snap) return draw();
  const keep = snap.map(([u, , obj]) => (obj ? u.value.clone() : u.value));
  for (const [u, v, obj] of snap) { if (obj) u.value.copy(v); else u.value = v; }
  try { return draw(); } finally { snap.forEach(([u, , obj], i) => { if (obj) u.value.copy(keep[i]); else u.value = keep[i]; }); }
}
/** A bake option (a symbol, so the engine never reads it) carrying `() => restore`, installed inside the bake lock right
 *  before that bake runs (sky_bakelock.js), so a renderAsync interceptor can't catch another bake. */
export const BAKE_INTERCEPT = Symbol.for('ew.bakeIntercept');
let bootBakeSkyT = null;
const cadenceMs = () => Math.max(cfg.intervalMs, lastCycleMs > 0 ? lastCycleMs + 2500 : 0);
let pendingForce = false;

let cfg = {
  intervalMs: 9000,
  forcedFadeMs: 2500,
  passTexelBudget: 0.4e6,
  cloudPasses: 8,
};


export { bandCuts } from './sky_bands.js';

async function renderBetweenXRFrames(r, fn) {
  await new Promise((res) => setTimeout(res, 0));
  const xrWas = r.xr.enabled;
  r.xr.enabled = false;
  if (r.backend) r.backend._currentContext = null;
  r._currentRenderContext = null;
  try { return fn(); } finally { r.xr.enabled = xrWas; }
}

/** The boot bake as bands: one full-screen multi-pass draw is past what a GPU watchdog tolerates. Renders the bake
 *  scene's quad into `target` as cost-weighted strips, one per frame, with the same material and global uvs. The band
 *  pipeline is compiled off the render path first. Returns the band count. */
export async function bandedBakeRender(r, bakeScene, bakeCam, target, { cloudPasses = cfg.cloudPasses, passTexelBudget = cfg.passTexelBudget,
  nextFrame = () => new Promise((res) => requestAnimationFrame(res)), budget = false, alive = () => true, sys = null } = {}) {
  const bakeMat = bakeScene.children?.[0]?.material;
  if (!bakeMat) throw new Error('bandedBakeRender: bake scene has no quad');
  const cuts = bandCuts(target.width, target.height, cloudPasses, passTexelBudget);
  const bs = new THREE.Scene();
  const meshes = [], geos = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const v0 = cuts[i], v1 = cuts[i + 1];
    if (v1 - v0 < 1e-6) continue;
    const g = new THREE.PlaneGeometry(2, (v1 - v0) * 2);
    g.translate(0, -1 + (v0 + v1), 0);
    const uv = g.attributes.uv;
    for (let j = 0; j < uv.count; j++) uv.setY(j, v0 + uv.getY(j) * (v1 - v0));
    const m = new THREE.Mesh(g, bakeMat);
    m.frustumCulled = false;
    bs.add(m); meshes.push(m); geos.push(g);
  }
  try {
    { const prev = r.getRenderTarget(); r.setRenderTarget(target);
      const tc = performance.now();
      // the target is read when compileAsync is called: unbind it before the (long) await
      let compiling;
      try { compiling = r.compileAsync(bs, bakeCam); } finally { r.setRenderTarget(prev ?? null); }
      await compiling.catch((e) => tee(`[sky] band bake: compileAsync rejected: ${e?.message ?? e}`));
      const tl = performance.now();
      await globalThis.__syncGate?.whenGiantLinked?.();
      if (globalThis.__syncGate?.isRefused?.(bakeMat)) throw Object.assign(new Error('the bake shader is over the shader budget (not drawn)'), { shaderRefused: true });
      const waited = performance.now() - tl;
      tee(`[sky] band bake: compiled in ${(performance.now() - tc).toFixed(0)} ms${waited > 50 ? ` (waited ${waited.toFixed(0)} ms for a deferred link)` : ''}, ${meshes.length} bands to draw`); }
    const pinSnap = skySnapshot(sys), pinT = sys?.uniforms?.time?.value ?? null;
    bootBakeSkyT = pinT;
    for (let i = 0; i < meshes.length; i++) {
      const g = budget ? await turn('sky', { gpu: true }) : null;
      if (!alive()) throw new Error('bake cancelled: the sky was torn down mid-bake');
      const draw = () => {
        if (!alive()) throw new Error('bake cancelled: the sky was torn down mid-bake');
        for (let j = 0; j < meshes.length; j++) meshes[j].visible = j === i;
        const prev = r.getRenderTarget(), autoClear = r.autoClear;
        r.autoClear = false;
        r.setRenderTarget(target);
        const t0 = performance.now();
        try { atSkySnapshot(pinSnap, () => r.render(bs, bakeCam)); } finally { r.setRenderTarget(prev ?? null); r.autoClear = autoClear; }
        if (g) spent('sky', performance.now() - t0, null, g);
      };
      // a bake that runs into a headset session must not render inside an XR frame (xrPumpTick)
      if (r.xr?.isPresenting) await renderBetweenXRFrames(r, draw); else draw();
      if (i === 0 || i % 40 === 39) tee(`[sky] band bake: band ${i + 1}/${meshes.length} drawn`);
      if (i < meshes.length - 1) await nextFrame();
    }
  } finally { for (const g of geos) g.dispose(); }
  return meshes.length;
}

export const bakedActive = () => Boolean(dome);
/** The baked dome mesh while attached (it draws unfogged: hidden under the world's water — sky.js hideSkyForWater). */
export const bakedDomeObject = () => dome;

/** Swap the live march domes for the crossfading baked dome. Call after the first full bakeEnv has rendered the target. */
export function attachBakedDome(skyApi, opts = {}) {
  const s = skyApi?._internals?.sky;
  const A = s?._envTarget;
  const bake = s?._envBake;
  const bakeMat = bake?.scene?.children?.[0]?.material;
  if (!s?.domes?.length || !A?.texture || !bakeMat || !bake.camera) return false;
  detachBakedDome();
  sys = s;
  cfg = { ...cfg, ...opts };
  bakeCam = bake.camera;

  releaseLiveDomes();
  parked = s.domes.filter((d) => d?.parent);
  for (const d of parked) d.parent.remove(d);

  const B = new THREE.RenderTarget(A.width, A.height, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat,
    depthBuffer: false, stencilBuffer: false,
  });
  B.texture.mapping = THREE.EquirectangularReflectionMapping;
  B.texture.minFilter = THREE.LinearFilter;
  B.texture.magFilter = THREE.LinearFilter;
  B.texture.colorSpace = THREE.LinearSRGBColorSpace;
  B.texture.name = 'sky_baked_back';
  B.texture.userData._pmremPreInit = true;
  targets = [A, B];
  // binding a never-rendered target texture at pipeline compile races texture init on the WebGPU backend: clear B once
  {
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(B);
    renderer.render(new THREE.Scene(), bake.camera);
    renderer.setRenderTarget(prev ?? null);
  }

  const cuts = bandCuts(A.width, A.height, cfg.cloudPasses, cfg.passTexelBudget);
  bandScene = new THREE.Scene();
  bandMeshes = [];
  bandGeos = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const v0 = cuts[i];
    const v1 = cuts[i + 1];
    if (v1 - v0 < 1e-6) continue;
    const g = new THREE.PlaneGeometry(2, (v1 - v0) * 2);
    g.translate(0, -1 + (v0 + v1), 0);
    const uv = g.attributes.uv;
    for (let j = 0; j < uv.count; j++) uv.setY(j, v0 + uv.getY(j) * (v1 - v0));
    const m = new THREE.Mesh(g, bakeMat);
    m.visible = false;
    m.frustumCulled = false;
    bandScene.add(m);
    bandMeshes.push(m);
    bandGeos.push(g);
  }
  pinnedCloudsOn = /\|c1$/.test(bake.key ?? '');

  ensureEnvRig();
  blitEnvFrom(A);

  const radius = (s.domes[0]?.geometry?.parameters?.radius ?? 15000) * 0.99;
  mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  mat.vertexNode = atFarPlane;
  mat.toneMapped = true;
  blendU = TSL.uniform(0);
  const dirL = TSL.normalize(TSL.positionLocal);
  const U = s.uniforms ?? {};
  sysRef = s;
  let suvA, suvB;
  if (DRIFT && !cfg.noClouds && U.skyWind && U.time && U.sunDir && U.cloudStart && U.cloudHeight) {
    bakeSkyT[0] = bakeSkyT[1] = bootBakeSkyT ?? skyTimeNow();
    driftDt = [TSL.uniform(0), TSL.uniform(0)];
    const layerH = U.cloudStart.add(U.cloudHeight.mul(0.5)).sub(2);
    const sunKeep = TSL.smoothstep(Math.cos(14 * Math.PI / 180), Math.cos(6 * Math.PI / 180), TSL.dot(dirL, TSL.normalize(U.sunDir)));
    const w = TSL.smoothstep(0.03, 0.15, dirL.y).mul(TSL.float(1).sub(sunKeep));
    const shifted = (dt) => {
      const hit = dirL.mul(layerH.div(TSL.max(dirL.y, 0.03)));
      const d =TSL.vec3(U.skyWind.x.mul(dt), 0, U.skyWind.z.mul(dt));
      const cap = layerH.mul(0.12);
      const moved = hit.add(d.mul(TSL.min(1, cap.div(TSL.max(TSL.length(d), 1e-3)))));
      return TSL.equirectUV(TSL.normalize(TSL.mix(dirL, TSL.normalize(moved), w)));
    };
    suvA = shifted(driftDt[0]); suvB = shifted(driftDt[1]);
    tee('[sky] drift on: the baked clouds follow the wind between bakes, the sun stays put');
  } else { suvA = suvB = TSL.equirectUV(dirL); }
  mat.colorNode = TSL.mix(
    TSL.texture(A.texture, suvA),
    TSL.texture(B.texture, suvB),
    blendU,
  ).rgb;

  dome = new THREE.Mesh(new THREE.SphereGeometry(radius, 48, 24), mat);
  dome.renderOrder = 0.5;
  dome.userData.odTag = 'sky';
  dome.frustumCulled = false;
  dome.userData.noSupportCheck = true;
  dome.userData.noCamCollide = true;
  dome.userData.noWet = true;
  scene.add(dome);

  front = 0;
  state = 'warming';
  warmBakePipeline().then(() => {
    if (state === 'warming') state = 'idle';
    resolveBakeReady();
  });
  pendingForce = false;
  nextAt = performance.now() + cfg.intervalMs;
  console.log(`[sky] baked dome crossfade loop — ${A.width}x${A.height}, `
    + `${bandMeshes.length} bands/cycle, ${(cfg.intervalMs / 1000).toFixed(1)}s cadence`);
  return true;
}

function warmBakePipeline() {
  const m0 = bandMeshes[0];
  if (!m0) return Promise.resolve();
  return warm('sky bake pipeline', async () => {
    if (!bandMeshes[0] || !bakeCam) return;
    const prevRT = renderer.getRenderTarget();
    const saveVis = m0.visible;
    m0.visible = true;
    let compiled;
    try {
      renderer.setRenderTarget(targets[0]);
      compiled = renderer.compileAsync(m0, bakeCam, bandScene);
    } finally {
      renderer.setRenderTarget(prevRT);
      m0.visible = saveVis;
    }
    await (compiled?.catch(() => {}) ?? Promise.resolve());
  }, { p: P_AMBIENT });
}

/** Ask for a fresh bake soon (a verb changed the sky's look); a playing dissolve is shortened. */
export function requestBake() {
  if (!dome) return;
  pendingForce = true;
  if (state === 'fading' && fade) {
    const now = performance.now();
    fade.dur = Math.min(fade.dur, (now - fade.t0) + 700);
  }
}

// ── XR: bakes move off the presented frame ──────────────────────────────
// A secondary renderer.render() inside an XR animation frame corrupts the per-eye render list (the world strobes), so
// while presenting, band renders and env blits run from a setTimeout pump between XR frames, one band per
// XR_BAKE_SPACING_MS. Fades stay per-frame. If the pump ever throws, baking freezes for the session and says so once.
const XR_BAKE_SPACING_MS = 40;
let skyWaited = 0;
let xrPumpId = 0;
let xrBakeBroken = false;
bus.on('xr:state', (on) => { if (on) xrBakeBroken = false; });

function xrPumpDue() {
  return state === 'baking'
    || (state === 'idle' && (pendingForce || performance.now() >= nextAt));
}

function scheduleXrPump() {
  if (xrPumpId || xrBakeBroken || !xrPumpDue()) return;
  xrPumpId = setTimeout(xrPumpTick, XR_BAKE_SPACING_MS);
}

function xrPumpTick() {
  xrPumpId = 0;
  if (!dome || xrBakeBroken) return;
  if (!renderer.xr?.isPresenting) return;
  const now = performance.now();
  const xrWas = renderer.xr.enabled;
  renderer.xr.enabled = false;
  // Three-internals surgery (re-check at every three bump): between XR frames backend._currentContext still points at
  // the last frame's context, and finishRender would restore a framebuffer that no longer exists. Null the pointers
  // and do not restore them (null is the truth between frames). The catch's freeze-latch is the backstop.
  const bk = renderer.backend;
  if (bk) bk._currentContext = null;
  renderer._currentRenderContext = null;
  try {
    if (state === 'idle' && (pendingForce || now >= nextAt)) {
      if (!maybeRefreshGraph()) {
        cycleForced = pendingForce;
        pendingForce = false;
        cycleStart = now; cycleSkyT = skyTimeNow(); cycleSnap = skySnapshot(sysRef);
        nextAt = now + cadenceMs();
        bandIdx = 0;
        state = 'baking';
      }
    } else if (state === 'baking') {
      const g = ask('sky', { gpu: true, waited: skyWaited });
      if (!g) skyWaited++;
      else {
        skyWaited = 0;
        const t0 = performance.now();
        renderBand(bandIdx);
        spent('sky', performance.now() - t0, null, g);
        bandIdx += 1;
        if (bandIdx >= bandMeshes.length) finishBake(now);
      }
    }
  } catch (e) {
    xrBakeBroken = true;
    console.error('[sky] XR off-frame bake failed — sky frozen for this '
      + 'session (please report):', e?.message ?? e,
      '\nSTACK:', String(e?.stack ?? '').slice(0, 600));
    return;
  } finally {
    renderer.xr.enabled = xrWas;
  }
  scheduleXrPump();
}

const _domeEye = new THREE.Vector3();
export function updateBakedDome(now = performance.now()) {
  if (!dome) return;
  camera.getWorldPosition(_domeEye);

  dome.position.set(_domeEye.x, 0, _domeEye.z);
  if (driftDt) { const t = skyTimeNow(); driftDt[0].value = t - bakeSkyT[0]; driftDt[1].value = t - bakeSkyT[1]; }

  const presenting = Boolean(renderer.xr?.isPresenting);
  if (presenting) scheduleXrPump();
  if (state === 'baking') {
    if (presenting) return;
    const g = ask('sky', { gpu: true, waited: skyWaited });
    if (!g) { skyWaited++; return; }
    skyWaited = 0;
    const t0 = performance.now();
    renderBand(bandIdx);
    spent('sky', performance.now() - t0, null, g);
    bandIdx += 1;
    if (bandIdx >= bandMeshes.length) finishBake(now);
    return;
  }
  if (state === 'fading') {
    const k = Math.min(1, (now - fade.t0) / fade.dur);
    const e = k < 0.5 ? 2 * k * k : 1 - ((-2 * k + 2) ** 2) / 2;
    blendU.value = fade.from + (fade.to - fade.from) * e;
    if (k >= 1) {
      front = fade.to;
      fade = null;
      state = 'idle';
    }
    return;
  }
  if (state !== 'idle') return;
  if (presenting) return;
  if (pendingForce || now >= nextAt) {
    if (maybeRefreshGraph()) return;
    cycleForced = pendingForce;
    pendingForce = false;
    cycleStart = now; cycleSkyT = skyTimeNow(); cycleSnap = skySnapshot(sysRef);
    nextAt = now + cadenceMs();
    bandIdx = 0;
    state = 'baking';
  }
}

let refreshHeldLogged = false;
let refreshStats = { held: 0, bands: null };
globalThis.__skyRefresh ??= {
  force: () => { pinnedCloudsOn = false; refreshStats = { held: 0, bands: null }; requestBake(); },
  stats: () => ({ ...refreshStats, state, pinnedCloudsOn, pendingForce, xrBakeBroken, dome: !!dome, presenting: !!renderer.xr?.isPresenting }),
};
const nextDesktopFrame = () => new Promise(function wait(res) {
  requestAnimationFrame(() => (renderer.xr?.isPresenting ? setTimeout(() => wait(res), 250) : res()));
});
function maybeRefreshGraph() {
  const wantClouds = !cfg.noClouds && sys.state?.preset !== 'clear';
  if (wantClouds === pinnedCloudsOn) return false;
  if (!wantClouds) return false;
  // never inside a headset: the rebuild can hold an XR frame long enough to trip the GPU watchdog
  if (renderer.xr?.isPresenting) {
    refreshStats.held++;
    if (!refreshHeldLogged) { refreshHeldLogged = true; tee('[sky] clear→cloudy graph refresh held until VR exit'); }
    return false;
  }
  refreshHeldLogged = false;
  state = 'refreshing';
  refreshing = true; bus.emit('sky-refreshing', true);
  const A = targets[0];
  const gen = bakeGen, alive = () => gen === bakeGen;
  let origRA = renderer.renderAsync;
  let outer = renderer.getRenderTarget();
  const interceptor = function (sc, cam) {
    if (sc !== sys?._envBake?.scene) return origRA.call(this, sc, cam);
    renderer.renderAsync = origRA;
    const target = renderer.getRenderTarget();
    renderer.setRenderTarget(outer ?? null);
    const t0 = performance.now();
    return bandedBakeRender(renderer, sc, cam, target, { cloudPasses: cfg.cloudPasses, passTexelBudget: cfg.passTexelBudget, nextFrame: nextDesktopFrame, budget: true, alive, sys })
      .then((n) => { const ti = targets?.indexOf?.(target) ?? -1; if (ti >= 0 && bootBakeSkyT != null) bakeSkyT[ti] = bootBakeSkyT; refreshStats.bands = n; tee(`[sky] graph refresh baked in ${n} bands over ${(performance.now() - t0).toFixed(0)} ms`); renderer.setRenderTarget(target); });
  };
  const install = () => { origRA = renderer.renderAsync; outer = renderer.getRenderTarget(); renderer.renderAsync = interceptor;
    return () => { if (renderer.renderAsync === interceptor) renderer.renderAsync = origRA; }; };
  Promise.resolve(sys.bakeEnv(renderer, {
    width: A.width, height: A.height, cloudPasses: cfg.cloudPasses, [BAKE_INTERCEPT]: install,
  })).then(() => {
    if (!alive()) return;
    const bake = sys._envBake;
    const bakeMat = bake?.scene?.children?.[0]?.material;
    if (!bakeMat) throw new Error('bake graph missing after refresh');
    for (const m of bandMeshes) m.material = bakeMat;
    bakeCam = bake.camera;
    pinnedCloudsOn = /\|c1$/.test(bake.key ?? '');
    blitEnvFrom(A);
    blendU.value = 0;
    front = 0;
    fade = null;
    nextAt = performance.now() + cfg.intervalMs;
    state = 'warming';
    return warmBakePipeline().then(() => { if (state === 'warming') state = 'idle'; });
  }).catch((e) => {
    if (!alive()) return;
    console.warn('[sky] bake graph refresh failed', e?.message ?? e);
    pinnedCloudsOn = wantClouds;
    state = 'idle';
  }).finally(() => { refreshing = false; bus.emit('sky-refreshing', false); });
  return true;
}

function blitEnvFrom(target) {
  blitTexNode.value = target.texture;
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(envRT);
  renderer.render(blitScene, blitCam);
  renderer.setRenderTarget(prev ?? null);
  envRT.texture.needsPMREMUpdate = true;
  if (sys._envFbNode) sys._envFbNode.value = envRT.texture;
  const env = scene.environment;
  if (!env || env === envRT.texture
      || env === targets[0].texture || env === targets[1].texture) {
    scene.environment = envRT.texture;
  }
}

function renderBand(i) {
  const back = targets[1 - front];
  for (let j = 0; j < bandMeshes.length; j++) bandMeshes[j].visible = j === i;
  const prev = renderer.getRenderTarget();
  const autoClear = renderer.autoClear;
  renderer.autoClear = false;
  renderer.setRenderTarget(back);
  try { atSkySnapshot(cycleSnap, () => renderer.render(bandScene, bakeCam)); }
  catch (e) { tee(`[sky] dome band ${i}/${bandMeshes.length} render threw: ${String(e?.message ?? e).slice(0, 300)}`); throw e; }
  finally { renderer.setRenderTarget(prev ?? null); renderer.autoClear = autoClear; }
}

function finishBake(now) {
  lastCycleMs = now - cycleStart;
  const back = targets[1 - front];
  bakeSkyT[1 - front] = cycleSkyT;
  blitEnvFrom(back);

  fade = {
    from: blendU.value,
    to: 1 - front,
    t0: now,
    dur: cycleForced
      ? cfg.forcedFadeMs
      : Math.max(2500, cfg.intervalMs - (now - cycleStart) - 250),
  };
  state = 'fading';
}

/** Restore the live domes (so sky.js's disposal pass can find them) and drop everything of ours. Safe when inactive. */
export function detachBakedDome() {
  bakeGen++;
  releaseLiveDomes();
  if (parked) {
    for (const d of parked) scene.add(d);
    parked = null;
  }
  if (dome) {
    scene.remove(dome);
    dome.geometry.dispose();
    mat.dispose();
    dome = null; driftDt = null; sysRef = null; bootBakeSkyT = null;
    mat = null;
  }
  if (bandGeos) {
    for (const g of bandGeos) g.dispose();
    bandGeos = null;
    bandMeshes = null;
    bandScene = null;
  }
  if (envRT) {
    if (targets) {
      blitTexNode.value = targets[0].texture;
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(envRT);
      renderer.render(blitScene, blitCam);
      renderer.setRenderTarget(prev ?? null);
      envRT.texture.needsPMREMUpdate = true;
      if (sys?._envFbNode) sys._envFbNode.value = targets[0].texture;
    }
  }
  if (targets) {
    targets[1].dispose();
    targets = null;
  }
  sys = null;
  blendU = null;
  fade = null;
  state = 'idle';
  pendingForce = false;
  pinnedCloudsOn = null;
}

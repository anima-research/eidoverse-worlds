import * as THREE from 'three';
import { REST } from './render/scene-defaults.js';
import * as TSL from 'three/tsl';
import { CONFIG, tee, teeNow, bus } from './base.js';
import { installGpuLostRecovery } from './render/gpu-lost.js';
import { decideBackend } from './render/backend-choice.js';
import { headsetSeenRecently as _headsetSeenRecently, migrateHeadsetSeen as _migrateHeadsetSeen } from './xr/headset-seen.js';
import { guardPixelRatioInXR } from './xr/xr-pixel-ratio.js';
import { gridLine, axisLine, grazeFade } from './render/grid-node.js';
import { separateXRPass } from './xr/xr-pass.js';
import { tolerateNullXRFramebuffer } from './xr/xr-null-fb.js';
import { patchShadowNodeForXR } from './xr/xr-shadow.js';
import { installSyncGate, syncGateParams } from './render/sync-gate.js';
import { settings, AUTO_TIER } from './settings.js';
import { classifyDevice, gatherDeviceInputs } from './render/device-class.js';
import { installOutput } from './render/deband.js';
import { airFogNode, withFogLayer } from './render/air-fog.js';
import { stableBufferNames } from './render/stable-buffer-names.js';
import { noGpuToLite } from './ui/lite-choice.js';

export { THREE, TSL };

// ------------------------------------------------------------ wgsl debug
// ?wgsldebug — surface Tint's REAL compilation diagnostics (Chrome only logs
// "invalid due to a previous error" at pipeline time; the substance lives in
// getCompilationInfo on the shader module).
if (CONFIG.params.has('wgsldebug') && globalThis.GPUDevice) {
  const orig = GPUDevice.prototype.createShaderModule;
  GPUDevice.prototype.createShaderModule = function (desc) {
    const mod = orig.call(this, desc);
    mod.getCompilationInfo?.().then((info) => {
      const errs = info.messages.filter((m) => m.type === 'error');
      if (!errs.length) return;
      for (const m of errs.slice(0, 3)) {
        console.error(`[wgsl] ${m.lineNum}:${m.linePos} ${m.message}`);
        const lines = desc.code.split('\n');
        console.error('[wgsl-src]\n' + lines.slice(Math.max(0, m.lineNum - 3), m.lineNum + 2)
          .map((l, i) => `${Math.max(0, m.lineNum - 3) + i + 1}: ${l}`).join('\n'));
      }
    });
    return mod;
  };
}

export const canvas = document.createElement('canvas');
// focusable so pointer-lock re-entry works after an Esc unlock (Chrome wants the request from a focused target)
canvas.tabIndex = 0;
// a picture has no words of its own: named, and an application, so a screen reader leaves the walking keys to the world
canvas.setAttribute('role', 'application');
canvas.setAttribute('aria-label', `${CONFIG.world}, the 3D world`);
canvas.style.outline = 'none';
document.body.prepend(canvas);

export const PREF_HEADSET_SEEN = 'ew-headset-seen';
const pref = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
export const headsetSeenRecently = () => {
  const now = Date.now(); let raw = pref(PREF_HEADSET_SEEN);
  const migrated = _migrateHeadsetSeen(now, raw);
  if (migrated !== null) { try { localStorage.setItem(PREF_HEADSET_SEEN, migrated); } catch {} raw = migrated; }
  return _headsetSeenRecently(now, raw);
};

// ?xr=1 is a BOOT flag, not a runtime toggle: three's XRManager rides WebGPU (XRGPUBinding — Chrome flags) only if the
// adapter was requested xrCompatible, read off renderer.xr.enabled at init(), so the flag sets it BEFORE init below.
// The backend is a CONSTRUCTION choice: an XR boot takes WebGL, and rides WebGPU-XR only where ?webgpu=1 asks for it and the
// browser exposes XRGPUBinding (on WebGPU without it the xrCompatible request can hang, and three does not fall back on its own).
// The decision is a pure function, decideBackend in backend-choice.js, tested headless (test/client/render-boot-test.ts).
// ?xr is value-parsed: `?xr=1` boots XR, `?xr=0` and absence do not.
export const WEBGPU_XR = 'XRGPUBinding' in globalThis;
export const WEBGPU_POSSIBLE = typeof navigator !== 'undefined' && !!navigator.gpu;
const _choice = decideBackend({ params: CONFIG.params, backendPref: settings.get('render.backend'), headsetSeen: headsetSeenRecently(), webgpuXR: WEBGPU_XR });
export const XR_BOOT = _choice.xrBoot;
const _forceWebGL = _choice.forceWebGL;
// TOLERANT RENDER LIST: something leaves holes in the per-eye render list mid-session, and the stock loop throws on
// one, blinking the whole frame in the headset. Skip holes, render the rest, log the first few with a stack. Patched
// on the CLASS PROTOTYPE before construction (some path holds a constructor-time binding) and REIMPLEMENTED, not
// wrapped (the list mutates DURING iteration). Installed at boot under ?xr=1, else by enterVR() right before the
// session request (xr.js), so a desktop page runs the replacement loop only from its first VR request on (it stays
// installed after the session ends or is refused).
let renderListToleranceInstalled = false;
export function installRenderListTolerance() {
  if (renderListToleranceInstalled) return; renderListToleranceInstalled = true;
  globalThis.__renderListTolerance = true;
  const proto = THREE.WebGPURenderer?.prototype;
  const orig = proto?._renderObjects;
  let logged = 0;
  if (orig) {
    proto._renderObjects = function (renderList, cam, scn, lightsNode, passId = null) {
      for (let i = 0; i < renderList.length; i++) {
        const item = renderList[i];
        if (!item) {
          if (logged < 5) {
            logged++;
            const err = new Error(`renderList hole at ${i}/${renderList.length}, pass=${passId}, xr=${this.xr?.isPresenting}`);
            globalThis.__errLog?.push?.(`${err.message} :: ${err.stack?.split('\n').slice(2, 5).join(' | ')}`);
            console.warn('[renderlist]', err.message);
          }
          continue;
        }
        const { object, geometry, material, group, clippingContext } = item;
        this._currentRenderObjectFunction(object, scn, cam, geometry, material, group, lightsNode, clippingContext, passId);
      }
    };
  }
}
if (_choice.installTolerance) installRenderListTolerance();

globalThis.__stableBufferNames = stableBufferNames(THREE);
export const renderer = new THREE.WebGPURenderer({ canvas,
  antialias: CONFIG.params.has('msaa') ? CONFIG.params.get('msaa') !== '0' : settings.get('render.msaa'),
  forceWebGL: _forceWebGL });
/** 'webgpu' | 'webgl' — known once renderer.init() resolves. */
export const backendName = () => (renderer.backend?.isWebGLBackend ? 'webgl' : 'webgpu');
if (XR_BOOT) renderer.xr.enabled = true;   // must precede init(): xrCompatible adapter
renderer.xr.addEventListener('sessionstart', () => settings.setCondition('xr', true));
renderer.xr.addEventListener('sessionend', () => settings.setCondition('xr', false));
renderer.setSize(innerWidth, innerHeight);
// SHADOWS FROM THE SUN, NOT THE HEAD: while presenting, Renderer.render() swaps in xr.getCamera() for EVERY render
// call, the shadow pass included, so the map would be drawn from the eyes. Same cure as render.js renderAside: xr off
// around the pass, so the sun camera is honoured (the way Unity renders its map once per frame from the light).
globalThis.__xrShadowPatched = patchShadowNodeForXR(THREE.ShadowNode?.prototype);
export const BASE_PIXEL_RATIO = Math.min(devicePixelRatio, CONFIG.spectate ? 1.5 : 2);
renderer.setPixelRatio(BASE_PIXEL_RATIO);
// #32 split vision: while presenting, the pixel ratio belongs to the XR layer — xr-pixel-ratio.js says why.
export const xrPixelRatio = guardPixelRatioInXR(renderer);
globalThis.__xrPixelRatioGuarded = !!xrPixelRatio;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
globalThis.__debandInstalled = installOutput(renderer);   // the plain path's last pass (render/deband.js)
// XR-READY CONTEXT: three's WebGL backend creates its context without xrCompatible, so the FIRST entry awaits
// gl.makeXRCompatible() (cheap on one GPU, a context switch or loss on a multi-GPU laptop). On a machine a headset was
// seen on, ask at creation instead. Built HERE, not at the constructor: three derives antialias from currentSamples,
// which the tone mapping above has just made 0 (MSAA lives in the internal target). __xrCtx records the cost and
// whether the runtime said yes. ?xrctx=0 = off.
let _xrGl = null;
if (_forceWebGL && (XR_BOOT || headsetSeenRecently()) && CONFIG.params.get('xrctx') !== '0') {
  const t = performance.now();
  const gl = _xrGl = canvas.getContext('webgl2', { antialias: renderer.currentSamples > 0, alpha: true, depth: renderer.depth, stencil: renderer.stencil, xrCompatible: true });
  if (gl) renderer.backend.parameters.context = gl;
  globalThis.__xrCtx = { ms: +(performance.now() - t).toFixed(1), xrCompatible: gl?.getContextAttributes()?.xrCompatible ?? null };
}
try { await renderer.init(); } catch (e) {
  console.error('[render] 3D could not start', e);
  if (noGpuToLite()) await new Promise(() => {});   // the page is leaving: nothing after this runs
  throw new Error("this browser couldn't start 3D. Put lite=1 in the link to come in with chat only", { cause: e });
}
if (AUTO_TIER) settings.foundDevice(classifyDevice(gatherDeviceInputs(renderer)));
if (globalThis.__xrCtx) { const a = _xrGl?.getContextAttributes(); Object.assign(globalThis.__xrCtx, { used: !!_xrGl && renderer.backend?.gl === _xrGl, antialias: a?.antialias ?? null, threeWanted: renderer.currentSamples > 0 }); }
globalThis.__xrPassSplit = separateXRPass(renderer);
// An emulator's null eye framebuffer is the default framebuffer, not a WeakMap key (xr-null-fb.js). Installs only for a session whose layer has one — never on hardware.
globalThis.__xrNullFb = tolerateNullXRFramebuffer(renderer);
globalThis.__syncGate = installSyncGate(renderer, { tee: (l, now) => (now ? teeNow(l) : tee(l)), ...syncGateParams(CONFIG.params) });
globalThis.__gpuLost = installGpuLostRecovery({ canvas, renderer, tee, onStop: (why, rule) => bus.emit('gpu-lost-stop', { why, rule }),
  onLost: () => { if (globalThis.__syncGate?.noteContextLost?.()) tee('[gpu] a shader over the default budget was compiling: the next boot uses the default shader budget'); } });
globalThis.__ewEngineUp = true;

export const scene = new THREE.Scene();
export { REST };   // the scene at rest (render/scene-defaults.js)
scene.background = new THREE.Color(REST.dark);
scene.fog = new THREE.FogExp2(REST.haze, REST.fog);
scene.fogNode = airFogNode(scene.fog);   // from the first frame: a fog node that comes later rebuilds every program

export const DESKTOP_FOV = 55;
export const camera = new THREE.PerspectiveCamera(DESKTOP_FOV, innerWidth / innerHeight, 0.15, 20000);
camera.position.set(3.5, 2.6, 5.5);
camera.lookAt(0, 1, 0);

addEventListener('resize', () => {
  // XR owns the framebuffer while presenting: resizing it mid-session tears
  // the eye buffers. Aspect math is still safe to keep warm.
  if (!renderer.xr?.isPresenting) renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

export const hemi = new THREE.HemisphereLight(...REST.hemi);
scene.add(hemi);
export const sun = new THREE.DirectionalLight(...REST.sun);
sun.position.set(...REST.sunAt);
scene.add(sun);
/** Put the scene back at rest (sky.js clearSky: a sky that was drawn has just been taken down). */
export function restScene() {
  if (scene.background?.isColor) scene.background.setHex(REST.dark); else scene.background = new THREE.Color(REST.dark);
  scene.fog.color.setHex(REST.haze); scene.fog.density = REST.fog;
  hemi.color.setHex(REST.hemi[0]); hemi.groundColor.setHex(REST.hemi[1]); hemi.intensity = REST.hemi[2];
  sun.color.setHex(REST.sun[0]); sun.intensity = REST.sun[1]; sun.position.set(...REST.sunAt); sun.target.position.set(0, 0, 0);
  renderer.toneMappingExposure = 1;
}

// The default ground: what a world with no terrain stands on (the floor a body meets there is the authority's; this is
// its picture). A plain dark floor (as dark as main's construct was in October: a desaturated blue-grey ink, so the seafoam HUD stands out without clashing; its lines a soft step lighter) with faint metre tiles and the two lines through the origin, so a walk across an empty world reads
// as movement and has a middle. It is
// content, drawn for everyone; the builder's grid is an overlay of its own (edit/edit-grid.js), in build mode only.
// It has no edge and no horizon line: it is a disc that travels with the eye (its tiles stay where they are, read from
// the world position), solid out to `solid` metres and then thinning to nothing by `end`, so what lies beyond it is
// whatever stands behind: the scene's dark in the construct, the sky's own lower half under a sky. Its own haze (groundHaze) has taken nearly all of it before it thins.
export const GROUND_LOOK = Object.freeze({ solid: 120, end: 260, base: 0x23262b, tile: 0x2b2f35, axis: 0x3f444c, tileM: 1, fade: [8, 30] });
const groundFollow = () => TSL.positionLocal.add(TSL.vec3(TSL.cameraPosition.x, 0, TSL.cameraPosition.z));
const groundColor = () => {
  const toEye = TSL.cameraPosition.sub(TSL.positionWorld), far = toEye.length(), xz = TSL.positionWorld.xz;
  const near = TSL.float(1).sub(TSL.smoothstep(GROUND_LOOK.fade[0], GROUND_LOOK.fade[1], far)).mul(grazeFade(TSL, toEye.div(far).y));
  // the two lines through the origin are drawn as a tile's edge is, a pixel wide at any distance, a little lighter
  const origin = TSL.max(axisLine(TSL, xz.y, 1), axisLine(TSL, xz.x, 1)).mul(near);
  return TSL.mix(TSL.mix(TSL.color(GROUND_LOOK.base), TSL.color(GROUND_LOOK.tile), gridLine(TSL, xz.div(GROUND_LOOK.tileM)).mul(near)), TSL.color(GROUND_LOOK.axis), origin);
};
// How it goes into the distance: the scene's own fog (FogExp2, its colour and density), applied here because the ground
// fogs itself (fog: false: the water's fog wraps this, groundUnderFog). One curve for every surface, as Godot has one fog:
// a floor laid on the ground fades exactly as the ground does.
const groundHaze = () => {
  const d = TSL.positionView.z.negate().mul(TSL.reference('density', 'float', scene.fog));   // view depth, as three's FogExp2 (nodes/fog/Fog.js getViewZNode)
  const gone = withFogLayer(TSL.float(1).sub(TSL.exp(d.mul(d).negate())));   // and the world's fog layer (render/air-fog.js)
  return TSL.vec4(TSL.mix(TSL.output.rgb, TSL.reference('color', 'color', scene.fog), gone), TSL.output.a);
};
// It yields: pushed back in depth, so a floor laid flush on it (same height, another mesh) covers it cleanly. Two
// coplanar meshes otherwise fight for every pixel.
const groundMaterial = (more) => { const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0, fog: false, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 8, ...more });
  m.positionNode = groundFollow(); m.colorNode = groundColor(); m.outputNode = hazeUnder(null); return m; };
/** While a world has water its optics are a fog node on the scene (realize/water-volumes.js), which a material that
 *  fogs itself never meets. So the water hands its fog here as a wrapper round the air's, and the ground wears it over
 *  its own haze; `null` takes it off. Each change rebuilds the two ground programs, as the water's own install does. */
export function groundUnderFog(wrap) { for (const m of [ground.material, groundRim.material]) { m.outputNode = hazeUnder(wrap); m.needsUpdate = true; } }
let haze = null, hazeWet = null;   // one of each for the page: made again they would be other programs
const hazeUnder = (wrap) => { haze ??= groundHaze(); return wrap ? (hazeWet ??= wrap(haze)) : haze; };
groundUnderFog.stands = (wrap) => [ground, groundRim].filter((g) => g.visible).map((g) => { const m = new THREE.Mesh(g.geometry, g.material.clone()); m.material.outputNode = hazeUnder(wrap); m.receiveShadow = g.receiveShadow; return m; });
export const ground = new THREE.Mesh(new THREE.CircleGeometry(GROUND_LOOK.solid, 96).rotateX(-Math.PI / 2), groundMaterial());
// the thinning rim is its own mesh, so the solid middle stays in the opaque pass (glass and water read that pass)
const groundRim = new THREE.Mesh(new THREE.RingGeometry(GROUND_LOOK.solid, GROUND_LOOK.end, 96, 1).rotateX(-Math.PI / 2), groundMaterial({ transparent: true, depthWrite: false }));
groundRim.material.opacityNode = TSL.float(1).sub(TSL.smoothstep(GROUND_LOOK.solid, GROUND_LOOK.end, TSL.positionWorld.xz.sub(TSL.cameraPosition.xz).length()));
groundRim.renderOrder = -10; groundRim.raycast = () => {};
ground.add(groundRim);
// they travel in the vertex shader, so their bounds say nothing (and XR per-eye culling misjudges huge planes): never culled
for (const m of [ground, groundRim]) { m.receiveShadow = true; m.frustumCulled = false; }
ground.userData.flatGround = true;   // what it draws: the plane y = its height, everywhere (ground-decal.js reads it)
// The plain ground: what stood here before the tiled one (a blue-grey disc under a 2 m grid and two lines through the
// origin). A world made then, with a sky and no terrain, keeps it (realize/environment.js plainGroundOf). It hangs under
// the tiled ground, so the ground's height and visibility are its own.
const plainGround = new THREE.Mesh(new THREE.CircleGeometry(1500, 128).rotateX(-Math.PI / 2), new THREE.MeshStandardNodeMaterial({ color: 0x2a3440, roughness: 0.9, metalness: 0.05 }));
// GridHelper draws every line in one buffer, where a bright line loses the depth test to a dark one crossing it: so the
// grid is all dark, and the two lines through the origin are their own object, a hair higher. No line writes depth, and
// 2 and 4 cm clear the depth error a few metres out on WebGL.
const plainGrid = new THREE.GridHelper(160, 80, 0x242c36, 0x242c36), plainAxes = new THREE.LineSegments(
  new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-80, 0, 0), new THREE.Vector3(80, 0, 0), new THREE.Vector3(0, 0, -80), new THREE.Vector3(0, 0, 80)]), new THREE.LineBasicMaterial({ color: 0x6a7078 }));
plainGrid.position.y = 0.02; plainGrid.renderOrder = 1; plainAxes.position.y = 0.04; plainAxes.renderOrder = 2;
for (const o of [plainGrid, plainAxes]) { o.material.depthWrite = false; o.raycast = () => {}; }
plainGround.receiveShadow = true;
for (const o of [plainGround, plainGrid, plainAxes]) { o.frustumCulled = false; o.visible = false; ground.add(o); }
/** Draw the plain ground (true) or the tiled one. Its own mesh stays in the scene either way: only what is drawn changes. */
export function showPlainGround(on) { ground.material.visible = groundRim.visible = !on; plainGround.visible = plainGrid.visible = plainAxes.visible = !!on; }
export const plainGroundShown = () => plainGround.visible;
scene.add(ground);

globalThis.THREE = Object.assign({}, THREE, TSL);
// We render FORWARD (single color target), not the engine's MRT pipeline: an mrtNode in a forward pipeline emits an
// EMPTY fragment output struct that Chrome/Tint rejects. So this host doesn't expose mrt (modules guard their G-buffer
// opt-outs on it), and upstream also honours the explicit opt-out flag EANPA_NO_MRT.
delete globalThis.THREE.mrt;
globalThis.EANPA_NO_MRT = true;
globalThis._s = scene; globalThis._c = camera; globalThis._r = renderer;
globalThis._sun = sun; globalThis._hemi = hemi;
globalThis._sceneTime = 0;

import { THREE, renderer, scene, camera } from '../core.js';
import { CONFIG, bus, tee, report } from '../base.js';
import { DrawBatches } from './draw-batches.js';
import { warm, warmDepth, P_AMBIENT } from './warm-queue.js';
import { gpuBegin, gpuEnd } from '../debug/gpu-time.js';
import { quadMaterial } from '../xr/quad-colour.js';
import { postPass, sceneDrawnWith } from './post.js';
import { compileAsDrawn } from './shader-prewarm.js';
import { drawMirrors } from './mirrors.js';

const batches = new DrawBatches({ warm: async (mesh, live) => {
  let error;
  await warm('instance pipelines', async () => {
    if (!live()) return;
    const culled = mesh.frustumCulled;
    mesh.frustumCulled = false;
    try { await renderer.compileAsync(mesh, camera, scene); }
    catch (e) { error = e; }
    finally { mesh.frustumCulled = culled; }
  }, { p: P_AMBIENT });
  if (error) throw error;
  if (mesh.castShadow && live()) await warmDepth('instance shadows', () => live() ? [mesh] : []);
} });
batches.enabled = CONFIG.params.get('batching') !== '0';
let lastRender = {};

/** Render something that is not the world's eye pass (a sky bake, a thumbnail, the desktop mirror) without disturbing
 *  WebXR: while presenting, every renderer.render() rewrites the shared stereo camera from `cam.parent`, so a parentless
 *  camera would pop the eyes to the playspace origin. XR off around the pass; render target saved and restored. */
export function renderAside(sc, cam, target = null) {
  const xr = renderer.xr;
  if (!xr?.isPresenting) { const rt = renderer.getRenderTarget(); renderer.setRenderTarget(target); try { return renderer.render(sc, cam); } finally { renderer.setRenderTarget(rt); } }
  const was = xr.enabled, rt = renderer.getRenderTarget();
  xr.enabled = false;
  try { renderer.setRenderTarget(target); return renderer.render(sc, cam); }
  finally { renderer.setRenderTarget(rt); xr.enabled = was; if (xr.isPresenting) xr.updateCamera(camera); }
}

export const renderCensus = { perFrame: 0, maxPerFrame: 0, foreign: null, frames: 0 };
let mainPassCam = null;
if (typeof renderer.render === 'function') { const orig = renderer.render.bind(renderer);
  renderer.render = (sc, cam) => {
    // a lost GPU (gpu-lost.js) draws nothing, by any pass: each render into a dead device throws and leaks a render context
    if (globalThis.__gpuLost?.fired) return;
    // What is drawn with a headset's cameras: three rewrites the eyes from the camera of any such pass. A lamp's shadow, a mirror or a sky
    // bake turns them off round itself (renderAside), and a full-screen pass (vr-glow.js) draws through none. Ticked only in a session, so the desktop never piles up
    if (renderer.xr?.isPresenting && renderer.xr.enabled && !sc?.isQuadMesh) {
      renderCensus.perFrame++;
      if (cam !== mainPassCam) { const rt = renderer.getRenderTarget(); renderCensus.foreign = { cam: cam?.type, name: cam?.name || null, fov: cam?.fov ?? null, parent: !!cam?.parent, target: rt ? (rt.isXRRenderTarget ? 'xr' : 'rt') : 'canvas', t: +performance.now().toFixed(0) }; }
    }
    return orig(sc, cam);
  }; }
if (typeof renderer.compileAsync === 'function') { const origCompile = compileAsDrawn(renderer.compileAsync.bind(renderer), () => sceneDrawnWith(renderer));
  renderer.compileAsync = (...args) => (globalThis.__gpuLost?.fired ? Promise.resolve() : origCompile(...args)); }
export function renderCensusTick() { renderCensus.frames++; if (renderCensus.perFrame > renderCensus.maxPerFrame) renderCensus.maxPerFrame = renderCensus.perFrame; renderCensus.perFrame = 0; }
export const renderCensusPeek = () => renderCensus.foreign;
/** a session starts from zero: no half-frame or foreign camera carried over from the last one */
export function renderCensusReset() { renderCensus.perFrame = 0; renderCensus.maxPerFrame = 0; renderCensus.foreign = null; }
// folds the frame not yet ticked: at session end no updateXR follows, so its renders sit in perFrame
export function renderCensusTake() { const o = { max: Math.max(renderCensus.maxPerFrame, renderCensus.perFrame), foreign: renderCensus.foreign }; renderCensusReset(); return o; }

let curtain = null, curtainOn = false; const _yAxis = new THREE.Vector3(0, 1, 0);
export function setXRCurtain(on) {
  curtainOn = !!on;
  if (curtainOn && !curtain) {
    curtain = new THREE.Scene();
    const shell = new THREE.Mesh(new THREE.SphereGeometry(4, 24, 16), new THREE.MeshBasicNodeMaterial({ color: 0x0b0f12, side: THREE.BackSide, depthTest: false, depthWrite: false }));
    shell.frustumCulled = false; shell.renderOrder = 0; curtain.add(shell); curtain.userData.shell = shell;
    const c =document.createElement('canvas'); c.width = 1024; c.height = 1024; const g = c.getContext('2d');
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const logo = document.querySelector('#splash .sp-logo');
    const paths = [...(logo?.querySelectorAll('path') ?? [])].map((el) => new Path2D(el.getAttribute('d')));
    const [vbx, vby, vbw] = (logo?.getAttribute('viewBox') ?? '0 0 100 100').split(/[\s,]+/).map(Number);
    const font = getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || 'system-ui, sans-serif';
    const paint = (dots) => {
      g.clearRect(0, 0, 1024, 1024); g.fillStyle = '#8fe8c8';
      { const k = 274.4 / vbw; g.save(); g.translate(512 - k * (vbx + vbw / 2), 142 - k * vby); g.scale(k, k); for (const pth of paths) g.fill(pth); g.restore(); }
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `500 64px ${font}`; g.letterSpacing = '0.34em'; g.fillText('eidoverse', 512 + 11, 520);
      g.globalAlpha = 0.45; g.font = `400 30px ${font}`; g.letterSpacing = '0.58em'; g.fillText('worlds', 512 + 9, 575); g.globalAlpha = 1;
      g.letterSpacing = '0.08em'; g.font = `400 40px ${font}`; g.textAlign = 'left';
      const w = g.measureText('entering VR').width; g.fillText('entering VR' + '.'.repeat(dots), 512 - w / 2, 690);
      tex.needsUpdate = true;
    };
    paint(0); curtain.userData.paint = paint; curtain.userData.lastDots = -1;
    const text = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.2), new THREE.MeshBasicNodeMaterial({ map: tex, transparent: true, depthTest: false }));
    quadMaterial(text, renderer);
    text.frustumCulled = false; text.renderOrder = 1; curtain.add(text); curtain.userData.text = text;
  }
}
export const xrCurtainOn = () => curtainOn;
/** Render the world from another camera the way the main pass does (draw batches included): the desktop mirror. */
export const renderWorldFrom = (cam) => batches.render(renderer, scene, cam);
let healed = 0;
const beforeWorld = new Map();
/** Register a pass to run just before each frame of the world (e.g. selection outline or perf-lens mask), or null to clear. */
export const setBeforeWorld = (fn, key = 'select') => { if (fn) beforeWorld.set(key, fn); else beforeWorld.delete(key); };
let worldHold = false;
export function setWorldHold(on) { worldHold = !!on; }
export function renderWorld() {
  if (worldHold) return;
  if (globalThis.__gpuLost?.fired) return;
  mainPassCam = camera;
  if (!renderer.xr?.isPresenting && renderer.getRenderTarget() !== null) {
    const rt = renderer.getRenderTarget(); renderer.setRenderTarget(null);
    if (healed++ < 3) tee(`[render] unbound a stale target at frame start (${rt.constructor.name} ${rt.width}x${rt.height}) — an earlier frame aborted mid-render`);
  }
  if (curtainOn && renderer.xr?.isPresenting) {
    renderer.xr.updateCamera(camera);
    const xc = renderer.xr.getCamera(); const e = xc.matrixWorld.elements; curtain.userData.shell.position.set(e[12], e[13], e[14]);
    { const t = curtain.userData.text; if (t) { const yaw = Math.atan2(e[8], e[10]); t.quaternion.setFromAxisAngle(_yAxis, yaw); t.position.set(e[12] - Math.sin(yaw) * 1.6, e[13], e[14] - Math.cos(yaw) * 1.6); } }
    { const d = Math.floor(performance.now() / 300) % 4; if (d !== curtain.userData.lastDots) { curtain.userData.lastDots = d; curtain.userData.paint?.(d); const t = curtain.userData.text; if (t?.material?.map) t.material.map.needsUpdate = true; } }
    postPass(renderer, scene, camera);   // nothing drawn: a glowing world's passes get compiled while nobody sees a frame go missing (vr-glow.js)
    renderer.render(curtain, camera);
    return;
  }
  for (const [k, fn] of beforeWorld) { try { fn(); } catch (e) { beforeWorld.delete(k); report('before-world pass', e); } }
  const before = { ...renderer.info.render };
  if (renderer.xr?.isPresenting) renderer.xr.updateCamera(camera);
  gpuBegin();
  try { drawMirrors(renderWorldFrom); batches.render(renderer, scene, camera, postPass(renderer, scene, camera)); } finally { gpuEnd(); }   // postPass: null = the plain pass (post.js)
  const after = renderer.info.render;
  lastRender = {
    drawCalls: after.drawCalls - before.drawCalls,
    triangles: after.triangles - before.triangles,
    points: after.points - before.points,
    lines: after.lines - before.lines,
    passes: after.calls - before.calls,
  };
}

function sourceSurvey() {
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    camera.coordinateSystem, camera.reversedDepth);
  const types = new Map(), libraries = new Map();
  const visit = (o, lib = null) => {
    if (!o.visible) return;
    lib = o.userData.lib ?? lib;
    if ((o.isMesh || o.isSprite || o.isLine || o.isPoints) && o.layers.test(camera.layers)
      && (!o.isInstancedMesh || o.count > 0)
      && (!o.frustumCulled || (o.isSprite ? frustum.intersectsSprite(o,camera) : frustum.intersectsObject(o)))) {
      const groups = Array.isArray(o.material)
        ? o.geometry.groups.filter((g) => o.material[g.materialIndex]?.visible).length
        : o.material?.visible ? 1 : 0;
      if (groups) {
        const type = o.userData.drawBatchSource ? 'library' : o.isSkinnedMesh ? 'skinned'
          : o.isInstancedMesh ? 'instanced' : o.isSprite ? 'sprites' : o.isLine ? 'lines' : 'other';
        let row = types.get(type);
        if (!row) types.set(type, row = { type, visibleObjects: 0, materialGroups: 0 });
        row.visibleObjects++; row.materialGroups += groups;
        if (lib) libraries.set(lib, (libraries.get(lib) ?? 0) + groups);
      }
    }
    for (const child of o.children) visit(child,lib);
  };
  visit(scene);
  return { types: [...types.values()], libraries: [...libraries].map(([lib,materialGroups]) => ({lib,materialGroups}))
    .sort((a,b) => b.materialGroups-a.materialGroups).slice(0,20) };
}

export const drawStats = ({ sources = false } = {}) => ({ render: lastRender, batching: batches.debug(),
  ...(sources ? { sources: sourceSurvey() } : {}) });
export function setDrawBatching(on) {
  batches.enabled = !!on;
  if (!on) batches.dispose();
  return drawStats();
}
bus.on('world-reset', () => batches.dispose());

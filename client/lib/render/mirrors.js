// mirrors — a `mirror` on a flat thing (componentspec; VRChat's VRC_MirrorReflection, Resonite's CameraPortal in Mirror mode):
// the upper face of its plane mesh shows the world from behind the glass. "Desktop view" (xr/xrmirror.js) is another thing: what a
// headset's wearer sees, shown on the monitor.
//
// A working mirror draws the world once more for each eye, which makes it the dearest thing in a room: VRChat's makers are told to
// leave theirs off until asked, cap them at 2048 px and offer a people-only one. Here nobody has to: a mirror works only while its
// front is on your screen and within REACH, the two nearest at most, and is otherwise a pane of polished metal, which reflects
// the sky or the room's reflection-probe and costs one quad. What it draws is cut to the part of the glass you see (mirrorview.js),
// so a far one is cheap, and never larger than PX_CAP. How it is drawn is each viewer's own setting (render.mirrors): everything, at full
// or half sharpness, only people (the metal behind them), or never.
//
// Drawn before the frame, never inside it (render.js renderWorld): the frame then reads a finished picture, so the post effects,
// TAA's jitter and an eye's own pass find nothing nested in them. In it: the world and everyone in it, you as others see you (your
// own body is hidden from your own eyes in first person, and your head in a headset). Not in it: what is drawn for you alone
// (layers.js isOverlay), and every mirror's working glass: a mirror seen in a mirror is the metal, so two facing never loop.
// Shadows are the frame's own maps, drawn once a frame for the view: the mirror reads them and never draws them again.
import { THREE, TSL, scene, camera, renderer } from '../core.js';
import { bus, tee } from '../base.js';
import { state, onWorldChange } from '../state.js';
import { settings } from '../settings.js';
import { isOverlay, onBody } from './layers.js';
import { mirrorView } from './mirrorview.js';
import { warm, P_AMBIENT } from './warmqueue.js';

/** How many work at once, how near (m; the last FADE of it fades), and the longest side of a mirror's picture. */
export const MIRROR_BOUNDS = Object.freeze({ live: 2, reach: 15, fade: 2, px: 2048 });
const LIFT = 0.002;       // m the glass stands off the plane it is on
const EASE_MS = 250;      // a mirror that starts working comes in over this
const IDLE_MS = 5000;     // one that stopped lets go of its picture after this
const MANY = 6, HOLD_MS = 600;   // so many programs still linking in one picture (WebGL draws a thing only once its program has): the glass goes back to metal for so long
const MIN_PX = 6;         // a glass thinner than this on your screen stays metal
const PAD = 2;            // px drawn round the cut, for the read between two pixels at its edge

let host = { objects: () => new Map(), shown: (fn) => fn(), draw: null };
/** `objects()`: the world's live objects by id. `shown(fn)`: run fn with my own body as others see it. */
export function setMirrorHost(h) { host = { ...host, ...h }; }

const glasses = new Map();   // entity id -> glass
let dirty = true, failed = null, passes = 0, still = false, liveNow = [], ms = 0;

// ---- the glass ----
let _blank = null;
const blank = () => (_blank ??= Object.assign(new THREE.DataTexture(new Uint8Array(4), 1, 1), { needsUpdate: true }));
/** Polished metal under the mirror's picture, once there is one: the picture's own light, over the metal by how much of it there is.
 *  Its fog is in the picture already (the camera behind the glass is as far from a thing as the light travelled), so it goes over the metal's. */
class GlassMaterial extends (THREE.MeshStandardNodeMaterial ?? class {}) {   // a headless test's three has none
  static get type() { return 'EwMirrorGlass'; }
  constructor() {
    super({ color: 0xffffff, metalness: 1, roughness: 0.03 }); this.name = 'mirror';
    this.picture = [0, 1].map(() => TSL.texture(blank()));   // one an eye. Nodes on the material: three then refreshes its uniforms at every draw
    this.shown = TSL.uniform(0); this.whole = TSL.uniform(1);
    this.lookup = [0, 1].map(() => TSL.uniform(new THREE.Matrix4())); this.share = [0, 1].map(() => TSL.uniform(new THREE.Vector2(1, 1)));
    this.shownNode = this.shown;
  }
  customProgramCacheKey() { return `mirror ${this.uuid}`; }   // its nodes are its own: two mirrors never share a program's
  setupOutput(builder, out) {
    const metal = super.setupOutput(builder, out), { vec4, vec2, positionWorld, cameraIndex, max } = TSL;
    const read = (i) => { const c = this.lookup[i].mul(vec4(positionWorld, 1)), at = c.xy.div(c.w).mul(vec2(0.5, -0.5)).add(0.5); return this.picture[i].sample(at.clamp(0, 1).mul(this.share[i])).level(0); };
    const eyes = builder.camera?.isArrayCamera && builder.camera.cameras.length > 1;
    const seen = (eyes ? cameraIndex.equal(TSL.uint(1)).select(read(1), read(0)) : read(0)).toVar();
    const cover = max(seen.a, this.whole).clamp(0, 1).mul(this.shown);
    return vec4(metal.rgb.mul(cover.oneMinus()).add(seen.rgb.mul(this.shown)), metal.a);
  }
}
function makeGlass(id) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new GlassMaterial());
  mesh.name = 'mirror glass'; mesh.raycast = () => {}; mesh.castShadow = mesh.receiveShadow = false;   // receives none: a lit material with shadows has no texture to spare on WebGL 2
  mesh.userData = { mirrorGlass: true, collision: false, noDrawBatch: true, noMaterialOverride: true, noWet: true, noCloudShadow: true, noCamCollide: true, noSupportCheck: true, perfscopeIgnore: true };
  return { id, mesh, size: '', half: [0, 0], corners: [0, 1, 2, 3].map(() => new THREE.Vector3()), eyes: [], since: 0, ready: '', warming: '', idleAt: 0 };
}
function freeEyes(g) { for (const e of g.eyes) e.target?.dispose(); g.eyes = []; g.since = 0; g.mesh.material.shown.value = 0; for (const p of g.mesh.material.picture) p.value = blank(); }
function dropGlass(id) { const g = glasses.get(id); if (!g) return; glasses.delete(id); g.mesh.removeFromParent(); freeEyes(g); g.mesh.geometry.dispose(); g.mesh.material.dispose(); }
/** The plane mesh the glass is on (models.js syncParts), or null while there is none. */
const planeOf = (id) => host.objects().get(id)?.children.find((c) => c.userData?.meshPart && c.userData.meshShape === 'plane') ?? null;

onWorldChange((ev) => { if (ev?.type !== 'change' || ev.what !== 'pose') dirty = true; });
bus.on('entity', () => { if (glasses.size || dirty) dirty = true; });
bus.on('world-reset', () => { for (const id of [...glasses.keys()]) dropGlass(id); dirty = true; });

function sync() {
  dirty = false;
  const es = state.st?.entities ?? {};
  for (const id of [...glasses.keys()]) if (!es[id]?.mirror) dropGlass(id);
  for (const id in es) if (es[id]?.mirror && !glasses.has(id)) glasses.set(id, makeGlass(id));
}
/** The glass where its plane is now: on it, and as large (a size being dragged is the plane's before it is the world's). */
function seat(g) {
  const plane = planeOf(g.id);
  if (!plane) { g.mesh.removeFromParent(); return false; }
  if (g.mesh.parent !== plane) plane.add(g.mesh);
  const [x, , z] = plane.userData.meshSize, key = `${x}|${z}`;
  if (g.size !== key) { g.size = key; g.half = [x / 2, z / 2]; g.mesh.geometry.dispose(); g.mesh.geometry = new THREE.PlaneGeometry(x, z).rotateX(-Math.PI / 2).translate(0, LIFT, 0); }
  for (let o = g.mesh; o; o = o.parent) if (!o.visible) return false;
  g.mesh.updateWorldMatrix(true, false);
  const [a, b] = g.half; [[-a, b], [a, b], [a, -b], [-a, -b]].forEach(([u, v], i) => g.corners[i].set(u, LIFT, v).applyMatrix4(g.mesh.matrixWorld));
  if (g.mesh.matrixWorld.determinant() < 0) g.corners.reverse();   // a thing scaled inside out
  return true;
}

// ---- whose eyes, and what they would draw ----
const _size = new THREE.Vector2(), _probe = new THREE.PerspectiveCamera(), _look = new THREE.Matrix4();
function eyesNow() {
  if (renderer.xr?.isPresenting) return renderer.xr.getCamera().cameras.slice(0, 2).map((c) => ({ cam: c, w: c.viewport?.z || c.viewport?.width || 1, h: c.viewport?.w || c.viewport?.height || 1 }));
  camera.updateMatrixWorld(); renderer.getDrawingBufferSize(_size); return [{ cam: camera, w: _size.x, h: _size.y }];
}
const zeroToOne = () => renderer.coordinateSystem === THREE.WebGPUCoordinateSystem;
/** The mirrors that work this frame: in view from the front, near enough, the nearest first. */
function choose(eyes) {
  const near = [];
  for (const g of glasses.values()) {
    if (!seat(g)) continue;
    let best = Infinity;
    for (const e of eyes) { const v = mirrorView(_probe, e.cam, g.corners, _look, { zeroToOne: zeroToOne() }); if (v && v.w * e.w >= MIN_PX && v.h * e.h >= MIN_PX && v.distance < MIRROR_BOUNDS.reach) best = Math.min(best, v.distance); }
    if (best < Infinity) near.push({ g, d: best });
  }
  return near.sort((a, b) => a.d - b.d || (a.g.id < b.g.id ? -1 : 1)).slice(0, MIRROR_BOUNDS.live);
}

// ---- drawing it ----
let shadowLights = [], shadowsAt = -Infinity;
function lightsThatDraw(now) { if (now - shadowsAt > 1000) { shadowsAt = now; shadowLights = []; scene.traverse((o) => { if (o.isLight && o.castShadow && o.shadow) shadowLights.push(o); }); } return shadowLights; }
const objectsFor = (prev, people) => function (object, sc, cam, geometry, material, ...rest) {
  if (sc === scene && (isOverlay(object, material) || (people && !onBody(object)))) return;
  return prev ? prev.call(renderer, object, sc, cam, geometry, material, ...rest) : renderer.renderObject(object, sc, cam, geometry, material, ...rest);
};
const _clear = new THREE.Color();
/** Run `fn` with the renderer and the scene set up for a mirror's picture, and put both back. */
function asMirror(people, now, fn) {
  const xr = renderer.xr, xrOn = xr.enabled, rt = renderer.getRenderTarget(), hook = renderer.getRenderObjectFunction(), mrt = renderer.getMRT?.() ?? null, auto = renderer.autoClear;
  const held = lightsThatDraw(now).filter((l) => l.shadow.autoUpdate), bg = scene.background, bgNode = scene.backgroundNode, alpha = renderer.getClearAlpha(); renderer.getClearColor(_clear);
  const panes = [...glasses.values()].map((g) => [g.mesh.material.shown, g.mesh.material.shown.value]);
  xr.enabled = false; renderer.setMRT?.(null); renderer.autoClear = true; renderer.setRenderObjectFunction(objectsFor(hook, people));
  for (const l of held) l.shadow.autoUpdate = false; for (const [u] of panes) u.value = 0;   // every mirror in it is metal
  if (people) { scene.background = scene.backgroundNode = null; renderer.setClearColor(0x000000, 0); }
  try { return host.shown(fn); }
  finally {
    if (people) { scene.background = bg; scene.backgroundNode = bgNode; renderer.setClearColor(_clear, alpha); }
    for (const l of held) l.shadow.autoUpdate = true; for (const [u, v] of panes) u.value = v;
    renderer.setRenderObjectFunction(hook); renderer.autoClear = auto; renderer.setMRT?.(mrt); renderer.setRenderTarget(rt); xr.enabled = xrOn;
    if (xr.isPresenting) xr.updateCamera(camera);
  }
}
function eyeOf(g, i, w, h) {
  const e = (g.eyes[i] ??= { cam: Object.assign(new THREE.PerspectiveCamera(), { name: 'mirror', userData: { renderLane: 'mirror' } }), target: null });
  if (e.target?.samples !== renderer.samples) { e.target?.dispose(); e.target = null; }
  // the plain frame's own kind of target (three's framebuffer target), so the programs a plain frame made are found here; the
  // records of what is drawn with them are a mirror's own (xr/xrpass.js)
  e.target ??= Object.assign(new THREE.RenderTarget(w, h, { type: THREE.HalfFloatType, samples: renderer.samples, stencilBuffer: renderer.stencil }), { isWorldPass: true });   // isWorldPass: syncgate.js
  e.target.texture.name = 'mirror';
  if (e.target.width !== w || e.target.height !== h) e.target.setSize(w, h);
  return e;
}
function drawOne(g, eyes, half, draw) {
  const m = g.mesh.material, own = g.mesh.visible; g.mesh.visible = false;   // its own glass is what we look through
  try {
    eyes.forEach((e, i) => {
      const scale = Math.min(half ? 0.5 : 1, MIRROR_BOUNDS.px / Math.max(e.w, e.h)), W = Math.max(1, Math.ceil(e.w * scale)), H = Math.max(1, Math.ceil(e.h * scale));
      const s = eyeOf(g, i, W, H), v = mirrorView(s.cam, e.cam, g.corners, m.lookup[i].value, { zeroToOne: zeroToOne(), pad: PAD / Math.min(W, H) });
      if (!v) return;   // this eye sees none of it
      const w = Math.min(W, Math.max(1, Math.ceil(v.w * W))), h = Math.min(H, Math.max(1, Math.ceil(v.h * H)));
      s.cam.coordinateSystem = renderer.coordinateSystem; s.target.viewport.set(0, 0, w, h);
      m.share[i].value.set(w / W, h / H); m.picture[i].value = s.target.texture;
      renderer.setRenderTarget(s.target); draw(s.cam); passes++;
    });
  } finally { g.mesh.visible = own; }
}
/** Programs a mirror's picture needs that the frame did not make (with a post effect on, the frame is drawn into another kind of
 *  target): made ahead, off the frame, while the glass is still metal. `key`: what they were made for. */
function makeReady(g, key, people) {
  if (g.warming === key) return; g.warming = key;
  let done = null;   // null when it is this one's turn and no eye sees the glass any more: asked again when one does
  void warm('mirror', async () => {
    if (!glasses.has(g.id)) return;
    asMirror(people, performance.now(), () => drawOne(g, eyesNow(), true, (cam) => { done ??= renderer.compileAsync(scene, cam); }));
    await done;
  }, { p: P_AMBIENT }).then(() => { if (g.warming === key) { g.warming = ''; if (done) g.ready = key; } });
}

/** The next frame shows every mirror in reach at once, with nothing made ahead (a still: capture.js). */
export function settleMirrors() { still = true; }
/** Before each frame (render.js renderWorld). `drawWorld(cam)`: the world drawn from `cam` into the bound target. */
export function drawMirrors(drawWorld) {
  if (dirty) sync();
  const now = still; still = false; liveNow = [];
  if (!glasses.size) return;
  const t0 = performance.now(), how = settings.effective('render.mirrors'), people = how === 'people';
  try {
    if (how !== 'off' && !failed) {
      const eyes = eyesNow(), near = choose(eyes), key = `${people}|${renderer.samples}`;
      for (const { g, d } of near) {
        if (g.ready !== key && !now) { makeReady(g, key, people); continue; }
        const waiting = globalThis.__syncGate?.deferred ?? 0;
        asMirror(people, t0, () => drawOne(g, eyes, how !== 'full', people ? (cam) => renderer.render(scene, cam) : drawWorld));
        if (!now && (globalThis.__syncGate?.deferred ?? 0) - waiting > MANY) g.since = t0 + HOLD_MS;   // a new sky, a room's reflections: every lit thing at once
        g.since ||= t0; g.idleAt = 0;
        const m = g.mesh.material; m.whole.value = people ? 0 : 1;
        m.shown.value = (now ? 1 : Math.min(1, Math.max(0, t0 - g.since) / EASE_MS)) *   // a still: whole at once
          Math.min(1, (MIRROR_BOUNDS.reach - d) / MIRROR_BOUNDS.fade); liveNow.push(g.id);
      }
    } else for (const g of glasses.values()) seat(g);
  } catch (e) { failed = String(e?.message ?? e).slice(0, 300); tee(`[mirror] mirrors failed, polished metal for this page: ${failed}`); liveNow = []; }
  for (const g of glasses.values()) {
    if (liveNow.includes(g.id)) continue;
    g.since = 0; g.mesh.material.shown.value = 0;
    if (g.eyes.length && t0 - (g.idleAt ||= t0) > IDLE_MS) freeEyes(g);
  }
  ms = performance.now() - t0;
}
export const mirrorDebug = () => ({ how: settings.effective('render.mirrors'), mirrors: [...glasses.keys()], live: [...liveNow], passes, failed, ms: +ms.toFixed(2),
  shown: Object.fromEntries([...glasses].map(([id, g]) => [id, +g.mesh.material.shown.value.toFixed(2)])), pictures: [...glasses.values()].flatMap((g) => g.eyes.map((e) => [g.id, e.target?.width, e.target?.height, e.target?.viewport.z, e.target?.viewport.w])) });

// twin-warm — a change every lit material's program depends on (another environment node, one more light) made ready before it is
// made. three builds those programs at the next draw, all in one frame: a furnished room froze for 4.4 s on an RTX 4080. So each
// is compiled first against a twin of the scene that has the change already, a few a frame. three finds programs by what is in
// a scene, not by which scene it is, so when the change is made they are there. A caller makes its change whether or not this
// worked: without it the change is only slower.
import { THREE, scene, camera, renderer } from '../core.js';
import { warm, within, asIf, setCompileInto, P_AMBIENT, P_GATE, P_IDLE } from './warm-queue.js';
import { nextFrame } from './load-work.js';

/** Put `how(next, args)` round `on[name]`; returns what takes it off again. Several may be on at once and come off in any order: if each
 *  put back what it had found, two that overlapped would leave one on every draw for good. */
function layer(on, name, how) {
  let f = on[name];
  if (!f.layers) { const base = f, layers = []; f = on[name] = function (...a) { const at = (i) => (i < 0 ? (...b) => base.apply(on, b) : (...b) => layers[i](at(i - 1), b)); return layers.length ? at(layers.length - 1)(...a) : base.apply(on, a); }; f.layers = layers; }
  f.layers.push(how); return () => { f.layers.splice(f.layers.indexOf(how), 1); };
}
let looking = null;   // one look at a time, shared
/** What the live scene is drawn into (three's render context): part of a program's name, and another one while a post effect draws.
 *  Seen from the next frames that draw the scene, with the target, the outputs and the shading context (ambient
 *  occlusion: post.js) it is drawn with. One for each way it is drawn: a mirror's picture has no ambient occlusion, so its programs
 *  are others. First your own view's, or null when it wasn't seen (in a headset it has cameras of its own: made as before). */
function drawnInto() {
  if (looking) return looking;
  const mine = looking = look(), over = () => { if (looking === mine) looking = null; }; mine.then(over, over);   // one that failed is not remembered
  return mine;
}
const look = () => new Promise((done) => {
  const tally = new Map(), t0 = performance.now(); let frame = 0;
  const off = layer(renderer._objects, 'get', (next, a) => {
    if (a[2] === scene && (a[3] === camera || a[3]?.userData?.renderLane === 'mirror') && !a[7] && !scene.overrideMaterial && renderer._currentRenderContext === a[5]) {   // being drawn: what is compiled passes here too, with nothing set
      const k = `${a[5].id} ${renderer.contextNode?.id}`; if (!tally.has(k)) tally.set(k, { context: a[5], main: a[3] === camera, target: renderer.getRenderTarget(), mrt: renderer.getMRT(), shading: renderer.contextNode }); }
    return next(...a); });
  const next = () => { if (++frame < 3 && performance.now() - t0 < 1000) { requestAnimationFrame(next); return; } off(); const ways = [...tally.values()].sort((x, y) => y.main - x.main); done(ways[0]?.main ? ways : [null, ...ways]); };
  requestAnimationFrame(next);
});
/** Run `f` with the renderer as `into` was drawn. A shader is written for the outputs set at that moment: without TAA's
 *  velocity and mask, or SSIL's albedo, WebGPU refuses the pipeline, and every wall and floor went undrawn. */
function pointedAt(into, f) {
  const target = renderer.getRenderTarget(), mrt = renderer.getMRT(), shading = renderer.contextNode;
  renderer.setRenderTarget(into.target); renderer.setMRT(into.mrt); renderer.contextNode = into.shading;
  try { return f(); } finally { renderer.setRenderTarget(target); renderer.setMRT(mrt); renderer.contextNode = shading; }
}
/** three draws a see-through, two-sided material twice, its back and then its front, each by a program of its own; compiled, both were written two-sided. */
function sided(material, back, f) {
  if (!(material.transparent && material.side === THREE.DoubleSide && !material.forceSinglePass)) return f();
  material.side = back ? THREE.BackSide : THREE.FrontSide; try { return f(); } finally { material.side = THREE.DoubleSide; }
}
/** compileAsync into `into`. three works through what it compiles over several tasks, with whatever is set in each, so each step of
 *  a thing's (its name, its shaders, its pipeline) is taken as a draw would take it. `mine(object, scene)`: is it this one's? A mirror's
 *  live draws have the same context as the frame's and no ambient occlusion: pointed here too, its programs were thrown away and made again, over and over. */
async function compileInto(into, start, mine) {
  const objects = renderer._objects, nodes = renderer._nodes, pipes = renderer._pipelines, contexts = renderer._renderContexts, get = contexts.get, undo = [];
  // three keeps one record a thing for each pass it names, and which side it is for is told nowhere else: a way of drawing has records
  // of its own (the mirror's would throw the frame's away), and the backs are remembered
  const backs = new WeakSet(), as = (r, f) => pointedAt(into, () => sided(r.material, backs.has(r), f));
  const instead = (on, name, is, how) => undo.push(layer(on, name, (next, a) => (is(a) ? how(next, a) : next(...a))));
  const ours = ([r]) => r.context === into.context && mine(r.object, r.scene);
  instead(objects, 'get', (a) => a[5] === into.context && mine(a[0], a[2]), (next, a) => { const back = a[7] === 'backSide'; if (!into.main) a[7] = `${a[7] ?? 'default'} ${into.shading?.id}`;
    const r = pointedAt(into, () => sided(a[1], back, () => next(...a))); if (back) backs.add(r); return r; });
  instead(pipes, 'getForRender', ours, (next, a) => as(a[0], () => next(...a)));
  instead(nodes, 'getForRenderAsync', ours, (next, [r]) => Promise.resolve(as(r, () => nodes.getForRender(r))));
  try {
    let done; contexts.get = () => into.context;   // compileAsync looks its context up before its first await
    try { done = pointedAt(into, start); } finally { contexts.get = get; }
    await done;
  } finally { for (const f of undo) f(); }
}
setCompileInto(compileInto);
/** compileAsync as the world's own pass draws, when a post effect draws it (`drawnWith()`: post.js sceneDrawnWith). Compiled as the plain renderer
 *  would draw it, a model, a body or the ground was thrown away, and made again inside the frame that first showed it. (No render target
 *  also means: not already inside compileInto, which points the renderer elsewhere.) */
export function compileAsDrawn(compile, drawnWith) {
  return (o, cam, target = null, ...rest) => {
    const start = () => compile(o, cam, target, ...rest), into = cam === camera && (target ?? o) === scene && !scene.overrideMaterial && renderer.getRenderTarget() === null && drawnWith();
    if (!into) return start();
    const way = { ...into, main: true, context: renderer._renderContexts.get(into.target, into.mrt) };
    return compileInto(way, start, (_, sc) => sc === scene && !renderer._currentRenderContext);   // not a draw in between: a mirror's has this context too
  };
}
/** Compile what is in the scene as it would draw with `environmentNode` or `fogNode` in place of its own, or `light` added and `without` gone
 *  (each one object or several), or its programs holding `features` (light-features.js). `stands`: meshes not in the scene, to be made
 *  with it. `live()`: still wanted? */
export function warmTwin(change, live) {
  // one change at a time, each made ahead of the scene the last one left: two made side by side are each ready alone, and the
  // two together are programs nobody made (global illumination and an oval spotlight: 5 s in one frame). One that has
  // been taken back holds up nobody (gi-test K6, K7).
  const turn = { live }, mine = Promise.all([...turns].filter((t) => t.live()).map((t) => t.over)).then(() => (live() ? makeAhead(change, live) : 0));
  turn.over = mine.catch(() => {}).then(() => new Promise(requestAnimationFrame)).then(() => { turns.delete(turn); });   // the caller makes its change first
  turns.add(turn);
  return mine;
}
const turns = new Set();
const unseen = new Set();
/** Name a mesh nothing shows yet that must be ready the moment it is (what is only seen from under water): `find()` gives it, or null while
 *  there is none. A change made ahead is made for these too: the list of what is drawn has none of them. */
export const alsoReady = (find) => { unseen.add(find); };
const unseenNow = () => [...unseen].map((find) => find()).filter(Boolean);
/** What of a mesh, beside its material, three names its program by (RenderObject getGeometryCacheKey, getMaterialCacheKey). By attribute
 *  names alone an eyebrow passed for the other one: seven kinds in a furnished room went unmade, a second in one frame. */
export function meshKey(o) {
  const g = o.geometry, laid = Object.entries(g.attributes).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, a]) => [k, a.data?.stride, a.offset, a.itemSize, !!a.normalized]);
  const morphs = Object.entries(g.morphAttributes ?? {}).map(([k, targets]) => [k, targets.map((t) => t.id)]);
  return JSON.stringify([laid, morphs, !!g.index, o.skeleton?.uuid, o.isInstancedMesh || o.isBatchedMesh || o.count > 1 ? o.uuid : 0, !!o.receiveShadow]);
}
// one twin for the page: three keeps what it made for each scene it has seen, 245 records more at every pour and drain
const twin = new THREE.Scene(); twin.userData.worldTwin = true; let filled = 0;
// at once. The Awning's 98 for its first water (RTX 4080): 35 s one by one, 12 s by eight; by sixteen 11 s, and a frame of 1 s
const AT_ONCE = 8;
async function makeAhead({ environmentNode = scene.environmentNode, fogNode = null, light = null, without = null, features = null, stands = [] }, live) {
  const gone = new Set([].concat(without ?? [])), come = [].concat(light ?? []);
  // in each job and not before: a change that was called off may still be compiling against the twin (taa-pixels TW12)
  const fill = () => {
    twin.userData.lightFeatures = features;   // lit as the world is (cluster-lights.js)
    for (const k of ['environment', 'fog', 'fogNode', 'background', 'backgroundNode', 'environmentIntensity']) twin[k] = scene[k];
    if (fogNode) twin.fogNode = fogNode;
    twin.environmentNode = environmentNode; twin.traverseVisible = (f) => { scene.traverseVisible((o) => { if (!gone.has(o)) f(o); }); for (const l of come) f(l); };
    return ++filled;
  };
  // looked over again until nothing new is there: a person or a model that finished loading meanwhile has shaders to make too
  // (listed once, the bodies on a page that was still loading were all built in the frame the light came on: 7 s)
  const seen = new Set();
  for (let pass = 0, kinds; pass < 6 && live(); pass++) {
    const ways = await drawnInto(); kinds = [];
    const look = (o) => { if (!(o.isMesh || (fogNode && (o.isSprite || o.isLine || o.isPoints))) || !o.material) return; const m = [].concat(o.material), k = m.map((x) => x.uuid).join() + meshKey(o);
      if ((fogNode || m.some((x) => x.lights !== false)) && !seen.has(k)) { seen.add(k); kinds.push(o); } };   // the fog is in an unlit thing's program too
    if (!pass) stands.forEach(look); scene.traverseVisible(look); const hidden = unseenNow(); hidden.forEach(look);
    if (!kinds.length) break;
    // one way of drawing at a time, and the renderer pointed once for all that are made together: a mirror's way can have the frame's own context
    for (const into of ways) for (let i = 0; i < kinds.length && live(); i += AT_ONCE) await warm('light change', async () => {
      const now = live() ? kinds.slice(i, i + AT_ONCE).filter((o) => (hidden.includes(o) ? unseenNow().includes(o) : o.parent || stands.includes(o))) : [];
      const start = () => Promise.allSettled(now.map((o) => asIf(o, ALONE, () => renderer.compileAsync(o, camera, twin))));
      if (!now.length) return; const mine = fill();
      await (into ? compileInto(into, start, (_, sc) => sc === twin && mine === filled) : start());   // one that hangs doesn't point the next one's
    }, { p: P_AMBIENT });
  }
  return seen.size;
}
/** Compile meshes that are not in the scene yet as they will draw in it (a mesh's lightmapped copy, render/gi-lightmap.js), one a
 *  turn of the warm queue, so putting them on costs no frame. `live()`: still wanted? */
export async function warmMeshes(meshes, live) {
  const ways = await drawnInto();
  for (const o of meshes) for (const into of ways) await warm('lightmap', async () => {
    if (!live()) return;
    const start = () => renderer.compileAsync(o, camera, scene);
    await (into ? compileInto(into, start, (x) => x === o) : start());
  }, { p: P_AMBIENT });
}

const ALONE = { visible: true, frustumCulled: false, children: [] };   // seen, and by itself: what hangs from it has a turn of its own
const MAKE_MS = 10000;   // once it is a thing's turn, it is kept back no longer than this for its own shaders: past it a frame makes them, as it would have
const unmade = new Map();   // mesh → { layers, then, low }
const swaps = new Map();    // visible mesh → { mat, then } (old material stays drawn until `mat` compiles)
const readyMats = new WeakMap();   // mesh → WeakSet<Material> already compiled for that mesh
let makingFast = false;
const markReady = (o, m) => { if (!m) return; let s = readyMats.get(o); if (!s) readyMats.set(o, (s = new WeakSet())); s.add(m); };
async function compileUnmade(o, entry) {
  if (unmade.get(o) !== entry) return;
  const compiledMat = o.material;
  try { if (o.parent) await within(MAKE_MS, asIf(o, ALONE, () => { o.layers.mask = entry.layers; try { return renderer.compileAsync(o, camera, scene); } finally { o.layers.mask = 0; } })).end; } catch { /* a frame will make it, as before */ }
  markReady(o, compiledMat);
  if (unmade.get(o) !== entry) return;
  if (o.material !== compiledMat && !readyMats.get(o)?.has(o.material)) { drawWhenMade(o, undefined, { low: entry.low }); return; }
  unmade.delete(o); o.layers.mask = entry.layers; entry.then();
}
async function makeFast(alive) {
  try {
    for (;;) {
      let next = null;
      for (const pair of unmade) if (!pair[1].low) { next = pair; break; }
      if (!next) break;
      const [o, entry] = next;
      const t0 = performance.now(); alive();
      await compileUnmade(o, entry);
      if (performance.now() - t0 > 8) await nextFrame();
    }
  } finally {
    makingFast = false;
    for (const e of unmade.values()) if (!e.low) { makingFast = true; void warm('new things', makeFast, { p: P_GATE }); break; }
  }
}
// out of the picture, not out of reach: a ray (a press, an aim) meets what is kept back as if it were drawn
for (const k of ['intersectObject', 'intersectObjects']) { const cast = THREE.Raycaster.prototype[k];
  THREE.Raycaster.prototype[k] = function (...a) { for (const [o, u] of unmade) o.layers.mask = u.layers; try { return cast.apply(this, a); } finally { for (const o of unmade.keys()) o.layers.mask = 0; } }; }
/** How many new things are still kept back (main.js: the splash waits for them). */
export const stillUnmade = () => unmade.size;
/** The layers a thing is drawn on, kept back or not. */
export const drawnLayers = (o) => unmade.get(o)?.layers ?? o.layers.mask;
/** Keep a thing that has just joined the scene out of every picture until its shaders are made, then call `then`: one whose shaders are
 *  there already waits a few frames, and none is written inside a frame. On WebGL a frame does this itself (sync-gate.js).
 *  Normal things share one `P_GATE` batch loop (no frame wait between cached parts); `low: true` queues one `P_IDLE` job per mesh so
 *  new parts (`P_GATE`), arriving bodies/models (`P_MODEL`), and shadows (`P_AMBIENT`) always go ahead of overlays. */
export function drawWhenMade(o, then = () => {}, { low = false } = {}) {
  if (globalThis.__syncGate || typeof renderer.compileAsync !== 'function') { markReady(o, o.material); then(); return; }
  const prev = unmade.get(o);
  const cb = prev ? () => { prev.then(); then(); } : then;
  const entry = { layers: prev ? prev.layers : o.layers.mask, then: cb, low: prev ? prev.low && low : low };
  unmade.set(o, entry); o.layers.mask = 0;
  if (entry.low) {
    void warm('overlay', () => compileUnmade(o, entry), { p: P_IDLE });
  } else if (!makingFast) {
    makingFast = true;
    void warm('new things', makeFast, { p: P_GATE });
  }
}
/** Swap a visible mesh to `mat` without hiding it: if `mat` is already compiled for `o` (or `o` is still hidden in `unmade`),
 *  assigns synchronously; otherwise keeps drawing the old material until `mat` finishes compiling, then swaps cleanly. */
export function swapWhenMade(o, mat, then = () => {}, { low = false } = {}) {
  if (o.material === mat && !swaps.has(o)) { then(); return; }
  if (globalThis.__syncGate || typeof renderer.compileAsync !== 'function' || readyMats.get(o)?.has(mat)) {
    swaps.delete(o); o.material = mat; markReady(o, mat); then(); return;
  }
  if (unmade.has(o)) { swaps.delete(o); o.material = mat; then(); return; }
  const entry = { mat, then };
  swaps.set(o, entry);
  void warm(low ? 'overlay swap' : 'material swap', async () => {
    if (swaps.get(o) !== entry) return;
    try { if (o.parent) await within(MAKE_MS, asIf(o, { ...ALONE, material: entry.mat }, () => renderer.compileAsync(o, camera, scene))).end; } catch { /* a frame will make it */ }
    markReady(o, entry.mat);
    if (swaps.get(o) === entry) { swaps.delete(o); if (o.parent) o.material = entry.mat; entry.then(); }
  }, { p: low ? P_IDLE : P_GATE });
}
/** Everything there is belongs in a still (capture.js): what is kept back is shown now, and its shaders made as the still is drawn. */
export function showUnmade() {
  for (const [o, { layers, then }] of unmade) { unmade.delete(o); o.layers.mask = layers; markReady(o, o.material); then(); }
  for (const [o, { mat, then }] of swaps) { swaps.delete(o); o.material = mat; markReady(o, mat); then(); }
}

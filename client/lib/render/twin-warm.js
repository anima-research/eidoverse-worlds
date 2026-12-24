// twin-warm — a change every lit material's program depends on (another environment node, one more light) made ready before it is
// made. three builds those programs at the next draw, all in one frame: a furnished room froze for 4.4 s on an RTX 4080. So each
// is compiled first against a twin of the scene that has the change already, one a frame. three finds programs by what is in
// a scene, not by which scene it is, so when the change is made they are there. A caller makes its change whether or not this
// worked: without it the change is only slower.
import { THREE, scene, camera, renderer } from '../core.js';
import { warm, P_AMBIENT } from './warmqueue.js';

/** What the live scene is drawn into (three's render context): part of a program's name, and another one while a post effect draws.
 *  Seen from the next frames that draw the scene, with the target, the outputs and the shading context (ambient occlusion,
 *  reflections: post.js) it is drawn with; null when none does (in a headset the view has a camera of its own: made as before). */
let looking = null;   // one look at a time, shared: two that overlapped left the first one's ear on every draw for good
function drawnInto() {
  if (looking) return looking;
  const mine = looking = look(), over = () => { if (looking === mine) looking = null; }; mine.then(over, over);   // one that failed is not remembered
  return mine;
}
const look = () => new Promise((done) => {
  const objects = renderer._objects, get = objects.get, tally = new Map(), t0 = performance.now(); let frame = 0;
  objects.get = function (...a) {
    if (a[2] === scene && a[3] === camera && !a[7] && !scene.overrideMaterial && !renderer._compilationPromises) {
      const t = tally.get(a[5]) ?? { context: a[5], n: 0, target: renderer.getRenderTarget(), mrt: renderer.getMRT(), shading: renderer.contextNode }; t.n++; tally.set(a[5], t); }
    return get.apply(objects, a); };
  const next = () => { if (++frame < 3 && performance.now() - t0 < 1000) { requestAnimationFrame(next); return; } objects.get = get; done([...tally.values()].sort((x, y) => y.n - x.n)[0] ?? null); };
  requestAnimationFrame(next);
});
/** Run `f` with the renderer as `into` was drawn. A shader is written for the outputs set at that moment: without TAA's
 *  velocity and mask, or SSIL's albedo, WebGPU refuses the pipeline, and every wall and floor went undrawn (12-23). */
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
 *  a thing's (its name, its shaders, its pipeline) is taken as a draw would take it. */
async function compileInto(into, start) {
  const objects = renderer._objects, nodes = renderer._nodes, pipes = renderer._pipelines, contexts = renderer._renderContexts, get = contexts.get, undo = [];
  const step = (on, name, mine, material, back) => { const f = on[name]; on[name] = function (...a) { return mine(a) ? pointedAt(into, () => sided(material(a), back(a), () => f.apply(on, a))) : f.apply(on, a); }; undo.push(() => { on[name] = f; }); };
  const ro = ([r]) => r.context === into.context;   // a live draw's too: it is pointed there already
  step(objects, 'get', (a) => a[5] === into.context, (a) => a[1], (a) => a[7] === 'backSide');
  step(pipes, 'getForRender', ro, ([r]) => r.material, ([r]) => r.passId === 'backSide');
  const write = nodes.getForRenderAsync; nodes.getForRenderAsync = function (r) { return ro([r]) ? Promise.resolve(pointedAt(into, () => sided(r.material, r.passId === 'backSide', () => nodes.getForRender(r)))) : write.call(nodes, r); }; undo.push(() => { nodes.getForRenderAsync = write; });
  try {
    let done; contexts.get = () => into.context;   // compileAsync looks its context up before its first await
    try { done = pointedAt(into, start); } finally { contexts.get = get; }
    await done;
  } finally { for (const f of undo) f(); }
}
/** Compile what is in the scene as it would draw with `environmentNode` in place of its own, or `light` added and `without` gone
 *  (each one object or several), or its programs holding `features` (lightfeatures.js). `live()`: still wanted? */
export function warmTwin(change, live) {
  // one change at a time, each made ahead of the scene the last one left: two made side by side are each ready alone, and the
  // two together are programs nobody made (global illumination and an oval spotlight, 12-23: 5 s in one frame). One that has
  // been taken back holds up nobody (gi-test K6, K7).
  const turn = { live }, mine = Promise.all([...turns].filter((t) => t.live()).map((t) => t.over)).then(() => (live() ? makeAhead(change, live) : 0));
  turn.over = mine.catch(() => {}).then(() => new Promise(requestAnimationFrame)).then(() => { turns.delete(turn); });   // the caller makes its change first
  turns.add(turn);
  return mine;
}
const turns = new Set();
/** What of a mesh, beside its material, three names its program by (RenderObject getGeometryCacheKey, getMaterialCacheKey). By attribute
 *  names alone an eyebrow passed for the other one: seven kinds in a furnished room went unmade, a second in one frame (12-23). */
export function meshKey(o) {
  const g = o.geometry, laid = Object.entries(g.attributes).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, a]) => [k, a.data?.stride, a.offset, a.itemSize, !!a.normalized]);
  const morphs = Object.entries(g.morphAttributes ?? {}).map(([k, targets]) => [k, targets.map((t) => t.id)]);
  return JSON.stringify([laid, morphs, !!g.index, o.skeleton?.uuid, o.isInstancedMesh || o.isBatchedMesh || o.count > 1 ? o.uuid : 0, !!o.receiveShadow]);
}
async function makeAhead({ environmentNode = scene.environmentNode, light = null, without = null, features = null }, live) {
  const gone = new Set([].concat(without ?? [])), come = [].concat(light ?? []);
  const twin = new THREE.Scene(); twin.userData.worldTwin = true; twin.userData.lightFeatures = features;   // lit as the world is (clusterlights.js)
  for (const k of ['environment', 'fog', 'fogNode', 'background', 'backgroundNode', 'environmentIntensity']) twin[k] = scene[k];
  twin.environmentNode = environmentNode; twin.traverseVisible = (f) => { scene.traverseVisible((o) => { if (!gone.has(o)) f(o); }); for (const l of come) f(l); };
  // looked over again until nothing new is there: a person or a model that finished loading meanwhile has shaders to make too
  // (listed once, the bodies on a page that was still loading were all built in the frame the light came on: 7 s, 12-23)
  const seen = new Set();
  for (let pass = 0, kinds; pass < 6 && live(); pass++) {
    const into = await drawnInto(); kinds = [];
    scene.traverseVisible((o) => { if (!o.isMesh || !o.material) return; const m = [].concat(o.material), k = m.map((x) => x.uuid).join() + meshKey(o); if (m.some((x) => x.lights !== false) && !seen.has(k)) { seen.add(k); kinds.push(o); } });
    if (!kinds.length) break;
    for (const o of kinds) await warm('light change', async () => {
      if (!live() || !o.parent) return;
      const start = () => {
        const culled = o.frustumCulled, kids = o.children; o.frustumCulled = false; o.children = [];   // this mesh alone: what hangs from it has a turn of its own
        try { return renderer.compileAsync(o, camera, twin); } finally { o.frustumCulled = culled; o.children = kids; }
      };
      await (into ? compileInto(into, start) : start());
    }, { p: P_AMBIENT });
  }
  return seen.size;
}
/** Compile meshes that are not in the scene yet as they will draw in it (a mesh's lightmapped copy, render/gilightmap.js), one a
 *  turn of the warm queue, so putting them on costs no frame. `live()`: still wanted? */
export async function warmMeshes(meshes, live) {
  const into = await drawnInto();
  for (const o of meshes) await warm('lightmap', async () => {
    if (!live()) return;
    const start = () => renderer.compileAsync(o, camera, scene);
    await (into ? compileInto(into, start) : start());
  }, { p: P_AMBIENT });
}

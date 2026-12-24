// twin-warm — a change every lit material's program depends on (another environment node, one more light) made ready before it is
// made. three builds those programs at the next draw, all in one frame: a furnished room froze for 4.4 s on an RTX 4080. So each
// is compiled first against a twin of the scene that has the change already, one a frame. three finds programs by what is in
// a scene, not by which scene it is, so when the change is made they are there. A caller makes its change whether or not this
// worked: without it the change is only slower.
import { THREE, scene, camera, renderer } from '../core.js';
import { warm, P_AMBIENT } from './warmqueue.js';

/** What the live scene is drawn into (three's render context): part of a program's name, and another one while a post effect draws.
 *  Seen from the next frames that draw the scene, with the target and outputs it goes to; null when none does. */
function drawnInto() {
  return new Promise((done) => {
    const objects = renderer._objects, get = objects.get, tally = new Map(), t0 = performance.now(); let frame = 0;
    objects.get = function (...a) { if (a[2] === scene && a[3] === camera && !a[7] && !renderer._compilationPromises) { const t = tally.get(a[5]) ?? { context: a[5], n: 0, target: renderer.getRenderTarget(), mrt: renderer.getMRT() }; t.n++; tally.set(a[5], t); } return get.apply(objects, a); };
    const look = () => { if (++frame < 3 && performance.now() - t0 < 1000) { requestAnimationFrame(look); return; } objects.get = get; done([...tally.values()].sort((x, y) => y.n - x.n)[0] ?? null); };
    requestAnimationFrame(look);
  });
}
/** Run `f` with the renderer pointed where `into` was drawn. A shader is written for the outputs set at that moment: without TAA's
 *  velocity and mask, or SSIL's albedo, WebGPU refuses the pipeline, and every wall and floor went undrawn (12-23). */
function pointedAt(into, f) {
  const target = renderer.getRenderTarget(), mrt = renderer.getMRT();
  renderer.setRenderTarget(into.target); renderer.setMRT(into.mrt);
  try { return f(); } finally { renderer.setRenderTarget(target); renderer.setMRT(mrt); }
}
/** compileAsync into `into`. three writes the shaders over several tasks, with whatever is set in each, so these are written in one. */
async function compileInto(into, start) {
  const nodes = renderer._nodes, later = nodes.getForRenderAsync, contexts = renderer._renderContexts, get = contexts.get;
  nodes.getForRenderAsync = function (ro) { return ro.context === into.context ? Promise.resolve(pointedAt(into, () => nodes.getForRender(ro))) : later.call(nodes, ro); };
  try {
    let done; contexts.get = () => into.context;   // compileAsync looks its context up before its first await
    try { done = pointedAt(into, start); } finally { contexts.get = get; }
    await done;
  } finally { nodes.getForRenderAsync = later; }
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

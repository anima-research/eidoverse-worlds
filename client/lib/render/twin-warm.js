// twin-warm — a change every lit material's program depends on (another environment node, one more light) made ready before it is
// made. three builds those programs at the next draw, all in one frame: a furnished room froze for 4.4 s on an RTX 4080. So each
// is compiled first against a twin of the scene that has the change already, one a frame. three finds programs by what is in
// a scene, not by which scene it is, so when the change is made they are there. A caller makes its change whether or not this
// worked: without it the change is only slower.
import { THREE, scene, camera, renderer } from '../core.js';
import { warm, P_AMBIENT } from './warmqueue.js';

/** What the live scene is drawn into (three's render context): part of a program's name, and another one while a post effect draws.
 *  Seen from the next frames that draw the scene; null when none does. */
function drawnInto() {
  return new Promise((done) => {
    const objects = renderer._objects, get = objects.get, tally = new Map(), t0 = performance.now(); let frame = 0;
    objects.get = function (...a) { if (a[2] === scene && a[3] === camera && !a[7] && !renderer._compilationPromises) tally.set(a[5], (tally.get(a[5]) ?? 0) + 1); return get.apply(objects, a); };
    const look = () => { if (++frame < 3 && performance.now() - t0 < 1000) { requestAnimationFrame(look); return; } objects.get = get; done([...tally].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null); };
    requestAnimationFrame(look);
  });
}
/** Compile what is in the scene as it would draw with `environmentNode` in place of its own, or `light` added and `without` gone
 *  (each one object or several). `live()`: still wanted? */
export async function warmTwin({ environmentNode = scene.environmentNode, light = null, without = null }, live) {
  const gone = new Set([].concat(without ?? [])), come = [].concat(light ?? []);
  const twin = new THREE.Scene(); twin.userData.worldTwin = true;   // lit as the world is (clusterlights.js)
  for (const k of ['environment', 'fog', 'fogNode', 'background', 'backgroundNode', 'environmentIntensity']) twin[k] = scene[k];
  twin.environmentNode = environmentNode; twin.traverseVisible = (f) => { scene.traverseVisible((o) => { if (!gone.has(o)) f(o); }); for (const l of come) f(l); };
  const into = await drawnInto(), kinds = new Map();
  scene.traverseVisible((o) => { if (!o.isMesh || !o.material) return; const m = [].concat(o.material), k = m.map((x) => x.uuid).join() + Object.keys(o.geometry.attributes) + !!o.receiveShadow + !!o.isInstancedMesh + (o.skeleton?.uuid ?? ''); if (m.some((x) => x.lights !== false) && !kinds.has(k)) kinds.set(k, o); });
  for (const o of kinds.values()) await warm('light change', async () => {
    if (!live() || !o.parent) return; const culled = o.frustumCulled, kids = o.children; let done;
    o.frustumCulled = false; o.children = [];   // this mesh alone: what hangs from it has a turn of its own
    const contexts = renderer._renderContexts, get = contexts.get; if (into) contexts.get = () => into;   // compileAsync looks its context up before its first await
    try { done = renderer.compileAsync(o, camera, twin); } finally { contexts.get = get; o.frustumCulled = culled; o.children = kids; }
    await done;
  }, { p: P_AMBIENT });
  return kinds.size;
}

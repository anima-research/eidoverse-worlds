// warm-release — a warm the queue is running stops for what was let go while it ran (#378 review 2, 3): a model object
// the realizer discards (render/discard.js) must get no new RenderObjects from a warm that was already under way, or
// what the discard freed is made again and never freed.
//   WR1 warmDepth: a caster released while its multi-mesh warm is between meshes compiles none of the rest (lightrig's
//       getMeshes answers [] once released)
//   WR2 (control) a caster that stays registered warms every mesh
//   WR3 foliage: once the clone that carried a material's live core is discarded, switching to fast foliage compiles
//       nothing against that core (its warm needs a live one; the next registered clone brings one)
//   WR4 ...and a foliage warm already queued when the core is discarded compiles nothing either
//   WR5 (control) with a live core, fast foliage warms it
//   WR6 two clones of one material: whichever is discarded before the warm runs, the other's core is warmed
//   WR7 warmLit stops for a body let go mid-warm, as warmDepth does
//   WR8 a shadow shader is written for the shadow map, though three writes it after the warm has put the renderer's target back
//   WR9 a shadow program that is there is not made again, one that would differ is, and one three has let go of is
// Real warm-queue.js and foliage.js over the core stub; renderer.compileAsync records what it was handed.
//   bun test/client/warm-release-test.mjs
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from '../gate/suite.ts';
GlobalRegistrator.register();
const here = (p) => `${import.meta.dir}/${p}`;
plugin({ name: 'core-stub', setup(build) {
  stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+(render\/)?load-work\.js$/, () => ({ path: here('../stubs/load-work-stub.mjs') }));
} });
const { renderer, THREE } = await import('../stubs/core-stub.mjs');
// where shader-prewarm.js compileInto steps in, to have a program made for what it will be drawn into
Object.assign(renderer, { _renderContexts: { get: () => ({}) }, _objects: { get() {} }, _pipelines: { getForRender() {} }, _nodes: { getForRender() {}, async getForRenderAsync(r) { return this.getForRender(r); } } });
const compiled = []; let onCompile = null;
renderer.compileAsync = async (o) => { compiled.push(o); onCompile?.(o); };
const wq = await import('../../client/lib/render/warm-queue.js');
await import('../../client/lib/render/shader-prewarm.js');   // it hands warm-queue its compileInto
const fol = await import('../../client/lib/vegetation/foliage.js');
const { settings } = await import('../../client/lib/settings.js');
const setBlend = (v) => settings.set('foliage.blend', v);
const { discardObject } = await import('../../client/lib/render/discard.js');
const { check, done } = suite('warm-release');
// a barrier, not a clock: a no-op warm at the same priority runs after every warm already queued (warm's stable insert)
const queued = () => wq.warm('barrier', async () => {}, { p: wq.P_AMBIENT });
const mesh = (name) => { const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); m.name = name; return m; };

// WR1 / WR2: warmDepth over three meshes, released after the first compile
{
  // released during the first mesh's compile (the loop yields there: a retire, swap or demote lands in such a gap)
  const ms = ['a', 'b', 'c'].map(mesh); let released = false;
  compiled.length = 0; onCompile = (o) => { if (o.name === 'a') released = true; };
  await wq.warmDepth('released', () => (released ? [] : ms)); onCompile = null;
  check('WR1 a caster released mid-warm: none of its other meshes is compiled after the release', compiled.map((o) => o.name).join() === 'a', compiled.map((o) => o.name));
  const keep = ['d', 'e', 'f'].map(mesh); compiled.length = 0;
  await wq.warmDepth('kept', () => keep);
  check('WR2 (control) a caster still registered: every mesh is warmed', compiled.map((o) => o.name).join() === 'd,e,f', compiled.map((o) => o.name));
}

// a foliage clone: a leaf mesh whose material is a transparent, mapped NodeMaterial (foliage.js qualifiesAsFoliage)
const leafMat = new THREE.NodeMaterial({ transparent: true, opacity: 1 }); leafMat.map = new THREE.Texture();
const clone = () => { const g = new THREE.Group(); g.add(new THREE.Mesh(new THREE.BoxGeometry(), leafMat)); fol.registerFoliage(g); return g; };
const coreOf = (g) => { let c = null; g.traverse((o) => { if (o.userData?.foliageCore) c = o; }); return c; };

// WR3: the only clone is discarded in soft mode, then fast is chosen
{
  setBlend('soft');
  const g = clone(), core = coreOf(g);
  discardObject(g); compiled.length = 0;
  setBlend('fast'); await queued();
  check('WR3 fast foliage after the last clone is discarded: nothing is compiled against the discarded core', !!core && !compiled.includes(core), { core: !!core, compiled: compiled.map((o) => o.name) });
}

// WR4: a warm queued, the core discarded before it runs (a second material, so this state is fresh)
{
  setBlend('soft');
  const mat2 = new THREE.NodeMaterial({ transparent: true, opacity: 1 }); mat2.map = new THREE.Texture();
  const g = new THREE.Group(); g.add(new THREE.Mesh(new THREE.BoxGeometry(), mat2));
  compiled.length = 0;
  setBlend('fast');          // fast already: registering queues the core's warm at once
  fol.registerFoliage(g); const core = coreOf(g);
  discardObject(g);                    // before the queue runs it
  await queued();
  check('WR4 a foliage warm queued before its core is discarded compiles nothing against it', !!core && !compiled.includes(core), { core: !!core, compiled: compiled.map((o) => o.name) });
  // WR5: a live core warms (the control: the bench can see a foliage compile)
  const mat3 = new THREE.NodeMaterial({ transparent: true, opacity: 1 }); mat3.map = new THREE.Texture();
  const live = new THREE.Group(); live.add(new THREE.Mesh(new THREE.BoxGeometry(), mat3)); compiled.length = 0;
  fol.registerFoliage(live); const lc = coreOf(live);
  await queued();
  check('WR5 (control) a live core in fast foliage is warmed', !!lc && compiled.includes(lc), { compiled: compiled.map((o) => o.name) });
}
// WR6: two clones of one material, the warm queued for the first: whichever is discarded, the other's core is warmed
// (#378 cold read: a warm that dropped out with the core it was queued for left the material cold for good)
for (const drop of ['first', 'second']) {
  setBlend('fast');
  const mat = new THREE.NodeMaterial({ transparent: true, opacity: 1 }); mat.map = new THREE.Texture();
  const mk = () => { const g = new THREE.Group(); g.add(new THREE.Mesh(new THREE.BoxGeometry(), mat)); fol.registerFoliage(g); return g; };
  compiled.length = 0;
  const a = mk(), b = mk(), gone = drop === 'first' ? a : b, kept = drop === 'first' ? b : a;
  discardObject(gone); await queued();
  check(`WR6 two clones of one material, the ${drop} discarded before the warm runs: the other's core is warmed, the discarded one's never`, compiled.includes(coreOf(kept)) && !compiled.includes(coreOf(gone)), compiled.map((o) => o.name));
}
// WR7: warmLit (a body's lit pipelines) stops for a body let go mid-warm, as warmDepth does
{ const ms = ['p', 'q', 'r'].map(mesh); let gone = false;
  compiled.length = 0; onCompile = (o) => { if (o.name === 'p') gone = true; };
  await wq.warmLit('lit', () => (gone ? [] : ms)); onCompile = null;
  check('WR7 a body let go during its lit warm: none of its other meshes is compiled after', compiled.map((o) => o.name).join() === 'p', compiled.map((o) => o.name)); }
// WR8: three writes a shader, and makes its pipeline, tasks after compileAsync was called
{ const { scene } = await import('../stubs/core-stub.mjs'), m = mesh('late'), into = [], was = { ...renderer }; let target = null;
  Object.assign(renderer, { getRenderTarget: () => target, setRenderTarget: (t) => { target = t; }, compileAsync: async (object, _cam, sc) => {
    const r = { context: renderer._renderContexts.get(target, null), object, scene: sc, material: sc.overrideMaterial };
    await new Promise((f) => setTimeout(f)); await renderer._nodes.getForRenderAsync(r); renderer._pipelines.getForRender(r, []); } });
  renderer._nodes.getForRender = renderer._pipelines.getForRender = () => { into.push(!!target?.isRenderTarget); return {}; };
  await wq.warmDepth('late', () => [m]); Object.assign(renderer, was);
  check('WR8 a shadow shader is written for the shadow map, and the renderer is left as it was', into.join() === 'true,true' && target === null && !scene.overrideMaterial, { into, target }); }
// WR9: 65 ms a thing: a world of 1,750 took two minutes to have its shadows
{ const was = { ...renderer }, caches = new Map(); let n = 0;
  Object.assign(renderer, { _pipelines: { caches, getForRender: () => { const p = { cacheKey: `p${++n}` }; caches.set(p.cacheKey, p); return p; } }, compileAsync: async (object, _c, sc) => {
    compiled.push(object.name); renderer._pipelines.getForRender({ context: renderer._renderContexts.get(null), object, scene: sc, material: sc.overrideMaterial }, []); } });
  const into = {}; renderer._renderContexts = { get: () => into };
  const mat = new THREE.MeshStandardMaterial(), like = (name, change = () => {}) => { const m = new THREE.Mesh(new THREE.BoxGeometry(), mat); m.name = name; change(m); m.updateMatrixWorld(true); return m; };
  const own = (set) => (m) => { m.material = new THREE.MeshStandardMaterial(set); }, made = async (m) => { compiled.length = 0; await wq.warmDepth(m.name, () => [m]); return compiled.length; };
  const got = {}; for (const [name, change] of Object.entries({ first: undefined, again: undefined, 'another size': (m) => { m.scale.setScalar(2); }, 'another colour': own({ color: 0xff0000 }), mirrored: (m) => { m.scale.x = -1; }, 'two-sided': own({ side: THREE.DoubleSide }),
    'cut out': own({ alphaTest: 0.5 }), 'see-through': own({ transparent: true }), 'no uv': (m) => { m.geometry.deleteAttribute('uv'); }, 'no index': (m) => { m.geometry = m.geometry.toNonIndexed(); }, morphs: (m) => { m.geometry.morphAttributes.position = [m.geometry.attributes.position.clone()]; } })) got[name] = await made(like(name, change));
  caches.clear(); got['let go of'] = await made(like('let go of')); Object.assign(renderer, was);
  const free = Object.keys(got).filter((k) => got[k] === 0);
  check('WR9 a thing whose shadow program is there makes none; one that is mirrored, cut out, laid out otherwise makes its own; and so does the next one once three let the first go', free.join() === 'again,another size,another colour' && Object.values(got).every((k) => k < 2), got); }
done();

import { suite } from '../gate/suite.ts';
import { readFileSync } from 'node:fs';
import { SHADER_KB, effectiveShaderKB } from '../../shared/shaderbudget.js';
import * as SG from '../../client/lib/render/syncgate.js';
const { installSyncGate, markInflight, clearInflight, noteContextLost, readSafeBoot, clearSafeBoot, pruneMarks, INFLIGHT_KEY, SAFE_KEY, STALE_MS } = SG;
import { CAPACITY, CAPACITY_CEILING } from '../../shared/protocol/authority/capacity.js';
import { COMPONENTS } from '../../shared/protocol/componentspec.js';

const S = suite('shaderbudget');
const ok = (n, c, d) => S.check(n, c, d);

class Store { constructor() { this.m = new Map(); } getItem(k) { return this.m.has(k) ? this.m.get(k) : null; } setItem(k, v) { this.m.set(k, String(v)); } removeItem(k) { this.m.delete(k); } }

const E = (o) => { const e = effectiveShaderKB(o); return `${e.kb}/${e.source}`; };
ok('R1 absent everywhere: the engine default, 256 KB', SHADER_KB === 256 && E({}) === '256/default');
ok('R2 the world\'s number, raised or lowered', E({ world: 400 }) === '400/world' && E({ world: 50 }) === '50/world');
ok('R3 a safe boot ignores a RAISED world number only', E({ world: 400, safe: true }) === '256/safe' && E({ world: 50, safe: true }) === '50/world' && E({ safe: true }) === '256/default');
ok('R4 ?shaderkb= wins over the world and over a safe boot', E({ param: '50', world: 400 }) === '50/param' && E({ param: '9000', world: 400, safe: true }) === '9000/param');
ok('R5 junk is absent: 0, negatives, fractions, words', E({ world: 0 }) === '256/default' && E({ world: -1 }) === '256/default' && E({ world: 1.5 }) === '256/default' && E({ param: 'x', world: 'y' }) === '256/default' && E({ param: '' }) === '256/default');
ok('R6 capacity carries it: the server default is the engine\'s, with no ceiling; the registry\'s floor is 1',
  CAPACITY.shaderKB === SHADER_KB && !('shaderKB' in CAPACITY_CEILING) && COMPONENTS.capacity.fields.shaderKB === 'int' && COMPONENTS.capacity.ranges.shaderKB?.min === 1,
  { def: CAPACITY.shaderKB, ceil: CAPACITY_CEILING, range: COMPONENTS.capacity.ranges.shaderKB });

function rig({ budgetParam = null, store = new Store(), parallel = true } = {}) {
  const calls = { compile: [], link: 0 }, caches = new Map(), lines = [];
  const pending = [];
  const be = {
    parallel: parallel ? { COMPLETION_STATUS_KHR: 0x91B1 } : null,
    createProgram(p) { calls.compile.push(p.code.length); },                       // three: shaderSource + compileShader
    createRenderPipeline(ro, promises) { calls.link++;                               // three: linkProgram
      if (promises !== null && this.parallel) { let res; promises.push(new Promise((r) => { res = r; })); pending.push(() => res()); } },
  };
  const renderer = { backend: be, getRenderTarget: () => null, _pipelines: { caches } };
  const g = installSyncGate(renderer, { tee: (l) => lines.push(l), budgetParam, store });
  let n = 0;
  const stage = (stageName, chars) => ({ stage: stageName, code: 'x'.repeat(chars), id: ++n });
  const build = (ro, promises = null) => { for (const st of [ro.pipeline.vertexProgram, ro.pipeline.fragmentProgram]) if (!st.made) { st.made = true; be.createProgram(st); }
    caches.set(ro.pipeline.cacheKey, ro.pipeline); return be.createRenderPipeline(ro, promises); };
  const object = (material, vsKB, fsKB) => { const o = { type: 'Mesh', name: 'thing', material, parent: null, userData: {} };
    return { object: o, material, pipeline: { cacheKey: `k${material.name}`, vertexProgram: stage('vertex', vsKB * 1000), fragmentProgram: stage('fragment', fsKB * 1000) } }; };
  const sharer = (ro) => ({ object: { type: 'Mesh', name: 'sharer', material: ro.material, userData: {} }, material: ro.material,
    pipeline: { cacheKey: ro.pipeline.cacheKey, vertexProgram: ro.pipeline.vertexProgram, fragmentProgram: ro.pipeline.fragmentProgram } });
  return { g, be, calls, caches, lines, build, object, sharer, store, pending };
}

{
  const r = rig({ budgetParam: '50' });
  const seen = { responder: [], fallback: [], listener: [] };
  r.g.responders.push((rec) => { seen.responder.push(rec.material.name); return rec.material.name === 'mine'; });
  r.g.fallback = (rec) => seen.fallback.push(rec.object.name);
  r.g.listeners.push((rec) => seen.listener.push(rec.material.name));
  const lit = { name: 'lit', type: 'MeshStandardNodeMaterial' }, small = { name: 'small', type: 'MeshBasicNodeMaterial' }, mine = { name: 'mine', type: 'MeshStandardNodeMaterial' };
  const a = r.object(lit, 5, 180);
  r.build(a);
  ok('G1 a fragment stage over the budget never reaches createProgram (no shaderSource, no compileShader); the vertex stage under it does',
    r.calls.compile.length === 1 && r.calls.compile[0] === 5000, r.calls.compile);
  ok('G2 …and its pipeline never reaches createRenderPipeline (no linkProgram)', r.calls.link === 0, r.calls);
  ok('G3 the refusal is recorded under the material, with the sizes and the budget, and said once in the clientlog',
    r.g.isRefused(lit) && r.g.refusedOf(lit).fs === 180000 && r.g.refusedOf(lit).budgetKB === 50 && r.g.refusals.length === 1 && r.lines.filter((l) => /REFUSED over the shader budget/.test(l)).length === 1,
    { rec: r.g.refusedOf(lit), lines: r.lines });
  ok('G4 the responders run first; none took it, so the plain fallback did; the listener heard it once',
    JSON.stringify(seen) === JSON.stringify({ responder: ['lit'], fallback: ['thing'], listener: ['lit'] }), seen);
  ok('G5 the refused pipeline is dropped from three\'s cache, so a sharer is not a silent cache hit', !r.caches.has(a.pipeline.cacheKey));
  r.build(r.sharer(a));
  ok('G6 a sharer meets the gate itself: the fallback runs for it too, the listener and the log do not repeat, still no link',
    JSON.stringify(seen.fallback) === '["thing","sharer"]' && seen.listener.length === 1 && r.calls.link === 0 && r.lines.filter((l) => /REFUSED/.test(l)).length === 1, seen);
  r.build(r.object(mine, 5, 120));
  ok('G7 a responder that answers (a draft shader, the sky) keeps the plain fallback off', seen.responder.at(-1) === 'mine' && seen.fallback.length === 2 && r.g.isRefused(mine), seen);
  r.build(r.object(small, 5, 40));
  ok('G8 a program under the budget is built as before (created and linked), not refused', r.calls.link === 1 && !r.g.isRefused(small), r.calls);
  const vsBig = { name: 'vs', type: 'X' };
  r.build(r.object(vsBig, 60, 10));
  ok('G9 the rule is per stage: a giant VERTEX stage is refused as well', r.g.isRefused(vsBig) && r.calls.link === 1);
}
{
  const r = rig();
  const m1 = { name: 'm1', type: 'T' }, m2 = { name: 'm2', type: 'T' }, m3 = { name: 'm3', type: 'T' };
  r.build(r.object(m1, 5, 300));
  ok('W1 at the default (256 KB) a 300 KB fragment is refused', r.g.budgetKB === 256 && r.g.budgetSource === 'default' && r.g.isRefused(m1));
  r.g.setWorldKB(400);
  const b = r.object(m2, 5, 300); r.build(b);
  ok('W2 the world raises it to 400: a NEW 300 KB program builds', r.g.budgetKB === 400 && r.g.budgetSource === 'world' && !r.g.isRefused(m2) && r.calls.link === 1, { kb: r.g.budgetKB, link: r.calls.link });
  r.g.setWorldKB(50);
  r.build(r.object(m3, 5, 60));
  ok('W3 the world lowers it to 50: a new 60 KB program is refused', r.g.budgetKB === 50 && r.g.isRefused(m3));
  r.g.setWorldKB(null);
  ok('W4 the world\'s field removed: back to the default', r.g.budgetKB === 256 && r.g.budgetSource === 'default');
}
{ // W5: a stage refused at the old limit stays refused after a raise (no attach of a shader that was never made)
  const r = rig();
  const m = { name: 'm', type: 'T' }, ro = r.object(m, 5, 300);
  r.build(ro);
  r.g.setWorldKB(1000);
  const ro2 = { object: { type: 'Mesh', name: 'later', userData: {} }, material: { name: 'other', type: 'T' }, pipeline: { cacheKey: 'k2', vertexProgram: ro.pipeline.vertexProgram, fragmentProgram: ro.pipeline.fragmentProgram } };
  r.build(ro2);
  ok('W5 a stage refused before a raise stays refused (three cached it with no GL shader): its next pipeline is refused, not linked', r.calls.link === 0 && r.g.isRefused(ro2.material), r.calls);
  ok('W6 …and is told under the budget it was refused at (256), not the new 1000 (a report against 1000 would not be a refusal)', r.g.refusedOf(ro2.material)?.budgetKB === 256, r.g.refusedOf(ro2.material));
}
{
  const store = new Store();
  const r = rig({ store });
  r.g.setWorldKB(1000);
  const big = { name: 'big', type: 'T' };
  const promises = [];
  r.build(r.object(big, 5, 300), promises);
  const marked = Object.keys(JSON.parse(store.getItem(INFLIGHT_KEY) ?? '{}')).length;
  ok('M1 an over-DEFAULT program a raised budget lets through is marked before it is submitted', marked === 1 && r.calls.link === 1, store.getItem(INFLIGHT_KEY));
  ok('M2 a context loss while it links: the next boot is a safe one', noteContextLost(store) === true && store.getItem(SAFE_KEY) === '1');
  r.pending.forEach((f) => f()); await Promise.all(promises); await Promise.resolve();
  ok('M3 its link landing takes the mark down', store.getItem(INFLIGHT_KEY) === null, store.getItem(INFLIGHT_KEY));
  const r2 = rig({ store }); r2.g.setWorldKB(1000);
  ok('M4 that boot uses the default, not the world\'s 1000, and says why', r2.g.safeBoot === true && r2.g.budgetKB === 256 && r2.g.budgetSource === 'safe' && r2.lines.some((l) => /last graphics reset hit while a shader over 256 KB compiled/.test(l)), { kb: r2.g.budgetKB, src: r2.g.budgetSource, lines: r2.lines });
  const r2b = rig({ store });
  ok('M4b a recovery page that dies before it learns the world\'s number leaves the next boot safe too', r2b.g.safeBoot === true);
  r2b.g.setWorldKB(1000); r2b.g.consumeSafe();
  const r3 = rig({ store }); r3.g.setWorldKB(1000);
  ok('M5 …once it has: the boot after it uses the world\'s number again', r3.g.safeBoot === false && r3.g.budgetKB === 1000 && r3.g.budgetSource === 'world');
  const small = { name: 'small', type: 'T' };
  r3.build(r3.object(small, 5, 200));
  ok('M6 a program under the default is never marked; a loss without a mark changes nothing', store.getItem(INFLIGHT_KEY) === null && noteContextLost(store) === false && store.getItem(SAFE_KEY) === null);
  const r4 = rig({ store }); r4.g.setWorldKB(1000);
  ok('M7 so the next boot keeps the world\'s raise', r4.g.budgetKB === 1000 && r4.g.budgetSource === 'world');
  const r5 = rig({ store, parallel: false }); r5.g.setWorldKB(1000);
  r5.build(r5.object({ name: 'b', type: 'T' }, 5, 300));
  ok('M8 a blocking build of an over-default program leaves no mark behind', store.getItem(INFLIGHT_KEY) === null && r5.calls.link === 1);
  const r6 = rig({ store, parallel: false }); r6.g.setWorldKB(1000); r6.be.gl = { isContextLost: () => true };
  r6.build(r6.object({ name: 'c', type: 'T' }, 5, 300));
  ok('M8b a blocking link cut short by a lost context keeps its mark, so the loss is blamed on it', r6.g.noteContextLost() === true && readSafeBoot(store) === true);
  clearSafeBoot(store); store.removeItem(INFLIGHT_KEY);
  // three's compileAsync with no KHR_parallel_shader_compile links in place and adds no promise
  const r7 = rig({ store, parallel: false }); r7.g.setWorldKB(1000); r7.be.gl = { isContextLost: () => true };
  r7.build(r7.object({ name: 'd', type: 'T' }, 5, 300), []);
  ok('M8c a compileAsync link cut short by a lost context keeps its mark too', r7.g.noteContextLost() === true);
  clearSafeBoot(store); store.removeItem(INFLIGHT_KEY);
  // on a lost context COMPLETION_STATUS_KHR reads true, so three's polled link resolves
  const r8 = rig({ store }); r8.g.setWorldKB(1000); r8.be.gl = { isContextLost: () => true };
  const pr8 = []; r8.build(r8.object({ name: 'e', type: 'T' }, 5, 300), pr8);
  r8.pending.forEach((f) => f()); await Promise.all(pr8); await Promise.resolve(); await Promise.resolve();
  ok('M8d a polled link that "completes" on a lost context keeps its mark too', r8.g.noteContextLost() === true);
  clearSafeBoot(store); store.removeItem(INFLIGHT_KEY);
  const r8b = rig({ store }); r8b.g.setWorldKB(1000); r8b.be.gl = { isContextLost: () => true };
  r8b.build(r8b.object({ name: 'e2', type: 'T' }, 5, 300));
  r8b.pending.forEach((f) => f()); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  ok('M8e a render-path deferred link that "completes" on a lost context keeps its mark too', r8b.calls.link === 1 && r8b.g.noteContextLost() === true);
  clearSafeBoot(store); store.removeItem(INFLIGHT_KEY);
  markInflight(store, 'x:1'); noteContextLost(store, 'x');
  const r9 = rig({ store }); r9.g.consumeSafe();
  markInflight(store, 'x:2'); r9.g.noteContextLost();
  r9.g.consumeSafe();
  ok('M4c a safe boot clears the flag once: a reconnect after its own marked loss doesn\'t clear the new one', readSafeBoot(store) === true);
  clearSafeBoot(store); store.removeItem(INFLIGHT_KEY);
  markInflight(store, 'y:1'); noteContextLost(store, 'y');
  const r10 = rig({ store }); markInflight(store, 'y:2'); r10.g.noteContextLost(); r10.g.consumeSafe();
  ok('M4d a flag this page set again by its own marked loss survives its first hydrate', readSafeBoot(store) === true);
  clearSafeBoot(store); store.removeItem(INFLIGHT_KEY);
  const t = Date.now();
  markInflight(store, 'other:1', t - 4 * 60000);
  pruneMarks(store, 'mine', t);
  ok('M9 another page\'s mark counts from when this boot found it, not from when its compile began: a loss 95 s in is blamed on it',
    noteContextLost(store, 'mine', t + 95000) === true && readSafeBoot(store));
  clearSafeBoot(store);
  ok('M9b …past STALE_MS after it was found it doesn\'t, and a boot then prunes it', noteContextLost(store, 'mine', t + STALE_MS) === false && pruneMarks(store, 'mine', t + STALE_MS) === 1 && store.getItem(INFLIGHT_KEY) === null);
  markInflight(store, 'other:2', t - 60000);
  ok('M9c a mark no boot has found yet (another live page\'s) counts', noteContextLost(store, 'mine', t) === true);
  clearSafeBoot(store); store.removeItem(INFLIGHT_KEY);
  markInflight(store, 'other:3', t); pruneMarks(store, 'mine', t);
  ok('M9e a mark found "in the future" (the clock stepped back) doesn\'t count, and a boot prunes it', noteContextLost(store, 'mine', t - 3600000) === false && pruneMarks(store, 'mine', t - 3600000) === 1);
  clearSafeBoot(store); store.removeItem(INFLIGHT_KEY);
  markInflight(store, 'mine:1', t - 10 * STALE_MS); pruneMarks(store, 'mine', t + 10 * STALE_MS);
  ok('M9d this page\'s own mark counts however long its link has run (a cold link takes minutes), and no boot prunes it', noteContextLost(store, 'mine', t + 10 * STALE_MS) === true && store.getItem(INFLIGHT_KEY) !== null);
  clearSafeBoot(store); clearInflight(store, 'mine:1');
  ok('M10 storage that throws costs only the hint, never the page', (() => { const bad = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
    markInflight(bad, 'a'); clearInflight(bad, 'a'); pruneMarks(bad); return noteContextLost(bad) === false && readSafeBoot(bad) === false; })());
  const full = new Store(); markInflight(full, 'p:1'); full.setItem = () => {};
  ok('M10b a safe flag that couldn\'t be written is not reported as written', noteContextLost(full, 'p') === false);
  ok('M10c a page whose sessionStorage access throws still gets the gate', (() => { const d = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
    try { const g = installSyncGate({ backend: { createProgram() {}, createRenderPipeline() {} }, getRenderTarget: () => null }, {}); return !!g && g.budgetKB === 256; }
    catch { return false; } finally { if (d) Object.defineProperty(globalThis, 'sessionStorage', d); else delete globalThis.sessionStorage; } })());
}
{
  const have = typeof SG.makeStandIns === 'function' && typeof SG.entityOf === 'function';
  ok('T0 the stand-in rules are importable without a renderer (makeStandIns, entityOf)', have);
  if (have) {
    const refused = new Set(); let made = 0;
    const mat = (name) => ({ name, userData: {} });
    const T = SG.makeStandIns({ makePlain: (src) => { made++; return { name: `plain:${src.name}`, userData: {} }; }, isRefused: (m) => refused.has(m) });
    const a = mat('a'), b = mat('b'); refused.add(a);
    const pa = T.drawable(a);
    ok('T1 a refused material is drawn as its stand-in, made once; an unrefused one as itself; a stand-in as itself',
      pa !== a && pa.userData.shaderFallback && T.drawable(a) === pa && made === 1 && T.drawable(b) === b && T.drawable(pa) === pa, { made });
    const clone = { ...pa, userData: { ...pa.userData } };
    ok('T2 ownOf: a stand-in reads as its original; a clone of a stand-in, or any other material, as itself', T.ownOf(pa) === a && T.ownOf(clone) === clone && T.ownOf(b) === b);
    const arr = [a, b], d1 = T.drawable(arr), d2 = T.drawable(arr);
    refused.add(b); const d3 = T.drawable(arr);
    const fine = [mat('c')];
    ok('T3 an array with a refused member: the same array each time while its slots are unchanged, a new one when they change; an unrefused array as itself',
      d1 !== arr && d1[0] === pa && d1[1] === b && d1 === d2 && d3 !== d1 && d3[1] === T.drawable(b) && T.drawable(fine) === fine);
    const thing = { userData: { entityId: 'crate' }, parent: null }, part = { userData: {}, parent: { userData: {}, parent: thing } };
    const copy = { userData: { instancesOf: 'tree' }, parent: { userData: {}, parent: null } };
    ok('T4 entityOf: the nearest entityId up the parents; an antra/instances copy\'s instancesOf; null when neither', SG.entityOf(part) === 'crate' && SG.entityOf(copy) === 'tree' && SG.entityOf({ userData: {}, parent: null }) === null);
  }
}
{
  const GN = await import('../../client/lib/ui/graphics-notice.js').catch(() => null);
  ok('N0 the graphics notice is decided by a pure function (graphicsNotice)', typeof GN?.graphicsNotice === 'function');
  if (GN) {
    const budget = { kb: 500, source: 'world', defaultKB: 256, worldKB: 500, refused: 1, sky: 1, plainKB: 500, skyKB: 500 };
    const skyMsg = 'Clouds are off on this visit.';
    const notice = (off) => GN.graphicsNotice({ budget, skyMsg, dismissed: new Set(off), owner: false });
    const both = notice([]), noLimit = notice(['shader-limit']), noSky = notice(['sky']), none = notice(['sky', 'shader-limit']);
    ok('N1 a raised world with a refused sky: one chip with both, and its "don\'t show again" covers both topics',
      both && both.body.includes(skyMsg) && /raised its shader limit to 500 KB/.test(both.body) && JSON.stringify(both.dismissAs) === '["sky","shader-limit"]', both);
    ok('N2 the shader-limit news dismissed: the sky\'s line still shows', noLimit && noLimit.body.includes(skyMsg) && !/raised/.test(noLimit.body) && noLimit.label === 'sky simplified', noLimit);
    ok('N3 the sky\'s news dismissed: the shader-limit line still shows', noSky && !noSky.body.includes(skyMsg) && /raised/.test(noSky.body) && noSky.label === 'shader limit raised', noSky);
    ok('N4 both dismissed: no chip', none === null, none);
    const page = GN.graphicsNotice({ budget: { ...budget, source: 'param', kb: 50, plainKB: 50, worldKB: null, sky: 0 }, skyMsg: null, dismissed: new Set(), owner: true });
    ok('N5 under ?shaderkb the refused-shader line names this page\'s limit, and the owner is not told to raise the world\'s',
      /too big for this page's WebGL limit of 50 KB per shader/.test(page?.body ?? '') && /This page sets its own shader limit with \?shaderkb/.test(page.body) && !/World Settings/.test(page.body), page);
  }
}
// The render-path decision table (ported from syncgate-probe's real-client runs, 12-06; the probe keeps the rows only a
// real three can show: the deferred object is skipped, then drawn once linked, and a cold one-shot target reads back
// drawn). A render-path build is one createRenderPipeline(ro, null): it is DEFERRED (handed three's polling branch, a
// promises list) only with the gate on, KHR_parallel_shader_compile present, and the world's own pass bound; a render into
// someone's target (a bake, an env) links in place, unless its program is giant.
// Mutations (each must go red): drop `gate &&` from `deferring` (D4); drop `!!be.parallel &&` (D2); drop the
// isWorldPass(getRenderTarget()) term (D3); drop isPostProcessingRenderTarget from isWorldPass (D3).
{
  const table = ({ gate = true, parallel = true, target = null, fsChars = 1000, budgetParam = null } = {}) => {
    const seen = [];
    const be = { parallel: parallel ? { COMPLETION_STATUS_KHR: 0x91B1 } : null, createProgram() {},
      createRenderPipeline(ro, promises) { seen.push(promises === null ? 'in place' : 'polled'); if (promises && this.parallel) promises.push(Promise.resolve()); } };
    const renderer = { backend: be, getRenderTarget: () => target, _pipelines: { caches: new Map() } };
    const g = installSyncGate(renderer, { gate, budgetParam, store: new Store() });
    const ro = { object: { type: 'Mesh', name: 'cold', userData: {} }, material: { name: 'cold', type: 'MeshStandardNodeMaterial' },
      pipeline: { cacheKey: 'cold', vertexProgram: { code: 'v'.repeat(1000) }, fragmentProgram: { code: 'f'.repeat(fsChars) } } };
    be.createRenderPipeline(ro, null);
    return { how: seen.join(), renderPath: g.renderPath, deferred: g.deferred, intoTarget: g.intoTarget };
  };
  const world = table(), inert = table({ parallel: false }), bake = table({ target: { width: 8, height: 8 } }), off = table({ gate: false });
  const xrEye = table({ target: { isXRRenderTarget: true } }), post = table({ target: { width: 8, height: 8, isPostProcessingRenderTarget: true } }), giant = table({ target: { width: 8, height: 8 }, fsChars: 400001, budgetParam: '9000' });   // under a raised budget, or it is refused
  ok('D2 without the extension nothing is deferred: the build links in place', inert.how === 'in place' && inert.deferred === 0 && inert.renderPath === 1, inert);
  ok('D3 with it, the world pass is deferred to the poll (the XR eye target and the post-processing target too), and a one-shot render into a target links in place',
    world.how === 'polled' && world.deferred === 1 && world.renderPath === 1 && xrEye.how === 'polled' && post.how === 'polled' && post.intoTarget === 0 && bake.how === 'in place' && bake.deferred === 0 && bake.intoTarget === 1 && bake.renderPath === 1, { world, xrEye, post, bake });
  ok('D4 ?syncgate=0 (gate off) defers nothing, even with the extension', off.how === 'in place' && off.deferred === 0 && off.renderPath === 1, off);
  ok('D5 a giant program into a target is the exception: deferred (its owner redraws once it links)', giant.how === 'polled' && giant.deferred === 1, giant);
  // D6: the page's own URL binds the gate (core.js passes syncGateParams(CONFIG.params)). Mutation: syncGateParams ignoring ?syncgate -> red.
  const P = (q) => SG.syncGateParams(new URLSearchParams(q)), fromUrl = table({ gate: P('?world=w&syncgate=0').gate });
  ok('D6 ?syncgate=0 in the address turns the gate off (nothing deferred); no flag, or ?syncgate=1, leaves it on; ?shaderkb is the budget asked',
    fromUrl.how === 'in place' && fromUrl.deferred === 0 && P('?world=w').gate === true && P('?syncgate=1').gate === true && P('?shaderkb=900').budgetParam === '900' && P('').budgetParam === null,
    { fromUrl, none: P('?world=w'), kb: P('?shaderkb=900') });
  // D6b reads core.js's call (importing core.js needs a GPU): the URL flags are spread LAST, so no key after them (a
  // `gate: true`) can override the page's ?syncgate. Mutations: the spread dropped, or `, gate: true` after it -> red.
  { const call = readFileSync(new URL('../../client/lib/core.js', import.meta.url), 'utf8').match(/installSyncGate\(renderer, \{[^}]*\}\)/g) ?? [];
    ok('D6b core.js hands the page\'s URL flags to installSyncGate, last, so nothing overrides them', call.length === 1 && /\.\.\.syncGateParams\(CONFIG\.params\)\s*\}\)$/.test(call[0]), call); }
}
// oneShot: a draw whose frame is used once (capture.js) links canvas builds now (except > 400 KB giant programs),
// returns the draw's value, unwinds on throw, and counts nested scopes (deltas keep each row local).
{
  const r = rig({ budgetParam: '1000' });
  const mat = (name) => ({ name, type: 'MeshStandardNodeMaterial' });
  const step = (fn) => {
    const d0 = r.g.deferred, p0 = r.pending.length, l0 = r.g.oneShotLinked ?? 0;
    const ret = fn();
    return { d: r.g.deferred - d0, p: r.pending.length - p0, l: (r.g.oneShotLinked ?? 0) - l0, ret };
  };
  const o2 = step(() => r.g.oneShot(() => { r.build(r.object(mat('shot'), 5, 70)); return 'drawn'; }));
  ok('O2 inside oneShot a canvas build links now: nothing deferred, the link counted, the draw\'s value returned',
    o2.d === 0 && o2.p === 0 && o2.l === 1 && o2.ret === 'drawn', o2);
  const o3 = step(() => r.g.oneShot(() => r.build(r.object(mat('giant'), 5, 450))));
  ok('O3 a giant program (> 400 KB) still defers inside oneShot: its blocking build can reset the driver',
    o3.d === 1 && o3.p === 1 && o3.l === 0, o3);
  try { r.g.oneShot(() => { throw new Error('draw failed'); }); } catch {}
  const o4 = step(() => r.build(r.object(mat('after'), 5, 70)));
  ok('O4 a draw that throws inside oneShot leaves the scope: the next frame-loop build defers again',
    o4.d === 1 && o4.p === 1 && o4.l === 0, o4);
  let innerAfter;
  r.g.oneShot(() => {
    r.g.oneShot(() => {});
    innerAfter = step(() => r.build(r.object(mat('outer-still'), 5, 70)));
  });
  const o5out = step(() => r.build(r.object(mat('nested-after'), 5, 70)));
  ok('O5 nested oneShot scopes count depth: still linking after inner returns, deferring once outer returns',
    innerAfter.d === 0 && innerAfter.l === 1 && o5out.d === 1 && o5out.l === 0, { innerAfter, o5out });
}
S.done();

// syncgate — no world-pass pipeline is linked blocking on the render path (WebGL backend; a render into a target may: below).
//
// three's WebGL backend builds a pipeline the first time a frame meets a render object it has no program for, and on
// that path (promises === null) the LINK_STATUS read blocks until the driver has linked (measured: up to a minute).
// KHR_parallel_shader_compile lets the link be polled, but three only polls inside compileAsync. The warms
// (assets.js, avatar.js, sky.js, warmqueue.js) keep builds off that path; this is the backstop for what they miss.
//
// With the extension present, a render-path build is handed three's polling branch; three itself skips drawing the
// object until its program links (Pipelines.isReady), so it pops in late instead of stopping the world. Without the
// extension nothing changes. ?syncgate=0 turns the gate off; the census stays.
//
// The census tees every render-path build that took ≥ SLOW_MS, naming object, material and shader sizes.
//
// three r186: a pipeline whose backend createRenderPipeline returns without a GL program is treated as still linking
// (Pipelines.isReady is false), so its draw is skipped and compileAsync resolves without a promise for it. ANGLE on
// D3D11 compiles through FXC, where a giant shader's link takes minutes and a page torn down mid-link stalls the GPU
// process; WebGPU (DXC) is not gated.
import { SHADER_KB, effectiveShaderKB } from '../../../shared/shaderbudget.js';

/** sessionStorage: {token: {t, seen?}}, one per over-default program not yet linked. */
export const INFLIGHT_KEY = 'ew-shader-inflight';
/** sessionStorage: '1' while the next boot is to use the default budget instead of a raised world budget. */
export const SAFE_KEY = 'ew-shader-safe';
/** How long another page's mark counts after a boot first saw it. Chrome's GPU watchdog fires about 100 s into a stalled teardown. */
export const STALE_MS = 180000;

const readMarks = (store) => { try { const m = JSON.parse(store?.getItem(INFLIGHT_KEY) || '{}'); if (!m || typeof m !== 'object' || Array.isArray(m)) return {};
  for (const [k, v] of Object.entries(m)) if (typeof v === 'number') m[k] = { t: v }; else if (!v || typeof v !== 'object') delete m[k];
  return m; } catch { return {}; } };
const writeMarks = (store, m) => { try { if (Object.keys(m).length) store?.setItem(INFLIGHT_KEY, JSON.stringify(m)); else store?.removeItem(INFLIGHT_KEY); } catch {} };
const mine = (k, page) => !!page && k.startsWith(`${page}:`);
/** Put a mark up before an over-default program is submitted. */
export function markInflight(store, token, now = Date.now()) { const m = readMarks(store); m[token] = { t: now }; writeMarks(store, m); }
/** Take a mark down: its program linked or failed to. */
export function clearInflight(store, token) { const m = readMarks(store); if (token in m) { delete m[token]; writeMarks(store, m); } }
/** On a context loss: sets SAFE_KEY if a mark counts (this page's, or another page's unseen or seen less than STALE_MS
 *  ago) and returns whether the flag was written. */
export function noteContextLost(store, page = '', now = Date.now()) {
  const any = Object.entries(readMarks(store)).some(([k, v]) => mine(k, page) || v.seen == null || (now >= v.seen && now - v.seen < STALE_MS));
  if (!any) return false;
  try { store?.setItem(SAFE_KEY, '1'); return store?.getItem(SAFE_KEY) === '1'; } catch { return false; }
}
/** Whether SAFE_KEY is set. It stays set until clearSafeBoot. */
export function readSafeBoot(store) { try { return store?.getItem(SAFE_KEY) === '1'; } catch { return false; } }
export function clearSafeBoot(store) { try { store?.removeItem(SAFE_KEY); } catch {} }
/** Stamps other pages' unseen marks `seen` at `now` and drops those seen STALE_MS ago or later. Returns how many were dropped. */
export function pruneMarks(store, page = '', now = Date.now()) {
  const m = readMarks(store); let n = 0, dirty = false;
  for (const [k, v] of Object.entries(m)) { if (mine(k, page)) continue;
    if (v.seen == null) { v.seen = now; dirty = true; } else if (!(now >= v.seen && now - v.seen < STALE_MS)) { delete m[k]; n++; dirty = true; } }
  if (dirty) writeMarks(store, m);
  return n;
}
/** Stand-ins for refused materials. `makePlain(src)` builds one (called once per source), `isRefused(m)` asks the gate.
 *  drawable(mat): what to put on a mesh for a material or an array of them, the stand-in for a refused one, an array
 *  answered with the same array while its slots are unchanged. Whoever reassigns a material that may have been refused
 *  maps it through drawable: three would otherwise reuse its cached render object, which never draws.
 *  ownOf(mat): the material a stand-in stands in for; any other material as is. */
export function makeStandIns({ makePlain, isRefused }) {
  const plain = new WeakMap(), standsFor = new WeakMap(), arrays = new WeakMap();
  const plainFor = (src) => {
    let f = plain.get(src);
    if (!f) { f = makePlain(src); f.userData.shaderFallback = true; plain.set(src, f); standsFor.set(f, src); }
    return f;
  };
  const refusedOriginal = (m) => !!m && !m.userData?.shaderFallback && isRefused(m);
  const drawable = (mat) => {
    if (!Array.isArray(mat)) return refusedOriginal(mat) ? plainFor(mat) : mat;
    if (!mat.some(refusedOriginal)) return mat;
    const next = mat.map(drawable), was = arrays.get(mat);
    if (was && was.length === next.length && was.every((m, i) => m === next[i])) return was;
    arrays.set(mat, next); return next;
  };
  return { plainFor, drawable, ownOf: (mat) => standsFor.get(mat) ?? mat };
}
/** The thing an object belongs to: the nearest entityId up its parents, or an antra/instances copy's instancesOf. */
export function entityOf(o) {
  for (let n = o, d = 0; n && d < 32; n = n.parent, d++) { const id = n.userData?.entityId ?? n.userData?.instancesOf; if (id != null) return id; }
  return null;
}
const session = () => { try { return globalThis.sessionStorage ?? null; } catch { return null; } };

const SLOW_MS = 250;
const GIANT_FS = 400000;
// the world's own pass: no user target bound, or the target three binds for it (its tone-mapping framebuffer, the XR
// eye target). Anything else is someone's target.
const isWorldPass = (rt) => rt === null || !!rt?.isPostProcessingRenderTarget || !!rt?.isXRRenderTarget;
const named = (o) => { for (let n = o, d = 0; n && d < 6; n = n.parent, d++) if (n.name) return d ? `${n.name}›${d}` : n.name; return '(unnamed)'; };

/** The page's URL flags for installSyncGate: ?syncgate=0 turns the gate off, ?shaderkb raises the budget (core.js passes these). */
export const syncGateParams = (params) => ({ gate: params.get('syncgate') !== '0', budgetParam: params.get('shaderkb') });
export function installSyncGate(renderer, { tee = () => {}, gate = true, budgetParam = null, store = session() } = {}) {
  const be = renderer.backend;
  if (!be || be.isWebGPUBackend || be.__syncGate) return null;
  const orig = be.createRenderPipeline?.bind(be);
  if (!orig) return null;
  const stats = { renderPath: 0, deferred: 0, intoTarget: 0, slow: [], parallel: !!be.parallel, gate };
  be.__syncGate = stats;
  const pendingGiant = new Set();

  const page = Math.random().toString(36).slice(2, 10);
  let marks = 0;
  stats.safeBoot = readSafeBoot(store);
  pruneMarks(store, page);
  let safeConsumed = false, lostHere = false;
  /** Call once the world's own number is known. Clears SAFE_KEY once per boot, unless this page set it again. */
  stats.consumeSafe = () => { if (stats.safeBoot && !safeConsumed && !lostHere) { safeConsumed = true; clearSafeBoot(store); } };
  let worldKB = null;
  const apply = () => { const e = effectiveShaderKB({ param: budgetParam, world: worldKB, safe: stats.safeBoot }); stats.budgetKB = e.kb; stats.budgetSource = e.source; return e; };
  apply();
  stats.defaultKB = SHADER_KB;
  /** The world's @world.capacity.shaderKB (null = absent). Applies to programs built from now on. */
  stats.setWorldKB = (kb) => { if (kb === worldKB) return; worldKB = kb ?? null; const was = stats.budgetKB, e = apply();
    if (e.kb !== was || e.source === 'safe') tee(`[syncgate] shader budget ${e.kb} KB (${e.source}${e.source === 'safe' ? `: the world asks ${e.world} KB, but the last graphics reset hit while a shader over ${SHADER_KB} KB compiled` : ''})`); };
  stats.worldKB = () => worldKB;
  const limit = () => stats.budgetKB * 1000;
  // three caches a stage by its source, so a refused stage is met again by every pipeline that uses it
  const refusedStageBudget = new WeakMap();
  const refusedMats = new WeakMap();
  /** One summary per refused material: {what, vs, fs, budgetKB, sky}. */
  stats.refusals = [];
  stats.refusedPipelines = 0;
  stats.isRefused = (m) => !!m && refusedMats.has(m);
  stats.refusedOf = (m) => (m && refusedMats.get(m)) ?? null;
  /** (rec) => true when it handled the refusal; tried in order, then stats.fallback if none did. */
  stats.responders = [];
  stats.fallback = null;
  /** (rec) => void, called once per newly refused material. */
  stats.listeners = [];
  stats.noteContextLost = () => { const set = noteContextLost(store, page); if (set) lostHere = true; return set; };

  const origCP = be.createProgram?.bind(be);
  if (origCP) be.createProgram = (program) => {
    if ((program?.code?.length ?? 0) > limit()) { refusedStageBudget.set(program, stats.budgetKB); return; }
    return origCP(program);
  };
  const over = (st) => refusedStageBudget.has(st) || (st?.code?.length ?? 0) > limit();
  function refuse(renderObject) {
    const o = renderObject.object, m = renderObject.material, p = renderObject.pipeline;
    stats.refusedPipelines++;
    // three caches pipelines by key: left there, a mesh sharing the material would reuse it and never reach this hook
    try { if (p?.cacheKey != null && renderer._pipelines?.caches?.get?.(p.cacheKey) === p) renderer._pipelines.caches.delete(p.cacheKey); } catch {}
    const was = [p?.vertexProgram, p?.fragmentProgram].map((st) => refusedStageBudget.get(st)).filter((x) => x != null);
    const rec = { object: o, material: m, vs: p?.vertexProgram?.code?.length ?? 0, fs: p?.fragmentProgram?.code?.length ?? 0, budgetKB: was.length ? Math.min(...was) : stats.budgetKB, sky: false };
    const first = !refusedMats.has(m);
    const what = `${o?.type ?? '?'}:${named(o)} ${m?.type ?? '?'}:${m?.name || ''}`;
    if (first) tee(`[syncgate] REFUSED over the shader budget: ${what} vs ${rec.vs} fs ${rec.fs} chars, budget ${rec.budgetKB} KB (${stats.budgetSource}, webgl)`, true);
    let handled = false;
    for (const r of stats.responders) { try { if (r(rec)) { handled = true; break; } } catch (e) { tee(`[syncgate] a refusal responder threw: ${e?.message ?? e}`); } }
    if (!handled) { try { stats.fallback?.(rec); } catch (e) { tee(`[syncgate] the plain fallback threw: ${e?.message ?? e}`); } }
    if (!first) return;
    const summary = { what, vs: rec.vs, fs: rec.fs, budgetKB: rec.budgetKB, sky: !!rec.sky };
    if (m) refusedMats.set(m, summary);
    stats.refusals.push(summary);
    for (const l of stats.listeners) { try { l(rec); } catch {} }
  }
  const overDefault = (p) => Math.max(p?.vertexProgram?.code?.length ?? 0, p?.fragmentProgram?.code?.length ?? 0) > SHADER_KB * 1000;
  const inFlight = (renderObject, run) => {
    if (!overDefault(renderObject.pipeline)) return run(null);
    const token = `${page}:${++marks}`;
    markInflight(store, token);
    const done = () => clearInflight(store, token);
    let ret;
    try { ret = run(done); } catch (e) { done(); throw e; }
    return ret;
  };

  be.createRenderPipeline = (renderObject, promises) => {
    const pl = renderObject.pipeline;
    if (over(pl?.vertexProgram) || over(pl?.fragmentProgram)) return refuse(renderObject);
    return inFlight(renderObject, (done) => build(renderObject, promises, done));
  };
  const build = (renderObject, promises, done) => {
    // on a lost context a blocking link returns early and COMPLETION_STATUS_KHR reads true, both before
    // 'webglcontextlost' is dispatched
    const clear = () => { if (!be.gl?.isContextLost?.()) done(); };
    const settle = (list) => { if (!done) return; if (list?.length) Promise.all(list).then(clear, clear); else clear(); };
    if (promises != null) {                                              // compileAsync: three polls already
      const n0 = promises.length;
      const r = buildAsync(renderObject, promises);
      settle(promises.slice(n0));
      return r;
    }
    return buildRenderPath(renderObject, settle);
  };
  const buildAsync = (renderObject, promises) => {
    // …but a BIG program compiling there can still freeze the GPU process on a cold cache: say which, immediately,
    // so a freeze leaves its name as the last line in the clientlog
    const ret = orig(renderObject, promises);
    const fs = renderObject.pipeline?.fragmentProgram?.code?.length ?? 0;
    if (fs > 200000) {
      const o = renderObject.object, t0 = performance.now(), name = `${o?.type ?? '?'}:${named(o)} ${renderObject.material?.type ?? '?'} fs ${fs}`;
      tee(`[syncgate] async compile started: ${name}`, true);
      Promise.all(promises).then(() => tee(`[syncgate] async compile linked after ${(performance.now() - t0).toFixed(0)} ms: ${name}`, true), () => {});
    }
    return ret;
  };
  // A draw whose frame is used once (a capture) runs inside oneShot: a skipped draw there is a wrong picture, not a
  // frame late, so nothing it builds defers its link (buildRenderPath).
  let oneShot = 0;
  stats.oneShot = (draw) => { oneShot++; try { return draw(); } finally { oneShot--; } };
  const buildRenderPath = (renderObject, settle) => {
    stats.renderPath++;
    if (!isWorldPass(renderer.getRenderTarget())) stats.intoTarget++;
    const t0 = performance.now();
    // Only the world drawn to the screen may wait a frame: a render into a target is usually one-shot (a bake, a
    // capture), where a skipped draw is a permanently wrong texture. Exception: a giant program (> GIANT_FS) into a
    // target defers too, since a blocking build of one can reset the driver; its owner redraws once it links.
    const fsLen = renderObject.pipeline?.fragmentProgram?.code?.length ?? 0;
    const giantAside = fsLen > GIANT_FS && !isWorldPass(renderer.getRenderTarget());
    // Inside oneShot (a capture: capture.js) the world drawn to the canvas is a one-shot too, so it links now, except
    // a giant program, whose blocking build can reset the driver.
    const deferring = gate && !!be.parallel && (giantAside || (isWorldPass(renderer.getRenderTarget()) && (!oneShot || fsLen > GIANT_FS)));
    if (oneShot && gate && be.parallel && !deferring && isWorldPass(renderer.getRenderTarget())) stats.oneShotLinked = (stats.oneShotLinked ?? 0) + 1;
    if (giantAside && gate && be.parallel) stats.intoTargetDeferred = (stats.intoTargetDeferred ?? 0) + 1;
    let ret;
    const mine = [];
    if (deferring) {
      ret = orig(renderObject, mine);
      if (mine.length) stats.deferred++;
      // a giant program still linking: anyone about to DRAW with it into a one-shot target (a bake) must wait
      // (whenGiantLinked), or the draw is skipped and the target stays black. compileAsync can't serve: once the
      // pipeline exists it resolves at once, linked or not.
      if (mine.length && fsLen > GIANT_FS) {
        const pipe = renderObject.pipeline;
        const mat = renderObject.material;
        const gone = new Promise((res) => { const h = () => { mat?.removeEventListener?.('dispose', h); res(); }; mat?.addEventListener?.('dispose', h); });
        const p = Promise.race([Promise.all(mine).catch(() => {}), gone]).finally(() => pendingGiant.delete(p));
        p.status = () => { try { const gl = be.gl, prog = be.get(pipe)?.programGPU; if (!gl || !prog) return 'no program';
          const done = be.parallel ? gl.getProgramParameter(prog, be.parallel.COMPLETION_STATUS_KHR) : true;
          return done ? `complete, linked=${gl.getProgramParameter(prog, gl.LINK_STATUS)}` : 'still compiling'; } catch (e) { return `? ${e?.message ?? e}`; } };
        pendingGiant.add(p);
      }
      settle(mine);
    } else {
      ret = orig(renderObject, null);
      settle(null);
    }
    const ms = performance.now() - t0;
    if (ms >= SLOW_MS || deferring) {
      const o = renderObject.object, m = renderObject.material, p = renderObject.pipeline;
      const row = {
        ms: +ms.toFixed(0), deferred: deferring,
        object: `${o?.type ?? '?'}:${named(o)}`,
        material: `${m?.type ?? '?'}:${m?.name || ''}`,
        vs: p?.vertexProgram?.code?.length ?? 0, fs: p?.fragmentProgram?.code?.length ?? 0,
        skinned: !!o?.isSkinnedMesh, morphs: o?.morphTargetInfluences?.length ?? 0,
        lights: renderObject.lightsNode?.getLights?.()?.length ?? null,
      };
      if (ms >= SLOW_MS) stats.slow.push(row);
      const who = (giantAside || (!deferring && ms >= 1000)) ? ` into ${(() => { const t = renderer.getRenderTarget(); return t ? `${t.texture?.name || t.constructor?.name || 'target'} ${t.width}x${t.height}` : 'canvas'; })()} via ${(() => { const L = Error.stackTraceLimit; Error.stackTraceLimit = 60; try { return String(new Error().stack ?? ''); } finally { Error.stackTraceLimit = L; } })().split('\n').slice(3, 40).map((l) => l.trim().replace(/^at /, '').replace(/\(?https?:\/\/[^/]+\/(lib\/)?/, '').replace(/\)$/, '')).join(' < ')}` : '';
      if (ms >= SLOW_MS || row.fs > 60000) tee(`[syncgate] render-path build ${row.ms} ms${deferring ? ' (deferred link)' : ' (BLOCKING)'} ${row.object} ${row.material} vs ${row.vs} fs ${row.fs} chars skinned=${row.skinned} morphs=${row.morphs} lights=${row.lights}${who}`, ms >= 1000);
      if (deferring && row.fs > 60000 && mine.length) Promise.all(mine).then(
        () => tee(`[syncgate] linked after ${(performance.now() - t0).toFixed(0)} ms: ${row.object} ${row.material} fs ${row.fs} chars`),
        (e) => tee(`[syncgate] link FAILED after ${(performance.now() - t0).toFixed(0)} ms: ${row.object} fs ${row.fs}: ${e?.message ?? e}`));
    }
    return ret;
  };

  tee(`[syncgate] installed: parallel-compile ${stats.parallel ? 'yes' : 'NO (gate inert: links block)'}; gate ${gate ? 'on' : 'off (?syncgate=0, census only)'}; shader budget ${stats.budgetKB} KB per stage (${stats.budgetSource})${stats.safeBoot ? '; a recovery boot after a graphics reset during a large shader compile: a raised world budget is not used this visit' : ''}`);
  stats.whenGiantLinked = (tickMs = 120000) => {
    const list = [...pendingGiant];
    if (!list.length) return Promise.resolve(true);
    const t0 = performance.now();
    const timer = setInterval(() => tee(`[syncgate] giant link still pending after ${((performance.now() - t0) / 1000).toFixed(0)} s (waiting, not drawing): ${list.map((p) => p.status?.() ?? '?').join(' | ')}`, true), tickMs);
    return Promise.all(list).then(() => true).finally(() => clearInterval(timer));
  };
  return stats;
}

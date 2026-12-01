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
// THE SHADER BUDGET (shared/shader-budget.js): a stage whose generated source is over the budget is never created
// (createProgram: no shaderSource, no compileShader), and a pipeline with such a stage is never linked
// (createRenderPipeline). three then treats it as a program still linking (Pipelines.isReady is false) and skips the
// draw; compileAsync gets no promise for it and resolves. The refused pipeline is dropped from three's cache, so every
// render object that shares the material meets the gate too. Each refusal goes to the responders (the sky, a draft
// shader, then the plain fallback: shader-budget.js) and is told once per material in the clientlog. Not hooked:
// createComputePipeline (client/lib dispatches no compute, and antra/shader can't reach it) and splashrays.worker.js
// (its own fixed program). WebGPU is not gated (installSyncGate returns early there): the freeze is FXC's.
//
// RECOVERY: before an over-DEFAULT program is submitted (a world raised its budget), a mark goes into sessionStorage;
// its link clears it. A context loss with a mark standing sets SAFE_KEY, and the next boot uses the default budget
// instead of the world's raised one (Rab, 2026-12-01: "only if a big shader was the cause").
import { SHADER_KB, effectiveShaderKB } from '../../../shared/shader-budget.js';

export const INFLIGHT_KEY = 'ew-shader-inflight';   // sessionStorage: {token: {t, seen?}} for over-default programs not yet linked
export const SAFE_KEY = 'ew-shader-safe';           // sessionStorage: '1' = the next boot ignores a raised world budget
export const STALE_MS = 180000;                     // another page's mark counts this long after a boot first saw it (the watchdog's ~100 s fits)

// A mark is {t: when its program was submitted, seen: when a LATER page first found it}. Its own page's mark counts for
// as long as it stands (a cold link runs for minutes). Another page's is a refresh mid-link: its compile died with that
// page, and the GPU process may still be stuck tearing it down, so it counts for STALE_MS from when a boot saw it.
const readMarks = (store) => { try { const m = JSON.parse(store?.getItem(INFLIGHT_KEY) || '{}'); if (!m || typeof m !== 'object' || Array.isArray(m)) return {};
  for (const [k, v] of Object.entries(m)) if (typeof v === 'number') m[k] = { t: v }; else if (!v || typeof v !== 'object') delete m[k];
  return m; } catch { return {}; } };
const writeMarks = (store, m) => { try { if (Object.keys(m).length) store?.setItem(INFLIGHT_KEY, JSON.stringify(m)); else store?.removeItem(INFLIGHT_KEY); } catch { /* storage off: no recovery hint */ } };
const mine = (k, page) => !!page && k.startsWith(`${page}:`);
/** Pure over a Storage: put a mark up before an over-default program is submitted. */
export function markInflight(store, token, now = Date.now()) { const m = readMarks(store); m[token] = { t: now }; writeMarks(store, m); }
/** …and take it down when it links (or its link fails: either way it is no longer in flight). */
export function clearInflight(store, token) { const m = readMarks(store); if (token in m) { delete m[token]; writeMarks(store, m); } }
/** A context loss: if a mark counts (this page's; another page's not yet seen by a boot, or seen less than STALE_MS
 *  ago: a refresh mid-link), the next boot is a safe one. Returns whether the safe flag was set. */
export function noteContextLost(store, page = '', now = Date.now()) {
  // a mark found "in the future" (the clock stepped back) counts for nothing
  const any = Object.entries(readMarks(store)).some(([k, v]) => mine(k, page) || v.seen == null || (now >= v.seen && now - v.seen < STALE_MS));
  if (!any) return false;
  try { store?.setItem(SAFE_KEY, '1'); return store?.getItem(SAFE_KEY) === '1'; } catch { return false; }
}
/** Read by a boot: was the last loss a big shader's? Kept until clearSafeBoot (once the world's number is known), so a
 *  recovery page that dies before it learns the world's raise still leaves the next boot safe. */
export function readSafeBoot(store) { try { return store?.getItem(SAFE_KEY) === '1'; } catch { return false; } }
export function clearSafeBoot(store) { try { store?.removeItem(SAFE_KEY); } catch { /* nothing to keep */ } }
/** At boot: another page's marks are stamped `seen` now, and dropped STALE_MS after they were first seen (a restored
 *  tab's, a page long closed), so storage doesn't grow and an old mark can't blame a later loss. */
export function pruneMarks(store, page = '', now = Date.now()) {
  const m = readMarks(store); let n = 0, dirty = false;
  for (const [k, v] of Object.entries(m)) { if (mine(k, page)) continue;
    if (v.seen == null) { v.seen = now; dirty = true; } else if (!(now >= v.seen && now - v.seen < STALE_MS)) { delete m[k]; n++; dirty = true; } }
  if (dirty) writeMarks(store, m);
  return n;
}
const session = () => { try { return globalThis.sessionStorage ?? null; } catch { return null; } };   // a page whose storage access throws (SecurityError) still gets the gate

const SLOW_MS = 250;
const GIANT_FS = 400000;   // chars of fragment source: only the sky's cloud programs are this big
// the world's own pass: no user target bound, or the target three binds for it (its tone-mapping framebuffer, the XR
// eye target). Anything else is someone's target.
const isWorldPass = (rt) => rt === null || !!rt?.isPostProcessingRenderTarget || !!rt?.isXRRenderTarget;
// the nearest named ancestor, with the path length — most three children are anonymous under a named root
const named = (o) => { for (let n = o, d = 0; n && d < 6; n = n.parent, d++) if (n.name) return d ? `${n.name}›${d}` : n.name; return '(unnamed)'; };

export function installSyncGate(renderer, { tee = () => {}, gate = true, budgetParam = null, store = session() } = {}) {
  const be = renderer.backend;
  if (!be || be.isWebGPUBackend || be.__syncGate) return null;
  const orig = be.createRenderPipeline?.bind(be);
  if (!orig) return null;
  const stats = { renderPath: 0, deferred: 0, intoTarget: 0, slow: [], parallel: !!be.parallel, gate };
  be.__syncGate = stats;
  const pendingGiant = new Set();

  // ---- the budget ----
  const page = Math.random().toString(36).slice(2, 10);
  let marks = 0;
  stats.safeBoot = readSafeBoot(store);
  pruneMarks(store, page);
  /** Called once the world's own number is known (hydrated): the safe boot has done its work. */
  // once per boot: a reconnect's hydrate must not clear a flag this page's own marked loss has just set again
  // …nor one it set itself (a marked loss before its first hydrate, in the 400 ms before gpulost's reload)
  let safeConsumed = false, lostHere = false;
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
  const refusedStages = new WeakMap();   // stage → the budget (KB) it was refused under: it stays refused (three keeps it)
  // weakly by material (a refused sky's disposed bake graph must not be pinned for the visit), plus one plain summary each
  const refusedMats = new WeakMap();   // material → its summary
  stats.refusals = [];              // {what, vs, fs, budgetKB, sky}: one per refused material, no object kept
  stats.refusedPipelines = 0;
  stats.isRefused = (m) => !!m && refusedMats.has(m);
  stats.refusedOf = (m) => (m && refusedMats.get(m)) ?? null;
  stats.responders = [];            // (rec) => true when handled; most specific first. stats.fallback runs when none did.
  stats.fallback = null;
  stats.listeners = [];             // (rec) => void, once per newly refused material (the chip, the agent report)
  stats.noteContextLost = () => { const set = noteContextLost(store, page); if (set) lostHere = true; return set; };

  const origCP = be.createProgram?.bind(be);
  if (origCP) be.createProgram = (program) => {
    if ((program?.code?.length ?? 0) > limit()) { refusedStages.set(program, stats.budgetKB); return; }   // never reaches shaderSource
    return origCP(program);
  };
  const over = (st) => refusedStages.has(st) || (st?.code?.length ?? 0) > limit();
  function refuse(renderObject) {
    const o = renderObject.object, m = renderObject.material, p = renderObject.pipeline;
    stats.refusedPipelines++;
    // a sharer must meet the gate too (else it hits this pipeline in three's cache, is never drawn and never swapped)
    try { if (p?.cacheKey != null && renderer._pipelines?.caches?.get?.(p.cacheKey) === p) renderer._pipelines.caches.delete(p.cacheKey); } catch { /* three moved */ }
    // rec: for the responders and listeners, now; only its plain summary is kept
    // the budget it is refused under: a stage refused earlier stays refused under the budget of then
    const was = [p?.vertexProgram, p?.fragmentProgram].map((st) => refusedStages.get(st)).filter((x) => x != null);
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
    for (const l of stats.listeners) { try { l(rec); } catch { /* a listener never breaks the frame */ } }
  }
  // an over-DEFAULT program the budget let through: marked while it is in flight (RECOVERY above)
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
    // done (an over-default program's mark): cleared when its link lands; a blocking build has linked on return
    // a link cut short by a lost context returns early (or, polled, reads COMPLETION_STATUS true) before 'webglcontextlost'
    // is dispatched: its mark stays for it, on every path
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
  const buildRenderPath = (renderObject, settle) => {
    stats.renderPath++;
    if (!isWorldPass(renderer.getRenderTarget())) stats.intoTarget++;
    const t0 = performance.now();
    // Only the world drawn to the screen may wait a frame: a render into a target is usually one-shot (a bake, a
    // capture), where a skipped draw is a permanently wrong texture. Exception: a giant program (> GIANT_FS) into a
    // target defers too, since a blocking build of one can reset the driver; its owner redraws once it links.
    const fsLen = renderObject.pipeline?.fragmentProgram?.code?.length ?? 0;
    const giantAside = fsLen > GIANT_FS && !isWorldPass(renderer.getRenderTarget());
    const deferring = gate && !!be.parallel && (isWorldPass(renderer.getRenderTarget()) || giantAside);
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
        // a program whose material is disposed (its sky torn down while linking) holds nobody up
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
      // a BLOCKING build over a second (or a giant one into a target): name the target and the caller's stack.
      // The stack is only taken on this rare path.
      const who = (giantAside || (!deferring && ms >= 1000)) ? ` into ${(() => { const t = renderer.getRenderTarget(); return t ? `${t.texture?.name || t.constructor?.name || 'target'} ${t.width}x${t.height}` : 'canvas'; })()} via ${(() => { const L = Error.stackTraceLimit; Error.stackTraceLimit = 60; try { return String(new Error().stack ?? ''); } finally { Error.stackTraceLimit = L; } })().split('\n').slice(3, 40).map((l) => l.trim().replace(/^at /, '').replace(/\(?https?:\/\/[^/]+\/(lib\/)?/, '').replace(/\)$/, '')).join(' < ')}` : '';
      if (ms >= SLOW_MS || row.fs > 60000) tee(`[syncgate] render-path build ${row.ms} ms${deferring ? ' (deferred link)' : ' (BLOCKING)'} ${row.object} ${row.material} vs ${row.vs} fs ${row.fs} chars skinned=${row.skinned} morphs=${row.morphs} lights=${row.lights}${who}`, ms >= 1000);
      // how long a big deferred program took to link, i.e. how long its object stayed off screen
      if (deferring && row.fs > 60000 && mine.length) Promise.all(mine).then(
        () => tee(`[syncgate] linked after ${(performance.now() - t0).toFixed(0)} ms: ${row.object} ${row.material} fs ${row.fs} chars`),
        (e) => tee(`[syncgate] link FAILED after ${(performance.now() - t0).toFixed(0)} ms: ${row.object} fs ${row.fs}: ${e?.message ?? e}`));
    }
    return ret;
  };

  tee(`[syncgate] installed: parallel-compile ${stats.parallel ? 'yes' : 'NO (gate inert: links block)'}; gate ${gate ? 'on' : 'off (?syncgate=0, census only)'}; shader budget ${stats.budgetKB} KB per stage (${stats.budgetSource})${stats.safeBoot ? '; a recovery boot after a graphics reset during a large shader compile: a raised world budget is not used this visit' : ''}`);
  // resolves when every giant link pending now has landed. Never gives up (drawing with an unlinked giant program
  // leaves a baked target black; cold links have run for minutes): every tickMs it tees what the GL reports, and a
  // dead context is gpulost's to recover.
  stats.whenGiantLinked = (tickMs = 120000) => {
    const list = [...pendingGiant];
    if (!list.length) return Promise.resolve(true);
    const t0 = performance.now();
    const timer = setInterval(() => tee(`[syncgate] giant link still pending after ${((performance.now() - t0) / 1000).toFixed(0)} s (waiting, not drawing): ${list.map((p) => p.status?.() ?? '?').join(' | ')}`, true), tickMs);
    return Promise.all(list).then(() => true).finally(() => clearInterval(timer));
  };
  return stats;
}

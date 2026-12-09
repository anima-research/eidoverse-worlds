// bun test/client/xr-quad-softswap-probe.mjs — THE VR PANELS' SOFT SWAP, IN THE REAL CLIENT.
//
// domquad.js (the default VR panels) used to build an HTMLMesh per frame at EVERY entry — each one
// rasterising its whole frame synchronously on the main thread, for quads that start hidden — and throw
// them all away at exit. Now: staged every session, built on first show, kept across sessions. And the
// ring's 'panels' slot was dead on this path (its xr:panels listener was registered only below the domquad
// return in xrPanelsEnter). What this binds, each with the mutation that must turn it red:
//   lazy        — no quad is built at entry            (mutate: setVisible(q, true) at entry)
//   ring        — the ring's real 'panels' act reaches the quads  (mutate: xrpanels.js subscribes no 'xr:panels' on the
//                 domquad path). The smoke pass checks it by a hide (nothing built); the full matrix by showing all nine
//   kept        — a re-entry reuses the SAME meshes    (mutate: drop(q) at exit)
//   returned    — every element is back on the desktop after exit, its observer suspended
//   ring lit    — the ring reads shown quads as open (xrPanelOpen → domQuadOpen)
//   one by id   — domQuadShow(debug) opens that quad alone, built lazily  (mutate: domquad.js domQuadShow shows every quad)
//   re-staged   — a re-entry stages every XR frame again, each element off the desktop  (mutate: the probe's enter(2) skips the
//                 visor click; domquad.js domQuadsEnter skips stageEl for one kept frame at a re-entry)
//   debug live  — the Debug pane opened in VR keeps its frame timing live  (mutate: debug.js updateDebug, drop `&& !inXR` from `hidden`)
// NOT covered here: whether xrPanelsExit drops the ring subscription (on this path a leaked toggle after exit is inert
// by construction — exit nulls the staged quads — so no observable here could fail); the ?canvasquads fallback path (kept/disposePanel/stale repaint) and domquad's resize rebuild
// (builtAt) — the default path above is what ships; the fallback is a debug flag.
// SwiftShader + IWER prove orchestration, not what a headset feels. The entry time a headset sees is the
// '[xr] panels enter N ms' tee line (printed by xr.js's entry wiring).
//
//   xrctx       — the boot's XR-ready context is the one three draws into, antialias as three wants it
//                 (whether the RUNTIME says xrCompatible is a headset-machine fact; printed, not asserted)
// Usage: bun test/client/xr-quad-softswap-probe.mjs [origin]   (run under a memory guard: headless Chromium renders on the CPU)
// THE GATE RUNS THE SMOKE PASS on the Debug pane alone: lazy, one by id, debug live, the ring's slot by a hide (it builds
// nothing), kept and returned, re-staged. The ring never SHOWS every quad there, so nine panels are never rasterised on
// the CPU: the show-all rows (ring shows, ring lit, each built once, hides again, the session-2 build of new frames) run
// only with --full (test/labs/xr-quad-softswap.lab.mjs).
import { launchBrowser, xrGLOrNa, ownedWorld, checker, iwerInit } from '../harness/probe-harness.mjs';

const C = checker(), { check, done } = C;
const FULL = process.argv.includes('--full');   // on argv, never env: a shell export can't turn the gate's smoke pass into the lab

const world = await ownedWorld({ live: process.argv.slice(2).find((a) => !a.startsWith('--')) ?? null });
const { browser, page } = await launchBrowser();
await xrGLOrNa('xr-quad-softswap', page, C, async () => { try { await browser.close(); } catch {} try { await world.close(); } catch {} });   // windows-latest: n/a; elsewhere H0
const pg = await page();
// the first show rasterises every panel on the main thread; on a loaded host that alone outlasts 20 s
const PINNED_S = 60;
const ev = (fn, arg) => Promise.race([
  pg.evaluate(fn, arg),
  new Promise((_, rej) => setTimeout(() => rej(new Error(`page main thread pinned, or the page's awaited frames stopped, for ${PINNED_S} s`)), PINNED_S * 1000)),
]);
await iwerInit(pg, { cloud: 'off' });   // the sky guard: no unrelated sky bake (bot #333 118)
await pg.addInitScript(() => {
  if (!window.__iwerDevice) { window.__probe = { fatal: 'IWER did not load' }; return; }
  window.__probe = { grants: 0 };
  const real = navigator.xr.requestSession.bind(navigator.xr);
  navigator.xr.requestSession = async (...a) => { const s = await real(...a); window.__probe.grants++; return s; };
});
const errs = [], tees = [];
pg.on('pageerror', (e) => errs.push(String(e)));
pg.on('console', (m) => { const t = m.text(); if (/\[xr\] panels (enter|exit)|domquad/.test(t)) tees.push(t); });
pg.on('request', (r) => { const b = r.postData(); if (b && /\[xr\] panels (enter|exit)/.test(b)) tees.push(...(b.match(/\[xr\] panels (enter|exit) [\d.]+ ms/g) ?? [])); });

try {
  await pg.goto(`${world.origin}/?world=staging&name=quadprobe&key=${world.key}&xr=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => { const b = document.querySelector('#xrbtn'); return !!b && getComputedStyle(b).display !== 'none'; }, null, { timeout: 60000 }).catch(() => {});
  const ready = await ev(() => !!document.querySelector('#xrbtn') && typeof globalThis.__domQuads === 'function' && typeof globalThis.__xrRingPanels === 'function');
  check('booted: visor visible, the quad and ring hooks exist', ready, await ev(() => `xrbtn=${!!document.querySelector('#xrbtn')} __domQuads=${typeof globalThis.__domQuads} __xrRingPanels=${typeof globalThis.__xrRingPanels}`));
  if (!ready) throw new Error('boot gate failed');
  // ── the XR-ready context (core.js): a WebGL ?xr=1 boot asks for xrCompatible at creation ──
  const ctx = await ev(() => globalThis.__xrCtx ?? null);
  console.log(`  · __xrCtx: ${JSON.stringify(ctx)}`);
  check('an XR boot on WebGL created its context up front', !!ctx, 'no __xrCtx — the gate never fired');
  // NOT a discriminating check on its own: a second getContext('webgl2') on a canvas returns the FIRST context,
  // so three lands in ours even without parameters.context (that mutant stayed green, 09-23). What binds the
  // feature is the check above — the context exists before three's init. This one guards a future three that
  // makes its own canvas/context and would silently strand ours.
  check('…and three renders into THAT context (not one of its own)', ctx?.used === true, JSON.stringify(ctx));
  check("…with the antialias three derives itself (ACES → internal target → canvas MSAA off)", ctx && ctx.antialias === ctx.threeWanted, JSON.stringify(ctx));
  const q = () => ev(() => globalThis.__domQuads());
  const enter = async (n) => {
    await ev(() => document.querySelector('#xrbtn').click());
    await pg.waitForFunction((n) => window.__probe.grants >= n && globalThis.__domQuads().staged > 0, n, { timeout: 30000 }).catch(() => {});
  };
  const exit = async () => {
    await ev(async () => { await window.__iwerDevice.activeSession?.end(); });
    await pg.waitForFunction(() => !window.__iwerDevice.activeSession && globalThis.__domQuads().staged === 0, null, { timeout: 10000 }).catch(() => {});
  };

  // ── session 1 ──
  await enter(1);
  const e1 = await q();
  console.log(`  · after entry 1: ${JSON.stringify(e1)}`);
  const unstaged1 = e1.ids.filter((id, i) => e1.onDesktop[i] !== false);
  check('entry stages every XR frame (its element off the desktop)', e1.staged >= 3 && unstaged1.length === 0, `staged=${e1.staged}, left on the desktop ${JSON.stringify(unstaged1)}`);
  check('LAZY: no quad is built at entry (they start hidden)', e1.built === 0 && e1.builds === 0, `built=${e1.built} builds=${e1.builds}`);
  // ── one quad by id: the Debug pane, opened directly (domQuadShow, not the ring) while every quad is hidden, builds
  // only itself; and in VR it keeps its numbers live (owner 09-27 20:42: 'the perf numbers are locked and never change'.
  // Was xr-debug-live-probe, folded here to share this boot). debug.js fills the frame block on its first 200 ms stats
  // tick after the quad opens: the first reading is the first text; the row is that it then changes ──
  // ONE evaluate for the whole Debug-pane step: in a session each round trip waits out a software-rendered frame (seconds
  // on CI), so the page waits on its own state, frame by frame, each wait capped (10 s open, 20 s first text, 15 s change: 45 s, under PINNED_S)
  const dbg = await ev(async () => {
    const dq = await import('./lib/xr/domquad.js'), xp = await import('./lib/xr/xrpanels.js');
    // a condition checked once a frame (the session's frames, while presenting), capped by the clock. The cap is read only when a
    // frame comes: if frames stop altogether this evaluate never returns, and ev's PINNED_S race ends the probe and says so
    const byFrame = async (f, ms) => { const t0 = performance.now(); let v; while (!(v = f()) && performance.now() - t0 < ms) await new Promise((r) => requestAnimationFrame(r)); return v; };
    const before = xp.xrPanelOpen('debug');
    dq.domQuadShow('debug', true);
    const open = !!(await byFrame(() => xp.xrPanelOpen('debug'), 10_000));
    const { built, builds } = globalThis.__domQuads();
    const read = () => dq.domQuadTexture('debug')?.dom?.querySelector('pre.dbg-stats')?.textContent || null;
    const a = await byFrame(read, 20_000);
    const b = a && await byFrame(() => { const t = read(); return t && t !== a ? t : null; }, 15_000);
    return { before, open, built, builds, changed: !!a && !!b && a !== b, a: a?.slice(0, 60) ?? null, b: b?.slice(0, 60) ?? null };
  });
  const d1 = { built: dbg.built, builds: dbg.builds };
  check('domQuadShow(debug) opens the Debug pane in VR, from hidden', dbg.before === false && dbg.open === true, JSON.stringify({ before: dbg.before, open: dbg.open }));
  check('…building that one quad only, lazily (the rest stay hidden and unbuilt)', d1.built === 1 && d1.builds === 1, JSON.stringify(d1));
  console.log(`  · debug pane: a=${JSON.stringify(dbg.a)} b=${JSON.stringify(dbg.b)}`);   // printed on green too
  check("…and its frame-timing numbers change (live, not frozen; 15 s cap)", dbg.changed === true, JSON.stringify({ a: dbg.a, b: dbg.b }));
  // the ring's 'panels' slot reaches the quads (xrpanels.js subscribes 'xr:panels' on the domquad path, the ring emits it):
  // with the Debug pane shown it hides every quad, which builds nothing; then the pane is shown again by id, its mesh kept
  const ring = await ev(() => { globalThis.__xrRingPanels(); const d = globalThis.__domQuads(); return { shown: d.shown, built: d.built, builds: d.builds }; });
  check("the ring's 'panels' slot reaches the VR panels (one shown: it hides them, building nothing)", ring.shown === false && ring.builds === d1.builds, JSON.stringify(ring));
  await ev(async () => { (await import('./lib/xr/domquad.js')).domQuadShow('debug', true); });
  // the smoke pass leaves the Debug pane shown into the exit (the harder case) and swaps that one mesh across sessions
  let base = d1;   // what session 1 built: the Debug pane alone, or (full) every frame
  if (FULL) {
    await ev(async () => (await import('./lib/xr/domquad.js')).domQuadShow('debug', false));   // hidden again: the ring's rows below start from none shown
    await ev(() => globalThis.__xrRingPanels());
    const s1 = await q(); base = s1;
    check("the ring's 'panels' slot SHOWS the quads on the default path", s1.shown === true, JSON.stringify({ shown: s1.shown, built: s1.built }));
    // the ring's lit state reads xrPanelOpen → domQuadOpen on this path (the ring was dark while panels were shown)
    const lit = await ev(async () => { const { xrPanelOpen } = await import('./lib/xr/xrpanels.js'); const d = globalThis.__domQuads();
      return d.ids.map((id) => xrPanelOpen(id)); });
    check("…and the ring's lit state reads them as open (xrPanelOpen → domQuadOpen)", lit.length > 0 && lit.every(Boolean), JSON.stringify(lit));
    check('…building each exactly once, on that first show', s1.built === s1.staged && s1.builds === s1.staged, `built=${s1.built} builds=${s1.builds} staged=${s1.staged}`);
    await ev(() => globalThis.__xrRingPanels());
    const h1 = await q();
    check("…and the same slot hides them again, meshes kept", h1.shown === false && h1.built === s1.built && h1.builds === s1.builds, JSON.stringify(h1));
    await ev(() => globalThis.__xrRingPanels());   // leave them shown into the exit — the harder case
  }
  const k1 = await q();
  check('…and the panels are shown going into the exit (the reopen after the ring took effect)', k1.shown === true, JSON.stringify({ shown: k1.shown, built: k1.built }));
  const byId1 = Object.fromEntries(k1.ids.map((id, i) => [id, k1.meshIds[i]]));
  await exit();
  const x1 = await q();
  console.log(`  · after exit 1: ${JSON.stringify(x1)}`);
  check('exit returns every element to the desktop', x1.onDesktop.every(Boolean), JSON.stringify(x1.onDesktop));
  check('…suspends every kept texture observer', x1.observing.some((o) => o === false) && x1.observing.every((o) => o === false || o === null), JSON.stringify(x1.observing));   // null: never built
  check('…and KEEPS the meshes (soft swap)', x1.built === base.built && x1.built > 0, `built=${x1.built}`);

  // ── session 2 ──
  await enter(2);
  const e2 = await q();
  console.log(`  · after entry 2: ${JSON.stringify(e2)}`);
  // staged means the element moved under #xr-stage (onDesktop false), not only that its id is registered
  const lost = e1.ids.filter((id) => !e2.ids.includes(id)), unstaged = e2.ids.filter((id, i) => e2.onDesktop[i] !== false);
  check('entry 2 stages every XR frame again (each of session 1\'s by id, its element off the desktop; a frame may register between)', lost.length === 0 && unstaged.length === 0 && e2.staged >= e1.staged, `staged ${e1.staged} → ${e2.staged}, missing ${JSON.stringify(lost)}, left on the desktop ${JSON.stringify(unstaged)}`);
  // a frame registered between sessions (the VR keyboard, on this client) is NEW — staged unbuilt, built on its
  // first show. Every frame session 1 built must come back as the SAME object; only new ones may build.
  const fresh = e2.ids.filter((id) => !(id in byId1));
  console.log(`  · frames new since session 1: ${JSON.stringify(fresh)}`);
  check('re-entry builds NOTHING', e2.builds === base.builds, `builds ${base.builds} → ${e2.builds}`);
  check('…reuses the SAME mesh object for every frame session 1 built', Object.values(byId1).some(Boolean) && Object.entries(byId1).every(([id, u]) => e2.meshIds[e2.ids.indexOf(id)] === u), JSON.stringify({ byId1, now: e2.meshIds }));
  check('…starts hidden again, every kept observer resumed', e2.shown === false && e2.observing.every((o, i) => (e2.meshIds[i] ? o === true : o === null)), JSON.stringify(e2));
  if (FULL) {
    await ev(() => globalThis.__xrRingPanels());
    const s2 = await q();
    check('showing in session 2 builds ONLY the frames new since session 1', s2.shown === true && s2.builds === base.builds + fresh.length, `builds ${base.builds} → ${s2.builds}, new frames ${fresh.length}`);
  }
  await exit();
  const x2 = await q();
  check('exit 2 returns every element to the desktop again', x2.onDesktop.every(Boolean), JSON.stringify(x2.onDesktop));
  check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  console.log(`  · panel timing tees seen: ${tees.join(' ; ') || '(none captured — the tee goes to the server log)'}`);
} finally {
  try { await browser.close(); } catch {}
  try { await world.close(); } catch {}
}
done(FULL ? ' (full matrix)' : ' (smoke pass)');

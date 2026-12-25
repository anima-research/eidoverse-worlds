// gate: lane=browser
// panels-tour-probe — the HUD's tabbed panels at a 390×844 phone (touch), in the REAL client: World and Settings hold their
// sections as tabs (ui.js makeSection), Debug its text tabs by job (debug.js dbgTabs), Profile its own tabs.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/panels-tour-probe.mjs
// The last row is a desktop's: the resting command bar doesn't cover Settings.
// What must hold, per tab, as laid out on a phone: the frame is on screen; the tab is inside the strip's visible width and
// not covered; nothing in the pane is wider than the pane (no sideways scroll). Profile: chosen, on screen, no sideways scroll.
// Cut 12-07 (cold read): which pane is open and which tab chosen, and the lantern's section:<host>:<label> actions.
// settings-panels-test holds both for makeSection (World's and Settings' tabs): "clicking the <x> tab shows its pane
// ALONE" and "the lantern action section:settings:<x> opens the frame on the <x> tab"; debug-tabs-test holds Debug's.
// Slimmed 12-06 from the 1280+390 tour (200 s): the ∃ menu's Panels ▸ rows are dock-test's and emenu-probe's; the desktop
// size never overflowed. It found World ▸ ground's phone overflow (ground-panel.js heightmapRow, fixed 12-06).
import { launchBrowser, ownedWorld, checker, foldGpuStop } from '../harness/probe-harness.mjs';
import { SKY_GUARD } from '../harness/sky-guard.mjs';
import { until, tryUntil } from '../gate/wait.ts';
import { beyondGpuNoise } from '../harness/gpu-noise.ts';

const { check, done } = checker();
let gpuNote = '';
// two painted frames: what a click or a resize lays out has been laid out
const frames = (pg) => pg.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

// worlds: the page joins `tour`, and joining never founds a world (an unfounded one stays on the splash)
const world = await ownedWorld({ env: { SKIP_OPT_SWEEP: '1' }, worlds: ['tour'] });
const { browser, close } = await launchBrowser();

// only `id` on screen: every other frame hidden
const solo = (pg, id) => pg.evaluate(async (id) => {
  const F = await import('/lib/ui/windows.js');
  for (const f of F.allFrames()) if (f.visible && f.id !== id && f.el?.dataset.frame !== id) f.hide();
  const f = F.getFrame(id); f?.show(); return !!f;
}, id);

// the layout facts of one tabbed frame
const tabState = (pg, frameId, paneSel, tabSel) => pg.evaluate(({ frameId, paneSel, tabSel }) => {
  const fr = document.querySelector(`.frame[data-frame="${frameId}"]`);
  const r = fr.getBoundingClientRect();
  const strip = fr.querySelector(tabSel)?.parentNode; const on = fr.querySelector(`${tabSel}.on`);
  const sr = strip?.getBoundingClientRect(), tr = on?.getBoundingClientRect();
  // anything in the open pane poking past the pane's right edge (a control clipped or a sideways scroll)
  const open = fr.querySelector(`${paneSel}.open`);
  const pr = (fr.querySelector('.stack') ?? open)?.getBoundingClientRect();   // the scroller's edge: a pane wider than it is itself the overflow
  const scan = fr.querySelector('.stack') ?? open;
  const wide = scan ? [...scan.querySelectorAll('*')].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.right > pr.right + 1.5 && getComputedStyle(e).position !== 'fixed'; })
    .slice(0, 3).map((e) => `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}${e.title ? `[${e.title}]` : ''}:${Math.round(e.getBoundingClientRect().right - pr.right)}px`) : [];
  const sc = fr.querySelector('.stack') ?? open;
  if (sc && sc.scrollWidth - sc.clientWidth > 1 && !wide.length) {   // name the cause even when it has no box of its own
    const sr2 = sc.getBoundingClientRect();
    for (const e of sc.querySelectorAll('*')) { const b = e.getBoundingClientRect(); if (b.right > sr2.right + 1.5) { wide.push(`${e.tagName.toLowerCase()}.${[...e.classList].join('.')}(w${Math.round(b.width)}):${Math.round(b.right - sr2.right)}px`); if (wide.length > 3) break; } }
  }
  // every tab reachable: the point at its centre hits the tab, not something laid over it
  const covered = [...fr.querySelectorAll(tabSel)].filter((t) => { const b = t.getBoundingClientRect(); if (!b.width) return false;
    const cx = Math.min(Math.max(b.left + b.width / 2, sr.left + 2), sr.right - 2); if (cx < b.left || cx > b.right) return false;   // scrolled out of the strip: not a cover
    const hit = document.elementFromPoint(cx, b.top + b.height / 2); return !(hit && (hit === t || t.contains(hit))); })
    .map((t) => { const b = t.getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return `${t.id || t.dataset.tab} under ${hit?.id || hit?.className || hit?.tagName}`; });
  return { frame: [r.left, r.top, r.right, r.bottom].map(Math.round), vw: innerWidth, vh: innerHeight,
    tabIn: !!(sr && tr && tr.left >= sr.left - 1 && tr.right <= sr.right + 1), wide, covered, hscroll: sc ? sc.scrollWidth - sc.clientWidth : 0, fit: strip?.dataset.fit ?? null };
}, { frameId, paneSel, tabSel });

const judge = (label, s) => {
  check(`${label}: the frame is on screen`, s.frame[0] >= -1 && s.frame[1] >= -1 && s.frame[2] <= s.vw + 1 && s.frame[3] <= s.vh + 1, JSON.stringify(s.frame));
  check(`${label}: the chosen tab is inside the strip's visible width (fit: ${s.fit || 'full'})`, s.tabIn);
  check(`${label}: no tab is covered by other HUD (its centre hits the tab)`, s.covered.length === 0, JSON.stringify(s.covered));
  check(`${label}: nothing in the pane is wider than the pane`, s.wide.length === 0 && s.hscroll <= 1, JSON.stringify({ wide: s.wide, hscroll: s.hscroll }));
};
// a lost device's urgent notice opens over the tabs by itself: folded, as a user would, before a tab is judged (probe-harness)
let stopFolds = 0;
const unveil = async (pg) => { if (await foldGpuStop(pg)) { stopFolds++; await frames(pg); } };
const click = (pg, sel) => pg.click(sel, { timeout: 3000 }).catch(() => pg.evaluate((s) => document.querySelector(s).click(), sel));

try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await ctx.addInitScript(SKY_GUARD);   // the sky guard
  const pg = await ctx.newPage();
  const errs = [];
  pg.on('pageerror', (e) => errs.push(e.message));
  pg.on('dialog', (d) => d.dismiss().catch(() => {}));
  await pg.goto(`${world.origin}/?world=tour&name=tourphone&key=${world.key}&lite=0`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => document.getElementById('splash')?.classList.contains('gone') && !!globalThis.EW?.me?.(), null, { timeout: 120000 });
  await until('the panels are built', () => pg.evaluate(() => !!document.querySelector('.frame[data-frame="world"] .sec-tabs .pf-tab') && !!document.querySelector('.dbg-tabs .pf-tab')), { ms: 15000 });
  await pg.evaluate(() => { document.getElementById('toasts')?.replaceChildren(); });   // a toast is not the subject

  // ---- world + settings
  for (const host of ['world', 'settings']) {
    await solo(pg, host); await frames(pg); await unveil(pg);   // before the first tab's click too: the notice over a tab holds a click 3 s
    const ids = await pg.evaluate((h) => [...document.querySelectorAll(`.frame[data-frame="${h}"] .sec-tabs .pf-tab`)].map((t) => t.id.replace(/^sec-|-tab$/g, '')), host);
    check(`${host}: every section is a tab (${ids.join(' · ')})`, ids.length >= (host === 'world' ? 6 : 4) && ids.every(Boolean), ids.join());
    for (const id of ids) {
      await click(pg, `#sec-${id}-tab`);
      await tryUntil(`${host} ▸ ${id} opens`, () => pg.evaluate((id) => document.getElementById(`sec-${id}`)?.classList.contains('open') && document.getElementById(`sec-${id}-tab`)?.classList.contains('on'), id), { ms: 5000 });
      await frames(pg); await unveil(pg);
      judge(`${host} ▸ ${id}`, await tabState(pg, host, '.sec', '.sec-tabs .pf-tab'));
    }
  }

  // ---- profile tabs
  await solo(pg, 'profile'); await frames(pg);
  const ptabs = await pg.evaluate(() => [...document.querySelectorAll('.pf-tabs:not(.sec-tabs):not(.dbg-tabs) .pf-tab')].map((t) => t.dataset.tab));
  for (const t of ptabs) {
    await click(pg, `.frame[data-frame="profile"] .pf-tab[data-tab="${t}"]`);
    await tryUntil(`profile ▸ ${t} is chosen`, () => pg.evaluate((t) => document.querySelector('.frame[data-frame="profile"] .pf-tab.on')?.dataset.tab === t, t), { ms: 5000 }); await frames(pg);
    const s = await pg.evaluate((t) => { const fr = document.querySelector('.frame[data-frame="profile"]'); const r = fr.getBoundingClientRect();
      return { on: fr.querySelector('.pf-tab.on')?.dataset.tab, frame: [r.left, r.top, r.right, r.bottom].map(Math.round), vw: innerWidth, vh: innerHeight, hscroll: [...fr.querySelectorAll('*')].some((e) => e.scrollWidth - e.clientWidth > 1 && getComputedStyle(e).overflowX === 'auto' && !e.classList.contains('pf-tabs')) }; }, t);
    check(`profile ▸ ${t}: chosen, on screen, no sideways scroll`, s.on === t && s.frame[2] <= s.vw + 1 && s.frame[3] <= s.vh + 1 && s.frame[0] >= -1 && !s.hscroll, JSON.stringify(s));
  }

  // ---- debug: text tabs by job
  await solo(pg, 'debug'); await frames(pg);
  const dtabs = await pg.evaluate(() => [...document.querySelectorAll('.dbg-tabs .pf-tab')].map((t) => t.dataset.tab));
  check(`debug: text tabs by job (${dtabs.join(' · ')})`, dtabs.join() === 'physics,body,perf', dtabs.join());
  for (const t of dtabs) {
    await click(pg, `.dbg-tabs .pf-tab[data-tab="${t}"]`);
    await tryUntil(`debug ▸ ${t} is chosen`, () => pg.evaluate((t) => document.querySelector(`.dbg-tabs .pf-tab[data-tab="${t}"]`)?.classList.contains('on'), t), { ms: 5000 }); await frames(pg); await unveil(pg);
    judge(`debug ▸ ${t}`, await tabState(pg, 'debug', '.dbg-pane', '.dbg-tabs .pf-tab'));
  }
  // ---- on a desktop the resting command bar (bottom, right of chat) lies under an open panel, never over its last rows
  await pg.setViewportSize({ width: 1280, height: 720 }); await solo(pg, 'settings'); await pg.evaluate(async () => (await import('/lib/ui/windows.js')).getFrame('chat').show());
  const meet = await tryUntil('the resting command bar and Settings share a spot', () => pg.evaluate(() => { const p = document.getElementById('command-bar-pill'), a = p.getBoundingClientRect(), fr = document.querySelector('.frame[data-frame="settings"]'), b = fr.getBoundingClientRect();
    const l = Math.max(a.left, b.left), r = Math.min(a.right, b.right), t = Math.max(a.top, b.top), u = Math.min(a.bottom, b.bottom); if (r - l < 4 || u - t < 4 || getComputedStyle(p).visibility !== 'visible') return null;
    const hit = document.elementFromPoint((l + r) / 2, (t + u) / 2); return { settings: fr.contains(hit), hit: hit?.id || hit?.className }; }), { ms: 8000 });
  check('settings on a desktop: where the resting command bar meets it, Settings is on top', meet?.settings === true, JSON.stringify(meet));
  // windows-latest's headless WebGPU drops the device; three's error scopes then reject: dropped only once the page says its device is gone (gpu-noise.ts)
  const { real, gpuGone, dropped, note } = await beyondGpuNoise(errs, (x) => pg.evaluate(x)); gpuNote = note;
  check('no page errors (beyond headless GPU noise)', real.length === 0, JSON.stringify({ gpuGone, dropped, real: real.slice(0, 3) }));
  if (stopFolds) gpuNote += ` · the graphics-lost notice folded ${stopFolds}× before a tab was judged`;
  await ctx.close();
} finally {
  await close(); await world.close();
}
done(gpuNote);

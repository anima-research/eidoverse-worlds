// gate: lane=browser
// capnotice-probe — the status strip (status-chips.js) in the real client: the visit's notices are small CHIPS on the
// ∃'s status line, past the mic/ear glyphs, not a card over the world. A graphics-reset chip is seeded the way a real
// recovery leaves it (sessionStorage, read once by the next boot); the governor's quality-reduced chip is posted as the
// governor posts it (REDUCED_CHIP: lod-client-test holds when). One desktop boot and one reload (12-06: it was four boots and ~4 min; the phone and
// top-rail boots were cut, see below).
//   bun test/client/cap-notice-probe.mjs [--shots <dir>]
// What must hold, desktop 1280x720:
//   the 'WebGL 2' chip shows exactly when the page runs WebGL (headless Linux and macOS: amber, small, its text folded
//   away; windows-latest boots WebGPU: no such chip); the graphics chip is red and shows its count (×2);
//   the strip sits on the ∃'s row, right of the glyphs, overlapping none of the rail/glyphs/action bar;
//   a third chip (reduced detail) and all three still clear of the rail and glyphs;
//   on WebGL, the WebGL 2 chip opens capnotice's own copy, and its "don’t show again" holds across the reload;
//   a click opens the full text under the chip, inside the viewport, with "got it" / "don’t show again";
//   Esc folds the popover and nothing else (the panels stay); "got it" folds it and the chip stays;
//   the ∃ menu opens over the strip, on top wherever they meet;
//   "don’t show again" removes the chip and remembers it (ew-capnotice-dismissed) across a reload: a recovery seeded
//   again before it shows no chip.
// windows-latest's headless WebGPU drops the device after boot, and that real loss on top of the seeded ones takes the
// graphics chip away (gpu-lost.js's stop rule) and opens the urgent 'graphics lost' notice in its place. The rows that need the chip are then n/a, never a pass, and only when
// the page says its device is gone AND the row's own precondition is missing (no chip, no strip, no reseed: checker's
// lost, gpu-noise.ts lostVerdict). A row whose precondition held is red as ever, and so is any step that throws.
// Cut 12-06 (wall time: two more boots, ~2 min): the phone rows (three chips clear of the rail at 390x844, the popover
// inside a phone's viewport) and the rail welded to the top edge (the strip runs down the ∃'s column); the governor's shed
// and lift (lod-client-test holds both on the real governor); a reload with no new recovery (gpulost-test: the reason is
// taken once).
import { launchBrowser, ownedWorld, checker } from '../harness/probe-harness.mjs';
import { SKY_GUARD } from '../harness/sky-guard.mjs';
import { until, tryUntil } from '../gate/wait.ts';
import { askGpuGone, beyondGpuNoise } from '../harness/gpu-noise.ts';
import { mkdirSync } from 'node:fs';
const { check, na, lost, done } = checker();
let gpuNote = '';
const shotDir = (() => { const i = process.argv.indexOf('--shots'); return i > 0 ? process.argv[i + 1] : null; })();
if (shotDir) mkdirSync(shotDir, { recursive: true });
const world = await ownedWorld({ worlds: ['capnotice'], env: { SKIP_OPT_SWEEP: '1' } });   // the page joins capnotice: joining never founds it
const { browser, close } = await launchBrowser();

const chip = (pg, id) => pg.evaluate((i) => { const c = document.getElementById(`stchip-${i}`); if (!c) return null; const r = c.getBoundingClientRect();
  return { label: c.textContent.trim(), level: c.dataset.level, w: r.width, h: r.height, l: r.left, t: r.top, b: r.bottom }; }, id);
const popState = (pg) => pg.evaluate(() => { const p = document.getElementById('stpop'); if (!p) return null; const r = p.getBoundingClientRect();
  return { hidden: p.hidden, text: p.textContent, l: r.left, t: r.top, r: r.right, b: r.bottom, inView: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight }; });
const box = (pg, sel) => pg.evaluate((s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect();
  const cs = getComputedStyle(e); if (!r.width || cs.display === 'none' || e.hidden) return null;
  return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }, sel);
// where box `m` (the open ∃ menu) overlaps `sel`, the topmost element at the overlap's centre belongs to the menu
const onTop = (pg, m, sel) => pg.evaluate(([m, sel]) => {
  const o = document.querySelector(sel)?.getBoundingClientRect(); if (!o || !o.width) return true;
  const l = Math.max(m.l, o.left), r = Math.min(m.r, o.right), t = Math.max(m.t, o.top), b = Math.min(m.b, o.bottom);
  if (l >= r || t >= b) return true;
  return !!document.elementFromPoint((l + r) / 2, (t + b) / 2)?.closest('#main-menu, #main-menu-sub');
}, [m, sel]);
// a button by its words, clicked with the mouse (cdp-pw's selectors are querySelector's: no playwright :has-text)
const clickText = async (pg, sel, text) => {
  const at = await pg.evaluate(([s, t]) => { const e = [...document.querySelectorAll(s)].find((b) => b.textContent.includes(t)); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, [sel, text]);
  if (!at) throw new Error(`no ${sel} saying "${text}"`);
  await pg.mouse.click(at.x, at.y);
};
const shot = async (pg, file) => { if (shotDir) await pg.screenshot({ path: `${shotDir}/${file}` }); };
// a chip overlapping any fixed chrome on the ∃'s line
const clash = (pg) => pg.evaluate(() => {
  const s = document.getElementById('hudstatus')?.getBoundingClientRect(); if (!s?.width) return ['no strip'];
  const out = [];
  for (const sel of ['#dock', '#micbtn', '#earbtn', '#xrbtn', '.frame[data-frame="actions"]']) {
    const e = document.querySelector(sel); if (!e || getComputedStyle(e).display === 'none') continue;
    const g = e.getBoundingClientRect(); if (!g.width) continue;
    if (s.left < g.right && s.right > g.left && s.top < g.bottom && s.bottom > g.top) out.push(sel);
  }
  if (s.left < 0 || s.right > innerWidth || s.top < 0 || s.bottom > innerHeight) out.push('off-screen');
  return out;
});
const menuBox = (pg) => pg.evaluate(() => { const m = document.getElementById('main-menu'); const r = m.getBoundingClientRect(); const tab = m.querySelector(':scope > .fr-head')?.offsetHeight ?? 0;
  return { l: r.left, r: r.right, t: r.top - tab, b: r.bottom, hidden: m.hidden }; });
const popOpen = (pg) => tryUntil('the chip popover opens', async () => { const p = await popState(pg); return p && !p.hidden ? p : null; }, { ms: 3000 });
const popShut = (pg) => tryUntil('the chip popover folds', async () => (await popState(pg))?.hidden === true, { ms: 3000 });
const frames = (pg) => pg.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));   // two painted frames

let gone = async () => false;   // set once the page exists: askGpuGone on it
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  // THE SKY GUARD, before any module reads localStorage (sky.js): a cloudy sky bakes on the CPU in headless and has frozen the host
  await ctx.addInitScript(SKY_GUARD);
  // a real recovery leaves the reason (read once by the next boot) and the recent losses: seeded once per `probe-seed`
  // value, so the reload below can seed a second recovery on purpose
  await ctx.addInitScript(() => { try { const want = localStorage.getItem('probe-seed') ?? '1'; if (sessionStorage.getItem('probe-seeded') !== want) { sessionStorage.setItem('probe-seeded', want);
    sessionStorage.setItem('ew-gpu-recovered', 'webgl context lost'); sessionStorage.setItem('ew-gpu-lost', JSON.stringify([Date.now() - 90000, Date.now() - 20000])); } } catch {} });
  const pg = await ctx.newPage();
  const errs = [];
  pg.on('pageerror', (e) => errs.push(e.message));
  await pg.goto(`${world.origin}/?world=capnotice&name=capdesk&key=${world.key}&lite=0`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => document.getElementById('splash')?.classList.contains('gone') && !!globalThis.EW?.me?.(), null, { timeout: 120000 });
  // windows-latest's headless WebGPU drops the device ~0.4 s after boot, and a real loss on top of the seeded ones is
  // gpu-lost.js's stop rule: takeGpuRecovered gives nothing once the loss has fired, or the stop clears the chip for its
  // own 'graphics lost' chip. So the wait ends on the chip, or on the page saying its device is gone; every row that
  // needs the chip is then n/a (checker's lost) only while the chip is missing, never a pass; a live device's is red.
  gone = () => askGpuGone((x) => pg.evaluate(x));
  const up = await until('the graphics chip is up and the strip laid out, or the page lost its graphics device',
    async () => ((await chip(pg, 'gpu-recovered')) && (await box(pg, '#hudstatus')) ? 'chip' : (await gone()) ? 'gone' : null), { ms: 15000 });
  const backend = await pg.evaluate(async () => (await import('/lib/core.js')).backendName());
  const web = await chip(pg, 'webgl'), gpu = await chip(pg, 'gpu-recovered');
  console.log('  ·', JSON.stringify({ backend, web, gpu }));
  check(`the WebGL 2 note is a chip exactly when the page runs WebGL (here: ${backend}); on WebGL a small amber chip (≤ 140×32), not a card`,
    backend === 'webgl' ? !!web && web.label === 'WebGL 2' && web.level === 'attn' && web.w <= 140 && web.h <= 32 && !(await pg.$('.capnotice:not(#lite-banner)')) : web === null, JSON.stringify({ backend, web }));
  // #stpop exists only once a chip is posted, and the one notice that opens by itself is the urgent 'graphics lost' (cap-notice.js
  // ESSENTIAL: gpu-stop, posted when a real loss on top of the seeded ones hits gpu-lost.js's stop rule). Either is n/a only
  // when the page lost its device; any other open popover is red
  const pop = await popState(pg), stopOpen = !!pop && !pop.hidden && !!(await chip(pg, 'gpu-stop')) && /^Graphics lost again/.test(pop.text);
  await lost('…every chip\'s text folded away until asked', pop?.hidden === true, JSON.stringify({ pop }), async () => (pop === null || stopOpen) && await gone());
  await lost('the graphics-reset chip is RED and shows the count gpulost recorded (×2)', gpu && gpu.level === 'err' && gpu.label === 'graphics reset ×2', JSON.stringify({ up, gpu }), async () => gpu === null && await gone());
  const hud = await box(pg, '#menu-button'), strip = await box(pg, '#hudstatus'), ear = await box(pg, '#earbtn'), mic = await box(pg, '#micbtn');
  await lost('the strip sits on the ∃’s row: its first line’s centre is the ∃’s', hud && strip && gpu && Math.abs((gpu.t + gpu.b) / 2 - (hud.t + hud.b) / 2) <= 1.5, JSON.stringify({ hud, strip, gpu }), async () => gpu === null && await gone());
  await lost('…past the mic/ear glyphs', strip && strip.l >= Math.max(ear?.r ?? 0, mic?.r ?? 0), JSON.stringify({ strip, ear, mic }), async () => !strip && await gone());
  const cl0 = await clash(pg);   // no strip at all is n/a only when the page lost its device (no chip to lay out); any clash is red
  await lost('…overlapping none of the rail, the glyphs or the action bar', cl0.length === 0, JSON.stringify(cl0), async () => cl0.join() === 'no strip' && await gone());

  // a third chip: the general "shaders simplified" chip fed by governor/sky/budget cuts (lod-client-test holds when)
  const actBefore = await box(pg, '.frame[data-frame="actions"]');
  await pg.evaluate(async () => { const { reportSimplified } = await import('/lib/ui/graphics-notice.js'); reportSimplified('gov:lod', { what: 'distant objects', why: 'frame budget' }); });
  await until('the shaders-simplified chip is up', () => chip(pg, 'simplified'), { ms: 3000 });
  await frames(pg);
  const actAfter = await box(pg, '.frame[data-frame="actions"]');
  check('three chips (shaders simplified the third): every chip still clear of the rail, glyphs and action bar, and the action bar did not move',
    (await clash(pg)).length === 0 && (!actBefore || !actAfter || Math.abs(actBefore.l - actAfter.l) <= 1), JSON.stringify({ clash: await clash(pg), actBefore, actAfter }));
  // crowd the strip past the action-bar gap on every font: chips shrink to compact icons without moving the action bar
  await pg.evaluate(async () => { const { statusChip } = await import('/lib/ui/status-chips.js'); statusChip({ id: 'crowd-test', label: 'Can’t connect, still trying…' }); });
  await frames(pg);
  const crowded = await pg.evaluate(() => {
    const s = document.getElementById('hudstatus');
    const lbl = document.querySelector('#stchip-crowd-test .st-label');
    return { compact: !!s?.classList.contains('compact'), labelHidden: lbl ? getComputedStyle(lbl).display === 'none' : false };
  });
  const actCrowded = await box(pg, '.frame[data-frame="actions"]');
  check('crowded strip at 1280px shrinks to compact icons clear of the action bar without moving the bar',
    crowded.compact && crowded.labelHidden && (await clash(pg)).length === 0 && (!actBefore || !actCrowded || Math.abs(actBefore.l - actCrowded.l) <= 1),
    JSON.stringify({ crowded, clash: await clash(pg), actBefore, actCrowded }));
  await pg.evaluate(async () => { const { clearStatusChip } = await import('/lib/ui/status-chips.js'); clearStatusChip('crowd-test'); });
  await frames(pg);
  await pg.mouse.move(640, 500);
  await shot(pg, '10-status-chips-1280x720.png');

  const framesOpen = () => pg.evaluate(() => [...document.querySelectorAll('.frame')].filter((f) => getComputedStyle(f).display !== 'none').length);
  // the graphics-reset chip's own rows: with no chip to click they are red, or n/a once the page lost its device
  const ROWS1 = ['a click opens the full text with "got it" and "don’t show again", inside the viewport', '…anchored to its chip: just under it, left edges aligned',
    'Esc folds the popover — and only that (the panels stay open)', '"got it" folds it; the chip stays for the visit'];
  if (await chip(pg, 'gpu-recovered')) {
    await pg.click('#stchip-gpu-recovered');
    const p1 = await popOpen(pg), gc = await chip(pg, 'gpu-recovered');
    check('a click opens the full text with "got it" and "don’t show again", inside the viewport',
      p1 && /dropped this page's graphics/.test(p1.text) && /got it/.test(p1.text) && /show again/.test(p1.text) && p1.inView, JSON.stringify(p1));
    check('…anchored to its chip: just under it, left edges aligned', p1 && gc && p1.t >= gc.b && p1.t - gc.b <= 10 && Math.abs(p1.l - gc.l) <= 1, JSON.stringify({ p1, gc }));
    await shot(pg, '11-chip-popover.png');
    const before = await framesOpen();
    await pg.keyboard.press('Escape');
    const folded = await popShut(pg);
    await frames(pg);   // anything else Esc would have closed has had its frames
    check('Esc folds the popover — and only that (the panels stay open)', !!folded && (await framesOpen()) === before && before > 0, JSON.stringify({ before, after: await framesOpen() }));
    await pg.click('#stchip-gpu-recovered'); await popOpen(pg);
    await clickText(pg, '#stpop button', 'got it');
    check('"got it" folds it; the chip stays for the visit', !!(await popShut(pg)) && !!(await chip(pg, 'gpu-recovered')));
  } else for (const row of ROWS1) await lost(row, false, 'no graphics-reset chip to click', gone);   // the precondition (no chip) is this branch

  await pg.evaluate(async () => (await import('/lib/ui/graphics-notice.js')).clearSimplified('gov:lod'));

  // the WebGL 2 chip's own words (windows-latest boots WebGPU: no chip there)
  const onWebGL = backend === 'webgl';
  if (onWebGL) {
    await pg.click('#stchip-webgl');
    const pw = await popOpen(pg), { WEBGL } = await pg.evaluate(async () => ({ WEBGL: (await import('/lib/ui/cap-notice.js')).WEBGL }));
    check('the WebGL 2 chip opens capnotice\'s copy (WebGL 2 instead of WebGPU) with "got it" and "don’t show again"',
      pw && pw.text.includes(WEBGL.title) && pw.text.includes(WEBGL.body) && /instead of WebGPU/.test(pw.text) && /got it/.test(pw.text) && /show again/.test(pw.text), JSON.stringify({ pw, WEBGL }));
    await clickText(pg, '#stpop button', 'got it'); await popShut(pg);
  } else na('the WebGL 2 chip opens capnotice\'s copy', `the page runs ${backend}: no WebGL chip`);

  // the ∃ menu opens over the strip — with the panels put away (Tab: windows.js panelsToggle; the probe pressed Esc
  // here before 12-06, which no longer puts them away), so its default spot beside the rail is free and no frame-dodge
  // moves it anyway
  const shownBefore = await framesOpen();
  await pg.mouse.click(900, 300); await pg.keyboard.press('Tab');
  await until('Tab puts the panels away', async () => (await framesOpen()) < shownBefore, { ms: 3000 });
  await pg.click('#menu-button');
  const menu = await until('the ∃ menu opens', async () => { const m = await menuBox(pg); return m.hidden ? null : m; }, { ms: 3000 });
  console.log('  · menu', JSON.stringify(menu));
  // the ∃ menu is a dropdown that opens OVER the ∃'s row (owner, 10-01: "over the mic/headphones/vr visor icons"): where
  // it meets the chips it is the thing on top
  const stripM = await box(pg, '#hudstatus');   // no strip: nothing to be on top of, so not a pass (n/a once the device is gone)
  await lost('the ∃ menu opens over the chips — on top wherever they meet', !!stripM && await onTop(pg, menu, '#hudstatus'), JSON.stringify({ menu, strip: stripM }), async () => !stripM && await gone());
  await pg.click('#menu-button');
  await until('the ∃ menu closes', async () => (await menuBox(pg)).hidden, { ms: 3000 });
  await pg.keyboard.press('Tab');   // the panels come back
  await until('Tab brings the panels back', async () => (await framesOpen()) === shownBefore, { ms: 3000 });

  if (onWebGL) {
    await pg.click('#stchip-webgl'); await popOpen(pg);
    await clickText(pg, '#stpop button', 'show again');
    check('"don’t show again" on the WebGL 2 chip removes it and remembers it', !!(await tryUntil('the WebGL chip goes and is remembered', () => pg.evaluate(() => !document.getElementById('stchip-webgl')
      && JSON.parse(localStorage.getItem('ew-capnotice-dismissed') || '[]').includes('webgl')), { ms: 3000 })));
  }
  // don't show again: gone for good, under the card's old key; a recovery seeded again before the reload shows nothing
  let stored = null;
  if (await chip(pg, 'gpu-recovered')) {
    await pg.click('#stchip-gpu-recovered'); await popOpen(pg);
    await clickText(pg, '#stpop button', 'show again');
    stored = await tryUntil('the chip goes and the choice is stored', () => pg.evaluate(() => !document.getElementById('stchip-gpu-recovered')
      && JSON.parse(localStorage.getItem('ew-capnotice-dismissed') || '[]').includes('gpu-recovered')), { ms: 3000 });
  }
  // the reload's row needs this dismissal: no chip to dismiss (the page lost its device) takes that row too
  const dismissedLost = stored === null && await gone();
  await lost('"don’t show again" removes the chip and remembers it (ew-capnotice-dismissed)', !!stored, stored === null ? 'no graphics-reset chip to click' : '', async () => dismissedLost);
  await pg.evaluate(() => localStorage.setItem('probe-seed', '2'));
  await pg.reload({ waitUntil: 'domcontentloaded' });
  await pg.waitForFunction(() => document.getElementById('splash')?.classList.contains('gone') && !!globalThis.EW?.me?.(), null, { timeout: 120000 });
  // the control that the reload really seeded a second recovery, and that capnotice has read it: initCapNotice's
  // takeGpuRecovered clears the key, in the same call that would show the chip
  const reseeded = await tryUntil('capnotice read the second recovery', () => pg.evaluate(() => sessionStorage.getItem('probe-seeded') === '2' && sessionStorage.getItem('ew-gpu-recovered') === null), { ms: 15000 });
  await frames(pg);
  if (onWebGL) check('…across the reload the WebGL page shows no WebGL 2 chip', !(await chip(pg, 'webgl')));
  // it holds only after a real dismissal; n/a when there was none to make (dismissedLost), or a loss before initCapNotice left
  // the seeded reason untaken (takeGpuRecovered gives nothing once the loss fired)
  await lost('…across a reload: a second recovery, seeded before it, shows no graphics chip', !!stored && !!reseeded && !(await chip(pg, 'gpu-recovered')),
    JSON.stringify({ stored: !!stored, reseeded: reseeded ?? null, chip: await chip(pg, 'gpu-recovered') }), async () => dismissedLost || (!reseeded && await gone()));
  // a socket that is refused or lost leaves a world that looks fine: the page says so in words, past a short drop, and stops once it's in
  await pg.evaluate(async () => { const { net } = await import('/lib/net.js'); globalThis.__realWS = WebSocket;
    globalThis.WebSocket = class { constructor() { this.readyState = 3; setTimeout(() => this.onclose?.({ code: 1006, reason: '', target: this }), 20); } send() {} close() {} };
    net.ws.close();
    let first = null; const w = setInterval(() => { first ??= net.downSince;
      if (document.getElementById('stchip-offline')) { clearInterval(w); globalThis.__offline = { waited: performance.now() - first, sameClock: net.downSince === first }; } }, 20); });
  // steps, not claims: a loaded host can take many seconds to see the close, and the row below times the chip in the page's own clock
  await until('the page is redialling', () => pg.evaluate(() => import('/lib/net.js').then(({ net }) => { if (net.status !== 'retrying') throw new Error(`net is ${net.status}, socket ${net.ws?.readyState}`); return true; })), { ms: 45000 });
  const off = await tryUntil('the offline chip is up', () => chip(pg, 'offline'), { ms: 30000 });
  await frames(pg);
  const clock = await pg.evaluate(() => globalThis.__offline ?? null);   // counted from the first drop, not from the latest failed dial (no upper bound: a loaded host paints late)
  check('refused at the socket: after 5 s, not sooner, a red "Can’t connect, still trying…", clear of the rail and glyphs',
    clock?.waited >= 5000 && clock.sameClock && off?.level === 'err' && off.label === 'Can’t connect, still trying…' && (await clash(pg)).length === 0, JSON.stringify({ clock, off, clash: await clash(pg) }));
  await shot(pg, 'offline.png');
  await pg.evaluate(() => { globalThis.WebSocket = globalThis.__realWS; });
  check('…and it goes by itself once the page is back in the world', !!(await tryUntil('live again, chip gone', () => pg.evaluate(() => import('/lib/net.js').then((m) => m.net.status === 'live' && !document.getElementById('stchip-offline'))), { ms: 60000 })));
  const { real, gpuGone, dropped, note } = await beyondGpuNoise(errs, (x) => pg.evaluate(x)); gpuNote = note;   // the headless GPU noise, dropped only once the device is gone
  check('no page errors (beyond headless GPU noise)', real.length === 0, JSON.stringify({ gpuGone, dropped, real: real.slice(0, 3) }));
  await ctx.close();
} catch (e) { check('probe ran', false, e.stack ?? e.message); }   // always red, as render-real's catch: a step that threw is never excused
finally { try { await close(); } catch {} try { await world.close(); } catch {} }
done(gpuNote);

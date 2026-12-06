// capnotice-probe — the status strip (statuschips.js) in the real client: the visit's notices are small CHIPS on the
// ∃'s status line, past the mic/ear glyphs, not a card over the world. A graphics-reset chip is seeded the way a real
// recovery leaves it (sessionStorage, read once by the next boot); the governor's quality-reduced chip is driven through
// the governor's own 1 Hz input. One desktop boot and one reload (12-06: it was four boots and ~4 min; the phone and
// top-rail boots were cut, see below).
//   bun test/client/capnotice-probe.mjs [--shots <dir>]
// What must hold, desktop 1280x720:
//   the 'WebGL 2' chip shows exactly when the page runs WebGL (headless Linux and macOS: amber, small, its text folded
//   away; windows-latest boots WebGPU: no such chip); the graphics chip is red and shows its count (×2);
//   the strip sits on the ∃'s row, right of the glyphs, overlapping none of the rail/glyphs/action bar;
//   slow seconds → a 'reduced detail' chip, and three chips still clear of the rail and glyphs;
//   a click opens the full text under the chip, inside the viewport, with "got it" / "don’t show again";
//   Esc folds the popover and nothing else (the panels stay); "got it" folds it and the chip stays;
//   the ∃ menu opens over the strip, on top wherever they meet;
//   "don’t show again" removes the chip and remembers it (ew-capnotice-dismissed) across a reload: a recovery seeded
//   again before it shows no chip.
// Cut 12-06 (wall time: two more boots, ~2 min): the phone rows (three chips clear of the rail at 390x844, the popover
// inside a phone's viewport) and the rail welded to the top edge (the strip runs down the ∃'s column); and the lift
// (smooth seconds clear the reduced-detail chip: lod-client-test holds it on the real governor).
import { launchBrowser, ownedWorld, checker } from '../harness/probe-harness.mjs';
import { until, tryUntil } from '../gate/wait.ts';
import { mkdirSync } from 'node:fs';
const { check, done } = checker();
const shotDir = (() => { const i = process.argv.indexOf('--shots'); return i > 0 ? process.argv[i + 1] : null; })();
if (shotDir) mkdirSync(shotDir, { recursive: true });
const world = await ownedWorld({ worlds: ['capnotice'], env: { SKIP_OPT_SWEEP: '1' } });   // the page joins capnotice: joining never founds it
// Windows: windows-latest gives a page no WebGL 2, so the client boots on WebGPU there (#447 moves this into launchBrowser)
const { browser, close } = await launchBrowser({ args: process.platform === 'win32' ? ['--enable-unsafe-webgpu'] : [] });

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
  return !!document.elementFromPoint((l + r) / 2, (t + b) / 2)?.closest('#emenu, #emenu-sub');
}, [m, sel]);
// a button by its words, clicked with the mouse (cdp-pw's selectors are querySelector's: no playwright :has-text)
const clickText = async (pg, sel, text) => {
  const at = await pg.evaluate(([s, t]) => { const e = [...document.querySelectorAll(s)].find((b) => b.textContent.includes(t)); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, [sel, text]);
  if (!at) throw new Error(`no ${sel} saying "${text}"`);
  await pg.mouse.click(at.x, at.y);
};
const shot = async (pg, file) => { if (shotDir) await pg.screenshot({ path: `${shotDir}/${file}` }); };
// the governor's own input, synchronously so the real 1 Hz pulse can't interleave
const drive = (pg, fps, n) => pg.evaluate(async ({ fps, n }) => { const G = await import('/lib/render/governor.js'); for (let i = 0; i < n; i++) G.governPerformance(fps); }, { fps, n });
const shedOn = (pg) => pg.evaluate(async () => (await import('/lib/realize/models.js')).modelQuality.shed);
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
const menuBox = (pg) => pg.evaluate(() => { const m = document.getElementById('emenu'); const r = m.getBoundingClientRect(); const tab = m.querySelector(':scope > .fr-head')?.offsetHeight ?? 0;
  return { l: r.left, r: r.right, t: r.top - tab, b: r.bottom, hidden: m.hidden }; });
const popOpen = (pg) => tryUntil('the chip popover opens', async () => { const p = await popState(pg); return p && !p.hidden ? p : null; }, { ms: 3000 });
const popShut = (pg) => tryUntil('the chip popover folds', async () => (await popState(pg))?.hidden === true, { ms: 3000 });
const frames = (pg) => pg.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));   // two painted frames

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  // THE SKY GUARD, before any module reads localStorage (sky.js): a cloudy sky bakes on the CPU in headless and has frozen the host
  await ctx.addInitScript(() => { try { localStorage.setItem('ew-cloud-quality', 'off'); } catch {} });
  // a real recovery leaves the reason (read once by the next boot) and the recent losses: seeded once per `probe-seed`
  // value, so the reload below can seed a second recovery on purpose
  await ctx.addInitScript(() => { try { const want = localStorage.getItem('probe-seed') ?? '1'; if (sessionStorage.getItem('probe-seeded') !== want) { sessionStorage.setItem('probe-seeded', want);
    sessionStorage.setItem('ew-gpu-recovered', 'webgl context lost'); sessionStorage.setItem('ew-gpu-lost', JSON.stringify([Date.now() - 90000, Date.now() - 20000])); } } catch {} });
  const pg = await ctx.newPage();
  const errs = [];
  pg.on('pageerror', (e) => errs.push(e.message));
  await pg.goto(`${world.origin}/?world=capnotice&name=capdesk&key=${world.key}&lite=0`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => document.getElementById('splash')?.classList.contains('gone') && !!globalThis.EW?.me?.(), null, { timeout: 120000 });
  await until('the graphics chip is up and the strip laid out', async () => (await chip(pg, 'gpu-recovered')) && (await box(pg, '#hudstatus')), { ms: 15000 });
  const backend = await pg.evaluate(async () => (await import('/lib/core.js')).backendName());
  const web = await chip(pg, 'webgl'), gpu = await chip(pg, 'gpu-recovered');
  console.log('  ·', JSON.stringify({ backend, web, gpu }));
  check(`the WebGL 2 note is a chip exactly when the page runs WebGL (here: ${backend}); on WebGL a small amber chip (≤ 140×32), not a card`,
    backend === 'webgl' ? !!web && web.label === 'WebGL 2' && web.level === 'attn' && web.w <= 140 && web.h <= 32 && !(await pg.$('.capnotice:not(#lite-banner)')) : web === null, JSON.stringify({ backend, web }));
  check('…every chip\'s text folded away until asked', (await popState(pg))?.hidden === true);
  check('the graphics-reset chip is RED and shows the count gpulost recorded (×2)', gpu && gpu.level === 'err' && gpu.label === 'graphics reset ×2', JSON.stringify(gpu));
  const hud = await box(pg, '#hud'), strip = await box(pg, '#hudstatus'), ear = await box(pg, '#earbtn'), mic = await box(pg, '#micbtn');
  check('the strip sits on the ∃’s row: its first line’s centre is the ∃’s', hud && strip && gpu && Math.abs((gpu.t + gpu.b) / 2 - (hud.t + hud.b) / 2) <= 1.5, JSON.stringify({ hud, strip, gpu }));
  check('…past the mic/ear glyphs', strip && strip.l >= Math.max(ear?.r ?? 0, mic?.r ?? 0), JSON.stringify({ strip, ear, mic }));
  check('…overlapping none of the rail, the glyphs or the action bar', (await clash(pg)).length === 0, JSON.stringify(await clash(pg)));

  // QUALITY REDUCED: a state, not an event — slow seconds post it, smooth ones lift it. The real 1 Hz pulse is paused
  // while the probe feeds the governor its seconds (headless is slow: it would shed again between them)
  const pulse = (on) => pg.evaluate(async (on) => (await import('/lib/render/frameloop.js')).setSystemEnabled('pulse', on), on);
  await pulse(false);
  await tryUntil('slow seconds shed model detail', async () => { await drive(pg, 10, 4); return shedOn(pg); }, { ms: 15000 });
  const red = await tryUntil('the reduced-detail chip is up', () => chip(pg, 'quality-reduced'), { ms: 3000 });
  check('slow seconds: the governor sheds model detail and a "reduced detail" caveat chip appears', (await shedOn(pg)) && red?.level === 'attn' && red?.label === 'reduced detail', JSON.stringify(red));
  check('…and no "distant objects reduced" toast', !(await pg.evaluate(() => [...document.querySelectorAll('.toast')].some((t) => /distant objects/.test(t.textContent)))));
  check('every chip still clear of the rail, glyphs and action bar', (await clash(pg)).length === 0, JSON.stringify(await clash(pg)));
  await pg.mouse.move(640, 500);
  await shot(pg, '10-status-chips-1280x720.png');

  await pg.click('#stchip-gpu-recovered');
  const p1 = await popOpen(pg), gc = await chip(pg, 'gpu-recovered');
  check('a click opens the full text with "got it" and "don’t show again", inside the viewport',
    p1 && /dropped this page's graphics/.test(p1.text) && /got it/.test(p1.text) && /show again/.test(p1.text) && p1.inView, JSON.stringify(p1));
  check('…anchored to its chip: just under it, left edges aligned', p1 && gc && p1.t >= gc.b && p1.t - gc.b <= 10 && Math.abs(p1.l - gc.l) <= 1, JSON.stringify({ p1, gc }));
  await shot(pg, '11-chip-popover.png');
  const framesOpen = () => pg.evaluate(() => [...document.querySelectorAll('.frame')].filter((f) => getComputedStyle(f).display !== 'none').length);
  const before = await framesOpen();
  await pg.keyboard.press('Escape');
  const folded = await popShut(pg);
  await frames(pg);   // anything else Esc would have closed has had its frames
  check('Esc folds the popover — and only that (the panels stay open)', !!folded && (await framesOpen()) === before && before > 0, JSON.stringify({ before, after: await framesOpen() }));
  await pg.click('#stchip-gpu-recovered'); await popOpen(pg);
  await clickText(pg, '#stpop button', 'got it');
  check('"got it" folds it; the chip stays for the visit', !!(await popShut(pg)) && !!(await chip(pg, 'gpu-recovered')));

  // (the lift, smooth seconds clearing the chip, is lod-client-test's row: the real governor over a stub, in
  // milliseconds; here it took ~25 s of the governor's own grace, 12-06)
  await pulse(true);

  // the ∃ menu opens over the strip — with the panels put away (Tab: windows.js panelsToggle; the probe pressed Esc
  // here before 12-06, which no longer puts them away), so its default spot beside the rail is free and no frame-dodge
  // moves it anyway
  const shownBefore = await framesOpen();
  await pg.mouse.click(900, 300); await pg.keyboard.press('Tab');
  await until('Tab puts the panels away', async () => (await framesOpen()) < shownBefore, { ms: 3000 });
  await pg.click('#hud');
  const menu = await until('the ∃ menu opens', async () => { const m = await menuBox(pg); return m.hidden ? null : m; }, { ms: 3000 });
  console.log('  · menu', JSON.stringify(menu));
  // the ∃ menu is a dropdown that opens OVER the ∃'s row (owner, 10-01: "over the mic/headphones/vr visor icons"): where
  // it meets the chips it is the thing on top
  check('the ∃ menu opens over the chips — on top wherever they meet', await onTop(pg, menu, '#hudstatus'), JSON.stringify({ menu, strip: await box(pg, '#hudstatus') }));
  await pg.click('#hud');
  await until('the ∃ menu closes', async () => (await menuBox(pg)).hidden, { ms: 3000 });
  await pg.keyboard.press('Tab');   // the panels come back
  await until('Tab brings the panels back', async () => (await framesOpen()) === shownBefore, { ms: 3000 });

  // don't show again: gone for good, under the card's old key; a recovery seeded again before the reload shows nothing
  await pg.click('#stchip-gpu-recovered'); await popOpen(pg);
  await clickText(pg, '#stpop button', 'show again');
  const stored = await tryUntil('the chip goes and the choice is stored', () => pg.evaluate(() => !document.getElementById('stchip-gpu-recovered')
    && JSON.parse(localStorage.getItem('ew-capnotice-dismissed') || '[]').includes('gpu-recovered')), { ms: 3000 });
  check('"don’t show again" removes the chip and remembers it (ew-capnotice-dismissed)', !!stored);
  await pg.evaluate(() => localStorage.setItem('probe-seed', '2'));
  await pg.reload({ waitUntil: 'domcontentloaded' });
  await pg.waitForFunction(() => document.getElementById('splash')?.classList.contains('gone') && !!globalThis.EW?.me?.(), null, { timeout: 120000 });
  // the control that the reload really seeded a second recovery, and that capnotice has read it: initCapNotice's
  // takeGpuRecovered clears the key, in the same call that would show the chip
  const reseeded = await tryUntil('capnotice read the second recovery', () => pg.evaluate(() => sessionStorage.getItem('probe-seeded') === '2' && sessionStorage.getItem('ew-gpu-recovered') === null), { ms: 15000 });
  await frames(pg);
  check('…across a reload: a second recovery, seeded before it, shows no graphics chip', !!reseeded && !(await chip(pg, 'gpu-recovered')), JSON.stringify({ reseeded, chip: await chip(pg, 'gpu-recovered') }));
  check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  await ctx.close();
} catch (e) { check('probe ran', false, e.stack ?? e.message); }
finally { try { await close(); } catch {} try { await world.close(); } catch {} }
done();

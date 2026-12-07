// emenu-probe — the ∃ menu as a File-style waterfall (owner, 10-01), in the REAL client against an owned scratch world
// (probe-harness), with a real mouse and real timing. Clouds forced OFF before boot (a cloudy sky bakes on the CPU in
// headless Chromium and has frozen the host). dock-test runs the menu's logic as the real module in happy-dom; this
// holds what only a laid-out page shows. One desktop boot (12-06: it was two boots and a reload, 40 fixed waits and
// ~2 min; the rows cut then are listed at the end of this header).
//
//   bun test/client/emenu-probe.mjs [--shots <dir>]
//
// What must hold:
//   the menu hangs beside the rail (ui-menu.js anchorBeside: the rail's right edge, its top), OVER the mic/headphones
//     glyphs (on top of them); its top level reads Save world · Load world | Panels ▸ · Lite client | Log in · Help ·
//     Keys · About ▸; Save is greyed and a press says why (to the world's owner: no server save points yet);
//   Panels ▸ opens on hover beside its row, inside the viewport; a voice glyph, the lantern, a window and the owner's
//     wrench turn and turn back under a real mouse with the menu and the flyout open throughout, the highlight, the
//     stored choice and the HUD agreeing; a pin pressed while the lantern is open leaves the lantern open;
//   HUD layout mode is a switch in Panels ▸: the menu stays when it is turned on, goes on mouse-away, and the mode
//     outlives it until Esc;
//   Help opens the help sheet and the menu goes; About ▸ shows the sha /version reports; Esc closes the flyout first,
//     then the menu; a click outside dismisses it.
// Cut 12-06 for wall time: the Lite client rows (lite-banner-probe presses the same item: the centred dialog, Esc, Switch
// lands in lite and saves it); the held click on each lantern toggle (dock-test holds which rows are lantern toggles);
// the phone boot (a tap opens the menu on screen, the flyout drops below its row and scrolls, a pin taps, a tap outside
// dismisses); every pin cycled (four kinds here: a glyph, the lantern, a window, the wrench); and the reload after which every pin
// is lit as stored (a whole second boot; dock-test reads saved rail pins back at load, in its rename carry).
// Reds traced 12-06 (all the probe's, none the product's): the world was founded with no owner, so the visitor had no
// build rights (Save's press said "needs build rights", the wrench pin was dead and its click timed out; the page is
// the owner now), and the menu
// was expected at the ∃'s right + 6 px, where anchorBeside hangs it at the rail's right edge.
// --shots writes the screenshots: closed, open, Panels ▸, About ▸, layout mode.
import { launchBrowser, ownedWorld, checker } from '../harness/probe-harness.mjs';
import { until, tryUntil, pause } from '../gate/wait.ts';
import { mkdirSync } from 'node:fs';

const { check, done } = checker();
const shotDir = (() => { const i = process.argv.indexOf('--shots'); return i > 0 ? process.argv[i + 1] : null; })();
if (shotDir) mkdirSync(shotDir, { recursive: true });

// the page joins emenu (joining never founds it) as its owner, so it builds: the wrench pin is live and Save says why it waits
const world = await ownedWorld({ env: { SKIP_OPT_SWEEP: '1', TRUST_NAMES: '1' }, worlds: ['emenu'], owner: 'emenudesk' });
// Windows: windows-latest gives a page no WebGL 2, so the client boots on WebGPU there (#447 moves this into launchBrowser)
const { browser, close } = await launchBrowser({ args: process.platform === 'win32' ? ['--enable-unsafe-webgpu'] : [] });

const settle = async (pg) => {
  await pg.waitForFunction(() => document.getElementById('splash')?.classList.contains('gone') && !!globalThis.EW?.me?.(), null, { timeout: 120000 });
  await until('the rail and the ∃ menu are built', () => pg.evaluate(() => !!document.querySelector('#dock button[data-toggles]') && !!document.getElementById('emenu')), { ms: 15000 });
  await pg.evaluate(() => document.getElementById('toasts')?.replaceChildren());
};
const shot = async (pg, file) => { if (shotDir) await pg.screenshot({ path: `${shotDir}/${file}` }); };
const box = (pg, sel) => pg.evaluate((s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect();
  const cs = getComputedStyle(e); if (!r.width || cs.display === 'none' || e.hidden) return null;
  return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; }, sel);
const state = (pg) => pg.evaluate(() => ({
  menu: !document.getElementById('emenu').hidden,
  sub: !document.getElementById('emenu-sub').hidden,
  arranging: document.body.classList.contains('arranging'),
  pins: Object.fromEntries([...document.querySelectorAll('#emenu-sub .mpin[data-pin]')].map((p) => [p.dataset.pin, p.disabled ? 'dead' : p.classList.contains('on')])),
  rail: Object.fromEntries([...document.querySelectorAll('#dock button[data-toggles]')].map((b) => [b.dataset.toggles, !b.hidden])),
  lantern: !document.getElementById('lantern')?.hidden,
  glyphs: Object.fromEntries(['mic', 'ear'].map((k) => [k, getComputedStyle(document.getElementById(`${k}btn`)).display !== 'none'])),
  pill: !document.getElementById('lantern-pill').classList.contains('unpinned'),
  ls: { dock: JSON.parse(localStorage.getItem('ew-dock-pins') ?? 'null'), lantern: localStorage.getItem('ew-lantern-pinned'),
    mic: localStorage.getItem('ew-mic-pinned'), ear: localStorage.getItem('ew-ear-pinned') },
}));
// what the stored choice says for one pin
const stored = (s, id) => id === 'lantern' ? s.ls.lantern !== '0' : id.startsWith('glyph:') ? s.ls[id.slice(6)] !== '0' : (s.ls.dock ?? []).includes(id);
// what the HUD shows for one pin (the rail button, the floating glyph, the resting line)
const shown = (s, id) => id === 'lantern' ? s.pill : id.startsWith('glyph:') ? s.glyphs[id.slice(6)] : s.rail[id];
const openMenu = async (pg) => { if (!(await state(pg)).menu) { await pg.click('#hud'); await until('the ∃ menu opens', async () => (await state(pg)).menu, { ms: 3000 }); } };
// hover opens it; a click opens it too (never shuts it) — the probe hovers, and clicks only if the hover did not take,
// saying so (a hover that never opens is worth seeing)
const openPanels = async (pg) => {
  await openMenu(pg);
  const b = await box(pg, '#emenu .mrow[data-item="panels"]');
  await pg.mouse.move(b.cx - 4, b.cy); await pg.mouse.move(b.cx, b.cy);
  const hovered = !!(await tryUntil('Panels ▸ opens on hover', async () => (await state(pg)).sub, { ms: 1500 }));
  if (!hovered) { console.log('  · Panels ▸: the hover did not open it; clicking'); await pg.mouse.click(b.cx, b.cy); await until('Panels ▸ opens on a click', async () => (await state(pg)).sub, { ms: 3000 }); }
  return hovered;
};
// a pin pressed, and the state once that pin's highlight has moved off `was`
const press = async (pg, id) => {
  const was = (await state(pg)).pins[id];
  await pg.click(`#emenu-sub .mpin[data-pin="${id}"]`);
  return (await tryUntil(`the ${id} pin turns`, async () => { const s = await state(pg); return s.pins[id] !== was ? s : null; }, { ms: 3000 })) ?? (await state(pg));
};
// the mouse leaves the menu: ui-menu.js closes it AWAY_MS (450 ms) later, so the wait is on the menu going
const away = async (pg) => { await pg.mouse.move(900, 420); return tryUntil('the menu goes on mouse-away', async () => !(await state(pg)).menu, { ms: 3000 }); };

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('ew-cloud-quality', 'off'); } catch {} });
  const pg = await ctx.newPage();
  const errs = [];
  pg.on('pageerror', (e) => errs.push(e.message));
  pg.on('dialog', (d) => d.dismiss().catch(() => {}));
  await pg.goto(`${world.origin}/?world=emenu&name=emenudesk&key=${world.key}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await settle(pg);
  await pg.mouse.move(900, 420);
  await shot(pg, '01-closed-1280x720.png');

  // THE TOP LEVEL, hanging beside the rail, over the glyphs
  await pg.click('#hud');
  await until('the ∃ menu opens', async () => (await state(pg)).menu, { ms: 3000 });
  const dock = await box(pg, '#dock'), m = await box(pg, '#emenu'), mic = await box(pg, '#micbtn');
  const want = dock && m && { l: Math.round(Math.max(4, Math.min(1280 - m.w - 4, dock.r))), t: Math.round(Math.max(4, Math.min(720 - m.h - 4, dock.t))) };
  check('∃ opens the menu beside the rail: at its right edge, level with its top', want && Math.abs(m.l - want.l) <= 1 && Math.abs(m.t - want.t) <= 1, JSON.stringify({ dock, m, want }));
  check('…over the mic/ear glyphs, and on top of them', mic && m.l < mic.r && m.r > mic.l && m.t < mic.b && m.b > mic.t
    && await pg.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('#emenu'), [mic.cx, mic.cy]), JSON.stringify({ m, mic }));
  check('…and opening it is not HUD layout mode', !(await state(pg)).arranging);
  const items = await pg.evaluate(() => [...document.getElementById('emenu').children].map((c) => c.dataset.item ?? (c.className === 'msep' ? '|' : '?')).join(' '));
  check('top level: save load | panels lite | login help keys about', items === 'save load | panels lite | login help keys about', items);
  await shot(pg, '02-open-1280x720.png');
  { const b = await box(pg, '#emenu .mrow[data-item="save"]'); await pg.mouse.click(b.cx, b.cy); }   // a real mouse press: a click() refuses an aria-disabled element
  // Save's own toast, found by its words (a governor toast can land first on a loaded host: gate-timing run 12-06)
  const saveToast = await tryUntil('Save world says why', () => pg.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent).find((t) => /^Save world/.test(t)) ?? null), { ms: 3000 }) ?? '';
  check('Save world is greyed, a press says why (a builder: no server save points yet), and the menu stays', /^Save world — not yet/.test(saveToast) && /server support/.test(saveToast) && (await state(pg)).menu, saveToast);
  await pg.evaluate(() => document.getElementById('toasts')?.replaceChildren());

  // PANELS ▸
  const hovered = await openPanels(pg);
  const sub = await box(pg, '#emenu-sub'), prow = await box(pg, '#emenu .mrow[data-item="panels"]'), m2 = await box(pg, '#emenu');
  check('hovering Panels opens its flyout beside the menu, level with its row, inside the viewport',
    hovered === true && sub && Math.abs(sub.l - (m2.r + 2)) <= 1 && Math.abs(sub.t - (prow.t - 6)) <= 1 && sub.b <= 720 && sub.r <= 1280, JSON.stringify({ sub, prow, m2 }));
  await shot(pg, '03-panels-1280x720.png');
  const s0 = await state(pg);
  const live = Object.keys(s0.pins).filter((id) => s0.pins[id] !== 'dead');
  check('the flyout lists live pins for the voice glyphs, the lantern, every window and the owner\'s wrench', ['glyph:mic', 'glyph:ear', 'lantern', 'chat', 'world', 'search', 'settings', 'edit'].every((id) => live.includes(id)), JSON.stringify(s0.pins));

  // PINS under a real mouse: a glyph, the lantern, a window, each turned and turned back with the menu and the flyout
  // open throughout; the highlight, the stored choice and the HUD (a closed window's rail button, the floating glyph,
  // the resting line: each shows iff pinned, so every window is closed first) agree at every step
  await pg.evaluate(async () => { const F = await import('/lib/ui/windows.js'); for (const f of F.allFrames()) f.hide(); });
  for (const id of ['glyph:mic', 'lantern', 'world', 'edit']) {
    const start = (await state(pg)).pins[id], seen = [];
    for (let i = 0; i < 2; i++) { const st = await press(pg, id); seen.push(`${st.pins[id]}/${stored(st, id)}/${shown(st, id)}/${st.menu && st.sub ? 'open' : 'CLOSED'}`); }
    const wantSeen = [!start, start].map((v) => `${v}/${v}/${v}/open`);
    check(`pin ${id}: ${start ? 'on→off→on' : 'off→on→off'}, lit, stored and shown alike, menu and flyout open throughout`, seen.join() === wantSeen.join(), seen.join(' '));
  }

  // the lantern open: a pin pressed leaves it open, and the menu (a pin is not a click elsewhere)
  await pg.keyboard.press('Control+k');
  await until('Ctrl+K opens the lantern', async () => (await state(pg)).lantern, { ms: 3000 });
  { await press(pg, 'chat');
    await pause('a blurred lantern closes 120 ms later (commandbar.js): time is the test', 400);
    const st = await state(pg);
    check('a pin pressed while the lantern is open leaves the lantern open, and the menu', st.lantern && st.menu && st.sub, JSON.stringify({ l: st.lantern, m: st.menu, sub: st.sub }));
    await press(pg, 'chat'); }
  await pg.keyboard.press('Escape');
  await tryUntil('the lantern closes', async () => !(await state(pg)).lantern, { ms: 3000 });

  // HUD LAYOUT MODE (chat back on screen, so the shot shows a frame wearing its arrange chrome)
  await pg.evaluate(async () => (await import('/lib/ui/windows.js')).getFrame('chat')?.show());
  await openPanels(pg);
  await pg.click('#emenu-sub .mrow[data-layout]');
  let s = await tryUntil('layout mode turns on', async () => { const st = await state(pg); return st.arranging ? st : null; }, { ms: 3000 }) ?? await state(pg);
  check('Panels ▸ HUD layout mode turns arranging on, and the menu stays', s.arranging && s.menu && s.sub, JSON.stringify(s));
  await away(pg);
  s = await state(pg);
  check('the mouse leaving dismisses the menu; the mode outlives it, its marker beside the ∃', !s.menu && s.arranging && !!(await box(pg, '#layoutbar')), JSON.stringify({ menu: s.menu, arranging: s.arranging }));
  await shot(pg, '04-layout-mode-1280x720.png');
  await pg.keyboard.press('Escape');
  check('Esc ends HUD layout mode', !!(await tryUntil('layout mode ends', async () => !(await state(pg)).arranging, { ms: 3000 })));

  // DISMISSAL
  await openPanels(pg);
  await pg.keyboard.press('Escape');
  s = await tryUntil('Esc folds the flyout', async () => { const st = await state(pg); return st.sub ? null : st; }, { ms: 3000 }) ?? await state(pg);
  check('Esc closes the flyout first, the menu stays', s.menu && !s.sub, JSON.stringify({ menu: s.menu, sub: s.sub, arranging: s.arranging }));
  await pg.keyboard.press('Escape');
  check('…then the menu', !!(await tryUntil('Esc closes the menu', async () => !(await state(pg)).menu, { ms: 3000 })));
  await openMenu(pg);
  await pg.mouse.click(900, 420);
  check('a click outside dismisses it', !!(await tryUntil('a click outside closes the menu', async () => !(await state(pg)).menu, { ms: 3000 })));

  // HELP, ABOUT
  await openMenu(pg);
  await pg.click('#emenu .mrow[data-item="help"]');
  check('Help opens the help sheet and the menu goes', !!(await tryUntil('the help sheet opens', async () => (await pg.evaluate(() => document.getElementById('help').classList.contains('open'))) && !(await state(pg)).menu, { ms: 3000 })));
  await pg.keyboard.press('Escape');
  await tryUntil('the help sheet closes', () => pg.evaluate(() => !document.getElementById('help').classList.contains('open')), { ms: 3000 });
  await openMenu(pg);
  { const b = await box(pg, '#emenu .mrow[data-item="about"]'); await pg.mouse.move(b.cx, b.cy); }
  const sha = await pg.evaluate(async () => String((await (await fetch('/version')).json()).sha).slice(0, 7));
  const about = await tryUntil('About ▸ shows the build', async () => { const t = await pg.evaluate(() => document.getElementById('emenu-sub').textContent); return t.includes(`build ${sha}`) ? t : null; }, { ms: 5000 })
    ?? await pg.evaluate(() => document.getElementById('emenu-sub').textContent);
  check('About ▸ shows the build /version reports', about.includes(`build ${sha}`), JSON.stringify({ sha, about }));
  await shot(pg, '05-about-1280x720.png');
  await away(pg);

  check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  await ctx.close();
} catch (e) { check('probe ran', false, e.stack ?? e.message); }
finally { try { await close(); } catch {} try { await world.close(); } catch {} }
done();

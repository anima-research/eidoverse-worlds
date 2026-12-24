// gate: lane=browser
// unstuck-probe — /respawn for a person, in the real client against an owned scratch world: what only a browser shows.
// The ∃ menu's Respawn row, pressed by a real mouse, gets a limp body up at the arrival place, its visible body there,
// one teleport on the record. Where /unstuck puts you is unstuck-test (and unstuck-tools, through the real authority);
// the words are command-replies; asked first is posture-tiles; the tracker's part is put-settle; the menu's rows are
// dock-test. (killz-slumped is the agent's limp respawn; it has no browser, so these person rows can't fold into it.)
//   bun test/client/unstuck-probe.mjs
import { launchBrowser, ownedWorld, checker } from '../harness/probe-harness.mjs';
import { SKY_GUARD } from '../harness/sky-guard.mjs';
import { tryUntil, pause } from '../gate/wait.ts';
import { beyondGpuNoise } from '../harness/gpu-noise.ts';

const { check, done } = checker();
let gpuNote = '';
const world = await ownedWorld({ env: { SKIP_OPT_SWEEP: '1', TRUST_NAMES: '1' }, worlds: ['unstuck'], owner: 'stuck' });
const { browser } = await launchBrowser();
try {
  const ctx = await browser.newContext();
  await ctx.addInitScript(SKY_GUARD);
  const pg = await ctx.newPage();
  const errs = []; pg.on('pageerror', (e) => errs.push(e.message));
  await pg.goto(`${world.origin}/?world=unstuck&name=stuck&key=${world.key}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => document.getElementById('splash')?.classList.contains('gone') && !!globalThis.EW?.me?.(), null, { timeout: 120000 });

  const pos = () => pg.evaluate(async () => { const p = (await import('./lib/player/controller.js')).myState.pos; return { x: p.x, y: p.y, z: p.z }; });
  const put = (x, y, z) => pg.evaluate(async ([x, y, z]) => { (await import('./lib/player/controller.js')).myState.pos.set(x, y, z); }, [x, y, z]);
  const moves = () => pg.evaluate(async () => {
    const r = await (await import('./lib/net.js')).sendRequest('history', { verbs: ['move'], limit: 200 });
    return (r?.entries ?? []).filter((e) => e.kind === 'request' && e.body?.args?.teleport === true).map((e) => ({ actor: e.actor, reason: e.body.args.reason ?? null }));
  });

  await put(5, 0, 5);
  const arrived = await pg.evaluate(async () => (await (await import('./lib/net.js')).sendRequest('move', { to: [5, 0, 5] }))?.ok === true);
  check('(setup) the authority has my body where I stand (an arrival: a world without physics doesn\'t track bodies on its own)', arrived);
  await pg.evaluate(async () => (await import('./lib/player/local-body.js')).goLimp());
  check('(setup) the body really is limp', !!(await tryUntil('limp', () => pg.evaluate(async () => (await import('./lib/player/local-body.js')).isDowned()), { ms: 5000, step: 100 })));
  const before = (await moves()).length;
  await pg.evaluate(async () => (await import('./lib/ui/main-menu.js')).toggleMainMenu(true));
  await pg.click('#main-menu .mrow[data-item="respawn"]');
  await tryUntil('at the origin', async () => { const p = await pos(); return Math.hypot(p.x, p.z) < 0.05 || null; }, { ms: 8000, step: 100 });
  await pause('a limp body would copy itself back over the move in this time', 1000);
  const up = await pg.evaluate(async () => { const C = await import('./lib/player/controller.js'); const me = (await import('./lib/player/my-body.js')).getMe();
    const p = C.myState.pos, q = me.root.position; return { pos: { x: p.x, y: p.y, z: p.z }, root: { x: q.x, z: q.z }, downed: (await import('./lib/player/local-body.js')).isDowned() }; });
  check('P5 the ∃ menu\'s Respawn row takes you to the world\'s arrival place (no spawn declared: the origin)', Math.hypot(up.pos.x, up.pos.z) < 0.05 && Math.abs(up.pos.y) < 0.6, JSON.stringify(up));
  check('P7 …limp, you get up, and your visible body is where you are', !up.downed && Math.hypot(up.root.x - up.pos.x, up.root.z - up.pos.z) < 0.05, JSON.stringify(up));
  const recorded = await moves();
  check('P6 …and the authority recorded it: one more teleport by me, with no reason (below-bounds is for a fall)',
    recorded.length === before + 1 && recorded.at(-1).reason === null, JSON.stringify(recorded));
  // windows-latest's headless WebGPU drops the device; three's error scopes then reject: dropped only once the page says its device is gone (gpu-noise.ts)
  const { real, gpuGone, dropped, note } = await beyondGpuNoise(errs, (x) => pg.evaluate(x)); gpuNote = note;
  check('no page errors (beyond headless GPU noise)', real.length === 0, JSON.stringify({ gpuGone, dropped, real: real.slice(0, 3) }));
} catch (e) { check('probe ran', false, e.message); }
finally { try { await browser.close(); } catch {} try { await world.close(); } catch {} }
done(gpuNote);

// gate: lane=browser
// unstuck-probe — /unstuck and /respawn for a person, in the real client against an owned scratch world: what only a
// browser shows. Caught inside an exact slab, a typed /unstuck lands the real walker on its top and gravity keeps it there;
// the ∃ menu's Respawn row, pressed by a real mouse, gets a limp body up at the arrival place, one teleport on the record.
// Where /unstuck puts you is unstuck-test; the words are command-replies; asked first is posture-tiles; the tracker's
// part is put-settle; the menu's rows are dock-test.
//   bun test/client/unstuck-probe.mjs
import { launchBrowser, ownedWorld, checker } from '../harness/probe-harness.mjs';
import { until, tryUntil, pause } from '../gate/wait.ts';

const { check, done } = checker();
const world = await ownedWorld({ env: { SKIP_OPT_SWEEP: '1', TRUST_NAMES: '1' }, worlds: ['unstuck'], owner: 'stuck' });
const { browser } = await launchBrowser();
try {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => { try { localStorage.setItem('ew-cloud-quality', 'off'); } catch {} });
  const pg = await ctx.newPage();
  const errs = []; pg.on('pageerror', (e) => errs.push(e.message));
  await pg.goto(`${world.origin}/?world=unstuck&name=stuck&key=${world.key}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => document.getElementById('splash')?.classList.contains('gone') && !!globalThis.EW?.me?.(), null, { timeout: 120000 });

  const pos = () => pg.evaluate(async () => { const p = (await import('./lib/player/controller.js')).myState.pos; return { x: p.x, y: p.y, z: p.z }; });
  const put = (x, y, z) => pg.evaluate(async ([x, y, z]) => { (await import('./lib/player/controller.js')).myState.pos.set(x, y, z); }, [x, y, z]);
  const lines = () => pg.evaluate(() => [...(document.querySelector('#chatlog')?.children ?? [])].map((e) => e.textContent));
  const say = async (t) => {
    const n = (await lines()).length;
    const left = await pg.evaluate((t) => {
      const el = document.querySelector('#chatline'); el.value = t; el.dispatchEvent(new Event('input', { bubbles: true }));
      for (let i = 0; i < 3 && el.value.trim(); i++) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      return el.value;
    }, t);
    const now = await tryUntil(`a chat line answers ${t}`, async () => { const L = await lines(); return L.length > n ? L : null; }, { ms: 8000, step: 100 });
    return { left, last: now?.at(-1) ?? '' };
  };
  const moves = () => pg.evaluate(async () => {
    const r = await (await import('./lib/net.js')).sendRequest('history', { verbs: ['move'], limit: 200 });
    return (r?.entries ?? []).filter((e) => e.kind === 'request' && e.body?.args?.teleport === true).map((e) => ({ actor: e.actor, reason: e.body.args.reason ?? null }));
  });

  const slab = await pg.evaluate(async () => {
    const { THREE } = await import('./lib/core.js'); const C = await import('./lib/colliders.js');
    const m = new THREE.Mesh(new THREE.BoxGeometry(6, 2.5, 6)); m.position.set(-10, 3.25, 0); m.updateMatrixWorld(true);
    C.fitCollider('slab', m, { collide: 'exact' }); m.updateMatrixWorld(true); C.reindexCollider('slab');
    return !!C.colliders.get('slab')?.exact;
  });
  check('(setup) an exact slab thicker than a body (2..4.5 m) floats over open ground', slab);
  await put(-10, 3, 0);
  const inSlab = await tryUntil('the walker settles the body inside the slab', async () => { const p = await pos(); return p.y > 1.9 && p.y < 3.2 ? p : null; }, { ms: 3000, step: 100 }) ?? await pos();
  check('(control) the body is caught inside the slab: it stands on the slab\'s underside, its head in the slab', inSlab.y > 1.9 && inSlab.y < 3.2, JSON.stringify(inSlab));
  const r3u = await say('/unstuck');
  const onSlab = await pos();
  check('P3 /unstuck typed in the chat line puts you on its top, never on its underside inside it, and says so', Math.abs(onSlab.y - 4.5) < 0.1 && /on top of what you were stuck in/.test(r3u.last), JSON.stringify({ onSlab, r3u }));
  await pause('gravity runs on the slab', 1500);
  const settled = await pos();
  check('P3b …and you stay there once gravity has run (1.5 s)', Math.abs(settled.y - 4.5) < 0.1, JSON.stringify(settled));

  await put(5, 0, 5);
  const arrived = await pg.evaluate(async () => (await (await import('./lib/net.js')).sendRequest('move', { to: [5, 0, 5] }))?.ok === true);
  check('(setup) the authority has my body where I stand (an arrival: a world without physics doesn\'t track bodies on its own)', arrived);
  await pg.evaluate(async () => (await import('./lib/player/localbody.js')).goLimp());
  check('(setup) the body really is limp', !!(await tryUntil('limp', () => pg.evaluate(async () => (await import('./lib/player/localbody.js')).isDowned()), { ms: 5000, step: 100 })));
  const before = (await moves()).length;
  await pg.evaluate(async () => (await import('./lib/ui/ui-menu.js')).toggleEMenu(true));
  await pg.click('#emenu .mrow[data-item="respawn"]');
  await tryUntil('at the origin', async () => { const p = await pos(); return Math.hypot(p.x, p.z) < 0.05 || null; }, { ms: 8000, step: 100 });
  await pause('a limp body would copy itself back over the move in this time', 1000);
  const up = await pg.evaluate(async () => { const C = await import('./lib/player/controller.js'); const me = (await import('./lib/player/mybody.js')).getMe();
    const p = C.myState.pos, q = me.root.position; return { pos: { x: p.x, y: p.y, z: p.z }, root: { x: q.x, z: q.z }, downed: (await import('./lib/player/localbody.js')).isDowned() }; });
  check('P5 the ∃ menu\'s Respawn row takes you to the world\'s arrival place (no spawn declared: the origin)', Math.hypot(up.pos.x, up.pos.z) < 0.05 && Math.abs(up.pos.y) < 0.6, JSON.stringify(up));
  check('P7 …limp, you get up, and your visible body is where you are', !up.downed && Math.hypot(up.root.x - up.pos.x, up.root.z - up.pos.z) < 0.05, JSON.stringify(up));
  const recorded = await moves();
  check('P6 …and the authority recorded it: one more teleport by me, with no reason (below-bounds is for a fall)',
    recorded.length === before + 1 && recorded.at(-1).reason === null, JSON.stringify(recorded));
  check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (e) { check('probe ran', false, e.message); }
finally { try { await browser.close(); } catch {} try { await world.close(); } catch {} }
done();

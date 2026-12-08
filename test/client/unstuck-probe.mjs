// unstuck-probe — /unstuck and /respawn for a person, in the real client against an owned scratch world: typed into the
// chat line, and from the ∃ menu's rows. A closed room under a roof is fitted through fitStructureBoxes (the path the
// `structure` component takes) and the body is put inside it: free, but walled in, as a reload through a roof leaves you.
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

  const made = await pg.evaluate(async () => {
    const C = await import('./lib/colliders.js');
    C.fitStructureBoxes('room', [
      { x0: 5.7, y0: 0, z0: -2.3, x1: 6, y1: 3, z1: 2.3 }, { x0: 10, y0: 0, z0: -2.3, x1: 10.3, y1: 3, z1: 2.3 },
      { x0: 5.7, y0: 0, z0: -2.3, x1: 10.3, y1: 3, z1: -2 }, { x0: 5.7, y0: 0, z0: 2, x1: 10.3, y1: 3, z1: 2.3 },
      { x0: 5.7, y0: 3, z0: -2.3, x1: 10.3, y1: 3.3, z1: 2.3 },
    ], { position: [0, 0, 0] });
    return C.colliders.has('room#s4');
  });
  check('(setup) a closed room with a roof (top 3.3 m) is fitted', made);
  await put(8, 0, 0); await pause('the walker runs a while with the body walled in', 1500);
  const stuck = await pos();
  check('(control) the body is walled in: inside the room, under the roof, after 1.5 s', stuck.x > 6 && stuck.x < 10 && stuck.z > -2 && stuck.z < 2 && stuck.y < 3, JSON.stringify(stuck));

  const r1 = await say('/unstuck');
  const after = await pos();
  check('P1 /unstuck from the chat line, walled in but held by nothing: you stay where you are (not lifted onto the roof)', r1.left.trim() === '' && Math.hypot(after.x - stuck.x, after.y - stuck.y, after.z - stuck.z) < 0.05, JSON.stringify({ r1, after }));

  const slab = await pg.evaluate(async () => {
    const { THREE } = await import('./lib/core.js'); const C = await import('./lib/colliders.js');
    const m = new THREE.Mesh(new THREE.BoxGeometry(6, 2.5, 6)); m.position.set(-10, 3.25, 0); m.updateMatrixWorld(true);
    C.fitCollider('slab', m, { collide: 'exact' }); m.updateMatrixWorld(true); C.reindexCollider('slab');
    return !!C.colliders.get('slab')?.exact;
  });
  check('(setup) an exact slab thicker than a body (2..4.5 m) floats over open ground', slab);
  const caught = async () => { await put(-10, 3, 0); await pause('the walker settles the body inside the slab', 1000); return pos(); };
  const inSlab = await caught();
  check('(control) the body is caught inside the slab: it stands on the slab\'s underside, its head in the slab', inSlab.y > 1.9 && inSlab.y < 3.2, JSON.stringify(inSlab));
  const r3u = await say('/unstuck');
  const onSlab = await pos();
  check('P3 /unstuck caught inside it puts you on its top, never on its underside inside it, and says so', Math.abs(onSlab.y - 4.5) < 0.1 && /You're now standing on top of what you were stuck in/.test(r3u.last), JSON.stringify({ onSlab, r3u }));
  await pause('gravity runs on the slab', 1500);
  const settled = await pos();
  check('P3b …and you stay there once gravity has run (1.5 s)', Math.abs(settled.y - 4.5) < 0.1, JSON.stringify(settled));
  const r2 = await say('/unstuck');
  const again = await pos();
  check('P4 /unstuck on its top leaves you there and says you\'re not stuck',
    Math.hypot(again.x - settled.x, again.y - settled.y, again.z - settled.z) < 0.05 && /You.re not stuck/.test(r2.last), JSON.stringify({ again, r2 }));

  const arrived = await pg.evaluate(async (p) => (await (await import('./lib/net.js')).sendRequest('move', { to: [p.x, p.y, p.z] }))?.ok === true, again);
  check('(setup) the authority has my body where I stand (an arrival: a world without physics doesn\'t track bodies on its own)', arrived);
  const before = (await moves()).length;
  const r3 = await say('/respawn');
  const home = await pos();
  check('P5 /respawn takes you to the world\'s arrival place (no spawn declared: the origin) and says so',
    Math.hypot(home.x, home.z) < 0.05 && Math.abs(home.y) < 0.6 && /arrival place/.test(r3.last), JSON.stringify({ home, r3 }));
  const recorded = await moves();
  check('P6 …and the authority recorded it: one more teleport by me, with no reason (below-bounds is for a fall)',
    recorded.length === before + 1 && recorded.at(-1).reason === null, JSON.stringify(recorded));

  await put(5, 0, 5);
  await pg.evaluate(async () => (await import('./lib/player/localbody.js')).goLimp());
  check('(setup) the body really is limp', !!(await tryUntil('limp', () => pg.evaluate(async () => (await import('./lib/player/localbody.js')).isDowned()), { ms: 5000, step: 100 })));
  await say('/respawn');
  await pause('a limp body would copy itself back over the move in this time', 1000);
  const up = await pg.evaluate(async () => { const C = await import('./lib/player/controller.js'); const me = (await import('./lib/player/mybody.js')).getMe();
    const p = C.myState.pos, q = me.root.position; return { pos: { x: p.x, z: p.z }, root: { x: q.x, z: q.z }, downed: (await import('./lib/player/localbody.js')).isDowned() }; });
  check('P7 /respawn while limp: you get up, arrive, and your visible body is where you are', !up.downed && Math.hypot(up.pos.x, up.pos.z) < 0.05 && Math.hypot(up.root.x - up.pos.x, up.root.z - up.pos.z) < 0.05, JSON.stringify(up));

  await caught();
  await pg.evaluate(async () => (await import('./lib/ui/ui-menu.js')).toggleEMenu(true));
  await pg.click('#emenu .mrow[data-item="unstuck"]');
  const viaMenu = await tryUntil('on the slab', async () => { const p = await pos(); return p.y > 4 ? p : null; }, { ms: 5000, step: 100 }) ?? await pos();
  check('P8 the ∃ menu\'s Unstuck row does what /unstuck does', Math.abs(viaMenu.y - 4.5) < 0.1, JSON.stringify(viaMenu));
  await pg.evaluate(async () => (await import('./lib/ui/ui-menu.js')).toggleEMenu(true));
  await pg.click('#emenu .mrow[data-item="respawn"]');
  const menuHome = await tryUntil('at the origin', async () => { const p = await pos(); return Math.hypot(p.x, p.z) < 0.05 ? p : null; }, { ms: 8000, step: 100 }) ?? await pos();
  check('P9 …and its Respawn row does what /respawn does', Math.hypot(menuHome.x, menuHome.z) < 0.05, JSON.stringify(menuHome));

  await say('/epoch');
  const physics = !!(await tryUntil('the world runs physics', () => pg.evaluate(async () => !!(await import('./lib/net.js')).replica.st?.entities?.['@world']?.c?.['physics-engine']), { ms: 10000, step: 200 }));
  check('(setup) the world runs physics, so the body tracker follows my body', physics);
  await put(6, 0, 6); await pause('the tracker arrives and follows the body', 2500);
  const before11 = (await moves()).length;
  await say('/respawn');
  await pause('the tracker runs a while after the teleport', 3000);
  const after11 = await moves();
  check('P11 with the tracker following, /respawn is ONE teleport on the record: the tracker takes the new place as its own, and sends no second', after11.length === before11 + 1, JSON.stringify({ before11, after: after11.length }));

  await put(3, 0, 3); await pause('the tracker follows the body to its new place', 1500);
  const held = await pg.evaluate(async () => {
    const N = await import('./lib/net.js'), T = await import('./lib/thingphysics.js'), Ctl = await import('./lib/player/controller.js');
    const ws = N.net.ws, send = ws.send.bind(ws), moves = [];
    ws.send = (raw) => { try { const m = JSON.parse(raw); if (m.type === 'request' && m.verb === 'move') moves.push(m.args); } catch { } setTimeout(() => send(raw), 800); };
    try {
      const p = Ctl.myState.pos; const at = [p.x + 1, p.y, p.z];
      const answer = T.moveTracked(at);
      p.set(p.x + 2.5, p.y, p.z);
      const r = await answer;
      return { ok: !!r?.ok, moves: moves.length };
    } finally { ws.send = send; }
  });
  check('P12 while /unstuck\'s move waits for its answer (held 0.8 s), the tracker sends no move of its own though the body has moved on', held.ok && held.moves === 1, JSON.stringify(held));

  const lateMove = (mode) => pg.evaluate(async (mode) => {
    const N = await import('./lib/net.js'), T = await import('./lib/thingphysics.js'), Ctl = await import('./lib/player/controller.js');
    const ws = N.net.ws, send = ws.send.bind(ws); let faked = false;
    ws.send = (raw) => {
      let m = null; try { m = JSON.parse(raw); } catch { }
      if (!faked && m?.type === 'request' && m.verb === 'move') {
        faked = true; if (mode === 'landed') send(JSON.stringify({ ...m, id: m.id + 1e9 }));
        setTimeout(() => ws.onmessage({ data: JSON.stringify({ type: 'reply', id: m.id, reply: { ok: false, refused: { code: 'timeout', reason: "the authority didn't answer 'move' in 15 s", fix: 'it may still land: look before trying again', mayHaveLanded: true } } }) }), 600);
        return;
      }
      send(raw);
    };
    try { const p = Ctl.myState.pos; const at = [+(p.x + 1).toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)]; return await T.moveTracked(at); } finally { ws.send = send; }
  }, mode);
  const landed = await lateMove('landed');
  check('P13 a move whose answer timed out but which the world did make (look has you there) counts as done', landed?.ok === true && landed.late === true, JSON.stringify(landed));
  const lost = await lateMove('lost');
  check('P13b one the world never got (look has you where you were) didn\'t land: not ok, and it says so', lost?.ok === false && lost.refused?.didntLand === true && lost.refused?.mayHaveLanded === false, JSON.stringify(lost));

  await put(4, 0, 4);
  const refuse = { ok: false, refused: { code: 'holding', reason: 'you are holding cup', fix: 'put it down first' } };
  await pg.evaluate(async (refuse) => (await import('./lib/player/controller.js')).setRespawnHooks({ ask: async () => refuse }), refuse);
  const r4 = await say('/respawn');
  const stay = await pos();
  check('P10 a refused /respawn leaves you where you were (asked first) and gives the world\'s reason',
    Math.abs(stay.x - 4) < 0.05 && Math.abs(stay.z - 4) < 0.05 && /refused: you are holding cup \(put it down first\)/.test(r4.last), JSON.stringify({ stay, r4 }));
  const late = { ok: false, refused: { code: 'timeout', reason: "the authority didn't answer 'move' in 15 s", fix: 'it may still land: look before trying again', mayHaveLanded: true } };
  await pg.evaluate(async (late) => (await import('./lib/player/controller.js')).setRespawnHooks({ ask: async () => late }), late);
  const r6 = await say('/respawn');
  const stay2 = await pos();
  check('P10c a /respawn whose answer timed out (net.js\'s shape: mayHaveLanded) leaves you where you were and says it may still land, not that it was refused', Math.abs(stay2.x - 4) < 0.05 && Math.abs(stay2.z - 4) < 0.05 && /may still land/.test(r6.last) && !/refused/.test(r6.last), JSON.stringify({ stay2, r6 }));
  await pg.evaluate(async (refuse) => (await import('./lib/player/controller.js')).setRespawnHooks({ ask: async () => refuse }), refuse);
  await caught();
  const stuckAt = await pos();
  const r5 = await say('/unstuck');
  const still = await pos();
  check('P10b a refused /unstuck leaves you inside, where you were (asked first), and gives the world\'s reason', Math.abs(still.y - stuckAt.y) < 0.05 && /refused: you are holding cup/.test(r5.last), JSON.stringify({ stuckAt, still, r5 }));
  check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (e) { check('probe ran', false, e.message); }
finally { try { await browser.close(); } catch {} try { await world.close(); } catch {} }
done();

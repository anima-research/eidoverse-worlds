// track-teleport-test.ts: a forced track (every act re-tracks my body first) re-arrives by teleport at most once in 3 s,
// as an unforced one does; each teleport is an act on the record. Headless through the real thingphysics.js, on
// put-settle's stubs (test/stubs/put-settle-stub.mjs).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/track-teleport-test.ts
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { suite } from "../gate/suite.ts";
import { until } from "../gate/wait.ts";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const STUB = here('../stubs/put-settle-stub.mjs');
plugin({
  name: 'track-teleport-stubs',
  setup(b) {
    stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    for (const m of ['world', '(player/)?remotes', 'colliders', '(render/)?autohooks', 'shared/bodyscale', 'net', '(ui/)?ui', '(ui/)?chat', '(ui/)?actions', 'realize/emitters', 'serverclock', '(ui/)?plainwords', '(ui/)?markup', '(xr/)?xrask'])
      stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: STUB }));
  },
});

const SU = suite("track-teleport");
const check = (name: string, ok: unknown, detail?: unknown) => SU.check(name, ok, detail);
const S: any = await import('../stubs/put-settle-stub.mjs');
const { THREE } = await import('../stubs/core-stub.mjs');
let T = 0;
(globalThis.performance as any).now = () => T;
const tp: any = await import('../../client/lib/thingphysics.js');
const me = { root: new THREE.Object3D(), vrm: null };
tp.initThingPhysics({ myPos: () => me.root.position, me: () => me, camera: null, editing: () => false, myState: () => ({ yaw: 0 }) });

// the authority: arriving and teleports are taken, every step is too fast (it lost my body)
let arrivedYet = false;
S.setReply((verb: string, a: any) => (verb !== 'move' || a.teleport || !arrivedYet ? { ok: true } : { ok: false, refused: { code: 'too-fast' } }));
const teleports = () => S.sent.filter(([v, a]: any) => v === 'move' && a.teleport).length;
T = 10_000; arrivedYet = false;
check('the first track arrives (one move, no teleport)', (await tp.physicsApi.track()) === true && tp.physicsApi.body().arrived && teleports() === 0, JSON.stringify(tp.physicsApi.body()));
arrivedYet = true;
me.root.position.set(1, 0, 0);
T = 10_100; await tp.physicsApi.track();
check('a forced track whose step is refused too-fast re-arrives by teleport', tp.physicsApi.body().lastMove?.teleport === true && teleports() === 1, JSON.stringify(tp.physicsApi.body().lastMove));
me.root.position.set(2, 0, 0);
T = 10_600; const n0 = S.sent.length; await tp.physicsApi.track();
const steps = S.sent.slice(n0);
check('0.5 s later a forced track sends its step, which the authority refuses too-fast (the setup)', steps[0]?.[0] === 'move' && !steps[0][1].teleport && arrivedYet, JSON.stringify(steps));
check('…and does NOT teleport again inside 3 s', teleports() === 1, `${teleports()} teleports`);
me.root.position.set(3, 0, 0);
T = 13_200; await tp.physicsApi.track();
check('past 3 s since the last, a forced track teleports again', teleports() === 2, `${teleports()} teleports`);

// a shove's track (noTeleport) never teleports, arriving included: a fresh cut un-arrives the body, its arrival is
// refused too-fast, and past 3 s it would otherwise re-arrive by teleport (#611)
const { bus } = await import('../../client/lib/base.js');
bus.emit('cut-adopted'); T = 20_000; await tp.physicsApi.track({ noTeleport: true });
check('a noTeleport track that has to arrive sends its move, refused, and does NOT teleport', tp.physicsApi.body().lastMove?.arrive === true && teleports() === 2, `${teleports()} teleports; ${JSON.stringify(tp.physicsApi.body().lastMove)}`);

// …nor does the re-arrive a punt's not-here refusal triggers inside sendRequest, when the punt is a shove's (#611)
S.setReply((verb: string, a: any) => (verb === 'punt' ? { ok: false, refused: { code: 'not-here' } }
  : verb !== 'move' || a.teleport ? { ok: true } : { ok: false, refused: { code: 'too-fast' } }));
T = 40_000; const nP = S.sent.length;
await tp.physicsApi.request('punt', { id: 'ball', v: [1, 0, 0], contact: true }, { noTeleport: true });
check('a shove\'s punt refused not-here re-arrives without teleporting', teleports() === 2 && S.sent.slice(nP).some(([v, a]: any) => v === 'move' && !a.teleport),
  `${teleports()} teleports; ${JSON.stringify(S.sent.slice(nP))}`);

// shove() is the caller that sends a punt with noTeleport; it runs off the walking frame, so its call site is anchored in
// source (driving it needs a world of dynamic things and a walk). Whole-line comments are dropped first, so a call
// commented out beside a live one without the flag can't keep the row green; both of shove's arrivals are anchored
{ const src = (await import('node:fs')).readFileSync(new URL('../../client/lib/thingphysics.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('async function shove('), src.indexOf('\n}\n', src.indexOf('async function shove('))).replace(/^\s*\/\/.*$/gm, '');
  check('shove sends its punt with noTeleport, so the not-here re-arrive cannot teleport', /sendRequest\(\s*'punt'\s*,\s*\{[^}]*\}\s*,\s*\{\s*noTeleport:\s*true\s*\}\s*,?\s*\)/.test(body), body.slice(0, 200));
  check('…and its first track, before the punt, is noTeleport too (bot #391 37)', /\btrack\(\s*true\s*,\s*\{\s*noTeleport:\s*true\s*\}\s*\)/.test(body), body.slice(0, 200)); }

// moveTracked (/unstuck and /respawn): one ask, and the tracker makes no move of its own for it
{
  const frame = () => { for (const f of S.hostHooks) f(); };
  S.setReply(() => ({ ok: true })); bus.emit('cut-adopted');
  me.root.position.set(5, 0, 5); T = 60_000; await tp.physicsApi.track();
  me.root.position.set(0, 0, 0); const n = S.sent.length;
  const r = await tp.moveTracked([0, 0, 0], { teleport: true }); T = 61_000; await frame();
  const moves = S.sent.slice(n).filter(([v]: any) => v === 'move');
  check('P11 a /respawn the world agrees to is one teleport: the tracker takes the new place as its own and sends no move after it', r?.ok && moves.length === 1 && moves[0][1].teleport === true, JSON.stringify(moves));

  const answers: ((v: any) => void)[] = [];
  S.setReply((verb: string) => (verb === 'move' ? new Promise((res) => { answers.push(res); }) : { ok: true }));
  const n2 = S.sent.length; const asked = tp.moveTracked([1, 0, 0]);
  me.root.position.set(2.5, 0, 0); T = 62_000; await frame();
  await until('the move is asked', () => answers.length || null, { ms: 2000 }); for (const a of answers) a({ ok: true }); await asked; await frame();
  const moves2 = S.sent.slice(n2).filter(([v]: any) => v === 'move');
  check('P12 while /unstuck\'s move waits for its answer, the tracker sends no move though the body has moved on', moves2.length === 1, JSON.stringify(moves2));

  const late = { ok: false, refused: { code: 'timeout', reason: "the authority didn't answer 'move' in 15 s", mayHaveLanded: true } };
  for (const [row, seen, ok] of [['P13 a timed-out move that look has landed counts as done', [3, 0, 0], true], ['P13b one that look has elsewhere didn\'t land, and says so', [1, 0, 0], false]] as [string, number[], boolean][]) {
    S.setReply((verb: string) => (verb === 'move' ? late : verb === 'look' ? { ok: true, bodies: [{ id: 'me', at: seen }] } : { ok: true }));
    const r3 = await tp.moveTracked([3, 0, 0]);
    check(row, ok ? r3?.ok === true && r3.late === true : r3?.ok === false && r3.refused?.didntLand === true && r3.refused?.mayHaveLanded === false && r3.refused?.at?.[0] === 1, JSON.stringify(r3));
  }
}

SU.done();

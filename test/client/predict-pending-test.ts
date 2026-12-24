// predict-pending-test.ts — a predicted release (hand-actions.js planRelease/predict) is PRESENTATION only: whereIs never
// answers from the provisional body (bot #574), and a guess no entry confirms within PENDING_MS is dropped even when no
// sim update arrives (bot #575). Headless, through the real client/lib/hand-actions.js over put-settle-test's stubs, with a
// REAL eidosim epoch (shared/sim.js) for the replica's sim so the launch folds into the copy.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/predict-pending-test.ts
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const STUB = here('../stubs/put-settle-stub.mjs');
plugin({
  name: 'predict-pending-stubs',
  setup(b) {
    stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    for (const m of ['world', '(player/)?remotes', 'colliders', '(render/)?auto-hooks', 'shared/body-scale', 'net', '(ui/)?ui', '(ui/)?chat', '(ui/)?actions', 'realize/emitters', '(ui/)?entity-names', '(ui/)?markup', '(xr/)?xr-ask'])
      stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: STUB }));
    // a measured round trip: the stub's null would refuse every guess (planRelease)
    stubResolve(b, /^(\.\.?\/)+server-clock\.js$/, () => ({ path: 'rtt', namespace: 'rtt' }));
    b.onLoad({ filter: /.*/, namespace: 'rtt' }, () => ({ contents: 'export const clockRtt = () => 100;', loader: 'js' }));
  },
});
const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); } };

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${name}${!ok && detail ? ` — ${detail}` : ''}`); };
const J = (x: any) => JSON.stringify(x, (_k, v) => typeof v === 'number' ? +v.toFixed(3) : v);

const S: any = await import('../stubs/put-settle-stub.mjs');
const { THREE } = await import('../stubs/core-stub.mjs');
const { bus }: any = await import('../../client/lib/base.js');
const sim: any = await import('../../shared/sim.js');
const { engineViewM }: any = await import('../../shared/protocol/sim-layer.js');
let T = 0;
const tick = (t: number) => { T = t; S.setClock(t); };
(globalThis.performance as any).now = () => T;
const tp: any = await import('../../client/lib/hand-actions.js');
const me = { root: new THREE.Object3D(), vrm: null };
tp.initThingPhysics({ myPos: () => me.root.position, me: () => me, camera: null, editing: () => false, myState: () => ({ yaw: 0 }) });
const frame = (wall: number) => { tick(wall); for (const fn of S.hostHooks) fn(wall); };
const scene = new THREE.Scene();
const ball = new THREE.Group(); scene.add(ball); ball.position.set(0, 1.2, 0.4); S.entities.set('ball', ball);
S.replica.st.entities.ball = { c: { transform: { pos: [0, 1.2, 0.4] }, physics: { kind: 'dynamic', shape: { type: 'sphere', radius: 0.1 } } } };
// the canonical sim: a real epoch with the ball seated; its copy is what the guess folds into
const canon = sim.emptySim();
sim.simEntry(canon, { seq: 0, ts: 0, actor: 'srv', verb: 'epoch', args: { sim: sim.SIM_ID, tickMs: 50 } }, engineViewM(S.replica.st, {}));
check('setup: the epoch took (a live engine, the ball a static)', !!canon.e2 && !!canon.statics.ball, J({ e2: !!canon.e2, statics: Object.keys(canon.statics) }));
S.replica.sim = { sim: canon, launched: {}, foreign: false, spec: { engine: sim.SIM_ID } };
S.replica.simVersion = 1;
S.replica.simClone = () => JSON.parse(JSON.stringify(canon));
const { PENDING_MS } = tp;

// ---- hold it, then let it go upward: the guess goes into the presentation copy before the reply
tick(0); bus.emit('holds', { ball: { by: 'me' } });
await tp.release([0, 3, 0]);
const pend0 = tp.physicsApi.pending();
check('setup: the throw was sent and is a pending guess', S.sent.some(([v]: any) => v === 'throw') && !!pend0.ball && pend0.ball.sentAt === 0, J({ sent: S.sent.map(([v]: any) => v), pend0 }));
const pres0 = tp.physicsApi.shown();
const b0 = pres0?.bodies?.ball;
check('setup: the copy holds the ball as a PROVISIONAL flying body', !!b0 && b0.provisional === true && b0.resting === false, J({ b0 }));

// ---- #574: whereIs (reach, grab, punt) never answers from the provisional body
// a display time half a tick past the launch's tick + 1: the drawing lerps between two ticks, so the drawn place and the body's p differ
const wall1 = pres0.epoch.ts + (pres0.tick + 1.5) * pres0.epoch.tickMs;
frame(wall1);
const b1 = tp.physicsApi.shown().bodies.ball;
ball.updateWorldMatrix(true, false); const drawn = ball.getWorldPosition(new THREE.Vector3()).toArray();
const apart = Math.hypot(drawn[0] - b1.p[0], drawn[1] - b1.p[1], drawn[2] - b1.p[2]);
check('setup: still provisional and flying, drawn between ticks (its p is elsewhere)', b1.provisional === true && b1.resting === false && apart > 1e-3, J({ b1: { p: b1.p, prov: b1.provisional, resting: b1.resting }, drawn, apart }));
const w = tp.physicsApi.whereIs('ball');
const dp = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
// the drawing moved the thing along the guess too, so "the thing" is no answer either: the release point the authority still has it at is
const release = S.sent.find(([v]: any) => v === 'throw')?.[1]?.pos;
check('#574 whereIs ignores the provisional body AND the place the guess drew it (answers the release point)', !!w && !!release && dp(w, b1.p) > 1e-3 && dp(w, drawn) > 1e-3 && dp(w, release) < 1e-9, J({ whereIs: w, bodyP: b1.p, drawn, release }));

// ---- #575: no entry within PENDING_MS, and no sim update either: the guess is still dropped
const c0 = S.replica.simVersion;
frame(PENDING_MS - 1);
check('setup: inside PENDING_MS, no sim update: the guess stays', S.replica.simVersion === c0 && !!tp.physicsApi.pending().ball && !!tp.physicsApi.shown().bodies.ball, J({ pending: tp.physicsApi.pending(), simVersion: S.replica.simVersion }));
frame(PENDING_MS + 1);
check('#575 past PENDING_MS with no sim update: the guess is removed and the copy is the truth again (back in the hand)', S.replica.simVersion === c0 && !tp.physicsApi.pending().ball && !tp.physicsApi.shown().bodies.ball, J({ pending: tp.physicsApi.pending(), bodies: Object.keys(tp.physicsApi.shown()?.bodies ?? {}) }));

// ---- #400 house review: predict() takes a fresh copy itself when the sim moved on. It goes through the same copy swap as
// the frame (takeCopy): a body that rested in the fold comes back into the walking grid; a guess still pending is re-folded
// and stays out; and an id that leaves the copy and comes back is suspended again when it flies.
const mk = (id: string, x: number) => { const o = new THREE.Group(); scene.add(o); o.position.set(x, 1.2, 0.4); S.entities.set(id, o);
  S.replica.st.entities[id] = { c: { transform: { pos: [x, 1.2, 0.4] }, physics: { kind: 'dynamic', shape: { type: 'sphere', radius: 0.1 } } } }; };
const clone = (x: any) => JSON.parse(JSON.stringify(x));
{
  let t = 10000; tick(t); bus.emit('holds', { ball: { by: 'me' } }); await tp.release([0, 3, 0]);
  const pd = tp.physicsApi.pending().ball;
  sim.simEntry(canon, { seq: 5, ts: pd.ts, actor: 'me', verb: 'launch', args: { id: 'ball', p: [0, 1.2, 0.4], q: [0, 0, 0, 1], v: [0, 3, 0] } }, engineViewM(S.replica.st, {}));
  S.replica.sim.launched.ball = true; S.replica.simVersion++; bus.emit('holds', {});
  frame(t += 16);
  check('(setup) The ball is in the air, and it does not block me.', !!tp.physicsApi.shown()?.bodies?.ball && !tp.physicsApi.pending().ball && S.suspended.has('ball'), J({ bodies: Object.keys(tp.physicsApi.shown()?.bodies ?? {}), pending: tp.physicsApi.pending(), susp: [...S.suspended] }));
  const rested = clone(canon); delete rested.bodies.ball;   // the fold rests it: no body for it in the next copy
  S.replica.simClone = () => clone(rested); S.replica.simVersion++;
  mk('box2', 0.5); bus.emit('holds', { box2: { by: 'me' } }); await tp.release([0, 3, 0]);   // predict() takes that copy before any frame does
  check('The ball lands, and I throw a crate before the next frame. The ball blocks me again.', !S.suspended.has('ball'), J({ susp: [...S.suspended], bodies: Object.keys(tp.physicsApi.shown()?.bodies ?? {}) }));
  bus.emit('holds', {}); for (let k = 0; k < 4; k++) frame(t += PENDING_MS / 2);
  Object.assign(canon, clone(rested)); S.replica.simClone = () => clone(canon);
}
// (the cold read's first probe) a guess of mine still pending, of a thing nobody holds (as a punt is), across another throw's fresh copy
{
  let t = 40000; tick(t); mk('c1', 2); mk('c2', 3);
  S.replica.simVersion++; frame(t += 16);
  bus.emit('holds', { c1: { by: 'me' } }); await tp.release([0, 3, 0]); bus.emit('holds', {});
  frame(t += 16);
  check('(setup) I throw a crate, and it does not block me while it flies.', !!tp.physicsApi.pending().c1 && !!tp.physicsApi.shown()?.bodies?.c1 && S.suspended.has('c1'), J({ p: tp.physicsApi.pending(), susp: [...S.suspended] }));
  S.replica.simVersion++;   // another entry folded; c1's launch has not
  bus.emit('holds', { c2: { by: 'me' } }); await tp.release([0, 3, 0]);   // predict(c2) takes the fresh copy
  check('I throw a second crate before the first one lands. The first one still does not block me.', !!tp.physicsApi.pending().c1 && !!tp.physicsApi.shown()?.bodies?.c1 && S.suspended.has('c1'), J({ p: Object.keys(tp.physicsApi.pending()), bodies: Object.keys(tp.physicsApi.shown()?.bodies ?? {}), susp: [...S.suspended] }));
  sim.simEntry(canon, { seq: 7, ts: tp.physicsApi.pending().c1.ts, actor: 'me', verb: 'launch', args: { id: 'c1', p: [2, 1.2, 0.4], q: [0, 0, 0, 1], v: [0, 3, 0] } }, engineViewM(S.replica.st, {}));
  S.replica.sim.launched.c1 = true; S.replica.simVersion++;   // c1's real launch folds before any frame ran
  frame(t += 16);
  check('The first crate\'s throw is confirmed, and it still does not block me while it flies.', !!tp.physicsApi.shown()?.bodies?.c1 && S.suspended.has('c1'), J({ bodies: Object.keys(tp.physicsApi.shown()?.bodies ?? {}), susp: [...S.suspended] }));
  bus.emit('holds', {});
}
// (the cold read's second probe) the same id leaves the copy and comes back before a frame: it must be suspended again
{
  let t = 60000; tick(t); mk('c3', 4);
  S.replica.simVersion++; frame(t += 16);
  await tp.release([0, 3, 0], 'c3');   // nobody holds it, as with a shove's punt
  frame(t += 16);
  check('(setup) I shove a crate, and it does not block me while it flies.', !!tp.physicsApi.shown()?.bodies?.c3 && S.suspended.has('c3'), J({ susp: [...S.suspended] }));
  S.setReply((v: string) => v === 'throw' ? { ok: false, refused: { code: 'x' } } : { ok: true });
  await tp.release([0, 3, 0], 'c3');   // refused: the guess is dropped, and the next predict takes a fresh copy
  S.setReply(() => ({ ok: true }));
  await tp.release([0, 3, 0], 'c3');   // again, before a frame: c3 leaves the copy and comes back in one predict()
  frame(t += 16);
  check('I shove the same crate again before the next frame. It does not block me while it flies.', !!tp.physicsApi.shown()?.bodies?.c3 && S.suspended.has('c3'), J({ bodies: Object.keys(tp.physicsApi.shown()?.bodies ?? {}), susp: [...S.suspended] }));
}
// (the second cold read) the sim goes away (a foreign epoch, or none) while a body flies, then comes back with it still flying
{
  let t = 80000; tick(t); mk('c5', 6); S.replica.simVersion++; frame(t += 16);
  await tp.release([0, 3, 0], 'c5');
  sim.simEntry(canon, { seq: 9, ts: tp.physicsApi.pending().c5.ts, actor: 'me', verb: 'launch', args: { id: 'c5', p: [6, 1.2, 0.4], q: [0, 0, 0, 1], v: [0, 3, 0] } }, engineViewM(S.replica.st, {}));
  S.replica.sim.launched.c5 = true; S.replica.simVersion++; frame(t += 16);
  check('(setup) I shove a crate, and its throw is confirmed. It does not block me while it flies.', !!tp.physicsApi.shown()?.bodies?.c5 && S.suspended.has('c5'), J({ susp: [...S.suspended] }));
  const save = S.replica.sim; S.replica.sim = { ...save, foreign: true }; frame(t += 16);
  S.replica.sim = save; S.replica.simVersion++; frame(t += 16);
  check('The physics stops for a frame and then comes back while the crate is still in the air, and the crate still does not block me.', !!tp.physicsApi.shown()?.bodies?.c5 && S.suspended.has('c5'), J({ bodies: Object.keys(tp.physicsApi.shown()?.bodies ?? {}), susp: [...S.suspended] }));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

/**
 * Two hands that reach for each other meet: the browser's own reach (Avatar, reach-net) and body_state on the same poses.
 *
 *   bun test/client/hands-meet-test.ts
 */
import { readFileSync } from 'node:fs';
import { THREE, frameBody } from '../fixtures/reach-frame-fixture.ts';
import { glbOf, postureFixture } from '../fixtures/body-fixture.ts';
import { mkCheck } from '../harness/harness.ts';
const { initReachNet, applyRemoteReach, noteReachEvents, noteLeft, reachToward, setMyReach, clearMyReach, myReachBag, reachAnswered } = await import('../../client/lib/player/reach-net.js');
const { Avatar, settleMeetings } = await import('../../client/lib/avatar/avatar.js');
const { bus } = await import('../../client/lib/base.js');
const { HeldHands, meetAt } = await import('../../shared/reach-meet.js');
const { arrives } = await import('../../shared/reach-wire.js');
const { contactsFor } = await import('../../mcpl/rig-bones.ts');
const { BodyStateReader } = await import('../../mcpl/body-state.ts');
const { fixtureRig } = await import('../../tools/assets/rig-load.mjs');
const { check, tally } = mkCheck();

const RIG = { claude: fixtureRig('claude'), suit: fixtureRig('claude_suit'), doll: fixtureRig('ammodoll') } as Record<string, any>;
const FILES: Record<string, string> = { claude: 'claude', suit: 'claude_suit', doll: 'ammodoll' };
const cloud = readFileSync(new URL('../fixtures/dumb-cloud.glb', import.meta.url));
const http = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
  const path = new URL(req.url).pathname;
  if (path === '/animations') return Response.json([{ name: 'idle', path: 'idle.vrma' }]);
  if (path.endsWith('.vrma')) return new Response(postureFixture('idle'));
  const rig = FILES[path.split('/').at(-1)!];
  return new Response(rig ? glbOf(JSON.parse(readFileSync(new URL(`../fixtures/${rig}-rig.json`, import.meta.url), 'utf8'))) : cloud);
} });

// ---- a body: a rig, where it stands, how its arms hang, and what it reaches for
const roll = (deg: number) => [0, 0, Math.sin(deg * Math.PI / 360), Math.cos(deg * Math.PI / 360)];
const HANG = { leftUpperArm: roll(-78), rightUpperArm: roll(78), leftLowerArm: roll(-6), rightLowerArm: roll(6) };
type Body = { who: string; rig: string; p: number[]; yaw?: number; q?: number[]; pose?: Record<string, number[]>; reach?: any; xr?: any; age?: number; unanswered?: string[] };
const at = (who: string, point: string, more = {}) => ({ t: { who, point }, ...more });
const LIE = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];

/** The rigs here have no mesh to find a surface on: the contact points a reach needs are set on their bones. */
function drawn(rig: string) {
  const av = frameBody(RIG[rig]), mark = (bone: string) => ({ node: av.nodes[bone], offset: new THREE.Vector3(), normal: new THREE.Vector3(0, 0, 1) });
  av.__marks = new Map([['hand_l', mark('leftHand')], ['hand_r', mark('rightHand')], ['shoulder_r', mark('rightUpperArm')]]);
  return av;
}
/** The browser's side: every body posed, then every reach solved, `frames` times. */
function browser(bodies: Body[], frames = 90, before?: Record<string, any>) {
  const av: Record<string, any> = before ?? Object.fromEntries(bodies.map((b) => [b.who, drawn(b.rig)]));
  initReachNet({ me: () => null, myId: () => null, avatarOf: (id: string) => av[id] ?? null });
  const net: Record<string, any> = Object.fromEntries(bodies.map((b) => [b.who, (av[b.who].__net ??= { id: b.who, avatar: av[b.who] })]));
  const one = (i: number) => {
    const b = bodies[i], a = av[b.who];
    // a still clip is written once, as three writes it: what a reach left on a bone is the reach's to take back
    if (!a.__posed) for (const [name, n] of Object.entries(a.nodes) as any) n.quaternion.fromArray((b.pose ?? HANG as any)[name] ?? [0, 0, 0, 1]);
    a.__posed = true;
    a.root.position.fromArray(b.p);
    if (b.q) a.root.quaternion.fromArray(b.q); else a.root.rotation.set(0, b.yaw ?? 0, 0);
    a.root.updateMatrixWorld(true);
    applyRemoteReach(net[b.who], { reach: b.reach });
    if (a.meeting?.()) a._noteFreeLimbs();
  };
  for (let f = 0; f < frames; f++) {
    bodies.forEach((_, i) => one(i));
    for (const b of bodies) { const a = av[b.who]; a._applyReach(1 / 60, f * 1000 / 60); a.root.updateMatrixWorld(true); }
  }
  return av;
}
const sent = (b: Body) => ({ p: b.p, yaw: b.yaw ?? 0, speed: 0, clip: 'ragdoll', pose: b.pose ?? HANG, ...(b.q ? { q: b.q } : {}), ...(b.reach ? { reach: b.reach } : {}), ...(b.xr ? { xr: b.xr } : {}) });
/** The agent's side: body_state of the first body, with the others around it. */
async function agent(bodies: Body[], detail = 'all', reader = new BodyStateReader(`http://127.0.0.1:${http.port}`)): Promise<any> {
  const seen = new Map(bodies.map((b, i) => [b.who, { who: b.who, avatar: b.rig, generation: 1, self: i === 0, connected: true, unanswered: b.unanswered, receivedAt: Date.now() - (b.age ?? 0), source: 'unknown', pose: sent(b) }]));
  return reader.read(bodies[0].who, detail, undefined, ((id: string) => seen.get(id) ?? null) as any, () => [...seen.values()] as any);
}
const goal = (av: any, limb: string): number[] => { const t = av._reach.get(limb).target(); return Array.isArray(t) ? t : t.pos; };
const apart = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
const mm = (m: number) => `${(m * 1000).toFixed(2)}mm`;
const wrist = (av: any, bone: string) => av.nodes[bone].getWorldPosition(new THREE.Vector3()).toArray();

// two bodies side by side: ada's left hand and bo's right (bo stands on ada's left, both facing +Z)
const beside = (rigA: string, rigB: string, gap: number): Body[] => [
  { who: 'ada', rig: rigA, p: [0, 0, 0], reach: { leftHand: at('bo', 'hand_r') } },
  { who: 'bo', rig: rigB, p: [gap, 0, 0], reach: { rightHand: at('ada', 'hand_l') } }];

const HANDSHAKE: Body[] = [
  { who: 'ada', rig: 'suit', p: [0, 0, 0], reach: { rightHand: at('bo', 'hand_r') } },
  { who: 'bo', rig: 'suit', p: [0, 0, 0.8], yaw: Math.PI, reach: { rightHand: at('ada', 'hand_r') } }];
/** How much of its length an arm uses to have its wrist at `place`. */
const used = (a: any, limb: string, bone: string, place: number[]) => { const ch = a._measureChain(limb); return apart(wrist(a, bone), place) / (ch.L1 + ch.L2); };
for (const [label, bodies] of [
  ['side by side, one rig', beside('suit', 'suit', 0.8)],
  ['side by side, a tall one and a small one', beside('doll', 'claude', 0.75)],
  ['face to face, right hand to right hand', HANDSHAKE],
] as [string, Body[]][]) {
  const [la, lb] = bodies.map((b) => Object.keys(b.reach)[0]);
  const av = browser(bodies), A = goal(av.ada, la), B = goal(av.bo, lb);
  const ga = av.ada.reachStatus()[la].gap, gb = av.bo.reachStatus()[lb].gap;
  check(`${label}: both hands go to one place and get there`, apart(A, B) < 1e-9 && ga < 0.02 && gb < 0.02, `places ${mm(apart(A, B))} apart, gaps ${mm(ga)} ${mm(gb)}`);
  const [pa, pb] = [av.ada.palmNow(la).normal, av.bo.palmNow(lb).normal], dot = pa.reduce((s: number, v: number, i: number) => s + v * pb[i], 0);
  check(`${label}: ...palm to palm (within 15°)`, dot < -Math.cos(15 * Math.PI / 180) && (la === 'rightHand' ? pa[0] > 0.8 && pb[0] < -0.8 : pa[0] > -0.1 && pb[0] < 0.1), JSON.stringify([pa, pb]));
  if (bodies[1].rig === 'claude') check(`${label}: ...and the short arm keeps some of its length`, used(av.bo, lb, 'rightUpperArm', A) < 1.05 && used(av.ada, la, 'leftUpperArm', A) < 1.2);
  check(`${label}: the place doesn't drift`, apart(goal(browser(bodies, 60, av).ada, la), A) < 1e-9);
  const seen = await agent(bodies), ev = seen.reachEvaluation?.[la];
  const bones = [[seen, av.ada, la], [await agent([bodies[1], bodies[0]]), av.bo, lb]].map(([r, body, l]: any) => r.joints ? apart(r.joints[l].position, wrist(body, l)) : 9);
  check(`${label}: body_state has the browser's place, and both hands within 2cm`, !!ev?.target && apart(ev.target, A) < 0.002 && bones.every((d) => d < 0.02), JSON.stringify([ev?.target, A, ev?.why, bones]));
  check(`${label}: body_state says they're holding hands`, seen.ok && seen.meetings?.length === 1 && seen.meetings[0].state === 'holding' && seen.meetings[0].with === 'bo' && /, holding hands with bo/.test(seen.summary), JSON.stringify([seen.error, seen.meetings, seen.summary]));
}
{
  const limb = (length: number) => ({ root: [0.1, 1.3, 0.2], tip: [0.13, 0.7, 0.24], length }), lengths = Array.from({ length: 200 }, (_, i) => 0.4 + i * 0.0013);
  check('a hand that has arrived isn\'t gone again at the first wobble', arrives(0.06, true) && !arrives(0.06) && !arrives(0.08, true));
  check('two shoulders in one spot still have a place to meet', lengths.every((l) => meetAt(limb(l), limb(l)).pos.every(Number.isFinite)));
}
const turn = (q: number[], deg: number) => new THREE.Quaternion(Math.sin(deg * Math.PI / 360), 0, 0, Math.cos(deg * Math.PI / 360)).multiply(new THREE.Quaternion(...q)).toArray();
{
  // walking: arms that swing out of step
  const bodies = beside('suit', 'suit', 0.75);
  let av: any, gap = 0, off = 0, step = 0, last: number[] | null = null;
  for (let f = 0; f < 240; f++) {
    bodies.forEach((b, i) => {
      const deg = 28 * Math.sin(f / 60 * 2 * Math.PI + i * 3.1);
      b.pose = { ...HANG, leftUpperArm: turn(HANG.leftUpperArm, deg), rightUpperArm: turn(HANG.rightUpperArm, -deg) };
      if (av) av[b.who].__posed = false;
    });
    av = browser(bodies, 1, av);
    const now = wrist(av.ada, 'leftHand');
    if (f > 120) for (const s of [av.ada.reachStatus().leftHand, av.bo.reachStatus().rightHand]) { gap = Math.max(gap, s.gap); off = Math.max(off, s.palmResidual ?? 180); }
    if (f > 120 && last) step = Math.max(step, apart(now, last));
    last = now;
  }
  check('walking, arms swinging out of step: the palms stay together and turned to each other', gap < 0.01 && off < 15 && step < 0.05, `gap ${mm(gap)}, ${off.toFixed(0)}° off, hand steps ${mm(step)} a frame`);
}
{
  // ada stands, bo lies on the ground on their back, out of reach
  const bodies: Body[] = [{ who: 'ada', rig: 'doll', p: [0, 0, 0], reach: { leftHand: at('bo', 'hand_r') } },
    { who: 'bo', rig: 'claude', p: [1.0, 0.1, 0.6], q: LIE, reach: { rightHand: at('ada', 'hand_l') } }];
  const av = browser(bodies), A = goal(av.ada, 'leftHand'), B = goal(av.bo, 'rightHand'), seen = await agent(bodies), m = seen.meetings?.[0];
  check('one lying and one standing, too far: one place still, and each arm goes out towards it', apart(A, B) < 1e-9
    && apart(wrist(av.ada, 'leftHand'), A) < apart(wrist(av.ada, 'leftUpperArm'), A) - 0.25, JSON.stringify([A, B]));
  check('...and body_state says how far apart, sideways and in height', m?.state === 'apart' && m.short.height > 0.1 && m.short.sideways > 0.01
    && /apart sideways and \d\.\d\dm in height/.test(seen.summary), JSON.stringify([m, seen.summary]));
}
{
  // both on their backs, side by side, propped up a little so the arms slope to the ground: the palms lie one on the other, and the lower one doesn't sink below where a hand rested
  const bodies = beside('claude', 'claude', 0.75).map((b) => ({ ...b, p: [b.p[0], 0.3, 0], q: LIE, pose: { ...HANG, leftUpperArm: turn(HANG.leftUpperArm, 25), rightUpperArm: turn(HANG.rightUpperArm, 25) } })), alone = browser(bodies.map((b) => ({ ...b, reach: undefined })), 1), av = browser(bodies);
  const ys = [wrist(av.ada, 'leftHand')[1], wrist(av.bo, 'rightHand')[1]], rested = wrist(alone.ada, 'leftHand')[1], normal = av.ada._reach.get('leftHand').target().normal;
  check('lying side by side: they meet, and no hand sinks or slants', av.ada.reachStatus().leftHand.gap < 0.02 && av.bo.reachStatus().rightHand.gap < 0.02
    && ys.every((y) => y > rested) && Math.abs(normal[1]) > 0.98, JSON.stringify([ys, rested, normal]));
}
{
  // three in a ring, facing inward: three separate pairs
  const names = ['ada', 'bo', 'cy'];
  const ring: Body[] = names.map((who, i) => {
    const a = i * 2 * Math.PI / 3, next = names[(i + 1) % 3], last = names[(i + 2) % 3];
    return { who, rig: ['suit', 'claude', 'doll'][i], p: [Math.sin(a) * 0.6, 0, Math.cos(a) * 0.6], yaw: a + Math.PI, reach: { rightHand: at(next, 'hand_l'), leftHand: at(last, 'hand_r') } };
  });
  const av = browser(ring), seen = await agent(ring);
  const gaps = names.flatMap((n) => Object.values(av[n].reachStatus()).map((s: any) => s.gap));
  check('three in a ring: every hand meets its neighbour\'s', gaps.length === 6 && gaps.every((g) => g != null && g < 0.03)
    && names.every((n, i) => apart(goal(av[n], 'rightHand'), goal(av[names[(i + 1) % 3]], 'leftHand')) < 1e-9), gaps.map((g) => g == null ? 'none' : mm(g)).join(' '));
  check('...and body_state names both neighbours', seen.meetings?.length === 2 && seen.meetings.every((m: any) => m.state === 'holding') && new Set(seen.meetings.map((m: any) => m.with)).size === 2, JSON.stringify(seen.meetings));
}
{
  // bo lets go: ada's is a one-way reach again, with the numbers it has when bo never reached
  const bodies = beside('suit', 'claude', 0.75), av = browser(bodies), met = goal(av.ada, 'leftHand');
  bodies[1].reach = undefined;
  let step = 0, last = wrist(av.ada, 'leftHand');
  for (let f = 0; f < 200; f++) { browser(bodies, 1, av); const now = wrist(av.ada, 'leftHand'); step = Math.max(step, apart(now, last)); last = now; }
  const alone = browser([{ ...beside('suit', 'claude', 0.75)[0] }, bodies[1]], 200);
  check('one hand goes: the other\'s place is an ordinary one-way reach\'s, and it doesn\'t jump there', !av.ada.meeting?.() && apart(goal(av.ada, 'leftHand'), met) > 0.05
    && apart(goal(av.ada, 'leftHand'), goal(alone.ada, 'leftHand')) < 1e-9 && step < 0.06, mm(step));
}
{
  // a hand a headset tracks is where the person's own is: the other comes to it
  const bodies = beside('suit', 'suit', 0.7), bo = browser([bodies[1]], 1).bo, both = { ada: drawn('suit'), bo };
  bo.trackedArms = { rightHand: true };
  /** The arm as xr-body.js leaves it, over whatever the reach did. */
  const held = (deg: number) => { for (const [n, q] of Object.entries({ ...HANG, rightUpperArm: roll(deg) })) bo.nodes[n].quaternion.fromArray(q as number[]); bo.nodes.rightHand.quaternion.identity(); bo.root.updateMatrixWorld(true); };
  let palm: any;
  for (let f = 0; f < 90; f++) { browser(bodies, 1, both); held(60); palm = bo.palmNow('rightHand'); const a = both.ada; a._applyReach(1 / 60, f); a.root.updateMatrixWorld(true); }
  const to = goal(both.ada, 'leftHand'), near = bo.reachStatus().rightHand.gap; held(-60); const behind = bo.reachStatus().rightHand.gap;
  check('a tracked hand stays where it is, and the other palm comes to it', apart(to, palm.pos) < 1e-9 && both.ada.reachStatus().leftHand.gap < 0.01, JSON.stringify([to, palm.pos]));
  check('...and has arrived by where it is, not by where its reach would put it', near < 0.02 && behind > 0.3, `${near} ${behind}`);
}
await contactsFor(`http://127.0.0.1:${http.port}`, 'cloud');
{
  // what body_state calls a pair, solved and in the summary: [state] for each, '' for none
  const pair = (more: any = {}, arrived = true): Body[] => { const [a, b] = beside('suit', 'suit', 0.8); if (arrived) a.reach.leftHand.reached = b.reach.rightHand.reached = true; return [{ ...a, ...more.a }, { ...b, ...more.b }]; };
  const nim = (limb: string, point: string): Body[] => [{ who: 'ada', rig: 'suit', p: [0, 0, 0], reach: { leftHand: at('nim', point, { reached: true }) } },
    { who: 'nim', rig: 'cloud', p: [1, 0, 0], reach: { [limb]: at('ada', 'hand_l', { reached: true }) } }];
  const cases: [string, Body[], string, string, RegExp?][] = [
    ['two arrivals', pair(), 'holding', 'holding'],
    ['one arrival isn\'t two', pair({ b: { reach: { rightHand: at('ada', 'hand_l') } } }), 'holding', 'apart'],
    ['a point under another of its names', pair({ a: { reach: { leftHand: at('bo', 'right_hand', { reached: true }) } } }), 'holding', 'holding'],
    ['a mitten on a declared chain', nim('mitten_r', 'mitten_r'), 'holding', 'holding'],
    ['an antenna only aims, so no', nim('antenna', 'antenna_tip'), '', ''],
    ['a wrist is no hand', pair({ a: { reach: { leftHand: at('bo', 'wrist_r') } } }), '', ''],
    ['my own two hands', [{ who: 'ada', rig: 'suit', p: [0, 0, 0], reach: { rightHand: at('ada', 'hand_l'), leftHand: at('ada', 'hand_r') } }], '', ''],
    ['a hand of mine the world hasn\'t shown yet', pair({ a: { unanswered: ['leftHand'] } }), 'unknown', 'unknown', /hasn't said yet/],
    ['a pose too old to go by', pair({ b: { age: 20_000 } }), 'unknown', 'unknown', /too old/],
    ['a hand a headset tracks', pair({ b: { xr: { h: [0, 0, 0, 1], r: [0, 1, 0, 0, 0, 0, 1], c: [0, 0, 0, 0] } } }), 'unknown', 'unknown', /tracked by a headset/],
  ];
  const bad: string[] = [];
  for (const [label, bodies, solved, brief, why] of cases) for (const [detail, want] of [['all', solved], ['summary', brief]]) {
    const seen = await agent(bodies, detail), got = (seen.meetings ?? []).map((m: any) => m.state).join();
    if (got !== want || (why && !why.test(seen.meetings[0].why)) || /holding|joined/.test(seen.summary) !== /holding|unknown/.test(want)) bad.push(`${label}, ${detail}: ${JSON.stringify([seen.meetings, seen.summary])}`);
  }
  check('body_state calls a pair what the two hands are, and says why when it can\'t tell', !bad.length, bad.join('\n'));
  const waiting = await agent(pair({ a: { unanswered: ['leftHand'] } })), shown = await agent(pair());
  check('...and one the world hasn\'t shown yet is measured alone, toward a hand that doesn\'t come', waiting.reachEvaluation.leftHand.ok && apart(waiting.reachEvaluation.leftHand.target, shown.reachEvaluation.leftHand.target) > 0.02, JSON.stringify(waiting.reachEvaluation));
}
{
  // a person with an extra limb that floats (a tail): the browser has a limb there, as body_state has
  const av = drawn('suit'); av.bodyTags = { ok: true, fromVrm: true, chains: { tail: { mode: 'ik', stretch: 'free', nodes: ['hips', 'leftHand'] } } };
  av._nodeByName = (n: string) => av.nodes[n]; av.root.updateMatrixWorld(true);
  check('a floating limb on a body with human bones is a limb too', apart(av.palmNow('tail')?.pos ?? [9, 9, 9], wrist(av, 'leftHand')) < 1e-9 && !!av._limbNow('tail').length);
}

/** Two people, each with their own HeldHands, and the poses between them. `say` collects what each is told. */
function two() {
  let t = 0; const told: string[] = [];
  const person = (id: string, other: string) => {
    const me: any = { reach: {}, seen: null, others: () => null }, hand = id === 'ada' ? 'leftHand' : 'rightHand';
    me.hands = new HeldHands({ me: () => id, mine: () => me.reach, bagOf: () => me.seen, now: () => t,
      limbAt: (_: string, p: string) => ({ hand_l: 'leftHand', hand_r: 'rightHand' } as any)[p] ?? null,
      say: (_: string, text: string) => told.push(`${id}: ${text.replace(/ \(your.*| and you are |and you are /g, '')}`),
      letGo: (l: string) => { delete me.reach[l]; }, again: (l: string, e: any) => { me.reach[l] = { t: e.t, shown: true, reached: true }; }, short: () => ({ sideways: 1, height: 0 }) });
    me.out = () => { me.reach[hand] = { t: { who: other, point: id === 'ada' ? 'hand_r' : 'hand_l' }, shown: true, reached: true }; };
    me.hand = () => me.reach[hand];
    return me;
  };
  const ada = person('ada', 'bo'), bo = person('bo', 'ada');
  /** Each hears the other's last pose. */
  const poses = () => { for (let i = 0; i < 3; i++) { const [a, b] = [structuredClone(ada.reach), structuredClone(bo.reach)]; ada.seen = b; bo.seen = a; ada.hands.look(); bo.hands.look(); } };
  return { ada, bo, told, poses, wait: (ms: number) => { t += ms; }, hold() { ada.out(); bo.out(); poses(); return told.splice(0); } };
}
{
  const began = ['ada: holding hands', 'bo: holding hands'], over = (why: string) => `no longer holding hands: ${why}`;
  const cases: [string, (w: ReturnType<typeof two>) => void, string[], boolean][] = [
    ['one lets go', (w) => { w.bo.hands.end('rightHand'); delete w.bo.reach.rightHand; w.poses(); w.poses(); }, [`bo: ${over('your right hand let go')}`, `ada: ${over('their right hand let go, and yours with it')}`], false],
    ['one turns to a shoulder', (w) => { w.bo.reach.rightHand.t.point = 'shoulder_l'; w.bo.hands.end('rightHand'); w.poses(); }, [`bo: ${over('your right hand let go')}`, `ada: ${over('their right hand let go, and yours with it')}`], false],
    ['they drift apart and come back', (w) => { w.bo.hand().reached = false; w.poses(); w.poses(); w.bo.hand().reached = true; w.poses(); },
      [`ada: ${over("you're 1.00m apart sideways and 0.00m in height")}`, `bo: ${over("you're 1.00m apart sideways and 0.00m in height")}`, ...began], true],
    ['nothing of theirs comes for a long time', (w) => { w.ada.seen = null; for (let i = 0; i < 50; i++) { w.wait(500); w.ada.hands.look(); } }, [], true],
    ['one leaves for good', (w) => { w.ada.hands.left('bo'); w.ada.seen = null; w.wait(9000); w.ada.seen = structuredClone(w.bo.reach); w.ada.hands.look(); }, [`ada: ${over('they left, and your left hand let go')}`], false],
    ['one comes back in another avatar', (w) => { const old = w.bo.seen; w.bo.hands.anew(); w.ada.hands.left('bo'); w.ada.seen = null; w.wait(300);
      w.bo.seen = old; w.bo.hands.look(); w.bo.seen = structuredClone(w.ada.reach); w.bo.hands.look(); w.poses(); w.wait(1000); w.poses(); },
      [`bo: ${over('you left, or came in anew; your right hand still reaches for theirs')}`, `ada: ${over('they left, and your left hand let go')}`, ...began], true],
    ['one comes back and I have let go since', (w) => { w.ada.hands.left('bo'); w.ada.seen = null; w.ada.hands.end('leftHand'); w.poses(); }, [`ada: ${over('they left, and your left hand let go')}`, `bo: ${over('their left hand let go, and yours with it')}`], false],
    ['one the relay hasn\'t shown yet', (w) => { w.ada.hands.end(); w.told.length = 0; w.ada.out(); w.ada.hand().shown = false; w.poses(); if (w.ada.hands.pair('leftHand')) w.told.push('a pair'); }, [], true],
    ['held out again from afar, and not shown yet', (w) => { w.ada.hand().reached = false; w.poses(); w.told.length = 0; Object.assign(w.ada.hand(), { shown: false, reached: true }); w.ada.hands.look(); }, [], true],
  ];
  const bad: string[] = [];
  for (const [label, act, want, held] of cases) {
    const w = two(), start = w.hold(); act(w);
    if (String(start) !== String(began) || String(w.told) !== String(want) || !!w.ada.hand() !== held) bad.push(`${label}: ${JSON.stringify([start, w.told, w.ada.reach])}`);
  }
  check('each is told once when it begins and once when it ends, whatever ends it, and one who lets go ends it for both', !bad.length, bad.join('\n'));
}
/** A body for the browser's own frame: Avatar's real update() and settle(), with the parts that don't touch an arm left out. */
function whole(rig: string) {
  const av = drawn(rig), still = { update() {} };
  for (const n of ['update', 'settle', '_stepXfade', '_vrmUpdate', '_springsLimp']) av[n] = (Avatar.prototype as any)[n];
  Object.assign(av, { mixer: still, wings: still, plate: still, face: still, _lampMats: [], vrm: { ...av.vrm, update() {} } });
  for (const [name, n] of Object.entries(av.nodes) as any) n.quaternion.fromArray((HANG as any)[name] ?? [0, 0, 0, 1]);
  return av;
}
{
  // I am ada, in a browser, and bo is somebody else's body on my screen
  const me: any = { is: whole('suit') }, bo = whole('suit'), av: Record<string, any> = { bo }, told: string[] = [], told1 = () => told.splice(0).join(' | ');
  const rec: any = { id: 'bo', avatar: bo };
  initReachNet({ me: () => me.is, myId: () => 'ada', avatarOf: (id: string) => (id === 'ada' ? me.is : av[id]) ?? null, remoteOf: (id: string) => (id === 'bo' ? rec : null) });
  for (const type of ['reach', 'touch', 'release']) bus.on(type, () => told.push(`bo: ${type}`));
  bus.on('reach-meeting', ({ who, text }: any) => told.push(`${who} ${text}`));
  /** A pose of bo's arrives. */
  const theirs = (reach?: any) => { noteReachEvents(rec, { reach }); if (av.bo) applyRemoteReach(rec, { reach }); };
  let t = 0, x = 0;
  const frames = (n: number, speed = 0) => { let worst = 0; for (let i = 0; i < n; i++, t += 1000 / 60) {
    x += speed / 60;
    for (const [a, dx] of [[me.is, 0], [bo, 0.8]] as [any, number][]) { a.root.position.set(dx, 0, x); a.root.updateMatrixWorld(true); a.update(1 / 60, t); }
    settleMeetings(); me.is.root.updateMatrixWorld(true); bo.root.updateMatrixWorld(true); myReachBag();
    if (i > n / 2) worst = Math.max(worst, apart(me.is.palmNow('leftHand').pos, bo.palmNow('rightHand').pos));
  } return worst; };
  const answer = (type: string, more = {}) => reachAnswered({ type, limb: 'leftHand', n: myReachBag()?.leftHand?.n, ...more });
  const BACK = { rightHand: at('ada', 'hand_l', { reached: true }) }, HOLD = 'bo and you are holding hands (your left hand, their right hand)', OVER = 'bo and you are no longer holding hands: ';
  const hold = () => { theirs({ rightHand: at('ada', 'hand_l') }); setMyReach('leftHand', ['bo', 'hand_r']); answer('reach-shown'); frames(30); theirs(BACK); frames(30); return told1(); };
  theirs(); theirs(BACK); setMyReach('leftHand', ['bo', 'hand_r']); frames(60);
  check('a reach of mine the world has not shown moves nobody\'s hand on my screen, and nobody is told we hold hands', !me.is.meeting() && !bo.meeting() && told1() === 'bo: reach | bo: touch');
  answer('reach-refused'); frames(60);
  check('...nor when it\'s refused', !me.is._reach?.has('leftHand') && !myReachBag() && told1() === '');
  // the words of the one who reaches
  const chat: string[] = []; let look = () => {};
  theirs({ rightHand: at('ada', 'hand_l') }); reachToward('leftHand', 'bo', 'hand_r', (_: string, m: string) => chat.push(m), { schedule: (f: () => void) => { look = f; } }); answer('reach-shown');
  bo.root.position.set(5, 0, x); bo.root.updateMatrixWorld(true); look(); clearMyReach(); theirs(); theirs({ rightHand: at('ada', 'hand_l') }); told1();
  check('when the hands can\'t meet, the one who reaches is told by how much, sideways and in height', /^your left hand and bo's right hand reach for each other but don't meet yet: \d\.\d\dm apart sideways and \d\.\d\dm in height/.test(chat.at(-1)!), chat.at(-1));
  const began = hold(), worst = frames(120, 3);
  check('once it is shown the hands meet, I hear it once, and at a run, side by side, the palms stay together', began === HOLD && worst < 0.01 && told1() === '', `${began}, ${mm(worst)}`);
  setMyReach('leftHand', ['bo', 'hand_r']); theirs(BACK); frames(30); av.bo = null; frames(60); av.bo = bo; frames(30);
  check('the same hand held out again, or their body loading again, ends nothing', told1() === '' && !!myReachBag()?.leftHand?.reached && me.is.meeting());
  theirs(); frames(60);
  check('a pose of theirs without that hand ends it: mine lets go, and I hear it once', !myReachBag() && !me.is._reach?.has('leftHand') && told1() === `${OVER}their right hand let go, and yours with it`);
  const ends: [string, () => any, string][] = [['I let go', () => clearMyReach('leftHand'), `${OVER}your left hand let go`],
    ['the world refuses it now', () => { const { had, over } = answer('reach-refused')!; told.push(`${had}${over}`); }, "true You're no longer holding hands with bo."],
    ['they leave', () => { noteLeft('bo'); rec.lastReachEvt = undefined; }, `${OVER}they left, and your left hand let go`]];
  const got = ends.map(([, end]) => { const start = hold(); end(); theirs(); frames(60); return `${start} ${told1()} ${!!myReachBag()}`; });
  check('I let go, the world takes it back, they leave: I hear it once each, not again when their hand goes too, and mine is down', ends.every(([, , want], i) => got[i].endsWith(`${HOLD} ${want} false`)), JSON.stringify(got));
  rec.lastReachEvt = undefined; theirs(BACK); const back = !!myReachBag()?.leftHand; answer('reach-shown'); frames(60);
  check('they come back in another avatar with that hand still out: I reach again, and we hold hands again', back && told1() === HOLD);
  me.is = whole('suit'); bus.emit('avatar-worn', 'suit'); bus.emit('participant-sessions', []); const anew = told1(); answer('reach-shown'); frames(60);
  check('I change into another avatar: my hand still reaches, in the new body too', anew === `${OVER}you left, or came in anew; your left hand still reaches for theirs` && me.is.reachStatus().leftHand?.gap < 0.02, anew);
  frames(1);
  const { settle } = me.is, drew: string[] = [], said = bo.settle; me.is.settle = () => { throw new Error('ada\'s frame'); }; bo.settle = function (...a: any[]) { drew.push('bo'); return said.apply(this, a); };
  frames(1); me.is.settle = settle; bo.settle = said;
  check('a fault in one body\'s frame leaves the other drawn', drew.length === 1);
  setMyReach('leftHand', ['bo', 'hand_r'], { palm: false }); answer('reach-shown'); frames(90);
  check('with palm: false the palm still comes to the place, not the wrist', me.is.meeting() && apart(me.is.palmNow('leftHand').pos, goal(me.is, 'leftHand')) < 0.02);
  clearMyReach(); initReachNet({ me: () => null, myId: () => null, remoteOf: () => null });
}
http.stop(true);
process.exit(tally.failed ? 1 : 0);

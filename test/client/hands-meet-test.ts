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
const { limbEnd } = await import('../../shared/reach-order.js');
const { arrives, diffReach } = await import('../../shared/reach-wire.js');
const { serverNow } = await import('../../client/lib/server-clock.js');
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
type Body = { who: string; rig: string; p: number[]; yaw?: number; q?: number[]; pose?: Record<string, number[]>; reach?: any; xr?: any; age?: number; clip?: string };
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
/** The idle clip here puts the hips over the root: back to where the rig has them, as browser() does. */
const hips = (rig: string) => { const [x, , z] = RIG[rig]?.P.hips ?? [0, 0, 0]; return { hips: { t: [x, 0, z] } }; };
const sent = (b: Body) => ({ p: b.p, yaw: b.yaw ?? 0, speed: 0, clip: b.clip ?? 'idle', pose: { ...hips(b.rig), ...(b.pose ?? HANG) }, ...(b.q ? { q: b.q } : {}), ...(b.reach ? { reach: b.reach } : {}), ...(b.xr ? { xr: b.xr } : {}) });
/** The agent's side: body_state of the first body, with the others around it. */
async function agent(bodies: Body[], detail = 'all', reader = new BodyStateReader(`http://127.0.0.1:${http.port}`)): Promise<any> {
  const seen = new Map(bodies.map((b, i) => [b.who, { who: b.who, avatar: b.rig, generation: 1, self: i === 0, connected: true, receivedAt: Date.now() - (b.age ?? 0), source: 'unknown', pose: sent(b) }]));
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
  for (const b of bodies) for (const e of Object.values(b.reach) as any[]) e.reached = true;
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
    return { who, rig: ['suit', 'claude', 'doll'][i], p: [Math.sin(a) * 0.6, 0, Math.cos(a) * 0.6], yaw: a + Math.PI, reach: { rightHand: at(next, 'hand_l', { reached: true }), leftHand: at(last, 'hand_r', { reached: true }) } };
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
{
  // what body_state calls a pair, '' for none: the same in the summary, read first and with nothing read before it, and solved
  const pair = (more: any = {}, arrived = true): Body[] => { const [a, b] = beside('suit', 'suit', 0.8); if (arrived) a.reach.leftHand.reached = b.reach.rightHand.reached = true; return [{ ...a, ...more.a }, { ...b, ...more.b }]; };
  const nim = (limb: string, point: string): Body[] => [{ who: 'ada', rig: 'suit', p: [0, 0, 0], reach: { leftHand: at('nim', point, { reached: true }) } },
    { who: 'nim', rig: 'cloud', p: [1, 0, 0], reach: { [limb]: at('ada', 'hand_l', { reached: true }) } }];
  const once = pair({ b: { reach: { rightHand: at('ada', 'hand_l') } } });
  const cases: [string, Body[], string, RegExp?][] = [
    ['a mitten on a declared chain', nim('mitten_r', 'mitten_r'), 'holding'],
    ['two arrivals', pair(), 'holding'],
    ['two arrivals, wherever the reader would put the hands', pair({ b: { p: [3, 0, 0] } }), 'holding'],
    ['one arrival isn\'t two', once, 'apart'],
    ['a point under another of its names', pair({ a: { reach: { leftHand: at('bo', 'right_hand', { reached: true }) } } }), 'holding'],
    ['an antenna only aims, so no', nim('antenna', 'antenna_tip'), ''],
    ['a wrist is no hand', pair({ a: { reach: { leftHand: at('bo', 'wrist_r') } } }), ''],
    ['my own two hands', [{ who: 'ada', rig: 'suit', p: [0, 0, 0], reach: { rightHand: at('ada', 'hand_l'), leftHand: at('ada', 'hand_r') } }], ''],
    ['a limp body', pair({ b: { clip: 'ragdoll' } }), ''],
    ['a pose too old to go by', pair({ b: { age: 20_000 } }), 'unknown', /too old/],
    ['a hand a headset tracks', [once[0], { ...once[1], xr: { h: [0, 0, 0, 1], r: [0, 1, 0, 0, 0, 0, 1], c: [0, 0, 0, 0] } }], 'unknown', /tracked by a headset/],
  ];
  const bad: string[] = [];
  for (const [label, bodies, want, why] of cases) for (const detail of ['summary', 'all']) {
    const seen = await agent(bodies, detail), got = (seen.meetings ?? []).map((m: any) => m.state).join();
    if (got !== want || (why && !why.test(seen.meetings[0].why)) || /holding|joined/.test(seen.summary) !== /holding|unknown/.test(want)) bad.push(`${label}, ${detail}: ${JSON.stringify([seen.meetings, seen.summary])}`);
  }
  check('body_state calls a pair what the two hands are, and says why when it can\'t tell', !bad.length, bad.join('\n'));
}
{
  // a person with an extra limb that floats (a tail): the browser has a limb there, as body_state has
  const av = drawn('suit'); av.bodyTags = { ok: true, fromVrm: true, chains: { tail: { mode: 'ik', stretch: 'free', nodes: ['hips', 'leftHand'] } } };
  av._nodeByName = (n: string) => av.nodes[n]; av.root.updateMatrixWorld(true);
  const paw = (stretch: any) => limbEnd('pad', { pad: { node: 'Pad' } } as any, { paw: { mode: 'ik', stretch, nodes: ['Pad'] } } as any);
  check('a limb that can\'t leave its body meets nobody\'s: there is no place it could be brought to', paw('free') === 'paw' && paw(1) === null);
  check('a floating limb on a body with human bones is a limb too', apart(av.palmNow('tail')?.pos ?? [9, 9, 9], wrist(av, 'leftHand')) < 1e-9 && !!av._limbNow('tail').length);
}

/** Two people, each with their own HeldHands, and the poses between them. `told` collects what each is told. */
function two() {
  let t = 0; const told: string[] = [];
  const person = (id: string, other: string) => {
    const me: any = { reach: {}, seen: null, events: true }, hand = id === 'ada' ? 'leftHand' : 'rightHand';
    me.hands = new HeldHands({ me: () => id, bagOf: (who: string) => (who === id ? me.reach : me.seen), now: () => t,
      limbAt: (_: string, p: string) => ({ hand_l: 'leftHand', hand_r: 'rightHand' } as any)[p] ?? null, say: (text: string) => told.push(`${id}: ${text}`),
      letGo: (l: string) => { delete me.reach[l]; }, again: (l: string, e: any) => { me.reach[l] = { t: e.t }; me.easing = 2; } });
    /** My solver's frame: my hand has arrived once theirs is there too. */
    me.solve = () => { if (me.easing) me.easing--; for (const [l, e] of Object.entries(me.reach) as any) if (me.seen && !me.far && !me.easing && !me.hands.waits(l)) e.reached = true; else delete e.reached; };
    /** A pose of theirs arrives. */
    me.hears = (reach: any) => { const prev = me.seen; me.seen = structuredClone(reach); const evs = prev ? diffReach(prev, reach, id).filter((e: any) => !me.hands.covers(other, e)) : [];
      for (const e of evs) if (e.type !== 'reach') told.push(`${id}: ${e.type}`); me.hands.look(); me.solve(); me.hands.look(); };
    me.out = () => { me.reach[hand] = { t: { who: other, point: id === 'ada' ? 'hand_r' : 'hand_l' } }; };
    me.down = () => { delete me.reach[hand]; for (const s of me.hands.end(hand)) told.push(`${id}: ${s}`); };
    return me;
  };
  const ada = person('ada', 'bo'), bo = person('bo', 'ada');
  const poses = (n = 4) => { for (let i = 0; i < n; i++) { const [a, b] = [structuredClone(ada.reach), structuredClone(bo.reach)]; ada.hears(b); bo.hears(a); } };
  return { ada, bo, told, poses, wait: (ms: number) => { t += ms; }, hold() { ada.out(); bo.out(); poses(); return told.splice(0).sort(); } };
}
{
  const on = (id: string) => `${id}: you and ${id === 'ada' ? 'bo' : 'ada'} are holding hands`, off = (id: string) => `${id}: you and ${id === 'ada' ? 'bo' : 'ada'} aren't holding hands any more`;
  const both = [off('ada'), off('bo')], again = [...both, on('ada'), on('bo')];
  type World = ReturnType<typeof two>;
  /** Bo comes in anew: Ada hears a leave. `late`: what Bo sees of Ada's hand is still from before. */
  const swap = (w: World, away: number) => { const old = structuredClone(w.ada.reach); w.ada.seen = null; w.ada.hands.left('bo'); w.wait(away); delete w.bo.reach.rightHand.reached; w.bo.hands.anew(); w.bo.hears(old); w.bo.hears(old); };
  const cases: [string, (w: World) => void, string[], boolean, boolean?][] = [
    ['one lets go', (w) => { w.bo.down(); w.poses(); }, both, false],
    ['one turns to a shoulder', (w) => { w.bo.reach.rightHand = { t: { who: 'ada', point: 'shoulder_l' } }; w.poses(); }, [...both, 'ada: touch'], false, true],
    ['one goes limp', (w) => { w.ada.hears({}); w.bo.down(); w.poses(); }, both, false],
    ['they drift apart and come back', (w) => { w.bo.far = w.ada.far = true; w.poses(); w.bo.far = w.ada.far = false; w.poses(); }, again, true, true],
    ['they drift apart and then one lets go', (w) => { w.bo.far = w.ada.far = true; w.poses(); w.bo.down(); w.poses(); }, [...both, 'ada: release', 'bo: release'], false],
    ['one leaves for good', (w) => { w.ada.seen = null; w.ada.hands.left('bo'); w.wait(9000); w.ada.hears(w.bo.reach); w.ada.hears(w.bo.reach); }, [off('ada')], false, true],
    ['one comes back in another avatar', (w) => { swap(w, 300); w.poses(6); }, again, true, true],
    ['one comes back after a minute, and the other has let go', (w) => { swap(w, 9000); w.poses(); w.wait(6000); w.poses(); }, [...both, 'ada: release'], false],
    ['one comes back and I have let go since', (w) => { swap(w, 300); w.ada.hands.end("leftHand"); w.poses(); w.wait(6000); w.poses(); }, [...both, 'ada: release'], false],
    ['the same hand under another of its names', (w) => { w.ada.reach.leftHand.t.point = 'hand_r'; w.poses(); }, [], true, true],
  ];
  const bad: string[] = [];
  for (const [label, act, want, adas, bos = false] of cases) {
    const w = two(), start = w.hold(); act(w); const got = [...w.told].sort();
    if (String(start) !== String([on('ada'), on('bo')]) || String(got) !== String([...want].sort()) || !!w.ada.reach.leftHand !== adas || !!w.bo.reach.rightHand !== bos) bad.push(`${label}: ${JSON.stringify([start, w.told, w.ada.reach, w.bo.reach])}`);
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
  const rec: any = { id: 'bo', avatar: bo, buf: [] };
  initReachNet({ me: () => me.is, myId: () => 'ada', avatarOf: (id: string) => (id === 'ada' ? me.is : av[id]) ?? null, remoteOf: (id: string) => (id === 'bo' ? rec : null) });
  for (const type of ['reach', 'touch', 'release']) bus.on(type, () => told.push(`bo: ${type}`));
  bus.on('reach-meeting', ({ text }: any) => told.push(text));
  /** A pose of bo's arrives. */
  const theirs = (reach?: any, clip = 'idle') => { rec.buf = [{ clip, reach, t: serverNow() }]; noteReachEvents(rec, { reach, clip }); if (av.bo) applyRemoteReach(rec, { reach }); };
  let t = 0, x = 0;
  const frames = (n: number, speed = 0) => { let worst = 0; for (let i = 0; i < n; i++, t += 1000 / 60) {
    x += speed / 60;
    for (const [a, dx] of [[me.is, 0], [bo, 0.8]] as [any, number][]) { a.root.position.set(dx, 0, x); a.root.updateMatrixWorld(true); a.update(1 / 60, t); }
    settleMeetings(); me.is.root.updateMatrixWorld(true); bo.root.updateMatrixWorld(true); myReachBag();
    if (i > n / 2) worst = Math.max(worst, apart(me.is.palmNow('leftHand').pos, bo.palmNow('rightHand').pos));
  } return worst; };
  const answer = (type: string, more = {}) => reachAnswered({ type, limb: 'leftHand', n: myReachBag()?.leftHand?.n, ...more });
  const BACK = { rightHand: at('ada', 'hand_l', { reached: true }) }, HOLD = 'you and bo are holding hands', OVER = 'you and bo aren\'t holding hands any more';
  const hold = () => { theirs({ rightHand: at('ada', 'hand_l') }); setMyReach('leftHand', ['bo', 'hand_r']); answer('reach-shown'); frames(30); theirs(BACK); frames(30); return told1(); };
  theirs(); theirs(BACK); setMyReach('leftHand', ['bo', 'hand_r']); frames(60);
  check('a reach of mine the world has not shown moves nobody\'s hand on my screen, and nobody is told we hold hands', !me.is.meeting() && !bo.meeting() && told1() === 'bo: reach | bo: touch');
  answer('reach-refused'); frames(60);
  check('...nor when it\'s refused', !me.is._reach?.has('leftHand') && !myReachBag() && told1() === '');
  // the words of the one who reaches
  const chat: string[] = []; let look = () => {};
  theirs({ rightHand: at('ada', 'hand_l') }); reachToward('leftHand', 'bo', 'hand_r', (_: string, m: string) => chat.push(m), { schedule: (f: () => void) => { look = f; } }); answer('reach-shown');
  bo.root.position.set(5, 0, x); bo.root.updateMatrixWorld(true); look(); clearMyReach(); theirs(); theirs({ rightHand: at('ada', 'hand_l') }); told1();
  check('when the hands can\'t meet, the one who reaches is told by how much, sideways and in height', /^your left hand and bo's right hand reach for each other, \d\.\d\dm apart sideways and \d\.\d\dm in height$/.test(chat.at(-1)!), chat.at(-1));
  const began = hold(), worst = frames(120, 3);
  check('once it is shown the hands meet, I hear it once, and at a run, side by side, the palms stay together', began === HOLD && worst < 0.01 && told1() === '', `${began}, ${mm(worst)}`);
  setMyReach('leftHand', ['bo', 'right_hand']); theirs(BACK); frames(30);
  check('the same hand held out again, by any of its names, ends nothing', told1() === '' && !!myReachBag()?.leftHand?.reached && me.is.meeting());
  av.bo = null; frames(2); const unloaded = told1(); av.bo = bo; frames(30); const loaded = told1(); rec.buf[0].t -= 6000; frames(2); const old = told1(); theirs(BACK); frames(2);
  check('a body that is loading, or whose pose is old, holds nobody\'s; and then it does again', String([unloaded, loaded, old, told1()]) === String([OVER, HOLD, OVER, HOLD]) && !!myReachBag()?.leftHand, JSON.stringify([unloaded, loaded, old]));
  theirs(); frames(60);
  check('a pose of theirs without that hand ends it: mine lets go, and I hear it once', !myReachBag() && !me.is._reach?.has('leftHand') && told1() === OVER);
  const ends: [string, () => any, string][] = [['I let go', () => clearMyReach('leftHand'), OVER],
    ['they go limp', () => theirs(BACK, 'ragdoll'), OVER], ['I go limp', () => { me.is._limp = true; if (myReachBag()) told.push('still out'); me.is._limp = false; }, OVER],
    ['the world refuses it now', () => { const { had, over } = answer('reach-refused')!; told.push(`${had}${over}`); }, "true You and bo aren't holding hands any more."],
    ['they leave', () => { rec.buf = []; noteLeft('bo'); rec.lastReachEvt = undefined; }, OVER]];
  const got = ends.map(([, end]) => { const start = hold(); end(); theirs(); frames(60); return `${start} ${told1()} ${!!myReachBag()}`; });
  check('I let go, the world takes it back, they leave: I hear it once each, not again when their hand goes too, and mine is down', ends.every(([, , want], i) => got[i].endsWith(`${HOLD} ${want} false`)), JSON.stringify(got));
  rec.lastReachEvt = undefined; theirs(BACK); const back = !!myReachBag()?.leftHand; answer('reach-shown'); frames(60);
  check('they come back in another avatar with that hand still out: I reach again, and we hold hands again', back && told1() === HOLD);
  me.is = whole('claude'); bus.emit('avatar-worn', 'claude'); frames(40); bus.emit('participant-sessions', []); answer('reach-shown'); frames(40); const anew = told1(), stale = !!myReachBag()?.leftHand?.reached;
  theirs({}); frames(5); const waits = !!myReachBag()?.leftHand; theirs({ rightHand: at('ada', 'hand_l') }); frames(30); theirs(BACK); frames(5); const since = told1();
  check('I change into another avatar: told once, my hand still reaches, and it holds theirs again only once they give it anew', anew === OVER && !stale && waits && since === `bo: reach | ${HOLD}` && me.is.reachStatus().leftHand?.gap < 0.02, JSON.stringify([anew, stale, waits, since]));
  const cy = whole('suit'); av.cy = cy; applyRemoteReach({ id: 'cy', avatar: cy }, { reach: { rightHand: at('bo', 'hand_r') } });
  const settles: string[] = []; for (const [n, a] of [['ada', me.is], ['bo', bo], ['cy', cy]] as [string, any][]) { const real = a.settle; a.settle = function (...x: any[]) { settles.push(n); return real.apply(this, x); }; }
  cy.root.position.set(0.8, 0, x + 0.5); cy.root.updateMatrixWorld(true); cy.update(1 / 60, t); frames(1);
  check('somebody who reaches for a hand that is held is drawn after it, wherever they come in the order', settles.join() === 'ada,bo,cy', settles.join());
  const { settle } = me.is, drew: string[] = [], said = bo.settle; me.is.settle = () => { throw new Error('ada\'s frame'); }; bo.settle = function (...a: any[]) { drew.push('bo'); return said.apply(this, a); };
  frames(1); me.is.settle = settle; bo.settle = said;
  check('a fault in one body\'s frame leaves the other drawn', drew.length === 1);
  setMyReach('leftHand', ['bo', 'hand_r'], { palm: false }); answer('reach-shown'); frames(90);
  check('with palm: false the palm still comes to the place, not the wrist', me.is.meeting() && apart(me.is.palmNow('leftHand').pos, goal(me.is, 'leftHand')) < 0.02);
  clearMyReach(); initReachNet({ me: () => null, myId: () => null, remoteOf: () => null });
}
http.stop(true);
process.exit(tally.failed ? 1 : 0);

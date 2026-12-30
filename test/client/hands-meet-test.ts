/**
 * Two hands that reach for each other meet: the browser's own reach (Avatar, reach-net) and body_state on the same poses.
 *
 *   bun test/client/hands-meet-test.ts
 */
import { readFileSync } from 'node:fs';
import { THREE, frameBody } from '../fixtures/reach-frame-fixture.ts';
import { glbOf, postureFixture } from '../fixtures/body-fixture.ts';
import { mkCheck } from '../harness/harness.ts';
const { initReachNet, applyRemoteReach, noteReachEvents, reachToward, incomingReaches, setMyReach, clearMyReach, myReachBag, reachAnswered } = await import('../../client/lib/player/reach-net.js');
const { Avatar, settleMeetings } = await import('../../client/lib/avatar/avatar.js');
const { bus } = await import('../../client/lib/base.js');
const { setHidden, useIdentities } = await import('../../client/lib/hidden.js');
const { endedWords, heldWords, meetAt } = await import('../../shared/reach-meet.js');
const { limbEnd } = await import('../../shared/reach-order.js');
const { arrives } = await import('../../shared/reach-wire.js');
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
  if (path.endsWith('/gone')) return new Response('', { status: 503 });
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
async function agent(bodies: Body[], detail = 'all', reader = new BodyStateReader(`http://127.0.0.1:${http.port}`), meanwhile?: () => void): Promise<any> {
  const see = () => new Map(bodies.map((b, i) => [b.who, { who: b.who, avatar: b.rig, generation: 1, self: i === 0, connected: true, receivedAt: Date.now() - (b.age ?? 0), source: 'unknown', pose: sent(b) }]));
  let seen = see();
  const read = reader.read(bodies[0].who, detail, undefined, ((id: string) => seen.get(id) ?? null) as any, () => [...seen.values()] as any);
  if (meanwhile) { meanwhile(); seen = see(); }
  return read;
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
  check(`${label}: body_state says they're holding hands`, seen.ok && seen.meetings?.length === 1 && seen.meetings[0].state === 'holding' && seen.meetings[0].with === 'bo' && /, holding hands with ⟨bo⟩ \((left, their right|right, their right)\)/.test(seen.summary), JSON.stringify([seen.error, seen.meetings, seen.summary]));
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
    ['my own pose too old to go by', pair({ a: { age: 20_000 } }), 'unknown', /your last pose is too old/],
    ['a hand a headset tracks', [once[0], { ...once[1], xr: { h: [0, 0, 0, 1], r: [0, 1, 0, 0, 0, 0, 1], c: [0, 0, 0, 0] } }], 'unknown', /tracked by a headset/],
  ];
  const bad: string[] = [];
  for (const [label, bodies, want, why] of cases) for (const detail of ['summary', 'all']) {
    const seen = await agent(bodies, detail), got = (seen.meetings ?? []).map((m: any) => m.state).join();
    if (got !== want || (why && !why.test(seen.meetings[0].why)) || /holding|joined/.test(seen.summary) !== /holding|unknown/.test(want)) bad.push(`${label}, ${detail}: ${JSON.stringify([seen.meetings, seen.summary])}`);
  }
  const twirl = await agent(pair({ a: { clip: 'twirl' } }, false)); if (twirl.meetings?.[0]?.state !== 'unknown' || !/isn't one body_state evaluates/.test(twirl.meetings[0].why)) bad.push(JSON.stringify(twirl.meetings));
  // my own model can't be read, or my clip changes to one it doesn't evaluate while it is
  const broken = await agent(pair({ a: { rig: 'gone' } }, false)); if (broken.ok || broken.meetings?.[0]?.state !== 'unknown' || !broken.meetings[0].why || /not touching yet/.test(broken.summary)) bad.push(JSON.stringify([broken.meetings, broken.summary]));
  const moved = pair({}, false), late = agent(moved, 'all', undefined, () => { moved[0].clip = 'twirl'; }), turned = await late; if (turned.ok || turned.meetings?.[0]?.state !== 'unknown' || !turned.meetings[0].why) bad.push(JSON.stringify([turned.meetings, turned.error]));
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
  const words = { touch: heldWords, release: endedWords } as any, remotes = new Map([['bo', rec]]);
  const panel = () => incomingReaches('ada', remotes).map((x: any) => x.state).join();
  let painted = ''; for (const type of ['reach', 'touch', 'release']) bus.on(type, ({ pair }: any) => { painted = panel(); told.push(`bo ${pair ? words[type](pair) : type}`); });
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
  const OUT = { rightHand: at('ada', 'hand_l') }, BACK = { rightHand: at('ada', 'hand_l', { reached: true }) };
  const HOLD = 'bo and you are holding hands (your left, their right)', OVER = 'bo lets go of your left hand, which goes down too';
  /** Bo's hand is out first, mine comes to it, and Bo's screen says it has arrived too. */
  const hold = () => { theirs(OUT); setMyReach('leftHand', ['bo', 'hand_r']); answer('reach-shown'); frames(30); theirs(BACK); frames(30); return told1(); };
  theirs(); theirs(BACK); setMyReach('leftHand', ['bo', 'hand_r']); frames(60);
  check('a reach of mine the world has not shown moves nobody\'s hand on my screen, and nobody is told we hold hands', !me.is.meeting() && !bo.meeting() && told1() === 'bo reach | bo touch');
  answer('reach-refused'); frames(60);
  check('...nor when it\'s refused', !me.is._reach?.has('leftHand') && !myReachBag() && told1() === '');
  // the words of the one who reaches
  const chat: string[] = []; let look = () => {};
  theirs(OUT); reachToward('leftHand', 'bo', 'hand_r', (_: string, m: string) => chat.push(m), { schedule: (f: () => void) => { look = f; } }); answer('reach-shown');
  bo.root.position.set(5, 0, x); bo.root.updateMatrixWorld(true); look(); clearMyReach(); theirs(); told1();
  check('when the hands can\'t meet, the one who reaches is told by how much, sideways and in height', /^your left hand and bo's right hand reach for each other, \d\.\d\dm apart sideways and \d\.\d\dm in height$/.test(chat.at(-1)!), chat.at(-1));
  // a hold begins once, whichever hand is there last
  const second = hold(), worst = frames(120, 3), quiet = told1();
  check('once it is shown the hands meet, I hear it once, and at a run, side by side, the palms stay together', second === `bo reach | ${HOLD}` && worst < 0.01 && quiet === '', `${second}, ${mm(worst)}, ${quiet}`);
  check('...and Settings has their hand as touching while it does', painted === 'contact' && panel() === 'contact', `${painted} ${panel()}`);
  theirs(); frames(60); told1(); theirs(BACK); told1(); setMyReach('leftHand', ['bo', 'hand_r']); answer('reach-shown'); const early = told1(); frames(30);
  check('...and once too when my hand is the last to arrive', early === '' && told1() === HOLD, early);
  // what changes nothing about it
  setMyReach('leftHand', ['bo', 'right_hand'], { palm: false }); theirs({ rightHand: { ...at('ada', 'hand_l', { reached: true }), palm: false } }); frames(30);
  check('the same hand held out again, by another of its names or with the palm left alone, ends nothing', told1() === '' && !!myReachBag()?.leftHand?.reached && me.is.meeting());
  bus.emit('avatar-worn', 'suit'); me.is = whole('claude'); bus.emit('avatar-worn', 'claude'); frames(40);
  check('nor does a new file of my body, as long as nobody saw me leave', told1() === '' && me.is.reachStatus().leftHand?.gap < 0.02 && !!myReachBag()?.leftHand?.reached);
  av.bo = null; frames(2); av.bo = bo; rec.buf[0].t -= 6000; frames(30); theirs(BACK); frames(2);
  check('nor a body that loads for a while, or a pose that is late', told1() === '' && !!myReachBag()?.leftHand);
  // what ends it: mine is down, and each is said once. When it was I, their hand going down as well is their own event
  me.is = whole('suit'); clearMyReach(); theirs(); frames(60); told1();
  const PLAIN = 'bo release', ends: [string, () => any, string][] = [
    ['their hand goes', () => theirs(), OVER], ['their hand goes, and hadn\'t arrived', () => { theirs(OUT); theirs(); }, 'bo withdraws their right hand, and your left hand goes down too'], ['they go limp', () => theirs(BACK, 'ragdoll'), OVER],
    ['they turn it to my shoulder', () => theirs({ rightHand: at('ada', 'shoulder_l') }), `${OVER} | bo reach | ${PLAIN}`],
    ['they leave', () => { bus.emit('participant-teardown', 'bo'); rec.lastReachEvt = undefined; }, OVER],
    ['I come in anew', () => bus.emit('participant-sessions', []), `bo and you no longer reach for each other (your left, their right) | ${PLAIN}`],
    ['I let go', () => clearMyReach('leftHand'), PLAIN],
    ['the world refuses it now', () => told.push(`${answer('reach-refused')!.had}`), `true | ${PLAIN}`],
    ['I block them', () => { useIdentities((n: string) => (n === 'bo' ? 'u-bo' : null)); setHidden('u-bo', 'hide', true, 'bo'); bus.emit('participant-teardown', 'bo'); rec.lastReachEvt = undefined; setHidden('u-bo', 'hide', false, 'bo'); }, '']];
  const got = ends.map(([, end]) => { hold(); end(); const down = !myReachBag(); theirs(); frames(60); return `${told1()} ${down} ${panel()}`; });
  check('whatever ends it, my hand is down at once, I hear it once and never why, and Settings has nothing left', ends.every(([, , want], i) => got[i] === `${want} true `), JSON.stringify(got));
  hold(); theirs(); const cleared = painted; frames(60); told1();
  check('...at the event itself, though their arm is still drawn coming down', cleared === '', cleared);
  theirs({}); setMyReach('leftHand', ['bo', 'shoulder_r']); answer('reach-shown'); setHidden('u-bo', 'hide', true, 'bo'); bus.emit('participant-teardown', 'bo'); const oneWay = !myReachBag(); setHidden('u-bo', 'hide', false, 'bo');
  check('whom I block I don\'t reach for either, though they never reached back', oneWay);
  theirs(OUT); setMyReach('leftHand', ['bo', 'hand_r']); frames(5); theirs(); const crossed = !!myReachBag(); clearMyReach(); frames(60); told1();
  check('their hand goes before the world has shown mine: mine stays out, as any reach', crossed);
  hold(); const paw = whole('suit'); paw.setReach = () => false; me.is = paw; bus.emit('avatar-worn', 'cloud');
  check('a body without that limb drops the reach, and says nothing of it', !myReachBag() && told1() === ''); me.is = whole('suit'); theirs(); hold();
  // changing into another body is coming in anew, and is said while I still have the limb that held
  bus.emit('body-changing'); me.is = paw; bus.emit('avatar-worn', 'cloud'); bus.emit('participant-sessions', []); const changed = told1(); me.is = whole('suit'); theirs(); frames(60); told1();
  check('changing into a body without that limb says once that the hold is over', changed === 'bo and you no longer reach for each other (your left, their right)', changed); hold();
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

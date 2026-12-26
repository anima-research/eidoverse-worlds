/**
 * Two hands that reach for each other meet: the browser's own reach (Avatar, reach-net) and body_state on the same poses.
 *
 *   bun test/client/hands-meet-test.ts
 */
import { readFileSync } from 'node:fs';
import { THREE, frameBody, rigNamed } from '../fixtures/reach-frame-fixture.ts';
import { glbOf, postureFixture } from '../fixtures/body-fixture.ts';
import { mkCheck } from '../harness/harness.ts';
const { initReachNet, applyRemoteReach, setMyReach, clearMyReach, myReachBag, reachAnswered, noteHolds } = await import('../../client/lib/player/reach-net.js');
const { settleMeetings } = await import('../../client/lib/avatar/meeting.js');
const { Avatar } = await import('../../client/lib/avatar/avatar.js');
const { bus } = await import('../../client/lib/base.js');
const { Holds } = await import('../../shared/holding.js');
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
/** The browser's side: every body posed, then every reach solved, `frames` times, in the given order. */
function browser(bodies: Body[], frames = 90, order = bodies.map((_, i) => i), before?: Record<string, any>) {
  const av: Record<string, any> = before ?? Object.fromEntries(bodies.map((b) => [b.who, drawn(b.rig)]));
  initReachNet({ me: () => null, myId: () => null, avatarOf: (id: string) => av[id] ?? null });
  const net: Record<string, any> = Object.fromEntries(bodies.map((b) => [b.who, (av[b.who].__net ??= { id: b.who, avatar: av[b.who] })]));
  const one = (i: number, f: number) => {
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
    for (const i of order) one(i, f);
    for (const i of order) { const a = av[bodies[i].who]; a._applyReach(1 / 60, f * 1000 / 60); a.root.updateMatrixWorld(true); }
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
const goalNormal = (av: any, limb: string): number[] => av._reach.get(limb).target().normal;
const apart = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
const mm = (m: number) => `${(m * 1000).toFixed(2)}mm`;
const wrist = (av: any, bone: string) => av.nodes[bone].getWorldPosition(new THREE.Vector3()).toArray();

// two bodies side by side: ada's left hand and bo's right (bo stands on ada's left, both facing +Z)
const beside = (rigA: string, rigB: string, gap: number): Body[] => [
  { who: 'ada', rig: rigA, p: [0, 0, 0], reach: { leftHand: at('bo', 'hand_r') } },
  { who: 'bo', rig: rigB, p: [gap, 0, 0], reach: { rightHand: at('ada', 'hand_l') } }];

for (const [label, bodies] of [
  ['side by side, one rig', beside('suit', 'suit', 0.8)],
  ['side by side, a tall one and a small one', beside('doll', 'claude', 0.75)],
  ['face to face, right hand to right hand', [
    { who: 'ada', rig: 'suit', p: [0, 0, 0], reach: { rightHand: at('bo', 'hand_r') } },
    { who: 'bo', rig: 'suit', p: [0, 0, 0.8], yaw: Math.PI, reach: { rightHand: at('ada', 'hand_r') } }]],
] as [string, Body[]][]) {
  const [la, lb] = bodies.map((b) => Object.keys(b.reach)[0]);
  const av = browser(bodies), A = goal(av.ada, la), B = goal(av.bo, lb);
  const ga = av.ada.reachStatus()[la].gap, gb = av.bo.reachStatus()[lb].gap;
  check(`${label}: both hands go to one place and get there`, apart(A, B) < 1e-9 && ga < 0.02 && gb < 0.02, `places ${mm(apart(A, B))} apart, gaps ${mm(ga)} ${mm(gb)}`);
  const swapped = browser(bodies, 90, [1, 0]);
  check(`${label}: solved in the other order, the place is the same`, apart(goal(swapped.ada, la), A) < 1e-9 && apart(wrist(swapped.ada, la), wrist(av.ada, la)) < 0.02);
  const still = browser(bodies, 60, undefined, av);
  check(`${label}: the place doesn't drift`, apart(goal(still.ada, la), A) < 1e-9);
  const seen = await agent(bodies), ev = seen.reachEvaluation?.[la];
  check(`${label}: body_state has the same place as the browser`, !!ev?.target && apart(ev.target, A) < 0.002, JSON.stringify([ev?.target, A, ev?.why]));
  const bones = [[seen, av.ada, la], [await agent([bodies[1], bodies[0]]), av.bo, lb]].map(([r, body, l]: any) => r.joints ? apart(r.joints[l].position, wrist(body, l)) : 9);
  check(`${label}: ...and both hands within 2cm`, bones.every((d) => d < 0.02), bones.map(mm).join(' '));
  check(`${label}: body_state says they're holding hands`, seen.ok && seen.meetings?.length === 1 && seen.meetings[0].state === 'holding' && seen.meetings[0].with === 'bo' && /, holding hands with bo/.test(seen.summary), JSON.stringify([seen.error, seen.meetings, seen.summary]));
}
{
  // the palms face each other, and neither turns away from the other's side
  for (const rig of ['suit', 'claude']) {
    const av = browser(beside(rig, rig, 0.8)), a = av.ada.palmNow?.('leftHand'), b = av.bo.palmNow?.('rightHand');
    const dot = a && b ? a.normal.reduce((s: number, v: number, i: number) => s + v * b.normal[i], 0) : 1;
    check(`${rig}: the palms face each other (within 15°)`, dot < -Math.cos(15 * Math.PI / 180), `${(Math.acos(Math.min(1, -dot)) * 180 / Math.PI).toFixed(1)}° off`);
    check(`${rig}: ...and neither turns its back to the other`, !!a && a.normal[0] > -0.1 && b.normal[0] < 0.1, JSON.stringify([a?.normal, b?.normal]));
  }
  const shake = browser([{ who: 'ada', rig: 'suit', p: [0, 0, 0], reach: { rightHand: at('bo', 'hand_r') } }, { who: 'bo', rig: 'suit', p: [0, 0, 0.8], yaw: Math.PI, reach: { rightHand: at('ada', 'hand_r') } }]);
  check('in a handshake each right palm faces its own left', shake.ada.palmNow?.('rightHand').normal[0] > 0.8 && shake.bo.palmNow?.('rightHand').normal[0] < -0.8);
}
const turn = (q: number[], deg: number) => new THREE.Quaternion(Math.sin(deg * Math.PI / 360), 0, 0, Math.cos(deg * Math.PI / 360)).multiply(new THREE.Quaternion(...q)).toArray();
{
  // walking: arms that swing out of step. The palms stay together, turned to each other, and nothing jumps
  const bodies = beside('suit', 'suit', 0.75);
  let av: any, gap = 0, off = 0, step = 0, last: number[] | null = null;
  for (let f = 0; f < 240; f++) {
    bodies.forEach((b, i) => {
      const deg = 28 * Math.sin(f / 60 * 2 * Math.PI + i * 3.1);
      b.pose = { ...HANG, leftUpperArm: turn(HANG.leftUpperArm, deg), rightUpperArm: turn(HANG.rightUpperArm, -deg) };
      if (av) av[b.who].__posed = false;
    });
    av = browser(bodies, 1, undefined, av);
    const now = wrist(av.ada, 'leftHand');
    if (f > 120) for (const s of [av.ada.reachStatus().leftHand, av.bo.reachStatus().rightHand]) { gap = Math.max(gap, s.gap); off = Math.max(off, s.palmResidual ?? 180); }
    if (f > 120 && last) step = Math.max(step, apart(now, last));
    last = now;
  }
  check('walking, arms swinging out of step: the palms stay together and turned to each other', gap < 0.01 && off < 15 && step < 0.05, `gap ${mm(gap)}, ${off.toFixed(0)}° off, hand steps ${mm(step)} a frame`);
}
{
  // a small body beside a tall one isn't asked for its last centimetre
  const bodies = beside('doll', 'claude', 0.75), av = browser(bodies), place = goal(av.ada, 'leftHand');
  const use = (a: any, limb: string, bone: string) => { const ch = a._measureChain(limb); return apart(wrist(a, bone), place) / (ch.L1 + ch.L2); };
  const [tall, small] = [use(av.ada, 'leftHand', 'leftUpperArm'), use(av.bo, 'rightHand', 'rightUpperArm')];
  check('a short arm keeps some of its length', small < 1.05 && tall < 1.2, `${small.toFixed(2)} of the short arm, ${tall.toFixed(2)} of the long one`);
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
  const ys = [wrist(av.ada, 'leftHand')[1], wrist(av.bo, 'rightHand')[1]], rested = wrist(alone.ada, 'leftHand')[1];
  check('lying side by side: they meet, and no hand sinks or slants', av.ada.reachStatus().leftHand.gap < 0.02 && av.bo.reachStatus().rightHand.gap < 0.02
    && ys.every((y) => y > rested + 0.04) && Math.abs(goalNormal(av.ada, 'leftHand')[1]) > 0.98, JSON.stringify([ys, rested, goalNormal(av.ada, 'leftHand')]));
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
  // three hands in a loop is still no pair
  const loop: Body[] = [{ who: 'ada', rig: 'suit', p: [0, 0, 0], reach: { rightHand: at('bo', 'hand_r') } },
    { who: 'bo', rig: 'suit', p: [0.5, 0, 0.5], reach: { rightHand: at('cy', 'hand_r') } },
    { who: 'cy', rig: 'suit', p: [-0.5, 0, 0.5], reach: { rightHand: at('ada', 'hand_r') } }];
  const seen = await agent(loop);
  check('a loop of three hands stays blocked, and is no meeting', seen.reachEvaluation?.rightHand?.why === 'cyclic-reach' && !seen.meetings, JSON.stringify(seen.reachEvaluation));
  const self = await agent([{ who: 'ada', rig: 'suit', p: [0, 0, 0], reach: { rightHand: at('ada', 'hand_l'), leftHand: at('ada', 'hand_r') } }]);
  check('...and so do one body\'s own two hands', self.reachEvaluation?.rightHand?.why === 'cyclic-reach' && !self.meetings);
}
{
  // bo lets go: ada's is a one-way reach again, with the numbers it has when bo never reached
  const bodies = beside('suit', 'claude', 0.75), av = browser(bodies), met = goal(av.ada, 'leftHand');
  bodies[1].reach = undefined;
  let step = 0, last = wrist(av.ada, 'leftHand');
  for (let f = 0; f < 200; f++) { browser(bodies, 1, undefined, av); const now = wrist(av.ada, 'leftHand'); step = Math.max(step, apart(now, last)); last = now; }
  const alone = browser([{ ...beside('suit', 'claude', 0.75)[0] }, bodies[1]], 200);
  check('one lets go: the pair ends, and the other is an ordinary one-way reach', !av.ada.meeting?.() && apart(goal(av.ada, 'leftHand'), met) > 0.05
    && apart(goal(av.ada, 'leftHand'), goal(alone.ada, 'leftHand')) < 1e-9);
  check('...without a jump of the hand', step < 0.06, mm(step));
  const seen = await agent(bodies);
  check('...and body_state no longer speaks of it', seen.ok && !seen.meetings && !/holding/.test(seen.summary), seen.summary);
}
{
  // a hand a headset tracks is where the person's own is: the other comes to it
  const bodies = beside('suit', 'suit', 0.7), av0 = browser([bodies[1]], 1);
  const bo = av0.bo; bo.trackedArms = { rightHand: true };
  const real = { ...HANG, rightUpperArm: roll(60) };
  const both = { ada: drawn('suit'), bo };
  let palm: any;
  for (let f = 0; f < 90; f++) {   // the arm as xr-body.js leaves it, over whatever the reach did
    browser(bodies, 1, undefined, both);
    for (const [n, q] of Object.entries(real)) bo.nodes[n].quaternion.fromArray(q as number[]); bo.nodes.rightHand.quaternion.identity(); bo.root.updateMatrixWorld(true);
    palm = bo.palmNow?.('rightHand');
    if (palm) { const a = both.ada; a._applyReach(1 / 60, f); a.root.updateMatrixWorld(true); }
  }
  const to = goal(both.ada, 'leftHand');
  check('a tracked hand stays where it is, and the other palm comes to it', !!palm && apart(to, palm.pos) < 1e-9 && both.ada.reachStatus().leftHand.gap < 0.01, JSON.stringify([to, palm?.pos]));
  const seen = await agent([bodies[0], { ...bodies[1], xr: { h: [0, 0, 0, 1], r: [0, 1, 0, 0, 0, 0, 1], c: [0, 0, 0, 0] } }]);
  check('...and body_state says it can\'t be told', seen.meetings?.[0]?.state === 'unknown' && /tracked by a headset/.test(seen.meetings[0].why) && /can't be told whether it's holding hands with bo/.test(seen.summary), JSON.stringify(seen.meetings));
  const arrived = bodies.map((b, i) => ({ ...b, reach: [{ leftHand: at('bo', 'hand_r', { reached: true }) }, { rightHand: at('ada', 'hand_l', { reached: true }) }][i] }));
  for (const detail of ['all', 'summary']) {
    const stale = await agent([arrived[0], { ...arrived[1], age: 20_000 }], detail);
    check(`a partner whose pose is old: it can't be told (${detail})`, stale.meetings?.[0]?.state === 'unknown', JSON.stringify(stale.meetings));
  }
  const brief = await agent([arrived[0], { ...arrived[1], xr: { r: [0, 1, 0, 0, 0, 0, 1] } }], 'summary');
  check('...nor in the summary with a tracked hand', brief.meetings?.[0]?.state === 'unknown', JSON.stringify(brief.meetings));
}
{
  // a hand is a hand: holding a wrist isn't holding hands, though a wrist moves with its hand
  for (const point of ['wrist_r', 'forearm_r']) {
    const [a, b] = beside('suit', 'suit', 0.8); a.reach = { leftHand: at('bo', point) };
    const seen = await agent([a, b]);
    check(`a ${point} is no hand to hold`, !seen.meetings && !/holding/.test(seen.summary), seen.summary);
  }
}
{
  // a reach the world hasn't answered may be a refused one
  const [a, b] = beside('suit', 'suit', 0.8), mine = await agent([{ ...a, unanswered: ['leftHand'] }, b]);
  check('while the world has not said my hand is shown, nobody is told we hold hands', mine.meetings?.[0]?.state === 'unknown' && /hasn't said yet/.test(mine.meetings[0].why), JSON.stringify(mine.meetings));
}
{
  // what is said, and when: H holding, A apart, U can't be told, ? they're missing from the reading, - my own hand let go
  const line = (seq: string) => {
    const holds = new Holds(), out: string[] = [];
    [...seq].forEach((s, i) => {
      const m: any = { with: 'bo', limb: 'leftHand', theirs: 'rightHand', state: { H: 'holding', A: 'apart', U: 'unknown' }[s], short: { sideways: 1, height: 0 }, why: 'x' };
      for (const { text } of holds.note('-?'.includes(s) ? [] : [m], () => s !== '-')) out.push(`${i}${/no longer/.test(text) ? '-' : '+'}${text.split(': ')[1] ?? ''}`);
    });
    return out.join();
  };
  const far = "you're 1.00m apart sideways and 0.00m in height", U = 'U'.repeat(20);
  const cases: [string, string, string][] = [
    ['begins at once and ends at once when I let go', 'AAH-', '2+,3-your left hand let go'],
    ['a partner missing for a while (their body loads) is still held', 'H???H', '0+'],
    ['...and for long, no more than can be told', `H${'?'.repeat(20)}`, "0+,20-as far as can be told, since nothing shows where bo's right hand is"],
    ['a wobble is not an end', 'HAAHAAH', '0+'],
    ['at the edge of reach it is said once, until they hold steadily again', 'HAAAHAAAHAAAHHH', `0+,3-${far},14+`],
    ['letting go and taking the hand again is said at once', 'HAAA-H', `0+,3-${far},5+`],
    ['a partner who stops arriving is said, late', `H${U}`, '0+,20-as far as can be told, since x'],
  ];
  const got = cases.map(([, seq]) => line(seq));
  check('each beginning and end is said once', cases.every(([, , want], i) => got[i] === want), cases.map(([n], i) => got[i] === cases[i][2] ? '' : `${n}: ${got[i]}`).filter(Boolean).join(' | '));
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
  // I am ada, in a browser: bo's hand comes to mine only once the world has shown mine, and I'm told as an AI is
  const me = whole('suit'), bo = whole('suit'), av: Record<string, any> = { ada: me, bo }, told: string[] = [];
  bo.root.position.set(0.8, 0, 0);
  initReachNet({ me: () => me, myId: () => 'ada', avatarOf: (id: string) => av[id] ?? null });
  bus.on('holding', ({ who, text }: any) => told.push(`${who} ${text}`));
  const net = { id: 'bo', avatar: bo }, theirs = (reach: any) => applyRemoteReach(net as any, { reach });
  let t = 0;
  const frames = (n: number) => { for (let i = 0; i < n; i++, t += 1000 / 60) { me.update(1 / 60, t); bo.update(1 / 60, t); settleMeetings(); noteHolds(t); } };
  const answer = (type: string, more = {}) => reachAnswered({ type, limb: 'leftHand', n: myReachBag()?.leftHand?.n, ...more });
  theirs({ rightHand: at('ada', 'hand_l') });
  setMyReach('leftHand', ['bo', 'hand_r']); frames(60);
  const unanswered = [me.meeting(), bo.meeting(), told.length];
  answer('reach-refused'); frames(60);
  check('a reach of mine the world has not shown moves nobody\'s hand on my screen, and one it refuses is no hold', String(unanswered) === 'false,false,0' && !told.length && !me._reach?.has('leftHand'), JSON.stringify([unanswered, told]));
  setMyReach('leftHand', ['bo', 'hand_r']); answer('reach-shown'); frames(90);
  const A = goal(me, 'leftHand'), B = goal(bo, 'rightHand'), gaps = [me.reachStatus().leftHand.gap, bo.reachStatus().rightHand.gap];
  check('through the real frame, once it is shown both hands meet at one place', me.meeting() && apart(A, B) < 1e-9 && gaps.every((g) => g < 0.02), JSON.stringify([A, B, gaps]));
  bus.emit('snapshot-adopted'); const said = told.length; frames(60);   // reconnected: nothing is held until the world says so again
  check('a new connection starts my hand unshown, keeps the reach, and says nothing', me._reach?.has('leftHand') && !me.meeting() && told.length === said, JSON.stringify(told));
  answer('reach-shown'); frames(90);
  setMyReach('leftHand', ['bo', 'hand_r']); frames(60);
  check('the same hand held out again, not answered yet, is still the one they see: nothing ends', me._reach?.has('leftHand') && me.meeting());
  av.bo = null; frames(60); av.bo = bo; theirs(undefined); frames(60);
  check('their body loads again, or their hand is missing here: I keep mine, and nothing is said', me._reach?.has('leftHand') && told.length === said + 1, JSON.stringify(told));
  answer('reach-revoked', { pair: true }); frames(60);
  check('the world says they let go: mine lets go too', !me._reach?.has('leftHand') && !myReachBag());
  setMyReach('leftHand', ['bo', 'hand_r']); answer('reach-shown'); theirs({ rightHand: at('ada', 'hand_l') }); frames(90); answer('reach-refused'); frames(60);
  check('...and a person hears when it begins and ends, in the sentences an AI hears', JSON.stringify(told) === JSON.stringify([
    'bo and you are holding hands (your left hand, their right hand)', 'bo and you are holding hands (your left hand, their right hand)',
    'bo and you are no longer holding hands: your left hand is no longer shown',
    'bo and you are holding hands (your left hand, their right hand)', 'bo and you are no longer holding hands: your left hand is no longer shown']), JSON.stringify(told));
  setMyReach('leftHand', ['bo', 'hand_r']); answer('reach-shown'); frames(1);
  const settle = me.settle; let drew = 0; me.settle = () => { throw new Error('ada\'s frame'); }; const theirSettle = bo.settle; bo.settle = function (...a: any[]) { drew++; return theirSettle.apply(this, a); };
  frames(1); me.settle = settle; bo.settle = theirSettle;
  check('a fault in one body\'s frame leaves the other drawn', drew === 1);
  setMyReach('leftHand', ['bo', 'hand_r'], { palm: false }); answer('reach-shown'); frames(90);
  const palm = me.palmNow('leftHand').pos;
  check('with palm: false the palm still comes to the place, not the wrist', me.meeting() && apart(palm, goal(me, 'leftHand')) < 0.02, mm(apart(palm, goal(me, 'leftHand'))));
  clearMyReach(); initReachNet({ me: () => null, myId: () => null });
}
{
  // in the summary, nothing is solved: the two arrivals say it
  const [a, b] = beside('suit', 'suit', 0.8);
  a.reach.leftHand.reached = true;
  const one = await agent([a, b], 'summary'); b.reach.rightHand.reached = true;
  const two = await agent([a, b], 'summary');
  check('the summary says so once both have arrived, and not before', one.meetings?.[0]?.state === 'apart' && two.meetings?.[0]?.state === 'holding' && /holding hands with bo/.test(two.summary), JSON.stringify([one.meetings, two.summary]));
}
{
  // a cloud's mitten: no human bones, a declared chain
  const bodies: Body[] = [{ who: 'ada', rig: 'suit', p: [0, 0, 0], reach: { leftHand: at('nim', 'mitten_r') } },
    { who: 'nim', rig: 'cloud', p: [1, 0, 0], reach: { mitten_r: at('ada', 'hand_l') } }];
  const seen = await agent(bodies), m = seen.meetings?.[0];
  check('a mitten on a declared chain meets a hand', m?.state === 'holding' && m.theirs === 'mitten_r', JSON.stringify([seen.error, seen.meetings, seen.reachEvaluation]));
}
{
  // one-way reaches: the numbers main gives (0ad8a63bd)
  const round = (v: number[]) => v.map((x) => +x.toFixed(9));
  const out: number[][] = [];
  for (const point of ['hand_r', 'shoulder_r']) for (const palm of [true, false]) {
    const bodies = beside('doll', 'claude', 0.7);
    bodies[0].reach = { leftHand: at('bo', point, palm ? {} : { palm: false }) }; bodies[1].reach = undefined;
    const av = browser(bodies), seen = await agent(bodies);
    out.push(round(av.ada.nodes.leftLowerArm.quaternion.toArray()), round(av.ada.nodes.leftHand.quaternion.toArray()),
      round(seen.joints.leftHand.position), round([seen.reachEvaluation.leftHand.gap]));
  }
  const want = ONE_WAY();
  check('a one-way reach solves to the numbers it did before, in the browser and in body_state', out.length === want.length
    && out.every((r, i) => r.every((v, j) => Math.abs(v - want[i][j]) < 2e-9)), JSON.stringify(out));
}
http.stop(true);
process.exit(tally.failed ? 1 : 0);

/** Per reach: the forearm's and the hand's rotation in the browser, then body_state's hand and gap. */
function ONE_WAY(): number[][] {
  return [
    [-0.643488444, 0.037611214, 0.001705607, 0.764529339],
    [-0.064335825, -0.001146624, 0.036695582, 0.997252737],
    [0.306883319, 0.99802998, -0.010737757],
    [0.400845128],
    [-0.003193465, 0.028389512, -0.055996295, 0.99802217],
    [0, 0, 0, 1],
    [0.306883319, 0.99802998, -0.010737757],
    [0.400845128],
    [-0.5585714, 0.234549976, -0.482749965, 0.632405543],
    [-0.142713125, -0.002093558, 0.125864424, 0.981726402],
    [0.402665977, 1.178796928, -0.011775859],
    [0],
    [-0.018360546, -0.132163499, -0.548332174, 0.825546805],
    [0, 0, 0, 1],
    [0.402665977, 1.178796928, -0.011775859],
    [0]];
}

// flight-exit-test — an agent's flight has one way out and one current course (research LOCOMOTION-SHAPE 2026-11-10).
//
//   bun test/mcpl/flight-exit-test.ts
//
// A section per issue: #287 take_off aloft, #290 an older glide steering, #293 the flare's pitch, #295 a knockdown
// still loading outliving a stand-up, a posture or a take_off, #298 a landed or knocked-down flight still owning the
// body, #300 close or a dropped link leaving a wait to its timer; then the 2026-11-10 review's rows. A bare agent, no
// world server: its tick is called by hand, 0.1 s a tick.
import { fileURLToPath } from 'node:url';
import { pause, until, tryUntil } from '../gate/wait.ts';
import { suite } from '../gate/suite.ts';
import { withFakeClock } from '../harness/fake-clock.ts';
const { WorldAgent } = await import('../../mcpl/agent.ts');
const { handleTool } = await import('../../mcpl/tools.ts');
const { noWorldUrl } = await import('../harness/no-world.ts');

const { check, done } = suite('flight-exit');
const WINGED = ['Hip', 'Spine02', 'Head', 'L_Wing_Upper', 'L_Wing_Upper_1', 'R_Wing_Upper', 'R_Wing_Upper_1', 'L_Wing_Lower', 'R_Wing_Lower'];
const agents: any[] = [];
const bench = (name = 'flyer', world = 'flight-exit-bench') => {
  const ag: any = new WorldAgent({ name, world, url: noWorldUrl() });
  ag.bodyBoneNames = WINGED; ag.loadBodyBones = async () => WINGED;
  ag.myRights = { role: 'builder', fly: true };
  ag.joined = true;
  agents.push(ag);
  return ag;
};
/** One macrotask turn, so the agent's awaits run, then one tick. */
const turn = () => new Promise<void>((go) => setImmediate(go));
const tick = async (ag: any, n = 1) => { for (let i = 0; i < n; i++) { await turn(); ag.tick(); } };
/** Put the flight at height y in PILOT with take-off's launch spent, as the issues' probes did. */
const toAir = (ag: any, y: number) => {
  const f = ag.flight; f.pos.y = y; f.vel.y = 0; f.launchV = 0; f.launchT = 0; f.launchNow = 0; f.phase = 'PILOT';
  ag.pos.y = y;
};
const answerOf = (p: Promise<any>) => { const box: { r: any } = { r: null }; p.then((r) => { box.r = r; }); return box; };
const dist = (p: any, q: { x: number; z: number }) => Math.hypot(p.x - q.x, p.z - q.z);

console.log('\n#287 take_off on a body already flying');
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 20); await tick(ag, 5);
  ag.flight.stamina = 10;
  const y0 = ag.flight.pos.y;
  const r = await ag.takeOff();
  check('take_off aloft is refused as already airborne', !r.ok && /already airborne/.test(r.text), r.text);
  check('...and leaves the flight where it was, its stamina unrefilled',
    ag.flight?.phase === 'PILOT' && Math.abs(ag.flight.pos.y - y0) < 1e-9 && ag.flight.stamina === 10,
    `${ag.flight?.phase} y ${ag.flight?.pos.y} (was ${y0}), stamina ${ag.flight?.stamina}`);
}

console.log('\n#290 a later glide replaces an earlier one');
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 40);
  const o = { x: ag.flight.pos.x, z: ag.flight.pos.z };
  const T1 = { x: o.x + 60, z: o.z }, T2 = { x: o.x, z: o.z + 60 };
  const first = answerOf(ag.glideTo(T1.x, T1.z));
  await tick(ag, 10);
  const second = answerOf(ag.glideTo(T2.x, T2.z));
  await tick(ag, 2);
  check('the earlier glide is answered at once, as taken over', first.r != null && !first.r.ok && /taken over/.test(first.r.text), first.r?.text ?? 'no answer yet');
  for (let i = 0; i < 3000 && second.r == null; i++) await tick(ag);
  await tick(ag, 100);
  check('the later glide arrives, and the body holds over its point, not the earlier one\'s',
    second.r?.ok && dist(ag.flight?.pos ?? ag.pos, T2) < 15 && dist(ag.flight?.pos ?? ag.pos, T1) > 40,
    `${second.r?.text}; ${dist(ag.flight?.pos ?? ag.pos, T2).toFixed(1)} m from T2, ${dist(ag.flight?.pos ?? ag.pos, T1).toFixed(1)} m from T1`);
}

console.log('\n#293 the flare is flown through the integrator\'s input');
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 20);
  const land = answerOf(ag.landAt(ag.flight.pos.x + 3, ag.flight.pos.z));
  let ticks = 0;
  for (; ticks < 2000 && land.r == null; ticks++) await tick(ag);
  check('a landing from 20 m comes down in under 15 s of flight', land.r?.ok && ticks * 0.1 < 15, `${(ticks * 0.1).toFixed(1)} s; ${land.r?.text}`);
}

console.log('\nbody support before colliders load (isolated child process so !collidersReady() is guaranteed)');
{
  const script = `
    import { WorldAgent } from './mcpl/agent.ts';
    import { collidersReady } from './mcpl/physics.ts';
    import { noWorldUrl } from './test/harness/no-world.ts';
    const mk = (name) => {
      const a = new WorldAgent({ url: noWorldUrl(), name, avatar: 'v', world: 'pre-colliders' });
      a.joined = true;
      a.myRights = { fly: true };
      a.bodyBoneNames = ['Wing_L', 'Wing_R'];
      a.bodyBonesFor = 'v';
      a.loadBodyBones = async () => a.bodyBoneNames;
      return a;
    };
    const agSnap = mk('stamp-nocollide');
    await agSnap.takeOff();
    agSnap.flight.phase = 'PILOT'; agSnap.flight.pos.y = 10; agSnap.pos.y = 10; agSnap.tick();
    agSnap.endFlight('walk');
    agSnap.pos.y = 0;
    const snapPre = !collidersReady();
    agSnap.tick();
    const ag = mk('seated-nocollide');
    ag.pos.y = 5;
    ag.setOccupant({ to: 'loft-seat' });
    const beforeColliders = !collidersReady();
    for (let i = 0; i < 5; i++) ag.tick();
    console.log('PRECOLLIDE:' + JSON.stringify({
      snapPre, snapSup: agSnap.support(), snapGrounded: agSnap.grounded,
      beforeColliders, seatSup: ag.support(), seatY: ag.pos.y,
    }));
    agSnap.close(); ag.close();
  `;
  const run = Bun.spawnSync([process.execPath, '-e', script], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
  });
  const line = run.stdout.toString().split('\n').find((l) => l.startsWith('PRECOLLIDE:'));
  const out = run.exitCode === 0 && line ? JSON.parse(line.slice('PRECOLLIDE:'.length)) : null;
  check('a falling body placed onto flat ground stays "ground" after a non-colliding tick',
    out?.snapPre === true && out?.snapSup === 'ground' && out?.snapGrounded === true,
    out ? JSON.stringify(out) : run.stderr.toString());
  check('seated body without colliders stays held and never snaps pos.y to terrain',
    out?.beforeColliders === true && out?.seatSup === 'held' && Math.abs((out?.seatY ?? 0) - 5) < 1e-9,
    out ? JSON.stringify(out) : run.stderr.toString());
}

console.log('\n#295 a stand-up, a posture or a take_off takes the body from a knockdown still loading');
for (const how of ['none', 'stand', 'posture', 'take_off'] as const) {
  const ag = bench();
  let load: (b: any) => void = () => {}, began = false, fall: Promise<void> | null = null;
  ag.ensureBody = () => new Promise((go) => { load = go; });
  const tumble = ag.tumble.bind(ag); ag.tumble = (...a: any[]) => (fall = tumble(...a));   // knockDown voids it; the row awaits it
  if (how === 'posture') ag.setPose({ hips: { t: [0, -0.3, 0] } });   // knocked down holding an authored pose
  ag.knockDown('shover', null, '(knocked over)');
  if (how === 'stand') ag.setPose(null);
  if (how === 'posture') ag.setPosture('sit');
  if (how === 'take_off') await ag.takeOff();
  load({ begin() { began = true; }, stop() {}, step() { return null; } });
  await fall;
  const sim = !!ag.simTicker; ag.stopSim();
  if (how === 'none') { check('control: a knockdown left alone begins its ragdoll once the skeleton arrives', fall != null && began && sim, `tumble ${fall != null}, began ${began}, sim ${sim}`); continue; }
  const act = { stand: 'stand-up', posture: 'posture', take_off: 'take_off' }[how];
  const after = { stand: ag.clip === 'idle', posture: ag.clip === 'sit', take_off: ag.flight != null }[how];
  check(`a ${act} during a knockdown's ragdoll loading leaves it unbegun`, !began && !sim && after, `began ${began}, sim ${sim}, clip ${ag.clip}, flight ${ag.flight?.phase}`);
  if (how === 'posture') check('...and the posture lets go of the pose it was knocked down in', ag.heldPose == null, JSON.stringify(ag.heldPose));
}
{
  // a limp flight reads as "ragdoll" too (flightTick), but it is the flight's fall, not a knockdown's
  const ag = bench();
  ag.ensureBody = () => new Promise(() => {});
  await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
  ag.flightBodyDown('cut'); await tick(ag);
  const setup = ag.flight != null && ag.clip === 'ragdoll' && ag.flight.pos.y > 10;
  ag.setPosture('sit');
  check('a posture chosen in a limp flight leaves the body on the flight, not snapped to the ground',
    setup && Math.abs(ag.pos.y - ag.flight.pos.y) < 1e-6, `setup ${setup}, pos.y ${ag.pos.y.toFixed(2)}, flight.y ${ag.flight?.pos.y.toFixed(2)}`);
}

console.log('\n#298 every way down ends the flight');
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 6);
  const climb = answerOf(ag.climbTo(-5));
  for (let i = 0; i < 600 && climb.r == null; i++) await tick(ag);
  check('a climb that meets the ground answers, and ends the flight', climb.r != null && ag.flight == null, `${climb.r?.text}; flight ${ag.flight?.phase ?? 'none'}`);
  const from = { x: ag.pos.x, z: ag.pos.z };
  const walk = answerOf(ag.walkTo(from.x + 5, from.z));
  for (let i = 0; i < 60 && walk.r == null; i++) await tick(ag);
  check('...so the body walks again', dist(ag.pos, from) > 4.5, `moved ${dist(ag.pos, from).toFixed(2)} m; walk ${walk.r}`);
}
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 20);
  const walk = answerOf(ag.walkTo(ag.pos.x + 5, ag.pos.z));
  await tick(ag, 2);
  check('a walk asked while flying replaces the flight', ag.flight == null, `flight ${ag.flight?.phase ?? 'none'}; walk ${walk.r}`);
}
{
  // R 11-10: a walk asked in the air ends the flight and the body FALLS, then walks on from where it lands.
  const ag = bench();
  await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
  const y0 = ag.pos.y, from = { x: ag.pos.x, z: ag.pos.z }, T = { x: from.x + 5, z: from.z };
  const flew = { ...ag.flight.vel }, walk = answerOf(ag.walkTo(T.x, T.z)), let_go = [...ag.vel];
  await tick(ag);
  check('the body it lets go of has the whole of the flight\'s velocity', Math.hypot(flew.x, flew.z) > 3 && let_go.join() === [flew.x, flew.y, flew.z].join(), `flew ${JSON.stringify(flew)}, let go at ${let_go}`);
  check('a walk asked at 20 m is no instant drop: a tick later the body is still high', ag.pos.y > y0 - 2, `y ${ag.pos.y.toFixed(2)} (was ${y0.toFixed(2)})`);
  check('...with no flight left, nor a body held up by the air', ag.flight == null && ag.supportNow() !== 'air', `flight ${ag.flight?.phase ?? 'none'}, support ${ag.supportNow()}`);
  const ys: number[] = [ag.pos.y], went = (i: number) => dist(ag.pos, from) / (i * 0.1); let off = 0;
  for (let i = 0; i < 100 && ag.pos.y > ag.heightAt(ag.pos.x, ag.pos.z) + 1e-6; i++) {
    await tick(ag); ys.push(ag.pos.y); off = Math.max(off, Math.abs(went(i + 2) - Math.hypot(flew.x, flew.z)));
  }
  const falling = ys.length > 5 && ys.every((y, i) => i === 0 || y < ys[i - 1]);
  check('...it falls: lower every tick, over more than half a second, down to the ground', falling && Math.abs(ag.pos.y - ag.heightAt(ag.pos.x, ag.pos.z)) < 1e-6,
    `${ys.length - 1} ticks: ${ys.map((y) => y.toFixed(1)).join(' ')}`);
  check('...and goes on along the ground at the flight\'s speed all the way down, neither stopping nor walking in the air', ys.length > 5 && off < 1e-6, `${ys.length - 1} airborne ticks, at most ${off.toFixed(3)} m/s off`);
  for (let i = 0; i < 100 && walk.r == null; i++) await tick(ag);
  check('...then the walk goes on from where it landed, and arrives', walk.r === true && dist(ag.pos, T) < 0.05 && Math.abs(ag.pos.y - ag.heightAt(T.x, T.z)) < 1e-6,
    `walk ${walk.r}; ${dist(ag.pos, T).toFixed(2)} m from the target, y ${ag.pos.y.toFixed(2)}`);
}
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
  const walk = answerOf(ag.walkTo(ag.pos.x + 5, ag.pos.z));
  await tick(ag, 3);
  ag.stop();
  await tick(ag, 2);
  check('a stop during the fall answers that walk at once', walk.r === false, `walk ${walk.r}`);
  for (let i = 0; i < 100; i++) await tick(ag);
  check('...and the body still comes down to the ground', Math.abs(ag.pos.y - ag.heightAt(ag.pos.x, ag.pos.z)) < 1e-6 && ag.target == null, `y ${ag.pos.y.toFixed(2)}, target ${JSON.stringify(ag.target)}`);
}
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
  const walk = answerOf(ag.walkTo(ag.pos.x + 5, ag.pos.z));
  await tick(ag, 3);
  ag.knockDown('shover', null, '(knocked over)');
  await tick(ag, 2);
  check('a knockdown during the fall answers the walk waiting on it at once', walk.r === false, `walk ${walk.r}`);
}
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 45); ag.flight.stamina = 1e6;
  const climb = answerOf(ag.climbTo(55));
  await tick(ag, 10);
  ag.knockDown('shover', null, '(knocked over)');
  await tick(ag, 2);
  check('a knockdown in the air answers a climb under way at once, saying so', climb.r != null && !climb.r.ok && /knocked down/.test(climb.r.text), climb.r?.text ?? 'no answer yet');
  check('...and ends the flight, leaving the body to its fall', ag.flight == null, `flight ${ag.flight?.phase ?? 'none'}`);
}

console.log('\n#300 close, or a dropped link, answers a wait under way at once');
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 45); ag.flight.stamina = 1e6;
  const climb = answerOf(ag.climbTo(55));
  await tick(ag, 10);
  ag.close();
  await tryUntil('the climb answers', () => climb.r, { ms: 2000, step: 20 });
  check('close() answers a climb under way at once, as interrupted', climb.r != null && !climb.r.ok && /interrupted/.test(climb.r.text), climb.r?.text ?? 'no answer 2 s after close');
  check('...and ends the flight', ag.flight == null, `flight ${ag.flight?.phase ?? 'none'}`);
}
{
  // A socket that opens and drops on cue: the agent's own onclose is the link loss.
  const RealWS = globalThis.WebSocket;
  class DropWS { readyState = 1; onopen: any; onclose: any; onmessage: any; onerror: any; send() {} close() {} }
  (globalThis as any).WebSocket = DropWS;
  const ag = bench('dropper');
  ag.connect().catch(() => {});
  ag.joined = true;
  await ag.takeOff(); toAir(ag, 45); ag.flight.stamina = 1e6;
  const climb = answerOf(ag.climbTo(55));
  await tick(ag, 10);
  ag.ws.onclose({ code: 1006, reason: '' });
  await tryUntil('the climb answers', () => climb.r, { ms: 2000, step: 20 });
  ag.close();   // its redial would otherwise reach a real server once RealWS is back (bot #333 119)
  (globalThis as any).WebSocket = RealWS;
  check('a dropped link answers a climb under way at once, as interrupted', climb.r != null && !climb.r.ok && /interrupted/.test(climb.r.text), climb.r?.text ?? 'no answer 2 s after the drop');
  check('...and ends the flight', ag.flight == null, `flight ${ag.flight?.phase ?? 'none'}`);
}

console.log('\nreview 2026-11-10: the fall is the feet\'s, whatever ended the flight');
/** Tick until the feet are on the ground under them (or n ticks); the heights on the way. */
const fallOut = async (ag: any, n = 200) => {
  const ys: number[] = [ag.pos.y];
  for (let i = 0; i < n && ag.pos.y > ag.heightAt(ag.pos.x, ag.pos.z) + 1e-6; i++) { await tick(ag); ys.push(ag.pos.y); }
  return ys;
};
const onGround = (ag: any) => Math.abs(ag.pos.y - ag.heightAt(ag.pos.x, ag.pos.z)) < 1e-6;
const walkAloft = async (ag: any, y = 20, timeoutMs?: number) => {
  await ag.takeOff(); toAir(ag, y); await tick(ag, 3);
  const receipt = { refusal: null as string | null };
  const walk = answerOf(ag.walkTo(ag.pos.x + 5, ag.pos.z, false, timeoutMs, undefined, undefined, {}, receipt));
  await tick(ag);
  return { walk, receipt };
};
{
  const ag = bench();
  await walkAloft(ag);
  const y0 = ag.pos.y, r = await ag.takeOff();
  check('take_off during the fall is refused as already airborne', !r.ok && /already airborne/.test(r.text) && ag.flight == null, `${r.text}; flight ${ag.flight?.phase ?? 'none'}`);
  check('...naming a call the agent has, not take_off (bot r1 #14)', !/take_off/.test(r.text) && /move \{mode: "fly"\}/.test(r.text), r.text);
  const status = ag.flightStatus(), held = ag.supportNow();
  check('during the fall body_state says falling, not on the ground (bot r1 #4)', /^falling/.test(status) && !/on the ground/.test(status), status);
  check('...and the body publishes that nothing holds it up (bot r1 #5)', held === 'none', held);
  await tick(ag);
  check('...and the body falls on from where it was, not from the ground', ag.flight == null && ag.pos.y < y0 && ag.pos.y > y0 - 3, `y ${ag.pos.y.toFixed(2)} (was ${y0.toFixed(2)}), flight ${ag.flight?.phase ?? 'none'}`);
  const m = await handleTool({ agent: ag } as any, 'move', { mode: 'fly', to: [ag.pos.x + 30, ag.pos.z] });
  check('move {mode: "fly"} during the fall is refused too', m.isError === true && /already airborne/.test(m.content?.[0]?.text ?? '') && ag.flight == null, `${m.content?.[0]?.text}; flight ${ag.flight?.phase ?? 'none'}`);
}
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
  ag.flightBodyDown('cut'); await tick(ag, 2);
  const y0 = ag.pos.y, from = { x: ag.pos.x, z: ag.pos.z }, T = { x: from.x + 5, z: from.z };
  const phase = ag.flight?.phase;
  const walk = answerOf(ag.walkTo(T.x, T.z));
  await tick(ag);
  check('a walk asked of a body falling limp (LEAF) is no instant drop: a tick later it is still high', phase === 'LEAF' && ag.pos.y > y0 - 2 && ag.flight == null, `${phase}; y ${ag.pos.y.toFixed(2)} (was ${y0.toFixed(2)}), flight ${ag.flight?.phase ?? 'none'}`);
  const ys = await fallOut(ag);
  check('...it falls to the ground where it was, never below it', ys.length > 5 && onGround(ag) && dist(ag.pos, from) < 1e-6 && Math.min(...ys) >= ag.heightAt(from.x, from.z) - 1e-6,
    `${ys.length - 1} ticks, ${dist(ag.pos, from).toFixed(3)} m off, lowest ${Math.min(...ys).toFixed(2)}`);
  for (let i = 0; i < 100 && walk.r == null; i++) await tick(ag);
  check('...then walks on from there', walk.r === true && dist(ag.pos, T) < 0.5, `walk ${walk.r}; ${dist(ag.pos, T).toFixed(2)} m from the target`);
}
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 45); await tick(ag, 3);
  ag.knockDown('shover', null, '(knocked over)');
  await tick(ag, 2);
  const sim = !!ag.simTicker;
  const ys = await fallOut(ag, 300);
  check('a knockdown in the air with no sim to run comes down to the ground, falling', !sim && onGround(ag) && ys.length > 10 && ag.clip === 'ragdoll', `sim ${sim}; y ${ag.pos.y.toFixed(2)} after ${ys.length - 1} ticks, clip ${ag.clip}`);
  const r = await ag.takeOff();
  check('...and once down it can take off again', r.ok, r.text);
}
{
  const ag = bench();
  const { walk } = await walkAloft(ag);
  const second = answerOf(ag.walkTo(ag.pos.x - 5, ag.pos.z));
  await tick(ag, 2);
  check('a newer walk during the fall answers the one waiting at once', walk.r === false && second.r == null && !onGround(ag), `first ${walk.r}, second ${second.r}, y ${ag.pos.y.toFixed(2)}`);
}
{
  const ag = bench();
  const { walk, receipt } = await walkAloft(ag, 40, 50);
  await new Promise((go) => setTimeout(go, 150));
  await turn();
  check('a walk whose time runs out during the fall answers false, as timed out falling, not as superseded',
    walk.r === false && receipt.refusal == null && /timed out falling/.test(ag.walkStopReason ?? ''), `walk ${walk.r}; receipt ${receipt.refusal}; stop ${ag.walkStopReason}`);
  await fallOut(ag);
  check('...and the body still comes down', onGround(ag), `y ${ag.pos.y.toFixed(2)}`);
}
{
  // #316 review: one deadline. A fall that spends most of the walk's time leaves the walk only the rest, not a fresh timeout.
  const ag = bench(), base = Date.now();
  let fell = 0;
  await withFakeClock({ date: () => base + fell }, async () => {
    const given: number[] = [], walkNow = ag.walkNow.bind(ag);
    ag.walkNow = (x: number, z: number, run: boolean, ms: number, ...rest: unknown[]) => { given.push(ms); return walkNow(x, z, run, ms, ...rest); };
    const { walk } = await walkAloft(ag, 20, 1000);
    fell = 700;
    await fallOut(ag);
    await until('the walk answers', () => walk.r != null, { ms: 5000, step: 10 });
    check('a walk asked aloft with 1 s, landing at 0.7 s, walks on with the 0.3 s left, not 1 s more',
      onGround(ag) && walk.r === false && given.length === 1 && given[0] > 0 && given[0] <= 300, `walk ${walk.r}; time given after landing ${JSON.stringify(given)} ms`);
  });
}
{
  // bot r1 #9: a seat taking the body during the fall answers the walk with why, not as superseded by a walk or a stop.
  const ag = bench();
  const { walk, receipt } = await walkAloft(ag);
  ag.setOccupant({ to: 'chair/seat' });
  await tick(ag, 2);
  check('a seat taking the body as it falls answers the walk false, saying so', walk.r === false && /as it fell/.test(receipt.refusal ?? '') && !/newer walk/.test(receipt.refusal ?? ''), `walk ${walk.r}; ${receipt.refusal}`);
}
{
  // bot r1 #16: a walk refused once the body has come down says the fall it already caused.
  const ag = bench();
  const { walk, receipt } = await walkAloft(ag);
  ag.ground.supportPending.add('still-loading'); ag.ground.supportReady = async () => {};
  await fallOut(ag); await tick(ag, 2);
  for (let i = 0; i < 20 && walk.r == null; i++) await turn();
  ag.ground.supportPending.delete('still-loading');
  check('a walk asked aloft and refused once down says the body fell first', walk.r === false && /fell to the ground first/.test(receipt.refusal ?? '') && onGround(ag), `walk ${walk.r}; ${receipt.refusal}`);
}
for (const flying of [false, true]) {
  // #488: a walk asked of a body settling mid-air (a redial's snapshot) holds until settled, then falls; never snaps down.
  const ag = bench(flying ? 'settle-flying' : 'settle-aloft');
  if (flying) { await ag.takeOff(); toAir(ag, 20); await tick(ag, 3); } else ag.pos.y = 20;
  const y0 = ag.pos.y;
  ag.feetSettling = true;
  const walk = answerOf(ag.walkTo(ag.pos.x + 3, ag.pos.z));
  const yAsked = ag.pos.y;
  await tick(ag, 3);
  const yHeld = ag.pos.y;
  ag.feetSettling = false;
  const ys = await fallOut(ag);
  for (let i = 0; i < 100 && walk.r == null; i++) await tick(ag);
  check(`a walk asked ${flying ? 'flying' : 'aloft'} while settling holds the body at ${y0.toFixed(1)} m, then it falls and walks on`,
    yAsked === y0 && yHeld === y0 && ag.flight == null && ys.length > 5 && ys.every((y, i) => i === 0 || y < ys[i - 1]) && onGround(ag) && walk.r === true,
    `y asked ${yAsked.toFixed(2)}, held ${yHeld.toFixed(2)}, flight ${ag.flight?.phase ?? 'none'}, ${ys.length - 1} ticks falling, walk ${walk.r}`);
}
{
  const ag = bench('settle-close');
  ag.pos.y = 20; ag.feetSettling = true;
  const walk = answerOf(ag.walkTo(ag.pos.x + 3, ag.pos.z));
  ag.close();
  for (let i = 0; i < 20 && walk.r == null; i++) await Promise.resolve();
  check('closing while settling answers a waiting walk (false) instead of leaving it pending', walk.r === false, `walk ${walk.r}`);
}
for (const how of ['walk', 'close'] as const) {
  // bot r1 #2: a limp flight's ragdoll still loading never begins once the flight is over.
  const ag = bench();
  await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
  let load: (b: any) => void = () => {}, began = false;
  ag.ensureBody = () => new Promise((go) => { load = go; });
  ag.flightBodyDown('cut');
  const walk = how === 'walk' ? answerOf(ag.walkTo(ag.pos.x + 5, ag.pos.z)) : null;
  if (how === 'close') ag.close();
  load({ begin() { began = true; }, stop() {}, step() { return null; } });
  for (let i = 0; i < 10; i++) await turn();
  const sim = !!ag.simTicker; ag.stopSim();
  check(`a ${how} during a limp flight's ragdoll loading leaves it unbegun`, !began && !sim && ag.flight == null, `began ${began}, sim ${sim}, walk ${walk?.r}`);
  if (walk) { const ys = await fallOut(ag); for (let i = 0; i < 100 && walk.r == null; i++) await tick(ag); check('...and the walk falls, then walks', walk.r === true && ys.length > 5, `walk ${walk.r}; ${ys.length - 1} ticks falling`); }
}
{
  // a plain knockdown's ragdoll still loading never begins once the body is closed (close takes the body's turn)
  const ag = bench();
  let load: (b: any) => void = () => {}, began = false;
  ag.ensureBody = () => new Promise((go) => { load = go; });
  const fall = (ag as any).tumble(null);
  ag.close();
  load({ begin() { began = true; }, stop() {}, step() { return null; } });
  await fall; for (let i = 0; i < 10; i++) await turn();
  const sim = !!ag.simTicker; ag.stopSim();
  check('a close during a knockdown\'s ragdoll loading leaves it unbegun', !began && !sim, `began ${began}, sim ${sim}`);
}
{
  // A rejoin's settling holds the feet (even with a carried walk and no prior endFlight); once it lets go they fall.
  const ag = bench();
  ag.pos.y = 5; ag.feetSettling = true;
  ag.target = { x: 5, z: 0, run: false };
  const heldWhile = ag.support() === 'held';
  await tick(ag, 5);
  const kept = Math.abs(ag.pos.y - 5) < 1e-9;
  ag.target = null;
  ag.feetSettling = false;
  const supReleased = ag.support();
  const ys = await fallOut(ag);
  check('a rejoin\'s settling holds a body aloft without snapping pos.y; once released it falls to the ground',
    heldWhile && kept && supReleased === 'none' && ys.length > 5 && onGround(ag),
    `held ${heldWhile}, kept ${kept}, sup ${supReleased}; ${ys.length - 1} ticks, y ${ag.pos.y.toFixed(2)}`);
}
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
  ag.flightBodyDown('cut');
  await fallOut(ag, 300); await tick(ag, 5);
  const phase = ag.flight?.phase, from = { x: ag.pos.x, z: ag.pos.z }, T = { x: from.x + 5, z: from.z };
  const walk = answerOf(ag.walkTo(T.x, T.z));
  const ended = ag.flight == null;   // as the walk is planned, before a tick
  for (let i = 0; i < 100 && walk.r == null; i++) await tick(ag);
  check('a walk asked of a cut body lying on the ground ends its flight as it is planned, and walks', phase != null && ended && walk.r === true && dist(ag.pos, T) < 0.5,
    `phase ${phase}, ended at once ${ended}; walk ${walk.r}; ${dist(ag.pos, T).toFixed(2)} m from the target`);
}
{
  // docs/reference/WALKER.md: on the ground, a refused walk leaves the body as it was, a cut flier lying in its flight included.
  const ag = bench();
  await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
  ag.flightBodyDown('cut');
  await fallOut(ag, 300); await tick(ag, 5);
  const phase = ag.flight?.phase;
  ag.ground.supportPending.add('still-loading'); ag.ground.supportReady = async () => {};
  const receipt = { refusal: null as string | null };
  const r = await ag.walkTo(ag.pos.x + 5, ag.pos.z, false, 90_000, undefined, undefined, {}, receipt);
  ag.ground.supportPending.delete('still-loading');
  check('a refused walk leaves a cut body lying on the ground in its flight, as it was', r === false && receipt.refusal != null && phase != null && ag.flight?.phase === phase,
    `walk ${r}, ${receipt.refusal}; phase ${phase} -> ${ag.flight?.phase ?? 'none'}`);
}
{
  const RealWS = globalThis.WebSocket;
  class DropWS { readyState = 1; onopen: any; onclose: any; onmessage: any; onerror: any; send() {} close() {} }
  (globalThis as any).WebSocket = DropWS;
  const ag = bench('limp-rejoiner');
  ag.connect().catch(() => {});
  ag.joined = true;
  await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
  ag.flightBodyDown('cut'); await tick(ag, 2);
  ag.ws.onclose({ code: 1006, reason: '' });
  (globalThis as any).WebSocket = RealWS;
  ag.joined = true;
  const ys = await fallOut(ag, 300); await tick(ag, 5); ys.push(ag.pos.y);
  check('a limp flier whose link drops comes down on rejoin to lie on the ground, not in it', ag.flight == null && ys.length > 5 && Math.min(...ys) >= -1e-6 && onGround(ag),
    `flight ${ag.flight?.phase ?? 'none'}; ${ys.length - 1} ticks, lowest ${Math.min(...ys).toFixed(2)}, y ${ag.pos.y.toFixed(2)}`);
}
console.log('\nreview 2026-11-10: every other way out ends the flight');
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 45); ag.flight.stamina = 1e6;
  const climb = answerOf(ag.climbTo(55));
  await tick(ag, 10);
  ag.setOccupant({ to: 'chair/seat' });
  await turn();
  check('taking a seat answers a climb under way at once, and ends the flight', climb.r != null && /taking a seat/.test(climb.r.text) && ag.flight == null, `${climb.r?.text ?? 'no answer'}; flight ${ag.flight?.phase ?? 'none'}`);
}
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 45); ag.flight.stamina = 1e6;
  ag.replica = { st: { entities: {} } }; ag.request = async () => ({ ok: true });
  const climb = answerOf(ag.climbTo(55));
  await tick(ag, 10);
  await ag.respawnFell();
  await turn();
  check('a respawn answers a climb under way at once, and ends the flight', climb.r != null && /fell out of the world/.test(climb.r.text) && ag.flight == null, `${climb.r?.text ?? 'no answer'}; flight ${ag.flight?.phase ?? 'none'}`);
}
{
  // lead's ruling 11-12: a swap never ends a flight; flight is the world's grant plus physics, not appearance.
  const ag = bench();
  await ag.takeOff(); toAir(ag, 45); ag.flight.stamina = 1e6;
  const climb = answerOf(ag.climbTo(55));
  await tick(ag, 10);
  const phase = ag.flight.phase;
  ag.loadBodyBones = async () => (ag.bodyBoneNames = ['Hip', 'Spine02', 'Head']);
  ag.setAvatar('commons/wingless.vrm');
  await turn();
  await tick(ag, 3);
  check('a swap to a wingless body mid-flight keeps it flying, the climb under way unanswered and carrying on',
    ag.flight != null && ag.flight.phase === phase && climb.r == null && ag.flight.course?.kind === 'climb', `${climb.r?.text ?? 'no answer'}; flight ${ag.flight?.phase ?? 'none'}`);
  const y0 = ag.pos.y;
  await tick(ag, 30);
  check('...and the body stays up (a dropped flight would fall metres in 3 s)', ag.pos.y >= y0 - 0.5, `y ${y0.toFixed(2)} -> ${ag.pos.y.toFixed(2)}`);
}
{
  const RealWS = globalThis.WebSocket;
  class DragWS { readyState = 1; onopen: any; onclose: any; onmessage: any; onerror: any; send() {} close() {} }
  (globalThis as any).WebSocket = DragWS;
  const ag = bench('dragged');
  ag.connect().catch(() => {});
  ag.joined = true;
  await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
  ag.flightBodyDown('cut'); await tick(ag, 2);
  const waits = ag.flying.flightWaiters.length, phase = ag.flight?.phase;
  await ag.ws.onmessage({ data: JSON.stringify({ type: 'bodydrag', grab: 'Hip', by: 'dragger' }) });
  (globalThis as any).WebSocket = RealWS;
  check('a hand taking a limp flier ends its flight, and the dragger has it', phase === 'LEAF' && ag.flight == null && ag.draggedBy === 'dragger', `${phase} -> ${ag.flight?.phase ?? 'none'}; dragged by ${ag.draggedBy}; ${waits} waits`);
}
{
  const RealWS = globalThis.WebSocket;
  class DropWS { readyState = 1; onopen: any; onclose: any; onmessage: any; onerror: any; send() {} close() {} }
  (globalThis as any).WebSocket = DropWS;
  const ag = bench('rejoiner');
  ag.connect().catch(() => {});
  ag.joined = true;
  await ag.takeOff(); toAir(ag, 30); await tick(ag, 3);
  const from = { x: ag.pos.x, z: ag.pos.z };
  ag.ws.onclose({ code: 1006, reason: '' });
  (globalThis as any).WebSocket = RealWS;
  ag.joined = true;   // back: the flight is over (#300), and the body comes down under where it was
  await tick(ag, 2);
  const ys = await fallOut(ag, 300);
  check('after a dropped link the flight is over, and on rejoin the body comes down to stand under where it was',
    ag.flight == null && onGround(ag) && dist(ag.pos, from) < 1e-6 && ag.supportNow() !== 'air', `flight ${ag.flight?.phase ?? 'none'}; y ${ag.pos.y.toFixed(2)} after ${ys.length - 1} ticks, ${dist(ag.pos, from).toFixed(3)} m off`);
}
console.log('\nreview 2026-11-10: the course');
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 40);
  const o = { x: ag.flight.pos.x, z: ag.flight.pos.z };
  const first = answerOf(ag.glideTo(o.x + 60, o.z));
  await tick(ag, 3);
  const second = answerOf(ag.glideTo(o.x, o.z + 60));
  for (let i = 0; i < 5; i++) await turn();
  check('a later glide answers the earlier one as taken over in the same step, not on the next tick', first.r != null && /taken over/.test(first.r.text), first.r?.text ?? 'no answer before a tick');
  void second;
}
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 40);
  const T = { x: ag.flight.pos.x + 30, z: ag.flight.pos.z };
  const glide = answerOf(ag.glideTo(T.x, T.z));
  for (let i = 0; i < 2000 && glide.r == null; i++) await tick(ag);
  check('a glide that arrives holds over its point: its course becomes a hold', glide.r?.ok && ag.flight?.course?.kind === 'hold' && ag.flight.course.x === T.x, `${glide.r?.text}; course ${JSON.stringify(ag.flight?.course)}`);
}
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 40);
  const real = ag.flying.flightAwait;
  ag.flying.flightAwait = async () => 'timed out aloft';
  const r = await ag.glideTo(ag.flight.pos.x + 60, ag.flight.pos.z);
  ag.flying.flightAwait = real;
  check('a glide whose wait times out stops steering, as a climb does', !r.ok && /timed out/.test(r.text) && ag.flight?.course == null, `${r.text}; course ${JSON.stringify(ag.flight?.course)}`);
  check('...and says so: you fly on (bot r1 #15)', /stops steering/.test(r.text) && /fly on/.test(r.text), r.text);
}
{
  // bot r1 #3: a landing's glide that times out clears its own course; the landing flares on, not "taken over".
  const ag = bench();
  await ag.takeOff(); toAir(ag, 20);
  const real = ag.flying.flightAwait; let calls = 0;
  ag.flying.flightAwait = function (test: any, ms?: number) { return calls++ === 0 ? Promise.resolve('timed out aloft') : real.call(this, test, ms); };
  const land = answerOf(ag.landAt(ag.flight.pos.x + 60, ag.flight.pos.z));
  for (let i = 0; i < 3000 && land.r == null; i++) await tick(ag);
  ag.flying.flightAwait = real;
  check('a landing whose glide times out flies its flare and comes down, not "taken over"', land.r != null && !land.r.ok && /^timed out aloft/.test(land.r.text) && /landed at/.test(land.r.text) && !/took over/.test(land.r.text) && ag.flight == null,
    `${land.r?.text ?? 'no answer'}; flight ${ag.flight?.phase ?? 'none'}`);
}
{
  // bot r1 #21: a glide that arrives at once, while a later glide takes the course before it resumes, says so.
  const ag = bench();
  await ag.takeOff(); toAir(ag, 40);
  const here = { x: ag.flight.pos.x, z: ag.flight.pos.z };
  const first = answerOf(ag.glideTo(here.x, here.z));
  const second = answerOf(ag.glideTo(here.x + 60, here.z));
  for (let i = 0; i < 5; i++) await turn();
  check('a glide arriving at once whose course a later glide has taken claims no hold', first.r != null && !first.r.ok && /taken over/.test(first.r.text) && ag.flight?.course?.kind === 'glide',
    `${first.r?.text ?? 'no answer'}; course ${JSON.stringify(ag.flight?.course)}`);
  void second;
}
console.log('\nreview 2026-11-10: a landing ended another way says how');
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 40);
  const land = answerOf(ag.landAt(ag.flight.pos.x + 80, ag.flight.pos.z));
  await tick(ag, 10);
  ag.close();
  await tryUntil('the landing answers', () => land.r, { ms: 2000, step: 20 });
  check('a landing whose glide is ended by close() is refused, saying so, and claims no landing', land.r != null && !land.r.ok && /interrupted: the body was closed/.test(land.r.text) && !/landed at/.test(land.r.text), land.r?.text ?? 'no answer');
}
{
  const ag = bench();
  await ag.takeOff(); toAir(ag, 6);
  const land = answerOf(ag.landAt(ag.flight.pos.x + 2, ag.flight.pos.z));
  for (let i = 0; i < 400 && ag.flight?.course?.kind !== 'land'; i++) await tick(ag);
  const flaring = ag.flight?.course?.kind === 'land';
  ag.knockDown('shover', null, '(knocked over)');
  await tryUntil('the landing answers', () => land.r, { ms: 2000, step: 20 });
  check('a landing knocked down during its flare is refused as knocked down during the flare', flaring && land.r != null && !land.r.ok && /knocked down during the flare/.test(land.r.text), `flaring ${flaring}; ${land.r?.text ?? 'no answer'}`);
}
{
  // #293's flare: the land course noses up its last FLARE_HEIGHT, through the integrator's input (coursePilot).
  const ag = bench();
  await ag.takeOff(); toAir(ag, 20);
  const land = answerOf(ag.landAt(ag.flight.pos.x + 3, ag.flight.pos.z));
  let low = 0, pitched = 0, enter = NaN, last = NaN, touchVy = NaN;
  for (let t = 0; t < 2000 && land.r == null; t++) {
    await tick(ag);
    const f = ag.flight;
    if (f?.course?.kind === 'land' && f.pos.y - ag.heightAt(f.pos.x, f.pos.z) < 2) {
      low++; if (f.pitch > 0.1) pitched++;
      if (Number.isNaN(enter)) enter = f.airspeed; last = f.airspeed;
    }
    if (f && f.phase === 'PILOT') touchVy = f.vel.y;
  }
  check('a flare noses up its last 2 m through the integrator: the pitch is flown, and the airspeed bleeds',
    land.r?.ok && low > 2 && pitched >= low - 1 && enter - last > 0.2, `${land.r?.text}; ${low} ticks low, ${pitched} pitched, airspeed ${enter?.toFixed(2)} -> ${last?.toFixed(2)}`);
  // main's flare touches down at the polar's ~0.46 m/s; spoilers through touchdown made it ~3 m/s (bot r1 #10)
  check('...with the spoilers in: it touches down under 1 m/s, as main\'s flare did, not at the spoilers\' ~3', touchVy > -1, `vy ${touchVy.toFixed(2)} m/s at touchdown`);
}

console.log('\n#274: a canned slump sends the floor it lies on, however it went down');
{
  // The server remembers a ragdoll standing at its `floor`, else at its root raised by a lying root's reach (settledPose).
  const { standingYFromLyingRoot } = await import('../../shared/presence-wire.js');
  const lying = (name: string) => {
    const ag = bench(name), sent: any[] = [];
    ag.ws = { readyState: 1, send: (s: string) => sent.push(JSON.parse(s)), close() {} };
    const last = () => sent.filter((m) => m.type === 'pose').at(-1)?.pose;
    const row = (what: string) => {
      const p = last(), at = p ? standingYFromLyingRoot(p.p[1], { floor: p.floor, scale: p.scale }) : NaN;
      check(`${what}: it sends its floor, so it is remembered standing there`, ag.clip === 'ragdoll' && !ag.simTicker && p?.floor === ag.pos.y && at === ag.pos.y,
        `clip ${ag.clip}, sim ${!!ag.simTicker}; at y ${ag.pos.y.toFixed(2)} it sent floor ${p?.floor}, remembered at ${at.toFixed(2)}`);
    };
    return { ag, row, last };
  };
  {
    const { ag, row, last } = lying('down-standing');
    await tick(ag, 3); ag.knockDown('shover', null, '(knocked over)'); await tick(ag, 3);
    row('knocked down standing');
    ag.pos.y -= 1.06; await tick(ag, 2);   // as a sim step lowers the root to a doll's
    check('...its root lowered to a doll\'s, it sends no floor: the server raises the root', last()?.floor === undefined, `y ${ag.pos.y.toFixed(2)}, floor ${last()?.floor}`);
  }
  {
    const { ag, row } = lying('down-aloft');
    await ag.takeOff(); toAir(ag, 45); await tick(ag, 3);
    ag.knockDown('shover', null, '(knocked over)');
    await fallOut(ag, 300); await tick(ag, 2);
    row('knocked down in the air, fallen to the ground');
  }
  {
    const { ag, row } = lying('down-limp');
    await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
    ag.flightBodyDown('cut');
    await fallOut(ag, 300); await tick(ag, 5);
    ag.endFlight('link'); await tick(ag, 2);
    row('a limp flight lying on the ground, ended');
  }
}

console.log('\nreview 2026-11-10: with the colliders loaded (last: once loaded they stay loaded for this process)');
{
  // A solid platform 3 m high under the flier: the fall ends on it, not on the terrain under it.
  const { boxMesh } = await import('../fixtures/two-storey-fixture.ts');
  const { registerMeshSupport, removeSupport, collidersReady } = await import('../../mcpl/physics.ts');
  const W = 'flight-exit-colliders', TOP = 3;
  const { pos, idx } = boxMesh([[-8, 0, -8, 8, TOP, 8]]);
  const fitted = await registerMeshSupport('flight-exit-test', `${W}/deck`, { positions: new Float32Array(pos), indices: new Uint32Array(idx) }, { position: [0, 0, 0], yaw: 0, scale: 1 });
  check('setup: the platform is a collider, and the colliders are loaded', fitted && collidersReady(), `fitted ${fitted}, ready ${collidersReady()}`);
  {
    const ag = bench('deck-leaf', W);
    ag.pos.y = TOP;
    await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
    ag.flightBodyDown('cut'); await tick(ag, 2);
    const y0 = ag.pos.y, from = { x: ag.pos.x, z: ag.pos.z };
    const walk = answerOf(ag.walkTo(from.x + 3, from.z));
    await tick(ag);
    check('colliders on: a walk asked falling limp over a platform is no instant drop', ag.flight == null && ag.pos.y > y0 - 2, `y ${ag.pos.y.toFixed(2)} (was ${y0.toFixed(2)}), flight ${ag.flight?.phase ?? 'none'}`);
    const ys: number[] = [ag.pos.y];
    for (let i = 0; i < 200 && walk.r == null && ag.pos.y > TOP + 1e-3; i++) { await tick(ag); ys.push(ag.pos.y); }
    check('...it falls onto the platform, not through it to the terrain', ys.length > 5 && Math.abs(ag.pos.y - TOP) < 0.05 && dist(ag.pos, from) < 0.05,
      `${ys.length - 1} ticks: y ${ag.pos.y.toFixed(2)}, ${dist(ag.pos, from).toFixed(3)} m off`);
    for (let i = 0; i < 100 && walk.r == null; i++) await tick(ag);
    check('...then walks on along its top', walk.r === true && Math.abs(ag.pos.y - TOP) < 0.05, `walk ${walk.r}; y ${ag.pos.y.toFixed(2)}; ${ag.walkRefusal ?? ''}`);
  }
  {
    const ag = bench('deck-knock', W);
    ag.pos.y = TOP;
    await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
    ag.knockDown('shover', null, '(knocked over)');
    for (let i = 0; i < 200 && (ag.pos.y > TOP + 1e-3 || ag.simTicker); i++) await tick(ag);
    check('colliders on: a knockdown in the air with no sim comes to rest on the platform', !ag.simTicker && Math.abs(ag.pos.y - TOP) < 0.05, `y ${ag.pos.y.toFixed(2)}, sim ${!!ag.simTicker}`);
  }
  {
    // bot r1 #1: deep water holds the feet up: a walk asked aloft over it falls in and swims on, with the colliders loaded.
    const ag = bench('lake-flier', W);
    ag.pos.x = 50; ag.pos.z = 50; ag.water = { level: 6 };
    await ag.takeOff(); toAir(ag, 20); await tick(ag, 3);
    const from = { x: ag.pos.x, z: ag.pos.z };
    const walk = answerOf(ag.walkTo(from.x + 5, from.z));
    for (let i = 0; i < 300 && walk.r == null; i++) await tick(ag);
    check('colliders on: a walk asked aloft over deep water falls in, then swims on and arrives', walk.r === true && dist(ag.pos, { x: from.x + 5, z: from.z }) < 0.5 && ag.pos.y < 6,
      `walk ${walk.r}; ${dist(ag.pos, { x: from.x + 5, z: from.z }).toFixed(2)} m off, y ${ag.pos.y.toFixed(2)}`);
    const again = answerOf(ag.walkTo(ag.pos.x + 5, ag.pos.z));
    for (let i = 0; i < 300 && again.r == null; i++) await tick(ag);
    check('...and a swimmer asked to walk again swims, not waiting for a ground it floats above', again.r === true, `walk ${again.r}; waiting ${ag.landWaits.length}`);
  }
  {
    // 0.2 m steps down, 1 m deep: a tick can end between two, and others are told the body is on the ground all the way
    const steps = boxMesh(Array.from({ length: 5 }, (_, i) => [99, 0, 100 + i, 101, 1 - i * 0.2, 101 + i]));
    await registerMeshSupport('flight-exit-test', `${W}/stairs`, { positions: new Float32Array(steps.pos), indices: new Uint32Array(steps.idx) }, { position: [0, 0, 0], yaw: 0, scale: 1 });
    const ag = bench('stair-walker', W), seen: string[] = [];
    ag.pos.x = 100; ag.pos.y = 1; ag.pos.z = 100.5; ag.returnBody({ resting: true });
    const walk = answerOf(ag.walkTo(100, 106));
    for (let i = 0; i < 80 && walk.r == null; i++) { await tick(ag); seen.push(ag.supportNow()); }
    check('walking down 0.2 m stairs never publishes that nothing holds the body up', walk.r === true && ag.pos.y < 0.01 && seen.every((s) => s === 'ground'), `walk ${walk.r}, y ${ag.pos.y.toFixed(2)}: ${seen.join(' ')}`);
    await removeSupport('flight-exit-test', `${W}/stairs`);
  }
  {
    // a run along the deck, whose floor goes; the walk is stopped as it falls: the fall keeps the run's speed
    const ag = bench('deck-runner', W);
    ag.pos.x = -7; ag.pos.y = TOP; ag.returnBody({ resting: true });
    void ag.walkTo(7, 0, true); await tick(ag, 10);
    const ran = Math.hypot(ag.vel[0], ag.vel[2]), fell: number[] = [];
    await removeSupport('flight-exit-test', `${W}/deck`);
    await tick(ag); ag.stop();
    for (let x = ag.pos.x; ag.support() === 'none' && fell.length < 30; x = ag.pos.x) { await tick(ag); fell.push((ag.pos.x - x) / 0.1); }
    check('a runner whose floor goes falls on at the speed it ran, all the way down', Math.abs(ran - 4) < 1e-6 && fell.length > 3 && fell.every((v) => Math.abs(v - ran) < 1e-6), `ran ${ran.toFixed(2)} m/s, then ${fell.map((v) => v.toFixed(2)).join(' ')}`);
    // and one that comes down at 10 m/s runs it out: never faster, then still
    ag.pos.y = 1; ag.returnBody({ v: [10, 0, 0] });
    const sp: number[] = []; let was = ag.pos.x;
    for (let i = 0; i < 25; i++) { await tick(ag); if (ag.supportNow() === 'ground') sp.push((ag.pos.x - was) / 0.1); was = ag.pos.x; }
    check('...and a landing at 10 m/s slides, slowing every tick, to rest', sp[0] > 5 && sp.every((v, i) => !i || v <= sp[i - 1] + 1e-6) && sp.at(-1) === 0 && ag.vel.every((v: number) => v === 0), sp.map((v) => v.toFixed(1)).join(' '));
  }
}

console.log('\nthe 2026-11-23 sweep');
{
  // G2-004: best glide reaches as far as the height over the ground under the body, not its y: over a valley below 0
  // a body at y 10 is 60 m over the floor
  const ag = bench('valley');
  ag.ground.terrain = { heightAt: () => -50 };
  await ag.takeOff(); toAir(ag, 10);
  const { bestGlide, glideRange } = await import('../../shared/flight.js');
  const want = glideRange(ag.flightCfg, 60).toFixed(0), said = /best glide reaches (\d+)m/.exec(ag.flightStatus())?.[1];
  check('flight_status reckons best glide from the height over the ground, not y (G2-004)', said === want, `${said} m, want ${want} (from y: ${(10 * bestGlide(ag.flightCfg).ratio).toFixed(0)})`);
  const far = answerOf(ag.glideTo(ag.flight.pos.x + 2000, ag.flight.pos.z));
  for (let i = 0; i < 3000 && far.r == null; i++) await tick(ag);
  check('...and so does a glide that lands short, from the height it set out at', /From 60\.0m over the ground best glide reaches/.test(far.r?.text) && new RegExp(`reaches ${want}m`).test(far.r?.text), far.r?.text ?? 'no answer');
}
{
  // G3-063: flight_status's heading is a compass bearing (0 = north, -z; 90 = east, +x), as body_state promises
  const ag = bench('compass');
  await ag.takeOff(); toAir(ag, 20);
  const { intYaw } = await import('../../mcpl/agent-result.ts');
  const headingOf = (worldYaw: number) => { ag.flight.yaw = intYaw(worldYaw); return /heading (\d+)deg/.exec(ag.flightStatus())?.[1]; };
  const got = [Math.PI, Math.PI / 2, 0, -Math.PI / 2].map(headingOf);   // world yaw atan2(dx, dz): facing -z, +x, +z, -x
  check('flight_status says a heading as a compass bearing: north 0, east 90, south 180, west 270 (G3-063)', got.join() === '0,90,180,270', got.join());
  check('...and a heading a hair west of north reads 0, not 360', headingOf(Math.PI + 0.005) === '0', String(headingOf(Math.PI + 0.005)));
}
{
  // G6-036: the link drops while take_off reads the bones: no flight is installed on a body nothing ticks
  const ag = bench('dropped-launch');
  ag.ws = { readyState: 1, send() {} };
  ag.loadBodyBones = async () => { ag.joined = false; ag.ws = null; return WINGED; };
  const r = await ag.takeOff();
  check('a take_off whose link dropped during the bone read is refused, and installs no flight (G6-036)', !r.ok && ag.flight == null && /reconnecting/.test(r.text), `${r.text}; flight ${ag.flight?.phase ?? 'none'}`);
  const closing = bench('closed-launch');
  closing.loadBodyBones = async () => { closing.close(); return WINGED; };
  const c = await closing.takeOff();
  check('...and so is one whose body closed meanwhile', !c.ok && closing.flight == null, `${c.text}; flight ${closing.flight?.phase ?? 'none'}`);
  // the link already down when take_off is asked (a redial window: joined false, the socket still set)
  const down = bench('down-launch');
  down.joined = false; down.ws = { readyState: 0, send() {} };
  const d = await down.takeOff();
  check('...and so is one asked while the link is down and the body redialling, saying it is reconnecting', !d.ok && down.flight == null && /reconnecting/.test(d.text), `${d.text}; flight ${down.flight?.phase ?? 'none'}`);
  // the body redialled and rejoined during the read: the flight the old link had was ended, so it says to try again
  const redial = bench('redial-launch');
  redial.ws = { readyState: 1, send() {} };
  redial.loadBodyBones = async () => { redial.ws = { readyState: 1, send() {} }; return WINGED; };
  const rd = await redial.takeOff();
  check('...and so is one whose body redialled during the read, told to try again', !rd.ok && redial.flight == null && /reconnected while preparing flight; try again/.test(rd.text), `${rd.text}; flight ${redial.flight?.phase ?? 'none'}`);
}

console.log('\nbody support ownership (returnBody, root stamp, ragdoll contacts and water float)');
{
  // Direct pos.y move without returnBody re-probes via the root stamp (aloft falls; ground plans at once).
  const ag = bench('stamp-class');
  ag.pos.y = 5;
  const supAloft = ag.support();
  const toAloft = await ag.takeOff();
  const walk = answerOf(ag.walkTo(ag.pos.x + 3, ag.pos.z));
  const waiting = ag.landWaits.length === 1 && ag.target == null;
  const ys = await fallOut(ag);
  for (let i = 0; i < 60 && walk.r == null; i++) await tick(ag);
  check('a body moved directly aloft reads "none", refuses takeOff, waits on walkTo, and falls with vy',
    supAloft === 'none' && !toAloft.ok && /already airborne/.test(toAloft.text) && waiting && ys.length > 5 && ys.every((y, i) => i === 0 || y < ys[i - 1]) && onGround(ag) && walk.r === true,
    `sup ${supAloft}, takeOff ${toAloft.ok}, waiting ${waiting}, ticks ${ys.length - 1}, walk ${walk.r}`);
  const ag2 = bench('stamp-ground');
  await ag2.takeOff(); toAir(ag2, 10); await tick(ag2, 2);
  ag2.endFlight('walk');
  const fallingBefore = ag2.support() === 'none';
  ag2.pos.y = 0;
  const supGround = ag2.support();
  void ag2.walkTo(ag2.pos.x + 3, ag2.pos.z);
  const plannedAtOnce = ag2.target != null && ag2.landWaits.length === 0;
  ag2.stop();
  check('a falling body moved directly onto ground reads "ground" and walkTo plans at once',
    fallingBefore && supGround === 'ground' && plannedAtOnce,
    `before ${fallingBefore}, sup ${supGround}, planned ${plannedAtOnce}`);
  // Ending a water float above the lakebed immediately reads "none" and falls rather than staying "ground".
  const agSwim = bench('float-end');
  agSwim.pos.x = 50; agSwim.pos.z = 50; agSwim.pos.y = 5; agSwim.water = { level: 6 };
  await tick(agSwim, 5);
  const wasWater = agSwim.float.on && agSwim.support() === 'water' && agSwim.pos.y > 3;
  agSwim.water = null; agSwim.endFloat();
  const supAfterFloat = agSwim.support(), yAfterFloat = agSwim.pos.y;
  const swimYs = await fallOut(agSwim);
  check('ending a water float above the bed reads "none" and falls under gravity instead of claiming "ground"',
    wasWater && supAfterFloat === 'none' && yAfterFloat > 3 && swimYs.length > 5 && onGround(agSwim),
    `wasWater ${wasWater}, sup ${supAfterFloat}, y0 ${yAfterFloat.toFixed(2)}, ticks ${swimYs.length - 1}, y ${agSwim.pos.y.toFixed(2)}`);
}
{
  // Real HeadlessBody sim: settled vs 8 s deadline vs active contact support.
  // fixture(0.65) settles at rootY ~ -0.59 -> feetY = rootY + 0.70 ~ +0.11 > 0.02 (feetOffGround() is true),
  // proving returnBody at out.done carries the sim's resting verdict instead of re-probing a stale offset.
  const { HeadlessBody, setHeightField } = await import('../../mcpl/physics.ts');
  const { fixture } = await import('../fixtures/body-fixture.ts');
  const srv = Bun.serve({ port: 0, fetch: () => new Response(fixture(0.65)) });
  try {
    const base = `http://127.0.0.1:${srv.port}`;
    await setHeightField(() => 0);
    const runRealSim = async (ag: any, rootY: number, lean: number[] | null) => {
      const body = await HeadlessBody.create(base, 'short.vrm');
      if (!body) throw new Error('HeadlessBody unavailable');
      body.scope = ag.world;
      ag.body = body;
      let lastOut: any = null;
      const origStep = body.step.bind(body);
      (body as any).step = (dt: number) => { const o = origStep(dt); if (o) lastOut = o; return o; };
      body.begin({ x: ag.pos.x, z: ag.pos.z, yaw: ag.yaw, rootY, lean, pins: [] });
      ag.clip = 'ragdoll';
      ag.startSim();
      return { body, last: () => lastOut };
    };

    {
      const ag = bench('sim-settled');
      await ag.takeOff(); toAir(ag, 6); await tick(ag, 2);
      ag.endFlight('knockdown');
      const sim = await runRealSim(ag, 6, [0, 0, 2]);
      for (let i = 0; i < 300 && ag.simTicker; i++) ag.stepSim();
      const out = sim.last();
      const ySettled = ag.pos.y;
      const supAfter = ag.support();
      for (let i = 0; i < 10; i++) await tick(ag);
      const stayedStill = Math.abs(ag.pos.y - ySettled) < 1e-9;
      ag.pos.x += 0.01;
      for (let i = 0; i < 10; i++) await tick(ag);
      const nudgeSup = ag.support(), nudgeStill = Math.abs(ag.pos.y - ySettled) < 1e-6;
      void ag.walkTo(ag.pos.x + 3, ag.pos.z);
      const walkPlanned = ag.target != null && ag.landWaits.length === 0;
      ag.stop();
      const agFly = bench('sim-settled-takeoff');
      await agFly.takeOff(); toAir(agFly, 6); await tick(agFly, 2);
      agFly.endFlight('knockdown');
      await runRealSim(agFly, 6, [0, 0, 2]);
      for (let i = 0; i < 300 && agFly.simTicker; i++) agFly.stepSim();
      const to = await agFly.takeOff();
      check('a settled HeadlessBody sim hands back as "ground", holds pos.y even after a 1 cm nudge, plans walkTo at once, and allows takeOff',
        out?.done === true && out?.settled === true && out?.supported === true && supAfter === 'ground' && stayedStill && nudgeSup === 'ground' && nudgeStill && walkPlanned && to.ok,
        `out=${JSON.stringify(out ? { done: out.done, settled: out.settled, supported: out.supported } : null)}, sup=${supAfter}, y=${ySettled.toFixed(3)}->${ag.pos.y.toFixed(3)}, nudgeSup=${nudgeSup}, walk=${walkPlanned}, takeOff=${to.text}`);
    }

    {
      // knocked down at a run: the tumble moves off at the run's speed, not the topple's guess (0.9 m/s at the head, 0.2 at the
      // root). The engine takes at most 0.05 s a step and a headless step is 1/15 s, so a tumble here runs at 3/4 speed
      const ag = bench('sim-runner');
      ag.ensureBody = async () => { const b = await HeadlessBody.create(base, 'short.vrm'); b!.scope = ag.world; return (ag.body = b); };
      void ag.walkTo(ag.pos.x + 60, ag.pos.z, true); await tick(ag, 5);
      const ran = Math.hypot(ag.vel[0], ag.vel[2]);
      ag.knockDown('shover', null, '(knocked over)');
      await until('the tumble begins', () => ag.simTicker != null, { ms: 5000, step: 5 });
      const x0 = ag.pos.x; ag.stepSim(); const went = (ag.pos.x - x0) * 15; ag.stopSim(false);
      check('knocked down at a run, the ragdoll\'s first step is at the run\'s speed', ran > 3.9 && Math.abs(went / 0.75 - ran) < 0.2 * ran && Math.abs(ag.vel[0] - went) < 1e-6, `ran ${ran.toFixed(2)} m/s, went ${went.toFixed(2)}, vel ${ag.vel}`);
    }

    {
      const ag = bench('sim-deadline-air');
      ag.pos.y = 500;
      const sim = await runRealSim(ag, 500, null);
      for (let i = 0; i < 300 && ag.simTicker; i++) ag.stepSim();
      const out = sim.last();
      const yDone = ag.pos.y, supDone = ag.support();
      await tick(ag, 5);
      const fellMore = ag.pos.y < yDone - 0.1;
      // Glancing-touch deadline while aloft (settled: false, supported: true) still re-probes and stays "none".
      const agTouch = bench('sim-deadline-touch');
      agTouch.pos.y = 5;
      agTouch.body = { active: true, stop() {}, step: () => ({ pose: {}, p: [0, 5, 0], hipsY: 5.7, done: true, settled: false, supported: true }) };
      agTouch.clip = 'ragdoll'; agTouch.startSim(); agTouch.stepSim();
      const touchSup = agTouch.support();
      // Pinned sim hitting out.done stays "held", never "ground".
      const agPin = bench('sim-pinned-done');
      agPin.pos.y = 5;
      agPin.pins.set('hips', [0, 5, 0]);
      agPin.body = { active: true, stop() {}, step: () => ({ pose: {}, p: [0, 5, 0], hipsY: 5.7, done: true, settled: true, supported: true }) };
      agPin.clip = 'ragdoll'; agPin.startSim(); agPin.stepSim();
      const pinSup = agPin.support();
      check('a sim ending by 8 s deadline aloft leaves support "none" and keeps falling; pinned out.done stays "held"',
        out?.done === true && out?.settled === false && out?.supported === false && yDone > 100 && supDone === 'none' && fellMore && touchSup === 'none' && pinSup === 'held',
        `out=${JSON.stringify(out ? { done: out.done, settled: out.settled, supported: out.supported } : null)}, y=${yDone.toFixed(1)}->${ag.pos.y.toFixed(1)}, sup=${supDone}, touchSup=${touchSup}, pinSup=${pinSup}`);
    }

    {
      const agG = bench('sim-active-ground');
      await agG.takeOff(); toAir(agG, 6); await tick(agG, 2);
      agG.endFlight('knockdown');
      const simG = await runRealSim(agG, 6, [0, 0, 2]);
      for (let i = 0; i < 120 && agG.simTicker && !simG.last()?.supported; i++) agG.stepSim();
      const activeGrounded = agG.simTicker != null && simG.last()?.supported === true && agG.support() === 'ground';
      agG.ground.supportPending.add('still-loading'); agG.ground.supportReady = async () => {};
      const refG = answerOf(agG.walkTo(agG.pos.x + 3, agG.pos.z, false, 1000));
      for (let i = 0; i < 5 && refG.r == null; i++) await turn();
      agG.ground.supportPending.delete('still-loading');
      const keptRunning = refG.r === false && agG.simTicker != null && agG.landWaits.length === 0;
      agG.stop(); agG.stopSim();
      const agA = bench('sim-active-aloft');
      const simA = await runRealSim(agA, 6, [0.5, 0, 0]);
      agA.stepSim();
      const activeAloft = agA.simTicker != null && simA.last()?.supported === false && agA.support() === 'none';
      const wA = answerOf(agA.walkTo(agA.pos.x + 3, agA.pos.z));
      const stoppedAndWaits = agA.simTicker == null && agA.landWaits.length === 1 && wA.r == null;
      agA.stop();
      check('an active sim reports its floor contact: grounded keeps running on refused walk, aloft stops and waits to fall',
        activeGrounded && keptRunning && activeAloft && stoppedAndWaits,
        `activeG=${activeGrounded}, kept=${keptRunning}, activeA=${activeAloft}, stopWait=${stoppedAndWaits}`);
    }
  } finally {
    srv.stop();
  }
}
{
  // Seat vacate aloft and limp drag release aloft (!body), plus on-ground release mirror.
  const agSeat = bench('seat-aloft');
  agSeat.setOccupant({ to: 'air-chair' });
  const heldOnSeat = agSeat.support() === 'held';
  agSeat.setOccupant(null, [0, 5, 0]);
  const aloftAfterSeat = agSeat.pos.y === 5 && agSeat.support() === 'none' && !agSeat.grounded;
  const seatYs = await fallOut(agSeat);
  check('vacating a seat 5 m up leaves support "none" and falls under gravity',
    heldOnSeat && aloftAfterSeat && seatYs.length > 5 && onGround(agSeat) && agSeat.support() === 'ground',
    `held=${heldOnSeat}, aloft=${aloftAfterSeat}, ticks=${seatYs.length - 1}, y=${agSeat.pos.y.toFixed(2)}, sup=${agSeat.support()}`);

  // a moving seat is let go of at the seat's own speed
  const agRide = bench('seat-moving');
  agRide.setOccupant({ to: 'tram' }); agRide.eff = () => ({ ok: true, pos: [performance.now() * 0.006, 5, 0], yaw: 0, quat: [0, 0, 0, 1], scale: 1 });
  await tick(agRide); await pause('the tram moves on', 120); await tick(agRide);
  const rode = [...agRide.vel]; agRide.setOccupant(null, [0, 5, 0]); await tick(agRide, 2);
  check('getting off a seat moving at 6 m/s, the body goes on at 6 m/s', Math.abs(rode[0] - 6) < 0.6 && agRide.support() === 'none' && Math.abs(agRide.vel[0] - rode[0]) < 1e-6, `rode at ${rode}, then ${agRide.vel}`);

  // takeOff refusal guards: pinned, feetSettling, and refused takeOff from a seat keeps myOccupancy intact.
  {
    const agPin = bench('takeoff-pinned');
    agPin.pins.set('hips', [0, 0, 0]);
    const rPin = await agPin.takeOff();
    check('takeOff refuses while pinned in place', !rPin.ok && /pinned/.test(rPin.text), rPin.text);

    const agSettle = bench('takeoff-settling');
    agSettle.feetSettling = true;
    const rSettle = await agSettle.takeOff();
    check('takeOff refuses while feetSettling', !rSettle.ok && /still loading/.test(rSettle.text), rSettle.text);

    const agPerch = bench('takeoff-seat-refuse');
    agPerch.setOccupant({ to: 'perch' });
    agPerch.flight = { phase: 'GROUND', wings: 'LIMP', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, t: 0, stamina: 100 };
    const rSeat = await agPerch.takeOff();
    check('a refused takeOff from a seat leaves the body seated',
      !rSeat.ok && agPerch.myOccupancy?.to === 'perch',
      `${rSeat.text}; seat=${JSON.stringify(agPerch.myOccupancy)}`);
  }

  // #339 #18: pre-sanitizer ragdoll restore wakes at standingYFromLyingRoot (using floor, or root + ROOT_BELOW_FLOOR * scale).
  {
    const { standingYFromLyingRoot } = await import('../../shared/presence-wire.js');
    const agFloor = bench('restore-ragdoll-floor');
    agFloor.applyRestore({ p: [1, 0.74, 2], clip: 'ragdoll', floor: 1.8, scale: 1 });
    const agNoFloor = bench('restore-ragdoll-scale');
    agNoFloor.applyRestore({ p: [1, 0.74, 2], clip: 'ragdoll', scale: 2 });
    const agIdle = bench('restore-idle');
    agIdle.applyRestore({ p: [1, 0.74, 2], clip: 'idle', floor: 1.8, scale: 1 });
    const wantScale = standingYFromLyingRoot(0.74, { scale: 2 });
    check('pre-sanitizer ragdoll restore wakes at standingYFromLyingRoot (floor or scaled root offset), leaving idle restores untouched',
      agFloor.pos.y === 1.8 && Math.abs(agNoFloor.pos.y - wantScale) < 1e-9 && agIdle.pos.y === 0.74,
      `floor=${agFloor.pos.y}, noFloor=${agNoFloor.pos.y} (want ${wantScale}), idle=${agIdle.pos.y}`);
  }

  const RealWS = globalThis.WebSocket;
  class DragWS { readyState = 1; onopen: any; onclose: any; onmessage: any; onerror: any; send() {} close() {} }
  (globalThis as any).WebSocket = DragWS;
  try {
    const agDrag = bench('drag-aloft');
    agDrag.ensureBody = async () => null;
    agDrag.connect().catch(() => {}); agDrag.joined = true;
    agDrag.knockDown('shover', null, '(knocked over)'); await turn();
    await agDrag.ws.onmessage({ data: JSON.stringify({ type: 'bodydrag', grab: 'hips', by: 'dragger' }) });
    await agDrag.ws.onmessage({ data: JSON.stringify({ type: 'bodydrag', end: true, by: 'dragger', p: [0, 5, 0] }) });
    const heldDrag = agDrag.supportNow();
    check('limp drag release aloft without a sim publishes that nothing holds it up', heldDrag === 'none', heldDrag);
  } finally {
    (globalThis as any).WebSocket = RealWS;
  }
}

for (const a of agents) { try { a.close(); } catch {} }
done();

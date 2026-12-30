// posture tiles (client/lib/player/controller.js sitHere / standUp / setMountedHook / getPosture) — the action bar's
// sit tile is bare /sit: it sits where you stand and searches no seat, a chair pan or a declared one (that's X, #152), and a
// declared-seat MOUNT (sockets, local-body.js) is neither a posture nor myState.seat: on a mount the sit tile gets off it to sit
// (a seat that won't let you go keeps you) and the stand tile is the dismount; on X's chair snap the sit tile says you're already sitting. Drives the
// REAL controller.js against test/stubs/posture-tiles-stub.mjs (flat world, one optional chair pan) with the same
// hook pair local-body.js registers (mounted → dismount; seat in reach → mount; else fall through).
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/posture-tiles-test.ts
//
// Each block names the product line that would silence it:
//   sitHere() without its mountedHook() guard        → "mounted: sit tile gets off" goes red
//   sitHere() running X's seat search again (#152)   → "sit tile beside a chair pan" / "...beside a declared seat" go red
//   standUp() not calling occupyHook() while mounted → "mounted: stand tile dismounts through the seat hook" goes red
//   standUp() clearing posture without myState.seat  → "stand from a chair clears the seat" goes red
//   locomotion-clip.js's seatedClip losing its chair → "a chair sit renders the sitchair clip" goes red
//   unstickMe / respawnAsked getting a limp body up before the world's yes → P10's refused rows go red; unstickMe
//     judging from the lying root, not limpAt → P14; nor within a walk of the authority's place (tracked) → P15
//   updateSwimming's stroke not setting swimNow → P16; placeMe not clearing it → P17
import { fileURLToPath } from "node:url";
import { plugin } from 'bun';
import { mock } from 'bun:test';
import { stubResolve } from '../harness/stub.ts';
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({
  name: 'posture-tiles-stubs',
  setup(b) {
    for (const m of ['core', 'base', 'terrain', 'colliders', '(ui/)?chat', '(ui/)?ui', 'arrival-hold']) {
      stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: here('../stubs/posture-tiles-stub.mjs') }));
    }
  },
});
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register();

const stub = await import('../stubs/posture-tiles-stub.mjs');
const ctl = await import('../../client/lib/player/controller.js');
const { sitHere, standUp, setPosture, setMountedHook, setOccupyHook, getPosture, loopAnim, walkTo, myState, updateMe } = ctl;
const { THREE, world } = stub;

const S = suite("posture-tiles");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// the hook pair exactly as local-body.js registers them (initLocalBody): mounted → dismount and consume;
// a declared seat in reach → mount and consume; otherwise fall through to the controller's own layers
const socket = { mounted: false, inReach: false, dismounts: 0, mounts: 0, keeps: false };
setMountedHook(() => socket.mounted, () => {   // dismountMe('menu', null, 'sit'): a seat that won't let you go keeps you
  if (socket.keeps) return false;
  socket.mounted = false; socket.dismounts++; setPosture('sit'); return true;
});
setOccupyHook(() => {
  if (socket.mounted) { socket.mounted = false; socket.dismounts++; setPosture('stand'); return true; }   // dismountMe
  if (socket.inReach) { socket.mounted = true; socket.mounts++; return true; }                            // trySitOn
  return false;
});
// a minimal body for updateMe: the clip is what the tiles' lit state reads (action-bar.js paint → myState.clip)
const me = { root: new THREE.Object3D(), clips: [] as string[], setClip(c: string) { this.clips.push(c); }, wingEffort: 0, pitch: 0,
  headWorldPosition: (v: any) => v.set(0, 1.5, 0), vrm: { scene: { visible: true } }, update() {} };
const tick = () => { updateMe(1 / 60, me); return myState.clip; };
const reset = () => { setPosture(null); myState.seat = null; myState.speed = 0; myState.pos.set(0, 0, 0); socket.mounted = false; socket.inReach = false; socket.keeps = false; socket.dismounts = 0; socket.mounts = 0; world.seat = null; };

console.log('\nno seat in reach (ground sit)');
reset();
check('starts standing: getPosture() null, clip idle', getPosture() === null && tick() === 'idle', `${getPosture()} ${myState.clip}`);
sitHere();
check('sit tile → posture sit, no seat', getPosture() === 'sit' && myState.seat === null);
check('...and the body renders the ground sit clip', tick() === 'sit', myState.clip);
sitHere();
check('sit again is a no-op (still sit, not toggled off)', getPosture() === 'sit');
standUp();
check('stand tile clears the posture', getPosture() === null && myState.seat === null);
check('...and the clip returns to idle', tick() === 'idle', myState.clip);
standUp();
check('stand while standing is a no-op', getPosture() === null);

console.log('\na dance');
{ // the table itself is names-check M1's (the agent's half): one wrong word in it turns both red
  const { ANIM_MODES } = await import('../../shared/anim-modes.js');
  reset();
  const looped = Object.keys(ANIM_MODES).filter((n) => loopAnim(n));
  check('of the shared table\'s anims a person\'s button loops dance alone; it is my clip while I stand, and the stand tile ends it',
    looped.join() === 'dance' && tick() === 'dance' && myState.posture === null && (standUp(), tick()) === 'idle', JSON.stringify({ looped, clip: myState.clip, posture: myState.posture }));
  // the button (action-bar.js) and a step: the step ends the dance for good, a second press of the button stops it
  mock.module('../../client/lib/player/my-body.js', () => ({ getMe: () => null }));
  mock.module('../../client/lib/xr/xr-panels.js', () => ({ registerXRPanel() {} })); mock.module('../../client/lib/ui/windows.js', () => ({ makeFrame() {}, chromeCost() {} }));
  mock.module('../../client/lib/ui/actions.js', () => ({ register() {} }));
  const { triggerAnim } = await import('../../client/lib/ui/action-bar.js');
  reset();
  triggerAnim('dance'); const one = tick(); triggerAnim('dance'); const two = tick();
  triggerAnim('dance'); let stop = false; void walkTo(0, 9, { until: () => stop });
  for (let i = 0; i < 30; i++) tick(); const step = myState.clip;
  stop = true; for (let i = 0; i < 60; i++) tick();
  check('its button starts it and stops it, and a step ends it for good', [one, two, step, myState.clip, getPosture()].join() === 'dance,idle,run,idle,', JSON.stringify([one, two, step, myState.clip, getPosture()]));
}

console.log('\none velocity');
{ // walking on flat ground, frame by frame, as it was before a body had one velocity (recorded on main, d108687ca, 12-24):
  // keys held for so many frames at 60 fps, the stick last; every 15th frame's x, z and yaw
  const WALK: [string[], number, number][] = [[[], 0, 12], [['KeyW'], 0, 60], [['KeyW', 'ShiftLeft'], 0, 60], [['KeyD', 'ShiftLeft'], 0, 30], [['KeyA', 'ShiftLeft'], 0, 30],
    [[], 0, 24], [['KeyS', 'KeyD'], 0, 42], [['AltLeft', 'KeyW'], 0, 36], [[], -0.6, 36], [[], 0, 30]];
  const MAIN = [
    [-0.013820694867829376, -0.016408507096145542, -1.1914972149518193], [-0.21236623442895486, -0.25213007724527625, -2.3976088305302032],
    [-0.4578069629866875, -0.5435275774966659, -2.4400451103933753], [-0.707097083068674, -0.8394952363938835, -2.4415382042541474],
    [-0.9785487949171366, -1.1617740641027754, -2.4415907378241077], [-1.5420108756962327, -1.8307398172208607, -2.4415925861847807],
    [-2.1795997390888986, -2.5877119875387353, -2.44159265121819], [-2.823273299330393, -3.3519081644913493, -2.44159265350635],
    [-3.185640014353875, -4.0925729091708725, 3.0750440461168194], [-2.420802179852764, -4.736786930109701, 2.299093277803114],
    [-1.9618971833249652, -5.123317276421517, -2.4782961549796183], [-2.72673934128063, -4.479099613887153, -0.9273551988824812],
    [-3.3386130888404253, -3.9637254660071384, -0.8746830228895337], [-3.3386130888404253, -3.9637254660071384, -0.8746830228895337],
    [-3.212004609269049, -3.9528869737428116, 1.1686334286784648], [-2.8536106789980096, -3.9222061705772187, 1.4742529951064756],
    [-2.469796066420806, -3.8893491950931356, 1.485006027649306], [-2.514643669685207, -4.02757164673816, -2.6035229030941296],
    [-2.6105681853453313, -4.141457244456349, -2.4472900677407914], [-2.733710468122433, -4.235127202835873, -2.0996879433423277],
    [-2.958518216226186, -4.332074530224586, -1.9822284920378979], [-3.1960719194965925, -4.434518493289101, -1.9780957549978526],
    [-3.1960719194965925, -4.434518493289101, -1.9780957549978526], [-3.1960719194965925, -4.434518493289101, -1.9780957549978526],
  ];
  const { keys, touchState } = await import('../../client/lib/player/input.js');
  reset(); (me as any).userScale = 1; myState.yaw = 0; ctl.setCamYaw(0.7);
  const now: number[][] = []; let frame = 0;
  for (const [held, stick, frames] of WALK) { keys.clear(); for (const k of held) keys.add(k); touchState.moveZ = stick; touchState.moveX = stick / 2;
    for (let i = 0; i < frames; i++) { tick(); if (++frame % 15 === 0) now.push([myState.pos.x, myState.pos.z, myState.yaw]); } }
  touchState.moveZ = touchState.moveX = 0;
  const off = Math.max(...now.map((r, i) => Math.max(...r.map((n, k) => Math.abs(n - (MAIN[i]?.[k] ?? NaN))))));
  check('walking on flat ground (start, run, turn, reverse, release, creep, stick) is where it was, to a billionth of a metre', now.length === MAIN.length && off < 1e-9, `off by ${off}`);

  // a jump at a run, the keys let go in the air: it lands as far on as its speed takes it, and stops there
  const jump = (held: string[]) => { reset(); ctl.landMe(); keys.clear(); ctl.setCamYaw(0); keys.add('KeyW'); keys.add('ShiftLeft'); for (let i = 0; i < 60; i++) tick();
    keys.add('Space'); tick(); const z0 = myState.pos.z; keys.clear(); for (const k of held) keys.add(k); let n = 0; while (myState.pos.y > 0 && n < 200) { tick(); n++; } const far = z0 - myState.pos.z; tick(); tick();
    return { far, secs: n / 60, v: [...myState.v!] }; };
  const let_go = jump([]), back = jump(['KeyS', 'ShiftLeft']);
  check('a running jump goes on at the run with the keys let go, and pulling back only slows it', Math.abs(let_go.far - 4 * let_go.secs) < 0.1 && let_go.v.every((n) => n === 0) && back.far > 0.4 && back.far < let_go.far - 1, JSON.stringify({ let_go, back }));

  // F in the air with jump held: no jump up there, and the fall is the flight's own velocity
  reset(); ctl.landMe(); keys.clear(); ctl.setRightsHook(() => ({ fly: true })); ctl.armFlight(['L_Wing_Upper', 'R_Wing_Upper']);
  const F = () => stub.bus.emit('key', { code: 'KeyF' });
  F(); for (let i = 0; i < 90; i++) tick();
  const flew = [...myState.v!], up = myState.support; keys.add('Space'); F(); const dropped = [...myState.v!]; tick(); const v = [...myState.v!];
  check("F in the air with jump held doesn't jump: the body falls on at the flight's velocity, all three", up === 'air' && myState.pos.y > 2 && dropped.join() === flew.join() && Math.hypot(flew[0], flew[2]) > 3
    && Math.abs(v[0] - flew[0]) + Math.abs(v[2] - flew[2]) < 1e-6 && Math.abs(v[1] - (flew[1] - 16 / 60)) < 1e-6 && myState.support === 'none', JSON.stringify({ flew, dropped, v, y: myState.pos.y, support: myState.support }));
  keys.clear(); for (let i = 0; i < 200; i++) tick();

  // take-off from a running fall hands the browser's own horizontal and vertical velocity to the flight
  reset(); ctl.landMe(); keys.clear(); ctl.setCamYaw(0);
  world.floor = (p: any) => (p.z > -1 ? 20 : 0); myState.pos.set(0, 20, 0);
  keys.add('KeyW'); keys.add('ShiftLeft'); for (let i = 0; i < 60 && myState.pos.z > -1.05; i++) tick();
  keys.clear(); for (let i = 0; i < 15; i++) tick();
  const fellV = [...myState.v!]; F(); tick(); const tookV = [...myState.v!];
  check("browser take-off from a running fall keeps the body's velocity",
    myState.support === 'air' && fellV[1] < -3 && fellV[2] < -3.5 && Math.abs(tookV[1] - fellV[1]) < 0.6 && tookV[2] < -3.5,
    JSON.stringify({ fellV, tookV, support: myState.support, y: myState.pos.y }));
  ctl.landMe(); world.floor = null; reset(); ctl.setRightsHook(() => null);

  // stepping out of a speed-boost zone drops straight to normal run speed (lastTop), no carry slide
  const st2 = await import('../../client/lib/state.js'); const wv2 = await import('../../client/lib/realize/water-volumes.js'); wv2.setWaterObjects(() => new Map());
  st2.applyView({ ...(st2.state.st ?? {}), entities: { lane: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: 1, zone: { shape: 'box', size: [4, 4, 4] }, 'physics-volume': { kind: 'speed', factor: 3 } } } });
  try { wv2.updateWater(); } catch {}
  reset(); ctl.landMe(); keys.clear(); ctl.setCamYaw(0); keys.add('KeyW'); keys.add('ShiftLeft');
  let peak = 0; for (let i = 0; i < 60 && myState.pos.z > -2.01; i++) { tick(); peak = Math.max(peak, Math.hypot(myState.v![0], myState.v![2])); }
  tick(); const outSpeed = Math.hypot(myState.v![0], myState.v![2]);
  check('stepping out of a speed zone drops straight to normal run speed without sliding',
    peak > 10 && myState.pos.z < -2 && outSpeed <= 4.1, JSON.stringify({ peak, outSpeed, z: myState.pos.z }));
  st2.applyView({ ...(st2.state.st ?? {}), entities: {} }); try { wv2.updateWater(); } catch {}
  keys.clear(); reset(); }

console.log('\nwhat holds me up (support), worked out');
{ const { keys } = await import('../../client/lib/player/input.js');
  reset(); world.floor = (p: any) => (p.z > -1 ? 0 : -0.2 * (1 + Math.floor((-1 - p.z) / 0.3)));   // 0.2 m steps down, 0.3 m deep
  ctl.setCamYaw(0); keys.add('KeyW'); keys.add('ShiftLeft'); const seen = new Set<string>();
  for (let i = 0; i < 90; i++) { tick(); seen.add(myState.support); }
  check('running down 0.2 m stairs never says falling', myState.pos.y < -2 && [...seen].join() === 'ground', JSON.stringify({ seen: [...seen], y: myState.pos.y }));
  keys.clear(); for (let i = 0; i < 60; i++) tick();
  world.floor = null; sitHere(); tick(); const sat = [myState.support, myState.posture];
  world.floor = () => -40; tick(); tick();
  check('...and a sitter whose floor goes says falling, and sits no more', sat.join() === 'ground,sit' && myState.support === 'none' && myState.posture === null && getPosture() === null, JSON.stringify({ sat, support: myState.support, posture: getPosture() }));
  world.floor = null; reset(); for (let i = 0; i < 90; i++) tick(); }

console.log('\nlie');
reset();
setPosture('lie');
check('lie via setPosture → posture lie, clip lie', getPosture() === 'lie' && tick() === 'lie');
sitHere();
check('sit tile from lie → sit', getPosture() === 'sit');
setPosture('lie');
standUp();
check('stand from lie clears the posture', getPosture() === null && tick() === 'idle');

console.log('\na chair pan in reach (geometry seat, findSeat)');
reset();
world.seat = { id: 'stool-1', x: 2, y: 0.45, z: -1, yaw: 1.2 };
sitHere();
check('sit tile beside a chair pan sits where you stand: no seat, not moved onto the pan', getPosture() === 'sit' && myState.seat === null && myState.pos.x === 0 && myState.pos.z === 0, JSON.stringify({ seat: myState.seat, pos: myState.pos }));
setPosture('sit'); myState.seat = { id: 'stool-1', chair: true }; myState.pos.set(2, 0.45, -1); world.floor = () => 0.45;   // as X's chair sit leaves it (controller.js toggleSit)
check('a chair sit renders the sitchair clip', tick() === 'sitchair', myState.clip);
sitHere();
check("sit tile on the chair stays on it and says you're already sitting (no ground sit at chair height)", getPosture() === 'sit' && myState.seat?.id === 'stool-1' && /already sitting/.test(stub.hints.at(-1) ?? ''), stub.hints.at(-1));
standUp();
world.floor = null; check('stand from a chair clears the seat', getPosture() === null && myState.seat === null);
check('...and the clip is idle again', tick() === 'idle');

console.log('\na declared seat in reach (socket mount through the seat hook)');
reset();
socket.inReach = true;
sitHere();
check('sit tile beside a declared seat sits where you stand: nothing mounted', !socket.mounted && socket.mounts === 0 && getPosture() === 'sit', `mounted=${socket.mounted} posture=${getPosture()}`);
setPosture(null); socket.mounted = true; socket.mounts = 1;   // as X's mount leaves it (local-body.js trySitOn)
sitHere();
check('mounted: sit tile gets off through the seat hook and sits, mounting nothing new', !socket.mounted && socket.dismounts === 1 && socket.mounts === 1 && getPosture() === 'sit', `mounted=${socket.mounted} dismounts=${socket.dismounts} posture=${getPosture()}`);
setPosture(null); socket.mounted = true; socket.keeps = true;
sitHere();
check("mounted on a seat that won't let you go: the sit tile leaves you on it, no ground posture", socket.mounted && getPosture() === null);
socket.keeps = false; socket.dismounts = 0;
world.seat = { id: 'stool-2', x: 5, y: 0.4, z: 5, yaw: 0 };   // a chair pan in reach: the stand tile mustn't sit on it
standUp();
check('mounted: stand tile dismounts through the seat hook', !socket.mounted && socket.dismounts === 1, `mounted=${socket.mounted} dismounts=${socket.dismounts}`);
check('...and does not re-mount the seat still in reach (the hook\'s mounted branch consumed it)', socket.mounts === 1);
check('...and does not sit on the chair pan either', myState.seat === null);
check('after the dismount getPosture() is what dismountMe set (stand), not sit/lie', getPosture() === 'stand');
standUp();
check('stand again after a dismount: no second dismount, posture untouched', socket.dismounts === 1 && getPosture() === 'stand');

console.log('\n/unstuck and /respawn ask the world first (P10)');
reset();
const { unstickMe, respawnAsked, setRespawnHooks } = ctl;
const asked: any[] = [];
const fold = { entities: { '@world': { c: {} } } };
world.inside = (x: number, _y: number, z: number) => Math.hypot(x - 3, z - 3) < 0.3;   // the feet are in something at (3, 0, 3) only
const REFUSED = { ok: false, refused: { code: 'holding', reason: 'you are holding cup' } };
// limp: a limp body (local-body.js's limp/rise hooks) gets up only once the world agrees, just before it goes (as an agent's)
let limp: { x: number; y: number; z: number } | null = { x: 3, y: 0, z: 3 }; const rose: number[] = [];
setRespawnHooks({ limp: () => limp, rise: () => { rose.push(myState.pos.x); limp = null; } });
for (const [what, go, answer, moved] of [
  ['a refused /respawn', () => respawnAsked(fold), REFUSED, false],
  ['an unanswered /respawn', () => respawnAsked(fold), null, false],
  ['a refused /unstuck', () => unstickMe(), REFUSED, false],
  ['(control) an agreed /respawn', () => respawnAsked(fold), { ok: true }, true],
  ['(control) an agreed /unstuck', () => unstickMe(), { ok: true }, true],
] as [string, () => Promise<any>, any, boolean][]) {
  myState.pos.set(3, 0, 3); asked.length = 0; rose.length = 0; limp = { x: 3, y: 0, z: 3 };
  setRespawnHooks({ ask: async (to: number[], o: any) => { asked.push([to, o]); return answer; } });
  const r = await go();
  const stayed = myState.pos.x === 3 && myState.pos.z === 3;
  check(`${what}: asked once, and the body ${moved ? 'moves only after the yes, getting up just before it goes' : 'stays where it was, still limp'}`,
    asked.length === 1 && stayed === !moved && !!r.ok === moved && JSON.stringify(rose) === (moved ? '[3]' : '[]'), JSON.stringify({ asked, r, pos: myState.pos, rose }));
}
world.inside = null;
{ myState.pos.set(6, -0.3, 6); limp = { x: 6, y: 0, z: 6 }; asked.length = 0; rose.length = 0;   // a lying root sits under the floor it stands up onto
  const r = await unstickMe();
  check('P14 limp, the lying root 0.3 m under the floor it would stand on: judged from where it would stand (free), nothing asked, still lying', r.spot?.how === 'free' && asked.length === 0 && rose.length === 0, JSON.stringify({ r, asked, rose })); }
limp = null;
world.inside = (x: number, _y: number, z: number) => Math.hypot(x - 3, z - 3) < 0.3;
{ myState.pos.set(3, 0, 3); asked.length = 0;
  setRespawnHooks({ tracked: () => [-0.5, 0, 3], ask: async (to: number[]) => { asked.push([to]); return REFUSED; } });   // the authority has me 3.5 m behind my feet
  await unstickMe(); const to = asked[0]?.[0] ?? [];
  check('P15 the authority has the body 3.5 m behind its feet (thingphysics trackedPlace): the walk asked is within one walk of there, not of the feet', asked.length === 1 && Math.hypot(to[0] + 0.5, to[1], to[2] - 3) <= 3.99, JSON.stringify(asked));
  setRespawnHooks({ tracked: () => null }); }
world.inside = null;

console.log('\nswimming in a water volume is swimming, to /unstuck too (offGround)');
{ const st = await import('../../client/lib/state.js'); const wv = await import('../../client/lib/realize/water-volumes.js'); wv.setWaterObjects(() => new Map());
  const pool = (on: boolean) => { st.applyView({ ...(st.state.st ?? {}), entities: on ? { pool: { pos: [0, 5, 0], q: [0, 0, 0, 1], scale: 1, zone: { shape: 'box', size: [40, 10, 40] }, water: {} } } : {} });
    try { wv.updateWater(); } catch {} };   // its surface mesh needs a renderer and throws here; the volumes the swim query reads are set before it
  reset(); pool(true); myState.pos.set(0, 5, 0);
  check('(setup) a 10 m deep water volume where the body is', wv.waterAt([0, 5, 0])?.id === 'pool');
  for (let i = 0; i < 3; i++) tick();
  check('P16 a body swimming in a water volume is swimming (not "in the air")', myState.locomotion?.medium === 'water' && ctl.offGround() === 'swimming', JSON.stringify({ loco: myState.locomotion, off: ctl.offGround() }));
  setRespawnHooks({ ask: async () => ({ ok: true }) }); await respawnAsked(fold);
  check('P17 …and an agreed /respawn out of it stands it at once: not swimming before the next tick', ctl.offGround() === null, ctl.offGround());
  pool(false); reset(); }

console.log('\nbodies don\'t stack: bare sit beside someone + spawn/sidestep helpers');
{
  const { pickBesidePos, sidestep, BODY_SEP_M } = await import('../../shared/spawn.js');
  const clearP = pickBesidePos([0, 0, 0], { occupied: [[3, 0, 0]] });
  check('pickBesidePos: returns exact origin when nobody is within BODY_SEP_M',
    clearP[0] === 0 && clearP[2] === 0, JSON.stringify(clearP));
  const besideP = pickBesidePos([0, 0, 0], { occupied: [[0, 0, 0]], isClear: (p: number[]) => p[0] <= 0.2 });
  check('pickBesidePos: steps >= BODY_SEP_M beside an overlapping body while respecting isClear wall guard',
    Math.hypot(besideP[0], besideP[2]) >= BODY_SEP_M - 1e-6 && besideP[0] <= 0.2, JSON.stringify(besideP));
  const okAll = (_p: any, q: any) => q;
  const straight = sidestep({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, [{ x: 2, y: 0, z: 2 }], okAll);
  const around = sidestep({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, [{ x: 2, y: 0, z: 0, r: 0.9 }], okAll);
  const nearStart = sidestep({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, [{ x: 0.5, y: 0, z: 0 }], okAll);
  check('sidestep: leaves clear paths empty, respects per-body r, and steps around someone 0.5 m ahead at start',
    straight.length === 0 && around.some((p: any) => Math.abs(p.z) >= 1.0) && nearStart.some((p: any) => Math.abs(p.z) >= 0.35),
    JSON.stringify({ straight, around, nearStart }));

  reset();
  myState.pos.set(0, 0, 0);
  setRespawnHooks({ occupied: () => [[0, 0, 0]] });
  sitHere();
  const sep = Math.hypot(myState.pos.x, myState.pos.z);
  check('sitHere: steps directly away (>= 0.60 m, <= 0.70 m) from a stacked body instead of sitting on top or jumping 1.5 m',
    getPosture() === 'sit' && sep >= 0.59 && sep <= 0.75, `sep=${sep.toFixed(2)} pos=${JSON.stringify(myState.pos.toArray())}`);
  reset();
  myState.pos.set(0, 0, 0);
  setRespawnHooks({ occupied: () => [[0.5, 0, 0]] });
  sitHere();
  check('sitHere: sitting beside a friend at 0.5 m stays put (never pushes friends apart)',
    getPosture() === 'sit' && myState.pos.x === 0 && myState.pos.z === 0, JSON.stringify(myState.pos.toArray()));
  setRespawnHooks({ occupied: () => [] });
}

// Facing on ground sit and arrival (shared/facing.js yawTowardNearest)
{
  reset();
  myState.pos.set(0, 0, 0); myState.yaw = 0; ctl.setCamYaw(0.25);
  setRespawnHooks({ occupied: () => [[3, 0, 0]] }); // someone 3 m East (+X, yaw = +pi/2)
  sitHere();
  const sitYaw = myState.yaw;
  const thirdPersonCamUnchanged = Math.abs(ctl.camYaw - 0.25) < 1e-6;
  reset();
  myState.pos.set(0, 0, 0); myState.yaw = 0;
  setRespawnHooks({ occupied: () => [] });
  sitHere();
  const aloneYaw = myState.yaw;
  // Crowd cone: facing a friend 3 m South (+Z) with a bystander 1.5 m East keeps yaw South
  reset();
  myState.pos.set(0, 0, 0); myState.yaw = 0;
  setRespawnHooks({ occupied: () => [[0, 0, 3], [1.5, 0, 0]] });
  sitHere();
  const keptConeYaw = Math.abs(myState.yaw) < 1e-6;
  // VR: bare sit performs a single-frame snap toward the nearest live person (respecting gaze cone)
  reset();
  myState.pos.set(0, 0, 0); myState.yaw = 0; ctl.setCamYaw(0.25);
  const snapped: number[] = [];
  ctl.setXrProbe(() => true, { yaw: () => 0, snapYaw: (y: number) => snapped.push(y) });
  setRespawnHooks({ occupied: () => [[3, 0, 0]] });
  sitHere();
  const vrSnapped = Math.abs(myState.yaw - Math.PI / 2) < 1e-3 && snapped.length === 1 && Math.abs(snapped[0] - Math.PI / 2) < 1e-3;
  // VR cone: headset already facing someone in ±45° does not snap
  reset();
  myState.pos.set(0, 0, 0); myState.yaw = 0; snapped.length = 0;
  setRespawnHooks({ occupied: () => [[0, 0, 3], [1.5, 0, 0]] });
  sitHere();
  const vrKeptCone = Math.abs(myState.yaw) < 1e-6 && snapped.length === 0;
  ctl.setXrProbe(() => false);
  // First-person desktop: bare sit turns both body and camera (M6)
  reset();
  myState.pos.set(0, 0, 0); myState.yaw = 0; ctl.setCamYaw(0.25);
  stub.canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -2000 }));
  const inFP = ctl.firstPerson;
  setRespawnHooks({ occupied: () => [[3, 0, 0]] });
  sitHere();
  const fpTurnedBoth = inFP && Math.abs(myState.yaw - Math.PI / 2) < 1e-3 && Math.abs(ctl.camYaw - (-Math.PI / 2)) < 1e-3;
  stub.canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 2000 }));
  check('sitHere() turns body in 3P without jumping camera, snaps view in 1P and VR, and respects ±45° cone',
    Math.abs(sitYaw - Math.PI / 2) < 1e-3 && thirdPersonCamUnchanged && Math.abs(aloneYaw) < 1e-3 && keptConeYaw && vrSnapped && vrKeptCone && fpTurnedBoth,
    JSON.stringify({ sitYaw, thirdPersonCamUnchanged, aloneYaw, keptConeYaw, vrSnapped, vrKeptCone, inFP, fpTurnedBoth, yaw: myState.yaw, camYaw: ctl.camYaw }));

  reset();
  myState.yaw = 0;
  const sp = ctl.respawnMe(fold, undefined, { occupied: [[0, 0, -2]] }); // person at (0, 0, -2)
  const expectedYaw = Math.atan2(0 - sp!.pos[0], -2 - sp!.pos[2]);
  check('respawnMe() turns toward the nearest person near spawn by default',
    Math.abs(myState.yaw - expectedYaw) < 1e-3,
    JSON.stringify({ yaw: myState.yaw, expectedYaw, pos: sp?.pos }));
  setRespawnHooks({ occupied: () => [] });
  reset();
}

S.done();

// dismount-height-test.ts — standing up keeps the height I'm let go at (review of PR #260, client/lib/player/local-body.js:151).
// dismountMe read the full `vacated.at` (or the socket's exit, in the thing's frame) and then set my height to 0; so did
// stepLeaving when a leave clip finished. A seat on an upper floor that was moved or switched off dropped its occupant
// downstairs: the walker can't climb back to a floor more than a step above where it was put.
// Headless, through the REAL client/lib/player/local-body.js: every module it imports that owns a renderer, the DOM, the network or
// the world's scene is a stand-in served from this file (a bun plugin's virtual namespace, as clickuse-test does); three
// and shared/ (sockbody's bodyOf, mayLeave) are real.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/dismount-height-test.ts
// Mutation (must go red): in dismountMe, `myState.pos.set(off.x, off.y, off.z)` back to `(off.x, 0, off.z)` (rows D1, D2);
// in stepLeaving, put back `myState.pos.y = 0;` (row D3).
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { tryUntil } from '../gate/wait.ts';
const THREE_PATH = fileURLToPath(new URL('../../client/node_modules/three/build/three.module.js', import.meta.url));
const STUBS: Record<string, string> = {
  core: `import * as THREE from ${JSON.stringify(THREE_PATH)}; export { THREE }; export const camera = new THREE.PerspectiveCamera(60, 1, 0.05, 100); globalThis.__dm.THREE = THREE;`,
  base: `export const CONFIG = { name: 'me' }; export const bus = { on() {}, emit() {} };`,
  controller: `import * as THREE from ${JSON.stringify(THREE_PATH)};
    export const myState = { pos: new THREE.Vector3(), yaw: 0, speed: 0, clip: 'idle' };
    export const camYaw = 0, camPitch = 0; export const setCamYaw = () => {}; export const updateFollowCamera = () => {};
    export const postures = []; export const setPosture = (p) => postures.push(p); export const landMe = () => {}; export const setOccupyHook = () => {}; export const setMountedHook = () => {}; export const setCarriedHook = () => {}; export const handBack = () => {}; export const releaseFlight = () => {}; export const movedBy = () => {}; export const setStumbleHook = () => {}; export const setRespawnHooks = () => {}; export const occupiedPositions = () => globalThis.__dm.occupied ?? [];
    globalThis.__dm.ctl = { myState, postures };`,
  world: `export const avatarMounts = new Map(); export const entities = new Map(); export const bags = {}; export const componentMapOf = () => null;
    export const socket = { host: 'balcony-chair', station: { action: 'sit' } };
    export const seatAt = { p: [4, 3.45, -2], yaw: 0 };
    export const mountTransform = (name, out) => { out.set(seatAt.p[0], seatAt.p[1], seatAt.p[2]); return { yaw: seatAt.yaw }; };
    export const socketWorldPos = () => null; export const setBodySeat = () => {}; export const seatSocket = () => socket; export const socketsOn = () => []; export const parentIdOf = () => null;
    globalThis.__dm.world = { avatarMounts, socket, entities };`,
  input: `export const readActions = (o = {}) => Object.assign(o, { moveX: 0, moveZ: 0, axisX: 0, axisZ: 0, jump: false, run: false, leave: false }); export const cancelPrompt = () => 'X'; export const jumpPrompt = () => 'Space'; export const deviceLabel = () => 'WASD'; export const inputMode = () => 'keyboard';`,
  'arrival-hold': `export const heightHeld = () => false; export const heldFloor = () => null; export function holdHeightUntilSolid() {} export function releaseHeightHold() {}`,
  'avatar/occupy-body': `export const driveOccupied = () => {}; export const releaseOccupied = () => {};`,
  remotes: `export const serverNow = () => Date.now();`,
  net: `export const net = {}; export const sendRequest = async () => ({ ok: true }); export const sendAnim = () => {}; export const identities = new Map();`,
  'ui/entity-names': `export const plain = (x) => x; export const called = (x) => x; export const typeable = (x) => x;`,
  'ui/use-prompt': `export const usePromptHint = () => {};`,
  'hand-actions': `export const handsHint = () => {}; export const physicsApi = { mine: () => [] };`,
  'edit/my-view': `export const outOfMyView = () => false;`,
  'ragdoll/body-sim': `export const makeRagdoll = () => null;`,
  'ragdoll/ragdoll': `export const jointPositions = () => null;`,
  'ragdoll/body-drag': `export const initBodyDrag = () => {}; export const beingDragged = () => false; export const revokeDragged = () => {};`,
  'ui/ui': `export const toast = () => {}; export const flashHint = () => {}; export const setAmbientHint = () => {}; export const html = (s, ...v) => s.reduce((a, x, i) => a + x + (v[i] ?? ''), '');`,
  consent: `export const posable = () => false; export const pushable = () => false; export const bodyTable = () => ({}); export const onConsentChange = () => {}; export const noteHeld = () => {}; export const forget = () => {}; export const landed = () => {}; export const useWorld = () => {}; export const takeNotice = () => null;`,
  'consent-sync': `export const makeConsentSync = () => ({});`,
  'reach-net': `export const clearMyReach = () => {}; export const clearMyReachesAt = () => false; export const noteReachRefused = () => {};`,
  'my-body': `export let me = null; export const getMe = () => globalThis.__dm.me ?? null; export const myBodyPrefs = () => ({});`,
  'get-up': `export const floorUnderLyingBody = () => 0; export const standingYWithoutAvatar = () => 0;`,
  colliders: `export const raySegment = (...a) => (globalThis.__dm.raySegment ? globalThis.__dm.raySegment(...a) : null);`,
};
plugin({
  name: 'dismount-stubs',
  setup(b) {
    stubResolve(b, new RegExp(`^\\.\\.?/(${Object.keys(STUBS).join('|')})\\.js$`), (a) => (a.importer.endsWith('local-body.js') ? { path: a.path.replace(/^\.\.?\//, '').slice(0, -3), namespace: 'dm-stub' } : undefined));
    b.onLoad({ filter: /.*/, namespace: 'dm-stub' }, (a) => ({ contents: STUBS[a.path], loader: 'js' }));
  },
});
const G = globalThis as any; G.__dm = {};

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => { if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); } else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`); } };

const lb: any = await import('../../client/lib/player/local-body.js');
const { ctl, world, THREE } = G.__dm;
const seatOn = (station: any) => { world.socket.station = station; world.avatarMounts.set('me', { to: 'balcony-chair:a' }); ctl.myState.pos.set(4, 3.45, -2); };

// D1: the authority's vacated.at on an upper floor (y 3.0): I stand there, at its height
seatOn({ action: 'sit' });
const ok1 = lb.dismountMe('script', [4.6, 3.0, -2.1]);
const p1 = ctl.myState.pos;
check('D1 stood up at vacated.at on the upper floor: x, y and z as the authority gave them (y 3.0, not 0)', ok1 && Math.abs(p1.x - 4.6) < 1e-9 && Math.abs(p1.y - 3.0) < 1e-9 && Math.abs(p1.z + 2.1) < 1e-9, `${ok1} [${p1.x}, ${p1.y}, ${p1.z}]`);

// D2: no `at`, a socket exit in the thing's frame: the exit's height, carried through the host's world matrix (the host
// stands on a floor 3 m up)
{ const host = new THREE.Object3D(); host.position.set(10, 3, 0); world.entities.set('balcony-chair', host);
  seatOn({ action: 'sit', exit: [0, 0, 0.8] });
  const ok2 = lb.dismountMe('menu'); const p2 = ctl.myState.pos;
  check('D2 a socket exit on the upper floor keeps its world height (3.0), not 0', ok2 && Math.abs(p2.y - 3.0) < 1e-9 && Math.abs(p2.x - 10) < 1e-9 && Math.abs(p2.z - 0.8) < 1e-9, `${ok2} [${p2.x}, ${p2.y}, ${p2.z}]`);
  world.entities.delete('balcony-chair'); }

// D3: a leave clip: carried off while it plays, then stepLeaving finishes at vacated.at's height
{ const me = { root: new THREE.Object3D(), locomotion: null, ensureClip: () => ({ getClip: () => ({ duration: 0.001 }) }), setSeatBlend() {} };
  G.__dm.me = me;
  seatOn({ action: 'sit', leave: 'stand-up' });
  const ok3 = lb.dismountMe('script', [4.6, 3.0, -2.1]);
  await tryUntil("the 1 ms leave clip runs out", () => { lb.updateMountedMe(1 / 60); return !lb.seatLeaving(); }, { ms: 2000, step: 5 });   // stepLeaving reads performance.now
  const p3 = ctl.myState.pos;
  check('D3 a leave clip finishes where the authority let me go, at its height (3.0), not 0', ok3 && !lb.seatLeaving() && Math.abs(p3.y - 3.0) < 1e-9 && Math.abs(p3.x - 4.6) < 1e-9, `${ok3} leaving=${lb.seatLeaving()} [${p3.x}, ${p3.y}, ${p3.z}]`);
  G.__dm.me = null; }

// D4 (control): a ground-floor seat let go at ground height stands at 0
seatOn({ action: 'sit' });
lb.dismountMe('script', [1, 0, 1]);
check('D4 (control) let go on the ground floor, I stand at 0', Math.abs(ctl.myState.pos.y) < 1e-9, String(ctl.myState.pos.y));

// D5: geometric ray-vs-AABB clearance (checks origin height, direction, 0.7 + radius reach, and host ignoreId):
// a near-wall slab placed between 0.7 m and 0.7 + MOVER.body.radius blocks the step -> lands at the seat;
// in an open room containing only the host chair box, ignoreId skips self-block -> steps 0.7 m forward.
{
  type Box = { id: string; min: [number, number, number]; max: [number, number, number] };
  const rayBoxes = (boxes: Box[]) => (o: any, d: any, far: number, ignoreId: string | null) => {
    let best = Infinity;
    for (const b of boxes) {
      if (b.id === ignoreId) continue;
      let t0 = 0, t1 = far, hit = true;
      for (const [i, ax] of [[0, 'x'], [1, 'y'], [2, 'z']] as const) {
        const dv = d[ax];
        if (Math.abs(dv) < 1e-9) { if (o[ax] < b.min[i] || o[ax] > b.max[i]) { hit = false; break; } continue; }
        let lo = (b.min[i] - o[ax]) / dv, hi = (b.max[i] - o[ax]) / dv;
        if (lo > hi) { const t = lo; lo = hi; hi = t; }
        if (lo > t0) t0 = lo;
        if (hi < t1) t1 = hi;
        if (t0 > t1) { hit = false; break; }
      }
      if (hit && t0 < best) best = t0;
    }
    return best < Infinity ? best : null;
  };
  const chairBox: Box = { id: 'balcony-chair', min: [3.6, 3.0, -2.4], max: [4.4, 4.3, -1.6] };
  // Wall slab 0.8 m ahead of seat z=-2 (strictly between 0.7 m and 0.7 + 0.2 m radius), spanning body height [fromY+0.1, fromY+1.5]
  const wallBox: Box = { id: 'south-wall', min: [3.0, 3.45 + 0.1, -1.2], max: [5.0, 3.45 + 1.5, -1.0] };
  G.__dm.raySegment = rayBoxes([chairBox, wallBox]);
  seatOn({ action: 'sit' });
  const blocked = lb.dismountMe('menu'); const pb = ctl.myState.pos.clone();
  G.__dm.raySegment = rayBoxes([chairBox]);
  seatOn({ action: 'sit' });
  const clear = lb.dismountMe('menu'); const pc = ctl.myState.pos.clone();
  G.__dm.raySegment = null;
  check('D5 geometric clearance: near wall within 0.7+radius lands at seat; open room ignores chair box and steps 0.7 m',
    blocked && Math.abs(pb.x - 4) < 1e-9 && Math.abs(pb.y - 3.45) < 1e-9 && Math.abs(pb.z + 2) < 1e-9
      && clear && Math.abs(pc.x - 4) < 1e-9 && Math.abs(pc.y - 3.45) < 1e-9 && Math.abs(pc.z + 1.3) < 1e-9,
    `blocked=[${pb.x},${pb.y},${pb.z}] clear=[${pc.x},${pc.y},${pc.z}]`);
}

// D6: someone standing right at the default exit spot [4, 3.45, -1.3]: dismount steps beside them instead of stacking
{
  G.__dm.occupied = [[4, 3.45, -1.3]];
  seatOn({ action: 'sit' });
  const ok6 = lb.dismountMe('menu');
  const p6 = ctl.myState.pos.clone();
  G.__dm.occupied = [];
  const sep = Math.hypot(p6.x - 4, p6.z + 1.3);
  check('D6 dismount steps beside a person standing at the default exit spot (keeps upper floor height)',
    ok6 && Math.abs(p6.y - 3.45) < 1e-9 && sep >= 0.94,
    `ok=${ok6} pos=[${p6.x.toFixed(2)},${p6.y.toFixed(2)},${p6.z.toFixed(2)}] sep=${sep.toFixed(2)}`);
}

console.log(`\n${fail ? `\x1b[31m${fail} failed\x1b[0m` : '\x1b[32mall passed\x1b[0m'} — ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);

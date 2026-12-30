// groundstep-test — walking downhill keeps the feet on the ground (shared/ground-step.js, floor snap).
//
// Drives the REAL groundStep and the REAL selectClip down a slope at 30/60/144 fps, the way controller.js does
// (airborneFor += dt while not grounded), plus a check that controller.js calls groundStep.
//
// Run: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/ground-step-test.mjs
//
// Each of these mutations of the PRODUCT must turn a named check red:
//   groundStep: SNAP_SLOPE 1 → 0          → GS1 (downhill flickers into the jump clip, the bug)
//   groundStep: drop the `s.grounded &&` guard → GS4 (a jump on a downhill stride is snapped back down)
//   groundStep: SNAP_SLOPE 1 → 99          → GS3 (ground steeper than walkable no longer falls)
//   groundStep: law.body.step → 99         → GS6 (a hitch frame snaps a ledge)
//   groundVel: the brake dropped, or `top` ignored → GS7; airVel: nothing asked read as asked to stop → GS8
//   controller.js: a dropped floor, or the stride's attempted distance in place of the ground covered → GS5
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { groundStep, SNAP_SLACK } from '../../shared/ground-step.js';
import { groundVel, airVel } from '../../shared/mover.js';
import { selectClip } from '../../client/lib/avatar/locomotion-clip.js';

let fail = 0;
const check = (id, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`); if (!ok) fail++; };

/** walk along x at `speed` for `secs` over ground(x); returns the clips seen and whether it ever left the ground */
function walk(ground, speed, fps, secs, opts) {
  const dt = 1 / fps; let x = 0, airborneFor = 0; const s = { y: ground(0), vy: 0, grounded: true }; const clips = new Set(); let left = false;
  for (let i = 0; i < secs * fps; i++) {
    x += speed * dt;
    groundStep(s, ground(x), dt, speed * dt, opts);
    if (!s.grounded) left = true;
    airborneFor = s.grounded ? 0 : airborneFor + dt;
    clips.add(selectClip({ mantle: null, jumped: false, airborneFor, wantMove: true, speed, scale: 1, posture: null, seat: null }).clip);
  }
  return { clips: [...clips], left, y: s.y, ground: ground(x) };
}

// GS1: downhill at walkable slopes (≤ 45°), walking and running, at every frame rate: never the jump clip
for (const slope of [0.2, 0.5, 0.9]) for (const speed of [1.4, 4, 7]) for (const fps of [30, 60, 144]) {
  const r = walk((x) => -slope * x, speed, fps, 2);
  check('GS1', !r.clips.includes('jump') && !r.left, `slope ${slope} speed ${speed} @${fps}fps: clips ${r.clips.join(',')}${r.left ? ' (left the ground)' : ''}`);
}
// GS2: a ledge is still a fall: walking off a 1.5 m drop leaves the ground and plays the jump clip, then lands
{ const r = walk((x) => (x < 1 ? 0 : -1.5), 1.4, 60, 3);
  check('GS2', r.left && r.clips.includes('jump') && Math.abs(r.y - r.ground) < 1e-9, `ledge: left ${r.left}, clips ${r.clips.join(',')}, landed at ${r.y.toFixed(3)}`); }
// GS3: ground falling away steeper than walkable (slope 2 and 3) is a fall too, at every frame rate where a frame's
// drop passes the 2 cm slack (below it a body stayed grounded before the snap as well: slope 2 at 144 fps walking)
for (const slope of [2, 3]) for (const fps of [30, 60, 144]) { if (slope * 1.4 / fps <= SNAP_SLACK) continue; const r = walk((x) => -slope * x, 1.4, fps, 1);
  check('GS3', r.left, `slope ${slope} @${fps}fps: left the ground ${r.left}`); }
// GS4: only a body that was on the ground snaps: a jump (or any fall) over ground just below keeps its own course
{ const s = { y: 0, vy: 5.6, grounded: false }; groundStep(s, -0.03, 1 / 60, 0.1);
  check('GS4', !s.grounded && s.y > 0, `jumping over a 3 cm dip: grounded ${s.grounded}, y ${s.y.toFixed(4)}`);
  const f = { y: 0, vy: -1, grounded: false }; groundStep(f, -0.05, 1 / 60, 0.1);
  check('GS4', !f.grounded && f.y > -0.05, `falling toward ground 5 cm down: grounded ${f.grounded}, y ${f.y.toFixed(4)}`); }
// GS5: the controller calls it with the ground actually covered this frame and the swimmer's floor (plus any arrival hold floor)
{ const here = dirname(fileURLToPath(import.meta.url)); const src = readFileSync(join(here, '../../client/lib/player/controller.js'), 'utf8');
  const call = "groundStep({ y: myState.pos.y, vy: vel[1], grounded }, effSupport, dt, walked, { floor: effFloor })";
  const floorDef = "swimming ? ground : support";
  const covered = "const walked = Math.hypot(myState.pos.x - x0, myState.pos.z - z0);";
  check('GS5', src.includes(call) && src.includes(floorDef) && src.includes(covered) && src.indexOf(covered) < src.indexOf(call) && /import \{ groundStep \} from '\.\.\/\.\.\/\.\.\/shared\/ground-step\.js'/.test(src), 'controller.js passes the ground covered (after bounds and pushes) and the floor'); }
// GS6: a hitch frame (dt 0.1, running 7 m/s: 0.7 m walked) off a 0.6 m ledge still falls; standing still never snaps
{ const s = { y: 0, vy: 0, grounded: true }; groundStep(s, -0.6, 0.1, 0.7);
  check('GS6', !s.grounded && s.y > -0.6, `hitch off a 0.6 m ledge: grounded ${s.grounded}, y ${s.y.toFixed(3)}`);
  const t = { y: 0, vy: 0, grounded: true }; groundStep(t, -0.05, 1 / 60, 0);
  check('GS6', !t.grounded, `not walking, floor 5 cm lower: falls (grounded ${t.grounded})`); }

// GS7: the ground law (shared/mover.js groundVel): a landing at 10 m/s with nothing asked runs out 2.1 m, never gaining, then
// rests; up to a run the legs own the speed, to the bit
for (const fps of [30, 60, 144]) { let v = [6, -8], gone = 0, rose = false;
  for (let i = 0; i < fps; i++) { const n = groundVel(v, [0, 0], { top: 4, dt: 1 / fps }); rose ||= Math.hypot(...n) > Math.hypot(...v); v = n; gone += Math.hypot(...v) / fps; }
  check('GS7', !rose && Math.abs(gone - 2.1) < 0.2 && v[0] === 0 && v[1] === 0, `@${fps}fps: slid ${gone.toFixed(2)} m, gained ${rose}, ended at ${v}`); }
{ const legs = [0.1 + 0.2, -3.9]; const v = groundVel([-2, 3], legs, { top: 4, dt: 1 / 60 });
  check('GS7', v[0] === legs[0] && v[1] === legs[1], `a turn at a run is the legs' own velocity at once: ${v}`); }
// GS8: the air law (airVel): with nothing asked a fall keeps its speed; keys turn it by 8 m/s each second, never past the faster
{ let v = [6, 0]; for (let i = 0; i < 60; i++) v = airVel(v, [0, 0], { dt: 1 / 60 }); const kept = v[0] === 6 && v[1] === 0;
  let w = [4, 0], top = 0; for (let i = 0; i < 30; i++) { w = airVel(w, [0, 4], { dt: 1 / 60 }); top = Math.max(top, Math.hypot(...w)); }
  check('GS8', kept && w[0] > 0.5 && w[0] < 3 && w[1] > 1 && top <= 4 + 1e-9, `nothing asked: ${v}; asked to turn at 4 m/s for half a second: ${w.map((n) => n.toFixed(2))}, at most ${top.toFixed(2)}`); }

console.log(fail ? `${fail} FAILED` : 'all passed');
process.exit(fail ? 1 : 0);

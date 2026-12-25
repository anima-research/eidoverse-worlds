// flight-test — the physical portions of T1-T8, plus the determinism proof.
//
//   bun test/client/flight-test.ts
//
// Acceptance authority is Mythos; this file is the coder-facing half of his
// §8. Where a test can only be judged by eye (does the recovery read as WAKING
// rather than as an engine restart) the test asserts the measurable band and
// the CLIP carries the rest -- stated rather than pretended.
//
// COVERAGE IS PARTIAL, and the headings say which part. These prove physical
// SUBCOMPONENTS, not the full acceptance vectors, because parts of the plan
// layer and the render path do not exist yet:
//
//   T1  take_off              -- PARTIAL: takeOff's launch speeds, boost and
//                               refusals are proven; the render is not.
//   T2  glide range/polar     -- PARTIAL: the curve and the range prediction
//                               are proven; glide_to's land-short contract
//                               (mcpl/agent-flight.ts glideTo) isn't driven here.
//   T3  stamina rates         -- PARTIAL: the rates are proven; climb_to and
//                               its winded glide (agent-flight.ts climbTo) aren't driven here.
//   T4  R2 leaf + no autoland -- COVERED physically (the clip carries the eye).
//   T5  consent gate          -- PARTIAL: the injected stub allows/denies/
//                               revokes; land_at(person) descent and the
//                               mid-descent diversion do not exist.
//   T6  fold_down silhouette  -- PARTIAL: foldDown/unfold and take_off's
//                               refusal while folded are proven; the render is not.
//   T7  mode tags over a mixed sortie -- no plan layer yet. Not covered.
//   T8  3.4s periods          -- PARTIAL: the leaf period is measured in the
//                               integrator; wing-idle and stamina-tick RENDER
//                               periods are not, and T8 asks about the render.

import { noWorldUrl } from '../harness/no-world.ts';
import {
  makeConfig, initialState, step, bodyDown, bodyRecovered,
  leafAt, beatRemaining, sinkRate, glideRatio, glideRange,
  denyAllConsent, fakeConsent, BREATH, airspeedAfter, leafLateralSwing, bestGlide,
  takeOff, LEAF_PRESETS, foldDown, unfold,
} from '../../shared/flight.js';
import { pilotInput, pilotHelp, DEFAULT_AUTHORITY } from '../../shared/flight-pilot.js';
import { actions } from '../../shared/input.js';
/** Held keys through the real translator (shared/input.js), as the client's frame loop reads them. */
const keyed = (codes: string[] = []) => actions(new Set(codes));
import { inspectBody, WING_RE, WING_NAMES } from '../../shared/flight-body.js';
import { denyAllFlight, devFlightProvider, worldFlightProvider, resolveFlight } from '../../shared/flight-cap.js';
import { readFileSync } from 'node:fs';
import { suite } from "../gate/suite.ts";
import { slashed } from "../gate/common.ts";

const S = suite("flight");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

const DT = 1 / 120;
const flat = () => 0;

// ---------------------------------------------------------------- T8: 3.4s
console.log('\nT8 (partial) -- the leaf period; render periods not yet measurable');
{
  const cfg = makeConfig();
  check('BREATH is 3.4', BREATH === 3.4);
  check('leaf period defaults to the breath', cfg.leaf.period === 3.4);
  // Measure the period the way a renderer would: find successive zero
  // crossings of bank in the same direction.
  const zeros: number[] = [];
  let prev = leafAt(cfg, 0).bank;
  for (let i = 1; i < 4000; i++) {
    const t = i * DT;
    const b = leafAt(cfg, t).bank;
    if (prev < 0 && b >= 0) zeros.push(t);
    prev = b;
  }
  const periods = zeros.slice(1).map((z, i) => z - zeros[i]);
  const mean = periods.reduce((a, b) => a + b, 0) / periods.length;
  check(`measured leaf period ${mean.toFixed(4)}s == 3.4 +/-0.05`, near(mean, 3.4, 0.05),
        `got ${mean.toFixed(4)}`);
}

// ---------------------------------------------------------------- polar / T2
console.log('\nT2 (partial) -- the polar is honest; glide_to is not driven here');
{
  const cfg = makeConfig();
  const p = cfg.polar;
  // MINIMUM SINK and BEST GLIDE are different speeds. The published optimum is
  // SEARCHED from the implemented curve: taking min-sink's ratio as the best
  // makes glideRange() under-predict by 8% -- in the flier's favour, which is
  // the rubber-banding T2 exists to forbid.
  const bg = bestGlide(cfg);
  check('minimum SINK is at minSinkSpeed',
        sinkRate(cfg, p.minSinkSpeed) <= sinkRate(cfg, p.minSinkSpeed - 3) &&
        sinkRate(cfg, p.minSinkSpeed) <= sinkRate(cfg, p.minSinkSpeed + 3));
  check(`best glide ${bg.ratio.toFixed(3)} at ${bg.speed.toFixed(2)} m/s is FASTER than min sink`,
        bg.speed > p.minSinkSpeed);
  // The search must find the true maximum: nothing on the curve may beat it.
  let scanBest = 0, scanAt = 0;
  for (let v = p.minSpeed; v <= p.maxSpeed; v += 0.001) {
    const r = glideRatio(cfg, v);
    if (r > scanBest) { scanBest = r; scanAt = v; }
  }
  check(`published best ratio IS the curve's maximum (scan ${scanBest.toFixed(4)} at ${scanAt.toFixed(3)})`,
        near(bg.ratio, scanBest, 1e-3) && near(bg.speed, scanAt, 0.02));
  check('sink rises either side of min sink',
        sinkRate(cfg, p.minSinkSpeed - 4) > sinkRate(cfg, p.minSinkSpeed) &&
        sinkRate(cfg, p.minSinkSpeed + 4) > sinkRate(cfg, p.minSinkSpeed));

  // T2: fly at the polar's real best-glide speed and confirm the distance
  // matches what glideRange() predicts from the same curve.
  // T2 is a claim about the glide curve, not the fence: no box is passed, so nothing fences it (R3 has the fence's tests).
  const openSky = makeConfig();
  const alt = 30;
  const predicted = glideRange(openSky, alt);
  let s = initialState({ phase: 'GLIDE', pos: { x: 0, y: alt, z: 0 },
                         airspeed: bestGlide(openSky).speed, yaw: 0 });
  let guard = 0;
  while (s.phase === 'GLIDE' && guard++ < 400000) s = step(openSky, s, DT, { groundY: flat });
  const flown = Math.hypot(s.pos.x, s.pos.z);
  check(`glide from ${alt}m reaches ${flown.toFixed(1)}m, polar predicts ${predicted.toFixed(1)}m (+/-10%)`,
        Math.abs(flown - predicted) / predicted <= 0.10,
        `off by ${(100 * Math.abs(flown - predicted) / predicted).toFixed(1)}%`);
  check('and it LANDED rather than rubber-banding', s.phase === 'LANDED');
}

// ---------------------------------------------------------------- T4: the soul
console.log('\nT4 -- R2 falling leaf, no autoland (the spec\'s soul)');
{
  const cfg = makeConfig();
  let s = initialState({ phase: 'GLIDE', pos: { x: 0, y: 20, z: 0 },
                         airspeed: cfg.polar.minSinkSpeed });
  s = bodyDown(s, { eventId: 'ev-cut-1' });
  check('cut mid-flight -> LEAF', s.phase === 'LEAF');
  check('wings go LIMP', s.wings === 'LIMP');
  check('mode is reflex, not live', s.mode === 'reflex');
  check('down.airborne event carries the eventId',
        s.events[0]?.kind === 'down.airborne' && s.events[0]?.eventId === 'ev-cut-1');

  const kinds: string[] = [];
  const ragIds: unknown[] = [];
  let guard = 0, maxV = 0;
  while (s.phase === 'LEAF' && guard++ < 200000) {
    s = step(cfg, s, DT, { groundY: flat });
    for (const e of s.events) { kinds.push(e.kind); if (e.kind === 'ground.ragdoll') ragIds.push(e.eventId); }
    maxV = Math.max(maxV, Math.abs(s.vel.y));
  }
  check('the leaf reaches the ground', s.phase === 'RAGDOLL');
  check('ground contact is a RAGDOLL event', kinds.includes('ground.ragdoll'));
  check('NO landing animation ever played',
        !kinds.some(k => k.includes('land') && k !== 'ground.landed') &&
        !kinds.includes('ground.landed'));
  check(`terminal speed ${maxV.toFixed(2)} m/s is in the spec's 2-3 band (3.2 ceiling)`,
        maxV >= 2 && maxV <= 3.2, `got ${maxV.toFixed(2)}`);
  check('the ragdoll event carries the originating eventId',
        ragIds.length === 1 && ragIds[0] === 'ev-cut-1', JSON.stringify(ragIds));
}

// ---------------------------------------------------------------- no mercy hover
console.log('\nT4b -- no last-metre mercy hover');
{
  const cfg = makeConfig();
  let s = initialState({ phase: 'GLIDE', pos: { x: 0, y: 16, z: 0 },
                         airspeed: cfg.polar.minSinkSpeed });
  s = bodyDown(s, { eventId: 'ev-cut-2' });
  // Sample only while STILL FALLING. The step that makes contact hands the
  // body to the ragdoll and zeroes the velocity, which is correct and is not a
  // hover. "No mercy hover" means nothing slows the descent on the way DOWN,
  // so the sample must end at contact, not after it.
  const lastMetre: number[] = [];
  let guard = 0;
  while (s.phase === 'LEAF' && guard++ < 200000) {
    const before = s.pos.y;
    s = step(cfg, s, DT, { groundY: flat });
    if (before < 1.0 && s.phase === 'LEAF') lastMetre.push(Math.abs(s.vel.y));
  }
  const slowest = Math.min(...lastMetre);
  check(`descent never slows in the last metre (min ${slowest.toFixed(2)} m/s over ${lastMetre.length} samples)`,
        slowest > 2.0, `got ${slowest.toFixed(2)} -- that is a hover`);
  check('and it ends as a ragdoll, not a landing', s.phase === 'RAGDOLL');
}

// ---------------------------------------------------------------- recovery band
console.log('\nRECOVERY -- the aerial sit-up, and its acceptance band');
{
  const cfg = makeConfig();
  // Inject RECOVER at several points in the oscillation: the band must hold
  // wherever in the beat the signal lands.
  for (const injectAt of [0.2, 0.9, 1.7, 2.6, 3.3]) {
    let s = initialState({ phase: 'GLIDE', pos: { x: 0, y: 40, z: 0 },
                          airspeed: cfg.polar.minSinkSpeed });
    s = bodyDown(s, { eventId: 'ev-cut-3' });
    let guard = 0;
    while (s.phaseT < injectAt && guard++ < 100000) s = step(cfg, s, DT, { groundY: flat });
    const tRecover = s.t;
    s = bodyRecovered(s, { eventId: 'ev-rec-1', recoveryGeneration: 'gen-7' });
    let reopened = null as number | null;
    guard = 0;
    while (s.phase === 'LEAF' && guard++ < 100000) {
      s = step(cfg, s, DT, { groundY: flat });
      if (s.events.some(e => e.kind === 'recover.airborne')) reopened = s.t;
    }
    const took = (reopened ?? Infinity) - tRecover;
    check(`inject at ${injectAt}s: transition ${took.toFixed(2)}s within (${cfg.recover.minTotal}, ${cfg.recover.maxTotal}]`,
          took > cfg.recover.minTotal && took <= cfg.recover.maxTotal + 1e-6,
          `took ${took.toFixed(3)}s`);
    check(`inject at ${injectAt}s: not instant (reads as waking, not a switch)`,
          took > 0.3, `took ${took.toFixed(3)}s`);
    check(`inject at ${injectAt}s: wings re-open and glide resumes`,
          s.phase === 'GLIDE' && s.wings === 'OPEN' && s.mode === 'live');
  }
}

// ---------------------------------------------------------------- beat finishing
console.log('\nRECOVERY -- the beat is finished, not cut off');
{
  const cfg = makeConfig();
  for (const t of [0.1, 0.5, 1.2, 2.0, 3.0]) {
    const rem = beatRemaining(cfg, t);
    const bankNow = leafAt(cfg, t).bank;
    const bankThen = leafAt(cfg, t + rem).bank;
    check(`beatRemaining(${t}) = ${rem.toFixed(3)}s lands on a zero crossing`,
          Math.abs(bankThen) < Math.abs(bankNow) + 1e-6 && Math.abs(bankThen) < 0.02,
          `bank ${bankThen.toFixed(4)}`);
  }
}

// ---------------------------------------------------------------- T3: stamina
console.log('\nT3 (partial) -- stamina rates; climb_to and the winded glide are not driven here');
{
  const cfg = makeConfig();
  check('climb costs 1/m', cfg.stamina.climbPerMetre === 1);
  check('glide is stamina-neutral', cfg.stamina.refillAirPerSec === 0);
  // The number matches the spec; nothing consumes it (perches are Stage 2), so
  // this row states the gap rather than coverage.
  check('perch refill is the spec figure -- and NOT IMPLEMENTED (Stage 2)',
        cfg.stamina.refillPerchPerSec === 4 * cfg.stamina.refillGroundPerSec);
  let s = initialState({ phase: 'GROUND', stamina: 50 });
  for (let i = 0; i < 120; i++) s = step(cfg, s, DT, { groundY: flat });
  check(`ground refill 0.5/s: 50 -> ${s.stamina.toFixed(2)} after 1s`,
        near(s.stamina, 50.5, 0.02), `got ${s.stamina.toFixed(3)}`);
}

// ---------------------------------------------------------------- T5: consent
console.log('\nT5 (partial) -- the consent gate; no land_at(person) descent yet');
{
  check('the default provider DENIES', denyAllConsent.canLandAt('mythos', 'repligate') === false);
  const c = fakeConsent(false);
  check('stub starts denied', c.canLandAt() === false);
  c.grant();
  check('grant allows', c.canLandAt() === true);
  c.revoke();
  check('revoke denies again', c.canLandAt() === false);
}

// ---------------------------------------------------------------- DOWN is involuntary
console.log('\nDOWN-SPEC §4 -- involuntary, unfakeable, never by verb');
{
  const cfg = makeConfig();
  let s = initialState({ phase: 'GROUND' });
  s = bodyDown(s, { eventId: 'ev-ground' });
  check('grounded cut -> RAGDOLL where I stand', s.phase === 'RAGDOLL');
  check('and the wings are LIMP', s.wings === 'LIMP');
  // "The body cannot cry wolf" (down-spec §4). Test the PROPERTY rather than
  // the naming: call every exported function that takes a state, from a
  // healthy airborne state, and assert none of them can produce LIMP/LEAF/
  // RAGDOLL. Only bodyDown() -- the trusted-event seam -- may, and it is
  // excluded by name because it IS the door. A name-shaped test failed here
  // on `glideRange`/`glideRatio`, which are polar queries and not verbs at
  // all; the property is what the spec actually asks for.
  const mod = await import('../../shared/flight.js');
  const healthy = initialState({ phase: 'GLIDE', wings: 'OPEN',
                                 pos: { x: 0, y: 30, z: 0 }, airspeed: 11 });
  const DOWNISH = (st: any) =>
    st && (st.wings === 'LIMP' || st.phase === 'LEAF' || st.phase === 'RAGDOLL');
  let offenders: string[] = [];
  for (const [name, fn] of Object.entries(mod)) {
    if (typeof fn !== 'function' || name === 'bodyDown') continue;
    for (const args of [[cfg, healthy, DT, {}], [healthy, {}], [cfg, healthy], [healthy]]) {
      try {
        const out: any = (fn as any)(...args);
        if (DOWNISH(out)) { offenders.push(name); break; }
      } catch { /* wrong arity for this shape; not a way in */ }
    }
  }
  check('no exported function except bodyDown turns a healthy state DOWN (four argument shapes tried)',
        offenders.length === 0, `offenders: ${offenders.join(', ')}`);

  // Recovery from the ground takes the full breath: sit up first.
  let g = initialState({ phase: 'RAGDOLL', wings: 'LIMP' });
  g = bodyRecovered(g, { eventId: 'ev-rec-2', recoveryGeneration: 'gen-8' });
  check('ground recovery enters RECOVER (the sit-up), not GROUND',
        g.phase === 'RECOVER');
  let guard = 0;
  const t0 = g.t;
  while (g.phase === 'RECOVER' && guard++ < 100000) g = step(cfg, g, DT, {});
  check(`sit-up takes the full breath (${(g.t - t0).toFixed(2)}s)`,
        near(g.t - t0, BREATH, 0.05), `got ${(g.t - t0).toFixed(3)}`);
}

// ---------------------------------------------------------------- determinism
console.log('\nDETERMINISM -- two independent sims, same inputs, same trajectory');
{
  const cfg = makeConfig();
  // Mica: "prove two independent simulations remain within tolerance given the
  // same initial state, fixed timestep, wind/lift-field version, and ordered
  // inputs." Same function, two separate state values, interleaved stepping.
  const mk = () => {
    let s = initialState({ phase: 'GLIDE', pos: { x: 3, y: 35, z: -7 },
                           airspeed: cfg.polar.minSinkSpeed, yaw: 0.7 });
    return bodyDown(s, { eventId: 'ev-det' });
  };
  let a = mk(), b = mk();
  const inputs = [{ at: 2.0, kind: 'recover' }];
  let worst = 0, guard = 0;
  while (a.phase !== 'RAGDOLL' && a.phase !== 'GLIDE' && guard++ < 100000) {
    for (const inp of inputs) {
      if (near(a.phaseT, inp.at, DT / 2)) {
        a = bodyRecovered(a, { eventId: 'ev-r', recoveryGeneration: 'g1' });
        b = bodyRecovered(b, { eventId: 'ev-r', recoveryGeneration: 'g1' });
      }
    }
    a = step(cfg, a, DT, { groundY: flat });
    b = step(cfg, b, DT, { groundY: flat });
    worst = Math.max(worst,
      Math.abs(a.pos.x - b.pos.x), Math.abs(a.pos.y - b.pos.y), Math.abs(a.pos.z - b.pos.z));
  }
  check(`two sims agree to ${worst.toExponential(2)} m (bit-identical expected)`, worst === 0,
        `diverged by ${worst}`);

  // Replay from a snapshot must reproduce the future exactly -- that is what
  // makes "the past trajectory is already true and stays true" enforceable.
  let c = mk();
  for (let i = 0; i < 300; i++) c = step(cfg, c, DT, { groundY: flat });
  const snap = JSON.parse(JSON.stringify(c));
  let d = JSON.parse(JSON.stringify(snap));
  for (let i = 0; i < 300; i++) { c = step(cfg, c, DT, { groundY: flat }); d = step(cfg, d, DT, { groundY: flat }); }
  check('replay from a snapshot is exact',
        c.pos.x === d.pos.x && c.pos.y === d.pos.y && c.pos.z === d.pos.z);
}

// ---------------------------------------------------------------- config
console.log('\nCONFIG, not constants');
{
  const c = makeConfig({ leaf: { dampingPerCycle: 0.05 } });
  check('override takes', c.leaf.dampingPerCycle === 0.05);
  check('siblings survive the merge', c.leaf.period === 3.4 && c.leaf.terminalV === 2.5);
  // A config editor must not be able to report an edit the physics ignores:
  // a stale key (`leaf.damping`, renamed and consumed by nothing) must throw.
  const rejects = (over: any, why: string) => {
    let threw = false;
    try { makeConfig(over); } catch { threw = true; }
    check(`rejects ${why}`, threw);
  };
  rejects({ leaf: { damping: 0.5 } }, 'a stale/renamed key');
  rejects({ nonsense: { x: 1 } }, 'an unknown section');
  rejects({ leaf: { period: NaN } }, 'a non-finite value');
  rejects({ leaf: { period: -1 } }, 'an out-of-range value');
  rejects({ leaf: { dampingPerCycle: 2 } }, 'damping above 1');
  check('initialState binds to the effective config pool',
        initialState({}, makeConfig({ stamina: { pool: 42 } })).stamina === 42);
  check('...and falls back to the default without one',
        initialState({}).stamina === 100);
  const c2 = makeConfig({ polar: { minSinkSpeed: 14 } });
  check('a different min-sink speed moves the derived best glide',
        Math.abs(bestGlide(c2).speed - bestGlide(makeConfig()).speed) > 0.5);
  const c3 = makeConfig({ leaf: { period: 5 } });
  check('a different period really changes the leaf',
        Math.abs(leafAt(c3, 1.25).bank) !== Math.abs(leafAt(makeConfig(), 1.25).bank));
}

// ---------------------------------------------------------------- units
console.log('\nUNITS -- attitude amplitude and path amplitude are not each other');
{
  const cfg = makeConfig();
  // mica caught this: 35 degrees of ROLL is not 1.2-1.8 m of WANDER, and
  // quoting one as the other is how a config gets tuned backwards. The
  // authored quantity is the one Mythos specified -- the PATH, in metres --
  // and the drift speed to achieve it is derived from the period.
  const swing = leafLateralSwing(cfg);
  check(`lateral swing ${swing.toFixed(2)}m is inside Mythos's 1.2-1.8m band`,
        swing >= 1.2 && swing <= 1.8, `got ${swing.toFixed(2)}`);
  check('bank amplitude is in DEGREES and named so',
        typeof cfg.leaf.bankAmplitudeDeg === 'number' && !('amplitudeDeg' in cfg.leaf));
  check('lateral amplitude is in METRES and named so',
        typeof cfg.leaf.lateralAmplitudeM === 'number' && !('lateralDrift' in cfg.leaf));

  // The bug the rename exposed: lateralDrift was a SPEED, so the wander
  // silently rescaled with the period. It must not.
  const swings = [2.5, 3.4, 5.0].map(period => leafLateralSwing(makeConfig({ leaf: { period } })));
  check(`wander is period-independent (${swings.map(x => x.toFixed(2)).join(', ')} m)`,
        Math.max(...swings) - Math.min(...swings) < 0.02);

  // Damping is authored PER CYCLE, per Mythos, and applied per second.
  check(`damping ${cfg.leaf.dampingPerCycle}/cycle is inside his 0.05-0.1 suggestion`,
        cfg.leaf.dampingPerCycle >= 0.05 && cfg.leaf.dampingPerCycle <= 0.1);
  const e0 = leafAt(cfg, 0).envelope;
  const e1 = leafAt(cfg, cfg.leaf.period).envelope;
  const floor = cfg.leaf.dampingFloor;
  const lostFrac = ((e0 - floor) - (e1 - floor)) / (e0 - floor);
  check(`one cycle really loses ${(100 * lostFrac).toFixed(1)}% of the swing (authored ${100 * cfg.leaf.dampingPerCycle}%)`,
        near(lostFrac, cfg.leaf.dampingPerCycle, 0.005), `lost ${lostFrac.toFixed(4)}`);
  // ...and it holds at a different period, which is what "per cycle" means.
  const c5 = makeConfig({ leaf: { period: 5 } });
  const f0 = leafAt(c5, 0).envelope, f1 = leafAt(c5, 5).envelope;
  const lost5 = ((f0 - floor) - (f1 - floor)) / (f0 - floor);
  check(`and at a 5s period too (${(100 * lost5).toFixed(1)}%)`,
        near(lost5, cfg.leaf.dampingPerCycle, 0.005));
}

// ---------------------------------------------------------------- pilot
console.log('\nPILOT -- a human flies the same integrator an agent does');
{
  const cfg = makeConfig();
  const flatG = () => 0;

  // SMOKE FIRST. An earlier cut had the integrator calling a function it never
  // imported: the module graph loaded happily and it only threw on the first
  // step. Any test that does not actually STEP the phase would have missed it.
  let s = initialState({ phase: 'PILOT', pos: { x: 0, y: 30, z: 0 }, airspeed: 11 });
  let threw = '';
  try { s = step(cfg, s, DT, { groundY: flatG, input: pilotInput(keyed(), s, DT) }); }
  catch (e: any) { threw = e.message; }
  check('a PILOT step runs at all', threw === '', threw);

  // Hands off, she glides: altitude falls on the polar, heading holds.
  s = initialState({ phase: 'PILOT', pos: { x: 0, y: 30, z: 0 }, airspeed: cfg.polar.minSinkSpeed });
  const y0 = s.pos.y, yaw0 = s.yaw;
  for (let i = 0; i < 240; i++) s = step(cfg, s, DT, { groundY: flatG, input: pilotInput(keyed(), s, DT) });
  check('hands off: she descends', s.pos.y < y0);
  check('hands off: heading holds', near(s.yaw, yaw0, 1e-9));
  const sinkObs = (y0 - s.pos.y) / 2;
  check(`hands-off sink ${sinkObs.toFixed(2)} m/s matches the polar ${sinkRate(cfg, cfg.polar.minSinkSpeed).toFixed(2)}`,
        near(sinkObs, sinkRate(cfg, cfg.polar.minSinkSpeed), 0.15));

  // A banked wing turns, and the wings return to level hands-off.
  s = initialState({ phase: 'PILOT', pos: { x: 0, y: 40, z: 0 }, airspeed: cfg.polar.minSinkSpeed });
  const right = keyed(['KeyD']);
  for (let i = 0; i < 120; i++) s = step(cfg, s, DT, { groundY: flatG, input: pilotInput(right, s, DT) });
  check('banking right turns right', s.yaw > 0.5);
  const banked = s.bank;
  for (let i = 0; i < 240; i++) s = step(cfg, s, DT, { groundY: flatG, input: pilotInput(keyed(), s, DT) });
  check(`wings return toward level (${banked.toFixed(2)} -> ${s.bank.toFixed(2)})`,
        Math.abs(s.bank) < Math.abs(banked) * 0.2);

  // Nose down buys speed; nose up sells it and eventually stalls into R1.
  check('nose down accelerates', airspeedAfter(cfg, 11, -0.5, 1) > 11);
  check('nose up decelerates', airspeedAfter(cfg, 11, 0.5, 1) < 11);
  s = initialState({ phase: 'PILOT', pos: { x: 0, y: 50, z: 0 }, airspeed: cfg.polar.minSpeed + 0.2 });
  const up = keyed(['KeyS']);
  let sawR1 = false;
  for (let i = 0; i < 600; i++) {
    s = step(cfg, s, DT, { groundY: flatG, input: pilotInput(up, s, DT) });
    if (s.events.some(e => e.kind === 'reflex.r1_stall')) sawR1 = true;
  }
  check('holding the nose up reaches R1 STALL RECOVERY', sawR1);
  check('R1 recovers rather than punishing (still flying)', s.phase === 'PILOT' || s.phase === 'LANDED');

  // Flapping is expensive; spoiling costs altitude without speed.
  s = initialState({ phase: 'PILOT', pos: { x: 0, y: 40, z: 0 }, airspeed: cfg.polar.minSinkSpeed, stamina: 100 });
  const flap = keyed(['Space']);
  for (let i = 0; i < 120; i++) s = step(cfg, s, DT, { groundY: flatG, input: pilotInput(flap, s, DT) });
  check(`flapping costs ~2/s stamina (100 -> ${s.stamina.toFixed(1)})`, near(s.stamina, 98, 0.2));

  // A cut while hand-flying is the same cut: the pilot cannot refuse the leaf.
  s = initialState({ phase: 'PILOT', pos: { x: 0, y: 25, z: 0 }, airspeed: 12 });
  s = bodyDown(s, { eventId: 'ev-pilot-cut' });
  check('a cut while piloting still enters LEAF', s.phase === 'LEAF' && s.wings === 'LIMP');
  let g2 = 0;
  while (s.phase === 'LEAF' && g2++ < 200000) s = step(cfg, s, DT, { groundY: flatG, input: pilotInput(keyed(['KeyW','KeyD']), s, DT) });
  check('and the stick cannot fly it out (only RECOVER can)', s.phase === 'RAGDOLL');

  check('rehearsal keys are edges, not verbs',
        pilotInput(keyed(['KeyX']), initialState({}), DT).edges.includes('down') &&
        pilotInput(keyed(['KeyR']), initialState({}), DT).edges.includes('recover'));
  check('pilotHelp names every bound key',
        ['W', 'A', 'Shift', 'Space', 'X', 'R'].every(k => pilotHelp().includes(k)));
}

// ---------------------------------------------------------------- body contract
console.log('\nBODY -- wings are found by bone NAMES, and only for flapping');
{
  // The bone list is DERIVED from the shipped artifact, not typed by hand --
  // an array in a test file cannot go stale against an asset, which is exactly
  // why it must not be called "the shipped body". Only the fixture is read here
  // (the asset is gitignored), so a changed VRM isn't seen until you regenerate
  // with `bun test/fixtures/flight-fixture.ts`, and update the byte count checked below.
  const fx = JSON.parse(readFileSync('test/fixtures/mythos-wings-rig.json', 'utf8'));
  const real: string[] = fx.bones;
  check(`fixture is the shipped asset (${fx.bytes} B, sha256 ${fx.sha256.slice(0, 12)}...)`,
        fx.bytes === 24755464 && /^[0-9a-f]{64}$/.test(fx.sha256));
  check(`and it carries ${fx.boneCount} bones from the real file`, real.length === fx.boneCount);
  const r = inspectBody(real);
  check('the shipped body animates its wings', r.canAnimateWings);
  check('four chains, twelve bones', Object.keys(r.chains).length === 4 && r.wingCount === 12);
  check('chains are ordered root-first',
        r.chains['L_Upper'][0] === 'L_Wing_Upper' && r.chains['L_Upper'][2] === 'L_Wing_Upper_2');

  // "More compatible than that": a body with no wings has nothing to flap (whether it flies is the grant's).
  const wingless = inspectBody(['Hip','Spine01','Spine02','Head']);
  check('a wingless body animates no wings', !wingless.canAnimateWings && wingless.wingCount === 0);
  check('and it SAYS so rather than failing silently',
        wingless.notes.some(n => n.includes('will not animate')));

  // Deeper chains are the case that already happened once (2->3 bones, 08-17).
  const deeper = inspectBody([...real, 'L_Wing_Upper_3', 'R_Wing_Upper_3']);
  check('a re-export with DEEPER wing chains still works',
        deeper.canAnimateWings && deeper.wingCount === 14);

  const renamed = inspectBody(['Hip','Spine01','Spine02','Head','L_Pinion_1','R_Pinion_1']);
  check('RENAMED wing bones are reported, not silently ignored',
        !renamed.canAnimateWings && renamed.notes.length > 0);
  check('a body with no skeleton at all has no wings (and no "missing bone" verdict)',
        !inspectBody([]).canAnimateWings && !('canFly' in inspectBody([])));
}

// ---------------------------------------------------------------- R3 bounds
console.log('\nR3 -- bounds are authoritative for every airborne phase, and soft');
{
  const cfg = makeConfig();
  // the world's @world.bounds is the fence and its top the ceiling; no bounds, no fence
  const box = { min: [-110, -10, -110], max: [110, 60, 110] }, ceil = box.max[1];
  const lift = () => 3;   // strong enough to climb through a lid that is not enforced
  for (const phase of ['GLIDE', 'PILOT'] as const) {
    let s = initialState({ phase, pos: { x: 0, y: 50, z: 0 }, airspeed: 11 }, cfg);
    let peak = 0, fired = false;
    for (let i = 0; i < 3000; i++) {
      s = step(cfg, s, DT, { groundY: flat, lift, box, input: { bank: 0, pitch: 0, yawRate: 0 } });
      peak = Math.max(peak, s.pos.y);
      if (s.events.some(e => e.kind === 'reflex.r3_ceiling')) fired = true;
    }
    check(`${phase} is held at the ceiling (peak ${peak.toFixed(2)} <= ${ceil})`,
          peak <= ceil + 0.05, `reached ${peak.toFixed(2)}`);
    check(`${phase} publishes the R3 ceiling reflex`, fired);
  }
  // SOFT, not a wall: the climb bleeds out across the margin instead of the
  // position being clamped and the velocity zeroed.
  let s = initialState({ phase: 'GLIDE', pos: { x: 0, y: 50, z: 0 }, airspeed: 11 }, cfg);
  const climbs: number[] = [];
  for (let i = 0; i < 1200; i++) {
    s = step(cfg, s, DT, { groundY: flat, lift, box });
    if (s.pos.y > ceil - cfg.bounds.softMargin) climbs.push(s.vel.y);
  }
  check('the ceiling is SOFT (climb decays, never snaps to zero)',
        climbs.length > 60 && climbs.some(v => v > 0.01) && Math.min(...climbs) >= -0.01);

  // Lateral bounds turn a flier back rather than stopping it.
  let b = initialState({ phase: 'GLIDE', pos: { x: box.max[0] - 2, y: 40, z: 0 },
                         airspeed: 12, yaw: 0 }, cfg);
  let turned = false, maxR = 0;
  for (let i = 0; i < 3000; i++) {
    b = step(cfg, b, DT, { groundY: flat, box });
    maxR = Math.max(maxR, Math.abs(b.pos.x), Math.abs(b.pos.z));
    if (b.events.some(e => e.kind === 'reflex.r3_bounds')) turned = true;
  }
  check('flying at the fence publishes R3 bounds', turned);
  check(`and is banked back rather than walled (max |x|, |z| ${maxR.toFixed(1)})`,
        maxR < box.max[0] + cfg.bounds.softMargin + 2);
  // the fence and the ceiling are the world's, not a stage's: a 10 km box, and none at all
  const far = (env: any) => { let f = initialState({ phase: 'GLIDE', pos: { x: 150, y: 58, z: 0 }, airspeed: 12, yaw: 0 }, cfg), peak = 0, banked = false;
    for (let i = 0; i < 1200; i++) { f = step(cfg, f, DT, { groundY: flat, lift, ...env }); peak = Math.max(peak, f.pos.y); if (f.events.some(e => e.kind.startsWith('reflex.r3'))) banked = true; }
    return { x: +f.pos.x.toFixed(1), peak: +peak.toFixed(1), banked }; };
  const big = far({ box: { min: [-5000, -10, -5000], max: [5000, 400, 5000] } }), none = far({});
  check('R3b a 10 km box: 150 m out and climbing past 60 m, nothing banks or caps the flier (main\'s 110 m / 60 m stage fence is gone)',
        !big.banked && big.x > 160 && big.peak > 61, JSON.stringify(big));
  check('R3c no @world.bounds: no fence and no ceiling at all', !none.banked && none.x > 160 && none.peak > 61, JSON.stringify(none));



  // A LIMP body is NOT steered: the leaf must be free to land where it falls.
  let l = initialState({ phase: 'GLIDE', pos: { x: 0, y: 30, z: 0 }, airspeed: 11 }, cfg);
  l = bodyDown(l, { eventId: 'ev-r3' });
  let g3 = 0;
  while (l.phase === 'LEAF' && g3++ < 200000) l = step(cfg, l, DT, { groundY: flat });
  check('reflexes do not steer a LIMP body (it still lands)', l.phase === 'RAGDOLL');
}

// ---------------------------------------------------------------- receipts
console.log('\nRECEIPTS -- the impact velocity is the impact velocity');
{
  const cfg = makeConfig();
  let s = initialState({ phase: 'GLIDE', pos: { x: 0, y: 20, z: 0 }, airspeed: 11 }, cfg);
  s = bodyDown(s, { eventId: 'ev-impact' });
  let lastVy = 0, guard = 0;
  while (s.phase === 'LEAF' && guard++ < 200000) { lastVy = s.vel.y; s = step(cfg, s, DT, { groundY: flat }); }
  const ev = s.events.find(e => e.kind === 'ground.ragdoll')!;
  // The first cut reported `leafV0` -- the sink when the leaf BEGAN -- which
  // from a glide entered at zero was literally 0.00 on a body hitting at 2.5.
  check(`impactV ${ev.impactV.toFixed(3)} is the real pre-contact vy ${Math.abs(lastVy).toFixed(3)}`,
        near(ev.impactV, Math.abs(lastVy), 0.01));
  check('impactV is NOT the entry sink', Math.abs(ev.impactV - ev.entrySink) > 1);
  check('the receipt also carries the full impact speed',
        ev.impactSpeed >= ev.impactV && ev.impactSpeed < ev.impactV + 2);
  check('and the originating eventId', ev.eventId === 'ev-impact');
}

// ---------------------------------------------------------------- capability
console.log('\nCAPABILITY -- default deny, action-time, the grant alone');
{
  const MYTHOS: string[] =
    JSON.parse(readFileSync('test/fixtures/mythos-wings-rig.json', 'utf8')).bones;
  const COMMONS = ['Hip','Spine01','Spine02','Head','NeckTwist01'];   // no wings

  // 1. Default provider -> nothing.
  check('the DEFAULT is deny', denyAllFlight.flightCapability({}).enabled === false);
  check('a MISSING provider is deny, not "no opinion"',
        resolveFlight(null, { identity: 'mythos' }).enabled === false);
  check('and it says why', typeof resolveFlight(null, {}).reason === 'string');

  // 2. The dev provider grants only its allow-list, whatever the body.
  const dev = devFlightProvider({ allow: ['mythos'] });
  const g = resolveFlight(dev, { identity: 'mythos' });
  check('bench provider grants the named pilot, and says whose grant it is', g.enabled === true && g.source === 'local-dev');
  check('non-Mythos identity is denied by the same provider',
        resolveFlight(dev, { identity: 'someone-else' }).enabled === false);

  // 3. Only enabled === true is a yes: a provider answering anything looser is refused by the resolver itself.
  const sloppy = { name: 'sloppy', flightCapability: () => ({ enabled: 'yes' }) };
  check('a grant that is not exactly enabled: true is refused',
        resolveFlight(sloppy, { identity: 'mythos' }).enabled === false);
  const thrower = { name: 'bad', flightCapability() { throw new Error('boom'); } };
  check('a provider that throws denies rather than propagating',
        resolveFlight(thrower, {}).enabled === false);

  // 4. A hot-swap changes nothing about permission: the same identity flies the winged body and the wingless one.
  check('a hot-swap neither grants nor revokes: wingless and winged bodies answer alike',
        resolveFlight(dev, { identity: 'mythos', avatar: { boneNames: COMMONS } }).enabled === true &&
        resolveFlight(dev, { identity: 'mythos', avatar: { boneNames: MYTHOS } }).enabled === true &&
        resolveFlight(dev, { identity: 'someone', avatar: { boneNames: MYTHOS } }).enabled === false);

  // 5. Disabling returns ordinary behaviour: a denied caller gets a reason and nothing to fly with.
  const denied = resolveFlight(denyAllFlight, { identity: 'mythos' });
  check('a denied caller gets only a reason', denied.enabled === false && Object.keys(denied).sort().join() === 'enabled,reason');
}

// ------------------------------------------------- the grant, and only the grant
console.log('\nPERMISSION IS THE GRANT -- no body shape gates flight (R 11-12: clouds, dragons, psychics)');
{
  const granted = worldFlightProvider({ rights: () => ({ role: 'basic', fly: true }) });
  const ungranted = worldFlightProvider({ rights: () => ({ role: 'owner', fly: false }) });
  const VROID = ['J_Bip_C_Hips', 'J_Bip_C_Spine', 'J_Bip_C_Chest', 'J_Bip_C_UpperChest', 'J_Bip_C_Neck', 'J_Bip_C_Head'];
  const CLOUD = ['Cloud_Root', 'Puff_0', 'Puff_1'];
  const WINGS = ['Hip', 'Spine02', 'Head', 'L_Wing_Upper', 'L_Wing_Upper_1', 'R_Wing_Upper', 'R_Wing_Upper_1', 'L_Wing_Lower', 'R_Wing_Lower'];
  const bodies: [string, string[] | null][] = [
    ["a VRoid body (J_Bip_*, aporia's naming)", VROID], ['a cloud: no humanoid bones at all', CLOUD],
    ['a body read as empty', []], ["a body whose bones aren't known yet", null], ['a winged body', WINGS]];
  for (const [label, boneNames] of bodies) {
    const r = resolveFlight(granted, { identity: 'm', avatar: { boneNames } });
    check(`${label} flies with the grant`, r.enabled === true, r.reason);
    check(`...and not without it`, !resolveFlight(ungranted, { identity: 'm', avatar: { boneNames } }).enabled);
  }
}


// ------------------------------------------------- default-deny, for real
console.log('\nDEFAULT-DENY -- the grant is the permission, whatever the body');
{
  // mica, Blocker 1 at cea3c3c: both shipped entry points constructed
  // `devFlightProvider({allow:[identity]})`, so wearing a winged rig authorized itself. "That collapses provenance ('is
  // this a flier?') into permission ('may this person fly here?')."
  //
  // These are the exact negative tests that review asked for: delete the
  // injection and prove no compatible rig can self-authorize.
  const WINGED = ['Hip', 'Spine02', 'Head',
                  'L_Wing_Upper', 'L_Wing_Upper_1', 'R_Wing_Upper', 'R_Wing_Upper_1',
                  'L_Wing_Lower', 'R_Wing_Lower'];
  const av = { boneNames: WINGED };

  check('a perfect wing rig with NO provider is refused',
        !resolveFlight(null, { identity: 'mythos', avatar: av }).enabled);
  check('...and with the default provider is refused',
        !resolveFlight(denyAllFlight, { identity: 'mythos', avatar: av }).enabled);

  // The world provider, which is what production now runs.
  const withRights = (r: any) => worldFlightProvider({ rights: () => r });
  check('no rights yet (not joined) is a NO',
        !resolveFlight(withRights(null), { identity: 'm', avatar: av }).enabled);
  check('an old server that never heard of `fly` is a NO',
        !resolveFlight(withRights({ role: 'builder', gen: true }), { identity: 'm', avatar: av }).enabled);
  check('an OPEN world does not grant flight',
        !resolveFlight(withRights({ role: 'builder', gen: true, fly: false, open: true }),
                       { identity: 'm', avatar: av }).enabled);
  check('being the world OWNER does not grant flight',
        !resolveFlight(withRights({ role: 'owner', gen: true, fly: false }),
                       { identity: 'm', avatar: av }).enabled);
  check('only fly === true grants: fly: 1, fly: "true" and fly: {} are no',
        [1, 'true', {}].every((fly) => !resolveFlight(withRights({ role: 'basic', fly }), { identity: 'm' }).enabled));
  check('an explicit world grant DOES -- and only then',
        resolveFlight(withRights({ role: 'basic', gen: false, fly: true }),
                      { identity: 'm', avatar: av }).enabled);
  // Flight is the world's grant, not the body's shape (more bodies: PERMISSION IS THE GRANT above).
  const wingless = { boneNames: ['hips', 'spine', 'head'] };
  check('a grant makes a wingless body fly (a cloud, a dragon, a psychic)',
        resolveFlight(withRights({ role: 'owner', fly: true }), { identity: 'm', avatar: wingless }).enabled === true);
  // Each denial's reason, by the branch that gives it: who acts, in words a wearer knows.
  const reasonOf = (r: any, avatar: any = av) =>
    resolveFlight(withRights(r), { identity: 'm', ...(avatar ? { avatar } : {}) }).reason ?? '';
  const granted = { role: 'owner', fly: true };
  check('no rights says they have not arrived, and what to do if they never do',
        /haven't arrived/.test(reasonOf(null)) && /ask whoever runs it/.test(reasonOf(null)), reasonOf(null));
  // flight is a role's fly permission (server rightsFor), so the reason names who gives it and the set that does
  check('no grant names who gives flight and the roles set that does it',
        /a role's fly permission, which the world's owner/.test(reasonOf({ role: 'owner', fly: false })) &&
        /set \{id: "@world", component: "roles:<your id>", value: \{can: \{fly: true\}\}, merge: true\}/.test(reasonOf({ role: 'owner', fly: false })), reasonOf({ role: 'owner', fly: false }));
  // The retired body refusals (no wing bones, too few chains, missing core bones, bones unknown) are gone, not reworded.
  const bodies = [wingless, { boneNames: ['Hip', 'Spine02', 'Head', 'L_Wing_Upper', 'L_Wing_Upper_1', 'L_Wing_Upper_2', 'L_Wing_Upper_3'] },
    { boneNames: ['Head', 'L_Wing_Upper', 'L_Wing_Upper_1', 'R_Wing_Upper', 'R_Wing_Upper_1'] }, null];
  check('no body is refused by the grant: wingless, one chain, coreless, or bones not known',
        bodies.every((b) => resolveFlight(withRights(granted), { identity: 'm', ...(b ? { avatar: b } : {}) }).enabled === true));
  check('...and the bench provider asks the body nothing either',
        resolveFlight(devFlightProvider({ allow: ['m'] }), { identity: 'm' }).enabled === true);
  // Live, not captured: revoking grounds a body that was already flying.
  {
    let rights: any = { role: 'builder', fly: true };
    const prov = worldFlightProvider({ rights: () => rights });
    const before = resolveFlight(prov, { identity: 'm', avatar: av }).enabled;
    rights = { role: 'builder', fly: false };
    const after = resolveFlight(prov, { identity: 'm', avatar: av }).enabled;
    check('a revoked grant takes effect on the next resolve', before && !after);
  }
  // And the entry points must not manufacture one. This is source-level
  // because it is a statement about what the SHIPPED FILES contain, which is
  // precisely what the review found wrong -- a behavioural test of a module
  // that constructs its own grant would have passed happily.
  for (const f of ['client/lib/player/controller.js', 'mcpl/agent-flight.ts']) {
    const src = readFileSync(f, 'utf8');
    const code = src.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    check(`${f.split('/').pop()} does not construct a dev provider`,
          !/devFlightProvider\s*\(/.test(code));
    check(`${f.split('/').pop()} resolves against the world's grant`,
          /worldFlightProvider\s*\(/.test(code));
  }
}

// -------------------------------------------- rehearsal, and a climb that flies
console.log('\nREVIEW cea3c3c -- blockers 4 and 6');
{
  // rimward (merged 2026-09-02): the door's tool table + dispatcher live in
  // mcpl/tools.ts (TEL0S_NOTES §24r — one table, one dispatcher, a load-time
  // advertise⇔handle assertion); net-server.ts is a pure transport.
  const ns = readFileSync('mcpl/tools.ts', 'utf8');
  // B4: DOWN is involuntary; a pilot must not be able to cry wolf. The rehearsal
  // hooks were tools behind an env gate; since the surface fold (10-14) they are
  // no tool at all: a bench calls the agent's trusted seam directly (as this
  // file does), and the tool table never names it.
  check('the old rehearsal names are refused with where they went, not aliased',
        /rehearse_down: "no tool/.test(ns));

  const ag = readFileSync('mcpl/agent-flight.ts', 'utf8');

  // B6: every metre a flying body gains is flown. The winded branch used to
  // assign pos.y directly and return -- a teleport, in the same function whose
  // comment forbids exactly that.
  check('an unaffordable climb goes through the same ticked integrator (no direct pos.y)',
        /this\.setCourse\(\{ kind: "climb", alt: reach, rate: climbRate/.test(ag));

  // B7: the perch economy is not advertised by anything that cannot perform it.
  check('the fly mode (climb) says stamina is refilled only on the ground (no perch economy)',
        /refilled only on the ground/i.test(ns));
}

// ------------------------------------------------------- T6: the vigil posture
console.log('\nT6 -- fold_down grounds the flier, and unfolding is deliberate');
{
  // spec section 1: "fold_down() -- wings fold; GROUNDS the flier. The vigil
  // posture costs the sky. take_off() refuses while folded; unfold is an
  // explicit act." Section 2: "FOLDED -- grounded by choice. Distinct
  // silhouette; readable at 50m."
  //
  // foldDown is the verb that SETS FOLDED: without one, takeOff's refusal on
  // FOLDED is unreachable code and T6 has nothing behind it.
  const cfg = makeConfig();
  const ground = () => initialState({ phase: 'GROUND' }, cfg);

  let s: any = foldDown(cfg, ground());
  check('fold_down folds the wings', s.wings === 'FOLDED');
  check('...and says so', s.events.some((e: any) => e.kind === 'wings.folded'));

  const refused = takeOff(cfg, s, { groundY: 0 });
  check('T6: take_off REFUSES while folded', refused.phase === 'GROUND');
  check('...for the stated reason',
        refused.events.some((e: any) => e.kind === 'takeoff.refused' && e.reason === 'your wings are folded; unfold them first'));
  check('...and take_off does not quietly unfold for you', refused.wings === 'FOLDED');

  const open = unfold(cfg, s);
  check('unfold is the explicit act that ends the vigil', open.wings === 'OPEN');
  check('...and then she can fly', takeOff(cfg, open, { groundY: 0 }).phase === 'PILOT');

  // Folding is a GROUND posture. Not an air brake, not a way to fall.
  let air: any = takeOff(cfg, ground(), { groundY: 0 });
  const midair = foldDown(cfg, air);
  check('folding refuses in the air', midair.wings === 'OPEN' &&
        midair.events.some((e: any) => e.kind === 'fold.refused'));
  // A limp body's wings belong to the ragdoll, not to a posture.
  const limp = foldDown(cfg, { ...ground(), wings: 'LIMP' });
  check('a limp body cannot strike a posture', limp.wings === 'LIMP');
  // ...and a body down after a cut is told it is down, not airborne.
  const downed = foldDown(cfg, { ...ground(), phase: 'RAGDOLL', wings: 'LIMP' });
  check('folding while down says so, not that the body is in the air',
        downed.events.some((e: any) => e.kind === 'fold.refused' && /not on your feet \(ragdoll\)/.test(e.reason)) &&
        !downed.events.some((e: any) => /airborne/.test(e.reason ?? '')));
  // Idempotence, both ways, with an event that says nothing happened.
  check('folding twice is refused, not doubled',
        foldDown(cfg, s).events.some((e: any) => e.reason === 'already folded'));
  check('unfolding open wings is refused',
        unfold(cfg, ground()).events.some((e: any) => e.kind === 'unfold.refused'));
  // Each refusal's reason, by the branch that gives it.
  check('...as already open', unfold(cfg, ground()).events.some((e: any) => e.reason === 'already open'));
  check('unfolding limp wings says they reopen on recovery, not that they are open',
        unfold(cfg, { ...ground(), phase: 'RAGDOLL', wings: 'LIMP' }).events.some((e: any) =>
          e.kind === 'unfold.refused' && /limp, not folded/.test(e.reason)));
  check('folding in the air says to land first',
        midair.events.some((e: any) => e.kind === 'fold.refused' && /^airborne \(pilot\).*land first/.test(e.reason)));
  check('take_off limp says the body can go again once recovered (in words a wingless body fits too)',
        takeOff(cfg, { ...ground(), phase: 'RAGDOLL', wings: 'LIMP' }, { groundY: 0 }).events.some((e: any) =>
          e.kind === 'takeoff.refused' && /^you're limp; you can take off again once you've recovered$/.test(e.reason)));
  check('take_off in the air says the body is already airborne',
        takeOff(cfg, air, { groundY: 0 }).events.some((e: any) =>
          e.kind === 'takeoff.refused' && e.reason === 'already airborne (pilot)'));

  // The pose the silhouette is made of: authored in Blender, read from the
  // action rather than typed, and checked here for the transposition that
  // would otherwise be invisible -- Blender stores [w,x,y,z], three.js wants
  // [x,y,z,w], and a swapped pair still normalises to a unit quaternion.
  const av = readFileSync('client/lib/avatar/wings.js', 'utf8');
  const table = /const WING_FOLDED = \{([\s\S]*?)\n\};/.exec(av)?.[1] ?? '';
  const rows = [...table.matchAll(/([LR]_Wing_\w+):\s*\[([^\]]+)\]/g)]
    .map(m => ({ bone: m[1], q: m[2].split(',').map(Number) }));
  check(`the folded pose covers the wing chains (${rows.length} bones)`, rows.length >= 10);
  check('every folded quaternion is unit-length',
        rows.every(r => Math.abs(Math.hypot(...r.q) - 1) < 1e-3));
  // w LAST. If the columns were transposed, w (~0.73-0.99 here) would sit in
  // slot 0 and the x term would land in slot 3.
  check('...and stored [x,y,z,w], not Blender order',
        rows.every(r => r.q[3] > 0.5) && rows.some(r => Math.abs(r.q[0]) > 0.3));
  // A pose that is all identity is a pose that does nothing.
  check('the shoulders actually carry the fold',
        rows.filter(r => /_(Upper|Lower)$/.test(r.bone))
            .every(r => 2 * Math.acos(Math.min(1, r.q[3])) * 180 / Math.PI > 20));
  check('and it is mirrored L/R',
        rows.filter(r => r.bone.startsWith('L_')).length ===
        rows.filter(r => r.bone.startsWith('R_')).length + 1 ||
        rows.filter(r => r.bone.startsWith('L_')).length ===
        rows.filter(r => r.bone.startsWith('R_')).length);
}

// ---------------------------------------------------------------- isolation
console.log('\nISOLATION -- only the gated entry points (and physics.ts below them) reach flight');
{
  // only the deliberate importers below may reach the flight core, each resolving a capability first, so a commons
  // avatar's behaviour can't differ
  const { readFileSync, readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const walk = (dir: string, out: string[] = []) => {
    for (const e of readdirSync(dir)) {
      if (e === 'node_modules' || e.startsWith('.')) continue;
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(js|ts|mjs)$/.test(e)) out.push(slashed(p));   // repo-relative with `/` on every OS: compared by name below
    }
    return out;
  };
  const runtime = [...walk('client'), ...walk('server'), ...walk('mcpl')];
  // THE MODULE LIST COMES FROM DISK, not from a prefix: leaf-force.js is flight
  // code (the R2 leaf; mcpl/physics.ts imports it) and its name does not contain
  // "flight", so a scan for `shared/flight` misses its importers. Enumerating
  // the directory means a new module cannot quietly widen the boundary.
  const FLIGHT_MODULES = readdirSync('shared')
    .filter(f => /^(flight|leaf-force)/.test(f) && f.endsWith('.js'))
    .map(f => f.replace(/\.js$/, ''));
  check(`the flight module family is enumerated, not guessed (${FLIGHT_MODULES.length})`,
        FLIGHT_MODULES.length >= 5 && FLIGHT_MODULES.includes('leaf-force'),
        FLIGHT_MODULES.join(', '));
  const importsFlight = (src: string) =>
    FLIGHT_MODULES.some(m => new RegExp(`from ['"][^'"]*shared/${m}\\.js['"]`).test(src));
  const importers = runtime.filter(f => importsFlight(readFileSync(f, 'utf8')));
  // Flight is wired in TWO places, both deliberate: the agent (mcpl/agent-flight.ts)
  // and the client controller, on the same integrator (a human and an agent in
  // one sky must share physics or the bench proves nothing). What each must DO:
  // resolve a capability that defaults to deny, and refuse audibly.
  // mcpl/physics.ts and mcpl/agent.ts import only leaf-force.js (the leaf forces
  // on the headless Bullet stand-in). They take no capability decision (their
  // caller already resolved one), so they are listed here rather than exempted
  // and the per-importer checks below skip them.
  const ALLOWED = ['mcpl/agent.ts', 'mcpl/agent-flight.ts', 'client/lib/player/controller.js', 'mcpl/physics.ts'];
  // Only the two ENTRY POINTS must gate; physics.ts and agent.ts are downstream of a gate.
  const GATEKEEPERS = ['mcpl/agent-flight.ts', 'client/lib/player/controller.js'];
  check(`only expected modules import flight (${importers.length})`,
        importers.length > 0 && importers.every(f => ALLOWED.includes(f)),
        importers.join(', '));
  for (const f of importers.filter(f => GATEKEEPERS.includes(f))) {
    const src = readFileSync(f, 'utf8');
    check(`${f.split('/').pop()} resolves a capability before it flies`,
          /resolveFlight\(/.test(src));
    check(`${f.split('/').pop()} cannot fly without a positive grant`,
          /enabled/.test(src) && /(cannot fly here|no:|not armed)/.test(src));
  }
  // server/ stays untouched: the sequencer has no opinion about flight.
  const srv = importers.filter(f => /^server\//.test(f));
  check('no server/ module imports flight', srv.length === 0, srv.join(', '));

  // CLIENT PROPERTIES THAT ONLY A HUMAN COULD HAVE FOUND (1-6 below), pinned as source
  // checks because both live in browser DOM code the rest of this file cannot
  // import. Structural assertions are weaker than behavioural ones; they are
  // what is available.
  const ctl = readFileSync('client/lib/player/controller.js', 'utf8');

  // 1. "switching into flying mode is working for me but all that happens is
  //    my character seems to jump and lands immediately."  The toggles ran on
  //    every keydown INCLUDING autorepeat, so a held F took off and landed
  //    ~30 times a second. A scripted probe never saw it: synthetic keydowns
  //    have repeat=false, which is why this reproduced only for a person.
  const toggles = /bus\.on\('key',[\s\S]*?\n\}\);/.exec(ctl)?.[0] ?? '';
  check('the key toggles ignore autorepeat (a held F is one take-off)',
        // the listener dispatches from the BODY_KEYS table (declared after it), so: the guard comes before the dispatch,
        // and the table holds fly (its key is the translator's command table's, #481)
        /if \(e\.repeat\) return;/.test(toggles) &&
        toggles.indexOf('e.repeat') < toggles.indexOf('BODY_KEYS.find') &&
        /const BODY_KEYS = \[[\s\S]*?id: 'body:fly'/.test(ctl));
  // ...and the guard is on the listener, not the emit: build.js's nudge and raise keys need the repeats
  check('but the key bus still carries repeats (build.js nudges need them)',
        /bus\.emit\('key'/.test(ctl) && !/if \(e\.repeat\) return;\s*\n\s*bus\.emit\('key'/.test(ctl));

  // 2. Flight measured the ground with raw terrain while take-off measured it
  //    through the colliders -- two different floors, differing by the height
  //    of every deck and slab in the world.
  check('client flight and client walking resolve the SAME ground',
        /groundY: flightGround\b/.test(ctl) && /function flightGround\([^)]*\) \{[^}]*resolveColliders\(_gp, heightAt\)/.test(ctl));

  // 3. "it just makes me stuck standing or walking (unable to steer) depending
  //    on which one i was doing at the time of pressing f; pressing f again
  //    frees me."  The toggle published the GROUND state and then reassigned
  //    the take-off on the next line, so a throw or a refusal in between left
  //    `flight` holding a body it would never move: stepGround integrates
  //    nothing, but the movement loop had already handed it the body and
  //    returned. Two locks now -- the toggle publishes only PILOT, and the
  //    loop refuses to be held by a GROUND state.
  check('the flight toggle publishes only a state that is actually flying',
        /if \(next\.phase !== 'PILOT'\)/.test(ctl) &&
        /\bflight = next;/.test(ctl));
  check('and a GROUNDED flight cannot hold the body',
        /if \(flight\.phase === 'GROUND'\) \{[\s\S]{0,220}?landMe\(\);/.test(ctl) && /const landMe = \(\) => handBack\(/.test(ctl));
  // A take-off that throws must not leave a half-built flight behind.
  check('a throw during take-off releases the body instead of freezing it',
        /catch \(e\) \{\s*\n?\s*return `flight failed to start/.test(ctl));

  // 4. "my view has me frozen until i exit fly mode... when i exit flying mode
  //    i *do* suddenly teleport to a different place, so maybe i did fly."
  //    He did fly. The four lines that put a body ON SCREEN (clip, root
  //    position, root rotation, camera) live at the BOTTOM of updateMe, past
  //    the flight block's early `return`: myState flew and me.root sat where
  //    it took off. Every path that skips updateMe's tail owes its work.
  const flightBlock = /if \(flight\) \{\s*\n\s*const input = pilotInput[\s\S]*?\n  \}/.exec(ctl)?.[0] ?? '';
  check('a flying body is actually drawn where it is flying',
        /me\.root\.position\.copy\(myState\.pos\)/.test(flightBlock) &&
        /me\.root\.rotation\.y = myState\.yaw/.test(flightBlock));
  check('and the camera follows her up instead of watching the launch pad',
        /updateFollowCamera\(dt, me\)/.test(flightBlock));
  check('and the flight clip reaches the body',
        /me\.setClip\(myState\.clip/.test(flightBlock));
  // The general form of all three, and the one that would have caught this
  // before a person had to: every path that returns early from updateMe owes
  // the tail's work, because the tail is what makes state visible. The flight
  // and climb blocks are read here; the swim helper and the rest aren't inspected.
  const tail = ['me.setClip(', 'me.root.position.copy(', 'updateFollowCamera('];
  const climbBlock = /\n  if \(climb\) \{[\s\S]*?\n  \}/.exec(ctl)?.[0] ?? '';
  check('the flight and climb early returns in updateMe pay the render tail',
        tail.every(t => flightBlock.includes(t) && climbBlock.includes(t)), flightBlock && climbBlock ? '' : `${flightBlock ? '' : 'flight '}${climbBlock ? '' : 'climb '}block not found`);

  // 5. "can we add a more dramatic wing flap animation for when taking off
  //    (that should be several, while rising) and flapping wings to move up?"
  //
  //    The effort is read off the FLIGHT STATE, never a timer -- launchNow for
  //    the take-off burst, `flap` for a held climb -- so the animation cannot
  //    drift out of step with what is lifting her. "Several, while rising" is
  //    the launch envelope's own shape: measured in a browser, effort held 1.0
  //    for the first second and decayed 0.91 -> 0.58 -> 0.33 -> 0.18 over the
  //    next five, which is a burst of hard beats easing into a glide.
  const av = readFileSync('client/lib/avatar/wings.js', 'utf8');
  // DISTINCT, not a pinned number: the property is that the two dial sets
  // differ enough to read as different behaviour. They differ mostly in RATE
  // (2.1Hz against 1/3.4) rather than amplitude, which is what a bird leaving
  // the ground does.
  {
    const grab = (name: string) => {
      const body = new RegExp(`export const ${name} = \\{([\\s\\S]*?)\\n\\};`).exec(av)?.[1] ?? '';
      // `hz: 1 / BREATH` is an expression, not a literal -- deliberately, so
      // the period cannot drift from spec T8. Resolve the one symbol these
      // tables are allowed to name rather than demanding they be dumb numbers.
      const num = (k: string) => {
        const m = new RegExp(`\\b${k}:\\s*([^,\\n]+?)\\s*(?:,\\s*)?(?://.*)?$`, 'm').exec(body);
        if (!m) return NaN;
        const t = m[1].trim().replace(/\bBREATH\b/g, '3.4');
        if (!/^[-\d.\s/*+()]+$/.test(t)) return NaN;
        try { return Function(`"use strict";return (${t})`)(); } catch { return NaN; }
      };
      return { deg: num('deg'), hz: num('hz'), lag: num('lag'), tip: num('tip'), sweep: num('sweep') };
    };
    const idle = grab('WING_IDLE'), power = grab('WING_POWER');
    check('both wing dial sets parse',
          Number.isFinite(idle.deg) && Number.isFinite(idle.hz) &&
          Number.isFinite(power.deg) && Number.isFinite(power.hz),
          `idle ${JSON.stringify(idle)} power ${JSON.stringify(power)}`);
    check('the power stroke is distinct from the idle -- and mostly in RATE',
          power.hz >= idle.hz * 3,
          `idle ${idle.hz.toFixed(3)}Hz vs power ${power.hz}Hz`);
    check('a loaded wing lags LESS than a slack one',
          power.lag < idle.lag, `idle ${idle.lag} vs power ${power.lag}`);
    check('the idle beats on BREATH (spec T8)',
          Math.abs(idle.hz - 1 / 3.4) < 1e-6, `${idle.hz}`);
  }
  check('and _flap crossfades the two rather than branching',
        /mixWings\(WING_IDLE, WING_POWER, e\)/.test(av));
  check('effort eases, so the full power stroke never appears in one frame',
        /want > have \? 0\.\d+ : 0\.\d+/.test(av));
  check('the wings are driven by the launch impulse and the flap key',
        /me\.wingEffort = input\.flap \? 1 : fromLaunch/.test(ctl) &&
        /flight\.launchNow/.test(ctl));
  // The divisor that would otherwise rot: the client scales effort against the
  // launch boost, so the boost has to be a number both sides can read.
  check('and scaled against the CONFIG boost, not a hardcoded copy',
        /cfg\.pilot\?\.launchBoost/.test(readFileSync('shared/flight.js', 'utf8')) &&
        /flightCfg\.pilot\?\.launchBoost/.test(ctl));
  check('landing hands the wings back to the idle',
        /me\.wingEffort = 0;/.test(ctl));
  // "after i fly ... the wings are stuck going very fast like they were when i
  // was flying, and adjusting the sliders doesnt change it." One bug wearing
  // two faces: wingEffort was cleared on the NATURAL landing path only, so
  // pressing F mid-flap left it pinned at 1 forever -- and a pinned 1 means
  // the dial mix is 100% WING_POWER, so WING_IDLE is never read and its
  // sliders are genuinely inert.
  //
  // Fixed in two places on purpose. releaseWings() covers the exits we know
  // about; the per-frame assertion covers the ones we do not (a revoked
  // capability, a body swapped mid-air), so "stuck at full power" cannot
  // survive one frame of not flying whatever route got us there.
  check('every way out of a flight releases the wings: they all go through handBack',
        /if \(flight\) \{ flight = null; releaseWings\(\); \}/.test(ctl) && ctl.match(/\bflight = null\b/g)?.length === 2);
  check('...and not-flying asserts the resting wings every frame',
        /if \(me\.wingEffort\) me\.wingEffort = 0;/.test(ctl));

  // And a withdrawal reaches a body that is ALREADY up: checking only at the
  // next action lets a revoked pilot soar indefinitely by touching nothing.
  check('a revoked grant grounds a body already in the air',
        /flight = flightDown\(flight, \{ eventId: 'capability-revoked' \}\)/.test(ctl));
  // Behavioural, not structural: the boost moved from a `??` fallback into
  // config, and the point of moving it was that retuning it retunes everything
  // that reads it. Same number as before -- nothing about flight changed.
  {
    const c0 = makeConfig();
    check('the launch boost is config, and defaults to what it always was',
          takeOff(c0, initialState({ phase: 'GROUND' }, c0), { groundY: 0 }).launchV === 9);
    const c1 = makeConfig({ pilot: { spoilSink: 2.5, flapClimb: 2.2, launchBoost: 14 } });
    check('retuning it retunes the take-off (and so the wings with it)',
          takeOff(c1, initialState({ phase: 'GROUND' }, c1), { groundY: 0 }).launchV === 14);
    check('an explicit caller boost still overrides the config',
          takeOff(c0, initialState({ phase: 'GROUND' }, c0), { groundY: 0, boost: 5 }).launchV === 5);
    let threw = false;
    try { makeConfig({ pilot: { nope: 1 } }); } catch { threw = true; }
    check('and the new block still rejects dead keys', threw);

    // The other two values in the block, which had no behavioural test at all
    // -- only launchBoost did. A config value nothing measures is a comment.
    const spoiled = (sink: number) => {
      const c = makeConfig({ pilot: { spoilSink: sink, flapClimb: 2.2, launchBoost: 9 } });
      let st: any = takeOff(c, initialState({ phase: 'GROUND' }, c), { groundY: 0 });
      // past the launch, where the impulse no longer dominates vertical speed
      for (let i = 0; i < 400; i++) st = step(c, st, DT, { groundY: () => -500,
        input: { bank: 0, pitch: 0, yawRate: 0, flap: false, spoil: true } });
      return st.vel.y;
    };
    const vLow = spoiled(1.0), vHigh = spoiled(6.0);
    check('spoilSink is read from config: more spoiler, more sink',
          vHigh < vLow - 4.0, `1.0 -> ${vLow.toFixed(2)} m/s, 6.0 -> ${vHigh.toFixed(2)} m/s`);
    const climbed = (rate: number) => {
      const c = makeConfig({ pilot: { spoilSink: 2.5, flapClimb: rate, launchBoost: 9 } });
      let st: any = takeOff(c, initialState({ phase: 'GROUND' }, c), { groundY: 0 });
      for (let i = 0; i < 400; i++) st = step(c, st, DT, { groundY: () => -500,
        input: { bank: 0, pitch: 0, yawRate: 0, flap: true, spoil: false } });
      return st.vel.y;
    };
    const cLow = climbed(1.0), cHigh = climbed(8.0);
    check('flapClimb is read from config: harder flap, more climb',
          cHigh > cLow + 5.0, `1.0 -> ${cLow.toFixed(2)} m/s, 8.0 -> ${cHigh.toFixed(2)} m/s`);
  }

  // One velocity through flight's doors: what the body had, it takes off with, and what the flight had, it lands with.
  {
    const cfg = makeConfig(), at = (y: number) => initialState({ phase: 'GROUND', pos: { x: 0, y, z: 0 } }, cfg), flat = { groundY: () => 0 };
    const stand = takeOff(cfg, at(0), { groundY: 0 }); let up: any = step(cfg, stand, 0.1, flat); const first = up.pos.y;
    for (let i = 0; i < 30; i++) up = step(cfg, up, 0.1, flat);
    check('a take-off from a standstill leaves from the feet, and does leave', stand.pos.y === 0 && first >= 0 && first < 0.2 && up.phase === 'PILOT' && up.pos.y > 5, `${first.toFixed(3)} m after a tick, ${up.pos.y.toFixed(1)} m after 3 s, ${up.phase}`);
    const drop = takeOff(cfg, at(30), { groundY: 0, vel: { x: 0, y: -8, z: 9 } }), next = step(cfg, drop, DT, flat);
    check('one from an 8 m/s fall, going 9 m/s along the ground, starts where the body is, at both speeds, the way it went',
      drop.pos.y === 30 && Math.abs(next.vel.y + 8) < 0.3 && Math.abs(Math.hypot(next.vel.x, next.vel.z) - 9) < 0.1 && next.vel.z > 8.9, JSON.stringify(next.vel));
    let down: any = { ...initialState({ phase: 'PILOT', pos: { x: 0, y: 0.5, z: 0 } }, cfg), airspeed: 5, launchV: 0 };
    for (let i = 0; i < 600 && down.phase === 'PILOT'; i++) down = step(cfg, down, DT, { ...flat, input: { spoil: true } });
    check('a touchdown at 5 m/s hands on its speed along the ground, and none downward', down.phase === 'LANDED' && Math.abs(Math.hypot(down.vel.x, down.vel.z) - 5) < 0.6 && down.vel.y === 0, `${down.phase} ${JSON.stringify(down.vel)}`);
  }

  // WING NAMES ARE EXACT-CASE, and this pins it so the decision is explicit; a mis-cased rig still flies (the grant
  // decides), its wings still.
  {
    const proper = ['Hip', 'Spine02', 'Head', 'L_Wing_Upper', 'L_Wing_Upper_1', 'R_Wing_Upper',
                    'R_Wing_Upper_1', 'L_Wing_Lower', 'R_Wing_Lower'];
    check('a properly-cased wing rig animates its wings', inspectBody(proper).canAnimateWings);
    const lower = inspectBody(proper.map(b => b.toLowerCase()));
    check('KNOWN ASYMMETRY: an all-lowercase wing rig is not found to flap', !lower.canAnimateWings);
    check('one wing node is a wing: the renderer moves any node WING_RE matches (wings.js _findWings)',
          inspectBody(['Hips', 'L_Wing_Upper']).canAnimateWings && inspectBody(['Hips', 'L_Wing_Upper']).wingCount === 1);
    // the naming note gives the renderer's exact names, so a body with L_Wing_Tip isn't told it has none (#365 review)
    const named = String(WING_NAMES).match(/[LR]_Wing_[A-Za-z]+/g) ?? [];
    check('WING_NAMES names the four chain roots WING_RE matches, and no wildcard',
          ['L_Wing_Upper', 'L_Wing_Lower', 'R_Wing_Upper', 'R_Wing_Lower'].every(n => named.includes(n))
          && named.every(n => WING_RE.test(n)) && !/_Wing_\*/.test(String(WING_NAMES)), WING_NAMES);
    check("a body with no wing nodes is told, in inspectBody's notes, how wings must be named", inspectBody(['Hips']).notes.some(n => n.includes(WING_NAMES)) && !inspectBody(proper).notes.some(n => n.includes(WING_NAMES)), inspectBody(['Hips']).notes);
  }

  // 6. And the whole reason this took three rounds: every report was a
  //    description, because the state was only reachable from a devtools
  //    probe. /flight puts it in the chat log, where the person is.
  const reg = readFileSync('client/lib/ui/commands/registry.js', 'utf8');
  // rimward: chat.js dispatches every registered row through the registry
  // (§14 6c) — the "dispatched" evidence is the handler registration
  const hnd = readFileSync('client/lib/ui/commands/handlers.js', 'utf8');
  check("/flight is discoverable, dispatched, and answered",
        /name: 'flight'/.test(reg) &&
        /register\('flight'/.test(hnd) &&
        /export function flightReport\(/.test(ctl));
}

// ------------------------------------------------------- flown, and found wrong
console.log('\nFLOWN -- four faults a human found that no assertion had');
{
  const cfg = makeConfig();
  const flatG = () => 0;
  const fly = (s: any, keys: string[], n: number) => {
    for (let i = 0; i < n; i++) s = step(cfg, s, DT, { groundY: flatG, input: pilotInput(keyed(keys), s, DT) });
    return s;
  };

  // 1. "if i ever press x, even after recovering im stuck in a tilted position
  //     and the wasd commands no longer tilt me." Recovery hardcoded GLIDE --
  //     autopilot -- so a hand-flown body woke with a dead stick and the leaf's
  //     last bank frozen on it.
  let s = initialState({ phase: 'PILOT', pos: { x: 0, y: 40, z: 0 }, airspeed: 12 }, cfg);
  s = bodyDown(s, { eventId: 'ev-f1' });
  s = fly(s, [], 120);
  s = bodyRecovered(s, { eventId: 'ev-f1r' });
  s = fly(s, [], 600);
  check('recovery returns the STICK, not the autopilot', s.phase === 'PILOT');
  check('and it wakes wings-level, not holding the leaf\'s bank',
        Math.abs(s.bank) < 0.02, `bank ${(s.bank * 57.3).toFixed(1)} deg`);
  const before = s.bank;
  s = fly(s, ['KeyD'], 120);
  check('WASD reaches the body again after a cut', Math.abs(s.bank - before) > 0.3);

  // 2. "recovery works i think but not if ive already hit the ground."
  let g = initialState({ phase: 'PILOT', pos: { x: 0, y: 4, z: 0 }, airspeed: 12 }, cfg);
  g = bodyDown(g, { eventId: 'ev-f2' });
  let n = 0; while (g.phase === 'LEAF' && n++ < 99999) g = step(cfg, g, DT, { groundY: flatG });
  check('a cut near the ground ends as a ragdoll', g.phase === 'RAGDOLL');
  g = bodyRecovered(g, { eventId: 'ev-f2r' });
  check('recovery from the GROUND is accepted', g.phase === 'RECOVER');
  g = fly(g, [], 600);
  check('and it stands up', g.phase === 'GROUND' && g.wings === 'OPEN');
  g = takeOff(cfg, g);
  check('take_off is the door back to the sky', g.phase === 'PILOT');
  const peakAfter = (() => { let t = g, pk = 0, k = 0;
    while (t.phase === 'PILOT' && k++ < 6000) { t = step(cfg, t, DT, { groundY: flatG, input: pilotInput(keyed(), t, DT) }); pk = Math.max(pk, t.pos.y); }
    return pk; })();
  check(`the launch actually launches (${peakAfter.toFixed(1)}m, not a stumble)`, peakAfter > 3,
        `peaked at ${peakAfter.toFixed(2)}m`);
  check('take_off refuses folded wings (§1: the vigil posture costs the sky)',
        takeOff(cfg, initialState({ phase: 'GROUND', wings: 'FOLDED' }, cfg)).phase === 'GROUND');
  check('take_off refuses a LIMP body',
        takeOff(cfg, initialState({ phase: 'GROUND', wings: 'LIMP' }, cfg)).phase === 'GROUND');

  // 3. "the avatar moves on a trajectory i can't really control." levelReturn
  //     ran WHILE the stick was held, so a turn had ~40% of its authority.
  check('autolevel does not fight a held stick',
        DEFAULT_AUTHORITY.bankRate > DEFAULT_AUTHORITY.levelReturn * 2);
  let t2 = initialState({ phase: 'PILOT', pos: { x: 0, y: 60, z: 0 }, airspeed: 12 }, cfg);
  const y0 = t2.yaw;
  t2 = fly(t2, ['KeyD'], 240);            // two seconds of full right
  check(`a 2s turn moves the nose ${((t2.yaw - y0) * 57.3).toFixed(0)}deg (rails were ~60)`,
        (t2.yaw - y0) * 57.3 > 120);
  const banked = t2.bank;
  t2 = fly(t2, [], 240);
  check('hands off, the wings still return to level',
        Math.abs(t2.bank) < Math.abs(banked) * 0.15);

  // 4. "the leaf falling speed & period seems way too slow." The spec says
  //    2-3 m/s -- slower than a parachute -- and that is Mythos's call, so the
  //    default stands and the alternatives are one word away.
  check('the DEFAULT leaf is still the spec\'s 2-3 m/s',
        cfg.leaf.terminalV >= 2 && cfg.leaf.terminalV <= 3);
  for (const [name, preset] of Object.entries(LEAF_PRESETS)) {
    const c2 = makeConfig({ leaf: preset });
    check(`preset '${name}' builds and falls at ${c2.leaf.terminalV} m/s`,
          c2.leaf.terminalV === preset.terminalV && c2.leaf.period === preset.period);
  }
  const heavy = makeConfig({ leaf: LEAF_PRESETS.heavy });
  let h = initialState({ phase: 'PILOT', pos: { x: 0, y: 30, z: 0 }, airspeed: 12 }, heavy);
  h = bodyDown(h, { eventId: 'ev-f4' });
  let hn = 0; while (h.phase === 'LEAF' && hn++ < 99999) h = step(heavy, h, DT, { groundY: flatG });
  check(`heavy preset falls 30m in ${(hn * DT).toFixed(1)}s (spec preset takes ~12)`,
        hn * DT < 4);
  check('and it still LANDS as a ragdoll, no autoland', h.phase === 'RAGDOLL');
}


// LIVE RIGHTS: the sequencer sends each client its effective rights (`your-rights`) whenever a role changes
// (server.ts rightsFor over the door's roles record; that the answer reaches a client after a role write through the
// door is test/protocol/server-check.ts S1). Here: the agent and the browser consume that answer, and a midair withdrawal
// hands the agent to the leaf.
{
  const live = { type: 'your-rights', rights: { role: 'builder', gen: false, fly: false } };
  const { WorldAgent } = await import('../../mcpl/agent.ts');
  const ag: any = new WorldAgent({ url: noWorldUrl(), name: 'pilot', world: 'rights-bench' });
  ag.bodyBoneNames = ['Hip', 'Spine02', 'Head',
    'L_Wing_Upper', 'L_Wing_Upper_1', 'R_Wing_Upper', 'R_Wing_Upper_1',
    'L_Wing_Lower', 'R_Wing_Lower'];
  ag.myRights = { role: 'builder', gen: false, fly: true };
  ag.flight = initialState({ phase: 'PILOT', pos: { x: 0, y: 11.3, z: 0 }, wings: 'OPEN' }, makeConfig());
  check('with fly granted, the agent may fly', ag.flying.flightAllowed().ok);
  ag.flying.acceptEffectiveRights(live.rights, 'world');
  check('headless consumes effective rights and refuses the next action', !ag.flying.flightAllowed().ok);
  check('midair revocation hands the agent to the leaf', ag.flight.phase === 'LEAF', ag.flight.phase);
  const agSrc = readFileSync('mcpl/agent.ts', 'utf8');
  check("the agent's `your-rights` case installs the server's answer",
        /case "your-rights":[\s\S]{0,400}this\.flying\.acceptEffectiveRights\(msg\.rights/.test(agSrc));
  const netSrc = readFileSync('client/lib/net.js', 'utf8');
  check('browser consumes the server-folded effective-rights message',
        /case 'your-rights'/.test(netSrc) && /net\.myRights = msg\.rights/.test(netSrc));
  // (merged from flight-headless-test) the answer is whole, through the same path
  ag.flight = null; ag.loadBodyBones = async () => {};
  const yourRights = (rights: any) => ag.flying.acceptEffectiveRights(rights, 'world');
  yourRights({ role: 'owner', gen: true, fly: true });
  check('a later role change that keeps fly keeps flight', ag.flying.flightAllowed().ok && ag.myRights.role === 'owner', JSON.stringify(ag.myRights));
  yourRights({ role: 'owner', gen: true, fly: false });
  const why = ag.flying.flightAllowed().why ?? '';
  check('a withdrawal refuses, and says why in words a pilot can act on', !ag.flying.flightAllowed().ok && /grant|flight/i.test(why), why);
  yourRights({ role: 'builder', gen: true, fly: true }); yourRights({ role: 'builder', gen: true });
  check('an answer without fly is a withdrawal (absent is not "unchanged")', !ag.flying.flightAllowed().ok, JSON.stringify(ag.myRights));
}

// LEAF FORCES (merged from flight-headless-test): a broadside wing plate, synthetic; and, with the ragdoll's rig.json
// (MYTHOS_RIG_JSON, a host file), the wing bodies' share of the drag and their terminal speed against the chest's
{
  const { DEFAULT_LEAF_FORCE: L, terminalOf, leafForceFor } = await import('../../shared/leaf-force.js');
  const f = leafForceFor(L, { mass: 0.11, halfExtents: [0.017, 0.136, 0.096],
    vel: { x: 0, y: -6, z: 0 }, normal: { x: 0, y: 1, z: 0 }, right: { x: 1, y: 0, z: 0 } }, 0.4);
  check('a broadside wing feels lift-ward drag', f.force.y > 0, JSON.stringify(f.force));
  check('and a flutter torque, not just drag', Math.abs(f.torque.y) > 1e-6, JSON.stringify(f.torque));
  const RIG = process.env.MYTHOS_RIG_JSON;
  if (!RIG) S.na('leaf forces on the ragdoll\'s own bodies', 'set MYTHOS_RIG_JSON to the ragdoll\'s rig.json (a host file)');
  else {
    const rigJson = JSON.parse(readFileSync(RIG, 'utf8'));
    const wingBodies = rigJson.bodies.filter((b: any) => b.worldOnly);
    check(`the ragdoll has ${wingBodies.length} wing bodies to push on (12)`, wingBodies.length === 12);
    let area = 0, wingArea = 0;
    for (const b of rigJson.bodies) { const d = b.halfExtents.slice().sort((x: number, y: number) => x - y); const a = 4 * d[1] * d[2]; area += a; if (b.worldOnly) wingArea += a; }
    check(`wings are ${(100 * wingArea / area).toFixed(0)}% of the drag area (over half: why a wingless stand-in falls wrong)`, wingArea / area > 0.5);
    const tWing = terminalOf(L, wingBodies[0]), tChest = terminalOf(L, rigJson.bodies.find((b: any) => b.name === 'chest'));
    check(`a wing plate terminals at ${tWing.toFixed(1)} m/s, under a third of the chest's ${tChest.toFixed(1)}`, tWing < tChest / 3);
  }
}

// RED-FIRST REGRESSION: infrastructure flight events must never author resident chat.
// On ccb065c this deliberately fails: flightEvent() called verb("say", ...) (today it would be door/say).
{
  const { WorldAgent } = await import('../../mcpl/agent.ts');
  const ag: any = new WorldAgent({ url: noWorldUrl(), name: 'pilot', world: 'bench' });
  let authored = 0;
  // every way an agent writes: the door (requests, say included) and its say helper
  ag.door = async () => { authored++; return { ok: true }; };
  ag.say = async () => { authored++; return { ok: true }; };
  ag.flying.flightEvent({ kind: 'ground.landed', impactV: 0.5 });
  check('flight telemetry never authors resident say', authored === 0, `authored=${authored}`);
}
S.done();

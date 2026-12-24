/**
 * Live reach test — the solver driving REAL bone nodes on the shipped rigs,
 * frame after frame, with the target moving under it.
 *
 *   bun test/client/reach-live-test.ts
 *
 * The rigs are rig-load.mjs suiteRigs(): the skeletons the repo carries (claude, the DEFAULT body, among them) and a
 * VRM 0.x stand-in.
 *
 * test/shared/reach-test.ts checks the geometry and writes no bone. This one does: it
 * puts the produced quaternions onto a real three.js hierarchy built from each
 * shipped rig, calls updateMatrixWorld the way a frame would, and then asks
 * the HAND NODE where it ended up. That is the only question that matters, and
 * it is the one a scene graph can answer and arithmetic cannot.
 */

import { THREE, frameBody, frame } from '../fixtures/reach-frame-fixture.ts';
const { suiteRigs, makeAvatar } = await import('../../tools/assets/rig-load.mjs');
const { measureChain, solveChain } = await import('../../client/lib/avatar/reach-bone.js');
const { solveTwoBone, penetration, clipGuardNear, CONTACT } = await import('../../shared/reach.js');
const { mulberry32 } = await import('../../shared/rand.js');

let failures = 0;
const check = (label: string, ok: boolean, detail?: string) => {
  console.log(ok ? `  \x1b[32m✓\x1b[0m ${label}` : `  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`);
  if (!ok) failures++;
};

/** One frame: solve, write the two bones, refresh the graph. */
function step(chain: any, av: any, target: number[], pole: number[] | null) {
  const out: any = solveChain(chain, av, target, pole);
  if (!out.ok) return out;
  chain.nodes.upper.quaternion.set(out.upper[0], out.upper[1], out.upper[2], out.upper[3]);
  chain.nodes.lower.quaternion.set(out.lower[0], out.lower[1], out.lower[2], out.lower[3]);
  av.root.updateMatrixWorld(true);
  return out;
}
const handAt = (chain: any) => chain.nodes.end.getWorldPosition(new THREE.Vector3());
const D = (a: any, b: number[]) => a.distanceTo(new THREE.Vector3(b[0], b[1], b[2]));

const good = suiteRigs();
console.log(`\n${good.length} rigs`);

/** How many measurements each rig gave a block. A block's rows hold on every rig, so a rig that gave fewer than `floor`
 *  is named by `short` and fails the row it is part of: a skipped rig is a fault, never a smaller sample. */
function perRig() {
  const n = new Map<string, number>();
  return {
    took: (rig: any) => { n.set(rig.name, (n.get(rig.name) ?? 0) + 1); },
    short: (floor = 1) => good.filter((r: any) => (n.get(r.name) ?? 0) < floor).map((r: any) => `${r.name} ${n.get(r.name) ?? 0}`),
  };
}
const onEvery = (short: string[]) => short.length ? `; too few on ${short.join(", ")}` : "";

console.log("\na hand goes where it is sent");
{
  let worst = 0, n = 0;
  const ran = perRig();
  for (const rig of good) {
    const av = makeAvatar(rig.P, { realParent: rig.realParent, vrm0: rig.vrm0 });
    const chain: any = measureChain(av, "leftHand");
    if (!chain) continue;
    const sh = chain.nodes.upper.getWorldPosition(new THREE.Vector3());
    const reach = (chain.L1 + chain.L2) * 0.7;
    for (const dir of [[0, 0, 1], [0.6, 0.3, 0.7], [0.3, -0.7, 0.6]]) {
      const l = Math.hypot(...dir);
      const t = [sh.x + dir[0] / l * reach, sh.y + dir[1] / l * reach, sh.z + dir[2] / l * reach];
      const out: any = step(chain, av, t, null);
      if (!out.ok || out.res.bound.length) continue;
      worst = Math.max(worst, D(handAt(chain), t)); n++; ran.took(rig);
    }
  }
  check(`the HAND NODE lands on the target, on every rig (${n} reaches, <0.1mm)`, worst < 1e-4 && !ran.short().length,
    `worst ${(worst * 1000).toFixed(4)}mm${onEvery(ran.short())}`);
}

console.log("\nand it KEEPS going where it is sent (the moving target)");
{
  // the whole point of re-solving per frame: a target that moves is tracked,
  // not snapped to once
  let worst = 0, frames = 0, worstJump = 0, spike = 0, spikeRig = '';
  const ran = perRig();
  for (const rig of good) {
    const av = makeAvatar(rig.P, { realParent: rig.realParent, vrm0: rig.vrm0 });
    const chain: any = measureChain(av, "leftHand");
    if (!chain) continue;
    const sh = chain.nodes.upper.getWorldPosition(new THREE.Vector3());
    const reach = (chain.L1 + chain.L2) * 0.65;
    let pole: number[] | null = null;
    let prevElbow: THREE.Vector3 | null = null;
    const jumps: number[] = [];
    for (let f = 0; f < 240; f++) {
      // a point orbiting in front of the shoulder, one full turn over 4s
      const a = (f / 240) * Math.PI * 2;
      const t = [sh.x + Math.sin(a) * reach * 0.55, sh.y + Math.cos(a) * reach * 0.55, sh.z + reach * 0.75];
      const out: any = step(chain, av, t, pole);
      if (!out.ok) continue;
      pole = out.elbowOffset;
      if (!out.res.bound.length) { worst = Math.max(worst, D(handAt(chain), t)); frames++; ran.took(rig); }
      const elbow = chain.nodes.lower.getWorldPosition(new THREE.Vector3());
      if (prevElbow) jumps.push(elbow.distanceTo(prevElbow));
      prevElbow = elbow;
    }
    // Per RIG, not pooled: pooling makes one body's legitimately fast region
    // an outlier against a percentile set by the other rigs. Bodies differ
    // in proportion, so each is its own population.
    jumps.sort((a, b) => a - b);
    const p99r = jumps[Math.floor(jumps.length * 0.99)] || 1e-9;
    const mx = jumps[jumps.length - 1];
    worstJump = Math.max(worstJump, mx);
    if (mx / p99r > spike) { spike = mx / p99r; spikeRig = rig.name; }
  }
  check(`the hand stays on a moving target every frame, on every rig (${frames} frames, <0.1mm)`, worst < 1e-4 && !ran.short(120).length,
    `worst ${(worst * 1000).toFixed(4)}mm${onEvery(ran.short(120))}`);
  // Continuity, stated as the absence of a DISCONTINUITY rather than as a
  // speed limit.
  //
  // Honest scope: this proves the solver is SMOOTH, which is the property you
  // can see. It does NOT prove the pole hint earns its keep — mutation-tested
  // by feeding `null` every frame instead, and the result was just as smooth
  // (1.02x). The fallback pole is deterministic and continuous across the
  // reachable set; its one singularity is a target exactly along -forward,
  // which the frontal stop already refuses. The hint is kept because it costs
  // nothing and guards that case, not because anything here demonstrates it. The elbow legitimately swings fast when the arm is near full
  // extension — its position on the circle round the shoulder-hand axis is
  // ill-conditioned there, and on some rigs that reaches 5x the median frame
  // step. What a lost bend plane looks like is different in kind: one isolated
  // frame far outside the run of its neighbours. So compare the worst step to
  // the 99th percentile, which is what an absolute threshold would have hidden
  // (and would have been measuring my choice of orbit speed, not the solver).
  // ⚠ The check below is strict (spike <= 6). It was 1.11x before the elbow-side constraint went in, and ~66x on the
  // store's avatars, a real ~380mm snap during ORDINARY moving-target tracking. The committed skeletons are all T-pose
  // and keep it green; ammodoll with both arms turned 40° down into an A-pose (a test-only variant, 12-10) still snaps,
  // 7.33x and 294mm. That is the measured cost of making the side constraint hard, and it is the honest trade on the table:
  //     no constraint : smooth, 34% of elbows bend backwards
  //     hard constraint: 0 bend backwards, ~380mm elbow snaps while tracking
  // Neither is right. The snap is not a sampling artefact — refining the
  // swivel to convergence does not remove it — it is the feasible ARC itself
  // rotating until the nearest edge switches ends, so the pose crosses in one
  // step. Fixing it needs the arc edge chosen with continuity across frames,
  // which is the piece that is not built.
  check(`the elbow never SNAPS: worst step is no outlier (max/p99 ${spike.toFixed(2)}x on ${spikeRig})`,
    spike <= 6, `worst frame step overall ${(worstJump * 1000).toFixed(2)}mm`);
}

console.log("\nwith the body moving under it");
{
  // the torso turns (as a locomotion clip turns it) WHILE the target moves.
  // A reach that read its limits from the rest frame is correct here in the
  // first frame and drifts thereafter.
  let worst = 0, frames = 0;
  const ran = perRig();
  for (const rig of good) {
    const av = makeAvatar(rig.P, { realParent: rig.realParent, vrm0: rig.vrm0 });
    const chain: any = measureChain(av, "leftHand");
    if (!chain) continue;
    const chest = av.nodes.chest ?? av.nodes.spine;
    if (!chest) continue;
    let pole: number[] | null = null;
    for (let f = 0; f < 120; f++) {
      // drive the parent chain the way a clip would, and swing the whole body
      chest.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.sin(f / 12) * 0.5);
      av.root.rotation.y = f / 40;
      av.root.position.set(Math.sin(f / 30) * 2, 0, Math.cos(f / 30) * 2);
      av.root.updateMatrixWorld(true);

      const sh = chain.nodes.upper.getWorldPosition(new THREE.Vector3());
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(av.root.getWorldQuaternion(new THREE.Quaternion()));
      const reach = (chain.L1 + chain.L2) * 0.6;
      const t = [sh.x + fwd.x * reach, sh.y + reach * 0.2, sh.z + fwd.z * reach];
      const out: any = step(chain, av, t, pole);
      if (!out.ok) continue;
      pole = out.elbowOffset;
      if (!out.res.bound.length) { worst = Math.max(worst, D(handAt(chain), t)); frames++; ran.took(rig); }
    }
  }
  check(`the hand tracks while the torso turns and the body walks (${frames} frames, <0.1mm)`,
    worst < 1e-4, `worst ${(worst * 1000).toFixed(4)}mm`);
  check("...and that actually exercised the moving case, on every rig (80 of its 120 frames unbound)", !ran.short(80).length, `${frames} frames${onEvery(ran.short(80))}`);
}

console.log("\nthe limits hold on live bones");
{
  let violations = 0, tested = 0, reported = 0;
  const ran = perRig();
  for (const rig of good) {
    const av = makeAvatar(rig.P, { realParent: rig.realParent, vrm0: rig.vrm0 });
    const chain: any = measureChain(av, "leftHand");
    if (!chain) continue;
    const sh = chain.nodes.upper.getWorldPosition(new THREE.Vector3());
    const rnd = mulberry32(5);
    for (let i = 0; i < 200; i++) {
      const t = [sh.x + (rnd() - 0.5) * 1.5, sh.y + (rnd() - 0.5) * 1.5, sh.z + (rnd() - 0.5) * 1.5];
      const out: any = step(chain, av, t, null);
      if (!out.ok) continue;
      tested++; ran.took(rig);
      if (out.res.bound.length) reported++;
      // the invariant a scene graph can check: the bones never grow
      const elbow = chain.nodes.lower.getWorldPosition(new THREE.Vector3());
      const hand = handAt(chain);
      const shoulder = chain.nodes.upper.getWorldPosition(new THREE.Vector3());
      if (Math.abs(shoulder.distanceTo(elbow) - chain.L1) > 1e-5) violations++;
      if (Math.abs(elbow.distanceTo(hand) - chain.L2) > 1e-5) violations++;
    }
  }
  check(`no bone ever changes length on a live rig, on every rig (${tested} solves)`, violations === 0 && !ran.short(100).length, `${violations}${onEvery(ran.short(100))}`);
  check(`out-of-range targets are reported, not faked (${reported} bound)`, reported > 0);
}

console.log("\nthe shoulder's stops bind on live bones");
{
  let bound = 0, n = 0, worstFwd = 1, worstCone = 1, worstRest = 1;
  const bare = perRig(), live = perRig();   // per rig: bare solves (400 tried) and live reaches
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const rig of good) {
    const av = makeAvatar(rig.P, { realParent: rig.realParent, vrm0: rig.vrm0 });
    const chain: any = measureChain(av, "leftHand");
    if (!chain) continue;
    const sh = chain.nodes.upper.getWorldPosition(new THREE.Vector3()), R = chain.L1 + chain.L2;
    const back: any = step(chain, av, [0, 1, 2].map((k) => sh.getComponent(k) - chain.fwd[k] * R * 0.95), null);
    if (back.ok && back.res.bound.length) bound++;
    const rnd = mulberry32(99);
    for (let i = 0; i < 400; i++) {
      const t = [sh.x + (rnd() - 0.5) * 2, sh.y + (rnd() - 0.5) * 2, sh.z + (rnd() - 0.5) * 2];
      const b: any = solveTwoBone({ root: sh.toArray(), target: t, L1: chain.L1, L2: chain.L2, pole: chain.dRestU, fwd: chain.fwd,
        coneAxis: chain.coneAxis, limits: { coneHalf: chain.lim.coneHalf, behind: chain.lim.behind, maxFlex: chain.lim.maxFlex } });
      if (b.ok) { bare.took(rig); worstRest = Math.min(worstRest, dot(b.upper, chain.coneAxis)); }
      const out: any = step(chain, av, t, null);
      if (!out.ok) continue;
      n++; live.took(rig);
      const u = chain.nodes.lower.getWorldPosition(new THREE.Vector3()).sub(sh).normalize().toArray();
      worstFwd = Math.min(worstFwd, dot(u, chain.fwd)); worstCone = Math.min(worstCone, dot(u, chain.coneAxis));
    }
  }
  check(`reaching straight out the back binds a stop on every rig (${bound}/${good.length})`, bound === good.length);
  check("no reach puts the upper arm further back than the 65° stop", worstFwd >= -Math.sin(65 * Math.PI / 180) - 1e-6, `worst forward component ${worstFwd.toFixed(6)}`);
  check("with no adduction to widen it, the solver keeps the upper arm inside the 85° cone, on every rig (over 300 of 400 solved)",
    worstRest >= Math.cos(85 * Math.PI / 180) - 1e-6 && !bare.short(301).length, `worst cone dot ${worstRest.toFixed(6)}${onEvery(bare.short(301))}`);
  check("no reach leaves the shoulder cone at its widest (135° across the body), on every rig (over 300 of 400 reached)",
    worstCone >= Math.cos(135 * Math.PI / 180) - 1e-6 && !live.short(301).length, `worst cone dot ${worstCone.toFixed(6)}; ${n} reaches${onEvery(live.short(301))}`);
}

console.log("\nnot through your own body");
{
  // antra, looking at it: "heavy self-intersection, arms passing through torso".
  // Targets across the body are what provoke it — reaching the LEFT hand at
  // points on the RIGHT side drags the forearm through the chest.
  //
  // Baseline first, with the guards switched off, so the improvement is
  // measured against a number and not against an impression.
  let before = 0, after = 0, worstAfter = 0, cases = 0, cleared = 0, gapWorst = 0;
  const ran = perRig();   // a rig with no guards measures nothing here, and fails the first row
  for (const rig of good) {
    const av = makeAvatar(rig.P, { realParent: rig.realParent, vrm0: rig.vrm0 });
    const chain: any = measureChain(av, "leftHand");
    if (!chain?.guards?.length) continue;
    const sh = chain.nodes.upper.getWorldPosition(new THREE.Vector3());
    const R = (chain.L1 + chain.L2);
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2;
      // a ring across the front of the torso, well inside arm's length —
      // squarely in the region where the elbow wants to be inside the chest
      const t = [sh.x - R * 0.55 + Math.cos(a) * R * 0.3,
                 sh.y + Math.sin(a) * R * 0.35,
                 sh.z + R * 0.22];
      // rebuild the live guard list the way solveChain does
      const guards = (chain.guards ?? []).map((g: any) => ({
        a: g.na.getWorldPosition(new THREE.Vector3()).toArray(),
        b: g.nb.getWorldPosition(new THREE.Vector3()).toArray(), r: g.r,
        ...(g.warpK ? { warp: { r: chain.right, u: chain.up, f: chain.fwd, k: g.warpK } } : {}),
      })).flatMap((g: any) => clipGuardNear(g, t, g.r + chain.rLower * CONTACT));
      const naive: any = solveTwoBone({
        root: sh.toArray(), target: t, L1: chain.L1, L2: chain.L2,
        pole: chain.dRestU, fwd: chain.fwd, coneAxis: chain.coneAxis,
        limits: { coneHalf: chain.lim.coneHalf, behind: chain.lim.behind, maxFlex: chain.lim.maxFlex },
      });
      if (!naive.ok) continue;
      cases++;
      before += penetration(sh.toArray(), naive.elbow, naive.hand, chain.rUpper, chain.rLower, guards);

      const out: any = step(chain, av, t, null);
      if (!out.ok) continue;
      const pen = penetration(sh.toArray(), chain.nodes.lower.getWorldPosition(new THREE.Vector3()).toArray(), handAt(chain).toArray(),
        chain.rUpper, chain.rLower, guards);
      after += pen; worstAfter = Math.max(worstAfter, pen); ran.took(rig);
      if (pen <= 0) cleared++;
      if (!out.res.bound.length) gapWorst = Math.max(gapWorst, D(handAt(chain), t));
    }
  }
  const drop = before > 0 ? (1 - after / before) : 0;
  console.log(`  ${cases} across-body targets: penetration ${(before * 100).toFixed(1)}cm -> ${(after * 100).toFixed(1)}cm total`);
  check(`the baseline actually penetrated (else this proves nothing), and every rig was measured (50 of its 60 targets)`,
    before > 0.05 && !ran.short(50).length, `${before.toFixed(4)}m${onEvery(ran.short(50))}`);
  check(`self-intersection drops by >90% (${(drop * 100).toFixed(1)}%)`, drop > 0.9);
  check(`most targets come out completely clear (${cleared}/${cases})`, cleared / Math.max(1, cases) >= 0.99);
  check(`worst remaining overlap is small (${(worstAfter * 1000).toFixed(1)}mm)`, worstAfter < 0.002);
  check(`and the hand still lands on target (${(gapWorst * 1000).toFixed(3)}mm)`, gapWorst < 1e-4);
}

console.log("\nself-touch does not hunt");
{
  // antra, reaching for their own shoulder: "enter endless oscillations ...
  // pretty close to success". The elbow flipped between adjacent swivel steps
  // on up to 54 frames out of 54.
  //
  // Cause: the solve was fed its own previous elbow as the pole hint, so it
  // depended on its own output, and the discrete swivel search gave that loop
  // something to bounce between. A static body reaching a static point must
  // produce the SAME arm every frame — an oscillator needs state, so the
  // solver keeps none. This test exists because a user found this and the
  // suite did not.
  let worstFlips = 0, worstRig = '', tested = 0;
  for (const rig of good) {
    const av = makeAvatar(rig.P, { realParent: rig.realParent, vrm0: rig.vrm0 });
    const chain: any = measureChain(av, "rightHand");
    if (!chain) continue;
    // a point just off the LEFT upper arm — anchored on a bone that is also
    // one of this arm's own guards, which is what made it unsatisfiable
    const lu = av.nodes.leftUpperArm.getWorldPosition(new THREE.Vector3());
    const target = [lu.x + 0.03, lu.y + 0.04, lu.z + 0.02];
    const seen: number[] = [];
    // Feed the elbow back in as the caller used to. That is the loop that
    // oscillated, so the test has to CLOSE it — passing null here would be a
    // check that cannot see the bug it was written for (it passed against the
    // reintroduced bug on the first attempt, which is how this was caught).
    // Only the pole hint is fed back: no lastGap/lastSwivel, so reach.js's held-elbow and
    // held-swivel branches don't run here (this target is never reached anyway).
    let pole: number[] | null = null;
    for (let f = 0; f < 60; f++) {
      const out: any = step(chain, av, target, pole);
      if (!out.ok) break;
      pole = out.elbowOffset;
      seen.push(Math.round((out.swivel ?? 0) * 1e6));
    }
    if (seen.length < 30) continue;
    tested++;
    const settled = seen.slice(5);
    const flips = settled.filter((v, i) => i > 0 && v !== settled[i - 1]).length;
    if (flips > worstFlips) { worstFlips = flips; worstRig = rig.name; }
  }
  check(`a static self-touch settles on ONE arm and stays there (${tested} rigs, worst ${worstFlips} flips${worstRig ? ` on ${worstRig}` : ''})`,
    worstFlips === 0);
  check("...and it actually ran on every rig", tested === good.length, `${tested} of ${good.length}`);
}

console.log("\nelbows bend the way elbows bend (where that is knowable)");
{
  // The chord proxy is only valid for an un-adducted arm — reach across your
  // chest and the elbow legitimately sits in front of the chord. So this
  // measures exactly the population the solver claims to police, and no more.
  let inverted = 0, checked = 0, skipped = 0;
  const ran = perRig();
  for (const rig of good) {
    const av = makeAvatar(rig.P, { realParent: rig.realParent, vrm0: rig.vrm0 });
    const chain: any = measureChain(av, "rightHand");
    if (!chain) continue;
    for (let yi = 0; yi < 8; yi++) {
      av.root.rotation.y = (yi / 8) * Math.PI * 2;
      av.root.updateMatrixWorld(true);
      const q = av.root.getWorldQuaternion(new THREE.Quaternion());
      const fwd = new THREE.Vector3(...chain.fwd).applyQuaternion(q);
      const inward = new THREE.Vector3(...chain.inward).applyQuaternion(q);
      const sh = chain.nodes.upper.getWorldPosition(new THREE.Vector3());
      const R = chain.L1 + chain.L2;
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const dir = new THREE.Vector3(Math.cos(a), Math.sin(a) * 0.6, 0.5)
          .applyQuaternion(q).normalize();
        if (dir.dot(inward) >= 0.3) { skipped++; continue; }   // adducted: proxy invalid
        const t = sh.clone().addScaledVector(dir, R * 0.6).toArray();
        const out: any = step(chain, av, t, null);
        if (!out.ok) continue;
        checked++; ran.took(rig);
        const elbow = chain.nodes.lower.getWorldPosition(new THREE.Vector3());
        const chord = handAt(chain).sub(sh);
        if (chord.lengthSq() < 1e-8) continue;
        chord.normalize();
        const e = elbow.clone().sub(sh);
        const perp = e.clone().addScaledVector(chord, -e.dot(chord));
        if (perp.length() < 1e-4) continue;                    // straight: no bend
        if (perp.dot(fwd) > 1e-4) inverted++;
      }
    }
  }
  // ⚠ The check below is strict (0 inversions), and green on the committed skeletons. Before the elbow-side constraint,
  // 440 of 1296 elbows bent backwards where the rule is measurable, almost certainly the artefact antra reported ("the
  // elbow slowly inverts into an unnatural position"). The constraint's cost is the snap above. Other fixes cost more:
  //
  //   - scoring the wrong side as a flat penalty in the swivel search: 0
  //     inversions, but the winning swivel then HOPS between 10° steps as the
  //     body turns and the elbow snaps across at 14x the normal frame step —
  //     the same artefact by another route.
  //   - making that cost a continuous ramp instead of a step: identical 14x.
  //     The cost being smooth does not help, because the SEARCH is discrete;
  //     the argmin over 10° samples jumps whenever two candidates swap rank.
  //
  // The real fix is to solve the swivel continuously — refine around the best
  // sample rather than return one of them — so the output moves as smoothly as
  // the objective does.
  check(`no elbow bends backwards where the rule applies (${inverted}/${checked}, ${skipped} adducted and skipped)`,
    inverted === 0);
  check("...and the sweep actually ran, on every rig (50 solves)", !ran.short(50).length, `${checked} solves${onEvery(ran.short(50))}`);
}

console.log("\nthe forearm, crossing the body");
{
  // The bug antra can see and the harness could not, until it learned that VRM0
  // rigs (six of the store's fourteen avatars) sit a half-turn from the root.
  //
  // Reaching the opposite hip drags the forearm across the torso. The upper
  // bone is pushed clear (that works); the swivel search scores the forearm too (penetration, shared/reach.js),
  // but its path is fixed once the elbow is placed, so it still crosses through the body.
  // Measured against the browser before this test existed: orion forearm 57mm
  // from the spine column where 162mm is required — and the headless numbers
  // now agree (48/55/123 vs the browser's 4/57/147).
  const segDist = (p1: any, q1: any, p2: any, q2: any) => {
    const d1 = q1.clone().sub(p1), d2 = q2.clone().sub(p2), r = p1.clone().sub(p2);
    const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r); let s: number, t: number;
    if (a <= 1e-12 && e <= 1e-12) return p1.distanceTo(p2);
    if (a <= 1e-12) { s = 0; t = Math.max(0, Math.min(1, f / e)); }
    else { const c = d1.dot(r);
      if (e <= 1e-12) { t = 0; s = Math.max(0, Math.min(1, -c / a)); }
      else { const b = d1.dot(d2), den = a * e - b * b;
        s = den > 1e-12 ? Math.max(0, Math.min(1, (b * f - c * e) / den)) : 0;
        t = (b * s + f) / e;
        if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -c / a)); }
        else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (b - c) / a)); } } }
    return p1.clone().addScaledVector(d1, s).distanceTo(p2.clone().addScaledVector(d2, t));
  };
  let worstDeficitMM = 0, worstRig = '', tested = 0;
  for (const rig of good) {
    const av = makeAvatar(rig.P, { realParent: rig.realParent, vrm0: rig.vrm0 });
    const chain: any = measureChain(av, 'rightHand');
    if (!chain || !av.nodes.leftUpperLeg || !av.nodes.rightUpperLeg) continue;
    const at = (n: string) => av.nodes[n]?.getWorldPosition(new THREE.Vector3());
    const sh = at('rightUpperArm');
    const lat = at('leftUpperLeg').clone().sub(at('rightUpperLeg')).normalize();
    const target = at('leftUpperLeg').clone().addScaledVector(lat, 0.09);
    const out: any = step(chain, av, target.toArray(), null);
    if (!out.ok) continue;
    tested++;
    const el = at('rightLowerArm'), hd = at('rightHand');
    for (const g of chain.guards ?? []) {
      const A = g.na.getWorldPosition(new THREE.Vector3());
      const B = g.nb.getWorldPosition(new THREE.Vector3());
      const req = g.r + chain.rLower * CONTACT;
      const d = segDist(el, hd, A, B);
      // the guard nearest the TARGET is clipped on purpose — the hand has to
      // arrive somewhere — so only count the torso the hand is not reaching for
      if (segDist(target, target, A, B) < req) continue;
      const deficit = (req - d) * 1000;
      if (deficit > worstDeficitMM) { worstDeficitMM = deficit; worstRig = rig.name; }
    }
  }
  console.log(`  ${tested} rigs, worst forearm shortfall ${worstDeficitMM.toFixed(0)}mm on ${worstRig || '-'}`);
  // ⚠ RATCHET at the measured value. This is the open bug, not a pass: the
  // forearm crosses through the torso because its path is fixed once the
  // elbow is placed. Lower this number when that is fixed; it exists so the
  // number cannot quietly grow while the fix is pending.
  check(`forearm-through-torso does not worsen (${worstDeficitMM.toFixed(0)}mm)`, worstDeficitMM <= 45);
  check('...and it actually ran', tested === good.length, `${tested} of ${good.length}`);
}

console.log("\ntouching with the palm, not the back of the hand");
{
  // Position IK says nothing about how a hand is turned, so before this a hand
  // arrived at a shoulder back-first as often as not — measured in the browser
  // at 148° off for shoulder_l and upper_back, which is very nearly inside-out.
  //
  // No mesh here, so no derived surface normals: the normal is synthesised
  // (pointing from the target back toward the shoulder, i.e. the hand meets it
  // head-on), which exercises the same machinery — forearm pronation first,
  // then a clamped wrist.
  let worstOff = 0, worstRig = '', tested = 0, sumBefore = 0, sumAfter = 0;
  const ran = perRig();
  for (const rig of good) {
    const av = makeAvatar(rig.P, { realParent: rig.realParent, vrm0: rig.vrm0 });
    const chain: any = measureChain(av, 'rightHand');
    if (!chain?.restQ?.qH || !chain.palmRest) continue;
    const at = (n: string) => av.nodes[n]?.getWorldPosition(new THREE.Vector3());
    const sh = at('rightUpperArm');
    const R = chain.L1 + chain.L2;
    const qH0 = new THREE.Quaternion(...chain.restQ.qH);
    const aPalm = new THREE.Vector3(...chain.palmRest).applyQuaternion(qH0.clone().invert());
    // world-space palm direction, to compare against a world-space want
    const palmNow = () => aPalm.clone().applyQuaternion(
      chain.nodes.end.getWorldQuaternion(new THREE.Quaternion()));
    for (let i = 0; i < 6; i++) {
      // ⚠ TURN THE BODY. The palm target arrives as a WORLD direction while
      // everything else is in the root's frame, and those two agree exactly
      // when the yaw is zero — which is the only case this test used to run,
      // so it passed happily while a turned avatar put the BACK of its hand on
      // whatever it touched. antra: "the orientation of the palm changes as i
      // turn the avatar."
      av.root.rotation.y = (i / 6) * Math.PI * 2;
      av.root.updateMatrixWorld(true);
      const q = av.root.getWorldQuaternion(new THREE.Quaternion());
      const sh2 = at('rightUpperArm');
      const a = (i / 6) * Math.PI * 2;
      const dir = new THREE.Vector3(Math.cos(a) * 0.6, Math.sin(a) * 0.5, 0.7).normalize().applyQuaternion(q);
      const target = sh2.clone().addScaledVector(dir, R * 0.6);
      const want = dir.clone().negate();          // meet the surface head-on

      let out: any = solveChain(chain, av, target.toArray(), null);
      if (!out.ok) continue;
      chain.nodes.upper.quaternion.set(...out.upper as any);
      chain.nodes.lower.quaternion.set(...out.lower as any);
      av.root.updateMatrixWorld(true);
      const before = Math.acos(Math.max(-1, Math.min(1, palmNow().dot(want)))) * 180 / Math.PI;

      out = solveChain(chain, av, target.toArray(), null, { palm: { dir: want.toArray() } });
      if (!out.ok || !out.hand) continue;
      chain.nodes.upper.quaternion.set(...out.upper as any);
      chain.nodes.lower.quaternion.set(...out.lower as any);
      chain.nodes.end.quaternion.set(...out.hand as any);
      av.root.updateMatrixWorld(true);
      const after = Math.acos(Math.max(-1, Math.min(1, palmNow().dot(want)))) * 180 / Math.PI;

      tested++; ran.took(rig); sumBefore += before; sumAfter += after;
      if (after > worstOff) { worstOff = after; worstRig = rig.name; }
    }
  }
  const mb = sumBefore / Math.max(1, tested), ma = sumAfter / Math.max(1, tested);
  console.log(`  ${tested} reaches: palm off-target ${mb.toFixed(0)}° -> ${ma.toFixed(0)}° mean, worst ${worstOff.toFixed(0)}° on ${worstRig}`);
  check(`the palm turns to face what it touches (mean ${mb.toFixed(0)}° -> ${ma.toFixed(0)}°)`, ma < mb / 2);
  check('...and it ran on every rig (3 of its 6 turns)', !ran.short(3).length, `${tested} reaches${onEvery(ran.short(3))}`);
}

console.log("\ncontinuity from frame to frame, through Avatar's own reach");
{
  const at = (n: any) => n.getWorldPosition(new THREE.Vector3());
  let maxJump = 0, maxGap = 0, maxTwist = 0, flips = 0, maxWristStep = 0, maxWristAngle = 0;
  const followed = perRig(), twisted = perRig(), turns: string[] = [];   // per rig: limb × reach runs whose hand followed the target; palm sweeps whose forearm turned past 90°
  for (const rig of good) {
    for (const limb of ['leftHand', 'rightHand']) for (const fraction of [0.6, 0.95, 0.995]) {
      const av = frameBody(rig), ch = av._measureChain(limb);
      const base = at(ch.nodes.upper).addScaledVector(new THREE.Vector3(...ch.dRestU), (ch.L1 + ch.L2) * fraction);
      let f = 0, last: any = null, travel = 0, lastHand: any = null;
      const target = () => [base.x, base.y, base.z + 0.002 * Math.sin(f / 9)];
      av.setReach(limb, target);
      for (f = 0; f < 240; f++) {
        frame(av, f);
        const el = at(ch.nodes.lower), hand = at(ch.nodes.end);
        // the endpoint measured on the hand node, not the gap the solver reports about itself
        if (last && f > 60) { maxJump = Math.max(maxJump, el.distanceTo(last)); maxGap = Math.max(maxGap, D(hand, target())); travel += hand.distanceTo(lastHand); }
        last = el; lastHand = hand;
      }
      if (travel > 0.01) followed.took(rig);   // the target travels ~25 mm after frame 60
    }
    const front = (ch: any) => at(ch.nodes.upper).add(new THREE.Vector3(0, -0.1, (ch.L1 + ch.L2) * 0.6)).toArray();
    {
      const av = frameBody(rig), ch = av._measureChain('rightHand'), pos = front(ch);
      let want = [0, 0, 1], last: any = null, settled: any = null, turned = 0;   // how far the forearm turned from its settled pose
      av.setReach('rightHand', () => ({ pos, normal: want }));
      // the forearm the sweep turns about, measured once the reach has blended in (60 frames), not at rest
      for (let f = 0; f < 60; f++) frame(av, f);
      const axis = at(ch.nodes.end).sub(at(ch.nodes.lower)).normalize();
      const perp = new THREE.Vector3(0, 1, 0).projectOnPlane(axis).normalize();
      for (let f = 0; f < 300; f++) {
        want = perp.clone().applyAxisAngle(axis, Math.max(0, f - 60) * 2 * Math.PI / 240).toArray();
        for (const n of Object.values(av.nodes) as any[]) n.quaternion.identity();
        av.nodes.chest.rotation.x = 0.02 * Math.sin(f / 9); av.root.updateMatrixWorld(true);
        av._applyReach(1 / 60, f * 1000 / 60); av.root.updateMatrixWorld(true);
        const q = ch.nodes.lower.quaternion.clone();
        if (f === 60) settled = q;
        if (last && f > 60) { const d = q.angleTo(last) * 180 / Math.PI; maxTwist = Math.max(maxTwist, d); if (d > 20) flips++; turned = Math.max(turned, q.angleTo(settled) * 180 / Math.PI); }
        last = q;
      }
      if (turned > 90) twisted.took(rig);   // a forearm that never solved or never turned measures no flip
      turns.push(`${rig.name} ${turned.toFixed(0)}°`);
    }
    {
      const av = frameBody(rig), ch = av._measureChain('rightHand'), pos = front(ch);
      let f = 0, previous: any = null;
      av.setReach('rightHand', () => ({ pos, normal: f < 100 ? [0, 0, 1] : [0, 0, -1] }));
      for (f = 0; f < 180; f++) {
        frame(av, f);
        const q = ch.nodes.end.quaternion.clone();
        if (previous && f > 60) maxWristStep = Math.max(maxWristStep, q.angleTo(previous) * 180 / Math.PI);
        maxWristAngle = Math.max(maxWristAngle, q.angleTo(new THREE.Quaternion()) * 180 / Math.PI);
        previous = q;
      }
    }
  }
  check(`lateral bend basis crossing does not snap the elbow (worst ${(maxJump * 1000).toFixed(2)}mm)`, maxJump < 0.005);
  check('continuity preserves the endpoint, and the hand followed the moving target on every rig (both hands, 3 reaches)',
    maxGap < 1e-4 && !followed.short(6).length, `${maxGap}${onEvery(followed.short(6))}`);
  check(`palm twist turns through its antipode without a flip, on every rig (worst ${maxTwist.toFixed(1)}°/frame)`, maxTwist < 5 && flips === 0 && !twisted.short().length,
    `${flips} flips; forearm turned ${turns.join(", ")}`);
  check('wrist orientation changes stay bounded in time and range', maxWristStep < 3.01 && maxWristAngle < 50.01, `step ${maxWristStep.toFixed(2)}°, angle ${maxWristAngle.toFixed(1)}°`);
}

console.log(failures ? `\n\x1b[31m${failures} failed\x1b[0m\n` : "\n\x1b[32mall passed\x1b[0m\n");
process.exit(failures ? 1 : 0);

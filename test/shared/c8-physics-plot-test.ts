// Components C-8 tests: physics-volume widening (gravity/launch/affects/jump), wind,
// @world.surface:<k> + 10 built-in presets, physics.random fair die + restitution, and Guest plot sandbox.

import { worldOf, request } from "../../shared/protocol/authority.js";
import { gravityAt, launchAt } from "../../shared/zone.js";
import { windAt, applyWindToBody } from "../../shared/wind.js";
import { BUILTIN_SURFACE_NAMES, resolveSurface, surfaceOf, fairDieSpin } from "../../shared/surface.js";
import { createWorld } from "../../shared/eidosim.js";
import { clampPlotReach, sweepEmptyPlotCreators } from "../../shared/plot.js";
import { worldT } from "../../shared/protocol/authority/math.js";

let passed = 0, failed = 0;
async function T(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (e: any) {
    failed++;
    console.error(`FAIL ${name}: ${e?.stack ?? e}`);
  }
}
function eq(a: any, b: any, msg = "") {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(`${msg ? msg + ": " : ""}expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
  }
}
function ok(cond: any, msg = "assertion failed") {
  if (!cond) throw new Error(msg);
}
function near(a: number, b: number, eps = 1e-3, msg = "") {
  if (!(Math.abs(a - b) <= eps)) {
    throw new Error(`${msg ? msg + ": " : ""}expected ${a} ≈ ${b} (±${eps})`);
  }
}

const OWNER = "u-aaaaaaaaaaaaaaaaaaaa";
const BUILDER = "u-bbbbbbbbbbbbbbbbbbbb";
const GUEST_A = "u-cccccccccccccccccccc";
const GUEST_B = "u-dddddddddddddddddddd";

const fakeCustody = {
  operator: () => "ed25519:" + Buffer.alloc(32, 1).toString("base64url"),
  sequencer: () => "ed25519:" + Buffer.alloc(32, 2).toString("base64url"),
};

function makeWorld(clock = { t: 1_700_000_000_000 }) {
  const w = worldOf({ name: "c8-test", entries: [], now: () => clock.t, custody: fakeCustody, writeLine: () => {}, writeMod: () => {} });
  const r = request(w, OWNER, "create-world", { title: "C8 Test" });
  ok(r.ok, `create-world failed: ${JSON.stringify(r)}`);
  // Default role basic (no build permission); grant BUILDER builder role
  const g0 = request(w, OWNER, "set", { id: "@world", component: "default-role", value: { role: "basic" } });
  ok(g0.ok, `set default-role basic failed: ${JSON.stringify(g0)}`);
  const g1 = request(w, OWNER, "set", { id: "@world", component: `roles:${BUILDER}`, value: { role: "builder" } });
  ok(g1.ok, `grant builder failed: ${JSON.stringify(g1)}`);
  return { w, clock };
}

function mk(w: any, actor: string, args: any): string {
  const r = request(w, actor, "create", args);
  ok(r.ok, `create failed: ${JSON.stringify(r)}`);
  return r.refs[0].id;
}

await T("1. Per-channel physics-volume inward point gravity, 0-G, jump: 0, and launch pad (||v|| <= 60 enforced)", () => {
  const { w } = makeWorld();

  // Point-gravity planet affecting only bodies (gravity > 0 pulls inward toward center [10, 0, 0])
  mk(w, OWNER, {
    at: [10, 0, 0],
    components: {
      zone: { shape: "sphere", radius: 6, priority: 1 },
      "physics-volume": { affects: ["bodies"], gravity: 1, gravityMode: "point", alignUp: true, jump: 0 },
    },
  });

  // 0-G chamber affecting things & bodies
  mk(w, OWNER, {
    at: [-10, 2, 0],
    components: {
      zone: { shape: "box", size: [4, 4, 4], priority: 2 },
      "physics-volume": { gravity: 0 },
    },
  });

  // Launch pad at [0, 0, 10]
  mk(w, OWNER, {
    at: [0, 0, 10],
    components: {
      zone: { shape: "box", size: [2, 2, 2], priority: 1 },
      "physics-volume": { affects: ["bodies"], launch: [0, 18, 6] },
    },
  });

  // ||launch|| > 60 must be refused with bounds
  const rBad = request(w, OWNER, "create", {
    at: [0, 0, 20],
    components: {
      zone: { shape: "box", size: [2, 2, 2] },
      "physics-volume": { launch: [40, 50, 0] }, // ||v|| ≈ 64.03 > 60
    },
  });
  eq(rBad.ok, false);
  eq(rBad.refused.code, "bounds", "||launch|| > 60 must refuse bounds");

  const st = w.state();
  // Inside planet-vol at [14, 0, 0]: bodies pulled inward along -X toward [10, 0, 0] with jump: 0, alignUp: true
  const gBody = gravityAt(st, [14, 0, 0], "bodies");
  near(gBody.vec[0], -16, 1e-3, "point gravity pulls inward (-X)");
  near(gBody.vec[1], 0, 1e-3);
  near(gBody.vec[2], 0, 1e-3);
  eq(gBody.alignUp, true);
  eq(gBody.jump, 0);

  // Things channel is unaffected by planet-vol (affects: ["bodies"]) -> standard -9.81 Y
  const gThing = gravityAt(st, [14, 0, 0], "things");
  near(gThing.vec[0], 0, 1e-3);
  near(gThing.vec[1], -9.81, 1e-3, "things channel keeps default -9.81 gravity");

  // Inside 0-G chamber: both channels get [0, 0, 0]
  const gZero = gravityAt(st, [-10, 2, 0], "things");
  eq(gZero.vec.map((x) => Math.abs(x) < 1e-9 ? 0 : x), [0, 0, 0]);

  // Launch pad returns vector inside zone and null outside
  const L = launchAt(st, [0, 0, 10], 0, { channel: "bodies" });
  ok(L !== null, "launchAt should trigger inside jump-pad");
  near(L!.velocity[1], 18, 1e-3);
  near(L!.velocity[2], 6, 1e-3);
  eq(launchAt(st, [0, 0, 10], 0, { channel: "things" }), null, "launch pad affects bodies only");
  eq(launchAt(st, [50, 0, 50], 0, { channel: "bodies" }), null, "outside launch pad is null");
});

await T("2. wind (@world + local additive zone) evaluates via windAt & leaves resting crates asleep; @world.surface:<k> + 10 presets + fair-die & bounce", () => {
  const { w } = makeWorld();

  // Set @world.wind (steady +X, gust 0 so exact values are easy to verify)
  const rw1 = request(w, OWNER, "set", {
    id: "@world",
    component: "wind",
    value: { direction: [1, 0, 0], speed: 5, gust: 0, pushes: true },
  });
  ok(rw1.ok, `@world.wind failed: ${JSON.stringify(rw1)}`);

  // Local additive updraft zone at [0, 2, 0]
  mk(w, OWNER, {
    at: [0, 2, 0],
    components: {
      zone: { shape: "box", size: [4, 4, 4], priority: 1 },
      wind: { direction: [0, 1, 0], speed: 8, gust: 0, add: true, pushes: true },
    },
  });

  const st = w.state();
  const wOut = windAt(st, [20, 2, 0], 1000);
  near(wOut.velocity[0], 5, 1e-3);
  near(wOut.velocity[1], 0, 1e-3);
  eq(wOut.pushes, true);

  const wIn = windAt(st, [0, 2, 0], 1000);
  near(wIn.velocity[0], 5, 1e-3, "additive zone preserves @world X wind");
  near(wIn.velocity[1], 8, 1e-3, "additive zone adds local Y updraft");

  // Resting dynamic crate stays asleep under wind!
  const restingCrate = { static: false, awake: false, resting: true, v: [0, 0, 0] };
  eq(applyWindToBody(restingCrate, wIn, 0.1), false, "wind must never wake resting crate");
  eq(restingCrate.awake, false);
  eq(restingCrate.v, [0, 0, 0]);

  // Awake flying body IS pushed by wind
  const flyingLeaf = { static: false, awake: true, resting: false, v: [0, 0, 0] };
  eq(applyWindToBody(flyingLeaf, wIn, 0.1), true);
  ok(flyingLeaf.v[0] > 0 && flyingLeaf.v[1] > 0, "awake body receives wind velocity");

  // 10 built-in surface presets + custom @world.surface:<k>
  eq(BUILTIN_SURFACE_NAMES.length, 10);
  for (const name of ["wood", "stone", "metal", "ice", "rubber", "grass", "sand", "mud", "glass", "bounce"]) {
    const s = resolveSurface(st, name);
    ok(s && typeof s.friction === "number" && typeof s.bounce === "number" && typeof s.density === "number", `preset ${name} missing`);
  }
  const rs = request(w, OWNER, "set", {
    id: "@world",
    component: "surface:trampoline",
    value: { friction: 0.9, bounce: 0.95, density: 500, sound: "rubber" },
  });
  ok(rs.ok, `@world.surface:trampoline failed: ${JSON.stringify(rs)}`);

  const ballId = mk(w, OWNER, {
    at: [0, 1, 0],
    components: {
      mesh: { shape: "sphere", size: [0.5, 0.5, 0.5] },
      physics: { kind: "dynamic", surface: "trampoline", random: true },
    },
  });
  const surf = surfaceOf(w.state(), ballId);
  ok(surf !== null);
  near(surf!.friction, 0.9);
  near(surf!.bounce, 0.95);
  near(surf!.density, 500);

  // Fair die spin is deterministic and non-zero across all 3 axes
  const spinA = fairDieSpin("die-1:roll-1");
  const spinB = fairDieSpin("die-1:roll-1");
  const spinC = fairDieSpin("die-1:roll-2");
  eq(spinA, spinB, "fairDieSpin is deterministic for same seed");
  ok(spinA.every((x) => Math.abs(x) >= 3), "fairDieSpin produces tumble on all axes");
  ok(JSON.stringify(spinA) !== JSON.stringify(spinC), "different seeds give different spins");

  // Restitution in eidosim: bouncy sphere bounces higher than non-bouncy sphere
  const simNoBounce = createWorld({ gravity: [0, -9.81, 0], ground: { height: () => 0 } });
  const i0 = simNoBounce.addBody({ shape: "sphere", radius: 0.25, pos: [0, 3, 0], restitution: 0 });
  const simBounce = createWorld({ gravity: [0, -9.81, 0], ground: { height: () => 0 } });
  const i1 = simBounce.addBody({ shape: "sphere", radius: 0.25, pos: [0, 3, 0], restitution: 0.85 });
  let maxVy0 = -Infinity, maxVy1 = -Infinity;
  for (let k = 0; k < 45; k++) {
    simNoBounce.step(1 / 30);
    simBounce.step(1 / 30);
    maxVy0 = Math.max(maxVy0, simNoBounce.bodies[i0].v[1]);
    maxVy1 = Math.max(maxVy1, simBounce.bodies[i1].v[1]);
  }
  ok(maxVy1 > 3.0 && maxVy1 > maxVy0 + 2.0, `bouncy ball should rebound (maxVy1=${maxVy1}, maxVy0=${maxVy0})`);
});

await T("3. Guest places default 10 m point-light candle inside 2 m plot (clamped reach, no outside-plot); mesh outside refuses outside-plot; maxPerPerson refuses full", () => {
  const { w } = makeWorld();
  const plotId = mk(w, OWNER, {
    at: [0, 1, 0],
    components: {
      zone: { shape: "box", size: [2, 2, 2] },
      plot: { who: "basic", allow: ["looks", "props"], maxThings: 10, maxPerPerson: 2, reach: 4 },
    },
  });

  // Guest places a default 10 m point-light candle inside the 2 m plot -> MUST SUCCEED!
  const candleId = mk(w, GUEST_A, {
    at: [0, 0.5, 0],
    components: {
      light: { kind: "point", range: 10, color: 0xffaa55, intensity: 20 },
    },
  });
  eq(w.state().entities[candleId].c.parent?.to, plotId, "candle auto-parented to plot");

  // Clamped reach: plot.zone half-extent (1 m) + reach (4 m) = 5 m (< 10 m light range)
  const clamped = clampPlotReach(w.state().entities[plotId].c, 10);
  near(clamped, 5, 1e-6, "light range clamped to plot.zone half-extent + reach");

  // Guest places a mesh extending outside plot.zone -> refuses outside-plot
  const rOut = request(w, GUEST_A, "create", {
    at: [0.8, 0.5, 0],
    components: {
      mesh: { shape: "box", size: [1.5, 1, 1] }, // extends to x = 1.55 > 1.0
    },
  });
  eq(rOut.ok, false);
  eq(rOut.refused.code, "outside-plot", "mesh extending outside plot.zone must refuse outside-plot");

  // Guest places a create completely outside plot.zone -> refuses outside-plot
  const rFar = request(w, GUEST_A, "create", {
    at: [20, 0, 20],
    components: { mesh: { shape: "box", size: [0.5, 0.5, 0.5] } },
  });
  eq(rFar.ok, false);
  eq(rFar.refused.code, "outside-plot", "create outside all plots must refuse outside-plot");

  // Second small item succeeds (2 / 2 maxPerPerson)
  mk(w, GUEST_A, {
    at: [0, 0.2, 0],
    components: { mesh: { shape: "box", size: [0.2, 0.2, 0.2] } },
  });

  // Third item exceeds maxPerPerson (2) -> refuses full
  const r3 = request(w, GUEST_A, "create", {
    at: [0.2, 0.2, 0],
    components: { mesh: { shape: "box", size: [0.2, 0.2, 0.2] } },
  });
  eq(r3.ok, false);
  eq(r3.refused.code, "full", "exceeding maxPerPerson must refuse full");
});

await T("4. Non-owner plot create/edit refuses rights; disallowed component refuses plot-restricted; guest cannot edit another guest's entity; chat-muted guest refused muted", () => {
  const { w } = makeWorld();
  // Builder (non-owner) cannot create a plot
  const rb1 = request(w, BUILDER, "create", {
    at: [0, 1, 0],
    components: { zone: { shape: "box", size: [4, 4, 4] }, plot: { who: "basic" } },
  });
  eq(rb1.ok, false);
  eq(rb1.refused.code, "rights", "non-owner creating plot must refuse rights");

  // Owner creates plot allowing only 'looks'
  const plotId = mk(w, OWNER, {
    at: [0, 2, 0],
    components: {
      zone: { shape: "box", size: [4, 4, 4] },
      plot: { who: "basic", allow: ["looks"], maxThings: 16, maxPerPerson: 8 },
    },
  });

  // Builder (non-owner) cannot edit owner's plot component
  const rb2 = request(w, BUILDER, "set", { id: plotId, component: "plot", value: { maxThings: 500 } });
  eq(rb2.ok, false);
  eq(rb2.refused.code, "rights", "non-owner editing plot must refuse rights");

  // Guest A creates an allowed looks item
  const sculpId = mk(w, GUEST_A, {
    at: [0, 1, 0],
    components: { mesh: { shape: "box", size: [0.5, 0.5, 0.5] }, label: "Guest A Sculpture" },
  });

  // Guest A tries to add a disallowed component ('openable' is in 'props', not 'looks') -> plot-restricted
  const rDis = request(w, GUEST_A, "set", {
    id: sculpId,
    component: "openable",
    value: { open: false },
  });
  eq(rDis.ok, false);
  eq(rDis.refused.code, "plot-restricted", "disallowed component in plot must refuse plot-restricted");

  // Guest B cannot edit Guest A's entity in the same plot -> rights
  const rOther = request(w, GUEST_B, "set", {
    id: sculpId,
    component: "label",
    value: "Vandalized",
  });
  eq(rOther.ok, false);
  eq(rOther.refused.code, "rights", "guest editing another guest's entity must refuse rights");

  // Chat-muted Guest A refused `muted` on text/label/description/story inside plot
  const rMute = request(w, OWNER, "mute", { who: GUEST_A, minutes: 60, channels: ["chat"] });
  ok(rMute.ok, `mute failed: ${JSON.stringify(rMute)}`);
  const rText = request(w, GUEST_A, "set", {
    id: sculpId,
    component: "label",
    value: "Muted Sign",
  });
  eq(rText.ok, false);
  eq(rText.refused.code, "muted", "chat-muted guest writing label inside plot must refuse muted");
});

await T("5. World-space create inside a plot on a moved/rotated parent auto-parents and converts `at` into plotId's local frame", () => {
  const { w } = makeWorld();
  // Train car moved to [10, 2, 5] and rotated +90 deg around Y (q = [0, sin(pi/4), 0, cos(pi/4)])
  const s = Math.SQRT1_2;
  const trainId = mk(w, OWNER, {
    at: { pos: [10, 2, 5], q: [0, s, 0, s] },
    components: {},
  });

  // Plot parented to train-car at local [0, 1, 0]
  const plotId = mk(w, OWNER, {
    components: {
      parent: { to: trainId },
      transform: { pos: [0, 1, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      zone: { shape: "box", size: [4, 2, 4] },
      plot: { who: "basic", allow: ["looks", "props"] },
    },
  });

  // World position [11, 3, 5] is +1 along world +X from plot center [10, 3, 5].
  // Because train-car is rotated +90 deg around Y, local +Z maps to world +X, so local pos should be [0, 0, 1]!
  const luggageId = mk(w, GUEST_A, {
    at: [11, 3, 5],
    components: { mesh: { shape: "box", size: [0.4, 0.4, 0.4] } },
  });

  const st = w.state();
  eq(st.entities[luggageId].c.parent?.to, plotId, "auto-parented to train-plot");
  const localPos = st.entities[luggageId].c.transform.pos;
  near(localPos[0], 0, 1e-2, "local X");
  near(localPos[1], 0, 1e-2, "local Y");
  near(localPos[2], 1, 1e-2, "local Z (rotated from world +X)");

  // Round-trip worldT matches the requested world position [11, 3, 5]
  const wt = worldT(st, luggageId);
  near(wt.pos[0], 11, 1e-2, "world X");
  near(wt.pos[1], 3, 1e-2, "world Y");
  near(wt.pos[2], 5, 1e-2, "world Z");
});

await T("6. clearEmptyAfter sweeps only disconnected creators' things past the grace window while leaving online creators' things untouched", () => {
  const { w, clock } = makeWorld({ t: 1_700_000_000_000 });
  const plotId = mk(w, OWNER, {
    at: [0, 1, 0],
    components: {
      zone: { shape: "box", size: [6, 4, 6] },
      plot: { who: "basic", allow: ["looks", "props"], clearEmptyAfter: 60 },
    },
  });

  const tentA = mk(w, GUEST_A, {
    at: [-1, 0, 0],
    components: { mesh: { shape: "box", size: [0.5, 0.5, 0.5] } },
  });
  const tentB = mk(w, GUEST_B, {
    at: [1, 0, 0],
    components: { mesh: { shape: "box", size: [0.5, 0.5, 0.5] } },
  });

  // At t0: Guest A disconnects, Guest B stays online -> first sweep records disconnect time, deletes nothing yet
  const s1 = sweepEmptyPlotCreators(w, plotId, clock.t, new Set([GUEST_B]));
  eq(s1.swept, [], "nothing swept immediately at disconnect");
  ok(w.state().entities[tentA] && w.state().entities[tentB]);

  // At t0 + 30s (< 60s): still within grace window -> nothing swept
  clock.t += 30_000;
  const s2 = sweepEmptyPlotCreators(w, plotId, clock.t, new Set([GUEST_B]));
  eq(s2.swept, [], "nothing swept before clearEmptyAfter elapses");
  ok(w.state().entities[tentA] && w.state().entities[tentB]);

  // At t0 + 61s (> 60s): Guest A's tentA is swept, Guest B's tentB stays untouched!
  clock.t += 31_000;
  const s3 = sweepEmptyPlotCreators(w, plotId, clock.t, new Set([GUEST_B]));
  eq(s3.swept, [tentA], "only disconnected Guest A's item is swept");
  eq(s3.kept, [tentB], "online Guest B's item is kept");
  eq(w.state().entities[tentA], undefined, "tentA removed from world state");
  ok(w.state().entities[tentB], "tentB remains in world state");
});

console.log(`[c8-physics-plot] ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

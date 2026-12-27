// Components C-8c tests: `lever` (levers, dials, sliders, drawers, wheels) + ephemeral `pull` verb.

import { worldOf, request } from "../../shared/protocol/authority.js";
import {
  defaultLeverStart,
  quantizeLeverValue,
  stepLeverNext,
  leverPoseOffset,
  describeLever,
} from "../../shared/lever.js";
import { evalBindingsFor } from "../../shared/bindings.js";
import { RuleEngine } from "../../shared/rules.js";
import { qAxisAngle } from "../../shared/rot.js";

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
function near(a: number, b: number, eps = 1e-5, msg = "") {
  if (!(Math.abs(a - b) <= eps)) {
    throw new Error(`${msg ? msg + ": " : ""}expected ${a} ≈ ${b} (±${eps})`);
  }
}

const OWNER = "u-aaaaaaaaaaaaaaaaaaaa";
const GUEST_A = "u-cccccccccccccccccccc";
const GUEST_B = "u-dddddddddddddddddddd";

const fakeCustody = {
  operator: () => "ed25519:" + Buffer.alloc(32, 1).toString("base64url"),
  sequencer: () => "ed25519:" + Buffer.alloc(32, 2).toString("base64url"),
};

function makeWorld(clock = { t: 1_700_000_000_000 }) {
  const w = worldOf({ name: "c8c-lever-test", entries: [], now: () => clock.t, custody: fakeCustody, writeLine: () => {}, writeMod: () => {} });
  const r = request(w, OWNER, "create-world", { title: "C8c Lever Test" });
  ok(r.ok, `create-world failed: ${JSON.stringify(r)}`);
  const g0 = request(w, OWNER, "set", { id: "@world", component: "default-role", value: { role: "basic" } });
  ok(g0.ok, `set default-role basic failed: ${JSON.stringify(g0)}`);
  return { w, clock };
}

function mk(w: any, actor: string, args: any): string {
  const r = request(w, actor, "create", args);
  ok(r.ok, `create failed: ${JSON.stringify(r)}`);
  return r.refs[0].id;
}

await T("1. Clamping [0, 1], steps: 3 snapping, pull { to: 'next' }, and release: 'return' back to start", () => {
  const { w } = makeWorld();
  ok(request(w, GUEST_A, "move", { to: [0, 0, 0] }).ok);

  // Continuous lever with default min=-0.8, max=0.8 -> default start = 0.5
  const contId = mk(w, OWNER, {
    at: [0.5, 0, 0],
    components: {
      label: "Brass Lever",
      lever: { type: "turn", axis: [1, 0, 0], min: -0.8, max: 0.8 },
    },
  });
  near(defaultLeverStart({ min: -0.8, max: 0.8 }), 0.5, 1e-6, "default start when min < 0 < max");
  near(defaultLeverStart({ min: 0.2, max: 1.0 }), 0, 1e-6, "default start when min >= 0");

  // Out-of-bounds values clamp to [0, 1]
  const rHi = request(w, GUEST_A, "pull", { id: contId, to: 1.5 });
  ok(rHi.ok, `pull 1.5 failed: ${JSON.stringify(rHi)}`);
  eq(rHi.value, 1, "1.5 clamps to 1");
  eq(w.play.getValue(`${contId}/lever.value`, null), 1);

  const rLo = request(w, GUEST_A, "pull", { id: contId, to: -0.3 });
  ok(rLo.ok, `pull -0.3 failed: ${JSON.stringify(rLo)}`);
  eq(rLo.value, 0, "-0.3 clamps to 0");
  eq(w.play.getValue(`${contId}/lever.value`, null), 0);

  // Continuous 'next' steps by +0.25 and wraps at 1
  eq(request(w, GUEST_A, "pull", { id: contId, to: "next" }).value, 0.25);
  eq(request(w, GUEST_A, "pull", { id: contId, to: "next" }).value, 0.5);

  // 3-step lever: snaps to 0 / 0.5 / 1 and steps cleanly with 'next'
  const stepId = mk(w, OWNER, {
    at: [0.5, 0, 0.5],
    components: {
      label: "3-Way Switch",
      lever: { type: "turn", min: -1, max: 1, steps: 3, start: 0 },
    },
  });
  eq(quantizeLeverValue({ steps: 3 }, 0.2), 0);
  eq(quantizeLeverValue({ steps: 3 }, 0.4), 0.5);
  eq(quantizeLeverValue({ steps: 3 }, 0.8), 1);

  eq(request(w, GUEST_A, "pull", { id: stepId, to: 0.35 }).value, 0.5, "0.35 snaps to 0.5");
  eq(request(w, GUEST_A, "pull", { id: stepId, to: 0.85 }).value, 1, "0.85 snaps to 1");
  eq(request(w, GUEST_A, "pull", { id: stepId, to: 0.1 }).value, 0, "0.1 snaps to 0");
  eq(request(w, GUEST_A, "pull", { id: stepId, to: "next" }).value, 0.5, "next from 0 -> 0.5");
  eq(request(w, GUEST_A, "pull", { id: stepId, to: "next" }).value, 1, "next from 0.5 -> 1");
  eq(request(w, GUEST_A, "pull", { id: stepId, to: "next" }).value, 0, "next from 1 wraps -> 0");

  // 2-step toggle switch
  eq(stepLeverNext({ steps: 2 }, 0), 1);
  eq(stepLeverNext({ steps: 2 }, 1), 0);

  // release: 'return' snaps back to start
  const retId = mk(w, OWNER, {
    at: [0, 0, 0.5],
    components: {
      label: "Spring Lever",
      lever: { type: "turn", min: -0.8, max: 0.8, release: "return" }, // default start = 0.5
    },
  });
  const rPull = request(w, GUEST_A, "pull", { id: retId, to: 0.9 });
  ok(rPull.ok);
  near(rPull.value, 0.9, 1e-6);
  const rRel = request(w, GUEST_A, "pull", { id: retId, to: "release" });
  ok(rRel.ok, `release failed: ${JSON.stringify(rRel)}`);
  near(rRel.value, 0.5, 1e-6, "release: 'return' snaps back to start (0.5)");
  near(w.play.getValue(`${retId}/lever.value`, null), 0.5, 1e-6);
  eq(w.play.get(`${retId}/lever.value`, null)?.keep, "world", "lever.value uses keep: 'world'");
});

await T("2. Range gate (too-far), who gate (rights), and single-holder steal (false -> busy, true -> handoff)", () => {
  const { w } = makeWorld();
  const events: any[] = [];
  w.onEvent = (ev: any) => events.push(ev);

  // Lever at [0, 0, 0] with range 1.5, steal: false
  const noStealId = mk(w, OWNER, {
    at: [0, 0, 0],
    components: {
      lever: { type: "turn", range: 1.5, steal: false },
    },
  });

  // Builder-only lever
  const builderOnlyId = mk(w, OWNER, {
    at: [0, 0, 0],
    components: {
      lever: { type: "turn", who: "builder", range: 1.5 },
    },
  });

  // Stealable lever
  const stealableId = mk(w, OWNER, {
    at: [0, 0, 0],
    components: {
      lever: { type: "turn", range: 1.5, steal: true },
    },
  });

  // Forged pull from beyond range (5 m away) refuses too-far
  ok(request(w, GUEST_A, "move", { to: [5, 0, 0] }).ok);
  const rFar = request(w, GUEST_A, "pull", { id: noStealId, to: 0.8 });
  eq(rFar.ok, false);
  eq(rFar.refused.code, "too-far", "pull beyond lever.range must refuse too-far");

  // Move both guests within reach
  ok(request(w, GUEST_A, "move", { to: [0.5, 0, 0], teleport: true }).ok);
  ok(request(w, GUEST_B, "move", { to: [-0.5, 0, 0] }).ok);

  // who gate refuses unauthorized actor with rights
  const rWho = request(w, GUEST_A, "pull", { id: builderOnlyId, to: 0.7 });
  eq(rWho.ok, false);
  eq(rWho.refused.code, "rights", "unauthorized pull must refuse rights");
  ok(request(w, OWNER, "move", { to: [0, 0, 0.5] }).ok);
  ok(request(w, OWNER, "pull", { id: builderOnlyId, to: 0.7 }).ok, "owner passes builder who gate");

  // steal: false refuses second holder with busy until first releases
  ok(request(w, GUEST_A, "pull", { id: noStealId, to: 0.8 }).ok);
  const rBusy = request(w, GUEST_B, "pull", { id: noStealId, to: 0.2 });
  eq(rBusy.ok, false);
  eq(rBusy.refused.code, "busy", "second holder on steal: false lever must refuse busy");

  // First holder releases -> second holder can now pull
  ok(request(w, GUEST_A, "pull", { id: noStealId, to: "release" }).ok);
  const rAfterRel = request(w, GUEST_B, "pull", { id: noStealId, to: 0.2 });
  ok(rAfterRel.ok, `pull after release failed: ${JSON.stringify(rAfterRel)}`);
  near(rAfterRel.value, 0.2, 1e-6);

  // steal: true hands control over (emits drop for GUEST_A, grab for GUEST_B)
  events.length = 0;
  ok(request(w, GUEST_A, "pull", { id: stealableId, to: 0.7 }).ok);
  const rSteal = request(w, GUEST_B, "pull", { id: stealableId, to: 0.3 });
  ok(rSteal.ok, `steal: true pull failed: ${JSON.stringify(rSteal)}`);
  near(rSteal.value, 0.3, 1e-6);
  ok(events.some((ev) => ev.event === "drop" && ev.from === stealableId && ev.by === GUEST_A && ev.data?.stolenBy === GUEST_B), "steal emits drop for previous holder");
  ok(events.some((ev) => ev.event === "grab" && ev.from === stealableId && ev.by === GUEST_B), "steal emits grab for new holder");
});

await T("3. Lever drives bind:<k> (light.intensity + constraint.at), fires changed into rule:<k> (<= 10/s), and look shows %", () => {
  const clock = { t: 1_700_000_000_000 };
  const { w } = makeWorld(clock);
  const rules = new RuleEngine(w);
  w.onEvent = (ev: any) => rules.onEvent(ev);

  ok(request(w, GUEST_A, "move", { to: [0, 0, 0] }).ok);

  const leverId = mk(w, OWNER, {
    at: [0, 0, 0],
    components: {
      label: "Dimmer Lever",
      lever: { type: "turn", min: -0.8, max: 0.8, start: 0 },
      "var:changes": { type: "int", start: 0 },
      "var:last-val": { type: "number", start: 0 },
      "rule:on-pull": {
        when: { on: "changed", from: "@self" },
        if: "@data.field == 'lever.value'",
        do: [
          { do: "add", var: "changes", by: 1 },
          { do: "set", var: "last-val", toExpr: "lever.value" },
        ],
      },
    },
  });

  // Lamp with bind:<k> reading <leverId>/lever.value -> light.intensity
  const lampId = mk(w, OWNER, {
    at: [2, 2, 0],
    components: {
      light: { kind: "point", intensity: 0, range: 10 },
      "bind:dimmer": {
        field: "light.intensity",
        inputs: { lv: { of: leverId, field: "lever.value" } },
        value: "lv * 100",
      },
    },
  });

  // Non-solid follower with bind:<k> driving constraint:track.at from lever.value
  const splineId = mk(w, OWNER, {
    at: [0, 0, 0],
    components: { collider: { enabled: false } },
  });
  const carriageId = mk(w, OWNER, {
    at: [0, 1, 0],
    components: {
      collider: { enabled: false },
      "constraint:track": { type: "path", spline: splineId, at: 0 },
      "bind:track-at": {
        field: "constraint:track.at",
        inputs: { lv: { of: leverId, field: "lever.value" } },
        value: "lv",
      },
    },
  });

  // Pull lever to 0.3 -> rule fires & binds evaluate light.intensity = 30 and constraint:track.at = 0.3
  const r1 = request(w, GUEST_A, "pull", { id: leverId, to: 0.3 });
  ok(r1.ok, `pull 0.3 failed: ${JSON.stringify(r1)}`);
  eq(w.play.getValue(`${leverId}/var:changes`, null), 1, "rule fired on changed");
  near(w.play.getValue(`${leverId}/var:last-val`, null), 0.3, 1e-6, "rule read lever.value via expr.js");

  const boundLamp = evalBindingsFor(w.state(), w.play, lampId, { id: GUEST_A, nowMs: clock.t });
  near(boundLamp["light.intensity"], 30, 1e-5, "bind drives light.intensity at 0 packets");
  const boundCarriage = evalBindingsFor(w.state(), w.play, carriageId, { id: GUEST_A, nowMs: clock.t });
  near(boundCarriage["constraint:track.at"], 0.3, 1e-5, "bind drives constraint:track.at at 0 packets");

  // Screenless perception: describeLever + authority look state includes "at 30%"
  eq(describeLever(w.state().entities[leverId].c.lever, 0.3), "lever, at 30%");
  const lookRes = request(w, GUEST_A, "look", {});
  ok(lookRes.ok);
  const lookedLever = lookRes.things.find((t: any) => t.id === leverId);
  ok(lookedLever?.state?.some((s: string) => s.includes("at 30%")), `look should include 'at 30%', got ${JSON.stringify(lookedLever?.state)}`);

  // Rate-cap check: 15 rapid pulls within 1 second fire at most 10 changed events total
  for (let i = 1; i <= 15; i++) {
    clock.t += 10;
    ok(request(w, GUEST_A, "pull", { id: leverId, to: i / 15 }).ok);
  }
  eq(w.play.getValue(`${leverId}/var:changes`, null), 10, "changed events rate-capped at <= 10/s");

  // After 1 second passes, changed fires again
  clock.t += 1100;
  ok(request(w, GUEST_A, "pull", { id: leverId, to: 0.25 }).ok);
  eq(w.play.getValue(`${leverId}/var:changes`, null), 11, "changed resumes after 1 s window");
});

await T("4. leverPoseOffset computes exact rotation (turn) and translation (slide) across min..max", () => {
  // Turn lever around +X from -0.8 to +0.8 rad
  const turnDef = { type: "turn", axis: [2, 0, 0], min: -0.8, max: 0.8 }; // unnormalized axis must normalize
  const t0 = leverPoseOffset(turnDef, 0);
  const tMid = leverPoseOffset(turnDef, 0.5);
  const t1 = leverPoseOffset(turnDef, 1);

  eq(t0.pos, [0, 0, 0]);
  const qNeg = qAxisAngle([1, 0, 0], -0.8);
  for (let i = 0; i < 4; i++) near(t0.q[i], qNeg[i], 1e-6, `turn value=0 q[${i}]`);

  eq(tMid.pos, [0, 0, 0]);
  for (let i = 0; i < 4; i++) near(tMid.q[i], [0, 0, 0, 1][i], 1e-6, `turn value=0.5 q[${i}]`);

  const qPos = qAxisAngle([1, 0, 0], 0.8);
  for (let i = 0; i < 4; i++) near(t1.q[i], qPos[i], 1e-6, `turn value=1 q[${i}]`);

  // Slide drawer along [0, 0, 3] (normalizes to +Z) from 0 to 0.6 m
  const slideDef = { type: "slide", axis: [0, 0, 3], min: 0, max: 0.6 };
  const s0 = leverPoseOffset(slideDef, 0);
  const sHalf = leverPoseOffset(slideDef, 0.5);
  const s1 = leverPoseOffset(slideDef, 1);

  eq(s0.q, [0, 0, 0, 1]);
  eq(s0.pos, [0, 0, 0]);
  near(sHalf.pos[0], 0, 1e-6);
  near(sHalf.pos[1], 0, 1e-6);
  near(sHalf.pos[2], 0.3, 1e-6, "slide value=0.5 pos.z = 0.3");
  near(s1.pos[2], 0.6, 1e-6, "slide value=1 pos.z = 0.6");
});

console.log(`\nc8c-lever-test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

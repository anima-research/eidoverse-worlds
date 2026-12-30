// client/lib/realize/models-field.js — the models realizer's pure planner
// (TEL0S_NOTES §11.4), tested headless.
//
//   bun test/client/models-field-test.ts
//
// The load-bearing claims: the plan is a pure diff of folded entities vs
// the realized view; identity changes (a model ↔ a bare frame on one id,
// a model's lib changing on a live id) are rebuilds, not refreshes (a
// frame's mesh and light change in place, models.js syncParts/syncCompLight); state is the pending list for mounts (mountsTouching finds
// every linkage a completed spawn could unblock); distance bands promote
// what is in front of you.

import { planReconcile, bandForDistance, mountsTouching, collisionOwnedElsewhere, readMesh, meshKeyOf, loadStatus } from "../../client/lib/realize/models-field.js";
import { P } from "../../client/lib/render/scheduler.js";

let passed = 0, failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
};

console.log(`\nmodels_field — the pure planner\n`);

const model = (model: string, extra: object = {}) => ({ model, pos: [0, 0, 0], actor: "t", ts: 1, ...extra });
const light = () => ({ pos: [0, 1, 0], light: { color: 0xffd9a0, intensity: 16, range: 10 }, actor: "t", ts: 1 });

// 1. fresh world: everything creates, nothing retires
{
  const st = { a: model("x.glb"), b: light() };
  const plan = planReconcile(st, new Map());
  check("fresh state creates all", plan.create.length === 2 && plan.retire.length === 0);
}

// 2. steady state: no work
{
  const st = { a: model("x.glb"), b: light() };
  const view = new Map([["a", { kind: "model", model: "x.glb" }], ["b", { kind: "light" }]] as any);
  const plan = planReconcile(st, view);
  check("matching view plans nothing", plan.create.length === 0 && plan.retire.length === 0);
}

// 3. gone from state → retire
{
  const plan = planReconcile({}, new Map([["a", { kind: "model", model: "x.glb" }]] as any));
  check("vanished id retires", plan.retire.join() === "a" && plan.create.length === 0);
}

// 4. the model left (a light-only record now under a model's id) → rebuild
{
  const st = { a: light() };
  const plan = planReconcile(st, new Map([["a", { kind: "model", model: "x.glb" }]] as any));
  check("a model leaving rebuilds", plan.retire.join() === "a" && plan.create.length === 1 && plan.create[0].id === "a");
}

// 5. lib change on a live id → rebuild (the planner projects whatever the fold
//    holds; a create of a live id is a fold no-op, PROTOCOL.md §3)
{
  const st = { a: model("y.glb") };
  const plan = planReconcile(st, new Map([["a", { kind: "model", model: "x.glb" }]] as any));
  check("lib change rebuilds", plan.retire.join() === "a" && plan.create[0]?.ent.model === "y.glb");
}

// 6. mountsTouching finds both directions of a linkage
{
  const st = {
    truck: model("t.glb"),
    crate: model("c.glb", { parent: { to: "truck" } }),
    lantern: model("l.glb", { parent: { to: "crate" } }),
    bystander: model("b.glb"),
  };
  check("carrier realizing unblocks its cargo", mountsTouching(st, "truck").join() === "crate");
  check("cargo realizing re-checks its own mount", mountsTouching(st, "crate").sort().join() === "crate,lantern");
  check("unrelated spawn touches nothing", mountsTouching(st, "bystander").length === 0);
}

// 7. distance bands
{
  check("close is NEAR", bandForDistance(3) === P.NEAR);
  check("mid is VISIBLE", bandForDistance(25) === P.VISIBLE);
  check("far is FAR", bandForDistance(300) === P.FAR);
  check("unknown distance is VISIBLE", bandForDistance(NaN) === P.VISIBLE);
}

// 8. whose collision is it?
//
// An entity whose collision is owned elsewhere must not have a box inferred
// here. A part of a non-structure object-root collides as its root; a
// `structure` entity's collision is DECLARED by the structure realizer.
// Inferring one from the structure's placeholder lib left an invisible
// crate-sized obstacle at the origin of every building — mesh hidden,
// collider not.
{
  check("an ordinary model (or mounted non-part) owns its collision",
    !collisionOwnedElsewhere(model("crate.glb"), false));
  check("a part owned by a non-structure object-root does not", collisionOwnedElsewhere(model("crate.glb"), true));
  check("a structure anchor does not",
    collisionOwnedElsewhere({ ...model("placeholder.glb"), structure: { levels: [] } }, false));
  check("...even unmounted, which is the whole point",
    collisionOwnedElsewhere({ ...model("x.glb"), structure: {} }, false));
  check("an unrelated comp changes nothing",
    !collisionOwnedElsewhere({ ...model("x.glb"), lock: true }, false));
  check("missing entity is not a crash", !collisionOwnedElsewhere(undefined, false));
  // house I243 (#260): collision off is collider {enabled: false} (componentspec; sim-layer.js solidOff), never physics.kind
  check("collider {enabled: false} gets no box", collisionOwnedElsewhere({ ...model("x.glb"), collider: { enabled: false } }, false));
  check("physics kind none still gets one (not simulated, still solid)", !collisionOwnedElsewhere({ ...model("x.glb"), physics: { kind: "none" } }, false));
  check("…a static body still does", !collisionOwnedElsewhere({ ...model("x.glb"), physics: { kind: "static" } }, false));
}

// 9. a mesh (componentspec `mesh`, R 10-12) is realized on its thing's frame, in place: only the model decides a rebuild
{
  const mesh = (m: any, more: any = {}) => ({ pos: [0, 0, 0], actor: "t", ts: 1, mesh: m, ...more });
  check("a malformed mesh (unknown shape) reads as absent, never a throw", readMesh({ shape: "cone" }) === null && readMesh("box") === null && meshKeyOf(mesh({ shape: "cone", size: [1, 1, 1] })) === null);
  check("readMesh clamps a size to 0.001..200 and fills a missing size with 1", JSON.stringify(readMesh({ shape: "sphere", size: [0.0001, 999, 2] })?.size) === "[0.001,200,2]" && JSON.stringify(readMesh({ shape: "box" })?.size) === "[1,1,1]");
  const changed = planReconcile({ a: mesh({ shape: "sphere", size: [1, 1, 1] }) }, new Map([["a", { model: null }]] as any));
  check("a shape change under the same id plans nothing (the frame reshapes its mesh in place)", changed.retire.length === 0 && changed.create.length === 0);
  const flip = planReconcile({ a: mesh({ shape: "box", size: [1, 1, 1] }, { model: "x.glb" }) }, new Map([["a", { model: null }]] as any));
  check("a mesh thing that gains a model → rebuild (a GLB frame)", flip.retire.includes("a") && flip.create.length === 1);
  check("readMesh: a capsule [1, 0.2, 1] is 1 m tall", JSON.stringify(readMesh({ shape: "capsule", size: [1, 0.2, 1] })?.size) === "[1,1,1]");
  const both = planReconcile({ a: mesh({ shape: "box", size: [1, 1, 1] }, { model: "x.glb" }) }, new Map([["a", { model: "x.glb" }]] as any));
  check("a model with a mesh beside it is planned by its model alone (both are drawn)", both.retire.length === 0 && both.create.length === 0);
}

check('ready geometry takes precedence', loadStatus({failedAt: 1}, true, true).state === 'ready');
check('out of range explains deferred failure', loadStatus({failedAt: 1}, false, false).state === 'deferred');
check('deferred failures cannot bypass residency', !loadStatus({failedAt: 1}, false, false).retryAvailable);
check('failed in-range object offers retry', loadStatus({failedAt: 1}, false, true).retryAvailable);
check('queued retry coalesces clicks', !loadStatus({loading: true, phase: 'queued', failedAt: 1}, false, true).retryAvailable);
check('running job is loading', loadStatus({loading: true, phase: 'loading'}, false, true).state === 'loading');
check('failure summary persists while retrying', loadStatus({loading: true, error: 'safe'}, false, true).error === 'safe');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);

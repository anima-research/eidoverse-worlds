// test/shared/c7a-motion-wear-test.ts — 6 fast -test rows covering Components C-7a:
// 1. Mid-transit `stops` redirect (`do: "go"` literal `to` + dynamic `toExpr`) snaps < 1e-5 m, fires left/arrived, leaves pinned `motion` untouched.
// 2. `constraint` `{ person: "keeper", bone: "head" }` applies target-frame offset, rests at authored transform when offline/blocked/no-follow-consent, and `constraint-switch` switches target without jumping.
// 3. `solid-field` refuses `constraint` on an `on: "use"` or solid entity, and `lint` warns when `look-at` (`forward: [0, 0, 1]`) sits beside a `camera`.
// 4. `socket.locked: true` refuses `grab`/`put` with `socket-locked`, and removing a socketed thing emits `removed` once.
// 5. `wear` stacks hat + glasses (falling back to `root` on a 0-joint cloud), swaps `exclusive` slots, enforces `<= 8` cap, and returns worn world props `home` on `leave`.
// 6. `grabbable.keep !== "log"` and `live-pose` both refuse `physics.kind: "dynamic"` (`conflict`).

import assert from "node:assert/strict";
import { worldOf, request } from "../../shared/protocol/authority.js";
import { COMPONENTS, pinBreaks, pinOf } from "../../shared/protocol/component-spec.js";
import { evalStopsAt, StopsEngine } from "../../shared/stops.js";
import { evalConstraints } from "../../shared/constraint.js";
import { lookAtLintWarnings } from "../../shared/protocol/authority/lint.js";
import { RuleEngine } from "../../shared/rules.js";
import { wearThing, unwearThing, wornByActor, resolveWearBone, MAX_WORN_PER_PERSON } from "../../shared/wear.js";
import { createPlayStore } from "../../shared/play.js";
import fs from "node:fs";
import path from "node:path";

const OWNER = "u-aaaaaaaaaaaaaaaaaaaa";
const VISITOR = "u-bbbbbbbbbbbbbbbbbbbb";

const fakeCustody = {
  operator: () => "ed25519:" + Buffer.alloc(32, 1).toString("base64url"),
  sequencer: () => "ed25519:" + Buffer.alloc(32, 2).toString("base64url"),
};

function makeWorld(name = "c7a-test") {
  let clock = 1_700_000_000_000;
  const blobs = new Map<string, any>();
  const w: any = worldOf({
    name,
    entries: [],
    getBlob: (h: string) => blobs.get(h),
    putBlob: (v: any) => { const h = `sha256:${"0".repeat(64)}`; blobs.set(h, v); return h; },
    writeLine: () => {},
    now: () => clock,
    custody: fakeCustody,
  });
  w.play = createPlayStore();
  const events: any[] = [];
  w.emitEvent = (ev: any) => {
    events.push(ev);
    w.onEvent?.(ev);
  };
  const r = request(w, OWNER, "create-world", { title: name });
  assert.equal(r.ok, true, `create-world failed: ${JSON.stringify(r)}`);
  return {
    w,
    events,
    now: () => clock,
    advance: (ms: number) => { clock += ms; return clock; },
  };
}

function ok(r: any, label: string) {
  assert.equal(r.ok, true, `${label} failed: ${JSON.stringify(r)}`);
  return r;
}

const dist3 = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok   ${name}`);
}

// ── Row 1: Mid-transit stops redirect (literal to & dynamic toExpr) ──────────
test("1. Mid-transit stops redirect snaps < 1e-5 m with zero jump and fires left/arrived without narrowing motion", () => {
  // Verify pinned motion ranges are untouched (no pin breaks)
  const pin = JSON.parse(fs.readFileSync(path.join(process.cwd(), "spec/registry-pin.json"), "utf8"));
  assert.deepEqual(pinBreaks(pin, pinOf()), [], "registry pin must have 0 breaks");
  assert.equal(COMPONENTS.motion.ranges.speed.min, 0);
  assert.equal(COMPONENTS.motion.ranges.speed.max, 1000);

  const { w, events, now, advance } = makeWorld("c7a-stops");
  const stopsEngine = new StopsEngine(w);
  const rules = new RuleEngine(w, { stops: stopsEngine });
  w.onEvent = (ev: any) => rules.onEvent(ev);

  // Create elevator with stops + motion:oscillate (proving they compose)
  const cr = ok(request(w, OWNER, "create", {
    components: {
      transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      motion: { type: "oscillate", axis: [0, 1, 0], amp: 0.05, period: 2 },
      stops: {
        stops: {
          ground: { pos: [0, 0, 0], q: [0, 0, 0, 1] },
          top: { pos: [0, 10, 0], q: [0, 0, 0, 1] },
          roof: { pos: [0, 20, 0], q: [0, 0, 0, 1] },
        },
        start: "ground",
        speed: 2,
        ease: "smooth",
      },
      "var:next-stop": { type: "text", start: "roof" },
      "rule:go-top": {
        when: { on: "call-top" },
        do: [{ do: "go", to: "top" }],
      },
      "rule:go-dyn": {
        when: { on: "call-dyn" },
        do: [{ do: "go", toExpr: "next_stop" }],
      },
    },
  }), "create elevator");
  const id = cr.refs[0].id;
  const def = w.state().entities[id].c.stops;

  // Trigger literal `to: "top"` (10 m at 2 m/s => 5000 ms)
  const t0 = now();
  w.emitEvent({ event: "call-top", from: id, thing: id, by: OWNER, data: {}, ts: t0 });
  assert.equal(events.filter((e) => e.event === "left").length, 1);

  // Advance halfway (2500 ms), read exact pose before redirect
  const tMid = advance(2500);
  const recBefore = w.play.get(`${id}/stops.stop`)?.value;
  const poseBefore = evalStopsAt(def, recBefore, tMid);
  assert.equal(poseBefore.moving, true);
  assert.ok(poseBefore.pos[1] > 4.9 && poseBefore.pos[1] < 5.1, `expected midpoint ~5m, got ${poseBefore.pos[1]}`);

  // Mid-transit redirect via dynamic `toExpr` ("roof")
  w.emitEvent({ event: "call-dyn", from: id, thing: id, by: OWNER, data: {}, ts: tMid });
  const recAfter = w.play.get(`${id}/stops.stop`)?.value;
  const poseAfter = evalStopsAt(def, recAfter, tMid);
  assert.ok(dist3(poseBefore.pos, poseAfter.pos) < 1e-5, `mid-transit redirect jumped by ${dist3(poseBefore.pos, poseAfter.pos)} m`);
  assert.equal(events.filter((e) => e.event === "left").length, 2);

  // Step past arrival at roof (15 m remaining at 2 m/s => 7500 ms)
  const tDone = advance(8000);
  stopsEngine.step(tDone);
  const arrived = events.filter((e) => e.event === "arrived");
  assert.equal(arrived.length, 1);
  assert.equal(arrived[0].data.stop, "roof");
  const finalPose = evalStopsAt(def, w.play.get(`${id}/stops.stop`)?.value, tDone);
  assert.ok(dist3(finalPose.pos, [0, 20, 0]) < 1e-5);
  assert.equal(finalPose.moving, false);
});

// ── Row 2: constraint TargetSpec, target-frame offset, rest on null, constraint-switch ──
test("2. constraint {person:'keeper', bone:'head'} applies target-frame offset, rests on null, and constraint-switch does not jump", () => {
  const { w } = makeWorld("c7a-constraint");
  // Non-solid visual follower + two anchor targets
  const a1 = ok(request(w, OWNER, "create", {
    components: {
      transform: { pos: [2, 1, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      collider: { enabled: false },
    },
  }), "anchor 1").refs[0].id;
  const a2 = ok(request(w, OWNER, "create", {
    components: {
      transform: { pos: [10, 3, -4], q: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [1, 1, 1] },
      collider: { enabled: false },
    },
  }), "anchor 2").refs[0].id;

  const follower = ok(request(w, OWNER, "create", {
    components: {
      transform: { pos: [0, 2, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      collider: { enabled: false },
      "constraint:hat": {
        type: "follow",
        order: 0,
        follow: [{
          to: { person: "keeper", bone: "head" },
          weight: 1,
          offset: { pos: [0, 0.3, 0.5], q: [0, 0, 0, 1] },
        }],
      },
    },
  }), "create follower").refs[0].id;

  const st = w.state();
  // Keeper rotated 90 deg around +Y: local +Z [0,0,0.5] maps to world +X [0.5,0,0]
  const q90y = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
  const activePose = evalConstraints(st, follower, (spec: any) => {
    if (spec?.person === "keeper" && spec?.bone === "head") {
      return { pos: [5, 1.7, -2], q: q90y };
    }
    return null;
  });
  assert.equal(activePose.rested, false);
  assert.ok(dist3(activePose.pos, [5.5, 2.0, -2]) < 1e-5, `expected [5.5, 2.0, -2], got ${JSON.stringify(activePose.pos)}`);

  // Offline / blocked / lacking follow consent -> resolver returns null -> rests cleanly at authored transform
  const restedPose = evalConstraints(st, follower, () => null);
  assert.equal(restedPose.rested, true);
  assert.ok(dist3(restedPose.pos, [0, 2, 0]) < 1e-5);

  // Now test `constraint-switch` between a1 and a2 with ZERO jump
  const lantern = ok(request(w, OWNER, "create", {
    components: {
      transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      collider: { enabled: false },
      "constraint:carry": {
        type: "follow",
        follow: [
          { to: a1, weight: 1, offset: { pos: [0, 0.5, 0], q: [0, 0, 0, 1] } },
          { to: a2, weight: 0 },
        ],
      },
    },
  }), "create lantern").refs[0].id;

  const resolveEnt = (spec: any) => {
    if (typeof spec === "string" && w.state().entities[spec]) {
      const t = w.state().entities[spec].c.transform;
      return { pos: t.pos, q: t.q };
    }
    return null;
  };
  const beforeSwitch = evalConstraints(w.state(), lantern, resolveEnt);
  ok(request(w, OWNER, "constraint-switch", { id: lantern, key: "carry", to: 1 }), "constraint-switch");
  const afterSwitch = evalConstraints(w.state(), lantern, resolveEnt);
  const switchedDef = w.state().entities[lantern].c["constraint:carry"];
  assert.equal(switchedDef.follow[0].weight, 0);
  assert.equal(switchedDef.follow[1].weight, 1);
  assert.ok(dist3(beforeSwitch.pos, afterSwitch.pos) < 1e-5, `constraint-switch jumped by ${dist3(beforeSwitch.pos, afterSwitch.pos)} m`);
});

// ── Row 3: solid-field refuses constraint on on:"use" / solid entity, and lint warns look-at + camera ──
test("3. solid-field refuses constraint on on:'use' or solid entity, and lint warns look-at beside camera", () => {
  const { w } = makeWorld("c7a-solid-lint");

  // Solid entity (mesh without collider.enabled: false) refuses constraint with solid-field
  const solidRef = request(w, OWNER, "create", {
    components: {
      mesh: { shape: "box", size: [1, 1, 1] },
      "constraint:bad": { type: "follow", follow: [{ to: "@viewer" }] },
    },
  });
  assert.equal(solidRef.ok, false);
  assert.equal(solidRef.refused.code, "solid-field");

  // Non-solid entity with an `on: "use"` rule also refuses constraint with solid-field
  const usable = ok(request(w, OWNER, "create", {
    components: {
      collider: { enabled: false },
      "rule:tap": { when: { on: "use" }, do: [{ do: "emit", event: "ping" }] },
    },
  }), "create usable").refs[0].id;
  const usableRef = request(w, OWNER, "set", {
    id: usable,
    component: "constraint:bad",
    value: { type: "follow", follow: [{ to: "@viewer" }] },
  });
  assert.equal(usableRef.ok, false);
  assert.equal(usableRef.refused.code, "solid-field");

  // look-at with default forward [0, 0, 1] beside a spot light emits a helpful lint warning via the lint verb
  const spotEnt = ok(request(w, OWNER, "create", {
    components: {
      collider: { enabled: false },
      light: { kind: "spot" },
      "look-at": { target: "@viewer" },
    },
  }), "create spot light with look-at").refs[0].id;
  const lintRes = ok(request(w, OWNER, "lint", { id: spotEnt }), "lint spot light");
  const warnSpot = lintRes.warnings.find((x: any) => x.kind === "look-at-forward" && x.id === spotEnt);
  assert.ok(warnSpot, `expected look-at-forward warning on spot light, got ${JSON.stringify(lintRes.warnings)}`);
  assert.ok(String(warnSpot.fix).includes("[0, 0, -1]"));

  // look-at with default forward [0, 0, 1] beside a camera also emits a helpful lint warning (camera is reserved until later C-phase)
  const camWarnings = lookAtLintWarnings(
    { entities: { "cam-1": { c: { camera: { fov: 60 }, "look-at": { target: "@viewer", forward: [0, 0, 1] } } } } },
    ["cam-1"],
  );
  assert.equal(camWarnings.length, 1);
  assert.equal(camWarnings[0].kind, "look-at-forward");
  assert.ok(String(camWarnings[0].fix).includes("[0, 0, -1]"));
});

// ── Row 4: socket.locked refuses grab/put with socket-locked, and removing socketed thing emits removed once ──
test("4. socket.locked refuses grab/put with socket-locked, and removing socketed thing emits removed once", () => {
  const { w, events } = makeWorld("c7a-socket");
  ok(request(w, OWNER, "move", { to: [0, 0, 0] }), "owner arrive");

  const host = ok(request(w, OWNER, "create", {
    components: {
      transform: { pos: [0, 0, 0.5], q: [0, 0, 0, 1], scale: [1, 1, 1] },
    },
  }), "create host").refs[0].id;

  const sock = ok(request(w, OWNER, "create", {
    components: {
      parent: { to: host },
      transform: { pos: [0, 0.8, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      socket: { name: "pedestal", accepts: ["orb"], locked: true, ghost: true },
    },
  }), "create locked socket").refs[0].id;

  const orb1 = ok(request(w, OWNER, "create", {
    components: {
      parent: { to: sock },
      transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      grabbable: { fits: ["orb"] },
    },
  }), "create socketed orb1").refs[0].id;

  // Grabbing from locked socket refuses with `socket-locked`
  const gLocked = request(w, OWNER, "grab", { id: orb1 });
  assert.equal(gLocked.ok, false);
  assert.equal(gLocked.refused.code, "socket-locked");

  // Putting another orb into locked socket refuses with `socket-locked`
  const orb2 = ok(request(w, OWNER, "create", {
    components: {
      transform: { pos: [0.3, 0.8, 0.5], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      grabbable: { fits: ["orb"] },
    },
  }), "create loose orb2").refs[0].id;
  ok(request(w, OWNER, "grab", { id: orb2 }), "grab orb2");
  const pLocked = request(w, OWNER, "put", { id: orb2, to: host, socket: "pedestal" });
  assert.equal(pLocked.ok, false);
  assert.equal(pLocked.refused.code, "socket-locked");
  ok(request(w, OWNER, "put", { id: orb2, pos: [0.3, 0, 0.5] }), "put orb2 down");

  // Unlock socket, then grab orb1 + put it down -> `removed` fires ONCE (not twice!)
  ok(request(w, OWNER, "set", { id: sock, component: "socket", value: { locked: false }, merge: true }), "unlock socket");
  events.length = 0;
  ok(request(w, OWNER, "grab", { id: orb1 }), "grab unlocked orb1");
  ok(request(w, OWNER, "put", { id: orb1, pos: [0.2, 0, 0.5] }), "put orb1 down");
  const remGrab = events.filter((e) => e.event === "removed" && e.thing === orb1);
  assert.equal(remGrab.length, 1, `expected removed once on grab+put, got ${remGrab.length}`);

  // Put orb2 into socket, then delete orb2 -> `removed` fires ONCE
  ok(request(w, OWNER, "grab", { id: orb2 }), "grab orb2 again");
  ok(request(w, OWNER, "put", { id: orb2, to: host, socket: "pedestal" }), "put orb2 into socket");
  events.length = 0;
  ok(request(w, OWNER, "delete", { id: orb2 }), "delete socketed orb2");
  const remDel = events.filter((e) => e.event === "removed" && e.thing === orb2);
  assert.equal(remDel.length, 1, `expected removed once on delete, got ${remDel.length}`);
});

// ── Row 5: wear stacks hat + glasses (root fallback on 0-joint cloud), exclusive swap, <= 8 cap, leave returns home ──
test("5. wear stacks hat + glasses on 0-joint cloud (root fallback), swaps exclusive slots, enforces <= 8 cap, returns home on leave", () => {
  const { w } = makeWorld("c7a-wear");
  ok(request(w, OWNER, "move", { to: [0, 0, 0] }), "owner arrive");

  // 0-joint cloud rig (no body-tags, no humanBones, no named joints)
  const cloudRig = { tags: {}, humanBones: {}, nodeNames: [] };
  assert.deepEqual(resolveWearBone("head", cloudRig), { node: "root", resolvedBy: "root", fallback: true });

  const makeProp = (label: string, bone: string, exclusive?: string, homePos: [number, number, number] = [1, 0, 1]) =>
    ok(request(w, OWNER, "create", {
      components: {
        label,
        transform: { pos: homePos, q: [0, 0, 0, 1], scale: [1, 1, 1] },
        home: { pos: homePos, q: [0, 0, 0, 1] },
        grabbable: { wear: { bone, ...(exclusive ? { exclusive } : {}) }, keep: "live" },
      },
    }), `create ${label}`).refs[0].id;

  const hat1 = makeProp("Top Hat", "head", "hat", [1, 0, 1]);
  const hat2 = makeProp("Crown", "head", "hat", [2, 0, 1]);
  const glasses = makeProp("Glasses", "head", "eyewear", [3, 0, 1]);

  // Stack hat + glasses on 0-joint cloud (both fall back to root)
  const wHat1 = wearThing(w, OWNER, hat1, { rigInfo: cloudRig });
  const wGlass = wearThing(w, OWNER, glasses, { rigInfo: cloudRig });
  assert.equal(wHat1.ok, true);
  assert.equal(wHat1.bone?.node, "root");
  assert.equal(wGlass.ok, true);
  assert.equal(wornByActor(w, OWNER).length, 2);

  // Exclusive slot swap: wearing hat2 replaces hat1 and returns hat1 home
  const wHat2 = wearThing(w, OWNER, hat2, { rigInfo: cloudRig });
  assert.equal(wHat2.ok, true);
  assert.equal(wHat2.swapped?.length, 1);
  assert.equal(wHat2.swapped?.[0].id, hat1);
  assert.equal(wHat2.swapped?.[0].returnedHome, true);
  assert.deepEqual(w.play.get(`${hat1}/grabbable.pose`)?.value?.pos, [1, 0, 1]);
  assert.equal(wornByActor(w, OWNER).length, 2);

  // Enforce <= 8 cap
  const extras: string[] = [];
  for (let i = 0; i < MAX_WORN_PER_PERSON - 2; i++) {
    const eid = makeProp(`Pin ${i}`, "chest", undefined, [i, 0, 2]);
    extras.push(eid);
    assert.equal(wearThing(w, OWNER, eid, { rigInfo: cloudRig }).ok, true);
  }
  assert.equal(wornByActor(w, OWNER).length, MAX_WORN_PER_PERSON);
  const ninth = makeProp("Ninth", "chest", undefined, [9, 0, 2]);
  const over = wearThing(w, OWNER, ninth, { rigInfo: cloudRig });
  assert.equal(over.ok, false);
  assert.equal(over.code, "bounds");

  // `leave` unworn all items and returns worn world props `home`
  ok(request(w, OWNER, "leave", {}), "owner leave");
  assert.equal(wornByActor(w, OWNER).length, 0);
  assert.deepEqual(w.play.get(`${hat2}/grabbable.pose`)?.value?.pos, [2, 0, 1]);
  assert.deepEqual(w.play.get(`${glasses}/grabbable.pose`)?.value?.pos, [3, 0, 1]);
  assert.equal(w.play.get(`${hat2}/grabbable.worn`), null);
});

// ── Row 6: grabbable.keep !== "log" and live-pose both refuse physics.kind: "dynamic" (conflict) ──
test("6. grabbable.keep !== 'log' and live-pose both refuse physics.kind: 'dynamic' (conflict)", () => {
  const { w } = makeWorld("c7a-conflict");

  const r1 = request(w, OWNER, "create", {
    components: {
      mesh: { shape: "box", size: [0.5, 0.5, 0.5] },
      physics: { kind: "dynamic" },
      grabbable: { keep: "live" },
    },
  });
  assert.equal(r1.ok, false);
  assert.equal(r1.refused.code, "conflict");

  const r2 = request(w, OWNER, "create", {
    components: {
      mesh: { shape: "box", size: [0.5, 0.5, 0.5] },
      physics: { kind: "dynamic" },
      grabbable: { keep: "world" },
    },
  });
  assert.equal(r2.ok, false);
  assert.equal(r2.refused.code, "conflict");

  const r3 = request(w, OWNER, "create", {
    components: {
      mesh: { shape: "box", size: [0.5, 0.5, 0.5] },
      physics: { kind: "dynamic" },
      "live-pose": { by: "script", rate: 10, maxSpeed: 25 },
    },
  });
  assert.equal(r3.ok, false);
  assert.equal(r3.refused.code, "conflict");

  // Kinematic + keep:"live" and kinematic + live-pose succeed cleanly
  ok(request(w, OWNER, "create", {
    components: {
      mesh: { shape: "box", size: [0.5, 0.5, 0.5] },
      physics: { kind: "kinematic" },
      grabbable: { keep: "live", slot: 2 },
      "live-pose": { by: "holder", rate: 15, maxSpeed: 20 },
    },
  }), "kinematic with keep:live + live-pose");
});

console.log(`[c7a-motion-wear] ${passed} passed, 0 failed`);

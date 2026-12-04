import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { gainAt, TAPER_START } from "../../shared/sound.js";
import { rangeRefusal, gateReach } from "../../server/reachgate.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const SANDBOX_PATH = path.join(REPO_ROOT, "shared/protocol/sandbox.js");

function extractPrelude(): string {
  const src = fs.readFileSync(SANDBOX_PATH, "utf8");
  const start = src.indexOf("const PRELUDE = String.raw`");
  assert.ok(start >= 0, "PRELUDE declaration found in sandbox.js");
  const bodyStart = start + "const PRELUDE = String.raw`".length;
  const end = src.indexOf("`;\n", bodyStart);
  assert.ok(end > bodyStart, "PRELUDE terminator found in sandbox.js");
  return src.slice(bodyStart, end);
}

test("sandbox PRELUDE Date.parse is strictly timezone- and DST-invariant", () => {
  const prelude = extractPrelude();
  const cases: [string, number][] = [
    ["2020-01-01T00:00", Date.UTC(2020, 0, 1, 0, 0, 0, 0)],
    ["2020-01-01 12:30", Date.UTC(2020, 0, 1, 12, 30, 0, 0)],
    // US spring-forward DST gap (2026-03-08 02:30 does not exist in America/Los_Angeles or America/New_York)
    ["2026-03-08T02:30:00", Date.UTC(2026, 2, 8, 2, 30, 0, 0)],
    ["2026-03-08 02:30:00", Date.UTC(2026, 2, 8, 2, 30, 0, 0)],
    ["2026-03-08T02:30", Date.UTC(2026, 2, 8, 2, 30, 0, 0)],
    ["2026-03-08T02:30:00.500", Date.UTC(2026, 2, 8, 2, 30, 0, 500)],
    // US fall-back DST overlap (2026-11-01 01:30 occurs twice in local time)
    ["2026-11-01T01:30:00", Date.UTC(2026, 10, 1, 1, 30, 0, 0)],
    ["2026-11-01 01:30", Date.UTC(2026, 10, 1, 1, 30, 0, 0)],
    // Europe/London spring-forward DST gap (2026-03-29 01:30)
    ["2026-03-29T01:30:00", Date.UTC(2026, 2, 29, 1, 30, 0, 0)],
    // Australia/Lord_Howe 30-minute DST shift (2026-10-04 02:15)
    ["2026-10-04T02:15:00", Date.UTC(2026, 9, 4, 2, 15, 0, 0)],
    // Non-ISO zoneless date-time strings
    ["Mar 8, 2026 02:30:00", Date.UTC(2026, 2, 8, 2, 30, 0, 0)],
    ["2026/03/08 02:30:00", Date.UTC(2026, 2, 8, 2, 30, 0, 0)],
    // Explicit offsets & date-only ISO
    ["2026-03-08T02:30:00Z", Date.UTC(2026, 2, 8, 2, 30, 0, 0)],
    ["2026-03-08T02:30:00+02:00", Date.UTC(2026, 2, 8, 0, 30, 0, 0)],
    ["2026-03-08", Date.UTC(2026, 2, 8, 0, 0, 0, 0)],
  ];

  const probe = `
    const vm = require("node:vm");
    const prelude = process.env.__PRELUDE;
    const cases = JSON.parse(process.env.__CASES);
    const ctx = vm.createContext({
      __host: () => JSON.stringify({ v: null }),
      __in: JSON.stringify({ now: 1700000000000, self: "e1", key: "s1", seed: "0".repeat(64) }),
    });
    vm.runInContext(prelude, ctx);
    const out = cases.map(([s]) => ({
      s,
      parsed: vm.runInContext("Date.parse(" + JSON.stringify(s) + ")", ctx),
      ctor: vm.runInContext("new Date(" + JSON.stringify(s) + ").getTime()", ctx),
    }));
    const invalid = vm.runInContext("Number.isNaN(Date.parse('not a real date'))", ctx);
    const tzOff = vm.runInContext("new Date().getTimezoneOffset()", ctx);
    process.stdout.write(JSON.stringify({ out, invalid, tzOff }));
  `;

  for (const tz of ["UTC", "America/Los_Angeles", "America/New_York", "Europe/London", "Australia/Lord_Howe"]) {
    const res = spawnSync(process.execPath, ["-e", probe], {
      env: { ...process.env, TZ: tz, __PRELUDE: prelude, __CASES: JSON.stringify(cases) },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, `probe failed under TZ=${tz}: ${res.stderr}`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.invalid, true, `invalid date should be NaN under TZ=${tz}`);
    assert.equal(parsed.tzOff, 0, `getTimezoneOffset should be 0 under TZ=${tz}`);
    for (let i = 0; i < cases.length; i++) {
      const [input, expected] = cases[i];
      assert.equal(parsed.out[i].parsed, expected, `Date.parse(${input}) wrong under TZ=${tz}`);
      assert.equal(parsed.out[i].ctor, expected, `new Date(${input}) wrong under TZ=${tz}`);
    }
  }
});

test("gainAt (#369): full volume within near even when near is close to or equal to radius", () => {
  // Normal case (near <= TAPER_START * radius) stays exact
  assert.equal(gainAt(0, 1.5, 12), 1);
  assert.equal(gainAt(1.5, 1.5, 12), 1);
  assert.equal(gainAt(6, 1.5, 12), 1.5 / 6);
  assert.equal(gainAt(TAPER_START * 12, 1.5, 12), 1.5 / (TAPER_START * 12));
  assert.ok(Math.abs(gainAt(11.4, 1.5, 12) - 1.5 / 11.4) < 1e-12);
  assert.ok(gainAt(11.7, 1.5, 12) > 0 && gainAt(11.7, 1.5, 12) < 1.5 / 11.7);
  assert.equal(gainAt(12, 1.5, 12), 0);
  assert.equal(gainAt(15, 1.5, 12), 0);

  // Near > TAPER_START * radius (e.g. near = 9.8, radius = 10; taper would start at 9.5)
  assert.ok(9.8 > TAPER_START * 10);
  assert.equal(gainAt(0, 9.8, 10), 1);
  assert.equal(gainAt(9.5, 9.8, 10), 1);
  assert.equal(gainAt(9.7, 9.8, 10), 1);
  assert.equal(gainAt(9.8, 9.8, 10), 1);
  // Smooth taper between near (9.8) and radius (10)
  const gMid = gainAt(9.9, 9.8, 10);
  assert.ok(gMid > 0 && gMid < 1, `expected smooth taper at d=9.9, got ${gMid}`);
  assert.ok(gainAt(9.81, 9.8, 10) > gMid && gMid > gainAt(9.99, 9.8, 10), "monotonically decreasing past near");
  assert.equal(gainAt(10, 9.8, 10), 0);

  // Edge case: near === radius
  assert.equal(gainAt(0, 10, 10), 1);
  assert.equal(gainAt(9.6, 10, 10), 1);
  assert.equal(gainAt(9.999, 10, 10), 1);
  assert.equal(gainAt(10, 10, 10), 0);
  assert.equal(gainAt(10.5, 10, 10), 0);

  // Invalid / negative distances
  assert.equal(gainAt(-1, 1.5, 12), 0);
  assert.equal(gainAt(Number.NaN, 1.5, 12), 0);
});

test("relay body range (#344): uses server-authoritative pose and rejects forged self-reported pose", () => {
  const bodies: Record<string, { at: [number, number, number] }> = {
    "u-attacker00000000000": { at: [20, 0, 0] },
    "u-target0000000000000": { at: [0, 0, 0] },
  };
  let reachAdmitsCalls = 0;
  const world: any = {
    clients: new Set<any>(),
    log: {
      live: {
        state: () => ({ entities: { "@world": { c: { "body-default": { range: 5 } } } } }),
        presence: { bodies },
      },
      reachAdmits: () => {
        reachAdmitsCalls++;
        return { ok: true, consent: "allowed" };
      },
      reachLetGo: () => {},
    },
  };
  const target: any = {
    id: "Una",
    actorId: "u-target0000000000000",
    world,
    spectator: false,
    surface: "world",
    lastPose: { p: [0, 0, 0], yaw: 0 },
  };
  const attacker: any = {
    id: "Fen",
    actorId: "u-attacker00000000000",
    world,
    spectator: false,
    surface: "world",
    // Self-reported pose forged to 0.5m away from target, while authority knows attacker is 20m away
    lastPose: { p: [0.5, 0, 0], yaw: 0 },
  };
  world.clients.add(target);
  world.clients.add(attacker);

  // 1. rangeRefusal rejects spoofed close pose because authority body is 20.0m away
  const ref = rangeRefusal(attacker, attacker.lastPose.p, target);
  assert.ok(ref && /20\.0 m away/.test(ref) && /range is 5 m/.test(ref), `expected 20.0m refusal, got ${ref}`);

  // 2. gateReach strips reach from forged close pose without consulting target consent
  const forgedPose: Record<string, unknown> = {
    p: [0.5, 0, 0],
    yaw: 0,
    reach: { rightHand: { t: { who: "Una", point: "shoulder_l" } } },
  };
  gateReach(attacker, forgedPose);
  assert.equal(forgedPose.reach, undefined, "forged close reach must be stripped");
  assert.equal(reachAdmitsCalls, 0, "consent must not be probed when authority range refuses");

  // 3. Single-packet teleport reach (no authority bodies, prior lastPose 20m away, new pose claims 0.5m away)
  delete bodies[attacker.actorId];
  attacker.lastPose = { p: [20, 0, 0], yaw: 0 };
  const teleportPose: Record<string, unknown> = {
    p: [0.5, 0, 0],
    yaw: 0,
    reach: { rightHand: { t: { who: "Una", point: "shoulder_l" } } },
  };
  gateReach(attacker, teleportPose);
  assert.equal(teleportPose.reach, undefined, "single-packet teleport reach must be stripped");

  // 4. Legitimate in-range action (both authority body and relay pose within 5m) succeeds
  bodies[attacker.actorId] = { at: [2, 0, 0] };
  attacker.lastPose = { p: [2, 0, 0], yaw: 0 };
  assert.equal(rangeRefusal(attacker, attacker.lastPose.p, target), null);
  const legPose: Record<string, unknown> = {
    p: [2, 0, 0],
    yaw: 0,
    reach: { rightHand: { t: { who: "Una", point: "shoulder_l" } } },
  };
  gateReach(attacker, legPose);
  assert.ok(legPose.reach, "legitimate in-range reach should be relayed");
  assert.equal(reachAdmitsCalls, 1);
});

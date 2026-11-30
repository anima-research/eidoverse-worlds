// test/protocol/scripting-check.ts — the script developer kit (scripting/): its types name exactly the sandbox's API, and
// each example runs through the local runner as the docs say it does.
//   bun test/protocol/scripting-check.ts
// Cases:
//   K1  scripting/world.d.ts's World members = the keys of the sandbox's `world` (read live, from inside a run)
//   K2  greeter: two arrivals, two greetings, the count kept in its component between events
//   K3  bellkeeper: a ring swings the bell (a pendulum motion), says who rang it, and world.use()s its lamp
//   K4  lighthouse: a sweep says the nearest soul and how far (world.nearby); with nobody near it says nothing
//   K5  the runner's command line prints the writes and the console
//   K6  the runner waits when its sandbox process is slow to start: its command line still runs the event, and a bare
//       SANDBOX.run with the same late start refuses "unavailable" (the control: the delay really is past the server's wait)
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { ENGINE } from "../gate/common.ts";
import { suite } from "../gate/suite.ts";

const KIT = path.join(ENGINE, "scripting");
const exists = (f: string) => fs.existsSync(path.join(KIT, f));
const RUN = exists("run.ts") ? await import(path.join(KIT, "run.ts")) : null;
const SB = await import(path.join(ENGINE, "shared/protocol/sandbox.js"));
const example = (n: string) => fs.readFileSync(path.join(KIT, "examples", n), "utf8");

// sandbox-child.js's test setting: here each sandbox process waits 1000 ms before it says it's ready. A world's server
// waits only 300 ms for a sandbox process (sandbox.js WARM_MS)
const LATE = { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", EIDO_SANDBOX_TEST_DELAY: "1000" };
const LATER = { ...LATE, EIDO_SANDBOX_TEST_DELAY: "10000" };   // K6's bare control: far past the 300 ms bound, so a paused runner can't let the process become ready in time
const out = (r: any) => r.stdout.toString() + r.stderr.toString();

type Case = { id: string; what: string; run: () => any; good: (o: any) => boolean };
const cases: Case[] = [
  { id: "K1", what: "scripting/world.d.ts's World members are exactly the sandbox's world object's keys", run() {
      const r = SB.runScript({ text: `world.set("self", "t/keys", Object.keys(world).sort());`, self: "k", key: "script:k", event: { on: "load" }, now: 0, seed: "0".repeat(64), st: { entities: { k: { born: 0, c: {} } }, diagnostics: [] } });
      const live = r.ok ? r.ops[0].value : null;
      const dts = exists("world.d.ts") ? fs.readFileSync(path.join(KIT, "world.d.ts"), "utf8") : "";
      const body = /interface World \{([\s\S]*?)\n\}/.exec(dts)?.[1] ?? "";
      const typed = [...new Set([...body.matchAll(/^\s*(?:readonly\s+)?([a-zA-Z_$][\w$]*)\s*[(:]/gm)].map((m) => m[1]))].sort();
      return { live, typed }; },
    good: (o) => Array.isArray(o.live) && o.live.includes("use") && o.live.includes("nearby") && JSON.stringify(o.live) === JSON.stringify(o.typed) },
  { id: "K2", what: "greeter: two arrivals get two greetings; its count lives in a component and carries between events", run() {
      if (!RUN) return { absent: true };
      return RUN.runEvents(example("greeter.js"), { self: "sign", knobs: { greeting: "welcome to the meadow" }, events: [{ on: "enter", by: "you" }, { on: "enter", by: "kit" }] }); },
    good: (o) => JSON.stringify(o.says) === JSON.stringify(["welcome to the meadow, you — you are visitor #1", "welcome to the meadow, kit — you are visitor #2"]) && o.state?.sign?.["example.org/greeter"]?.met === 2 && o.failed.length === 0 },
  { id: "K3", what: "bellkeeper: a ring swings the bell (pendulum), says who rang it, and world.use()s the lamp it names; another action does nothing", run() {
      if (!RUN) return { absent: true };
      return RUN.runEvents(example("bellkeeper.js"), { self: "bell1", knobs: { period: 2, note: "the bell tolls", lamp: "lamp1" }, events: [{ on: "use", action: "ring", by: "you" }, { on: "use", action: "kick", by: "you" }] }); },
    good: (o) => o.state?.bell1?.motion?.type === "pendulum" && o.state.bell1.motion.period === 2 && o.state.bell1["example.org/bellkeeper"]?.rings === 1
      && JSON.stringify(o.says) === JSON.stringify(["the bell tolls (1) — rung by you"]) && JSON.stringify(o.uses) === '[{"id":"lamp1","action":"toggle"}]' && o.failed.length === 0 },
  { id: "K4", what: "lighthouse: each sweep counts; with people near it names the nearest and how far (world.nearby); with nobody near it says nothing", run() {
      if (!RUN) return { absent: true };
      const near = RUN.runEvents(example("lighthouse.js"), { self: "lamp1", knobs: { text: "all clear", r: 20 }, people: [{ id: "far", d: 12.5 }, { id: "you", d: 3.25 }], events: [{ on: "tick" }, { on: "tick" }] });
      const none = RUN.runEvents(example("lighthouse.js"), { self: "lamp1", knobs: { r: 20 }, people: [], events: [{ on: "tick" }] });
      return { near: near.says, sweeps: near.state?.lamp1?.["example.org/lighthouse"]?.sweeps, none: none.says, noneSweeps: none.state?.lamp1?.["example.org/lighthouse"]?.sweeps, failed: [...near.failed, ...none.failed] }; },
    good: (o) => JSON.stringify(o.near) === JSON.stringify(["all clear — sweep 1; 2 in view, the nearest you at 3.25 m", "all clear — sweep 2; 2 in view, the nearest you at 3.25 m"]) && o.sweeps === 2 && o.none.length === 0 && o.noneSweeps === 1 && o.failed.length === 0 },
  { id: "K5", what: "the runner's command line: --self, --knobs, --use print the writes, the says, the uses and the console", run() {
      const r = Bun.spawnSync(["bun", path.join(KIT, "run.ts"), path.join(KIT, "examples/bellkeeper.js"), "--self", "bell1", "--knobs", '{"lamp":"lamp1"}', "--use", '{"action":"ring","by":"you"}'], { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
      const ref = RUN?.runEvents(example("bellkeeper.js"), { self: "bell1", knobs: { lamp: "lamp1" }, events: [{ on: "use", action: "ring", by: "you" }] });   // what it must print, from the runner itself
      return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString(), says: ref?.says ?? [], console: ref?.console ?? [] }; },
    good: (o) => o.code === 0 && /set bell1 motion .*pendulum/.test(o.out) && o.says.length === 1 && o.console.length === 1 && o.says.every((t: string) => o.out.includes(`  say ${JSON.stringify(t)}`)) && o.console.every((t: string) => o.out.includes(`  console ${t}`)) && /use lamp1 toggle/.test(o.out) },   // each under its label: speech and console told apart
  { id: "K6", what: "the runner waits when its sandbox process is slow to start, so the first event still runs on a busy machine", run() {
      if (!SB.SANDBOX.isolated()) return { na: "scripts run in-process on this host (no sandbox process to wait for)" };
      const cli = Bun.spawnSync(["bun", path.join(KIT, "run.ts"), path.join(KIT, "examples/bellkeeper.js"), "--self", "bell1", "--use", '{"action":"ring","by":"you"}'], { cwd: ENGINE, env: LATE });
      const bare = Bun.spawnSync(["bun", "-e", `const { SANDBOX } = await import(${JSON.stringify(path.join(ENGINE, "shared/protocol/sandbox.js"))});
        const r = SANDBOX.run({ text: "", self: "k", key: "script:k", event: { on: "load" }, now: 0, seed: "0".repeat(64), st: { entities: { k: { born: 0, c: {} } } } });
        console.log(JSON.stringify({ ok: r.ok, code: r.code ?? null }));`], { cwd: ENGINE, env: LATER });
      return { code: cli.exitCode, out: out(cli), bare: bare.stdout.toString().trim().split("\n").pop() }; },
    good: (o) => o.code === 0 && /set bell1 motion .*pendulum/.test(o.out) && !/failed/.test(o.out) && o.bare === '{"ok":false,"code":"unavailable"}' },
];

const S = suite("scripting-check", { cap: 700 });
for (const c of cases) {
  if (!S.runs(c.id)) continue;
  let o: any, good = false;
  try { o = c.run(); good = !o?.absent && !o?.na && !!c.good(o); } catch (e: any) { o = { threw: `${e?.constructor?.name}: ${e?.message}`.slice(0, 300) }; }
  if (o?.na) S.na(`${c.id} ${c.what}`, o.na); else S.check(`${c.id} ${c.what}`, good, o);
}
S.done();

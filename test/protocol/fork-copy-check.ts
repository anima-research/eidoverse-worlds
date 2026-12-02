// test/protocol/fork-copy-check.ts — a fork copies its source's state; it never re-authors it (server/worldlog.ts forkWorld,
// verbs.js fork-copy). In-process, against the real forkWorld and the engine's catalogue.
// usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/protocol/fork-copy-check.ts
//   FC1 a world holding one of everything the authority fills in or stamps when a value is WRITTEN (a home elsewhere, a
//       reset target with no home, a playing sound, a motion, a sky, a measured collider and model hash, a value a
//       reaction wrote without its defaults, a rest pose the engine left unrounded), or a script the copy's own changes would
//       wake (changed:<comp>), forks, and the fork's state is the
//       source's, component for component. Five kinds refused a fork on 28a53fdb6 (homes, reset homes, defaults, a rest
//       pose's rounding, the script); the other five guard the per-site exceptions the seam replaced
//   FC2 a world stamped with an engine version the server no longer carries, big enough to copy in several acts, forks
//       with the version it holds: no restamp runs between the copy's acts (it runs at the fork's first act after)
//   FC3 every act of the copy is fork-copy, and its change ops are the source's components exactly
//   FC4 a world main stored with a keyed motion's node beside a look-at on that node (main compared keys) still forks
//   FC5 a legacy world whose parent holds order (dropped: today's door strips it) forks with it
//   FC6 a copy act refused for a reason that names no thing (the byte rate) still says where the copy stopped
// @ts-nocheck
import "../harness/fixture-ids.ts";   // fixtures seed the ids they read (R 10-17: writers never choose ids)
import fs from "node:fs";
import path from "node:path";
import { scratch } from "../gate/common.ts";
import { suite } from "../gate/suite.ts";

const root = scratch("forkcopy");
const W = path.join(root, "worlds"); fs.mkdirSync(W, { recursive: true });
Object.assign(process.env, { WORLDS_DIR: W, OPT_DIR: path.join(root, "opt"), EIDOVERSE_DIR: path.join(root, "library"), SKIP_OPT_SWEEP: "1" });
// hermetic: the one model is the repo's prop fixture, as this run's library file (hashed) and its store's mirror (measured)
for (const d of ["opt", "library"]) { fs.mkdirSync(path.join(root, d, "props"), { recursive: true }); fs.copyFileSync(path.join(import.meta.dir, "../fixtures/props/ball.glb"), path.join(root, d, "props", "ball.glb")); }
const { request } = await import("../../shared/protocol/authority.js");
const { opsQuiet } = await import("../../shared/protocol/authority/storage.js");
const { ENGINES } = await import("../../shared/protocol/simlayer.js");
const { openLive } = await import("../../server/livehost.ts");
const { ENGINE_CATALOGUE, warm } = await import("../../server/modelcatalogue.ts");
const { forkWorld } = await import("../../server/worldlog.ts");
const { ok, done } = suite("fork-copy-check", { quiet: true });

const MODEL = "props/ball.glb";   // measured (a collider shape) and hashed by the engine's catalogue
await warm([MODEL]);
let now = 1800000000000;
function world(name, scripted = false) {   // scripted: the host's script sandbox runs (forkWorld's copy opens with it too)
  const dir = path.join(W, name); fs.mkdirSync(dir, { recursive: true });
  const w = openLive(dir, name, { now: () => now, custodyFile: path.join(W, ".custody.json"), nameOf: () => null, kindOf: () => "human", ...(scripted ? {} : { scripts: null }), catalogue: ENGINE_CATALOGUE });
  const refused = [];
  const call = (verb, args = {}) => { now += 100; const r = request(w, "rowan", verb, args); if (!r.ok) refused.push(`${verb}: ${r.refused?.code} ${r.refused?.reason}`); return r; };
  call("create-world", { title: name });
  return { w, call, refused };
}
// the source's components and the fork's, side by side, wherever they differ (the founding act's about and role aside)
const skip = (id, k) => id === "@world" && (k === "about" || k === "roles:rowan");
function differences(a, b) {
  const out = [];
  for (const id of new Set([...Object.keys(a.entities), ...Object.keys(b.entities)]))
    for (const k of new Set([...Object.keys(a.entities[id]?.c ?? {}), ...Object.keys(b.entities[id]?.c ?? {})])) {
      if (skip(id, k)) continue;
      const x = JSON.stringify(a.entities[id]?.c[k]), y = JSON.stringify(b.entities[id]?.c[k]);
      if (x !== y) out.push({ at: `${id}.${k}`, source: x?.slice(0, 160), fork: y?.slice(0, 160) }); }
  return out;
}
const fork = (name, w) => { const r = forkWorld({ name, live: w }, `${name}-fork`, "rowan");
  const copy = r.ok ? openLive(path.join(W, `${name}-fork`), `${name}-fork`, { now: () => now, custodyFile: path.join(W, ".custody.json"), scripts: null, catalogue: ENGINE_CATALOGUE }) : null;
  return { r, copy }; };

// a source as an older server stored it: the live world, but the state the fork reads also holds what today's door won't
// write (plant edits a copy of it). forkWorld reads only the source's state, entries, head and name
const holding = (w, plant) => new Proxy(w, { get: (t, k) => k === "state" ? () => { const st = structuredClone(t.state()); plant(st); return st; }
  : typeof t[k] === "function" ? t[k].bind(t) : t[k] });

// ---- FC1 ----
// one world per kind, so a red names the kind; each is built by the ordinary requests a person (or the engine) sends
const KINDS = {
  "a returning grabbable whose home is elsewhere (stampHomes)": (c) => {
    c("create", { id: "g-1", components: { label: "g", grabbable: { release: "return" } } });
    c("set", { id: "g-1", component: "home", value: { pos: [5, 0, 5], q: [0, 0, 0, 1] } }); },
  "a reset's target whose home was taken away (stampResetHomes)": (c) => {
    c("create", { id: "t-1", components: { label: "t" } });
    c("create", { id: "b-1", components: { label: "button", reactions: { press: { kind: "reset", targets: ["t-1"] } } } });
    c("delete", { id: "t-1", component: "home" }); },
  "a playing sound (stampMedia's t0)": (c) => c("create", { id: "s-1", components: { sound: { src: "https://example.org/a.ogg" } } }),
  "a sound a reaction started (the play handler's t0)": (c) => {
    c("create", { id: "s-2", components: { sound: { src: "https://example.org/a.ogg", playing: false }, reactions: { ring: { kind: "play" } } } });
    c("use", { id: "s-2", action: "ring" }); },
  "a motion (its stamped t0 and filled defaults)": (c) => c("create", { id: "m-1", components: { motion: { type: "spin", axis: "y", degPerSec: 10 } } }),
  "a sky (its stamped ts)": (c) => c("sky", { hours: 9, rate: 1 }),
  "a value a reaction wrote without its defaults (resolve's materialize)": (c) => {
    c("create", { id: "l-1", components: { label: "lamp", reactions: { flip: { kind: "set", component: "light", value: { kind: "point" } } } } });
    c("use", { id: "l-1", action: "flip" }); },
  "a measured collider and its model's hash, under a running engine (stampShapes, stampModelHash)": (c) => {
    c("set", { id: "@world", component: "physics-engine", value: { engine: "eidosim" } });
    c("create", { id: "k-1", model: MODEL, place: { at: [3, 3] } });
    c("create", { id: "k-2", components: { mesh: { shape: "box" }, motion: { type: "spin", axis: "y", degPerSec: 5 } }, place: { at: [-3, 3] } }); },
  "a rest pose the engine left unrounded (resolve's transform rounding)": (c) => {
    c("set", { id: "@world", component: "physics-engine", value: { engine: "eidosim" } });
    c("create", { id: "p-1", components: { mesh: { shape: "box", size: [0.3, 0.3, 0.3] }, physics: { kind: "dynamic", who: "member" }, grabbable: {} } });
    c("move", { to: [0, 0, -0.5] }); c("grab", { id: "p-1" }); c("throw", { id: "p-1", v: [0.3, 1.7, 1.1] });
    for (let i = 0; i < 40; i++) { now += 200; c("wait", {}); } },
  // not a stamp: a script woken by the copy's own changes (changed:<comp>) wrote into the copy between its acts (cold read)
  "a script that answers changed:label (drainAll inside the copy)": (c) => {
    c("create", { id: "ea", components: { label: "a" } }); c("create", { id: "eb", components: { label: "b" } });
    const u = c("upload", { text: `world.on("changed:label", () => world.set("self", "t/n", (world.get("self", "t/n") ?? 0) + 1));\n` });
    c("set", { id: "ea", component: "script:count", value: { src: u.src, scope: { ids: ["self", "eb"], comps: ["t/n"] }, on: ["changed:label"] } });
    c("set", { id: "eb", component: "label", value: "b2" }); },
};
const SCRIPTED = new Set(["a script that answers changed:label (drainAll inside the copy)"]);
const fc1 = {}; let n = 0;
for (const [kind, build] of Object.entries(KINDS)) {
  const name = `fc1-${++n}`; const { w, call, refused } = world(name, SCRIPTED.has(kind)); await build(call);
  const { r, copy } = fork(name, w);
  fc1[kind] = { setup: refused, fork: r.ok ? "ok" : r.err, differences: copy ? differences(w.state(), copy.state()) : null };
}
// the setup did what it says (each kind is really in its source), so a green isn't a world with nothing in it
{ const st = (i) => openLive(path.join(W, `fc1-${i}`), `fc1-${i}`, { now: () => now, custodyFile: path.join(W, ".custody.json"), scripts: null, catalogue: ENGINE_CATALOGUE }).state().entities;
  const has = { home: JSON.stringify(st(1)["g-1"]?.c.home?.pos) === "[5,0,5]", reset: !st(2)["t-1"]?.c.home && !!st(2)["b-1"]?.c.reactions,
    sound: typeof st(3)["s-1"]?.c.sound?.t0 === "number", play: st(4)["s-2"]?.c.sound?.playing === true && typeof st(4)["s-2"]?.c.sound?.t0 === "number",
    motion: typeof st(5)["m-1"]?.c.motion?.t0 === "number", sky: typeof st(6)["@world"]?.c.sky?.ts === "number",
    bare: JSON.stringify(st(7)["l-1"]?.c.light) === '{"kind":"point"}',
    shape: !!st(8)["k-1"]?.c.physics?.shape && /^sha256:/.test(st(8)["k-1"]?.c["model-hash"] ?? "") && st(8)["k-2"]?.c.physics?.kind === "kinematic",
    rest: (st(9)["p-1"]?.c.transform?.pos ?? []).some((x) => Math.round(x * 1000) / 1000 !== x), script: st(10)["ea"]?.c["t/n"] === 1 };
  ok(Object.values(has).every(Boolean) && Object.values(fc1).every((x) => !x.setup.length), "FC1 (setup) each source holds its kind, built by ordinary requests", { has, setup: Object.fromEntries(Object.entries(fc1).map(([k, x]) => [k, x.setup])) }); }
const bad = Object.entries(fc1).filter(([, x]) => x.fork !== "ok" || x.differences?.length);
ok(!bad.length, "FC1 a world holding any kind the authority fills in or stamps on a write forks, and the fork holds exactly what its source does", Object.fromEntries(bad));

// ---- FC2 ----
{ const NEW = "eidosim@1.0.0", OLD = "eidosim@0.9.0", E = ENGINES[NEW];
  const { w, call, refused } = world("fc2");
  delete ENGINES[NEW]; ENGINES[OLD] = E;   // the old server stamps its own version
  try { call("set", { id: "@world", component: "physics-engine", value: { engine: "eidosim" } });
    for (let i = 0; i < 30; i++) call("create", { id: `big-${i}`, components: { label: "x", "example.org/note": { text: "y".repeat(30000) } } }); }
  finally { delete ENGINES[OLD]; ENGINES[NEW] = E; }
  const { r, copy } = fork("fc2", w);
  const acts = copy ? copy.entries.filter((e) => e.kind === "request" && e.verb === "fork-copy").length : 0;
  ok(!refused.length && w.state().entities["@world"].c["physics-engine"].engine === OLD && r.ok && acts > 1 && !differences(w.state(), copy.state()).length,
    "FC2 a big world on an engine version this server doesn't carry copies in several acts, with the version it holds (no restamp between them)",
    { refused, fork: r.ok ? "ok" : r.err, acts, differences: copy ? differences(w.state(), copy.state()) : null });
  // after the fork, its first act restamps it like its source (phys-check R6: an inherited version isn't the owner's word)
  if (copy) { now += 100; request(copy, "rowan", "look", {});
    ok(copy.state().entities["@world"].c["physics-engine"].engine === NEW, "FC2 the fork's first act after the copy restamps the inherited version", copy.state().entities["@world"].c["physics-engine"]); } }

// ---- FC3 ----
{ const name = "fc1-8"; const src = openLive(path.join(W, name), name, { now: () => now, custodyFile: path.join(W, ".custody.json"), scripts: null, catalogue: ENGINE_CATALOGUE });
  const copy = openLive(path.join(W, `${name}-fork`), `${name}-fork`, { now: () => now, custodyFile: path.join(W, ".custody.json"), scripts: null, catalogue: ENGINE_CATALOGUE });
  const E = copy.entries; const changes = E.filter((e) => e.kind === "change" && E[e.cause]?.verb === "fork-copy");
  const written = changes.flatMap((e) => opsQuiet(e)).filter((o) => o.op === "set");
  const st = src.state().entities;
  const off = written.filter((o) => JSON.stringify(st[o.id]?.c[o.comp]) !== JSON.stringify(o.value)).map((o) => `${o.id}.${o.comp}`);
  const missing = Object.entries(st).flatMap(([id, e]) => Object.keys(e.c).filter((k) => !skip(id, k) && !written.some((o) => o.id === id && o.comp === k)).map((k) => `${id}.${k}`));
  ok(changes.length > 0 && E.filter((e) => e.kind === "request" && e.actor !== "system").slice(1).every((e) => e.verb === "fork-copy") && !off.length && !missing.length,
    "FC3 the copy's acts are fork-copy, and what they wrote is each source component as it stands, no more and no less", { changes: changes.length, off, missing }); }

// ---- FC4 ----
{ const { w, call, refused } = world("fc4");
  call("create", { id: "r-1", model: MODEL, place: { at: [0, 3] } });
  call("set", { id: "r-1", component: "motion:foo", value: { type: "spin", axis: [0, 1, 0], degPerSec: 10, node: "bar" } });
  call("set", { id: "r-1", component: "look-at:baz", value: { target: "@viewer" } });
  const src = holding(w, (st) => { const c = st.entities["r-1"].c; c["look-at:bar"] = c["look-at:baz"]; delete c["look-at:baz"]; });
  const { r, copy } = fork("fc4", src); const held = src.state().entities["r-1"]?.c ?? {};
  ok(!refused.length && held["motion:foo"]?.node === "bar" && !!held["look-at:bar"] && r.ok && !differences(src.state(), copy.state()).length,
    "FC4 a world holding motion:foo {node: 'bar'} and look-at:bar (main's check compared keys) forks, and the fork holds what its source does",
    { refused, fork: r.ok ? "ok" : r.err, differences: copy ? differences(src.state(), copy.state()) : null }); }

// ---- FC5 ----
{ const { w, call, refused } = world("fc5");
  call("create", { id: "h-1", components: { label: "host" } }); call("create", { id: "c-1", components: { label: "child", parent: { to: "h-1" } } });
  const src = holding(w, (st) => { st.entities["c-1"].c.parent = { ...st.entities["c-1"].c.parent, order: "a0" }; });
  const { r, copy } = fork("fc5", src);
  const live = call("set", { id: "c-1", component: "parent", value: { to: "h-1", order: "a0" } }), stored = w.state().entities["c-1"]?.c.parent;
  ok(!refused.length && src.state().entities["c-1"]?.c.parent?.order === "a0" && r.ok && copy.state().entities["c-1"]?.c.parent?.order === "a0" && !differences(src.state(), copy.state()).length
    && live.ok && JSON.stringify(stored) === '{"to":"h-1"}',
    "FC5 a legacy world whose parent holds order forks, and the fork holds the parent as its source does; an ordinary set still drops order",
    { refused, fork: r.ok ? "ok" : r.err, differences: copy ? differences(src.state(), copy.state()) : null, stored }); }

// ---- FC6 ----
{ const { w, call, refused } = world("fc6");
  for (let i = 0; i < 50; i++) { now += 1000; call("create", { id: `big6-${i}`, components: { label: "x", "example.org/note": { text: "y".repeat(30000) } } }); }
  const { r } = fork("fc6", w); const at = /"(big6-\d+)"/.exec(r.ok ? "" : r.err)?.[1];
  ok(!refused.length && !r.ok && /\brate\b/.test(r.err) && !!at && !!w.state().entities[at],
    "FC6 a copy act refused for the byte rate (a reason that names no thing) says which thing its act began with", { refused, fork: r.ok ? "ok" : r.err, at }); }

fs.rmSync(root, { recursive: true, force: true });
done();

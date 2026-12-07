// test/protocol/fork-copy-check.ts — a fork copies its source's state; it never re-authors it (server/worldlog.ts forkWorld,
// verbs.js fork-copy). In-process, against the real forkWorld and the engine's catalogue.
// usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/protocol/fork-copy-check.ts
//   FC1 a world holding one of each kind below forks, and the fork's state is the source's, component for component. The
//       kinds: something the authority fills in or stamps when a value is written (a home elsewhere, a reset target with
//       no home, a playing sound, a motion a reaction started, a sky, a model measured since, a value a reaction wrote
//       without its defaults, a rest pose the engine left unrounded); a script the copy's own changes would wake
//       (changed:<comp>); a founding default the source deleted (bounds, default-role, about); a blurb; a $word a script stored
//       under a ref key. Eleven refused a fork on main, and main's fork dropped the blurb. The sky and the model guard
//       the per-site exceptions the seam replaced
//   FC2 a world stamped with an engine version the server no longer carries, big enough to copy in several acts, forks
//       with the version it holds: no restamp runs between the copy's acts (it runs at the fork's first act after)
//   FC3 every act of the copy is fork-copy, and its change ops are the source's components exactly
//   FC5 a legacy world whose parent holds order (dropped: today's door strips it) forks with it
//   FC6 a copy refused at a later step says which step of how many it was, the thing it began with when that isn't the
//       world's own values, and that no fork was created (none is left behind)
//   FC7 a malformed fork-copy request (null, no args, another verb, not a list, components not an object, a delete with
//       no component) is refused, never thrown, and changes nothing; forkCopy leaves CTX.forking as it found it
//   FC8 a 1.5 MB world forks: the copy isn't charged to the forker's live byte rate (2 MiB in 10 s), which refused it on main;
//       nor is it counted against the forker's first writes in the fork afterwards
//   FC9 the copy yields between its acts; a redaction in the source after an act of the copy, with more to come, refuses the
//       fork (it would keep what was redacted), and none is left behind
//   FC10 one fork at a time per forker: a second while the first runs is refused (and leaves nothing); the guard is let go
//       after a fork that succeeds, one that is refused, and one that throws
//   FC11 a world whose state is over the server's fork cap (FORK_MAX_MB, 4 here) is refused before anything is copied, in
//       words that say how big it is, what the limit is, and that the operator can raise it; none is left behind
//   FC12 a forker who stops being an owner of the source while the copy runs gets no fork, and none is left behind
//   FC13 a person's refused fork-copy requests count toward their act rate like any other refused request: only the
//       server's accepted copy and the changes it caused are left out of it
//   FC14 a world of multi-byte text (CJK, 3 bytes a character in UTF-8) forks: the copy's acts are sized in bytes, so none
//       passes the 1 MiB a log line holds
//   FC15 an old world's log (member in a who, {roles}, a handler's who, default-role and role-defs) forks with the real
//       forkWorld: the fold read basic there (fold.js foldedValue), so the copy equals its source
// @ts-nocheck
import "../harness/fixture-ids.ts";   // fixtures seed the ids they read (R 10-17: writers never choose ids)
import fs from "node:fs";
import path from "node:path";
import { scratch } from "../gate/common.ts";
import { suite } from "../gate/suite.ts";

const root = scratch("forkcopy");
const W = path.join(root, "worlds"); fs.mkdirSync(W, { recursive: true });
Object.assign(process.env, { WORLDS_DIR: W, OPT_DIR: path.join(root, "opt"), EIDOVERSE_DIR: path.join(root, "library"), SKIP_OPT_SWEEP: "1", FORK_MAX_MB: "4" });
for (const d of ["opt", "library"]) { fs.mkdirSync(path.join(root, d, "props"), { recursive: true }); fs.copyFileSync(path.join(import.meta.dir, "../fixtures/props/ball.glb"), path.join(root, d, "props", "ball.glb")); }
const { request, forkCopy } = await import("../../shared/protocol/authority.js");
const { CTX } = await import("../../shared/protocol/authority/ctx.js");
const { RATE_DEFAULT } = await import("../../shared/protocol/authority/gate.js");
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
const skip = (id, k) => id === "@world" && k === "roles:rowan";
function differences(a, b) {
  const out = [];
  for (const id of new Set([...Object.keys(a.entities), ...Object.keys(b.entities)]))
    for (const k of new Set([...Object.keys(a.entities[id]?.c ?? {}), ...Object.keys(b.entities[id]?.c ?? {})])) {
      if (skip(id, k)) continue;
      const x = JSON.stringify(a.entities[id]?.c[k]), y = JSON.stringify(b.entities[id]?.c[k]);
      if (x !== y) out.push({ at: `${id}.${k}`, source: x?.slice(0, 160), fork: y?.slice(0, 160) }); }
  return out;
}
const holding = (w, plant) => new Proxy(w, { get: (t, k) => k === "state" ? () => { const st = structuredClone(t.state()); plant(st); return st; }
  : typeof t[k] === "function" ? t[k].bind(t) : t[k] });
const fork = async (name, w) => { const r = await forkWorld({ name, live: w }, `${name}-fork`, "rowan");
  const copy = r.ok ? openLive(path.join(W, `${name}-fork`), `${name}-fork`, { now: () => now, custodyFile: path.join(W, ".custody.json"), scripts: null, catalogue: ENGINE_CATALOGUE }) : null;
  return { r, copy }; };

// ---- FC1 ----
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
  "a motion a reaction started, stored without a t0 (resolve's stamp)": (c) => {
    c("create", { id: "m-1", components: { label: "fan", reactions: { go: { kind: "set", component: "motion", value: { type: "spin", axis: [0, 1, 0], degPerSec: 10 } } } } });
    c("use", { id: "m-1", action: "go" }); },
  "a sky (its stamped ts)": (c) => c("sky", { hours: 9, rate: 1 }),
  "a value a reaction wrote without its defaults (resolve's materialize)": (c) => {
    c("create", { id: "l-1", components: { label: "lamp", reactions: { flip: { kind: "set", component: "light", value: { kind: "point" } } } } });
    c("use", { id: "l-1", action: "flip" }); },
  "a model the catalogue measured after it was stored, under a running engine (stampModelHash)": (c) => {
    c("set", { id: "@world", component: "physics-engine", value: { engine: "eidosim" } });
    c("create", { id: "k-1", model: MODEL, place: { at: [3, 3] } });
    c("create", { id: "k-2", components: { mesh: { shape: "box" }, motion: { type: "spin", axis: "y", degPerSec: 5 } }, place: { at: [-3, 3] } }); },
  "a rest pose the engine left unrounded (resolve's transform rounding)": (c) => {
    c("set", { id: "@world", component: "physics-engine", value: { engine: "eidosim" } });
    c("create", { id: "p-1", components: { mesh: { shape: "box", size: [0.3, 0.3, 0.3] }, physics: { kind: "dynamic", who: "basic" }, grabbable: {} } });
    c("move", { to: [0, 0, -0.5] }); c("grab", { id: "p-1" }); c("throw", { id: "p-1", v: [0.3, 1.7, 1.1] });
    for (let i = 0; i < 40; i++) { now += 200; c("wait", {}); } },
  "a script that answers changed:label (drainAll inside the copy)": (c) => {
    c("create", { id: "ea", components: { label: "a" } }); c("create", { id: "eb", components: { label: "b" } });
    const u = c("upload", { text: `world.on("changed:label", () => world.set("self", "t/n", (world.get("self", "t/n") ?? 0) + 1));\n` });
    c("set", { id: "ea", component: "script:count", value: { src: u.src, scope: { ids: ["self", "eb"], comps: ["t/n"] }, on: ["changed:label"] } });
    c("set", { id: "eb", component: "label", value: "b2" }); },
  "a world whose bounds were deleted (a founding default the source lacks)": (c) => c("delete", { id: "@world", component: "bounds" }),
  "a world whose default-role was deleted (a founding default the source lacks)": (c) => c("delete", { id: "@world", component: "default-role" }),
  "a world with a blurb (about.text)": (c) => c("set", { id: "@world", component: "about", value: { name: "fc1-13", text: "a quiet place" } }),
  "a script's value holding a $word under a ref key (placeholder substitution)": (c) => {
    c("create", { id: "ec", components: { label: "c" } });
    const u = c("upload", { text: `world.on("changed:label", () => world.set("self", "example.org/x", { to: "$nope", ids: ["$5"] }));\n` });
    c("set", { id: "ec", component: "script:mark", value: { src: u.src, scope: { ids: ["self"], comps: ["example.org/x"] }, on: ["changed:label"] } });
    c("set", { id: "ec", component: "label", value: "c2" }); },
  "a world whose about was deleted (a founding default the source lacks)": (c) => c("delete", { id: "@world", component: "about" }),
};
const SCRIPTED = new Set(["a script that answers changed:label (drainAll inside the copy)", "a script's value holding a $word under a ref key (placeholder substitution)"]);
const PLANT = {   // a source as an older server stored it (holding)
  ["a model the catalogue measured after it was stored, under a running engine (stampModelHash)"]: (st) => { delete st.entities["k-1"].c["model-hash"]; },
};
const fc1 = {}; let n = 0;
for (const [kind, build] of Object.entries(KINDS)) {
  const name = `fc1-${++n}`; const { w, call, refused } = world(name, SCRIPTED.has(kind)); await build(call);
  const src = PLANT[kind] ? holding(w, PLANT[kind]) : w; const { r, copy } = await fork(name, src);
  fc1[kind] = { setup: refused, fork: r.ok ? "ok" : r.err, differences: copy ? differences(src.state(), copy.state()) : null };
}
{ const st = (i) => openLive(path.join(W, `fc1-${i}`), `fc1-${i}`, { now: () => now, custodyFile: path.join(W, ".custody.json"), scripts: null, catalogue: ENGINE_CATALOGUE }).state().entities;
  const has = { home: JSON.stringify(st(1)["g-1"]?.c.home?.pos) === "[5,0,5]", reset: !st(2)["t-1"]?.c.home && !!st(2)["b-1"]?.c.reactions,
    sound: typeof st(3)["s-1"]?.c.sound?.t0 === "number", play: st(4)["s-2"]?.c.sound?.playing === true && typeof st(4)["s-2"]?.c.sound?.t0 === "number",
    motion: !!st(5)["m-1"]?.c.motion && st(5)["m-1"].c.motion.t0 === undefined, sky: typeof st(6)["@world"]?.c.sky?.ts === "number",
    bare: JSON.stringify(st(7)["l-1"]?.c.light) === '{"kind":"point"}',
    shape: !!st(8)["k-1"]?.c.physics?.shape && /^sha256:/.test(st(8)["k-1"]?.c["model-hash"] ?? "") && st(8)["k-2"]?.c.physics?.kind === "kinematic",
    rest: (st(9)["p-1"]?.c.transform?.pos ?? []).some((x) => Math.round(x * 1000) / 1000 !== x), script: st(10)["ea"]?.c["t/n"] === 1,
    bounds: !st(11)["@world"]?.c.bounds, role: !st(12)["@world"]?.c["default-role"], blurb: st(13)["@world"]?.c.about?.text === "a quiet place",
    word: JSON.stringify(st(14)["ec"]?.c["example.org/x"]) === '{"to":"$nope","ids":["$5"]}', noAbout: !!st(15)["@world"] && !st(15)["@world"].c.about };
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
  const { r, copy } = await fork("fc2", w);
  const acts = copy ? copy.entries.filter((e) => e.kind === "request" && e.verb === "fork-copy").length : 0;
  ok(!refused.length && w.state().entities["@world"].c["physics-engine"].engine === OLD && r.ok && acts > 1 && !differences(w.state(), copy.state()).length,
    "FC2 a big world on an engine version this server doesn't carry copies in several acts, with the version it holds (no restamp between them)",
    { refused, fork: r.ok ? "ok" : r.err, acts, differences: copy ? differences(w.state(), copy.state()) : null });
  if (copy) { now += 100; request(copy, "rowan", "look", {});
    ok(copy.state().entities["@world"].c["physics-engine"].engine === NEW, "FC2 the fork's first act after the copy restamps the inherited version", copy.state().entities["@world"].c["physics-engine"]); } }

// ---- FC3 ----
{ const name = "fc1-8"; const src = openLive(path.join(W, name), name, { now: () => now, custodyFile: path.join(W, ".custody.json"), scripts: null, catalogue: ENGINE_CATALOGUE });
  const copy = openLive(path.join(W, `${name}-fork`), `${name}-fork`, { now: () => now, custodyFile: path.join(W, ".custody.json"), scripts: null, catalogue: ENGINE_CATALOGUE });
  const E = copy.entries; const changes = E.filter((e) => e.kind === "change" && E[e.cause]?.verb === "fork-copy");
  const written = changes.flatMap((e) => opsQuiet(e)).filter((o) => o.op === "set");
  const held = structuredClone(src.state()); PLANT["a model the catalogue measured after it was stored, under a running engine (stampModelHash)"](held); const st = held.entities;
  const off = written.filter((o) => JSON.stringify(st[o.id]?.c[o.comp]) !== JSON.stringify(o.value)).map((o) => `${o.id}.${o.comp}`);
  const missing = Object.entries(st).flatMap(([id, e]) => Object.keys(e.c).filter((k) => !skip(id, k) && !written.some((o) => o.id === id && o.comp === k)).map((k) => `${id}.${k}`));
  ok(changes.length > 0 && E.filter((e) => e.kind === "request" && e.actor !== "system").slice(1).every((e) => e.verb === "fork-copy") && !off.length && !missing.length,
    "FC3 the copy's acts are fork-copy, and what they wrote is each source component as it stands, no more and no less", { changes: changes.length, off, missing }); }

// ---- FC5 ----
{ const { w, call, refused } = world("fc5");
  call("create", { id: "h-1", components: { label: "host" } }); call("create", { id: "c-1", components: { label: "child", parent: { to: "h-1" } } });
  const src = holding(w, (st) => { st.entities["c-1"].c.parent = { ...st.entities["c-1"].c.parent, order: "a0" }; });
  const { r, copy } = await fork("fc5", src);
  const live = call("set", { id: "c-1", component: "parent", value: { to: "h-1", order: "a0" } }), stored = w.state().entities["c-1"]?.c.parent;
  ok(!refused.length && src.state().entities["c-1"]?.c.parent?.order === "a0" && r.ok && copy.state().entities["c-1"]?.c.parent?.order === "a0" && !differences(src.state(), copy.state()).length
    && live.ok && JSON.stringify(stored) === '{"to":"h-1"}',
    "FC5 a legacy world whose parent holds order forks, and the fork holds the parent as its source does; an ordinary set still drops order",
    { refused, fork: r.ok ? "ok" : r.err, differences: copy ? differences(src.state(), copy.state()) : null, stored }); }

// ---- FC6 ----
const leftover = (name) => fs.existsSync(path.join(W, `${name}-fork`)) || fs.readdirSync(W).some((d) => d.startsWith(`.forking-${name}-fork-`));
const TOO_BIG = { text: "z".repeat(70000) };   // over the gate's 64 KiB a value: no request could have stored it, so the copy refuses it
{ const { w, call, refused } = world("fc6");
  for (let i = 0; i < 50; i++) { now += 1000; call("create", { id: `big6-${i}`, components: { label: "x", "example.org/note": { text: "y".repeat(30000) } } }); }
  const src = holding(w, (st) => { st.entities["big6-40"].c["example.org/note"] = TOO_BIG; });
  const { r } = await fork("fc6", src); const err = r.ok ? "" : r.err;
  const step = /\bstep (\d+) of (\d+)\b/.exec(err), at = /starting at "(big6-\d+)"/.exec(err)?.[1];
  ok(!refused.length && !r.ok && /\btoo-big\b/.test(err) && /no fork was created/.test(err) && !leftover("fc6") && !!step && +step[1] > 1 && +step[1] <= +step[2] && !!at && !!w.state().entities[at],
    "FC6 a copy refused at a later step says which step of how many, the thing it began with, and that no fork was created; none was", { refused, fork: r.ok ? "ok" : r.err }); }
{ const { w, call, refused } = world("fc6w");
  for (let i = 0; i < 50; i++) { now += 1000; call("set", { id: "@world", component: `example.org/note:n${i}`, value: { text: "y".repeat(30000) } }); }
  const src = holding(w, (st) => { st.entities["@world"].c["example.org/note:n45"] = TOO_BIG; });
  const { r } = await fork("fc6w", src); const err = r.ok ? "" : r.err;
  ok(!refused.length && !r.ok && /\btoo-big\b/.test(err) && /\bstep \d+ of \d+\b/.test(err) && /no fork was created/.test(err) && !leftover("fc6w") && !err.includes('"@world"'),
    "FC6 a step of the world's own values that is refused says which step, and doesn't name @world as if it were at fault", { refused, fork: r.ok ? "ok" : r.err }); }

// ---- FC7 ----
{ const { w, call } = world("fc7"); call("create", { id: "keep-1", components: { label: "kept" } });
  const CASES = { "a null request": [null], "a create without args": [{ verb: "create" }], "a set without args": [{ verb: "set" }],
    "a delete with args null": [{ verb: "delete", args: null }], "a verb it doesn't copy": [{ verb: "move", args: { to: [0, 0, 0] } }], "requests that aren't a list": "x",
    "a create whose components are a string": [{ verb: "create", args: { id: "z-1", components: "ab" } }],
    "a create whose components are a list": [{ verb: "create", args: { id: "z-2", components: [{ label: "x" }] } }],
    "a delete that names no component": [{ verb: "delete", args: { id: "keep-1" } }],
    "a delete whose component is empty": [{ verb: "delete", args: { id: "keep-1", component: "" } }] };
  const out = {};
  for (const [k, requests] of Object.entries(CASES)) { let r; try { r = forkCopy(w, "rowan", { requests, throughLock: true }); } catch (e) { r = { threw: String(e) }; }
    out[k] = r.threw ?? (r.ok ? "ok" : `${r.refused?.code}: ${r.refused?.reason}`); }
  const st = w.state().entities;
  ok(Object.values(out).every((x) => x.startsWith("shape: ")) && !!st["keep-1"] && !st["z-1"] && !st["z-2"], "FC7 a malformed fork-copy request is refused as shape, never thrown, and changes nothing", { out, kept: !!st["keep-1"] });
  CTX.forking = true; let inner; try { inner = forkCopy(w, "rowan", { requests: [{ verb: "set", args: { id: "keep-1", component: "label", value: "k2" } }], throughLock: true }); } finally { var after = CTX.forking; CTX.forking = false; }
  ok(inner?.ok && after === true, "FC7 forkCopy leaves CTX.forking as it found it", { inner: inner?.ok ? "ok" : inner?.refused, after }); }

// ---- FC8 ----
{ const { w, call, refused } = world("fc8");
  for (let i = 0; i < 50; i++) { now += 1000; call("create", { id: `big8-${i}`, components: { label: "x", "example.org/note": { text: "y".repeat(30000) } } }); }
  const { r, copy } = await fork("fc8", w);
  ok(!refused.length && r.ok && r.acts > 1 && !differences(w.state(), copy.state()).length,
    "FC8 a 1.5 MB world forks in several acts, and the fork holds what its source does", { refused, fork: r.ok ? { acts: r.acts } : r.err, differences: copy ? differences(w.state(), copy.state()).length : null }); }
{ const copy = openLive(path.join(W, "fc8-fork"), "fc8-fork", { custodyFile: path.join(W, ".custody.json"), scripts: null, catalogue: ENGINE_CATALOGUE });   // the real clock, as the copy's entries have
  const r = request(copy, "rowan", "create", { id: "after-8", components: { label: "built right after the fork" } });
  ok(r.ok, "FC8 the forker builds in the fork right after it is made: the copy's acts in the fork's log aren't counted against them", r.refused); }

// ---- FC9 ----
const copiedSoFar = (to) => { const d = fs.readdirSync(W).find((x) => x.startsWith(`.forking-${to}-`)); if (!d) return 0;
  let text = ""; try { text = fs.readFileSync(path.join(W, d, "world.jsonl"), "utf8"); } catch { return 0; }
  return text.split("\n").filter((l) => { try { const e = JSON.parse(l); return e.kind === "request" && e.verb === "fork-copy"; } catch { return false; } }).length; };
async function untilCopying(to) { for (let i = 0; i < 100000; i++) { const n = copiedSoFar(to); if (n) return n; await new Promise((r) => setImmediate(r)); } return 0; }
{ const { w, call, refused } = world("fc9");
  for (let i = 0; i < 50; i++) { now += 1000; call("create", { id: `big9-${i}`, components: { label: "x", "example.org/note": { text: "y".repeat(30000) } } }); }
  const target = w.entries.findLastIndex((e) => e.kind === "request" && e.verb === "create");
  const total = (await forkWorld({ name: "fc9", live: w }, "fc9-probe", "rowan")).acts;
  const pending = forkWorld({ name: "fc9", live: w }, "fc9-fork", "rowan"); let settled = false; pending.then(() => { settled = true; });
  const seen = await untilCopying("fc9-fork");
  const midway = !settled && seen >= 1 && seen < total; now += 100; w.append({ kind: "redaction", actor: "system", body: { values: [{ seq: target }] } });
  const r = await pending;
  ok(!refused.length && midway && !r.ok && /redacted/.test(r.err) && /no fork was created/i.test(r.err) && !leftover("fc9"),
    "FC9 the copy yields between its acts, and a redaction in the source while it runs refuses the fork; none is left behind", { refused, midway, seen, total, fork: r.ok ? "ok" : r.err }); }

// ---- FC10 ----
{ const { w, call, refused } = world("fc10");
  for (let i = 0; i < 50; i++) { now += 1000; call("create", { id: `big10-${i}`, components: { label: "x", "example.org/note": { text: "y".repeat(30000) } } }); }
  const first = forkWorld({ name: "fc10", live: w }, "fc10-a", "rowan");
  const second = await forkWorld({ name: "fc10", live: w }, "fc10-b", "rowan");
  const other = await forkWorld({ name: "fc10", live: w }, "fc10-c", "sam");   // another forker isn't held up by rowan's fork (sam's copy gets past the guard and runs, then is refused for a reason of its own)
  const a = await first;
  const afterOk = await forkWorld({ name: "fc10", live: w }, "fc10-d", "rowan");
  const afterRefused = await forkWorld({ name: "fc10", live: holding(w, (st) => { st.entities["big10-40"].c["example.org/note"] = TOO_BIG; }) }, "fc10-e", "rowan");
  const afterThrow = await forkWorld({ name: "fc10", live: new Proxy(w, { get: (t, k) => (k === "state" ? () => { throw new Error("no state today"); } : typeof t[k] === "function" ? t[k].bind(t) : t[k]) }) }, "fc10-f", "rowan");
  const last = await forkWorld({ name: "fc10", live: w }, "fc10-g", "rowan");
  const said = (r) => (r.ok ? "ok" : r.err);
  ok(!refused.length && a.ok && !second.ok && /already have a world fork in progress/.test(second.err) && !fs.existsSync(path.join(W, "fc10-b")) && !fs.readdirSync(W).some((d) => d.startsWith(".forking-fc10-b-"))
    && /\bstep \d+ of \d+\b/.test(said(other)),
    "FC10 a second fork by the same forker while the first runs is refused, and leaves nothing; another forker isn't held up by it", { first: said(a), second: said(second), other: said(other) });
  ok(afterOk.ok && !afterRefused.ok && /too-big/.test(afterRefused.err) && !afterThrow.ok && /no state today/.test(afterThrow.err) && last.ok,
    "FC10 the guard is let go after a fork that succeeds, one that is refused, and one that throws", { afterOk: said(afterOk), afterRefused: said(afterRefused), afterThrow: said(afterThrow), last: said(last) }); }

// ---- FC11 ----
{ const { w, call, refused } = world("fc11");
  for (let i = 0; i < 170; i++) { now += 1000; call("create", { id: `big11-${i}`, components: { label: "x", "example.org/note": { text: "y".repeat(30000) } } }); }
  const before = fs.readdirSync(W).length;
  const r = await forkWorld({ name: "fc11", live: w }, "fc11-fork", "rowan");
  ok(!refused.length && !r.ok && /\b5\.1 MB of JSON state\b/.test(r.err) && /\b4 MB fork limit\b/.test(r.err) && /no fork was created/i.test(r.err) && /FORK_MAX_MB/.test(r.err) && !leftover("fc11") && fs.readdirSync(W).length === before,
    "FC11 a world over the fork cap is refused before anything is copied, saying how big it is, the limit, and that the operator can raise it; none is left behind", { refused, fork: r.ok ? "ok" : r.err }); }
{ const { w, call, refused } = world("fc11b"); const size = () => Object.values(w.state().entities).reduce((n, e) => n + Buffer.byteLength(JSON.stringify(e.c)), 0);
  let i = 0; while (size() < 3_960_000) { now += 1000; call("create", { id: `near11-${i++}`, components: { label: "x", "example.org/note": { text: "y".repeat(30000) } } }); }
  now += 1000; call("create", { id: "near11-last", components: { label: "x", "example.org/note": { text: "y".repeat(4_005_000 - size()) } } });
  const bytes = size(); const r = await forkWorld({ name: "fc11b", live: w }, "fc11b-fork", "rowan");
  const shown = [...(r.ok ? "" : r.err).matchAll(/([\d.]+) MB/g)].map((m) => m[1]);
  ok(!refused.length && bytes > 4_000_000 && bytes < 4_050_000 && !r.ok && shown.length === 2 && Number(shown[0]) > Number(shown[1]),
    "FC11 a world just over the cap shows a size bigger than the limit, never the same number twice", { refused, bytes, fork: r.ok ? "ok" : r.err, shown }); }

// ---- FC12 ----
{ const { w, call, refused } = world("fc12");
  call("set", { id: "@world", component: "keep-owner", value: false });   // so the only owner may step down
  for (let i = 0; i < 50; i++) { now += 1000; call("create", { id: `big12-${i}`, components: { label: "x", "example.org/note": { text: "y".repeat(30000) } } }); }
  const total = (await forkWorld({ name: "fc12", live: w }, "fc12-probe", "rowan")).acts;
  const pending = forkWorld({ name: "fc12", live: w }, "fc12-fork", "rowan"); let settled = false; pending.then(() => { settled = true; });
  const seen = await untilCopying("fc12-fork");
  const midway = !settled && seen >= 1 && seen < total; const down = call("set", { id: "@world", component: "roles:rowan", value: { role: "basic" } });
  const r = await pending;
  ok(!refused.length && midway && down.ok && !r.ok && /no longer allowed to fork/.test(r.err) && /no fork was created/i.test(r.err) && !leftover("fc12"),
    "FC12 a forker who stops being an owner of the source while the copy runs gets no fork; none is left behind", { refused, midway, seen, total, fork: r.ok ? "ok" : r.err }); }

// ---- FC13 ----
{ const { w, call, refused } = world("fc13"); w.rate = { ...RATE_DEFAULT, n: 5 };
  const sent = []; for (let i = 0; i < 8; i++) { const r = call("fork-copy", { requests: [{ verb: "create", args: { id: `spam-${i}`, components: { label: "x" } } }] }); sent.push(r.ok ? "ok" : r.refused?.code); }
  refused.length = 0;
  const logged = w.entries.filter((e) => e.kind === "request" && e.verb === "fork-copy").length;
  const after = call("create", { id: "after-13", components: { label: "y" } });
  ok(sent.every((x) => x === "rights" || x === "rate") && logged >= 1 && !after.ok && after.refused?.code === "rate",
    "FC13 refused fork-copy requests count toward the sender's act rate: after them, an ordinary create is refused rate", { sent, logged, after: after.ok ? "ok" : after.refused }); }

// ---- FC14 ----
{ const { w, call, refused } = world("fc14");
  for (let i = 0; i < 40; i++) { now += 1000; call("create", { id: `cjk-${i}`, components: { label: "x", "example.org/note": { text: "\u5b57".repeat(21000) } } }); }
  const { r, copy } = await fork("fc14", w);
  ok(!refused.length && r.ok && !differences(w.state(), copy.state()).length, "FC14 a world of multi-byte text forks: no act of its copy passes the 1 MiB log line", { refused, fork: r.ok ? { acts: r.acts } : r.err }); }

// ---- FC15 ----
{ const { w, call, refused } = world("fc15");
  call("set", { id: "@world", component: "role-defs", value: { basic: { name: "Camper" } } });
  call("set", { id: "@world", component: "default-role", value: { role: "basic", guests: "basic" } });
  call("create", { id: "ball", model: MODEL, components: { grabbable: { who: "basic" }, reactions: { pull: { kind: "toggle", component: "t/on", who: "basic" } } }, place: { at: [0, 0] } });
  call("create", { id: "bat", model: MODEL, components: { grabbable: { who: { roles: ["basic", "builder"] } } }, place: { at: [3, 0] } });
  // the same log as written before 12-06: member where it says basic (each line respelled on disk)
  const dir = path.join(W, "fc15-old"); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "world.jsonl"), fs.readFileSync(path.join(W, "fc15", "world.jsonl"), "utf8").replaceAll('"basic"', '"member"'));
  const old = openLive(dir, "fc15-old", { now: () => now, custodyFile: path.join(W, ".custody.json"), nameOf: () => null, kindOf: () => "human", scripts: null, catalogue: ENGINE_CATALOGUE });
  const { r, copy } = await fork("fc15-old", old); const f = copy?.state().entities, fw = f?.["@world"].c;
  const got = f && [f.ball.c.grabbable.who, f.ball.c.reactions.pull.who, f.bat.c.grabbable.who, fw["default-role"], fw["role-defs"]];
  ok(!refused.length && r.ok && JSON.stringify(got) === '["basic","basic",{"roles":["basic","builder"]},{"role":"basic","guests":"basic"},{"basic":{"name":"Camper"}}]' && !differences(old.state(), copy.state()).length,
    "FC15 an old world's log (member in every role position) forks through the real forkWorld, and the copy is its source as folded: basic in each place", { refused, fork: r.ok ? got : r.err }); }

fs.rmSync(root, { recursive: true, force: true });
done();

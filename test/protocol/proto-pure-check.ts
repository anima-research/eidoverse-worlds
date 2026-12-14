// test/protocol/proto-pure-check.ts — pure protocol/authority/fold/history unit checks consolidated from
// authority-layers, verbclasses, history-rows, replay, hands, disabled, reset, histdiff, and nonumber.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/protocol/proto-pure-check.ts
// @ts-nocheck
import "../harness/fixture-ids.ts";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ENGINE } from "../gate/common.ts";
import { openWorld } from "../harness/filehost.ts";
import { simFold } from "../harness/labmodels.js";
import { ENG, labWorld } from "../harness/labworld.ts";
import { scratchWorld } from "../harness/scratchworld.ts";
import { readLog, fold, digest } from "../../shared/protocol/fold.js";
import { worldHistoryRows, mergeHistory } from "../../client/lib/edit/historyrows.js";
import { suite } from "../gate/suite.ts";

const SU = suite("proto-pure", { quiet: true, cap: Infinity });
const { ok, done } = SU;

// ---- 1. authority-layers (DAG invariant under shared/protocol/authority/) ----
{
  const DIR = ENGINE + "shared/protocol/authority/";
  const ORDER = ["ctx", "refuse", "catalogue", "storage", "math", "spatial", "sockets", "rights", "bodyconsent", "moderation", "use", "blueprints", "reads", "undo", "scripts", "scriptrun", "occupants", "physics", "manipulate", "drive", "bodyverbs", "capacity", "checks", "gate", "followups", "writes", "verbs"];
  const rank = new Map(ORDER.map((n, i) => [n, i]));
  const importsOf = (src: string) => [...src.matchAll(/^\s*(?:import|export)\s[^;]*?\sfrom\s*["']([^"']+)["']/gm)].map((m) => m[1]);

  const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3)).sort();
  ok(files.every((f) => rank.has(f)), `every leaf is in the order: ${files.filter((f) => !rank.has(f)).join(", ") || "yes"}`);
  ok(ORDER.every((n) => files.includes(n)), `every named leaf exists: ${ORDER.filter((n) => !files.includes(n)).join(", ") || "yes"}`);
  ok(importsOf(fs.readFileSync(DIR + "ctx.js", "utf8")).length === 0, "ctx.js imports nothing");

  for (const leaf of files) {
    for (const spec of importsOf(fs.readFileSync(DIR + leaf + ".js", "utf8"))) {
      ok(!/(^|\/)authority\.js$/.test(spec), `${leaf}.js does not import the gate (${spec})`);
      const m = spec.match(/^\.\/([\w-]+)\.js$/);
      if (!m) continue;
      const to = m[1];
      ok(rank.has(to), `${leaf}.js imports a known leaf (${spec})`);
      if (rank.has(to) && rank.has(leaf)) ok(rank.get(to)! < rank.get(leaf)!, `${leaf}.js imports only leaves below it: ${to} is ${rank.get(to)! >= rank.get(leaf)! ? "not below" : "below"}`);
    }
  }
  const gate = fs.readFileSync(ENGINE + "shared/protocol/authority.js", "utf8");
  for (const leaf of ORDER.filter((n) => n !== "ctx")) ok(importsOf(gate).includes(`./authority/${leaf}.js`), `authority.js imports ./authority/${leaf}.js`);
}

// ---- 2. verbclasses (shared/protocol/verbclasses.js single source) ----
{
  const show = (s: Iterable<string>) => "{" + [...s].sort().join(", ") + "}";
  const diff = (a: Set<string>, b: Set<string>) => new Set([...a].filter((v) => !b.has(v)));
  const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((v) => b.has(v));
  const sub = (a: Set<string>, b: Set<string>) => [...a].every((v) => b.has(v));

  const READ_ONLY_PIN = new Set(["help", "look", "inspect", "measure", "find", "lint", "history", "schema", "scripts", "modlog", "bans", "effect"]);
  const WIRE_READS_PIN = new Set(["look", "inspect", "measure", "find", "lint", "history", "schema", "help", "wait", "whois", "modlog", "bans", "scripts", "effect"]);
  const PERSON_ACTS_PIN = new Set(["warn", "mute", "unmute", "kick", "ban", "unban"]);

  let V: any = null;
  try { V = await import(ENGINE + "shared/protocol/verbclasses.js"); } catch (x: any) { ok(false, `shared/protocol/verbclasses.js imports: ${x.message}`); }
  if (V) {
    for (const [k, pin] of [["READ_ONLY", READ_ONLY_PIN], ["WIRE_READS", WIRE_READS_PIN], ["PERSON_ACTS", PERSON_ACTS_PIN]] as const)
      ok(V[k] instanceof Set && same(V[k], pin), `${k} is the pinned class: ${V[k] instanceof Set ? show(V[k]) : typeof V[k]} vs ${show(pin)}`);
    if (V.WIRE_READS instanceof Set && V.READ_ONLY instanceof Set) {
      ok(sub(V.WIRE_READS, new Set([...V.READ_ONLY, "wait", "whois"])), `WIRE_READS ⊆ READ_ONLY ∪ {wait, whois}: extra ${show(diff(V.WIRE_READS, new Set([...V.READ_ONLY, "wait", "whois"])))}`);
      ok(diff(V.READ_ONLY, V.WIRE_READS).size === 0 && !("SPECTATOR_GATED" in V), `a spectator reads every read: READ_ONLY − WIRE_READS is empty and no gated class remains (today: ${show(diff(V.READ_ONLY, V.WIRE_READS))})`);
      ok(!("LOOK_ONLY" in V), "LOOK_ONLY is gone (it only served the none role)");
    }
  }
  const auth = fs.readFileSync(ENGINE + "shared/protocol/authority.js", "utf8");
  const wire = fs.readFileSync(ENGINE + "server/requestwire.ts", "utf8");
  const literal = (src: string, name: string) => { const m = src.match(new RegExp(`const ${name}\\s*=\\s*new Set\\(\\[([^\\]]*)\\]`)); return m ? new Set(m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean)) : null; };
  const aRO = literal(auth, "READ_ONLY"), wR = literal(wire, "READS"), wP = literal(wire, "PERSON_ACTS");
  ok(!aRO && /from "\.\/verbclasses\.js"/.test(auth), `authority.js imports READ_ONLY from verbclasses.js (literal READ_ONLY: ${aRO ? show(aRO) : "none"})`);
  ok(!wR && !wP && /from "\.\.\/shared\/protocol\/verbclasses\.js"/.test(wire), `requestwire.ts imports its READS/PERSON_ACTS from verbclasses.js (literal READS: ${wR ? show(wR) : "none"})`);
}

// ---- 3. history-rows (client/lib/edit/historyrows.js + authority history pagination) ----
{
  const nameOf = (id: string) => ({ "u-a": "Ann", "u-b": "Bob" } as any)[id] ?? id;
  const entries = [
    { seq: 7, kind: "request", actor: "u-a", verb: "set", ts: 1, body: { args: { id: "lamp", component: "light" } } },
    { seq: 8, kind: "change", actor: "u-a", op: "set", ts: 1, cause: 7, body: {} },
    { seq: 9, kind: "request", actor: "u-b", verb: "delete", ts: 2, body: { argNames: ["id"], refused: { code: "rights" } } },
    { seq: 10, kind: "say", actor: "u-b", ts: 3, body: { text: "hi" } },
  ];
  const rows = worldHistoryRows(entries, nameOf);
  ok(rows.length === 2, "HR1 only acts are rows (change/say are not)", rows.map((r: any) => r.seq));
  ok(rows[0].seq === 9 && rows[1].seq === 7, "HR2 newest first", rows.map((r: any) => r.seq));
  const refused = rows.find((r: any) => r.seq === 9);
  ok(refused?.refused === "rights", "HR3 a refused attempt is marked refused, with its code", refused);
  ok(/refused/.test(refused?.text ?? "") && /tried/.test(refused?.text ?? ""), "HR4 …and reads as an attempt, not a deed", refused?.text);
  const doneRow = rows.find((r: any) => r.seq === 7);
  ok(doneRow && !doneRow.refused && !/refused|tried/.test(doneRow.text) && /Ann/.test(doneRow.text) && /light/.test(doneRow.text), "HR5 a real act reads as done, with who and what", doneRow?.text);

  const W = scratchWorld("histpages");
  const mk = W.call("create", { model: "crate" }); const id = mk.refs[0].id;
  W.call("set", { id, component: "pivot", value: { pos: [0.5, 0, 0] } });
  const mo = W.call("set", { id, component: "motion", value: { type: "pendulum", axis: [0, 0, 1], amp: 0.1, period: 3 } }); if (!mo.ok) throw new Error("motion: " + JSON.stringify(mo.refused)); W.call("delete", { id, component: "motion" });
  const H = (before?: number) => W.call("history", { id, limit: 20, ...(before != null ? { before } : {}) });
  const r0 = H();
  let st = mergeHistory({ entries: [], next: null, paged: false }, r0.entries, r0.next ?? null, false);
  for (let k = 0; k < 25; k++) { W.call("set", { id, component: "label", value: `pt ${k}` }); const rk = H(); st = mergeHistory(st, rk.entries, rk.next ?? null, false); }
  const r1 = H(), r2 = H(r1.next);
  const to = (d: string) => (d.includes(" → ") ? d.split(" → ")[1] : d.replace(/^set /, ""));
  const chain = (rs: any[]) => { const L = rs.filter((e) => e.diff?.label); return L.every((e, i) => i === L.length - 1 || !e.diff.label.includes(" → ") || e.diff.label.split(" → ")[0] === to(L[i + 1].diff.label)); };
  ok(r0.ok && r0.next == null && r1.entries.length === 20 && r1.next === r1.entries.at(-1).seq && r2.entries.every((e: any) => e.seq < r1.next) && /"pt 23" → "pt 24"/.test(r1.entries[0].diff?.label ?? ""),
    "HR6 the reply: 20 rows newest first, next = the last row's seq, a before page holds seq < before, and a diff is the authority's against the whole log", [r0.next, r1.entries.length, r1.next, r1.entries[0].diff]);
  ok(st.entries.length === 20 && st.next === r1.next && !st.entries.some((e: any) => /motion/.test(JSON.stringify(e.changed))) && chain(st.entries),
    "HR7 a refresh shows the newest page and its Older… cursor (the motion acts are a page down), every row its own act", [st.entries.length, st.next]);
  st = mergeHistory(st, r2.entries, r2.next ?? null, true);
  W.call("set", { id, component: "label", value: "pt 25" }); const r3 = H();
  const late = mergeHistory(st, r3.entries, r3.next ?? null, false);
  ok(late.entries.some((e: any) => /motion/.test(JSON.stringify(e.changed))) && late.entries[0].seq === r3.entries[0].seq && new Set(late.entries.map((e: any) => e.seq)).size === late.entries.length && chain(late.entries) && late.next === st.next,
    "HR8 Older… reaches the motion acts, and a refresh landing after it keeps them (and the deeper cursor), no row duplicated or fused (losses are checked for the motion rows only)", [late.entries.length, late.next, st.next]);
  const fresh = mergeHistory({ entries: [], next: null, paged: false }, r3.entries, r3.next ?? null, false);
  ok(fresh.entries.length === 20 && fresh.next === r3.next, "HR9 without an Older… read, a refresh is the newest page alone", fresh.entries.length);
  W.close?.();
}

// ---- 4. replay (pure fold.js against pinned cottage digest) ----
{
  const PINNED_DIGEST = "b17bf98f909347df1024b39ad4cc044b5f08a713f2d4765fb0d3c767253971b8";
  const raw = fs.readFileSync(ENGINE + "spec/conformance/lab-cottage.jsonl");
  const entries = readLog(raw);
  const st = fold(entries), st2 = fold(readLog(raw));
  const out = {
    status: st.status, entries: entries.length, entities: st.entities ? Object.keys(st.entities).length : 0,
    digest: st.status === "ok" ? digest(st) : null, selfAgree: st.status === "ok" && digest(st) === digest(st2),
    malformed: st.diagnostics.filter(([, c]: any) => c.startsWith("malformed")).length,
  };
  ok(out.status === "ok" && out.selfAgree && out.malformed === 0 && out.digest === PINNED_DIGEST && out.entities === 51,
    "RP1 cottage fixture folds deterministically with 0 malformed entries, 51 entities, and pinned digest", out);
}

// ---- 5. hands (holds, put, edit-from-hand, two-hand limit) ----
{
  const { root, clock, call } = labWorld("hands");
  const pos = (W, id) => fold(openWorld(root, W).entries).entities[id]?.c.transform.pos;
  const held = (W) => Object.keys(openWorld(root, W).presence.holds);
  const code = (r) => (r.ok ? "ok" : r.refused?.code);
  const mk = (W, physics = true) => { call(W, "rowan", "create-world", { title: W }); if (physics) call(W, "rowan", "set", { id: "@world", component: "physics-engine", value: ENG }); call(W, "rowan", "set", { id: "@world", component: "access", value: { join: "anyone" } });
    for (const [id, x] of [["a", 0], ["b", 3], ["c", 1.5]]) call(W, "rowan", "create", { id, model: "crate", components: { ...(physics ? { physics: { kind: "dynamic", who: "basic" } } : { grabbable: { who: "basic" } }) }, place: { at: [x, 0] } }); };
  const take = (W, id, x) => { call(W, "vic", "move", { to: [x, 0, -0.8] }); return call(W, "vic", "grab", { id }); };

  { const W = "ghost"; mk(W); take(W, "a", 0); take(W, "b", 3); call(W, "vic", "move", { to: [0.4, 0, -0.8] });
    const r = call(W, "vic", "put", { id: "b", at: [0, 0] });
    ok(r.ok && pos(W, "b")[1] === 0, "H1 holding a and b, b put down where a used to stand lands on the FLOOR (a is in my hand, not there)", { r: code(r), b: pos(W, "b") }); }
  { const W = "ghost-hand"; mk(W); take(W, "a", 0); take(W, "b", 3); call(W, "vic", "move", { to: [0, 0, 0] });
    const r = call(W, "vic", "put", { id: "b" });
    ok(r.ok && pos(W, "b")[1] === 0, "H2 …and the same with no `at` (straight down from the hand)", { r: code(r), b: pos(W, "b") }); }
  { const W = "sliver"; mk(W); take(W, "b", 3); call(W, "vic", "move", { to: [1.2, 0, -0.8] }); call(W, "vic", "move", { to: [0.6, 0, -0.7] });
    const r = call(W, "vic", "put", { id: "b", at: [0.48, 0] }); clock.advance(6000);
    const w = openWorld(root, W); const p = simFold(w.entries, w.now())?.sim?.bodies?.b?.p ?? pos(W, "b");
    ok(r.ok && p[1] < 0.45 && held(W).length === 0, "H3 put down with a sliver of it over a neighbour: it does not perch on the neighbour's top (0.6 up) over thin air: it ends below 0.45", { r: code(r), flying: r.flying, p }); }
  { const W = "sliver-still"; mk(W, false); take(W, "b", 3); call(W, "vic", "move", { to: [1.2, 0, -0.8] }); call(W, "vic", "move", { to: [0.6, 0, -0.7] });
    const r = call(W, "vic", "put", { id: "b", at: [0.48, 0] });
    ok(!r.ok && r.refused.code === "implausible" && held(W).includes("b"), "H4 …with no physics in the world it is refused (it would overlap), and stays in my hand", { r: code(r), held: held(W) }); }
  { const W = "onto"; mk(W); take(W, "b", 3); call(W, "vic", "move", { to: [1.2, 0, -0.8] }); call(W, "vic", "move", { to: [0, 0, -0.8] });
    const r = call(W, "vic", "put", { id: "b", at: [0.05, 0] });
    ok(r.ok && Math.abs(pos(W, "b")[1] - 0.6) < 1e-6, "H5 put down squarely over a crate: it rests on top (the control)", { r: code(r), b: pos(W, "b") }); }
  { const W = "edit"; mk(W); take(W, "a", 0);
    const e = call(W, "rowan", "set", { id: "a", component: "transform", value: { pos: [8, 0, 8] } }); const t = call(W, "vic", "throw", { id: "a", v: [0, 2, 3] });
    ok(e.ok && held(W).length === 0 && code(t) === "not-holding" && pos(W, "a")[0] === 8 && e.notes?.some((n) => n.tookFromHand), "H6 an edit that moves a thing in someone's hand takes it out of the hand (and says so): it is where the edit put it", { e: code(e), notes: e.notes, t: code(t), held: held(W), a: pos(W, "a") }); }
  { const W = "edit-dry"; mk(W); take(W, "a", 0);
    const e = call(W, "rowan", "set", { id: "a", component: "transform", value: { pos: [8, 0, 8] }, dry: true });
    ok(e.ok && e.dry && held(W).includes("a") && e.notes?.some((n) => n.id === "a" && n.tookFromHand === "vic"), "H6b a dry run of an edit that moves a held thing says it would leave the hand, and leaves it there", { e: code(e), notes: e.notes, held: held(W) }); }
  { const W = "edit-dry-under"; mk(W); call(W, "rowan", "create", { id: "top", model: "crate", components: { grabbable: { who: "basic" } }, place: { on: "b" } });
    call(W, "vic", "move", { to: [3, 0, -0.8] }); const g = call(W, "vic", "grab", { id: "top" });
    const e = call(W, "rowan", "set", { id: "b", component: "disabled", value: true, dry: true });
    ok(g.ok && e.ok && e.dry && held(W).includes("top") && (e.notes ?? []).filter((n) => n.id === "top" && n.tookFromHand === "vic").length === 1,
      "H6c a dry switch-off of what a held thing hangs under says it would leave the hand, once, and leaves it there", { g: code(g), e: code(e), notes: e.notes, held: held(W) }); }
  { const W = "edit-twice"; mk(W); take(W, "a", 0);
    const e = call(W, "rowan", "batch", { requests: [{ verb: "set", args: { id: "a", component: "parent", value: { to: "b" } } },
      { verb: "set", args: { id: "a", component: "transform", value: { pos: [0, 0.6, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } } }] });
    ok(e.ok && held(W).length === 0 && (e.notes ?? []).filter((n) => n.id === "a" && n.tookFromHand).length === 1,
      "H6d an edit writing a held thing's parent and transform together takes it from the hand once, with one note", { e: code(e), notes: e.notes, held: held(W) }); }
  { const W = "edit-gone-under"; mk(W); call(W, "rowan", "create", { id: "top", model: "crate", components: { grabbable: { who: "basic" } }, place: { on: "b" } });
    call(W, "vic", "move", { to: [3, 0, -0.8] }); const g = call(W, "vic", "grab", { id: "top" });
    const e = call(W, "rowan", "delete", { id: "b" }); const gone = !fold(openWorld(root, W).entries).entities.top;
    ok(g.ok && e.ok && gone && !held(W).includes("top") && (e.notes ?? []).filter((n) => n.id === "top" && n.tookFromHand === "vic").length === 1,
      "H6e removing what a held thing hangs under empties the hand that held it, once, and says so", { g: code(g), e: code(e), gone, notes: e.notes, held: held(W) }); }
  { const W = "edit-other"; mk(W); take(W, "a", 0);
    const e = call(W, "rowan", "set", { id: "a", component: "label", value: "A" });
    ok(e.ok && held(W).includes("a"), "H7 …an edit of something else about it (its label) leaves it in the hand", { e: code(e), held: held(W) }); }
  { const W = "two"; mk(W); const r = [take(W, "a", 0), take(W, "b", 3), take(W, "c", 1.5)].map(code);
    const p = call(W, "vic", "put", { id: "b", at: [1.5, -1.4] }); const again = call(W, "vic", "grab", { id: "c" });
    ok(r.join() === "ok,ok,hold-limit" && p.ok && again.ok, "H8 two hands: a third thing is refused (hold-limit) until one is put down", { r, put: code(p), again: code(again) }); }
}

// ---- 6. disabled (switched-off thing & held-child release) ----
{
  const { root, call } = labWorld("disabled");
  const code = (r) => (r.ok ? "ok" : r.refused?.code);
  const st = (W) => fold(openWorld(root, W).entries);
  const bodies = (W) => { const w = openWorld(root, W); const sf = simFold(w.entries, w.now()); return Object.keys({ ...(sf?.sim?.bodies ?? {}), ...(sf?.sim?.statics ?? {}) }); };
  const mk = (W) => { call(W, "rowan", "create-world", { title: W }); call(W, "rowan", "set", { id: "@world", component: "physics-engine", value: ENG }); call(W, "rowan", "set", { id: "@world", component: "access", value: { join: "anyone" } });
    call(W, "rowan", "create", { id: "base", model: "crate", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [0, 0] } });
    call(W, "rowan", "create", { id: "top", model: "crate", components: { physics: { kind: "dynamic", who: "basic" } }, place: { on: "base" } });
    call(W, "rowan", "create", { id: "c", model: "crate", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [3, 0] } }); };

  { const W = "off"; mk(W);
    const t0 = st(W).entities.top.c.parent?.to;
    const s = call(W, "rowan", "set", { id: "base", component: "disabled", value: true });
    ok(s.ok, "D0 an editor switches a thing off (set disabled: true)", { s: code(s), parent: t0 });
    call(W, "vic", "move", { to: [0, 0, -0.8] });
    const g = call(W, "vic", "grab", { id: "base" }), g2 = call(W, "vic", "grab", { id: "top" }), p = call(W, "vic", "punt", { id: "base" });
    ok(code(g) === "disabled" && code(g2) === "disabled" && code(p) === "disabled", "D1 a switched-off thing, and what hangs under it, can't be grabbed or punted", { g: code(g), top: code(g2), punt: code(p), topParent: t0 });
    const b = bodies(W); ok(!b.includes("base") && !b.includes("top") && b.includes("c"), "D2 neither has a body in the engine (the loose crate does)", b);
    call(W, "rowan", "create", { id: "probe", model: "crate", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [0.02, 0] } });
    const py = st(W).entities.probe.c.transform.pos[1];
    ok(Math.abs(py) < 1e-6, "D3 a thing placed where it stands lands on the ground: nothing stands on a switched-off thing", { probeY: py });
    const on = call(W, "rowan", "delete", { id: "base", component: "disabled" }); call(W, "rowan", "delete", { id: "probe" });
    call(W, "vic", "move", { to: [0, 0, -0.8] });
    const b2 = bodies(W); const g3 = call(W, "vic", "grab", { id: "top" });
    ok(on.ok && b2.includes("base") && b2.includes("top") && g3.ok, "D4 switched back on (delete disabled): bodies again, and it can be picked up", { on: code(on), b2, g3: code(g3) }); }

  { const W = "use"; call(W, "rowan", "create-world", { title: W }); call(W, "rowan", "set", { id: "@world", component: "access", value: { join: "anyone" } });
    call(W, "rowan", "create", { id: "lamp", model: "crate", place: { at: [0, 0] } }); call(W, "rowan", "set", { id: "lamp", component: "reactions", value: { toggle: { kind: "set", component: "label", value: "on" } } });
    call(W, "vic", "move", { to: [0, 0, -0.8] }); const u0 = call(W, "vic", "use", { id: "lamp", action: "toggle" });
    call(W, "rowan", "set", { id: "lamp", component: "disabled", value: true }); const u1 = call(W, "vic", "use", { id: "lamp", action: "toggle" });
    ok(u0.ok && code(u1) === "disabled", "D5 …and can't be used (its reactions don't run)", { before: code(u0), after: code(u1), why: u0.refused?.reason }); }

  const engineHas = (W, id) => { const w = openWorld(root, W); const sf = simFold(w.entries, w.now()); return !!(sf?.sim?.bodies?.[id] || sf?.sim?.statics?.[id]); };
  const holds = (W) => Object.keys(openWorld(root, W).presence.holds);
  { const W = "held-physics"; mk(W); call(W, "vic", "move", { to: [0, 0, -0.8] }); const g = call(W, "vic", "grab", { id: "top" });
    call(W, "rowan", "set", { id: "top", component: "physics", value: { kind: "dynamic", who: "basic", restitution: 0.2 } });
    ok(g.ok && holds(W).includes("top") && !engineHas(W, "top"), "L1 an edit to a held thing's physics leaves it in the hand and out of the engine (no ghost collider)", { held: holds(W), engine: engineHas(W, "top") }); }
  { const W = "held-terrain"; mk(W); call(W, "vic", "move", { to: [0, 0, -0.8] }); call(W, "vic", "grab", { id: "top" });
    call(W, "rowan", "set", { id: "@world", component: "terrain", value: { seed: 3, size: 40, amplitude: 0 } });
    ok(holds(W).includes("top") && !engineHas(W, "top"), "L2 a terrain change doesn't seat a held thing in the engine", { held: holds(W), engine: engineHas(W, "top") }); }
  { const W = "held-off"; mk(W); call(W, "vic", "move", { to: [0, 0, -0.8] }); call(W, "vic", "grab", { id: "top" });
    call(W, "rowan", "set", { id: "top", component: "disabled", value: true }); const h1 = holds(W);
    call(W, "rowan", "delete", { id: "top", component: "disabled" });
    ok(!h1.includes("top") && engineHas(W, "top"), "L3 switching a held thing off takes it out of the hand; back on, it's in the engine where the record has it", { held: h1, engine: engineHas(W, "top") }); }
  { const W = "held-epoch"; mk(W); call(W, "vic", "move", { to: [0, 0, -0.8] }); call(W, "vic", "grab", { id: "top" });
    call(W, "rowan", "set", { id: "@world", component: "physics-engine", value: { ...ENG, tickMs: 25 } });
    ok(holds(W).includes("top") && !engineHas(W, "top"), "L4 an engine change doesn't seat a held thing either", { held: holds(W), engine: engineHas(W, "top") }); }
  { const W = "offparent"; mk(W);
    call(W, "vic", "move", { to: [0, 0, -0.8] }); const g = call(W, "vic", "grab", { id: "top" });
    const s = call(W, "rowan", "set", { id: "base", component: "disabled", value: true });
    const d = call(W, "vic", "drop", { id: "top" });
    ok(g.ok && s.ok && !holds(W).includes("top") && (s.notes ?? []).some((n) => n.id === "top" && n.tookFromHand) && code(d) === "not-holding",
      "D6 switching off a parent lets go of the held child (the note says so; nothing left to drop)", { g: code(g), s: code(s), notes: s.notes, held: holds(W), d: code(d) }); }
}

// ---- 7. reset (reactions kind 'reset' & home component) ----
{
  const { root, clock, call } = labWorld("reset");
  const tick = (ms = 1500) => { clock.advance(ms); };
  const st = (W) => fold(openWorld(root, W).entries);
  const pos = (W, id) => st(W).entities[id]?.c.transform.pos;
  const code = (r) => (r.ok ? "ok" : r.refused?.code);
  const mk = (W) => { call(W, "rowan", "create-world", { title: W }); call(W, "rowan", "set", { id: "@world", component: "physics-engine", value: ENG }); call(W, "rowan", "set", { id: "@world", component: "access", value: { join: "anyone" } });
    for (const [id, x] of [["a", 0], ["b", 3]]) call(W, "rowan", "create", { id, model: "crate", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [x, 0] } });
    call(W, "rowan", "create", { id: "dom", model: "crate", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [6, 0] } });
    call(W, "rowan", "create", { id: "btn", model: "crate", place: { at: [0, 4] } }); };
  const button = (W, targets, extra = {}) => call(W, "rowan", "set", { id: "btn", component: "reactions", value: { reset: { kind: "reset", targets, ...extra } } });

  { const W = "stamp"; mk(W); const r = button(W, ["a", "b", "dom"]); const s = st(W);
    ok(r.ok && ["a", "b", "dom"].every((id) => JSON.stringify(s.entities[id].c.home?.pos) === JSON.stringify(s.entities[id].c.transform.pos)), "RS1 writing a reset handler stamps a home on each target that has none, where it stands", { r: code(r), homes: ["a", "b", "dom"].map((id) => s.entities[id].c.home) }); }
  { const W = "bad"; mk(W); const r1 = button(W, ["a", "nope"]), r2 = button(W, []), r3 = button(W, "a");
    ok(code(r1) === "not-found" && code(r2) === "shape" && code(r3) === "shape", "RS2 a reset naming a missing thing, none, or not a list is refused when written", [code(r1), code(r2), code(r3)]); }
  { const W = "use"; mk(W); button(W, ["a", "b", "dom"]);
    call(W, "vic", "move", { to: [0, 0, -0.8] }); call(W, "vic", "grab", { id: "a" }); call(W, "vic", "move", { to: [2, 0, -2] }); const put = call(W, "vic", "put", { id: "a", at: [2, -2.6] });
    call(W, "rowan", "set", { id: "b", component: "transform", value: { pos: [9, 0, 9] } });
    const moved = put.ok && JSON.stringify(pos(W, "a")) !== "[0,0,0]" && JSON.stringify(pos(W, "b")) === "[9,0,9]";
    call(W, "vic", "move", { to: [0, 0, 3.2] }); const r = call(W, "vic", "use", { id: "btn", action: "reset" });
    ok(moved && r.ok && JSON.stringify(pos(W, "a")) === "[0,0,0]" && JSON.stringify(pos(W, "b")) === "[3,0,0]", "RS3 someone else presses it: everything moved goes home (one put by a hand, one moved by an edit; both away from home first)", { put: code(put), moved, r: code(r), why: r.refused?.reason, a: pos(W, "a"), b: pos(W, "b") }); }
  { const W = "held"; mk(W); button(W, ["a", "b"]); call(W, "vic", "move", { to: [0, 0, -0.8] }); call(W, "vic", "grab", { id: "a" }); call(W, "vic", "move", { to: [2, 0, 2.5] });
    const r = call(W, "vic", "use", { id: "btn", action: "reset" });
    ok(r.ok && !openWorld(root, W).presence.holds.a && JSON.stringify(pos(W, "a")) === "[0,0,0]", "RS4 a thing in someone's hand leaves the hand and goes home", { r: code(r), why: r.refused?.reason, held: Object.keys(openWorld(root, W).presence.holds), a: pos(W, "a") }); }
  { const W = "flying"; mk(W); button(W, ["a", "b"]); call(W, "rowan", "set", { id: "b", component: "transform", value: { pos: [9, 0, 9] } });
    call(W, "vic", "move", { to: [0, 0, -0.8] }); call(W, "vic", "grab", { id: "a" }); call(W, "vic", "throw", { id: "a", v: [0, 6, 4] });
    tick(300); const r = call(W, "vic", "use", { id: "btn", action: "reset" });
    ok(r.ok && JSON.stringify(pos(W, "b")) === "[3,0,0]" && r.notes?.some((n) => n.id === "a" && /in flight/.test(n.why)), "RS5 a thing in flight is skipped and named (the engine has it till it lands); the rest still go home", { r: code(r), why: r.refused?.reason, notes: r.notes, b: pos(W, "b") });
    tick(6000); const again = call(W, "vic", "use", { id: "btn", action: "reset" });
    ok(again.ok && JSON.stringify(pos(W, "a")) === "[0,0,0]", "RS5b …pressed again after it lands, it goes home", { r: code(again), why: again.refused?.reason, a: pos(W, "a") }); }
  { const W = "skip"; mk(W); button(W, ["a", "b"]); call(W, "rowan", "set", { id: "b", component: "transform", value: { pos: [9, 0, 9] } }); call(W, "rowan", "set", { id: "b", component: "lock", value: true });
    call(W, "rowan", "set", { id: "a", component: "transform", value: { pos: [4, 0, 4] } }); const r = call(W, "vic", "use", { id: "btn", action: "reset" });
    ok(r.ok && JSON.stringify(pos(W, "a")) === "[0,0,0]" && JSON.stringify(pos(W, "b")) === "[9,0,9]" && r.notes?.some((n) => n.id === "b" && n.reset === "skipped"), "RS6 a locked target is skipped and named; the rest still go home", { r: code(r), notes: r.notes, a: pos(W, "a"), b: pos(W, "b") }); }
  { const W = "home"; mk(W); button(W, ["a"]); call(W, "rowan", "set", { id: "a", component: "home", value: { pos: [1, 0, 5] } }); call(W, "rowan", "set", { id: "a", component: "transform", value: { pos: [7, 0, 7] } });
    const r = call(W, "vic", "use", { id: "btn", action: "reset" }); const bad = call(W, "rowan", "set", { id: "a", component: "home", value: { pos: [1, 0] } });
    ok(r.ok && JSON.stringify(pos(W, "a")) === "[1,0,5]" && code(bad) === "shape", "RS7 'set home here' is a write of home; a malformed home is refused", { r: code(r), a: pos(W, "a"), bad: code(bad) }); }
  { const W = "noop"; mk(W); button(W, ["a"]); const r = call(W, "vic", "use", { id: "btn", action: "reset" });
    ok(code(r) === "nothing-to-reset", "RS8 pressed with everything already home: says so (no empty change)", { r: code(r), why: r.refused?.reason });
    ok(r.refused?.reason === "everything is already home (its 1 target)" && r.refused?.fix === "there is nothing to send home: pressing again won't change that until one of them is moved", "RS8b …naming what it checked, and that pressing again won't change it", { why: r.refused?.reason, fix: r.refused?.fix }); }
  { const W = "noop2"; mk(W); button(W, ["a", "b"]); const r = call(W, "vic", "use", { id: "btn", action: "reset" });
    ok(code(r) === "nothing-to-reset" && r.refused?.reason === "everything is already home (all 2 targets)", "RS8c …and counts them when there are several", { r: code(r), why: r.refused?.reason }); }
  { const W = "scale"; mk(W); call(W, "rowan", "set", { id: "a", component: "transform", value: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [0.25, 0.25, 0.25] } }); button(W, ["a", "b"]);
    call(W, "rowan", "set", { id: "b", component: "parent", value: { to: "a", order: "a0" } }); call(W, "rowan", "set", { id: "b", component: "transform", value: { pos: [0.5, 4, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } });
    call(W, "rowan", "set", { id: "b", component: "home", value: { pos: [3, 0, 0], q: [0, 0, 0, 1] } });
    const r = call(W, "vic", "use", { id: "btn", action: "reset" }); const b = st(W).entities.b.c;
    ok(r.ok && !b.parent && JSON.stringify(b.transform.scale) === "[0.25,0.25,0.25]" && JSON.stringify(b.transform.pos) === "[3,0,0]", "RS9 a thing settled onto another (parented at a local scale of 1) goes home unparented at its size in the world, not 4x", { r: code(r), why: r.refused?.reason, b: b.transform, parent: b.parent }); }
  { const W = "allskip"; mk(W); button(W, ["b"]); call(W, "rowan", "set", { id: "b", component: "transform", value: { pos: [9, 0, 9] } }); call(W, "rowan", "set", { id: "b", component: "lock", value: true });
    const r = call(W, "vic", "use", { id: "btn", action: "reset" }); const why = String(r.refused?.reason);
    ok(code(r) === "nothing-to-reset" && !/already home/.test(why) && /b \(it is locked\)/.test(why) && !!r.refused?.fix, "RS10 every target skipped: says nothing was reset and why, not that everything is home, with a fix", { r: code(r), why, fix: r.refused?.fix }); }
  { const W = "notargets"; mk(W); button(W, ["a"]);
    const file = `${root}worlds/${W}.jsonl`; const lines = fs.readFileSync(file, "utf8").split("\n");
    const k = lines.findLastIndex((l) => l.includes('"kind":"change"') && l.includes('"reactions"')); const e = JSON.parse(lines[k]);
    const op = [e.body, ...(e.body.ops ?? [])].find((o) => o.comp === "reactions" && o.value?.reset); op.value.reset.targets = [];
    lines[k] = JSON.stringify(e); fs.writeFileSync(file, lines.join("\n"));
    const r = call(W, "vic", "use", { id: "btn", action: "reset" }); const why = String(r.refused?.reason);
    ok(code(r) === "nothing-to-reset" && why === "btn's 'reset' names no targets, so there is nothing to send home" && r.refused?.fix === "someone who may edit it can give it targets (set its reactions); pressing again won't change that", "RS11 a reset naming no targets says so, not that everything is home, and that pressing again won't change it", { r: code(r), why, fix: r.refused?.fix }); }
}

// ---- 8. histdiff (history {id} per-component diffs) ----
{
  const W = "h", L = labWorld("histdiff");
  const call = (a, v, args = {}) => L.call(W, a, v, args);
  call("rowan", "create-world", { title: W });
  call("rowan", "create", { id: "sign", components: { label: "Sign", transform: { pos: [0, 1, 0] }, text: { text: "hi", size: 0.2, width: 5.076 } } });
  call("rowan", "set", { id: "sign", component: "text", value: { text: "hi", size: 0.2, width: 3.912 } });
  call("rowan", "set", { id: "sign", component: "hidden", value: true });
  call("rowan", "delete", { id: "sign", component: "hidden" });
  const h = call("rowan", "history", { id: "sign", limit: 10 });
  const by = (comp) => h.entries.map((e) => e.diff?.[comp]).filter(Boolean);
  ok(h.ok && by("text").includes("width 5.076 → 3.912"), "HD1 a text edit says which field changed, from what to what", h.entries.map((e) => e.diff));
  ok(by("hidden").includes("set on") && by("hidden").some((d) => /removed/.test(d)), "HD2 hidden: 'set on', then 'removed (was on)'", by("hidden"));
}

// ---- 9. nonumber (protocol number appears only as data, never as a name) ----
{
  const ROOT = path.resolve(import.meta.dir, "../..");
  const N = "4";
  const UNRELATED = [
    ["server/keyfiles.ts", /^export const OLD_NAMES: Record/, "the one-time rename of a worlds dir's key files saved before the names pass names their old names (once, here)"],
    ["test/protocol/scale-check.ts", /^const \w+ = await imp1\(/, "--tree <an older checkout>: the first path that loads, today's or the base commit's own (before the names pass)"],
    ["test/protocol/authority-check.ts", new RegExp(`"V${N} a component set|^if \\(runs\\("V1", "V2", "V3", "V${N}", "V5", "V6", "V7", "V8", "V9", "V10"\\)\\) \\{ const \\{ viewState \\} = await import\\("\\.\\./\\.\\./shared/protocol/view\\.js"\\); const \\{ diffView \\} = await import\\("\\.\\./\\.\\./shared/viewdiff\\.js"\\);\\s*$`), "a check id in the V series (V1, V2, …), and the runs(…) guard naming them"],
    ["test/protocol/roles-check.ts", new RegExp(`\\["V${N}"\\]|id: "V${N}"`), "a check id in the V series (V1, V2, …)"],
    [".github/workflows/protocol-gate.yml", new RegExp(`^\\s*(- )?uses: [\\w-]+/[\\w-]+@v\\d+\\s*$`), "a GitHub action's own release tag (actions/checkout@v + its major), not the protocol"],
    [".github/workflows/browser-probe.yml", new RegExp(`^\\s*(- )?uses: [\\w-]+/[\\w-]+@v\\d+\\s*$`), "a GitHub action's own release tag (actions/checkout@v + its major), not the protocol"],
    [".github/workflows/protocol-gate.yml", new RegExp(`^\\s*branches: \\[main, protocol-v${N}\\]`), "the PR's branch name on the fork (a git ref chosen before the names pass)"],
  ];
  const EXEMPT = [
    ["tools/import-v1/", "the old-world importer names the protocols it translates between"],
    ["test/protocol/import-v1/", "the importer's own tests, in the same words"],
    ["spec/history/", "upstream's earlier protocol texts, verbatim"],
  ];
  const NAME = new RegExp(`(?<![A-Za-z0-9])[vV]${N}(?![0-9]|\\.[0-9])|(?<=[a-z])V${N}(?![0-9])`);
  const CAMEL = new RegExp(`(?<=[a-z])V${N}(?![0-9])(?=[A-Z][a-z]|[^A-Za-z0-9]|$)`);
  const OPAQUE = /[A-Za-z0-9+/=]{20,}/g, LONG = /[A-Za-z0-9+/=]{40,}/g;
  for (const [line, hit] of [[`const mode = useV${N}ProtocolMode();`, true], [`"sig": "${"aV" + N + "AbQ9".repeat(12)}"`, false]] as const) {
    ok(CAMEL.test(line.replace(LONG, " ")) === hit, `NN0 nonumber self-check on ${line.slice(0, 32)}`);
  }
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: ROOT, encoding: "utf8" })
    .split("\0").filter(Boolean).filter((f) => fs.existsSync(path.join(ROOT, f)));
  const offences: string[] = [];
  const exempt = (rel: string) => EXEMPT.some(([p]) => rel.startsWith(p));
  for (const rel of files) {
    if (exempt(rel)) continue;
    if (NAME.test(rel)) offences.push(`${rel}  the file's path carries the number`);
    const p = path.join(ROOT, rel);
    if (fs.statSync(p).isDirectory()) continue;
    const buf = fs.readFileSync(p);
    if (buf.subarray(0, 8192).includes(0)) continue;
    buf.toString("utf8").split("\n").forEach((line, i) => {
      const bare = line.replace(OPAQUE, (m) => (/[0-9]/.test(m) && /[A-Z]/.test(m) && /[a-z]/.test(m) ? " " : m));
      if ((NAME.test(bare) || CAMEL.test(line.replace(LONG, " "))) && !UNRELATED.some(([f, re]) => rel === f && (re as RegExp).test(line))) offences.push(`${rel}:${i + 1}  ${line.trim().slice(0, 120)}`);
    });
  }
  ok(offences.length === 0, "NN1 the protocol's number appears only as data (genesis {dialect, v}); no name carries it", offences.slice(0, 10));
}

done();

// gate: needs=EIDOVERSE_DIR timeout=625 meter=native
// test/protocol/scale-check.ts — the authority at scale, and what the 10-06 reviews found there (the 10-06 top-down review
// S0-2, S0-3 and S3's request globals; the 10-06 security review pass 2, H-A and M-C). Every world on a server shares
// ONE thread, and every request goes through shared/protocol/authority.js on it: no request may hold it for long.
//   bun test/protocol/scale-check.ts                 every case
//   bun test/protocol/scale-check.ts --only S3,I1    just those
//   bun test/protocol/scale-check.ts --tree <dir>    run the cases against another checkout (a mutant, a base)
//   bun test/protocol/scale-check.ts --control       the base commit (d374d2ef): every case but the guards must be red there.
//                                               Each case runs in its own process with a time limit: a case the old door
//                                               can't finish in it is red
//   bun test/protocol/scale-check.ts --mutants       remove each new gate in turn (a copy of the tree): its cases must go red;
//                                               a no-op control mutation must stay green
// Cases (worlds open as the server opens them: server/live-host.ts):
//   S   scale: ten requests, each run once: at 72 (the Commons' size) their replies, and at 2 000 their counted work: delete
//       (with what rested on it set down), a 3.5 m step of a tracked body, check {}, place on a table scaled 20× (a builder;
//       a basic-role participant is refused), look, create, set, a batch of 50 creates, grab (with what rests on it set down). S4–S6
//       (listed after R below), counted too: look's tree over 2 000 things, rotated furniture at 1 500, a step beside 800
//       small things with 4 000 more far off
//   Q   the gates in front of the work: a basic-role participant's place on a 1000× table is refused at once; a search that can't end
//       inside the work budget is refused (too-costly), and so is one past the work clock; check {} on a heap likewise, while
//       a write into it still lands;
//       reads per connection (server/read-meter.ts); settling orphaned holds at load is bounded
//   C   capacity: @world.capacity.entities (and its default; sockets count like any entity), and guests together
//       (capacity.guestEntities)
//   I   indoors: a refused move is never logged; a house measured from its triangles can be walked into through its door
//       (not through a wall) and things put down inside; a closed box stays solid; real library GLBs
//   R   re-entrancy: a request nested in another (leave → drop, or a host's callback) leaves the outer call's state alone
//   G   guards (green at base too): the index answers what the scans answered; a derived index files what a fresh one does
// @ts-nocheck
import "../harness/fixture-ids.ts";   // fixtures seed the ids they read (R 10-17: writers never choose ids)
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch, archiveTo, linkInto, readLF } from "../gate/common.ts";
import { mutantTree } from "../gate/mutants.ts";
import { suite } from "../gate/suite.ts";
import { withFakeClock } from "../harness/fake-clock.ts";

import { CAPACITY, CAPACITY_CEILING } from "../../shared/protocol/authority.js";
import { COMPONENTS } from "../../shared/protocol/component-spec.js";
import { labClock, pinned } from "../gate/clock.ts";
import { counted as countWork } from "../gate/counted.ts";
import { LAB_CATALOGUE } from "../harness/lab-models.js";
const argv = process.argv.slice(2);
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const BASE = "d374d2ef";
const BACKSTOP_MS = 2000;

// ---------------- the mutation and control drivers (they re-run this file as child processes) ----------------
// [name, file, find, replace, cases that must turn red]: an exact replacement found once (or a list of [find, replace, file?],
// the file when it isn't the row's). Not listed:
// the world-axis reject and the per-cell place-search charge are defences no case can catch; G3 checks they change no answer
const MUTANTS: [string, string, string | [string, string, string?][], string, string[]][] = [
  ["supportBelow asks the index", "shared/protocol/authority/spatial.js", "  for (const id of near(st, [x, -Infinity, z], [x, Infinity, z])) {\n    if (ignore.has(id)) continue;\n    for (const s of ix.rec.get(id).surfs)", "  for (const id of Object.keys(st.entities)) {\n    if (ignore.has(id)) continue;\n    for (const s of ownSurfaces(st, id))", ["S3"]],
  ["supportUnder asks the index", "shared/protocol/authority/spatial.js", "  for (const id of near(st, [b.min[0], -Infinity, b.min[2]], [b.max[0], Infinity, b.max[2]])) { if (ignore.has(id)) continue;\n    for (const s of ix.rec.get(id).surfs)", "  for (const id of Object.keys(st.entities)) { if (ignore.has(id)) continue;\n    for (const s of ownSurfaces(st, id))", ["S3"]],
  ["warnings: each thing against what its box meets", "shared/protocol/authority/follow-ups.js", "for (const o of near(st, g.q.min, g.q.max)) { if (fam.has(o)) continue; const go = ix.rec.get(o);", "for (const o of Object.keys(st.entities)) { if (fam.has(o) || !ix.rec.has(o)) continue; const go = ix.rec.get(o);", ["S3", "S5"]],
  ["a step asks the index (the old per-sub-step scan of every thing back)", "shared/protocol/authority/physics.js", [["const swept = near(st, lo, hi);", "const swept = null;"], ["for (const id of cands ?? near(st, box.min, box.max)) {", "for (const id of Object.keys(st.entities)) {"], ["    if (hitsIx(st, box, id, 0.01)) return id; }", "    if (ownHits(box, st, id, 0.01)) return id; }"], ["import { descendants, localFrom, worldT } from \"./math.js\";", "import { descendants, localFrom, ownHits, worldT } from \"./math.js\";"]], "", ["S3", "S6"]],
  ["delete asks the index (the old set-down scan back: every thing, every support)", "shared/protocol/authority/writes.js", [["for (const id of Object.keys(after.entities)) { if (!over.has(id)) continue; const b = objectAabb(after, id);", "for (const id of Object.keys(after.entities)) { const b = objectAabb(after, id);"], ["  for (const id of near(st, [x, -Infinity, z], [x, Infinity, z])) {\n    if (ignore.has(id)) continue;\n    for (const s of ix.rec.get(id).surfs)", "  for (const id of Object.keys(st.entities)) {\n    if (ignore.has(id)) continue;\n    for (const s of ownSurfaces(st, id))", "shared/protocol/authority/spatial.js"]], "", ["S3"]],
  ["grab asks the index (the old scan for what rests on it back)", "shared/protocol/authority/body-verbs.js", [["if (fam.has(k) || !over.has(k)) return false;", "if (fam.has(k)) return false;"], ["  for (const id of near(st, [b.min[0], -Infinity, b.min[2]], [b.max[0], Infinity, b.max[2]])) { if (ignore.has(id)) continue;\n    for (const s of ix.rec.get(id).surfs)", "  for (const id of Object.keys(st.entities)) { if (ignore.has(id)) continue;\n    for (const s of ownSurfaces(st, id))", "shared/protocol/authority/spatial.js"]], "", ["S3"]],
  ["place: nearest first, stopping when no ring can be nearer", "shared/protocol/authority/writes.js", "            if (lb > best.d) break; }", "            }", ["S1", "S3", "Q6"]],
  ["place: the one gate before solving", "shared/protocol/authority/writes.js", "if (!a.__made) admit(ctx.w, ctx.st, { actor: ctx.actor }, [setOp(a.id, \"transform\", COMPONENTS.transform.defaults)]);", "", ["Q1"]],
  ["previews and batches copy only what they touch (the deep copy per preview back)", "shared/protocol/authority/storage.js", [["const scratch = (st, ops) => { const s = applyCow(cowState(st), ops);", "const scratch = (st, ops) => { const s = applyInPlace(cloneState(st), ops);"], ["all.push(...ops); st = applyCow(work, ops); forget(st);", "all.push(...ops); st = scratch(st, ops);", "shared/protocol/authority/verbs.js"], ["import { VOLATILE, createOps, delOp, nonce16, setOp } from \"./storage.js\";", "import { VOLATILE, createOps, delOp, nonce16, setOp, scratch } from \"./storage.js\";", "shared/protocol/authority/verbs.js"]], "", ["S3"]],
  ["place: its family through the index (the walk of every thing's parent chain back)", "shared/protocol/authority/writes.js", "  const fam = familyOf(st, a.id, 32);", "  const fam = new Set([a.id, ...descendants(st, a.id)]);", ["S7"]],
  ["returns: the things that return, once per state (the scan of every thing per request back)", "shared/protocol/authority/manipulate.js", "  if (!VOLATILE.has(st.entities)) RETURNERS.set(st.entities, a); return a; };", "  return a; };", ["S7"]],
  ["socket rules: a write that touches no socket asks the state before's socket children", "shared/protocol/authority/gate.js", "socketRules(s, new Set(norm.map((o) => o.id)), st)", "socketRules(s, new Set(norm.map((o) => o.id)))", ["S7"]],
  ["shapes: no preview when no op can stamp one", "shared/protocol/authority/follow-ups.js", "o.comp === \"physics-engine\")) return ops;", "o.comp === \"physics-engine\") && false) return ops;", ["S7"]],
  ["homes: no preview when nothing it weighs wants a home", "shared/protocol/authority/manipulate.js", "o.comp === \"grabbable\")))) return ops;", "o.comp === \"grabbable\"))) && false) return ops;", ["S7"]],
  ["place: a ring's sides bound its distance", "shared/protocol/authority/writes.js", "if (lb > best.d) break; }", "if (lb > best.d + 1e9) break; }", ["Q6"]],
  ["the work budget", "shared/protocol/authority/spatial.js", "if ((CTX.work.left -= n) < 0) trip(", "if (false) trip(", ["Q2", "Q3"]],
  ["the work clock", "shared/protocol/authority/spatial.js", "((CTX.work.k = 0), clockMs() > CTX.work.until)) trip(", "((CTX.work.k = 0), false)) trip(", ["Q2c"]],
  ["a busy refusal is not charged to its sender", "shared/protocol/authority.js", "\"unreadable\", \"busy\", \"banned\"", "\"unreadable\", \"banned\"", ["Q2c"]],
  ["the work clock says busy, not too-costly", "shared/protocol/authority/spatial.js", "if (W.spent === \"busy\") refuse(\"busy\"", "if (false) refuse(\"busy\"", ["Q2c"]],
  ["a world's own work clock", "shared/protocol/authority.js", "until: clockMs() + (w.workClockMs ?? WORK_BUDGET.ms), k: 0 });", "until: clockMs() + WORK_BUDGET.ms, k: 0 });", ["Q2c"]],
  ["durable writes run off the work clock", "shared/protocol/authority/ctx.js", "work.offClock = false; work.until += ms;", "work.offClock = false;", ["Q2d"]],
  ["r4: the busy meter doesn't bill a durable write's disk wait (MUST 2)", "server/world-log.ts", "performance.now() - t0 - (DISK.ms - disk0))", "performance.now() - t0)", ["Q4e"]],
  ["r4: a disk wait is counted as one", "shared/protocol/authority/ctx.js", "if (disk) DISK.ms += ms;", "", ["Q4e"]],
  ["a write's warnings never refuse it", "shared/protocol/authority/follow-ups.js", "if (strict || !(e instanceof Refusal) || (e.code !== \"too-costly\" && e.code !== \"busy\")) throw e;", "throw e;", ["Q3"]],
  ["look walks the children map", "shared/protocol/authority/reads.js", "for (const k of kids.get(id) ?? []) tree(k, fold ? d : d + 1, n + 1); };", "for (const k of Object.keys(st.entities).filter((x) => st.entities[x].c.parent?.to === id)) tree(k, fold ? d : d + 1, n + 1); };", ["S4"]],
  ["capacity.entities", "shared/protocol/authority/capacity.js", "if (after > before && after > cap.entities) refuse(\"full\"", "if (false) refuse(\"full\"", ["C1", "C2"]],
  ["capacity.guestEntities, all guests together", "shared/protocol/authority/capacity.js", "if (made <= gone || g - gone + made <= cap.guestEntities) return;", "return;", ["C3", "C3b"]],
  ["a refused move is never logged", "shared/protocol/authority.js", [["    countRefused(w, actor);\n", "    countRefused(w, actor); w.append(requestEntry(w, actor, verb, { refused: { code } }));\n"], ["const PRESENCE_VERBS = new Set([\"move\", \"drive\",", "const PRESENCE_VERBS = new Set([\"drive\","]], "", ["I1"]],
  ["solids: an enclosed cell is solid", "server/solids.ts", "const solid = (c: number) => occ[c] === 1 || out[c] === 0;", "const solid = (c: number) => occ[c] === 1;", ["I3"]],
  ["solids: cells merge only where their bounds line up", "server/solids.ts", "while (i1 + 1 < nx && free(i1 + 1, j, k) && same(idx(i1 + 1, j, k), s0, 1) && same(idx(i1 + 1, j, k), s0, 2)) i1++;", "while (i1 + 1 < nx && free(i1 + 1, j, k)) i1++;", ["I2"]],
  ["the catalogue measures solids", "server/model-catalogue.ts", "...(sum!.solids ? { solids: sum!.solids } : {})", "", ["I4"]],
  ["a nested request keeps the outer call's queues", "shared/protocol/authority.js", "w.changedQ = wq.changedQ; w.sayQ = wq.sayQ; w.heldQ = wq.heldQ; ", "", ["R1"]],
  ["a nested request keeps the outer call's release queue", "shared/protocol/authority.js", "w.heldQ = wq.heldQ; w.now", "w.now", ["R1"]],
  ["a nested leave keeps the outer leave's flag", "shared/protocol/authority/body-verbs.js", "w.leaving = wasLeaving ?? null; }", "w.leaving = null; }", ["R2"]],
  ["settling orphans: at most ORPHANS.holders", "shared/protocol/authority/script-run.js", "if (holders.length > ORPHANS.holders) {", "if (false) {", ["Q5"]],
  ["reads per connection: how many", "server/read-meter.ts", "if (!timeOnly && a.length >= limits.n) return", "if (false) return", ["Q4"]],
  ["reads per connection: how long", "server/read-meter.ts", "if (ms >= limits.ms) return", "if (false) return", ["Q4"]],
  ["a derived index re-files what rides on a change", "shared/protocol/authority/spatial.js", "for (const k of pk.get(t) ?? []) if (!touched.has(k)) todo.push(k);", "", ["G2"]],
  ["the work meter stays a count: spend(Infinity) refuses without adding to it", "shared/protocol/authority/spatial.js", "if (Number.isFinite(n)) WORK_METER.units += n;", "WORK_METER.units += n;", ["Q2b"]],
  ["the busy meter's cap as shipped", "server/request-wire.ts", "ms: scaledMs(3000, 10_000)", "ms: scaledMs(30000, 10_000)", ["Q4c"]],
  ["a drive sample is charged to the busy meter", "server/messages.ts", "const { r: got, no } = chargeBusy(c, () => w.log!.requestSync(", "const { r: got, no } = ((c: any, f: any) => ({ r: f(), no: null }))(c, () => w.log!.requestSync(", ["Q4d"]],
  ["r4: a drive the busy meter refuses snaps to the pose that stands (SHOULD 3)", "server/messages.ts", "refused: { ...no, pose: w.log!.live ? standingPose(w.log!.live, msg.id, actor) : null } }", "refused: no }", ["Q4d"]],
  ["r5: standingPose answers only the sender's own lease, never another lease or hidden entity (MUST 2)", "shared/protocol/authority/drive.js", "return L?.by === actor && L.pose ? { pos: L.pose.pos.slice(), q: L.pose.q.slice() } : null;", "return L?.pose ? { pos: L.pose.pos.slice(), q: L.pose.q.slice() } : null;", ["Q4d"]],
  ["whois is on the busy meter", "server/request-wire.ts", "      { const no = (metered ? reads.check(c, Date.now(), { timeOnly: true }) : null) ?? busy.check(", "      if (verb === \"whois\") { reply(whois(w, args)); return; }\n      { const no = (metered ? reads.check(c, Date.now(), { timeOnly: true }) : null) ?? busy.check(", ["Q4d"]],
  ["a whois is charged its own time on the busy meter", "server/request-wire.ts", "r = whois(w, args); spent.ms = performance.now() - t0;", "r = whois(w, args);", ["Q4d"]],
  ["the busy meter checks each request", "server/request-wire.ts", "?? busy.check(c, Date.now()); if (no)", "?? null; if (no)", ["Q4c"]],
  ["the busy meter is told how long each request took", "server/request-wire.ts", "if (mark) mark.ms = ms; spent.ms = ms;", "if (mark) mark.ms = ms;", ["Q4c"]],
  ["reads per connection: a read is charged when it answers", "server/read-meter.ts", "set ms(v: number) { this.#ms = v; this.t = this.clock(); }", "set ms(v: number) { this.#ms = v; }", ["Q4b"]],
  ["capacity: an owner's value at or below this server's ceiling", "shared/protocol/authority/checks.js", "if (Number.isFinite(v[k]) && v[k] > n) refuse(\"bounds\"", "if (false) refuse(\"bounds\"", ["C2", "C2a"]],
  ["the index looks in every cell the query's box spans", "shared/protocol/authority/spatial.js", "const x0 = cellOf(min[0]), x1 = cellOf(max[0]),", "const x0 = cellOf(min[0]), x1 = cellOf(min[0]),", ["G3"]],
  ["CONTROL (no-op: must stay green)", "shared/protocol/authority.js", "export { posAt, worldOf, seal, readback } from \"./authority/storage.js\";", "export {  posAt, worldOf, seal, readback } from \"./authority/storage.js\";", []],
];
// the library GLBs I4 (realGlbs) reads: the tower, the container. Without both its row can't judge, and --mutants skips I4
const I4_GLBS = ["eidoverse/assets/models/scifi_perimeter_watchtower_standalone_or_with_wall_middle_four_way.glb", "eidoverse/assets/models/scifi_cyberpunk_intermodal_shipping_container_crate_blue.glb"];
async function runSelf(tree: string, only: string[] | null, timeoutMs = 0) {
  const args = ["bun", path.join(ENGINE, "test/protocol/scale-check.ts"), "--tree", tree, ...(only ? ["--only", only.join(",")] : [])];
  // a copied tree (a mutant, the base) finds the asset library where this checkout does (config.ts: EIDOVERSE_DIR)
  const lib = (await import(ENGINE + "server/config.ts")).LIBRARY_DIR;   // resolved where this process started: the child runs in ENGINE
  const p = Bun.spawn(args, { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", EIDOVERSE_DIR: lib }, stdout: "pipe", stderr: "pipe" });
  let timedOut = false; const t = timeoutMs ? setTimeout(() => { timedOut = true; p.kill(9); }, timeoutMs) : null;
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]); const code = await p.exited; if (t) clearTimeout(t);
  return { code, timedOut, out: out + err };
}
if (argv.includes("--mutants")) {
  let bad = 0, ran = 0; const only = opt("only")?.split(",") ?? null;
  // I4 needs the library's GLBs; without them its row is red for want of them, which would credit its mutant with a kill
  const LIB = (await import(ENGINE + "server/config.ts")).LIBRARY_DIR;   // config.ts reads EIDOVERSE_DIR itself
  const noLib = !I4_GLBS.every((g) => fs.existsSync(path.join(LIB, g)));
  for (const [name, file, find, repl, cases] of MUTANTS) {
    if (only && !cases.some((c) => only.includes(c)) && !(only.includes("CONTROL") && !cases.length)) continue;
    if (noLib && cases.length && cases.every((c) => c === "I4")) { console.log(`skip mutant '${name}': the library isn't on this host (${LIB}), so I4 can't judge it`); continue; }
    ran++; const d = mutantTree("smut", { copy: ["shared", "server", "tools", "test", "defs", "client", "mcpl", "package.json", "tsconfig.json", "bunfig.toml"] });
    // a gate in two places is reverted in both (each in its own file, the row's by default)
    const edits: [string, string, string][] = (Array.isArray(find) ? find : [[find, repl]]).map(([a, b, g]) => [g ?? file, a, b]);
    const missing = edits.find(([g, a]) => readLF(path.join(d, g)).split(a).length !== 2);
    if (missing) { bad++; console.log(`FAIL mutant '${name}': its text isn't found exactly once in ${missing[0]} (the gate moved?)`); continue; }
    for (const [g, a, b] of edits) { const h = path.join(d, g); fs.writeFileSync(h, readLF(h).replace(a, () => b)); }
    // a case that started and can't finish in MUTANT_MS is as red as one that fails; one that passed before the time ran out
    // is not, and neither is one that never started (the child prints `start <id>` under --tree): no evidence it met the mutation
    const r = await runSelf(d, cases.length ? cases : null, Number(process.env.MUTANT_MS ?? 240000));
    const passed = [...r.out.matchAll(/^ok\s+(\S+)/gm)].map((m) => m[1]), started = [...r.out.matchAll(/^start (\S+)$/gm)].map((m) => m[1]);
    const redIds = r.timedOut ? cases.filter((c) => started.includes(c) && !passed.includes(c)) : [...r.out.matchAll(/^FAIL (\S+)/gm)].map((m) => m[1]);
    // the control runs every case: without the library, I4 is red for want of it, and that alone is not the control failing
    const good = cases.length ? (r.timedOut || r.code !== 0) && cases.every((c) => redIds.includes(c))
      : !r.timedOut && (r.code === 0 || (noLib && redIds.length > 0 && redIds.every((c) => c === "I4")));
    if (!good) bad++;
    console.log(`${good ? "ok  " : "FAIL"} mutant '${name}' → ${cases.length ? `red: ${redIds.join(",") || "(none)"}${r.timedOut ? " (timed out)" : ""} (want ${cases.join(",")})` : `exit ${r.code} (want 0)`}`);
    if (!good) console.log(r.out.split("\n").slice(-12).join("\n"));
    fs.rmSync(d, { recursive: true, force: true });
  }
  console.log(`[scale-check --mutants] ${ran} mutations run, ${bad} wrong (each must turn its cases red; the control must stay green)`); process.exit(bad ? 1 : 0);
}
// ---------------- the authority, from a tree (this checkout unless --tree) ----------------
const TREE = path.resolve(opt("tree") ?? ENGINE) + "/";
// the first path that loads: today's name, then the base commit's (before the 10-07 names pass)
const imp1 = async (...ps: string[]) => { let err: unknown; for (const p of ps) { try { return await import(TREE + p); } catch (e) { err = e; } } throw err; };
const D = await imp1("shared/protocol/authority.js", "shared/" + "v4/door.js");   // (split: the base's path, not a stale one)
// fixture-ids.ts opened the fixture seam on ENGINE's authority; a --tree run (mutants, control) imports another instance
D.fixtureIds?.(true);
const L = await imp1("server/live-host.ts", "server/" + "v4/live.ts");
const SB = await imp1("shared/protocol/sandbox.js", "shared/" + "v4/sandbox.js");
const SOL = await imp1("server/solids.ts", "server/" + "v4/solids.ts").catch(() => null);         // absent at the base commit
const RM = await imp1("server/read-meter.ts", "server/" + "v4/readmeter.ts").catch(() => null);       // absent at the base commit
const ONLY = opt("only")?.split(",") ?? null;
const root = scratch("scale");

const clock = labClock(); let N = 0;
function open(name: string, o: any = {}) {
  const dir = path.join(root, "worlds", name); fs.mkdirSync(dir, { recursive: true });
  const w = L.openLive(dir, name, { now: () => pinned(clock.t), scripts: o.scripts ?? null, custodyFile: path.join(root, "custody.json"),
    nameOf: () => null, kindOf: o.kindOf ?? (() => "human"), catalogue: o.catalogue ?? LAB_CATALOGUE, workClockMs: o.workClockMs });
  if (o.presence) Object.assign(w.presence, o.presence);
  return w;
}
// G3 runs the scenario against its base commit too, which speaks the names before the 10-07 conventional-names pass. Known
// by its layout (the base has no shared/protocol/authority.js), never by being another directory: a mutant is a copy of today's tree
// and speaks today's names (read as "another tree", every case failed in every mutant, so each read as caught)
const AT_BASE = !fs.existsSync(path.join(TREE, "shared/protocol/authority.js"));
// the base rung's name in the tree under test (basic since R 12-06; the base commit says visitor): G3 speaks each tree's own word
const BASE_RUNG = AT_BASE ? "visitor" : "basic";
const BASE_VERB: Record<string, string> = { "create-world": "new", lint: "check" };
// its worlds are founded without the engine's default features (requires: []), as the base founds them, so G3 compares like with like
const PLAIN = AT_BASE ? {} : { requires: [] };
// …and its batch ops were {tool, args}
const baseArgs = (verb: string, args: any) => (verb === "batch" && Array.isArray(args?.requests) ? { ...args, ops: args.requests.map((o: any) => (o && "verb" in o ? (({ verb: v, ...r }) => ({ tool: BASE_VERB[v] ?? v, ...r }))(o) : o)) } : args);
function session(o: any = {}) {
  const name = `w${++N}`; let w = open(name, o);
  const call = (actor: string, verb: string, args: any = {}, step = 100) => { clock.advance(step);
    try { return AT_BASE ? D.request(w, actor, BASE_VERB[verb] ?? verb, baseArgs(verb, args)) : D.request(w, actor, verb, args); } catch (e) { return { crashed: `${e?.constructor?.name}: ${e?.message}`.slice(0, 200) }; } };
  return { name, call, w: () => w, reopen: (o2: any = {}) => (w = open(name, { ...o, ...o2 })), advance: (ms: number) => { clock.advance(ms); } };
}
const ok = (r: any) => r?.ok === true, code = (r: any) => r?.refused?.code ?? (r?.crashed ? "CRASH" : r?.ok ? "ok" : "?");
const show = (r: any) => (r?.crashed ? `CRASH ${r.crashed}` : r?.ok ? "ok" : `refused ${r?.refused?.code}: ${String(r?.refused?.reason).slice(0, 140)}`);
const SPM: any = await imp1("shared/protocol/authority/spatial.js").catch(() => null);
const METER: { units: number } | undefined = SPM?.WORK_METER; const BUDGET: number = SPM?.WORK_BUDGET?.units ?? Infinity;
const SHIPPED_MS: number | undefined = SPM?.WORK_BUDGET?.ms;
if (SPM?.WORK_BUDGET) SPM.WORK_BUDGET.ms = BACKSTOP_MS;
const clockAt = (ms: number, f: () => any) => { const SP = SPM?.WORK_BUDGET; if (!SP) return f(); const ms0 = SP.ms; SP.ms = ms; try { return f(); } finally { SP.ms = ms0; } };
const SLOW_FSYNC_MS = 200;
const slowDisk = (ms: number, f: () => any) => { const f0 = fs.fsyncSync; let fsyncs = 0;
  fs.fsyncSync = (fd: number) => { fsyncs++; const t = performance.now() + ms; while (performance.now() < t); return f0(fd); };
  try { return { r: f(), fsyncs }; } finally { fs.fsyncSync = f0; } };
const timed = (f: () => any) => { const u0 = METER?.units ?? 0; const t0 = performance.now(); const r = f(); const x = { ms: performance.now() - t0, r, units: (METER?.units ?? 0) - u0 }; return x; };
// counted work, the same on every host (S3, S7): test/gate/counted.ts's whole-world reads and copies, plus the WORK_METER units
// the request spent (a scan that replaces an index query never calls spend(), so its units stay flat: the reads see it)
const counted = (n: number, f: () => any) => { const u0 = METER?.units ?? 0; const x = countWork(n, f); return { ...x, units: (METER?.units ?? 0) - u0 }; };
const r1 = (x: number) => Math.round(x * 10) / 10;

// owner olive, builder bob, vic (basic role); bounds wide enough for 2 000 things 2 m apart
function cast(s: any) {
  s.call("olive", "create-world", { title: s.name, ...PLAIN });
  if (s.w().state()?.entities?.["key-light"]) s.call("olive", "delete", { id: "key-light" });   // the founding's light (default-lighting.js): these rows count their own things, and the base founds none
  s.call("olive", "set", { id: "@world", component: "bounds", value: { min: [-500, 0, -500], max: [500, 50, 500] } });
  for (const [who, role] of [["bob", "builder"], ["vic", "basic"]]) s.call("olive", "set", { id: "@world", component: `roles:${who}`, value: { role } });
}
// n crates on a 2 m grid around the origin, 50 to a batch (20 s apart: past the authority's 10 s rate window)
function fill(s: any, n: number, at = (i: number, side: number) => [(i % side) * 2 - side, 0, Math.floor(i / side) * 2 - side]) {
  const side = Math.ceil(Math.sqrt(n));
  for (let made = 0; made < n;) { const ops = []; for (let k = 0; k < 50 && made < n; k++, made++) ops.push({ verb: "create", args: { id: `c-${made}`, model: "crate", components: { transform: { pos: at(made, side), q: [0, 0, 0, 1], scale: [1, 1, 1] } } } });
    const r = s.call("olive", "batch", { requests: ops }, 20000); if (!ok(r)) return r; }
  return { ok: true, side };
}
const T0 = (pos: number[], scale = [1, 1, 1]) => ({ pos, q: [0, 0, 0, 1], scale });

// ---------------- S: every request at a world's size, once ----------------
function scaleCase(n: number, count = false) {
  return (s: any) => { cast(s);
    if (n > 1900) s.call("olive", "set", { id: "@world", component: "capacity", value: { entities: 2400 } });
    const f = fill(s, n); if (!ok(f)) return { fill: show(f) };
    const X = f.side * 2 + 40;   // the furniture stands east of the grid
    s.call("olive", "create", { id: "big", model: "table", components: { transform: T0([X, 0, 0], [20, 1, 20]) } });
    s.call("olive", "create", { id: "slab", model: "crate", components: { transform: T0([X, 0.75, 0]) } });   // where a place on `big` wants to go
    for (let k = 0; k < 5; k++) { s.call("olive", "create", { id: `base-${k}`, model: "crate", components: { transform: T0([X - 20 - 2 * k, 0, 30]) } });
      s.call("olive", "create", { id: `top-${k}`, model: "crate", components: { transform: T0([X - 20 - 2 * k, 0.6, 30]) } });
      const tx = X - 20.7 + [-0.7, 0, 0.7, -0.35, 0.35][k], tz = k < 3 ? 40 : 38.8;   // all within reach of one spot
      s.call("olive", "create", { id: `tray-${k}`, model: "crate", components: { transform: T0([tx, 0, tz]), grabbable: { who: "basic" } } });
      s.call("olive", "create", { id: `cup-${k}`, model: "book", components: { transform: T0([tx, 0.6, tz]), grabbable: { who: "basic" } } }); }
    s.call("vic", "move", { to: [0.9, 0, 0.9] });
    const ms: any = {}, codes: any = {}, work: any = {}, where: any = {};
    const keep = (k: string, x: any) => { ms[k] = r1(x.ms); codes[k] = code(x.r); if (count) { work[k] = [x.units, x.reads, x.copies]; if (x.where.length) where[k] = x.where; } };
    const run = (f: () => any) => (count ? counted(n, f) : timed(f));
    const op = (k: string, f: () => any) => keep(k, run(f));
    op("delete", () => s.call("olive", "delete", { id: "base-0" }));
    op("step", () => { const at = s.w().presence.bodies.vic.at; return s.call("vic", "move", { to: [at[0], 0, at[2] < 2 ? 4.4 : 0.9] }, 1000); });
    op("check", () => s.call("bob", "lint", {}));
    op("place", () => s.call("bob", "place", { id: "c-7", on: "big", dry: true }));
    op("placeVisitor", () => s.call("vic", "place", { id: "c-7", on: "big" }));
    op("look", () => s.call("vic", "look", {}));
    op("create", () => s.call("olive", "create", { model: "crate", components: { transform: T0([X - 40, 0, -20]) } }, 20000));
    op("set", () => s.call("olive", "set", { id: "c-20", component: "label", value: "x" }, 20000));
    op("batch", () => s.call("olive", "batch", { requests: Array.from({ length: 50 }, (_, k) => ({ verb: "create", args: { model: "crate", components: { transform: T0([X - 60 - k, 0, -20]) } } })) }, 20000));
    s.call("vic", "move", { to: [X - 20.7, 0, 39.4], teleport: true }, 20000);
    // grab a tray WITH its cup on it (the cup is set down), walk it (unmeasured) to a clear spot, drop it there: the op is grab + drop
    { const t = "tray-0";
      const g = run(() => s.call("vic", "grab", { id: t }, 20000));
      const cupY = s.w().state().entities["cup-0"]?.c.transform?.pos?.[1];
      if (code(g.r) === "ok" && !(cupY < 0.3)) throw new Error(`setup: cup-0 didn't come down when ${t} was lifted (y ${cupY})`);
      if (code(g.r) === "ok") for (const to of [[X - 22.2, 0, 39.4], [X - 22.2, 0, 37.4], [X - 23.4, 0, 37.4]]) {
        const walk = s.call("vic", "move", { to }, 20000);
        if (code(walk) !== "ok") throw new Error(`setup: couldn't walk ${t} to ${JSON.stringify(to)}: ${JSON.stringify(walk).slice(0, 200)}`); }
      const d = run(() => s.call("vic", "drop", { id: t }, 20000));
      if (code(g.r) === "ok" && code(d.r) !== "ok") throw new Error(`setup: ${t} wouldn't go down: ${JSON.stringify(d.r).slice(0, 200)}`);
      keep("grab", { ms: g.ms + d.ms, r: g.r, units: g.units + d.units, reads: g.reads + d.reads, copies: g.copies + d.copies, where: [...(g.where ?? []), ...(d.where ?? [])] }); }
    return { n, ms, codes, ...(count ? { work, where } : {}), things: Object.keys(s.w().state().entities).length - 1, bound: BACKSTOP_MS }; };
}
const scaleGood = (o: any) => !!o.ms && Object.values(o.ms).every((v: any) => v <= o.bound)
  && JSON.stringify(o.codes) === JSON.stringify({ delete: "ok", step: "ok", check: "ok", place: "ok", placeVisitor: "rights", look: "ok", create: "ok", set: "ok", batch: "ok", grab: "ok" });

// a synthetic building, as triangles: a 6 × 3 m house (floor 0.1 m, walls 0.15 m) with a 1 m doorway in its +z wall
function boxTris(lo: number[], hi: number[], out: number[]) {
  const c = (x: number, y: number, z: number) => [x ? hi[0] : lo[0], y ? hi[1] : lo[1], z ? hi[2] : lo[2]];
  for (const [a, b, d, e] of [[c(0,0,0),c(1,0,0),c(1,1,0),c(0,1,0)],[c(0,0,1),c(1,0,1),c(1,1,1),c(0,1,1)],[c(0,0,0),c(0,1,0),c(0,1,1),c(0,0,1)],[c(1,0,0),c(1,1,0),c(1,1,1),c(1,0,1)],[c(0,0,0),c(1,0,0),c(1,0,1),c(0,0,1)],[c(0,1,0),c(1,1,0),c(1,1,1),c(0,1,1)]])
    out.push(...a, ...b, ...d, ...a, ...d, ...e);
}
function houseEntry() {
  const s: number[] = [];
  boxTris([-3, 0, -3], [3, 0.1, 3], s); boxTris([-3, 0, -3], [3, 3, -2.85], s); boxTris([-3, 0, -3], [-2.85, 3, 3], s); boxTris([2.85, 0, -3], [3, 3, 3], s);
  boxTris([-3, 0, 2.85], [-0.5, 3, 3], s); boxTris([0.5, 0, 2.85], [3, 3, 3], s); boxTris([-0.5, 2.1, 2.85], [0.5, 3, 3], s); boxTris([-3, 3, -3], [3, 3.1, 3], s);
  const solids = SOL?.solidsFromTriangles(new Float32Array(s), [-3, 0, -3], [3, 3.1, 3]) ?? undefined;   // the engine's measurement (base: none, the box stands)
  return { label: "house", size: [6, 3.1, 6], box: [[-3, 0, -3], [3, 3.1, 3]], surfaces: [{ y: 0.1, x: [-2.85, 2.85], z: [-2.85, 2.85] }, { y: 3.1, x: [-3, 3], z: [-3, 3] }], ...(solids ? { solids } : {}) };
}
function closedEntry() {
  const s: number[] = []; boxTris([-1.5, 0, -1.5], [1.5, 3, 1.5], s);
  const solids = SOL?.solidsFromTriangles(new Float32Array(s), [-1.5, 0, -1.5], [1.5, 3, 1.5]) ?? undefined;
  return { label: "closed box", size: [3, 3, 3], box: [[-1.5, 0, -1.5], [1.5, 3, 1.5]], surfaces: [{ y: 3, x: [-1.5, 1.5], z: [-1.5, 1.5] }], ...(solids ? { solids } : {}) };
}
const withLab = (extra: any) => { const lab = LAB_CATALOGUE; return { get: (n: string) => (Object.hasOwn(extra, n) ? extra[n] : lab.get(n)), list: (q: string) => lab.list(q) }; };

// S3's ceilings per op: [work units, whole-world reads, whole-world copies], from main (09928437b; the same on every run and
// host), set by hand. Reads and copies are exact, since they are the regression this row exists for: a change that does more
// raises them on purpose. Units have 2× headroom, so other per-entity work doesn't trip the row (the one mutant that
// needs units, place without its early stop, spends the whole 350 000 budget: 15× its ceiling). Each S3 mutant goes over one: a scan for supports or
// for what rests on a thing reads the world whole (check {} 1 → 2 022 reads), the deep copy per preview reads it per op (a batch
// 8 → 61), a step's scan 2 → 72, a place without its early stop spends the whole units budget (too-costly)
const S3_CEIL: Record<string, number[]> = { delete: [164, 9, 4], step: [210, 2, 0], check: [180294, 1, 0], place: [45090, 4, 3], placeVisitor: [0, 0, 1], look: [0, 1, 0], create: [66, 6, 4], set: [72, 5, 1], batch: [6354, 8, 5], grab: [218, 16, 2] };
// S4–S6's, the same way, from main 9e5b7375a
const S4_CEIL = [0, 2, 0], S5_CEIL: Record<string, number[]> = { check: [314482, 2, 0], look: [0, 1, 0], place: [34782, 4, 3] }, S6_CEIL: Record<string, number[]> = { past: [20200, 1, 0], into: [10768, 0, 0] };
const within = (w: number[] | undefined, c: number[]) => !!w && w.every((v, i) => v <= c[i]);
type Case = { id: string; what: string; run: (s: any) => any; good: (o: any) => boolean; o?: any };
const cases: Case[] = [
  { id: "S1", what: `at 72 things (the Commons' size) each of the ten requests answers as it should (a basic-role participant's place: rights), none taking ${BACKSTOP_MS} ms`, run: scaleCase(72), good: scaleGood },
  { id: "S3", what: `at 2 000 things, each request stays within its work ceilings (S3_CEIL). The work is counted as units spent, whole-world reads and whole-world copies. None may take ${BACKSTOP_MS} ms`, run(s) {
      const { work, where, ...rest } = scaleCase(2000, true)(s); return { work, ceil: S3_CEIL, ...rest, where }; },
    good: (o) => scaleGood(o) && !!o.work && Object.keys(S3_CEIL).every((k) => within(o.work[k], S3_CEIL[k])) },

  // ---------------- Q: the gates in front of the work ----------------
  { id: "Q1", what: "a basic-role participant's place onto a table scaled 1000× is refused (rights) before any search, and appends nothing", run(s) { cast(s);
      s.call("olive", "create", { id: "big", model: "table", components: { transform: T0([0, 0, 0], [1000, 1, 1000]) } });
      s.call("olive", "create", { id: "lid", model: "crate", components: { transform: T0([0, 0.75, 0], [1000, 1, 1000]) } });   // nothing on it is free
      s.call("olive", "create", { id: "mug", model: "crate", components: { transform: T0([2, 0, 600]) } });
      const n0 = s.w().entries.length; const x = timed(() => s.call("vic", "place", { id: "mug", on: "big" }));
      return { code: code(x.r), ms: r1(x.ms), units: x.units, bound: BACKSTOP_MS, logged: s.w().entries.length - n0 }; },
    good: (o) => o.code === "rights" && o.units === 0 && o.ms <= o.bound && o.logged === 0 },
  // 400×, not 1000×: still far past the budget at the 2.5 cm step, and with the budget removed (its mutant) the whole search
  // ends in about a sixth of the 1000× table's 190 s, well inside MUTANT_MS (Carbon r3 NIT 2)
  { id: "Q2", what: "a builder's place onto a 400× table with nothing free on it ends inside the work budget: refused too-costly, saying why", run(s) { cast(s);
      s.call("olive", "create", { id: "big", model: "table", components: { transform: T0([0, 0, 0], [400, 1, 400]) } });
      s.call("olive", "create", { id: "lid", model: "crate", components: { transform: T0([0, 0.75, 0], [400, 1, 400]) } });
      s.call("olive", "create", { id: "mug", model: "crate", components: { transform: T0([2, 0, 300]) } });
      const [dry, real] = clockAt(Infinity, () => [timed(() => s.call("bob", "place", { id: "mug", on: "big", dry: true })), timed(() => s.call("bob", "place", { id: "mug", on: "big" }))]);
      return { dry: code(dry.r), dryMs: r1(dry.ms), dryUnits: dry.units, real: code(real.r), realMs: r1(real.ms), realUnits: real.units, budget: BUDGET, bound: BACKSTOP_MS, why: real.r?.refused?.reason }; },
    good: (o) => o.dry === "too-costly" && o.real === "too-costly" && o.dryUnits >= o.budget && o.realUnits >= o.budget && o.dryUnits <= o.budget + 1000 && o.realUnits <= o.budget + 1000 && o.dryMs <= o.bound && o.realMs <= o.bound && /shared by every world/.test(o.why ?? "") },
  { id: "Q2b", what: "a place onto a top past the 2.5 cm grid's reach (10 000×) is refused too-costly at once, and the work meter stays a count after it (spend(Infinity))", run(s) { cast(s);
      s.call("olive", "create", { id: "plinth", model: "crate", components: { transform: T0([0, 0, 0], [1000, 1, 1000]) } });
      const mk = s.call("olive", "create", { id: "vast", model: "table", components: { transform: T0([0, 1, 0], [10, 1, 10]), parent: { to: "plinth" } } });   // a scale's bound is 1000: 10× on a 1000× parent
      s.call("olive", "create", { id: "mug", model: "crate", components: { transform: T0([2, 0, 6000]) } });
      const x = timed(() => s.call("bob", "place", { id: "mug", on: "vast" })); const after = timed(() => s.call("bob", "lint", { id: "mug" }));
      return { made: show(mk), code: code(x.r), why: x.r?.refused?.reason, after: after.units, meter: METER?.units }; },
    good: (o) => o.made === "ok" && o.code === "too-costly" && /^finding room for mug on vast/.test(o.why ?? "") && Number.isFinite(o.after) && Number.isFinite(o.meter) },
  { id: "Q2c", what: "the work clock (ruling 1, 12-16): with no time left on it, the same search onto a 1000× table, and a batch, are refused busy (the host's clock, not the work budget) at their first clock check, long before the units budget, and the batch's refusal is not charged to the sender's rate (UNCOUNTED); the clock ships at 150 ms", run(s) { cast(s);
      s.call("olive", "create", { id: "big", model: "table", components: { transform: T0([0, 0, 0], [1000, 1, 1000]) } });
      s.call("olive", "create", { id: "lid", model: "crate", components: { transform: T0([0, 0.75, 0], [1000, 1, 1000]) } });
      s.call("olive", "create", { id: "mug", model: "crate", components: { transform: T0([2, 0, 600]) } });
      if (!SPM?.WORK_BUDGET) return { missing: true };
      const x = clockAt(-1, () => timed(() => s.call("bob", "place", { id: "mug", on: "big", dry: true })));
      const refusedN = () => [...(s.w().refusedAt?.values() ?? [])].reduce((a: number, xs: any) => a + xs.length, 0);
      const r0 = refusedN(); const batch = clockAt(-1, () => s.call("bob", "batch", { requests: [{ verb: "create", args: { id: "b-1", model: "crate" } }] })); const charged = refusedN() - r0;
      s.reopen({ workClockMs: -1 }); const own = clockAt(Infinity, () => timed(() => s.call("bob", "place", { id: "mug", on: "big", dry: true })));
      return { code: code(x.r), why: x.r?.refused?.reason, units: x.units, batch: code(batch), charged, own: code(own.r), ownUnits: own.units, budget: BUDGET, shipped: SHIPPED_MS }; },
    good: (o) => o.code === "busy" && /too busy .* host's clock, not the work budget/.test(o.why ?? "") && o.units > 0 && o.units < 1000 && o.batch === "busy" && o.charged === 0 && o.own === "busy" && o.ownUnits > 0 && o.ownUnits < 1000 && o.shipped === 150 },
  { id: "Q2d", what: `a create on a slow disk keeps its placement warnings: with each fsync taking ${SLOW_FSYNC_MS} ms, its durable writes run off the 150 ms work clock`, run(s) { cast(s);
      if (!SPM?.WORK_BUDGET) return { missing: true };
      fill(s, 80, () => [0, 0, 0]);
      const x = slowDisk(SLOW_FSYNC_MS, () => clockAt(SHIPPED_MS ?? 150, () => s.call("olive", "create", { id: "cloud", model: "crate", components: { transform: T0([0, 4, 0]) } })));
      return { made: show(x.r), warned: (x.r?.warnings ?? []).map((w: any) => w.kind), fsyncs: x.fsyncs }; },
    good: (o) => o.made === "ok" && o.fsyncs >= 2 && o.warned.includes("floating") && !o.warned.includes("unchecked") },
  { id: "Q3", what: "check {} on a heap of 700 things in one spot is refused too-costly inside the budget, saying what it was checking; a batch of 120 creates into the heap still lands, its warnings saying what went unchecked", run(s) { cast(s);
      fill(s, 700, () => [0, 0, 0]);
      const [c, one, mk] = clockAt(Infinity, () => [timed(() => s.call("bob", "lint", {})), timed(() => s.call("bob", "lint", { id: "c-3" })),
        timed(() => s.call("olive", "batch", { requests: Array.from({ length: 120 }, (_, k) => ({ verb: "create", args: { id: `more-0-${k}`, model: "crate", components: { transform: T0([0, 0, 0]) } } })) }, 20000))]);
      return { check: code(c.r), ms: r1(c.ms), units: c.units, budget: BUDGET, one: code(one.r), oneMs: r1(one.ms), batch: code(mk.r), batchMs: r1(mk.ms), bound: BACKSTOP_MS, made: !!s.w().state().entities["more-0-119"],
        unchecked: mk.r?.warnings?.find((x: any) => x.kind === "unchecked")?.things ?? 0, why: c.r?.refused?.reason }; },
    // the refusal names what it was checking
    good: (o) => o.check === "too-costly" && o.units >= o.budget && o.units <= o.budget + 1000 && /^checking \d+ things would take more of the authority's time/.test(o.why ?? "") && o.ms <= o.bound && o.one === "ok" && o.oneMs <= o.bound && o.batch === "ok" && o.made && o.unchecked > 0 && o.batchMs <= 2 * o.bound },
  { id: "Q4", what: "reads are metered per connection (server/read-meter.ts): 300 in 10 s, or 1.5 s of the authority's time, then refused (rate) until the window moves", run() {
      if (!RM) return { missing: true };
      const m = RM.readMeter(); const a = {}, b = {}; let t = 1000; const out: any = {};
      for (let i = 0; i < RM.READ.n; i++) { if (m.check(a, t)) return { refusedEarly: i }; m.record(a, t); }
      out.overCap = m.check(a, t)?.code ?? "ok"; out.later = m.check(a, t + 10_001)?.code ?? "ok";
      const k = m.record(b, t); k.ms = RM.READ.ms + 100; out.slow = m.check(b, t + 1)?.code ?? "ok"; out.other = m.check({}, t)?.code ?? "ok";
      return out; },
    good: (o) => o.overCap === "rate" && o.later === "ok" && o.slow === "rate" && o.other === "ok" },
  { id: "Q4b", what: "a read's time is charged when the authority answers: a read that ran past the window is still on the meter then, not expired before its cost landed", run() {
      if (!RM) return { missing: true };
      let clock = 1000; const m = RM.readMeter(RM.READ, () => clock); const a = {};
      const k = m.record(a, clock); clock += RM.READ.window + 1000; k.ms = RM.READ.ms + 100;   // answered 11 s after it arrived
      return { then: m.check(a, clock + 1)?.code ?? "ok", gone: m.check(a, clock + RM.READ.window + 1)?.code ?? "ok" }; },
    good: (o) => o.then === "rate" && o.gone === "ok" },
  { id: "Q4c", what: "each connection may use 3 s of the authority's time in 10 s, the shipped cap (EIDO_METER_SCALE 1). After that, its next request is refused with \"rate\"", async run() {
      const RW = await imp1("server/request-wire.ts").catch(() => null); if (!RM?.authorityTime || !RW) return { missing: true };
      const me: any = { id: "me", actorId: "u-meterbusymeterbusyme" };
      const w: any = { name: "meter", clients: new Set([me]), debug: () => {}, log: { roleOf: () => null, bannedHere: () => false, mutedHere: () => false,
        request: async () => { const r = { ok: true }; RM.authorityTime.set(r, 1000 * RM.METER_SCALE); return r; } } }; me.world = w;
      const ask = () => new Promise<any>((res) => RW.REQUEST_MESSAGES.request({ c: me, ws: { send: (d: string) => res(JSON.parse(d)) }, expel: () => {}, sweep: () => {} },
        { type: "request", id: 1, verb: "set", args: { id: "@world", component: "note", value: 1 } }));
      const got: string[] = [], why: string[] = [];
      await withFakeClock({ date: true }, async () => {
        for (let i = 0; i < 4; i++) { const r = await ask(); got.push(r.reply?.refused?.code ?? (r.ok ? "ok" : "no")); why.push(r.reply?.refused?.reason ?? ""); }
      });
      return { got, why: why[3], scale: RM.METER_SCALE, cap: 3000 * RM.METER_SCALE }; },
    good: (o) => o.scale === 1 && o.cap === 3000 && o.got?.join() === "ok,ok,ok,rate" && (o.why ?? "").includes(`took ${o.cap} ms of the server's time in 10 s (at most ${o.cap};`) },
  { id: "Q4d", what: "a drive sample and a whois are on the busy meter too (Carbon 12-16): three drives that each held the authority 1 s leave the connection's next request refused \"rate\", and a whois then is refused, not answered; a fourth drive snaps its lease holder to the pose that stands, while a refused drive naming another driver's lease or a hidden entity leaks no pose; a whois is charged its own time, so one that held the authority for the whole cap leaves the next request refused", async run() {
      const RW = await imp1("server/request-wire.ts").catch(() => null), MS = await imp1("server/messages.ts").catch(() => null); if (!RM?.authorityTime || !RW || !MS) return { missing: true };
      const me: any = { id: "me", actorId: "u-meterdrivemeterdrive" }; let drives = 0; const sent: any[] = [];
      const w: any = { name: "meter", clients: new Set([me]), debug: () => {}, broadcast: () => {}, log: { roleOf: () => null, bannedHere: () => false, mutedHere: () => false, knownIds: () => [],
        live: { presence: { drives: { cart: { by: me.actorId, pose: { pos: [1, 2, 3], q: [0, 0, 0, 1] } }, other: { by: "u-otherdriverotherdriv", pose: { pos: [7, 8, 9], q: [0, 0, 0, 1] } } } },
          state: () => ({ entities: { hidden: { c: { transform: { pos: [4, 5, 6], q: [0, 0, 0, 1] } } } } }) },
        requestSync: () => { drives++; const r = { ok: true, pose: { pos: [0, 0, 0], q: [0, 0, 0, 1] } }; RM.authorityTime.set(r, 1000 * RM.METER_SCALE); return r; },
        request: async () => { const r = { ok: true }; RM.authorityTime.set(r, 1); return r; } } }; me.world = w;
      const ws = { send: (d: string) => sent.push(JSON.parse(d)) };
      const ask = (verb: string, args: any) => new Promise<any>((res) => RW.REQUEST_MESSAGES.request({ c: me, ws: { send: (d: string) => res(JSON.parse(d)) }, expel: () => {}, sweep: () => {} }, { type: "request", id: 1, verb, args }));
      let req: any, who: any;
      await withFakeClock({ date: true }, async () => {
        for (let i = 0; i < 3; i++) MS.MESSAGES.drive({ c: me, ws }, { type: "drive", id: "cart", pos: [0, 0, 0], q: [0, 0, 0, 1] });
        req = await ask("set", { id: "@world", component: "note", value: 1 }); who = await ask("whois", { name: "someone" });
        MS.MESSAGES.drive({ c: me, ws }, { type: "drive", id: "cart", pos: [9, 9, 9], q: [0, 0, 0, 1] });     // own lease: snaps to standing pose
        MS.MESSAGES.drive({ c: me, ws }, { type: "drive", id: "other", pos: [9, 9, 9], q: [0, 0, 0, 1] });    // someone else's lease: no pose leaked
        MS.MESSAGES.drive({ c: me, ws }, { type: "drive", id: "hidden", pos: [9, 9, 9], q: [0, 0, 0, 1] });   // hidden logged entity: no pose leaked
      });
      // a whois is charged its own time: one that holds the authority for the connection's whole cap leaves its next request refused
      const you: any = { id: "you", actorId: "u-meterwhoismeterwhoi" }; let P = 0, slow = 0;
      const w2: any = { ...w, name: "meter2", clients: new Set([you]), log: { ...w.log, knownIds: () => { slow++; P += RW.BUSY.ms; return []; } } }; you.world = w2;
      const ask2 = (verb: string, args: any) => new Promise<any>((res) => RW.REQUEST_MESSAGES.request({ c: you, ws: { send: (d: string) => res(JSON.parse(d)) }, expel: () => {}, sweep: () => {} }, { type: "request", id: 1, verb, args }));
      let slowWho: any, after: any;
      await withFakeClock({ date: true, perf: () => P }, async () => { slowWho = await ask2("whois", { name: "someone" }); after = await ask2("set", { id: "@world", component: "note", value: 1 }); });
      const snapOwn = sent.find((m) => m.snap && m.id === "cart");
      const snapOther = sent.find((m) => m.snap && m.id === "other");
      const snapHidden = sent.find((m) => m.snap && m.id === "hidden");
      return { drives, snaps: sent.filter((m) => m.snap).length, snapTo: snapOwn ? JSON.stringify([snapOwn.pos, snapOwn.q]) : null,
        otherPose: snapOther?.pos ?? null, hiddenPose: snapHidden?.pos ?? null,
        req: req.reply?.refused?.code ?? "ok", who: who.reply?.refused?.code ?? (who.reply?.ok ? "answered" : "?"),
        slow, slowWho: slowWho.reply?.ok === true ? "answered" : slowWho.reply?.refused?.code ?? "?", after: after.reply?.refused?.code ?? "ok" }; },
    good: (o) => o.drives === 3 && o.snaps === 3 && o.snapTo === "[[1,2,3],[0,0,0,1]]" && o.otherPose === null && o.hiddenPose === null && o.req === "rate" && o.who === "rate" && o.slow === 1 && o.slowWho === "answered" && o.after === "rate" },
  { id: "Q4e", what: `the busy meter bills the authority's work, not its disk (Carbon r3 MUST 2, Windows SH7): a served world (server/world-log.ts) whose every fsync takes ${SLOW_FSYNC_MS * 3} ms answers six writes in a row on one connection, none refused "rate", each billed well under its fsync`, run() {
      if (!fs.existsSync(TREE + "server/world-log.ts")) return { missing: true };
      const dir = path.join(root, "q4e-worlds"); fs.mkdirSync(dir, { recursive: true });
      const code = `import fs from "node:fs"; const T = process.env.Q4E_TREE;
        const { WorldLog, foundWorld } = await import(T + "server/world-log.ts"); const RW = await import(T + "server/request-wire.ts"), RM = await import(T + "server/read-meter.ts");
        const { owner } = foundWorld(process.env.WORLDS_DIR + "/slow", "slow", "builder"); const log = new WorldLog("slow");
        const f0 = fs.fsyncSync; let fsyncs = 0; fs.fsyncSync = (fd) => { fsyncs++; const t = performance.now() + ${SLOW_FSYNC_MS * 3}; while (performance.now() < t); return f0(fd); };   // a slow disk, as slowDisk spins
        const c = {}, got = [], billed = []; const t0 = performance.now();
        for (let i = 0; i < 6; i++) { const { r, no } = RW.chargeBusy(c, () => log.requestSync(owner, "say", { text: "slow " + i }));
          got.push(no ? no.code : r?.ok ? "ok" : r?.refused?.code ?? "?"); if (r) billed.push(Math.round(RM.authorityTime.get(r) ?? -1)); }
        console.log(JSON.stringify({ got, billed, fsyncs, wall: Math.round(performance.now() - t0), cap: RW.BUSY.ms }));`;
      const env = { ...process.env, WORLDS_DIR: dir, Q4E_TREE: TREE }; delete env.EIDO_METER_SCALE;
      const r = Bun.spawnSync([process.execPath, "-e", code], { env, cwd: TREE, stdout: "pipe", stderr: "pipe" });
      try { return JSON.parse(r.stdout.toString().trim().split("\n").pop() ?? ""); } catch { return { exit: r.exitCode, err: r.stderr.toString().slice(-400) }; } },
    good: (o) => o.got?.join() === "ok,ok,ok,ok,ok,ok" && o.fsyncs >= 6 && o.wall >= o.cap && o.billed.every((ms: number) => ms >= 0 && ms < 200) },
  { id: "Q5", what: "settling orphaned holds at load is bounded: 400 holders left by a crash end quickly, the first ≤16 settled, the rest said to wait (counts and time only; how each is put down is grab-check's)", run(s) { cast(s);
      const holds: any = {}, bodies: any = {};
      for (let made = 0; made < 400;) { const ops = []; for (let k = 0; k < 50; k++, made++) ops.push({ verb: "create", args: { id: `g-${made}`, model: "book", components: { transform: T0([made % 20, 0, Math.floor(made / 20)]), grabbable: { who: "basic" } } } });
        s.call("olive", "batch", { requests: ops }, 20000); }
      for (let i = 0; i < 400; i++) { holds[`g-${i}`] = { by: `h-${i}`, since: clock.t, pose: { pos: [i % 20, 1.1, Math.floor(i / 20)], q: [0, 0, 0, 1], scale: [1, 1, 1] }, handled: [`h-${i}`] }; bodies[`h-${i}`] = { at: [i % 20, 0, Math.floor(i / 20)], ts: clock.t, tokens: 4 }; }
      s.call("olive", "look", {}, 20000);
      let w: any = null;
      let appends = 0;
      const x = timed(() => { w = s.reopen({ presence: structuredClone({ holds, bodies }) }); appends = 0; const append = w.append.bind(w); w.append = (...a: any[]) => (appends++, append(...a)); try { return D.settleOrphans(w, []); } finally { w.append = append; } });
      return { ms: r1(x.ms), appends, bound: 2 * BACKSTOP_MS, settled: x.r.filter((r: any) => r.holder).length, deferred: x.r.find((r: any) => r.deferred)?.deferred ?? 0, holdsLeft: Object.keys(w.presence.holds).length }; },
    good: (o) => o.ms <= o.bound && o.settled > 0 && o.settled <= 16 && o.appends <= 2 * o.settled + 2 && o.deferred === 400 - o.settled && o.holdsLeft === 0 },

  { id: "Q6", what: "place {on, offset} far off a 1000× table, or onto one whose middle is taken, ends quickly and answers as the full search would (the nearest free spot)", run(s) { cast(s);
      s.call("bob", "create", { id: "big", model: "table", components: { transform: T0([0, 0, 0], [1000, 1, 1000]) } });
      s.call("bob", "create", { id: "slab", model: "crate", components: { transform: T0([0, 0.75, 0], [4, 1, 4]) } });
      s.call("bob", "create", { id: "mug", model: "crate", components: { transform: T0([2, 0, -3000]) } });
      const far = timed(() => s.call("bob", "place", { id: "mug", on: "big", offset: [1000, 0], attach: false, dry: true }));
      const mid = timed(() => s.call("bob", "place", { id: "mug", on: "big", attach: false, dry: true }));
      const at = (r: any) => r?.would?.find((o: any) => o.comp === "transform")?.value?.pos;
      return { far: code(far.r), farMs: r1(far.ms), farUnits: far.units, farAt: at(far.r), mid: code(mid.r), midMs: r1(mid.ms), midUnits: mid.units, midAt: at(mid.r), budget: BUDGET, bound: BACKSTOP_MS }; },
    good: (o) => o.far === "ok" && o.mid === "ok" && o.farUnits < 1000 && o.midUnits < o.budget / 2 && o.farMs <= o.bound && o.midMs <= o.bound && Math.abs(o.farAt?.[0] - 599.7) < 0.01 && Math.abs(o.farAt?.[2]) < 0.01 && Math.abs(Math.abs(o.midAt?.[0]) - 1.5) < 0.01 && Math.abs(o.midAt?.[2]) < 0.01 },   // the nearest free spots: the edge toward the offset; beside the slab (which side: G3 compares with the full scan)
  // ---------------- C: capacity ----------------
  { id: "C1", what: "a world at capacity.entities refuses what would add (full), a new socket the same as a new thing, a batch that would cross it whole; a delete frees room; other changes stay open", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "capacity", value: { entities: 10 } });
      const made = []; for (let i = 0; i < 9; i++) made.push(code(s.call("bob", "create", { id: `t-${i}`, model: "crate", components: { transform: T0([i, 0, 0]) } }, 2000)));
      made.push(code(s.call("bob", "create", { id: "t-1-seat", components: { parent: { to: "t-1" }, socket: { name: "seat" } } }, 2000)));   // the 10th entity is a socket
      const over = s.call("bob", "create", { id: "t-10", model: "crate" }, 2000);
      const sock = s.call("bob", "create", { id: "t-2-seat", components: { parent: { to: "t-2" }, socket: { name: "seat" } } }, 2000);
      const set = s.call("bob", "set", { id: "t-1", component: "label", value: "still open" }, 2000);
      s.call("bob", "delete", { id: "t-0" }, 2000);
      const batch = s.call("bob", "batch", { requests: [{ verb: "create", args: { id: "t-11", model: "crate" } }, { verb: "create", args: { id: "t-12", model: "crate" } }] }, 2000);
      const one = s.call("bob", "create", { id: "t-13", model: "crate", components: { transform: T0([0, 0, 3]) } }, 2000);
      return { made: [...new Set(made)], over: code(over), why: `${over.refused?.reason} | ${over.refused?.fix}`, sock: code(sock), sockWhy: sock.refused?.reason, set: code(set), batch: code(batch), one: code(one), entities: Object.keys(s.w().state().entities).length - 1 }; },
    good: (o) => JSON.stringify(o.made) === '["ok"]' && o.over === "full" && /holds 10 entities and its limit is 10 \(@world\.capacity\.entities\)/.test(o.why) && /value: \{entities: <n>\}/.test(o.why) && o.sock === "full" && /@world\.capacity\.entities/.test(o.sockWhy ?? "") && o.set === "ok" && o.batch === "full" && o.one === "ok" && o.entities === 10 },
  { id: "C2", what: `unset, a fresh world holds ${CAPACITY.entities} entities (this server's default, R 10-14); the owner may raise it, never past this server's ceiling`, run(s) { cast(s);
      const MAX = CAPACITY_CEILING.entities;
      const f = fill(s, CAPACITY.entities); const over = s.call("bob", "create", { id: "x", model: "crate" }, 20000);
      const raise = s.call("olive", "set", { id: "@world", component: "capacity", value: { entities: CAPACITY.entities + 100 } }, 20000);
      const now = s.call("bob", "create", { id: "y", model: "crate", components: { transform: T0([400, 0, 400]) } }, 20000);
      const tooHigh = s.call("olive", "set", { id: "@world", component: "capacity", value: { entities: MAX + 1000 } }, 20000);
      const builder = s.call("bob", "set", { id: "@world", component: "capacity", value: { entities: CAPACITY.entities + 1000 } }, 20000);
      return { def: CAPACITY.entities, max: MAX, fill: show(f), over: code(over), raise: code(raise), now: code(now), tooHigh: code(tooHigh), builder: code(builder) }; },
    good: (o) => o.def === 10000 && o.max === 50000 && o.fill === "ok" && o.over === "full" && o.raise === "ok" && o.now === "ok" && o.tooHigh === "bounds" && o.builder === "rights" },
  { id: "C2a", what: `capacity has four fields, entities, guestEntities, avatar and shaderKB (R 10-15: things, guestThings, sockets and guestSockets are gone; shaderKB since 12-01, C2s); capacity.avatar (the largest entity tree one worn avatar may be) reads ${CAPACITY.avatar} unset (this server's default); the owner sets it within 1–5000 (the registry's floor, the server's ceiling) and only that field is stored; 0 and 5001 are refused (bounds); a builder may not; a gone field is refused; each field's docs say PER WHAT first (R 10-15)`, run(s) { cast(s);
      const cap = () => s.w().state().entities["@world"]?.c.capacity;
      const def = CAPACITY.avatar, rng = { ...COMPONENTS.capacity.ranges.avatar, max: CAPACITY_CEILING.avatar }, unset = cap()?.avatar ?? null;
      const set = s.call("olive", "set", { id: "@world", component: "capacity", value: { avatar: 3000 } }, 20000); const after = cap();
      const low = s.call("olive", "set", { id: "@world", component: "capacity", value: { avatar: 0 } }, 20000);
      const high = s.call("olive", "set", { id: "@world", component: "capacity", value: { avatar: 5001 } }, 20000);
      const builder = s.call("bob", "set", { id: "@world", component: "capacity", value: { avatar: 4000 } }, 20000);
      const gone = s.call("olive", "set", { id: "@world", component: "capacity", value: { things: 5 } }, 20000);
      const D = COMPONENTS.capacity.docs ?? {}, H = COMPONENTS.capacity.help ?? "";
      return { per: [/^the whole world's entities/.test(D.entities ?? ""), /^all account-less people's entities together/.test(D.guestEntities ?? ""), /^one worn avatar's/.test(D.avatar ?? ""), /not enforced/.test(D.avatar ?? ""), /not enforced/.test(H), /sockets included/.test(D.entities ?? "")], fields: Object.keys(COMPONENTS.capacity.fields), cap: Object.keys(CAPACITY), def, rng, unset, set: code(set), avatar: after?.avatar, entities: after?.entities, guestEntities: after?.guestEntities, low: code(low), high: code(high), builder: code(builder), gone: code(gone), kept: cap()?.avatar, stored: Object.keys(cap() ?? {}).sort() }; },
    good: (o) => o.per.every(Boolean) && JSON.stringify(o.fields) === '["entities","guestEntities","avatar","shaderKB"]' && JSON.stringify(o.cap) === JSON.stringify(o.fields) && o.def === CAPACITY.avatar && o.def === 2000 && o.rng?.min === 1 && o.rng?.max === 5000 && o.unset === null && o.set === "ok" && o.avatar === 3000 && o.entities === undefined && o.guestEntities === undefined
      && o.low === "bounds" && o.high === "bounds" && o.builder === "rights" && o.gone !== "ok" && o.kept === 3000 && JSON.stringify(o.stored) === '["avatar"]' && !COMPONENTS.capacity.defaults },
  { id: "C2s", what: `capacity.shaderKB (Rab 12-01: one shader stage's generated source at most, in KB; a WebGL client draws a longer one plain): unset it reads ${CAPACITY.shaderKB}, the engine's default (shared/shader-budget.js), which schema reports; the owner sets any whole number from 1 up, with NO ceiling (100000 is admitted); 0 is refused (bounds); a builder may not; only that field is stored; its docs say per what first`, run(s) { cast(s);
      const cap = () => s.w().state().entities["@world"]?.c.capacity;
      const old = s.call("olive", "set", { id: "@world", component: "capacity", value: { entities: 12000 } }, 20000);
      const unset = cap()?.shaderKB ?? null, oldKept = cap()?.entities;
      const big = s.call("olive", "set", { id: "@world", component: "capacity", value: { shaderKB: 100000 }, merge: true }, 20000); const after = cap();
      const low = s.call("olive", "set", { id: "@world", component: "capacity", value: { shaderKB: 0 }, merge: true }, 20000);
      const frac = s.call("olive", "set", { id: "@world", component: "capacity", value: { shaderKB: 1.5 }, merge: true }, 20000);
      const builder = s.call("bob", "set", { id: "@world", component: "capacity", value: { shaderKB: 300 }, merge: true }, 20000);
      return { def: CAPACITY.shaderKB, ceil: "shaderKB" in CAPACITY_CEILING, unset, old: code(old), oldKept, big: code(big), kb: after?.shaderKB, low: code(low), frac: code(frac), builder: code(builder), kept: cap()?.shaderKB,
        stored: Object.keys(cap() ?? {}).sort(), doc: /^The most generated source one shader stage may have, in KB/.test(COMPONENTS.capacity.docs?.shaderKB ?? ""), min: COMPONENTS.capacity.ranges.shaderKB?.min }; },
    good: (o) => o.def === 256 && !o.ceil && o.unset === null && o.old === "ok" && o.oldKept === 12000 && o.big === "ok" && o.kb === 100000 && o.low === "bounds" && o.frac !== "ok" && o.builder === "rights" && o.kept === 100000 && JSON.stringify(o.stored) === '["entities","shaderKB"]' && o.doc && o.min === 1 },
  { id: "C3b", what: "the guest refusal names the component and key the world reads (@world.capacity.guestEntities) and says it is all account-less people's entities together, so an owner can follow it (review 10-14 C6/M9)", run(s) {
      const sess = session({ kindOf: (id: string) => (id.startsWith("g") ? "anon" : "human") }); s = sess;
      s.call("olive", "create-world", { title: "guests2", ...PLAIN });
      s.call("olive", "set", { id: "@world", component: "default-role", value: { role: "builder", guests: "builder" } });
      // nothing written: the guests meet the default (capacity.guestEntities), and the refusal names the key the world reads
      const made = []; for (let i = 0; i < CAPACITY.guestEntities; i++) made.push(code(s.call("g1", "create", { id: `g1-${i}`, model: "crate", components: { transform: T0([i % 50, 0, Math.floor(i / 50) * 2]) } }, 2000)));
      const r = s.call("g1", "create", { id: "g1-x", model: "crate" }, 2000);
      return { def: CAPACITY.guestEntities, made: [...new Set(made)], code: code(r), text: `${r?.refused?.reason} | ${r?.refused?.fix}` }; },
    good: (o) => o.def === 500 && JSON.stringify(o.made) === '["ok"]' && o.code === "full" && new RegExp(`have ${CAPACITY.guestEntities} entities standing here, and this world lets them have ${CAPACITY.guestEntities} \\(@world\\.capacity\\.guestEntities\\), all of them together`).test(o.text) && /value: \{guestEntities: <n>\}/.test(o.text) && !/capacity@/.test(o.text) },
  { id: "C3", what: "guests together have at most capacity.guestEntities entities standing, sockets included (a fresh guest identity per connection gets no fresh share); an account still builds; a guest's delete frees room", run(s) {
      const sess = session({ kindOf: (id: string) => (id.startsWith("g") ? "anon" : "human") }); s = sess;
      s.call("olive", "create-world", { title: "guests", ...PLAIN });
      s.call("olive", "set", { id: "@world", component: "default-role", value: { role: "builder", guests: "builder" } });
      s.call("olive", "set", { id: "@world", component: "capacity", value: { guestEntities: 5 } });
      const r = [];
      for (const [who, n] of [["g1", 3], ["g2", 1]]) for (let i = 0; i < n; i++) r.push(code(s.call(who, "create", { id: `${who}-${i}`, model: "crate", components: { transform: T0([i, 0, who === "g1" ? 0 : 2]) } }, 2000)));
      r.push(code(s.call("g2", "create", { id: "g2-0-seat", components: { parent: { to: "g2-0" }, socket: { name: "seat" } } }, 2000)));   // the pool's 5th is a socket
      const g3 = s.call("g3", "create", { id: "g3-0", model: "crate" }, 2000);
      const g2s = s.call("g2", "create", { id: "g2-0-arm", components: { parent: { to: "g2-0" }, socket: { name: "arm" } } }, 2000);
      const acct = s.call("bob", "create", { id: "bob-0", model: "crate", components: { transform: T0([5, 0, 5]) } }, 2000);
      const del = s.call("g1", "delete", { id: "g1-0" }, 2000);
      const g3b = s.call("g3", "create", { id: "g3-1", model: "crate", components: { transform: T0([8, 0, 8]) } }, 2000);
      return { r: [...new Set(r)], g3: code(g3), why: g3.refused?.reason, g2s: code(g2s), acct: code(acct), del: code(del), g3b: code(g3b) }; },
    good: (o) => JSON.stringify(o.r) === '["ok"]' && o.g3 === "full" && /account-less people/.test(o.why ?? "") && o.g2s === "full" && o.acct === "ok" && o.del === "ok" && o.g3b === "ok" },

  // ---------------- I: indoors ----------------
  { id: "I1", what: "a refused move is never logged: a refused step, a refused arrival (spawn) and a refused teleport (into a solid) add nothing to the log", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "spawn", value: { pos: [0, 0, 8], radius: 2 } });
      s.call("olive", "create", { id: "wall", model: "wall", components: { transform: T0([0, 0, 4]) } });
      const n0 = s.w().entries.length;
      const arrive = s.call("vic", "move", { to: [0, 0, -6] });
      const n1 = s.w().entries.length; s.call("vic", "move", { to: [0, 0, 8] }); const n2 = s.w().entries.length;
      const step = s.call("vic", "move", { to: [0, 0, 5] }, 1000); const step2 = s.call("vic", "move", { to: [0, 0, 3] }, 1000);
      const tp = s.call("bob", "move", { to: [0, 0, 4] }); const tp2 = s.call("vic", "move", { to: [0, 0, 4], teleport: true }, 4000);
      return { arrive: code(arrive), step: [code(step), code(step2)], tp: code(tp), tp2: code(tp2), refusedLogged: n1 - n0, arrivalLogged: n2 - n1, afterArrival: s.w().entries.length - n2 }; },
    good: (o) => o.arrive === "spawn" && o.step.includes("solid") && o.tp === "solid" && o.tp2 === "solid" && o.refusedLogged === 0 && o.arrivalLogged === 0 && o.afterArrival === 0 },   // review 10-07 M3: an accepted arrival is presence too (it was one act)
  { id: "I2", what: "a house measured from its triangles: a body walks in through the doorway (not through a wall), arrives inside, and a thing is put down on its floor", run(s) {
      s = session({ catalogue: withLab({ house: houseEntry() }) }); cast(s);
      s.call("olive", "create", { id: "home", model: "house", components: { transform: T0([0, 0, 0]) } });
      s.call("olive", "create", { id: "mug", model: "book", components: { transform: T0([1, 0.1, 1]), grabbable: { who: "basic" } } });
      const r: any = {};
      r.arrive = code(s.call("vic", "move", { to: [0, 0, 5] }));
      r.door = code(s.call("vic", "move", { to: [0, 0.1, 1.6] }, 1000)); r.inside = code(s.call("vic", "move", { to: [1.5, 0.1, 0.5] }, 1000));
      r.wall = code(s.call("vic", "move", { to: [4.2, 0, 0.5] }, 1000));
      r.grab = code(s.call("vic", "grab", { id: "mug" }, 1000)); r.put = show(s.call("vic", "put", { id: "mug", pos: [1.6, 0.1, 1.2] }, 1000));
      r.tp = code(s.call("bob", "move", { to: [-1.5, 0.1, -1.5] })); r.inWall = code(s.call("ann", "move", { to: [3, 0, 0] }));
      r.check = s.call("olive", "lint", { id: "mug" }).warnings?.map((x: any) => x.kind) ?? null;
      return r; },
    good: (o) => o.arrive === "ok" && o.door === "ok" && o.inside === "ok" && o.wall === "solid" && o.grab === "ok" && o.put === "ok" && o.tp === "ok" && o.inWall === "solid" && JSON.stringify(o.check) === "[]" },
  { id: "I3", what: "a closed box measured the same way stays solid through and through: no arriving inside it, no walking into it", run(s) {
      s = session({ catalogue: withLab({ box: closedEntry() }) }); cast(s);
      s.call("olive", "create", { id: "box", model: "box", components: { transform: T0([0, 0, 0]) } });
      const small: number[] = []; boxTris([-0.5, 0, -0.5], [0.5, 1.6, 0.5], small);   // a cabinet: no room for a body inside, so it keeps its box
      return { cabinet: SOL ? SOL.solidsFromTriangles(new Float32Array(small), [-0.5, 0, -0.5], [0.5, 1.6, 0.5]) : "absent", solids: closedEntry().solids?.length ?? 0, tp: code(s.call("vic", "move", { to: [0, 0, 0] })), arrive: code(s.call("bob", "move", { to: [0, 0, 3] })), walk: code(s.call("bob", "move", { to: [0, 0, 0.5] }, 1000)) }; },
    good: (o) => o.cabinet === null && o.solids > 1 && o.tp === "solid" && o.arrive === "ok" && o.walk === "solid" },
  { id: "I4", what: "real library GLBs through the engine's catalogue: the watchtower's open interior can be arrived in but not walked out of through its wall; the shipping container is solid", async: true, run: null as any, good: (o) => (o.inTower === "ok" && o.outWall === "solid" && o.container === "solid" && o.solids > 1) },

  // ---------------- R: re-entrancy ----------------
  { id: "R1", what: "a request nested in another (a host callback re-entering the authority with a leave, whose drops are requests too) leaves the outer call's queued events alone: the outer put's changed: event and its release are still queued after it", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "roles:ann", value: { role: "basic" } });
      s.call("olive", "create", { id: "mug", model: "book", components: { transform: T0([0, 0, 0]), grabbable: { who: "basic" } } });
      s.call("olive", "create", { id: "ball", model: "book", components: { transform: T0([3, 0, 0]), grabbable: { who: "basic" } } });
      s.call("vic", "move", { to: [0, 0, 0.5] }); s.call("ann", "move", { to: [3, 0, 0.5] });
      s.call("vic", "grab", { id: "mug" }); s.call("ann", "grab", { id: "ball" });
      const w = s.w(); const save = w.savePresence; let nested: any = null, fired = false; const seen: any = {};
      // during vic's put: after its change entry is queued, before the request drains its queues. The release event is queued
      // after that hook, so the leave goes in on its push (the put's own heldQ, as the nested request found it)
      w.savePresence = () => { save(); if (!fired && w.presence.holds.mug === undefined && w.changedQ?.length) { fired = true;
        seen.before = [...w.changedQ]; const q = w.heldQ;
        q.push = (...x) => { const n = Array.prototype.push.apply(q, x); delete q.push; seen.heldBefore = [...q];
          nested = D.request(w, "ann", "leave", {}); seen.after = [...(w.changedQ ?? [])]; seen.heldAfter = w.heldQ === q ? [...q] : "another queue"; return n; }; } };
      const put = s.call("vic", "put", { id: "mug", pos: [0.3, 0, 0.3] }); w.savePresence = save;
      return { put: show(put), nested: show(nested), annLeft: !w.presence.bodies.ann, before: seen.before, after: seen.after, heldBefore: seen.heldBefore, heldAfter: seen.heldAfter }; },
    good: (o) => o.put === "ok" && o.nested === "ok" && o.annLeft && o.before?.length === 1 && JSON.stringify(o.after) === JSON.stringify(o.before)
      && o.heldBefore?.length === 1 && o.heldBefore[0].id === "mug" && JSON.stringify(o.heldAfter) === JSON.stringify(o.heldBefore) },
  { id: "R2", what: "…and a leave nested in another leave (a host callback during its drops) doesn't end the outer leave's settlement: its later drops are still never rate-refused", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "roles:ann", value: { role: "basic" } });
      for (let k = 0; k < 2; k++) s.call("olive", "create", { id: `b-${k}`, model: "book", components: { transform: T0([0.2 * k, 0, 0]), grabbable: { who: "basic", ...(k < 1 ? { release: "return" } : {}) } } });   // one goes home: the second lands alone (two hands: MAX_HELD)
      s.call("olive", "create", { id: "ball", model: "book", components: { transform: T0([3, 0, 0]), grabbable: { who: "basic" } } });
      s.call("ann", "move", { to: [3, 0, 0.5] }); s.call("ann", "grab", { id: "ball" });
      for (let i = 0; i < 64; i++) s.call("vic", "move", { to: [0, 0, 0.5 + (i % 2) * 0.1], teleport: true }, 10);   // vic's budget for this window is spent (each an act)
      for (let k = 0; k < 2; k++) s.call("vic", "grab", { id: `b-${k}` }, 10);
      const w = s.w(); const save = w.savePresence; let nested: any = null;
      let fired = false; w.savePresence = () => { save(); if (!fired && w.leaving === "vic") { fired = true; nested = D.request(w, "ann", "leave", {}); } };
      const r = s.call("vic", "leave", {}, 10); w.savePresence = save;
      return { nested: show(nested), dropped: r.dropped?.map((d: any) => d.ok), why: r.dropped?.map((d: any) => d.refused ?? null), held: Object.keys(w.presence.holds) }; },
    good: (o) => o.nested === "ok" && JSON.stringify(o.dropped) === "[true,true]" && o.held.length === 0 },

  // ---------------- more S (S5, S6, S4: red at base like the rest), then G: guards ----------------
  { id: "S5", what: "rotated furniture at 1 500 things (300 desks turned 30°, four books on each): check {}, look, and placing a book on a turned desk with a box in its middle each stay within their work ceilings (S5_CEIL: units, whole-world reads, whole-world copies)", run(s) { cast(s);
      const yq = (deg: number) => [0, Math.sin(deg * Math.PI / 360), 0, Math.cos(deg * Math.PI / 360)];
      for (let d = 0; d < 300;) { const ops = []; for (let k = 0; k < 10; k++, d++) { const x = (d % 20) * 3 - 30, z = Math.floor(d / 20) * 3 - 22;
          ops.push({ verb: "create", args: { id: `desk-${d}`, model: "table", components: { transform: { pos: [x, 0, z], q: yq(30), scale: [1.5, 1, 1.5] } } } });
          for (let b = 0; b < 4; b++) ops.push({ verb: "create", args: { id: `bk-${d}-${b}`, model: "book", components: { transform: { pos: [x + (b - 1.5) * 0.25, 0.75, z], q: yq(30), scale: [1, 1, 1] } } } }); }
        const r = s.call("olive", "batch", { requests: ops }, 20000); if (!ok(r)) return { fill: show(r) }; }
      s.call("olive", "create", { id: "pile", model: "crate", components: { transform: { pos: [-30, 0.75, -22], q: yq(30), scale: [1.2, 0.3, 1.2] } } }, 20000);
      s.call("olive", "create", { id: "cup", model: "book", components: { transform: T0([40, 0, 40]) } }, 20000);
      const ms: any = {}, codes: any = {}, work: any = {}, where: any = {};
      const op = (k: string, f: () => any) => { const x = counted(1500, f); ms[k] = r1(x.ms); codes[k] = code(x.r); work[k] = [x.units, x.reads, x.copies]; if (x.where.length) where[k] = x.where; };
      op("check", () => s.call("bob", "lint", {})); op("look", () => s.call("vic", "look", {}));
      op("place", () => s.call("bob", "place", { id: "cup", on: "desk-0", dry: true }));
      return { work, ceil: S5_CEIL, ms, codes, bound: BACKSTOP_MS, where }; },
    good: (o) => !!o.ms && Object.values(o.ms).every((v: any) => v <= o.bound) && Object.keys(S5_CEIL).every((k) => within(o.work?.[k], S5_CEIL[k])) && JSON.stringify(o.codes) === '{"check":"ok","look":"ok","place":"ok"}' },
  { id: "S6", what: "a 4 m step beside 800 small things at body height (books on shelves), with 4 000 more things far off, stays within its work ceilings (S6_CEIL: the index, not a scan of the world), and one into them is refused (solid) alike", run(s) { cast(s); const N = 800, far = 4000;
      s.call("olive", "set", { id: "@world", component: "capacity", value: { entities: N + far + 100 } });
      for (let k = 0; k < far;) { const ops = []; for (let q = 0; q < 50 && k < far; q++, k++) ops.push({ verb: "create", args: { id: `far-${k}`, model: "crate", components: { transform: T0([300 + (k % 60) * 3, 0, 250 + Math.floor(k / 60) * 3]) } } });
        const r = s.call("olive", "batch", { requests: ops }, 20000); if (!ok(r)) return { fill: show(r) }; }
      for (let made = 0; made < N;) { const ops = []; for (let k = 0; k < 50 && made < N; k++, made++) ops.push({ verb: "create", args: { id: `b-${made}`, model: "book", components: { transform: T0([2.2 + (made % 10) * 0.06, 0.9 + (Math.floor(made / 100) % 8) * 0.1, 2.2 + (Math.floor(made / 10) % 10) * 0.06]) } } });
        const r = s.call("olive", "batch", { requests: ops }, 20000); if (!ok(r)) return { fill: show(r) }; }
      s.call("vic", "move", { to: [0, 0, 2.8] }, 5000);
      const past = counted(N + far, () => s.call("vic", "move", { to: [2.8, 0, 0] }, 2000));
      s.call("vic", "move", { to: [0, 0, 2.8], teleport: true }, 5000);
      const into = counted(N + far, () => s.call("vic", "move", { to: [2.5, 0, 2.5] }, 2000));
      return { work: { past: [past.units, past.reads, past.copies], into: [into.units, into.reads, into.copies] }, ceil: S6_CEIL, ms: { past: r1(past.ms), into: r1(into.ms) }, past: code(past.r), into: code(into.r), bound: BACKSTOP_MS, where: { past: past.where, into: into.where } }; },
    good: (o) => o.past === "ok" && o.into === "solid" && o.ms.past <= o.bound && o.ms.into <= o.bound && Object.keys(S6_CEIL).every((k) => within(o.work?.[k], S6_CEIL[k])) },
  { id: "S4", what: "look over 2 000 things: the first 40 in the tree's order and the total, within its work ceiling (S4_CEIL: units, whole-world reads, whole-world copies)", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "capacity", value: { entities: 2400 } });
      fill(s, 2000); for (let k = 0; k < 3; k++) s.call("olive", "create", { id: `kid-${k}`, model: "book", components: { parent: { to: "c-0" }, transform: T0([0, 0.6, 0]) } });
      const x = counted(2000, () => s.call("vic", "look", {}));
      const lim = [1e6, -1, 2.5].map((limit) => s.call("vic", "look", { limit }).things?.length);   // a limit is clamped to 1–500 things (Carbon 12-16)
      return { work: [x.units, x.reads, x.copies], ceil: S4_CEIL, ms: r1(x.ms), bound: BACKSTOP_MS, n: x.r.things?.length, total: x.r.total, first: x.r.things?.slice(0, 40).map((t: any) => `${t.id}@${t.depth}`), where: x.where, lim }; },
    good: (o) => o.ms <= o.bound && within(o.work, S4_CEIL) && o.n === 40 && o.total === 2003 && o.lim?.join() === "500,1,2" && JSON.stringify(o.first) === JSON.stringify(["c-0@0", "kid-0@1", "kid-1@1", "kid-2@1", ...Array.from({ length: 36 }, (_, i) => `c-${i + 1}@0`)]) },
  { id: "S7", what: "a dry place onto one known table at 2 000 things reads the whole world at most 3 times (the derived index, its children map, the reshape's occupant scan) and copies it at most 3 (admit's two working copies, the search's preview); main read it 7 times (also the return-home scan, two socket-rule child maps, place's descendants) and copied it 5 (also shapes' and homes' previews, made when no op could stamp anything)", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "capacity", value: { entities: 2400 } });
      const f = fill(s, 2000); if (!ok(f)) return { fill: show(f) };
      const X = f.side * 2 + 40;
      s.call("olive", "create", { id: "big", model: "table", components: { transform: T0([X, 0, 0], [20, 1, 20]) } });
      s.call("olive", "create", { id: "slab", model: "crate", components: { transform: T0([X, 0.75, 0]) } });
      s.call("bob", "place", { id: "c-6", on: "big", dry: true });   // warm: the first request builds this state's index whole
      const n = Object.keys(s.w().state().entities).length;
      const x = counted(n, () => s.call("bob", "place", { id: "c-7", on: "big", dry: true }));
      return { code: code(x.r), n, passes: x.reads, copies: x.copies, where: x.where }; },
    good: (o) => o.code === "ok" && o.n >= 2000 && o.passes <= 3 && o.copies <= 3 },
  { id: "G2", what: "the index a state's queries use (derived from the last one, write by write) files exactly what a fresh build files, through moves, re-parenting, deletes of parents, creates and undo", run(s) { cast(s);
      if (!D.indexAudit) return { skipped: "no audit at this tree" };
      fill(s, 60); const bad: any[] = []; let rnd = 7; const rand = (n: number) => ((rnd = (rnd * 16807) % 2147483647) % n);
      for (let i = 0; i < 160; i++) { const k = rand(6), a = `c-${rand(60)}`, b = `c-${rand(60)}`;
        if (k === 0) s.call("olive", "set", { id: a, component: "transform", value: T0([rand(40) - 20, rand(3), rand(40) - 20]) });
        else if (k === 1 && a !== b) s.call("olive", "set", { id: a, component: "parent", value: { to: b } });
        else if (k === 2) s.call("olive", "delete", { id: a, component: "parent" });
        else if (k === 3) s.call("olive", "delete", { id: a });
        else if (k === 4) s.call("olive", "undo", {});
        else s.call("olive", "create", { model: "crate", components: { transform: T0([rand(40) - 20, 0, rand(40) - 20]) } });
        s.call("bob", "lint", { id: a });   // a read of this state: its index is derived (or built) now
        const d = D.indexAudit(s.w()); if (d.length) { bad.push([i, k, d]); if (bad.length > 3) break; } }
      return { bad }; },
    good: (o) => (o.skipped ? AT_BASE : o.bad.length === 0) },
  { id: "G3", what: `the index answers what the scans answered: one scenario of 135 things (placing on, near, beside, against, hanging; checks; a delete that sets things down; walking into furniture; carrying), every reply equal at this tree and at ${BASE}`, run: null as any,
    good: (o) => o.same === true && o.replies > 60 },
];

if (argv.includes("--control")) {
  // the base commit's tree: every case but the guards (G) must be red there; each case alone, with a time limit
  const d = scratch("sctl"); const r0 = archiveTo(ENGINE, BASE, ["shared", "server", "tools", "defs", "client", "package.json"], d);
  if (r0.exitCode !== 0) { console.log(`FAIL can't extract ${BASE}: ${r0.stderr}`); process.exit(1); }
  linkInto(fs.realpathSync(path.join(ENGINE, "node_modules")), path.join(d, "node_modules"));
  const ids = cases.map((c) => c.id).filter((id) => !opt("only") || opt("only")!.split(",").includes(id)); let wrong = 0;
  for (const id of ids) {
    const t0 = performance.now(); const r = await runSelf(d, [id], Number(process.env.CONTROL_MS ?? 120000)); const s = ((performance.now() - t0) / 1000).toFixed(1);
    const red = r.timedOut || r.code !== 0; const guard = id.startsWith("G"); const right = guard ? !red : red; if (!right) wrong++;
    const line = r.out.split("\n").find((l) => /^(ok|FAIL) /.test(l)) ?? "";
    console.log(`${right ? (guard ? "kept at base:  " : "red at base:   ") : "WRONG AT BASE: "}${id.padEnd(4)} ${r.timedOut ? `timed out after ${s} s` : `${s} s`}  ${line.slice(0, 110)}${red && !r.timedOut ? `\n                 ${(r.out.split("\n").find((l) => /^\s+\{/.test(l)) ?? r.out.split("\n").filter(Boolean).at(-1) ?? "").trim().slice(0, 240)}` : ""}`);
  }
  console.log(`[scale-check --control] at ${BASE}: ${ids.length} cases, ${wrong} wrong (each must be red there, the guards green)`);
  process.exit(wrong ? 1 : 0);
}

// I4's run is realGlbs() below (the engine's catalogue measures GLBs asynchronously): the run loop awaits it in its turn
// the G3 scenario: every reply, with what differs between runs by design (chain heads, salts) left out; and the
// viewer's own consent shield, whose shape recut A2 changed on purpose (a switch, not a preset): G3 is about the index
function scenario() {
  // (and log positions: a refused move is no longer recorded, so the seqs after one shift by design)
  const s = session(); const out: any[] = []; const strip = (r: any) => JSON.parse(JSON.stringify(r ?? null, (k, v) => (["head", "seq", "act", "born", "cause", "recorded", "blocker", "shield"].includes(k) ? undefined : v)));   // recorded: an arrival isn't logged now (review 10-07 M3); blocker: a solid move refusal names what is in the way (body shove, 10-12), additive
  const c = (who: string, verb: string, args: any = {}, step = 200) => { const r = s.call(who, verb, args, step); out.push([who, verb, strip(r)]); return r; };
  cast(s); c("olive", "set", { id: "@world", component: "roles:ann", value: { role: "builder" } });
  fill(s, 100, (i) => [(i % 10) * 2.5 - 12, 0, Math.floor(i / 10) * 2.5 - 12]);
  for (let i = 0; i < 100; i += 7) c("olive", "set", { id: `c-${i}`, component: "transform", value: { pos: [(i % 10) * 2.5 - 12, 0, Math.floor(i / 10) * 2.5 - 12], q: [0, Math.sin(i / 10), 0, Math.cos(i / 10)], scale: [1, 1 + (i % 3) * 0.5, 1] } }, 2000);
  for (let k = 0; k < 6; k++) c("olive", "create", { id: `t-${k}`, model: "table", place: { at: [20 + 3 * k, 5] } }, 2000);
  c("olive", "create", { id: "shelf-1", model: "shelf", place: { at: [20, -5] } }, 2000); c("olive", "create", { id: "frame", model: "swing-frame", place: { at: [28, -5] } }, 2000);
  c("olive", "create", { id: "w-1", model: "wall", components: { transform: T0([24, 0, 12]) } }, 2000);
  for (let k = 0; k < 12; k++) c("ann", "create", { id: `cr-${k}`, model: "crate", place: { on: `t-${k % 6}`, ...(k >= 6 ? { offset: [0.3, 0.1] } : {}) } }, 2000);
  for (let k = 0; k < 6; k++) c("ann", "create", { id: `bk-${k}`, model: "book", place: { on: "shelf-1", level: k % 4 } }, 2000);
  c("ann", "create", { id: "seat", model: "crate", place: { hang: "frame", height: 0.5 } }, 2000);
  c("ann", "create", { id: "ch-1", model: "chair", place: { near: "t-2", facing: "t-2" } }, 2000); c("ann", "create", { id: "ch-2", model: "chair", place: { beside: "t-3", side: "left" } }, 2000);
  c("ann", "create", { id: "lamp", model: "floor-lamp", place: { against: "w-1" } }, 2000);
  c("ann", "place", { id: "cr-0", on: "t-1", facing: "ch-1" }, 2000); c("ann", "place", { id: "c-3", near: "c-4" }, 2000); c("ann", "place", { id: "c-5", at: [30, 9] }, 2000);
  c("ann", "create", { id: "big", model: "crate", components: { transform: T0([-12, 0, -12], [3, 1, 3]) } }, 2000);
  c("bob", "lint", {}); c("bob", "lint", { id: "c-14" }); c("bob", "lint", { id: "big" }); c("vic", "look", { limit: 300 }); c("vic", "measure", { id: "t-2" });
  c("olive", "delete", { id: "t-1" }, 2000); c("olive", "delete", { id: "t-4", dry: true }); c("olive", "delete", { id: "shelf-1" }, 2000);
  // written out whole (PROTOCOL §4: the authority now writes a grabbable's defaults into it; the base tree didn't), so both trees reply alike
  c("olive", "create", { id: "mug", model: "book", components: { grabbable: { who: BASE_RUNG, enabled: true, steal: true, range: 1.5, priority: 0, hold: "auto", twoHanded: false, throw: 1, release: "drop", returnAfter: 0 } }, place: { on: "t-5" } }, 2000);
  c("vic", "move", { to: [35, 0, 9] }); for (const p of [[33, 0, 7], [31, 0, 6], [29, 0, 5.5], [26, 0, 5], [24.6, 0, 12], [24, 0, 11]]) c("vic", "move", { to: p }, 1000);
  c("vic", "move", { to: [35, 0, 5.4], teleport: true }, 4000); c("vic", "grab", { id: "mug" }, 1000); c("vic", "put", { id: "mug", pos: [35, 0.75, 5.3] }, 1000);
  c("vic", "grab", { id: "mug" }, 1000); c("vic", "put", { id: "mug" }, 1000); c("vic", "move", { to: [21, 0, 4.4], teleport: true }, 4000); c("vic", "grab", { id: "cr-1" }, 1000);
  c("bob", "lint", {}); c("vic", "look", { limit: 300 });
  // a table scaled 12× with a slab in its middle: the nearest free spot, with and without offsets (one far off it)
  c("ann", "create", { id: "wide", model: "table", components: { transform: T0([60, 0, 60], [12, 1, 12]) } }, 2000); c("ann", "create", { id: "slab", model: "crate", components: { transform: T0([60, 0.75, 60], [4, 1, 4]) } }, 2000);
  for (const off of [undefined, [1000, 0], [0.3, -0.7], [-2, 2]]) c("ann", "place", { id: "c-50", on: "wide", ...(off ? { offset: off } : {}), dry: true });
  c("ann", "place", { id: "c-50", on: "wide", facing: "slab" }, 2000);
  return out;
}
async function realGlbs() {
  const C = await import(TREE + "server/model-catalogue.ts"); const { LIBRARY_DIR } = await import(TREE + "server/config.ts");
  const [tower, box] = I4_GLBS;
  if (!I4_GLBS.every((g) => fs.existsSync(path.join(LIBRARY_DIR, g)))) return { skipped: true, why: `the library isn't on this host (${LIBRARY_DIR})` };
  await C.warm([tower, box]);
  const te = C.ENGINE_CATALOGUE.get(tower), be = C.ENGINE_CATALOGUE.get(box);
  const s = session({ catalogue: C.ENGINE_CATALOGUE }); cast(s);
  s.call("olive", "create", { id: "tower", model: tower, components: { transform: T0([0, 0, 0]) } });
  s.call("olive", "create", { id: "container", model: box, components: { transform: T0([30, 0, 0]) } });
  const c = [(te.box[0][0] + te.box[1][0]) / 2, te.box[0][1], (te.box[0][2] + te.box[1][2]) / 2];   // the tower's middle, on the ground
  const bc = [30 + (be.box[0][0] + be.box[1][0]) / 2, 0, (be.box[0][2] + be.box[1][2]) / 2];
  const inTower = code(s.call("vic", "move", { to: [c[0], 0, c[2]] }));
  const outWall = code(s.call("vic", "move", { to: [c[0] + 3.4, 0, c[2]] }, 1000));
  const container = code(s.call("bob", "move", { to: bc }));
  return { solids: te.solids?.length ?? 0, inTower, outWall, container };
}

// reply keys the names pass renamed (PROPOSAL-conventional-names-2026-10-07): base spelling → today's
const RENAMED_KEYS: Record<string, string> = { teach: "fix", touchI: "intimate", verb: "op" };   // verb → op: a dry run's would ops, minor 1 (D3); the base wrote verb
async function sameAsBase() {
  const d = scratch("sbase"); const r0 = archiveTo(ENGINE, BASE, ["shared", "server", "package.json"], d);
  if (r0.exitCode !== 0) return { error: String(r0.stderr) }; linkInto(fs.realpathSync(path.join(ENGINE, "node_modules")), path.join(d, "node_modules"));
  const run = (tree: string) => { const r = Bun.spawnSync(["bun", path.join(ENGINE, "test/protocol/scale-check.ts"), "--tree", tree, "--scenario"], { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
    const t = r.stdout.toString(); try { return JSON.parse(t); } catch { return { bad: (t + r.stderr.toString()).slice(-400) }; } };
  const a = run(TREE), b0 = run(d); if (!Array.isArray(a) || !Array.isArray(b0)) return { a: a?.bad ?? "ok", b: b0?.bad ?? "ok" };
  // the base speaks the names before the 10-07 conventional-names pass: its replies' keys are read in today's names
  // R 10-21: the base commit's word for the base rung (visitor) is the rung this tree calls basic
  const b = JSON.parse(JSON.stringify(b0), function (k, v) {   // (a shield never reaches here: strip drops it on both sides)
    if ((k === "who" || k === "role") && v === "visitor") return "basic";
    if (!v || typeof v !== "object" || Array.isArray(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([key, x]) => [Object.hasOwn(RENAMED_KEYS, key) ? RENAMED_KEYS[key] : key, x])); });
  // R 10-07: look and inspect read a thing as its name, description, what it can do and its state (shared/a11y.js): those
  // fields are additions the base never wrote, generated from components it also had. Compared without them, on both sides
  // 2026-10-09 (review of b398d7e3): a rotation the authority writes is made unit after rounding (the base wrote 0.707 per
  // axis, which isn't): compared as the rotation it means, normalised then rounded, on both sides
  const unitQ = (v: any) => { const n = Math.hypot(...v); return v.map((x: number) => Math.round((x / n) * 1e6) / 1e6); };
  // the rotations this tree WROTE: a transform's q (in after / would), not a value a request carried and a reply echoes
  const qs: number[][] = []; JSON.stringify(a, (k, v) => { if (k === "transform" && v && Array.isArray(v.q) && v.q.length === 4) qs.push(v.q);
    if (v && v.comp === "transform" && Array.isArray(v.value?.q) && v.value.q.length === 4) qs.push(v.value.q); return v; });   // after.<id>.transform, and a dry run's would op
  if (!qs.length) return { same: false, replies: a.length, why: "no written rotation to check (the scan would be vacuous)" };
  const notUnit = qs.find((q) => Math.abs(Math.hypot(...q) - 1) > 1e-9);   // ours must BE unit, not merely compare as one
  if (notUnit) return { same: false, replies: a.length, notUnit };
  // a refusal's code and its fix's shape are the contract; the metres inside its prose measure where a body ended up
  // ('mug is 6.316 m from you' here, 6.349 at the base). Prose (reason, fix) is compared with every number blanked.
  // (no model in the scenario has sockets, so nothing here mints socket children the base wouldn't have: G3 compares
  // `after` and notes whole)
  const noA11y = (x: any) => JSON.stringify(x, (k, v) => (k === "can" || k === "state" || k === "description" || k === "asset" || (k === "order" && v === "a0") || (k === "level" && (v === "none" || v === "see" || v === "inspect" || v === "edit")) ? undefined   // parent.order: cut 10-16; look.things[].level/asset: added in #547/#161
    : k === "q" && Array.isArray(v) && v.length === 4 && v.every(Number.isFinite) ? unitQ(v)
    : (k === "reason" || k === "fix") && typeof v === "string" ? v.replace(/-?\d+(\.\d+)?/g, "#") : v));
  const diff = a.findIndex((x: any, i: number) => noA11y(x) !== noA11y(b[i]));
  if (diff >= 0) { if (process.env.G3_DUMP) { fs.writeFileSync(process.env.G3_DUMP + ".here.json", noA11y(a[diff])); fs.writeFileSync(process.env.G3_DUMP + ".base.json", noA11y(b[diff])); } return { same: false, replies: a.length, at: diff, here: noA11y(a[diff]).slice(0, 300), base: noA11y(b[diff]).slice(0, 300) }; }
  return { same: diff < 0 && a.length === b.length, replies: a.length, ...(diff >= 0 ? { at: diff, here: JSON.stringify(a[diff]).slice(0, 300), base: JSON.stringify(b[diff]).slice(0, 300) } : {}) };
}
if (argv.includes("--scenario")) {
  // G3 compares answers, not host speed: lift the clock backstop (the base has none), keep the deterministic work count
  const SP = await imp1("shared/protocol/authority/spatial.js").catch(() => null); if (SP?.WORK_BUDGET) SP.WORK_BUDGET.ms = Infinity;
  console.log(JSON.stringify(scenario())); process.exit(0); }

// ---------------- run ----------------
// a row's timings: `ms` (a number or a map of them) and any `<name>Ms`. Red only on timing = it passes with them all at zero
const isTime = (k: string) => k === "ms" || k.endsWith("Ms");
const zeroTimes = (o: any) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, !isTime(k) ? v : typeof v === "number" ? 0 :
  v && typeof v === "object" ? Object.fromEntries(Object.keys(v).map((n) => [n, 0])) : v]));
const slowest = (o: any) => Math.max(...Object.entries(o).filter(([k]) => isTime(k)).flatMap(([, v]) => typeof v === "number" ? [v] : Object.values(v ?? {}) as number[]));
const timingOnly = (c: any, o: any) => !!o && typeof o.bound === "number" && Object.keys(o).some(isTime) && !c.good(o) && (() => { try { return !!c.good(zeroTimes(o)); } catch { return false; } })();
const SUITE = suite("scale-check", { cap: 900 });
for (const c of cases) {
  if (ONLY && !ONLY.includes(c.id)) continue;
  let o: any, good = false; const slow: number[] = [];
  if (opt("tree")) console.log(`start ${c.id}`);   // the --mutants driver credits a timeout only to the cases that started
  // a row red ONLY on its wall-clock bound is measured again, up to 3 attempts in all (Bazel's flaky_test_attempts); a
  // pass on a later attempt prints FLAKY with the slow timings, and a row whose behaviour is wrong is never retried
  for (let attempt = 1; attempt <= 3; attempt++) {
    good = false;
    try { o = c.id === "I4" ? await realGlbs() : c.id === "G3" ? await sameAsBase() : await c.run(session()); good = !!c.good(o); } catch (e: any) { o = { threw: `${e?.constructor?.name}: ${e?.message}`.slice(0, 300) }; }
    if (good || !timingOnly(c, o)) break;
    slow.push(slowest(o)); }
  if (slow.length && (good || !timingOnly(c, o))) SUITE.flaky(c.id, `over wall-clock bound (${slow.map((m) => `${m} ms`).join(", ")})`, slow.length + 1);
  SUITE.ok(good, `${c.id.padEnd(4)} ${c.what}${slow.length ? ` (${good ? "FLAKY" : "over the bound every time"}: ${slow.length} over-bound attempt(s): ${slow.map((m) => `${m} ms`).join(", ")})` : ""}`, o);
  if (good && o?.ms !== undefined) console.log(`       ${JSON.stringify(o.ms)}${o.work ? ` counted work [units, reads, copies] ${JSON.stringify(o.work)}` : ""} (backstop ${o.bound} ms)`);
}
SUITE.done();

// gate: tail=4
// test/protocol/sweep-check.ts — the translators against real logs, and the pins the core relies on.
//   bun test/protocol/sweep-check.ts            # every distinct log.jsonl under test/fixtures/v1-worlds and spec/fixtures (the repo's own),
//                                               # five directories deep at most (walk's depth)
//   PROTOCOL_WORLDS=<dir>[:<dir>…] (`;` on Windows) bun test/protocol/sweep-check.ts
// Required, for every distinct world log found:
//   - translate-v1: 0 divergences (the fold agrees with the projection of the engine's own fold after EVERY
//     entry — the translator checks this itself);
//   - the written log, re-read from text by the strict reader alone: status ok, 0 malformed, and its fold equals
//     the translator's final projection;
//   - the projection loses nothing: an independent inverse (components → old field names), compared with the
//     REAL engine fold, entry by entry (every 250th past 2,000 entries, so a loss mended between two samples goes
//     unseen there), aligned by act. Only representation is
//     normalised (yaw ↔ q, scalar scale ↔ vector, light spelling) and only translate-v1's DROPPED list may differ.
//     (Without it a translator that silently dropped grass passes.)
// Plus: her dialect-3 fixtures through translate-d3 (her goldens reproduce; 0 world divergences; as many rests as
// launches; every body's final position is hers; deterministic; strict read-back clean); the hash shim (native =
// portable = the reference vectors). The sim build has no pin here (engine-check.ts holds the version).
import { schemaRefusal } from "../../shared/protocol/authority.js";
import { hexColor } from "../../tools/import-v1/translate-v1.js";
import fs from "node:fs";
import path from "node:path";
import { ENGINE, pathList } from "../gate/common.ts";
import { sha256, sha256Portable, utf8Hex } from "../../shared/protocol/hash.js";
import { partSlot } from "../../shared/protocol/names.js";   // the node-motion slot: a naming function, as encName is
import { readLog, fold as replica, opsOf, applyInPlace, emptyState } from "../../shared/protocol/fold.js";
import { translate as translateV1, DROPPED, hasEpoch, puntedLives, lifeTracker } from "../../tools/import-v1/translate-v1.js";
import { liftProjection } from "../../tools/import-v1/shapes.js";
import { translate as translateD3 } from "../../tools/import-v1/translate-d3.js";
import { DEFAULT_ENGINE } from "../../shared/protocol/sim-layer.js";
import { simFold } from "../harness/lab-models.js";   // the sim over the lab table (its logs name lab models)
import { emptyState as v1Empty, foldEntry } from "../../tools/import-v1/fold.js";
import * as eidosim from "../../tools/import-v1/eidosim-v1.js";   // HER engine (the first eidosim): what v1 logs mean
import { localOf } from "../../shared/hierarchy.js";
import { mapGrassArgs, isLegacyArgs } from "../../shared/flora-args.js";   // the grass READER's own mapping (not the repair)
import { suite } from "../gate/suite.ts";

const { check, done } = suite("sweep", { quiet: true, cap: Infinity });
const parse = (raw: string) => raw.split("\n").filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
const text = (out: any[]) => out.map((e) => JSON.stringify(e)).join("\n") + "\n";
const c = (o: any) => JSON.stringify(o, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((x) => [x, v[x]])) : v));

// ---- 1. the hash shim: Bun's native hasher and the portable one agree, with each other and the FIPS vectors ----
const VEC: [string, string][] = [
  ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
  ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
  ["abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"],
];
for (const [s, h] of VEC) check(`sha256(${JSON.stringify(s).slice(0, 12)}) native and portable = the vector`, sha256(s) === h && sha256Portable(s) === h);
for (const s of ["é ☃ 𝄞 \u0000 ", "x".repeat(1000), JSON.stringify({ a: [1, 2.5, "ü"] })])
  check(`sha256 native = portable on ${JSON.stringify(s).slice(0, 16)}`, sha256(s) === sha256Portable(s));
check("utf8Hex = Buffer hex", utf8Hex("é☃𝄞a-") === Buffer.from("é☃𝄞a-", "utf8").toString("hex"));
check("the native path is the one in use under bun", typeof (globalThis as any).Bun !== "undefined" && sha256 !== sha256Portable);

// ---- 2. (the engine's identity is its version, held to its conformance digests by engine-check.ts; no source hash) ----

// ---- 3. her dialect-3 fixtures through translate-d3 ----
const golden = JSON.parse(fs.readFileSync(ENGINE + "spec/fixtures/replay/.replaybench.json", "utf8"));
for (const d of fs.readdirSync(ENGINE + "spec/fixtures/replay")) if (fs.existsSync(ENGINE + `spec/fixtures/replay/${d}/log.jsonl`)) check(`${d}: has a sim golden (a committed fixture without one fails)`, d in golden);
for (const name of Object.keys(golden)) {
  const old = parse(fs.readFileSync(ENGINE + `spec/fixtures/replay/${name}/log.jsonl`, "utf8"));
  const st0 = v1Empty(), s0 = eidosim.emptySim();
  for (const e of old) { foldEntry(st0, e); eidosim.simEntry(s0, e, st0); }
  eidosim.advanceSim(s0, s0.tick + 100_000);
  const { tick: _t, ...norm } = eidosim.simSnapshot(s0) as Record<string, unknown>;
  check(`${name}: her sim golden reproduces`, sha256(JSON.stringify(norm)).slice(0, 16) === golden[name].simDigest);
  const instant = structuredClone(st0); for (const x of Object.values<any>(instant.entities)) delete x.born;
  check(`${name}: her instant-fold golden reproduces (without \`born\`)`, sha256(c(instant)).slice(0, 16) === golden[name].digest);
  const r = translateD3(old), r2 = translateD3(old);
  check(`${name}: 0 divergences (world ${r.stats.worldDivergences})`, !r.stats.worldDivergences, JSON.stringify(r.stats.first));
  check(`${name}: every flight of hers (a punt) rests on the record`, r.stats.launches > 0 && r.stats.launches === r.stats.rests, `${r.stats.launches}/${r.stats.rests}`);
  check(`${name}: deterministic`, sha256(text(r.out)) === sha256(text(r2.out)));
  const back = replica(readLog(text(r.out)));
  check(`${name}: strict read-back ok, 0 malformed`, back.status === "ok" && !back.diagnostics.some(([, k]: any) => k.startsWith("malformed")), JSON.stringify(back.diagnostics.filter(([, k]: any) => k.startsWith("malformed")).slice(0, 3)));
  const where = Object.entries(s0.bodies).every(([id, b]: [string, any]) => c(back.entities?.[id]?.c.transform.pos) === c(b.p));
  check(`${name}: with no engine at all, everything rests where hers rests`, where);
  // @11: nothing asks a reader to fly her engine (no launch, no digest), the world runs today's eidosim, and the live
  // host's sim layer (server/live-host.ts: no catalogue of its own) reads the whole history without a disagreement
  const sf = simFold(readLog(text(r.out)), Math.max(...r.out.map((e: any) => e.ts ?? 0)), { models: {} });
  const flown = r.out.filter((e: any) => e.kind === "physics");
  check(`${name}: no launch or digest; the world runs ${DEFAULT_ENGINE}; its sim layer reads the history clean`,
    !flown.length && back.entities?.["@world"]?.c["physics-engine"]?.engine === DEFAULT_ENGINE && !sf.checks.disagree.length && !!sf.sim,
    JSON.stringify({ flown: flown.length, engine: back.entities?.["@world"]?.c["physics-engine"], checks: sf.checks }).slice(0, 240));
}

// ---- 4. every local world log through translate-v1 ----
// The inverse, written independently of translate-v1's project(): components → the old fold's field names.
const yq = (y: number) => [0, Math.sin(y / 2), 0, Math.cos(y / 2)];
const LIGHT_KEYS = ["color", "intensity", "range", "keep", "day"];
const dec = (s: string) => (s.startsWith("x--") ? Buffer.from(s.slice(3), "hex").toString("utf8") : s); // h--: a hash, not invertible; a mismatch shows
const DROP_ENTITY = ["actor", "ts", "born", "placer"]; // DROPPED: entity.actor / entity.ts, entity.born, placer
// DROPPED (translate-v1@16; local: and account-keyed entries since @19): a value never carries an account, a sub or *Sub whose
// string starts human:, agent:, aid1: or local:, nor an entry keyed by one (human:, agent: or aid1:, the shapes a name can
// be) (written here independently of translate-v1's withoutAccounts); any other string under such a name is data and stays.
// A role or ban kept by its account isn't a value: it stays, keyed by its person (the sweep's translation runs with no
// identity mapper, so by its account, encoded, which the inverse reads back). A ban's `by` that is an account is dropped.
const noAccounts = (v: any): any => Array.isArray(v) ? v.map(noAccounts)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries<any>(v).filter(([k, x]) => !/^(human|agent|aid1):/.test(k) && !((k === "sub" || k.endsWith("Sub")) && typeof x === "string" && /^(human|agent|aid1|local):/.test(x))).map(([k, x]) => [k, noAccounts(x)]))
  : v;
const DROP_WORLD = ["entities", "mounts", "recentChat", "chatTotal"]; // DROPPED: mounts, recentChat / chatTotal
// translate-v1@2: a riding thing's pose is where the RENDERER puts it, read here through shared/hierarchy.js
// localOf (the client's own reading, not the translator's rideOf): offset, else its socket's pos; parent.q, else yaw,
// else the socket's yaw. Its own v1 pos/yaw/q while it rides are DROPPED ("a mounted thing's own pos/yaw/q"), and the
// parent keeps {to, slot?} plus anything that isn't pose. A v1 guard is a lock (DROPPED "comp.guard").
const POSE = new Set(["offset", "yaw", "q"]);
// v1's parent.slot is today's parent.socket: shared/hierarchy.js (the renderer's reading) speaks the protocol
const asSocketParent = (e: any) => (e?.parent && "slot" in e.parent ? { ...e, parent: (({ slot, ...p }) => ({ ...p, socket: slot }))(e.parent) } : e);
const v1Shim = (ents: any) => (ents ? Object.fromEntries(Object.entries<any>(ents).map(([k, e]) => [k, asSocketParent(e)])) : ents);   // per call: the v1 fold mutates its state in place
// A physics-epoch log (translate-v1@10): the old world is her instant fold COMPOSED with her sim, so the reference here
// runs her sim beside the v1 fold (independently of the translator's bookkeeping): a body stands where it last came to
// rest in her sim while her sim still holds it (resting, or flying again), and a thing whose lib has a box in her sim's
// stamped table carries that box as physics.shape. Declared: the epoch is @world physics-engine {engine, build, tickMs};
// its ts and seq are where its change entry stands in the new log, and build is the authority's engine stamp.
function oldNorm(st: any, phys: any = null) {
  const ents: any = {}; let shim: any = null;
  for (const [id, e0] of Object.entries<any>(st.entities ?? {})) {
    const e: any = {};
    for (const [k, v] of Object.entries<any>(e0)) if (!DROP_ENTITY.includes(k)) e[k] = v;
    const L = e0.parent ? localOf(asSocketParent(e0), (shim ??= v1Shim(st.entities))) : null;   // hierarchy.js reads parent.socket
    if (L?.mounted) { e.pos = L.pos; e.q = L.q ?? yq(L.yaw); delete e.yaw; }
    if (e.parent && typeof e.parent.to === "string") e.parent = Object.fromEntries(Object.entries<any>(e.parent).filter(([k]) => !POSE.has(k)));
    if (e.comp && "guard" in e.comp) { const { guard, ...cc } = e.comp; e.comp = cc; if (guard && !cc.lock) e.comp.lock = true; }
    if (e.comp?.lock === true) e.comp = { ...e.comp, lock: { rank: "builder" } };   // declared (translate-v1@12): a lock's one spelling
    // declared (translate-v1@24): main's spawn `collide` (exact | box) is the collider's shape, unless the thing names one
    if (e.collide === "exact" || e.collide === "box") { const collide = e.collide; delete e.collide;
      if (!(e.comp?.collider && typeof e.comp.collider === "object" && e.comp.collider.shape)) e.comp = { ...(e.comp ?? {}), collider: { ...(e.comp?.collider ?? {}), shape: collide === "exact" ? "mesh" : "box" } }; }
    const { yaw, q, scale, pos, ...rest } = e;
    const n: any = { ...rest, pos: pos ?? [0, 0, 0], q: Array.isArray(q) ? q : yq(yaw ?? 0), scale: typeof scale === "number" ? [scale, scale, scale] : (scale ?? [1, 1, 1]) };
    if (rest.kind === "light") { const L: any = {}; for (const f of LIGHT_KEYS) if (rest[f] !== undefined) { L[f] = rest[f]; delete n[f]; } delete n.kind; n.comp = { ...(n.comp ?? {}), light: L }; }
    // declared (translate-v1@7): v1's light keep is today's light.important
    if (n.comp?.light && typeof n.comp.light === "object" && "keep" in n.comp.light) { const { keep, ...l } = n.comp.light; n.comp.light = { ...l, important: keep }; }
    // declared: a socket's yaw is its rotation about up, written as q (a zero yaw is no rotation)
    if (n.comp?.sockets && typeof n.comp.sockets === "object") n.comp.sockets = Object.fromEntries(Object.entries<any>(n.comp.sockets).map(([k, s]) => {
      if (!s || typeof s !== "object" || !("yaw" in s)) return [k, s]; const { yaw, ...r } = s;
      return [k, Number.isFinite(yaw) && yaw !== 0 ? { ...r, q: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)] } : (Number.isFinite(yaw) ? r : s)]; }));
    if (n.comp?.light && "color" in n.comp.light) n.comp.light = { ...n.comp.light, color: hexColor(n.comp.light.color) };   // declared: "#fff" → 0xffffff
    // declared (translate-v1@5 DROPPED motion.rpm): a spin's rpm is degPerSec = rpm × 6 (degPerSec wins when both were written)
    if (n.comp) for (const [k, m] of Object.entries<any>(n.comp)) if ((k === "motion" || k.startsWith("motion:")) && m && typeof m === "object" && "rpm" in m) {
      const { rpm, ...r } = m; n.comp[k] = r.degPerSec !== undefined || typeof rpm !== "number" ? r : { ...r, degPerSec: rpm * 6 }; }
    // declared (translate-v1@12, the shape audit's physics-motion family), written independently of tools/import-v1/shapes.js:
    // a bare motion naming a part is motion:<part> (a keyed one already there wins); amplitude is amp; a letter axis its
    // vector; a pendulum with no period, damp or maxAmp read 3.5 s, 0 and 1.1 (R 10-27: the old push cap); a whole motion's pivot is the thing's pivot; a whole
    // pendulum with no pivot swung about [0, 2, 0]; collider exact is mesh
    if (n.comp) { const C = (n.comp = { ...n.comp }), isB = (v: any) => !!v && typeof v === "object" && !Array.isArray(v), AX: any = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], "-x": [-1, 0, 0], "-y": [0, -1, 0], "-z": [0, 0, -1] };
      // (review r7 F1) a node's name is data: a keyed motion carries node (its tag, when it was the name), and a bare one naming
      // a part becomes motion:<partSlot(part)> {node: part} (a motion already on that node wins)
      for (const k of Object.keys(C)) if (k.startsWith("motion:") && isB(C[k]) && !(typeof C[k].node === "string" && C[k].node)) C[k] = { ...C[k], node: k.slice(7) };
      if (isB(C.motion) && typeof C.motion.part === "string" && C.motion.part) { const { part, ...r } = C.motion; const key = `motion:${partSlot(part)}`;
        if (!Object.keys(C).some((k) => k.startsWith("motion:") && isB(C[k]) && C[k].node === part) && !isB(C[key])) C[key] = { ...r, node: part }; delete C.motion; }
      else if (isB(C.motion) && "part" in C.motion) { const { part: _p, ...r } = C.motion; C.motion = r; }
      for (const k of Object.keys(C)) if ((k === "motion" || k.startsWith("motion:")) && isB(C[k])) { const m = { ...C[k] };
        if ("amplitude" in m) { if (m.amp === undefined && typeof m.amplitude === "number") m.amp = m.amplitude; delete m.amplitude; }
        if (typeof m.axis === "string" && AX[m.axis.toLowerCase()]) m.axis = AX[m.axis.toLowerCase()];
        if (m.type === "pendulum") { if (m.period === undefined) m.period = 3.5; if (m.damp === undefined) m.damp = 0; if (m.maxAmp === undefined) m.maxAmp = 1.1; }
        if (m.type === "bob") m.type = "oscillate";   // declared (translate-v1@14 DROPPED motion.type), written independently of names.js
        if (c(m) !== c(C[k])) C[k] = m; }
      if (isB(C.motion) && "pivot" in C.motion) { const { pivot, ...r } = C.motion; C.motion = r; if (!isB(C.pivot) && Array.isArray(pivot) && pivot.length === 3 && pivot.every(Number.isFinite)) C.pivot = { pos: pivot }; }
      if (isB(C.motion) && C.motion.type === "pendulum" && !isB(C.pivot)) C.pivot = { pos: [0, 2, 0] };
      if (isB(C.collider) && C.collider.shape === "exact") C.collider = { ...C.collider, shape: "mesh" };
      // declared (translate-v1@12, the shape audit's render-media-env family): a light falls off as the rig's old decay 1.7
      // and says daytime (v1's day: false = full), no shadows; a particle Essential keeps its name (R 10-17)
      // …and (@24, R 10-28) decay 2 with main's brightness kept at half its reach: intensity × (range/2)^(2 − 1.7)
      if (isB(C.light)) { const { day, shadows: _sh, ...L } = C.light; const r = Number.isFinite(L.range) && L.range > 0 ? L.range : 10;
        C.light = { ...L, ...(L.decay === undefined && L.kind !== "directional" ? { decay: 2, intensity: +((Number.isFinite(L.intensity) ? L.intensity : 16) * Math.pow(r / 2, 0.3)).toPrecision(4) } : { decay: L.decay ?? 1.7 }), daytime: L.daytime ?? (day === false ? "full" : "dim") }; }
    }
    if (phys?.restAt[id]) n.pos = phys.restAt[id].slice();
    if (phys?.sim.boxes && typeof e0.lib === "string" && phys.sim.boxes[e0.lib]) n.comp = { ...(n.comp ?? {}), physics: { kind: phys.dynamic?.(id) ? "dynamic" : "static", shape: phys.sim.boxes[e0.lib] } };   // @11: what the log punts (this incarnation) is dynamic, from its start (R 10-08)
    // a component whose name (an x-- escape read back, else as written) has an account's and whose whole value is one: dropped (@19)
    if (n.comp && typeof n.comp === "object") n.comp = Object.fromEntries(Object.entries<any>(n.comp).filter(([k, x]) => {
      const plain = k.slice(k.lastIndexOf("/") + 1), name = /^x--(?:[0-9a-f]{2})+$/.test(plain) ? dec(plain) : plain;
      return !((name === "sub" || name.endsWith("Sub")) && typeof x === "string" && /^(human|agent|aid1|local):/.test(x)); }));
    const m = noAccounts(n); if (m.comp && !Object.keys(m.comp).length) delete m.comp;   // a bag left empty by an account dropped from it, too
    ents[id] = m;
  }
  const world: any = {};
  for (const [k, v] of Object.entries<any>(st)) { if (DROP_WORLD.includes(k) || v == null) continue;
    if (Array.isArray(v) && !v.length) continue; if (typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length) continue; world[k] = v; }
  // DROPPED "roles.sub / bans.sub" (translate-v1@12): an account subject never reaches a value
  for (const k of ["roles", "bans"]) if (world[k] && typeof world[k] === "object") world[k] = Object.fromEntries(Object.entries<any>(world[k]).map(([n, v]) => [n, v && typeof v === "object" && !Array.isArray(v) && "sub" in v ? (({ sub, ...r }) => r)(v) : v]));
  // DROPPED "behaviors.authorSub, and any other account in a value" (translate-v1@16; still so at @17): nor does any account-shaped sub or *Sub
  // …but a role or ban kept by its account is kept, under its account here (no mapper): only its value is read, and a ban's
  // `by` that is an account is dropped, as the translator drops it without a mapper
  for (const k of Object.keys(world)) world[k] = (k === "roles" || k === "bans") && world[k] && typeof world[k] === "object" && !Array.isArray(world[k])
    ? Object.fromEntries(Object.entries<any>(world[k]).map(([n, v]) => [n, noAccounts(k === "bans" && v && typeof v === "object" && /^(human|agent|aid1):/.test(v.by) ? (({ by: _b, ...r }) => r)(v) : v)]))
    : noAccounts(world[k]);
  // declared (translate-v1@24, R 10-28): main's effective rights written out, read here from main's rule (rightsfold.js rightsIn):
  // an unwritten '*' is builder; with no owner (@30), '*' and every grant are unread: everyone is builder, and builder generates (the claim is its owner)
  { const R = world.roles ?? {}, owned = Object.entries<any>(R).some(([k, r]) => k !== "*" && r?.role === "owner");
    if (!R["*"] || !owned) world.roles = { ...R, "*": { role: "builder" } };
    if (!owned) { for (const [k, r] of Object.entries<any>(world.roles)) if (k !== "*" && r && typeof r === "object" && (r.role === undefined || r.role === "visitor")) world.roles[k] = { ...r, role: "builder" };
      world["??role-defs"] = { builder: { can: { generate: true } } }; } }
  // declared (translate-v1@31): main kept walkers within 78 m and fliers under 60 m where it had no bounds; with
  // neither bounds nor terrain the world's box says so, 2 m under the stage floor, grown 2 m past every thing, volume and vehicle band
  if (st.terrain == null && !Object.values<any>(st.entities ?? {}).some((e) => e?.comp?.environment)) {
    const lo = [-78, -2, -78], hi = [78, 60, 78], take = (p: any) => { if (Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i] - 2); hi[i] = Math.max(hi[i], p[i] + 2); } };
    for (const e of Object.values<any>(st.entities ?? {})) { const p = Array.isArray(e?.pos) ? e.pos : [0, 0, 0], w = e?.comp?.water, v = e?.comp?.vehicle; take(e?.pos);
      if (Array.isArray(w?.center) && Array.isArray(w?.size)) for (const k of [-0.5, 0.5]) take(p.map((x: number, i: number) => x + w.center[i] + k * Math.abs(w.size[i])));
      for (const y of [v?.minY, v?.maxY]) if (Number.isFinite(y)) take([p[0], y, p[2]]); }
    world["??bounds"] = { min: lo, max: hi }; }
  // dropped on purpose by translate-v1 (round-2 R8): the sky's echo of who set it and when (the log says so itself)
  if (world.sky && typeof world.sky === "object") { const { seq, by, ...sky } = world.sky;
    if (sky.forecast && typeof sky.forecast === "object") { const { seq: _s, by: _b, ...fc } = sky.forecast; sky.forecast = fc; }
    world.sky = sky; }
  // declared (translate-v1@12, the shape audit's render-media-env family), written independently of tools/import-v1/shapes.js:
  // the sky's clock is a tz (clock 'real' + its parked clock as hours/rate/ts; no clock, no tz), azimuth radians, transition
  // and the forecast's dwell/transition, sun/fill/world gone, the registry's defaults written; the terrain's layer colours
  // ints, the sim's defaults (terrain-math.js) written, its water the water component; grass through the reader's mapping,
  // a preset kept by its name (R 10-17)
  const isO = (v: any) => !!v && typeof v === "object" && !Array.isArray(v);
  if (isO(world.sky)) { const k: any = { ...world.sky };
    if (k.clock === "real") { k.tz = typeof k.tz === "string" && k.tz ? k.tz : "America/Los_Angeles"; const d = k.dormantRated; if (isO(d)) { for (const f of ["hours", "rate", "ts"]) if (Number.isFinite(d[f])) k[f] = d[f]; } }
    else if ("clock" in k) delete k.tz;   // another clock: rated (a tz with no clock is today's spelling: kept)
    delete k.clock; delete k.dormantRated;
    if (typeof k.azimuth === "number") k.azimuth = k.azimuth / 180 * Math.PI;
    if ("weatherSeconds" in k) { if (k.transition === undefined && k.weatherSeconds != null) k.transition = k.weatherSeconds; delete k.weatherSeconds; }
    if (isO(k.forecast)) { const f: any = { ...k.forecast }; if ("dwellSec" in f) { f.dwell ??= f.dwellSec; delete f.dwellSec; } if ("transitionSec" in f) { f.transition ??= f.transitionSec; delete f.transitionSec; } k.forecast = f; }
    for (const f of ["sun", "fill", "world"]) delete k[f];
    world.sky = { hours: 12, rate: 0, clouds: "cumulus", azimuth: Math.PI, fog: 1, exposure: 1, ambient: 1, ...k }; }
  if (isO(world.terrain)) { const t: any = { ...world.terrain }; const hx = (x: any) => (typeof x === "string" && /^#[0-9a-f]{6}$/i.test(x) ? parseInt(x.slice(1), 16) : x);
    if (Array.isArray(t.layers)) t.layers = t.layers.map((l: any) => (isO(l) ? { ...l, color: hx(l.color) } : l));
    if (t.kind === undefined || t.kind === "noise") world.terrain = { kind: "noise", seed: 1, size: 80, amplitude: 3, octaves: 4, frequency: 2.5, flatRadius: 0, flatHeight: 0, ...t }; else world.terrain = t;
    if ("water" in world.terrain) { const { water, ...rest } = world.terrain; world.terrain = rest; if (isO(water)) world.water = Object.fromEntries(Object.entries<any>(water).map(([k, v]) => [k, k === "color" ? hx(v) : v])); } }
  if (isO(world.grass)) { let g: any = world.grass;
    if (isLegacyArgs(g)) { const m = mapGrassArgs(g); g = { ...Object.fromEntries(Object.entries<any>(g).filter(([k]) => !["bladeHeight", "spacing", "perCell", "colorTip", "windSpeed", "lean", "fade", "fadeStart", "fadeEnd", "fadeColor", "backlight", "color"].includes(k) && !(k in m))), ...m }; }
    world.grass = g; }
  // @11 (declared): her own law becomes today's eidosim; an engine she didn't carry keeps its name (nothing flies); an epoch
  // her sim refused never started, so it stays a record
  if (phys?.sim.epoch && world.epoch) world.epoch = { sim: phys.sim.epoch.foreign ? world.epoch.sim : DEFAULT_ENGINE, tickMs: world.epoch.tickMs };
  return { ents, world };
}
// today's body socket is v1's seat (translate-v1's sockets mapping)
function v1Sockets(S: any, left: any) {
  if (!S || typeof S !== "object") return S; const out: any = {};
  for (const [slot, s] of Object.entries<any>(S)) { if (!s || typeof s !== "object") { out[slot] = s; continue; }
    const { body, ...r } = s; out[slot] = { ...r, ...(body?.pose !== undefined ? { pose: body.pose } : {}), ...(left?.[slot] ?? {}) }; }
  return out;
}
// today's angular impulse is v1's {impulse: x} (translate-v1's reactions mapping)
function v1Reactions(rx: any) {
  if (!rx || typeof rx !== "object") return rx; const out: any = {};
  for (const [k, h] of Object.entries<any>(rx)) out[k] = h?.kind === "impulse" && typeof h.angular === "number" ? (({ kind, angular, ...r }) => ({ ...r, impulse: angular }))(h) : h?.component === "openable" ? { ...h, component: "door" } : h;
  return out;
}
// v1's fly and gen grants are the fly and generate permissions now (translate-v1 toCan, @4/@7): read back as v1 wrote them
function fromCan(v: any) { if (!v || typeof v !== "object" || !v.can || typeof v.can !== "object") return v;
  const { can, ...rest } = v; const { fly, generate, ...left } = can; const out: any = { ...rest };
  if (fly === true) out.fly = true; if (generate === true) out.gen = true; if (Object.keys(left).length) out.can = left; return out; }
const IMP = "imported:", BANS = "imported-bans:", BEHAVIOR = "imported-behavior:";   // what translate-v1 carries (@7)
const NSP = "imported/";   // @8: a v1 world's own (unregistered) component comes across as imported/<name> (PROTOCOL §4)
// v1's word for the base rung was visitor (translate-v1@52 writes basic): the inverse speaks v1
const v1Role = (r: any) => (r && r.role === "basic" ? { ...r, role: "visitor" } : r);
function unproject(ents0: any) {
  const ents: any = {}, world: any = {};
  for (const [id, comps] of Object.entries<any>(ents0)) {
    if (id === "@world") {
      for (const [k, v] of Object.entries<any>(comps)) {
        if (["sky", "terrain", "grass", "water"].includes(k)) world[k] = v;
        else if (k === "physics-engine") world.epoch = { sim: v.engine, tickMs: v.tickMs };   // translate-v1@10: a dialect-3 epoch
        else if (k.startsWith("assets:")) (world.assets ??= []).push(Object.keys(v).length ? v : dec(k.slice("assets:".length)));
        else if (k === "default-role") (world.roles ??= {})["*"] = v1Role(fromCan(v.guests === v.role ? (({ guests: _g, ...r }) => r)(v) : v)); // DROPPED: roles['*']; @24: guests mirror it
        else if (k.startsWith("roles:")) (world.roles ??= {})[dec(k.slice(6))] = v1Role(fromCan(v));
        else if (k.startsWith("imported-roles:")) (world.roles ??= {})[dec(k.slice("imported-roles:".length))] = v;   // @17: a grant with no rung in this protocol, carried as it was
        else if (k.startsWith(BANS)) (world.bans ??= {})[dec(k.slice(BANS.length))] = v;
        else if (k.startsWith(BEHAVIOR)) (world.behaviors ??= {})[dec(k.slice(BEHAVIOR.length))] = v;
        else if (k.startsWith(IMP) && ["sky", "terrain", "grass", "epoch"].includes(dec(k.slice(IMP.length)))) {}   // folded back below
        else if (k.startsWith(IMP)) world[dec(k.slice(IMP.length))] = v;
        else world[`??${k}`] = v;
      }
      // a closed component's v1 leftovers ride beside it as imported:<component> {key: value}: they fold back in
      for (const c of ["sky", "terrain", "grass", "epoch"]) if (comps[`${IMP}${c}`] && world[c] && typeof world[c] === "object") world[c] = { ...world[c], ...comps[`${IMP}${c}`] };
      // translate-v1@12: an epoch her sim refused is carried whole as imported:epoch (was the imported-epoch component)
      if (comps[`${IMP}epoch`] !== undefined && world.epoch === undefined) world.epoch = comps[`${IMP}epoch`];
      continue;
    }
    const e: any = {};
    for (const [k, v] of Object.entries<any>(comps)) {
      if (k === "transform") { e.pos = v.pos; e.q = v.q; e.scale = v.scale; }
      else if (k === "model") e.lib = v;
      else if (k === "object-root") {}   // translate-v1@53 writes one on every old thing (each was its own object): v1 has no such field
      else if (k === "parent") e.parent = typeof v?.to === "string" ? (({ order, socket, ...p }) => ({ ...p, to: dec(v.to), ...(socket !== undefined ? { slot: socket } : {}) }))(v) : v; // order: today's sibling order, no v1 field; today's socket is v1's slot
      else if (k.startsWith(IMP) && comps[dec(k.slice(IMP.length))] !== undefined && dec(k.slice(IMP.length)) !== "parent") {}   // folded back below
      else if (k.startsWith(IMP)) e[dec(k.slice(IMP.length))] = v;
      else (e.comp ??= {})[k === "openable" ? "door" : dec(k.startsWith(NSP) ? k.slice(NSP.length) : k)] = k === "reactions" ? v1Reactions(v) : k === "sockets" ? v1Sockets(v, comps[`${IMP}sockets`]) : v;   // declared (DROPPED comp.door): today's openable is v1's door
    }
    for (const [k, v] of Object.entries<any>(comps)) { const c = k.startsWith(IMP) ? dec(k.slice(IMP.length)) : null;
      if (c && comps[c] !== undefined && c !== "parent" && c !== "sockets") e.comp[c] = { ...e.comp[c], ...v }; }
    // translate-v1@9: a v1 particles bag became {effect, seed?, at?, params?}: read back in v1's spelling (preset, origin, and
    // each param at the top, as v1 held them)
    const pt = e.comp?.particles; if (pt && typeof pt === "object" && !Array.isArray(pt) && "effect" in pt) {
      const { effect, at, params, ...r } = pt; e.comp.particles = { ...r, preset: effect, ...(at !== undefined ? { origin: at } : {}), ...(params ?? {}) }; }
    // translate-v1@5: a v1 story's practice became a paragraph of its text and its markedEntity its marks (both also in
    // imported:story, folded back above): undone here, so the comparison is with what v1 held
    const sty = e.comp?.story; if (sty && typeof sty === "object" && !Array.isArray(sty)) {
      if (typeof sty.practice === "string" && typeof sty.text === "string") { const p = sty.practice.trim(); if (sty.text === p) delete sty.text; else if (sty.text.endsWith(`\n\n${p}`)) sty.text = sty.text.slice(0, -(p.length + 2)); }
      if (typeof sty.markedEntity === "string" && Array.isArray(sty.marks)) delete sty.marks; }
    ents[dec(id)] = e;
  }
  return { ents, world };
}
function lossAt(oldSt: any, st: any, phys: any = null) {
  const a = oldNorm(oldSt, phys), b = unproject(Object.fromEntries(Object.keys(st.entities).map((id) => [id, st.entities[id].c])));
  if (c(a) === c(b)) return null;
  for (const id of new Set([...Object.keys(a.ents), ...Object.keys(b.ents)])) if (c(a.ents[id]) !== c(b.ents[id])) return { id, old: a.ents[id], now: b.ents[id] };
  for (const k of new Set([...Object.keys(a.world), ...Object.keys(b.world)])) if (c(a.world[k]) !== c(b.world[k])) return { world: k, old: a.world[k], now: b.world[k] };
  return { other: true };
}

// the gate's sweep is hermetic: the repo's own old-format logs (test/fixtures/v1-worlds, spec/fixtures), plus any PROTOCOL_WORLDS a host adds (this
// box's real worlds, say). It never walks outside the checkout unasked: the parent directory is a different place on
// every host. Not sweeping local worlds is reported as an OPTIONAL line the gate counts.
const roots = [path.join(ENGINE, "test/fixtures/v1-worlds"), path.join(ENGINE, "spec/fixtures"), ...pathList(process.env.PROTOCOL_WORLDS)];
const logs: string[] = [];
const walk = (d: string, depth = 0) => { if (depth > 5) return; let ents: string[] = []; try { ents = fs.readdirSync(d); } catch { return; }
  for (const n of ents) { if (n === "node_modules" || n === ".git") continue; const p = path.join(d, n);
    if (n === "log.jsonl") logs.push(p); else { try { if (fs.statSync(p).isDirectory()) walk(p, depth + 1); } catch {} } } };
for (const r of roots) walk(r);
const seen = new Set<string>(); let total = 0, entries = 0, divergences = 0, malformed = 0, lossy = 0, renamed = 0, clamped = 0, guards = 0, guardWorlds = 0, mounted = 0, mountVerbs = 0; const t0 = performance.now();
for (const p of logs.sort()) {
  const raw = fs.readFileSync(p, "utf8"); const h = sha256(raw); if (seen.has(h) || !raw.trim()) continue; seen.add(h);
  const L = parse(raw); const name = p.replace(path.resolve(ENGINE, "..") + "/", "");
  let r: any; try { r = translateV1(L); } catch (e: any) { check(`${name}: translates without throwing`, false, e.message); continue; }
  total++; entries += L.length; divergences += r.stats.divergences; renamed += r.stats.renamed ?? 0; clamped += r.stats.tsClamped ?? 0;
  guards += r.stats.guards; if (r.stats.guards) guardWorlds++; mounted += Object.values<any>(r.final.translated).filter((c) => c.parent).length; mountVerbs += r.stats.verbs.mount ?? 0;
  check(`${name} (${L.length}): 0 divergences`, !r.stats.divergences, JSON.stringify(r.stats.firstDivergence));
  const back = replica(readLog(text(r.out)));
  const m = back.diagnostics.filter(([, k]: any) => k.startsWith("malformed")); malformed += m.length;
  check(`${name}: strict read-back ok, 0 malformed`, back.status === "ok" && !m.length, JSON.stringify(m.slice(0, 3)));
  // …with v1's socket maps lifted as the translation's tail lifts them (translate-v1@46), from the ids made before them
  { const lift = r.out.findIndex((e: any) => e.kind === "request" && e.verb === "lift-sockets" && e.actor === "system"); const ever = new Set<string>();
    for (const e of lift < 0 ? r.out : r.out.slice(0, lift)) if (e.kind === "change") for (const o of opsOf(e)) if (o.op === "create") ever.add(o.id);
    check(`${name}: the read-back fold equals the translator's final projection, lifted`, back.status === "ok" && c(Object.fromEntries(Object.keys(back.entities).map((id) => [id, back.entities[id].c]))) === c(liftProjection(r.final.v1, ever).lifted)); }
  // the inverse, aligned by act: the k-th act/say in the log is the k-th non-genesis old entry
  const body = L.filter((e: any) => e.verb !== "genesis"); const every = body.length > 2000 ? 250 : 1;
  const v1 = v1Empty(); const now = emptyState(); let k = -1, loss: any = null;
  // which things the log ever punts, per incarnation (the spawn it follows): known from the whole log, as the importer reads it
  // (the ruling's rule, from the translator's one statement of it: this reference checks the projection, not the rule)
  const flown = puntedLives(L), alive = lifeTracker();
  const phys: any = hasEpoch(L) ? { sim: eidosim.emptySim(), restAt: {}, dynamic: (id: string) => flown.has(`${id}#${alive.of(id)}`) } : null;
  const settle = (tick: number) => { if (!phys?.sim.epoch) return; eidosim.advanceSim(phys.sim, tick);   // schedule-independent: one jump is exact
    for (const [id, b] of Object.entries<any>(phys.sim.bodies)) if (b.resting) phys.restAt[id] = b.p.slice();
    for (const id of Object.keys(phys.restAt)) if (!phys.sim.bodies[id]) delete phys.restAt[id]; };
  const compareAt = (i: number) => { if (loss || i < 0) return; if (i % every && i !== body.length - 1) return; const x = lossAt(v1, now, phys); if (x) loss = { oldSeq: body[i].seq, ...x }; };
  for (let s = 1; s < r.out.length && !loss; s++) { const e = r.out[s];
    if (e.kind === "request" && e.verb === "lift-sockets" && e.actor === "system") break;   // @46: the socket lifts at the tail answer no old entry, and the inverse reads v1's maps
    if ((e.kind === "request" && e.verb !== "translated") || e.kind === "say") { // `translated` (genesis's companion, translate-v1@3) has no old entry
      if (phys && Number.isInteger(body[k + 1]?.ts)) settle(eidosim.tickOf(phys.sim, body[k + 1].ts));   // her rests up to the next act are logged before it
      compareAt(k); k++; alive.step(body[k]); foldEntry(v1, body[k]);
      if (phys) { eidosim.simEntry(phys.sim, body[k], v1); settle(phys.sim.tick); } }
    else if (e.kind === "change") applyInPlace(now, opsOf(e), s); }
  if (phys?.sim.epoch && !phys.sim.epoch.foreign) settle(phys.sim.tick + 100_000);   // the translator settles at the end, as her replaybench does
  compareAt(k);
  // the inverse folds the source only as far as the translation's acts led it: a translation that stops early would be
  // compared with a source folded to the same point and pass, so the whole source must have been consumed
  if (!loss && k !== body.length - 1) loss = { truncated: { consumed: k + 1, of: body.length } };
  if (loss) lossy++;
  // the authority takes the translated world as it is: every component of every thing passes the catalogue (a v1 key a
  // closed component doesn't define rides beside it as imported:<component>, so nothing is refused at the first edit). The
  // world as written, after the tail lift: the pre-lift projection still holds v1's sockets maps, a word only the translator knows
  { const bad: string[] = []; const written = replica(readLog(r.out.map((e: any) => JSON.stringify(e)).join("\n") + "\n")).entities ?? {};
    for (const [id, { c: comps }] of Object.entries<any>(written)) for (const [k, v] of Object.entries<any>(comps)) {
      const why = schemaRefusal(k, v); if (why) bad.push(`${id}.${k}: ${why}`); }
    check(`${name}: the authority's catalogue takes every translated component as it is`, !bad.length, bad.slice(0, 4)); }
  check(`${name}: the projection loses nothing (independent inverse vs the engine fold${every > 1 ? `, every ${every}` : ", every entry"})`, !loss, JSON.stringify(loss).slice(0, 400));
}
console.log(`[sweep] ${total} distinct world logs, ${entries} entries, divergences ${divergences}, malformed-on-read-back ${malformed}, lossy ${lossy}, renamed actors ${renamed}, ts clamped ${clamped}, ${Math.round(performance.now() - t0)} ms`);
console.log(`[sweep] translate-v1@2: ${mountVerbs} v1 mounts translated; ${mounted} things ride a parent at the end (door-shaped: transform local, parent {to, socket?}); ${guards} guards became locks in ${guardWorlds} world(s)`);
console.log(`[sweep] DROPPED (by design): ${Object.keys(DROPPED).join("; ")}`);
if (!process.env.PROTOCOL_WORLDS) console.log("OPTIONAL sweep-local-worlds: swept the repo fixtures only (set PROTOCOL_WORLDS=<dir>[:<dir>…] (`;` on Windows) to add a host's own world logs)");
done("", !total);

// @ts-nocheck
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { pathList, linkInto } from "../../test/gate/common.ts";

const ENGINE = path.resolve(import.meta.dir, "../..");
const SCRATCH = fs.mkdtempSync(path.join(process.env.ORACLE_SCRATCH ?? process.env.PROTOCOL_SCRATCH ?? os.tmpdir(), "oracle-"));
if (!process.env.ORACLE_KEEP) process.on("exit", () => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const realOpt = path.resolve(process.env.OPT_DIR ?? path.join(ENGINE, "assets", "opt"));
const opt = path.join(SCRATCH, "opt"); fs.mkdirSync(opt, { recursive: true });
const realStore = path.join(realOpt, "store");
const STORE = fs.existsSync(realStore) ? realStore : null;
if (STORE) linkInto(STORE, path.join(opt, "store"));   // a directory: linkInto makes a junction, which needs no privilege on Windows
process.env.OPT_DIR = opt;
process.env.WORLDS_DIR = path.join(SCRATCH, "worlds");

const { project, DROPPED, namespaceOf, hasEpoch, canon, isAccountName } = await import("./translate-v1.js");
const { encRaw: enc } = await import("../../shared/protocol/names.js");
const { readLog, fold } = await import("../../shared/protocol/fold.js");
const { translateV1World, warmHulls, hullBox, presetTranslatorProvenance } = await import("./world.ts");
if (process.env.ORACLE_PROVENANCE) presetTranslatorProvenance(JSON.parse(process.env.ORACLE_PROVENANCE));
const { lampsOf } = await import("./lamps.ts");
const { contentAddressOf } = await import("../../server/eidoindex.ts");
const { openLive } = await import("../../server/livehost.ts");
const { ENGINE_CATALOGUE } = await import("../../server/modelcatalogue.ts");
const { opsOf: _opsOf } = await import("../../shared/protocol/fold.js");
const opsQuiet = (e: any) => { try { return _opsOf(e); } catch { return []; } };
const { isSocketC } = await import("../../shared/protocol/authority/sockets.js");
const { liftProjection } = await import("./shapes.js");
const { socketQ } = await import("../../shared/components.js");
const FA = await import("../../shared/flora_args.js");
const { directoryFileIn } = await import("../../server/keyfiles.ts");
const { HN_ISS } = await import("../../server/auth.ts");

const TOL = 1e-9;
const SHOW = Number(process.env.ORACLE_SHOW ?? 8);
const jclone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const fmt = (v) => { const s = JSON.stringify(v); return s === undefined ? "(absent)" : s.length > 160 ? s.slice(0, 157) + "…" : s; };

function lastSeqOf(file) {
  const fd = fs.openSync(file, "r"); const size = fs.fstatSync(fd).size; let tail = ""; let at = size; const CH = 1 << 16;
  try { while (at > 0) { const n = Math.min(CH, at); at -= n; const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, at); tail = b.toString("utf8") + tail;
      const lines = tail.split("\n").filter((l) => l.trim());
      for (let i = lines.length - 1; i >= (at > 0 ? 1 : 0); i--) { try { const e = JSON.parse(lines[i]); return { seq: e?.seq, size }; } catch { } } } }
  finally { fs.closeSync(fd); }
  return { seq: undefined, size };
}
/** {ok: true, snap} when the snapshot is the old engine's fold of the WHOLE log, else {ok: false, kind, why}. */
export function completeSnapshot(dir) {
  const log = path.join(dir, "log.jsonl"), sf = path.join(dir, "snapshot.json");
  if (!fs.existsSync(log)) return { ok: false, kind: fs.existsSync(sf) ? "incomplete" : "absent", why: "no log.jsonl" };
  if (!fs.existsSync(sf)) return { ok: false, kind: "absent", why: "no snapshot.json" };
  let snap; try { snap = JSON.parse(fs.readFileSync(sf, "utf8")); } catch (x) { return { ok: false, kind: "incomplete", why: `snapshot.json doesn't parse (${x.message})` }; }
  if (snap?.v !== 1 || !snap.state || typeof snap.state !== "object") return { ok: false, kind: "incomplete", why: `snapshot.json isn't a v:1 snapshot with a state (v ${fmt(snap?.v)})` };
  const { seq, size } = lastSeqOf(log);
  if (snap.seq !== seq) return { ok: false, kind: "incomplete", why: `snapshot.seq ${snap.seq} ≠ the log's last seq ${seq}: a fold of part of the log` };
  if (snap.bytes !== size) return { ok: false, kind: "incomplete", why: `snapshot.bytes ${snap.bytes} ≠ log.jsonl's ${size} bytes` };
  return { ok: true, snap };
}
function fixtureWorlds() {
  const src = path.join(ENGINE, "test/fixtures/v1-worlds"), out = [];
  for (const n of fs.readdirSync(src).sort()) {
    const d = path.join(src, n); if (!fs.existsSync(path.join(d, "log.jsonl")) || !fs.existsSync(path.join(d, "folded.json"))) continue;
    const w = path.join(SCRATCH, "fixture-worlds", n); fs.mkdirSync(w, { recursive: true });
    const text = fs.readFileSync(path.join(d, "log.jsonl"), "utf8"); fs.writeFileSync(path.join(w, "log.jsonl"), text);
    const last = JSON.parse(text.trim().split("\n").at(-1));
    fs.writeFileSync(path.join(w, "snapshot.json"), JSON.stringify({ v: 1, seq: last.seq, bytes: Buffer.byteLength(text), ts: last.ts, state: JSON.parse(fs.readFileSync(path.join(d, "folded.json"), "utf8")) }));
    out.push(w);
  }
  if (!out.length) throw new Error(`no conformance fixtures under ${src}`);
  return out;
}
function findWorlds(roots) {
  const dirs = [];
  const walk = (d, depth) => { if (depth > 5) return; let ents = []; try { ents = fs.readdirSync(d); } catch { return; }
    if (ents.includes("log.jsonl") || ents.includes("log.original.jsonl")) { dirs.push(d); return; }
    for (const n of ents) { if (n === "node_modules" || n === ".git" || n.startsWith("oracle-")) continue; const p = path.join(d, n);
      try { if (fs.statSync(p).isDirectory()) walk(p, depth + 1); } catch { } } };
  for (const r of roots) walk(path.resolve(r), 0);
  return dirs;
}

function deepDiff(a, b, at = "", out = []) {
  if (typeof a === "number" && typeof b === "number") { if (!(a === b || Math.abs(a - b) <= TOL)) out.push({ path: at, old: a, new: b }); return out; }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) { out.push({ path: at, old: a, new: b }); return out; }
    a.forEach((x, i) => deepDiff(x, b[i], `${at}[${i}]`, out)); return out; }
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in b)) out.push({ path: `${at}.${k}`, old: a[k], new: undefined });
      else if (!(k in a)) out.push({ path: `${at}.${k}`, old: undefined, new: b[k] });
      else deepDiff(a[k], b[k], `${at}.${k}`, out); }
    return out; }
  if (canon(a) !== canon(b)) out.push({ path: at, old: a, new: b });
  return out;
}
function compareWorlds(oldP, newP) {
  const oldIds = Object.keys(oldP), newIds = new Set(Object.keys(newP));
  const missing = oldIds.filter((k) => !newIds.has(k)), extra = [...newIds].filter((k) => !(k in oldP));
  const diffs = [];
  for (const id of oldIds) if (newIds.has(id)) for (const d of deepDiff(oldP[id], newP[id])) diffs.push({ id, field: d.path.slice(1), old: d.old, new: d.new });
  const ents = (ids) => [...ids].filter((k) => k !== "@world").length;
  return { old: ents(oldIds), new: ents(newIds), matched: ents(oldIds.filter((k) => newIds.has(k))), missing, extra, diffs };
}

const v4comps = (st) => Object.fromEntries(Object.entries(st.entities).map(([id, e]) => [id, jclone(e.c)]));

/** The translated world's people: uses the translator's own name/sub maps when given, falling back to its directory (.directory.json). */
export function whoFrom(worldsDir, { idOfName, idOfSub } = {}) {
  const f = directoryFileIn(worldsDir);
  const ids = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")).ids ?? {} : {};
  const bySub = new Map(), byName = new Map();
  for (const [id, e] of Object.entries(ids)) { for (const s of e.subs ?? []) bySub.set(s, id); const a = byName.get(e.name) ?? []; a.push(id); byName.set(e.name, a); }
  if (idOfSub) for (const [s, id] of idOfSub) bySub.set(s, id);
  const unresolved = [];
  const who = (name, { sub, lowered = false } = {}) => {
    const acct = sub ?? (isAccountName(name) ? name : undefined);
    if (acct !== undefined) {
      if (bySub.has(acct)) return bySub.get(acct);
      if (bySub.has(`aid1:${HN_ISS}:${acct}`)) return bySub.get(`aid1:${HN_ISS}:${acct}`);
      if (lowered && sub === undefined) {
        const low = acct.toLowerCase(), lowAid = `aid1:${HN_ISS}:${acct}`.toLowerCase();
        const c = new Set([...bySub].filter(([s]) => s.toLowerCase() === low || s.toLowerCase() === lowAid).map(([, id]) => id));
        if (c.size === 1) return [...c][0]; }
      unresolved.push({ name, sub, candidates: 0 }); return `?unresolved:${name}`; }
    if (idOfName) {
      const hit = idOfName.get(name);
      if (hit !== undefined) return hit;
      if (lowered) {
        const c = new Set([...idOfName].filter(([n]) => n.toLowerCase() === name).map(([, id]) => id));
        if (c.size === 1) return [...c][0]; } }
    const a = byName.get(name) ?? (lowered ? [...byName].filter(([n]) => n.toLowerCase() === name).flatMap(([, ids]) => ids) : []);
    if (a.length === 1) return a[0];
    unresolved.push({ name, sub, candidates: a.length }); return `?unresolved:${name}`; };
  return { who, unresolved, people: Object.keys(ids).length };
}


function coreCheck(snapState, newA, content) {
  const diffs = []; const push = (id, field, o, n) => diffs.push({ id, field, old: o, new: n });
  const yq = (y) => [0, Math.sin(y / 2), 0, Math.cos(y / 2)];
  for (const [id0, e] of Object.entries(snapState.entities ?? {})) {
    const id = enc(id0), c = newA[id];
    if (!c) { push(id, "(the entity)", "present", undefined); continue; }
    if (e.lib !== undefined) { if (c.model !== e.lib) push(id, "model", e.lib, c.model);
      const h = typeof e.lib === "string" ? content(e.lib) ?? undefined : undefined; if (c["model-hash"] !== h) push(id, "model-hash", h, c["model-hash"]); }
    else if (c.model !== undefined) push(id, "model", undefined, c.model);
    if (!e.parent) {
      const want = { pos: e.pos ?? [0, 0, 0], q: Array.isArray(e.q) ? e.q : yq(e.yaw ?? 0), scale: typeof e.scale === "number" ? [e.scale, e.scale, e.scale] : (e.scale ?? [1, 1, 1]) };
      for (const d of deepDiff(want, { pos: c.transform?.pos, q: c.transform?.q, scale: c.transform?.scale })) push(id, `transform${d.path}`, d.old, d.new);
    } else if (typeof e.parent.to === "string") {
      if (c.parent?.to !== enc(e.parent.to)) push(id, "parent.to", enc(e.parent.to), c.parent?.to);
      if ((e.parent.slot ?? undefined) !== (c.parent?.socket ?? undefined)) push(id, "parent.socket (v1 slot)", e.parent.slot, c.parent?.socket);
    }
  }
  const W = newA["@world"] ?? {};
  for (const k of ["terrain", "grass", "water"]) { const n = W[k] == null && W[`imported:${k}`] == null ? null : { ...(W[k] ?? {}), ...(W[`imported:${k}`] ?? {}) };
    for (const d of deepDiff(declaredGround(snapState)[k] ?? null, n)) push("@world", `${k}${d.path}`, d.old, d.new); }
  return diffs;
}

function declaredGround(snap) {
  const isO = (v) => !!v && typeof v === "object" && !Array.isArray(v); const hx = (x) => (typeof x === "string" && /^#[0-9a-f]{6}$/i.test(x) ? parseInt(x.slice(1), 16) : x);
  const out = { terrain: snap.terrain ?? null, grass: snap.grass ?? null, water: null };
  if (out.terrain == null) { const ids = Object.keys(snap.entities ?? {}).sort();
    const f = ids.map((id) => snap.entities[id]?.comp?.environment?.floor).find((v) => Number.isFinite(v));
    if (f !== undefined) out.terrain = { kind: "flat", height: Math.min(1e4, Math.max(-1e4, f)) }; }
  if (isO(out.terrain)) { let t = { ...out.terrain };
    if (Array.isArray(t.layers)) t.layers = t.layers.map((l) => (isO(l) ? { ...l, color: hx(l.color) } : l));
    if (t.kind === undefined || t.kind === "noise") t = { kind: "noise", seed: 1, size: 80, amplitude: 3, octaves: 4, frequency: 2.5, flatRadius: 0, flatHeight: 0, ...t };
    if ("water" in t) { const { water, ...rest } = t; t = rest; if (isO(water)) out.water = Object.fromEntries(Object.entries(water).map(([k, v]) => [k, k === "color" ? hx(v) : v])); }
    out.terrain = t; }
  if (isO(out.grass)) { let g = out.grass;
    if (FA.isLegacyArgs(g)) { const m = FA.mapGrassArgs(g); g = { ...Object.fromEntries(Object.entries(g).filter(([k]) => !["bladeHeight", "spacing", "perCell", "colorTip", "windSpeed", "lean", "fade", "fadeStart", "fadeEnd", "fadeColor", "backlight", "color"].includes(k) && !(k in m))), ...m }; }
    out.grass = g; }
  return out;
}

function originalsOf(dir) {
  if (fs.existsSync(path.join(dir, "log.jsonl")) || !fs.existsSync(path.join(dir, "log.original.jsonl"))) return dir;
  const d = path.join(SCRATCH, "originals-" + crypto.randomBytes(3).toString("hex"), path.basename(dir)); fs.mkdirSync(d, { recursive: true });
  for (const [from, to] of [["log.original.jsonl", "log.jsonl"], ["snapshot.original.json", "snapshot.json"], ["poses.original.json", "poses.json"]])
    // a file link needs Developer Mode on Windows: linkInto copies on EPERM and says so; the original is read only, so a copy reads the same
    if (fs.existsSync(path.join(dir, from))) linkInto(path.join(dir, from), path.join(d, to));
  return d;
}


export async function oracleWorld(given) {
  const dir = originalsOf(given);
  const name = path.basename(dir);
  const c = completeSnapshot(dir);
  if (!c.ok) return { name, dir, skipped: c.why, skipKind: c.kind };
  const t0 = performance.now();
  let unparsed = 0;
  const old = fs.readFileSync(path.join(dir, "log.jsonl"), "utf8").split("\n").filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l)]; } catch { unparsed++; return []; } });
  if (hasEpoch(old)) return { name, dir, skipped: "a physics-era log (dialect 3): v4 holds her sim's rests, which the old snapshot (the instant fold) never had; this oracle has no independent reading of them", skipKind: "physics-era" };
  const worldsDir = path.join(SCRATCH, name.replace(/[^A-Za-z0-9_-]/g, "_") + "-" + crypto.randomBytes(3).toString("hex"), "worlds");
  fs.mkdirSync(worldsDir, { recursive: true });
  const dest = path.join(worldsDir, name);
  await warmHulls(dir);
  const r = translateV1World(dir, dest);
  const tTranslate = performance.now();
  const text = fs.readFileSync(path.join(dest, "world.jsonl"));
  const all = readLog(text); const liftAt = all.findIndex((e: any) => e?.kind === "request" && e.verb === "lift-sockets" && e.actor === "system");
  const preLift = liftAt >= 0 ? all.slice(0, liftAt) : all;
  const st = fold(preLift);
  if (st.status !== "ok") return { name, dir, error: `the translated world folds to ${st.status}` };
  const newA = v4comps(st);
  const everPre = new Set(Object.keys(st.entities)); for (const e of preLift) if ((e as any)?.kind === "change") for (const o of opsQuiet(e)) if (o.op === "create") everPre.add(o.id);
  const { who, unresolved, people } = whoFrom(worldsDir, { idOfName: r.idOfName, idOfSub: r.idOfSub });
  const content = (p) => { const h = contentAddressOf(p); return h ? `sha256:${h}` : null; };
  const snapState = jclone(c.snap.state);
  const collisions = [];
  const oldA = project(snapState, null, who, namespaceOf(name), content, { boxOf: hullBox, lampsOf, collisions });
  const A = compareWorlds(oldA, newA);
  const C = coreCheck(snapState, newA, content);
  const tA = performance.now();
  const live = openLive(dest, name, { catalogue: ENGINE_CATALOGUE, scripts: null });
  const ever = everPre;
  const newB = v4comps(live.state());
  const { lifted: oldB, hosts } = liftProjection(oldA, ever);
  const B = compareWorlds(oldB, newB);
  const seatDiffs = [];
  let seats = 0;
  for (const [id, e] of Object.entries(snapState.entities ?? {})) {
    const S = e?.comp?.sockets; if (!S || typeof S !== "object" || Array.isArray(S)) continue;
    const host = enc(id);
    if (newB[host]?.sockets !== undefined) seatDiffs.push({ id: host, field: "sockets", old: "lifted to socket children", new: newB[host].sockets });
    for (const [slot, s] of Object.entries(S)) { if (!s || typeof s !== "object") continue; seats++;
      const kids = Object.entries(newB).filter(([, k]) => k.parent?.to === host && isSocketC(k) && k.socket.name === slot);
      if (kids.length !== 1) { seatDiffs.push({ id: host, field: `seat '${slot}'`, old: s, new: `${kids.length} socket children named so` }); continue; }
      const t = kids[0][1].transform; const y = Number(s.yaw ?? 0); const want = { pos: Array.isArray(s.pos) ? s.pos : [0, 0, 0], q: socketQ({ ...s, yaw: undefined, ...(Number.isFinite(y) && y !== 0 ? { q: [0, Math.sin(y / 2), 0, Math.cos(y / 2)] } : {}) }) };
      for (const d of deepDiff(want, { pos: t?.pos, q: t?.q })) seatDiffs.push({ id: kids[0][0], field: `seat '${slot}' transform${d.path}`, old: d.old, new: d.new }); } }
  const tB = performance.now();
  return { name, dir, entries: old.length, unparsed, out: r.entries, people, unresolved, collisions, lift: { hosts: hosts.length, seats, seatDiffs },
    A, B, C, ms: { translate: tTranslate - t0, compareA: tA - tTranslate, serverB: tB - tA, total: tB - t0 } };
}

const unexplained = (w) => (w.skipped ? 0 : w.error ? 1 : w.A.missing.length + w.A.extra.length + w.A.diffs.length + w.B.missing.length + w.B.extra.length + w.B.diffs.length
  + w.lift.seatDiffs.length + w.C.length + w.unresolved.length + (w.collisions?.length ?? 0));
const fmtCollision = (c) => {
  if (c.kind === "roles") {
    const r1 = c.first.value?.role, r2 = c.second.value?.role;
    return typeof r1 === "string" && r1 === r2
      ? `${c.first.key} (${fmt(c.first.value)}) and ${c.second.key} (${fmt(c.second.value)}) fold to one identity (${c.id})`
      : `${c.first.key} ${r1 ?? fmt(c.first.value)} and ${c.second.key} ${r2 ?? fmt(c.second.value)} fold to one identity (${c.id})`;
  }
  return `bans ${c.first.key} (${fmt(c.first.value)}) and ${c.second.key} (${fmt(c.second.value)}) fold to one identity (${c.id})`;
};
function printWorld(w) {
  if (w.skipped) { if (w.skipKind !== "absent") console.log(`\n-- ${w.name} (${w.dir}): SKIPPED [${w.skipKind}] (${w.skipped})`); return; }
  if (w.error) { console.log(`\n-- ${w.name}: FAIL ${w.error}`); return; }
  const n = unexplained(w);
  console.log(`\n-- ${w.name} (${w.dir}): ${w.entries} old entries${w.unparsed ? ` (and ${w.unparsed} line(s) that don't parse, read by neither engine)` : ""} → ${w.out} entries; ${(w.ms.total / 1000).toFixed(1)} s (translate ${(w.ms.translate / 1000).toFixed(1)}, compare ${(w.ms.compareA / 1000).toFixed(2)}, server load+lift ${(w.ms.serverB / 1000).toFixed(2)}) — ${n ? `FAIL ${n} unexplained` : "ok"}`);
  for (const [tag, X] of [["A translated log vs snapshot", w.A], ["B server view (lifted) vs snapshot (lifted)", w.B]]) {
    console.log(`   ${tag}: entities old ${X.old} / new ${X.new}, matched ${X.matched} (and @world), missing ${X.missing.length}, extra ${X.extra.length}, field diffs ${X.diffs.length}`);
    if (X.missing.length) console.log(`     missing (old has, new doesn't): ${X.missing.slice(0, SHOW).join(", ")}${X.missing.length > SHOW ? " …" : ""}`);
    if (X.extra.length) console.log(`     extra (new has, old doesn't): ${X.extra.slice(0, SHOW).join(", ")}${X.extra.length > SHOW ? " …" : ""}`);
    for (const d of X.diffs.slice(0, SHOW)) console.log(`     DIFF ${d.id} ${d.field}: old ${fmt(d.old)}  new ${fmt(d.new)}`);
    if (X.diffs.length > SHOW) console.log(`     … ${X.diffs.length - SHOW} more`);
  }
  console.log(`   C core fields read straight off the snapshot (model, pose, parent, terrain, grass; not through the projection): ${w.C.length ? `${w.C.length} DIFF` : "all agree"}`);
  for (const d of w.C.slice(0, SHOW)) console.log(`     DIFF ${d.id} ${d.field}: old ${fmt(d.old)}  new ${fmt(d.new)}`);
  console.log(`   lift: ${w.lift.hosts} socket host(s), ${w.lift.seats} old seat(s), each a socket child at its pose: ${w.lift.seatDiffs.length ? `${w.lift.seatDiffs.length} DIFF` : "yes"}`);
  for (const d of w.lift.seatDiffs.slice(0, SHOW)) console.log(`     DIFF ${d.id} ${d.field}: old ${fmt(d.old)}  new ${fmt(d.new)}`);
  console.log(`   people: ${w.people} identities in the translated world's directory${w.unresolved.length ? `; UNRESOLVED names: ${fmt(w.unresolved.slice(0, SHOW))}` : ", every old name/account found"}`);
  if (w.collisions?.length) {
    console.log(`   collisions (two old keys folded to one identity with different values): ${w.collisions.length} DIFF`);
    for (const c of w.collisions.slice(0, SHOW)) console.log(`     DIFF @world ${c.kind} collision: ${fmtCollision(c)}`);
    if (w.collisions.length > SHOW) console.log(`     … ${w.collisions.length - SHOW} more`);
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const roots = process.env.ORACLE_WORLDS ?? process.env.PROTOCOL_WORLDS;
  const dirs = args.length ? args.map((a) => path.resolve(a)) : [...fixtureWorlds(), ...(roots ? findWorlds(pathList(roots)) : [])];
  if (!args.length && !roots) console.log("OPTIONAL oracle-host-worlds: compared the repo's reference fixtures only (set ORACLE_WORLDS or PROTOCOL_WORLDS=<dir>[:<dir>…] (`;` on Windows) to add a host's old worlds: log.jsonl + snapshot.json)");
  console.log(`snapshot oracle: the translator against the OLD ENGINE's own folded state (snapshot.json), ${dirs.length} world dir(s)`);
  console.log(`not compared (translate-v1 DROPPED, the translator's documented table; a cut both sides make alike, such as a sound description past 200 characters, doesn't show either):`);
  for (const [k, why] of Object.entries(DROPPED)) console.log(`   - ${k}: ${why}`);
  console.log(`model addresses: library ${process.env.EIDOVERSE_DIR ?? path.resolve(ENGINE, "..", "eidoverse-video")}; store ${STORE ?? "NONE (set OPT_DIR to the serving checkout's assets/opt): store models compare as paths on both sides"}`);
  console.log(`   (comp.guard, comp.door, motion.rpm and a mounted thing's own pose are not left out: they ARE compared, through the mapping above)`);
  const seen = new Map(); const results = [];
  for (const d of dirs) {
    const c = completeSnapshot(d);
    if (c.ok && !args.length) { const k = `${c.snap.seq}:${c.snap.bytes}:${crypto.createHash("sha256").update(fs.readFileSync(path.join(d, "snapshot.json"))).digest("hex")}`;
      if (seen.has(k)) { results.push({ name: path.basename(d), dir: d, skipped: `the same snapshot, log length and last seq as ${seen.get(k)}`, skipKind: "duplicate" }); continue; } seen.set(k, d); }
    let w; try { w = { ...(await oracleWorld(d)), dir: d }; } catch (x) { w = { name: path.basename(d), dir: d, error: `threw: ${x?.stack ?? x}` }; }
    results.push(w); printWorld(w);
  }
  const compared = results.filter((w) => !w.skipped), bad = compared.filter((w) => unexplained(w));
  console.log(`\nworld                 entries   ents old/new   matched  missing  extra  diffs(A/B/C/seats)   time`);
  for (const w of compared) { if (w.error) { console.log(`${w.name.padEnd(20)}  ERROR`); continue; }
    console.log(`${w.name.padEnd(20)} ${String(w.entries).padStart(8)}   ${String(w.A.old).padStart(5)}/${String(w.A.new).padEnd(5)}   ${String(w.A.matched).padStart(7)}  ${String(w.A.missing.length + w.B.missing.length).padStart(7)}  ${String(w.A.extra.length + w.B.extra.length).padStart(5)}  ${`${w.A.diffs.length}/${w.B.diffs.length}/${w.C.length}/${w.lift.seatDiffs.length}`.padStart(18)}   ${(w.ms.total / 1000).toFixed(1)} s`); }
  const skipped = results.filter((w) => w.skipped);
  const bare = skipped.filter((w) => w.skipKind === "absent");
  const dup = skipped.filter((w) => w.skipKind === "duplicate");
  const phys = skipped.filter((w) => w.skipKind === "physics-era");
  const warn = skipped.filter((w) => w.skipKind !== "absent" && w.skipKind !== "duplicate" && w.skipKind !== "physics-era");
  if (bare.length) console.log(`skipped ${bare.length}: log(s) with no snapshot.json (fixtures, scratch copies)`);
  if (dup.length) console.log(`skipped ${dup.length} duplicate(s): same snapshot already compared (${dup.map((w) => w.name).join(", ")})`);
  if (phys.length) console.log(`skipped ${phys.length} physics-era world(s) (by design: ${phys.map((w) => w.name).join(", ")})`);
  if (warn.length) console.log(`WARNING: ${warn.length} world(s) with a snapshot were NOT compared: ${warn.map((w) => `${w.name} (${w.skipped.slice(0, 90)})`).join("; ")}`);
  for (const w of bad) { const d = w.error ? null : [...w.A.diffs, ...w.B.diffs, ...w.C, ...w.lift.seatDiffs][0];
    console.log(`  FAIL ${w.name}: ${w.error ? w.error.split("\n")[0] : d ? `${d.id} ${d.field}: old ${fmt(d.old)} new ${fmt(d.new)}` : w.collisions?.length ? `collision: ${fmtCollision(w.collisions[0])}` : `missing ${fmt(w.A.missing.concat(w.B.missing).slice(0, 3))} extra ${fmt(w.A.extra.concat(w.B.extra).slice(0, 3))} unresolved ${fmt(w.unresolved.slice(0, 2))}`}`); }
  const skipNote = warn.length ? `; WARNING: ${warn.length} NOT compared (${warn.map((w) => w.name).join(", ")})`
    : phys.length ? `; ${phys.length} physics-era skipped by design (${phys.map((w) => w.name).join(", ")})` : "";
  console.log(`oracle: ${compared.length - bad.length}/${compared.length} compared world(s) agree with the old engine${bad.length ? `; DIFFER: ${bad.map((w) => w.name).join(", ")}` : ""}${skipNote}`);
  if (process.env.ORACLE_SUMMARY) console.log(`oracle-summary ${JSON.stringify(results.map((w) => ({ dir: w.dir, ...(w.skipped ? { skipped: w.skipped, kind: w.skipKind } : w.error ? { error: w.error.split("\n")[0] } : { agree: !unexplained(w), unexplained: unexplained(w), entities: [w.A.old, w.A.new], seats: w.lift.seats }) })))}`);
  process.exit(bad.length || !compared.length ? 1 : 0);
}

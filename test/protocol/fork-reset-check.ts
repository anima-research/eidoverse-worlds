// test/protocol/fork-reset-check.ts — world fork and reset, against a real sequencer (scratch port and WORLDS_DIR).
// usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/protocol/fork-reset-check.ts
//   FK  fork: owner-only; a NEW world (its own id) whose founding act names the source {world, name, head}; the copy's
//       things and @world equal the source's (aside: the forker's own role is the founding act's {role: owner}); roles travel; chat does not; bad/taken names refused
//   RS  reset: owner-only and name-confirmed; the old log is archived beside it; a fresh genesis whose founding act
//       names the world it replaced; every owner is still an owner; the people present are told
//   FD  found (ship list 10-07): a signed-in person founds a new, empty world they own, through the authority's founding act;
//       a taken or bad name and a guest are refused; there is no quota, and an agent's account founds like a person's
//   FL  copying has no rate limit (back-to-back copies all happen); the act rate is server policy (server/config.ts
//       ACT_RATE); while a 20 MB world is copied, another socket in it keeps getting answers (the copy yields between acts);
//       a world reset, or a server ban on the forker, while the copy runs means no fork
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch } from "../gate/common.ts";
import { readLog, fold } from "../../shared/protocol/fold.js";
import { idAliases } from "../harness/id-alias.ts";
import { pause, tryUntil } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
import { startServer } from "../harness/harness.ts";
import { helloOf } from "../../shared/protocol/hello.js";
const IDS = idAliases();   // R 10-17: the suite's names ride as placeholders and minted ids

const root = scratch("forkreset");
const MODEL = "eidoverse/assets/models/crate_large_red.glb";   // a real catalogue model (the engine measures it)
const { ok, done } = suite("fork-reset-check", { quiet: true });
const W = path.join(root, "w"); fs.mkdirSync(W, { recursive: true });
const env = (extra = {}) => ({ ...process.env, WORLDS_DIR: W, OPT_DIR: path.join(root, "opt"), SKIP_OPT_SWEEP: "1", HOST: "127.0.0.1",
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", JOIN_TOKEN: "", SERVER_OPERATORS: "", TRUST_NAMES: "1", ...extra });
const tool = (args) => { const r = Bun.spawnSync(["bun", "tools/world.ts", ...args], { cwd: ENGINE, env: env() }); return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() }; };
async function start(extra = {}) {
  const s = await startServer(env(extra), root, { from: 9410, probe: "/worlds" });
  if (!s.dead) return s;
  throw new Error("server didn't start: " + (fs.existsSync(s.errPath) ? fs.readFileSync(s.errPath, "utf8").slice(-600) : ""));
}
async function sock(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); const msgs = []; let n = 0; const waiters = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); msgs.push(m); if (m.type === "reply") waiters.get(m.id)?.(m.reply); };
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  return { msgs,
    async join(world, id, extra = {}) { const k = msgs.length; ws.send(JSON.stringify({ type: "join", hello: helloOf(), world, id, avatar: "", replica: true, ...extra }));
      await tryUntil(`${id}'s join is answered`, () => msgs.slice(k).some((m) => m.type === "snapshot" || m.type === "error"), { ms: 3000, step: 50 });
      return { snapshot: msgs.slice(k).find((m) => m.type === "snapshot"), errors: msgs.slice(k).filter((m) => m.type === "error").map((m) => m.error) }; },
    req: (verb, args = {}) => new Promise((res) => { const id = `r${++n}`; waiters.set(id, (r) => res(IDS.back(r))); ws.send(JSON.stringify({ type: "request", id, verb, args: IDS.out(verb, args) })); setTimeout(() => res({ ok: false, timeout: true }), 5000); }),
    async raw(m, wantType, ms = 3000) { const k = msgs.length; ws.send(JSON.stringify(m)); return (await tryUntil(`a ${wantType} (or an error) in answer to ${m.type}`, () => msgs.slice(k).find((x) => x.type === wantType || x.type === "error"), { ms, step: 50 })) ?? null; },
    close: () => ws.close() };
}
const logOf = (name) => (fs.existsSync(path.join(W, name, "world.jsonl")) ? readLog(fs.readFileSync(path.join(W, name, "world.jsonl"))) : []);
const founding = (name) => logOf(name).find((e) => e.kind === "request" && e.verb === "create-world");
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((q) => [q, x[q]])) : x));   // key order is not content
const thingsOf = (st) => Object.fromEntries(Object.entries(st.entities).map(([id, e]) => [id, e.c]));

ok(tool(["found", "src", "--owner", "Ann"]).code === 0 && tool(["found", "taken", "--owner", "Ann"]).code === 0, "(setup) found src and taken, Ann owns both");
const S = await start();
const ann = await sock(S.port); const ja0 = await ann.join("src", "Ann"); const annId = ja0.snapshot?.actor;
const bob = await sock(S.port); const jb = await bob.join("src", "Bob");
const bobId = jb.snapshot?.actor;
// a world worth copying: a parent with a locked child, a light, sockets, @world settings and roles, and a chat line
for (const r of [
  await ann.req("set", { id: "@world", component: `roles:${bobId}`, value: { role: "builder" } }),
  await ann.req("set", { id: "@world", component: "default-role", value: { role: "basic" } }),
  await ann.req("create", { id: "table1", model: MODEL, components: { transform: { pos: [1, 0, 1], q: [0, 0, 0, 1], scale: [1, 1, 1] } } }),
  await ann.req("create", { id: "lamp1", components: { label: "lamp1", parent: { to: "table1" }, transform: { pos: [0, 0.75, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, light: { kind: "spot", angle: 0.5, intensity: 12 } } }),
  await ann.req("set", { id: "lamp1", component: "lock", value: true }),
  await ann.req("create", { id: "chair1", model: MODEL }),
  // its seat: a socket child with a station (a socket is an entity of its own: PLAN-sockets-entities)
  await ann.req("create", { id: "chair1-seat", components: { parent: { to: "chair1" }, transform: { pos: [0, 0.45, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, socket: { name: "seat" }, station: { action: "sit" } } }),
  await ann.req("say", { text: "a private chat line from before the copy" }),
  await ann.req("set", { id: "@world", component: "about", value: { name: "src", text: "a world worth copying" } }),
  await ann.req("sky", { hours: 18, rate: 1 }),   // the act stamps sky.ts, which a writer may never set (review of #260, server I36)
]) ok(r.ok, "(setup) the source world takes it", r.refused);
// a scripted bell: scripts travel with a fork (their source blobs too) and keep working there
{ const up = await ann.req("upload", { text: 'world.on("use", () => { world.set("self", "t/bell", { rung: (world.get("self", "t/bell")?.rung ?? 0) + 1 }); });' });
  ok(up.ok && /^sha256:/.test(up.src), "(setup) upload the bell's source", up);
  for (const r of [await ann.req("create", { id: "bell1", model: MODEL, components: { reactions: { ring: { kind: "script", script: "bell" } } } }),
    await ann.req("set", { id: "bell1", component: "script:bell", value: { src: up.src, scope: { ids: "self", comps: ["t/bell"] }, on: ["use"] } })]) ok(r.ok, "(setup) the bell is scripted", r.refused);
  const rung = await bob.req("use", { id: "bell1", action: "ring" });
  ok(rung.ok, "(setup) the bell rings in the source", rung.refused); }
const readSrc = () => fold(logOf("src"));

// ---- FK ----
{ const r = await bob.raw({ type: "world-fork", to: "copy" }, "world-forked");
  ok(r?.type === "error" && /needs its owner/.test(r.error) && !fs.existsSync(path.join(W, "copy")), "FK1 a builder can't copy the world (owner-only), and nothing is written", r); }
{ const r = await ann.raw({ type: "world-fork", to: "bad name!" }, "world-forked"); ok(r?.type === "error" && /bad world name/.test(r.error), "FK2 a bad name is refused", r);
  const r2 = await ann.raw({ type: "world-fork", to: "taken" }, "world-forked"); ok(r2?.type === "error" && /isn't available/.test(r2.error), "FK2 a taken name is refused", r2);
  const r3 = await ann.raw({ type: "world-fork", to: "src" }, "world-forked"); ok(r3?.type === "error", "FK2 a world can't be copied onto itself", r3);
  const rUp = await ann.raw({ type: "world-fork", to: "CopyUp" }, "world-forked");
  const rLead = await ann.raw({ type: "world-fork", to: "-copy" }, "world-forked");
  const rUnder = await ann.raw({ type: "world-fork", to: "_new" }, "world-forked");
  fs.mkdirSync(path.join(W, "CaseHost"), { recursive: true });
  const rCase = await ann.raw({ type: "world-fork", to: "casehost" }, "world-forked");
  ok(rUp?.type === "error" && /bad world name/.test(rUp.error) && rLead?.type === "error" && /bad world name/.test(rLead.error) && rUnder?.type === "error" && /bad world name/.test(rUnder.error) && rCase?.type === "error" && /isn't available/.test(rCase.error),
    "FK2 fork refuses uppercase, leading '-'/'_', and case-only collisions on every OS (CaseHost/ blocks casehost)", { rUp, rLead, rUnder, rCase }); }
const before = fs.readdirSync(W).filter((d) => d.startsWith("."));
const fk = await ann.raw({ type: "world-fork", to: "copy" }, "world-forked", 8000);
ok(fk?.type === "world-forked" && fk.to === "copy", "FK3 the owner copies it", fk);
{ const src = readSrc(), { fold } = await import("../../shared/protocol/fold.js"); const cp = fold(logOf("copy"));
  const f = founding("copy"); const srcGen = logOf("src")[0];
  ok(cp.worldId && cp.worldId !== fold(logOf("src")).worldId, "FK4 the copy is a NEW world (its own genesis, its own id)", [cp.worldId]);
  ok(f?.body?.args?.from?.world === fold(logOf("src")).worldId && f.body.args.from.name === "src" && /^[0-9a-f]{64}$/.test(f.body.args.from.head), "FK4 its founding act names where it came from {world, name, head}", f?.body);
  const a = thingsOf(src), b = thingsOf(cp);
  ok(JSON.stringify(Object.keys(a).sort()) === JSON.stringify(Object.keys(b).sort()) && ["table1", "lamp1", "chair1", "chair1-seat"].map((n) => IDS.of(n)).every((id) => a[id] !== undefined && canon(a[id]) === canon(b[id])),
    "FK5 every thing is copied (the same ids), and these component for component: the parent, the locked child, the spot light, the chair's socket child", [Object.keys(b)]);
  ok(b["@world"][`roles:${bobId}`]?.role === "builder" && b["@world"]["default-role"]?.role === "basic", "FK5 roles and the default role travel", b["@world"]);
  ok(Number.isFinite(b["@world"].sky?.ts) && canon(a["@world"].sky) === canon(b["@world"].sky), "FK5b a sky an act stamped travels as it stands, its stamped ts with it", [a["@world"].sky, b["@world"].sky]);
  ok(a["@world"].about?.text === "a world worth copying" && canon(a["@world"].about) === canon(b["@world"].about), "FK5c the world's about travels as it stands, its blurb with it", [a["@world"].about, b["@world"].about]);
  ok(!logOf("copy").some((e) => e.kind === "say"), "FK6 chat does not travel (the source's log stays the record)");
  // review 10-07 H5: the fork's genesis names its parent {world, seq, head} (part of its id: the merge base), and the acts
  // that copied the parent are marked, so a reader tells inherited things from births
  const gp = logOf("copy")[0]?.body?.parent, sl = logOf("src");
  ok(gp && gp.world === fold(sl).worldId && Number.isInteger(gp.seq) && gp.seq < sl.length && /^[0-9a-f]{64}$/.test(gp.head) && (sl[gp.seq]?.head === undefined || sl[gp.seq].head === gp.head)
    && f?.body?.args?.from?.seq === gp.seq, "FK10 the fork's genesis names its parent {world, seq, head}; the head is the parent's chain head at that seq", { gp, at: sl[gp?.seq]?.head });
  const copyActs = logOf("copy").filter((e) => e.kind === "request" && e.verb !== "create-world");
  ok(copyActs.length > 0 && copyActs.every((e) => e.verb === "fork-copy"), "FK11 every act that copied the parent is a fork-copy (inherited, not born)", copyActs.map((e) => e.verb));
  const after = fs.readdirSync(W).filter((d) => d.startsWith("."));
  ok(after.length === before.length, "FK7 no temporary directory is left behind", after); }
{ const c2 = await sock(S.port); const j0 = await c2.join("copy", "Ann");
  const r = await c2.req("use", { id: "bell1", action: "ring" });
  await tryUntil("the copy's bell has rung twice, on disk", () => fold(logOf("copy")).entities[IDS.of("bell1")]?.c["t/bell"]?.rung === 2, { ms: 2000 });
  ok(r.ok && fold(logOf("copy")).entities[IDS.of("bell1")]?.c["t/bell"]?.rung === 2, "FK9 the scripted bell rings in the copy (its script and source travelled; its count carried on from 1)", [r.refused, fold(logOf("copy")).entities[IDS.of("bell1")]?.c["t/bell"]]);
  c2.close(); }
{ const c2 = await sock(S.port); const j = await c2.join("copy", "Ann");
  ok(!!j.snapshot && j.snapshot.yourRights?.role === "owner", "FK8 the copy is served, and its owner is its owner", [j.errors, j.snapshot?.yourRights]); c2.close(); }

// ---- RS ----
const oldId = (await import("../../shared/protocol/fold.js")).fold(logOf("src")).worldId;
ok((await ann.req("set", { id: "@world", component: `roles:${bobId}`, value: { role: "owner" } })).ok, "(RS setup) Bob becomes a second owner");
{ const watcher = await sock(S.port); const jw = await watcher.join("src", "Cat");
  const r0 = await watcher.raw({ type: "world-reset", name: "src" }, "world-reset");
  ok(r0?.type === "error" && /needs its owner/.test(r0.error) && !fs.readdirSync(path.join(W, "src")).some((d) => d.startsWith("reset-")), "RS0 a basic-role participant can't reset the world, and nothing moves", r0);
  const r1 = await ann.raw({ type: "world-reset", name: "wrong" }, "world-reset"); ok(r1?.type === "error" && /confirmation mismatch/.test(r1.error), "RS1 the reset must name the world", r1);
  const k = watcher.msgs.length;
  const r = await ann.raw({ type: "world-reset", name: "src" }, "world-reset", 8000);
  await tryUntil("the watcher is told of the reset", () => watcher.msgs.slice(k).some((m) => m.type === "world-reset" && m.world === "src"), { ms: 2000 });
  ok(r?.type === "world-reset" && watcher.msgs.slice(k).some((m) => m.type === "world-reset" && m.world === "src"), "RS2 the owner resets it, and everyone present is told", r);
  const arch = fs.readdirSync(path.join(W, "src")).filter((d) => d.startsWith("reset-"));
  ok(arch.length === 1 && fs.existsSync(path.join(W, "src", arch[0], "world.jsonl")) && readLog(fs.readFileSync(path.join(W, "src", arch[0], "world.jsonl"))).some((e) => e.kind === "say"),
    "RS3 the old log is archived beside it (chat and all), never deleted", arch);
  const { fold } = await import("../../shared/protocol/fold.js"); const fresh = fold(logOf("src"));
  ok(fresh.worldId !== oldId && Object.keys(fresh.entities).sort().join() === "@world,key-light", "RS4 a fresh world: a new genesis, nothing in it but @world and the light a world is founded with", Object.keys(fresh.entities));
  ok(founding("src")?.body?.args?.from?.world === oldId, "RS4 its founding act names the world it replaced", founding("src")?.body?.args?.from);
  const roles = Object.entries(fresh.entities["@world"].c).filter(([k, v]) => k.startsWith("roles:") && v.role === "owner").length;
  ok(roles === 2, "RS5 both owners are still owners", fresh.entities["@world"].c);
  const again = await sock(S.port); const ja = await again.join("src", "Ann");
  ok(!!ja.snapshot && ja.snapshot.yourRights?.role === "owner" && Object.keys(ja.snapshot.state ?? { x: 1 }).filter((x) => x !== "@world" && x !== "key-light").length === 0, "RS6 rejoining finds the fresh world (its founding light and nothing else), still Ann's", [ja.errors, ja.snapshot?.yourRights]);
  const w2 = await again.req("create", { id: "new-crate", model: MODEL });
  // the fresh world's scripts run (the server's tick and arrivals reach THIS world's script host, not the archived one's)
  const up = await again.req("upload", { text: 'world.on("enter", (e) => { world.set("self", "t/greet", { last: e.by }); });' });
  const inst = await again.req("set", { id: "new-crate", component: "script:greeter", value: { src: up.src, scope: { ids: "self", comps: ["t/greet"] }, on: ["enter"] } });
  const arriving = await sock(S.port); const jr = await arriving.join("src", "Dee");
  await tryUntil("the greeter greets Dee, on disk", () => !!jr.snapshot && fold(logOf("src")).entities[IDS.of("new-crate")]?.c["t/greet"]?.last === jr.snapshot.actor, { ms: 7500 });
  const greet = fold(logOf("src")).entities[IDS.of("new-crate")]?.c["t/greet"];
  ok(up.ok && inst.ok && !!jr.snapshot && greet?.last === jr.snapshot.actor, "RS7 scripts run in the fresh world: an arrival reaches its greeter (the script host was rebuilt with the log)", [up.refused, inst.refused, greet]);
  arriving.close();
  ok(w2.ok, "RS6 …and it takes writes (the live world was swapped in place)", w2.refused);
  watcher.close(); again.close(); }

// ---- FD ----
{ const r0 = await bob.raw({ type: "world-found", name: "src" }, "world-founded"); ok(r0?.type === "error" && r0.error === '"src" isn\'t available — pick another name', "FD1 an existing world's name is refused (and the world is untouched)", r0);
  const r1 = await bob.raw({ type: "world-found", name: "No Good!" }, "world-founded"); ok(r1?.type === "error" && /can't be a world's name/.test(r1.error), "FD1 a bad name is refused", r1);
  const rUp = await bob.raw({ type: "world-found", name: "UpperWorld" }, "world-founded");
  const rCase = await bob.raw({ type: "world-found", name: "casehost" }, "world-founded");
  ok(rUp?.type === "error" && /can't be a world's name/.test(rUp.error) && !fs.existsSync(path.join(W, "upperworld")) && rCase?.type === "error" && rCase.error === '"casehost" isn\'t available — pick another name',
    "FD1 world-found refuses uppercase (never silently lowercasing) and refuses case-only collisions on Linux (CaseHost/ blocks casehost)", { rUp, rCase });
  const r = await bob.raw({ type: "world-found", name: "bobs-place", title: "Bob's place" }, "world-founded", 8000);
  ok(r?.type === "world-founded" && r.name === "bobs-place" && fs.existsSync(path.join(W, "bobs-place", "world.jsonl")), "FD2 a signed-in person founds a world", r);
  const f = founding("bobs-place");
  ok(f?.actor === bobId && fold(logOf("bobs-place")).entities["@world"].c[`roles:${bobId}`]?.role === "owner", "FD2 its founding act is the authority's `create-world` by them, and they own it", [f?.actor, bobId]);
  const there = await sock(S.port); const jt = await there.join("bobs-place", "Bob");
  ok(jt.snapshot?.yourRights?.role === "owner", "FD2 they can go there, as its owner", [jt.errors, jt.snapshot?.yourRights]);
  const made = await there.req("create", { id: "first-thing", model: MODEL });
  ok(made.ok, "FD2 …and build in it", made.refused); there.close();
  const more = []; for (const n of ["bobs-second", "bobs-third", "bobs-fourth", "bobs-fifth"]) more.push(await bob.raw({ type: "world-found", name: n }, "world-founded", 8000));
  ok(more.every((m) => m?.type === "world-founded") && fs.existsSync(path.join(W, "bobs-fifth", "world.jsonl")), "FD3 no quota: one account founds five worlds back to back", more.map((m) => m?.error ?? m?.type));
  // FD6: template: "empty" (default) vs "outdoor", invalid template -> "shape", and .founders.json merges keys without quota
  const rOut = await bob.raw({ type: "world-found", name: "bobs-outdoor", title: "Bob's outdoor", template: "outdoor" }, "world-founded", 8000);
  const rBad = await bob.raw({ type: "world-found", name: "bobs-bad-tpl", template: "desert" }, "world-founded");
  const stEmpty = fold(logOf("bobs-place")), stOut = rOut?.type === "world-founded" ? fold(logOf("bobs-outdoor")) : null;
  const eW = stEmpty.entities["@world"]?.c ?? {}, oW = stOut?.entities["@world"]?.c ?? {};
  const emptyLights = Object.values(stEmpty.entities).filter((e: any) => e.c.light);
  const outLights = stOut ? Object.values(stOut.entities).filter((e: any) => e.c.light) : null;
  const ledger = JSON.parse(fs.readFileSync(path.join(W, ".founders.json"), "utf8"));
  const { HANDLERS, TOOLS } = await import("../../mcpl/tools.ts");
  const createTool = TOOLS.find((t: any) => t.name === "create");
  let sawToolArgs: any = null;
  const toolRes = await HANDLERS.create({ worldFound: async (opts: any) => { sawToolArgs = opts; return { ok: true, name: opts.name, worldId: "w-test" }; } } as any, { world: "bobs-mcp", title: "Bob's MCP", template: "outdoor" }, {}, "create");
  const dryRefused = await HANDLERS.create({ worldFound: async () => { throw new Error("must not call worldFound on dry"); } } as any, { world: "bobs-dry", dry: true }, {}, "create");
  ok(
    eW.ground?.style === "tiles" && eW["default-role"]?.role === "builder" && eW.terrain === undefined && eW.sky === undefined && emptyLights.length === 1 &&
    rOut?.type === "world-founded" && oW.terrain?.amplitude === 0 && oW.terrain?.size === 120 && oW.terrain?.layers?.[0]?.color === 0x769454 &&
    oW.sky?.hours === 10 && oW.sky?.rate === 0 && oW.ground === undefined && oW.environment?.tonemapMode === "neutral" && oW.environment?.ambientLightColor === undefined &&
    oW["default-role"]?.role === "builder" && !stOut?.entities["key-light"] && outLights?.length === 0 &&
    rBad?.type === "error" && rBad.code === "shape" && !fs.existsSync(path.join(W, "bobs-bad-tpl")) &&
    !!ledger["bobs-place"] && !!ledger["bobs-fifth"] && !!ledger["bobs-outdoor"] && !ledger["bobs-bad-tpl"] &&
    createTool?.annotations?.readOnlyHint === false && !toolRes.isError && sawToolArgs?.name === "bobs-mcp" && sawToolArgs?.template === "outdoor" && dryRefused.isError,
    "FD6 world-found defaults to 'empty' (tiles + 1 light, default-role builder), 'outdoor' writes flat terrain + 10:00 sky without key-light/ambient, invalid template refuses shape, .founders.json merges keys without quota, and MCP create {world} (readOnlyHint: false) forwards to worldFound",
    { eW: { ground: eW.ground, defaultRole: eW["default-role"], lights: emptyLights.length }, rOut, oW: { terrain: oW.terrain, sky: oW.sky, ground: oW.ground, env: oW.environment, defaultRole: oW["default-role"], lights: outLights?.length }, rBad, ledgerKeys: Object.keys(ledger), sawToolArgs, toolRes });
  // an agent: an operator-enrolled token (mcpl/tokens.json's shape) founds like a person
  const TOK = path.join(root, "tokens.json"); fs.writeFileSync(TOK, JSON.stringify({ "tok-ash": { id: "Ash" } }));
  const A = await start({ AGENT_TOKENS_PATH: TOK });
  const ash = await sock(A.port); const ja = await ash.join("src", "Ash", { agentToken: "tok-ash" });
  const ra = await ash.raw({ type: "world-found", name: "ashs-place" }, "world-founded", 8000);
  ok(!!ja.snapshot && ra?.type === "world-founded" && fs.existsSync(path.join(W, "ashs-place", "world.jsonl")), "FD4 an agent's account founds a world", [ja.errors, ra]);
  ash.close(); A.proc.kill();
  // a guest: a server that trusts no typed name, so a join with no credential is anonymous
  const G = await start({ TRUST_NAMES: "" });
  const guest = await sock(G.port); const jg = await guest.join("src", "Gus");
  const rg = await guest.raw({ type: "world-found", name: "gus-place" }, "world-founded");
  ok(!!jg.snapshot && rg?.type === "error" && /signed-in account/.test(rg.error) && !fs.existsSync(path.join(W, "gus-place")), "FD5 a guest never founds", [jg.errors, rg]);
  guest.close(); G.proc.kill(); }

// ---- FL ----
ok(["fl-src", "fl-rate"].every((n) => tool(["found", n, "--owner", "Fay"]).code === 0), "(FL setup) found fl-src and fl-rate, Fay owns them");
{ const P = await start({ ACT_RATE: "5", RATE_WINDOW_SEC: "3600" });
  const fay = await sock(P.port); const jf = await fay.join("fl-src", "Fay");
  const six = []; for (let i = 1; i <= 6; i++) six.push(await fay.raw({ type: "world-fork", to: `fl-free${i}` }, "world-forked", 8000));
  ok(!!jf.snapshot && six.every((m) => m?.type === "world-forked"), "FL1 with the server's fork defaults (only ACT_RATE and its window changed, for FL2), six copies back to back all happen (no fork limits)", six.map((m) => m?.error ?? m?.type));
  const fr = await sock(P.port); await fr.join("fl-rate", "Fay");
  const fayId = founding("fl-rate")?.actor, before = logOf("fl-rate").filter((e) => e.kind === "request" && e.actor === fayId).length;
  const made = []; for (let i = 0; i < 8; i++) { const r = await fr.req("create", { id: `fl${i}`, model: MODEL }); made.push(r.ok ? "ok" : r.refused?.code); }
  const want = Array.from({ length: 8 }, (_, i) => (i < 5 - before ? "ok" : "rate"));
  ok(!!fayId && before >= 1 && before < 5 && made.join() === want.join(), "FL2 ACT_RATE=5 reaches the world's authority: Fay's requests already in the log and her creates together make five acts in the window, and every create after those is refused rate", { made, before });
  fay.close(); fr.close(); P.proc.kill(); }
ok(tool(["found", "fl-big", "--owner", "Fay"]).code === 0, "(FL3 setup) found fl-big, Fay owns it");
{ const P = await start({ RATE_KIB: "1000000", EIDO_METER_SCALE: "10" });   // a live rate and a server-time meter that let 20 MB be built in a few seconds
  const fay = await sock(P.port); await fay.join("fl-big", "Fay"); const gil = await sock(P.port); const jg = await gil.join("fl-big", "Gil");
  const built = []; for (let k = 0; k < 50; k++) { const r = await fay.req("batch", { requests: Array.from({ length: 7 }, (_, i) => ({ verb: "create", args: { components: { label: `b${k}-${i}`, "example.org/note": { text: "y".repeat(60000) } } } })) });
    built.push(r.ok ? "ok" : r.refused?.code ?? "timeout"); }
  const pings = []; let going = true;
  const pinger = (async () => { while (going) { const t = performance.now(); const r = await gil.req("help", { verb: "say" }); pings.push({ t, ms: performance.now() - t, ok: r.ok, r: r.ok ? undefined : r }); await pause("pings 25 ms apart, under MSG_RATE", 25); } })();
  await pause("a few pings before the copy starts", 300);
  const t0 = performance.now(); const fk = await fay.raw({ type: "world-fork", to: "fl-big-copy" }, "world-forked", 60000); const took = performance.now() - t0;
  going = false; await pinger;
  const during = pings.filter((p) => p.t >= t0 && p.t + p.ms <= t0 + took);   // asked and answered while the copy ran
  // no clock: a copy that yields between its acts lets 33 to 63 through, on a fast machine or a starved one; one that never
  // yields 1, one that doesn't between acts 4 (both seen red, 12-26)
  ok(built.every((x) => x === "ok") && !!jg.snapshot && fk?.type === "world-forked" && during.length >= 10 && pings.every((p) => p.ok),
    "FL3 while a 20 MB world is copied, another socket in it keeps getting answers (ten or more, one after another, before the copy is done)",
    { built: built.filter((x) => x !== "ok"), fork: fk?.error ?? fk?.type, tookMs: Math.round(took), answeredDuring: during.length, worstMs: Math.round(Math.max(...pings.map((p) => p.ms))), refused: pings.filter((p) => !p.ok).length, first: pings.find((p) => !p.ok)?.r });
  fay.close(); gil.close(); P.proc.kill(); }
// FL4 / FL5: the copy yields, so the source can be reset, or its forker banned server-wide, while it runs
const copying = (to) => { const d = fs.readdirSync(W).find((x) => x.startsWith(`.forking-${to}-`)); if (!d) return false;
  try { return fs.readFileSync(path.join(W, d, "world.jsonl"), "utf8").includes('"verb":"fork-copy"'); } catch { return false; } };
const hidden = (to) => fs.readdirSync(W).some((x) => x.startsWith(`.forking-${to}-`));
ok(["fl-reset", "fl-ban"].every((n) => tool(["found", n, "--owner", "Fay"]).code === 0), "(FL4/FL5 setup) found fl-reset and fl-ban, Fay owns them");
{ const P = await start({ RATE_KIB: "1000000", EIDO_METER_SCALE: "10", SERVER_OPERATORS: "local:ozzy" });
  const big = async (s) => { const out = []; for (let k = 0; k < 25; k++) { const r = await s.req("batch", { requests: Array.from({ length: 7 }, (_, i) => ({ verb: "create", args: { components: { label: `b${k}-${i}`, "example.org/note": { text: "y".repeat(60000) } } } })) });
    out.push(r.ok ? "ok" : r.refused?.code ?? "timeout"); } return out.filter((x) => x !== "ok"); };
  const fa = await sock(P.port); await fa.join("fl-reset", "Fay");
  const built4 = await big(fa);
  const k4 = fa.msgs.length; fa.raw({ type: "world-fork", to: "fl-reset-copy" }, "world-forked", 100);
  const mid4 = !!(await tryUntil("the fork of fl-reset is copying", () => copying("fl-reset-copy"), { ms: 20000, step: 5 }));
  const rs = await fa.raw({ type: "world-reset", name: "fl-reset" }, "world-reset", 5000);   // the same connection: the fork is answered when it settles, so this one isn't held up
  const ans4 = await tryUntil("the fork of fl-reset is answered", () => fa.msgs.slice(k4).find((m) => m.type === "world-forked" || (m.type === "error" && /fork|copy/i.test(m.error))), { ms: 30000, step: 50 });
  ok(!built4.length && mid4 && rs?.type === "world-reset" && ans4?.type === "error" && /reset/.test(ans4.error) && !fs.existsSync(path.join(W, "fl-reset-copy")) && !hidden("fl-reset-copy"),
    "FL4 a world reset while its fork is copying means no fork, and none is left behind", { built4, mid4, reset: rs?.type ?? rs, fork: ans4?.error ?? ans4?.type });
  fa.close();
  const fc = await sock(P.port); await fc.join("fl-ban", "Fay"); const oz = await sock(P.port); await oz.join("fl-ban", "Ozzy");
  const built5 = await big(fc);
  fc.raw({ type: "world-fork", to: "fl-ban-copy" }, "world-forked", 100);
  const mid5 = !!(await tryUntil("the fork of fl-ban is copying", () => copying("fl-ban-copy"), { ms: 20000, step: 5 }));
  const k5 = oz.msgs.length; oz.raw({ type: "server-ban", id: "Fay", reason: "FL5" }, "mod", 100);
  const banned = await tryUntil("Ozzy hears back on the ban", () => oz.msgs.slice(k5).find((m) => m.type === "mod" || m.type === "error"), { ms: 5000, step: 50 });
  const settled = await tryUntil("the fork of fl-ban settles", () => !hidden("fl-ban-copy"), { ms: 30000, step: 50 });
  ok(!built5.length && mid5 && banned?.type === "mod" && !!settled && !fs.existsSync(path.join(W, "fl-ban-copy")),
    "FL5 a server ban on the forker while the copy runs means no fork, and none is left behind", { built5, mid5, ban: banned?.text ?? banned?.error, made: fs.existsSync(path.join(W, "fl-ban-copy")) });
  fc.close(); oz.close(); P.proc.kill(); }

ann.close(); bob.close(); S.proc.kill();
done();

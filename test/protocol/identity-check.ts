// gate: lane=core timeout=210
// test/protocol/identity-check.ts — who a joiner is, against a real sequencer (security review 2026-10-06). Scratch port,
// scratch WORLDS_DIR, its own tokens.json and a test aid1 issuer; never 8968/8970. usage: bun test/protocol/identity-check.ts
//   C1  a credential proven on one join never carries to a second join on the same socket
//   C2  an aid1 credential is an agent only if its kind says agent; an enrolment's listed aid1 subject is that agent;
//       C2f (10-18 L11) a reserved name is matched folded ("Wre n", "wren." are Wren) and refused without the enrolment's proof
//   C3  SERVER_OPERATORS (or legacy WORLD_ADMIN) naming a bare display name is refused loudly, the server boots with the setup link
//       (C3b: good entries still operate; an unreadable operators file is refused, not fatal); C3m the legacy var merges, warned once
//   H1  typing someone's name doesn't kick them, take over their session, or show as them (on TRUST_NAMES a name is the
//       account: its folded twin is a takeover); a guest is named a guest
//   GN  guests typing one name back to back are each their own identity; a guest can't set @world (from the retired security-check)
//   H3  a world name nobody founded is refused, and nothing appears on disk
//   H4  a guest is never given the world's default role unless the owner opts guests in (H4g: `guests`, never above the
//       default); a door ban removes the person now; a guest's ban names the connection, so reconnecting as a fresh guest is refused
//   H5  an owner can't demote the founder; default-role can't be owner; an owner can't be banned
//   H2  rights are read by identity: a basic-role participant can't set the world; a role granted to an id is that socket's, never a name's
//   RK  owner seniority by grant: (founder, senior, junior) × (demote, re-affirm, ban), the junior refused every time
//   M2  joins at once each get their own id, and the directory file keeps every one
//   ID  one account is the same identity in every world on the authority (per-world ids, review M6, withdrawn: R 10-06)
//   TV  a tokens.json enrolment id must be ^[a-z0-9][a-z0-9_-]{0,31}$, and no other id may differ from it only in case (one id
//       on two tokens is one account); a refused one proves nobody
//   CS  two sections share these letters: a cookie upgrade to /ws from another site's page is refused (CS1–CS3, review
//       full-260 L7), and a collision's tag on a display name carries nothing of the account, the same each time (CS1)
//   NM  a typed name with markup characters is refused at the door; M3 a load note keeps nothing of the address
//   SA  stored accounts (bans, the directory, sessions) outside the account shapes are refused at boot, named, kept on disk
//   AU  POST /auth makes sessions for people only: an agent kind, a non-human: sub, a login without worlds:join|spectate refused
//   AC  one agent credential is one account at the ws join, httpCaller, provenAccount; /auth refuses it (accounts review 10-28)
//   HB  presence is keyed by identity, never a display name (pass 2 H-B): a second account asking to be "Marigold" is shown
//       with a disambiguator (pass 3 H2), and doesn't get the first one's remembered pose; the real one does
//   MA  a pose past the size cap isn't relayed or remembered; one websocket message past the cap closes the socket
//   LC  on a box with a JOIN_TOKEN, /worlds, /screenshot, /geom?world and /relay-diag need a key a join would take
//   RS  roles and moderation at the server (research roles S4): your-rights from the authority, voice-moderate as the authority's
//       identity-keyed logged mute (surviving a reconnect), a kick that lets them straight back (R 10-28), warn (RS5d: to someone absent, said undelivered) and
//       mute notices, access (listed / max with the moderator bypass); RS7 reset is the most senior owner's;
//       RS8 whisper is removed (R 10-18: refused `removed`, delivered to nobody); RS9 the ban list,
//       a guest's ban by address (a kick bars no address); RS10 speech is arrival-only: no say before you arrived reaches a non-admin by either
//       history route or the join, a moderator included; an owner who joins later reads the master log
//   GG  a guest's mute carries by hashed address to the next guest from it (R 10-07: reconnecting sheds nothing);
//       lifting it lifts the address record; a signed-in person is untouched
//   AG  @world.access.minAccountDays: a Discord account's age from its snowflake (pure), and the join gate (young human
//       refused with when they qualify, a guest refused, an enrolled agent exempt, a moderator's bypass, the range)
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { ENGINE, scratch } from "../gate/common.ts";
import { idAliases } from "../harness/id-alias.ts";
import { tryUntil, until } from "../gate/wait.ts";
import { helloOf } from "../../shared/protocol/hello.js";
const IDS = idAliases();   // R 10-17: the suite's names ride as placeholders and minted ids
import { suite } from "../gate/suite.ts";
import { startServer } from "../harness/harness.ts";

const root = scratch("identity");
const { ok, done, runs, flaky } = suite("identity-check", { quiet: true });   // runs(ids…): --only runs just the blocks holding the rows it names

// a test home-node issuer
const pair = generateKeyPairSync("ed25519");
const spki = pair.publicKey.export({ type: "spki", format: "der" }) as Buffer;
const ISSUER = `ed25519:${spki.subarray(spki.length - 32).toString("base64url")}`;
let jti = 0;
const mint = (over = {}) => { const now = Math.floor(Date.now() / 1000);
  const p = { v: 1, iss: "id.test", sub: "human:discord:1", kind: "human", name: "Someone", aud: "eidoverse", scopes: ["worlds:join"], iat: now, exp: now + 600, jti: `j${jti++}`, ...over };
  const seg = Buffer.from(JSON.stringify(p)).toString("base64url");
  return `aid1.${seg}.${cryptoSign(null, Buffer.from(`aid1.${seg}`), pair.privateKey).toString("base64url")}`; };

const W = path.join(root, "w"); fs.mkdirSync(W, { recursive: true });
const TOK = path.join(root, "tokens.json");
fs.writeFileSync(TOK, JSON.stringify({ "tok-rowan": { id: "Rowan" }, "tok-wren": { id: "Wren", subs: ["agent:wren@home.test"] }, "tok-moss": { id: "Moss" }, "tok-fern": { id: "Fern" }, "tok-sage-old": { id: "Sage" }, "tok-sage-new": { id: "Sage" }, "tok-opal": { id: "Opal" } }));
const env = (extra = {}) => ({ ...process.env, WORLDS_DIR: W, OPT_DIR: path.join(root, "opt"), SKIP_OPT_SWEEP: "1", HOST: "127.0.0.1",
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", JOIN_TOKEN: "", SERVER_OPERATORS: "", WORLD_ADMIN: "", AGENT_TOKENS_PATH: TOK, SESSIONS_PATH: path.join(root, "sessions.json"), HN_ISSUER_KEY: ISSUER, HN_ISS: "id.test", TRUST_NAMES: "1", ...extra });
const tool = (args) => { const r = Bun.spawnSync(["bun", "tools/world.ts", ...args], { cwd: ENGINE, env: env() }); return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() }; };
const start = (extra = {}) => startServer(env(extra), root, { from: 9310 });
/** A socket that can join more than once (C1 needs two joins on ONE socket). */
async function sock(port, headers = undefined) {
  const ws = headers ? new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers }) : new WebSocket(`ws://127.0.0.1:${port}/ws`); const msgs = []; let n = 0; const waiters = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); msgs.push(m); if (m.type === "reply") waiters.get(m.id)?.(m.reply); };
  let closed = null; ws.onclose = (e) => { closed = e.code; };
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const s = {
    msgs, get closed() { return closed; },
    async join(world, id, extra = {}) { const k = msgs.length; ws.send(JSON.stringify({ type: "join", hello: helloOf(), world, id, avatar: "", replica: true, ...extra }));
      await tryUntil(`${id}'s join is answered (or its socket closes)`, () => msgs.slice(k).some((m) => m.type === "snapshot" || m.type === "error") || closed != null, { ms: 3000, step: 20 });
      if (!msgs.slice(k).some((m) => m.type === "snapshot")) await tryUntil(`${id}'s refused socket closes`, () => closed != null, { ms: 2000, step: 20 });   // a refusal's close code follows its error
      return { snapshot: msgs.slice(k).find((m) => m.type === "snapshot"), errors: msgs.slice(k).filter((m) => m.type === "error").map((m) => m.error) }; },
    req: (verb, args = {}) => new Promise((res) => { const id = `r${++n}`; waiters.set(id, (r) => res(IDS.back(r))); ws.send(JSON.stringify({ type: "request", id, verb, args: IDS.out(verb, args) })); setTimeout(() => res({ ok: false, timeout: true }), 4000); }),
    raw: (m) => ws.send(JSON.stringify(m)),
    close: () => ws.close(),
  };
  return s;
}
const you = (j) => j.snapshot?.actor;

// ---- C3: a bare name in SERVER_OPERATORS (or the legacy WORLD_ADMIN) is refused loudly; the server still boots (accounts only) ----
const bootErr = (s) => (fs.existsSync(s.errPath) ? fs.readFileSync(s.errPath, "utf8") : "") + (fs.existsSync(s.logPath) ? fs.readFileSync(s.logPath, "utf8") : "");
const namesBoth = (err) => /SERVER_OPERATORS/.test(err) && /WORLD_ADMIN/.test(err) && /SERVER_OPERATORS=human:discord:/.test(err);
if (runs("C3")) for (const v of ["SERVER_OPERATORS", "WORLD_ADMIN"]) { const s = await start({ [v]: "Marigold" }); const err = bootErr(s);
  ok(!s.dead && /REFUSED: .*isn't an account/.test(err) && namesBoth(err) && /\/setup#token=/.test(err),
    `C3 ${v}=<a display name> is refused loudly, naming both variables and the exact form to write; the server still boots (no lockout) and, with no operator left, prints the setup link`, err.slice(-400));
  try { s.proc.kill(); await s.proc.exited; } catch {}
  for (const f of [s.logPath, s.errPath]) fs.rmSync(f, { force: true }); }   // it booted: its port and log name are the next start's
// C3b (review full-260 L10): the good entries still operate beside a bad one; an operators file that doesn't read is refused, not fatal
if (runs("C3b")) { const ops = (e, file = null) => { const W2 = path.join(root, `w-ops-${Math.random().toString(36).slice(2)}`); fs.mkdirSync(W2, { recursive: true }); if (file !== null) fs.writeFileSync(path.join(W2, ".operators.json"), file);
    const r = Bun.spawnSync(["bun", "-e", `const m = await import("./server/operators.ts"); console.log(JSON.stringify([...m.OPERATORS].sort()))`], { cwd: ENGINE, env: env({ WORLDS_DIR: W2, ...e }) });
    return { set: r.stdout.toString().trim().split("\n").pop(), err: r.stderr.toString(), code: r.exitCode }; };
  const mixed = ops({ SERVER_OPERATORS: "human:test:a, Marigold" }), torn = ops({ SERVER_OPERATORS: "human:test:a" }, "{ not json");
  ok(mixed.code === 0 && mixed.set === JSON.stringify(["human:test:a"]) && /REFUSED: SERVER_OPERATORS lists "Marigold"/.test(mixed.err)
    && torn.code === 0 && torn.set === JSON.stringify(["human:test:a"]) && /REFUSED .*\.operators\.json: it doesn't read/.test(torn.err),
    "C3b a bad entry beside a good one: the good one operates, the bad is refused loudly; an operators file that doesn't read is refused, not fatal", { mixed, torn }); }
// C3s (review full-260 L13): a refused session (not human:) is kept on disk, as its boot line says, until it expires
if (runs("C3s")) { const sf = path.join(root, "sessions-c3s.json"); const H = "1".repeat(64), A = "2".repeat(64);
  fs.writeFileSync(sf, JSON.stringify({ [H]: { sub: "human:test:h", name: "Hu", exp: Date.now() + 3600_000 }, [A]: { sub: "agent:token:x", name: "Ag", exp: Date.now() + 3600_000 } }), { mode: 0o600 });
  const r = Bun.spawnSync(["bun", "-e", `const m = await import("./server/auth.ts"); m.saveSessions();`], { cwd: ENGINE, env: env({ SESSIONS_PATH: sf }) });
  const said = r.stdout.toString() + r.stderr.toString(), disk = JSON.parse(fs.readFileSync(sf, "utf8"));
  ok(/1 session\(s\) refused .*kept on disk until it expires/.test(said) && disk[A]?.sub === "agent:token:x" && disk[H]?.sub === "human:test:h",
    "C3s a refused session's boot line is true: after a save it is still on disk (until it expires), proving nobody", { said: said.slice(-300), keys: Object.keys(disk).length }); }
// C3n: an empty HN_NATIVE_ORIGIN is unset, for the socket guard (auth.ts ownOrigin) and for the native pairing page, one reader for both
if (runs("C3n")) { const { ownOrigin } = await import("../../server/auth.ts"), was = process.env.HN_NATIVE_ORIGIN, req = new Request("http://self.test:8940/native/approve", { headers: { host: "self.test:8940" } });
  process.env.HN_NATIVE_ORIGIN = ""; const unset = ownOrigin(req); process.env.HN_NATIVE_ORIGIN = "https://x.test"; const set = ownOrigin(req);
  if (was === undefined) delete process.env.HN_NATIVE_ORIGIN; else process.env.HN_NATIVE_ORIGIN = was;
  ok(unset === "http://self.test:8940" && set === "https://x.test", "C3n an empty HN_NATIVE_ORIGIN means the request's own origin for the socket guard (auth.ts ownOrigin)", { unset, set });
  // a scheme-less setting ("localhost:8940") has the opaque URL origin "null", as a chrome-extension:// Origin does: ownOrigin
  // refuses it (a throw, which the socket guard reads as cross-site), so no foreign page's upgrade equals it (bot #364 finding 1)
  { const { crossSiteUpgrade } = await import("../../server/auth.ts"), ext = new Request("http://self.test:8940/ws", { headers: { host: "self.test:8940", origin: "chrome-extension://abcdefghijklmnop" } });
    process.env.HN_NATIVE_ORIGIN = "localhost:8940"; let read; try { read = ownOrigin(req); } catch (e) { read = `threw ${e.name}`; } const upgrade = crossSiteUpgrade(ext);
    if (was === undefined) delete process.env.HN_NATIVE_ORIGIN; else process.env.HN_NATIVE_ORIGIN = was;
    ok(/^threw/.test(read) && upgrade === true, "C3n a scheme-less HN_NATIVE_ORIGIN is no origin for the socket guard: ownOrigin throws and a chrome-extension:// Origin's upgrade is cross-site", { read, upgrade }); }
  const routes = fs.readFileSync(new URL("../../server/routes.ts", import.meta.url), "utf8");
  ok(/origin: ownOrigin,/.test(routes) && !/eidoverse\.animalabs\.ai/.test(fs.readFileSync(new URL("../../server/native-login.ts", import.meta.url), "utf8")),
    "C3n the native pairing page is this server's own origin too (routes pass auth.ts ownOrigin; native-login.ts names no other site): a self-hosted server never pairs on the public show's", routes.match(/origin: [^,]*,/)?.[0]); }
// C3t: auth.ts's agent-token cache keys on tokens.json AND tokens.example.json (a key the example gains is refused without a
// touch of tokens.json), and an example-key enrolment keeps its aid1 subs mapping (proven by the aid1 signature, not the key), as main mapped every subs entry
if (runs("C3t")) { const d = fs.mkdtempSync(path.join(root, "c3t-")), tp = path.join(d, "tokens.json"), ep = path.join(d, "tokens.example.json");
  fs.writeFileSync(tp, JSON.stringify({ "k-own": { id: "wren" }, "k-pub": { id: "moss", subs: ["agent:moss@home.test"] } }));
  fs.writeFileSync(ep, JSON.stringify({ "k-pub": { id: "moss" } })); fs.utimesSync(ep, 1_700_000_000, 1_700_000_000);
  const r = Bun.spawnSync(["bun", "-e", `const fs = await import("node:fs"), m = await import("./server/auth.ts"), ep = ${JSON.stringify(ep)};
    const a = m.agentTokens(), first = { own: a.byToken.get("k-own") ?? null, pub: a.byToken.get("k-pub") ?? null, sub: a.bySub.get("agent:moss@home.test") ?? null, join: m.accountOf("k-pub") };
    fs.writeFileSync(ep, JSON.stringify({ "k-pub": { id: "moss" }, "k-own": { id: "wren" } })); fs.utimesSync(ep, 1_700_000_100, 1_700_000_100);
    console.log(JSON.stringify({ first, own: m.agentTokens().byToken.get("k-own") ?? null }))`], { cwd: ENGINE, env: env({ AGENT_TOKENS_PATH: tp, MCPL_TOKENS_EXAMPLE: ep, SESSIONS_PATH: path.join(d, "s.json") }) });
  let got: any = r.stderr.toString().slice(-300); try { got = JSON.parse(r.stdout.toString().trim().split("\n").pop()!); } catch {}
  ok(got?.first?.own === "wren" && got.first.pub === null && got.first.sub === "moss", "C3t an example key proves nobody by its token, but its enrolment's aid1 subs still map to it", got);
  ok(got?.first?.join && "refused" in got.first.join, "C3t …and the join's own reading of it (auth.ts accountOf, what server.ts's join calls) refuses the example key too", got?.first?.join);
  ok(got?.own === null, "C3t a key the example file gains is refused at once: the cache keys on both files' mtimes", got); }
// C3m (R 10-27): SERVER_OPERATORS is the variable; WORLD_ADMIN is still read for one release, merged in, with one deprecation line
if (runs("C3m")) { const ops = (e) => { const r = Bun.spawnSync(["bun", "-e", `const m = await import("./server/operators.ts"); console.log(JSON.stringify([...m.OPERATORS].sort()))`],
    { cwd: ENGINE, env: env(e) }); return { set: r.stdout.toString().trim().split("\n").pop(), err: r.stderr.toString() + r.stdout.toString() }; };
  const a = ops({ SERVER_OPERATORS: "human:test:a" }), b = ops({ SERVER_OPERATORS: "human:test:a, human:test:b", WORLD_ADMIN: "human:test:c" });
  ok(a.set === JSON.stringify(["human:test:a"]) && !/deprecat/i.test(a.err), "C3m SERVER_OPERATORS alone names the operators, with no deprecation line", a);
  ok(b.set === JSON.stringify(["human:test:a", "human:test:b", "human:test:c"]), "C3m a legacy WORLD_ADMIN is merged with SERVER_OPERATORS", b);
  const s = await start({ WORLD_ADMIN: "human:test:c" }); const log = bootErr(s);
  const warns = log.split("\n").filter((l) => /WORLD_ADMIN/.test(l) && /deprecat/i.test(l));
  ok(!s.dead && warns.length === 1 && /SERVER_OPERATORS/.test(warns[0]), "C3m a server booted with WORLD_ADMIN logs one deprecation warning naming SERVER_OPERATORS", { dead: s.dead, warns });
  try { s.proc.kill(); } catch {} }

ok(tool(["found", "garden", "--owner", "Ann"]).code === 0 && tool(["found", "orchard", "--owner", "Ann"]).code === 0, "(setup) found two worlds, Ann owns both");
const srv = await start();
ok(!srv.dead, "(setup) the server is up", srv.dead ? fs.readFileSync(srv.errPath, "utf8").slice(-400) : "");

// ---- H3: no founding by joining ----
if (runs("H3")) { const g = await sock(srv.port); const j = await g.join("nowhere", "Ann");
  ok(!j.snapshot && /No accessible world named nowhere\./.test(j.errors.join(" ")) && !fs.existsSync(path.join(W, "nowhere")), "H3 joining a name nobody founded is refused; nothing is written", j.errors); g.close(); }

// ---- C1: a token's proof dies with its join ----
if (runs("C1")) { const s = await sock(srv.port);
  const a = await s.join("garden", "Rowan", { agentToken: "tok-rowan" });
  ok(!!a.snapshot && a.snapshot.you === "Rowan", "(C1 setup) Rowan joins with Rowan's enrolment token", a.errors);
  const b = await s.join("garden", "Wren");   // same socket, no token, another enrolled agent's name
  ok(!b.snapshot && /reserved agent name/.test(b.errors.join(" ")), "C1 a second join on the same socket can't wear another agent's name (refused as reserved, not as a timeout)", b.errors);
  s.close(); }
if (runs("C1")) { const s = await sock(srv.port);   // the review's exploit: an UNenrolled aid1 agent's proof reused to become another name
  const a = await s.join("garden", "x", { agentToken: mint({ kind: "agent", name: "Moth", sub: "agent:moth@home.test" }) });
  const b = await s.join("garden", "Lark");
  ok(!!a.snapshot && !b.snapshot && /already joined as someone else/.test(b.errors.join(" ")), "C1 a proven aid1 agent can't rejoin on its socket as another (unenrolled) name and keep the proof (the socket's identity pin says so)", [a.snapshot?.you, b.snapshot?.you, b.errors]);
  s.close(); }
if (runs("C1")) { const s = await sock(srv.port);   // and the other way: a guest socket can't later become an agent without a NEW socket
  await s.join("garden", "drifter");
  const b = await s.join("garden", "Rowan", { agentToken: "tok-rowan" });
  ok(!b.snapshot && /already joined as someone else/.test(b.errors.join(" ")), "C1 a socket's identity is fixed at its first join (reconnect to be someone else)", b.errors);
  s.close(); }

// ---- C2: aid1 agents ----
if (runs("C2")) { const h = await sock(srv.port); const j = await h.join("garden", "fable", { agentToken: mint({ kind: "human", name: "Fable", sub: "human:discord:77" }) });
  ok(!j.snapshot && /isn't an agent's/.test(j.errors.join(" ")), "C2 a HUMAN's aid1 credential presented as an agent token is refused", j.errors); h.close(); }
if (runs("C2")) { const a1 = await sock(srv.port); const j1 = await a1.join("garden", "x", { agentToken: mint({ kind: "agent", name: "Wren", sub: "agent:wren@home.test" }) });
  const t1 = await sock(srv.port); const j2 = await t1.join("orchard", "Wren", { agentToken: "tok-wren" });
  ok(j1.snapshot?.you === "Wren", "C2 an aid1 agent whose subject an enrolment lists IS that enrolled agent (named by the enrolment)", [j1.snapshot?.you, j1.errors]);
  ok(j2.snapshot?.you === "Wren" && !!you(j1) && you(j2) === you(j1), "C2 …the same identity its enrolment token wears (the two doors are one Wren)", [j2.snapshot?.you, you(j2), you(j1), j2.errors]);
  const imp = await sock(srv.port); const j3 = await imp.join("garden", "x", { agentToken: mint({ kind: "agent", name: "Wren", sub: "agent:wren@elsewhere.test" }) });
  ok(j3.snapshot ? (j3.snapshot.you !== "Wren" && you(j3) !== you(j1)) : /reserved agent name/.test(j3.errors.join(" ")), "C2 another aid1 agent whose NAME slugs to an enrolled agent's isn't them (refused as reserved, or its own identity)", [j3.snapshot?.you, j3.errors]);
  a1.close(); t1.close(); imp.close(); }
// C2f (security review 10-18 L11): a reserved name is matched FOLDED, as display collisions are: "Wre n" and "wren." are Wren
if (runs("C2f")) { const out = [];
  for (const typed of ["Wre n", "wren.", "WREN", "W r e n"]) { const s = await sock(srv.port); const j = await s.join("orchard", typed, {}); out.push([typed, j.errors, s.closed, !!j.snapshot]); s.close(); }
  ok(out.every(([, errs, closed, got]) => !got && closed === 4004 && errs.some((e) => /reserved agent name/.test(e))), "C2f a reserved agent name folded (spaces, punctuation, case) is refused to anyone without that enrolment's proof", out); }

// ---- H1: names aren't identities ----
if (runs("H1")) { const ann = await sock(srv.port); const ja = await ann.join("garden", "Ann");   // TRUST_NAMES: local:ann, the founder
  const fake = await sock(srv.port); const jf = await fake.join("garden", "Ann​");   // zero-width trick
  await tryUntil("Ann's stale session is closed by the takeover", () => ann.closed != null, { ms: 3000, step: 20 });
  // on a private TRUST_NAMES server a typed name IS the account (local:ann): the zero-width trick folds away, so this is Ann's
  // own session again, replacing her stale one (a reconnect) — same account, same identity
  ok(jf.snapshot?.you === "Ann" && you(jf) === you(ja) && ann.closed === 4002, "H1 'Ann\\u200B' folds to Ann: on a TRUST_NAMES server that's her own account, so it's her reconnect (takeover)", [jf.snapshot?.you, ann.closed]);
  ann.close(); fake.close(); }

const S2 = await start({ TRUST_NAMES: "" });   // the public door: typed names are no account
if (runs("H1")) { const ann = await sock(S2.port); const ja = await ann.join("garden", "Ann", { agentToken: mint({ kind: "agent", sub: "agent:ann@home.test", name: "Annbot" }) });
  const g = await sock(S2.port); const jg = await g.join("garden", "Annbot");
  await ann.req("help");   // a reply on Ann's own socket: a kick from the guest's join would have closed it first
  ok(ann.closed == null && jg.snapshot && /\(guest\)/.test(jg.snapshot.you) && you(jg) !== you(ja), "H1 a guest typing a present agent's name is a separate guest, shown as one; nobody is kicked", [jg.snapshot?.you, ann.closed]);
  ann.close(); g.close(); }
// GN (from security-check H1, H2, M2, retired): guests typing one name in quick succession are each their own identity, nobody kicked; a guest can't set @world
if (runs()) { const gs = []; for (let i = 0; i < 5; i++) { const g = await sock(S2.port); gs.push([g, await g.join("garden", "Guest")]); }
  const sky = await gs[0][0].req("set", { id: "@world", component: "sky", value: { hours: 18 } }), ids = gs.map(([, j]) => you(j));   // the reply comes after any kick the joins set off
  ok(ids.every(Boolean) && new Set(ids).size === 5 && gs.every(([g]) => g.closed == null) && sky.refused?.code === "rights",
    "GN five guests typing one name back to back: five identities, none kicked; a guest's set of @world is refused (rights)", { ids, closed: gs.map(([g]) => g.closed), sky: sky.refused ?? sky });
  for (const [g] of gs) g.close(); }

// ---- H4 / H5 on the public door ----
if (runs("H4", "H2", "H4g", "T1c", "H5", "H4p", "H4p2")) { // the founder (local:ann) can't reach the public door; make a world whose owner is an agent account we can prove
  const fo = tool(["found", "meadow", "--owner", "agent:token:rowan"]);
  ok(fo.code === 0, "(H setup) found meadow owned by the Rowan enrolment", fo.out);
  const S3 = await start({ TRUST_NAMES: "", VOICE_TRANSPORT: "sfu" });   // voice on: the voice-moderate gate is tested here
  const own = await sock(S3.port); const jo = await own.join("meadow", "Rowan", { agentToken: "tok-rowan" });
  ok(jo.snapshot?.yourRights?.role === "owner", "(H setup) Rowan owns meadow", jo.snapshot?.yourRights);
  { const q = await sock(S2.port), jq = await q.join("garden", "wisp"); q.close();
    ok(jo.snapshot?.voice === true && jq.snapshot?.voice === false, "the join says whether this server carries voice", { on: jo.snapshot?.voice, off: jq.snapshot?.voice, errors: jq.errors }); }
  ok((await own.req("set", { id: "@world", component: "default-role", value: { role: "builder" } })).ok, "(H setup) meadow's default role: builder");
  const g = await sock(S3.port); const jg = await g.join("meadow", "drifter");
  ok(jg.snapshot?.yourRights?.role === "basic" && (await g.req("create", { id: "box1", model: "crate" })).refused?.code === "rights", "H4 a guest is never given the default role: the basic role, and refused a build", jg.snapshot?.yourRights);
  { const sky = await g.req("set", { id: "@world", component: "sky", value: { hours: 18 } });
    ok(sky.refused?.code === "rights", "H2 a basic-role participant can't set a world property (rights read by identity)", sky); }
  const wren = await sock(S3.port); const jw = await wren.join("meadow", "Wren", { agentToken: "tok-wren" });
  ok(jw.snapshot?.yourRights?.role === "builder", "H4 …while a proven account does get it (builder)", jw.snapshot?.yourRights);
  // …unless the world's owner opts guests in (R 10-06: whether strangers without an account may build is the world's
  // choice; the Commons does). Explicit, default off, and never above the world's default role.
  ok((await own.req("set", { id: "@world", component: "default-role", value: { role: "basic", guests: "builder" } })).refused?.code === "shape", "H4g guests can't be given more than everyone else (guests ≤ the default role)");
  ok((await own.req("set", { id: "@world", component: "default-role", value: { role: "builder", guests: "builder" } })).ok, "(H4g setup) meadow lets guests build");
  { const g2 = await sock(S3.port); const jg2 = await g2.join("meadow", "drifter2");
    const made = await g2.req("create", { id: "guestbox", model: "crate_large_red.glb" });
    ok(jg2.snapshot?.yourRights?.role === "builder" && made.ok, "H4g …and a guest arriving now is a builder, and can build", [jg2.snapshot?.yourRights, made.refused]);
    g2.close(); }
  ok((await own.req("set", { id: "@world", component: "default-role", value: { role: "builder" } })).ok, "(H4g teardown) back to guests at the basic role");
  { const rb = await own.req("set", { id: "@world", component: "roles:bob", value: { role: "builder" } });
    ok(rb.refused?.code === "shape" && /identity/.test(rb.refused.reason ?? ""), "T1c roles:<key> must be someone the directory knows (roles:bob matched nobody, silently)", rb.refused);
    ok((await own.req("set", { id: "@world", component: `roles:${jw.snapshot.actor}`, value: { role: "builder" } })).ok, "T1c …a known person's identity is taken"); }
  // H5: default-role owner refused; a junior owner can't demote the founder; owners can't be banned
  ok((await own.req("set", { id: "@world", component: "default-role", value: { role: "owner" } })).refused?.code === "shape", "H5 default-role can't be owner");
  ok((await own.req("set", { id: "@world", component: `roles:${you(jw)}`, value: { role: "owner" } })).ok, "(H5 setup) Rowan makes Wren an owner");
  const demote = await wren.req("set", { id: "@world", component: `roles:${you(jo)}`, value: { role: "basic" } });
  ok(demote.refused?.code === "rights" && /longer than you/.test(demote.refused.reason), "H5 the junior owner can't demote the founder", demote.refused);
  ok((await wren.req("ban", { who: you(jo) })).refused?.code === "rights", "H5 an owner can't be banned");
  ok((await own.req("set", { id: "@world", component: `roles:${you(jw)}`, value: { role: "builder" } })).ok, "H5 …but the senior owner can demote the junior one");
  // H4p: a guest's ban whose address record can't be written is still acked, and the reply and the moderated
  // line SAY it isn't persisted (it ends at restart) — never a silent evaporation. The file is made a directory, which no write can replace.
  { const BANS = path.join(W, ".bans.json"); fs.rmSync(BANS, { force: true }); fs.mkdirSync(BANS);
    const g4 = await sock(S3.port); const jg4 = await g4.join("meadow", "drifter-p"); const k = wren.msgs.length, kOwn = own.msgs.length;
    const bp = await own.req("ban", { who: you(jg4), reason: "test" });
    const line = (await tryUntil("the moderated ban line", () => wren.msgs.slice(k).find((m) => m.type === "moderated" && m.verb === "ban")?.text)) ?? "";
    await tryUntil("the banned guest closed", () => g4.closed != null);
    fs.rmSync(BANS, { recursive: true, force: true }); const lift = await own.req("unban", { who: you(jg4) });   // lifted again: H4 below bans exactly one
    ok(bp.ok && lift.ok && /NOT persisted: .*ends at restart/.test(bp.warning ?? "") && /NOT persisted/.test(line) && g4.closed != null,
      "H4p a guest's ban whose address file can't be written is acked with warning: NOT persisted, and bystanders' moderated line says so", [bp, line]);
    const mine = own.msgs.slice(kOwn).find((m) => m.type === "moderated" && m.verb === "ban")?.text ?? null;
    ok(mine && !/NOT persisted/.test(mine), "H4p2 the moderator's own moderated line carries no warning: the reply said it once", [mine]); }
  // H4: a door ban removes the guest now, and the guest's reconnect is refused
  const ban = await own.req("ban", { who: you(jg), reason: "test" });
  await tryUntil("the banned guest is told and closed", () => g.closed != null && g.msgs.some((m) => m.type === "error" && /banned/.test(m.error ?? "")), { ms: 3000, step: 20 });
  ok(ban.ok && g.closed != null && g.msgs.some((m) => m.type === "error" && /banned/.test(m.error ?? "")), "H4 a door ban removes the banned guest at once, telling it on its open socket", [ban, g.closed, g.msgs.filter((m) => m.type === "error")]);
  const again = await sock(S3.port); const ja2 = await again.join("meadow", "someone-new");
  ok(!ja2.snapshot && /banned/.test(ja2.errors.join(" ")), "H4 the banned guest reconnecting as a fresh guest is refused (their connection is named)", ja2.errors);
  // world-bans reads the authority's moderation record
  { const k = own.msgs.length; own.raw({ type: "world-bans" });
    const t = (await tryUntil("the ban list", () => own.msgs.slice(k).find((m) => m.type === "mod")?.text, { ms: 3000, step: 20 })) ?? "";
    ok(/banned from "meadow" \(1\)/.test(t) && /test/.test(t), "world-bans lists the authority's bans (who, and why)", t); }
  // a live drag is presence gated on the AUTHORITY's role for the person's directory identity.
  // Proven accounts only here: this world now bans every guest from this address (H4 above)
  { const moss = await sock(S3.port); const jm = await moss.join("meadow", "Moss", { agentToken: "tok-moss" });
    await own.req("set", { id: "@world", component: `roles:${you(jm)}`, value: { role: "basic" } });
    const x = (await own.req("create", { components: { mesh: { shape: "box", size: [1, 1, 1] } }, place: { at: [0, 0] } })).refs?.[0]?.id;   // a drag of nothing goes to nobody
    const k = own.msgs.length;
    moss.raw({ type: "drag", id: x, pos: [1, 0, 1] }); await moss.req("help");   // Moss's drag is handled before this reply
    wren.raw({ type: "drag", id: x, pos: [2, 0, 2] });
    await tryUntil("Wren's drag reaches Rowan", () => own.msgs.slice(k).some((m) => m.type === "drag" && m.pos?.[0] === 2), { ms: 3000, step: 20 });
    const drags = own.msgs.slice(k).filter((m) => m.type === "drag").map((m) => m.pos[0]);
    ok(!!jm.snapshot && JSON.stringify(drags) === "[2]", "a basic-role participant's live drag isn't relayed; a builder's is (the authority's role for their identity)", [drags, jm.errors]);
    moss.close(); }
  // muting someone for EVERYONE needs the mute permission, read from the authority's role (here only the owner holds it;
  // RS2: a moderator does too). A listed participant with the basic role and an unlisted stranger (meadow's newcomer role, builder) both try; the
  // owner's own unmute is the control that the gate is reachable at all.
  { const fern = await sock(S3.port); const jf = await fern.join("meadow", "Fern", { agentToken: "tok-fern" });
    const vis = await sock(S3.port); const jv = await vis.join("meadow", "Moss", { agentToken: "tok-moss" });
    const k = own.msgs.length;
    const kf = fern.msgs.length, kv = vis.msgs.length;
    fern.raw({ type: "voice-moderate", id: "Wren", muted: true }); vis.raw({ type: "voice-moderate", id: "Wren", muted: true });
    await tryUntil("both refusals are answered", () => fern.msgs.slice(kf).some((m) => m.type === "error") && vis.msgs.slice(kv).some((m) => m.type === "error"), { ms: 5000, step: 20 });
    const byOthers = own.msgs.slice(k).filter((m) => m.type === "voice-moderated").map((m) => m.by);
    const why = (sk, k0) => sk.msgs.slice(k0).find((m) => m.type === "error")?.error ?? null;   // the refusal's cause, not just any error
    const refusals = [why(fern, kf), why(vis, kv)];
    own.raw({ type: "voice-moderate", id: "Wren", muted: false });
    const owners = () => own.msgs.slice(k).filter((m) => m.type === "voice-moderated").map((m) => m.by);
    await tryUntil("the owner's voice-moderated", () => owners().length > 0, { ms: 5000 });   // the owner's reply, not a fixed pause
    const all = owners();
    ok(jf.snapshot?.yourRights?.role === "builder" && jv.snapshot?.yourRights?.role === "basic" && byOthers.length === 0 && all.length === 1
      && /^muting someone needs mute; you hold the builder role/.test(refusals[0] ?? "") && /^muting someone needs mute; you hold the basic role/.test(refusals[1] ?? ""),
      "voice-moderate (mute for everyone) needs the mute permission (an owner has it): a stranger (a builder, meadow's newcomer role) and a basic-role participant are refused for it, the owner isn't", [jf.snapshot?.yourRights?.role, jv.snapshot?.yourRights?.role, all, refusals]);
    await own.req("set", { id: "@world", component: "default-role", value: { role: "builder" } });
    fern.close(); vis.close(); }
  const elsewhere = await sock(S3.port); const je = await elsewhere.join("garden", "someone-new");
  ok(!!je.snapshot, "H4 …in that world only", je.errors);
  for (const s of [own, wren, again, elsewhere]) s.close(); S3.proc.kill(); }

// ---- RS: roles and moderation at the server (research roles S4) ----
if (runs("RS1", "RS2", "RS2b", "RS2c", "RS3", "RS5", "RS5c", "RS5b", "RS5d", "RS6", "RS7", "RS8", "RS9", "RS10", "RS10b", "RS10c")) { ok(tool(["found", "heath", "--owner", "agent:token:rowan"]).code === 0, "(RS setup) found heath owned by the Rowan enrolment");
  const S4 = await start({ TRUST_NAMES: "", VOICE_TRANSPORT: "sfu", SERVER_OPERATORS: "agent:token:opal" });
  const own = await sock(S4.port); const jo = await own.join("heath", "Rowan", { agentToken: "tok-rowan" });
  const fern = await sock(S4.port); const jf = await fern.join("heath", "Fern", { agentToken: "tok-fern" });
  const wren = await sock(S4.port); const jw = await wren.join("heath", "Wren", { agentToken: "tok-wren" });
  const moss = await sock(S4.port); const jm = await moss.join("heath", "Moss", { agentToken: "tok-moss" });
  await own.req("set", { id: "@world", component: `roles:${you(jf)}`, value: { role: "moderator" } });
  await own.req("set", { id: "@world", component: `roles:${you(jw)}`, value: { role: "builder" } });
  await own.req("set", { id: "@world", component: "default-role", value: { role: "builder", can: { generate: true } } });
  const rightsOf = (sock) => [...sock.msgs].reverse().find((m) => m.type === "your-rights")?.rights;
  await tryUntil("the new rights reach Fern and Moss", () => rightsOf(fern)?.role === "moderator" && rightsOf(moss)?.gen === true, { ms: 5000, step: 20 });
  // RS1: your-rights is the authority's {role, rank, permissions}; the v1 rightsOf merge is gone (a Commons-like stranger builds and generates)
  { const r = (sock) => [...sock.msgs].reverse().find((m) => m.type === "your-rights")?.rights;
    const or = jo.snapshot?.yourRights, fr = r(fern), mr = r(moss);
    ok(or?.rank === 255 && or.permissions?.includes("ban") && or.permissions?.includes("fly") && fr?.role === "moderator" && fr.rank === 200 && fr.permissions?.includes("mute")
      && mr?.role === "builder" && mr.permissions?.includes("build") && mr.permissions?.includes("generate") && mr.gen === true && !mr.permissions?.includes("mute"),
      "RS1 your-rights comes from the authority: owner 255 with every permission; moderator 200 with mute; a stranger under default-role {builder, can: {generate}} builds and generates", [or, fr, mr]); }
  // RS2: voice-moderate is the authority's identity-keyed, logged mute; a name nobody present answers to mutes nobody
  { const k = own.msgs.length, kf = fern.msgs.length;
    fern.raw({ type: "voice-moderate", id: "Nobody", muted: true });
    const none = !!(await tryUntil("fern's mute of a name nobody answers to is refused", () => fern.msgs.slice(kf).some((m) => m.type === "error" && /nobody here/.test(m.error)), { ms: 5000 }));
    fern.raw({ type: "voice-moderate", id: "Moss", muted: true, minutes: 30 });
    const note = await tryUntil("the owner hears fern's voice-moderated", () => own.msgs.slice(k).find((m) => m.type === "voice-moderated"), { ms: 5000 });   // sent after requestAs resolves (server.ts voice-moderate), so wait on it, not 400 ms
    const log = await fern.req("modlog", { who: you(jm) });
    const diag = await (await fetch(`http://127.0.0.1:${S4.port}/relay-diag?world=heath`)).json();
    ok(none && note?.actorId === you(jm) && note.muted === true && log.ok && log.records?.[0]?.verb === "mute" && log.records[0].who === you(jm) && JSON.stringify(log.records[0].channels) === '["voice"]'
      && (diag.moderatorMuted ?? []).includes("Moss"), "RS2 voice-moderate mutes the IDENTITY standing there (logged in the moderator log, applied at the SFU); a name nobody here answers to mutes nobody",
      [none, note, log.records?.[0], diag.moderatorMuted]);
    // …and it survives a reconnect (re-applied on join, keyed on the identity)
    moss.close();
    const diag1 = (await tryUntil("Moss's mute is released at the SFU while they're gone", async () => { const d = await (await fetch(`http://127.0.0.1:${S4.port}/relay-diag?world=heath`)).json(); return (d.moderatorMuted ?? []).includes("Moss") ? null : d; }, { ms: 6000 })) ?? { moderatorMuted: ["Moss"] };
    const m2 = await sock(S4.port); const jm2 = await m2.join("heath", "Moss", { agentToken: "tok-moss" });   // join, the relay-credential mint and the 2 s sweep each re-apply it
    const diag2 = await (await fetch(`http://127.0.0.1:${S4.port}/relay-diag?world=heath`)).json();
    ok(jm2.snapshot?.yourRights?.muted?.channels?.includes("voice") && !(diag1.moderatorMuted ?? []).includes("Moss") && (diag2.moderatorMuted ?? []).includes("Moss"),
      "RS2 a voice mute survives a reconnect: released from the display id while they're gone, re-applied the moment they join, and the person is told", [jm2.snapshot?.yourRights, diag1.moderatorMuted, diag2.moderatorMuted]);
    // …and asking for a fresh relay leg keeps it (review of #260): the mint resets the id's mute at the SFU, and the
    // sweep applies the sanctions in force to the new leg
    const kc = m2.msgs.length; m2.raw({ type: "relay-cred" });
    const gotCred = !!(await tryUntil("Moss's fresh relay credential", () => m2.msgs.slice(kc).some((m) => m.type === "relay-cred"), { ms: 5000, step: 20 }));
    // muted again BEFORE the credential is answered: the mint resets the id and its own sweep re-applies what is in force
    // (server.ts relay-cred), so read at once; waiting out the 2 s sweep tick would pass with the mint's sweep gone (G4-147)
    const diag3 = await (await fetch(`http://127.0.0.1:${S4.port}/relay-diag?world=heath`)).json();
    ok(gotCred && (diag3.moderatorMuted ?? []).includes("Moss"), "RS2b a muted person who asks for a fresh relay credential is still muted at the SFU, from the moment it's answered", [gotCred, diag3.moderatorMuted]);
    // a builder (no mute permission) can't, and an unmute by the moderator lifts it at the SFU
    const kw = wren.msgs.length; wren.raw({ type: "voice-moderate", id: "Moss", muted: false });
    const wrenErr = await tryUntil("wren's unmute is answered with an error", () => wren.msgs.slice(kw).find((m) => m.type === "error"), { ms: 5000 });   // the refusal, not a 300 ms guess
    const still = (await (await fetch(`http://127.0.0.1:${S4.port}/relay-diag?world=heath`)).json()).moderatorMuted ?? [];
    fern.raw({ type: "voice-moderate", id: "Moss", muted: false });
    const after = (await tryUntil("the moderator's unmute reaches the SFU", async () => { const m = (await (await fetch(`http://127.0.0.1:${S4.port}/relay-diag?world=heath`)).json()).moderatorMuted ?? []; return m.includes("Moss") ? null : m; }, { ms: 5000 })) ?? ["Moss"];
    ok(!!wrenErr && still.includes("Moss") && !after.includes("Moss"), "RS2 a builder's voice-moderate is refused (needs mute, told in an error); the moderator's unmute lifts it", [wrenErr, still, after]);
    // RS2c (#349): rights re-sent by a role change agree with the SFU. A timed voice mute ends by the clock, and the 2 s
    // sweep is what lifts it at the SFU; a role change landing between the two used to tell the person "unmuted" while
    // ingress still dropped them (their glyph gold, nothing heard). The role change now runs the sweep first.
    { const diagMuted = async () => ((await (await fetch(`http://127.0.0.1:${S4.port}/relay-diag?world=heath`)).json()).moderatorMuted ?? []);
      // the 2 s sanctions sweep's run count (GET /tick): an attempt counts only if no sweep ran between the expiry and the
      // asserts, so the role change alone is what had to release the SFU
      const sweeps = async () => ((await (await fetch(`http://127.0.0.1:${S4.port}/tick`)).json()).systems ?? []).find((x) => x.name === "sanctions")?.runs ?? -1;
      let clean = null; const tries = [];
      for (let attempt = 1; attempt <= 6 && !clean; attempt++) {
        fern.raw({ type: "voice-moderate", id: "Moss", muted: true, minutes: 0.05 });   // 3 s
        const until = await tryUntil("Moss's 3 s mute reaches him and the SFU", async () => {
          const r = [...m2.msgs].reverse().find((m) => m.type === "your-rights")?.rights;
          return r?.muted?.channels?.includes("voice") && (await diagMuted()).includes("Moss") ? r.muted.until : null; }, { ms: 5000, step: 20 });
        await tryUntil("the mute has ended by the clock", () => typeof until === "number" && Date.now() > until + 20, { ms: 6000, step: 5 });
        const r0 = await sweeps(), stillHeld = (await diagMuted()).includes("Moss");
        const kr = m2.msgs.length;
        await own.req("set", { id: "@world", component: `roles:${you(jw)}`, value: { role: "basic" } });
        const told = await tryUntil("Moss is re-sent his rights, unmuted", () => m2.msgs.slice(kr).find((m) => m.type === "your-rights" && !m.rights?.muted), { ms: 5000, step: 5 });
        const atSfu = await diagMuted();
        const r1 = await sweeps();
        await own.req("set", { id: "@world", component: `roles:${you(jw)}`, value: { role: "builder" } });
        tries.push({ attempt, r0, r1, stillHeld, told: !!told, atSfu });
        if (stillHeld && r1 === r0) clean = { told, atSfu };   // the race was live, and the sweep stayed out of it
        else await tryUntil("the SFU lets Moss go before the next attempt", async () => !(await diagMuted()).includes("Moss"), { ms: 5000 });
      }
      if (clean && tries.length > 1) flaky("RS2c", "2s sanctions sweep intervened", tries.length);
      ok(!!clean && !!clean.told && !clean.atSfu.includes("Moss"),
        "RS2c rights re-sent by a role change after a timed voice mute ends agree with the SFU (the sweep runs first: told unmuted means unmuted), on a run the 2 s sweep stayed out of",
        tries); }
    // RS3 (R 10-28, conventional): a kick removes them now and they may come straight back; a kick with a length is refused
    const timed = await fern.req("kick", { who: you(jm2), minutes: 5 });
    const kk = await fern.req("kick", { who: you(jm2), reason: "cool off" });
    await tryUntil("the kicked socket is told and closed", () => m2.closed != null && m2.msgs.some((m) => m.type === "error" && /removed from/.test(m.error ?? "")), { ms: 3000, step: 20 });
    const said = m2.msgs.find((m) => m.type === "error" && /removed from/.test(m.error ?? ""));
    const m4 = await sock(S4.port); const jm4 = await m4.join("heath", "Moss", { agentToken: "tok-moss" });
    ok(timed.ok === false && timed.refused?.code === "shape" && /ban/.test(timed.refused?.fix ?? "") && kk.ok && m2.closed === 4006 && !!said && !said.until && /may come back/.test(said.error) && !!jm4.snapshot,
      "RS3 a kick: removed now (4006, no until) and back at once; a kick with minutes is refused, pointing at ban", [timed.refused, kk, m2.closed, said, jm4.errors]);
    // RS4 RETIRED (R 10-20: ghost removed). Its setup stays: RS10 reads back the line said here, RS5 uses the rejoin
    await own.req("say", { text: "the secret word is heron" });
    const rejoin = await sock(S4.port); const jr = await rejoin.join("heath", "Moss", { agentToken: "tok-moss" });
    // RS5: warn reaches its person as a notice; a mute is told to its person and the muted badge set goes to everyone
    const wn = await fern.req("warn", { who: you(jm4), reason: "keep it kind" });
    await tryUntil("the warning reaches Moss", () => rejoin.msgs.some((m) => m.type === "warned" && m.reason === "keep it kind"), { ms: 3000, step: 20 });
    const mt = await fern.req("mute", { who: you(jw), minutes: 10, channels: ["chat"] });
    await tryUntil("the mute is told to Wren and to Rowan's badges", () => wren.msgs.some((m) => m.type === "moderated" && m.verb === "mute" && m.you) && own.msgs.some((m) => m.type === "mod-state" && m.muted?.[you(jw)]), { ms: 5000, step: 20 });
    ok(wn.ok && rejoin.msgs.some((m) => m.type === "warned" && m.reason === "keep it kind") && mt.ok && wren.msgs.some((m) => m.type === "moderated" && m.verb === "mute" && m.you)
      && own.msgs.some((m) => m.type === "mod-state" && m.muted?.[you(jw)]), "RS5 a warning reaches its person; a mute is told to its person and to everyone's badges (mod-state)", [wn.ok, mt.ok]);
    // RS5c: a muted person's speech bubble (caption: presence, never logged) reaches nobody; an unmuted one's does (the control)
    { const k = own.msgs.length; wren.raw({ type: "caption", text: "muted words", utt: 1 });
      await wren.req("whois", { id: you(jw) });   // her own socket's barrier: a reply to it means the server handled the caption before it
      fern.raw({ type: "caption", text: "free words", utt: 1 });
      fern.raw({ type: "caption", text: "free words, again", utt: 2 });   // two control round-trips after the muted one: it would have landed by then
      await tryUntil("the control captions reach Rowan", () => own.msgs.slice(k).some((m) => m.type === "caption" && m.text === "free words, again"), { ms: 3000 });
      const caps = own.msgs.slice(k).filter((m) => m.type === "caption").map((m) => m.text);
      ok(caps.includes("free words") && !caps.includes("muted words"), "RS5c a muted person's caption reaches nobody; the moderator's own still does", caps); }
    // RS5b: the warning's moderator is told it went (as a mute or kick tells them), and no bystander is
    const toldWarn = (x: { msgs: any[] }) => x.msgs.filter((m) => m.type === "moderated" && m.verb === "warn");
    ok(wn.ok && toldWarn(fern).length === 1 && /warned ⟨Moss⟩/.test(toldWarn(fern)[0].text ?? "") && toldWarn(own).length === 0 && toldWarn(rejoin).length === 0,
      "RS5b the moderator's /warn is confirmed to the moderator alone", [toldWarn(fern), toldWarn(own).length, toldWarn(rejoin).length]);
    { const k = fern.msgs.length; const wa = await fern.req("warn", { who: "u-nobody-here", reason: "for the record" });
      const line = await tryUntil("the absent warning's line reaches its moderator", () => fern.msgs.slice(k).find((m) => m.type === "moderated" && m.verb === "warn"), { ms: 3000, step: 20 });
      ok(wa.ok && /offline; saved to mod log only/.test(line?.text ?? "") && !/offline; saved to mod log only/.test(toldWarn(fern)[0].text ?? ""),
        "RS5d a /warn for someone absent is confirmed as offline, saved to the mod log only; one for someone present isn't", [wa, line, toldWarn(fern)[0]]); }
    // RS6: access: 'listed' admits only people with a role here; a moderator gets in past max
    await own.req("set", { id: "@world", component: "access", value: { join: "listed" } });
    const st = await sock(S4.port); const js = await st.join("heath", "Stranger", { agentToken: mint({ kind: "agent", name: "Stranger", sub: "agent:stranger@home.test" }) });
    await own.req("set", { id: "@world", component: "access", value: { join: "anyone", max: 1 } });
    const fz = await sock(S4.port); const jfz = await fz.join("heath", "Fern", { agentToken: "tok-fern" });
    const full = await sock(S4.port); const jfull = await full.join("heath", "Other", { agentToken: mint({ kind: "agent", name: "Other", sub: "agent:other@home.test" }) });
    await own.req("delete", { id: "@world", component: "access" });
    // the words (upstream #258's decision 4; §F F-3): to someone the world doesn't show itself to, it answers as no world at all
    ok(!js.snapshot && /No accessible world named heath\./.test(js.errors.join(" ")) && !!jfz.snapshot && !jfull.snapshot && /full/.test(jfull.errors.join(" ")),
      "RS6 access: 'listed' refuses someone with no role here; past max a moderator still gets in, a stranger doesn't", [js.errors, !!jfz.snapshot, jfull.errors]);
    for (const x of [st, fz, full, rejoin]) x.close(); }
  // RS7 (review 10-06): erasing is the most senior owner's
  { await own.req("set", { id: "@world", component: `roles:${you(jw)}`, value: { role: "owner" } });
    const k = wren.msgs.length; wren.raw({ type: "world-reset", name: "heath" });
    const junior = await tryUntil("the reset is answered", () => wren.msgs.slice(k).find((m) => m.type === "error" || m.type === "world-reset"), { ms: 3000, step: 20 });
    ok(junior?.type === "error" && /most senior/.test(junior.error), "RS7 a junior owner can't erase the world (the most senior owner's act)", junior); }
  // RS8: whisper was removed (R 10-18): the ws message is refused in the registry's words (`removed`) and reaches nobody,
  // held for nobody; the authority's request of that name is refused `removed` too, never as an unknown verb
  { const vy = await sock(S4.port); const jv = await vy.join("heath", "Vole", { agentToken: mint({ kind: "agent", name: "Vole", sub: "agent:vole@home.test" }) });
    const mo = await sock(S4.port); const jm = await mo.join("heath", "Fern", { agentToken: "tok-fern" });   // Fern: still a moderator
    const k = vy.msgs.length; vy.raw({ type: "whisper", to: "Fern", text: "why was I muted?" });
    const vyRef = await tryUntil("the whisper's refusal", () => vy.msgs.slice(k).find((m) => m.type === "error" && m.about === "whisper"), { ms: 3000, step: 20 });
    const rq = await vy.req("whisper", { to: "Fern", text: "psst" });
    const fernGot = mo.msgs.some((m) => m.type === "whisper" || JSON.stringify(m).includes("why was I muted") || JSON.stringify(m).includes("psst"));
    ok(vyRef?.refused?.code === "removed" && /removed/.test(vyRef?.error ?? "") && rq.ok === false && rq.refused?.code === "removed" && !fernGot,
      "RS8 whisper is removed: the message is refused as `removed` in words, the request of that name likewise, and nothing reaches the person named", [vyRef, rq.refused, fernGot]);
    // RS9 (review 10-07): a basic-role participant can't read the ban list; a guest's ban holds against a fresh guest connection, a kick doesn't (R 10-28)
    const gv = await sock(S4.port); const jg = await gv.join("heath", "visitor-x");   // a guest (no account on this server)
    const kb = gv.msgs.length; gv.raw({ type: "world-bans" });
    const visBans = (await tryUntil("the guest's ban-list ask is answered", () => gv.msgs.slice(kb).find((m) => m.type === "error" || m.type === "mod"), { ms: 3000, step: 20 }))?.error ?? "";   // a refusal, not a mod result (review of #260, server I33)
    const kk = await own.req("kick", { who: you(jg) }); await tryUntil("the kicked guest is closed", () => gv.closed != null, { ms: 3000, step: 20 });
    const g2 = await sock(S4.port); const jg2 = await g2.join("heath", "visitor-y");
    const bb = await own.req("ban", { who: you(jg2), days: 1 }); await tryUntil("the banned guest is closed", () => g2.closed != null, { ms: 3000, step: 20 });
    const g3 = await sock(S4.port); const jg3 = await g3.join("heath", "visitor-z");
    ok(/moderation power/.test(visBans) && kk.ok && !!jg2.snapshot && bb.ok && !jg3.snapshot && /banned/.test(jg3.errors.join(" ")),
      "RS9 the ban list is for moderators; after a guest's kick a fresh guest from the address gets in, after a guest's ban it doesn't", [visBans.slice(0, 60), kk.ok, jg2.errors, bb.refused, jg3.errors]);
    // RS10 (R 10-18, updated 12-20): speech is arrival-only for roles without readChat. "the secret word is heron" was said (RS4)
    // before Fern's new leg (mo) and Newt arrived: Newt (basic) reads none of it back; Fern (moderator, holding readChat via
    // new-world starter role-defs) and Wren (owner) arriving later read the master log; turning moderator readChat off in role-defs
    // stops a freshly arriving moderator from reading it back
    const heron = (x) => JSON.stringify(x ?? null).includes("heron");
    // each read records that a page CAME (a slow reply is not a withheld line): {got, heron}
    const hist2 = async (c) => { const id = `h${Math.random()}`; const k5 = c.msgs.length; c.raw({ type: "history", reqId: id, limit: 300 });
      const page = await tryUntil("a history page", () => c.msgs.slice(k5).find((m) => m.type === "history" && m.reqId === id), { ms: 5000 }); return { got: !!page, heron: heron(page) }; };
    const histReq = async (c, args) => { const r = await c.req("history", args); return { got: r.ok === true, heron: heron(r) }; };
    const none = (x) => x.got && !x.heron, some = (x) => x.got && x.heron;
    const nt = await sock(S4.port); const jn = await nt.join("heath", "Newt", { agentToken: mint({ kind: "agent", name: "Newt", sub: "agent:newt@home.test" }) });
    const w2 = await sock(S4.port); const jw2 = await w2.join("heath", "Wren", { agentToken: "tok-wren" });   // a takeover of Wren's leg: a fresh arrival
    const seen10 = { newtWs: await hist2(nt), newtReq: await histReq(nt, { limit: 200 }), newtJoin: heron(jn.snapshot?.state) || jn.snapshot?.chat?.chatTotal !== 0,
      fernWs: await hist2(mo), fernReq: await histReq(mo, { verbs: ["say"], limit: 200 }), fernTotal: jm.snapshot?.chat?.chatTotal,
      ownerWs: await hist2(w2), ownerReq: await histReq(w2, { verbs: ["say"], limit: 200 }), ownerTotal: jw2.snapshot?.chat?.chatTotal, ownerWindow: jw2.snapshot?.chat?.recentChat?.length };
    const modOff = await w2.req("set", { id: "@world", component: "role-defs", value: { moderator: { can: { readChat: false } } } });
    const mo2 = await sock(S4.port); const jm2 = await mo2.join("heath", "Fern", { agentToken: "tok-fern" });
    const seen10Off = { modOff: modOff.ok ?? modOff, ws: await hist2(mo2), req: await histReq(mo2, { verbs: ["say"], limit: 200 }), join: heron(jm2.snapshot?.state) || jm2.snapshot?.chat?.chatTotal !== 0 };
    ok(!!jn.snapshot && !!jw2.snapshot && none(seen10.newtWs) && none(seen10.newtReq) && !seen10.newtJoin
      && some(seen10.fernWs) && some(seen10.fernReq) && seen10.fernTotal > 0
      && some(seen10.ownerWs) && some(seen10.ownerReq) && seen10.ownerTotal > 0 && seen10.ownerWindow === 0
      && seen10Off.modOff === true && none(seen10Off.ws) && none(seen10Off.req) && !seen10Off.join,
      "RS10 speech is arrival-only: a stranger without readChat reads none of it back; a moderator in a new world (starter readChat) and an owner read the master log; removing moderator readChat via role-defs restores the arrival floor", { seen10, seen10Off });
    // RS10b (the house's view, #260 10-20): reading speech back is a permission a role holds (readChat), not a role named in
    // the protocol: Newt, granted readChat alone, reads the master log on a fresh arrival; still nothing for Newt before it
    const gr = await w2.req("set", { id: "@world", component: `roles:${you(jn)}`, value: { role: "basic", can: { readChat: true } } });
    const nt2 = await sock(S4.port); const jn2 = await nt2.join("heath", "Newt", { agentToken: mint({ kind: "agent", name: "Newt", sub: "agent:newt@home.test" }) });
    const seen10b = { granted: gr.ok ?? gr, ws: await hist2(nt2), req: await histReq(nt2, { verbs: ["say"], limit: 200 }), total: jn2.snapshot?.chat?.chatTotal };
    ok(seen10b.granted === true && some(seen10b.ws) && some(seen10b.req) && seen10b.total > 0,
      "RS10b reading speech back is a permission (readChat), not a role: a basic-role participant granted it reads the master log on its next arrival", seen10b);
    // RS10c (R 11-02): a server operator holding no role here reads speech from its arrival, like anyone
    const op = await sock(S4.port); const jop = await op.join("heath", "Opal", { agentToken: "tok-opal" });
    const seen10c = { joinErr: jop.errors, joined: !!jop.snapshot, ws: await hist2(op), req: await histReq(op, { verbs: ["say"], limit: 200 }), total: jop.snapshot?.chat?.chatTotal };
    ok(seen10c.joined && none(seen10c.ws) && none(seen10c.req) && seen10c.total === 0,
      "RS10c a server operator with no role in a world reads none of its speech from before arriving (history, the authority's history, the join)", seen10c);
    op.close();
    for (const x of [vy, mo, mo2, gv, g2, nt, w2, nt2]) x.close(); }
  for (const x of [own, fern, wren]) x.close(); S4.proc.kill(); }

// ---- AG (pure): a Discord account's age is its snowflake's timestamp; the gate's policy, case by case ----
if (runs("AG1", "AG2")) { let A = null; try { A = await import(path.join(ENGINE, "server/account-age.ts")); } catch (e) { A = null; }
  // Discord's own documented example: snowflake 175928847299117063 was made at 1462015105796 ms (2016-04-30 11:18:25.796 UTC)
  const t = A?.accountCreatedAt?.("human:discord:175928847299117063");
  ok(t === 1462015105796 && new Date(t).toISOString() === "2016-04-30T11:18:25.796Z" && A.accountCreatedAt("human:discord:abc") === null
    && A.accountCreatedAt("agent:token:rowan") === null && A.accountCreatedAt("human:discord:") === null,
    "AG1 a Discord account's creation time is its snowflake's (id >> 22) + 1420070400000; anything else has none", [t, A ? Object.keys(A) : "no module"]);
  const now = Date.UTC(2026, 9, 7, 12), DAY = 86400000;
  const flake = (ms) => (BigInt(ms - 1420070400000) << 22n).toString();
  const R = (o) => A?.accountAgeRefusal?.({ world: "moor", minDays: 7, now, anonymous: false, account: null, ...o });
  const young = R({ account: `human:discord:${flake(now - 2 * DAY - 3600_000)}` });
  ok(!!A && /at least 7 days old/.test(young ?? "") && /in 5 days/.test(young ?? "") && R({ account: "human:discord:175928847299117063" }) === null
    && R({ anonymous: true }) === '"moor" is for signed-in people whose account is at least 7 days old' && R({ account: "agent:token:moss" }) === null && R({ account: "aid1:id.test:agent:x@y" }) === null
    && R({ account: `human:discord:${flake(now - DAY)}`, minDays: 0 }) === null && /how old/.test(R({ account: "human:github:5" }) ?? ""),
    "AG2 the policy: a young Discord account is told when it qualifies; an old one passes; a guest is refused; agents are exempt; 0 is off; an account whose age can't be read is refused",
    [young, R({ anonymous: true }), R({ account: "human:github:5" })]); }

// ---- GG / AG (server): a guest's mute carries by address; minimum account age ----
if (runs("GG1", "GG2", "GG5", "GG6", "AG3", "AG4", "AG5")) { ok(tool(["found", "moor", "--owner", "agent:token:rowan"]).code === 0, "(GG setup) found moor owned by the Rowan enrolment");
  const S5 = await start({ TRUST_NAMES: "", VOICE_TRANSPORT: "sfu" });
  const own = await sock(S5.port); const jo = await own.join("moor", "Rowan", { agentToken: "tok-rowan" });
  const guest = async (n) => { const s = await sock(S5.port); const j = await s.join("moor", n); return [s, j]; };
  const rights = (j) => j.snapshot?.yourRights ?? {};
  // GG1: a guest's chat mute carries to the next guest from the same address, channels kept; a signed-in person is untouched
  { const [g1, j1] = await guest("drifter");
    const m = await own.req("mute", { who: you(j1), minutes: 10, channels: ["chat"], reason: "spam" });   // filed by address before its reply
    g1.close(); await tryUntil("g1's socket is closed", () => g1.closed != null, { ms: 3000, step: 20 });
    const [g2, j2] = await guest("drifter2");
    const said = await g2.req("say", { text: "still here" });
    const log = await own.req("modlog", { who: you(j2) });
    const moss = await sock(S5.port); const jm = await moss.join("moor", "Moss", { agentToken: "tok-moss" });
    ok(m.ok && !!j2.snapshot && you(j2) !== you(j1) && JSON.stringify(rights(j2).muted?.channels) === '["chat"]' && said.refused?.code === "muted"
      && log.records?.some((r) => r.verb === "mute" && r.who === you(j2) && r.actor === you(jo)) && !rights(jm).muted,
      "GG1 a guest's chat mute holds against the next guest from the same address (channels kept, filed as the moderator's); a signed-in person isn't touched",
      [m.ok, you(j1), you(j2), rights(j2).muted, said.refused?.code, log.records, rights(jm).muted]);
    // GG2: unmuting the carried identity lifts the address record: the next guest is free
    const um = await own.req("unmute", { who: you(j2) }); g2.close(); await tryUntil("g2's socket is closed", () => g2.closed != null, { ms: 3000, step: 20 });
    const [g3, j3] = await guest("drifter3");
    ok(um.ok && !!j3.snapshot && !rights(j3).muted, "GG2 an unmute lifts the address record too: the next guest from it isn't muted", [um, rights(j3)]);
    // GG3, GG4 RETIRED (R 10-20: ghost removed)
    g3.close(); await tryUntil("g3's socket is closed", () => g3.closed != null, { ms: 3000, step: 20 });
    const [g5, j5] = await guest("drifter5");
    // GG5: the voice control's mute (voice-moderate) is a mute like any other: it carries, and its unmute lifts it
    const vm = (muted) => (m) => m.type === "voice-moderated" && m.muted === muted;
    let kv = own.msgs.length; own.raw({ type: "voice-moderate", actorId: you(j5), muted: true, minutes: 5 });
    await tryUntil("the voice mute is answered", () => own.msgs.slice(kv).some(vm(true)), { ms: 3000, step: 20 }); g5.close(); await tryUntil("g5's socket is closed", () => g5.closed != null, { ms: 3000, step: 20 });
    const [g6, j6] = await guest("drifter6");
    kv = own.msgs.length; own.raw({ type: "voice-moderate", actorId: you(j6), muted: false });
    await tryUntil("the voice unmute is answered", () => own.msgs.slice(kv).some(vm(false)), { ms: 3000, step: 20 }); g6.close(); await tryUntil("g6's socket is closed", () => g6.closed != null, { ms: 3000, step: 20 });
    const [g7, j7] = await guest("drifter7");
    ok(JSON.stringify(rights(j6).muted?.channels) === '["voice"]' && !rights(j7).muted, "GG5 a voice-control mute carries by address (voice only), and its unmute lifts it", [rights(j6).muted, rights(j7).muted]);
    // GG6: two people's mutes on one guest are filed apart: each carries as its issuer's own, never merged
    g7.close(); await tryUntil("drifter7's socket is closed", () => g7.closed != null, { ms: 3000 });
    const gm = await own.req("set", { id: "@world", component: `roles:${you(jm)}`, value: { role: "moderator" } });
    const [g8, j8] = await guest("drifter8");
    const mo = await own.req("mute", { who: you(j8), minutes: 5, channels: ["chat"] }), mm = await moss.req("mute", { who: you(j8), minutes: 60, channels: ["voice"] });
    g8.close(); await tryUntil("drifter8's socket is closed", () => g8.closed != null, { ms: 3000 });   // each mute was filed by address before its reply
    const [g9, j9] = await guest("drifter9");
    const recs = ((await own.req("modlog", { who: you(j9) })).records ?? []).filter((r) => r.verb === "mute");
    const byOwn = recs.find((r) => r.actor === you(jo)), byMoss = recs.find((r) => r.actor === you(jm));
    ok(gm.ok && mo.ok && mm.ok && recs.length === 2 && JSON.stringify(byOwn?.channels) === '["chat"]' && byOwn.until <= Date.now() + 5 * 60_000
      && JSON.stringify(byMoss?.channels) === '["voice"]' && byMoss.until <= Date.now() + 60 * 60_000 && byMoss.until > byOwn.until,
      "GG6 an owner's 5-min chat mute and a moderator's 1-h voice mute on one guest carry to the next guest as two records, each its issuer's, channels and end kept", [gm.ok, mo.ok, mm.ok, recs]);
    await own.req("unmute", { who: you(j9) }); g9.close(); await tryUntil("drifter9's socket is closed", () => g9.closed != null, { ms: 3000 });
    for (const x of [moss]) x.close(); }
  // AG3-5: minAccountDays at the join
  { const DAY = 86400000; const flake = (ms) => (BigInt(ms - 1420070400000) << 22n).toString();
    const login = async (sub, name) => { const r = await fetch(`http://127.0.0.1:${S5.port}/auth`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: mint({ kind: "human", sub, name }) }) });
      const ck = (r.headers.get("set-cookie") ?? "").split(";")[0]; return ck; };
    const as = async (cookie, name) => { const s = await sock(S5.port, { cookie }); const j = await s.join("moor", name); return [s, j]; };
    const ckYoung = await login(`human:discord:${flake(Date.now() - 2 * DAY - 3600_000)}`, "Sprout");
    const ckMod = await login(`human:discord:${flake(Date.now() - 1 * DAY)}`, "Bud");
    const ckOld = await login("human:discord:175928847299117063", "Oak");
    // Bud is young but a moderator here: their identity comes from a first visit before the rule
    const [b0, jb0] = await as(ckMod, "Bud"); await own.req("set", { id: "@world", component: `roles:${you(jb0)}`, value: { role: "moderator" } }); b0.close(); await tryUntil("b0's socket is closed", () => b0.closed != null, { ms: 3000, step: 20 });
    const set = await own.req("set", { id: "@world", component: "access", value: { join: "anyone", minAccountDays: 7 } });
    const [y, jy] = await as(ckYoung, "Sprout"); const [o, jo2] = await as(ckOld, "Oak");
    ok(set.ok && !!ckYoung && !jy.snapshot && /at least 7 days old/.test(jy.errors.join(" ")) && /in 5 days/.test(jy.errors.join(" ")) && y.closed === 4010 && !!jo2.snapshot,   // 4010: the door's own refusal (server/access.ts), not redialled
      "AG3 minAccountDays: a Discord account younger than the rule is refused and told when it qualifies; an older one comes in", [set.ok, set.refused, jy.errors, y.closed, !!jo2.snapshot, jo2.errors]);
    const [gq, jg] = await guest("passerby");
    const ag = await sock(S5.port); const ja = await ag.join("moor", "Wren", { agentToken: "tok-wren" });
    const [b1, jb1] = await as(ckMod, "Bud");
    ok(!jg.snapshot && /signed-in/.test(jg.errors.join(" ")) && !/how old/.test(jg.errors.join(" ")) && !!ja.snapshot && !!jb1.snapshot,
      "AG4 with minAccountDays a guest is refused like 'signed-in'; an enrolled agent is exempt; a young moderator keeps the bypass", [jg.errors, ja.errors, jb1.errors]);
    const big = await own.req("set", { id: "@world", component: "access", value: { join: "anyone", minAccountDays: 400 } });
    const neg = await own.req("set", { id: "@world", component: "access", value: { join: "anyone", minAccountDays: -1 } });
    const zero = await own.req("set", { id: "@world", component: "access", value: { join: "anyone", minAccountDays: 0 } });
    const [y2, jy2] = await as(ckYoung, "Sprout");
    ok(big.refused?.code === "bounds" && neg.refused?.code === "bounds" && zero.ok && !!jy2.snapshot, "AG5 minAccountDays is 0–365 (0 is off: the young account comes in)", [big.refused, neg.refused, zero.ok, jy2.errors]);
    await own.req("delete", { id: "@world", component: "access" });
    for (const x of [o, gq, ag, b1, y2]) x.close(); }
  own.close(); S5.proc.kill(); }

// ---- one person, one identity on this server (R 10-06: friends, messages, invites need it; per-world ids withdrawn) ----
if (runs()) { const a = await sock(S2.port); const ja = await a.join("garden", "x", { agentToken: "tok-rowan" });
  const b = await sock(S2.port); const jb = await b.join("orchard", "x", { agentToken: "tok-rowan" });
  ok(you(ja) && you(ja) === you(jb), "ID one account is the same identity in every world on the authority", [you(ja), you(jb)]);
  a.close(); b.close(); }
// TV5 (review 1.2): one id on two tokens (a key rotation) is one account, whichever key comes
if (runs("TV5")) { const a = await sock(srv.port); const ja = await a.join("garden", "x", { agentToken: "tok-sage-old" });
  const b = await sock(srv.port); const jb = await b.join("orchard", "x", { agentToken: "tok-sage-new" });
  ok(!!ja.snapshot && !!jb.snapshot && you(ja) === you(jb), "TV5 one enrolment id on two tokens (a key rotation): both keys join, as the same account", [you(ja), you(jb), ja.errors, jb.errors]);
  a.close(); b.close(); }

// ---- M2: joins at once each get their own id, and the directory file keeps every one ----
if (runs("M2")) { const names = ["Guest0", "Guest1", "Guest2", "Guest3", "Guest4"];
  const socks = await Promise.all(names.map(() => sock(srv.port)));
  const ids = (await Promise.all(socks.map((s, i) => s.join("garden", names[i])))).map(you);
  const { directoryFileIn } = await import("../../server/key-files.ts");
  const dir = JSON.parse(fs.readFileSync(directoryFileIn(W), "utf8"));
  ok(ids.every(Boolean) && new Set(ids).size === ids.length && ids.every((id) => dir.ids?.[id]?.subs?.length), "M2 five joins at once each get their own id, and the directory file holds every one", [ids, ids.map((id) => !!dir.ids?.[id])]);
  for (const s of socks) s.close(); }

// ---- RK: owner seniority over (founder, senior, junior) × (demote, re-affirm, ban); owners granted in DESCENDING id order,
// so a rank read off the id string instead of the grant disagrees on every pair ----
if (runs("H2")) { ok(tool(["found", "fen", "--owner", "agent:token:rowan"]).code === 0, "(RK setup) found fen owned by the Rowan enrolment");
  const S6 = await start({ TRUST_NAMES: "" });
  const at = async (n, t) => { const s = await sock(S6.port); const j = await s.join("fen", n, { agentToken: t }); return { s, id: you(j), n }; };
  const F = await at("Rowan", "tok-rowan"), x = await at("Wren", "tok-wren"), y = await at("Fern", "tok-fern"), m = await at("x", mint({ kind: "agent", name: "Bracken", sub: "agent:bracken@home.test" }));
  const [A, B] = [x, y].sort((p, q) => (p.id < q.id ? 1 : -1));   // A (larger id) granted first: senior
  const role = (by, who, r) => by.s.req("set", { id: "@world", component: `roles:${who.id}`, value: { role: r } });
  ok((await role(F, A, "owner")).ok && (await role(F, B, "owner")).ok && A.id > B.id, "(RK setup) the founder makes A, then B, owners; A's id sorts after B's", [A.id, B.id]);
  const pairs = [["founder", F, "senior", A], ["founder", F, "junior", B], ["senior", A, "junior", B]];
  for (const [sn, S, jn, J] of pairs) {
    for (const [op, run] of [["demote", () => role(J, S, "basic")], ["re-affirm", () => role(J, S, "owner")], ["ban", () => J.s.req("ban", { who: S.id })]]) {
      const r = await run();
      ok(r.refused?.code === "rights" && (op === "ban" || /longer than you/.test(r.refused.reason ?? "")), `RK the ${jn} owner can't ${op} the ${sn} owner`, r.refused ?? r); } }
  ok((await role(A, B, "owner")).ok, "RK a senior owner may re-affirm a junior one");
  ok((await role(A, B, "builder")).ok && (await role(F, A, "builder")).ok, "RK …and demote them: the senior owner demotes the junior, the founder the senior");
  // H2: a role granted under the opaque id is what that socket's rights read; a guest typing the name gets none of it
  ok((await F.s.req("set", { id: "@world", component: "default-role", value: { role: "basic" } })).ok && (await m.s.req("create", { id: "rk-box0", model: "crate_large_red.glb" })).refused?.code === "rights", "(H2 setup) newcomers hold the basic role: Bracken can't build yet");
  ok((await role(F, m, "builder")).ok && (await m.s.req("create", { id: "rk-box", model: "crate_large_red.glb" })).ok, "H2 a role granted to an identity is what its socket's rights read (Bracken builds now)");
  { const g = await sock(S6.port); const jg = await g.join("fen", "Bracken");
    ok(!!jg.snapshot && you(jg) !== m.id && (await g.req("create", { id: "rk-box2", model: "crate_large_red.glb" })).refused?.code === "rights", "H2 …and a guest typing that name is someone else, with no build", [you(jg), m.id]); g.close(); }
  for (const p of [F, x, y, m]) p.s.close(); S6.proc.kill(); }

// ---- AU: POST /auth makes a session for a person only (accounts review 10-28): an agent's kind, a sub outside human:, or
// a login without worlds:join|spectate is refused. AC: one agent credential is one account at every door ----
const postAuth = (port, token) => fetch(`http://127.0.0.1:${port}/auth`, { method: "POST", body: JSON.stringify({ token }) })
  .then(async (r) => ({ status: r.status, cookie: !!r.headers.get("set-cookie"), body: await r.json().catch(() => ({})) }));
if (runs("AU1", "AU2", "AU3", "AU4", "AU5")) { const agent = await postAuth(srv.port, mint({ kind: "agent", sub: "agent:quill@home.test", name: "Quill" }));
  ok(agent.status === 403 && !agent.cookie && /agent/.test(agent.body.error ?? "") && /join/.test(agent.body.error ?? ""), "AU1 /auth refuses an agent's credential, pointing it at the join door", agent);
  const noScope = await postAuth(srv.port, mint({ kind: "human", sub: "human:discord:41", scopes: ["worlds:upload"] }));
  ok(noScope.status === 403 && !noScope.cookie && /worlds:join/.test(noScope.body.error ?? ""), "AU2 /auth refuses a login with neither worlds:join nor worlds:spectate (httpCaller's rule)", noScope);
  const notHuman = await postAuth(srv.port, mint({ kind: "human", sub: "agent:token:rowan" }));
  ok(notHuman.status === 403 && !notHuman.cookie && /isn't a human account/.test(notHuman.body.error ?? ""), "AU3 /auth refuses a person whose sub isn't human:… (it would be an enrolled agent's account), by that rule", notHuman);
  const watch = await postAuth(srv.port, mint({ kind: "human", sub: "human:discord:42", scopes: ["worlds:spectate"] }));
  const join = await postAuth(srv.port, mint({ kind: "human", sub: "human:discord:43" }));
  ok(watch.status === 200 && watch.cookie && join.status === 200 && join.cookie, "AU4 …a person with worlds:spectate or worlds:join gets a session", [watch.status, join.status]);
  const big = await fetch(`http://127.0.0.1:${srv.port}/auth`, { method: "POST", body: JSON.stringify({ token: mint({ kind: "human", sub: "human:discord:44" }), pad: "x".repeat(70 * 1024) }) });
  ok(big.status === 413 && !big.headers.get("set-cookie"), "AU5 a body over /auth's 64 KiB cap is 413, not a token refusal", big.status); }
if (runs("AC1", "AC2", "AC3")) { const quill = mint({ kind: "agent", sub: "agent:quill@home.test", name: "Quill" });
  const wrenAid1 = mint({ kind: "agent", sub: "agent:wren@home.test", name: "Wren" });
  const q = await sock(srv.port); const jq = await q.join("garden", "x", { agentToken: quill });
  // the HTTP door and the operator's door, in-process against the same directory, for each credential
  const code = `const { httpCaller } = await import("./server/access.ts"); const { provenAccount } = await import("./server/upgrade.ts");
    const out = {}; for (const k of ["Q", "W", "E"]) { const t = process.env["CRED_" + k];
      const h = httpCaller(new Request("http://x/", { headers: { authorization: "Bearer " + t } }));
      out[k] = { http: h?.account ?? null, actor: h?.actorId ?? null, proven: provenAccount({}, { agentToken: t }) }; }
    console.log(JSON.stringify(out));`;
  const r = Bun.spawnSync(["bun", "-e", code], { cwd: ENGINE, env: env({ CRED_Q: quill, CRED_W: wrenAid1, CRED_E: "tok-wren" }) });
  let doors = {}; try { doors = JSON.parse(r.stdout.toString().trim().split("\n").pop()); } catch {}
  const Q = doors.Q ?? {}, Wd = doors.W ?? {}, E = doors.E ?? {};
  ok(!!jq.snapshot && Q.http === "aid1:id.test:agent:quill@home.test" && Q.proven === Q.http && Q.actor === you(jq),
    "AC1 an aid1 agent credential is one account at the ws join, httpCaller and provenAccount", { Q, you: you(jq), err: r.stderr.toString().slice(-300) });
  ok(Wd.http === "agent:token:wren" && Wd.proven === Wd.http && E.http === Wd.http && E.proven === Wd.http,
    "AC2 an enrolled agent is one account whether it brings its bearer or its listed aid1 subject, at every door", { Wd, E });
  const viaAuth = await postAuth(srv.port, quill);
  ok(viaAuth.status === 403 && !viaAuth.cookie, "AC3 …and /auth makes no second account from that same credential (refused)", viaAuth);
  q.close(); }

// ---- SA: stored accounts are checked at boot (accounts review 10-28): one outside ^(human|agent:token|aid1|local): is
// refused and said (count and names), and stays on disk; a session's sub must be human:… to be anyone ----
if (runs("SA1", "SA2")) { const D = path.join(root, "sa"); fs.mkdirSync(D, { recursive: true });
  fs.writeFileSync(path.join(D, ".bans.json"), JSON.stringify({ "acct:human:discord:9": { by: "op", ts: 1, name: "Good", account: "human:discord:9" },
    "acct:agent:odd@x": { by: "op", ts: 1, name: "Oddban", account: "agent:odd@x" }, "old": { by: "op", ts: 1, sub: "agent-7f3a" } }));
  fs.writeFileSync(path.join(D, ".directory.json"), JSON.stringify({ v: 2, ids: { "u-aaaaaaaaaaaaaaaaaaaa": { name: "Fine", subs: ["local:fine"], kind: "account", since: 1 },
    "u-bbbbbbbbbbbbbbbbbbbb": { name: "Oddone", subs: ["agent:odd@x"], kind: "account", since: 1 } } }));
  const code = `const m = await import("./server/moderation.ts"); const { directoryFor } = await import("./server/directory.ts");
    const d = directoryFor(process.env.WORLDS_DIR); m.saveServerBans(); d.resolve({ sub: "local:new", name: "New" });
    console.log("RESULT " + JSON.stringify({ bans: Object.keys(m.serverBans).sort(), odd: d.idOfSub("agent:odd@x"), fine: d.idOfSub("local:fine") }));`;
  const r = Bun.spawnSync(["bun", "-e", code], { cwd: ENGINE, env: env({ WORLDS_DIR: D }) }); const out = r.stdout.toString() + r.stderr.toString();
  let res = {}; try { res = JSON.parse(out.split("\n").find((l) => l.startsWith("RESULT ")).slice(7)); } catch {}
  const disk = (f) => JSON.parse(fs.readFileSync(path.join(D, f), "utf8"));
  ok(JSON.stringify(res.bans) === JSON.stringify(["acct:human:discord:9", "old"]) && /1 server ban\(s\) refused/.test(out) && /Oddban/.test(out) && !!disk(".bans.json")["acct:agent:odd@x"],
    "SA1 a stored ban whose account isn't one of the shapes is refused and named at boot, and kept on disk (a legacy sub record is its own rule)", { res, out: out.slice(-400) });
  ok(res.fine && !res.odd && /1 stored account\(s\) refused/.test(out) && /Oddone/.test(out) && disk(".directory.json").ids["u-bbbbbbbbbbbbbbbbbbbb"]?.subs?.[0] === "agent:odd@x",
    "SA2 a directory account outside the shapes is refused (nobody wears it) and named at boot, and kept on disk", { res, out: out.slice(-400) }); }
if (runs("SA3")) { const SF = path.join(root, "sa-sessions.json"), sid = "c".repeat(64), exp = Date.now() + 3600_000;
  fs.writeFileSync(SF, JSON.stringify({ [sid]: { sub: "agent:token:rowan", name: "Notrowan", scopes: ["worlds:join"], exp } }));
  const S6 = await start({ SESSIONS_PATH: SF });
  const log = (await tryUntil("the boot log names the refused session", () => { const t = bootErr(S6); return /1 session\(s\) refused/.test(t) ? t : null; }, { ms: 5000 })) ?? bootErr(S6);   // the line can land after start() under load
  const s = await sock(S6.port, { cookie: `ew_sess=${sid}` }); const j = await s.join("garden", "Rowan");
  ok(!S6.dead && !j.snapshot && /reserved agent name/.test(j.errors.join(" ")), "SA3 a session whose sub isn't human:… proves nobody (here: not the enrolled Rowan)", [j.snapshot?.you, j.errors]);
  ok(/1 session\(s\) refused/.test(log) && /Notrowan/.test(log) && !!JSON.parse(fs.readFileSync(SF, "utf8"))[sid], "SA3 …it is named at boot and kept on disk", log.slice(-300));
  s.close(); S6.proc.kill(); }

// ---- CS: a cookie upgrade from another site's page is refused (cross-site WebSocket hijacking; review full-260 L7). The
// HTTP doors' rule at /ws: Sec-Fetch-Site other than same-origin is refused; with no Sec-Fetch-Site, an Origin that isn't
// this request's own scheme+host is (same-origin decides alone: a proxy's Host may differ);
// no Origin (a native client) and no cookie (a guest, an agent's token) are as before ----
if (runs("CS1", "CS2", "CS3")) { const SF = path.join(root, "cs-sessions.json"), sid = "d".repeat(64), exp = Date.now() + 3600_000;
  fs.writeFileSync(SF, JSON.stringify({ [sid]: { sub: "human:test:cs", name: "Cass", scopes: ["worlds:join"], exp } }));
  const S7 = await start({ SESSIONS_PATH: SF }); const ck = { cookie: `ew_sess=${sid}` }, host = `127.0.0.1:${S7.port}`;
  // a refusal is named by the door's status (403 is the cross-site rule, routes.ts /ws), never "any throw": the upgrade is re-asked as a plain fetch
  const refusedAs = async (port, h) => { try { const r = await fetch(`http://127.0.0.1:${port}/ws`, { headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", ...h }, signal: AbortSignal.timeout(3000) }); return `refused:${r.status}`; } catch (e) { return `threw:${e?.message ?? e}`; } };
  const opens = async (h) => { try { const s = await sock(S7.port, h); const j = await s.join("garden", `Cs${Math.random().toString(36).slice(2, 6)}`); s.close(); return j.snapshot ? (j.snapshot.account ?? "joined") : "no-snapshot"; } catch { return refusedAs(S7.port, h); } };
  const got = { evil: await opens({ ...ck, origin: "https://evil.example" }), sibling: await opens({ ...ck, origin: `http://${host}`, "sec-fetch-site": "same-site" }), nul: await opens({ ...ck, origin: "null" }),
    own: await opens({ ...ck, origin: `http://${host}`, "sec-fetch-site": "same-origin" }), proxied: await opens({ ...ck, origin: "https://public.example", "sec-fetch-site": "same-origin" }), native: await opens(ck), guest: await opens({ origin: "https://evil.example", "sec-fetch-site": "cross-site" }),
    ownOrigin: await opens({ ...ck, origin: `http://${host}` }), scheme: await opens({ ...ck, origin: `https://${host}` }), fwd: await opens({ ...ck, origin: "https://public.example", "x-forwarded-host": "public.example" }) };
  ok(got.evil === "refused:403" && got.sibling === "refused:403" && got.nul === "refused:403", "CS1 a cookie upgrade from another origin, a sibling site, or an opaque origin is refused", got);
  ok(["own", "proxied", "native", "guest", "ownOrigin"].every((k) => !/^refused|^threw/.test(got[k]) && got[k] !== "no-snapshot"), "CS2 …this server's own page (Sec-Fetch-Site same-origin decides, whatever Host a proxy sends; else its exact Origin), a client with no Origin, and a cookieless guest from anywhere still join", got);
  ok(got.scheme === "refused:403" && got.fwd === "refused:403", "CS3 no Sec-Fetch-Site and no HN_NATIVE_ORIGIN: the Origin must be the request's own scheme+host exactly (same host over https, or an X-Forwarded-Host match, is refused)", got);
  S7.proc.kill();
  const S8 = await start({ SESSIONS_PATH: SF, HN_NATIVE_ORIGIN: "https://public.example" }), h8 = `127.0.0.1:${S8.port}`;
  const opens8 = async (h) => { try { const s = await sock(S8.port, h); const j = await s.join("garden", `Cp${Math.random().toString(36).slice(2, 6)}`); s.close(); return j.snapshot ? "joined" : "no-snapshot"; } catch { return refusedAs(S8.port, h); } };
  const pub = { pub: await opens8({ ...ck, origin: "https://public.example" }), http: await opens8({ ...ck, origin: "http://public.example" }), port: await opens8({ ...ck, origin: "https://public.example:8443" }), local: await opens8({ ...ck, origin: `http://${h8}` }) };
  ok(pub.pub === "joined" && pub.http === "refused:403" && pub.port === "refused:403" && pub.local === "refused:403", "CS3 HN_NATIVE_ORIGIN set: that one origin is this server's, exactly (http:// on its host, another port, or the request's own Host is refused)", pub);
  S8.proc.kill(); }

// ---- TV: a tokens.json enrolment id is ^[a-z0-9][a-z0-9_-]{0,31}$ (lowercased), no other differing only in case; a refused one proves
// nobody, its name stays reserved, and the load says which (accounts review 10-28) ----
if (runs("TV1", "TV2", "TV3")) { const TF = path.join(root, "tv-tokens.json");
  fs.writeFileSync(TF, JSON.stringify({ t1: { id: "Ok-1" }, t2: { id: "has space" }, t3: { id: "x".repeat(33) }, t4: { id: "Dup" }, t5: { id: "dup" }, t6: { id: "-lead" }, t7: { id: "pair" }, t8: { id: "pair" } }));
  const code = `const { agentTokens } = await import("./server/auth.ts"); const a = agentTokens();
    console.log("RESULT " + JSON.stringify({ proves: [...a.byToken.values()].sort(), reserved: [...a.names].sort() }));`;
  const r = Bun.spawnSync(["bun", "-e", code], { cwd: ENGINE, env: env({ AGENT_TOKENS_PATH: TF }) }); const out = r.stdout.toString() + r.stderr.toString();
  let res = {}; try { res = JSON.parse(out.split("\n").find((l) => l.startsWith("RESULT ")).slice(7)); } catch {}
  ok(JSON.stringify(res.proves) === JSON.stringify(["Ok-1", "pair", "pair"]), "TV1 only a well-formed enrolment id with no case-twin proves anyone (spaces, 33 characters, a leading '-', a case-duplicate refused; one id on two tokens proves)", { res, out: out.slice(-400) });
  ok(["has space", "dup", "-lead", "ok-1"].every((n) => res.reserved?.includes(n)), "TV2 …a refused id's name stays reserved (nobody else may wear it)", res.reserved);
  ok(/5 enrolment\(s\) refused/.test(out) && /has space/.test(out) && /Dup/.test(out) && /\^\[a-z0-9\]/.test(out), "TV3 …and the load says how many, which ids, and the rule", out.slice(-400)); }

// ---- NT: a name another account wears gets a tag that shows none of the account's id (it was its last four characters:
// a Discord id's digits), the same tag each time (accounts review 10-28) ----
if (runs("NT1")) { const login = async (sub) => { const r = await fetch(`http://127.0.0.1:${srv.port}/auth`, { method: "POST", body: JSON.stringify({ token: mint({ kind: "human", sub, name: "Juniper", scopes: ["worlds:join", "worlds:spectate"] }) }) });
    return /ew_sess=[a-f0-9]{64}/.exec(r.headers.get("set-cookie") ?? "")?.[0]; };
  const first = await login("human:discord:111111"), second = await login("human:discord:987654321");
  const a = await sock(srv.port, { cookie: first }); const ja = await a.join("garden", "x"); a.close();
  const shown = [];
  for (let i = 0; i < 2; i++) { const b = await sock(srv.port, { cookie: second }); const jb = await b.join("garden", "x"); shown.push(jb.snapshot?.you); b.close(); }
  const leaks = (n) => !n || /4321|7654|9876/.test(n);
  ok(ja.snapshot?.you === "Juniper" && shown.every((n) => n && n !== "Juniper" && n.startsWith("Juniper-") && !leaks(n)) && shown[0] === shown[1],
    "NT1 a second account asking for a worn name is shown with a tag that shows none of its account's digits, the same tag on each join (a public-salt hash: a guess can still be tested)", { first: ja.snapshot?.you, shown, errs: ja.errors });
    // the spectator path (directory spectatorName) is directory-check D12
  }

// ---- HB: presence by identity (pass 2 H-B). Marigold (an aid1 agent account) leaves; a different account (TRUST_NAMES: a
// typed name is local:<name>) joins wearing her name: no remembered pose ----
if (runs()) { const tokR = () => mint({ kind: "agent", name: "Marigold", sub: "agent:marigold@home.test" });   // an aid1 account (an agent: a person signs in by cookie)
  const r1 = await sock(srv.port); const j1 = await r1.join("garden", "x", { agentToken: tokR() });
  const name = j1.snapshot?.you ?? "marigold";
  r1.raw({ type: "pose", pose: { p: [7, 0, -3], yaw: 0.5, speed: 0, clip: "idle" } }); await r1.req("help");   // the pose is handled before this reply
  r1.close(); await tryUntil("r1's socket is closed", () => r1.closed != null, { ms: 3000, step: 20 });
  const other = await sock(srv.port); const jo = await other.join("garden", name);   // TRUST_NAMES: local:<name>, another account
  // since pass 3 (H2) the second account isn't even SHOWN as her: a name another account claimed gets a disambiguator
  // (presence-check PN); what it may never get is hers either way — her remembered pose
  ok(!!j1.snapshot && !!jo.snapshot && you(jo) !== you(j1) && jo.snapshot.you !== name && jo.snapshot.you.startsWith(name), "HB (setup) two accounts asking for one display name: the second is shown with a disambiguator", [you(j1), you(jo), jo.snapshot?.you, name, j1.errors, jo.errors]);
  ok(!jo.snapshot?.restore, "HB a different account wearing an absent person's name doesn't inherit her remembered pose", jo.snapshot?.restore);
  other.close(); await tryUntil("other's socket is closed", () => other.closed != null, { ms: 3000, step: 20 });
  const r2 = await sock(srv.port); const j2 = await r2.join("garden", "x", { agentToken: tokR() });
  ok(Array.isArray(j2.snapshot?.restore?.p) && j2.snapshot.restore.p[0] === 7, "HB the real Marigold wakes where she stood", j2.snapshot?.restore);
  r2.close(); }

// ---- MA: a pose past the cap is dropped, never relayed or remembered; one message past the cap closes the socket ----
if (runs()) { const a = await sock(srv.port); await a.join("garden", "Sorrel"); const b = await sock(srv.port); await b.join("garden", "Yarrow");
  const big = { p: [1, 0, 1], yaw: 0, speed: 0, clip: "idle", pose: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`b${i}`, Array.from({ length: 30 }, () => 0.123456789)])) };
  const k = b.msgs.length;
  a.raw({ type: "pose", pose: big }); const seen = await a.req("help");   // a reply on Sorrel's socket: the big pose was handled before it
  const t = await sock(srv.port); await t.join("garden", "Tansy"); t.raw({ type: "pose", pose: { p: [3, 0, 3], yaw: 0, speed: 0, clip: "idle" } });
  await until("Yarrow is sent Tansy's later pose (the tick that would carry Sorrel's)", () => b.msgs.slice(k).some((m) => m.type === "frame" && m.poses?.Tansy), { ms: 5000 });   // frames batch w.dirty per tick (server.ts)
  ok(!seen.timeout, "(MA setup) Sorrel's socket answered after the big pose", seen); t.close(); a.close();
  await until("Yarrow sees Sorrel leave", () => b.msgs.slice(k).some((m) => m.type === "leave" && m.id === "Sorrel"), { ms: 5000 });   // her body is gone before the rejoin below
  const relayed = b.msgs.slice(k).filter((m) => m.type === "frame" && JSON.stringify(m).length > 40_000).length;
  ok(JSON.stringify(big).length > 40_000 && relayed === 0, "MA a pose past 32 KB isn't relayed to anyone", [JSON.stringify(big).length, relayed]);
  const a2 = await sock(srv.port); const j2 = await a2.join("garden", "Sorrel");   // the same account (TRUST_NAMES: local:sorrel): a remembered pose would come back as `restore`
  ok(!!j2.snapshot && !j2.snapshot.restore, "MA …nor remembered: the same account's next join restores nothing", j2.snapshot?.restore);
  const k2 = b.msgs.length; a2.raw({ type: "pose", pose: { p: [2, 0, 2], yaw: 0, speed: 0, clip: "idle" } });
  await tryUntil("Yarrow is sent a frame after Sorrel's ordinary pose", () => b.msgs.slice(k2).some((m) => m.type === "frame"), { ms: 3000 });
  ok(b.msgs.slice(k2).some((m) => m.type === "frame"), "MA …and an ordinary pose still is (the control)", b.msgs.slice(k2).map((m) => m.type).slice(0, 8));
  const huge = await sock(srv.port); await huge.join("garden", "Burdock");
  huge.raw({ type: "typing", pad: "x".repeat(3 * 1024 * 1024) }); await tryUntil("the oversized message closes the socket", () => huge.closed != null, { ms: 5000, step: 20 });
  ok(huge.closed != null, "MA one websocket message past 2 MiB closes the socket (Bun's default took 16 MB)", huge.closed);
  a2.close(); b.close(); }

// ---- NM: a name with markup in it is refused at the door (security pass 3, H1's belt-and-braces) ----
// The client shows names as text now (client/lib/ui/markup.js); a name that IS markup is still refused at the door. < > and " —
// the three that open a tag or close a double-quoted attribute; & and ' stay (Tom & Jerry, O'Brien are names), so another
// reader of the presence plane that builds HTML (an agent's page, a bot) must still escape them.
if (runs()) { for (const bad of [`<img src=x onerror="alert(1)">`, "Ann<b>", "x>y", `Ro"wan`]) {
    const g = await sock(srv.port); const j = await g.join("garden", bad);
    ok(!j.snapshot && j.errors.some((e) => /name/i.test(e) && /</.test(e)) && !/[{}]/.test(j.errors.join(" ")), `NM a name with markup characters is refused, in words (${JSON.stringify(bad)})`, j.errors);
    g.close(); }
  for (const good of ["Tom & Jerry", "O'Brien", "Zoë 🌙"]) {
    const g = await sock(srv.port); const j = await g.join("garden", good);
    ok(!!j.snapshot, `NM …and an ordinary name with & ' or an emoji still gets in (${JSON.stringify(good)})`, j.errors);
    g.close(); }
  const { checkDisplayName } = await import("../../server/display-names.ts");
  ok(checkDisplayName("Ann<b>", { typed: true }).refused && checkDisplayName("Ann<b>", { typed: false }).name === "Ann\u2039b\u203A", "NM a name the identity service gave (not typed here) gets look-alikes (\u2039 \u203A) instead of its owner being turned away — never deleted, which could empty it or make a reserved name (upstream #224 review)",
    [checkDisplayName("Ann<b>", { typed: true }), checkDisplayName("Ann<b>", { typed: false })]); }

// ---- M3: a load note keeps nothing of the address it came from, not even hashed: an IPv4 address can be worked back from its hash ----
if (runs("M3")) { const r = await fetch(`http://127.0.0.1:${srv.port}/perflog`, { method: "POST", headers: { "x-real-ip": "203.0.113.77" }, body: JSON.stringify({ kind: "load", ms: 1234 }) });
  const f = path.join(W, ".perflogs.jsonl"), read = () => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");
  await tryUntil("the beacon line is written", () => /"ms":1234/.test(read()), { ms: 3000, step: 20 });
  const txt = read();
  const last = txt.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).at(-1);
  ok(r.ok && last?.ms === 1234, "(M3 setup) the beacon line was written", [r.status, last]);
  ok(last && Object.keys(last).sort().join() === "kind,ms,ts", "M3 /perflog adds the time to a note and nothing else", last); }

// ---- LC: the world's live state is behind the same door as a join ----
if (runs()) { const SF = path.join(root, "nc-sessions.json"), sid = "e".repeat(64);
  fs.writeFileSync(SF, JSON.stringify({ [sid]: { sub: "human:test:nat", name: "Nat", scopes: ["worlds:join"], exp: Date.now() + 3600_000, native: true } }));
  const SN = await start({ JOIN_TOKEN: "door-key", SESSIONS_PATH: SF });
  const get = (h) => fetch(`http://127.0.0.1:${SN.port}/worlds`, { headers: { cookie: `ew_sess=${sid}`, ...h }, signal: AbortSignal.timeout(3000) }).then((r) => r.status).catch(() => -1);
  const got = { native: await get({}), own: await get({ "sec-fetch-site": "same-origin" }), cross: await get({ "sec-fetch-site": "cross-site" }), none: await fetch(`http://127.0.0.1:${SN.port}/worlds`, { signal: AbortSignal.timeout(3000) }).then((r) => r.status).catch(() => -1) };
  ok(got.native === 200 && got.own === 200 && got.cross === 401 && got.none === 401,
    "NC a signed-in native client (a cookie, no fetch metadata) reads gated /worlds on a door-keyed server; the same cookie from another site's page, or no cookie, is 401 (docs/operator/NATIVE-LOGIN.md)", got);
  SN.proc.kill(); }
if (runs()) { const S4 = await start({ JOIN_TOKEN: "door-key" });
  const get = (p, key) => fetch(`http://127.0.0.1:${S4.port}${p}`, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(3000) }).then((r) => r.status).catch(() => -1);
  const noKey = [await get("/worlds"), await get("/geom?world=garden"), await get("/screenshot?world=garden&follow=x"), await get("/relay-diag?world=garden")];
  const withKey = [await get("/worlds", "door-key"), await get("/geom?world=garden", "tok-rowan"), await get("/relay-diag?world=garden", "door-key")];
  const shotKeyed = await get("/screenshot?world=garden&follow=x&budget=1000", "door-key");   // past the door: nobody has loaded garden on this server, so 404 (routes.ts /screenshot reads loaded worlds only), never 401
  ok(noKey.every((c) => c === 401) && withKey.every((c) => c === 200) && shotKeyed === 404, "LC /worlds, /geom?world, /screenshot and /relay-diag answer 401 without a key a join would take, 200 with the authority key or an agent token; keyed /screenshot is past the door (404: not loaded here)", [noKey, withKey, shotKeyed]);
  S4.proc.kill(); }

S2.proc.kill(); srv.proc.kill();
done();

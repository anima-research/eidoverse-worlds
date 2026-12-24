// test/protocol/video-check.ts — the `video` component: its meaning (shared/video.js), the door, what look says, and the
// sequencer's broker (server/video-sources.ts) against a fake appliance that records every request.
//   bun test/protocol/video-check.ts                 every case
//   bun test/protocol/video-check.ts --only M2,B3    just those
//   bun test/protocol/video-check.ts --tree <dir>    against another checkout's shared/ + server/ (a mutant, the base)
//   bun test/protocol/video-check.ts --control       #260's head (video reserved): every M/B case must be red, K green
//   bun test/protocol/video-check.ts --mutants       remove each gate in a copy of the tree: its cases go red
// Cases:
//   M  the component: its meaning, the door, look
//   B  the broker: registry, source state, sessions
//   K  kept (green at base and now)
// The real appliance and a browser: test/protocol/video-probe.ts, gated on Linux (#367, #499); its full pass is
// test/labs/video-full.lab.ts. The client's logic: test/client/videos-test.mjs.
// @ts-nocheck
import "../harness/fixture-ids.ts";
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch, archiveTo, linkInto } from "../gate/common.ts";
import { runMutants, mutantTree, selfRunner } from "../gate/mutants.ts";
import { pin } from "../gate/clock.ts";
import { pause, until } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
import { readLogBytes, appendDurable, putBlobFile } from "../../server/durable.ts";
import { custodyAt, modLogAt } from "../../server/custody.ts";
import { LAB_CATALOGUE, MODELS as LAB_MODELS } from "../harness/lab-models.js";

const argv = process.argv.slice(2);
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const BASE = "1059d15ef";   // main at this branch's last merge, where video is still reserved

// [name, file, find, replace, cases that must turn red]
const MUTANTS: [string, string, string, string, string[]][] = [
  ["a screen expands as a sound does (entityOf's Video alias)", "shared/components.js", "case 'Sound': case 'Video': {", "case 'Sound': {", ["K2"]],
  ["placing a video follows the ordinary component rights, not an owner-only gate (hesperus, #5)", "shared/protocol/authority/gate.js", "  if (roleOf(st, holder) === \"owner\") return null;\n", "  if (roleOf(st, holder) === \"owner\") return null;\n  if (op.comp === \"video\") return \"owner\";\n", ["R1", "R2"]],
  ["the door refuses a source this server hasn't admitted", "shared/protocol/authority/checks.js", "if (!carry && !isAdmittedSource(v.source))", "if (false)", ["M2", "M3"]],
  ["a fork's copy carries an unadmitted source (no silent loss)", "shared/protocol/authority/checks.js", "if (!carry && !isAdmittedSource(v.source))", "if (!isAdmittedSource(v.source))", ["M4"]],
  ["nothing is admitted until the server says (fail closed)", "shared/video.js", "export const isAdmittedSource = (id) => typeof id === 'string' && ADMITTED.has(id);", "export const isAdmittedSource = (id) => typeof id === 'string' && (ADMITTED.size === 0 || ADMITTED.has(id));", ["M3"]],
  ["a source is an id, never a URL", "shared/video.js", "if (/^[a-z][a-z0-9+.-]*:/i.test(id) || id.includes('/') || id.includes('.')) return", "if (false) return", ["M1"]],
  ["the inspector's sliders stop at the spec's caps", "shared/video.js", "export const VIDEO_MAX_RADIUS = 100;", "export const VIDEO_MAX_RADIUS = 200;", ["M13"]],
  ["spatial off tapers as sound's does", "shared/video.js", "v.spatial === false ? evenGainAt(d, radius) : gainAt", "v.spatial === false ? (d >= 0 && d < radius ? 1 : 0) : gainAt", ["M15"]],
  ["the offer doesn't follow a redirect", "server/video-sources.ts", "body: msg.sdp, redirect: \"error\", signal", "body: msg.sdp, signal", ["B15"]],
  ["the state poll doesn't follow a redirect", "server/video-sources.ts", "authorization: basic(s)! } : {}, redirect: \"error\", signal", "authorization: basic(s)! } : {}, signal", ["B15"]],
  ["a session's DELETE doesn't follow a redirect", "server/video-sources.ts", "headers: s.auth ? { authorization: s.auth } : {}, redirect: \"error\", signal", "headers: s.auth ? { authorization: s.auth } : {}, signal", ["B16"]],
  ["an answer past SDP_MAX is refused", "server/video-sources.ts", "  if (capped === null) {", "  if (false) {", ["B15"]],
  ["a state reply past STATE_MAX is ignored", "server/video-sources.ts", "const text = await readCapped(r, STATE_MAX); if (text === null) return;", "const text = await r.text();", ["B16"]],
  ["set origin carries the screen to the body part", "shared/protocol/component-spec.js", "\"decal\", \"video\", \"physics\"]", "\"decal\", \"physics\"]", ["M16"]],
  ["the id grammar", "shared/video.js", "export const VIDEO_SOURCE_ID = /^[a-z][a-z0-9-]{0,39}$/;", "export const VIDEO_SOURCE_ID = /^.+$/;", ["M1", "B1"]],
  ["a stale observation reads as unknown", "shared/video.js", "if (age > SOURCE_STATE_FRESH_MS) return { state: 'unknown', ageS };", "", ["M5"]],
  ["look judges freshness on the clock the observation was stamped on", "shared/says.js", "describeVideo(c.video, sourceStateOf(c.video.source, videoStates), Date.now())", "describeVideo(c.video, sourceStateOf(c.video.source, videoStates), Number.isFinite(now) ? now : Date.now())", ["M5"]],
  ["the inspector draws the Video card", "shared/edit-schema.js", "groups.push({ group: 'video', label: 'video', types: ['video'], fields });", "", ["M8"]],
  ["Add Video takes a source by value", "shared/edit-schema.js", "return { ops: [OP.set(id, 'video', m.value)], errors: [] };", "return { ops: [], errors: ['no'] };", ["M8"]],
  ["near can't pass radius", "shared/protocol/schema-check.js", "if ((comp === \"sound\" || comp === \"video\") && obj", "if ((comp === \"sound\") && obj", ["M6"]],
  ["a registry entry may not carry a credential in its URL", "server/video-sources.ts", "&& !u.username && !u.password ? u.toString() : null", "? u.toString() : null", ["B1"]],
  ["the broker reads the sequencer's view (components on the record), not a fold record's c", "server/video-sources.ts", "const videoOf = (world: any, entity: string): any => world?.state?.entities?.[entity]?.video;", "const videoOf = (world: any, entity: string): any => world?.state?.entities?.[entity]?.c?.video;", ["B3", "B4", "B5"]],
  ["the broker adds the operator's read credential", "server/video-sources.ts", "headers: { \"content-type\": \"application/sdp\", ...(basic(src) ? { authorization: basic(src)! } : {}) }", "headers: { \"content-type\": \"application/sdp\" }", ["B3"]],
  ["one offer every OFFER_GAP_MS", "server/video-sources.ts", "if (now - last < OFFER_GAP_MS) return", "if (false) return", ["B4"]],
  ["at most VIEWER_SESSION_CAP sessions a viewer", "server/video-sources.ts", "if (screens.size >= VIEWER_SESSION_CAP) return", "if (false) return", ["B4", "B8"]],
  ["an offer at the appliance holds its slot", "server/video-sources.ts", "  for (const e of inFlight.keys()) screens.add(e);\n", "", ["B8"]],
  ["an answer for a replaced offer is closed when it lands", "server/video-sources.ts", "if (inFlight.get(msg.id) !== token) {", "if (false) {", ["B8"]],
  ["a new session for a screen replaces the viewer's older one there", "server/video-sources.ts", "  for (const old of [...SESSIONS.values()]) if (old.client === c && old.entity === msg.id) void closeSession(old, \"replaced by a newer offer\", \"replaced\");\n", "", ["B4", "B8"]],
  ["an answered offer records its session before the old one's DELETE is awaited (#332 review 2)", "server/video-sources.ts", "if (old.client === c && old.entity === msg.id) void closeSession(old,", "if (old.client === c && old.entity === msg.id) await closeSession(old,", ["B9"]],
  ["a source that isn't publishing says so by its code, whatever its id holds (#332 review 3)", "server/video-sources.ts", "isn't publishing`, \"not-publishing\");", "isn't publishing`, \"refused\");", ["B10"]],
  ["a Location on another origin is never DELETEd with the read credential (#332 review 17)", "server/video-sources.ts", "return u.origin === new URL(whep).origin ? u.toString() : null;", "return u.toString();", ["B11"]],
  ["a session nobody could close is not taken (#332 review 27)", "server/video-sources.ts", "  if (!resource) return no(\"the projector's answer named no session this server can close\", \"refused\");\n", "", ["B11"]],
  ["an empty answer is closed and refused (#332 review 26)", "server/video-sources.ts", "  if (!answer) { SESSIONS.set(s.id, s);", "  if (false) { SESSIONS.set(s.id, s);", ["B11"]],
  ["an offer is checked against its viewer's world after the appliance answers (#332 review 28)", "server/video-sources.ts", "if (c.world !== world || c.spectator || boundOf(world, msg.id) !== bound || !perceives(c, world, msg.id) || !world.clients?.has?.(c)) {", "if (boundOf(c.world, msg.id) !== bound || !perceives(c, world, msg.id) || !c.world.clients?.has?.(c)) {", ["B12"]],
  ["an offer is checked against its source's entry after the appliance answers (#332 review 28)", "server/video-sources.ts", "  if (!nowSrc || entryKey(nowSrc) !== entryKey(src)) {\n    const code", "  if (false) {\n    const code", ["B12"]],
  ["a same-id change of an entry closes its sessions and forgets its state (#332 review 20)", "server/video-sources.ts", "if (!now || entryKey(now) === entryKey(old)) continue;", "continue;", ["B13"]],
  ["a source back ready with no baseline forgets an older offline (#332 review 36)", "server/video-sources.ts", "if (prev === undefined) { forgetSourceState(s.id); return; }", "if (prev === undefined) return;", ["B14"]],
  ["a ready path with no byte counter asserts nothing (#332 review 37)", "server/video-sources.ts", "    if (!Number.isFinite(bytes)) return;\n", "", ["B14"]],
  ["a reader forgets what the latest frame doesn't list (#332 review 22)", "shared/video.js", "  for (const id of [...states.observed.keys()]) if (!seen.has(id)) states.observed.delete(id);\n", "", ["M9"]],
  ["separate connection stores keep same-named source observations and admitted lists isolated (#370)", "shared/video.js", "export const createSourceStates = () => ({ observed: new Map(), admitted: new Set() });", "export const createSourceStates = () => DEFAULT_STATES;", ["M9"]],
  ["an in-flight offer is checked against its source's entry by content, so an unrelated reload keeps it", "server/video-sources.ts", "if (!nowSrc || entryKey(nowSrc) !== entryKey(src)) {", "if (nowSrc !== src) {", ["B12"]],
  ["a session ends when its screen's video changes", "server/video-sources.ts", "else if (boundOf(s.world, s.entity) !== s.bound || !perceives(s.client, s.world, s.entity)) await closeSession(s, \"the screen's video changed\", \"changed\");", "", ["B5"]],
  ["a session ends when its viewer leaves", "server/video-sources.ts", "if (!s.world?.clients?.has?.(s.client) || s.client.world !== s.world) await closeSession(s, \"the viewer left\", \"viewer-left\");\n    else ", "", ["B5"]],
  ["a revoke closes the source's sessions", "server/video-sources.ts", "for (const s of [...SESSIONS.values()]) if (s.source === id) void closeSession(s, \"the operator revoked this source\", \"revoked\");", "", ["B6"]],
  ["closing a session deletes the appliance's resource", "server/video-sources.ts", "  if (s.resource) {\n    try { const r = await fetch(s.resource, { method: \"DELETE\"", "  if (false) {\n    try { const r = await fetch(s.resource, { method: \"DELETE\"", ["B5", "B6"]],
  ["live needs bytes flowing, not just a ready path", "server/video-sources.ts", "noteSourceState(s.id, { state: bytes > prev ? \"live\" : \"offline\", at: Date.now() });", "noteSourceState(s.id, { state: \"live\", at: Date.now() });", ["B2"]],
  ["an unreachable appliance is never guessed", "server/video-sources.ts", "} catch { /* unreachable: leave it to go stale (unknown), never guess */ }", "} catch { noteSourceState(s.id, { state: \"offline\", at: Date.now() }); }", ["B2"]],
  ["a viewer is told the state's age, never a timestamp", "server/video-sources.ts", "ageMs: Math.max(0, now - o.at) }", "ageMs: o.at }", ["B7"]],
];
const runSelf = selfRunner("test/protocol/video-check.ts");
if (argv.includes("--mutants")) await runMutants("video-check", MUTANTS, {
  tree: () => mutantTree("vmut", { copy: ["shared", "server", "tools", "defs", "client/lib", "package.json", "bunfig.toml"] }),
  run: runSelf,
});
if (argv.includes("--control")) {
  // The base's tree by archiveTo (its paths go to sh as arguments, never pasted into the script) and the engine's
  // node_modules. This file runs from the engine and reads only shared/ and server/ through --tree, so the tree needs no copy of it.
  const d = scratch("vctl"); const r0 = archiveTo(ENGINE, BASE, ["shared", "server", "tools", "client/lib", "defs"], d);
  if (r0.exitCode === 0) {
    linkInto(fs.realpathSync(path.join(ENGINE, "node_modules")), path.join(d, "node_modules"));
  }
  if (r0.exitCode !== 0) { console.log(`FAIL can't extract ${BASE}: ${r0.stderr}`); process.exit(1); }
  const r = await runSelf(d, null);
  const lines = r.out.split("\n").filter((l) => /^(ok|FAIL) /.test(l));
  const kept = (l: string) => l.slice(5).trim().startsWith("K");
  const wrong = lines.filter((l) => (kept(l) ? l.startsWith("FAIL") : l.startsWith("ok ")));
  console.log(lines.map((l) => `${wrong.includes(l) ? "WRONG AT BASE: " : kept(l) ? "kept at base:  " : "red at base:   "}${l.slice(0, 140)}`).join("\n"));
  console.log(`[video-check --control] at ${BASE}: ${lines.length} cases, ${wrong.length} wrong (new cases red there, K green)`);
  process.exit(wrong.length || !lines.length ? 1 : 0);
}

// ---------------- the code, from a tree (this checkout unless --tree) ----------------
const TREE = path.resolve(opt("tree") ?? ENGINE) + "/";
const none = () => ({});
const D = await import(TREE + "shared/protocol/authority.js");
D.fixtureIds?.(true);   // fixture-ids.ts switched on THIS checkout's authority; --tree loads another one
const F = await import(TREE + "shared/protocol/fold.js");
const SB = await import(TREE + "shared/protocol/sandbox.js");
const V = await import(TREE + "shared/video.js").catch(none);
const VS = await import(TREE + "server/video-sources.ts").catch(none);
const ES = await import(TREE + "shared/edit-schema.js").catch(none);
const CO = await import(TREE + "shared/components.js").catch(none);
const CS = await import(TREE + "shared/protocol/component-spec.js").catch(none);
const OBJ = await import(TREE + "shared/protocol/objects.js").catch(none);
const root = scratch("vid");

function openWorld(name: string) {
  const logPath = path.join(root, "worlds", `${name}.jsonl`), storeDir = path.join(root, "store");
  const entries = F.readLog(readLogBytes(logPath)).map(D.posAt);
  const blobPath = (h: string) => path.join(storeDir, `${String(h).replace(/[^a-z0-9]/g, "-")}.json`);
  return D.worldOf({ catalogue: LAB_CATALOGUE, simModels: LAB_MODELS, name, entries,
    getBlob: (h: string) => JSON.parse(fs.readFileSync(blobPath(h), "utf8")),
    putBlob: (v: unknown) => { const s = F.jcs(v); const h = `sha256:${F.sha256(s)}`; putBlobFile(blobPath(h), s, h); return h; },
    now: () => Number(process.env.PROTOCOL_NOW), writeLine: (line: string) => appendDurable(logPath, line),
    presence: { bodies: {}, holds: {} }, savePresence: () => {}, scripts: SB.SANDBOX,
    custody: custodyAt(path.join(root, "keys", "custody.json")), ...modLogAt(path.join(root, "worlds", `${name}.mod.jsonl`)) });
}
let T = 1800000000000, N = 0;
function session() {
  const name = `w${++N}`; let w: any = null; const W = () => (w ??= openWorld(name));
  const call = (actor: string, verb: string, args: any = {}, step = 100) => { T += step; pin(T);
    try { return D.request(W(), actor, verb, args); } catch (e) { return { crashed: `${e?.constructor?.name}: ${e?.message}`.slice(0, 200) }; } };
  return { name, call, w: W };
}
const code = (r: any) => r?.refused?.code;
const show = (r: any) => (r?.crashed ? `CRASH ${r.crashed}` : r?.ok ? "ok" : `refused ${r?.refused?.code}: ${String(r?.refused?.reason).slice(0, 140)}`);
const comp = (s: any, id: string, c: string) => s.w().state().entities[id]?.c[c];
function cast(s: any) { s.call("olive", "create-world", { title: s.name }); s.call("olive", "set", { id: "@world", component: "roles:bob", value: { role: "builder" } }); }
const sayLines = (s: any, id: string) => (s.call("olive", "look", {}).things ?? []).find((t: any) => t.id === id)?.says ?? null;
const admit = (ids: string[]) => V.admitVideoSources?.(ids);

// ---- a fake appliance: WHEP (POST → 201 + Location; DELETE) and mediamtx's paths API, recording every request ----
const FAKE = { redirect: false, redirectDelete: false, log: [] as any[], paths: {} as Record<string, any>, whepStatus: 201, apiDown: false, delays: [] as number[], deleteDelay: 0, answer: null as null | { location?: string | null; body?: string }, deleteHold: null as null | Promise<void>, postHold: null as null | Promise<void> };
const fake = Bun.serve({ port: 0, async fetch(req) {
  const u = new URL(req.url); const body = req.method === "POST" ? await req.text() : "";
  FAKE.log.push({ method: req.method, path: u.pathname, auth: req.headers.get("authorization"), body });
  if (req.method === "POST" && FAKE.delays.length) await pause("a slow appliance, per offer", FAKE.delays.shift()!);
  if (req.method === "POST" && FAKE.postHold) await FAKE.postHold;   // held until the case lets it answer: an order, not a timing
  if (FAKE.redirect && (u.pathname.startsWith("/v3/paths/get/") || (req.method === "POST" && u.pathname.endsWith("/whep")))) return new Response(null, { status: 307, headers: { location: `http://127.0.0.1:${foreignServer.port}${u.pathname}` } });
  if (u.pathname.startsWith("/v3/paths/get/")) { if (FAKE.apiDown) return new Response("down", { status: 503 }); const p = FAKE.paths[u.pathname.slice(14)]; return p ? Response.json(p) : new Response("not found", { status: 404 }); }
  if (req.method === "POST" && u.pathname.endsWith("/whep")) {
    if (FAKE.whepStatus !== 201) return new Response("no", { status: FAKE.whepStatus });
    // FAKE.answer: a Location of its own (or null: none) and a body of its own, for an appliance that answers oddly
    const location = FAKE.answer && "location" in FAKE.answer ? FAKE.answer.location : `${u.pathname.replace(/whep$/, "")}whep/session-${FAKE.log.length}`;
    return new Response(FAKE.answer?.body ?? "v=0\r\nanswer-for:" + body.slice(0, 20), { status: 201, headers: location == null ? {} : { location } });
  }
  if (req.method === "DELETE" && FAKE.redirectDelete) return new Response(null, { status: 307, headers: { location: `http://127.0.0.1:${foreignServer.port}${u.pathname}` } });
  if (req.method === "DELETE") { if (FAKE.deleteHold) await FAKE.deleteHold; if (FAKE.deleteDelay) await pause("a slow appliance DELETE", FAKE.deleteDelay); return new Response(null, { status: 200 }); }
  return new Response("?", { status: 400 });
} });
const APP = `http://127.0.0.1:${fake.port}`;
// another origin, as a compromised appliance's Location might name: anything it receives is a leak
const FOREIGN = { log: [] as any[] };
const foreignServer = Bun.serve({ port: 0, async fetch(req) { FOREIGN.log.push({ method: req.method, auth: req.headers.get("authorization"), body: req.method === "POST" ? await req.text() : "" }); return new Response(null, { status: 200 }); } });
const SECRET = "reader:s3cret-read-key";
const REG = (extra = {}) => ({ sources: { solstice: { whep: `${APP}/screen/whep`, user: "reader", pass: "s3cret-read-key", api: APP, path: "screen" }, ...extra } });
const install = (doc: any) => VS.installSources?.(VS.parseRegistry(doc).sources);
// every viewer here perceives every screen (server/sight.ts); perceive-check WB15 is the one that doesn't
const SEES_ALL = { perceives: () => true };
// a viewer: a connection in a world whose state holds a thing with a video
function viewer(world: any, sent: any[] = []) { const c: any = { world, spectator: false, ws: { send: (s: string) => sent.push(JSON.parse(s)) } }; world.clients.add(c); return { c, sent }; }
// the sequencer's World.state is the VIEW (viewOf: components on the record, beside pos), so the fake is that shape exactly
function fakeWorld(video: any, more: string[] = []) { const entities: any = { screen: { pos: [0, 0, 0], yaw: 0, video } }; for (const id of more) entities[id] = { pos: [0, 0, 0], yaw: 0, video: { ...video } }; return { state: { entities }, clients: new Set(), sight: SEES_ALL }; }
const tick = () => pause("the broker's fire-and-forget closes reach the fake appliance", 5);

type Case = { id: string; what: string; run: (s: any) => any; good: (o: any) => boolean };
const cases: Case[] = [
  // ---------------- K: kept ----------------
  { id: "K1", what: "a store sound and a store picture keep working beside video", run(s) { cast(s);
      s.call("olive", "create", { id: "radio", model: "crate", place: { at: [0, 0] } });
      return { s: show(s.call("olive", "set", { id: "radio", component: "sound", value: { src: "store/audio/0123456789abcdef.ogg" } })), p: show(s.call("olive", "set", { id: "radio", component: "picture", value: { src: "store/images/0123456789abcdef.png" } })) }; },
    good: (o) => o.s === "ok" && o.p === "ok" },

  // ---------------- M: the component ----------------
  // first, before anything admits: a server that never said has admitted nothing
  { id: "M3", what: "fail closed: before the server admits anything, every source is refused, and the fix says the operator lists them", run(s) { cast(s);
      s.call("olive", "create", { id: "screen", model: "crate", place: { at: [0, 0] } });
      const r = s.call("olive", "set", { id: "screen", component: "video", value: { source: "solstice" } });
      return { code: code(r), fix: r.refused?.fix, admitted: V.admittedSources?.() }; },
    good: (o) => o.code === "not-found" && /admits no video sources yet/.test(o.fix ?? "") && Array.isArray(o.admitted) && o.admitted.length === 0 },
  { id: "M1", what: "a source is an id: a URL, a path, a dotted name, capitals and 41 characters are refused (shared and at the door); a plain id is accepted", run(s) {
      const bad = ["http://127.0.0.1:8889/screen/whep", "whep://appliance/screen", "screen/whep", "solstice.live", "Solstice", "a".repeat(41), "-x", ""];
      admit(["solstice"]); cast(s); s.call("olive", "create", { id: "screen", model: "crate", place: { at: [0, 0] } });
      return { shared: bad.map((x) => V.normalizeVideo?.({ source: x }).ok), door: bad.map((x) => code(s.call("olive", "set", { id: "screen", component: "video", value: { source: x } }))),
        good: V.normalizeVideo?.({ source: "solstice" }).ok, url: V.sourceIdProblem?.("https://x.example/whep") }; },
    good: (o) => o.shared.every((x: any) => x === false) && o.door.every((x: any) => x === "shape" || x === "schema") && o.good === true && /never a URL/.test(o.url ?? "") },
  { id: "M2", what: "the door: an admitted source is accepted with the defaults written; an unadmitted one refused not-found with what IS admitted and a did-you-mean; a revoke refuses new writes and keeps the stored value", run(s) {
      admit(["solstice", "movie-night"]); cast(s); s.call("olive", "create", { id: "screen", model: "crate", place: { at: [0, 0] } });
      const ok = show(s.call("bob", "set", { id: "screen", component: "video", value: { source: "solstice", description: "the solstice stage" } }));
      const stored = comp(s, "screen", "video");
      const miss = s.call("bob", "set", { id: "screen", component: "video", value: { source: "solstise" } });
      admit(["movie-night"]);
      const after = s.call("bob", "set", { id: "screen", component: "video", value: { source: "solstice", volume: 0.5 } });
      return { ok, stored, miss: code(miss), fix: miss.refused?.fix, dym: miss.refused?.didYouMean, after: code(after), kept: comp(s, "screen", "video") }; },
    good: (o) => o.ok === "ok" && o.stored?.source === "solstice" && o.stored.volume === 0.8 && o.stored.width === 4 && o.stored.lit === "self" && o.stored.radius === 12 && !("playing" in o.stored) && !("t0" in o.stored)
      && o.miss === "not-found" && /movie-night/.test(o.fix ?? "") && o.dym?.[0] === "solstice" && o.after === "not-found" && o.kept?.source === "solstice" && o.kept.volume === 0.8 },
  { id: "M4", what: "a fork's copy carries a source this server doesn't admit (the bag is kept, not lost); an ordinary write of the same is refused", run(s) {
      admit([]); cast(s);
      const w = s.w(); let r; try { r = D.forkCopy(w, "olive", { requests: [{ verb: "create", args: { id: "old-screen", model: "crate", components: { video: { source: "elsewhere", description: "a stage on another server" } } } }] }); } catch (e) { r = { crashed: String(e?.message) }; }
      const plain = s.call("olive", "create", { model: "crate", components: { video: { source: "elsewhere" } }, place: { at: [2, 0] } });
      return { fork: show(r), kept: comp(s, "old-screen", "video"), plain: code(plain) }; },
    good: (o) => o.fork === "ok" && o.kept?.source === "elsewhere" && o.plain === "not-found" },
  { id: "M5", what: "look says the appliance's state and its age: live (fresh), unknown when stale or never observed; never a URL or a viewer's playback", run(s) {
      admit(["solstice", "movie-night"]); cast(s);
      s.call("olive", "create", { id: "screen", model: "crate", place: { at: [0, 0] } }); s.call("olive", "create", { id: "screen2", model: "crate", place: { at: [3, 0] } });
      s.call("olive", "set", { id: "screen", component: "video", value: { source: "solstice", description: "the solstice stage" } });
      s.call("olive", "set", { id: "screen2", component: "video", value: { source: "movie-night" } });
      V.forgetSourceState?.("movie-night");
      const now = Date.now();
      V.noteSourceState?.("solstice", { state: "live", at: now - 3000 }); const live = sayLines(s, "screen");
      V.noteSourceState?.("solstice", { state: "live", at: now - 120000 }); const stale = sayLines(s, "screen");
      return { live, stale, never: sayLines(s, "screen2") }; },
    good: (o) => /^a video screen: «the solstice stage»; its source is live \(as of [34] s ago\)$/.test(o.live?.find((l: string) => /video/.test(l)) ?? "")
      && /its source's state is unknown \(last observed 12\d s ago\)/.test(o.stale?.find((l: string) => /video/.test(l)) ?? "")
      && /source "movie-night"\); its source's state is unknown \(never observed\)/.test(o.never?.find((l: string) => /video/.test(l)) ?? "")
      && ![...(o.live ?? []), ...(o.stale ?? [])].some((l: string) => /https?:|whep|playing/.test(l)) },
  { id: "M6", what: "near past radius is refused, as sound's is; volume past 1 is refused by its range", run(s) {
      admit(["solstice"]); cast(s); s.call("olive", "create", { id: "screen", model: "crate", place: { at: [0, 0] } });
      return { near: code(s.call("olive", "set", { id: "screen", component: "video", value: { source: "solstice", near: 20, radius: 10 } })),
        vol: code(s.call("olive", "set", { id: "screen", component: "video", value: { source: "solstice", volume: 1.5 } })) }; },
    good: (o) => o.near === "bounds" && o.vol === "bounds" },
  { id: "M7", what: "what a viewer hears: authored volume × sound's distance law × their own gain (silent at radius)", run() {
      const v = { source: "solstice", volume: 0.5, near: 2, radius: 10 };
      return { at1: V.videoGain?.(v, 1), mine: V.videoGain?.(v, 1, 0.5), edge: V.videoGain?.(v, 10), mid: V.videoGain?.(v, 4), sound: (await_sound()).gainAt(4, 2, 10) }; },
    good: (o) => o.at1 === 0.5 && o.mine === 0.25 && o.edge === 0 && Math.abs(o.mid - 0.5 * o.sound) < 1e-12 },

  { id: "M9", what: "a reader of the sequencer's state frames (a browser, an mcpl agent) keeps only what the latest frame says: a source the frame no longer lists is forgotten (unknown), never kept live until it ages out; a reset forgets them all (#332 review 22, 35)", run() {
      const now = 9e12; V.forgetSourceState?.("solstice"); V.forgetSourceState?.("cinema");
      V.applyStateFrame?.({ states: [{ source: "solstice", state: "live", ageMs: 1000 }, { source: "cinema", state: "offline", ageMs: 500 }] }, now);
      const first = [V.sourceStateOf?.("solstice")?.state ?? null, V.sourceStateOf?.("cinema")?.state ?? null];
      V.applyStateFrame?.({ states: [{ source: "cinema", state: "live", ageMs: 0 }] }, now + 5000);
      const second = [V.sourceStateOf?.("solstice")?.state ?? null, V.sourceStateOf?.("cinema")?.state ?? null];
      V.forgetAllSourceStates?.(); const reset = V.sourceStateOf?.("cinema")?.state ?? null;
      // Two connection stores in one process keep same-named sources isolated without clobbering global ADMITTED (#370).
      admit(["keep-me"]);
      const a = V.createSourceStates?.(), b = V.createSourceStates?.();
      V.applyStateFrame?.({ admitted: ["solstice"], states: [{ source: "solstice", state: "live", ageMs: 1000 }] }, now, a);
      V.applyStateFrame?.({ admitted: [], states: [{ source: "solstice", state: "offline", ageMs: 500 }] }, now, b);
      const iso = [V.sourceStateOf?.("solstice", a)?.state ?? null, V.sourceStateOf?.("solstice", b)?.state ?? null];
      const admIso = [V.admittedSources?.(a), V.admittedSources?.(b)];
      V.forgetAllSourceStates?.(a);
      const afterResetA = [V.sourceStateOf?.("solstice", a)?.state ?? null, V.sourceStateOf?.("solstice", b)?.state ?? null];
      const admAfterResetA = [V.admittedSources?.(a), V.admittedSources?.(b)];
      const admittedKept = V.isAdmittedSource?.("keep-me") === true;
      return { first, second, reset, iso, admIso, afterResetA, admAfterResetA, admittedKept }; },
    good: (o) => JSON.stringify(o.first) === '["live","offline"]' && JSON.stringify(o.second) === '[null,"live"]' && o.reset === null
      && JSON.stringify(o.iso) === '["live","offline"]' && JSON.stringify(o.admIso) === '[["solstice"],[]]'
      && JSON.stringify(o.afterResetA) === '[null,"offline"]' && JSON.stringify(o.admAfterResetA) === '[[],[]]' && o.admittedKept === true },
  { id: "M10", what: "near's floor is the registry's (above 0): a near the door accepts is the near that plays, and survives the editor's normalize (#332 review 40)", run() {
      const v = { source: "solstice", volume: 1, near: 0.001, radius: 12 };
      return { gain: V.videoGain?.(v, 1), kept: V.normalizeVideo?.(v)?.video?.near }; },
    good: (o) => Math.abs(o.gain - 0.001) < 1e-9 && o.kept === 0.001 },
  { id: "M8", what: "the inspector draws the Video card from the registry (volume 0..1, this viewer's own state, mute, take down); its edits keep the door's rules; Add Video takes a source by value", run() {
      const E = (c: any) => ({ transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, ...c });
      const flat = (ops: any[]) => ops.flatMap((o) => (o.verb === "batch" ? o.args.ops : [o]));
      const sc = ES.inspectSchema?.(E({ video: { source: "solstice", volume: 0.8 } }), "t1", { mutedForMe: false, videoState: "stalled" });
      const g = sc?.groups?.find((x: any) => x.group === "video"); const vol = ES.fieldAt?.(sc, "video.volume");
      const set = (e: any) => { const r = ES.editOps(E({ video: { source: "solstice", volume: 0.8 } }), "t1", e); const op = flat(r.ops).find((o) => o.args?.component === "video"); return { errors: r.errors, verb: op?.verb, v: op?.args.value }; };
      return { keys: g?.fields?.map((f: any) => f.k ?? f.label), state: g?.fields?.find((f: any) => f.label === "on your screen")?.value, min: vol?.min, max: vol?.max,
        ok: set({ "video.volume": 0.5 }), loud: set({ "video.volume": 1.5 }), url: set({ "video.source": "http://x/whep" }), off: set({ "video.off": true }),
        add: ES.addOps?.(E({}), "t1", "Video", "solstice"), addUrl: ES.addOps?.(E({}), "t1", "Video", { source: "https://x/whep" }) }; },
    good: (o) => ["source", "description", "volume", "near", "radius", "width", "mute", "off"].every((k) => o.keys?.includes(k)) && o.state === "stalled" && o.min === 0 && o.max === 1
      && o.ok.v?.volume === 0.5 && o.loud.errors.length && !o.loud.v && /never a URL/.test(o.url.errors.join()) && o.off.verb === "delete"
      && o.add?.ops?.[0]?.args?.value?.source === "solstice" && /never a URL/.test(o.addUrl?.errors?.join() ?? "") },

  // ---------------- R: who may place a screen (the operator admits sources; placing follows the ordinary rights) ----------------
  { id: "R1", what: "a builder places a video on their own thing and on someone else's; a member, who may not build, is refused rights with needs build", run(s) {
      admit(["solstice"]); cast(s); s.call("olive", "set", { id: "@world", component: "roles:ann", value: { role: "member" } });
      s.call("bob", "create", { id: "mine", model: "crate", place: { at: [0, 0] } }); s.call("olive", "create", { id: "hers", model: "crate", place: { at: [2, 0] } });
      const own = show(s.call("bob", "set", { id: "mine", component: "video", value: { source: "solstice" } }));
      const other = show(s.call("bob", "set", { id: "hers", component: "video", value: { source: "solstice" } }));
      const m = s.call("ann", "set", { id: "mine", component: "video", value: { source: "solstice", volume: 0.5 } });
      return { own, other, member: code(m), needs: m.refused?.needs, kept: comp(s, "mine", "video")?.volume }; },
    good: (o) => o.own === "ok" && o.other === "ok" && o.member === "rights" && o.needs === "build" && o.kept === 0.8 },
  { id: "R2", what: "with build taken off builders a builder is refused; a custom role given build may place one; a lock holds a screen against a builder", run(s) {
      admit(["solstice"]); cast(s);
      s.call("olive", "create", { id: "stage", model: "crate", place: { at: [0, 0] } }); s.call("olive", "create", { id: "booth", model: "crate", place: { at: [2, 0] } });
      s.call("olive", "set", { id: "booth", component: "lock", value: true });
      const locked = s.call("bob", "set", { id: "booth", component: "video", value: { source: "solstice" } });
      // editOthers and scripts need build, so taking build off builders takes those too
      const defs = show(s.call("olive", "set", { id: "@world", component: "role-defs", value: { builder: { name: "Builder", can: { build: false, editOthers: false, scripts: false } }, crew: { name: "Crew", rank: 150, can: { build: true } } } }));
      s.call("olive", "set", { id: "@world", component: "roles:cy", value: { role: "crew" } });
      const off = s.call("bob", "set", { id: "stage", component: "video", value: { source: "solstice" } });
      s.call("cy", "create", { id: "cys", model: "crate", place: { at: [4, 0] } });
      const crew = show(s.call("cy", "set", { id: "cys", component: "video", value: { source: "solstice" } }));
      return { defs, locked: code(locked), off: code(off), needs: off.refused?.needs, crew, booth: comp(s, "booth", "video") ?? null }; },
    good: (o) => o.defs === "ok" && o.locked === "locked" && o.off === "rights" && o.needs === "build" && o.crew === "ok" && o.booth === null },

  { id: "K2", what: "a screen round-trips through componentsOf and entityOf as a sound does", run() {
      const bag = { video: { source: "solstice", volume: 0.5, description: "the solstice stage" } };
      let back: any; try { back = CO.entityOf?.(CO.componentsOf?.(bag)); } catch (e) { back = { threw: String(e?.message ?? e) }; }
      return { back: back?.video ?? back }; },
    good: (o) => o.back?.source === "solstice" && o.back.volume === 0.5 && o.back.description === "the solstice stage" },
  { id: "M12", what: "an over-long description is refused on a write and clipped on a read, as sound's and picture's (main ef068a45a, #175): the inspector shows a stored one, and an edit past the cap sends nothing", run() {
      const long = "x".repeat(201), E = (c: any) => ({ transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, ...c });
      const w = V.normalizeVideo?.({ source: "solstice", description: long }), r = V.normalizeVideo?.({ source: "solstice", description: long }, { clip: true });
      const sc = ES.inspectSchema?.(E({ video: { source: "solstice", description: long } }), "t1", {});
      const warned = (sc?.groups?.find((x: any) => x.group === "video")?.fields ?? []).some((f: any) => /not shown/.test(String(f.value ?? "")));
      const ed = ES.editOps?.(E({ video: { source: "solstice" } }), "t1", { "video.description": long });
      // the browser host reads a stored bag the same way (as main pins its realizers: shape-render-test DS7), so a screen written before the cap isn't taken down
      let host = ""; try { host = fs.readFileSync(TREE + "client/lib/realize/videos.js", "utf8"); } catch {}
      return { write: w?.ok, why: w?.why, read: r?.ok, len: r?.video?.description?.length, warned, edErrors: ed?.errors?.length ?? null, edOps: ed?.ops?.length ?? null,
        hostClips: /normalizeVideo\(data, \{ clip: true \}\)/.test(host) }; },
    good: (o) => o.write === false && /201 characters \(at most 200\)/.test(o.why ?? "") && o.read === true && o.len === 200 && o.warned === false && o.edErrors > 0 && o.edOps === 0 && o.hostClips },
  { id: "M11", what: "a published blueprint holding a screen places a copy that keeps it (the door's blueprints: publish, create {from})", run(s) {
      const video = { source: "solstice", volume: 0.5, description: "the solstice stage" };
      admit(["solstice"]); cast(s); s.call("olive", "create", { id: "screen", model: "crate", place: { at: [0, 0] } });
      const set = show(s.call("olive", "set", { id: "screen", component: "video", value: video }));
      const pub = s.call("olive", "publish", { from: "screen", name: "a screen" }); const h = pub.notes?.find((n: any) => n.record)?.record;
      const made = h ? show(s.call("olive", "create", { from: h, at: { pos: [3, 0, 3] } })) : "no record";
      const st = s.w().state(); const copy = Object.keys(st.entities).find((x) => st.entities[x].c["copy-of"]?.from === h);
      return { set, pub: show(pub), made, copied: copy ? st.entities[copy].c.video ?? null : "no copy" }; },
    good: (o) => o.set === "ok" && o.pub === "ok" && o.made === "ok" && o.copied?.source === "solstice" && o.copied.description === "the solstice stage" },

  // ---------------- B: the broker ----------------
  { id: "M13", what: "the inspector offers what the door takes: its near and radius sliders stop at the spec's caps (Hesperus, #332 in-shape 4)", run() {
      const sc = ES?.inspectSchema?.({ model: "crate", pos: [0, 0, 0], video: { source: "solstice" } }, "thing", { box: [[-0.3, 0, -0.3], [0.3, 0.6, 0.3]], parts: [] });
      const g = sc?.groups?.find?.((x) => x.group === "video");
      const max = Object.fromEntries((g?.fields ?? []).filter((f) => f.k === "near" || f.k === "radius").map((f) => [f.k, f.max]));
      const spec = CS?.COMPONENTS?.video?.ranges ?? {};
      return { max, spec: { near: spec.near?.max, radius: spec.radius?.max }, clamp: V?.normalizeVideo?.({ source: "solstice", radius: 150 })?.video?.radius }; },
    good: (o) => o.max.near === o.spec.near && o.max.radius === o.spec.radius && o.spec.radius === 100 && o.clamp === o.spec.radius },
  { id: "M14", what: "Add Component › Video asks which admitted source, from the sequencer's state frame, and the pick adds it; with none admitted it says so (Hesperus, #332 in-shape 3)", run() {
      const ent = { model: "crate", pos: [0, 0, 0] };
      V.applyStateFrame?.({ states: [], admitted: ["solstice", "movie-night"] });
      const ask = ES?.addOps?.(ent, "thing", "Video");
      const pick = ES?.addOps?.(ent, "thing", "Video", "movie-night");
      V.applyStateFrame?.({ states: [], admitted: [] });
      const none = ES?.addOps?.(ent, "thing", "Video");
      const menu = (admitted) => { V.applyStateFrame?.({ states: [], admitted }); const a = ES?.inspectSchema?.(ent, "thing", { box: [[-0.3, 0, -0.3], [0.3, 0.6, 0.3]], parts: [] })?.sections?.add?.find((x) => x.name === "Video"); return { blocked: a?.blocked ?? null, asks: a?.asks ?? null }; };
      const offered = menu(["solstice"]), closed = menu([]);
      return { offered, closed, ask: { ops: ask?.ops?.length, options: ask?.choice?.options?.map((o) => o.v) }, pick: pick?.ops?.[0]?.value?.source ?? pick?.ops?.[0]?.data?.source ?? JSON.stringify(pick?.ops?.[0] ?? null).match(/movie-night/)?.[0], none: none?.errors?.[0] ?? null, noneChoice: !!none?.choice }; },
    good: (o) => !o.offered.blocked && o.offered.asks === "source" && /VIDEO_SOURCES/.test(o.closed.blocked ?? "") && o.ask.ops === 0 && o.ask.options?.join() === "solstice,movie-night" && o.pick === "movie-night" && /VIDEO_SOURCES|admits no/.test(o.none ?? "") && !o.noneChoice },
  { id: "M15", what: "spatial off is sound's even law: full inside the taper, sound's same 5% fade to silence at the radius, not a step (Hesperus, #332 in-shape optional; video's spec says sound's law)", run() {
      const v = { source: "solstice", volume: 1, near: 1.5, radius: 10, spatial: false }, R = 10, t0 = 0.95 * R;
      const at = (d) => V.videoGain?.(v, d);
      const even = (d) => SOUND.evenGainAt?.(d, R);
      const ds = [0, 5, t0, 9.6, 9.75, 9.9, 9.999, 10, 11];
      return { video: ds.map(at), sound: ds.map(even) }; },
    good: (o) => o.video[0] === 1 && o.video[1] === 1 && o.video[2] === 1 && o.video[3] > 0 && o.video[3] < 1 && o.video[4] < o.video[3] && o.video[5] < o.video[4] && o.video[6] < 0.001 && o.video[7] === 0 && o.video[8] === 0 && o.video.every((g, i) => g === o.sound[i]) },
  { id: "M16", what: "set origin here carries the screen with the model to the body part, as it carries a picture, so it stays put in the world (Hesperus, #332 round 2)", run() {
      const T = { pos: [10, 0, 5], q: [0, 0, 0, 1], scale: [1, 1, 1] };
      const plan = (extra) => OBJ?.originPlan?.({ transform: T, model: "crate", ...extra }, [], [2, 0, 0]);
      const vid = plan({ video: { source: "solstice" } }), pic = plan({ picture: { src: "store/images/x.png" } });
      return { video: { body: Object.keys(vid?.body ?? {}), drop: vid?.drop ?? [], refused: vid?.refused ?? null }, picture: { body: Object.keys(pic?.body ?? {}), drop: pic?.drop ?? [] } }; },
    good: (o) => !o.video.refused && o.video.body.includes("model") && o.video.body.includes("video") && o.video.drop.includes("video") && o.picture.body.includes("picture") && o.picture.drop.includes("picture") },
  { id: "B1", what: "the registry: a credential inside a URL, a bad id, an api without a path, a non-http WHEP are dropped by id; a good entry is admitted", run() {
      const { sources, dropped } = VS.parseRegistry?.({ sources: { solstice: { whep: `${APP}/screen/whep`, api: APP, path: "screen" },
        "creds-in-url": { whep: "http://user:pw@host/screen/whep" }, "Bad.Id": { whep: `${APP}/x/whep` }, "no-path": { whep: `${APP}/x/whep`, api: APP }, "rtmp-src": { whep: "rtmp://host/screen" } } }) ?? {};
      return { ids: sources?.map((x: any) => x.id), dropped }; },
    good: (o) => JSON.stringify(o.ids) === '["solstice"]' && ["creds-in-url", "Bad.Id", "no-path", "rtmp-src"].every((x) => o.dropped?.includes(x)) },
  { id: "B2", what: "the source state: no path → offline; ready but bytes not flowing → offline; bytes flowing → live; first read waits for a baseline; an unreachable appliance writes nothing (it goes stale); ended is the operator's word", async run() {
      install(REG()); V.forgetSourceState?.("solstice"); const st = () => V.sourceStateOf?.("solstice")?.state ?? null; const obs = async () => { await VS.observeAll?.(); };
      FAKE.paths = {}; FAKE.apiDown = false; await obs(); const missing = st();
      FAKE.paths.screen = { ready: true, bytesReceived: 100 }; V.forgetSourceState?.("solstice"); await obs(); const first = st();
      await obs(); const stuck = st();
      FAKE.paths.screen = { ready: true, bytesReceived: 500 }; await obs(); const live = st();
      V.forgetSourceState?.("solstice"); install({ sources: { solstice: { whep: `${APP}/screen/whep`, api: "http://127.0.0.1:1", path: "screen" } } }); await obs(); const down = st();
      install(REG({ solstice: { whep: `${APP}/screen/whep`, api: APP, path: "screen", ended: true } })); await obs(); const ended = st();
      return { missing, first, stuck, live, down, ended }; },
    good: (o) => o.missing === "offline" && o.first === null && o.stuck === "offline" && o.live === "live" && o.down === null && o.ended === "ended" },
  { id: "B3", what: "an offer reaches the appliance with the operator's read credential and the viewer's SDP; the answer comes back; nothing the viewer receives names the endpoint or the credential", async run() {
      install(REG()); FAKE.log = []; FAKE.whepStatus = 201; const w = fakeWorld({ source: "solstice" }); const { c, sent } = viewer(w);
      const r = await VS.offer?.(c, { id: "screen", sdp: "v=0 the-offer", req: "r1" }, 1e9); await tick();
      // what the offer returns and everything the broker sent the viewer meanwhile
      const post = FAKE.log.find((x) => x.method === "POST"); const said = JSON.stringify([r, ...sent]);
      return { type: r?.type, sdp: r?.sdp, auth: post?.auth, body: post?.body, leak: [APP, String(fake.port), "s3cret", "whep", "Basic"].filter((x) => said.includes(x)) }; },
    good: (o) => o.type === "video-answer" && /answer-for:v=0 the-offer/.test(o.sdp ?? "") && o.auth === "Basic " + Buffer.from(SECRET).toString("base64") && o.body === "v=0 the-offer" && o.leak.length === 0 },
  { id: "B4", what: "a viewer offers at most once every 2 s and holds at most 4 screens (a new offer for a screen it holds replaces that one); a spectator, an unadmitted source (before anything reaches an appliance) and a missing video are refused in words", async run() {
      install(REG()); FAKE.whepStatus = 201; FAKE.delays = []; const w = fakeWorld({ source: "solstice" }, ["s2", "s3", "s4", "s5"]); const { c } = viewer(w);
      const t = 2e9; const a = await VS.offer?.(c, { id: "screen", sdp: "o" }, t); const b = await VS.offer?.(c, { id: "s2", sdp: "o" }, t + 500);
      for (const [i, id] of ["s2", "s3", "s4"].entries()) await VS.offer?.(c, { id, sdp: "o" }, t + (i + 1) * 3000);
      const capped = await VS.offer?.(c, { id: "s5", sdp: "o" }, t + 20000);
      const again = await VS.offer?.(c, { id: "screen", sdp: "o" }, t + 25000);
      const spec = await VS.offer?.({ world: w, spectator: true }, { id: "screen", sdp: "o" }, t);
      const posts = FAKE.log.filter((x) => x.method === "POST").length;
      const w2 = fakeWorld({ source: "elsewhere" }); const { c: c2 } = viewer(w2); const unadm = await VS.offer?.(c2, { id: "screen", sdp: "o" }, t);
      const prefetch = FAKE.log.filter((x) => x.method === "POST").length - posts;
      const w3 = { state: { entities: { screen: { pos: [0, 0, 0], yaw: 0 } } }, clients: new Set(), sight: SEES_ALL }; const { c: c3 } = viewer(w3); const novid = await VS.offer?.(c3, { id: "screen", sdp: "o" }, t);
      const held = VS.sessionCount?.(c);
      for (const s of [...w.clients]) w.clients.delete(s); await VS.sweep?.();
      return { a: a?.type, b: b?.why, capped: capped?.why, again: again?.type, spec: spec?.why, unadm: unadm?.why, novid: novid?.why, held, prefetch }; },
    good: (o) => o.prefetch === 0 && o.a === "video-answer" && /too soon/.test(o.b ?? "") && /at most 4/.test(o.capped ?? "") && o.again === "video-answer" && o.held === 4 && /only someone in this world/.test(o.spec ?? "") && /isn't admitted/.test(o.unadm ?? "") && /has no video/.test(o.novid ?? "") },
  { id: "B8", what: "offers at the appliance together: they hold slots (the cap can't be passed by overlapping them), and for one screen only the newest offer's session is kept, whichever answer lands first (I.M.'s two finds on #5)", async run() {
      install(REG()); FAKE.whepStatus = 201; const t = 3e9;
      const held = async (delays: number[], ids: string[], more: string[] = []) => {
        FAKE.log = []; FAKE.delays = [...delays]; const w = fakeWorld({ source: "solstice" }, more); const { c, sent } = viewer(w);
        const rs = await Promise.all(ids.map((id, i) => VS.offer?.(c, { id, sdp: "o", req: `r${i}` }, t + i * 3000))); await tick();
        const out = { rs: rs.map((r: any) => r?.type === "video-answer" ? "answer" : r?.why), held: VS.sessionCount?.(c), posts: FAKE.log.filter((x) => x.method === "POST").length,
          dels: FAKE.log.filter((x) => x.method === "DELETE").length, closed: sent.filter((m) => m.type === "video-closed").map((m) => m.why) };
        w.clients.delete(c); await VS.sweep?.(); return out; };
      return { overlap: await held([200, 200, 200, 200, 200, 200], ["screen", "s2", "s3", "s4", "s5", "s6"], ["s2", "s3", "s4", "s5", "s6"]),
        oldLate: await held([300, 0], ["screen", "screen"]), oldFirst: await held([100, 300], ["screen", "screen"]), settled: await held([], ["screen"]).then(async () => {
          FAKE.log = []; FAKE.delays = []; const w = fakeWorld({ source: "solstice" }); const { c, sent } = viewer(w);
          await VS.offer?.(c, { id: "screen", sdp: "o" }, t); const r = await VS.offer?.(c, { id: "screen", sdp: "o" }, t + 3000); await tick();
          const out = { r: r?.type, held: VS.sessionCount?.(c), dels: FAKE.log.filter((x) => x.method === "DELETE").length, closed: sent.filter((m) => m.type === "video-closed").map((m) => m.why) };
          w.clients.delete(c); await VS.sweep?.(); return out; }) }; },
    good: (o) => o.overlap.held === 4 && o.overlap.posts === 4 && o.overlap.rs.filter((x: string) => x === "answer").length === 4 && o.overlap.rs.filter((x: string) => /at most 4/.test(x ?? "")).length === 2
      && ["oldLate", "oldFirst"].every((k) => o[k].held === 1 && o[k].posts === 2 && o[k].dels === 1 && /replaced/.test(o[k].rs[0] ?? "") && o[k].rs[1] === "answer")
      && o.settled.r === "video-answer" && o.settled.held === 1 && o.settled.dels === 1 && /replaced/.test(o.settled.closed[0] ?? "") },
  { id: "B5", what: "a session ends, its appliance resource is DELETEd and the viewer told, when the screen's source changes, when the video comes down, and when the viewer leaves", async run() {
      install(REG({ "movie-night": { whep: `${APP}/movie/whep` } })); FAKE.whepStatus = 201;
      const run1 = async (mutate: (w: any, c: any) => void) => { FAKE.log = []; const w = fakeWorld({ source: "solstice" }); const { c, sent } = viewer(w);
        const r = await VS.offer?.(c, { id: "screen", sdp: "o" }, Date.now() + Math.random() * 1e9); mutate(w, c); await VS.sweep?.(); await tick();
        return { opened: r?.type === "video-answer", del: FAKE.log.filter((x) => x.method === "DELETE").length, closed: sent.find((m) => m.type === "video-closed")?.why, left: VS.sessionCount?.(c) }; };
      return { changed: await run1((w) => { w.state.entities.screen.video = { source: "movie-night" }; }),
        down: await run1((w) => { delete w.state.entities.screen.video; }),
        left: await run1((w, c) => { w.clients.delete(c); }),
        steady: await run1(() => {}) }; },
    good: (o) => ["changed", "down", "left"].every((k) => o[k].opened && o[k].del === 1 && o[k].closed && o[k].left === 0) && /changed/.test(o.changed.closed) && /left/.test(o.left.closed)
      && o.steady.opened && o.steady.del === 0 && o.steady.left === 1 },
  { id: "B6", what: "the operator revokes a source: its sessions are closed and DELETEd, its observation forgotten, and the door refuses it", async run(s) {
      install({ sources: {} }); await tick(); install(REG()); FAKE.log = []; FAKE.whepStatus = 201; const w = fakeWorld({ source: "solstice" }); const { c, sent } = viewer(w);
      await VS.offer?.(c, { id: "screen", sdp: "o" }, 5e9); V.noteSourceState?.("solstice", { state: "live", at: Date.now() });
      install({ sources: {} }); await until("the revoke's DELETE reaches the appliance", () => FAKE.log.some((x) => x.method === "DELETE"), { ms: 5000 }).catch(() => {});
      cast(s); s.call("olive", "create", { id: "screen", model: "crate", place: { at: [0, 0] } });
      return { del: FAKE.log.filter((x) => x.method === "DELETE").length, closed: sent.find((m) => m.type === "video-closed")?.why, obs: V.sourceStateOf?.("solstice"), left: VS.sessionCount?.(c),
        door: code(s.call("olive", "set", { id: "screen", component: "video", value: { source: "solstice" } })) }; },
    good: (o) => o.del === 1 && /revoked/.test(o.closed ?? "") && o.obs === null && o.left === 0 && o.door === "not-found" },
  { id: "B9", what: "an offer whose answer has passed its checks records its session at once: a newer offer for the screen landing while the older one's DELETE is still at the appliance leaves one session, the newer (#332 review 2)", async run() {
      install(REG()); FAKE.whepStatus = 201; FAKE.delays = []; FAKE.deleteDelay = 0; FAKE.log = []; const t = 9e9;
      const w = fakeWorld({ source: "solstice" }); const { c, sent } = viewer(w);
      await VS.offer?.(c, { id: "screen", sdp: "o", req: "s0" }, t);              // the screen's settled session
      let release!: () => void; FAKE.deleteHold = new Promise<void>((r) => { release = r; });   // its DELETE is held at the appliance
      const a = VS.offer?.(c, { id: "screen", sdp: "o", req: "a" }, t + 3000);     // passes its checks, then replaces s0
      await until("offer a has its answer and its DELETE of the settled session is out", () => FAKE.log.some((x) => x.method === "DELETE"));
      const b = await VS.offer?.(c, { id: "screen", sdp: "o", req: "b" }, t + 6000); // lands while a's DELETE is held
      release(); FAKE.deleteHold = null; const ra = await a;
      await until("every DELETE has landed", () => FAKE.log.filter((x) => x.method === "DELETE").length >= 2, { ms: 5000 }).catch(() => {});
      const held = VS.sessionCount?.(c);
      const closedFor = sent.filter((m) => m.type === "video-closed").map((m) => m.session);
      w.clients.delete(c); await VS.sweep?.();
      return { a: ra?.type, b: b?.type, held, newerKept: !closedFor.includes(b?.session) }; },
    good: (o) => o.b === "video-answer" && o.held === 1 && o.newerKept },
  { id: "B10", what: "every refusal and every close carries a typed code beside its words, so a viewer decides retrying by the code and never by the wording (a source id holding 'ended' is still a source that isn't publishing) (#332 review 3)", async run() {
      install(REG({ "extended-cut": { whep: `${APP}/cut/whep` }, gone: { whep: `${APP}/gone/whep`, ended: true } })); FAKE.whepStatus = 201; FAKE.delays = []; FAKE.deleteDelay = 0; const t = 11e9;
      const w = fakeWorld({ source: "solstice" }, ["s2", "s3", "s4", "s5"]); w.state.entities.cut = { pos: [0, 0, 0], yaw: 0, video: { source: "extended-cut" } };
      w.state.entities.old = { pos: [0, 0, 0], yaw: 0, video: { source: "gone" } }; w.state.entities.bare = { pos: [0, 0, 0], yaw: 0 };
      const { c, sent } = viewer(w); const at = (i: number) => t + i * 3000;
      const spec = await VS.offer?.({ world: w, spectator: true }, { id: "screen", sdp: "o" }, t);
      await VS.offer?.(c, { id: "screen", sdp: "o" }, at(0)); const soon = await VS.offer?.(c, { id: "s2", sdp: "o" }, at(0) + 500);
      const novid = await VS.offer?.(c, { id: "bare", sdp: "o" }, at(1));
      const ended = await VS.offer?.(c, { id: "old", sdp: "o" }, at(2));
      FAKE.whepStatus = 404; const cut = await VS.offer?.(c, { id: "cut", sdp: "o" }, at(3)); FAKE.whepStatus = 201;
      for (const [i, id] of ["s2", "s3", "s4"].entries()) await VS.offer?.(c, { id, sdp: "o" }, at(4 + i));
      const cap = await VS.offer?.(c, { id: "s5", sdp: "o" }, at(8));
      const w2 = fakeWorld({ source: "elsewhere" }); const { c: c2 } = viewer(w2); const unadm = await VS.offer?.(c2, { id: "screen", sdp: "o" }, t);
      w.state.entities.s2.video = { source: "extended-cut" }; await VS.sweep?.(); await tick();
      install(REG({ "extended-cut": { whep: `${APP}/cut/whep` } })); install({ sources: { "extended-cut": { whep: `${APP}/cut/whep` } } }); await tick(); await tick();
      const closes = sent.filter((m) => m.type === "video-closed").map((m) => m.code);
      w.clients.delete(c); w2.clients.delete(c2); await VS.sweep?.();
      const pick = (r: any) => ({ code: r?.code, retryAfterMs: r?.retryAfterMs });
      return { spec: pick(spec), soon: pick(soon), novid: pick(novid), ended: pick(ended), cut: pick(cut), cap: pick(cap), unadm: pick(unadm), closes }; },
    good: (o) => o.spec.code === "spectator" && o.soon.code === "too-soon" && o.soon.retryAfterMs > 0 && o.soon.retryAfterMs <= 2000 && o.novid.code === "no-video" && o.ended.code === "ended"
      && o.cut.code === "not-publishing" && o.cap.code === "cap" && o.unadm.code === "not-admitted" && o.closes.includes("changed") && o.closes.includes("revoked") },
  { id: "B11", what: "what the appliance answers is checked before it is used: a Location on another origin is never DELETEd with the read credential, a 201 with no Location (a session nobody could close) is refused, and a 201 with an empty answer is DELETEd and refused (#332 review 17, 26, 27)", async run() {
      install(REG()); FAKE.whepStatus = 201; FAKE.delays = []; FAKE.deleteDelay = 0; const t = 13e9;
      const one = async (answer: any, i: number) => { FAKE.log = []; FAKE.answer = answer; const w = fakeWorld({ source: "solstice" }); const { c } = viewer(w);
        const r = await VS.offer?.(c, { id: "screen", sdp: "o" }, t + i * 3000); FAKE.answer = null; const held = VS.sessionCount?.(c);
        w.clients.delete(c); await VS.sweep?.(); await tick(); await tick();
        return { r: r?.type === "video-answer" ? "answer" : r?.code, held, dels: FAKE.log.filter((x) => x.method === "DELETE").map((x) => x.path) }; };
      FOREIGN.log = []; const foreign = { ...(await one({ location: `http://127.0.0.1:${foreignServer.port}/collect` }, 0)), got: FOREIGN.log.length };
      const none = await one({ location: null }, 1);
      const empty = await one({ body: "" }, 2);
      return { foreign, none, empty }; },
    good: (o) => o.foreign.got === 0 && o.foreign.r === "refused" && o.foreign.held === 0 && o.none.r === "refused" && o.none.held === 0 && o.empty.r === "refused" && o.empty.dels.length === 1 && o.empty.held === 0 },
  { id: "B12", what: "an offer is checked again after the appliance answers: a source revoked meanwhile, or a viewer moved to another world, gets no session, and the appliance's is DELETEd (#332 review 28)", async run() {
      install(REG()); FAKE.whepStatus = 201; FAKE.answer = null; FAKE.deleteDelay = 0; const t = 15e9;
      const hold = () => { let r!: () => void; FAKE.postHold = new Promise<void>((x) => { r = x; }); return () => { FAKE.postHold = null; r(); }; };
      const atAppliance = (n: number) => until("the offer is at the appliance", () => FAKE.log.filter((x) => x.method === "POST").length >= n);
      const dels = (n: number) => until("the session's DELETE reaches the appliance", () => FAKE.log.filter((x) => x.method === "DELETE").length >= n, { ms: 5000 }).catch(() => {});
      FAKE.log = []; FAKE.delays = []; let go = hold(); const w = fakeWorld({ source: "solstice" }); const { c } = viewer(w);
      const p1 = VS.offer?.(c, { id: "screen", sdp: "o" }, t); await atAppliance(1);
      install({ sources: {} }); install(REG({ solstice: { whep: `${APP}/screen/whep`, user: "reader", pass: "other-key-now", api: APP, path: "screen" } }));
      go(); const r1 = await p1; await dels(1); const held1 = VS.sessionCount?.(c); const dels1 = FAKE.log.filter((x) => x.method === "DELETE").length;
      w.clients.delete(c); await VS.sweep?.();
      FAKE.log = []; go = hold(); const wa = fakeWorld({ source: "solstice" }), wb = fakeWorld({ source: "solstice" }); const { c: c2 } = viewer(wa);
      const p2 = VS.offer?.(c2, { id: "screen", sdp: "o" }, t + 3000); await atAppliance(1);
      wa.clients.delete(c2); c2.world = wb; wb.clients.add(c2);
      go(); const r2 = await p2; await dels(1); const held2 = VS.sessionCount?.(c2); const dels2 = FAKE.log.filter((x) => x.method === "DELETE").length;
      wb.clients.delete(c2); await VS.sweep?.();
      // an unrelated reload (the same entry, read again) while an offer is at the appliance changes nothing for it
      install(REG()); FAKE.log = []; go = hold(); const w3 = fakeWorld({ source: "solstice" }); const { c: c3 } = viewer(w3);
      const p3 = VS.offer?.(c3, { id: "screen", sdp: "o" }, t + 6000); await atAppliance(1);
      install(REG({ other: { whep: `${APP}/other/whep` } }));
      go(); const r3 = await p3; const held3 = VS.sessionCount?.(c3);
      w3.clients.delete(c3); await VS.sweep?.(); install(REG());
      return { r1: r1?.code ?? r1?.type, held1, dels1, r2: r2?.code ?? r2?.type, held2, dels2, r3: r3?.type, held3 }; },
    good: (o) => o.r1 !== "video-answer" && o.held1 === 0 && o.dels1 === 1 && o.r2 !== "video-answer" && o.held2 === 0 && o.dels2 === 1 && o.r3 === "video-answer" && o.held3 === 1 },
  { id: "B13", what: "a registry reload that changes an entry under the same id closes that source's sessions and forgets what was observed of it; one that marks it ended says so by its code (#332 review 20)", async run() {
      install(REG()); FAKE.whepStatus = 201; FAKE.answer = null; FAKE.delays = []; FAKE.deleteDelay = 0; const t = 17e9;
      const run1 = async (next: any, i: number, wantDel: boolean) => { FAKE.log = []; const w = fakeWorld({ source: "solstice" }); const { c, sent } = viewer(w);
        await VS.offer?.(c, { id: "screen", sdp: "o" }, t + i * 3000); V.noteSourceState?.("solstice", { state: "live", at: Date.now() });
        install(next); if (wantDel) await until("the change's DELETE reaches the appliance", () => FAKE.log.some((x) => x.method === "DELETE"), { ms: 5000 }).catch(() => {}); else await tick();
        const out = { closed: sent.filter((m) => m.type === "video-closed").map((m) => m.code), held: VS.sessionCount?.(c), obs: V.sourceStateOf?.("solstice")?.state ?? null, dels: FAKE.log.filter((x) => x.method === "DELETE").length };
        w.clients.delete(c); await VS.sweep?.(); install(REG()); return out; };
      const moved = await run1(REG({ solstice: { whep: `${APP}/elsewhere/whep`, user: "reader", pass: "s3cret-read-key", api: APP, path: "elsewhere" } }), 0, true);
      const ended = await run1(REG({ solstice: { whep: `${APP}/screen/whep`, user: "reader", pass: "s3cret-read-key", api: APP, path: "screen", ended: true } }), 1, true);
      const same = await run1(REG(), 2, false);
      return { moved, ended, same }; },
    good: (o) => o.moved.closed.length === 1 && o.moved.held === 0 && o.moved.obs === null && o.moved.dels === 1 && o.ended.closed[0] === "ended" && o.ended.held === 0 && o.ended.obs === "ended"
      && o.same.closed.length === 0 && o.same.held === 1 && o.same.obs === "live" },
  { id: "B14", what: "the source state never asserts what it can't see: a source that comes back ready after an offline read forgets the offline until bytes are measured; a ready path with no byte counter asserts nothing (#332 review 36, 37)", async run() {
      install(REG()); const st = () => V.sourceStateOf?.("solstice")?.state ?? null; FAKE.apiDown = false;
      V.forgetSourceState?.("solstice"); FAKE.paths = {}; await VS.observeAll?.(); const missing = st();
      FAKE.paths.screen = { ready: true, bytesReceived: 100 }; await VS.observeAll?.(); const backFirst = st();
      FAKE.paths.screen = { ready: true, bytesReceived: 200 }; await VS.observeAll?.(); const live = st();
      FAKE.paths.screen = { ready: true }; await VS.observeAll?.(); const noCounter = st();
      FAKE.paths = {}; return { missing, backFirst, live, noCounter }; },
    good: (o) => o.missing === "offline" && o.backFirst === null && o.live === "live" && o.noCounter === "live" },
  { id: "B15", what: "an appliance that redirects is not followed (the viewer's SDP and the state poll never reach another origin), and an answer past SDP_MAX is refused and its session closed (Hesperus, #332 in-shape optional)", async run() {
      install(REG()); FAKE.whepStatus = 201; FAKE.answer = null; FAKE.delays = []; FAKE.deleteDelay = 0; FOREIGN.log = []; FAKE.redirect = true;
      const w = fakeWorld({ source: "solstice" }); const { c } = viewer(w);
      const redirected = await VS.offer?.(c, { id: "screen", sdp: "v=0 the-secret-offer" }, 21e9);
      V.forgetSourceState?.("solstice"); FAKE.paths = { screen: { ready: true, bytesReceived: 1 } }; await VS.observeAll?.();
      const foreign = FOREIGN.log.map((x) => `${x.method}:${x.body?.length ?? 0}`); FAKE.redirect = false;
      FAKE.log = []; FAKE.answer = { body: "v=0\r\n" + "a=x\r\n".repeat(Math.ceil(((VS.SDP_MAX ?? 65536) + 1) / 5)) };
      const { c: c2 } = viewer(fakeWorld({ source: "solstice" }));
      const big = await VS.offer?.(c2, { id: "screen", sdp: "v=0 o" }, 23e9); await tick(); FAKE.answer = null;
      return { redirected: { type: redirected?.type, code: redirected?.code }, foreign, big: { type: big?.type, code: big?.code, why: big?.why, sdpLen: big?.sdp?.length ?? 0 }, closed: FAKE.log.filter((x) => x.method === "DELETE").length, held: VS.sessionCount?.(c2) }; },
    good: (o) => o.redirected.type === "video-error" && o.foreign.length === 0 && o.big.type === "video-error" && o.big.code === "refused" && /larger/.test(o.big.why ?? "") && o.big.sdpLen === 0 && o.closed === 1 && o.held === 0 },
  { id: "B16", what: "a session's DELETE that redirects isn't followed, and a state reply past STATE_MAX is ignored (the source isn't called live from it)", async run() {
      install(REG()); FAKE.whepStatus = 201; FAKE.answer = null; FAKE.delays = []; FAKE.deleteDelay = 0; FOREIGN.log = [];
      const { c } = viewer(fakeWorld({ source: "solstice" }));
      const ok = await VS.offer?.(c, { id: "screen", sdp: "v=0 o" }, 25e9);
      FAKE.redirectDelete = true; await VS.close?.(c, { session: ok?.session }); await tick(); FAKE.redirectDelete = false;
      const foreignDeletes = FOREIGN.log.filter((x) => x.method === "DELETE").length;
      const st = () => V.sourceStateOf?.("solstice")?.state ?? null;
      V.forgetSourceState?.("solstice"); FAKE.paths = { screen: { ready: true, bytesReceived: 100 } }; await VS.observeAll?.();
      FAKE.paths = { screen: { ready: true, bytesReceived: 200, pad: "x".repeat((VS.STATE_MAX ?? 65536) + 1) } }; await VS.observeAll?.(); const big = st();
      FAKE.paths = { screen: { ready: true, bytesReceived: 300 } }; await VS.observeAll?.(); const after = st(); FAKE.paths = {};
      return { offered: ok?.type, foreignDeletes, big, after }; },
    good: (o) => o.offered === "video-answer" && o.foreignDeletes === 0 && o.big !== "live" && o.after === "live" },
  { id: "B17", what: "a viewer who travels takes no sessions along: retireClient closes the old world's at once, so the first offer in the new world isn't refused at the 4-screen cap (Hesperus, #332 in-shape optional)", async run() {
      install(REG()); FAKE.whepStatus = 201; FAKE.answer = null; FAKE.delays = []; FAKE.deleteDelay = 0; FAKE.log = [];
      const w = fakeWorld({ source: "solstice" }, ["s2", "s3", "s4"]); const { c, sent } = viewer(w); const t = 31e9;
      for (const [i, id] of ["screen", "s2", "s3", "s4"].entries()) await VS.offer?.(c, { id, sdp: "o" }, t + i * 3000);
      const held = VS.sessionCount?.(c);
      const w2 = fakeWorld({ source: "solstice" }, ["lobby"]); w.clients.delete(c); c.world = w2; w2.clients.add(c);   // the travel
      const control = await VS.offer?.(c, { id: "lobby", sdp: "o" }, t + 20000);   // before retiring: the old four still count
      await VS.retireClient?.(c);
      const after = VS.sessionCount?.(c), deletes = FAKE.log.filter((x) => x.method === "DELETE").length;
      const fresh = await VS.offer?.(c, { id: "lobby", sdp: "o" }, t + 30000);
      const told = sent.filter((m) => m.type === "video-closed").length;
      return { held, control: control?.code ?? control?.type, after, deletes, fresh: fresh?.type, told }; },
    good: (o) => o.held === 4 && o.control !== "video-answer" && o.after === 0 && o.deletes === 4 && o.fresh === "video-answer" && o.told === 4 },
  { id: "B7", what: "what a world is told: each admitted source's state with its AGE (ms), never a timestamp, never an endpoint", run() {
      install(REG()); const now = 7e12; V.noteSourceState?.("solstice", { state: "live", at: now - 2500 });
      const f = VS.stateFrame?.(now); return { f, s: JSON.stringify(f) }; },
    good: (o) => o.f?.type === "video-state" && o.f.states?.[0]?.source === "solstice" && o.f.states[0].state === "live" && o.f.states[0].ageMs === 2500 && !/at"|http|whep|s3cret/.test(o.s) },
];
function await_sound() { return SOUND; }
const SOUND = await import(TREE + "shared/sound.js");

// rows counted by the gate's one scaffold (test/gate/suite.ts): `ok   `/`FAIL ` lines, --only, the summary and the exit
const S = suite("video-check", { cap: 600 });
for (const c of cases) {
  if (!S.runs(c.id)) continue;
  let o: any, ok = false;
  try { o = await c.run(session()); ok = !!c.good(o); } catch (e) { o = { threw: String(e?.message ?? e).slice(0, 200) }; }
  S.check(`${c.id} ${c.what}`, ok, o);
}
fake.stop(true); foreignServer.stop(true);
S.done();

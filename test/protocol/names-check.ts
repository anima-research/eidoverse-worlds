// test/protocol/names-check.ts — names carry no body plan and set no kind against another (R 10-17 14:34–14:41, before
// release). Each row red first (against BASE: `--control` extracts it and runs every row there) and most held
// by a mutation below (P1 has none); G rows are guards (green at base by design: what must NOT change).
//   bun test/protocol/names-check.ts                 every row
//   bun test/protocol/names-check.ts --only P1,C1    just those
//   bun test/protocol/names-check.ts --tree <dir>    against another checkout (a mutant, or the base)
//   bun test/protocol/names-check.ts --mutants       remove each fix in turn (a copy of shared/, server/, mcpl/, client/lib,
//                                                     spec/, docs/, AGENTS.md): its rows must go red; a no-op control stays green
//   bun test/protocol/names-check.ts --control       every non-guard row must be red at BASE
// Rows:
//   N   refusal codes: hold-limit, beneath, not-pushable (were hands-full, underfoot, no-body); the old words are never given nor mapped (N3)
//   P   punt keeps its name; its flag is contact: true (shove: true refused, naming contact); docs say no kick/feet
//   T   @world trusted-components (was trusted): the registry, the door, drafts.js reading the old key too (no load renames it)
//   C   consent: the kind classes (C1: drag/occupy/carry are displace; no move class) and the authority's load of an
//       old-shape stored table as two narrowed gates (C5);
//       C2/C4/C6/C7 retired with recut A2 (tiers, cells, the client table and delegates are gone)
//   W   people: /worlds is one people list with a declared word as a tag (main's agents list beside it); no "(agent)"; the browser shows the declared word only;
//       no text sets humans against agents
//   O   leftover seat words → the occupy family (agent, client modules, socketRole, user-visible strings)
//   S   stale agent-visible addresses: light.daytime, sky.tz, the measure tool's socket child
//   A   grabbable.anim / station.anim (an open name of a pose or a clip; unknown → the body's default), grasp, anim-pose
//       reserved; old spellings refused at the door as unknown keys (A2); wings-folded is a named pose; pose/animate by name
//   U   the action bar (UI ids and strings; was the bar of the old name)
//   L   layering (once overlays, a loop or hold replaces), where a name resolves (from), one form (name OR live keys)
//   B   body-mode: its own presence field (stand | sit | lie chosen; swim | fly | fall reported); a description that grants nothing
//   M   ONE agent tool anim (R 10-17 15:31/15:32): by name or live; mode once | loop | hold (at); each anim's own default;
//       {playing, mode}; stopped {name, why} when a loop or hold ends; the four old body tools are refused as unknown tools (M5)
//   K   anim {stop} (R 10-17 16:26/16:27): true stops every layer and rests in the CURRENT body-mode's own anim (never the
//       bind pose; the body-mode unchanged); a name stops that layer; "live" stops the ad-libbed ones, a reserved name
//   E   the old name of a gesture is gone (R 10-17 16:26): presence pose.anim (the old key isn't read), the
//       action bar's modules and defs, every identifier, comment and string; it is spelled only in the action bar's
//       old saved-storage id and the retired slash command's row and test (E3; EM below builds the word, so this file never spells it)
//   OS  a motion's back-and-forth along an axis is oscillate (R 10-17 21:40; was bob): the registry, the door (bob refused),
//       the readers (the type as written), the editor's card, the translator (@14, import-v1/shapes.js motionType), the docs
//   X   the version history records it
// 13 rows read source text only (P5, W1–W4, O1, O3, S3, U1, A7, K5, OS7, X1; P4 and A1 read the VERBSPEC and COMPONENTS
// exports too): kept by the test trim (M12) as post-PR work,
// each held by its mutant. W1's behaviour (/worlds' agents list) is agenttools-check AT12's; W1 adds only the people-entry shape.
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch, copyTree, archiveTo, linkInto, readLF } from "../gate/common.ts";
import { readLogBytes, appendDurable, putBlobFile } from "../../server/durable.ts";
import { custodyAt, modLogAt } from "../../server/custody.ts";
import { translatorVersion } from "../../tools/import-v1/translate-v1.js";
import { labClock, pinned } from "../gate/clock.ts";
import { suite } from "../gate/suite.ts";
import { editsOf, type Mutant } from "../gate/mutants.ts";
import { LAB_CATALOGUE, MODELS as LAB_MODELS } from "../harness/labmodels.js";

const BASE = "a6d05a6b";
const EM = "em" + "ote";   // the old word, built so this file never spells it (row E3 scans every file, this one too)
const argv = process.argv.slice(2);
// P5: the usual spellings of a shove flag (shove: true, 'shove': 1, shove: !0); a source scan can't catch every one
// (['shove']: true, Boolean(1)), so this is a tripwire, not a proof. `physicsApi.shove: {` is not one
const SHOVE_FLAG = /\bshove['"]?\s*:\s*(true|!0|1)\b/;
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };

// [name, file under the tree, find, replace, rows]
const MUTANTS: Mutant[] = [   // the shared shape (gate/mutants.ts): several edits are [find, repl, file?][]
  ["hold-limit is hands-full again", "shared/protocol/authority/bodyverbs.js", "refuse(\"hold-limit\",", "refuse(\"hands-full\",", ["N1", "N2"]],
  ["beneath is underfoot again", "shared/protocol/authority/manipulate.js", "refuse(\"beneath\",", "refuse(\"underfoot\",", ["N2"]],
  ["the door takes shove again", "shared/protocol/verbspec.js", "(occupied, or sliding into them)\" } }, was: {", "(occupied, or sliding into them)\" }, shove: { type: \"bool\", doc: \"old spelling of contact\" } }, was: {", ["P2", "P3"]],
  ["the refusal doesn't name contact", "shared/protocol/verbspec.js", ", shove: \"contact: true (a moving body's push)\" }", " }", ["P2"]],
  ["the punt doc kicks again", "shared/protocol/verbspec.js", "send a loose thing beside your body (low by it", "kick a thing at your feet (low by it", ["P4"]],
  ["the browser sends shove", "client/lib/thingphysics.js", "sendRequest('punt', { id, v, contact: true }, { noTeleport: true });", "sendRequest('punt', { id, v, shove: true }, { noTeleport: true });", ["P5"]],
  ["the registry says trusted", "shared/protocol/componentspec.js", "  \"trusted-components\": { on: \"world\",", "  trusted: { on: \"world\",", ["T1"]],
  ["drafts reads only the new key", "shared/drafts.js", "(worldC?.[TRUSTED] ?? worldC?.[OLD_TRUSTED])?.components", "worldC?.[TRUSTED]?.components", ["T3"]],
  ["drag is move again", "shared/protocol/consent.js", "drag: \"displace\", occupy: \"displace\", carry: \"displace\"", "drag: \"move\", occupy: \"displace\", carry: \"displace\"", ["C1"]],
  ["no presence migration at load", "shared/protocol/authority/storage.js", "if (migratePresence(w.presence)) w.presenceDirty = true;", "", ["C5"]],
  ["/worlds sorts by kind", "server/routes.ts", "people: present.map((c) => ({ id: c.id, ...(c.declares ? { declares: c.declares } : {}) })),", "people: present.filter((c) => c.declares !== \"agent\").map((c) => c.id), agents: present.filter((c) => c.declares === \"agent\").map((c) => c.id),", ["W1"]],
  ["the tool says (agent)", "mcpl/tools.ts", "p.declares ? `${p.id} (${p.declares})` : p.id", "p.declares === \"agent\" ? `${p.id} (agent)` : p.id", ["W2"]],
  ["the plate says agent", "client/lib/avatar/platecard.js", "const where = [typeof r.declares === 'string' && r.declares ? r.declares : null,", "const where = [r.agent ? 'agent' : null,", ["W3"]],
  ["the description note sets agents against people", "shared/sound.js", "anyone who can\\'t hear it (or reads the world as text)", "agents and people who can\\'t hear it", ["W4"]],
  ["the agent's seat again", "mcpl/agent.ts", "mayVacate(kind: \"move\"", "mayLeaveSeat(kind: \"move\"", ["O1"]],
  ["socketRole says seat", "shared/sockbody.js", "!isRedacted(c.station) ? 'station' :", "!isRedacted(c.station) ? 'seat' :", ["O2"]],
  ["the toast says seat", "client/lib/player/localbody.js", "moved what you were occupying, so you stood up", "moved the seat you were on, so you stood up", ["O3"]],
  ["light.noon again", "shared/descriptors.js", "daytime: { k: 'daytime', param: 'burnsAtNoon'", "daytime: { k: 'noon', param: 'burnsAtNoon'", ["S1"]],
  ["sky.clock again", "shared/worldentity.js", "    { t: 'text', k: 'tz', label: 'timezone', value: real ? (s.tz ?? DEFAULT_TZ) : '', ...ro,", "    { t: 'enum', k: 'clock', label: 'clock', value: real ? 'real' : 'authored', def: 'authored', options: [{ v: 'authored', label: 'authored' }, { v: 'real', label: 'real time' }] },\n    { t: 'text', k: 'tz', label: 'timezone', value: real ? (s.tz ?? DEFAULT_TZ) : '', ...ro,", ["S2"]],
  ["measure teaches set sockets", "mcpl/tools.ts", "a socket is a child entity, made with create {components: {parent: {to: id}", "act {verb: 'set', args: {id, component: 'sockets', value: {seat: {pos: [cx, y, cz], body: {pose: 'sitchair'}}}}} — or create {components: {parent: {to: id}", ["S3"]],
  ["the history forgets", "spec/history/PRE-RELEASE-RENAMES.md", "the refusal codes `hold-limit`, `beneath`, `not-pushable`", "the refusal codes", ["X1"]],
  ["the registry keeps pose", "shared/protocol/componentspec.js", "hold: \"string\", anim: \"string\", grips:", "hold: \"string\", pose: \"string\", grips:", ["A1"]],
  ["an unknown name is refused", "shared/grab.js", "if (v.anim !== undefined && !(typeof v.anim === 'string' && ANIM_RE.test(v.anim)))", "if (v.anim !== undefined && !HOLD_POSES.includes(v.anim))", ["A3"]],
  ["an unknown name is held as written", "shared/grab.js", "if (g?.anim && ARMS[g.anim] && g.anim !== BOTH_HANDS) return g.anim;", "if (g?.anim) return g.anim;", ["A3"]],
  // two guards refuse a station's pose: its fields (sockbody's unknown key) and its dropped entry (checks.js); both go (G4-151)
  ["the station takes pose again", "shared/protocol/componentspec.js", [
    ["station:   { on: \"thing\", fields: { action: \"string\", anim: \"any\",", "station:   { on: \"thing\", fields: { action: \"string\", anim: \"any\", pose: \"any\","],
    ["               dropped: { pose: \"the field is now named anim. The authority refuses a write of pose, so write anim instead. A stored pose is still read as anim, and an imported world is written with anim\" },\n", ""]], "", ["A5"]],
  ["the wire says wingsFolded", "shared/wingpresence.js", "return { poses: folded === true ? [WINGS_FOLDED] : [] };", "return { wingsFolded: folded === true };", ["A6"]],
  ["the old flag isn't read", "shared/wingpresence.js", "return typeof sample.wingsFolded === 'boolean' ? sample.wingsFolded : null;", "return null;", ["A6"]],
  ["the fence drops poses", "server/posecheck.ts", "if (\"poses\" in p) { const c = cleanPoses(p.poses); if (c) p.poses = c; else delete p.poses; }", "delete p.poses;", ["A6"]],
  ["anim takes no name", "mcpl/tools.ts", "properties: { name: { type: \"string\", description: \"an anim by name (a pose or a clip)\" }, bodyMode:", "properties: { bodyMode:", ["A7"]],
  ["anim-pose not reserved", "shared/protocol/componentspec.js", "  \"anim-pose\": \"a pose: one frame", "  \"x-anim-pose\": \"a pose: one frame", ["A1"]],
  ["the frame has the old name again", "client/lib/ui/windows.js", "  actions:  { x: 'center'", `  ${EM}s:   { x: 'center'`, ["U1", "E3"]],
  ["the lite row has the old class again", "client/lib/ui/actionbar_lite.js", "row.className = 'lite-actions';", `row.className = 'lite-${EM}s';`, ["U1", "E3"]],
  ["dance plays once", "mcpl/tools.ts", "  dance: \"loop\", sit: \"loop\",", "  dance: \"once\", sit: \"loop\",", ["M1"]],
  ["the call's mode is ignored", "mcpl/tools.ts", "const mode = (mode0 ?? ANIM_MODES[n] ?? \"once\") as", "const mode = (ANIM_MODES[n] ?? mode0 ?? \"once\") as", ["M2"]],
  ["hold doesn't freeze", "mcpl/agent.ts", "if (a.kind === \"clip\") this.animHold = a.mode === \"hold\" ? holdAt : null;", "if (a.kind === \"clip\") this.animHold = null;", ["M2"]],
  ["the reply hides the mode", "mcpl/tools.ts", "JSON.stringify({ playing: name, mode, ...(from", "JSON.stringify({ playing: name, ...(from", ["M3"]],
  ["no stopped when replaced", "mcpl/agent.ts", "    this.animEnded(\"replaced\", (b) => b.kind === a.kind);", "", ["M4", "L1"]],
  ["a move isn't noticed", "mcpl/agent.ts", "    this.watchAnim();\n", "", ["M4"]],
  ["stopped isn't said", "mcpl/agent.ts", "this.inbox.push({ ts, kind: \"act\", who: this.name, text }); this.onEvent?.({ ts, kind: \"act\", who: this.name, text });", "", ["M4"]],
  ["posture resolves again", "mcpl/tools.ts", "return HANDLERS[name] ? { name } : null;", "return HANDLERS[name] ? { name } : name === \"posture\" ? { name: \"anim\" } : null;", ["M5"]],
  ["a held frame of tracks is the first key", "mcpl/tools.ts", "const pick = at == null ? ks.at(-1) : ks.filter((k) => k.t <= at).at(-1) ?? ks[0];", "const pick = ks[0];", ["M6"]],
  ["once replaces what is held", "mcpl/tools.ts", "    if (mode === \"once\") { ag.playOnce(n);", "    if (mode === \"once\") { ag.animEnded(\"replaced\"); ag.playOnce(n);", ["L1"]],
  ["the result hides where it came from", "mcpl/tools.ts", "...(from ? { from } : {})", "", ["L2"]],
  ["name and joints guessed", "mcpl/tools.ts", "  if (a.name != null && (a.joints != null || a.tracks != null)) return", "  if (false) return", ["L3"]],
  ["no body-mode on the wire", "mcpl/agent.ts", "clip: this.clip, bodyMode: this.bodyModeNow(), clipTime: this.animHold ?? this.clipPhase(), clipTimeSlot: this.bodyClip(), clipRate: this.animHold != null ? 0 : 1,\n        ...wingFoldPresence(this.wingsFolded),", "clip: this.clip, clipTime: this.animHold ?? this.clipPhase(), clipTimeSlot: this.bodyClip(), clipRate: this.animHold != null ? 0 : 1,\n        ...wingFoldPresence(this.wingsFolded),", ["B1"]],
  ["an anim's end keeps its body-mode", "mcpl/agent.ts", "if (a.bodyMode && why !== \"stopped\") this.bodyMode = \"stand\";", "", ["B1"]],
  ["declaring stand leaves the body sitting", "mcpl/tools.ts", "{ const rest = ag.restClip(ag.bodyModeNow()); if (rest) ag.clip = rest; }", "{ }", ["B1"]],
  ["stop drops the body-mode", "mcpl/agent.ts", "if (a.bodyMode && why !== \"stopped\") this.bodyMode = \"stand\";", "if (a.bodyMode) this.bodyMode = \"stand\";", ["K1", "B1"]],
  ["stop rests in idle whatever the mode", "mcpl/agent.ts", "const rest = this.restClip(this.bodyModeNow());", "const rest = \"idle\";", ["K1", "K2"]],
  ["stop on a station stands the occupant up", "mcpl/agent.ts", "const rest = this.restClip(this.bodyModeNow()); if (rest) { this.stop(); this.clip = rest; }", "const rest = this.restClip(this.bodyModeNow()); if (rest) { this.stop(); this.clip = rest; } else this.setPosture(\"idle\");", ["K1"]],
  ["a pose struck over a sit replaces it", "mcpl/agent.ts", "this.animEnded(\"replaced\", (b) => b.kind === a.kind);", "this.animEnded(\"replaced\");", ["K2", "K3", "K4"]],
  ["stop by name stops every layer", "mcpl/agent.ts", "const hit = this.anims.filter((a) => which == null || a.name === which);", "const hit = this.anims.filter((a) => true);", ["K3", "K4"]],
  ["the relay isn't told to fade the tracks", "mcpl/agent.ts", "kinds.has(\"track\")) && this.joined && this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type: \"anim\", stop: true }));", "kinds.has(\"track\")) && this.joined && this.ws?.readyState === 1) void 0;", ["K2", "K4"]],
  ["a tracks loop is a held frame (ends at the next tick)", "mcpl/tools.ts", "ag.animBegan({ name: \"live\", mode: \"loop\", kind: \"track\" });", "ag.animBegan({ name: \"live\", mode: \"loop\", kind: \"live\" });", ["K2", "K4"]],
  ["live may be a name", "mcpl/tools.ts", "    if (isReservedAnimName(n)) return", "    if (false) return", ["K4"]],
  ["a clip def may be called live", "shared/animdefs.js", "  if (isReservedAnimName(name)) errs.push(", "  if (false) errs.push(", ["K4"]],
  ["an object may hold live", "shared/grab.js", "  if (isReservedAnimName(v.anim)) return bad(", "  if (false) return bad(", ["K4"]],
  ["a station may play live", "shared/sockbody.js", "  if (isReservedAnimName(v.anim)) return bad(", "  if (false) return bad(", ["K4"]],
  ["the tool forgets the rest", "mcpl/tools.ts", "and rests in your body-mode's own anim (stand: idle, sit: the sit loop, lie: lie, swim: tread, fly: soar) — never the bind pose; the body-mode is unchanged", "", ["K5"]],
  ["the spec has no rest rule", "docs/reference/POSE-WIRE.md", "CURRENT body-mode's own anim (`stand`: idle; `sit`: its sit loop; `lie`;\n    `swim`: tread; `fly`: its hover), never the bind pose, and its", "CURRENT body-mode's own anim, and its", ["K5"]],
  ["sit asks for no body-mode", "mcpl/tools.ts", "const ANIM_BODY: Record<string, \"stand\" | \"sit\" | \"lie\"> = { sit: \"sit\", sitchair: \"sit\", lie: \"lie\", stand: \"stand\" };", "const ANIM_BODY: Record<string, \"stand\" | \"sit\" | \"lie\"> = {};", ["B1"]],
  ["an old sample's clip isn't read", "shared/bodymode.js", "return isBodyMode(sample.bodyMode) ? sample.bodyMode : (typeof sample.clip === 'string' ? modeFromClip(sample.clip) : null);", "return isBodyMode(sample.bodyMode) ? sample.bodyMode : null;", ["B2"]],
  ["the fence takes any body-mode", "server/posecheck.ts", "if (\"bodyMode\" in p && !isBodyMode(p.bodyMode)) delete p.bodyMode;", "", ["B2"]],
  ["flying isn't reported", "shared/bodymode.js", "  if (flying) return 'fly';\n", "", ["B3"]],
  ["a declaration is ignored", "shared/bodymode.js", "      return declared ?? real;", "      return real;", ["B3"]],
  ["the agent's once anim rides the old key", "mcpl/agent.ts", "...(this.pendingAnim ? { anim: this.pendingAnim } : {}),", `...(this.pendingAnim ? { ${EM}: this.pendingAnim } : {}),`, ["E1", "E3"]],
  ["the server remembers the once anim", "shared/onceanim.js", "  for (const k of ONCE_KEYS) delete out[k];\n", "", ["E1"]],
  ["the browser sends the old key", "client/lib/net.js", "if (s.anim) { pose.anim = s.anim; s.anim = null; }", `if (s.anim) { pose.${EM} = s.anim; s.anim = null; }`, ["E1", "E3"]],
  ["a remote reads only today's key", "client/lib/player/remotes.js", "  const once = onceAnimOf(s);\n  if (once && once !== r.lastAnim) {", "  const once = s.anim;\n  if (once && once !== r.lastAnim) {", ["E1"]],
  ["the registry keeps the old key", "server/defs.ts", "    actionbar: loadSidecar(", `    ${EM}s: loadSidecar(`, ["E2", "E3"]],
  ["the slash command keeps the old name", "client/lib/ui/commands/registry.js", "{ name: 'anim', help: '/anim <name>", `{ name: '${EM}', help: '/${EM} <name>`, ["E2", "E3"]],
  ["a comment says the old word", "client/lib/avatar/avatar.js", "async playOnce(name) {", `async playOnce(name) {   // an ${EM}`, ["E3"]],
  ["the spec says the old word", "spec/PROTOCOL.md", "poses, gestures (`pose.anim`), reach descriptors", `poses, ${EM}s, reach descriptors`, ["E3"]],
  ["the registry says bob", "shared/protocol/componentspec.js", "enums: { type: [\"pendulum\", \"spin\", \"orbit\", \"oscillate\", \"path\"]", "enums: { type: [\"pendulum\", \"spin\", \"orbit\", \"bob\", \"path\"]", ["OS1"]],
  ["the card is still Bob", "shared/descriptors.js", "  Oscillate: { type: 'oscillate', show: ['axis', 'amp', 'period', 'phase'],", "  Bob: { type: 'oscillate', show: ['axis', 'amp', 'period', 'phase'],", ["OS1"]],
  ["bob finds nothing", "shared/editschema.js", "Oscillate: ['float', 'hover', 'bob', 'back and forth', 'piston', 'sine']", "Oscillate: ['float', 'hover', 'back and forth', 'piston', 'sine']", ["OS5"]],
  ["Add Component writes bob", "shared/editschema.js", "Oscillate: { type: 'oscillate', amp: 0.3, period: 4 }", "Oscillate: { type: 'bob', amp: 0.3, period: 4 }", ["OS5"]],
  ["a bob has a sock cycle", "client/lib/avatar/socksignals.js", "    case 'oscillate': {", "    case 'bob': case 'oscillate': {", ["OS4"]],
  ["the editor gives a bob its motion card", "shared/editschema.js", "export const MOTION_TYPES = ['pendulum', 'spin', 'orbit', 'oscillate', 'path'];", "export const MOTION_TYPES = ['pendulum', 'spin', 'orbit', 'oscillate', 'path', 'bob'];", ["OS4"]],
  ["the translator keeps bob", "tools/import-v1/translate-v1.js", "  const m = motionType(m0) === m0.type ? m0 : { ...m0, type: motionType(m0) };", "  const m = m0;", ["OS6"]],
  ["AGENTS.md says bob", "AGENTS.md", "`{type: pendulum\\|spin\\|orbit\\|oscillate\\|path, …}`", "`{type: pendulum\\|spin\\|orbit\\|bob\\|path, …}`", ["OS7"]],
  ["the history forgets oscillate", "spec/history/PRE-RELEASE-RENAMES.md", "was `bob`: the door takes the old spelling", "was the old word: the door takes the old spelling", ["OS7"]],
  ["CONTROL (no-op: must stay green)", "shared/protocol/consent.js", "export const GATES = [\"move\", \"touch\"];", "export const GATES = [\"move\",  \"touch\"];", []],
];
async function runSelf(tree: string, only: string[] | null) {
  const args = ["bun", path.join(ENGINE, "test/protocol/names-check.ts"), "--tree", tree, ...(only ? ["--only", only.join(",")] : [])];
  const r = Bun.spawnSync(args, { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}
// a mutant tree: shared/, server/, spec/, docs/, mcpl/ (without node_modules), client/lib and AGENTS.md copied; the rest linked back
function mutantTree(tag: string) { const d = scratch(tag);
  for (const k of ["shared", "server", "spec", "docs"]) copyTree(path.join(ENGINE, k), path.join(d, k));
  fs.cpSync(path.join(ENGINE, "mcpl"), path.join(d, "mcpl"), { recursive: true, filter: (src) => !src.includes(`${path.sep}node_modules`) });
  try { linkInto(path.join(ENGINE, "mcpl", "node_modules"), path.join(d, "mcpl", "node_modules")); } catch { /* none */ }
  fs.mkdirSync(path.join(d, "client"), { recursive: true });
  for (const k of fs.readdirSync(path.join(ENGINE, "client"))) if (k !== "lib") linkInto(path.join(ENGINE, "client", k), path.join(d, "client", k));
  fs.cpSync(path.join(ENGINE, "client", "lib"), path.join(d, "client", "lib"), { recursive: true });
  fs.copyFileSync(path.join(ENGINE, "AGENTS.md"), path.join(d, "AGENTS.md"));
  fs.copyFileSync(path.join(ENGINE, "DESIGN.md"), path.join(d, "DESIGN.md"));
  // tools/import-v1 copied (the OS rows read the translator), the rest of tools/ linked back, entry by entry
  fs.mkdirSync(path.join(d, "tools"), { recursive: true });
  for (const k of fs.readdirSync(path.join(ENGINE, "tools"))) if (k !== "import-v1") linkInto(path.join(ENGINE, "tools", k), path.join(d, "tools", k));
  fs.cpSync(path.join(ENGINE, "tools", "import-v1"), path.join(d, "tools", "import-v1"), { recursive: true });
  for (const k of fs.readdirSync(ENGINE)) if (![".git", "worlds", "store"].includes(k) && !fs.existsSync(path.join(d, k))) try { linkInto(path.join(ENGINE, k), path.join(d, k)); } catch { /* best effort */ }
  return d; }
if (argv.includes("--mutants")) {
  let bad = 0, ran = 0; const oi = argv.indexOf("--only"), only = oi >= 0 ? (argv[oi + 1] ?? "").split(",") : null;   // as runMutants
  for (const m of MUTANTS) {
    const [name, , , , cases] = m;
    if (only && !cases.some((c) => only.includes(c)) && !(only.includes("CONTROL") && !cases.length)) continue;
    ran++; const d = mutantTree("namesmut");
    const edits = editsOf(m).map(([f, a, b]) => [path.join(d, f), a, b] as const);   // the anchors gate reads rows the same way
    const miss = edits.find(([f, a]) => readLF(f).split(a).length !== 2);
    if (miss) { bad++; console.log(`FAIL mutant '${name}': its text isn't found exactly once in ${path.relative(d, miss[0])} (the fix moved?)`); continue; }
    for (const [f, a, b] of edits) fs.writeFileSync(f, readLF(f).replace(a, () => b));
    const r = await runSelf(d, cases.length ? cases : null);
    const redIds = [...r.out.matchAll(/^FAIL (\S+)/gm)].map((m) => m[1]);
    const good = cases.length ? r.code !== 0 && cases.every((c) => redIds.includes(c)) : r.code === 0;
    if (!good) bad++;
    console.log(`${good ? "ok  " : "FAIL"} mutant '${name}' → ${cases.length ? `red: ${redIds.join(",") || "(none)"} (want ${cases.join(",")})` : `exit ${r.code} (want 0)`}`);
    if (!good) console.log(r.out.split("\n").slice(-12).join("\n"));
  }
  console.log(`[names-check --mutants] ${ran} mutations run, ${bad} wrong (each must turn its rows red; the control must stay green)`); process.exit(bad || !ran ? 1 : 0);   // none selected is no check (as runMutants; #376 review 24)
}
/** Rows that read a file, module or agent method BASE doesn't have, so they throw there (red for the rule: the thing is new),
 *  each with what its throw must name; a row that throws for anything else is WRONG at base (G4-150). */
const ABSENT_AT_BASE: Record<string, RegExp> = {
  U1: /actionbar\.js/, B2: /bodymode\.js/, B3: /bodymode\.js/, K5: /POSE-WIRE\.md/,
  L1: /animStops|bodyModeNow/, K1: /animStops|bodyModeNow/, K2: /animStops|bodyModeNow/, K3: /animStops|bodyModeNow/, K4: /animStops|bodyModeNow/,
  OS1: /descriptors\.js/, OS4: /motioneval\.js/, OS7: /PRE-RELEASE-RENAMES\.md/, X1: /PRE-RELEASE-RENAMES\.md/, OLD: /onceanim\.js/,
};
if (argv.includes("--control")) {
  const d = scratch("namesctl"); const r0 = archiveTo(ENGINE, BASE, ["shared", "server", "mcpl", "client", "defs", "spec", "docs", "AGENTS.md", "DESIGN.md", "tools/protocol/import-v1"], d);   // defs: E2 reads defs/animations
  if (r0.exitCode !== 0) { console.log(`FAIL can't extract ${BASE}: ${r0.stderr}`); process.exit(1); }
  linkInto(path.join(d, "tools/protocol/import-v1"), path.join(d, "tools/import-v1"));   // the layout of org C3; a link, so its ../../../shared imports still resolve in d
  linkInto(fs.realpathSync(path.join(ENGINE, "node_modules")), path.join(d, "node_modules"));
  for (const k of ["mcpl", "client"]) try { linkInto(path.join(ENGINE, k, "node_modules"), path.join(d, k, "node_modules")); } catch { /* none */ }
  const r = await runSelf(d, null);
  const lines = r.out.split("\n").filter((l) => /^(ok|FAIL) /.test(l));
  if (!lines.length) { console.log(`FAIL control: no row ran at base (exit ${r.code})\n${r.out.split("\n").slice(-8).join("\n")}`); process.exit(1); }
  const guard = (l: string) => /^(ok|FAIL)\s+G\d/.test(l);
  const missing = (l: string) => /Cannot find package/.test(l);   // red for this scratch tree's missing dependency, not for the rule
  // a row that THREW at base is red for the rule only where base lacks what it reads (ABSENT_AT_BASE); any other throw is
  // a broken row, not a red one (G4-150)
  const threw = (l: string) => / — \{"threw":/.test(l);
  const id = (l: string) => l.replace(/^(ok|FAIL)\s+/, "").split(" ")[0];
  const wrong = lines.filter((l) => (l.startsWith("ok ") && !guard(l)) || (l.startsWith("FAIL") && (guard(l) || missing(l) || (threw(l) && !ABSENT_AT_BASE[id(l)]?.test(l.slice(l.indexOf('{"threw":')))))));
  console.log(lines.map((l) => `${wrong.includes(l) ? "WRONG AT BASE:       " : "as expected at base: "}${l.slice(0, 150)}${threw(l) && wrong.includes(l) ? ` …threw: ${l.slice(l.indexOf('{"threw":') + 10, l.indexOf('{"threw":') + 170)}` : ""}`).join("\n"));
  console.log(`[names-check --control] at ${BASE}: ${lines.length} rows, ${wrong.length} wrong (every row red there but the guards, which stay green)`);
  process.exit(wrong.length ? 1 : 0);
}

const TREE = path.resolve(opt("tree") ?? ENGINE) + "/";
const ONLY = opt("only")?.split(",") ?? null;
const want = (id: string) => !ONLY || ONLY.includes(id);
// a missing file throws (its row FAILs): "" would pass every "does not contain". A pre-reorg tree keeps client/lib flat
const readText = (rel: string) => { const flat = rel.replace(/^client\/lib\/[a-z]+\//, "client/lib/");
  return fs.readFileSync(TREE + (!fs.existsSync(TREE + rel) && fs.existsSync(TREE + flat) ? flat : rel), "utf8"); };
const exists = (rel: string) => fs.existsSync(TREE + rel);
/** The agent's code: mcpl/agent.ts and the agent-*.ts pieces it owns (a "does not contain" over agent.ts alone misses them). */
const agentText = () => fs.readdirSync(TREE + "mcpl").filter((f) => /^agent(-[a-z]+)?\.ts$/.test(f)).map((f) => readText("mcpl/" + f)).join("\n");
const root = scratch("names");
const D = await import(TREE + "shared/protocol/authority.js");
D.fixtureIds?.(true);
const F = await import(TREE + "shared/protocol/fold.js");
const VS = await import(TREE + "shared/protocol/verbspec.js");
const RC = await import(TREE + "shared/protocol/refusalcodes.js");
const C = await import(TREE + "shared/protocol/consent.js");
const CS = await import(TREE + "shared/protocol/componentspec.js");
// what the registry says of the old pose spelling on a station and a grabbable (checks.js quotes it in a refusal; A2)
const SPEC_POSE_WORDS: string[] = ["station", "grabbable"].map((c) => String(CS.COMPONENTS[c]?.dropped?.pose ?? ""));
const SL = await import(TREE + "shared/protocol/simlayer.js");
const ENG = { engine: Object.keys(SL.ENGINES).find((k: string) => k.startsWith("eidosim@")) };

function openWorld(name: string, presence: any = { bodies: {}, holds: {} }) {
  const logPath = path.join(root, "worlds", `${name}.jsonl`), storeDir = path.join(root, "store");
  const entries = F.readLog(readLogBytes(logPath)).map(D.posAt);
  const blobPath = (h: string) => path.join(storeDir, `${String(h).replace(/[^a-z0-9]/g, "-")}.json`);
  const w = D.worldOf({ catalogue: LAB_CATALOGUE, simModels: LAB_MODELS, name, entries,
    getBlob: (h: string) => JSON.parse(fs.readFileSync(blobPath(h), "utf8")),
    putBlob: (v: unknown) => { const s = F.jcs(v); const h = `sha256:${F.sha256(s)}`; putBlobFile(blobPath(h), s, h); return h; },
    now: () => pinned(), writeLine: (line: string) => appendDurable(logPath, line),
    presence, savePresence: () => {}, scripts: null,
    custody: custodyAt(path.join(root, "keys", "custody.json")), ...modLogAt(path.join(root, "worlds", `${name}.mod.jsonl`)) });
  w.catalogue = LAB_CATALOGUE;
  return w;
}
const clock = labClock(); let N = 0;
function session() {
  const name = `n${++N}`; let w: any = null; const Wd = () => (w ??= openWorld(name));
  const call = (actor: string, verb: string, args: any = {}, step = 1000) => { clock.advance(step);
    try { return D.request(Wd(), actor, verb, args); } catch (e) { return { crashed: `${e?.constructor?.name}: ${e?.message}`.slice(0, 200) }; } };
  return { name, call, w: Wd, entries: () => Wd().entries, reopen: (presence?: any) => (w = openWorld(name, presence)) };
}
const show = (r: any) => (r?.crashed ? `CRASH ${r.crashed}` : r?.ok ? "ok" : `refused ${r?.refused?.code}: ${String(r?.refused?.reason).slice(0, 160)}`);
const code = (r: any) => (r?.ok ? "ok" : r?.refused?.code ?? (r?.crashed ? "CRASH" : "?"));
// owner olive, vic (basic role); a world running eidosim; loose crates anyone may punt or pick up
function cast(s: any) {
  s.call("olive", "create-world", { title: s.name }); s.call("olive", "set", { id: "@world", component: "roles:vic", value: { role: "basic" } });
  s.call("olive", "set", { id: "@world", component: "physics-engine", value: ENG });
  for (const [id, x] of [["crate", 0], ["b", 3], ["c", 1.5]]) s.call("olive", "create", { id, model: "crate", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [x, 0] } });
}
const AGAINST = [0, 0, -0.62];   // vic against the crate's -z face (0.3 m half-width + a 0.32 m body)
const lastAct = (s: any, verb: string, actor: string) => s.entries().findLast((e: any) => e.kind === "request" && e.verb === verb && e.actor === actor) ?? null;
const authoritySrc = () => [readText("shared/protocol/authority.js"), ...fs.readdirSync(TREE + "shared/protocol/authority").map((f: string) => readText(`shared/protocol/authority/${f}`))].join("\n");


// an offline agent body for the M rows (no server: the tool's own door, the agent's own state)
async function animAgent() {
  // offline: a fetch to a closed port may be dropped rather than refused and wait out its own timeout, so fetch throws at
  // once; the M rows need no network (a rig or clip that can't be read is the case they run in)
  globalThis.fetch = (async () => { throw new Error("offline (names-check)"); }) as any;
  const A: any = await import(TREE + "mcpl/agent.ts"); const T: any = await import(TREE + "mcpl/tools.ts");
  const ag: any = new A.WorldAgent({ name: "Hep", world: "names-bench", url: "ws://127.0.0.1:9/ws" });   // nothing listens there (and fetch is stubbed above)
  const sent: any[] = [];
  ag.ws = { readyState: 1, send: (raw: string) => sent.push(JSON.parse(raw)) };
  const ctx = { agent: ag, canPush: () => false, heldActivity: [], cursor: { caughtUpTo: null } };
  return { ag, sent, call: (name: string, a: any) => (T.handleTool ? T.handleTool(ctx, name, a) : null) };
}
async function animAgent2(ag: any) { const T: any = await import(TREE + "mcpl/tools.ts"); const sent: any[] = []; ag.ws = { readyState: 1, send: (raw: string) => sent.push(JSON.parse(raw)) };
  const ctx = { agent: ag, canPush: () => false, heldActivity: [], cursor: { caughtUpTo: null } }; return { sent, call: (name: string, a: any) => T.handleTool(ctx, name, a) }; }
const played = (r: any) => { const m = String(r?.content?.[0]?.text ?? "").match(/\{"playing":[^}]*\}/); try { return m ? JSON.parse(m[0]) : null; } catch { return null; } };

type Case = { id: string; what: string; run: (s: any) => any; good: (o: any) => boolean };
const cases: Case[] = [
  // ---------------- N: refusal codes ----------------
  { id: "N1", what: "(R 14:34) a grab past MAX_HELD is refused hold-limit (never hands-full)", run(s) { cast(s);
      const take = (id: string, x: number) => { s.call("vic", "move", { to: [x, 0, -0.8] }); return code(s.call("vic", "grab", { id })); };
      return { r: [take("crate", 0), take("b", 3), take("c", 1.5)] }; },
    good: (o) => o.r.join() === "ok,ok,hold-limit" },
  { id: "N2", what: "…the registry holds hold-limit, beneath and not-pushable and none of the old three; the authority refuses with the new words only", run() {
      const src = authoritySrc();
      return { has: ["hold-limit", "beneath", "not-pushable"].every((c) => RC.isRefusalCode(c)), old: ["hands-full", "underfoot", "no-body"].filter((c) => RC.isRefusalCode(c)),
        gives: ["hold-limit", "beneath", "not-pushable"].every((c) => src.includes(`refuse("${c}"`)), givesOld: ["hands-full", "underfoot", "no-body"].filter((c) => src.includes(`refuse("${c}"`)) }; },
    good: (o) => o.has && !o.old.length && o.gives && !o.givesOld.length },
  { id: "N3", what: "…no reader maps an old code (RENAMED_CODES / canonicalCode are gone: no log of this protocol ever held one, and the fold never judges a code)", run() {
      return { map: "RENAMED_CODES" in RC, fn: "canonicalCode" in RC, old: ["hands-full", "underfoot", "no-body", "no-such"].filter((c) => RC.isRefusalCode(c)) }; },
    good: (o) => !o.map && !o.fn && o.old.length === 0 },
  { id: "G1", what: "(guard) the fold reads a log whose refused act carries an old code: status ok, the act kept as written", run(s) {
      s.call("olive", "create-world", { title: s.name }); const L = s.entries(); const wid = L[1]?.world ?? L[0]?.world;
      fs.appendFileSync(path.join(root, "worlds", `${s.name}.jsonl`), JSON.stringify({ world: wid, kind: "request", actor: "olive", verb: "grab", body: { args: ["id"], refused: { code: "hands-full" } }, ts: L.at(-1).ts + 1 }) + "\n");
      const w = s.reopen(); const st = w.state(); return { status: st.status, kept: w.entries.at(-1)?.body?.refused?.code ?? null }; },
    good: (o) => o.status === "ok" && o.kept === "hands-full" },
  // ---------------- P: punt {contact} ----------------
  { id: "P1", what: "(R 14:34) punt {contact: true} from a body against the crate is admitted, and the act records contact: true", run(s) { cast(s);
      s.call("vic", "move", { to: AGAINST }); const r = s.call("vic", "punt", { id: "crate", v: [0, 0.2, 1.8], contact: true });
      return { r: show(r), req: lastAct(s, "punt", "vic")?.body?.args ?? null }; },
    good: (o) => o.r === "ok" && o.req?.contact === true && !("shove" in o.req) },
  { id: "P2", what: "…its old spelling shove: true is refused, naming contact (unknown-arg; the door translates nothing); help lists contact", run(s) { cast(s);
      s.call("vic", "move", { to: AGAINST }); const r = s.call("vic", "punt", { id: "crate", v: [0, 0.2, 1.8], shove: true });
      return { r: show(r), fix: r?.refused?.fix ?? "", args: Object.keys(VS.VERBSPEC.punt.args) }; },
    good: (o) => /^refused unknown-arg/.test(o.r) && /contact: true/.test(o.fix) && o.args.includes("contact") && !o.args.includes("shove") },
  { id: "P3", what: "…with contact: true beside it, refused the same way, naming shove (and a refused contact push stays unrecorded)", run(s) { cast(s);
      s.call("vic", "move", { to: AGAINST }); const n = s.entries().length; const r = s.call("vic", "punt", { id: "crate", v: [0, 0.2, 1.8], contact: true, shove: true });
      return { r: show(r), logged: s.entries().length - n }; },
    good: (o) => /^refused unknown-arg: punt has no argument 'shove'/.test(o.r) && o.logged === 0 },   // naming shove: at base contact was the unknown one (G4-003)
  { id: "P4", what: "…punt's words carry no feet and no kick: the verbspec row, the act tool's punt line, AGENTS.md", run() {
      const d = JSON.stringify(VS.VERBSPEC.punt), t = readText("mcpl/tools.ts"), a = readText("AGENTS.md");
      const punt = (t.match(/punt \{id, power\?\|v\?\} \([^)]*\)/) ?? [""])[0], ag = (a.match(/`punt \{id, power\? \| v\?\}`[^.]*\./) ?? [""])[0];
      return { d: /kick|feet/i.test(d), punt, ag: ag.slice(0, 160), t: /kick a thing at your feet/.test(t), a: /kicks a thing at your feet/.test(a) }; },
    good: (o) => !o.d && !!o.punt && !/kick|feet/.test(o.punt) && !!o.ag && !/kick a|feet/.test(o.ag) && !o.t && !o.a },
  { id: "P5", what: "…the browser and the agent send contact (never shove: true)", run() {
      const tp = readText("client/lib/thingphysics.js"), ag = readText("mcpl/agent.ts");
      return { tp: /sendRequest\('punt', \{ id, v, contact: true \}, \{ noTeleport: true \}\)/.test(tp) && !SHOVE_FLAG.test(tp), ag: /request\("punt", \{ id, v, contact: true \}\)/.test(ag) && !SHOVE_FLAG.test(ag) }; },
    good: (o) => o.tp && o.ag },
  // ---------------- T: trusted-components ----------------
  { id: "T1", what: "(R 14:34) @world trusted-components {components} is the owner's; @world trusted is no registered name any more (refused)", run(s) {
      s.call("olive", "create-world", { title: s.name }); const v = { components: ["hesperus/material"] };
      const a = s.call("olive", "set", { id: "@world", component: "trusted-components", value: v }), b = s.call("olive", "set", { id: "@world", component: "trusted", value: v });
      return { a: show(a), b: show(b), reg: Object.hasOwn(CS.COMPONENTS, "trusted-components"), old: Object.hasOwn(CS.COMPONENTS, "trusted"), c: s.w().state().entities["@world"].c["trusted-components"] ?? null }; },
    good: (o) => o.a === "ok" && /^refused/.test(o.b) && o.reg && !o.old && JSON.stringify(o.c) === '{"components":["hesperus/material"]}' },
  { id: "T3", what: "…drafts.js: TRUSTED is trusted-components and trustedOf reads a world not yet reloaded (the old key) too", async run() {
      const DR = await import(TREE + "shared/drafts.js");
      return { k: DR.TRUSTED, nw: DR.trustedOf({ "trusted-components": { components: ["a/b"] } }), old: DR.trustedOf({ trusted: { components: ["a/c"] } }) }; },
    good: (o) => o.k === "trusted-components" && JSON.stringify(o.nw) === '["a/b"]' && JSON.stringify(o.old) === '["a/c"]' },
  // ---------------- C: consent ----------------
  { id: "C1", what: "(R 14:41) class displace (no move): drag/occupy/carry → displace", run() {
      return { cls: C.CLASSES, kinds: [C.KIND_CLASS.drag, C.KIND_CLASS.occupy, C.KIND_CLASS.carry] }; },
    good: (o) => o.cls.includes("displace") && !o.cls.includes("move") && o.kinds.every((k: string) => k === "displace") },
  { id: "C5", what: "…the authority's load (worldOf) reads a presence file in the old shape and holds today's: two gates, narrowed", run(s) {
      s.call("olive", "create-world", { title: s.name });
      const w = s.reopen({ bodies: {}, holds: {}, consent: { "u-a": { cells: { strangers: { pose: "everyone" } }, friends: ["u-f"] } } });
      const t = w.presence.consent["u-a"]; return { move: t?.move, touch: t?.touch, raw: JSON.stringify(t) }; },
    good: (o) => o.move === false && o.touch === false && !/strangers|friends|cells|switch/.test(o.raw) },
  { id: "W1", what: "(R 14:41) /worlds answers ONE people list of {id, declares?} (everyone); main's agents list is back beside it (decision table row 21), read from the declaration only (§6a)", run() {
      const src = readText("server/routes.ts"); const h = src.slice(src.indexOf('u.pathname === "/worlds"'), src.indexOf('u.pathname === "/worlds"') + 2000);
      return { one: /people: present\.map\(\(c\) => \(\{ id: c\.id, \.\.\.\(c\.declares \? \{ declares: c\.declares \} : \{\}\) \}\)\)/.test(h), agents: (h.match(/agents: [^\n]*/) ?? [""])[0] }; },
    good: (o) => o.one && /^agents: present\.filter\(\(c\) => c\.declares === "agent"\)\.map\(\(c\) => c\.id\),/.test(o.agents) },
  { id: "W2", what: "…the worlds tool shows each id with its declared word, if any: no \"(agent)\" suffix; the agents list is not read, the count is of participants (§6a)", run() {
      const t = readText("mcpl/tools.ts"); return { suffix: /\(agent\)`/.test(t), agentsRead: (t.match(/w\.agents/g) ?? []).length, tag: /p\.declares \? `\$\{p\.id\} \(\$\{p\.declares\}\)` : p\.id/.test(t) }; },
    good: (o) => !o.suffix && o.agentsRead === 0 && o.tag },
  { id: "W3", what: "…the browser keeps the declared word as said (no agent boolean) and its nameplate card and chat line show that word only", run() {
      const net = readText("client/lib/net.js"), rem = readText("client/lib/player/remotes.js"), pc = readText("client/lib/avatar/platecard.js"), ch = readText("client/lib/ui/chat.js"), ix = readText("client/index.html");
      return { net: (net.match(/declares: (msg|p)\.declares \?\? null/g) ?? []).length, rem: /declares: meta\.declares \?\? null/.test(rem) && !/agent: !!meta\.agent/.test(rem),
        pc: /r\.declares : null/.test(pc) && !/r\.agent \? 'agent'/.test(pc), ch: /w\.dataset\.declares = declared/.test(ch) && !/\?\.agent\)/.test(ch), css: /\.who\[data-declares\]::after/.test(ix) && !/\.line\.agent/.test(ix) }; },
    good: (o) => o.net === 2 && o.rem && o.pc && o.ch && o.css },
  { id: "W4", what: "…no text sets humans against agents: the gesture tool, the sound and picture description notes, refusal.js, grab.js, sockbody.js, browservoice.js", run() {
      const t = readText("mcpl/tools.ts"), so = readText("shared/sound.js"), pi = readText("shared/picture.js"), rf = readText("shared/protocol/refusal.js"), gr = readText("shared/grab.js"), sb = readText("shared/sockbody.js"), bv = readText("client/lib/audio/browservoice.js");
      return { bar: /one-shots humans have/.test(t), desc: /agents and people who can/.test(so + pi), rf: /shown to humans|for agents and people|by agents' tools/.test(rf), alike: /for people and agents alike/.test(gr + sb), bv: /a human and an\s*\/\/\s*agent|a human and an agent/.test(bv), same: /the same for people and agents/.test(t) }; },
    good: (o) => !o.bar && !o.desc && !o.rf && !o.alike && !o.bv && !o.same },
  // ---------------- O: the occupy family ----------------
  { id: "O1", what: "(R 14:41) the agent and the client speak the occupy family: no seatOf/seatName/mySeat/mayLeaveSeat/mySeatBody in agent.ts, no setSeatHook/inSitReach anywhere, seats.js/seatedit.js/seatbody.js renamed", run() {
      const ag = agentText(), tl = readText("mcpl/tools.ts"), ctl = readText("client/lib/player/controller.js"), sk = readText("shared/sockbody.js"), cu = readText("client/lib/player/clickuse.js");
      return { ag: /\b(seatOf|seatName|mySeat|mayLeaveSeat|mySeatBody)\b/.test(ag + tl), hooks: /\bsetSeatHook\b/.test(ctl) || /\binSitReach\b/.test(sk) || /\bseatOf\b/.test(cu),
        files: (fs.readdirSync(TREE + "client/lib", { recursive: true }) as string[]).map((f) => f.split(/[\\/]/).pop()!).filter((f) => ["seats.js", "seatedit.js", "seatbody.js"].includes(f)), now: ["client/lib/player/occupants.js", "client/lib/edit/socketedit.js", "client/lib/avatar/occupybody.js"].every(exists) }; },
    good: (o) => !o.ag && !o.hooks && !o.files.length && o.now },
  { id: "O2", what: "…a socket with a station is a `station` (socketRole): inspect lists a host's sockets as station | snap | attach", run(s) {
      s.call("olive", "create-world", { title: s.name });
      s.call("olive", "create", { id: "sofa", model: "crate", place: { at: [3, 0] } });
      s.call("olive", "create", { id: "sofa-l", components: { parent: { to: "sofa" }, transform: { pos: [0, 0.45, 0] }, socket: { name: "left" }, station: { action: "sit" } } });
      const r = s.call("olive", "inspect", { id: "sofa" });
      return { r: show(r), as: (r.sockets ?? []).map((x: any) => x.as) }; },
    good: (o) => o.r === "ok" && JSON.stringify(o.as) === '["station"]' },
  { id: "O3", what: "…the user-visible words: the editor's tool tile reads 'station', the toast says 'moved what you were occupying', '+ socket here'", run() {
      const ep = readText("client/lib/edit/panels.js"), lb = readText("client/lib/player/localbody.js"), es = readText("shared/editschema.js");
      return { tile: /label: 'station', icon: 'armchair'/.test(ep), toast: /moved what you were occupying/.test(lb) && !/moved the seat you were on/.test(lb), add: /'\+ socket here'/.test(es) && !/'\+ seat here'/.test(es) }; },
    good: (o) => o.tile && o.toast && o.add },
  // ---------------- S: stale agent-visible addresses ----------------
  { id: "S1", what: "(R 14:41) a light's burns-at-noon is addressed light.daytime (never light.noon): the card's row and an edit through it", async run() {
      const ES = await import(TREE + "shared/editschema.js");
      const lamp = { model: "lamp", pos: [0, 0, 0], light: { color: 1, intensity: 16 } };
      const sch = ES.inspectSchema?.(lamp, "lamp", { materials: [] }); const g = (sch?.groups ?? []).find((x: any) => x.group === "light");
      const e = ES.editOps?.(lamp, "lamp", { "light.daytime": true }); const old = ES.editOps?.(lamp, "lamp", { "light.noon": true });
      const flat = (ops: any[]) => ops.flatMap((o: any) => (o.verb === "batch" ? o.args.requests : [o]));
      return { keys: (g?.fields ?? []).map((f: any) => f.k), w: JSON.stringify(flat(e?.ops ?? [])), oldErr: old?.errors ?? [] }; },
    good: (o) => o.keys.includes("daytime") && !o.keys.includes("noon") && /"daytime":"full"/.test(o.w) && o.oldErr.length > 0 },
  { id: "S2", what: "…the world's Sky card has sky.tz (empty: the authored clock) and no sky.clock; an edit of sky.clock is no field", async run() {
      const WE = await import(TREE + "shared/worldentity.js");
      const st = { entities: { "@world": { c: { sky: { hours: 12, rate: 0 } } } } };
      const sch = WE.worldSchema?.(st, { now: 0 }); const g = (sch?.groups ?? []).find((x: any) => x.group === "sky");
      const e = WE.worldEditOps?.(st, { "sky.clock": "real" }, { now: 0 }); const t = WE.worldEditOps?.(st, { "sky.tz": "Europe/Paris" }, { now: 0 });
      return { keys: (g?.fields ?? []).map((f: any) => f.k), err: e?.errors ?? [], tz: JSON.stringify(t?.ops ?? []) }; },
    good: (o) => o.keys.includes("tz") && !o.keys.includes("clock") && o.err.length > 0 && /"tz":"Europe\/Paris"/.test(o.tz) && !/"clock"/.test(o.tz) },
  { id: "S3", what: "…the measure tool teaches a socket child (create {components: {parent, transform, socket, station}}), never set sockets; the inspect tool lists light.daytime and sky.tz", run() {
      const t = readText("mcpl/tools.ts"); const at = (n: string) => { const i = t.indexOf(`name: "${n}", description: "`); return i < 0 ? "" : t.slice(i, t.indexOf("inputSchema", i)); }; const m = at("measure"), i = at("inspect");
      return { m: /create \{components: \{parent: \{to: id\}, transform: \{pos: \[cx, y, cz\]\}, socket: \{name: 'seat'\}, station: \{anim: 'sitchair'\}\}\}/.test(m), old: /component: 'sockets'/.test(m), i: /light\.daytime/.test(i) && /sky\.tz/.test(i) && !/light\.noon|sky\.clock/.test(i) }; },
    good: (o) => o.m && !o.old && o.i },
  // ---------------- A: anim (R 10-17 15:09/15:11) ----------------
  { id: "A1", what: "(R 15:09/15:11) the registry: grabbable.anim and station.anim (no pose, no closed enum), a grip's grasp, anim-pose reserved beside anim-clip", run() {
      const G = CS.COMPONENTS.grabbable, S = CS.COMPONENTS.station; const GR = readText("shared/grab.js");
      return { g: Object.keys(G.fields), genum: G.enums?.pose ?? null, s: Object.keys(S.fields), ap: CS.COMPONENTS["anim-pose"]?.status ?? null, ac: CS.COMPONENTS["anim-clip"]?.status ?? null, grasp: /GRIP_KEYS = \['pos', 'q', 'hand', 'role', 'grasp', 'part'\]/.test(GR) }; },
    good: (o) => o.g.includes("anim") && !o.g.includes("pose") && o.genum === null && o.s.includes("anim") && !o.s.includes("pose") && o.ap === "reserved" && o.ac === "reserved" && o.grasp },
  { id: "A2", what: "…the door refuses the old spelling as unknown (nothing deployed wrote it; the v1 translator writes the new): grabbable pose, a grip's fingers, a station's pose", run(s) {
      s.call("olive", "create-world", { title: s.name }); s.call("olive", "create", { id: "cup", model: "book", place: { at: [0, 0] } });
      const a = s.call("olive", "set", { id: "cup", component: "grabbable", value: { pose: "torch" } });
      const f = s.call("olive", "set", { id: "cup", component: "grabbable", value: { grips: { h: { pos: [0, 0.1, 0], fingers: "pinch" } } } });
      s.call("olive", "create", { id: "bench", model: "crate", place: { at: [4, 0] } });
      const c = s.call("olive", "create", { components: { parent: { to: "bench" }, transform: { pos: [0, 0.5, 0] }, socket: { name: "bunk" }, station: { action: "lie", pose: "lie" } } });
      const ok = s.call("olive", "set", { id: "cup", component: "grabbable", value: { anim: "torch", grips: { h: { pos: [0, 0.1, 0], grasp: "pinch" } } } });
      return { a: a.refused ?? null, f: f.refused ?? null, c: c.refused ?? null, ok: show(ok), words: SPEC_POSE_WORDS }; },
    good: (o) => o.a?.code === "schema" && /unknown key 'pose'/.test(o.a.reason) && o.f?.code === "schema" && /unknown key 'fingers'/.test(o.f.reason) && o.c?.code === "schema" && /unknown key 'pose'/.test(o.c.reason) && o.ok === "ok"
      // (#376 review 1) and the spec's own words for the old spelling (what checks.js quotes when it refuses one) say it is
      // refused, not taken and stored
      && o.words.every((w: string) => /refuse[sd]/.test(w) && !/taken and stored/.test(w)) },
  { id: "A2b", what: "…and nothing in the product sends a reader to the world's maintenance command (deleted 11-04: a stored old spelling is read by its reader, an imported world is written new): no registry entry, and no source file in shared/, server/, client/lib/ or mcpl/ (the Inspector's descriptors among them)", async run() {
      const { COMPONENTS } = await import(TREE + "shared/protocol/componentspec.js");
      const walk = (d: string): string[] => fs.readdirSync(TREE + d, { withFileTypes: true }).flatMap((e) => e.name === "node_modules" || e.name.startsWith(".") ? []
        : e.isDirectory() ? walk(`${d}/${e.name}`) : /\.(js|mjs|ts)$/.test(e.name) ? [`${d}/${e.name}`] : []);
      const files = ["shared", "server", "client/lib", "mcpl"].flatMap(walk).filter((f) => /maintenance command/.test(fs.readFileSync(TREE + f, "utf8")));
      return [...Object.entries(COMPONENTS).filter(([, d]) => /maintenance command/.test(JSON.stringify(d))).map(([n]) => n), ...files]; },
    good: (o) => Array.isArray(o) && o.length === 0 },
  { id: "A3", what: "…anim is an OPEN name: one the body doesn't know is admitted and held as the body's default (by size), never refused; a built-in one (torch) is held as named", async run(s) {
      s.call("olive", "create-world", { title: s.name }); s.call("olive", "create", { id: "cup", model: "book", place: { at: [0, 0] } });
      const r = s.call("olive", "set", { id: "cup", component: "grabbable", value: { anim: "juggle-overhand" } });
      const GB = await import(TREE + "shared/grab.js"); const g = GB.grabOf(s.w().state().entities.cup?.c ?? {});
      return { r: show(r), held: GB.holdPoseOf(g, [0.2, 0.2, 0.2]), big: GB.holdPoseOf(g, [1, 1, 1]), torch: GB.holdPoseOf(GB.grabOf({ grabbable: { anim: "torch" } }), [0.2, 0.2, 0.2]), two: GB.holdPoseOf(GB.grabOf({ grabbable: { twoHanded: true } }), [0.2, 0.2, 0.2]), named: GB.HOLD_POSES ?? null }; },
    good: (o) => o.r === "ok" && o.held === "hand" && o.big === "carry" && o.torch === "torch" && o.two === "both-hands" && JSON.stringify(o.named) === '["hand","carry","torch","pistol","shoulder"]' },
  { id: "A5", what: "…a socket child's station holds anim, never pose (refused, naming pose); the old sockets map with a body block's pose is refused (schema: no such component)", async run(s) {
      s.call("olive", "create-world", { title: s.name }); s.call("olive", "create", { id: "bench", model: "crate", place: { at: [4, 0] } });
      const door = show(s.call("olive", "set", { id: "bench", component: "sockets", value: { bunk: { pos: [0, 0.5, 0], body: { action: "lie", pose: "lie" } } } }));
      const kid = (station: any) => s.call("olive", "create", { components: { parent: { to: "bench" }, transform: { pos: [0, 0.5, 0] }, socket: { name: "bunk" }, station } });
      const old = show(kid({ action: "lie", pose: "lie" })), r = kid({ action: "lie", anim: "lie" });
      const E = s.w().state().entities; const k = Object.keys(E).find((x) => E[x].c.socket?.name === "bunk");
      return { door, old, r: show(r), st: k ? E[k].c.station : null }; },
    good: (o) => /^refused schema/.test(o.door) && /^refused schema: \S+\.station(: unknown key 'pose'|\.pose is gone: the field is now named anim)/.test(o.old) && o.r === "ok" && o.st?.anim === "lie" && !("pose" in o.st) },
  { id: "A6", what: "(R 15:09) folded wings are the named pose wings-folded on the wire (poses: [names]; [] holds none); an older sample's wingsFolded still reads; the server's fence keeps a clean poses list", async run() {
      const WP = await import(TREE + "shared/wingpresence.js"); const PC = await import(TREE + "server/posecheck.ts");
      const keep = PC.sanePose({ p: [0, 0, 0], poses: ["wings-folded"] }), bad = PC.sanePose({ p: [0, 0, 0], poses: [1, 2] });
      return { on: JSON.stringify(WP.wingFoldPresence(true)), off: JSON.stringify(WP.wingFoldPresence(false)), old: [WP.foldedIn?.({ wingsFolded: true }), WP.foldedIn?.({ wingsFolded: false }), WP.foldedIn?.({})],
        keep: JSON.stringify(keep?.poses ?? null), bad: bad ? "poses" in bad : "dropped" }; },
    good: (o) => o.on === '{"poses":["wings-folded"]}' && o.off === '{"poses":[]}' && JSON.stringify(o.old) === "[true,false,null]" && o.keep === '["wings-folded"]' && o.bad === false },
  { id: "A7", what: "…the agent's ONE anim tool (R 15:31/15:32) takes a name (a pose or a clip) or live joints / tracks, a mode (once | loop | hold) and at; nothing is required", run() {
      const t = readText("mcpl/tools.ts"); const i = t.indexOf('name: "anim", description: "'); const a = i < 0 ? "" : t.slice(i, t.indexOf("\n", i));
      return { name: /properties: \{ name: \{ type: "string"/.test(a), mode: /mode: \{ type: "string", enum: \["once", "loop", "hold"\]/.test(a), at: /at: \{ type: "number"/.test(a), joints: /joints: \{ type: "object"/.test(a), tracks: /tracks: \{ type: "object"/.test(a), req: /required:/.test(a) }; },
    good: (o) => o.name && o.mode && o.at && o.joints && o.tracks && !o.req },
  // ---------------- U: the action bar ----------------
  { id: "U1", what: "(R 15:18, the UI half) the bar of gestures is the action bar: its frame id, the lite client's ids and classes, its titles and strings say action", run() {
      const wn = readText("client/lib/ui/windows.js"), eb = readText("client/lib/ui/actionbar.js"), el = readText("client/lib/ui/actionbar_lite.js"), ix = readText("client/index.html"), ui = ["ui", "ui-dock", "ui-menu", "ui-door"].map((f) => readText(`client/lib/ui/${f}.js`)).join("\n"), lt = readText("client/lite.js");
      return { layout: /^  actions:  \{ x: 'center'/m.test(wn) && !new RegExp(`^  ${EM}s:`, "m").test(wn), frame: /makeFrame\('actions'/.test(eb) && /title: 'action bar'/.test(eb), lite: /lite-actions/.test(el) && !new RegExp(`lite-${EM}`).test(el + ix + lt),
        title: /actions: 'action bar'/.test(ui) && !new RegExp(`'${EM} bar'`).test(ui), strings: !new RegExp(`chat, ${EM}s`).test(lt + ui) }; },
    good: (o) => o.layout && o.frame && o.lite && o.title && o.strings },
  // ---------------- M: ONE agent tool, anim (R 10-17 15:31/15:32) ----------------
  { id: "M1", what: "(R 15:32) each built-in anim's own mode: wave/cheer/clap/point/salute/flail/talk once; dance, sit, sitchair, lie, stand loop; wings-folded (a one-frame pose) holds; a name the body doesn't know plays once", async run() {
      const { ag, call } = await animAgent();
      const out: any = {}; for (const n of ["wave", "cheer", "clap", "point", "salute", "flail", "talk", "dance", "sit", "sitchair", "lie", "stand", "juggle-overhand"]) out[n] = played(await call("anim", { name: n }))?.mode ?? null;
      // a body whose wings can fold, its bones read: a fold that didn't happen isn't playing
      ag.bodyBoneNames = ["Hip", "Spine02", "Head", "L_Wing_Upper", "L_Wing_Upper_1", "R_Wing_Upper", "R_Wing_Upper_1", "L_Wing_Lower", "R_Wing_Lower"]; ag.loadBodyBones = async () => ag.bodyBoneNames;
      out["wings-folded"] = played(await call("anim", { name: "wings-folded" }))?.mode ?? null;
      return out; },
    good: (o) => ["wave", "cheer", "clap", "point", "salute", "flail", "talk", "juggle-overhand"].every((n) => o[n] === "once") && ["dance", "sit", "sitchair", "lie", "stand"].every((n) => o[n] === "loop") && o["wings-folded"] === "hold" },
  { id: "M2", what: "…the call's mode overrides: wave {mode: loop} loops, sit {mode: once} plays once; sit {mode: hold, at: 0.5} freezes: the presence packet carries clipTime 0.5 at clipRate 0", async run() {
      const { ag, call, sent } = await animAgent();
      const a = played(await call("anim", { name: "wave", mode: "loop" })), b = played(await call("anim", { name: "sit", mode: "once" }));
      const c = played(await call("anim", { name: "sit", mode: "hold", at: 0.5 }));
      ag.joined = true; ag.tick(); const pk = sent.filter((m: any) => m.type === "pose").at(-1)?.pose ?? null; ag.joined = false;
      return { a: a?.mode, b: b?.mode, c: c?.mode, hold: ag.animHold, t: pk?.clipTime, rate: pk?.clipRate, clip: pk?.clip }; },
    good: (o) => o.a === "loop" && o.b === "once" && o.c === "hold" && o.hold === 0.5 && o.t === 0.5 && o.rate === 0 && o.clip === "sit" },
  { id: "M3", what: "…the reply states {playing, mode}: a name, or \"live\" for joints (a held frame: hold) and tracks (once, or loop)", async run() {
      const { ag, call } = await animAgent(); ag.joined = true;   // live tracks go out on the socket: a body not joined sends none
      const n = played(await call("anim", { name: "dance" })), j = played(await call("anim", { joints: { head: [0, 0.1, 0, 0.995] } }));
      const tr = { head: [{ t: 0, q: [0, 0, 0, 1] }, { t: 0.5, q: [0, 0.1, 0, 0.995] }] };
      const t1 = played(await call("anim", { tracks: tr, dur: 1 })), t2 = played(await call("anim", { tracks: tr, dur: 1, mode: "loop" }));
      ag.joined = false;
      return { n, j, t1, t2 }; },
    good: (o) => o.n?.playing === "dance" && o.n?.mode === "loop" && JSON.stringify(o.j) === '{"playing":"live","mode":"hold"}' && JSON.stringify(o.t1) === '{"playing":"live","mode":"once"}' && JSON.stringify(o.t2) === '{"playing":"live","mode":"loop"}' },
  { id: "M4", what: "…a loop or hold that ends tells the agent stopped {name, why}: another anim, a move, anim {stop}, being knocked over; a once anim ends silently", async run() {
      const { ag, call } = await animAgent(); const why = () => ag.animStops?.map((x: any) => `${x.name}:${x.why}`) ?? null;
      await call("anim", { name: "sit" }); await call("anim", { name: "dance" });                       // another anim
      ag.clip = "walk"; ag.tick();                                                                       // a move takes the clip
      await call("anim", { name: "lie" }); await call("anim", { stop: true });                           // stop
      await call("anim", { joints: { head: [0, 0.1, 0, 0.995] } }); ag.clip = "ragdoll"; ag.tick();      // knocked over
      ag.clip = "idle"; await call("anim", { name: "wave" }); ag.tick();                                 // once: silent
      const told = ag.inbox?.filter((m: any) => /^stopped \{/.test(m.text ?? "")).length ?? 0;
      return { why: why(), told }; },
    good: (o) => JSON.stringify(o.why) === '["sit:replaced","dance:moved","lie:stopped","live:knocked over"]' && o.told === 4 },
  { id: "M5", what: "…pose, animate, posture and the action bar's old tool are not tools now (R 10-28): none is advertised or resolves; each is refused as an unknown tool (Mica 11-05)", async run() {
      const T: any = await import(TREE + "mcpl/tools.ts"); const olds = ["pose", "animate", EM, "posture"];
      return { listed: olds.filter((n) => T.TOOLS.some((t: any) => t.name === n)), anim: T.TOOLS.some((t: any) => t.name === "anim"),
        resolves: olds.filter((n) => T.resolveTool(n) !== null), said: await Promise.all(olds.map(async (n) => (await T.handleTool({ agent: {} }, n, {})).content?.[0]?.text ?? "")) }; },
    good: (o) => !o.listed.length && o.anim && !o.resolves.length && o.said.length === 4 && o.said.every((t: string, i: number) => t.startsWith(`there's no tool named "${["pose", "animate", EM, "posture"][i]}" on this server, so nothing ran`)) },
  { id: "M6", what: "…live tracks in mode hold freeze on one frame: `at` picks it (the last key at or before), default the last key", async run() {
      const { ag, call } = await animAgent(); const tr = { head: [{ t: 0, q: [0, 0, 0, 1] }, { t: 0.5, q: [0, 0.1, 0, 0.995] }, { t: 1, q: [0, 0.2, 0, 0.98] }] };
      const a = played(await call("anim", { tracks: tr, dur: 1, mode: "hold", at: 0.6 })); const f1 = JSON.stringify(ag.heldPose?.head ?? null);
      const b = played(await call("anim", { tracks: tr, dur: 1, mode: "hold" })); const f2 = JSON.stringify(ag.heldPose?.head ?? null);
      return { a, b, f1, f2 }; },
    good: (o) => o.a?.mode === "hold" && o.b?.playing === "live" && Math.abs(JSON.parse(o.f1)[1] - 0.1) < 1e-3 && Math.abs(JSON.parse(o.f2)[1] - 0.2) < 1e-3 },
  // ---------------- L / B: layering, where a name resolves, one form; body-mode (R 10-17 15:34–15:39) ----------------
  { id: "L1", what: "(R 15:34 A) a once anim overlays what is held and returns to it: sit then wave is still sitting, no stopped for sit; a new loop or hold replaces it (stopped {why: replaced})", async run() {
      const { ag, call } = await animAgent();
      await call("anim", { name: "sit" }); const w = played(await call("anim", { name: "wave" })); const still = ag.anim?.name ?? null, clip = ag.clip, n0 = ag.animStops.length;
      await call("anim", { name: "dance" }); const last = ag.animStops.at(-1) ?? null;
      return { w, still, clip, n0, last: last ? `${last.name}:${last.why}` : null }; },
    good: (o) => o.w?.mode === "once" && o.still === "sit" && o.clip === "sit" && o.n0 === 0 && o.last === "sit:replaced" },
  { id: "L2", what: "(R 15:34 B) the result says where a name resolved: from avatar | world | builtin (every name is built in today)", async run() {
      const { call } = await animAgent(); return { a: played(await call("anim", { name: "wave" })), b: played(await call("anim", { name: "dance" })) }; },
    good: (o) => o.a?.from === "builtin" && o.b?.from === "builtin" },
  { id: "L3", what: "(R 15:34 C) a name together with joints or tracks is refused, saying so (nothing guessed, nothing played)", async run() {
      const { ag, call } = await animAgent();
      const a = await call("anim", { name: "sit", joints: { head: [0, 0, 0, 1] } }), b = await call("anim", { name: "wave", tracks: { head: [{ t: 0, q: [0, 0, 0, 1] }] }, dur: 1 });
      return { a: a?.isError === true && /a name OR live keys/.test(a.content[0].text), b: b?.isError === true && /a name OR live keys/.test(b.content[0].text), clip: ag.clip, anim: ag.anim }; },
    good: (o) => o.a && o.b && o.clip !== "sit" && o.anim === null },
  { id: "B1", what: "(R 15:34 D, 16:26) body-mode is its own presence field (bodyMode), apart from the clip: anim sit publishes sit; anim {stop} leaves it sit, a declared stand or a walk returns to stand", async run() {
      const { ag, call, sent } = await animAgent(); const pk = () => { ag.joined = true; ag.tick(); ag.joined = false; return sent.filter((m: any) => m.type === "pose").at(-1)?.pose ?? null; };
      const s0 = pk()?.bodyMode; await call("anim", { name: "sitchair" }); const s1 = pk(); await call("anim", { stop: true }); const s2 = pk()?.bodyMode;
      const clip2 = ag.clip; await call("anim", { bodyMode: "stand" }); const s2b = pk()?.bodyMode, clip2b = ag.clip;
      await call("anim", { name: "lie" }); const s3 = pk()?.bodyMode; ag.clip = "walk"; ag.tick(); const s4 = pk()?.bodyMode;
      return { s0, s1: s1?.bodyMode, clip1: s1?.clip, s2, clip2, s2b, clip2b, s3, s4 }; },
    good: (o) => o.s0 === "stand" && o.s1 === "sit" && o.clip1 === "sitchair" && o.s2 === "sit" && o.clip2 === "sitchair" && o.s2b === "stand" && o.clip2b === "idle" && o.s3 === "lie" && o.s4 === "stand" },
  { id: "B2", what: "…a sample written before (no bodyMode) is read from its clip (sitchair → sit, lie → lie, tread → swim); the server's fence keeps only the grammar", async run() {
      const BM = await import(TREE + "shared/bodymode.js"); const PC = await import(TREE + "server/posecheck.ts");
      const ok1 = PC.sanePose({ p: [0, 0, 0], bodyMode: "lie" }), bad = PC.sanePose({ p: [0, 0, 0], bodyMode: "infected" });
      return { r: ["sitchair", "lie", "tread", "idle"].map((c) => BM.readBodyMode({ clip: c })), own: BM.readBodyMode({ clip: "sit", bodyMode: "fly" }), keep: ok1?.bodyMode ?? null, bad: bad ? "bodyMode" in bad : "dropped", modes: BM.BODY_MODES }; },
    good: (o) => JSON.stringify(o.r) === '["sit","lie","swim","stand"]' && o.own === "fly" && o.keep === "lie" && o.bad === false && JSON.stringify(o.modes) === '["stand","sit","lie","swim","fly","fall"]' },
  { id: "B3", what: "…swim, fly and fall come from the mover's own states; every mode is declarable for looks (R 15:45): declared fly while walking publishes fly, and gains nothing: take-off without the fly permission is still refused", async run() {
      const BM = await import(TREE + "shared/bodymode.js"); const { ag } = await animAgent();
      const r = [BM.bodyModeOf({ flying: true, chosen: "sit" }), BM.bodyModeOf({ swimming: true }), BM.bodyModeOf({ falling: true }), BM.bodyModeOf({ chosen: "lie" })];
      const { call: c2, sent } = await animAgent2(ag); const d = await c2("anim", { bodyMode: "fly" }); ag.clip = "walk"; ag.joined = true; ag.tick(); ag.joined = false;
      const pk = sent.filter((m: any) => m.type === "pose").at(-1)?.pose ?? null;
      // the bench stands in for a joined body (its socket is a recorder, never connected): joined for the take-off too
      ag.myRights = { role: "basic", fly: false }; ag.joined = true; const t = (await ag.takeOff()).text; ag.joined = false;
      const md = readText("spec/PROTOCOL.md");
      return { r, declared: pk?.bodyMode ?? null, clip: pk?.clip ?? null, t: t.slice(0, 120), flying: !!ag.flight, spec: /self-declared\s+description/.test(md) && /MUST\s+NOT\s+grant or relax/.test(md.slice(md.indexOf("pose.bodyMode"), md.indexOf("pose.bodyMode") + 1600)) }; },
    good: (o) => JSON.stringify(o.r) === '["fly","swim","fall","lie"]' && o.declared === "fly" && o.clip === "walk" && !o.flying && /cannot fly|not granted|no wings/.test(o.t) && o.spec },
  // ---------------- K: anim {stop} (R 10-17 16:26/16:27) ----------------
  { id: "K1", what: "(R 16:26) anim {stop: true} rests in the CURRENT body-mode's own anim and leaves the body-mode as it was: sit → sit, sitchair → sitchair (sit), lie → lie, dance → idle (stand), dance with swim declared → tread; never the bind pose (no held bones, a clip always); each told stopped {name, why: stopped}; on a station the occupant stays", async run() {
      const out: any = {};
      for (const [n, decl] of [["sit"], ["sitchair"], ["lie"], ["dance"], ["dance", "swim"]] as [string, string?][]) {
        const { ag, call } = await animAgent(); if (decl) await call("anim", { bodyMode: decl });
        await call("anim", { name: n }); const r = await call("anim", { stop: true });
        out[n + (decl ? `@${decl}` : "")] = { mode: ag.bodyModeNow(), clip: ag.clip, held: ag.heldPose != null, stops: ag.animStops.map((x: any) => `${x.name}:${x.why}`), err: r?.isError === true, playing: ag.anims?.length ?? (ag.anim ? 1 : 0) };
      }
      const { ag, call } = await animAgent(); ag.myOccupancy = { to: "sofa-l" }; ag.joined = true;
      await call("anim", { name: "sitchair" }); await call("anim", { stop: true }); ag.joined = false;
      out.occupant = { still: ag.myOccupancy?.to ?? null, mode: ag.bodyModeNow() };
      return out; },
    good: (o) => { const is = (k: string, mode: string, clip: string) => o[k]?.mode === mode && o[k]?.clip === clip && !o[k].held && !o[k].err && o[k].playing === 0 && JSON.stringify(o[k].stops) === JSON.stringify([`${k.split("@")[0]}:stopped`]);
      return is("sit", "sit", "sit") && is("sitchair", "sit", "sitchair") && is("lie", "lie", "lie") && is("dance", "stand", "idle") && is("dance@swim", "swim", "tread") && o.occupant.still === "sofa-l" && o.occupant.mode === "sit"; } },
  { id: "K2", what: "…anims are layers: a pose (joints) or a tracks loop struck over a sit leaves the sit playing; anim {stop: true} stops every layer (each told), drops the held bones, tells every client to fade the tracks, and rests in the sit; a tracks loop isn't ended by the next tick", async run() {
      const { ag, call, sent } = await animAgent(); ag.joined = true;
      await call("anim", { name: "sit" }); await call("anim", { joints: { head: [0, 0.1, 0, 0.995] } });
      await call("anim", { tracks: { head: [{ t: 0, q: [0, 0, 0, 1] }, { t: 0.5, q: [0, 0.1, 0, 0.995] }] }, dur: 1, mode: "loop" }); ag.tick();
      const layers = (ag.anims ?? []).map((x: any) => x.name), before = ag.animStops.map((x: any) => `${x.name}:${x.why}`), clip0 = ag.clip, held0 = ag.heldPose != null;
      const n = sent.length; await call("anim", { stop: true }); ag.joined = false;
      return { layers, before, clip0, held0, stops: ag.animStops.map((x: any) => `${x.name}:${x.why}`), held: ag.heldPose != null, clip: ag.clip, mode: ag.bodyModeNow(), fade: sent.slice(n).some((m: any) => m.type === "anim" && m.stop === true) }; },
    good: (o) => JSON.stringify(o.layers) === '["sit","live","live"]' && o.before.length === 0 && o.clip0 === "sit" && o.held0 && JSON.stringify(o.stops) === '["sit:stopped","live:stopped","live:stopped"]' && !o.held && o.clip === "sit" && o.mode === "sit" && o.fade },
  { id: "K3", what: "…anim {stop: \"<name>\"} stops only that layer: sit + a pose, stop sit → the pose goes on (and the body-mode rests in sit); a name that isn't playing is a clear \"not playing\" note, not an error, and stops nothing", async run() {
      const { ag, call } = await animAgent();
      await call("anim", { name: "sit" }); await call("anim", { joints: { head: [0, 0.1, 0, 0.995] } });
      const r = await call("anim", { stop: "sit" }); const after = { layers: (ag.anims ?? []).map((x: any) => x.name), held: ag.heldPose != null, clip: ag.clip, mode: ag.bodyModeNow() };
      const r2 = await call("anim", { stop: "dance" });
      return { after, stops: ag.animStops.map((x: any) => `${x.name}:${x.why}`), t: r?.content?.[0]?.text, t2: r2?.content?.[0]?.text, e2: r2?.isError === true, layers2: (ag.anims ?? []).map((x: any) => x.name) }; },
    good: (o) => JSON.stringify(o.after.layers) === '["live"]' && o.after.held && o.after.clip === "sit" && o.after.mode === "sit" && JSON.stringify(o.stops) === '["sit:stopped"]' && /not playing "dance"/.test(o.t2) && !o.e2 && JSON.stringify(o.layers2) === '["live"]' },
  { id: "K4", what: "(R 16:27) anim {stop: \"live\"} stops only ad-libbed anims (joints, tracks), leaving the named ones and the body-mode: sit + a pose + a tracks loop → sit plays on; \"live\" is reserved: no anim by that name (the tool, a clip def, the action bar's table, an object's or a station's anim)", async run(s) {
      const { ag, call, sent } = await animAgent(); ag.joined = true;
      await call("anim", { name: "sit" }); await call("anim", { joints: { head: [0, 0.1, 0, 0.995] } }); await call("anim", { tracks: { head: [{ t: 0, q: [0, 0, 0, 1] }] }, dur: 1, mode: "loop" });
      const n = sent.length; await call("anim", { stop: "live" }); ag.joined = false;
      const named = await call("anim", { name: "live" });
      const AD: any = await import(TREE + "shared/animdefs.js"); const side = AD.validateActionBar;
      s.call("olive", "create-world", { title: s.name }); const made = [s.call("olive", "create", { id: "cup", model: "book", place: { at: [0, 0] } }), s.call("olive", "create", { id: "bench", model: "crate", place: { at: [4, 0] } })].map(show);
      const g = s.call("olive", "set", { id: "cup", component: "grabbable", value: { anim: "live" } });
      const st = s.call("olive", "create", { components: { parent: { to: "bench" }, transform: { pos: [0, 0.5, 0] }, socket: { name: "bunk" }, station: { action: "lie", anim: "live" } } });
      return { layers: (ag.anims ?? []).map((x: any) => x.name), stops: ag.animStops.map((x: any) => `${x.name}:${x.why}`), held: ag.heldPose != null, clip: ag.clip, mode: ag.bodyModeNow(), fade: sent.slice(n).some((m: any) => m.type === "anim" && m.stop === true),
        named: named?.isError === true && /reserved/.test(named.content[0].text), def: (AD.validateAnimationDef?.("live", {}) ?? []).length > 0, bar: (side?.({ live: { clip: "dance" } }) ?? []).length > 0, made, g: show(g), st: show(st) }; },
    good: (o) => JSON.stringify(o.layers) === '["sit"]' && JSON.stringify(o.stops) === '["live:stopped","live:stopped"]' && !o.held && o.clip === "sit" && o.mode === "sit" && o.fade && o.named && o.def && o.bar
      && o.made.every((m: string) => m === "ok") && [o.g, o.st].every((r: string) => /^refused \S+: \S*anim "live" is reserved/.test(r)) },
  { id: "K5", what: "…the words: the anim tool's description and AGENTS.md spell out stop (true: every layer, the body-mode's rest, never the bind pose, body-mode unchanged; a name: that layer; \"live\": the ad-libbed ones, a reserved name); the pose-wire doc (docs/reference/POSE-WIRE.md) gives the rest rule and the relay's anim {stop: true}, and the spec reserves \"live\"", run() {
      const t = readText("mcpl/tools.ts"); const i = t.indexOf('name: "anim", description: "'); const d = i < 0 ? "" : t.slice(i, t.indexOf("\n", i));
      const a = readText("AGENTS.md"), md = readText("spec/PROTOCOL.md");
      const says = (x: string) => /rests in your body-mode's own anim \(stand: idle/.test(x) && /never the bind pose/i.test(x) && /body-mode[^.]{0,40}unchanged/i.test(x) && /stop: \\?"live\\?"/.test(x) && /reserved/.test(x) && /that layer/.test(x);
      const body = md.slice(0, md.indexOf("## Version history"));
      return { tool: says(d), agents: says(a), spec: (() => { const pw = fs.readFileSync(TREE + "docs/reference/POSE-WIRE.md", "utf8").replace(/\s+/g, " ");
        // (#376 review 25) the rest rule itself, not only its last clause: the current body-mode's own anim, and bodyMode kept
        return /rests in its current body-mode's own anim \(`stand`: idle/i.test(pw) && /`bodyMode` is unchanged by the stop/.test(pw) && /never the bind pose/i.test(pw) && /`\{type: "anim", stop: true\}`/.test(pw) && /`live` is reserved/.test(md); })() }; },   // the rest rule and the relay message are client docs since the house's view (#260 10-20); the reserved name is the spec's
    good: (o) => o.tool && o.agents && o.spec },
  // ---------------- E: the old name of a gesture, gone (R 10-17 16:26) ----------------
  { id: "E1", what: "(R 16:26) presence pose.anim: the agent's once anim rides the next packet as anim (never the old key); the browser sends pose.anim; a receiver (browser, agent) reads anim alone (the pre-release key is gone: no build that sent it shipped); the server remembers neither", async run() {
      const { ag, call, sent } = await animAgent(); ag.joined = true; await call("anim", { name: "wave" }); ag.tick(); ag.tick(); ag.joined = false;
      const pk = sent.filter((m: any) => m.type === "pose").map((m: any) => m.pose);
      const OA = exists("shared/onceanim.js") ? await import(TREE + "shared/onceanim.js") : null;
      const old = { p: [0, 0, 0], clip: "idle", [EM]: "cheer" };
      const acts: any[] = []; const ag2: any = (await animAgent()).ag; ag2.inbox = []; try { (ag2.senses ?? ag2).noteActs?.("u-x", null, old, 1); (ag2.senses ?? ag2).noteActs?.("u-y", null, { p: [0, 0, 0], clip: "idle", anim: "clap" }, 1); } catch (e) { acts.push(String(e)); }
      const srv = readText("server/server.ts"), net = readText("client/lib/net.js"), rem = readText("client/lib/player/remotes.js");
      return { first: pk[0]?.anim ?? null, firstOld: pk[0] ? EM in pk[0] : null, second: pk[1] ? "anim" in pk[1] : null,
        read: OA ? [OA.onceAnimOf({ anim: "wave" }), OA.onceAnimOf(old), OA.onceAnimOf({})] : null, drop: OA ? JSON.stringify(OA.withoutOnceAnim({ a: 1, anim: "x" })) : null,
        heard: ag2.inbox.map((m: any) => m.text).join(" | ").slice(0, 300), acts,
        srv: /settledPose[^]*?withoutOnceAnim\(pose/.test(srv), net: /pose\.anim = s\.anim/.test(net), rem: (rem.match(/onceAnimOf\(s\)/g) ?? []).length }; },
    good: (o) => o.first === "wave" && o.firstOld === false && o.second === false && JSON.stringify(o.read) === '["wave",null,null]' && o.drop === '{"a":1}' && o.srv && o.net && o.rem === 2 && !o.acts.length && /plays clap/.test(o.heard) && !/cheer/.test(o.heard) },
  { id: "E2", what: "…the action bar's modules and defs: actionbar.js, actionbar_lite.js, animnames.js, defs/animations/_actionbar.json (the registry's actionbar key, validateActionBar); the old files are gone; the slash command is /anim", async run() {
      const AD: any = await import(TREE + "shared/animdefs.js"); const defs = readText("server/defs.ts"), reg = readText("client/lib/ui/commands/registry.js");
      const olds = (fs.readdirSync(TREE + "client/lib", { recursive: true }) as string[]).map((f) => f.split("/").pop()!).concat(fs.readdirSync(TREE + "defs/animations")).filter((f: string) => new RegExp(`(?<![rd])${EM}`, "i").test(f));
      return { now: ["client/lib/ui/actionbar.js", "client/lib/ui/actionbar_lite.js", "client/lib/ui/animnames.js", "defs/animations/_actionbar.json"].every(exists), olds,
        key: /actionbar: loadSidecar\("animations\/_actionbar\.json", validateActionBar\)/.test(defs), v: typeof AD.validateActionBar === "function" && AD.validateActionBar({ wave: { clip: "raise" } }).length === 0,
        slash: /\{ name: 'anim', help: '\/anim <name>/.test(reg) }; },
    good: (o) => o.now && !o.olds.length && o.key && o.v && o.slash },
  { id: "E3", what: "…the word appears nowhere but the action bar's old id for carrying saved storage (client/lib/ui/ui-dock.js ACTIONBAR_OLD_ID) and the retired slash command's row and test: every file of the tree (spec/history, the frozen v1 record, aside), file names too", async run() {
      const re = new RegExp(`(?<![rd])${EM}`, "i"); const hits: string[] = []; const SKIP = new Set(["node_modules", ".git", "worlds", "store", "history", ".siblings"]);
      const walk = (rel: string) => { let ents: any[] = []; try { ents = fs.readdirSync(TREE + rel, { withFileTypes: true }); } catch { return; }
        for (const e of ents) { const r = rel ? `${rel}/${e.name}` : e.name; if (SKIP.has(e.name)) continue;
          let st: any; try { st = fs.statSync(TREE + r); } catch { continue; }
          if (re.test(e.name)) hits.push(`${r} (its name)`);
          if (st.isDirectory()) { walk(r); continue; }
          if (st.size > 4e6 || /\.(png|jpe?g|glb|vrm|vrma|wasm|ico|webp|gz|zip|mp3|ogg|wav)$/i.test(e.name)) continue;
          const lines = fs.readFileSync(TREE + r, "utf8").split("\n"); lines.forEach((l: string, i: number) => { if (re.test(l)) hits.push(`${r}:${i + 1}: ${l.trim().slice(0, 120)}`); }); } };
      walk("");
      const allowed = (h: string) => /^client\/lib\/ui\/ui-dock\.js:\d+: export const ACTIONBAR_OLD_ID = '\w+';$/.test(h)
        // the retired chat command's own row (typed, it says what replaced it) and its test (house config I19)
        || /^client\/lib\/ui\/commands\/registry\.js:\d+: (\/\/ whisper was removed \(R 10-18\); \/\w+ became \/anim|\{ name: '\w+', listed: false, help: '\/\w+ is \/anim now')/.test(h)
        || /^test\/client\/retired-commands-test\.ts:\d+: /.test(h);   // the test types the old word. (ACTIONBAR_OLD_ID, first: a returning person's saved pins/frame are carried once)
      const T: any = await import(TREE + "mcpl/tools.ts"); const OA = exists("shared/onceanim.js") ? await import(TREE + "shared/onceanim.js") : null;
      return { stray: hits.filter((h) => !allowed(h)).slice(0, 12), nStray: hits.filter((h) => !allowed(h)).length, kept: hits.filter(allowed).length, alias: T.resolveTool(EM), read: OA?.onceAnimOf({ [EM]: "wave" }) ?? null }; },
    good: (o) => o.nStray === 0 && o.kept >= 1 && o.alias === null && o.read === null },
  // ---------------- OS: oscillate (R 10-17 21:40) ----------------
  { id: "OS1", what: "(R 21:40) the registry: motion.type is pendulum | spin | orbit | oscillate | path (no bob); oscillate's per-type defaults and units; the editor's card is Oscillate (descriptors, the component list, MOTION_TYPES)", async run() {
      const M = CS.COMPONENTS.motion; const DS: any = await import(TREE + "shared/descriptors.js"); const CO: any = await import(TREE + "shared/components.js"); const ES: any = await import(TREE + "shared/editschema.js");
      const m = CS.materialize("motion", { type: "oscillate" }).value;
      return { enum: M.enums.type, unit: M.units.amp, m, cards: Object.keys(DS.DESCRIPTORS ?? {}).filter((k: string) => /^(Bob|Oscillate)$/.test(k)), list: Object.keys(CO.RECORDS ?? {}).filter((k: string) => /^(Bob|Oscillate)$/.test(k)), types: ES.MOTION_TYPES, help: M.help }; },
    good: (o) => JSON.stringify(o.enum) === '["pendulum","spin","orbit","oscillate","path"]' && o.unit?.oscillate === "m" && !("bob" in (o.unit ?? {})) && JSON.stringify(o.m.axis) === "[0,1,0]" && o.m.amp === 0.3 && o.m.period === 4 && o.m.phase === 0
      && JSON.stringify(o.cards) === '["Oscillate"]' && JSON.stringify(o.list) === '["Oscillate"]' && JSON.stringify(o.types) === '["pendulum","spin","orbit","oscillate","path"]' && /oscillate \{axis, amp \(m\), period \(s\), phase\}/.test(o.help) && !/\bbob\b/.test(o.help) },
  { id: "OS2", what: "…the door refuses bob as an unknown motion type (a whole motion and a part's motion:<slot>); oscillate is taken", run(s) {
      s.call("olive", "create-world", { title: s.name }); s.call("olive", "create", { id: "drone", model: "book", place: { at: [0, 0] } }); s.call("olive", "create", { id: "arm", model: "book", place: { at: [2, 0] } });
      const a = s.call("olive", "set", { id: "drone", component: "motion", value: { type: "bob", amp: 0.4, period: 3 } });
      const b = s.call("olive", "set", { id: "arm", component: "motion:piston", value: { type: "bob", node: "Piston", axis: "x" } });
      const c = s.call("olive", "set", { id: "drone", component: "motion", value: { type: "oscillate", amp: 0.5 } });
      return { a: a.refused ?? null, b: b.refused ?? null, c: show(c), drone: s.w().state().entities.drone?.c.motion ?? null }; },
    good: (o) => o.a?.code === "shape" && /got "bob"/.test(o.a.reason) && o.b?.code === "shape" && o.c === "ok" && o.drone?.type === "oscillate" && o.drone?.amp === 0.5 },
  { id: "OS4", what: "…the readers read the type as written (no world of this protocol stored bob; the v1 translation writes oscillate, import-v1/shapes.js motionType): a bob is no motion the closed form or the editor's channels know, and names.js maps nothing", async run() {
      const ME: any = await import(TREE + "shared/motioneval.js"), SS: any = await import(TREE + "client/lib/avatar/socksignals.js"), ES: any = await import(TREE + "shared/editschema.js"), NM: any = await import(TREE + "shared/protocol/names.js");
      const base = { pos: [1, 2, 3], yaw: 0 }, m = (type: string) => ({ type, axis: [0, 0, 1], amp: 0.5, period: 2, phase: 0.3, t0: 1000 });
      const now = ME.evalWholeMotion(base, m("oscillate"), 1700), old = ME.evalWholeMotion(base, m("bob"), 1700);
      // the inspector's motion card (its type row) for each; a bob gets none: its component shows as written (raw JSON)
      const typeRow = (type: string) => JSON.stringify(ES.inspectSchema({ id: "d", model: "book", pos: [0, 0, 0], motion: m(type) }, "d")).match(/"t":"enum","k":"type","label":"type","value":"[^"]*"/)?.[0] ?? null;
      return { now: now.ok && now.pos, old: old.ok && old.pos, cyc: [SS.cycleOf(m("oscillate"), 1700), SS.cycleOf(m("bob"), 1700)].map((c: any) => JSON.stringify(c)), ch: [ES.motionChannels(m("oscillate")), ES.motionChannels(m("bob"))].map((c: any) => [...c.t].join() + "|" + [...c.r].join()),
        rows: [typeRow("oscillate"), typeRow("bob")], read: "motionType" in NM || "OLD_MOTION_TYPES" in NM }; },
    good: (o) => Array.isArray(o.now) && Math.abs(o.now[2] - 3) > 0.01 && o.old === false && o.ch[0] === "z|" && o.ch[1] === "x,y,z|x,y,z"   // (#376 review 26) bob refused by the closed form; the editor's unknown-type answer (every channel)
      && o.cyc[0] !== o.cyc[1] && o.cyc[1] === '{"phase":0,"swing":0}' && /"value":"oscillate"$/.test(o.rows[0] ?? "") && o.rows[1] === null && o.read === false },
  { id: "OS5", what: "…Add Component offers Oscillate (bob, float, hover find it) and writes type oscillate", async run() {
      const ES: any = await import(TREE + "shared/editschema.js");
      const r = ES.addOps({ id: "d", model: "book", pos: [0, 0, 0] }, "d", "Oscillate");
      return { words: ES.ADD_WORDS?.Oscillate ?? null, old: "Bob" in (ES.ADD_WORDS ?? {}), ops: JSON.stringify(r?.ops ?? null), errors: r?.errors ?? null }; },
    good: (o) => Array.isArray(o.words) && ["bob", "float", "hover"].every((w) => o.words.includes(w)) && !o.old && /"type":"oscillate"/.test(o.ops) && !/"type":"bob"/.test(o.ops) && !(o.errors ?? []).length },
  { id: "OS6", what: "…the translator (since @14) writes a v1 motion of type bob as oscillate (whole and a node's); its DROPPED table says so", async run() {
      const TV: any = await import(TREE + "tools/import-v1/translate-v1.js");
      const v1 = [{ seq: 0, ts: 1, actor: "world", verb: "grant", args: { id: "antra", role: "owner", gen: true } },
        { seq: 1, ts: 2, actor: "antra", verb: "spawn", args: { id: "drone", lib: "store/0123456789abcdef.glb", pos: [0, 1, 0] } },
        { seq: 2, ts: 3, actor: "antra", verb: "comp", args: { id: "drone", type: "motion", data: { type: "bob", amp: 0.4, period: 3 } } },
        { seq: 3, ts: 4, actor: "antra", verb: "comp", args: { id: "drone", type: "motion:Rotor", data: { type: "bob", amp: 0.1 } } }];
      const r = TV.translate(v1, {}); const e = r.final.translated.drone ?? {};
      return { t: translatorVersion(TV.TRANSLATOR), s: translatorVersion(TV.TRANSLATOR_SIM), whole: e.motion?.type ?? null, part: Object.entries(e).filter(([k]) => k.startsWith("motion:")).map(([, v]: any) => v.type), dropped: TV.DROPPED?.["motion.type"] ?? null, div: r.divergences?.length ?? 0 }; },
    good: (o) => o.t >= 14 && o.s >= 14 && o.whole === "oscillate" && JSON.stringify(o.part) === '["oscillate"]' && /oscillate/.test(o.dropped ?? "") },
  { id: "OS7", what: "…the docs say oscillate and never bob as a motion type (AGENTS.md, PROTOCOL.md, PHYSICS.md, DESIGN.md; agent never says bob); the version history and the registry changelog record the rename", run() {
      const files = ["AGENTS.md", "spec/PROTOCOL.md", "spec/PHYSICS.md", "DESIGN.md"]; const md = readText("spec/PROTOCOL.md"); const vh = md.slice(md.indexOf("## Version history")) + readText("spec/history/PRE-RELEASE-RENAMES.md");
      const motionBob = /pendulum[^\n]{0,40}\bbob\b|\bbob\b[^\n]{0,40}\bpath\b|type: ?['"]bob['"]/;
      return { stale: [...files.filter((f) => motionBob.test(readText(f))), ...(motionBob.test(agentText()) ? ["the agent"] : [])], says: files.filter((f) => /\boscillate\b/.test(readText(f))), vh: /`oscillate`/.test(vh) && /`bob`/.test(vh), cl: /oscillate/.test(readText("spec/REGISTRY-CHANGELOG.md").split("\n").filter((l: string) => /^- 2026-10-1[78]/.test(l)).join("\n")) }; },
    good: (o) => !o.stale.length && o.says.length === 4 && o.vh && o.cl },
  // ---------------- OLD: the read-side fallbacks S6 deleted (11-05), one row per old key ----------------
  { id: "OLD", what: "every old spelling S6 stopped reading is ignored by its reader (the value's absence, or the reader's refusal), while today's spelling reads: grip fingers, the packet's pre-release key, terrain.water, the renamed codes, the sky's clock/weatherSeconds/dormantRated/forecast dwellSec+transitionSec, world.log, Light day, motion bob (cutJson: vocab-fixtures F12; provenance body.commit: its reader went with simplify D5)", async run() {
      const imp = (f: string) => import(TREE + f);
      const [G, OA, TS, FC, SB, CM, ME] = await Promise.all(["shared/grab.js", "shared/onceanim.js", "shared/terrainshape.js", "shared/forecast.js", "shared/protocol/sandbox.js",
        "shared/components.js", "shared/motioneval.js"].map(imp)) as any[];
      const T = 1_700_000_000_000; const keys = (src: string) => { const r = SB.runScript({ text: src, self: "k", key: "script:k", event: { on: "load" }, now: 0, seed: "0".repeat(64), st: { entities: { k: { born: 0, c: {} } }, diagnostics: [] } }); return r.ok ? r.ops[0].value : r; };
      // [old key, the reader's answer to the old spelling, the absent/default reading that must be, its answer to today's, the value that must be]
      const rows: [string, any, any, any, any][] = [
        ["grip fingers", G.gripOf({ pos: [0, 0, 0], fingers: "pinch" }).grasp, "fist", G.gripOf({ pos: [0, 0, 0], grasp: "pinch" }).grasp, "pinch"],
        ["packet's old key", OA.onceAnimOf({ [EM]: "wave" }), null, OA.onceAnimOf({ anim: "wave" }), "wave"],
        ["terrain.water", TS.worldWater({ terrain: { water: { level: 2 } } }) ?? null, null, TS.worldWater({ water: { level: 2 } })?.level, 2],
        ["renamed codes", ["hands-full", "underfoot", "no-body", "no-such"].filter((c) => RC.isRefusalCode(c)).length + ("canonicalCode" in RC ? 1 : 0), 0, RC.isRefusalCode("not-found"), true],
        ["sky clock", FC.isRealClock({ clock: "real" }), false, FC.isRealClock({ tz: "UTC" }), true],
        ["sky weatherSeconds", FC.effectiveSky({ weather: "rain", weatherSeconds: 12 }, T).seconds ?? null, null, FC.effectiveSky({ weather: "rain", transition: 12 }, T).seconds, 12],
        ["sky dormantRated", FC.ratedHoursAt({ tz: "UTC", hours: 3, rate: 0, ts: T, dormantRated: { hours: 9, rate: 0, ts: T } }, T), 3, FC.ratedHoursAt({ hours: 9, rate: 0, ts: T }, T), 9],
        ["sky forecast dwellSec", FC.normalizePolicy({ seed: 1, states: ["rain"], dwellSec: [900, 900] }).dwellMinMs, 600_000, FC.normalizePolicy({ seed: 1, states: ["rain"], dwell: [900, 900] }).dwellMinMs, 900_000],
        ["sky forecast transitionSec", FC.normalizePolicy({ seed: 1, states: ["rain"], dwell: [900, 900], transitionSec: 40 }).transitionSec, 30, FC.normalizePolicy({ seed: 1, states: ["rain"], dwell: [900, 900], transition: 40 }).transitionSec, 40],
        ["world.log", (keys(`world.set("self", "t/k", Object.keys(world).sort());`) ?? []).includes?.("log") ?? "ran?", false, (keys(`world.set("self", "t/k", Object.keys(console));`) ?? []).includes?.("log"), true],
        ["Light day", CM.lightOf({ light: { day: false } })?.daytime, "dim", CM.lightOf({ light: { daytime: "full" } })?.daytime, "full"],
        ["motion bob", ME.evalWholeMotion({ pos: [0, 0, 0], yaw: 0 }, { type: "bob", amp: 1, period: 2, t0: T }, T + 500).ok, false, ME.evalWholeMotion({ pos: [0, 0, 0], yaw: 0 }, { type: "oscillate", amp: 1, period: 2, t0: T }, T + 500).ok, true],
      ];
      return { bad: rows.filter(([, o, ow, n, nw]) => JSON.stringify(o) !== JSON.stringify(ow) || JSON.stringify(n) !== JSON.stringify(nw)).map(([k, o, ow, n, nw]) => ({ k, o, ow, n, nw })), n: rows.length }; },
    good: (o) => o.n === 12 && o.bad.length === 0 },
  // ---------------- X: the record ----------------
  { id: "X1", what: "the version history records the renames at minor 0, and the spec body speaks the new words (§5 consent: the two gates since R 10-28, §7a rule 4)", run() {
      const md = readText("spec/PROTOCOL.md"); const vh = md.slice(md.indexOf("## Version history")) + readText("spec/history/PRE-RELEASE-RENAMES.md"); const body = md.slice(0, md.indexOf("## Version history"));
      return { vh: ["`hold-limit`", "`contact`", "`trusted-components`", "`rename-components`", "`displace`", "`delegates`", "`grabbable.anim`", "`grasp`", "`anim-pose`", "`wings-folded`", "`bodyMode`", "`{stop: true}`", "`live`"].every((w) => vh.includes(w)),
        body: /`consent \{move: true\|false, touch: true\|false\}`/.test(body) && !/`consent \{switch/.test(body) && !/everyone, ask, or nobody/.test(body) && !/\(strangers \/ friends\)/.test(body) }; },
    good: (o) => o.vh && o.body },
];

const SUITE = suite("names-check", { cap: 900 });
for (const c of cases) {
  if (!want(c.id)) continue;
  let o: any; try { o = await c.run(session()); } catch (e) { o = { threw: String(e?.stack ?? e).slice(0, 600) }; }
  let good = false; try { good = !o?.threw && !!c.good(o); } catch { good = false; }
  SUITE.ok(good, `${c.id} ${c.what}`, o);
}
SUITE.done();

// test/client/one-binding-test.ts — a shared constant, grammar or table has ONE binding: the module that owns it. Every other
// file imports it and carries no literal copy; no file outside the owner binds the thing's input.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/one-binding-test.ts
//
// One table over every such source grep. A row's `forbidden` patterns are scanned in every file of the four roots
// (shared/, server/, client/lib/, mcpl/) except the owner and its `exempt`, or only in `scope` when it names files;
// `requires` pins the import each named importer must carry. Comments are stripped before a scan, except in a `raw` row. The executed halves
// (the values, the corpus loops) stay in their own suites (physconst, role-grammar, rot, quadcolour, namereveal).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { mkCheck } from "../harness/harness.ts";

const { check, tally } = mkCheck();
const ROOT = join(import.meta.dir, "..", "..");
const walk = (d: string, out: string[] = []) => { for (const n of readdirSync(join(ROOT, d))) { if (n === "node_modules" || n === "vendor" || n.startsWith(".")) continue; const p = `${d}/${n}`;
  if (statSync(join(ROOT, p)).isDirectory()) walk(p, out); else if (/\.(js|mjs|ts)$/.test(n) && !/\.min\./.test(n)) out.push(p); } return out; };
const files = ["shared", "server", "client/lib", "mcpl"].flatMap((d) => walk(d));
const raw = new Map<string, string>();
const src = (f: string) => { if (!raw.has(f)) raw.set(f, readFileSync(join(ROOT, f), "utf8")); return raw.get(f)!; };
// line comments (not inside a string's `//`, e.g. a URL) and block comments
const code = (f: string) => src(f).replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, "")).split("\n").map((l) => /^\s*(\/\/|\*)/.test(l) ? "" : l.replace(/(^|[^:'"\\])\/\/.*$/, "$1")).join("\n");

// a forbidden pattern is a regex or a predicate, tested on each line
type Pat = RegExp | ((line: string) => boolean);
const hit = (p: Pat, l: string) => typeof p === "function" ? p(l) : p.test(l);
const RUNG = /\b(none|visitor|builder|moderator|owner)\s*:\s*-?\d+\b/g;
type Row = { name: string; owner: string[]; forbidden: Pat[]; scope?: string[]; exempt?: string[]; requires?: [file: string, re: RegExp][]; raw?: boolean };
const PHYS = "shared/protocol/physconst.js", ROUND = "shared/protocol/round.js";
const ROWS: Row[] = [
  { name: "a reach or hand number is physconst.js's", owner: [PHYS], forbidden: [/\bREACH\s*=\s*[\d.]/, /\bHAND_Y\s*=\s*[\d.]/, /\bMAX_HELD\s*=\s*\d/, /\bKICK\s*=\s*\{/,
    /\bUSE_REACH\s*=\s*[\d.]/, /\bBODY_RANGE[^=\n]*=\s*\{/, /\bHAND_REACH\s*=\s*[\d.]/, /\bSILENCE_MS\s*=\s*\d/],
    requires: [["shared/protocol/authority.js", /from "\.\/physconst\.js"/], ["client/lib/thingphysics.js", /from '\.\.\/\.\.\/shared\/protocol\/physconst\.js'/],
      ["client/lib/ui/useprompt.js", /from '\.\.\/\.\.\/\.\.\/shared\/protocol\/physconst\.js'/], ["client/lib/ui/commands/handlers.js", /from '\.\.\/\.\.\/\.\.\/\.\.\/shared\/protocol\/physconst\.js'/],
      ["server/reachgate.ts", /from "\.\.\/shared\/protocol\/physconst\.js"/], ["shared/grab.js", /from '\.\/protocol\/physconst\.js'/],
      ["server/messages.ts", /DRAG_SILENCE_MS \} from "\.\.\/shared\/protocol\/physconst\.js"/], ["client/lib/ragdoll/bodydrag.js", /DRAG_SILENCE_MS \} from '\.\.\/\.\.\/\.\.\/shared\/protocol\/physconst\.js'/],
      ["mcpl/agent.ts", /DRAG_SILENCE_MS \} from "\.\.\/shared\/protocol\/physconst\.js"/]] },
  { name: "a 3-place rounding or −0 scrub is round.js's", owner: [ROUND], forbidden: [/\bconst r3\s*=/, /\bnoNeg0\s*=\s*\(/, /\bunNegZero\s*=\s*\(/, /\bconst r9\s*=/],
    requires: [["shared/protocol/authority.js", /from "\.\/round\.js"/], ["client/lib/thingphysics.js", /from '\.\.\/\.\.\/shared\/protocol\/round\.js'/],
      ["shared/protocol/launchplan.js", /from "\.\/round\.js"/], ["shared/protocol/simlayer.js", /from "\.\/round\.js"/], ["shared/hierarchy.js", /from '\.\/protocol\/round\.js'/],
      ["tools/import-v1/translate-v1.js", /from "\.\.\/\.\.\/shared\/protocol\/round\.js"/], ["mcpl/agent.ts", /from "\.\.\/shared\/protocol\/round\.js"/],
      ["server/modelcatalogue.ts", /from "\.\.\/shared\/protocol\/round\.js"/]] },
  { name: "the importers of round.js carry no hand-rolled rounding of their own", owner: [ROUND],
    scope: ["shared/protocol/simlayer.js", "shared/hierarchy.js", "tools/import-v1/translate-v1.js"],
    forbidden: [/Math\.round\(n \* 1000\) \/ 1000/, /Math\.round\(n \* 100\) \/ 100/, /(?<!factorWas: \+raw\.)toFixed\(4\)/, /\bunNegZero\s*=\s*\(/] },   // factorWas: a clamp report's figure, not a stored value
  { name: "a throw is planned by planLaunch, the one planner", owner: ["shared/protocol/launchplan.js"], scope: ["client/lib/thingphysics.js"], forbidden: [/planVelocity\(/],
    requires: [["client/lib/thingphysics.js", /planLaunch\(/]] },
  // a rung list of two or more ranks on one line, the id grammar's regex, the reserved-word list (the v1 importer's
  // ladder is the old protocol's own and is outside the roots)
  { name: "the rank ladder and the role-id grammar are roles.js's", owner: ["shared/protocol/roles.js"],
    forbidden: [(l) => new Set([...l.matchAll(RUNG)].map((m) => m[1])).size >= 2, (l) => l.includes("[a-z][a-z0-9-]{0,23}"), /['"]guest['"]\s*,\s*['"]everyone['"]\s*,\s*['"]ghost['"]/], raw: true },
  { name: "rot.js owns its numerics: no host transcendental", owner: [], scope: ["shared/rot.js"], forbidden: [/Math\.(sin|cos|tan|atan2?|asin|acos|pow|exp|log|hypot)\b/] },
  { name: "the quad shader reads the ACES inverse arrays, no literals of its own", owner: [], scope: ["client/lib/xr/quadcolour.js"], forbidden: [/1\.76474097|0\.64303825/],
    requires: [["client/lib/xr/quadcolour.js", /mat3\(\.\.\.ACES_OUT_INV\)/], ["client/lib/xr/quadcolour.js", /mat3\(\.\.\.ACES_IN_INV\)/]] },
  // environment.tonemapMode's other inverses: AgX's matrices, sigmoid and EV range and Neutral's constants are quadgrade.js's, read by the
  // shader and by its JS twin (quadcolour-test round-trips the twin through three's forward)
  { name: "the quad shader reads the AgX and Neutral inverse data, no literals of its own", owner: [], scope: ["client/lib/xr/quadcolour.js"],
    forbidden: [/15\.5|40\.14|0\.856627|1\.12710|1\.6605|0\.6274|12\.47393|4\.026069|\b0\.76\b|0\.15\b|6\.25/],
    requires: [["client/lib/xr/quadcolour.js", /mat3\(\.\.\.INV\.toSrgb\)/], ["client/lib/xr/quadcolour.js", /mat3\(\.\.\.INV\.outset\)/], ["client/lib/xr/quadcolour.js", /mat3\(\.\.\.INV\.inset\)/],
      ["client/lib/xr/quadcolour.js", /mat3\(\.\.\.INV\.toRec\)/], ["client/lib/xr/quadcolour.js", /AGX_POLY/], ["client/lib/xr/quadcolour.js", /AGX_EV\./], ["client/lib/xr/quadcolour.js", /NEUTRAL\./]] },
  // the quads undo the curve the world shows NOW (tonemap.js uTonemap, set beside the exposure), not the one at build time
  { name: "the quad shader picks its inverse by the live curve (uTonemap), not by the renderer when the quad was built", owner: [], scope: ["client/lib/xr/quadcolour.js"],
    forbidden: [/renderer\??\.toneMapping\s*===/], requires: [["client/lib/xr/quadcolour.js", /uTonemap\.equal\(/], ["client/lib/xr/quadcolour.js", /uTonemap\.equal\(CURVE_AT\.reinhard\)/]] },
  { name: "N (names) is bound in the translator's command table alone (shared/input.js BINDINGS, #481)", owner: [], scope: walk("client").filter((f) => f.endsWith(".js")),
    forbidden: [/['"]KeyN['"]|key === ['"][nN]['"]/], raw: true, requires: [["client/lib/avatar/namereveal.js", /commandIs\(e, 'key:names'\)/]] },
  { name: "no controller button reveals names (xr.js never calls setReveal)", owner: [], scope: ["client/lib/xr/xr.js"], forbidden: [/setReveal\(/] },
  { name: "a retired command's line is said before dispatch", owner: [], scope: [], forbidden: [], requires: [["client/lib/ui/chat.js", /row\?\.retired\)\s*\{\s*logChat\('\*',\s*row\.retired\)/]] },
  // a sky's ts, a role's until, an access list's end are the authority's stamps (test/shared/clock-pure-test.ts runs inspect.js's)
  { name: "a server stamp is read on serverNow, never this machine's Date.now()", owner: ["client/lib/serverclock.js"],
    scope: ["client/lib/sky/sky.js", "client/lib/edit/skypanel.js", "client/lib/render/materials.js", "client/lib/ui/rolespanels.js", "client/lib/edit/panels.js", "client/lib/edit/inspect.js", "client/lib/ui/profile.js"],
    // agoWords/touchWords default `now` to Date.now(), so a call without one is the same read (bot #333 20, 26)
    forbidden: [/\bDate\.now\(\)/, /\bnew Date\(\s*\)/, /\b(agoWords|touchWords)\([^,()]*\)/] },
  { name: "an HTML escaper is markup.js's escapeHtml (it escapes ')", owner: ["client/lib/ui/markup.js"], scope: walk("client").filter((f) => /\.(js|mjs)$/.test(f)),
    forbidden: [/\.replace\(\/\[&<>"'?\]\/g/] },
  // exempt: the boot trip keys read the live URL (a rename's replaceState changes ?name); breadcrumbs and warmqueue are leaves
  { name: "the page's query is CONFIG.params (base.js), read once", owner: ["client/lib/base.js"], scope: walk("client").filter((f) => /\.(js|mjs)$/.test(f)),
    exempt: ["client/lib/boot.js", "client/lib/ui/litechoice.js", "client/lib/render/gpulost.js", "client/lib/debug/breadcrumbs.js", "client/lib/render/warmqueue.js"],
    forbidden: [/new URLSearchParams\((globalThis\.)?(win\.)?location\??\.search/] },
  { name: "a client event rides the bus (base.js), never a window CustomEvent", owner: ["client/lib/base.js"], scope: walk("client").filter((f) => /\.(js|mjs)$/.test(f)),
    forbidden: [/new CustomEvent\(/] },
  // exempt: breadcrumbs is a boot trace, sent before the join on purpose
  { name: "the world socket is written by net.js's senders (sendJoined), never raw", owner: ["client/lib/net.js"], scope: walk("client").filter((f) => /\.(js|mjs)$/.test(f)),
    exempt: ["client/lib/debug/breadcrumbs.js"], forbidden: [/\bnet\.ws\??\.send\(/] },
  // the world-name grammar: one owner (shared/worldname.js) across browser, server, MCPL, and tools (videosources.ts is mediamtx stream paths)
  { name: "the world-name grammar is shared/worldname.js's", owner: ["shared/worldname.js"], scope: [...files, ...walk("tools")], exempt: ["server/videosources.ts"],
    forbidden: [(l) => l.includes("[a-z0-9_-]{1,64}"), (l) => l.includes("[A-Za-z0-9_-]{1,64}"), (l) => l.includes("[a-z0-9][a-z0-9_-]{0,63}"),
      (l) => l.includes("[A-Za-z0-9][A-Za-z0-9_-]{0,63}"), (l) => l.includes("[a-z0-9][a-z0-9-]{2,31}")],
    requires: [["server/limits.ts", /from "\.\.\/shared\/worldname\.js"/], ["client/lib/base.js", /from '\.\.\/\.\.\/shared\/worldname\.js'/],
      ["client/lib/ui/commands/handlers.js", /from '\.\.\/\.\.\/\.\.\/\.\.\/shared\/worldname\.js'/],
      ["mcpl/net-server.ts", /WORLD_NAME_RE\.test\(/], ["server/world.ts", /WORLD_NAME_RE\.test\(/], ["server/routes.ts", /WORLD_NAME_RE\.test\(/]] },  // 333-cm a4: leaving VR restored 60 while the camera is built at 55
  { name: "the desktop camera's field of view is core.js's DESKTOP_FOV", owner: ["client/lib/core.js"], scope: walk("client").filter((f) => /\.(js|mjs)$/.test(f)),
    forbidden: [/\bcamera\.fov\s*=\s*\d/], requires: [["client/lib/core.js", /PerspectiveCamera\(DESKTOP_FOV,/], ["client/lib/xr/xr.js", /camera\.fov = DESKTOP_FOV/]] },
  // 333-cm a8: server/upload.ts deprecates ?token= (a URL lands in access logs)
  { name: "the client's own requests carry the key in an Authorization header, never a query (a ?key= page link is the one way in: base.js)", owner: [], scope: walk("client").filter((f) => /\.(js|mjs)$/.test(f)),
    forbidden: [/\.set\(['"]token['"]/, /\{\s*token:\s*CONFIG\.token\s*\}/] },
  // 333-cm b3: three writers spelt it noCameraCollide, which nothing reads
  { name: "the camera-ghost flag is spelt as its reader (colliders.js) reads it: userData.noCamCollide", owner: [], scope: walk("client").filter((f) => /\.(js|mjs)$/.test(f)),
    forbidden: [/\bnoCameraCollide\b/], requires: [["client/lib/colliders.js", /userData\?\.noCamCollide/]] },
  { name: "an editor's file picker opens after the rights warning (mediaprefs.js RIGHTS_WARNING, #634)", owner: [], scope: ["client/lib/realize/pictures.js", "client/lib/realize/sounds.js"],
    forbidden: [(l) => /q\('file'\)\?\.click\(\)/.test(l) && !/RIGHTS_WARNING/.test(l)] },
  // #342: one caller resolver (server/caller.ts), no cached session objects on sockets, no hand-rolled Bearer/ew_sess/?token= parsers or per-door who()/resolveAgain()
  { name: "caller resolution is server/caller.ts's (no cached session objects, hand-rolled Bearer/ew_sess/?token= parsers, or per-door who()/resolveAgain())",
    owner: ["server/caller.ts"], scope: [...walk("server"), ...walk("mcpl")],
    forbidden: [
      /\b(?:c|client|sock)\??\.auth\b/,
      /^\s*auth\??\s*:\s*HnSession\b/,
      /\bdata\??\.session\b/,
      /\bconst\s*\{[^}]*\bsession\b[^}]*\}\s*=\s*data\b/,
      /\.headers\.get\(\s*['"`]authorization['"`]\s*\)/i,
      /\/\^Bearer\\/,
      /ew_sess=\(\[a-f0-9\]/,
      /\.searchParams\.get\(\s*['"`]token['"`]\s*\)/,
      /\b(?:function\s+resolveAgain|const\s+resolveAgain\s*=)\b/,
      /\b(?:function\s+who\s*\(|const\s+who\s*=\s*\(\)\s*=>)/,
    ],
    requires: [
      ["server/auth.ts", /from "\.\/caller\.ts"/],
      ["server/access.ts", /worldCaller\(/],
      ["mcpl/net-server.ts", /from "\.\.\/server\/caller\.ts"/],
      ["server/upload.ts", /worldCaller\(/],
      ["server/routes.ts", /worldCaller\(/],
      ["server/setup.ts", /worldCaller\(/],
      ["server/server.ts", /worldCaller\(/],
      ["server/upgrade.ts", /worldCaller\(/],
    ] },
  { name: "server/caller.ts stays pure (never imports or requires server/config or server/auth)",
    owner: [], scope: ["server/caller.ts"],
    forbidden: [/(?:from\s+|import\(\s*|require\(\s*)["'][^"']*\/(?:config|auth)(?:\.[jt]s)?["']/] },
  // #344: relay body-range checks read server-held rangePairOf(), never raw c.lastPose.p or incoming pose.p
  { name: "relay body-range checks measure from server/rangetrack.ts rangePairOf(), never raw lastPose.p or pose.p",
    owner: ["server/rangetrack.ts"], scope: walk("server"),
    forbidden: [/rangeRefusal\([^)]*(?:lastPose|pose\??\.p)/],
    requires: [
      ["server/reachgate.ts", /rangePairOf\(/],
      ["server/reachgate.ts", /rangeDistBetween\(/],
      ["server/messages.ts", /stepRangeTrack\(/],
      ["server/server.ts", /commitRelayedPoses\(/],
      ["server/server.ts", /saveDepartedRange\(/],
    ] },
  { name: "server/reachgate.ts never reads raw .p off lastPose or incoming pose (uses rangePairOf)",
    owner: [], scope: ["server/reachgate.ts"],
    forbidden: [/(?:lastPose|pose)(?:\?\.|!\.|\.)p\b/] },
];
for (const row of ROWS) {
  const scan = (row.scope ?? files).filter((f) => !row.owner.includes(f) && !(row.exempt ?? []).includes(f));
  const hits: string[] = [];
  for (const f of scan) (row.raw ? src(f) : code(f)).split("\n").forEach((l, i) => { if (row.forbidden.some((p) => hit(p, l))) hits.push(`${f}:${i + 1}: ${l.trim().slice(0, 60)}`); });
  if (row.forbidden.length) check(`${row.name}: no copy in ${scan.length === 1 ? scan[0] : `${scan.length} files`}`, scan.length > 0 && !hits.length, hits.join(" | "));
  for (const [f, re] of row.requires ?? []) check(`${row.name}: ${f} carries ${re}`, re.test(code(f)));
}
// "every site has X": B/Y (button 5) is read in one place, the quick hide
{
  const lines = code("client/lib/xr/xr.js").split("\n").filter((l) => /buttons\[5\]/.test(l));
  check("VR: B/Y (button 5) is read in one place, the quick hide", lines.length === 1 && /xrPanelsHideToggle|menuBtnWas|const by = /.test(lines[0]), lines.join(" | "));
}
// #344: server/rangetrack.ts keeps FLIGHT_MAX_SPEED in sync with shared/flight.js without importing flight into server/
{
  const [{ FLIGHT_MAX_SPEED }, { DEFAULT_CONFIG: FLIGHT_CFG }] = await Promise.all([
    import("../../server/rangetrack.ts"),
    import("../../shared/flight.js"),
  ]);
  check("server/rangetrack.ts FLIGHT_MAX_SPEED matches shared/flight.js DEFAULT_CONFIG.polar.maxSpeed",
    FLIGHT_MAX_SPEED === FLIGHT_CFG.polar.maxSpeed,
    `rangetrack=${FLIGHT_MAX_SPEED} flight=${FLIGHT_CFG.polar.maxSpeed}`);
}
// every refusal the optimizer CLI exits 2 with names its KIND on a [verdict] line, read from the emitter itself
{
  const cli = src("server/optimize.ts"), main = cli.slice(cli.indexOf("if (import.meta.main)"));
  const exits = [...main.matchAll(/process\.exit\(2\)/g)].map((m) => main.slice(Math.max(0, m.index! - 400), m.index!));
  const bare = exits.filter((pre) => !/console\.error\(verdictLine\([^\n]*\);\s*$/.test(pre));
  check(`every exit-2 site in the optimizer CLI (${exits.length}) emits a typed [verdict] line just before it`, exits.length >= 6 && bare.length === 0,
    bare.map((b) => b.split("\n").slice(-2).join(" ").trim().slice(0, 120)).join(" | "));
}
// descriptors / components / worldentity / editschema declare no field limit or unit of their own (the registry's)
{
  const lines = (f: string) => code(f).split("\n");
  const lit = /\b(min|max|unit):\s*(?!(?:undefined|null)\b)[-'"\w.]/;
  const LIMITS: [string, (l: string) => boolean][] = [
    ["shared/descriptors.js", (l) => lit.test(l) && !/const lim = |\.\.\.lim|unit \}|\{ min: r\.min \}|\{ min: r\.gt \}|\{ max: r\.max \}/.test(l)],
    ["shared/components.js", (l) => lit.test(l) && !/p\.min = |p\.max = |p\.unit = |max: COMPONENTS\./.test(l)],
    ["shared/worldentity.js", (l) => /k: '(amplitude|size|segments|flatRadius|density|height|width|depth)'/.test(l) && /\b(min|max|unit):/.test(l)],
    // editschema's own literals are the Transform channels', a socket body's look limits, the draft Material's and the light's sliders (their max grows with the value)
    ["shared/editschema.js", (l) => /\b(min|max):\s*-?\d/.test(l) && !/scale|quat|look|roughness|metalness|emissive|opacity|yaw|pitch|readLine|Math\.max\(\d+, src\./.test(l)],
  ];
  for (const [f, bad] of LIMITS) { const hit = lines(f).filter(bad); check(`${f} declares no field limit or unit of its own (the registry's)`, !hit.length, hit.slice(0, 4).join(" | ")); }
}
// negative controls: a planted copy is seen by the same scan
{
  const planted = "export const r = 1;\nconst REACH = 1.5;";
  check("control: the scan sees a planted copy", planted.split("\n").some((l) => ROWS[0].forbidden.some((p) => hit(p, l))));
  check("control: the ladder predicate sees two rungs on a line, not one", hit(ROWS[4].forbidden[0], "{ visitor: 0, builder: 1 }") && !hit(ROWS[4].forbidden[0], "visitor: 0"));
}
console.log(`\n${tally.passed} passed, ${tally.failed} failed`);
process.exit(tally.failed ? 1 : 0);

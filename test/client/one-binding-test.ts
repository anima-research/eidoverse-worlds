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
const PHYS = "shared/protocol/phys-const.js", ROUND = "shared/protocol/round.js";
const ROWS: Row[] = [
  { name: "a reach or hand number is physconst.js's", owner: [PHYS], forbidden: [/\bREACH\s*=\s*[\d.]/, /\bHAND_Y\s*=\s*[\d.]/, /\bMAX_HELD\s*=\s*\d/, /\bKICK\s*=\s*\{/,
    /\bUSE_REACH\s*=\s*[\d.]/, /\bBODY_RANGE[^=\n]*=\s*\{/, /\bHAND_REACH\s*=\s*[\d.]/, /\bSILENCE_MS\s*=\s*\d/],
    requires: [["shared/protocol/authority.js", /from "\.\/phys-const\.js"/], ["client/lib/hand-actions.js", /from '\.\.\/\.\.\/shared\/protocol\/phys-const\.js'/],
      ["client/lib/ui/use-prompt.js", /from '\.\.\/\.\.\/\.\.\/shared\/protocol\/phys-const\.js'/], ["client/lib/ui/commands/handlers.js", /from '\.\.\/\.\.\/\.\.\/\.\.\/shared\/protocol\/phys-const\.js'/],
      ["server/reach-gate.ts", /from "\.\.\/shared\/protocol\/phys-const\.js"/], ["shared/grab.js", /from '\.\/protocol\/phys-const\.js'/],
      ["server/messages.ts", /DRAG_SILENCE_MS \} from "\.\.\/shared\/protocol\/phys-const\.js"/], ["client/lib/ragdoll/body-drag.js", /DRAG_SILENCE_MS \} from '\.\.\/\.\.\/\.\.\/shared\/protocol\/phys-const\.js'/],
      ["mcpl/agent.ts", /DRAG_SILENCE_MS \} from "\.\.\/shared\/protocol\/phys-const\.js"/]] },
  { name: "a 3-place rounding or −0 scrub is round.js's", owner: [ROUND], forbidden: [/\bconst r3\s*=/, /\bnoNeg0\s*=\s*\(/, /\bunNegZero\s*=\s*\(/, /\bconst r9\s*=/],
    requires: [["shared/protocol/authority.js", /from "\.\/round\.js"/], ["client/lib/hand-actions.js", /from '\.\.\/\.\.\/shared\/protocol\/round\.js'/],
      ["shared/protocol/launch-plan.js", /from "\.\/round\.js"/], ["shared/protocol/sim-layer.js", /from "\.\/round\.js"/], ["shared/hierarchy.js", /from '\.\/protocol\/round\.js'/],
      ["tools/import-v1/translate-v1.js", /from "\.\.\/\.\.\/shared\/protocol\/round\.js"/], ["mcpl/agent.ts", /from "\.\.\/shared\/protocol\/round\.js"/],
      ["server/model-catalogue.ts", /from "\.\.\/shared\/protocol\/round\.js"/]] },
  { name: "the importers of round.js carry no hand-rolled rounding of their own", owner: [ROUND],
    scope: ["shared/protocol/sim-layer.js", "shared/hierarchy.js", "tools/import-v1/translate-v1.js"],
    forbidden: [/Math\.round\(n \* 1000\) \/ 1000/, /Math\.round\(n \* 100\) \/ 100/, /(?<!factorWas: \+raw\.)toFixed\(4\)/, /\bunNegZero\s*=\s*\(/] },   // factorWas: a clamp report's figure, not a stored value
  { name: "a throw is planned by planLaunch, the one planner", owner: ["shared/protocol/launch-plan.js"], scope: ["client/lib/hand-actions.js"], forbidden: [/planVelocity\(/],
    requires: [["client/lib/hand-actions.js", /planLaunch\(/]] },
  // a rung list of two or more ranks on one line, the id grammar's regex, the reserved-word list (the v1 importer's
  // ladder is the old protocol's own and is outside the roots)
  { name: "the rank ladder and the role-id grammar are roles.js's", owner: ["shared/protocol/roles.js"],
    forbidden: [(l) => new Set([...l.matchAll(RUNG)].map((m) => m[1])).size >= 2, (l) => l.includes("[a-z][a-z0-9-]{0,23}"), /['"]guest['"]\s*,\s*['"]everyone['"]\s*,\s*['"]ghost['"]/], raw: true },
  { name: "rot.js owns its numerics: no host transcendental", owner: [], scope: ["shared/rot.js"], forbidden: [/Math\.(sin|cos|tan|atan2?|asin|acos|pow|exp|log|hypot)\b/] },
  // a curve's inverse only works for colours the curve can make (Neutral made #ffc46b white); panels are kept out of the curve instead
  { name: "the VR panels never undo a tone curve in their shader (render/panelmark.js marks them)", owner: [], scope: ["client/lib/xr/quad-colour.js"],
    forbidden: [/toneMapping/, /exposure\s*\(|\.exposure/], requires: [["client/lib/xr/quad-colour.js", /markPanel\(m, lin, t\.a\)/], ["client/lib/render/deband.js", /keepPanels\(get\(t\)\.colorNode, this\.toneMapping, this\.currentColorSpace\)/]] },
  { name: "N (names) is bound in the translator's command table alone (shared/input.js BINDINGS, #481)", owner: [], scope: walk("client").filter((f) => f.endsWith(".js")),
    forbidden: [/['"]KeyN['"]|key === ['"][nN]['"]/], raw: true, requires: [["client/lib/avatar/name-reveal.js", /commandIs\(e, 'key:names'\)/]] },
  { name: "no controller button reveals names (xr.js never calls setReveal)", owner: [], scope: ["client/lib/xr/xr.js"], forbidden: [/setReveal\(/] },
  { name: "a retired command's line is said before dispatch", owner: [], scope: [], forbidden: [], requires: [["client/lib/ui/chat.js", /row\?\.retired\)\s*\{\s*logChat\('\*',\s*row\.retired\)/]] },
  // a sky's ts, a role's until, an access list's end are the authority's stamps (test/shared/clock-pure-test.ts runs inspect.js's)
  { name: "a server stamp is read on serverNow, never this machine's Date.now()", owner: ["client/lib/server-clock.js"],
    scope: ["client/lib/sky/sky.js", "client/lib/edit/sky-panel.js", "client/lib/render/materials.js", "client/lib/ui/roles-panels.js", "client/lib/edit/panels.js", "client/lib/edit/inspect.js", "client/lib/ui/profile.js"],
    // agoWords/touchWords default `now` to Date.now(), so a call without one is the same read (bot #333 20, 26)
    forbidden: [/\bDate\.now\(\)/, /\bnew Date\(\s*\)/, /\b(agoWords|touchWords)\([^,()]*\)/] },
  { name: "an HTML escaper is markup.js's escapeHtml (it escapes ')", owner: ["client/lib/ui/markup.js"], scope: walk("client").filter((f) => /\.(js|mjs)$/.test(f)),
    forbidden: [/\.replace\(\/\[&<>"'?\]\/g/] },
  // exempt: the boot trip keys read the live URL (a rename's replaceState changes ?name); breadcrumbs and warmqueue are leaves
  { name: "the page's query is CONFIG.params (base.js), read once", owner: ["client/lib/base.js"], scope: walk("client").filter((f) => /\.(js|mjs)$/.test(f)),
    exempt: ["client/lib/boot.js", "client/lib/ui/lite-choice.js", "client/lib/render/gpu-lost.js", "client/lib/debug/breadcrumbs.js", "client/lib/render/warm-queue.js"],
    forbidden: [/new URLSearchParams\((globalThis\.)?(win\.)?location\??\.search/] },
  { name: "a client event rides the bus (base.js), never a window CustomEvent", owner: ["client/lib/base.js"], scope: walk("client").filter((f) => /\.(js|mjs)$/.test(f)),
    forbidden: [/new CustomEvent\(/] },
  // exempt: breadcrumbs is a boot trace, sent before the join on purpose
  { name: "the world socket is written by net.js's senders (sendJoined), never raw", owner: ["client/lib/net.js"], scope: walk("client").filter((f) => /\.(js|mjs)$/.test(f)),
    exempt: ["client/lib/debug/breadcrumbs.js"], forbidden: [/\bnet\.ws\??\.send\(/] },
  // the world-name grammar: one owner (shared/world-name.js) across browser, server, MCPL, and tools (video-sources.ts is mediamtx stream paths)
  { name: "the world-name grammar is shared/world-name.js's", owner: ["shared/world-name.js"], scope: [...files, ...walk("tools")], exempt: ["server/video-sources.ts"],
    forbidden: [(l) => l.includes("[a-z0-9_-]{1,64}"), (l) => l.includes("[A-Za-z0-9_-]{1,64}"), (l) => l.includes("[a-z0-9][a-z0-9_-]{0,63}"),
      (l) => l.includes("[A-Za-z0-9][A-Za-z0-9_-]{0,63}"), (l) => l.includes("[a-z0-9][a-z0-9-]{2,31}")],
    requires: [["server/limits.ts", /from "\.\.\/shared\/world-name\.js"/], ["client/lib/base.js", /from '\.\.\/\.\.\/shared\/world-name\.js'/],
      ["client/lib/ui/commands/handlers.js", /from '\.\.\/\.\.\/\.\.\/\.\.\/shared\/world-name\.js'/],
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
      /^\s*auth\??\s*:\s*IdentitySession\b/,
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
  { name: "relay body-range checks measure from server/range-track.ts rangePairOf(), never raw lastPose.p or pose.p",
    owner: ["server/range-track.ts"], scope: walk("server"),
    forbidden: [/rangeRefusal\([^)]*(?:lastPose|pose\??\.p)/],
    requires: [
      ["server/reach-gate.ts", /rangePairOf\(/],
      ["server/reach-gate.ts", /rangeDistBetween\(/],
      ["server/messages.ts", /stepRangeTrack\(/],
      ["server/server.ts", /commitRelayedPoses\(/],
      ["server/server.ts", /saveDepartedRange\(/],
    ] },
  { name: "server/reach-gate.ts never reads raw .p off lastPose or incoming pose (uses rangePairOf)",
    owner: [], scope: ["server/reach-gate.ts"],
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
// #344: server/range-track.ts keeps FLIGHT_MAX_SPEED in sync with shared/flight.js without importing flight into server/
{
  const [{ FLIGHT_MAX_SPEED }, { DEFAULT_CONFIG: FLIGHT_CFG }] = await Promise.all([
    import("../../server/range-track.ts"),
    import("../../shared/flight.js"),
  ]);
  check("server/range-track.ts FLIGHT_MAX_SPEED matches shared/flight.js DEFAULT_CONFIG.polar.maxSpeed",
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
    ["shared/world-entity.js", (l) => /k: '(amplitude|size|segments|flatRadius|density|height|width|depth)'/.test(l) && /\b(min|max|unit):/.test(l)],
    // editschema's own literals are the Transform channels', a socket body's look limits, the draft Material's and the light's sliders (their max grows with the value)
    ["shared/edit-schema.js", (l) => /\b(min|max):\s*-?\d/.test(l) && !/scale|quat|look|roughness|metalness|emissive|opacity|MAT_BARE|yaw|pitch|readLine|Math\.max\(\d+, src\./.test(l)],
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

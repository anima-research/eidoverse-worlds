// test/protocol/vocab-check.ts — one vocabulary for a thing's record, everywhere (R 2026-10-14: "we should be completely on
// a new and streamlined protocol system"). The view (shared/protocol/view.js) says a thing in the protocol's own names:
// its components flat (model, transform, sockets, label, light, …) plus the derived pos/q/yaw/scale/scale3/parent. Until
// 10-14 it spoke the old protocol's: the model as `lib`, every other component inside a `comp` bag — and 180-odd readers
// learned that spelling. This fails the build on a read of the old spelling in any runtime file (client/, mcpl/, server/,
// shared/) or deployed bot:
//   - `.lib` read on a record (a model's library path is `.model`);
//   - the `comp` bag: `.comp.x`, `.comp?.x`, `.comp[`, `.comp ?? {}`, `comp:` written on a record (a component sits flat).
// `op.comp` — the log op's field (PROTOCOL §3: set {id, comp, value}) — is the protocol, not the record, and is allowed by
// name: the variables that carry ops are listed in OPS. Other true exceptions go in EXEMPT, each with why.
// Further down, each with its own note: operator tools count entities, occupy (not rider), oscillate (not bob),
// human/participant wording, and the log's retired spellings.
// usage: bun test/protocol/vocab-check.ts        (prints each offence as file:line; exit 1 if any)
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");
const RUNTIME = ["client", "mcpl", "server", "shared"];
const DEPLOYED = ["services/chatbridge", "services/voicebot", "services/captionbot"];
const SKIP_DIR = new Set(["node_modules", "vendor", "dist", ".git"]);
const EXT = /\.(m?js|cjs|ts|mts|cts)$/;
// names that carry a log OP (whose `comp` is the op's component name): these reads are the protocol's, not the record's
const OPS = "(?:op|o|b|x|hit|inst|ureq|a)";
const RULES: [RegExp, string][] = [
  [/(?<![\w$])(?!userData)[\w$\]\)]+\??\.lib\b(?!\s*[:(])/, "reads `.lib` on a record: a model's path is `.model`"],
  [new RegExp(`(?<!\\b${OPS})\\??\\.comp(\\?\\.|\\.|\\[|\\s*\\?\\?\\s*\\{)`), "reads the `comp` bag: a component sits flat on the record"],
  [new RegExp(`(?<!\\b${OPS})\\??\\.comp\\b(?![\\w$(:])`), "reads the `comp` bag bare (a record has no bag: recordComponents(rec))"],
  [/\bcomp:\s*(\{|[\w$]+\.comp\b)/, "writes a `comp` bag on a record"],
  [/\blib:\s*(libOf\(|[\w$.]+\.model\b)/, "writes a record's model under `lib` (a reader will say `.model`)"],
];
// true exceptions, each with why (file or path prefix → a pattern found in the line)
const EXEMPT: [string, RegExp, string][] = [
  ["client/lib/", /userData\??\.lib\b/, "three.js userData.lib: the renderer's own tag on a loaded object, not a record"],
  ["client/lib/edit/build.js", /ghost\.lib|params\.lib/, "the placement ghost's own field, and a catalogue entry's"],
  ["shared/components.js", /params:\s*\{\s*lib|p\.lib\b|type === 'Model'/, "the component LIST's Model params (its own schema, RFC #208): leaves with the schema-layer merge"],
  ["shared/editschema.js", /params\.lib|c\.type === 'Model'/, "the component LIST's Model params: leaves with the schema-layer merge"],
  ["mcpl/tools.ts", /a\.lib\b|lib=\$\{/, "the find tool's own `lib` argument and the /library URL's query name"],
  ["server/routes.ts", /resolveLibFile|\/library/, "the library route's own file lookup"],
  ["shared/protocol/authority", /out\.comp = op\.comp|\bh\.comp\b|toggleOf\(h\)\.comp/, "an op being shaped (out) and a reaction handler (h) name the OP's component"],
  ["shared/protocol/authority", /activate\(w, id, name, \{ on: `changed:/, "a reaction's activation record names the OP's component (PROTOCOL §3), not a record's bag"],
  ["shared/sim.js", /sim\.boxes\[/, "the first eidosim's box table, keyed by library path (retires with it)"],
  ["shared/zone.js", /ev\.comp === "light"/, "a world-change event names the OP's component (the realizer's event, PROTOCOL §3), not a record's bag"],
  ["client/lib/water.js", /\bA\.comp\[/, "the water analysis's connected-component labels (shared/waterkind.js analyzeWater), an array, not a record's bag"],
];
const offences: string[] = [];
const exempt = (rel: string, line: string) => EXEMPT.some(([f, re]) => (rel === f || rel.startsWith(f)) && re.test(line));
const scan = (p: string) => {
  const rel = path.relative(ROOT, p).split(path.sep).join("/");
  if (rel === "test/protocol/vocab-check.ts") return;
  fs.readFileSync(p, "utf8").split("\n").forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;   // a comment may name the old spelling to say it is gone
    if (exempt(rel, line)) return;
    for (const [re, what] of RULES) if (re.test(line)) offences.push(`${rel}:${i + 1}  ${what}: ${line.trim().slice(0, 100)}`);
  });
};
const walk = (dir: string) => {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) { walk(p); continue; }
    if (EXT.test(name)) scan(p);
  }
};
for (const d of [...RUNTIME, ...DEPLOYED]) walk(path.join(ROOT, d));
// What the operator's world tools print counts ENTITIES (R 10-17: "the protocol's word is entities"): `info` once said
// `things: N`, the translator "guarded thing(s)". A string these files print may not count things; a comment may.
const OPERATOR = ["tools/world.ts", "tools/import-v1/world.ts", "server/oldworlds.ts"];
for (const rel of OPERATOR) {
  const p = path.join(ROOT, rel); if (!fs.existsSync(p)) { offences.push(`${rel}: missing (OPERATOR lists it)`); continue; }
  fs.readFileSync(p, "utf8").split("\n").forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    const code = line.replace(/\s\/\/\s.*$/, "");   // a trailing comment
    const strings = code.match(/"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*'/g) ?? [];
    if (/\bthings\s*:/.test(code) || strings.some((t) => /\bthings?\b/i.test(t)))
      offences.push(`${rel}:${i + 1}  an operator tool counts "things" (the protocol's word is entities): ${line.trim().slice(0, 100)}`);
  });
}
// The occupy family is the one word for a body (or thing) in a seat (R 10-17 19:46: "I thought it was seated or occupiers or
// whatever it is now, not riders"): occupy / occupant / vacate. "rider" may not appear in runtime code (comments included),
// the protocol spec or AGENTS.md. A wire or log name that once said rider keeps being READ under the old spelling: those
// reads are listed in RIDER_OK, each with why. (Second Life / VRChat may be quoted as "sitter": it isn't this word.)
const RIDER = /\b[Rr]iders?\b|\bRIDERS?\b|[Rr]ider(?=[A-Z_0-9])|(?<=[a-z0-9_$])Riders?(?![a-z])|_riders?\b/;
const RIDER_DOCS = ["spec/PROTOCOL.md", "AGENTS.md"];
const RIDER_OK: [string, RegExp, string][] = [
  ["spec/PROTOCOL.md", /`resettle \{hosts, occupants, asked\}` \(`riders` in entries before 10-17\)/, "the log entry's old field name, said so a reader of an old log knows it"],
];
const riderScan = (rel: string, text: string) => text.split("\n").forEach((line, i) => {
  if (!RIDER.test(line) || RIDER_OK.some(([f, re]) => rel === f && re.test(line))) return;
  offences.push(`${rel}:${i + 1}  says "rider" (the word is occupant: occupy / occupant / vacate): ${line.trim().slice(0, 100)}`);
});
const riderWalk = (dir: string) => {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) { riderWalk(p); continue; }
    if (EXT.test(name) || /\.html$/.test(name)) riderScan(path.relative(ROOT, p).split(path.sep).join("/"), fs.readFileSync(p, "utf8"));
  }
};
for (const d of [...RUNTIME, ...DEPLOYED]) riderWalk(path.join(ROOT, d));
for (const rel of RIDER_DOCS) { const p = path.join(ROOT, rel); if (fs.existsSync(p)) riderScan(rel, fs.readFileSync(p, "utf8")); else offences.push(`${rel}: missing (RIDER_DOCS lists it)`); }
// A motion's back-and-forth along an axis is `oscillate` (R 10-17 21:40; it was `bob` before release). The old word as a
// motion type ("bob", 'bob', a `bob:` key, the card "Bob") may appear nowhere in runtime code: the door refuses it and
// readers read the type as written; only the v1 translation maps it (tools/import-v1/shapes.js motionType). Runtime code (comments too:
// "a bob's offset" names the type) and the docs; English uses ("head bob", "bobs up" in the water) are not a quoted word.
// OSC_OK lists each allowed line, with why.
const OSC_CODE = /['"`]bob['"`]|['"`]Bob['"`]|(?<![\w$.])[Bb]ob\s*:|\ba bob's\b|\bbob\/|\/bob\b/;
const OSC_DOCS = ["spec/PROTOCOL.md", "spec/PHYSICS.md", "AGENTS.md", "DESIGN.md"];
const OSC_DOC = /`bob`|\|bob\\?\||\bbob\s*\||\borbit, bob\b|\bbob, path\b|type: ?['"]bob['"]/;
const OSC_OK: [string, RegExp, string][] = [
  ["shared/editschema.js", /Oscillate: \['float', 'hover', 'bob',/, "a word people search Add Component with (finds Oscillate), not a motion type"],
  ["spec/PROTOCOL.md", /motion's `type` `bob` → `oscillate`/, "§4: the load's rename, naming the old value so a reader of an old log knows it"],
  ["spec/PROTOCOL.md", /is `oscillate` \(R 10-17 21:40; was `bob`:/, "the version history records the rename"],
];
const oscScan = (rel: string, text: string, re: RegExp) => text.split("\n").forEach((line, i) => {
  if (!re.test(line) || OSC_OK.some(([f, ok]) => rel === f && ok.test(line.trim()))) return;
  offences.push(`${rel}:${i + 1}  says bob as a motion type (the word is oscillate; only the v1 translation maps the old one): ${line.trim().slice(0, 100)}`);
});
const oscWalk = (dir: string) => {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) { oscWalk(p); continue; }
    if (EXT.test(name) || /\.html$/.test(name)) oscScan(path.relative(ROOT, p).split(path.sep).join("/"), fs.readFileSync(p, "utf8"), OSC_CODE);
  }
};
for (const d of [...RUNTIME, ...DEPLOYED]) oscWalk(path.join(ROOT, d));
for (const rel of OSC_DOCS) { const p = path.join(ROOT, rel); if (fs.existsSync(p)) oscScan(rel, fs.readFileSync(p, "utf8"), OSC_DOC); else offences.push(`${rel}: missing (OSC_DOCS lists it)`); }
// AGENTS.md house rule 6: "person" set against "agent" meant human (say human); "humans and AIs" splits kinds (say participants)
const PERSON = /(?<!["'`])\b(?:person|people)\s+(?:\(\s*)?(?:or|and|nor|vs\.?)\s+agents?\b|\bagents?\s+(?:or|and|nor|vs\.?)\s+(?:person|people)\b(?!["'`])/i;
const PERSON_DOCS = ["AGENTS.md", "DESIGN.md", "README.md", ...(fs.readdirSync(path.join(ROOT, "docs"), { recursive: true }) as string[]).map((f) => `docs/${f.split(path.sep).join("/")}`).filter((f) => f.endsWith(".md") && f !== "docs/history/INCIDENTS.md").sort(), "spec/PROTOCOL.md"];
// each allowed line, with why
const PERSON_OK: [string, RegExp, string][] = [["docs/design/ROADMAP.md", /makes no split between humans and AIs/, "names the split in order to deny it"]];
const SPLIT = /(?<!["'`])\b(?:people|humans)\s+and\s+AIs\b|\bAIs\s+and\s+(?:people|humans)\b(?!["'`])/i;
// Markdown wraps a sentence across lines, so a .md file is also read two lines at a time (reported at the second line)
// a quotation of the retired wording (in "…", “…” or `…`) is a mention, not a use: the quoted spans are blanked first
const unquoted = (t: string) => t.replace(/"[^"\n]*"|“[^”\n]*”|`[^`\n]*`/g, '""');
// the one line-pair scanner for the wording rows: [line number, text] for each unquoted hit of `re` on a line not in `ok`
const wordingHits = (rel: string, text: string, re: RegExp, ok: [string, RegExp, string][]): [number, string][] => {
  const lines = text.split("\n"), hits: [number, string][] = [];
  lines.forEach((line, i) => {
    if (ok.some(([f, r]) => rel === f && r.test(line))) return;
    const next = rel.endsWith(".md") && i + 1 < lines.length ? lines[i + 1] : null;
    if (re.test(unquoted(line))) hits.push([i + 1, line.trim()]);
    else if (next !== null && !re.test(unquoted(next)) && re.test(unquoted(`${line.trim()} ${next.trim()}`))) hits.push([i + 2, `${line.trim()} ${next.trim()}`]);
  });
  return hits; };
const personScan = (rel: string, text: string, out: string[] = offences) => {
  for (const [n, t] of wordingHits(rel, text, PERSON, PERSON_OK)) out.push(`${rel}:${n}: "person" set against "agent" means human: write human (AGENTS.md rule 6) — ${t.slice(0, 100)}`);
  for (const [n, t] of wordingHits(rel, text, SPLIT, PERSON_OK)) out.push(`${rel}:${n}: "humans and AIs" splits kinds: say participants, or "humans, AIs, and whatever else comes" (AGENTS.md rule 6) — ${t.slice(0, 100)}`); };
{ const got: string[] = []; personScan("x.md", "for people and\nAIs alike\nand a person or\nagent", got); if (got.length !== 2) offences.push(`personScan self-test: a sentence wrapped across two Markdown lines is ${got.length} offences, want 2`); }
{ const got: string[] = []; personScan("x.md", 'The old README said "for people and AIs". It said `a person or agent` too.', got); if (got.length) offences.push(`personScan self-test: a quotation of the retired wording, mid-quote, is an offence: ${got.join(" | ")}`); }
const personWalk = (dir: string) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (SKIP_DIR.has(e.name)) continue; const p = path.join(dir, e.name);
    if (e.isDirectory()) personWalk(p); else if (EXT.test(e.name)) personScan(path.relative(ROOT, p).split(path.sep).join("/"), fs.readFileSync(p, "utf8")); } };
for (const d of [...RUNTIME, ...DEPLOYED]) personWalk(path.join(ROOT, d));
for (const rel of [...PERSON_DOCS, "CONTRIBUTING.md", "mcpl/README.md"]) { const p = path.join(ROOT, rel); if (fs.existsSync(p)) personScan(rel, fs.readFileSync(p, "utf8")); }
{ const bad = ["a person or agent", "people and agents", "agent or person", "person (or agent)"], good = ["People Here", "a person may", "refuses \"person or agent\" and its kin", "a human or agent"];
  const wrong = [...bad.filter((t) => !PERSON.test(t)), ...good.filter((t) => PERSON.test(t))]; if (wrong.length) offences.push(`PERSON self-test misreads: ${wrong.join(" | ")}`); }
{ const bad = ["for people and AIs", "humans and AIs alike", "AIs and humans"], good = ["humans, AIs, and whatever else comes", "refuses \"humans and AIs\" as a split", "people and their AIs"];
  const wrong = [...bad.filter((t) => !SPLIT.test(t)), ...good.filter((t) => SPLIT.test(t))]; if (wrong.length) offences.push(`SPLIT self-test misreads: ${wrong.join(" | ")}`); }

// The log's vocabulary is minor 1's (docs/decisions/LOG-VOCABULARY.md D3, 2026-11-04): kinds request/physics/redaction/governance,
// `op` on a change, `cascade`, `commitment`, `rewindWindow`, the view marker `redacted`, the snapshot blob key `snapshotJson`. A retired
// spelling (act, sim, purge, sequencer as a kind; followUps; rewind_window; commit-unpurged; purged: true; verb on genesis/say; cutJson
// written) may not come back into runtime code; the reads that still meet an old spelling on purpose are listed in LOG_OK, each with why.
const LOG_RETIRED: [RegExp, string][] = [
  [/\bkind\s*[!=]==?\s*['"](act|sim|purge|sequencer)['"]|\bkind:\s*['"](act|sim|purge|sequencer)['"]|"kind":\s*"(act|sim|purge|sequencer)"/, "a retired log kind (request, physics, redaction, governance)"],
  [/\bfollowUps\b|batch-followups/, "`followUps` is `cascade`"],
  [/\brewind_window\b/, "`rewind_window` is `rewindWindow`"],
  [/commit-unpurged|\bpurged:\s*true\b|\{\s*"?purged"?\s*:/, "the redaction marker is `redacted` (commitment-unredacted)"],
  [/\bverb:\s*['"](genesis|purge|sequencer)['"]|"verb":\s*"(genesis|purge|sequencer)"/, "genesis, redaction and governance carry no verb (a say entry neither; a chat line's verb is the client's own shape)"],
  [/\bcutJson:/, "a checkpoint blob is written as snapshotJson (a blob keyed cutJson is skipped: no reader takes it)"],
];
const LOG_OK: [string, RegExp, string][] = [
  ["mcpl/agent.ts", /kind(: | === )"act"/, "the agent's in-memory inbox event, never a log entry (D6)"],
  ["mcpl/agent-flight.ts", /kind: "act"/, "the agent's in-memory inbox event (a withdrawn flight said), never a log entry (D6)"],
  ["mcpl/agent-senses.ts", /kind(: | === )"act"/, "the agent's in-memory inbox event (noticed acts, catch_up's lines), never a log entry (D6)"],
  ["mcpl/denoise.ts", /kind: "act"/, "the agent's inbox event (D6)"],
  ["mcpl/declaration.ts", /kind === "act"/, "the agent's inbox event's speech facet (D6)"],
  ["mcpl/net-server.ts", /kind === "act"/, "the agent's inbox event relayed to its MCP client (D6)"],
  ["shared/protocol/names.js", /./, "the old world's spellings, read by the translator's renames only"],
];
const logScan = (rel: string, text: string) => text.split("\n").forEach((line, i) => {
  if (/-test\.(ts|mjs)$/.test(rel) && /kind === "act"/.test(line)) return;   // the agent's own tests read its inbox (D6)
  if (/^\s*(\/\/|\*|\/\*)/.test(line) || LOG_OK.some(([f, re]) => (rel === f || rel.startsWith(f)) && re.test(line))) return;
  for (const [re, what] of LOG_RETIRED) if (re.test(line.replace(/\s\/\/\s.*$/, ""))) offences.push(`${rel}:${i + 1}  retired log spelling (${what}): ${line.trim().slice(0, 100)}`);
});
const logWalk = (dir: string) => {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) { logWalk(p); continue; }
    if (EXT.test(name)) logScan(path.relative(ROOT, p).split(path.sep).join("/"), fs.readFileSync(p, "utf8"));
  }
};
for (const d of [...RUNTIME, ...DEPLOYED, "tools/import-v1"]) logWalk(path.join(ROOT, d));

// A doc uses the names of docs/TERMS.md (CONTRIBUTING.md). These older names are never right today; the dated records keep theirs.
const RETIRED_NAMES = /\bshow\s+box\b|\bshow\s+VPS\b|\bthe\s+VPS\b|\bpublic\s+show\b|\bproduction\s+eidoverse\b|\bheadless\s+agents?\b|\bmcpl\s+agents?\b|\bdoor\s+tokens?\b|\bone\s+walker\b|\bwalker's\s+law\b|\bshow\s+bots?\b/i;
const NAMES_SKIP = /^(docs\/TERMS\.md|docs\/history\/|docs\/decisions\/|spec\/history\/)/;
const NAMES_OK: [string, RegExp, string][] = [
  ["docs/operator/NATIVE-LOGIN.md", /retained on the VPS at/, "the 2026-09-10 deployment record, kept in the words of its day"],
];
const namesScan = (rel: string, text: string, out: string[] = offences) => {
  for (const [n, t] of wordingHits(rel, text, RETIRED_NAMES, NAMES_OK)) out.push(`${rel}:${n}  an older name (docs/TERMS.md "Older names" gives today's): ${t.slice(0, 100)}`); };
{ const got: string[] = []; namesScan("x.md", "deployed to the show\nbox today\n- Restart the show\n  box before the event\nthe MCPL agents connect", got);
  if (got.length !== 3) offences.push(`namesScan self-test: a wrapped name, an indented wrapped one and a capitalised plural are ${got.length} offences, want 3`); }
{ const got: string[] = []; namesScan("x.md", 'The old docs said `the VPS`, "door token" and “show box”.', got);
  if (got.length) offences.push(`namesScan self-test: a quoted older name is a mention, not an offence: ${got.join(" | ")}`); }
const namesWalk = (dir: string) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (SKIP_DIR.has(e.name) || e.name === ".siblings") continue;
    const p = path.join(dir, e.name), rel = path.relative(ROOT, p).split(path.sep).join("/");
    if (e.isDirectory()) namesWalk(p); else if (e.name.endsWith(".md") && !NAMES_SKIP.test(rel)) namesScan(rel, fs.readFileSync(p, "utf8")); } };
namesWalk(ROOT);
for (const o of offences) console.log("  " + o);
console.log(`[vocab-check] ${offences.length ? `${offences.length} old-spelling read(s)` : "one vocabulary: every runtime reader speaks the record in the protocol's names"}`);
process.exit(offences.length ? 1 : 0);

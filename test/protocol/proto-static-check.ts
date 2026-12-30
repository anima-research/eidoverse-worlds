// test/protocol/proto-static-check.ts — static protocol invariants (authority-layers DAG, verbclasses single source,
// and nonumber protocol-version naming rule).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/protocol/proto-static-check.ts
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ENGINE } from "../gate/common.ts";
import { suite } from "../gate/suite.ts";

const SU = suite("proto-static", { quiet: true, cap: Infinity });
const { ok, done } = SU;

// ---- 1. authority-layers (DAG invariant under shared/protocol/authority/) ----
{
  const DIR = ENGINE + "shared/protocol/authority/";
  const ORDER = ["ctx", "refuse", "catalogue", "storage", "math", "spatial", "sockets", "rights", "footing", "body-consent", "moderation", "use", "blueprints", "reads", "undo", "scripts", "script-run", "occupants", "physics", "manipulate", "drive", "body-verbs", "capacity", "checks", "gate", "follow-ups", "writes", "verbs"];
  const rank = new Map(ORDER.map((n, i) => [n, i]));
  const importsOf = (src: string) => [...src.matchAll(/^\s*(?:import|export)\s[^;]*?\sfrom\s*["']([^"']+)["']/gm)].map((m) => m[1]);

  const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3)).sort();
  ok(files.every((f) => rank.has(f)), `every leaf is in the order: ${files.filter((f) => !rank.has(f)).join(", ") || "yes"}`);
  ok(ORDER.every((n) => files.includes(n)), `every named leaf exists: ${ORDER.filter((n) => !files.includes(n)).join(", ") || "yes"}`);
  ok(importsOf(fs.readFileSync(DIR + "ctx.js", "utf8")).length === 0, "ctx.js imports nothing");

  for (const leaf of files) {
    for (const spec of importsOf(fs.readFileSync(DIR + leaf + ".js", "utf8"))) {
      ok(!/(^|\/)authority\.js$/.test(spec), `${leaf}.js does not import the gate (${spec})`);
      const m = spec.match(/^\.\/([\w-]+)\.js$/);
      if (!m) continue;
      const to = m[1];
      ok(rank.has(to), `${leaf}.js imports a known leaf (${spec})`);
      if (rank.has(to) && rank.has(leaf)) ok(rank.get(to)! < rank.get(leaf)!, `${leaf}.js imports only leaves below it: ${to} is ${rank.get(to)! >= rank.get(leaf)! ? "not below" : "below"}`);
    }
  }
  const gate = fs.readFileSync(ENGINE + "shared/protocol/authority.js", "utf8");
  for (const leaf of ORDER.filter((n) => n !== "ctx")) ok(importsOf(gate).includes(`./authority/${leaf}.js`), `authority.js imports ./authority/${leaf}.js`);
}

// ---- 2. verbclasses (shared/protocol/verb-classes.js single source) ----
{
  const show = (s: Iterable<string>) => "{" + [...s].sort().join(", ") + "}";
  const diff = (a: Set<string>, b: Set<string>) => new Set([...a].filter((v) => !b.has(v)));
  const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((v) => b.has(v));
  const sub = (a: Set<string>, b: Set<string>) => [...a].every((v) => b.has(v));

  const READ_ONLY_PIN = new Set(["help", "look", "inspect", "measure", "find", "lint", "history", "schema", "scripts", "modlog", "bans", "effect"]);
  const WIRE_READS_PIN = new Set(["look", "inspect", "measure", "find", "lint", "history", "schema", "help", "wait", "whois", "modlog", "bans", "scripts", "effect"]);
  const PERSON_ACTS_PIN = new Set(["warn", "mute", "unmute", "kick", "ban", "unban"]);

  let V: any = null;
  try { V = await import(ENGINE + "shared/protocol/verb-classes.js"); } catch (x: any) { ok(false, `shared/protocol/verb-classes.js imports: ${x.message}`); }
  if (V) {
    for (const [k, pin] of [["READ_ONLY", READ_ONLY_PIN], ["WIRE_READS", WIRE_READS_PIN], ["PERSON_ACTS", PERSON_ACTS_PIN]] as const)
      ok(V[k] instanceof Set && same(V[k], pin), `${k} is the pinned class: ${V[k] instanceof Set ? show(V[k]) : typeof V[k]} vs ${show(pin)}`);
    if (V.WIRE_READS instanceof Set && V.READ_ONLY instanceof Set) {
      ok(sub(V.WIRE_READS, new Set([...V.READ_ONLY, "wait", "whois"])), `WIRE_READS ⊆ READ_ONLY ∪ {wait, whois}: extra ${show(diff(V.WIRE_READS, new Set([...V.READ_ONLY, "wait", "whois"])))}`);
      ok(diff(V.READ_ONLY, V.WIRE_READS).size === 0 && !("SPECTATOR_GATED" in V), `a spectator reads every read: READ_ONLY − WIRE_READS is empty and no gated class remains (today: ${show(diff(V.READ_ONLY, V.WIRE_READS))})`);
      ok(!("LOOK_ONLY" in V), "LOOK_ONLY is gone (it only served the none role)");
    }
  }
  const auth = fs.readFileSync(ENGINE + "shared/protocol/authority.js", "utf8");
  const wire = fs.readFileSync(ENGINE + "server/request-wire.ts", "utf8");
  const literal = (src: string, name: string) => { const m = src.match(new RegExp(`const ${name}\\s*=\\s*new Set\\(\\[([^\\]]*)\\]`)); return m ? new Set(m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean)) : null; };
  const aRO = literal(auth, "READ_ONLY"), wR = literal(wire, "READS"), wP = literal(wire, "PERSON_ACTS");
  ok(!aRO && /from "\.\/verb-classes\.js"/.test(auth), `authority.js imports READ_ONLY from verbclasses.js (literal READ_ONLY: ${aRO ? show(aRO) : "none"})`);
  ok(!wR && !wP && /from "\.\.\/shared\/protocol\/verb-classes\.js"/.test(wire), `requestwire.ts imports its READS/PERSON_ACTS from verbclasses.js (literal READS: ${wR ? show(wR) : "none"})`);
}

// ---- 3. nonumber (protocol number appears only as data, never as a name) ----
{
  const ROOT = path.resolve(import.meta.dir, "../..");
  const N = "4";
  const UNRELATED = [
    ["server/key-files.ts", /^export const OLD_NAMES: Record/, "the one-time rename of a worlds dir's key files saved before the names pass names their old names (once, here)"],
    ["test/protocol/scale-check.ts", /^const \w+ = await imp1\(/, "--tree <an older checkout>: the first path that loads, today's or the base commit's own (before the names pass)"],
    ["test/protocol/authority-check.ts", new RegExp(`"V${N} a component set|^if \\(runs\\("V1", "V2", "V3", "V${N}", "V5", "V6", "V7", "V8", "V9", "V10"\\)\\) \\{ const \\{ viewState \\} = await import\\("\\.\\./\\.\\./shared/protocol/view\\.js"\\); const \\{ diffView \\} = await import\\("\\.\\./\\.\\./shared/view-diff\\.js"\\);\\s*$`), "a check id in the V series (V1, V2, …), and the runs(…) guard naming them"],
    ["test/protocol/roles-check.ts", new RegExp(`\\["V${N}"\\]|id: "V${N}"`), "a check id in the V series (V1, V2, …)"],
    [".github/workflows/protocol-gate.yml", new RegExp(`^\\s*(- )?uses: [\\w-]+/[\\w-]+@v\\d+\\s*$`), "a GitHub action's own release tag (actions/checkout@v + its major), not the protocol"],
    [".github/workflows/browser-probe.yml", new RegExp(`^\\s*(- )?uses: [\\w-]+/[\\w-]+@v\\d+\\s*$`), "a GitHub action's own release tag (actions/checkout@v + its major), not the protocol"],
    [".github/workflows/protocol-gate.yml", new RegExp(`^\\s*branches: \\[main, protocol-v${N}\\]`), "the PR's branch name on the fork (a git ref chosen before the names pass)"],
  ];
  const EXEMPT = [
    ["tools/import-v1/", "the old-world importer names the protocols it translates between"],
    ["test/protocol/import-v1/", "the importer's own tests, in the same words"],
    ["spec/history/", "upstream's earlier protocol texts, verbatim"],
  ];
  const NAME = new RegExp(`(?<![A-Za-z0-9])[vV]${N}(?![0-9]|\\.[0-9])|(?<=[a-z])V${N}(?![0-9])`);
  const CAMEL = new RegExp(`(?<=[a-z])V${N}(?![0-9])(?=[A-Z][a-z]|[^A-Za-z0-9]|$)`);
  const OPAQUE = /[A-Za-z0-9+/=]{20,}/g, LONG = /[A-Za-z0-9+/=]{40,}/g;
  for (const [line, hit] of [[`const mode = useV${N}ProtocolMode();`, true], [`"sig": "${"aV" + N + "AbQ9".repeat(12)}"`, false]] as const) {
    ok(CAMEL.test(line.replace(LONG, " ")) === hit, `NN0 nonumber self-check on ${line.slice(0, 32)}`);
  }
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: ROOT, encoding: "utf8" })
    .split("\0").filter(Boolean).filter((f) => fs.existsSync(path.join(ROOT, f)));
  const offences: string[] = [];
  const exempt = (rel: string) => EXEMPT.some(([p]) => rel.startsWith(p));
  for (const rel of files) {
    if (exempt(rel)) continue;
    if (NAME.test(rel)) offences.push(`${rel}  the file's path carries the number`);
    const p = path.join(ROOT, rel);
    if (fs.statSync(p).isDirectory()) continue;
    const buf = fs.readFileSync(p);
    if (buf.subarray(0, 8192).includes(0)) continue;
    buf.toString("utf8").split("\n").forEach((line, i) => {
      const bare = line.replace(OPAQUE, (m) => (/[0-9]/.test(m) && /[A-Z]/.test(m) && /[a-z]/.test(m) ? " " : m));
      if ((NAME.test(bare) || CAMEL.test(line.replace(LONG, " "))) && !UNRELATED.some(([f, re]) => rel === f && (re as RegExp).test(line))) offences.push(`${rel}:${i + 1}  ${line.trim().slice(0, 120)}`);
    });
  }
  ok(offences.length === 0, "NN1 the protocol's number appears only as data (genesis {dialect, v}); no name carries it", offences.slice(0, 10));
}

done();

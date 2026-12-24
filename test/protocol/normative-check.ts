// gate: lane=core
// normative-check — spec/NORMATIVE.md is the closed set, and its tables say what the reference does.
//   N1 every file the normative set lists exists; nothing outside spec/ is listed as normative
//   N2 the consent gates row equals consent.js GATES and GATE_OF (R 10-28: two gates and two lists replaced the switch)
//   N3 the default and the order in the prose equal the code's; N3b the old designs are kept in docs/
//   N4 the roles ladder, permission list and built-in roles equal shared/protocol/roles.js
//   N5 PROTOCOL.md never calls a code file normative (code is informative: NORMATIVE.md says so)
//   N6–N9 (recut C12) the refusal codes and the readback table are PINNED in spec/ (refusal-codes.json, readback.json): the
//   pins equal the code, a removal or a changed meaning re-pins only with --ack (a REGISTRY-CHANGELOG line), an addition freely
//   N10 that line is in the record: a break between an earlier pin and now has a changelog line. On a branch whose base is an
//   ancestor of HEAD, the earlier pin is only the base's (the branch's net change); on main itself, or with a base that
//   isn't an ancestor of HEAD, the base's and the previous version (before the newest change); with no base, only the
//   previous version
//   N11 tel0s's #260 rulings (11-06) are written: D1, D2, D6, D8
//   bun test/protocol/normative-check.ts --pin [--ack "<why>"]   re-pin both from the code
// A failing row means one of the two moved: change the other in the same commit, or mark the row's status.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/protocol/normative-check.ts
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as C from "../../shared/protocol/consent.js";
import * as R from "../../shared/protocol/roles.js";
import * as RC from "../../shared/protocol/refusal-codes.js";
import * as VC from "../../shared/protocol/verb-classes.js";
import { writeFileSync, appendFileSync } from "node:fs";
import * as PH from "../harness/pin-history.ts";
import { suite } from "../gate/suite.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
// ---- C12: the two pins, and the one rule for moving them ----
const RC_PIN = "spec/refusal-codes.json", RB_PIN = "spec/readback.json";
/** What the code says, in the pins' shape. readback's `where` is a pointer into the reference code, never pinned. */
const refusalNow = () => ({ codes: Object.fromEntries(Object.entries(RC.REFUSAL_CODES).map(([k, v]: [string, any]) => [k, { meaning: v.meaning, when: v.when, ...(v.reserved ? { reserved: true } : {}) }])) });   // the renamed words went in S6 (11-05): an old pin's renamed table reads as gone
const readbackNow = () => Object.fromEntries(Object.entries(VC.READBACK).map(([k, v]: [string, any]) => [k, { fields: [...v.fields], unknown: v.unknown }]));
/** Breaks between a pinned table and now: a row gone or a row changed (an addition is not a break). */
const tableBreaks = (pin: Record<string, any>, now: Record<string, any>, label: string) => Object.entries(pin ?? {}).flatMap(([k, v]) =>
  !Object.hasOwn(now, k) ? [`${label} ${k}: gone (old logs may hold it)`] : JSON.stringify(v) !== JSON.stringify(now[k]) ? [`${label} ${k}: ${JSON.stringify(v)} → ${JSON.stringify(now[k])}`] : []);
const pinBreaksC12 = (rc: any, rb: any, nowRc = refusalNow(), nowRb = readbackNow()) => [...tableBreaks(rc?.codes, nowRc.codes, "refusal"), ...tableBreaks(rc?.renamed, nowRc.renamed ?? {}, "renamed code"), ...tableBreaks(rb, nowRb, "readback")];
/** May the code be pinned over the pins? {ok, breaks, changelog?, why?}: breaks need an ack, additions don't. */
const pinVerdictC12 = (rc: any, rb: any, ack: string | null, date: string, nowRc = refusalNow(), nowRb = readbackNow()) => {
  const breaks = pinBreaksC12(rc, rb, nowRc, nowRb); const why = (ack ?? "").trim();
  if (breaks.length && !why) return { ok: false, breaks, why: `these change a pinned refusal code or readback rule (old logs and clients depend on them): re-pin with --ack "<why>":\n  ${breaks.join("\n  ")}` };
  return { ok: true, breaks, ...(breaks.length ? { changelog: `- ${date}: normative: ${why}\n${breaks.map((b) => `  - ${b}`).join("\n")}\n` } : {}) };
};
const readJson = (f: string) => (existsSync(ROOT + f) ? JSON.parse(readFileSync(ROOT + f, "utf8")) : null);
if (process.argv.includes("--pin")) {
  const i = process.argv.indexOf("--ack"); const ack = i >= 0 ? process.argv[i + 1] : null;
  const v = pinVerdictC12(readJson(RC_PIN), readJson(RB_PIN), ack, new Date().toISOString().slice(0, 10));
  if (!v.ok) { console.log("refusing to re-pin: " + v.why); process.exit(1); }
  if (v.changelog) appendFileSync(ROOT + "spec/REGISTRY-CHANGELOG.md", v.changelog);
  writeFileSync(ROOT + RC_PIN, JSON.stringify(refusalNow(), null, 1) + "\n"); writeFileSync(ROOT + RB_PIN, JSON.stringify(readbackNow(), null, 1) + "\n");
  console.log(`${RC_PIN} and ${RB_PIN} written${v.breaks.length ? ` over ${v.breaks.length} acknowledged break(s)` : ""}`); process.exit(0);
}
const doc = readFileSync(ROOT + "spec/NORMATIVE.md", "utf8");
const proto = readFileSync(ROOT + "spec/PROTOCOL.md", "utf8");
const S = suite("normative-check", { cap: Infinity });
const check = (id: string, what: string, ok: boolean, detail: unknown = "") => { if (S.runs(id)) S.ok(ok, `${id} ${what}`, detail); };
const section = (title: string) => { const i = doc.indexOf(title); return i < 0 ? "" : doc.slice(i, doc.indexOf("\n## ", i + 1) < 0 ? undefined : doc.indexOf("\n## ", i + 1)); };
const rows = (text: string) => text.split("\n").filter((l) => /^\|/.test(l) && !/^\|[-| ]+\|$/.test(l)).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));

// N1
const listed = rows(section("## The normative set")).slice(1).map((r) => r[0].replace(/`/g, ""));
const missing = listed.filter((f) => !existsSync(ROOT + f));
check("N1", `the normative set's ${listed.length} files exist, all under spec/`, listed.length >= 8 && !missing.length && listed.every((f) => f.startsWith("spec/")), { missing, outside: listed.filter((f) => !f.startsWith("spec/")) });

// N2 (R 10-28): the gates row names exactly consent.js GATES and which classes each covers (GATE_OF); the lists row names allow and block
{ const row = (k: string) => (doc.split("\n").find((l) => l.startsWith(`| ${k} |`)) ?? "");
  const g = row("The gates"); const named = [...g.matchAll(/`([a-z]+)`/g)].map((m) => m[1]);
  const covers = (gate: string) => Object.entries(C.GATE_OF).filter(([, v]) => v === gate).map(([c]) => c);
  const said = (gate: string) => { const i = g.indexOf(`\`${gate}\``), j = C.GATES.map((x) => g.indexOf(`\`${x}\``)).filter((n) => n > i).sort((a, b) => a - b)[0] ?? g.length; return g.slice(i, j); };
  check("N2", "the gates row names consent.js GATES, in order, and each with the classes GATE_OF puts behind it",
    JSON.stringify(named.filter((n) => C.GATES.includes(n))) === JSON.stringify(C.GATES) && C.GATES.every((x) => covers(x).every((c) => said(x).includes(c))) && /`allow`/.test(row("The lists")) && /`block`/.test(row("The lists")),
    { named, covers: C.GATES.map((x) => [x, covers(x), said(x)]) });
// N3: the default equals the code's, and the order puts block above allow above the gates
  const def = row("Default"); const ord = row("Order");
  check("N3", "the default row says each gate's DEFAULT_GATES value, and the order row says block > allow > the gate > the world's default",
    C.GATES.every((x) => new RegExp(`\`${x}\` ${C.DEFAULT_GATES[x] ? "on" : "off"}`).test(def)) && ord.indexOf("`block`") < ord.indexOf("`allow`") && ord.indexOf("`allow`") < ord.indexOf("gate") && ord.indexOf("gate") < ord.indexOf("body-default"), { def, ord, code: C.DEFAULT_GATES });
  check("N3b", "the retired designs are kept as a record in docs/", existsSync(ROOT + "docs/decisions/CONSENT-TABLE-RECORD.md")); }

// N4
const roles = section("### World roles");
const ladder = roles.match(/^\| The ladder \|([^|]*)/m)?.[1] ?? "";
const want = ["basic", "builder", "moderator", "owner"].map((k) => `\`${k}\` ${R.RANK[k]}`);
const perms = (roles.match(/^\| Permissions \|([^|]*)/m)?.[1].match(/`[A-Za-z]+`/g) ?? []).map((x) => x.slice(1, -1));
const built = roles.match(/^\| Built-in roles \|([^|]*)/m)?.[1] ?? "";
const can = (k: string) => Object.keys(R.BUILTIN[k].can).filter((x) => R.BUILTIN[k].can[x]);
const builtOk = can("basic").length === 0 && /basic: none/.test(built) && /builder: build, editOthers, scripts/.test(built) && can("builder").join() === "build,editOthers,scripts"
  && can("moderator").join() === "build,editOthers,scripts,pauseScripts,mute,kick,ban,grantRoles"
  && /`inspect` is in no set: split out of `build`/.test(built) && JSON.stringify(R.PARENT) === '{"inspect":"build"}' && /moderator: those \+ pauseScripts, mute, kick, ban, grantRoles/.test(built)
  && can("owner").length === R.PERMISSION_NAMES.length && /owner: all/.test(built);
const caps = R.MUTE_MAX_MIN === 7 * 1440 && !("KICK_MAX_MIN" in R) && R.REASON_MAX === 500 && /mute ≤ 7 days · a kick has no length .* · reason ≤ 500/.test(roles);
const qs = ["Q1", "Q2", "Q3", "Q4"].every((q) => new RegExp(`^\\| ${q}[^\\n]*\\| decided · ratified tel0s 11-06 \\(delegated\\); its switch removed, ruled 2026-12-16 by the project lead \\|$`, "m").test(roles))
  && !("MOD_BAN_MAX_DAYS" in R) && /^\| Q5[^\n]*any length[^\n]*\| decided · R \(the fork's maintainer\), 2026-11-03 22:24: /m.test(roles);
check("N4", "the roles ladder, permissions, built-in roles, caps, Q1–Q4 (ratified tel0s 11-06) and Q5 (R 2026-11-03 22:24: no ban cap below owner) equal roles.js",
  want.every((w) => ladder.includes(w)) && perms.join() === R.PERMISSION_NAMES.join() && builtOk && caps && qs,
  { ladder: want.every((w) => ladder.includes(w)), perms: perms.join() === R.PERMISSION_NAMES.join() || `${perms} vs ${R.PERMISSION_NAMES}`, builtOk, caps, qs });

// N5
const codeNormative = proto.split("\n").filter((l) => /normative/i.test(l) && /`(shared|server|client|mcpl|tools)\/[^`]+\.(js|ts)`/.test(l));
check("N5", "PROTOCOL.md never calls a code file normative", !codeNormative.length, codeNormative.join(" / "));

// N6–N9 (recut C12)
{ const rc = readJson(RC_PIN), rb = readJson(RB_PIN); const nowRc = refusalNow(), nowRb = readbackNow();
  const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);
  check("N6", `the refusal codes are pinned in ${RC_PIN} and the pin equals refusalcodes.js (every code, its meaning and when)`, !!rc && same(rc, nowRc),
    rc ? [...pinBreaksC12(rc, null, nowRc, {}), ...Object.keys(nowRc.codes).filter((k) => !Object.hasOwn(rc.codes ?? {}, k)).map((k) => `unpinned ${k}`)].slice(0, 8) : "no pin: --pin");
  check("N7", `the readback table is pinned in ${RB_PIN} (fields and the unknown rule; never the code pointer) and equals verbclasses.js READBACK`, !!rb && same(rb, nowRb) && Object.values(rb ?? {}).every((r: any) => !("where" in r)),
    rb ? Object.keys({ ...rb, ...nowRb }).filter((k) => !same(rb[k], nowRb[k])) : "no pin: --pin");
  // the rule itself, on mutated tables
  const codes = JSON.parse(JSON.stringify(nowRc)); const one = Object.keys(codes.codes)[0];
  const gone = { ...codes, codes: Object.fromEntries(Object.entries(codes.codes).filter(([k]) => k !== one)) };
  const reworded = JSON.parse(JSON.stringify(codes)); reworded.codes[one].meaning += " (changed)";
  const added = JSON.parse(JSON.stringify(codes)); added.codes["zz-new"] = { meaning: "m", when: "w" };
  const rbOne = Object.keys(nowRb)[0]; const rbChanged = JSON.parse(JSON.stringify(nowRb)); rbChanged[rbOne].unknown = "something else";
  const vGone = pinVerdictC12(codes, nowRb, null, "2026-10-21", gone, nowRb), vGoneAck = pinVerdictC12(codes, nowRb, "test", "2026-10-21", gone, nowRb);
  const vWord = pinVerdictC12(codes, nowRb, null, "2026-10-21", reworded, nowRb), vAdd = pinVerdictC12(codes, nowRb, null, "2026-10-21", added, nowRb);
  const vRb = pinVerdictC12(codes, nowRb, null, "2026-10-21", codes, rbChanged);
  check("N8", "a refusal code gone, a code's meaning reworded, or a readback rule changed re-pins only with --ack (the changelog line names it); a new code re-pins freely",
    !vGone.ok && vGoneAck.ok && /^- 2026-10-21: normative: test\n  - refusal [a-z-]+: gone/.test(vGoneAck.changelog ?? "") && !vWord.ok && vAdd.ok && !vAdd.breaks.length && !vRb.ok && /readback/.test(vRb.why ?? ""), { vGone: vGone.ok, vWord: vWord.ok, vAdd: vAdd.ok, vRb: vRb.ok });
  const setFiles = rows(section("## The normative set")).slice(1).map((r) => r[0].replace(/`/g, ""));
  check("N9", "NORMATIVE.md lists both pins in the set, and PROTOCOL.md cites the pins (not the code) for the refusal codes and the readback table",
    setFiles.includes(RC_PIN) && setFiles.includes(RB_PIN) && proto.includes(RC_PIN) && proto.includes(RB_PIN), { set: [setFiles.includes(RC_PIN), setFiles.includes(RB_PIN)], proto: [proto.includes(RC_PIN), proto.includes(RB_PIN)] }); }

// N10: N6/N7 compare the pins to the code, so the code and a pin edited together, with no changelog line, passed them
{ const files = [RC_PIN, RB_PIN]; const now = (f: string) => (existsSync(ROOT + f) ? readFileSync(ROOT + f, "utf8") : null);
  const what = `a pin break is acknowledged in the record: every break between an earlier ${RC_PIN} / ${RB_PIN} and now is a \`  - <break>\` line spec/REGISTRY-CHANGELOG.md gained since then: on a branch, the base's (the newest merge-base with origin/anima/upstream main, or --base), which is the branch's net change, what reaches main; on main itself, or with a --base that isn't an ancestor of HEAD, the previous version too (before the newest change); with no base, only the previous version`;
  let r: any; try { r = PH.unacknowledged(ROOT, files, "spec/REGISTRY-CHANGELOG.md", now, (was, is) => pinBreaksC12(was[RC_PIN] ?? {}, was[RB_PIN] ?? {}, is[RC_PIN] ?? { codes: {} }, is[RB_PIN] ?? {})); } catch (err: any) { r = { threw: PH.reason(err) }; }   // a throw (a base it can't read) is a red row, as pretrans's C() makes it
  const threw = "threw" in r; check("N10", what, !threw && r.judged.length >= 1 && !r.out.length, threw ? { threw: r.threw } : { judged: r.judged, base: r.base, unacknowledged: r.out.slice(0, 8) }); }

// N11: tel0s's #260 rulings (11-06, delegated by antra) are written: D1 posture and exit rule, D2, D6, and D8 (no roles row's source
// is a lead's or house's call any more: each is ratified, or marked `proposal · lead`)
{ const post = section("### The protocol's posture"); const srcs = rows(roles).slice(1).map((r) => r.at(-1) ?? "");
  const d8 = srcs.filter((x) => /·\s*(lead|house|R)\b/.test(x) && !/·\s*proposal · lead$/.test(x) && !/R \(the fork's maintainer\), \d{4}-\d\d-\d\d \d\d:\d\d/.test(x));
  const d1 = /^\| D1: alpha posture \|[^\n]*\| decided · ratified tel0s 11-06 \(delegated\) \|$/m.test(post) && /^\| D1: the trial's exit criterion \|[^\n]*first production translation[^\n]*date and author/m.test(post)
    && /decided at the first\s+production translation, and recorded in `spec\/NORMATIVE\.md` with its date\s+and author/.test(proto);
  const d2 = /^\| D2: another world's id \|[^\n]*malformed[^\n]*\| decided · ratified tel0s 11-06 \(delegated\) \|$/m.test(post) && /another world's id is malformed/.test(proto);
  const d6 = /^\| A refused act \| Leaves no record in the world log[^\n]*owner's own record keeps the cause \| \*\*guarantee\*\* · ratified tel0s 11-06 \(delegated\)/m.test(section("### Body consent"));
  check("N11", "tel0s's #260 rulings are written: D1 (posture ratified; the exit criterion decided at the first production translation, said in PROTOCOL's preamble too), D2 (another world's id is malformed, in §2 too), D6 (a refused act on a body is unrecorded), D8 (no roles row rests on a bare lead/house/R call)",
    d1 && d2 && d6 && !d8.length && srcs.length >= 19, { d1, d2, d6, d8, rows: srcs.length }); }

S.done();

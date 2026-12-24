// gate: lane=core
// test/protocol/kernel-check.ts — the kernel is trial-kernel (reviewer item 5, 2026-10-18): a change to the log envelope, the
// kinds, the fold's operations, the identity grammar, the version, roles or access (each as its component shape; transform,
// parent and model are the registry's since recut C11, as is the ladder's vocabulary) is IMPOSSIBLE to land unless the same
// change carries (a) a translator change, (b) a REGISTRY-CHANGELOG.md line and (c) vectors an old reader refuses and the new
// reader folds. shared/protocol/kernel-spec.js is the pure half; spec/kernel-pin.json the pin.
//   bun test/protocol/kernel-check.ts                         the gate's check (CORE lane)
//   bun test/protocol/kernel-check.ts --pin                   re-pin an unchanged kernel (companions kept) — a no-op when nothing moved
//   bun test/protocol/kernel-check.ts --pin --ack "<why>" --vectors <dir> [--translator <step>] [--base <commit>]
//                                                              re-pin a CHANGED kernel: refused unless every companion is present and
//                                                              the vectors run red on the old reader (snapshotted from git at --base,
//                                                              default: the commit that last pinned) and green on the new
//   bun test/protocol/kernel-check.ts --pin --first-deploy --ack "<why>" --vectors <dir>
//                                                              THE FIRST-DEPLOY CEREMONY (Mica 11-05, Q3), once: pins the unchanged
//                                                              kernel as the first deployed one. No old reader was deployed, so its
//                                                              vectors are synthetic: <dir>/vectors.json, each {name, entries, verdict},
//                                                              the verdict the deployed reader gives (negatives, and a clean control)
//   bun test/protocol/kernel-check.ts --pin --ack "<why>"     a SCOPE EXTENSION (as roles and access joined the kernel, 10-18), or a
//                                                              SCOPE TRIM with its held / dropped accounting (kernel-spec.js):
//                                                              every change is a kernel component entering the pin with the shape
//                                                              spec/registry-pin.json already pinned for it; no byte changes meaning, so
//                                                              no translator or vectors are asked; the ack is, and the pin records the names
// How the check finds "the change": the pin. Code ≠ pin is the change (K2 is red until a re-pin), and a re-pin is this
// command's alone, which refuses without the companions and RECORDS them in the pin; K3 then verifies them at every gate run
// (the changelog line is in the file, the translator moved, the vectors still run old-red/new-green), so dropping a companion
// after the re-pin is red too. Every row here was red before its code.
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ENGINE } from "../gate/common.ts";
import { CORE } from "../gate/suites.ts";
import { suite } from "../gate/suite.ts";
const T = ENGINE;
const imp = async (p: string) => await import(path.join(T, p));
const KS = await imp("shared/protocol/kernel-spec.js"), CAT = await imp("shared/protocol/component-spec.js"), FOLD = await imp("shared/protocol/fold.js");
const TV1 = await imp("tools/import-v1/translate-v1.js");
const argv = process.argv.slice(2);
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const read = (p: string) => fs.readFileSync(path.join(T, p), "utf8");
const PIN = "spec/kernel-pin.json", CHANGELOG = "spec/REGISTRY-CHANGELOG.md", VECTORS = "spec/kernel-vectors";
const pin = fs.existsSync(path.join(T, PIN)) ? JSON.parse(read(PIN)) : null;

/** Fold each vector's entries with a reader module: "ok" when it folds to a world with no diagnostics, else the first reason
 *  (a diagnostic that isn't malformed: reads `diagnostic:<code>`, so a vector tells "shaped, and noted" from "nulled"; tel0s D2). */
function verdict(F: any, entries: any[]) {
  try { const parsed = F.readLog(entries.map((e: any) => JSON.stringify(e)).join("\n") + "\n"); const st = F.fold(parsed);
    if (st.status !== "ok") return st.status; if (st.diagnostics?.length) { const c = String(st.diagnostics[0][1]); return c.startsWith("malformed:") ? c : `diagnostic:${c}`; } return "ok"; }
  catch (e) { return `threw: ${e?.code ?? e?.message ?? e}`; }
}
/** Run a vectors dir: {ran: [{name, old, new}], why?}. old-fold.js is the OLD reader's snapshot (beside old-hash.js). */
async function runVectors(dir: string) {
  const d = path.join(T, VECTORS, dir); const f = path.join(d, "vectors.json");
  if (!fs.existsSync(f)) return { ran: null, why: `${path.relative(T, f).split(path.sep).join("/")} is missing` };
  if (!fs.existsSync(path.join(d, "old-fold.js"))) return { ran: null, why: `${path.relative(T, d).split(path.sep).join("/")}/old-fold.js (the old reader's snapshot) is missing` };
  const spec = JSON.parse(fs.readFileSync(f, "utf8")); const OLD = await import(path.join(d, "old-fold.js") + `?t=${Date.now()}`);
  const ran = (spec.vectors ?? []).map((v: any) => ({ name: v.name, old: verdict(OLD, v.entries), new: verdict(FOLD, v.entries) }));
  return { ran, why: null };
}
/** Run a first-deploy fixtures dir against today's reader: {ran: [{name, want, got}], why?}. */
function runFixtures(dir: string) {
  const f = path.join(T, VECTORS, dir, "vectors.json");
  if (!fs.existsSync(f)) return { ran: null, why: `${path.relative(T, f).split(path.sep).join("/")} is missing` };
  const spec = JSON.parse(fs.readFileSync(f, "utf8"));
  return { ran: (spec.vectors ?? []).map((v: any) => ({ name: v.name, want: v.verdict, got: verdict(FOLD, v.entries) })), why: null };
}
/** Synthetic fixtures prove something when every verdict is as recorded, one is the clean control, and at least one is refused. */
const fixturesHold = (ran: any[] | null) => !!ran && ran.length >= 2 && ran.every((x) => x.got === x.want) && ran.some((x) => x.want === "ok") && ran.some((x) => x.want !== "ok");
/** The old reader, from git, into the vectors dir (old-fold.js importing ./old-hash.js). */
function snapshotOldReader(dir: string, base: string) {
  const d = path.join(T, VECTORS, dir); fs.mkdirSync(d, { recursive: true });
  // the reader and its leaves (fold → hash → sha256, fold → features, provenance), their imports rewritten to the snapshot's own names
  const leaves = [["shared/protocol/fold.js", "old-fold.js"], ["shared/protocol/hash.js", "old-hash.js"], ["shared/sha256.js", "old-sha256.js"], ["shared/protocol/features.js", "old-features.js"], ["shared/protocol/provenance.js", "old-provenance.js"]];
  for (const [src, dst] of leaves) {
    const r = spawnSync("git", ["-C", T, "show", `${base}:${src}`], { encoding: "utf8" }); if (r.status !== 0) { if (dst === "old-features.js" || dst === "old-provenance.js") continue; throw new Error(`git show ${base}:${src}: ${r.stderr.trim()}`); }
    fs.writeFileSync(path.join(d, dst), r.stdout.replace('from "./hash.js"', 'from "./old-hash.js"').replace("from '../sha256.js'", "from './old-sha256.js'").replace('from "./features.js"', 'from "./old-features.js"').replace('from "./provenance.js"', 'from "./old-provenance.js"')); }
}

/** A scope trim (recut C11, C11b): what leaves the kernel. A `grammar` leaving is accounted key by key: HELD when
 *  spec/registry-pin.json keeps the same value as `<name>.vocab.<key>`. Any other path leaving (a whole component, or a key of
 *  one) is HELD when the registry pin keeps the same value at that path (a whole component: its registry pin, less status and
 *  vocab, has every key the kernel pinned, same value). So re-pin the registry first. Anything else is DROPPED by a repeatable
 *  --drop "<path>=<why>". */
function trimOf(now: any, rp: any) {
  if (!pin) return {};
  const units = KS.kernelDiff(pin.kernel, now).map((d: string) => /^([a-z][a-z0-9-]*)((?:\.[A-Za-z]+)?): [\s\S]* → absent$/.exec(d)).filter(Boolean) as RegExpExecArray[];
  if (!units.length) return {};
  const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);
  const held: Record<string, string[]> = {}, heldPaths: string[] = [], dropped: Record<string, string> = {};
  for (const [, n, sub] of units) {
    if (sub === ".grammar") { for (const k of Object.keys(pin.kernel[n].grammar)) if (rp[n]?.vocab && same(rp[n].vocab[k], pin.kernel[n].grammar[k])) (held[n] ??= []).push(k); continue; }
    if (sub) { const k = sub.slice(1); if (rp[n] && same(rp[n][k], pin.kernel[n][k])) heldPaths.push(n + sub); continue; }
    const was = pin.kernel[n] ?? {}; if (rp[n] && Object.keys(was).filter((k) => k !== "status").every((k) => same(rp[n][k], was[k]))) heldPaths.push(n);
  }
  argv.forEach((a, i) => { if (a === "--drop") { const m = /^([a-z][a-z0-9-]*(?:\.[A-Za-z]+)?)=(.+)$/s.exec(argv[i + 1] ?? ""); if (m) dropped[m[1]] = m[2]; } });
  return { trim: { held, ...(heldPaths.length ? { heldPaths } : {}), dropped } };
}

if (argv.includes("--pin") && argv.includes("--first-deploy")) {
  const now = KS.kernelPinOf(); const ack = (opt("ack") ?? "").trim(); const vdir = opt("vectors");
  const why = !pin ? "no pin to deploy: pin the kernel first" : pin.companions?.firstDeploy ? "the first deploy is pinned already: a change after it carries a translator and vectors" : KS.kernelDiff(pin.kernel, now).length ? "the kernel differs from the pin: re-pin the change first, then pin it as deployed" : !ack ? 'a changelog line: --ack "<why>"' : !vdir ? "synthetic fixtures: --vectors <dir>" : null;
  if (why) { console.log(`refusing the first-deploy pin: ${why}`); process.exit(1); }
  const r = runFixtures(vdir); if (!fixturesHold(r.ran)) { console.log(`refusing the first-deploy pin: the fixtures don't hold (${r.why ?? JSON.stringify(r.ran)})`); process.exit(1); }
  const line = `${new Date().toISOString().slice(0, 10)}: kernel: ${ack}`; fs.appendFileSync(path.join(T, CHANGELOG), `- ${line}\n`);
  const out = { status: KS.TRIAL_KERNEL, translator: TV1.TRANSLATOR, companions: { changelog: line, firstDeploy: { vectors: { dir: vdir, names: r.ran.map((x: any) => x.name) } }, translator: null, vectors: null }, kernel: now };
  fs.writeFileSync(path.join(T, PIN), JSON.stringify(out, null, 1) + "\n"); console.log(`${PIN} written: the first deployed kernel, ${r.ran.length} fixtures`); process.exit(0);
}
if (argv.includes("--pin")) {
  const now = KS.kernelPinOf();
  const base = opt("base") ?? (spawnSync("git", ["-C", T, "log", "-1", "--format=%H", "--", PIN], { encoding: "utf8" }).stdout.trim() || "HEAD");
  const vdir = opt("vectors"); let vectors = null;
  if (vdir) { if (!fs.existsSync(path.join(T, VECTORS, vdir, "old-fold.js"))) snapshotOldReader(vdir, base); const r = await runVectors(vdir); if (r.why) { console.log(`refusing to re-pin: ${r.why}`); process.exit(1); } vectors = { dir: vdir, ran: r.ran }; }
  // a scope extension: names entering the kernel whose checkable shape (status aside) is exactly what the registry pin holds
  const rp = JSON.parse(read("spec/registry-pin.json")); const noStatus = (x: any) => { const { status: _s, grammar: _g, vocab: _v, ...rest } = x ?? {}; return JSON.stringify(rest); };
  const entering = pin ? KS.kernelDiff(pin.kernel, now).map((d: string) => /^([a-z][a-z0-9-]*): absent → /.exec(d)?.[1]).filter((n: any) => n && KS.KERNEL_COMPONENTS.includes(n) && rp[n] && noStatus(rp[n]) === noStatus(now[n])) : [];
  const companions = { ack: opt("ack") ?? null, translator: { from: pin?.companions?.translator?.to ?? pin?.translator ?? null, to: TV1.TRANSLATOR, ...(opt("translator") ? { step: opt("translator") } : {}) }, vectors,
    ...(entering.length && !vdir ? { scope: { names: entering, registryPinned: true } } : {}), ...trimOf(now, rp) };
  const v = KS.kernelVerdict(pin, now, companions);
  if (!v.ok) { console.log("refusing to re-pin: " + v.why); process.exit(1); }
  if (v.changelog) { fs.appendFileSync(path.join(T, CHANGELOG), v.changelog); console.log(`${CHANGELOG}: kernel line written (${v.diff.length} change(s)${v.scopeOnly ? `; a scope extension: ${v.companions.scope.names.join(", ")} entered the kernel with the registry's pinned shape, so no translator or vectors` : ""}${v.trimOnly ? "; a scope trim: what left the kernel is each held by the registry pin or dropped with a why, so no translator or vectors" : ""})`); }
  const out = { status: KS.TRIAL_KERNEL, translator: TV1.TRANSLATOR, companions: v.companions ?? null, kernel: now };
  fs.writeFileSync(path.join(T, PIN), JSON.stringify(out, null, 1) + "\n"); console.log(`${PIN} written${v.diff.length ? ` over ${v.diff.length} change(s), companions recorded` : " (unchanged kernel)"}`); process.exit(0);
}

const S = suite("kernel", { cap: 700 });
const ok = (id: string, cond: any, what: string, detail?: any) => { if (S.runs(id)) S.ok(cond, `${id} ${what}`, detail); };
const C = async (id: string, what: string, fn: () => any) => { try { const r = await fn(); if (Array.isArray(r)) ok(id, r[0], what, r[1]); else ok(id, r, what); } catch (e) { ok(id, false, what, `threw: ${e?.stack ?? e}`); } };

await C("K1", "the kernel is what the fold reads (house plan #260 10-20, C11: 'trim the kernel pin to what the fold reads; roles/access keep at most their component shape'): envelope, fold, identity, version, roles, access, each status trial-kernel; roles and access carry their field shape only (status + fields: no ranges, enums, defaults, meanings, grammar); transform, parent and model, which the fold never reads, are ordinary trial components; the ladder's vocabulary is the registry's (roles.vocab)", () => {
  const p = KS.kernelPinOf(); const names = [...KS.KERNEL_SHAPES, ...KS.KERNEL_COMPONENTS];
  return [names.every((n) => p[n]?.status === "trial-kernel") && Object.keys(p).length === names.length && names.length === 6 && JSON.stringify([...KS.KERNEL_COMPONENTS]) === '["roles","access"]'
    && typeof CAT.STATUSES["trial-kernel"] === "string" && !/transform|parent|model/.test(CAT.STATUSES["trial-kernel"])
    && ["roles:u-1", "access"].every((n) => CAT.statusOf(n) === "trial-kernel") && ["transform", "parent:x", "model"].every((n) => CAT.statusOf(n) === "trial") && CAT.statusOf("light") === "trial"
    && p.envelope.fields.includes("actor") && p.envelope.kinds.includes("redaction") && p.fold.ops.set.includes("commitment") && p.version.v === 4 && p.identity.identity === "[a-z0-9-]{1,64}"
    && JSON.stringify(Object.keys(p.roles).sort()) === '["fields","status"]' && JSON.stringify(Object.keys(p.access).sort()) === '["fields","status"]' && p.roles.fields.until === "int" && p.access.fields.max === "int"
    && CAT.pinOf().roles.vocab?.rank?.owner === 255 && CAT.pinOf().access.ranges?.max?.max === 200,
    Object.fromEntries(names.map((n) => [n, p[n] && Object.keys(p[n])]))]; });

await C("K2", "the code's kernel is what spec/kernel-pin.json pins (a difference is THE change: red until `kernel-check.ts --pin` with its companions)", () => {
  const d = pin ? KS.kernelDiff(pin.kernel, KS.kernelPinOf()) : ["no pin: bun test/protocol/kernel-check.ts --pin"]; return [!d.length && pin?.status === "trial-kernel", d.slice(0, 12)]; });

/** Whether a pin's recorded companions hold against a changelog: [ok, detail]. A pin always records something: its first-deploy
 *  ceremony (synthetic fixtures run on today's reader) or its latest change (translator + vectors, a scope extension or trim). */
async function companionsHold(pin: any, log: string) {
  const c = pin?.companions; if (!c) return [false, pin ? "the pin records no companions: neither the first-deploy ceremony nor a change" : "no pin"];
  const line = typeof c.changelog === "string" && log.includes(`- ${c.changelog}`);
  if (c.firstDeploy) { const d = c.firstDeploy.vectors ?? {}; const r = runFixtures(d.dir ?? ""); const names = d.names ?? [];
    const fx = fixturesHold(r.ran) && names.length === r.ran.length && names.every((n: string) => r.ran.some((x: any) => x.name === n));
    return [line && fx, { line, firstDeploy: r.ran ?? r.why }]; }
  // a scope extension recorded (as roles and access entered, 10-18): its names are still the kernel's, in code and in the registry pin
  const rp = JSON.parse(read("spec/registry-pin.json")); const now = KS.kernelPinOf();
  const scope = !c.scope || (Array.isArray(c.scope.names) && c.scope.names.length >= 1 && c.scope.names.every((n: string) => KS.KERNEL_COMPONENTS.includes(n) && now[n]?.status === "trial-kernel" && rp[n]?.status === "trial-kernel" && CAT.statusOf(n) === "trial-kernel"));
  // a kernel CHANGE recorded (translator + vectors): the translator moved at re-pin time AND is still at least there now (a bump
  // reverted after the re-pin is red), OR the recorded step file still exists (kernelspec --translator <step>); the vectors still run old-red/new-green
  const changed = !!(c.translator || c.vectors);
  const tr = !changed || (KS.translatorN(c.translator?.to) > KS.translatorN(c.translator?.from) && KS.translatorN(TV1.TRANSLATOR) >= KS.translatorN(c.translator?.to)) || (typeof c.translator?.step === "string" && fs.existsSync(path.join(T, c.translator.step)));
  const r = changed ? await runVectors(c.vectors?.dir ?? "") : { ran: null, why: "no kernel change recorded (a scope extension only)" }; const names = (c.vectors?.names ?? []);
  const vec = !changed || (!!r.ran && r.ran.length >= 1 && r.ran.every((x: any) => x.old !== "ok" && x.new === "ok") && names.every((n: string) => r.ran.some((x: any) => x.name === n)));
  // a scope trim recorded (C11): every key it says the registry holds is still in the registry pin's vocab, and still out of the kernel
  const outOf = (p: string) => { const [n, key] = p.split("."); return key ? !(now[n] && Object.hasOwn(now[n], key)) : !now[n]; };
  const inReg = (p: string) => { const [n, key] = p.split("."); return key ? !!rp[n] && Object.hasOwn(rp[n], key) : !!rp[n]; };
  const trim = !c.trim || (Object.entries(c.trim.held ?? {}).every(([n, ks]: [string, any]) => Array.isArray(ks) && ks.every((k: string) => rp[n]?.vocab && Object.hasOwn(rp[n].vocab, k) && !now[n]?.grammar))
    && (c.trim.heldPaths ?? []).every((p: string) => inReg(p) && outOf(p))
    && Object.entries(c.trim.dropped ?? {}).every(([p, w]) => typeof w === "string" && w.trim() && !now[p.split(".")[0]]?.grammar && outOf(p)));
  return [line && tr && vec && scope && trim && (changed || !!c.scope || !!c.trim), { line, tr, vec, scope: c.scope ?? null, trim: c.trim ?? null, vectors: r.ran ?? r.why }];
}
await C("K3", "the pin's recorded companions hold: the first deployed kernel's (Mica 11-05: its changelog line is in REGISTRY-CHANGELOG.md, and its synthetic fixtures still give the deployed reader's verdicts, a clean control among them), or a later change's (its changelog line, the translator moved, the vectors red on the old reader and green on the new). A pin with no companions is red", () => companionsHold(pin, read(CHANGELOG)));
await C("K3b", "…and K3 is red when the pin is absent or tampered, whichever companions it records: no pin, its companions dropped, its changelog line gone; a first deploy's fixture verdict changed, a fixture named that isn't there, or its fixtures dir renamed; a change's vectors naming one that isn't there or their dir renamed, its translator not moved, its scope naming a component outside the kernel, or its trim dropping a path the kernel still has", async () => {
  const log = read(CHANGELOG); const c = pin?.companions; if (!c) return [false, "no pin, or a pin with no companions"];
  const t = (f: (p: any) => void) => { const p = JSON.parse(JSON.stringify(pin)); f(p); return p; };
  const cases: [string, any, string][] = [["absent", null, log], ["no companions", t((p) => { p.companions = null; }), log], ["line gone", pin, log.replace(`- ${c.changelog}`, "")]];
  let flipped: boolean | null = null;
  if (c.firstDeploy) {
    cases.push(["name added", t((p) => { p.companions.firstDeploy.vectors.names.push("never-written"); }), log], ["dir renamed", t((p) => { p.companions.firstDeploy.vectors.dir = "no-such-dir"; }), log]);
    const r = runFixtures(c.firstDeploy.vectors.dir); flipped = r.ran ? fixturesHold(r.ran.map((x: any, i: number) => (i === 1 ? { ...x, want: "ok" } : x))) : true;
  } else {
    if (c.vectors) cases.push(["name added", t((p) => { p.companions.vectors.names = [...(p.companions.vectors.names ?? []), "never-written"]; }), log], ["dir renamed", t((p) => { p.companions.vectors.dir = "no-such-dir"; }), log]);
    if (c.translator) cases.push(["translator not moved", t((p) => { p.companions.translator = { from: p.companions.translator.from, to: p.companions.translator.from }; }), log]);
    if (c.scope) cases.push(["scope outside the kernel", t((p) => { p.companions.scope.names = ["no-such-component"]; }), log]);
    if (c.trim) cases.push(["trim dropping a path still in the kernel", t((p) => { p.companions.trim.dropped = { ...(p.companions.trim.dropped ?? {}), envelope: "tampered" }; }), log]);
  }
  const got = await Promise.all(cases.map(async ([k, p, l]) => [k, (await companionsHold(p, l))[0]]));
  return [!!(await companionsHold(pin, log))[0] && got.every(([, ok]) => ok === false) && flipped !== true, { got, flipped }]; });

// ---- the verdict itself, on a mutated kernel (the proof the gate carries: red without the companions, green with them) ----
const mutated = () => { const now = KS.kernelPinOf(); now.envelope.fields = [...now.envelope.fields, "note"].sort(); return now; };
const pinned = pin ?? { kernel: KS.kernelPinOf(), companions: null, translator: TV1.TRANSLATOR };
await C("K4", "a kernel shape that changed (an envelope field added) is refused a re-pin with no companions, with an acknowledgement alone, with a translator alone, and with vectors alone; the refusal names each missing companion", () => {
  const good = { ack: "test: a note field", translator: { from: "eidoverse/translate-v1@14", to: "eidoverse/translate-v1@15" }, vectors: { dir: "x", ran: [{ name: "note", old: "malformed:unknown-field", new: "ok" }] } };
  const none = KS.kernelVerdict(pinned, mutated(), null), ackOnly = KS.kernelVerdict(pinned, mutated(), { ack: good.ack });
  const trOnly = KS.kernelVerdict(pinned, mutated(), { translator: good.translator }), vecOnly = KS.kernelVerdict(pinned, mutated(), { vectors: good.vectors });
  const same = KS.kernelVerdict(pinned, mutated(), { ...good, translator: { from: "eidoverse/translate-v1@14", to: "eidoverse/translate-v1@14" } });
  return [[none, ackOnly, trOnly, vecOnly, same].every((v) => !v.ok && v.diff.some((d: string) => /envelope\.fields/.test(d)))
    && /--ack/.test(none.why) && /translator/.test(none.why) && /--vectors/.test(none.why) && !/--ack/.test(ackOnly.why) && /translator/.test(ackOnly.why) && /vectors/.test(ackOnly.why)
    && /--ack/.test(trOnly.why) && !/translator change/.test(trOnly.why) && /--ack/.test(vecOnly.why) && !/--vectors/.test(vecOnly.why) && /translator change/.test(same.why), [none.why, same.why]]; });
await C("K5", "…vectors that prove nothing are refused too: one the old reader still accepts, one the new reader refuses", () => {
  const tr = { from: "eidoverse/translate-v1@14", to: "eidoverse/translate-v1@15" };
  const oldOk = KS.kernelVerdict(pinned, mutated(), { ack: "x", translator: tr, vectors: { dir: "x", ran: [{ name: "a", old: "ok", new: "ok" }] } });
  const newBad = KS.kernelVerdict(pinned, mutated(), { ack: "x", translator: tr, vectors: { dir: "x", ran: [{ name: "b", old: "malformed:unknown-field", new: "malformed:kind" }] } });
  return [!oldOk.ok && /OLD reader still accepts.*\ba\b/.test(oldOk.why) && !newBad.ok && /NEW reader refuses.*\bb\b/.test(newBad.why), [oldOk.why, newBad.why]]; });
await C("K6", "…and with all three (the acknowledgement, a translator that moved, vectors red-then-green) the re-pin is admitted, the changelog line says `kernel:` and lists the change, and the companions are recorded for K3", () => {
  const v = KS.kernelVerdict(pinned, mutated(), { ack: "test: a note field", translator: { from: "eidoverse/translate-v1@14", to: "eidoverse/translate-v1@15" }, vectors: { dir: "x", ran: [{ name: "note", old: "malformed:unknown-field", new: "ok" }] } }, "2026-10-18");
  return [v.ok && /^- 2026-10-18: kernel: test: a note field\n  - envelope\.fields: /.test(v.changelog) && v.companions?.changelog === "2026-10-18: kernel: test: a note field" && v.companions.translator.to === "eidoverse/translate-v1@15" && JSON.stringify(v.companions.vectors) === '{"dir":"x","names":["note"]}', v]; });
await C("K7", "an unchanged kernel re-pins freely and keeps the old companions; a changed roles shape (the component pin inside the kernel) is a kernel change too", () => {
  const same = KS.kernelVerdict(pinned, KS.kernelPinOf(), null); const now = KS.kernelPinOf(); now.roles.fields.extra = "int";
  const t = KS.kernelVerdict(pinned, now, null); return [same.ok && !same.diff.length && same.companions === pinned.companions && !t.ok && t.diff.some((d: string) => /roles\.fields\.extra/.test(d)), [same.diff, t.diff]]; });
await C("K8", "the real readers run as vectors run them: today's fold reads a clean two-entry log as ok, and refuses an envelope field it doesn't know (malformed:unknown-field) — the shape a kernel vector takes", () => {
  const g = { kind: "genesis", actor: "system", body: { dialect: "eidoverse-log", v: 4, nonce: "j1783lQSA7cL_W-K6NwvNw", owners: [[]], sequencer: "ed25519:NP1SCq4fthEWnhu_stdrB1gT8wu06eXvKTemf02lqSw" } };
  const wid = FOLD.worldIdOf(g); const a = { world: wid, kind: "request", actor: "olive", verb: "x", ts: 1, body: { args: {} } };
  return [verdict(FOLD, [g, a]) === "ok" && verdict(FOLD, [g, { ...a, "zz-no-such-field": 1 }]) === "malformed:unknown-field", [verdict(FOLD, [g, a]), verdict(FOLD, [g, { ...a, "zz-no-such-field": 1 }])]]; });
await C("K9", "the words: §4 of the spec and the ladder doc say what trial-kernel is and what a kernel change must carry; the gate runs this check in its core lane", () => {
  const spec = read("spec/PROTOCOL.md"), ladder = read("docs/contributing/COMPONENT-LADDER.md");
  const need = ["trial-kernel", "kernel-pin.json", "translator", "REGISTRY-CHANGELOG", "vectors"];
  return [need.every((n) => spec.includes(n)) && need.every((n) => ladder.includes(n)) && CORE.includes("kernel"), { spec: need.filter((n) => !spec.includes(n)), ladder: need.filter((n) => !ladder.includes(n)) }]; });
await C("K10", "the registry pin agrees: roles and access are trial-kernel there, and transform, parent and model are trial again (each status change acknowledged in the changelog)", () => {
  const rp = JSON.parse(read("spec/registry-pin.json")); const log = read(CHANGELOG);
  return [KS.KERNEL_COMPONENTS.every((n: string) => rp[n]?.status === "trial-kernel") && ["transform", "parent", "model"].every((n) => rp[n]?.status === "trial") && /roles: status trial → trial-kernel/.test(log) && /access: status trial → trial-kernel/.test(log)
    && ["transform", "parent", "model"].every((n) => new RegExp(`${n}: status trial-kernel → trial`).test(log)), Object.fromEntries(["transform", "parent", "model", ...KS.KERNEL_COMPONENTS].map((n: string) => [n, rp[n]?.status]))]; });

// ---- the components that joined (reviewer item 5: roles, access; model left again with C11b): a mutated shape of each is a kernel change, red without the companions ----
const mut = (f: (now: any) => void) => { const now = KS.kernelPinOf(); f(now); return now; };
await C("K11", "a mutated roles or access SHAPE is a kernel change (a roles field dropped, access's join retyped: refused without the three companions); the ladder's VOCABULARY is the registry's since C11: a permission dropped, a reserved id freed, a rank moved, each is a registry break (pinBreaks) refused a re-pin without --ack, and NOT a kernel diff", () => {
  const ms: [string, any][] = [["roles.fields.until", mut((n) => { delete n.roles.fields.until; })], ["access.fields.join", mut((n) => { n.access.fields.join = "int"; })]];
  const got = ms.map(([at, now]) => { const d = KS.kernelDiff(pinned.kernel, now); const v = KS.kernelVerdict(pinned, now, null); const vs = KS.kernelVerdict(pinned, now, { ack: "x", scope: { names: [at.split(".")[0]], registryPinned: true } });
    return { at, red: d.some((x: string) => x.startsWith(at)) && !v.ok && /translator/.test(v.why) && /--vectors/.test(v.why) && !vs.ok && /translator/.test(vs.why) }; });
  const reg = CAT.pinOf(); const vm = (f: (v: any) => void) => { const n = JSON.parse(JSON.stringify(reg)); f(n.roles.vocab); return n; };
  const vs: [string, any][] = [["permissions", vm((v) => { v.permissions = v.permissions.filter((p: string) => p !== "ban"); })], ["reserved", vm((v) => { v.reserved = v.reserved.filter((p: string) => p !== "banned"); })],
    ["rank", vm((v) => { v.rank.owner = 254; })], ["customId", vm((v) => { v.customId = "^[a-z]{1,8}$"; })]];
  const vgot = vs.map(([k, now]) => { const br = CAT.pinBreaks(reg, now); const bare = CAT.pinVerdict(reg, now, null); const acked = CAT.pinVerdict(reg, now, "x", "2026-10-21");
    return { k, red: br.some((t: string) => t.startsWith(`roles.${k}: vocabulary`)) && !bare.ok && /--ack/.test(bare.why) && acked.ok, kernel: !JSON.stringify(KS.kernelPinOf()).includes(JSON.stringify(reg.roles.vocab[k])) }; });   // the kernel pin carries none of it
  return [got.every((g) => g.red) && vgot.every((g) => g.red && g.kernel), { got, vgot }]; });
await C("K12", "the scope path is not a loophole: a kernel component ENTERING the pin with the registry's shape re-pins on the ack alone (scope recorded, no translator/vectors asked), but entering with a changed shape, entering a name that isn't the kernel's, or a scope that doesn't name every entrant, needs all three", () => {
  const base = { kernel: Object.fromEntries(Object.entries(KS.kernelPinOf()).filter(([k]) => k !== "access")), companions: null, translator: TV1.TRANSLATOR };   // a pin from before access joined
  const now = KS.kernelPinOf(); const good = KS.kernelVerdict(base, now, { ack: "test: access joins", scope: { names: ["access"], registryPinned: true } }, "2026-10-18");
  const noAck = KS.kernelVerdict(base, now, { scope: { names: ["access"], registryPinned: true } });
  const unpinned = KS.kernelVerdict(base, now, { ack: "x", scope: { names: ["access"], registryPinned: false } });   // the shape isn't the registry's: a change
  const wrongName = KS.kernelVerdict(base, now, { ack: "x", scope: { names: ["light"], registryPinned: true } });
  const changedToo = KS.kernelVerdict(base, mut((n) => { n.fold.batch = [...n.fold.batch, "extra"]; }), { ack: "x", scope: { names: ["access"], registryPinned: true } });
  return [good.ok && good.scopeOnly === true && /^- 2026-10-18: kernel: test: access joins\n  - access: absent → \(the registry's pinned shape, now the kernel's\)/.test(good.changelog) && JSON.stringify(good.companions.scope) === '{"names":["access"]}' && good.companions.translator === null
    && !noAck.ok && /scope grew/.test(noAck.why) && /--ack/.test(noAck.why) && !/translator change/.test(noAck.why)
    && [unpinned, wrongName, changedToo].every((v) => !v.ok && /translator change/.test(v.why) && /--vectors/.test(v.why)), { good: good.changelog, noAck: noAck.why?.slice(0, 200), unpinned: unpinned.why?.slice(0, 120) }]; });

await C("K13", "the TRIM path (recut C11) is not a loophole: a kernel component's grammar leaving re-pins on the ack alone only when every leaving key is HELD (the registry pin keeps the same value) or DROPPED with a why; a key neither held nor dropped, a blank why, no ack, a non-kernel name, or any other change alongside, is refused (the last needs all three)", () => {
  const g = { rank: { owner: 255 }, permissions: ["build"], lockLevels: ["owner"] };
  const base = { kernel: { ...KS.kernelPinOf(), roles: { ...KS.kernelPinOf().roles, grammar: g }, access: { ...KS.kernelPinOf().access, grammar: { doors: ["open"] } } }, companions: null, translator: TV1.TRANSLATOR };
  const now = KS.kernelPinOf(); const trim = { held: { roles: ["rank", "permissions"] }, dropped: { "roles.lockLevels": "unread", "access.doors": "client presets" } };
  const good = KS.kernelVerdict(base, now, { ack: "test: grammar leaves", trim }, "2026-10-21");
  const noAck = KS.kernelVerdict(base, now, { trim });
  const unaccounted = KS.kernelVerdict(base, now, { ack: "x", trim: { held: { roles: ["rank"] }, dropped: trim.dropped } });
  const blank = KS.kernelVerdict(base, now, { ack: "x", trim: { held: trim.held, dropped: { "roles.lockLevels": "  ", "access.doors": "x" } } });
  const changedToo = KS.kernelVerdict(base, mut((n) => { n.fold.batch = [...n.fold.batch, "extra"]; }), { ack: "x", trim });
  const notTrim = KS.kernelVerdict(base, now, { ack: "x" });   // no trim companion: the grammar leaving is an ordinary kernel change
  return [good.ok && good.trimOnly === true && /^- 2026-10-21: kernel: test: grammar leaves\n/.test(good.changelog) && /roles\.permissions: leaves the kernel; the registry pin holds it \(roles\.vocab\.permissions\)/.test(good.changelog) && /access\.doors: leaves every pin: client presets/.test(good.changelog)
    && JSON.stringify(good.companions.trim) === JSON.stringify(trim) && good.companions.translator === null && good.companions.vectors === null
    && !noAck.ok && /--ack/.test(noAck.why) && !/translator change/.test(noAck.why)
    && !unaccounted.ok && /roles\.permissions/.test(unaccounted.why) && !blank.ok && /roles\.lockLevels/.test(blank.why)
    && [changedToo, notTrim].every((v) => !v.ok && /translator change/.test(v.why) && /--vectors/.test(v.why)), { good: good.changelog ?? good.why, unaccounted: unaccounted.why?.slice(0, 160), blank: blank.why?.slice(0, 160) }]; });

await C("K14", "the TRIM path also takes whole components and component keys leaving the kernel (recut C11b: transform, parent, model; roles' and access' ranges, enums, meanings): on the ack alone only when every leaving path is HELD (the registry pin keeps it) or DROPPED with a why; an unaccounted path, a blank why, no ack, or any other change in the same diff is refused", () => {
  const now = KS.kernelPinOf();
  const base = { kernel: { ...now, transform: { status: "trial-kernel", fields: { pos: "vec3" } }, access: { ...now.access, ranges: { max: { min: 1, max: 200 } }, enums: { join: ["anyone"] } } }, companions: null, translator: TV1.TRANSLATOR };
  const trim = { held: {}, heldPaths: ["transform", "access.ranges"], dropped: { "access.enums": "the door presets' words are the registry's" } };
  const good = KS.kernelVerdict(base, now, { ack: "test: shape leaves", trim }, "2026-10-21");
  const noAck = KS.kernelVerdict(base, now, { trim });
  const unaccounted = KS.kernelVerdict(base, now, { ack: "x", trim: { ...trim, heldPaths: ["transform"] } });
  const blank = KS.kernelVerdict(base, now, { ack: "x", trim: { ...trim, dropped: { "access.enums": " " } } });
  const changedToo = KS.kernelVerdict(base, { ...now, fold: { ...now.fold, batch: [...now.fold.batch, "extra"] } }, { ack: "x", trim });
  return [good.ok && good.trimOnly === true && /transform: leaves the kernel; the registry pin holds it/.test(good.changelog ?? "") && /access\.enums: leaves every pin: the door presets/.test(good.changelog ?? "")
    && JSON.stringify(good.companions?.trim?.heldPaths) === '["transform","access.ranges"]'
    && !noAck.ok && /--ack/.test(noAck.why) && !unaccounted.ok && /access\.ranges/.test(unaccounted.why) && !blank.ok && /access\.enums/.test(blank.why)
    && !changedToo.ok && /translator change/.test(changedToo.why),
    { good: good.changelog ?? good.why, unaccounted: unaccounted.why?.slice(0, 120), changedToo: changedToo.why?.slice(0, 80) }]; });

// pre-review of #260 (10-21): the pin's translator drifted (@17 pinned, @18 in the code) while every row stayed green
ok("K16", pin?.translator === TV1.TRANSLATOR, "the kernel pin names the translator the code runs (a translator bump re-pins: `kernel-check --pin`)", { pinned: pin?.translator, code: TV1.TRANSLATOR });
S.done();

// test/protocol/force-check.ts — a blast at the authority (R 10-28, item 4: /boom restored): force {at, radius, power} shoves
// each body the falloff reaches (≥ BLAST.min) through its own consent (bodyGate) and punts the nearest loose things outward.
//   bun test/protocol/force-check.ts                 every case
//   bun test/protocol/force-check.ts --only F1,F3    just those
//   bun test/protocol/force-check.ts --tree <dir>    against another checkout's shared/ (a mutant, a base)
//   bun test/protocol/force-check.ts --control       the base commit (b89e1d518, force removed): every case must be red there
//   bun test/protocol/force-check.ts --mutants       remove each rule in turn (a copy of the tree): its cases must go red
// The rim is held twice (falloff's null past it, and the breeze floor BLAST.min under a negative mag), so no one mutant reaches it.
// @ts-nocheck
import "../harness/fixture-ids.ts";
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch, copyTree, archiveTo, linkInto } from "../gate/common.ts";
import { runMutants } from "../gate/mutants.ts";
import { readLogBytes, appendDurable, putBlobFile } from "../../server/durable.ts";
import { custodyAt, modLogAt } from "../../server/custody.ts";
import { labClock, pinned } from "../gate/clock.ts";
import { LAB_CATALOGUE, MODELS as LAB_MODELS } from "../harness/labmodels.js";

const argv = process.argv.slice(2);
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const BASE = "b89e1d518";

const MUTANTS: [string, string, string, string, string[]][] = [
  ["builders and up", "protocol/authority/bodyverbs.js", "if (!admits(st, actor, \"builder\")) refuse(\"rights\", `only ${whoWords(\"builder\")} may set off a blast", "if (false) refuse(\"rights\", `only ${whoWords(\"builder\")} may set off a blast", ["F2"]],
  ["each body's own consent", "protocol/authority/bodyverbs.js", "bodyGate(w, actor, who, \"shove\",", "bodyGate(w, who, who, \"shove\",", ["F7"]],
  ["the lean points away", "protocol/authority/bodyverbs.js", "lean: [noNeg0(r3(f.n[0] * m))", "lean: [noNeg0(r3(-f.n[0] * m))", ["F7"]],
  ["the punt starts at the blast", "protocol/authority/bodyverbs.js", "{ from: a.at, act: actOnce }", "{ from: [0, 0, 0], act: actOnce }", ["F1"]],
  ["a blast needs no kick's reach", "protocol/authority/bodyverbs.js", "else if (!blast && (dh > KICK.reach", "else if ((dh > KICK.reach", ["F5"]],
  ["linear falloff", "blast.js", "mag: power * (1 - d / radius)", "mag: power", ["F5"]],
  ["the bounds", "blast.js", "Math.min(b.max, Math.max(b.min, n))", "n", ["F4"]],
  ["one person refused ten times is enough", "protocol/authority/bodyconsent.js", "|| one >= 10)", "|| false)", ["F10"]],
  ["a streamed reach counts too", "protocol/authority/bodyconsent.js", "if (noted) { noteRefusal(w, from, to, cls, now); logTry(", "if (noted) { logTry(", ["F10"]],
  ["…and the relay's own refusals", "protocol/authority/bodyconsent.js", "  noteRefusal(w, from, to, cls, now); logTry(w, from, to, cls, now, d.why); w.presenceDirty = true; return true; }", "  logTry(w, from, to, cls, now, d.why); w.presenceDirty = true; return true; }", ["F10"]],
  ["a cooled actor is told what anyone is", "protocol/authority/bodyconsent.js", "return { ok: false, ...answer(to, cls) }; }", "return { ok: false, ...(P.flagged?.[`${coolKey(w, from)}:${cls}`] > now ? { code: \"cool-down\", class: cls, reason: `${from} is on a cool-down` } : answer(to, cls)) }; }", ["F10", "F14"]],
  ["guests count as one", "protocol/authority/bodyconsent.js", "(w.kindOf?.(from) === \"anon\" ? \"guests\" : from)", "(from)", ["F18"]],
  ["…and as one row", "protocol/authority/bodyconsent.js", "const P = w.presence, who = coolKey(w, from), L =", "const P = w.presence, who = from, L =", ["F18"]],
  ["an aged-out row starts over", "protocol/authority/bodyconsent.js", "const r = old && now - old.last < TRIED_AGE_MS ? old :", "const r = old ? old :", ["F19"]],
  ["the read leaves out aged rows", "protocol/authority/bodyconsent.js", ".filter((r) => now - r.last < TRIED_AGE_MS).map(", ".map(", ["F19"]],
  ["a blast counts toward the cool-down once", "protocol/authority/bodyconsent.js", "if (!extra.uncounted) noteRefusal(w, from, to, cls, now);", "noteRefusal(w, from, to, cls, now);", ["F11"]],
  ["…and does count", "protocol/authority/bodyconsent.js", "if (tos.length) noteRefusal(w, from, tos, cls, w.now());", "if (false) noteRefusal(w, from, tos, cls, w.now());", ["F12"]],
  ["a blast within the caster's body reach only", "protocol/authority/bodyverbs.js", "    let act = null; const actOnce = () => (act ??= w.append(actOf(w, actor, \"force\"", "    { const me = w.presence.bodies[actor]; if (me && Math.hypot(...me.at.map((v, i) => v - a.at[i])) > 2.5) refuse(\"out-of-reach\", \"too far\", \"walk closer\"); }\n    let act = null; const actOnce = () => (act ??= w.append(actOf(w, actor, \"force\"", ["F13"]],
  ["range before consent", "protocol/authority/bodyverbs.js", "const out = farFrom(w, actor, from, who); if (out)", "const out = farFrom(w, actor, from, who); if (false)", ["F16"]],
  ["a bodiless caster is told to place a body", "protocol/authority/bodyverbs.js", "${from ? \"out of this world's range\" : \"you have no body here to measure this world's range\"}", "out of this world's range", ["F17"]],
  ["a cool-down never decides", "protocol/authority/bodyconsent.js", "  const d = decideAs(P, from, extra.sponsor, to, cls);\n", "  const d0 = decideAs(P, from, extra.sponsor, to, cls), d = !d0.listed && P.flagged?.[`${coolKey(w, from)}:${cls}`] > now ? { mode: \"deny\" } : d0;\n", ["F14"]],
  ["a guest's tables go when they leave", "protocol/authority/bodyverbs.js", "if (CTX.isAnon(actor)) C.forgetIdentity(w.presence, actor);", "", ["F15"]],
  ["CONTROL (no-op: must stay green)", "blast.js", "export function falloff(at, p, radius, power) {", "export function  falloff(at, p, radius, power) {", []],
];
async function runSelf(tree: string, only: string[] | null) {
  const args = ["bun", path.join(ENGINE, "test/protocol/force-check.ts"), "--tree", tree, ...(only ? ["--only", only.join(",")] : [])];
  const r = Bun.spawnSync(args, { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}
function mutantTree(tag: string) {
  const d = scratch(tag);
  for (const sub of ["shared", "server"]) copyTree(path.join(ENGINE, sub), path.join(d, sub));
  linkInto(fs.realpathSync(path.join(ENGINE, "node_modules")), path.join(d, "node_modules"));
  return d;
}
if (argv.includes("--mutants")) await runMutants("force-check", MUTANTS, { base: "shared", tree: () => mutantTree("fmut"), run: runSelf });
if (argv.includes("--control")) {
  const d = scratch("fctl"); const r0 = archiveTo(ENGINE, BASE, ["shared", "server"], d);
  if (r0.exitCode !== 0) { console.log(`FAIL can't extract ${BASE}: ${r0.stderr}`); process.exit(1); }
  linkInto(fs.realpathSync(path.join(ENGINE, "node_modules")), path.join(d, "node_modules"));
  const r = await runSelf(d, null);
  const lines = r.out.split("\n").filter((l) => /^(ok|FAIL) /.test(l));
  const wrong = lines.filter((l) => l.startsWith("ok "));
  console.log(lines.map((l) => `${l.startsWith("FAIL") ? "as expected at base: " : "WRONG AT BASE:       "}${l.slice(0, 140)}`).join("\n"));
  console.log(`[force-check --control] at ${BASE}: ${lines.length} cases, ${wrong.length} wrong (every case must be red there)`);
  process.exit(wrong.length || !lines.length ? 1 : 0);
}

const TREE = path.resolve(opt("tree") ?? ENGINE) + "/";
const D = await import(TREE + "shared/protocol/authority.js");
D.fixtureIds?.(true);
const F = await import(TREE + "shared/protocol/fold.js");
const ONLY = opt("only")?.split(",") ?? null;
const root = scratch("force");

function openWorld(name: string) {
  const logPath = path.join(root, "worlds", `${name}.jsonl`), storeDir = path.join(root, "store");
  const entries = F.readLog(readLogBytes(logPath)).map(D.posAt);
  const blobPath = (h: string) => path.join(storeDir, `${String(h).replace(/[^a-z0-9]/g, "-")}.json`);
  return D.worldOf({ catalogue: LAB_CATALOGUE, simModels: LAB_MODELS, name, entries,
    getBlob: (h: string) => JSON.parse(fs.readFileSync(blobPath(h), "utf8")),
    putBlob: (v: unknown) => { const s = F.jcs(v); const h = `sha256:${F.sha256(s)}`; putBlobFile(blobPath(h), s, h); return h; },
    now: () => pinned(), writeLine: (line: string) => appendDurable(logPath, line),
    presence: { bodies: {}, holds: {} }, savePresence: () => {}, scripts: null, kindOf: (id: string) => (id.startsWith("guest") ? "anon" : "account"),
    custody: custodyAt(path.join(root, "keys", "custody.json")), ...modLogAt(path.join(root, "worlds", `${name}.mod.jsonl`)) });
}
const clock = labClock(); let N = 0;
function session() {
  const name = `f${++N}`; let w: any = null; const W = () => (w ??= openWorld(name));
  const call = (actor: string, verb: string, args: any = {}, step = 100) => { clock.advance(step);
    try { return D.request(W(), actor, verb, args); } catch (e) { return { crashed: `${e?.constructor?.name}: ${e?.message}`.slice(0, 200) }; } };
  return { name, call, w: W, entries: () => W().entries };
}
const code = (r: any) => r?.refused?.code;
const show = (r: any) => (r?.crashed ? `CRASH ${r.crashed}` : r?.ok ? "ok" : `refused ${r?.refused?.code}: ${String(r?.refused?.reason).slice(0, 120)}`);
const launchesOf = (s: any) => s.entries().filter((e: any) => e.kind === "physics" && e.verb === "launch");
const shovesIn = (s: any, who: string) => (s.call(who, "inbox").messages ?? []).filter((m: any) => m.type === "body" && m.kind === "shove");
// owner olive, builder bob, vic and ida (basic role); a world running eidosim; a crate (0.6 m) at the origin basic-role participants may punt
function cast(s: any, { physics = true } = {}) {
  s.call("olive", "create-world", { title: s.name });
  for (const [who, role] of [["bob", "builder"], ["vic", "basic"], ["ida", "basic"]]) s.call("olive", "set", { id: "@world", component: `roles:${who}`, value: { role } });
  if (physics) s.call("olive", "set", { id: "@world", component: "physics-engine", value: { engine: process.env.PHYS_ENGINE ?? "eidosim@1.0.0" } });
  s.call("olive", "create", { id: "crate", model: "crate", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [0, 0] } });
}

type Case = { id: string; what: string; run: (s: any) => any; good: (o: any) => boolean };
const cases: Case[] = [
  { id: "F1", what: "a builder's blast 1 m off the crate's -x side punts it outward (+x, lifted) as one force act, the launch caused by it", run(s) { cast(s);
      const n0 = s.entries().length; const r = s.call("bob", "force", { at: [-1, 0, 0] });
      const acts = s.entries().slice(n0).filter((e: any) => e.kind === "request"); const l = launchesOf(s)[0];
      return { r: show(r), punted: r.punted, acts: acts.map((e: any) => e.body?.verb ?? e.verb), act: r.act, cause: l?.cause, v: l?.body?.v }; },
    good: (o) => o.r === "ok" && o.punted?.length === 1 && o.acts.length === 1 && o.cause === o.act && o.v?.[0] > 1 && o.v?.[1] > 0.5 && Math.abs(o.v?.[2]) < 1e-6 },
  { id: "F2", what: "a basic-role participant's blast is refused rights, and nothing flies", run(s) { cast(s);
      const r = s.call("vic", "force", { at: [-1, 0, 0] }); return { r: code(r), launches: launchesOf(s).length }; },
    good: (o) => o.r === "rights" && o.launches === 0 },
  { id: "F3", what: "force needs at: [x, y, z] (missing, or two numbers, is refused, never a crash)", run(s) { cast(s);
      return { none: code(s.call("bob", "force", {})), two: code(s.call("bob", "force", { at: [1, 2] })) }; },
    good: (o) => o.none === "missing-arg" && o.two === "shape" },
  { id: "F4", what: "radius and power are held to 0.5–30 m and 0.2–12 m/s, with a note saying so", run(s) { cast(s);
      const r = s.call("bob", "force", { at: [-1, 0, 0], radius: 100, power: 50 }); const lo = s.call("bob", "force", { at: [-50, 0, 0], radius: 0.01, power: 0.01 }, 2000);
      return { r: show(r), radius: r.radius, power: r.power, notes: (r.notes ?? []).map((n: any) => n.field), lo: [lo.radius, lo.power] }; },
    good: (o) => o.r === "ok" && o.radius === 30 && o.power === 12 && o.notes.includes("radius") && o.notes.includes("power") && o.lo[0] === 0.5 && o.lo[1] === 0.2 },
  { id: "F5", what: "linear falloff to the rim: a crate 3 m out (past a kick's reach) goes slower than one 1 m out, as power × (1 − d/r); one past the rim stays", run(s) { cast(s);
      s.call("olive", "create", { id: "far", model: "crate", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [2, 0] } });
      s.call("olive", "create", { id: "out", model: "crate", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [5, 0] } });
      const r = s.call("bob", "force", { at: [-1, 0, 0], radius: 4, power: 4 });
      const sp = (id: string) => { const p = (r.punted ?? []).find((x: any) => x.id === id); return p ? Math.hypot(...p.v) : null; };
      return { r: show(r), near: sp("crate"), far: sp("far"), out: sp("out") }; },
    good: (o) => o.r === "ok" && Math.abs(o.near - 3) < 0.01 && Math.abs(o.far - 1) < 0.01 && o.out === null },
  { id: "F6", what: "the punt's own gates: a locked crate and one in a hand are left be (named in skipped), the rest still fly", run(s) { cast(s);
      s.call("olive", "create", { id: "lk", model: "crate", components: { physics: { kind: "dynamic", who: "basic" }, lock: true }, place: { at: [0, 1.5] } });
      s.call("olive", "create", { id: "ball", model: "ball", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [0, -1.5] } });
      s.call("vic", "move", { to: [0.5, 0, -1.5] }); const g = s.call("vic", "grab", { id: "ball" });
      const r = s.call("bob", "force", { at: [-1, 0, 0] });
      return { g: show(g), r: show(r), punted: (r.punted ?? []).map((x: any) => x.id), skipped: r.skipped ?? [] }; },
    good: (o) => o.g === "ok" && o.r === "ok" && o.punted.join() === "crate" && o.skipped.some((x: any) => x.id === "lk" && x.code === "locked") && o.skipped.some((x: any) => x.id === "ball" && x.code === "held") },
  { id: "F7", what: "bodies: vic (move gate on, the default) is shoved away from the blast; ida (move off) is not shoved (nobody tells her; it is counted); a body past the rim hears nothing", run(s) { cast(s, { physics: false });
      s.call("vic", "move", { to: [1, 0, 0] }); s.call("ida", "move", { to: [-1, 0, 0.5] }); const c = s.call("ida", "consent", { move: false });
      s.call("bob", "move", { to: [0, 0, 6] });
      const r = s.call("bob", "force", { at: [0, 0, 0], radius: 4, power: 3 });
      const v = shovesIn(s, "vic"), i = shovesIn(s, "ida"), b = shovesIn(s, "bob");
      return { c: show(c), r: show(r), bodies: r.bodies, vic: v.map((m: any) => m.spec?.lean), ida: i.length, bob: b.length }; },
    good: (o) => o.c === "ok" && o.r === "ok" && o.vic.length === 1 && o.vic[0]?.[0] > 2 && Math.abs(o.vic[0][2]) < 1e-9 && o.ida === 0 && o.bob === 0 && JSON.stringify(o.bodies) === '{"shoved":1,"refused":1}' },
  { id: "F8", what: "a world without physics: bodies are still shoved, things stay put (a note says why); standing at your own blast knocks you over too", run(s) { cast(s, { physics: false });
      s.call("bob", "move", { to: [0.5, 0, 0.5] }); const n0 = s.entries().length;
      const r = s.call("bob", "force", { at: [0.5, 0, 0.5] });
      return { r: show(r), punted: r.punted?.length, notes: JSON.stringify(r.notes ?? []), me: shovesIn(s, "bob").length, launches: launchesOf(s).length, added: s.entries().length - n0 }; },
    good: (o) => o.r === "ok" && o.punted === 0 && /no physics/.test(o.notes) && o.me === 1 && o.launches === 0 && o.added === 1 },
  { id: "F9", what: "who was shoved never reaches the log: the act holds the request, not the bodies", run(s) { cast(s, { physics: false });
      s.call("vic", "move", { to: [1, 0, 0] }); const n0 = s.entries().length; s.call("bob", "force", { at: [0, 0, 0] });
      const added = s.entries().slice(n0); return { n: added.length, at: added[0]?.body?.args?.at, refused: added[0]?.body?.refused, text: JSON.stringify(added) }; },
    good: (o) => o.n === 1 && !o.refused && JSON.stringify(o.at) === "[0,0,0]" && !/vic/.test(o.text) && /"force"/.test(o.text) },
  { id: "F10", what: "one person refused ten times in 10 min is flagged to moderators (one target is enough), by the body verb, a streamed reach or the relay's shove; nine aren't; the tenth is told what anyone is", run(s) { cast(s, { physics: false });
      s.call("ida", "move", { to: [1, 0, 0] }); s.call("ida", "consent", { move: false }); s.call("bob", "move", { to: [0.5, 0, 0] });
      const shove = () => s.call("bob", "body", { to: "ida", kind: "shove" }, 25000), reach = () => { clock.advance(25000); return D.reachAdmits(s.w(), "olive", "vic", "touch"); };
      const relay = () => D.noteRefused(s.w(), "cy", "ida", "shove");   // server/messages.ts bodyRefusal: a puppet knock-over
      for (let k = 0; k < 9; k++) { shove(); reach(); relay(); } const nine = cooled(s); const r = shove(), h = reach(); relay();
      return { nine, ten: cooled(s), r: show(r), h: h.code }; },
    good: (o) => o.nine === 0 && o.ten === 3 && /^refused consent: ida isn't taking shove right now/.test(o.r) && o.h === "consent" },
  { id: "F11", what: "two blasts into three opted-out bodies count toward the moderator cool-down twice, not six times: no cool-down, the third still reaches the gates", run(s) { const t = optedOut(s);
      for (let k = 0; k < 2; k++) s.call("bob", "force", { at: [0, 0, 0] }, 1000);
      const r = s.call("bob", "force", { at: [0, 0, 0] }, 1000);
      return { ...t, cooled: cooled(s), refusals: (s.w().presence.refusals ?? []).length, third: r.bodies }; },
    good: (o) => o.ok && o.cooled === 0 && JSON.stringify(o.third) === '{"shoved":0,"refused":3}' },
  { id: "F12", what: "…five blasts into them are five refusals from three people: the cool-down starts, once (counting still works)", run(s) { const t = optedOut(s);
      for (let k = 0; k < 5; k++) s.call("bob", "force", { at: [0, 0, 0] }, 1000);
      return { ...t, cooled: cooled(s) }; },
    good: (o) => o.ok && o.cooled === 1 },
  { id: "F13", what: "with no range set, a blast needs no reach from the caster to `at` (shove's BODY_REACH is the body verb's; F16 sets a range): bob 15 m away (his body there, asserted) punts the crate and shoves vic", run(s) { cast(s);
      s.call("bob", "move", { to: [0, 0, 15] }); s.call("vic", "move", { to: [-1, 0, 1] }); const at = s.w().presence.bodies.bob?.at;
      const r = s.call("bob", "force", { at: [-1, 0, 0] }); return { at, r: show(r), punted: r.punted?.map((p: any) => p.id), vic: shovesIn(s, "vic").length }; },
    good: (o) => Math.hypot(o.at?.[0] + 1, o.at?.[1], o.at?.[2]) > 14 && o.r === "ok" && o.punted?.join() === "crate" && o.vic === 1 },
  { id: "F16", what: "where the world sets a range (5 m), a body past it from the caster is left be with the same answer whatever her move gate; within it the gate decides again", run(s) { cast(s, { physics: false });
      const set = s.call("olive", "set", { id: "@world", component: "body-default", value: { range: 5 } });
      s.call("vic", "move", { to: [-1, 0, 1] }); s.call("bob", "move", { to: [-1, 0, 16] });
      const blast = () => { const r = s.call("bob", "force", { at: [-1, 0, 1], radius: 1 }, 1000); return JSON.stringify({ r: show(r), bodies: r.bodies, notes: r.notes ?? [] }); };
      const arms = () => { s.call("vic", "consent", { move: true }); const open = blast(); s.call("vic", "consent", { move: false }); return { open, shut: blast() }; };
      const far = arms(); const mv = [12, 8, 4].map((z) => s.call("bob", "move", { to: [-1, 0, z] }, 1000)).at(-1); const near = arms();
      return { set: show(set), mv: show(mv), far, near, vic: shovesIn(s, "vic").length }; },
    good: (o) => o.set === "ok" && o.mv === "ok" && o.far.open === o.far.shut && /"refused":1/.test(o.far.open) && /range/.test(o.far.open) && o.near.open !== o.near.shut && /"shoved":1,"refused":0/.test(o.near.open) && /"shoved":0,"refused":1/.test(o.near.shut) && o.vic === 1 },
  { id: "F17", what: "in a ranged world, a caster with no body here leaves bodies be, and the note says to place a body (not that they were too far)", run(s) { cast(s, { physics: false });
      s.call("olive", "set", { id: "@world", component: "body-default", value: { range: 5 } }); s.call("vic", "move", { to: [-1, 0, 1] });
      const me = !!s.w().presence.bodies.bob; const r = s.call("bob", "force", { at: [-1, 0, 1], radius: 1 });
      return { me, r: show(r), bodies: r.bodies, notes: JSON.stringify(r.notes ?? []), vic: shovesIn(s, "vic").length }; },
    good: (o) => !o.me && o.r === "ok" && JSON.stringify(o.bodies) === '{"shoved":0,"refused":1}' && /no body here/.test(o.notes) && /move/.test(o.notes) && o.vic === 0 },
  { id: "F14", what: "a flag changes nothing for the actor (R 12-13): flagged, bob still shoves eve (move on); fay (move off) refuses him in the very words she refuses anyone", run(s) { const t = optedOut(s);
      for (let k = 0; k < 5; k++) s.call("bob", "force", { at: [0, 0, 0] }, 1000);
      s.call("eve", "move", { to: [0.5, 0, 6] }); s.call("fay", "move", { to: [-0.5, 0, 6] }); const off = s.call("fay", "consent", { move: false });
      const yes = s.call("bob", "body", { to: "eve", kind: "shove" }), no = s.call("bob", "body", { to: "fay", kind: "shove" });
      s.call("gus", "move", { to: [-0.5, 0, 5.5] }); const plain = s.call("gus", "body", { to: "fay", kind: "shove" });
      return { ...t, cooled: cooled(s), off: show(off), yes: show(yes), no: JSON.stringify(no.refused), plain: JSON.stringify(plain.refused) }; },
    good: (o) => o.ok && o.cooled === 1 && o.off === "ok" && o.yes === "ok" && /"code":"consent"/.test(o.no) && o.no === o.plain },
  { id: "F15", what: "a guest who leaves takes their consent table and every list entry naming them (review full-260 L8: an anon id never returns); an account's stays", run(s) { cast(s, { physics: false });
      for (const who of ["guest1", "ann", "vic"]) s.call(who, "move", { to: [0, 0, 0] });
      s.call("guest1", "consent", { move: false }); s.call("ann", "consent", { move: false }); s.call("vic", "consent", { block: "guest1" }); s.call("vic", "consent", { allow: "ann" });
      s.call("guest1", "leave"); s.call("ann", "leave"); const P = s.w().presence;
      return { g: !!P.consent?.guest1, ann: P.consent?.ann?.move, vicBlock: Object.keys(P.consent?.vic?.block ?? {}), vicAllow: Object.keys(P.consent?.vic?.allow ?? {}) }; },
    good: (o) => !o.g && o.ann === false && o.vicBlock.length === 0 && o.vicAllow.join() === "ann" },
  { id: "F18", what: "guests count as one toward the cool-down and in the target's record: a guest who reconnects (a new id) doesn't start afresh, nor push others' rows out", run(s) { cast(s, { physics: false });
      s.call("ida", "move", { to: [1, 0, 0] }); s.call("ida", "consent", { move: false });
      for (const g of ["guest1", "guest2"]) { s.call(g, "move", { to: [0.5, 0, 0] }); for (let k = 0; k < 5; k++) s.call(g, "body", { to: "ida", kind: "shove" }, 50000); s.call(g, "leave"); }
      return { cooled: cooled(s), rows: (s.call("ida", "consent", {}).attempts ?? []).map((r: any) => `${r.from}/${r.cls}/${r.n}`) }; },
    good: (o) => o.cooled === 1 && o.rows.join() === "guests/shove/10" },
  { id: "F19", what: "the record of tries is a day long: 30 tries, 3 quiet days (the read is empty), then one try reads n=1 from now, not n=31 from three days ago", run(s) { cast(s, { physics: false });
      s.call("ida", "move", { to: [1, 0, 0] }); s.call("ida", "consent", { move: false }); s.call("bob", "move", { to: [0.5, 0, 0] });
      for (let k = 0; k < 30; k++) s.call("bob", "body", { to: "ida", kind: "shove" }, 1000);
      const rows = () => (s.call("ida", "consent", {}).attempts ?? []).filter((r: any) => r.from === "bob");
      const before = rows().map((r: any) => r.n); clock.advance(3 * 86400000); const quiet = rows().length;
      s.call("bob", "body", { to: "ida", kind: "shove" }); const after = rows();
      return { before, quiet, n: after.map((r: any) => r.n), fresh: after[0] ? after[0].first === after[0].last : false }; },
    good: (o) => o.before.join() === "30" && o.quiet === 0 && o.n.join() === "1" && o.fresh },
];
function optedOut(s: any) { cast(s, { physics: false });
  const ok = ["vic", "ida", "cy"].map((who, k) => { s.call(who, "move", { to: [Math.cos(k * 2), 0, Math.sin(k * 2)] }); return s.call(who, "consent", { move: false }).ok; }).every(Boolean);
  s.call("bob", "move", { to: [0, 0, 6] }); return { ok }; }
function cooled(s: any) { const f = path.join(root, "worlds", `${s.name}.mod.jsonl`);
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter((l) => /"auto-cooldown"/.test(l)).length : 0; }
let pass = 0, fail = 0;
for (const c of cases) {
  if (ONLY && !ONLY.includes(c.id)) continue;
  let o: any; try { o = c.run(session()); } catch (e) { o = { threw: String(e?.stack ?? e).slice(0, 300) }; }
  let good = false; try { good = !o.threw && c.good(o); } catch { good = false; }
  if (good) pass++; else fail++;
  console.log(`${good ? "ok  " : "FAIL"} ${c.id} ${c.what}${good ? "" : `\n      ${JSON.stringify(o)}`}`);
}
console.log(`[force-check] ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

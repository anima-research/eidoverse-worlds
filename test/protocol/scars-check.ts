// gate: lane=core
// test/protocol/scars-check.ts — the engine-scars and consent-gaps fix pass (two reviews of
// 2026-10-17; R 10-17 02:45 "I like all of these rulings"). Every row was red first.
//   bun test/protocol/scars-check.ts                 every row
//   bun test/protocol/scars-check.ts --only L1,O2    just those
//   bun test/protocol/scars-check.ts --tree <dir>    against another checkout's shared/, server/, spec/ and docs/ (a mutant)
//   bun test/protocol/scars-check.ts --mutants       remove each fix in turn (a copy of those four): its rows must go red; a
//                                                    no-op control mutation must stay green
// Rows:
//   L   a refused request appends nothing (older logs' refused entries are legacy, PROTOCOL §1 request): the values go
//       to an in-memory ring, a refused write still costs its asker rate, and history never lists a legacy one (L9)
//   K   look: a viewer sees their own consent table and who touches them; nobody else's
//   O   sitting is consent, standing up is the exit (scars r8 M1): an edit by someone else that would move a seat
//       (transform, parent, motion) lands and lets each occupant go; the seat's own reaction or script is the occupant exemption; moving
//       your own seat is yours; a standing body never blocks an edit
//   Q   purge safety: an act body the authority reads back (READBACK) read through one accessor; a purged one is unknown,
//       and unknown never restamps an owner-chosen build, never flips a creator's rights, never crashes undo
//   G   the refusal-code registry: every code the authority can refuse with is registered (and every registered one not marked reserved is used)
//   V   every verb has a VERBSPEC row
//   X   the spec pins: checkpoint reserved, the readback paragraph, body ownership's one rule (the rest is direction in
//       docs/design/AVATAR-DIRECTION.md), the names reserved, the ladder rule, what a refused act keeps (§7, §8)
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch } from "../gate/common.ts";
import { runMutants, mutantTree, selfRunner } from "../gate/mutants.ts";
import { readLogBytes, appendDurable, putBlobFile } from "../../server/durable.ts";
import { custodyAt, modLogAt } from "../../server/custody.ts";
import { labClock, pinned } from "../gate/clock.ts";
import { suite } from "../gate/suite.ts";
import { LAB_CATALOGUE, MODELS as LAB_MODELS } from "../harness/lab-models.js";

const argv = process.argv.slice(2);
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };

// [name, file under shared/, find, replace, rows]
const MUTANTS: [string, string, string, string, string[]][] = [
  ["a refused request is appended", "protocol/authority.js", "    countRefused(w, actor);\n", "    countRefused(w, actor); w.append(requestEntry(w, actor, verb, { refused: { code, args } }));\n", ["L1"]],
  ["a refused write costs no rate", "protocol/authority.js", "    countRefused(w, actor);\n", "", ["L8"]],
  ["a refusal's rate is forgotten at once", "protocol/authority/gate.js", "  return { acts: acts + refused, says, bytes: bytes + refused * REFUSED_BYTES };", "  return { acts, says, bytes };", ["L8"]],
  ["a refused presence act costs rate", "protocol/authority.js", "    if (PRESENCE_VERBS.has(verb) || (verb", "    if ((verb", ["L8"]],
  ["a refused grab of a body costs rate", "protocol/authority.js", " || (verb === \"grab\" && String(args?.id ?? \"\").startsWith(\"body:\"))", "", ["L8"]],
  ["a legacy refused request is listed", "protocol/authority/reads.js", " && !isRetiredRefusal(e)", "", ["L9"]],
  ["a legacy refused request is the latest act", "protocol/authority/undo.js", " && !isRetiredRefusal(e)) x.lastAct = i;", ") x.lastAct = i;", ["L9"]],
  ["only a rights refusal is retired", "protocol/refusal.js", "typeof e.body?.refused === \"object\" && e.body.refused !== null;", "e.body?.refused?.code === \"rights\";", ["L9"]],
  ["only a refused set is retired", "protocol/refusal.js", "typeof e.body?.refused === \"object\" && e.body.refused !== null;", "typeof e.body?.refused === \"object\" && e.body.refused !== null && e.verb === \"set\";", ["L9"]],
  ["the refusal ring", "protocol/authority.js", "  ring.push(rec); if (ring.length > REFUSAL_RING) ring.splice(0, ring.length - REFUSAL_RING);", "", ["L3"]],
  ["look shows everyone's table", "protocol/authority/reads.js", "...(id === actor ? { shield: shieldOf(P, id) } : {}),", "shield: shieldOf(P, id),", ["K1"]],
  ["look shows who touches whom", "protocol/authority/reads.js", ".filter(([k, r]) => r.to === id && (id === actor || k === actor)).map(([k]) => k) }));", ".filter(([k, r]) => r.to === id).map(([k]) => k) }));", ["K2"]],
  ["edits unseat no one", "protocol/authority/gate.js", "const vacate = CTX.forking ? [] : vacatesFor(w, st, who, norm);", "const vacate = [];", ["O1", "O2", "O7", "O8"]],
  ["only the first occupant is let go", "protocol/authority/occupants.js", "for (const r of occupants) { if (out.has(r)) continue;", "for (const r of occupants) { if (out.size) break;", ["O7"]],
  ["the seat's own motion unseats", "protocol/authority/occupants.js", "      if (own && rootOf(s.to) === own && unchangedSinceSat(s.since)) continue;", "", ["O3"]],
  ["moving your own seat unseats you", "protocol/authority/occupants.js", "const occupants = Object.keys(w.presence.occupants ?? {}).filter((k) => k !== who.actor);", "const occupants = Object.keys(w.presence.occupants ?? {});", ["O4"]],
  ["restamp reads a purged cause act", "protocol/authority/physics.js", "const b = readback(w, e.cause); if (b === null) return \"named\";", "const b = readback(w, e.cause); if (b === null) return \"stamped\";", ["Q1"]],
  ["entryBy reads a purged cause act", "protocol/authority/rights.js", "if (b === null) return { seq: e.seq, by, rights: null };", "if (b === null) return { seq: e.seq, by, rights: by };", ["Q2"]],
  ["readback ignores the purge index", "protocol/authority/storage.js", "if (purgedSeqs(w).has(seq)) return null;", "", ["Q3"]],
  ["undo's act index reads a purged body", "protocol/authority/undo.js", "const b = x.purged.has(i) ? null : e.body;", "const b = e.body;", ["Q3"]],
  ["an unregistered refusal code", "protocol/authority/script-run.js", "refuse(\"stale\", `${a.id}.${key}", "refuse(\"stale-x\", `${a.id}.${key}", ["G1"]],
  ["an unregistered single-quoted code on a path the suite never runs", "protocol/authority/gate.js", "export function seniorOwnerOf(w) { const st = w.state(); let best = null, at = Infinity;", "if (globalThis.__never) refuse('zz-unregistered', 'x');\nexport function seniorOwnerOf(w) { const st = w.state(); let best = null, at = Infinity;", ["G1"]],
  ["a verb without a row", "protocol/verb-spec.js", "  inbox: {", "  inbox_gone: {", ["V1"]],
  ["a reserved request is just unknown", "protocol/authority.js", "if (!h && Object.hasOwn(RESERVED_VERBS, verb)) refuse(\"reserved\"", "if (false) refuse(\"reserved\"", ["X4"]],
  ["CONTROL (no-op: must stay green)", "protocol/authority/gate.js", "export function seniorOwnerOf(w) { const st = w.state(); let best = null, at = Infinity;", "export function  seniorOwnerOf(w) { const st = w.state(); let best = null, at = Infinity;", []],
];
if (argv.includes("--mutants")) await runMutants("scars-check", MUTANTS, {
  base: "shared",
  tree: () => mutantTree("scarmut", { copy: ["shared", "server", "spec", "docs"] }),
  run: selfRunner("test/protocol/scars-check.ts"),
});

const TREE = path.resolve(opt("tree") ?? ENGINE) + "/";
const D = await import(TREE + "shared/protocol/authority.js");
D.fixtureIds?.(true);   // the fixtures below seed the ids they read (R 10-17: a writer never chooses one; ids-check covers the refusal)
const F = await import(TREE + "shared/protocol/fold.js");
const REQ = await import(TREE + "shared/requests.js");
const C = await import(TREE + "shared/protocol/consent.js");
const G = await import(TREE + "shared/protocol/authority/gate.js");
const ONLY = opt("only")?.split(",") ?? null;
const root = scratch("scars");

function openWorld(name: string) {
  const logPath = path.join(root, "worlds", `${name}.jsonl`), storeDir = path.join(root, "store");
  const entries = F.readLog(readLogBytes(logPath)).map(D.posAt);
  const blobPath = (h: string) => path.join(storeDir, `${String(h).replace(/[^a-z0-9]/g, "-")}.json`);
  return D.worldOf({ catalogue: LAB_CATALOGUE, simModels: LAB_MODELS, name, entries,
    getBlob: (h: string) => JSON.parse(fs.readFileSync(blobPath(h), "utf8")),
    putBlob: (v: unknown) => { const s = F.jcs(v); const h = `sha256:${F.sha256(s)}`; putBlobFile(blobPath(h), s, h); return h; },
    now: () => pinned(), writeLine: (line: string) => appendDurable(logPath, line),
    presence: { bodies: {}, holds: {} }, savePresence: () => {}, scripts: null,
    custody: custodyAt(path.join(root, "keys", "custody.json")), ...modLogAt(path.join(root, "worlds", `${name}.mod.jsonl`)) });
}
const clock = labClock(); let N = 0;
function session() {
  const name = `s${++N}`; let w: any = null; const W = () => (w ??= openWorld(name));
  const call = (actor: string, verb: string, args: any = {}, step = 100) => { clock.advance(step);
    try { return D.request(W(), actor, verb, args); } catch (e) { return { crashed: `${e?.constructor?.name}: ${e?.message}`.slice(0, 200) }; } };
  return { name, call, w: W, reopen: () => { w = openWorld(name); return w; }, entries: () => W().entries };
}
const code = (r: any) => r?.refused?.code;
const show = (r: any) => (r?.crashed ? `CRASH ${r.crashed}` : r?.ok ? "ok" : `refused ${r?.refused?.code}: ${String(r?.refused?.reason).slice(0, 140)}`);
const lastAct = (s: any) => s.entries().findLast((e: any) => e.kind === "request");
// owner olive, builder bob, vic (basic role)
function cast(s: any) {
  s.call("olive", "create-world", { title: s.name });
  for (const [who, role] of [["bob", "builder"], ["vic", "basic"]]) s.call("olive", "set", { id: "@world", component: `roles:${who}`, value: { role } });
}
// a seat is a socket child with a station: the host is created, then each seat [name, pos] as its child
function seated(s: any, actor: string, args: any, seats: [string, number[]][] = [["seat", [0, 0.45, 0]]]) { const r = s.call(actor, "create", args); if (!r.ok) return r;
  return s.call(actor, "batch", { requests: seats.map(([name, pos]) => REQ.addSocket(args.id, { name }, { id: `$${name}`, pos, station: { action: "sit" } })) }); }
const read = (p: string) => fs.readFileSync(path.join(TREE, p), "utf8");

type Case = { id: string; what: string; run: (s: any) => any; good: (o: any) => boolean };
const cases: Case[] = [
  // ---------------- L: a refused request appends nothing ----------------
  { id: "L1", what: "a refused write appends nothing: the asker is answered, the log is unchanged, and the value a participant typed is nowhere in it (only the in-memory ring, L3)", run(s) { cast(s);
      s.call("olive", "create", { id: "lamp", model: "crate", place: { at: [0, 0] } });
      const n0 = s.entries().length;
      const r = s.call("vic", "set", { id: "lamp", component: "label", value: "my phone is 555-0100" });
      const v = s.call("vic", "zz-no-such-verb", { secret: "555-0100" });
      return { r: code(r), v: code(v), appended: s.entries().length - n0, log: JSON.stringify(s.entries()).includes("555-0100") }; },
    good: (o) => o.r === "rights" && o.v === "unknown-verb" && o.appended === 0 && !o.log },
  { id: "L3", what: "…the values go to the authority's in-memory ring (never persisted), capped", run(s) { cast(s);
      s.call("olive", "create", { id: "lamp", model: "crate", place: { at: [0, 0] } });
      s.call("vic", "set", { id: "lamp", component: "label", value: "hello there" });
      const ring = D.refusalRing ? D.refusalRing(s.w()) : [];
      const big = s.call("vic", "set", { id: "lamp", component: "label", value: "x".repeat(5000) }); const ring2 = D.refusalRing ? D.refusalRing(s.w()) : [];
      return { last: ring.at(-1), bigLen: JSON.stringify(ring2.at(-1) ?? {}).length, reopened: D.refusalRing ? D.refusalRing(s.reopen()).length : -1, big: code(big) }; },
    good: (o) => o.last?.verb === "set" && o.last?.actor === "vic" && o.last?.code === "rights" && /hello there/.test(o.last?.args ?? "") && o.bigLen < 2600 && o.reopened === 0 },
  { id: "L7", what: "one consent per body, and nothing around it (recut A2, house plan #260 10-20; two gates and two lists, R 10-28): what consent grants lands in presence fields (poseBy, draggedBy, tumble, the reaches a relay caches), and the authority and the relay write them in bodyconsent.js alone, where every path (a request, a script's world.pose, a seat, a stream) is decided first; a write anywhere else in shared/ or server/ is a path around the gates", run() {
      const walk = (d: string): string[] => fs.readdirSync(path.join(TREE, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name === "node_modules" ? [] : walk(path.join(d, e.name))) : /\.(js|ts|mjs)$/.test(e.name) ? [path.join(d, e.name)] : []);
      const WRITE = /\.(poseBy|poseSponsor|draggedBy|dragSponsor|tumble)\s*(=[^=]|\?\?=)|reaches\s*\?\?=|\.reaches\)?\[[^\]]+\]\s*=[^=]/;
      const files = [...walk("shared"), ...walk("server")];
      const around = files.filter((f) => !f.endsWith(path.join("authority", "body-consent.js"))).flatMap((f) => read(f).split("\n").map((l, i) => [f, i + 1, l] as const).filter(([, , l]) => WRITE.test(l) && !/^\s*\/\//.test(l)).map(([f, n]) => `${f}:${n}`));
      const inside = read("shared/protocol/authority/body-consent.js").split("\n").filter((l) => WRITE.test(l)).length;
      return { files: files.length, around, inside }; },
    good: (o) => o.files > 50 && o.around.length === 0 && o.inside >= 4 },
  { id: "L6", what: "a consented pose keeps who posed you (poseBy: the 'who posed me' answer and the revoke read it), never the pose itself: the authority sends no body's pose, so a copy of it was write-only (recut A4, house plan #260 10-20)", run(s) { cast(s);
      s.call("bob", "move", { to: [0, 0, 0] }); s.call("vic", "move", { to: [0.5, 0, 0] }); s.call("bob", "consent", { touch: true });   // a pose is behind the touch gate (off by default)
      const r = s.call("vic", "body", { to: "bob", kind: "pose", spec: { head: [0, 0, 0, 1] } });
      const b = s.w().presence.bodies.bob ?? {};
      return { r: show(r), poseBy: b.poseBy, hasPose: "pose" in b }; },
    good: (o) => o.r === "ok" && o.poseBy === "vic" && !o.hasPose },
  { id: "L5", what: "a refused touch, body effect or consent write is never logged (presence: consent is never appended, scars r8 M3), nor is a refused edit (L1)", run(s) { cast(s);
      s.call("bob", "move", { to: [0, 0, 0] }); s.call("vic", "move", { to: [0.5, 0, 0] }); s.call("bob", "consent", { move: false, touch: false });
      const n0 = s.entries().length;
      const b = s.call("vic", "body", { to: "bob", kind: "shove" });
      const r = s.call("vic", "reach", { who: "bob", point: "shoulder_l" });
      const c = s.call("vic", "consent", { of: "bob", allow: "vic", class: "touch" });
      const n1 = s.entries().length;
      s.call("olive", "create", { id: "lamp", model: "crate", place: { at: [5, 0] } }); const n2 = s.entries().length;
      const e = s.call("vic", "set", { id: "lamp", component: "label", value: "x" });
      return { b: show(b), r: show(r), c: show(c), wrote: n1 - n0, edit: code(e), editLogged: s.entries().length - n2 }; },
    good: (o) => /^refused/.test(o.b) && /^refused/.test(o.r) && /^refused/.test(o.c) && o.wrote === 0 && o.edit === "rights" && o.editLogged === 0 },
  { id: "L5b", what: "…and a refused drag sent as grab {id: 'body:X'} (bodyverbs' alias for body {kind: drag}) is presence too: never logged; the asker gets body {kind: drag}'s uniform refusal, and only the body's owner's record keeps the cause (tel0s D6, 11-06)", run(s) { cast(s);
      s.call("bob", "move", { to: [0, 0, 0] }); s.call("vic", "move", { to: [0.5, 0, 0] }); s.call("bob", "consent", { move: false });
      const n0 = s.entries().length; const g = s.call("vic", "grab", { id: "body:bob" }); const d = s.call("vic", "body", { to: "bob", kind: "drag" });
      const mine = s.call("bob", "consent", {}).attempts ?? [], theirs = s.call("vic", "consent", {}).attempts ?? [];
      return { g: show(g), same: JSON.stringify(g.refused) === JSON.stringify(d.refused), why: mine.map((a: any) => a.why ?? null), n: mine[0]?.n, theirs: theirs.length, wrote: s.entries().length - n0 }; },
    good: (o) => /^refused consent/.test(o.g) && o.same && o.why.length === 1 && o.n === 2 && o.why.every((w: any) => typeof w === "string" && w.length > 0) && o.theirs === 0 && o.wrote === 0 },
  // ---------------- K: look ----------------
  { id: "L8", what: "a refused write still costs its asker rate, as its log entry did, though nothing is appended: with 5 acts a window, after one good set and 4 refused sets a builder's good set is answered rate; refused presence acts, a refused grab of a body and dry runs cost nothing; past the window the good set lands", run(s) { cast(s);
      s.call("olive", "create", { id: "lamp", model: "crate", place: { at: [0, 0] } });
      s.call("vic", "move", { to: [0, 0, 0] }); s.call("bob", "move", { to: [0.5, 0, 0] }); s.call("vic", "consent", { move: false, touch: false });
      s.w().rate = { ...G.RATE_DEFAULT, n: 5 };
      const free = []; for (let i = 0; i < 6; i++) free.push(code(s.call("bob", "body", { to: "vic", kind: "shove" })), code(s.call("bob", "grab", { id: "body:vic" })), code(s.call("bob", "set", { id: "zznothing", component: "label", value: "x", dry: true })));
      const good0 = code(s.call("bob", "set", { id: "lamp", component: "label", value: "a" }) ) ?? "ok";
      const sets = []; for (let i = 0; i < 4; i++) sets.push(code(s.call("bob", "set", { id: "zznothing", component: "label", value: `x${i}` })));
      const good = code(s.call("bob", "set", { id: "lamp", component: "label", value: "b" })) ?? "ok";
      clock.advance(G.RATE_DEFAULT.ms + 1000); const after = code(s.call("bob", "set", { id: "lamp", component: "label", value: "c" })) ?? "ok";
      return { free: [...new Set(free)], good0, sets, good, after }; },
    good: (o) => !o.free.includes("rate") && o.good0 === "ok" && o.sets.every((c: any) => c === "not-found") && o.good === "rate" && o.after === "ok" },
  { id: "L9", what: "a legacy log's refused requests (written before 2026-12-16, any verb, code or salt) are never rewritten: they fold past, history lists the real acts around them and never them, for any viewer, either paging way, at their own seqs, and a bare undo's latest change is never one", run(s) { cast(s);
      s.call("olive", "create", { id: "lamp", model: "crate", place: { at: [0, 0] } });
      s.call("olive", "set", { id: "@world", component: "roles:ivy", value: { role: "builder" } });   // a reader who inspects, with no acts of her own
      const a1 = s.w().append({ kind: "request", actor: "vic", verb: "set", body: { argNames: ["id", "component", "value"], refused: { code: "rights" } } });
      s.call("bob", "set", { id: "lamp", component: "label", value: "b" });
      const a2 = s.w().append({ kind: "request", actor: "bob", verb: "delete", body: { argNames: ["id"], refused: { code: "locked" }, salt: "UWGy2eg11rNn2Sl6urvUTg" } });
      s.call("olive", "set", { id: "lamp", component: "label", value: "c" });
      // the newest request on the log is a legacy refusal: a bare undo's "latest change" is still olive's set, never it
      const a3 = s.w().append({ kind: "request", actor: "mo", verb: "set", body: { argNames: ["id"], refused: { code: "rights" } } });
      const at = [a1, a2, a3], w = s.reopen(), latest = s.call("ivy", "undo", {})?.refused?.reason ?? "", log = w.entries.map((e: any) => JSON.stringify([e.actor, e.kind, e.verb ?? null]));
      const reads = [s.call("olive", "history", { limit: 200 }), s.call("olive", "history", { after: 0, limit: 200 }), s.call("vic", "history", { limit: 200 }), s.call("bob", "history", { limit: 200 })];
      return { at, latest, legacy: at.every((i) => !!w.entries[i]?.body?.refused), fold: F.fold(w.entries).status, label: w.state().entities.lamp?.c?.label,
        listed: reads.map((r: any) => r.entries?.map((e: any) => e.seq) ?? r), same: reads.every((r: any) => r.entries?.every((e: any) => log[e.seq] === JSON.stringify([e.actor, e.kind, e.verb ?? null]))),
        acts: [["bob", a1], ["olive", a2]].every(([who, after]) => reads[0].entries?.some((e: any) => e.actor === who && e.verb === "set" && e.seq > after)) }; },
    good: (o) => o.legacy && o.fold === "ok" && o.label === "c" && o.same && o.acts && /latest change was olive's/.test(o.latest) && o.listed.every((l: any, i: number) => Array.isArray(l) && (i === 2 || l.length) && !o.at.some((a: number) => l.includes(a))) },
  { id: "K1", what: "look: vic sees his own consent gates, and nobody else's (bob's closed gates stay bob's)", run(s) { cast(s);
      s.call("bob", "move", { to: [0, 0, 0] }); s.call("vic", "move", { to: [1, 0, 0] }); s.call("bob", "consent", { move: false, touch: false }); s.call("vic", "consent", { touch: true });
      const L = s.call("vic", "look", {}); const me = L.bodies?.find((b: any) => b.id === "vic"), him = L.bodies?.find((b: any) => b.id === "bob");
      return { me, him }; },
    good: (o) => o.me?.shield?.touch === true && o.me.shield.move === null && !!o.him && !("shield" in o.him) && !/"move"|"touch"|false/.test(JSON.stringify(o.him)) },
  { id: "K2", what: "look: who touches whom is the toucher's and the touched's own: a third person sees none of it", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "roles:ann", value: { role: "basic" } });
      s.call("bob", "move", { to: [0, 0, 0] }); s.call("vic", "move", { to: [0.5, 0, 0] }); s.call("ann", "move", { to: [3, 0, 0] });
      s.call("bob", "consent", { allow: "vic" }); const t = s.call("vic", "reach", { who: "bob", point: "shoulder_l" });
      const seen = (who: string) => s.call(who, "look", {}).bodies?.find((b: any) => b.id === "bob")?.touchedBy ?? [];
      return { t: show(t), bob: seen("bob"), vic: seen("vic"), ann: seen("ann") }; },
    good: (o) => o.t === "ok" && JSON.stringify(o.bob) === '["vic"]' && JSON.stringify(o.vic) === '["vic"]' && JSON.stringify(o.ann) === "[]" },
  // ---------------- O: an edit that would move a seat (scars r8 M1: sitting is consent, standing up is the exit) ----------------
  { id: "O1", what: "bob sits on a chair: the owner's place, set transform and set parent of it all land, and each lets bob go (vacated, standing where he was, told in his inbox and the reply's notes)", run(s) { cast(s);
      seated(s, "olive", { id: "chair", model: "chair", place: { at: [4, 0] } });
      s.call("olive", "create", { id: "rug", model: "crate", place: { at: [9, 0] } });
      const sitThen = (f: () => any) => { s.call("bob", "move", { to: [4, 0, -0.6] }); const sit = s.call("bob", "use", { id: "chair", action: "sit" }); const r = f(); return { sit: sit.ok, r: show(r), seated: !!s.w().presence.occupants?.bob, note: (r.notes ?? []).some((n: any) => n.who === "bob" && n.vacated) }; };
      const pl = sitThen(() => s.call("olive", "place", { id: "chair", at: [4, 0.01] }));
      const tr = sitThen(() => s.call("olive", "set", { id: "chair", component: "transform", value: { pos: [4, 0, 0.02] } }));
      const pa = sitThen(() => s.call("olive", "set", { id: "chair", component: "parent", value: { to: "rug" } }));
      const inbox = s.call("bob", "inbox", {}).messages ?? [];
      return { pl, tr, pa, told: inbox.filter((m: any) => m.type === "vacated" && m.by === "olive").length }; },
    good: (o) => [o.pl, o.tr, o.pa].every((x) => x.sit && x.r === "ok" && !x.seated && x.note) && o.told === 3 },
  { id: "O2", what: "…a motion on the chair, or on the table it hangs from (a parent moves its children), lands and lets bob go the same way", run(s) { cast(s);
      s.call("olive", "create", { id: "table", model: "table", place: { at: [4, 0] } });
      seated(s, "olive", { id: "chair", model: "chair", components: { parent: { to: "table" }, transform: { pos: [0, 0, 1.2] } } });
      s.call("bob", "move", { to: [4, 0, 0.6] }); const sit = s.call("bob", "use", { id: "chair", action: "sit" });
      const m1 = s.call("olive", "set", { id: "chair", component: "motion", value: { type: "spin", axis: [0, 1, 0], speed: 1 } }); const s1 = !!s.w().presence.occupants?.bob;
      s.call("bob", "use", { id: "chair", action: "sit" });
      const m2 = s.call("olive", "set", { id: "table", component: "motion:orbit", value: { type: "orbit", radius: 3, period: 4 } }); const s2 = !!s.w().presence.occupants?.bob;
      return { sit: show(sit), m1: show(m1), m2: show(m2), s1, s2 }; },
    good: (o) => o.sit === "ok" && o.m1 === "ok" && o.m2 === "ok" && !o.s1 && !o.s2 },
  { id: "O3", what: "vic starts the carousel bob sits on (a use of the carousel's own reaction, which writes its motion): it lands and bob stays seated — the seat's own motion is what he sat down for (a swing's push, where a world carries the impulse kind, is the same rule)", run(s) { cast(s);
      const mk = seated(s, "olive", { id: "carousel", model: "chair", components: { transform: { pos: [4, 0, 0] }, reactions: { start: { kind: "set", component: "motion", value: { type: "spin", axis: [0, 1, 0], speed: 0.5 } } } } }); if (!mk.ok) return { mk: show(mk) };
      s.call("bob", "move", { to: [4, 0, -0.6] }); const sit = s.call("bob", "use", { id: "carousel", action: "sit" });
      s.call("vic", "move", { to: [4, 0, -1.5] }); const go = s.call("vic", "use", { id: "carousel", action: "start" });
      return { sit: show(sit), go: show(go), motion: s.w().state().entities.carousel.c.motion?.type, seated: !!s.w().presence.occupants?.bob }; },
    good: (o) => o.sit === "ok" && o.go === "ok" && o.motion === "spin" && o.seated },
  { id: "O4", what: "…bob may move the chair he sits on himself and stays seated, and anyone may edit what doesn't move it (a label) without unseating him", run(s) { cast(s);
      seated(s, "olive", { id: "chair", model: "chair", place: { at: [4, 0] } });
      s.call("bob", "move", { to: [4, 0, -0.6] }); s.call("bob", "use", { id: "chair", action: "sit" });
      const lab = s.call("olive", "set", { id: "chair", component: "label", value: "the good chair" }); const s1 = !!s.w().presence.occupants?.bob;
      const own = s.call("bob", "place", { id: "chair", at: [5, 0] }); const s2 = !!s.w().presence.occupants?.bob;
      return { lab: show(lab), own: show(own), s1, s2 }; },
    good: (o) => o.lab === "ok" && o.own === "ok" && o.s1 && o.s2 },
  { id: "O5", what: "bob stands on a deck: the owner's set transform of the deck lands (a standing body never blocks an edit: a basic-role participant can't freeze a stage)", run(s) { cast(s);
      s.call("olive", "create", { id: "deck", model: "crate", components: { transform: { pos: [8, 0, 0], scale: [3, 0.5, 3] } } });
      s.call("olive", "create", { id: "box", model: "crate", place: { at: [-6, 0] } });
      s.call("bob", "move", { to: [8, 0.3, 0], teleport: true });
      const d = s.call("olive", "set", { id: "deck", component: "transform", value: { pos: [8, 30, 0], scale: [3, 0.5, 3] } });
      const b = s.call("olive", "set", { id: "box", component: "transform", value: { pos: [-6, 0, 2] } });
      return { d: show(d), b: show(b) }; },
    good: (o) => o.d === "ok" && o.b === "ok" },
  { id: "O6", what: "…and the owner's undo of an earlier move of that deck lands too", run(s) { cast(s);
      s.call("olive", "create", { id: "deck", model: "crate", components: { transform: { pos: [8, 0, 0], scale: [3, 0.5, 3] } } });
      const mv = s.call("olive", "set", { id: "deck", component: "transform", value: { pos: [10, 0, 0], scale: [3, 0.5, 3] } });
      s.call("bob", "move", { to: [10, 0.3, 0], teleport: true });
      const u = s.call("olive", "undo", {});
      return { mv: show(mv), u: show(u) }; },
    good: (o) => o.mv === "ok" && o.u === "ok" },
  { id: "O7", what: "bob and vic sit on a two-seat bench: the owner's move of it lets BOTH go, not just the first occupant found (holes r8 M2)", run(s) { cast(s);
      const BENCH: [string, number[]][] = [["a", [-0.5, 0.45, 0]], ["b", [0.5, 0.45, 0]]];
      seated(s, "olive", { id: "bench", model: "chair", place: { at: [4, 0] } }, BENCH);
      s.call("bob", "move", { to: [3.6, 0, -0.6] }); const b = s.call("bob", "use", { id: "bench", action: "sit" });
      s.call("vic", "move", { to: [4.4, 0, -0.6] }); const v = s.call("vic", "use", { id: "bench", action: "sit" });
      const both = Object.keys(s.w().presence.occupants ?? {}).sort().join(",");
      const r = s.call("olive", "set", { id: "bench", component: "transform", value: { pos: [4, 40, 0] } });
      const unseated = (r.notes ?? []).filter((n: any) => n.vacated).map((n: any) => n.who).sort().join(",");
      return { b: show(b), v: show(v), both, r: show(r), left: Object.keys(s.w().presence.occupants ?? {}).join(","), unseated }; },
    good: (o) => o.b === "ok" && o.v === "ok" && o.both === "bob,vic" && o.r === "ok" && o.left === "" && o.unseated === "bob,vic" },
  { id: "O8", what: "a reaction on ANOTHER thing that moves the seat (a reset button across the room sending the chair home) is someone else's edit: it lands and lets the occupant go", run(s) { cast(s);
      seated(s, "olive", { id: "chair", model: "chair", components: { home: { pos: [4, 0, 0] } }, place: { at: [6, 0] } });
      s.call("olive", "create", { id: "button", model: "crate", components: { reactions: { reset: { kind: "reset", targets: ["chair"] } } }, place: { at: [-6, 0] } });
      s.call("bob", "move", { to: [6, 0, -0.6] }); const sit = s.call("bob", "use", { id: "chair", action: "sit" });
      s.call("vic", "move", { to: [-6, 0, -1] }); const r = s.call("vic", "use", { id: "button", action: "reset" });
      return { sit: show(sit), r: show(r), at: s.w().state().entities.chair.c.transform?.pos, seated: !!s.w().presence.occupants?.bob }; },
    good: (o) => o.sit === "ok" && o.r === "ok" && o.at?.[0] === 4 && !o.seated },
  // ---------------- Q: purge vs readback ----------------
  { id: "Q1", what: "an owner named the engine's version; its cause act's body is purged (in memory, and as the stored {commitment} stub): the server never restamps it", run(s) { cast(s);
      const OLD = "eidosim@0.9.0";   // a version this server doesn't carry, of an engine it does: restampable unless the owner chose it
      const set = s.call("olive", "set", { id: "@world", component: "physics-engine", value: { engine: OLD } });
      const requestSeq = s.entries().findLastIndex((e: any) => e.kind === "request" && e.verb === "set");
      const w = s.w(); clock.advance(100); w.append({ kind: "redaction", actor: "system", body: { values: [{ seq: requestSeq }] } });
      s.reopen(); s.call("olive", "look", {});
      const restamp1 = s.entries().filter((e: any) => e.verb === "restamp-engine").length;
      const w2 = s.reopen(); w2.entries[requestSeq].body = { commitment: "0".repeat(64) }; s.call("olive", "look", {});
      const restamp2 = s.entries().filter((e: any) => e.verb === "restamp-engine").length;
      const spec = s.w().state().entities["@world"].c["physics-engine"];
      return { set: show(set), restamp1, restamp2, engine: spec.engine }; },
    good: (o) => o.set === "ok" && o.restamp1 === 0 && o.restamp2 === 0 && o.engine === "eidosim@0.9.0" },
  { id: "Q2", what: "a thing a use handler wrote is its author's (creatorOf.rights); with the use act's body purged the rights are unknown (null), never the participant who pulled the lever", run(s) { cast(s);
      s.call("bob", "create", { id: "lamp", model: "crate", components: { reactions: { on: { kind: "set", component: "t/lit", value: { on: true } } } }, place: { at: [0, 0] } });
      const u = s.call("vic", "use", { id: "lamp", action: "on" });
      const before = D.creatorOf(s.w(), "lamp", "t/lit")?.rights;
      const useSeq = s.entries().findLastIndex((e: any) => e.kind === "request" && e.verb === "use");
      const w = s.reopen(); w.entries[useSeq].body = { commitment: "0".repeat(64) };
      const stub = D.creatorOf(w, "lamp", "t/lit");
      const w2 = s.reopen(); clock.advance(100); w2.append({ kind: "redaction", actor: "system", body: { values: [{ seq: useSeq }] } });
      const idx = D.creatorOf(s.w(), "lamp", "t/lit");
      return { u: show(u), before, stub: stub ? stub.rights : "none", idx: idx ? idx.rights : "none" }; },
    good: (o) => o.u === "ok" && o.before === "bob" && o.stub === null && o.idx === null },
  { id: "Q3", what: "undo after an undo's body is purged: no crash, and the chain reads the purged undo as unknown, the same way the index does: a world whose undo is purged by the redaction index and one whose undo body is a stub on reload answer the next undo alike and leave the lamp alike", run() {
      const one = (stubbed: boolean) => { const s = session(); cast(s);
        const mk = s.call("bob", "create", { id: "lamp", model: "crate", place: { at: [0, 0] } });
        const set = s.call("bob", "set", { id: "lamp", component: "label", value: "one" });
        const u1 = s.call("bob", "undo", {}); const uSeq = s.entries().findLastIndex((e: any) => e.kind === "request" && e.verb === "undo");
        const w = s.w(); clock.advance(100);
        if (stubbed) s.reopen().entries[uSeq].body = { commitment: "0".repeat(64) }; else w.append({ kind: "redaction", actor: "system", body: { values: [{ seq: uSeq }] } });
        const u2 = s.call("bob", "undo", {});
        return { mk: show(mk), set: show(set), u1: show(u1), u2: show(u2), label: s.w().state().entities.lamp?.c.label ?? null, readback: D.readback ? D.readback(s.w(), uSeq) : "absent" }; };
      return { mem: one(false), stub: one(true) }; },
    good: (o) => [o.mem, o.stub].every((x) => x.mk === "ok" && x.set === "ok" && x.u1 === "ok" && !/CRASH/.test(x.u2) && x.readback === null) && o.mem.u2 === o.stub.u2 && o.mem.label === o.stub.label },
  // ---------------- G: refusal codes ----------------
  { id: "G1", what: "every code the authority refuses with is registered (REFUSAL_CODES: code, meaning, when), every registered code not marked reserved is used, and no request in this suite met an unregistered one", run: () => ({}), good: () => false },
  // ---------------- V: verbs ----------------
  { id: "V1", what: "every verb the authority answers has a VERBSPEC row (names and types; help is generated from it)", run() {
      const names = D.VERB_NAMES ?? []; const V = (globalThis as any).__VS?.VERBSPEC ?? {};
      return { n: names.length, rowless: names.filter((v: string) => !V[v]), extra: Object.keys(V).filter((v) => !names.includes(v) && v !== "*") }; },
    // the floor catches an empty or broken verb list, not a count
    good: (o) => o.n >= 40 && !o.rowless.length && !o.extra.length },
  // ---------------- X: the spec, the registry, the ladder ----------------
  { id: "X1", what: "checkpoint: the name is reserved (gov.py refuses it by name), PROTOCOL §2 pins no unexercised shape", run() {
      const spec = read("spec/PROTOCOL.md"), gov = read("spec/conformance/gov.py");
      return { oldShape: spec.includes("`body {at: <seq>, head, digest}`"), reserved: /`checkpoint`\s+field[\s\S]{0,200}name is\s+reserved/.test(spec), gov: /RESERVED_GOV = \{"checkpoint"\}/.test(gov) && gov.includes('"checkpoint is reserved"') }; },
    good: (o) => !o.oldShape && o.reserved && o.gov },
  { id: "X2", what: "readback: PROTOCOL §1 names where the authority reads old acts and that a purged one is unknown; READBACK lists each reader with its unknown rule", run() {
      const spec = read("spec/PROTOCOL.md"); const RB = (globalThis as any).__VC?.READBACK ?? {};
      return { para: /\*\*Where the authority reads old requests \(readback\)\.\*\*/.test(spec) && /treats a redacted body as \*\*unknown\*\*/.test(spec),
        purge12: /request body the authority reads back, §1, may be redacted/.test(spec), rows: Object.keys(RB), whole: Object.values(RB).every((r: any) => r.fields?.length && r.where && r.unknown) }; },
    good: (o) => o.para && o.purge12 && ["request:undo", "request:use", "request:script", "request:*", "physics:launch"].every((k) => o.rows.includes(k)) && o.whole },
  { id: "X3", what: "avatars (house markup D, #260 10-20): the spec keeps only the bone (every write to a body goes through the one request path, and the body's owner decides), under its own heading, no 'sealed'; the guard rails (owner stamped at wear, one predicate, every path, the grant, the wearer's log) are direction in docs/design/AVATAR-DIRECTION.md; the precedence ladder between a world and the person in the body is in neither", run() {
      const spec = read("spec/PROTOCOL.md"); const sec = spec.slice(spec.indexOf("### Body ownership (avatars)"), spec.indexOf("\n## 8. ")); const dir = read("docs/design/AVATAR-DIRECTION.md");
      return { bone: /\*\*every write to a body goes\s+through the one request path, and the body's owner decides\*\*/.test(sec), noRules: !/\*\*B[1-6]\./.test(sec), pointer: sec.includes("docs/design/AVATAR-DIRECTION.md"), sealed: !/sealed/i.test(sec),
        moved: ["B1.", "B2.", "B3.", "B5.", "B6."].filter((x) => !dir.includes(`**${x}`)), stamped: /stamped by the authority at wear/.test(dir) && /MUST NOT be derived from the log's history/.test(dir), grant: dir.includes("`edit-grant:<identity> {until?,"),
        wearer: /stored in the wearer's log, never the world's/.test(dir), ladder: spec.includes("consent > body owner and grantees > world") || dir.includes("consent > body owner and grantees > world"), b4out: /\*\*B4 [\s\S]{0,120}?taken out\*\*/.test(dir) }; },
    good: (o) => o.bone && o.noRules && o.pointer && o.sealed && !o.moved.length && o.stamped && o.grant && o.wearer && !o.ladder && o.b4out },
  { id: "X4", what: "the names the guard rails use are held: body-owner, edit-grant, avatar-deny reserved in the registry; the request arrive {wearing} refused as reserved; the refusal code body registered", async run(s) { cast(s);
      const CS = await import(TREE + "shared/protocol/component-spec.js"); const VS = (globalThis as any).__VS; const RC = (globalThis as any).__REG?.REFUSAL_CODES ?? {};
      const arrive = s.call("vic", "arrive", { wearing: { avatar: "x", hash: "sha256:" + "0".repeat(64) } });
      const squat = s.call("olive", "set", { id: "@world", component: "avatar-deny", value: { ids: ["u-x"] } });
      return { comps: ["body-owner", "edit-grant", "avatar-deny"].map((n) => CS.statusOf?.(n) ?? null), arrive: code(arrive), wearing: !!VS?.RESERVED_VERBS?.arrive?.args?.wearing, body: !!RC.body?.reserved, squat: code(squat) }; },
    good: (o) => JSON.stringify(o.comps) === '["reserved","reserved","reserved"]' && o.arrive === "reserved" && o.wearing && o.body && o.squat === "reserved" },
  { id: "X5", what: "COMPONENT-LADDER: anything needing its own transform, lock, rights, refs or children is a child entity, not a key suffix", run() {
      return { rule: read("docs/contributing/COMPONENT-LADDER.md").includes("**anything that needs its own transform, lock, rights, references or children is a child entity, not a key suffix.**") }; },
    good: (o) => o.rule },
  { id: "X6", what: "PROTOCOL §7 and §8 say what a refused act and a script act keep: a refused act appends nothing; presence reads as counts, body effects without consent", run() {
      const spec = read("spec/PROTOCOL.md");
      return { refused: /A refused request is answered to its asker and nothing is appended/.test(spec),
        oldRefused: spec.includes("(`{code, reason, fix}`) and nothing else is written"), reads: /never who was near or what anyone\s+is called/.test(spec), look: /`look` shows each viewer their own gates/.test(spec) }; },
    good: (o) => o.refused && !o.oldRefused && o.reads && o.look },
];
// G1 (static): scan the files the authority's refusals come from, then the registry; built after the cases list so the
// scan reads the TREE under test (a mutant's copy)
{
  const g = cases.find((c) => c.id === "G1")!;
  g.run = () => {
    const REG = (globalThis as any).__REG; if (!REG?.REFUSAL_CODES) return { reg: false };
    const files = ["shared/protocol/authority.js", ...fs.readdirSync(path.join(TREE, "shared/protocol/authority")).map((f) => `shared/protocol/authority/${f}`),
      ...REG.REFUSAL_SOURCES];
    const used = new Map<string, string>(); const dynamic: string[] = [];
    for (const f of files) { const src = read(f);
      for (const m of src.matchAll(/\brefuse\((["'`])([a-z0-9'-]+?)\1/g)) used.set(m[2], f);   // any quote (#453); a code may hold an apostrophe
      for (const m of src.matchAll(/\bcode: (["'`])([a-z0-9'-]+?)\1/g)) used.set(m[2], f);
      for (const m of src.matchAll(/\brefuse\(([a-zA-Z_][\w.?]*)[,)]/g)) if (f.endsWith("authority.js") || f.startsWith("shared/protocol/authority/")) dynamic.push(m[1]); }
    const reg = new Set(Object.keys(REG.REFUSAL_CODES));
    const missing = [...used.keys()].filter((c) => !reg.has(c) && !REG.NOT_REFUSALS.includes(c));
    const unused = [...reg].filter((c) => !used.has(c) && !REG.REFUSAL_CODES[c].reserved);
    const badRow = Object.entries(REG.REFUSAL_CODES).filter(([, r]: any) => !(typeof r?.meaning === "string" && r.meaning && typeof r?.when === "string" && r.when)).map(([k]) => k);
    const dynUnknown = [...new Set(dynamic)].filter((d) => !REG.DYNAMIC_REFUSALS.includes(d));
    return { reg: true, missing, unused, badRow, dynUnknown, n: reg.size, unseen: [...D.unregisteredCodes?.() ?? ["(no runtime hook)"]] };
  };
  g.good = (o) => o.reg && !o.missing.length && !o.unused.length && !o.badRow.length && !o.dynUnknown.length && o.n >= 100 && !o.unseen.length;
}

const SUITE = suite("scars-check", { cap: 900 });
try { (globalThis as any).__REG = await import(TREE + "shared/protocol/refusal-codes.js"); } catch { /* G1 says so */ }
(globalThis as any).__VS = await import(TREE + "shared/protocol/verb-spec.js");
(globalThis as any).__VC = await import(TREE + "shared/protocol/verb-classes.js");
for (const c of [...cases.filter((x) => x.id !== "G1"), ...cases.filter((x) => x.id === "G1")]) {   // G1 last: it reads what every other row met
  if (ONLY && !ONLY.includes(c.id)) continue;
  let o: any; try { o = await c.run(session()); } catch (e) { o = { threw: String(e?.stack ?? e).slice(0, 600) }; }
  let good = false; try { good = !o?.threw && !!c.good(o); } catch { good = false; }
  SUITE.ok(good, `${c.id} ${c.what}`, o);
}
SUITE.done();

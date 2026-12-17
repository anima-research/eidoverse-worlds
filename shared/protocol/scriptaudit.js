// shared/protocol/scriptaudit.js — a READER's view of behaviour results. It needs only the
// log, the fold, the source blobs and the sandbox: never the authority. For every `script:<id>` act (verb `script`) it checks
//   sponsor — the act's `sponsor` / `sponsorAt` equal the sponsor view of `script:<name>` at that point (PROTOCOL §8:
//             whose rights admitted the LATEST write to the key in its current life, a pause-only one aside). An authority that names someone else is caught.
//   depth   — the number of behaviour acts in its cause chain, recomputed here, and the limit (8 by default).
//   seed    — seed = H(world ‖ act seq ‖ entity/script key).
//   re-run  — fold to `head`, load `src`, re-run with the recorded event, ts (the frozen clock), seed, presence reads and counted limits,
//             drop no-ops (scriptrules.elide, the authority's own rule), and compare with the change entry the act caused and
//             with its says. An authority that altered one op, or a script whose result depended on anything else, is caught.
//   reads   — an act records what its presence reads ASKED and how much came back ({near: [{r, n}], count, names: k}), never
//             who: the read record carries no ids or names (a script that says or writes one logs it as its output). So a re-run answers each
//             near() with n opaque stand-ins and each name() with null. The reads are inputs the auditor can't replay, and
//             it treats them so: (1) the re-run must ask the SAME reads (radii, counts, how many names) — a different shape
//             is flagged `reads`; (2) when the re-run's writes and says equal the logged ones, the act is verified: a re-run
//             with stand-ins matched the log (not proof the result is the same whoever was there); (3) when they differ and the act read who was near or what someone
//             is called, the act is `skipped` with that reason, never flagged and never counted verified. An act with no
//             such reads that differs is still flagged `rerun`. Soundness: everything but the identities is still checked
//             (sponsor, depth, seed, src, the read shape); but an act that read who was near and differs is skipped even
//             when its result didn't depend on them, so a forged write in such an act is never flagged: tampering
//             there goes undetected, and no flag is not proof of none.
//   arrivals — an `enter` / `leave` activation (and a `grab` / `release` whose event names no `by`) records no
//             identity: the script heard `by` live, the act keeps neither a trigger actor nor event.by. A re-run gets a
//             stand-in identity; a result that doesn't depend on who
//             came is verified. One that differs from the log is re-run again with a SECOND stand-in of another shape (a
//             minted-shaped one, then one of another valid shape), and each part that differs from the log (writes, says,
//             world.use calls, body effects) is judged on its own: a part the two re-runs agree on is flagged `rerun-anon`
//             (never `rerun`: two inputs can't prove a result is the same for every identity, so it is a mismatch to look at,
//             not proof of a forgery); the act is `skipped` only when no differing part is agreed on.
// Replay of the WORLD never runs code (PROTOCOL §8); this re-run is an optional audit view.
import { fold, opsOf, cascadeOf, jcs, redactedBodies } from "./fold.js";
import { COUNTED, COUNTED_BY_API, ENGINE, elide, seedOf, stampMotions, stampRoots } from "./scriptrules.js";
import { KNOWN_FEATURES, OBJECT_ROOTS, declaredBefore, featureDecision } from "./features.js";
import { canonRoles } from "./old-roles.js";
import { effectiveOf, isOwner } from "./roles.js";

const isKinded = (e) => e && typeof e === "object" && typeof e.kind === "string";
const isScriptActor = (a) => typeof a === "string" && a.startsWith("script:");
const quiet = (e) => { try { return opsOf(e); } catch { return []; } };
// a purged cause act (§12: its body is the {commitment} stub, or a purge entry names it) says nothing about whose rights admitted
// it: unknown (null), as the authority's entryBy reads it (READBACK) — never its actor, which would be the participant's
const stub = (b) => !!b && typeof b === "object" && Object.keys(b).length > 0 && Object.keys(b).every((k) => k === "commitment" || k === "salt");
const PURGED_OF = new WeakMap();
function by(L, seq) { const e = L[seq], c = L[e.cause];
  if (isKinded(c) && c.kind === "request") { let P = PURGED_OF.get(L); if (!P) PURGED_OF.set(L, (P = redactedBodies(L)));
    if (P.has(e.cause) || stub(c.body)) return { seq, rights: null }; }
  const rights = isKinded(c) && c.kind === "request" ? (c.body?.capability?.author || (isScriptActor(c.actor) && c.body?.sponsor) || c.actor) : e.actor;
  return { seq, rights }; }
/** creator of (id, comp) as of seq `upto` (inclusive): { seq, rights } or null */
export function creatorAt(L, id, comp, upto) {
  let found = null, restored = false;
  for (let i = upto; i >= 0; i--) { const e = L[i]; if (!isKinded(e) || e.kind !== "change") continue; const ops = quiet(e); const fu = cascadeOf(e);
    for (let k = ops.length - 1; k >= 0; k--) { const o = ops[k]; if (o.id !== id) continue;
      if (o.op === "set" && fu.has(k)) { if (o.comp === comp) restored = true; continue; }
      if (o.op === "delete" && fu.has(k) && restored && (o.comp === comp || o.comp === undefined)) { restored = false; continue; }
      if (o.op === "set" && o.comp === comp) { found = i; restored = false; }
      else if ((o.op === "delete" && (o.comp === comp || o.comp === undefined)) || o.op === "create") return found === null ? null : by(L, found); } }
  return found === null ? null : by(L, found);
}
/** sponsor of script key (id, comp) as of seq `upto`: the latest write to it in its current life that changed more than
 *  `paused` (pausing adopts nothing). The authority's own rule (authority/scripts.js sponsorOf). */
export function sponsorAt(L, id, comp, upto) {
  if (!creatorAt(L, id, comp, upto)) return null;
  const W = [];
  let restored = false;
  scan: for (let i = upto; i >= 0; i--) { const e = L[i]; if (!isKinded(e) || e.kind !== "change") continue; const ops = quiet(e); const fu = cascadeOf(e);
    for (let k = ops.length - 1; k >= 0; k--) { const o = ops[k]; if (o.id !== id) continue;
      if (o.op === "set" && fu.has(k)) { if (o.comp === comp) restored = true; continue; }
      if (o.op === "delete" && fu.has(k) && restored && (o.comp === comp || o.comp === undefined)) { restored = false; continue; }
      if (o.op === "set" && o.comp === comp) { restored = false; W.push({ seq: i, value: o.value }); }
      else if (o.op === "create" || (o.op === "delete" && (o.comp === comp || o.comp === undefined))) break scan; } }
  const unp = (v) => { if (!v || typeof v !== "object" || Array.isArray(v)) return v; const { paused, ...rest } = v; return rest; };
  for (let k = 0; k < W.length; k++) if (k === W.length - 1 || W[k].value === undefined || W[k + 1].value === undefined || jcs(unp(W[k].value)) !== jcs(unp(W[k + 1].value))) return by(L, W[k].seq);
  return null;
}
export function depthOf(L, seq) { let n = 0, e = L[seq], g = 0; while (isKinded(e) && isScriptActor(e.actor) && g++ < 10000) { if (e.kind === "request" && e.verb === "script") n++; e = L[e.cause]; } return n; }
const norm = (ops) => jcs(ops.map(({ op, id, comp, value }) => ({ op, id, ...(comp !== undefined ? { comp } : {}), ...(value !== undefined ? { value: op === "set" ? canonRoles(id, comp, value) : value } : {}) })));   // a set as the gate writes it (an old member is basic)

const readShape = (r) => ({ near: (r?.near ?? []).map((x) => [x.r, Array.isArray(x.ids) ? x.ids.length : x.n]), count: r?.count ?? [], names: Array.isArray(r?.names) ? r.names.length : r?.names ?? 0 });
// Two stand-ins of different SHAPES: a minted-shaped one (u- and 20 lowercase, as the directory mints) and
// one of another valid shape (a short lowercase name, no u-: an imported name, another server's id). Both are valid
// identities (§3.1) and nobody's, and neither says what holds it (§6a rule 2), so a script that treats ids of one shape
// differently, or reads an identity's length or prefix, answers differently for the two and is listed as not re-runnable.
export const ARRIVAL_STAND_IN = "u-" + "a".repeat(20);
export const ARRIVAL_STAND_IN_2 = "zq-stand-in";
const whoReads = (r) => (r?.near ?? []).some((x) => !Array.isArray(x.ids) && x.n > 0) || (typeof r?.names === "number" && r.names > 0);
const WHO_WHY = "its result depends on who was near or what someone is called, which the act doesn't record (only how many): it can't be re-run to the same result";
// a re-run runs under the act's counted limits: its api's frozen row (scriptrules COUNTED_BY_API) with what its `limits` names
// over it, never this auditor's live LIMITS, and with only a hang backstop of time (a stop by the auditor's own host is never
// evidence). A recorded limit past this auditor's ceiling (`ceiling` × its api's row) isn't run: the act is skipped, so a log
// can't make its auditor spin or swell. Nor is one that isn't a positive whole number.
export const AUDIT_CEILING = 10;
function rerunLimits(b, ceiling) {
  const api = b.api ?? 1, row = Object.hasOwn(COUNTED_BY_API, api) ? COUNTED_BY_API[api] : null, rec = b.limits;
  if (!row) return { why: `api ${api} has no frozen limits here, so this auditor can't tell what it ran under` };
  if (rec !== undefined && (!rec || typeof rec !== "object" || Array.isArray(rec))) return { why: "its `limits` isn't an object" };
  const out = { ...row };
  for (const k of COUNTED) { if (!rec || !Object.hasOwn(rec, k)) continue; const n = rec[k];
    if (!Number.isSafeInteger(n) || n <= 0) return { why: `its limits.${k} isn't a positive whole number` };
    if (n > ceiling * row[k]) return { why: `its limits.${k} (${n}) is past this auditor's ceiling (${ceiling * row[k]}): not re-run` };
    out[k] = n; }
  return { limits: out };
}
const HOST_STOPS = new Set(["time", "unavailable", "sandbox"]);
/**
 * @param {any[]} L the log (readLog's entries)
 * @param {(h: string) => any} getBlob
 * @param {{run?: Function, depth?: number, engine?: string, ceiling?: number}} opts run = the sandbox's runScript (omit to skip re-runs);
 *   engine = the build run is; ceiling = the most a recorded limit may be, × its api's row (AUDIT_CEILING)
 */
export function auditScripts(L, getBlob, { run = null, depth: maxD = 8, engine = ENGINE, ceiling = AUDIT_CEILING } = {}) {
  const FD = featureDecision(L, KNOWN_FEATURES);   // the log's feature declarations, read once
  const flags = [], skipped = []; let acts = 0, maxDepth = 0, reran = 0;
  L.forEach((a, seq) => {
    if (!isKinded(a) || a.kind !== "request" || !isScriptActor(a.actor) || a.verb !== "script") return; acts++;
    const id = a.actor.slice("script:".length), b = a.body ?? {};
    const c = sponsorAt(L, id, b.script, seq - 1);
    if (!c || c.rights !== b.sponsor || c.seq !== b.sponsorAt) flags.push({ seq, check: "sponsor", claimed: { sponsor: b.sponsor, sponsorAt: b.sponsorAt }, view: c });
    const d = depthOf(L, seq); maxDepth = Math.max(maxDepth, d);
    if (d !== b.depth) flags.push({ seq, check: "depth", claimed: b.depth, view: d });
    if (d > maxD) flags.push({ seq, check: "depth-limit", view: d });
    if (seedOf(a.world, seq, `${id}/${b.script}`) !== b.seed) flags.push({ seq, check: "seed", why: "seed isn't H(world, act seq, script key)" });
    if (!run) return;
    if (b.on === "say" && b.private === true) {
      // S7 (#67): prevent a dishonest host from forging a public act as private: reject any trigger fields, verify src at
      // seq-1, and require the sponsor to hold active readChat at seq-1 (dropping expired timed grants as WorldLog.may does).
      if (b.trigger !== undefined || b.event?.by !== undefined || b.event?.seq !== undefined) {
        flags.push({ seq, check: "private-trigger", why: "a private booth script act must not carry trigger/event.by/event.seq" });
        return;
      }
      const stPrev = fold(L, { until: seq - 1 });
      const vPrev = stPrev.entities[id]?.c[b.script];
      if (!vPrev || vPrev.src !== b.src) { flags.push({ seq, check: "src", claimed: b.src, view: vPrev?.src ?? null }); return; }
      const rawWc = stPrev.entities["@world"]?.c ?? {};
      // Expiry is compared against the act's recorded `ts` (log time; live WorldLog.may checks wall-clock Date.now(), so a
      // grant expiring at the exact sub-millisecond boundary between live check and log write can differ by <1 ms).
      const actTs = Number.isSafeInteger(a.ts) ? a.ts : Infinity;
      const wc = Object.fromEntries(Object.entries(rawWc).filter(([k, g]) =>
        !(k.startsWith("roles:") && g && typeof g === "object" && Number.isSafeInteger(g.until) && g.until <= actTs)));
      const owners = Object.keys(wc).some((k) => k.startsWith("roles:") && isOwner(wc[k]));
      if (!effectiveOf(wc, b.sponsor, { owners }).can.readChat) {
        flags.push({ seq, check: "private-sponsor", why: "a private booth script act requires a sponsor holding active readChat at seq-1" });
        return;
      }
      skipped.push({ seq, why: "triggered by a say inside a privacy booth, which the act withholds: it can't be re-run" });
      return;
    }
    const st = fold(L, { until: b.seq }); const v = st.entities[id]?.c[b.script];
    if (!v || v.src !== b.src) { flags.push({ seq, check: "src", claimed: b.src, view: v?.src ?? null }); return; }
    let blob; try { blob = getBlob(b.src); } catch { flags.push({ seq, check: "src", why: "the source blob is missing" }); return; }
    const trig = Number.isInteger(b.trigger?.seq) ? L[b.trigger.seq] : null; const event = { ...b.event };
    if (b.on === "say") { if (!isKinded(trig) || typeof trig.body?.text !== "string") { flags.push({ seq, check: "input", why: "the say it heard is gone (purged?): it can't be re-run" }); return; }
      event.text = trig.body.text; if (trig.body.to !== undefined) event.to = trig.body.to; }
    if (b.on === "use" && isKinded(trig) && trig.body?.args?.args !== undefined) event.args = trig.body.args.args;
    const anonWho = ["enter", "leave", "grab", "release"].includes(b.on) && event.by === undefined; if (anonWho) event.by = ARRIVAL_STAND_IN;
    const lim = rerunLimits(b, ceiling); if (!lim.limits) { skipped.push({ seq, why: lim.why }); return; }
    const rerun = (ev) => run({ text: blob.text, self: id, key: b.script, event: ev, knobs: v.knobs ?? {}, now: a.ts, seed: b.seed, api: b.api ?? 1, st, reads: b.reads ?? { near: [], count: [], names: 0 }, limits: { ...lim.limits, wallMs: 10000 } });
    const res = rerun(event);
    const named = typeof b.reads?.names === "number" && b.reads.names > 0;
    if (!res.ok) { if (named) skipped.push({ seq, why: WHO_WHY });
      else if (HOST_STOPS.has(res.code)) skipped.push({ seq, why: `the re-run was stopped by this auditor's host (${res.code}): a timed stop says nothing about the act` });
      else if (b.engine !== engine) skipped.push({ seq, why: `the act ran on ${b.engine ?? "an unrecorded engine"} and this re-run on ${engine}, where a counted limit can fall elsewhere (${res.code})` });
      else flags.push({ seq, check: "rerun", why: `the re-run failed: ${res.code}: ${res.why}` }); return; }
    if (jcs(readShape(res.reads)) !== jcs(readShape(b.reads))) { if (named && readShape(res.reads).names > 0) { skipped.push({ seq, why: WHO_WHY }); return; }
      flags.push({ seq, check: "reads", why: "the re-run asked different presence reads than the act records", want: readShape(res.reads), got: readShape(b.reads) }); return; }
    const roots = declaredBefore(FD, OBJECT_ROOTS, seq);   // as the authority stamped them (scriptrules stampRoots)
    const want = elide(st, stampMotions(st, stampRoots(res.ops, roots), a.ts));
    const outs = []; for (let i = seq + 1; i < L.length; i++) if (isKinded(L[i]) && L[i].cause === seq) outs.push(L[i]);
    const state = outs.find((e) => e.kind === "change");
    const got = state ? quiet(state) : [];
    const says = outs.filter((e) => e.kind === "say").map((e) => e.body?.text);
    const sameW = norm(want) === norm(got), sameS = jcs(says) === jcs(res.says), sameU = jcs(res.uses ?? []) === jcs(b.uses ?? []);
    const bodiesOf = (r) => jcs((r.bodies ?? []).map((x) => ({ kind: x.kind, to: `body:${x.to}` }))), sameB = bodiesOf(res) === jcs(b.bodies ?? []);
    if (sameW && sameS && sameU && sameB) { reran++; return; }
    if (whoReads(b.reads)) { skipped.push({ seq, why: WHO_WHY }); return; }
    if (anonWho) { const r2 = rerun({ ...event, by: ARRIVAL_STAND_IN_2 });
      const parts = !r2.ok || jcs(readShape(r2.reads)) !== jcs(readShape(res.reads)) ? [] : [[!sameW, "writes", norm(elide(st, stampMotions(st, stampRoots(r2.ops, roots), a.ts))) === norm(want)], [!sameS, "says", jcs(r2.says) === jcs(res.says)],
        [!sameU, "world.use calls", jcs(r2.uses ?? []) === jcs(res.uses ?? [])], [!sameB, "body effects", bodiesOf(r2) === bodiesOf(res)]].filter(([differs, , agree]) => differs && agree).map(([, name]) => name);
      if (!parts.length) { skipped.push({ seq, why: "its result depends on who arrived or left, which the act doesn't record: it can't be re-run to the same result" }); return; }
      flags.push({ seq, check: "rerun-anon", why: `the re-run's ${parts.join(" and ")} differ from the log; it can't know who arrived or left (two stand-ins of different shapes agreed on ${parts.length > 1 ? "them" : "it"}), so this is a mismatch to look at, not proof of a forgery`, ...(parts.includes("writes") ? { want: want.length, got: got.length, at: state ? L.indexOf(state) : null } : {}) }); return; }
    if (!sameU) { flags.push({ seq, check: "rerun-use", why: "the re-run's world.use calls differ from the act's" }); return; }
    if (!sameB) flags.push({ seq, check: "rerun-body", why: "the re-run's body effects differ from the act's" });
    if (!sameW) flags.push({ seq, check: "rerun", why: "the re-run's writes differ from the logged batch", want: want.length, got: got.length, at: state ? L.indexOf(state) : null });
    if (!sameS) flags.push({ seq, check: "rerun-say", why: "the re-run's says differ from the logged ones" });
  });
  return { acts, reran, skipped, maxDepth, flags };
}

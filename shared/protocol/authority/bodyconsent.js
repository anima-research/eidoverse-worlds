import * as C from "../consent.js";
import { worldToBodyLocal } from "../../rot.js";
import { clampBodyScale } from "../../presencewire.js";
import { canonicalLimb } from "../../reachwire.js";
import { REACH, BODY_REACH, bodyRangeOf } from "../physconst.js";
import { r3 } from "../round.js";
import { UP } from "./ctx.js";
import { refuse } from "./refuse.js";
import { isScriptActor } from "./rights.js";
const body = (...a) => UP.body(...a);
const dist = (...a) => UP.dist(...a);
const gripPoint = (...a) => UP.gripPoint(...a);

/** The refused tries on a body, for its owner to read (bare `consent`) and never pushed to them: one row per asker (guests
 *  pooled, as coolKey) and class, counted, `why` the latest cause, TRIED_MAX rows per body, read back for TRIED_AGE_MS (PROTOCOL §5).
 *  Past the cap the oldest row from someone the body blocks goes first, so blocked askers never push out open rows. */
const TRIED_MAX = 32, TRIED_AGE_MS = 86400000;
function logTry(w, from, to, cls, now, why) { const P = w.presence, who = coolKey(w, from), L = ((P.tried ??= Object.create(null))[to] ??= []);
  const i = L.findIndex((r) => r.from === who && r.cls === cls), old = i >= 0 ? L.splice(i, 1)[0] : null;
  const r = old && now - old.last < TRIED_AGE_MS ? old : { from: who, cls, n: 0, first: now };   // an aged-out row starts over
  r.why = why; r.n++; r.last = now; L.push(r);
  if (L.length > TRIED_MAX) { const shut = C.tableOf(w.presence, to).block, i = L.findIndex((x) => shut.includes(x.from)); L.splice(Math.max(i, 0), 1); } }
/** at most one note per key per REACH_NOTE_MS: what a refusal says and records is rate-limited, never the decision */
function noteOnce(P, key, now) { const n = (P.reachNotes ??= {});
  for (const [k, t] of Object.entries(n)) if (now - t >= C.REACH_NOTE_MS) delete n[k];
  if (n[key] > now - C.REACH_NOTE_MS) return false; n[key] = now; return true; }
const inboxPush = (P, who, m) => { const n = ((P.inboxN ??= {})[who] ?? 0) + 1; P.inboxN[who] = n; const q = (P.inbox ??= {})[who] ??= []; q.push({ ...m, n }); if (q.length > 200) q.shift(); };
const bodyRef = (x) => (typeof x === "string" ? x.replace(/^body:/, "") : x);
/** Repeated refusals (5 of a class from 3+ people in 5 min, or 10 at one person in 10 min) write one auto-cooldown row for
 *  moderators per 10 min. Nothing else: no decision and no answer changes. Guests count as one: their id is per connection. */
const coolKey = (w, from) => (w.kindOf?.(from) === "anon" ? "guests" : from);
function noteRefusal(w, from, to, cls, now) { const P = w.presence, who = coolKey(w, from);
  (P.refusals ??= []).push({ ts: now, from: who, to, cls }); P.refusals = P.refusals.filter((r) => now - r.ts < 600000);
  const mine = P.refusals.filter((r) => r.from === who && r.cls === cls), recent = mine.filter((r) => now - r.ts < 300000);
  const people = new Set(recent.flatMap((r) => [].concat(r.to))).size, at = (t) => mine.filter((r) => [].concat(r.to).includes(t)).length;
  const hit = [].concat(to).reduce((a, t) => (at(t) > at(a) ? t : a)), one = at(hit), F = (P.flagged ??= {});
  for (const [k, until] of Object.entries(F)) if (until <= now) delete F[k];
  if (((recent.length >= 5 && people >= 3) || one >= 10) && !(F[`${who}:${cls}`] > now)) {
    F[`${who}:${cls}`] = now + 600000; w.appendMod({ actor: "system", verb: "auto-cooldown", who, class: cls,
      why: `${one >= 10 ? `${one} refusals of ${cls} at ${hit} in 10 min` : `${recent.length} refusals of ${cls} from ${people} people in 5 min`}${who === "guests" ? " (guests count as one)" : ""}. This only tells moderators; nothing was restricted` }); } }
/** A blast's refused bodies (bodyGate with uncounted), counted toward the cool-down once for the whole blast. */
export function noteBlastRefusals(w, from, tos, cls) { if (tos.length) noteRefusal(w, from, tos, cls, w.now()); }
/** The relay refused `from`'s act on `to` itself (server/messages.ts bodyRefusal: a puppet or a grab): recorded and counted
 *  as the authority's own refusals are, once per REACH_NOTE_MS. Nothing is said to `to`. */
export function noteRefused(w, from, to, cls) { syncDefault(w); const P = w.presence, now = w.now(), d = C.decide(P, from, to, cls);
  if (d.mode !== "deny" || !noteOnce(P, `${from}>${to}:${cls}`, now)) return false;
  noteRefusal(w, from, to, cls, now); logTry(w, from, to, cls, now, d.why); w.presenceDirty = true; return true; }
/** a refusal's answer: the same words and rule for every asker and cause */
const answer = (to, cls) => ({ code: "consent", class: cls, reason: C.refusalWords(to, cls), fix: C.refusalFix(cls) });
function bodyGate(w, from, to, kind, extra = {}) { syncDefault(w);
  const P = w.presence, now = w.now(); to = bodyRef(to); const cls = extra.cls ?? C.KIND_CLASS[kind];
  if (!cls) return { ok: false, code: "shape", reason: `no body kind '${kind}'`, fix: Object.keys(C.KIND_CLASS).join(", ") };
  if (!P.bodies[to]) return { ok: false, code: "not-here", reason: `${to} isn't here` };
  if (from === to) return { ok: true, consent: "self", deliver: () => deliver(w, from, to, kind, cls, extra) };
  const d = decideAs(P, from, extra.sponsor, to, cls);
  if (d.mode === "deny") { if (!extra.uncounted) noteRefusal(w, from, to, cls, now); logTry(w, from, to, cls, now, d.why); w.presenceDirty = true;
    return { ok: false, ...answer(to, cls) }; }
  return { ok: true, consent: "allowed", deliver: () => deliver(w, from, to, kind, cls, extra) };
}
export function reachAdmits(w, from, to, cls, { point = null, limb = null, quiet = false } = {}) { syncDefault(w);
  const P = w.presence, now = w.now();
  if (from === to) return { ok: true, consent: "self" };
  if (cls !== "touch" && cls !== "intimate" && cls !== "near") return { ok: false, code: "shape", class: cls, reason: `a reach is near, touch or intimate, not '${cls}'` };
  const held = P.reaches?.[from], d = C.decide(P, from, to, cls);
  if (d.mode === "allow") { if (cls !== "near" && held?.to === to) held.seen = true;
    return { ok: true, consent: "allowed" }; }
  if (cls !== "near" && held?.to === to) delete P.reaches[from];
  const noted = !quiet && noteOnce(P, `${from}>${to}:${cls}`, now);
  if (noted) { noteRefusal(w, from, to, cls, now); logTry(w, from, to, cls, now, d.why); }
  const r = answer(to, cls);
  if (noted) { inboxPush(P, from, { type: "reach-refused", to, class: cls, ...(point ? { point } : {}), ...(typeof limb === "string" ? { limb } : {}), why: r.reason, fix: r.fix, code: r.code }); w.presenceDirty = true; }
  return { ok: false, ...r, noted };
}
export function reachLetGo(w, from, aimed) {
  const P = w.presence, g = P.reaches?.[from];
  if (!g?.to || !g.seen || aimed.has(g.to)) return false;
  delete P.reaches[from]; w.presenceDirty = true; return true;
}
const forgetReaches = (P, who) => { for (const [k, r] of Object.entries(P.reaches ?? {})) if (k === who || r?.to === who) delete P.reaches[k]; };
function decideAs(P, from, sponsor, to, cls) {
  const t = C.tableOf(P, to), named = (who) => t.allow.includes(who) || t.block.includes(who);
  return isScriptActor(from) && sponsor && !named(from) && named(`scripts-by:${sponsor}`) ? C.decide(P, `scripts-by:${sponsor}`, to, cls) : C.decide(P, from, to, cls);
}
function deliver(w, from, to, kind, cls, extra) {
  const P = w.presence, b = P.bodies[to];
  const sponsor = extra.sponsor ? { sponsor: extra.sponsor } : {};
  if (cls === "pose") { b.poseBy = from; if (extra.sponsor) b.poseSponsor = extra.sponsor; else delete b.poseSponsor; }
  if (cls === "displace") { b.draggedBy = from; if (extra.sponsor) b.dragSponsor = extra.sponsor; else delete b.dragSponsor; }
  if (cls === "shove") b.tumble = { by: from, ts: w.now() };
  if (cls === "touch" || cls === "intimate") (P.reaches ??= {})[from] = { to, cls, point: extra.spec?.point ?? null, ...sponsor };
  inboxPush(P, to, { type: "body", from, kind, cls, consent: from === to ? "self" : "allowed", ...(extra.spec ? { spec: extra.spec } : {}) }); w.presenceDirty = true;
}
function syncDefault(w) { const v = w.state?.()?.entities?.["@world"]?.c?.["body-default"]; if (v !== undefined) w.presence.bodyDefault = v; else delete w.presence.bodyDefault; }
function revokeAfter(w, to) { syncDefault(w); const P = w.presence, b = P.bodies[to]; if (!b) return [];
  const ended = []; const end = (actor, sponsor, cls, clear) => { if (decideAs(P, actor, sponsor, to, cls).mode !== "deny") return; clear(); ended.push({ actor, class: cls }); inboxPush(P, actor, { type: "body-revoked", by: to, class: cls }); };
  if (b.poseBy) end(b.poseBy, b.poseSponsor, "pose", () => { delete b.poseBy; delete b.poseSponsor; });
  if (b.draggedBy) end(b.draggedBy, b.dragSponsor, "displace", () => { delete b.draggedBy; delete b.dragSponsor; });
  for (const [actor, r] of Object.entries(P.reaches ?? {})) if (r?.to === to) end(actor, r.sponsor, r.cls, () => { delete P.reaches[actor]; });
  w.presenceDirty = true; return ended; }
/** what my own snapshot says I chose (look's `shield`): each gate and personal space as chosen, null = default stands */
const shieldOf = (P, who) => { const t = C.tableOf(P, who); return { move: t.move ?? null, touch: t.touch ?? null, space: t.space ?? null }; };
const readTable = (P, who) => { const t = C.tableOf(P, who); return { move: t.move ?? null, touch: t.touch ?? null, space: t.space ?? null, allow: t.allow, block: t.block }; };
function farFrom(w, actor, at, to) { syncDefault(w); to = bodyRef(to); const r = bodyRangeOf(w.presence.bodyDefault), t = w.presence.bodies[to];
  if (r == null || !t || to === actor) return null;
  if (!Array.isArray(at)) return { code: "out-of-reach", reason: `this world's range is ${r} m, and this act has no place here to measure ${to}'s distance from`, fix: "act from a body or a placed thing" };
  const m = dist(at, t.at); return m > r ? { code: "out-of-reach", reason: `${to} is ${r3(m)} m away (this world's range is ${r} m)`, fix: "get closer" } : null; }
function outOfRange(w, actor, me, to) { const f = farFrom(w, actor, me.at, to); if (f) refuse("out-of-reach", f.reason, f.fix); }
function clearTargetReaches(w, actor, rawClear, rawLimb) {
  if (rawClear !== true && !(typeof rawClear === "string" && rawClear.trim().length > 0 && rawClear.length <= 64)) {
    refuse("shape", "clear: true (every incoming reach) or a person's name/identity", C.CONSENT_FIX);
  }
  const limb = rawLimb === undefined ? null : canonicalLimb(rawLimb);
  if (rawLimb !== undefined && !limb) {
    refuse("shape", `no limb '${String(rawLimb)}': leftHand, rightHand, leftFoot or rightFoot`, "consent {clear: true, limb: 'rightHand'}");
  }
  const from = rawClear === true ? null : rawClear.trim();
  const P = w.presence;
  const hostCleared = typeof w.clearIncomingReaches === "function" ? w.clearIncomingReaches(actor, from, limb) : null;
  const cleared = [];
  if (Array.isArray(hostCleared)) {
    for (const item of hostCleared) {
      cleared.push(item);
      inboxPush(P, item.from, { type: "reach-revoked", by: actor, limb: item.limb, ...(item.point ? { point: item.point } : {}) });
    }
    if (cleared.length) w.presenceDirty = true;
    return cleared;
  }
  // standalone authority (no World relay host): clear matching authority-side reach records
  for (const [reacher, r] of Object.entries(P.reaches ?? {})) {
    if (r?.to !== actor) continue;
    if (from !== null && reacher !== from) continue;
    delete P.reaches[reacher];
    const entry = { from: reacher, target: actor, limb: limb ?? null, point: r.point ?? null, state: "released" };
    cleared.push(entry);
    inboxPush(P, reacher, { type: "reach-revoked", by: actor, ...(limb ? { limb } : {}), ...(r.point ? { point: r.point } : {}) });
    w.presenceDirty = true;
  }
  return cleared;
}
const BODY_VERBS = {
  consent(w, actor, a) { const P = w.presence;
    if (a.limb !== undefined && a.clear === undefined) refuse("shape", "limb is only used with clear (e.g. consent {clear: '<who>', limb: 'rightHand'})", C.CONSENT_FIX);
    const changing = [...C.GATES, ...C.PERSON_OPS, ...C.RETIRED_CONSENT].some((k) => a[k] !== undefined) || a.space !== undefined;
    const clearing = a.clear !== undefined;
    if (changing || clearing) {
      let ended = [];
      if (changing) { const r = C.setConsent(P, actor, a); if (!r.ok) refuse(r.code, r.reason, r.fix ?? C.CONSENT_FIX);
        ended = revokeAfter(w, actor); w.presenceDirty = true; }
      const cleared = clearing ? clearTargetReaches(w, actor, a.clear, a.limb) : null;
      return { ok: true, recorded: false, of: actor, ...(ended.length ? { ended } : {}),
        ...(cleared !== null ? { state: "released", cleared } : {}), table: readTable(P, actor) }; }
    syncDefault(w); const now = w.now(), t = readTable(P, actor), shut = (r) => t.block.includes(r.from);
    const tries = (P.tried?.[actor] ?? []).filter((r) => now - r.last < TRIED_AGE_MS).map((r) => ({ ...r })).reverse();   // blocked: by the list as it is now
    return { ok: true, table: t, world: { ...C.DEFAULT_GATES, ...C.worldGates(P.bodyDefault), space: C.DEFAULT_SPACE_M },
      attempts: tries.filter((r) => !shut(r)).slice(0, 10), blocked: tries.filter(shut).slice(0, 10) }; },
  body(w, actor, a) { const me = body(w, actor); const to = bodyRef(a.to);
    if (!["pose", "anim", "shove", "drag", "occupy", "carry"].includes(a.kind)) refuse("shape", `no body kind '${a.kind}'`, "body {to, kind: pose|anim|shove|drag|occupy|carry}");
    outOfRange(w, actor, me, to);
    const t = w.presence.bodies[to]; if (t && ["shove", "drag", "carry"].includes(a.kind) && dist(me.at, t.at) > BODY_REACH) refuse("out-of-reach", `${to} is ${r3(dist(me.at, t.at))} m away`, "get closer");
    const g = bodyGate(w, actor, to, a.kind, { spec: a.spec });
    if (!g.ok) refuse(g.code, g.reason, g.fix, { class: g.class });
    g.deliver(); return { ok: true, outcome: "allowed", delivered: true, consent: g.consent, recorded: false }; },
  reach(w, actor, a) { const me = body(w, actor); const P = w.presence; let to, cls, point = a.point ?? null;
    if (Array.isArray(a.at)) { if (a.at.length !== 3 || a.at.some((n) => !Number.isFinite(n))) refuse("shape", "at: [x, y, z]", "");
      if (dist(gripPoint(me), a.at) > REACH) refuse("out-of-reach", `that point is ${r3(dist(gripPoint(me), a.at))} m from your hand`, "get closer");
      const selfProf = typeof w.bodyProfileOf === "function" ? w.bodyProfileOf(actor) : null;
      const selfTouch = !!C.pointClass([0, 0, 0], worldToBodyLocal(me.at, a.at, selfProf?.pose), selfProf?.bounds ?? null);
      const hits = [];
      for (const [k, b] of Object.entries(P.bodies)) {
        if (k === actor) continue;
        const prof = typeof w.bodyProfileOf === "function" ? w.bodyProfileOf(k) : null;
        const local = worldToBodyLocal(b.at, a.at, prof?.pose);
        const spaceLocal = selfTouch ? 0 : C.spaceOf(P, k) / clampBodyScale(prof?.pose?.scale);
        const cls = C.reachHitClass([0, 0, 0], local, prof?.bounds ?? null, spaceLocal);
        if (cls) hits.push({ to: k, cls, d: dist(b.at, a.at) });
      }
      if (!hits.length) { (P.reaches ??= {})[actor] = { at: a.at.slice() }; w.presenceDirty = true; return { ok: true, touching: null, recorded: false }; }
      for (const h of hits) if (h.cls !== "near") outOfRange(w, actor, me, h.to);
      const gates = [];
      for (const h of hits) {
        const g = bodyGate(w, actor, h.to, "touch", { cls: h.cls, spec: { point: null, at: a.at } });
        if (!g.ok) { w.presenceDirty = true; refuse(g.code, g.reason, g.fix, { class: g.class, stripped: true }); }
        if (h.cls !== "near") gates.push({ h, g });
      }
      if (!gates.length) { (P.reaches ??= {})[actor] = { at: a.at.slice() }; w.presenceDirty = true; return { ok: true, touching: null, recorded: false }; }
      delete P.reaches?.[actor];
      const primary = gates.reduce((a0, b0) => (b0.h.d < a0.h.d ? b0 : a0)).h;
      // Deliver non-primary direct body hits first and primary last so P.reaches[actor] records primary.to — matching `touching` in the reply.
      for (const { h, g } of gates) if (h !== primary) g.deliver();
      gates.find(({ h }) => h === primary).g.deliver();
      return { ok: true, outcome: "allowed", touching: primary.to, class: primary.cls, recorded: false }; }
    else { to = bodyRef(a.who);
      const targetContacts = (to && typeof w.bodyProfileOf === "function" && w.bodyProfileOf(to)?.contacts) || null;
      const pointList = targetContacts ? Object.keys(targetContacts) : C.REACH_POINTS;
      if (!to || !point) refuse("shape", "reach {who, point} or {at: [x, y, z]}", "points: " + pointList.join(", "));
      const np = targetContacts ? C.namedPointClass(point, targetContacts) : C.namedPointClass(point);
      if (!np) refuse("shape", `no point '${point}'`, pointList.join(", "));
      point = np.point; cls = np.cls; outOfRange(w, actor, me, to);
      const t = P.bodies[to]; if (t && dist(me.at, t.at) > BODY_REACH) refuse("out-of-reach", `${to} is ${r3(dist(me.at, t.at))} m away`, "get closer"); }
    delete P.reaches?.[actor];
    const g = bodyGate(w, actor, to, "touch", { cls, spec: { point, ...(a.at ? { at: a.at } : {}) } });
    if (!g.ok) { w.presenceDirty = true; refuse(g.code, g.reason, g.fix, { class: g.class, stripped: true }); }
    g.deliver(); return { ok: true, outcome: "allowed", touching: to, class: cls, recorded: false }; },
  inbox(w, actor) { const P = w.presence; const m = P.inbox?.[actor] ?? []; if (P.inbox) delete P.inbox[actor]; w.presenceDirty = true; return { ok: true, messages: m }; },
};
export { BODY_VERBS, bodyGate, farFrom, forgetReaches, inboxPush, shieldOf };

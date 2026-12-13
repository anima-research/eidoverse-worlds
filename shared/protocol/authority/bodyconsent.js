import * as C from "../consent.js";
import { REACH, BODY_REACH, bodyRangeOf } from "../physconst.js";
import { r3 } from "../round.js";
import { UP } from "./ctx.js";
import { refuse } from "./refuse.js";
import { isScriptActor } from "./rights.js";
const body = (...a) => UP.body(...a);
const dist = (...a) => UP.dist(...a);
const gripPoint = (...a) => UP.gripPoint(...a);

const ringPush = (P, r) => { (P.ring ??= []).push(r); if (P.ring.length > 200) P.ring.shift(); };
const inboxPush = (P, who, m) => { const n = ((P.inboxN ??= {})[who] ?? 0) + 1; P.inboxN[who] = n; const q = (P.inbox ??= {})[who] ??= []; q.push({ ...m, n }); if (q.length > 200) q.shift(); };
const bodyRef = (x) => (typeof x === "string" ? x.replace(/^body:/, "") : x);
function noteRefusal(w, from, to, cls, now) { const P = w.presence; (P.refusals ??= []).push({ ts: now, from, to, cls }); P.refusals = P.refusals.filter((r) => now - r.ts < 300000);
  const mine = P.refusals.filter((r) => r.from === from && r.cls === cls), people = new Set(mine.flatMap((r) => [].concat(r.to))).size;
  if (mine.length >= 5 && people >= 3 && !(P.throttle?.[`${from}:${cls}`] > now)) {
    (P.throttle ??= {})[`${from}:${cls}`] = now + 600000; w.appendMod({ actor: "system", verb: "auto-cooldown", who: from, class: cls, minutes: 10, why: `${mine.length} refusals of ${cls} from ${people} people in 5 min` }); } }
/** A blast's refused bodies (bodyGate with uncounted), counted toward the cool-down once for the whole blast. */
export function noteBlastRefusals(w, from, tos, cls) { if (tos.length) noteRefusal(w, from, tos, cls, w.now()); }
const COOL_FIX = "leave people be who haven't opened to you; this lifts by itself";
function tellTarget(w, from, to, cls, d) { const P = w.presence, now = w.now(), key = `${from}>${to}`, n = (P.triedNotes ??= {});
  for (const [k, t] of Object.entries(n)) if (now - t >= C.TRIED_NOTE_MS) delete n[k];
  if (n[key] > now - C.TRIED_NOTE_MS) return false;
  n[key] = now; inboxPush(P, to, { type: "body-refused", from, class: cls, gate: d.gate ?? null }); w.presenceDirty = true; return true; }
/** The relay refused `from`'s act on `to` itself (server/messages.ts bodyRefusal: a puppet or a grab): the target is told as
 *  above. Decided again here, so the notice names the gate that answered. Returns whether it was said now. */
export function noteRefused(w, from, to, cls) { syncDefault(w); const d = C.decide(w.presence, from, to, cls); return d.mode === "deny" && tellTarget(w, from, to, cls, d); }
const coolDown = (P, d, from, cls, now) => (!d.listed && P.throttle?.[`${from}:${cls}`] > now
  ? { code: "cool-down", class: cls, reason: `${from} is on a cool-down for ${cls} (${Math.ceil((P.throttle[`${from}:${cls}`] - now) / 60000)} min left) after repeated refusals`, fix: COOL_FIX } : null);
function bodyGate(w, from, to, kind, extra = {}) { syncDefault(w);
  const P = w.presence, now = w.now(); to = bodyRef(to); const cls = extra.cls ?? C.KIND_CLASS[kind];
  if (!cls) return { ok: false, code: "shape", reason: `no body kind '${kind}'`, fix: Object.keys(C.KIND_CLASS).join(", ") };
  if (!P.bodies[to]) return { ok: false, code: "not-here", reason: `${to} isn't here` };
  if (from === to) return { ok: true, consent: "self", deliver: () => deliver(w, from, to, kind, cls, extra) };
  const d = decideAs(P, from, extra.sponsor, to, cls), cd = coolDown(P, d, from, cls, now);
  if (cd) { ringPush(P, { ts: now, from, to, cls, verdict: "refused" }); w.presenceDirty = true; return { ok: false, ...cd }; }
  if (d.mode === "deny") { if (!extra.uncounted) noteRefusal(w, from, to, cls, now); tellTarget(w, from, to, cls, d); ringPush(P, { ts: now, from, to, cls, verdict: "refused", why: d.why }); w.presenceDirty = true;
    return { ok: false, code: "consent", class: cls, reason: C.refusalWords(to, cls), fix: C.REFUSAL_FIX }; }
  return { ok: true, consent: "allowed", deliver: () => { ringPush(P, { ts: now, from, to, cls, verdict: "allowed" }); deliver(w, from, to, kind, cls, extra); } };
}
export function reachAdmits(w, from, to, cls, { point = null, limb = null, quiet = false } = {}) { syncDefault(w);
  const P = w.presence, now = w.now();
  if (from === to) return { ok: true, consent: "self" };
  if (cls !== "touch" && cls !== "intimate") return { ok: false, code: "shape", class: cls, reason: `a reach is touch or intimate, not '${cls}'` };
  const held = P.reaches?.[from], d = C.decide(P, from, to, cls);
  let r = coolDown(P, d, from, cls, now), toldTarget = false;
  if (!r) {
    if (d.mode === "allow") { if (held?.to === to) held.seen = true;
      return { ok: true, consent: "allowed" }; }
    if (held?.to === to) delete P.reaches[from];
    if (!quiet) toldTarget = tellTarget(w, from, to, cls, d);
    r = { code: "consent", reason: C.refusalWords(to, cls), fix: C.REFUSAL_FIX, why: d.why }; }
  const key = `${from}>${to}:${cls}`, notes = (P.reachNotes ??= {});
  for (const [k, t] of Object.entries(notes)) if (now - t >= C.REACH_NOTE_MS) delete notes[k];
  const noted = !quiet && !(notes[key] > now - C.REACH_NOTE_MS);
  const { why: cause, ...told } = r; r = told;
  if (noted) { notes[key] = now; ringPush(P, { ts: now, from, to, cls, verdict: "refused (reach not relayed)", ...(cause ? { why: cause } : {}) });
    inboxPush(P, from, { type: "reach-refused", to, class: cls, ...(point ? { point } : {}), ...(typeof limb === "string" ? { limb } : {}), why: r.reason, fix: r.fix, code: r.code }); w.presenceDirty = true; }
  return { ok: false, class: cls, ...r, noted, told: toldTarget };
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
/** what my own snapshot says I chose (look's `shield`): each gate as chosen, null = the world's default stands */
const shieldOf = (P, who) => { const t = C.tableOf(P, who); return { move: t.move ?? null, touch: t.touch ?? null }; };
const readTable = (P, who) => { const t = C.tableOf(P, who); return { move: t.move ?? null, touch: t.touch ?? null, allow: t.allow, block: t.block }; };
function farFrom(w, actor, at, to) { syncDefault(w); to = bodyRef(to); const r = bodyRangeOf(w.presence.bodyDefault), t = w.presence.bodies[to];
  if (r == null || !t || to === actor) return null;
  if (!Array.isArray(at)) return { code: "out-of-reach", reason: `this world's range is ${r} m, and this act has no place here to measure ${to}'s distance from`, fix: "act from a body or a placed thing" };
  const m = dist(at, t.at); return m > r ? { code: "out-of-reach", reason: `${to} is ${r3(m)} m away (this world's range is ${r} m)`, fix: "get closer" } : null; }
function outOfRange(w, actor, me, to) { const f = farFrom(w, actor, me.at, to); if (f) refuse("out-of-reach", f.reason, f.fix); }
const BODY_VERBS = {
  consent(w, actor, a) { const P = w.presence;
    const changing = [...C.GATES, ...C.PERSON_OPS, ...C.RETIRED_CONSENT].some((k) => a[k] !== undefined);
    if (changing) { const r = C.setConsent(P, actor, a); if (!r.ok) refuse(r.code, r.reason, r.fix ?? C.CONSENT_FIX);
      const ended = revokeAfter(w, actor); w.presenceDirty = true; return { ok: true, recorded: false, of: actor, ...(ended.length ? { ended } : {}), table: readTable(P, actor) }; }
    syncDefault(w);
    return { ok: true, table: readTable(P, actor), world: { ...C.DEFAULT_GATES, ...C.worldGates(P.bodyDefault) },
      attempts: (P.ring ?? []).filter((r) => r.to === actor).slice(-10) }; },
  body(w, actor, a) { const me = body(w, actor); const to = bodyRef(a.to);
    if (!["pose", "anim", "shove", "drag", "occupy", "carry"].includes(a.kind)) refuse("shape", `no body kind '${a.kind}'`, "body {to, kind: pose|anim|shove|drag|occupy|carry}");
    outOfRange(w, actor, me, to);
    const t = w.presence.bodies[to]; if (t && ["shove", "drag", "carry"].includes(a.kind) && dist(me.at, t.at) > BODY_REACH) refuse("out-of-reach", `${to} is ${r3(dist(me.at, t.at))} m away`, "get closer");
    const g = bodyGate(w, actor, to, a.kind, { spec: a.spec });
    if (!g.ok) refuse(g.code, g.reason, g.fix, { class: g.class });
    g.deliver(); return { ok: true, outcome: "allowed", delivered: true, consent: g.consent, recorded: false }; },
  reach(w, actor, a) { const me = body(w, actor); const P = w.presence; let to, cls, point = a.point ?? null;
    if (Array.isArray(a.at)) { if (a.at.length !== 3 || a.at.some((n) => !Number.isFinite(n))) refuse("shape", "at: [x, y, z]", "");
      for (const [k, b] of Object.entries(P.bodies)) { if (k === actor) continue; const c = C.pointClass(b.at, a.at); if (c) { to = k; cls = c; break; } }
      if (dist(gripPoint(me), a.at) > REACH) refuse("out-of-reach", `that point is ${r3(dist(gripPoint(me), a.at))} m from your hand`, "get closer");
      if (to) outOfRange(w, actor, me, to);
      if (!to) { (P.reaches ??= {})[actor] = { at: a.at.slice() }; w.presenceDirty = true; return { ok: true, touching: null, recorded: false }; } }
    else { to = bodyRef(a.who); if (!to || !point) refuse("shape", "reach {who, point} or {at: [x, y, z]}", "points: " + C.REACH_POINTS.join(", "));
      const np = C.namedPointClass(point); if (!np) refuse("shape", `no point '${point}'`, C.REACH_POINTS.join(", "));
      point = np.point; cls = np.cls; outOfRange(w, actor, me, to);
      const t = P.bodies[to]; if (t && dist(me.at, t.at) > BODY_REACH) refuse("out-of-reach", `${to} is ${r3(dist(me.at, t.at))} m away`, "get closer"); }
    delete P.reaches?.[actor];
    const g = bodyGate(w, actor, to, "touch", { cls, spec: { point, ...(a.at ? { at: a.at } : {}) } });
    if (!g.ok) { w.presenceDirty = true; refuse(g.code, g.reason, g.fix, { class: g.class, stripped: true }); }
    g.deliver(); return { ok: true, outcome: "allowed", touching: to, class: cls, recorded: false }; },
  inbox(w, actor) { const P = w.presence; const m = P.inbox?.[actor] ?? []; if (P.inbox) delete P.inbox[actor]; w.presenceDirty = true; return { ok: true, messages: m }; },
};
export { BODY_VERBS, bodyGate, farFrom, forgetReaches, inboxPush, shieldOf };

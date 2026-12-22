import { CONTACT_POINTS, canonicalPoint, MAX_CONTACT_EXTENT_M, MIN_CONTACT_Y_M, MAX_CONTACT_Y_M } from "../contact.js";
export const CLASSES = ["near", "follow", "touch", "intimate", "pose", "shove", "displace", "voice"];
export const ENFORCED = ["near", "touch", "intimate", "pose", "shove", "displace"];
export const GATES = ["move", "touch"];
// touch, intimate, and near share the single "touch" gate today: the wearer's gates decide admission, and a contact's
// tier only labels the refusal class. Personal space (space: 0..1.5 m, default 0.35 m) enforces `near` around the body's
// coarse volume for coordinate reaches; drag to 0 to turn off.
export const GATE_OF = Object.freeze({ shove: "move", displace: "move", near: "touch", touch: "touch", intimate: "touch", pose: "touch" });
export const DEFAULT_GATES = Object.freeze({ move: true, touch: false });
export const DEFAULT_SPACE_M = 0.35;
export const MAX_SPACE_M = 1.5;
export const CORE_RADIUS_M = 0.30;
export const KIND_CLASS = { pose: "pose", anim: "pose", shove: "shove", drag: "displace", occupy: "displace", carry: "displace", touch: "touch" };
const LEGACY_TIER = Object.freeze({ strangers: "everyone" });
const LEGACY_MODE = Object.freeze({ everyone: "allow", nobody: "deny" });
const LEGACY_CLASS = Object.freeze({ move: "displace" });
const legacyTier = (t) => (Object.hasOwn(LEGACY_TIER, t) ? LEGACY_TIER[t] : t);
const modeOf = (m) => (Object.hasOwn(LEGACY_MODE, m) ? LEGACY_MODE[m] : m);
const classOf = (c) => (Object.hasOwn(LEGACY_CLASS, c) ? LEGACY_CLASS[c] : c);
const NORMAL_FRIENDS = { near: "allow", follow: "allow", touch: "allow", intimate: "ask", pose: "ask", shove: "allow", displace: "ask", voice: "allow" };
const PRESETS = {
  normal: { everyone: { near: "ask", follow: "ask", touch: "ask", intimate: "deny", pose: "deny", shove: "deny", displace: "deny", voice: "ask" }, friends: NORMAL_FRIENDS },
  open: { everyone: { near: "allow", follow: "ask", touch: "allow", intimate: "deny", pose: "ask", shove: "ask", displace: "ask", voice: "allow" }, friends: NORMAL_FRIENDS },
  "friends-only": { everyone: Object.fromEntries(CLASSES.map((c) => [c, "deny"])), friends: NORMAL_FRIENDS },
  performer: { everyone: { near: "allow", follow: "ask", touch: "allow", intimate: "deny", pose: "allow", shove: "allow", displace: "ask", voice: "allow" }, friends: NORMAL_FRIENDS },
};
const DEFAULT_PRESET = "normal";
export const REACH_NOTE_MS = 15000;
export const REACH_POINTS = Object.keys(CONTACT_POINTS);
/** a named contact point (against `available`, default the 27 humanoid CONTACT_POINTS) → { point (canonical), cls: touch | intimate };
 *  null if the target body does not advertise that point.
 *  One rule across defaults and declared points: cls = (tier === "intimate") ? "intimate" : "touch". */
export function namedPointClass(name, available = CONTACT_POINTS) {
  const point = canonicalPoint(name, available);
  if (!point) return null;
  const spec = available instanceof Map ? available.get(point) : available?.[point];
  return { point, cls: spec?.tier === "intimate" ? "intimate" : "touch" };
}
export const refusalWords = (to, cls) => (cls === "near" ? `that's too close to ${to}` : `${to} isn't taking ${cls} right now`);
/** What a refused actor is told next: the general rule, the same for every cause (gate, block, world default), never the
 *  target's state, in words they could pass on (PROTOCOL §5). A browser passes its lantern key (`chord`) and is pointed at
 *  its own surfaces; without one (an agent: the server can't know the reader's keyboard) it names the verb. */
export function refusalFix(cls, chord = "") { const g = GATE_OF[classOf(cls)] === "move" ? "move" : "touch";
  const how = chord ? `Settings ▸ Body, or search '${g}' (${chord})` : `\`consent {${g}: true}\``;
  return g === "move" ? `Being moved is each person's own choice here. Change yours ${chord ? "in" : "with"} ${how}.` : `Touch is opt-in here. Opt in with ${how}.`; }
function distSqToPolyline(dx, dy, dz, pts) {
  if (!Array.isArray(pts) || !pts.length) return Infinity;
  if (pts.length === 1) {
    const a = pts[0];
    const ex = dx - a[0], ey = dy - a[1], ez = dz - a[2];
    return ex * ex + ey * ey + ez * ez;
  }
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const lenSq = abx * abx + aby * aby + abz * abz;
    const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((dx - a[0]) * abx + (dy - a[1]) * aby + (dz - a[2]) * abz) / lenSq)) : 0;
    const ex = dx - (a[0] + abx * t), ey = dy - (a[1] + aby * t), ez = dz - (a[2] + abz * t);
    const d2 = ex * ex + ey * ey + ez * ez;
    if (d2 < best) best = d2;
  }
  return best;
}
const inBodyClamp = (dx, dy, dz, margin = 0) =>
  Math.abs(dx) <= MAX_CONTACT_EXTENT_M + margin
  && Math.abs(dz) <= MAX_CONTACT_EXTENT_M + margin
  && dy >= MIN_CONTACT_Y_M - margin
  && dy <= MAX_CONTACT_Y_M + margin;

/** Single signed-distance + direct-class evaluator over everything that answers touch on a body: declared contact
 *  receivers (capsules/spheres) plus its coarse body volume (clamped `meshBox` for meshed non-humanoids, else the
 *  core standing cylinder of radius CORE_RADIUS_M, y ∈ [-0.05, 1.85]). Both `pointClass` and `reachHitClass` share
 *  this geometry, so wings, tails, ears, and non-humanoid meshes all grow the wearer's personal-space bubble by
 *  construction. Callers convert world coordinates into body-local via `worldToBodyLocal` first. */
function bodyHit(bodyAt, p, extent = null) {
  const dx = p[0] - bodyAt[0], dy = p[1] - bodyAt[1], dz = p[2] - bodyAt[2];
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return { dx, dy, dz, cls: null, dist: Infinity };
  let minDist = Infinity, recD2 = Infinity, recCls = null;
  if (extent && Array.isArray(extent.receivers) && extent.receivers.length) {
    for (const r of extent.receivers) {
      const rad = typeof r.radius === "number" && r.radius > 0 ? r.radius : 0.2;
      const d2 = distSqToPolyline(dx, dy, dz, r.pts);
      const d = Math.sqrt(d2) - rad;
      if (d < minDist) minDist = d;
      if (d2 <= rad * rad && d2 < recD2) {
        recD2 = d2;
        recCls = r.cls === "intimate" ? "intimate" : "touch";
      }
    }
  }
  let coarseCls = null;
  const mb = extent?.humanoid === false ? extent.meshBox : null;
  if (mb && Array.isArray(mb.min) && Array.isArray(mb.max)) {
    const ox = dx < mb.min[0] ? mb.min[0] - dx : dx > mb.max[0] ? dx - mb.max[0] : 0;
    const oy = dy < mb.min[1] ? mb.min[1] - dy : dy > mb.max[1] ? dy - mb.max[1] : 0;
    const oz = dz < mb.min[2] ? mb.min[2] - dz : dz > mb.max[2] ? dz - mb.max[2] : 0;
    const d = Math.hypot(ox, oy, oz);
    if (d < minDist) minDist = d;
    if (d === 0) coarseCls = "touch";
  } else {
    const h = Math.hypot(dx, dz);
    const dh = Math.max(0, h - CORE_RADIUS_M);
    const dv = dy < -0.05 ? -0.05 - dy : dy > 1.85 ? dy - 1.85 : 0;
    const d = Math.hypot(dh, dv);
    if (d < minDist) minDist = d;
    if (d === 0) coarseCls = h <= 0.2 && dy >= 0.8 && dy <= 1.5 ? "intimate" : "touch";
  }
  return { dx, dy, dz, cls: recCls ?? coarseCls, dist: minDist };
}

/** Classify a body-local coordinate hit against a body's touch volumes, clamped to the body box at query time. */
export function pointClass(bodyAt, p, extent = null) {
  const h = bodyHit(bodyAt, p, extent);
  return h.cls && inBodyClamp(h.dx, h.dy, h.dz, 0) ? h.cls : null;
}

/** Classify a body-local coordinate reach against a body's touch volumes (`pointClass`), and if outside the body
 *  itself, against the wearer's personal-space bubble (`spaceM` in body-local units = world metres / body scale).
 *  Returns "intimate" | "touch" for a direct body hit, "near" inside the bubble outside the body, or null outside. */
export function reachHitClass(bodyAt, p, extent = null, spaceM = 0) {
  const h = bodyHit(bodyAt, p, extent);
  if (h.cls && inBodyClamp(h.dx, h.dy, h.dz, 0)) return h.cls;
  if (!(typeof spaceM === "number" && Number.isFinite(spaceM) && spaceM > 0)) return null;
  return inBodyClamp(h.dx, h.dy, h.dz, spaceM) && h.dist <= spaceM ? "near" : null;
}

/** Effective wearer-owned personal-space margin in world metres (0 = off, default DEFAULT_SPACE_M). Private to `who`. */
export function spaceOf(P, who) {
  const s = P?.consent?.[who]?.space;
  return typeof s === "number" && Number.isFinite(s) && s >= 0 && s <= MAX_SPACE_M ? s : DEFAULT_SPACE_M;
}

const entryCovers = (entry, gate) => entry === true || (!!gate && !!entry && typeof entry === "object" && entry[gate] === true);
const entryHasAny = (entry) => entry === true || (!!entry && typeof entry === "object" && GATES.some((g) => entry[g] === true));
const clearEntry = (map, who, gate) => {
  if (!map || !Object.hasOwn(map, who)) return;
  if (!gate) { delete map[who]; return; }
  const cur = map[who];
  if (cur === true) {
    const next = dict();
    for (const g of GATES) if (g !== gate) next[g] = true;
    map[who] = next;
  } else if (cur && typeof cur === "object") {
    delete cur[gate];
    if (!GATES.some((g) => cur[g] === true)) delete map[who];
  } else {
    delete map[who];
  }
};
const setEntry = (map, who, gate) => {
  if (!gate) { map[who] = true; return; }
  const cur = map[who];
  if (cur === true) return;
  const next = cur && typeof cur === "object" ? cur : dict();
  next[gate] = true;
  map[who] = GATES.every((g) => next[g] === true) ? true : next;
};
/** Per-person per-gate list state (`{ [who]: { move?: 'allow'|'block', touch?: 'allow'|'block' } }`). */
export function peopleOf(P, actor) {
  const t = P?.consent?.[actor], out = Object.create(null);
  const ids = new Set([...Object.keys(t?.allow ?? {}), ...Object.keys(t?.block ?? {})]);
  for (const id of ids) {
    const row = {};
    for (const g of GATES) {
      if (entryCovers(t?.block?.[id], g)) row[g] = "block";
      else if (entryCovers(t?.allow?.[id], g)) row[g] = "allow";
    }
    if (Object.keys(row).length) out[id] = row;
  }
  return out;
}
export function isBlockedFor(P, actor, who, gate = null) {
  const entry = P?.consent?.[actor]?.block?.[who];
  return gate ? entryCovers(entry, gate) : entryHasAny(entry);
}
export function isListedFor(P, actor, who, gate = null) {
  const t = P?.consent?.[actor];
  return gate
    ? entryCovers(t?.allow?.[who], gate) || entryCovers(t?.block?.[who], gate)
    : entryHasAny(t?.allow?.[who]) || entryHasAny(t?.block?.[who]);
}
/** What the authority holds for one body: each gate and personal-space margin as chosen (undefined = never chosen),
 *  the whole-person lists (`allow`, `block` — backward compatible), and per-person per-gate map (`people`). */
export function tableOf(P, who) { const t = P.consent?.[who];
  const whole = (m) => Object.entries(m ?? {}).filter(([, v]) => v === true).map(([k]) => k);
  return { move: t?.move, touch: t?.touch, space: typeof t?.space === "number" ? t.space : undefined, allow: whole(t?.allow), block: whole(t?.block), people: peopleOf(P, who) }; }
/** A world's @world.body-default as {move?, touch?}. The older switch's words are read too, in a stored value only,
 *  as a person's stored switch is (migratePresence): refuse and ask → both off, accept → move on. */
export function worldGates(v) {
  if (v === "refuse" || v === "ask") return { move: false, touch: false };
  if (v === "accept") return { move: true };
  if (!v || typeof v !== "object") return {};
  return Object.fromEntries(GATES.filter((g) => typeof v[g] === "boolean").map((g) => [g, v[g]]));
}
/** What `to` says about `from` doing class `cls`: { mode: allow | deny, why }. One order, every body kind:
 *  block list > allow list > your gate for the class > the world's body-default for that gate > DEFAULT_GATES. `gate` is
 *  the gate that answered (null: a whole-person block). */
export function decide(P, from, to, cls, worldDefault) {
  cls = classOf(cls); const t = P.consent?.[to], gate = GATE_OF[cls];
  if (entryCovers(t?.block?.[from], gate)) return { mode: "deny", gate: t?.block?.[from] === true ? null : (gate ?? null), why: `${to} never allows ${from}${gate ? ` (${gate})` : ""}` };
  if (entryCovers(t?.allow?.[from], gate)) return { mode: "allow", listed: true, ...(gate ? { gate } : {}), why: `${to} always allows ${from}${gate ? ` (${gate})` : ""}` };
  const wd = worldDefault ?? P.bodyDefault;
  if (!gate) return t?.closed?.[cls] ? { mode: "deny", why: `${to} said no to ${cls} before the gates (kept: migratePresence)` }
    : wd === "refuse" || wd === "ask" ? { mode: "deny", why: `this world's old default (${wd}) said no to ${cls}` } : { mode: "allow", why: `no gate covers ${cls}` };
  if (typeof t?.[gate] === "boolean") return { mode: t[gate] ? "allow" : "deny", gate, why: `${to}'s ${gate} gate is ${t[gate] ? "on" : "off"}` };
  const w = worldGates(wd)[gate];
  const on = typeof w === "boolean" ? w : DEFAULT_GATES[gate];
  return { mode: on ? "allow" : "deny", gate, why: `this world's default for ${gate} is ${on ? "on" : "off"}` };
}
const BAD_KEY = new Set(["__proto__", "constructor", "prototype"]);
const isWho = (w) => typeof w === "string" && /^[A-Za-z0-9_.:@+-]{1,64}$/.test(w) && !BAD_KEY.has(w);
const dict = () => Object.create(null);
/** An identity that will never return (a guest who left: their id is per connection): its table and every list naming it go. */
export function forgetIdentity(P, who) { delete P?.tried?.[who]; if (!P?.consent) return; delete P.consent[who]; for (const t of Object.values(P.consent)) { if (t?.allow) delete t.allow[who]; if (t?.block) delete t.block[who]; } }
export const PERSON_OPS = ["allow", "block", "unlist"];
/** Arguments of earlier shapes, refused with a pointer: the switch and its ask, and the table before it. */
export const RETIRED_CONSENT = ["switch", "deny", "class", "for", "answer", "yes", "preset", "set", "pause", "friend", "unfriend", "delegate", "undelegate", "of"];
/** entries per list (allow, block); one naming a thing or sponsor not here yet is kept (it may arrive later) */
export const LIST_MAX = 1024;
export const CONSENT_FIX = `consent {move: true|false, touch: true|false, space: 0..${MAX_SPACE_M}}, or {allow|block|unlist: <who>, gate?: 'move'|'touch'} for one person`;
export function setConsent(P, actor, a) {
  if (a == null || typeof a !== "object") return { ok: false, code: "shape", reason: "consent takes an object" };
  const gone = RETIRED_CONSENT.find((k) => a[k] !== undefined);
  if (gone) return { ok: false, code: "shape", reason: `consent has no '${gone}' field any more, because the two gates replaced the switch`, fix: CONSENT_FIX };
  const bad = GATES.find((g) => a[g] !== undefined && typeof a[g] !== "boolean");
  if (bad) return { ok: false, code: "shape", reason: `${bad}: true or false, got ${JSON.stringify(a[bad])}`, fix: CONSENT_FIX };
  if (a.space !== undefined) {
    if (typeof a.space !== "number" || !Number.isFinite(a.space)) {
      return { ok: false, code: "shape", reason: `space: number in 0..${MAX_SPACE_M} m (0 = off), got ${JSON.stringify(a.space)}`, fix: CONSENT_FIX };
    }
    if (a.space < 0 || a.space > MAX_SPACE_M) {
      return { ok: false, code: "bounds", reason: `space: ${a.space} m is outside 0..${MAX_SPACE_M} m (0 = off)`, fix: CONSENT_FIX };
    }
  }
  const ops = PERSON_OPS.filter((k) => a[k] !== undefined);
  if (ops.length > 1) return { ok: false, code: "shape", reason: `one of ${PERSON_OPS.join(", ")} at a time, got ${ops.join(" and ")}`, fix: CONSENT_FIX };
  const op = ops[0], who = op ? a[op] : undefined;
  if (op && !isWho(who)) return { ok: false, code: "shape", reason: `${op}: an identity`, fix: CONSENT_FIX };
  if (a.gate !== undefined) {
    if (!op) return { ok: false, code: "shape", reason: "gate is only used with allow, block, or unlist", fix: CONSENT_FIX };
    if (typeof a.gate !== "string" || !GATES.includes(a.gate)) {
      return { ok: false, code: "shape", reason: `gate: one of ${GATES.join(", ")}, got ${JSON.stringify(a.gate)}`, fix: CONSENT_FIX };
    }
  }
  const t0 = P.consent?.[actor], size = op && op !== "unlist" ? Object.keys(t0?.[op] ?? {}).filter((k) => k !== who).length : 0;
  if (size >= LIST_MAX) return { ok: false, code: "bounds", reason: `your ${op} list holds ${LIST_MAX} entries, its limit`, fix: `remove one first: consent {unlist: <who>} (Settings ▸ body: remove)` };
  const t = ((P.consent ??= dict())[actor] ??= dict());
  for (const g of GATES) if (a[g] !== undefined) t[g] = a[g];
  if (a.space !== undefined) t.space = Math.round(a.space * 100) / 100;
  if (op) {
    const g = a.gate ?? null;
    clearEntry(t.allow, who, g);
    clearEntry(t.block, who, g);
    if (op !== "unlist") setEntry((t[op] ??= dict()), who, g);
  }
  return { ok: true, target: actor };
}
export const CONSENT_SHAPE = 4;
export const UNGATED = Object.freeze(CLASSES.filter((c) => !GATE_OF[c]));
function closedOf(t, sw) {
  if (sw === "refuse" || sw === "ask") return UNGATED;
  if (typeof t.switch === "string" || !isTable(t)) return [];
  const row = rowOf(t, "everyone"); return UNGATED.filter((c) => row[c] !== "allow");
}
function rowOf(t, tier) {
  const row = { ...(PRESETS[t.preset] ?? PRESETS[DEFAULT_PRESET])[tier] };
  for (const [k, r] of Object.entries(t.cells ?? {})) if (legacyTier(k) === tier && r && typeof r === "object") for (const [c, m] of Object.entries(r)) row[classOf(c)] = modeOf(m);
  return row;
}
const isTable = (t) => !(t.preset === undefined && t.cells === undefined && !t.paused);
function switchOf(t) {
  if (typeof t.switch === "string") return t.switch;
  if (!isTable(t)) return undefined;
  const row = rowOf(t, "everyone");
  const modes = ENFORCED.map((c) => row[c]);
  return t.paused || modes.includes("deny") ? "refuse" : modes.includes("ask") ? "ask" : "accept";
}
export function migratePresence(P) {
  if (!P || typeof P !== "object" || P.consentShape === CONSENT_SHAPE) return 0;
  let n = 0;
  const C0 = P.consent ?? {}, friendsOf = (w) => (Array.isArray(C0[w]?.friends) ? C0[w].friends : []);
  const befriended = new Set(Object.keys(C0).filter((w) => friendsOf(w).some((f) => f !== w && friendsOf(f).includes(w))));
  for (const [who, t] of Object.entries(C0)) { if (!t || typeof t !== "object") continue;
    const old = ["switch", "over", "preset", "cells", "paused", "friends", "delegates"].filter((k) => Object.hasOwn(t, k)); if (!old.length) continue;
    const sw = switchOf(t);
    if (sw === "refuse" || sw === "ask") { t.move = false; t.touch = false; } else if (sw === "accept") t.move = true;
    for (const c of closedOf(t, sw)) (t.closed ??= dict())[c] = true;
    if (befriended.has(who) && isTable(t)) { const row = rowOf(t, "friends");
      for (const c of CLASSES) if (row[c] !== "allow") { if (GATE_OF[c]) t[GATE_OF[c]] = false; else (t.closed ??= dict())[c] = true; } }
    for (const [who, row] of Object.entries(t.over ?? {})) { if (!isWho(who) || !row || typeof row !== "object") continue;
      const cells = Object.entries(row).filter(([, c]) => c && typeof c === "object"), yes = new Set(cells.filter(([, c]) => c.mode === "allow" && c.until === undefined).map(([k]) => classOf(k)));
      if (cells.some(([, c]) => c.mode === "deny" || c.mode === "ask")) (t.block ??= dict())[who] = true;
      else if (!t.paused && ENFORCED.every((c) => yes.has(c)) && UNGATED.every((c) => !t.closed?.[c] || yes.has(c))) (t.allow ??= dict())[who] = true; }
    for (const k of old) delete t[k]; n++; }
  for (const k of ["asks", "asked", "askSeq", "cool"]) if (Object.hasOwn(P, k)) { delete P[k]; n++; }
  for (const r of Object.values(P.reaches ?? {})) if (r && Object.hasOwn(LEGACY_CLASS, r.cls)) r.cls = classOf(r.cls);
  P.consentShape = CONSENT_SHAPE; return n;
}

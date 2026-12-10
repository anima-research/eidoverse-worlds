import { TRACK } from "../../mover.js";
import { baseOf } from "../componentspec.js";
import { offChain } from "../simlayer.js";
import { feetOn } from "../../shove.js";
import { r3 } from "../round.js";
import { UP } from "./ctx.js";
import { refuse, said } from "./refuse.js";
import { lockedC } from "./storage.js";
import { ancestors, descendants, ownAabb, worldT } from "./math.js";
import { isSocketC } from "./sockets.js";
const lacks = (...a) => UP.lacks(...a);
const lastTouch = (...a) => UP.lastTouch(...a);
const lockCheck = (...a) => UP.lockCheck(...a);
const needWords = (...a) => UP.needWords(...a);

function occupantOf(w, st, who) { const s = w.presence.occupants?.[who];
  return s && typeof s.to === "string" && isSocketC(st.entities[s.to]?.c) && !offChain(st, s.to) ? s : null; }
const setOccupant = (w, who, to, near = false) => { (w.presence.occupants ??= {})[who] = { to, since: w.entries.length, t: w.pace ? w.pace() : w.now(), ...(near ? { near: true } : {}) }; w.presenceDirty = true; };
const clearOccupant = (w, who) => { if (w.presence.occupants?.[who]) { delete w.presence.occupants[who]; w.presenceDirty = true; } };
function vacateAt(w, st, who, seat) {
  const b = w.presence.bodies?.[who]; if (!b || !st?.entities[seat] || w.presence.occupants?.[who]?.near !== true) return null;
  const at = worldT(st, seat).pos.map(r3); if (!at.every(Number.isFinite)) return null;
  w.presence.bodies[who] = { ...b, at, ts: w.pace ? w.pace() : w.now(), tokens: TRACK.cap }; w.presenceDirty = true;
  return at;
}
function occupantOn(w, st, sock, actor) {
  for (const who of Object.keys(w.presence.occupants ?? {})) if (who !== actor && w.presence.bodies[who] && occupantOf(w, st, who)?.to === sock) return { who };
  const thing = Object.keys(st.entities).find((k) => st.entities[k].c.parent?.to === sock); return thing ? { thing } : null; }
function leftOccupied(w, st, actor, to) {
  const s = occupantOf(w, st, actor); if (!s) return clearOccupant(w, actor);
  const p = worldT(st, s.to).pos;
  if (Math.hypot(to[0] - p[0], to[2] - p[2]) > 1) clearOccupant(w, actor);
}
function occupant(w, st, id, actor) {
  const fam = new Set([id, ...descendants(st, id)]);
  for (const who of Object.keys(w.presence.occupants ?? {})) { const s = occupantOf(w, st, who); if (who !== actor && s && fam.has(s.to)) return { who, how: "sits on" }; }
  const boxes = [...fam].map((k) => ownAabb(st, k)).filter(Boolean);   // each of the family, pieces included
  for (const [who, b] of Object.entries(w.presence.bodies)) if (who !== actor && Array.isArray(b?.at) && boxes.some((x) => feetOn(x, b.at))) return { who, how: "is standing on" };
  return null;
}
const MOVES_BODIES = (comp) => comp === "transform" || comp === "parent" || baseOf(comp) === "motion";
function vacatesFor(w, st, who, norm) {
  const cap = who.cap; if (cap && ["rest", "system", "handle"].includes(cap.kind)) return [];
  const occupants = Object.keys(w.presence.occupants ?? {}).filter((k) => k !== who.actor); if (!occupants.length) return [];
  const rootOf = (id) => { const a = ancestors(st, id); return a.length ? a[a.length - 1] : id; };
  const from = cap?.kind === "reaction" ? cap.ids[0] : cap?.kind === "script" ? cap.id : null;
  const own = from && st.entities[from] ? rootOf(from) : null;
  const key = cap?.kind === "reaction" ? "reactions" : cap?.kind === "script" ? cap.key : null;
  const unchangedSinceSat = (since) => Number.isInteger(since) && [from, ...ancestors(st, from)].every((id, k) =>
    (lastTouch(w, id, "parent", { authored: true })?.seq ?? -1) < since && (k > 0 || (lastTouch(w, from, key, { authored: true })?.seq ?? Infinity) < since));
  const out = new Map();
  for (const op of norm) {
    if (op.op === "create" || op.comp === undefined || !MOVES_BODIES(op.comp) || !st.entities[op.id]) continue;
    const fam = new Set([op.id, ...descendants(st, op.id)]);
    for (const r of occupants) { if (out.has(r)) continue; const s = occupantOf(w, st, r); if (!s || !fam.has(s.to)) continue;
      if (own && rootOf(s.to) === own && unchangedSinceSat(s.since)) continue;
      out.set(r, { who: r, socket: s.to, host: st.entities[s.to]?.c.parent?.to ?? null, id: op.id, field: op.comp }); } }
  return [...out.values()];
}
const vacateWhy = (u) => `${u.id}.${u.field} was changed by someone else, and it moves what ${u.who} occupied: they were let go where they were, standing (occupying is consent to the seat's own motion, not to anyone's edit)`;
function occupiedRefuse(w, st, id, actor, what) {
  const o = occupant(w, st, id, actor);
  if (o) refuse("occupied", `${said(o.who)} ${o.how} ${id} (or something on it), so it can't be ${what}`, "wait till they get up or step off", { by: o.who });
}
function occupyRights(w, st, s, who, role, norm, made) {
  const cap = who.cap; if (cap && cap.kind !== "reaction" && cap.kind !== "script") return;
  const holder = cap?.kind === "reaction" ? cap.author : cap?.kind === "script" ? cap.sponsor : who.actor;
  // a socket is part of its host, and a piece (parent.piece) part of the thing it is attached to: either one joining or
  // leaving is an edit of that host (its rights to join, its lock both ways)
  const hosts = new Map(); const joins = new Set();
  const hostOf = (c, piece) => (piece ? (c?.parent?.piece === true ? c.parent.to : null) : isSocketC(c) ? c.parent?.to : null);
  for (const op of norm) { const was = st.entities[op.id]?.c, now = s.entities[op.id]?.c;
    for (const piece of [false, true]) { const h0 = hostOf(was, piece), h1 = hostOf(now, piece);
      for (const h of [h0, h1]) if (h && !hosts.has(h)) hosts.set(h, { op, piece });
      if (h1 && h1 !== h0) joins.add(h1); } }
  for (const [h, { op, piece }] of hosts) { if (made.has(h) || !st.entities[h]) continue;
    const at = piece ? h + " (" + op.op + " " + op.id + (op.comp !== undefined ? "." + op.comp : "") + ")" : h + "'s sockets (" + op.op + " " + op.id + (op.comp !== undefined ? "." + op.comp : "") + ")";
    const as = { op: "set", id: h, comp: piece ? "parent" : "sockets" };
    const n = joins.has(h) ? lacks(w, st, holder, as, made, { viaCap: !!cap }) : null;
    const whose = cap ? " (" + said(holder) + "'s, whose rights this write carries)" : "; you are " + role;
    if (n && piece) refuse("rights", "Making " + op.id + " a piece of " + h + " counts as an edit of " + h + ", because a piece is part of its thing. That needs " + needWords(n) + (cap ? whose : ", and you are " + role) + ".",
      "Ask " + h + "'s builder or an owner. You can add pieces to your own things without asking.", { needs: n, host: h });
    if (n) refuse("rights", "a socket is part of its host, so " + op.id + " is an edit of " + at + ": that needs " + needWords(n) + whose, "ask " + h + "'s builder or an owner; a socket on a thing of your own needs nothing more", { needs: n, host: h });
    const k = lockedC(st.entities[h]?.c) ? h : ancestors(st, h).find((x) => lockedC(st.entities[x]?.c));
    if (k) lockCheck(w, st, who, role, k, { ...as, id: op.id }, at); }
}
export { clearOccupant, leftOccupied, occupiedRefuse, occupantOf, occupyRights, setOccupant, occupantOn, vacateAt, vacateWhy, vacatesFor };

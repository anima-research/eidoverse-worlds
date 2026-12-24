// objects — an object is a root and its parts (Resonite's ObjectRoot): an entity carrying the `object-root` component
// marks the top of one, and every descendant down to the next root is one of its parts. An entity belongs to its
// nearest object-root ancestor-or-self, and with none to itself, so a world without roots reads as before. A click,
// use or grab on a part goes to its object; the object's box and collider are its parts' together.
import { BODY_COMPONENTS, COMPONENTS } from "./component-spec.js";
import { r3, r6 } from "./round.js";

export const ROOT = "object-root";
/** A component as written by hand: physics without the shape the authority stamps on it. */
export const unstampShape = (k, v) => (k === "physics" && v && typeof v === "object" && !Array.isArray(v) ? (({ shape, ...rest }) => rest)(v) : v);
/** Whether components `c` mark the top of an object: an object-root, and no socket. A socket is never a root (even one
 *  given a socket after it was made a root: the root stands in the record and counts again once the socket is gone). */
export const isRootC = (c) => c?.[ROOT] !== undefined && c?.socket === undefined;
/** The components besides parent that decide what a thing and the things under it belong to (what rootOf reads). A
 *  live change to one re-reads membership: the browser's colliders (models.js onComp) and an agent's ground (agent.ts). */
export const MEMBERSHIP = [ROOT, "socket"];
/** The object `id` belongs to: its nearest ancestor-or-self carrying object-root, else `id` itself. A socket is never
 *  a root and never a part: it answers for itself, so use {id: socket} takes that seat, and the climb stops at one (what
 *  hangs under a socket isn't a part of the object the socket hangs on). `rec(k)`: k's components ({parent?,
 *  "object-root"?, socket?}, parent.to in the same id space), undefined when k doesn't exist. */
export function rootOf(rec, id) {
  let at = id;
  for (let n = 0; n < 64; n++) {
    const c = rec(at); if (c === undefined || c === null) return id;
    if (c.socket !== undefined || c[ROOT] !== undefined) return isRootC(c) ? at : id;   // the climb stops at a root or a socket
    const up = c.parent?.to; if (typeof up !== "string" || up === id) return id;
    at = up;
  }
  return id;
}
/** An object's parts: its descendants whose object (rootOf) is `id`, depth first; none unless `id` is a root. Read off
 *  rootOf itself, so x is a part of y exactly when rootOf(x) === y and x !== y (object-root-check SK3). The walk
 *  stops below a descendant that isn't a part: nothing under it can be one. `kids(k)`: k's children's ids. */
export function partsOf(rec, kids, id) {
  const out = [];
  const walk = (at, n) => { if (n > 64) return;
    for (const k of kids(at) ?? []) if (k !== id && rec(k) && rootOf(rec, k) === id) { out.push(k); walk(k, n + 1); } };
  walk(id, 0); return out;
}
/** What `id` goes back with when an undo moves `moved`: the object of the highest thing it moves at or above `id`, else
 *  `id`'s own object (undo.js sets aside by this key, so no root comes back without its parts and nothing comes back
 *  under a parent that isn't). Idempotent, and shared by `id` and its highest moved ancestor (object-root-check UK1). */
export function movedWith(rec, moved, id) {
  let top = rootOf(rec, id), at = id;
  for (let n = 0; n < 64; n++) { if (moved.has(at)) top = rootOf(rec, at); const up = rec(at)?.parent?.to; if (typeof up !== "string" || up === id) break; at = up; }
  return top;
}
/** Build mode's click on `hit` with `selected` the current pick: the object first, then (clicked again) the part under
 *  the pointer, as Unity's scene view picks a selection base ("First click selects the base / Second click selects the
 *  topmost", SceneViewPicking.cs). Alt can't be the modifier here: Alt+drag orbits the edit camera. */
export function clickPick(hit, selected, objectOfHit) {
  const t = objectOfHit(hit);
  return t !== hit && selected !== t && selected !== hit ? t : hit;
}
/** rootOf on the authority's fold state ({entities: {id: {c}}}). */
export const objectIn = (st, id) => rootOf((k) => st?.entities?.[k]?.c, id);
/** rootOf on a view's entities ({id: {parent?, …components}}): the client's and agents' records. */
export const objectInView = (ents, id) => rootOf((k) => ents?.[k], id);

/** The model an object draws: its own, else its first part's that draws one (depth first), as after set-origin moved it
 *  to a body part. `rec(k)`: k's components or undefined; `kids(k)`: its children's ids. */
export function drawnModel(id, rec, kids) {
  const m = rec(id)?.model; if (typeof m === "string" && m) return m;
  for (const k of partsOf(rec, kids, id)) { const pm = rec(k)?.model; if (typeof pm === "string" && pm) return pm; }
  return null;
}
/** What an object is called where people read it: its label, else the name of the model it draws (modelLabel(model), or
 *  the model itself), else its id. Every name shown for an object comes from here (object-root-check NM1). */
export function objectName(id, rec, kids, modelLabel) {
  const l = rec(id)?.label; if (typeof l === "string" && l) return l;
  const m = drawnModel(id, rec, kids); return m == null ? id : (modelLabel(m) ?? m);
}

const qrot = ([x, y, z, w], [vx, vy, vz]) => { const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)]; };
const toBody = (k) => BODY_COMPONENTS.includes(k) || k.startsWith("motion:") || k.startsWith("look-at:");   // a keyed motion or look-at moves a node of the model: it goes with the model
// componentspec's frame / hostFrame markers: a field path ("*" each key or item, "" the whole component) and what moving
// the origin does to it ("point", "points") or why it can't move yet
const isPt = (v) => Array.isArray(v) && v.length >= 3 && [0, 1, 2].every((i) => Number.isFinite(v[i]));
function walk(v, segs, fn) {
  if (!segs.length) return fn(v);
  if (v == null || typeof v !== "object") return v;
  const [h, ...rest] = segs;
  if (h === "*") return Array.isArray(v) ? v.map((x) => walk(x, rest, fn)) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, rest, fn)]));
  if (!Object.hasOwn(v, h)) return v;
  return Array.isArray(v) ? v.map((x, k) => (String(k) === h ? walk(x, rest, fn) : x)) : { ...v, [h]: walk(v[h], rest, fn) };
}
const marksOf = (name, which) => Object.entries(COMPONENTS[name.split(":")[0]]?.[which] ?? {});
/** One component's own-frame fields carried by `d` (the origin's move, own frame before scale): {value} or {refused}. */
function carry(name, value, which, d) {
  let v = value, why = null;
  const pt = (x) => (isPt(x) ? [...[0, 1, 2].map((i) => r6(x[i] - d[i])), ...x.slice(3)] : x);
  for (const [path, kind] of marksOf(name, which)) {
    const segs = path === "" ? [] : path.split(".");
    if (kind === "point") v = walk(v, segs, pt);
    else if (kind === "points") v = walk(v, segs, (x) => (Array.isArray(x) ? x.map(pt) : x));
    else walk(v, segs, (x) => { if (x !== undefined && x !== null && !why) why = kind; return x; });
  }
  return why ? { refused: why } : { value: v };
}
// The authority keeps a position to the millimetre in each frame: the parts' (shifted by d, its own frame before scale)
// and its own (moved by d turned and scaled, its parent's frame). Of the shifts on that grid within 1 mm of p, take the
// one whose move lands nearest the grid too, so what it draws doesn't creep: exact for an unturned thing at a scale of
// 1 or 2 (or a scale whose millimetre is whole), and a turned thing's drawing moves a fraction of a millimetre per gesture.
function snapShift(pos, q, s, p) {
  const P = p.map((v) => Math.round(v * 1e3)); let best = null;
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let k = -1; k <= 1; k++) {
    const d = [(P[0] + a) / 1e3, (P[1] + b) / 1e3, (P[2] + k) / 1e3], w = qrot(q, d.map((v, i) => v * s[i])).map((v, i) => pos[i] + v);
    const err = Math.max(...w.map((v) => Math.abs(v - r3(v)))), far = a * a + b * b + k * k;
    if (!best || err < best.err - 1e-9 || (err <= best.err + 1e-9 && far < best.far)) best = { d, at: w.map(r3), err, far }; }
  return best;
}
/** What leaves a thing when its origin moves: what it draws goes to its body part, and its pivot goes (originPlan drop). */
const leavesRoot = (k) => toBody(k) || k === "pivot";
/** Whether a component of a thing whose origin an act moved is tied to that origin, so that undoing the move without it
 *  would leave it wrong: the thing's place (transform, parent, the thing itself), what originPlan takes off it
 *  (leavesRoot), or a field marked as placed in its frame (`frame`; a child's `hostFrame`), which originPlan shifts.
 *  Read from originPlan's own tables (object-root-check UN11). `kid`: it is one of the thing's children. */
export const originCoupled = (comp, kid = false) => comp === undefined || comp === "transform" || comp === "parent"
  || (kid ? marksOf(comp, "hostFrame").length > 0 : leavesRoot(comp) || marksOf(comp, "frame").length > 0);
/** "Set origin here": the writes that move a thing's origin to `p` (its own frame, before scale) and leave everything
 *  where it is in the world, as Godot's or Resonite's "insert parent" does. The thing keeps its id, behaviour, motion and
 *  whole transform; what it draws (BODY_COMPONENTS) moves to a new body part the first time; every child shifts, and
 *  each field componentspec marks as placed in the thing's frame (`frame`, a child's `hostFrame`) shifts with it.
 *  `rec` is the thing's fold record ({transform, parent?, model?, …components}); `kids` its children as [[id, record]].
 *  Returns {body: components | null, bodyTransform, drop: [names], transform, comps: [[name, value]], kids: [[id, transform]],
 *  kidComps: [[id, name, value]]}, or {refused: why} for what this can't carry yet: then the caller keeps a pivot. */
export function originPlan(rec, kids, p) {
  const c = rec ?? {}, why = [];
  if (c.physics?.kind === "dynamic") why.push("it is dynamic, and physics can't move a dynamic object with parts yet");
  if (["orbit", "path"].includes(c.motion?.type)) why.push(`it has ${c.motion.type === "orbit" ? "an orbit" : "a path"} that is laid out around where it stands`);
  if (c.collider !== undefined) why.push("it has collider settings, and its parts can't share them yet");
  // a reaction acts on its own thing's components: one that plays, sets or toggles what would move to the body part would
  // find nothing there, so the origin stays and a pivot is kept (the caller's fallback)
  const acted = Object.entries(c.reactions && typeof c.reactions === "object" ? c.reactions : {}).flatMap(([act, h]) => {
    const comp = h?.kind === "play" ? "sound" : h?.kind === "set" ? h.component : h?.kind === "toggle" ? (h.component ?? "openable") : null;
    return typeof comp === "string" && toBody(comp) && c[comp] !== undefined ? [`its '${act}' reaction uses its ${comp}, and that ${comp} would move to another part`] : []; });
  why.push(...acted);
  const t = c.transform ?? {}, pos = t.pos ?? [0, 0, 0], q = t.q ?? [0, 0, 0, 1], s = t.scale ?? [1, 1, 1];
  const { d, at } = snapShift(pos, q, s, p);
  const moved = Object.keys(c).filter(toBody), comps = [], kidComps = [];
  for (const k of Object.keys(c)) { if (toBody(k)) continue; const r = carry(k, c[k], "frame", d);
    if (r.refused) why.push(r.refused); else if (r.value !== c[k]) comps.push([k, r.value]); }
  for (const [id, kc] of kids) for (const k of Object.keys(kc ?? {})) { const r = carry(k, kc[k], "hostFrame", d);
    if (r.refused) why.push(r.refused); else if (r.value !== kc[k]) kidComps.push([id, k, r.value]); }
  if (why.length) return { refused: [...new Set(why)].join(", and ") };
  const body = moved.length ? Object.fromEntries(moved.map((k) => [k, unstampShape(k, c[k])])) : null;   // the authority measures its shape again
  const shift = (tr) => ({ ...tr, pos: [0, 1, 2].map((i) => r6((tr?.pos?.[i] ?? 0) - d[i])) });
  return { body, drop: Object.keys(c).filter(leavesRoot),
    bodyTransform: { pos: d.map((v) => r6(-v)), q: [0, 0, 0, 1], scale: [1, 1, 1] },
    transform: { pos: at, q, scale: s }, comps, kids: kids.map(([id, k]) => [id, shift(k?.transform)]), kidComps };
}

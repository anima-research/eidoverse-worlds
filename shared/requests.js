// requests — the authority requests an edit plans, in the protocol's terms.
// Every planner (editschema, hierarchy, the client's gestures, the agent's tools) builds these, and every
// sender sends them as they are: {verb, args}, one per change, or one `batch` for one gesture (= one act = one undo).
// Ids and component names arrive as the VIEW shows them (shared/protocol/view.js decodes the translator's x-- escapes)
// and are encoded here, once. A transform is always written whole ({pos, q, scale}); for a child it is LOCAL to its
// parent (PROTOCOL §2.3), exactly what the view shows as the child's pos/q/scale. Pure; browser, server, agent.
import { socketsIn } from "./sockbody.js";
import { enc, encName } from "./protocol/names.js";
import { isPlaceholder } from "./protocol/ids.js";
import { qNorm, qFromYaw, qWithHeading } from "./rot.js";
import { isFiniteVec3 } from "./protocol/is.js";
import { originPlan, ROOT } from "./protocol/objects.js";

const E = (id) => (id === "@world" || isPlaceholder(id) ? id : enc(String(id ?? "")));
const scale3 = (s) => (Number.isFinite(s) ? [s, s, s] : isFiniteVec3(s) ? [...s] : null);

/** set one component (value replaces it; `merge: true` merges an object value into the current one). */
export const set = (id, component, value, { merge = false } = {}) =>
  ({ verb: "set", args: { id: E(id), component: encName(String(component)), value, ...(merge ? { merge: true } : {}) } });
export const unset = (id, component) => ({ verb: "delete", args: { id: E(id), component: encName(String(component)) } });
/** remove a thing (and its children with it: the authority's rule). */
export const remove = (id) => ({ verb: "delete", args: { id: E(id) } });
/** use a thing (its reactions: a swing's push, a door's open). With no action the authority does the thing's one action,
 *  or names what it offers. */
export const use = (id, action = null, args = null) => ({ verb: "use", args: { id: E(id), ...(action != null ? { action: String(action) } : {}), ...(args ? { args } : {}) } });
/** make a thing. components: {name: value}; the transform is whole (missing parts default). The authority mints its id
 *  (writers never choose ids): pass null, or a placeholder ('$lamp') when the same request (a batch) refers to it
 *  or the reply's ids map should say what it became. */
export function create(id, { model = null, transform = {}, components = {}, from = null, part = false } = {}) {
  const bad = (v) => v != null && (typeof v !== "object" || Array.isArray(v));
  const comps = {}; let t = transform == null || bad(transform) ? {} : transform, raw = bad(transform) ? transform : undefined;
  for (const [k, v] of Object.entries(components)) { if (encName(k) === "transform") { if (bad(v)) raw = v; else if (v != null) t = { ...t, ...v }; } else comps[encName(k)] = v; }
  const field = (v, ok, dflt) => (v === undefined ? dflt : ok(v) ?? v);
  const whole = raw !== undefined ? raw : { pos: field(t.pos, (p) => (isFiniteVec3(p) ? [...p] : undefined), [0, 0, 0]), q: field(t.q, qNorm, [0, 0, 0, 1]), scale: field(t.scale, scale3, [1, 1, 1]) };
  return { verb: "create", args: { ...(id == null ? {} : { id: E(id) }), ...(model ? { model } : {}), ...(from ? { from } : {}), ...(part ? { part: true } : {}),
    components: { ...comps, transform: whole } } };
}

/** The whole transform after a pose edit, from what the view shows (`ent`: {pos, q, yaw, scale, scale3}). `patch`:
 *  pos?, q? (wins), yaw? (a heading: keeps a tilted thing's tilt, turns it about up), scale? (number or [x,y,z]). */
export function transformOf(ent, patch = {}) {
  const q0 = qNorm(ent?.q) ?? qFromYaw(Number.isFinite(ent?.yaw) ? ent.yaw : 0);
  const q = qNorm(patch.q) ?? (Number.isFinite(patch.yaw) ? qWithHeading(q0, patch.yaw) : q0);
  return {
    pos: isFiniteVec3(patch.pos) ? [...patch.pos] : isFiniteVec3(ent?.pos) ? [...ent.pos] : [0, 0, 0],
    q,
    scale: scale3(patch.scale) ?? scale3(ent?.scale3) ?? scale3(ent?.scale) ?? [1, 1, 1],
  };
}
/** move/turn/scale a thing (local to its parent if it has one). */
export const setTransform = (ent, id, patch) => set(id, "transform", transformOf(ent, patch));

/** ride `to`: parent + the local pose. `socket` names one of `to`'s socket children: the thing then rides THAT, and with
 *  no pose lands on it (identity). Otherwise, with no pose, the carrier's origin. A socket `to` doesn't have throws.
 *  Re-parenting to the parent it already has is just the pose. `world` is the view ({entities}). */
export function parent(world, id, to, { socket = null, pos = null, q = null, yaw = null } = {}) {
  const E0 = world?.entities ?? {};
  const ent = E0[id] ?? null;
  const kid = socket != null ? socketsIn(E0, to).find((x) => x.name === String(socket)) : null;
  if (socket != null && !kid) throw new Error(`${to} has no socket called '${socket}'`);
  if (kid) { to = kid.id; socket = null; }
  const local = {
    pos: isFiniteVec3(pos) ? pos : [0, 0, 0],
    q: qNorm(q) ?? (Number.isFinite(yaw) ? qFromYaw(yaw) : [0, 0, 0, 1]),
  };
  const t = set(id, "transform", { ...local, scale: scale3(ent?.scale3) ?? scale3(ent?.scale) ?? [1, 1, 1] });
  if (socket == null && ent?.parent?.to === to) return t;
  return batch([set(id, "parent", { to: E(to) }), t]);
}
/** stop riding: drop the parent and stand at a world pose (the caller computes it: hierarchy.worldPose). */
export const unparent = (ent, id, worldPatch) => batch([unset(id, "parent"), set(id, "transform", transformOf({ ...ent, parent: null }, worldPatch))]);

/** a socket child of `host`: `socket` {name, part?, accepts?, radius?} at a pose local to the host (scale 1), with a
 *  `station` when a person attaches there. One create; `id` null or a placeholder ('$seat'). */
export const addSocket = (host, socket, { id = null, pos = null, q = null, station = null } = {}) =>
  create(id, { transform: { ...(pos ? { pos } : {}), ...(q ? { q } : {}), scale: [1, 1, 1] }, components: { parent: { to: E(host) }, socket, ...(station ? { station } : {}) } });
/** "set origin here" (shared/protocol/objects.js originPlan) as one gesture: `rec` is the object's fold record, `kids` its
 *  children as [[id, record]], `p` the new origin in its own frame. {request} or {refused: why}. */
export function setOrigin(id, rec, kids, p) {
  const plan = originPlan(rec, kids, p); if (plan.refused) return plan;
  const ops = [];
  if (plan.body) { const { model = null, ...comps } = plan.body; ops.push(create("$body", { model, transform: plan.bodyTransform, components: { ...comps, parent: { to: E(id) } }, part: true })); }
  for (const k of plan.drop) ops.push(unset(id, k));
  ops.push(set(id, "transform", plan.transform));
  for (const [k, v] of plan.comps) ops.push(set(id, k, v));
  for (const [kid, tr] of plan.kids) ops.push(set(kid, "transform", tr));
  for (const [kid, k, v] of plan.kidComps) ops.push(set(kid, k, v));
  return { request: batch(ops) };
}
/** Group (Resonite's "parent under new slot", then RemoveChildrenObjectRoots): one new object at the middle of `things`
 *  ([[id, record]], each its fold record, all under the same parent or none), with each of them moved under it as a part:
 *  its transform made local to the new root, and its own object-root removed. {request} or {refused: why}. */
export function group(things, { label = null } = {}) {
  if (things.length < 2) return { refused: "To group things, select two or more of them." };
  const up = things[0][1]?.parent?.to ?? null;
  if (things.some(([, r]) => (r?.parent?.to ?? null) !== up)) return { refused: "Things can be grouped only when they hang under the same parent, or under none." };
  const P = things.map(([, r]) => r?.transform?.pos ?? [0, 0, 0]);
  const mid = [0, 1, 2].map((i) => Math.round((P.reduce((a, p) => a + p[i], 0) / P.length) * 1e3) / 1e3);
  mid[1] = Math.min(...P.map((p) => p[1]));   // it stands on the ground they stand on
  const ops = [create("$group", { transform: { pos: mid }, components: { [ROOT]: {}, ...(up ? { parent: { to: E(up) } } : {}), ...(label ? { label } : {}) } })];
  for (const [id, r] of things) { const t = r?.transform ?? {};
    ops.push(set(id, "parent", { to: "$group" }), set(id, "transform", { ...t, pos: (t.pos ?? [0, 0, 0]).map((v, i) => Math.round((v - mid[i]) * 1e6) / 1e6) }));
    if (r?.[ROOT] !== undefined) ops.push(unset(id, ROOT)); }
  return { request: batch(ops) };
}
/** one request for one gesture: a single op as itself, several as one batch (nested batches flattened). */
export function batch(ops) {
  const flat = ops.filter(Boolean).flatMap((o) => (o.verb === "batch" ? o.args.requests : [o]));
  if (!flat.length) return null;
  return flat.length === 1 ? flat[0] : { verb: "batch", args: { requests: flat } };
}
/** the (id, component) pairs a request sets — what a gesture's `expect` covers (ids as the authority has them). */
export function writesOf(req) {
  if (!req) return [];
  const ops = req.verb === "batch" ? req.args.requests : [req];
  return ops.filter((o) => o.verb === "set").map((o) => [o.args.id, o.args.component]);
}

import { materialsOf } from '../realize/material_draft.js';
import { OBJECT_ROOTS } from '../../../shared/protocol/features.js';
import { isMineMuted, allowUntrusted } from '../mediaprefs.js';
import { rotOrderFor, setRotOrder } from './viewprefs.js';
import { entities } from '../world.js';
import { boxOf } from '../realize/models.js';
import { state, loggedView, drawnRecord } from '../state.js';
import { net, replica } from '../net.js';
import { serverNow } from '../serverclock.js';
import { trustedOf } from '../../../shared/drafts.js';
import { enc } from '../../../shared/protocol/names.js';
import { inspectSchema, editOps, fieldAt } from '../../../shared/editschema.js';
import { namedParts } from '../parts.js';
import { sameRotation } from '../../../shared/euler.js';
import { localOf } from '../../../shared/hierarchy.js';
import { lightOf } from '../../../shared/components.js';
import { WORLD_ID, worldSchema, worldEditOps } from '../../../shared/worldentity.js';
import { showable } from '../../../shared/live-edit.js';
import { liveEdit } from './live-edit.js';
import * as Edits from './writes.js';
import { effectLookup } from '../realize/emitters.js';
import { readableEffect } from '../../../shared/particle_effects.js';
import { isOwner } from '../../../shared/protocol/roles.js';
const R2D = 180 / Math.PI;

const handlers = new Map();
let hooks = { casting: null };

export function registerHandler(group, fn) { if (!handlers.has(group)) handlers.set(group, []); handlers.get(group).push(fn); }
const liveExtras = [];
/** Adds a host's own live view of a thing to the inspector (realize/videos.js: this viewer's playback state). */
export function registerLive(fn) { liveExtras.push(fn); }
export function setEditHooks(h) { hooks = { ...hooks, ...h }; }

/** The view record of a placed thing as the log has it (shared/protocol/view.js viewOf): what the gizmo and the euler hint read. */
export const foldRecord = (id) => loggedView().entities?.[id] ?? null;
/** The fold record's components — exactly what shared/editschema.js reads. Never written here. */
export const recordFor = (id) => replica.st?.entities?.[enc(String(id))]?.c ?? null;
const eulerHints = new Map();
function eulerHint(id, rec) {
  const h = eulerHints.get(id);
  if (!h) return undefined;
  const order = rotOrderFor(id);
  const q = rec ? localOf(rec, loggedView().entities).q : null;
  return q && h.order === order && sameRotation(h.q, q, 1e-12) ? h.e : undefined;
}
export function liveFor(id) {
  const obj = entities.get(id); const rec = foldRecord(id);
  const drawn = obj && !obj.userData?.empty;
  return { casting: lightOf(rec) ? hooks.casting?.(id) : undefined, parts: drawn ? namedParts(obj) : undefined, materials: drawn ? materialsOf(obj) : undefined,
    euler: eulerHint(id, foldRecord(id)),
    rotOrder: rotOrderFor(id),
    world: loggedView().entities ?? {},
    objects: (net.requires ?? []).includes(OBJECT_ROOTS),
    box: boxOf(id),
    mutedForMe: isMineMuted(id), untrusted: allowUntrusted(),
    effects: (name) => { const d = effectLookup(name); return d ? readableEffect(d) : null; },   // its knobs and checks: what this build reads
    trusted: trustedHere(), mayTrust: mayTrust(),
    ...Object.assign({}, ...liveExtras.map((f) => { try { return f(id) ?? {}; } catch { return {}; } })),
  };
}
const trustedHere = () => trustedOf(replica.st?.entities?.['@world']?.c);
export const mayTrust = () => (net.myRights?.role === undefined ? undefined : isOwner(net.myRights));
export const mayShape = () => { const r = net.myRights; if (Array.isArray(r?.permissions)) return r.permissions.includes('editWorld'); return r?.role === undefined ? undefined : isOwner(r); };
/** The ground (the terrain, its named features, its sculpting) takes build, not editWorld: false = known not allowed. */
export const mayGround = () => { const r = net.myRights; return !Edits.rightsKnown(r) ? undefined : Edits.hasBuildRights(r); };
export const worldLive = () => ({ now: serverNow(), mayShape: mayShape(), mayGround: mayGround(), trusted: trustedHere(), mayTrust: mayTrust() });
/** A thing's fields, or the world's, as they are shown now: what is being dragged, and a value let go whose write is still on its
 *  way, stand in them. An edit is planned from the log's (planEdit). */
export function schemaFor(id) {
  if (id === WORLD_ID) return worldSchema(state.st, worldLive());
  const rec = drawnRecord(id, recordFor(id)); if (!rec) return { id, groups: [] };
  return inspectSchema(rec, id, liveFor(id));
}

/** A field's value as a person types it: degrees where the panel holds radians. */
const faceOf = (id, key, value) => (typeof value === 'number' && id !== WORLD_ID && fieldAt(schemaFor(id), key)?.deg ? value * R2D : value);
/** The authority ops ONE edit would send (shared/editschema.js editOps), computed but not sent — a multi-selection batches
 *  these across ids into one request (one act, one Ctrl+Z: the authority's undo). */
export function planEdit(id, key, value) {
  const k = key.slice(key.indexOf('.') + 1);
  if (key.startsWith('comp.') && k !== '+' && value === '' && recordFor(id)) return { ops: [], errors: [`${k}: empty — use "remove ${k}" to remove it`] };
  return plansOf(id, { [key]: faceOf(id, key, value) });
}
const movesPose = (ops) => ops.some((o) => (o.verb === 'batch' ? o.args.requests : [o]).some((x) => x.args?.component === 'transform'));

// ---- a value being dragged ----
let drag = null;   // { ids, edits, base, live }: the channels dragged now, over every thing selected, and their records when it began
const recordsOf = (ids) => Object.fromEntries(ids.filter((id) => id !== WORLD_ID).map((id) => [id, Edits.compsOf(id)]));
const plansOf = (id, edits) => { if (id === WORLD_ID) return worldEditOps(loggedView(), edits, worldLive()); const rec = recordFor(id); return rec ? editOps(rec, id, edits, liveFor(id)) : { ops: [], errors: [`${id} is not in the fold`] }; };
/** What requests would leave in the log, as [{id, comp, value}]: the values a drag may show (shared/live-edit.js). */
function valuesOf(ops) {
  const out = [];
  for (const { verb, args } of ops.flatMap((o) => (o.verb === 'batch' ? o.args.requests : [o]))) {
    const sky = verb === 'sky'; if (!sky && verb !== 'set') continue;
    const id = sky ? WORLD_ID : args.id, comp = sky ? 'sky' : args.component, c = replica.st?.entities?.[id]?.c;
    const op = { id, comp, value: sky ? args : args.merge ? Object.fromEntries(Object.entries({ ...c?.[comp], ...args.value }).filter(([, v]) => v !== null)) : args.value };
    if (showable(c, op)) out.push(op);
  }
  return out;
}
/** One step of a drag. The channels of a run each say theirs in the same turn, and are shown together after it. */
function dragTo(ids, key, value) {
  if (drag && drag.ids.join() !== ids.join()) endGesture();
  if (!drag) drag = { ids, edits: {}, base: recordsOf(ids), live: liveEdit() };
  else if (drag.live.overtaken()) drag.base = recordsOf(ids);
  drag.edits[key] = faceOf(ids[0], key, value);
  if (drag.due) return;
  const d = drag; d.due = true;
  queueMicrotask(() => { d.due = false; if (drag === d) d.live.show(valuesOf(d.ids.flatMap((id) => plansOf(id, d.edits).ops))); });
}
/** A drag ends with nothing written: Esc, back where it began, another selection. */
export function endGesture() { const d = drag; drag = null; d?.live.end(); }
/** Send what an edit of `keys` planned; the drag it ends, if it ends one, stays shown until the answer. */
function commit(ids, keys, ops, what) {
  const own = drag && drag.ids.join() === ids.join() && keys.some((k) => k in drag.edits) ? drag : null;
  if (own) { drag = null; if (ops.length) own.live.show(valuesOf(ops)); }
  const reply = ops.length ? Edits.sendOps(ops, { what, ...(ids[0] === WORLD_ID ? { expect: false } : { base: own?.base }) }) : null;
  own?.live.end(reply);
  return reply;
}
/** Send several things' plans ([id, planEdit's]) as one request: one act, one Ctrl+Z. A rotate-order pick stays this viewer's: nothing is sent. */
function commitPlans(plans, keys, what) {
  const ops = plans.flatMap(([, p]) => p.ops), errors = plans.flatMap(([, p]) => p.errors), ids = plans.map(([id]) => id);
  const reply = commit(ids, keys, ops, `${what} of ${ids.length > 1 ? `${ids.length} things` : ids[0] === WORLD_ID ? 'the world' : ids[0]}`);
  for (const [id, p] of plans) {
    if (p.rotOrder) setRotOrder(id, p.rotOrder);
    if (p.euler) eulerHints.set(id, p.euler); else if (movesPose(p.ops)) eulerHints.delete(id);
  }
  return { ok: !errors.length, errors, ops, reply };
}

/** One field of a thing, of several (`id` an array: the same value on each) or of the world. opts.live: it is being dragged, so it is
 *  shown and not written; with opts.end the drag is over and nothing is. */
export function commitEdit(id, key, value, opts = {}) {
  if (opts.live) { if (opts.end) endGesture(); else dragTo([id].flat(), key, value); return { ok: true, live: true }; }
  if (Array.isArray(id)) return commitEach(new Map(id.map((x) => [x, value])), key);
  if (id !== WORLD_ID) {
    if (!recordFor(id)) return { ok: false, errors: [`${id} is not in the fold`] };
    const dot = key.indexOf('.'), group = key.slice(0, dot), k = key.slice(dot + 1);
    for (const h of handlers.get(group) ?? []) {
      try { if (h(id, entities.get(id), k, value)) return { ok: true, handled: true }; } catch (e) { console.warn(`[inspect] ${group} handler`, e); }
    }
  }
  const plan = planEdit(id, key, value), { euler, asks } = plan;
  return { ...commitPlans([[id, plan]], [key], key), ...(euler ? { euler } : {}), ...(asks?.length ? { asks } : {}) };
}
/** One field of several things, each its own value (id → value), as one request. */
export const commitEach = (values, key) => commitPlans([...values].map(([id, v]) => [id, planEdit(id, key, v)]), [key], key);

/** Several channels in ONE request (one undo step): {'pos.x': 0, 'pos.y': 0, …}, FACE values (degrees for rotate).
 *  `id` may be an array (a multi-select: each thing from its own record) or WORLD_ID (worldEditOps over every field at
 *  once), and `edits` a function of the id where they differ. The transform's reset keys and a scrubbed run of channels use it. */
export function commitMany(id, edits, what) {
  const each = [id].flat().map((one) => [one, typeof edits === 'function' ? edits(one) : edits]);
  return commitPlans(each.map(([one, e]) => [one, plansOf(one, e)]), each.flatMap(([, e]) => Object.keys(e)), what);
}

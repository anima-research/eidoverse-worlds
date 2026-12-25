import { bus } from '../base.js';
import { net, sendRequest, replica, replicaActive, sendDrag } from '../net.js';
import { entities } from '../world.js';
import { enc, actorName } from '../../../shared/protocol/names.js';
import { idOut, viewState } from '../../../shared/protocol/view.js';
import { materialize } from '../../../shared/protocol/component-spec.js';
import { r3 } from '../../../shared/protocol/round.js';
import { foldSkyEntry } from '../../../shared/forecast.js';
import { loggedView } from '../state.js';
import { serverNow } from '../server-clock.js';
import * as OP from '../../../shared/requests.js';
import { refusalText, lockVerb, lockQuestion, lockChoices, lockBody } from '../../../shared/protocol/refusal.js';
import { plain, warnPlain, nameOf as thingName } from '../ui/entity-names.js';
import { chooseCenter } from './confirm-center.js';
import { chooseXR, xrActive } from '../xr/xr-ask.js';
import { flashHint, toast, claimStatus } from '../ui/ui.js';
import { isOwner } from '../../../shared/protocol/roles.js';
import { levelFor } from '../../../shared/protocol/perceive.js';

export { replicaActive };
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const idIn = (id) => (id === '@world' ? id : enc(String(id)));
export { idOut };
/** a person's display name for an actor id (the authority directory's, via names.js; never the log's) */
export const nameOf = (id) => actorName(id);

const undoStack = [];
const redoStack = [];
bus.on('my-acts', (m) => { undoStack.splice(0, undoStack.length, ...(Array.isArray(m) ? m : [])); redoStack.length = 0; });
export const stacks = () => ({ undo: [...undoStack], redo: [...redoStack] });

// ---- my edits still on their way ----
// An edit is planned, and its `expect` written, as if this viewer's requests before it had landed: the authority takes one
// connection's in the order sent (server/request-wire.ts inOrder), and a request leaves this list with its reply, which follows
// its log entry. If one of them is refused, or somebody else gets in between, the value expected isn't there and the later edit is refused.
let onWay = [];   // [{ops, at, reply}], oldest first; a new array at every change
async function ask(verb, args) {
  if (args.dry) return sendRequest(verb, args);
  const mine = { ops: verb === 'batch' ? args.requests : [{ verb, args }], at: serverNow(), reply: null };
  onWay = [...onWay, mine];
  mine.reply = await sendRequest(verb, args);
  onWay = onWay.filter((x) => x !== mine);
  if (!mine.reply.ok) bus.emit('edit-dropped');
  return mine.reply;
}
const isSky = (o) => o.verb === 'sky' || o.verb === 'weather';
const onto = (o) => (isSky(o) ? '@world' : o.args.id);
/** What a set leaves of a component that was `was`: its value, or that merged in. */
export const setOnto = (was, { value, merge }) => (merge ? Object.fromEntries(Object.entries({ ...was, ...value }).filter(([, v]) => v !== null)) : value);
/** …as the authority stores it (authority/writes.js resolve): its defaults written in, a position to the millimetre, a turn of length 1. */
const stored = (comp, v) => materialize(comp, comp === 'transform' && Array.isArray(v?.pos) ? { ...v, pos: v.pos.map(r3) } : v).value;
/** The fold record `c` of `id` with these requests laid over it, in order. */
function laid(id, c, sent) {
  for (const { ops, at } of sent) for (const o of ops) {
    if (onto(o) !== id) continue;
    const k = o.args.component;
    if (isSky(o)) c = { ...c, sky: stored('sky', foldSkyEntry(c.sky, { verb: o.verb, args: o.args, ts: at, seq: 0 })) };
    else if (o.verb === 'set') c = { ...c, [k]: stored(k, setOnto(c[k], o.args)) };
    else if (o.verb === 'delete' && k) { c = { ...c }; delete c[k]; }
  }
  return c;
}
/** A thing's fold record as an edit is planned from it: the log's, and this viewer's edits on their way. Never written here. */
export const recordFor = (id) => { const c = replica.st?.entities?.[idIn(id)]?.c; return c ? laid(idIn(id), c, onWay) : null; };
let view = {};   // the last one made
/** The world view as an edit is planned from it: recordFor, for every thing at once. */
export function plannedView() {
  const log = loggedView(); if (view.log === log && view.sent === onWay) return view.is;
  const es = replica.st?.entities ?? {}, ids = [...new Set(onWay.flatMap((x) => x.ops.map(onto)))].filter((id) => Object.hasOwn(es, id));
  if (!ids.length) return log;
  const { entities, recentChat: _, chatTotal: _n, ...world } = viewState({ entities: Object.fromEntries(ids.map((id) => [id, { ...es[id], c: laid(id, es[id].c, onWay) }])) });
  return (view = { log, sent: onWay, is: { ...log, ...(ids.includes('@world') ? world : {}), entities: { ...log.entities, ...entities } } }).is;
}
/** A thing's components as an edit is planned from them (a copy), or null. */
export function compsOf(id) { const c = recordFor(id); return c ? clone({ ...c }) : null; }
/** Where a gesture on `id` starts from, for its release's expect: the log's record and the edits on their way over it, kept
 *  apart, since one of those may be refused before the release. */
export function startOf(id) { const e = replica.st?.entities?.[idIn(id)]; return e ? { c: clone({ ...e.c }), sent: onWay } : null; }
/** expect entries for these things' components, from `base` (id → startOf, a gesture's start) or as they are planned now. */
export function expectOf(ids, comps, base = null) {
  const out = [];
  for (const id of ids) { const b = base?.[id], c = b ? laid(idIn(id), b.c, b.sent.filter((x) => x.reply?.ok !== false)) : compsOf(id); if (!c) continue;
    for (const k of comps) out.push(k in c ? { id: idIn(id), component: k, value: clone(c[k]) } : { id: idIn(id), component: k }); }
  return out;
}

/** The (id, component) pairs a request sets: what a gesture's expect covers. */
export function writesOf(req) {
  const ops = req.verb === 'batch' ? req.args.requests : [req];
  return ops.filter((o) => o.verb === 'set').map((o) => [idOut(o.args.id), o.args.component]);
}

/** Are this viewer's rights known yet? (false during the brief pre-snapshot window). */
export const rightsKnown = (r = net.myRights) => !(r?.role === undefined && !Array.isArray(r?.permissions));
/** Does `r` carry `inspect`? Rights with no permissions list (older server) fall back to owner. */
export const hasInspectRights = (r = net.myRights) => (Array.isArray(r?.permissions)
  ? r.permissions.includes('inspect')
  : isOwner(r));
/** Does `r` carry both `build` and `inspect` (PROTOCOL §7: you cannot change what you cannot inspect)?
 *  Rights with no permissions list (older server) fall back to owner. */
export const hasBuildRights = (r = net.myRights) => (Array.isArray(r?.permissions)
  ? r.permissions.includes('build') && r.permissions.includes('inspect')
  : isOwner(r));
/** This client's per-thing access level ("none" | "see" | "inspect" | "edit"), via the shared perceive.js levelFor. */
export const clientLevelFor = (id, r = net.myRights) => levelFor(
  replica.st,
  { can: { inspect: hasInspectRights(r), build: hasBuildRights(r) } },
  idIn(id),
  net.you ?? null,
);

/** May this viewer lift a lock? By build + inspect rights. The authority decides either way; this
 *  only chooses between the "Move anyway" dialog and the refusal. */
export const mayLift = () => hasBuildRights();
/** Authority ops to unbind a script id ("<thing>/<name>" or "imported-behavior:<key>"). */
export const unbindOps = (id) => { const s = String(id); const i = s.indexOf('/');
  return s.startsWith('imported-behavior:') ? [OP.unset('@world', s)] : i > 0 ? [OP.unset(s.slice(0, i), `script:${s.slice(i + 1)}`)] : []; };

/** Put a thing back where the log has it (a refused or cancelled gesture), and tell everyone who watched the drag. The
 *  sample ends the drag: the gesture is over, so it must not reopen a claim on anyone's screen. `only`: the pose's properties to put back, else every one. */
export function revertPose(id, only = null) {
  bus.emit('pose-revert', only ? { id, only } : { id });
  if (only && only.every((k) => k === 'mesh')) return;
  const o = entities.get(id); if (!o) return;
  const q = o.quaternion; const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.x * q.x + q.y * q.y));
  sendDrag(id, [o.position.x, o.position.y, o.position.z], yaw, [q.x, q.y, q.z, q.w], { end: true, scale: o.scale.toArray() });
}

const POSE = ['transform', 'mesh'];
let gens = 0; const newest = new Map();
const slot = (id, k) => `${id}\n${k}`;
const take = (pairs) => { const g = ++gens; for (const [id, k] of pairs) newest.set(slot(id, k), g); return g; };
/** A gesture takes these things' `comps` (a drag: the transform): returns its generation (the newest of each). */
export const hold = (ids, comps = ['transform']) => take(ids.flatMap((id) => comps.map((k) => [id, k])));
/** Put back where the log has it the properties of each of `ids` that generation `g` is still the newest edit of (0 holds nothing). */
export function putBack(g, ids) { for (const id of ids) { const ks = g ? POSE.filter((k) => newest.get(slot(id, k)) === g) : []; if (ks.length) revertPose(id, ks); } }
/** The generation that holds where `id` stands: the newest edit or drag of it (0: none yet). */
export const poseHeldBy = (id) => newest.get(slot(id, 'transform')) ?? 0;
/** Is generation `g` still the newest edit of some property of `id`'s pose? */
export const holds = (g, id) => !!g && POSE.some((k) => newest.get(slot(id, k)) === g);
const posedBy = (req) => writesOf(req).filter(([, k]) => POSE.includes(k));

export const NO_BUILD_RIGHTS = 'You do not have builder permissions in this world.';
export function warnNoBuildRights() { toast(NO_BUILD_RIGHTS, 'warn', 5000); return false; }

/** Show a refusal in a person's words (entity-names.js: no code, no tool syntax, things by their labels). The authority's whole
 *  answer, as an agent's tool returns it, goes to the console and rides the event as agentText. */
export function showRefusal(what, r) {
  const text = (r?.refused?.code === 'rights' && !hasBuildRights() && r.refused.needs === 'build') ? NO_BUILD_RIGHTS : plain(what, r);
  const agentText = refusalText(what, r);
  console.info('[editwrites] refused:', agentText);
  toast(text, 'warn', 9000);
  bus.emit('edit-refused', { what, refused: r.refused, text, agentText });
  return text;
}
export function showWarnings(what, r) {
  const ws = Array.isArray(r?.warnings) ? r.warnings.filter((w) => w && w.kind !== 'unchecked') : [];
  if (!ws.length) return null;
  const text = `Done, but ${ws.slice(0, 3).map(warnPlain).join('; ')}${ws.length > 3 ? ` (and ${ws.length - 3} more)` : ''}`;
  claimStatus('warn', { priority: 3, content: text, ttl: 6000 });
  bus.emit('edit-warned', { what, warnings: ws, text });
  return text;
}

const inflight = new Set();
const settled = () => Promise.allSettled([...inflight]);
/** One request, waiting for the authority. opts: {what, record = true}. Returns the final reply. */
export function send(req, opts = {}) {
  const p = sendNow(req, opts); inflight.add(p); p.finally(() => inflight.delete(p));
  return p;
}
function lockRounds(req) {
  const st = replica.st?.entities ?? {}; const ops = req?.verb === 'batch' ? (req.args?.requests ?? []) : [req]; const seen = new Set();
  for (const o of ops) for (let k = o?.args?.id, n = 0; k != null && !seen.has(k) && n++ < 64; k = st[k]?.c?.parent?.to) seen.add(k);
  return Math.max(8, seen.size);
}
const dropAct = (stack, act) => { const i = stack.lastIndexOf(act); if (i >= 0) stack.splice(i, 1); };
const remember = (act) => { undoStack.push(act); if (undoStack.length > OP.UNDO_DEPTH) undoStack.shift(); redoStack.length = 0; };
/** Was this refused only because an edit it was planned on (one of `before`) was? That refusal has been said. A locked one is still being asked about. */
const follows = ({ refused: x }, before) => x?.code === 'changed' && before.some(({ ops, reply }) => reply && !reply.ok && reply.refused?.code !== 'locked' && ops.some((o) => onto(o) === x.id && (isSky(o) ? 'sky' : o.args.component) === x.component));
async function sendNow(req, { what = req.verb, record = true } = {}) {
  const posed = posedBy(req); const mine = [...new Set(posed.map(([id]) => id))]; const g = posed.length ? take(posed) : 0;
  bus.emit('edit-sending', { req, what });
  const before = onWay;
  let r = await ask(req.verb, req.args);
  let cancelled = false, lifted = 0;
  for (let round = 0, rounds = lockRounds(req); round < rounds && !r.ok && r.refused?.code === 'locked' && r.refused?.mayLift !== false && req.args?.throughLock !== true && mayLift(); round++) {
    const verb = lockVerb(req);
    const destructive = verb === 'Delete' || verb === 'Replace';
    const choices = lockChoices(verb).filter((c) => record || c.v !== 'unlock').map((c) => (destructive && c.v === 'through' ? { ...c, danger: true } : c));
    console.info('[editwrites] lock:', refusalText(what, r));
    const choice = await (xrActive() ? chooseXR : chooseCenter)({ title: lockQuestion(verb), body: lockBody(r, req.args?.id, thingName), choices, cancel: 'cancel', ...(destructive ? { focus: 'cancel' } : {}) });   // a DOM card isn't drawn in a headset (xr-ask.js)
    bus.emit('edit-lock-asked', { what, yes: choice === 'through', choice });
    if (choice === 'through') { r = await ask(req.verb, { ...req.args, throughLock: true }); break; }
    if (choice !== 'unlock') { cancelled = true; break; }
    // the question may have waited (xr/xr-ask.js queues it): lift only the lock it named, as it stands. The refusal's reason
    // names its setter and the act that set it, so a lock lifted and set again reads differently; then the request is
    // tried again, and a lock still there is asked about afresh (or a lock gone lets it through)
    const now = await ask(req.verb, { ...req.args, dry: true });
    if (now.refused?.code !== 'locked' || now.refused.lock !== r.refused.lock || now.refused.reason !== r.refused.reason) { r = now.ok ? await ask(req.verb, req.args) : now; continue; }
    const k = r.refused.lock;
    const u = await ask('delete', { id: k, component: 'lock' });
    if (!u.ok) { r = u; what = `unlock ${idOut(k)}`; break; }
    if (Number.isInteger(u.act)) remember(u.act); lifted++;
    bus.emit('edit-done', { what: `unlock ${idOut(k)}`, req: { verb: 'delete', args: { id: k, component: 'lock' } }, reply: u });
    r = await ask(req.verb, req.args);
  }
  if (r.ok) {
    if (record && Number.isInteger(r.act)) remember(r.act);
    bus.emit('edit-done', { what, req, reply: r });
    showWarnings(what, r);
  } else {
    try { putBack(g, mine); } catch (e) { console.warn('[editwrites] put back', e); }
    if (cancelled) { flashHint(lifted ? `You cancelled, so nothing else was written, but ${lifted === 1 ? 'the lock you lifted stays' : `the ${lifted} locks you lifted stay`} lifted.` : 'cancelled — nothing written'); bus.emit('edit-cancelled', { what, refused: r.refused }); }
    else if (!follows(r, before)) showRefusal(what, r);
  }
  return r;
}
/** A gesture's ops (shared/requests.js) as ONE request — one act, one Ctrl+Z — sent and waited for; `expect` covers
 *  what it sets, as this viewer saw it at `base` (a gesture's start: id → startOf) or now. */
export async function sendOps(ops, { what, base = null, expect = true } = {}) {
  const req = OP.batch(Array.isArray(ops) ? ops : [ops]);
  if (!req) return { ok: true, noop: true };
  if (expect) {
    const pairs = OP.writesOf(req); const ids = [...new Set(pairs.map(([i]) => i))];
    const ex = ids.flatMap((i) => expectOf([idOut(i)], [...new Set(pairs.filter(([j]) => j === i).map(([, k]) => k))], base));
    if (ex.length) req.args = { ...req.args, expect: ex };
  }
  return send(req, { what });
}

let turn = Promise.resolve();
const inTurn = (fn) => { const r = turn.then(fn, fn); turn = r.catch(() => {}); return r; };
export function undo() { return inTurn(undo1); }
export function redo() { return inTurn(redo1); }
async function undo1() {
  await settled();
  const act = undoStack.at(-1);
  if (act === undefined) { flashHint('nothing of yours to undo here'); return { ok: false, refused: { code: 'nothing' } }; }
  const r = await send({ verb: 'undo', args: { act } }, { what: 'undo', record: false });
  if (r.ok) { dropAct(undoStack, act); redoStack.push(r.act); flashHint(`undid your act ${act}${r.notes?.some((n) => n.skipped) ? ' (some of it had been changed since: kept theirs)' : ''}`); }
  else if (['nothing', 'conflict', 'physical', 'founding', 'undo-unavailable'].includes(r.refused?.code) && undoStack.at(-1) === act) undoStack.pop();
  return r;
}
async function redo1() {
  await settled();
  const act = redoStack.at(-1);
  if (act === undefined) { flashHint('nothing to redo'); return { ok: false, refused: { code: 'nothing' } }; }
  const r = await send({ verb: 'undo', args: { act } }, { what: 'redo', record: false });
  if (r.ok) { dropAct(redoStack, act); undoStack.push(r.act); flashHint('redone'); }
  else if (['nothing', 'conflict'].includes(r.refused?.code) && redoStack.at(-1) === act) redoStack.pop();
  return r;
}

/** Delete things: one id is `delete`, several are one `batch` (one act, one undo). A thing whose ancestor is also
 *  going is left out: the authority takes children with their parent. */
export function del(ids) {
  const ents = replica.st?.entities; const set = new Set(ids.map(idIn));
  const under = (x) => { let p = ents?.[x]?.c?.parent?.to, n = 0; while (p && n++ < 32) { if (set.has(p)) return true; p = ents?.[p]?.c?.parent?.to; } return false; };
  const go = [...set].filter((x) => (!ents || ents[x]) && !under(x));
  if (!go.length) return Promise.resolve({ ok: true, noop: true });
  const req = go.length === 1 ? { verb: 'delete', args: { id: go[0] } } : { verb: 'batch', args: { requests: go.map((id) => ({ verb: 'delete', args: { id } })) } };
  return send(req, { what: go.length === 1 ? `delete ${idOut(go[0])}` : `delete ${go.length} things` });
}
export function duplicate(id, at = undefined) {
  return send({ verb: 'create', args: { from: idIn(id), ...(at ? { at } : {}) } }, { what: `duplicate ${id}` });
}
export function lock(id, on) {
  return send(on ? { verb: 'set', args: { id: idIn(id), component: 'lock', value: true } } : { verb: 'delete', args: { id: idIn(id), component: 'lock' } },
    { what: on ? `lock ${id}` : `unlock ${id}` });
}
/** Save as blueprint: the authority's `publish {from, name}` (one root, or several siblings as a group). */
export function publish(ids, name) {
  const from = ids.length === 1 ? idIn(ids[0]) : ids.map(idIn);
  return send({ verb: 'publish', args: { from, ...(name ? { name } : {}) } }, { what: `save ${ids.length === 1 ? ids[0] : `${ids.length} things`} as a blueprint` });
}
export function copyBlueprint(hash, at) {
  return send({ verb: 'create', args: { from: hash, ...(at ? { at } : {}) } }, { what: 'place a copy' });
}
/** This world's blueprints, read from the fold (@world blueprints:<hash> → {name, parts}). */
export function blueprints() {
  const c = replica.st?.entities?.['@world']?.c ?? {};
  return Object.keys(c).filter((k) => k.startsWith('blueprints:')).map((k) => ({ hash: `sha256:${k.slice('blueprints:'.length)}`, ...(c[k] && typeof c[k] === 'object' ? c[k] : {}) }));
}

globalThis.__editWrites = () => ({ undo: [...undoStack], redo: [...redoStack], active: replicaActive() });

/** Set home here: where each selected thing goes back to when a reset sends it home: where it stands now. */
export function setHomeHere(ids) {
  const ops = ids.map((id) => { const c = compsOf(id); if (!c) return null; const t = c.transform ?? {};
    return OP.set(id, 'home', { pos: (t.pos ?? [0, 0, 0]).slice(), q: (t.q ?? [0, 0, 0, 1]).slice(), ...(c.parent?.to ? { parent: { to: c.parent.to } } : {}) }); }).filter(Boolean);
  return ops.length ? sendOps(ops, { what: ids.length > 1 ? `set ${ids.length} homes here` : `set ${ids[0]}'s home here` }) : Promise.resolve({ ok: true, noop: true });
}
/** Make a reset button: the button's reactions gain 'reset', sending the targets home (each gets a home where it stands, by the authority). */
export function makeResetButton(button, targets) {
  const c = compsOf(button) ?? {}; const reactions = { ...(c.reactions ?? {}), reset: { kind: 'reset', targets: targets.map(idIn) } };
  return sendOps([OP.set(button, 'reactions', reactions)], { what: `make ${button} a reset button for ${targets.length} thing${targets.length > 1 ? 's' : ''}` });
}
/** One component written whole (the grip editor's grabbable), with expect, undoable. */
export function setComp(id, comp, value, what) { return sendOps([OP.set(id, comp, value)], { what }); }

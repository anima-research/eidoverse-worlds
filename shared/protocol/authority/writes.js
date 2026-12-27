import { isEntityId, isComponent, utf8Len } from "../fold.js";
import { mintId } from "../ids.js";
import { originPlan, objectIn } from "../objects.js";
import { objectsOn } from "../features.js";
import { environmentWithOldSky, fillsFromImported, idOut } from "../view.js";
import { COMPONENTS, defOf, isNamespaced, materialize, unitTransform, withoutDropped, LIGHT_READS, spotConeRefusal } from "../component-spec.js";
import { offChain, carried, ENGINES, ends, endsUnder } from "../sim-layer.js";
import { atWrite } from "../asset-ref.js";
import { r3 } from "../round.js";
import { CTX, UP } from "./ctx.js";
import { refuse, said } from "./refuse.js";
import { modelOf, boxOfM } from "./catalogue.js";
import { CHANGE, clone, createOps, delOp, followUp, lockedC, nonce16, qr3, scratch, setOp, stored, versionSeq } from "./storage.js";
import { NONE, ancestors, descendants, localFrom, qYaw, qinv, qmul, qrot, inRect, worldT, yawQ } from "./math.js";
import { familyOf, groundReady, hitsIx, near, spatial, spend, supportBelow, objectAabb, objectGeom, objectHits, objectObbs, objectSurfaces } from "./spatial.js";
import { isSocketC } from "./sockets.js";
import { madeBy, roleOf, effective, admits } from "./rights.js";
import { plotContainingPoint } from "../../plot.js";
import { inboxPush } from "./body-consent.js";
import { buildCreateFrom, checkAtObject } from "./blueprints.js";
import { heldEvent } from "./script-run.js";
import { clearOccupant, occupantOf, vacateAt, vacateWhy } from "./occupants.js";
import { buildEpoch, refuseForeign } from "./physics.js";
import { stampHomes, stampResetHomes } from "./manipulate.js";
import { outsideWorld } from "../../spawn.js";
import { bareYaw, isLookAt } from "./checks.js";
import { Admitted, admit, rateCheck, rated, writtenRoles } from "./gate.js";
import { perceivedComp } from "../perceive.js";
import { applyResettle, clearRefsTo, lastTouch, opsSaid, planResettle, resettleEntries, stampMedia, stampModelHash, stampShapes, stripDry, touched, warnOrNot, warnings } from "./follow-ups.js";
import { AXES, POSITIVE_AXES } from "../../axes.js";
import { ratedHoursAt } from "../../forecast.js";
import { onVarDefChange } from "../../vars.js";
import { normalizeBindField } from "../../bindings.js";
import { normalizeMaterialWrite } from "../../material.js";
import { normalizeTextureSource } from "../../texture-source.js";
import { normalizeInstancesWrite } from "../../c10-validate.js";
import { normalizeSoftWrite } from "../../c14-validate.js";
import { normalizeClipDefWrite, normalizeAnimLayerWrite } from "../../anim-layers.js";
import { planMaterialDefDeleteInlines } from "../../presets.js";
const guess = (...a) => UP.guess(...a);
const guessEntity = (...a) => UP.guessEntity(...a);

function changeShape(plan, cause, w) {
  const ops = plan.ops.map((o) => (o.op === "set" && "value" in o && o.salt === undefined ? { ...o, salt: nonce16(w) } : o));
  const fu = plan.cascade ?? [];
  const one = ops.length === 1 && !fu.length ? (({ op, ...body }) => ({ op, body }))(ops[0]) : { op: "batch", body: { ops, ...(fu.length ? { cascade: [...fu] } : {}) } };
  return { kind: "change", actor: plan.who.actor, cause, ...one };
}
// a vacated message's text names a thing as its reader perceives it (authority.js readerSees; refuse.js idSaid is the asker's)
const saidTo = (w, who) => { const sees = UP.readerSees?.(w, who); return (id) => (!sees || sees(id) || !w.state().entities[id] ? id : "something"); };
function changeEntry(w, plan, cause) {
  if (!(plan instanceof Admitted)) throw new Error("authority bug: a state write that admit() didn't produce (§7)");
  const pre = plan.vacate.length ? w.state() : null;
  const seq = w.append(changeShape(plan, cause, w), CHANGE);
  for (const u of plan.vacate) if (w.presence.occupants?.[u.who]?.to === u.socket) { const at = vacateAt(w, pre, u.who, u.socket); clearOccupant(w, u.who);
    inboxPush(w.presence, u.who, { type: "vacated", socket: u.socket, ...(u.host ? { host: u.host } : {}), by: plan.who.actor, why: vacateWhy(u, saidTo(w, u.who)), ...(at ? { at } : {}) }); }
  (w.changedQ ??= []).push(seq);
  return seq;
}
// a request's own entry records what the asker sent: an id the dispatch swapped (authority.js unseenAsMissing) goes back
// to the name they gave, so the log reads as it would for a thing that isn't there
const requestEntry = (w, actor, verb, body) => ({ kind: "request", actor, verb, body: UP.unalias ? UP.unalias(body) : body });
const requestOf = (w, actor, verb, args, extra) => requestEntry(w, actor, verb, { args: stripDry(args), ...(extra ?? {}) });

const NATIVE_WORLD = ["sky", "terrain", "grass", "water"];
function dropImportedShadows(ctx, ops, verb) {
  if (ctx.cap || !ops.length) return ops;
  const add = []; const worldComp = ctx.st.entities["@world"]?.c;
  if (worldComp) for (const k of NATIVE_WORLD) { const imp = `imported:${k}`;
    if (!(imp in worldComp) || ops.some((o) => o.id === "@world" && o.comp === imp)) continue;
    if (!ops.some((o) => o.id === "@world" && o.comp === k && (o.op === "set" || o.op === "delete"))) continue;
    add.push(delOp("@world", imp)); ctx.notes.push({ id: "@world", component: imp, why: `the imported world's leftover ${k} goes with the world's own ${k}` }); }
  if (verb === "undo") return add.length ? [...ops, ...add] : ops;
  const out = [];
  ops.forEach((o, i) => { out.push(o);
    if (o.op !== "delete" || o.id === "@world" || o.comp === undefined) return;
    const n = idOut(o.comp);
    if (!fillsFromImported(n) || !(o.comp in (ctx.st.entities[o.id]?.c ?? {})) || ops.slice(i + 1).some((x) => x.id === o.id && ((x.comp === o.comp && x.op === "set") || (x.comp === undefined && x.op === "delete")))) return;
    for (const k of Object.keys(ctx.st.entities[o.id]?.c ?? {})) {
      if (!k.startsWith("imported:") || idOut(k.slice(9)) !== n || ops.some((x) => x.id === o.id && x.comp === k)) continue;
      out.push(followUp(delOp(o.id, k))); ctx.notes.push({ id: o.id, component: k, why: `the imported thing's leftover ${n} goes with its own ${n}` }); } });
  return [...out, ...add];
}
/** The retired sky.exposure and sky.fog move to `environment` in the same change as the write that drops them (view.js
 *  environmentWithOldSky, which every reader used until now), so the world's look doesn't move: a write over a sky that holds
 *  them, or an undo that puts such a sky back (the door refuses the old fields, so it comes back without them). A follow-up:
 *  whoever may write the sky causes it, a script scoped to the sky too. */
function carryOldSkyLook(ctx, ops, verb) {
  const wc = ctx.st.entities["@world"]?.c, last = (comp) => ops.findLast((o) => o.id === "@world" && o.comp === comp);
  const sky = last("sky"), sent = last("environment"), undo = verb === "undo"; if (!sky || !wc) return ops;
  if (undo) { const clean = withoutDropped("sky", sky.value); if (sky.op !== "set" || clean === sky.value) return ops;
    ops = ops.map((o) => (o === sky ? { ...o, value: clean } : o)); }
  else if (sent?.op === "delete") return ops;
  const was = (sent ? sent.value : wc.environment) ?? null, now = environmentWithOldSky(was, undo ? sky.value : wc.sky);
  if (now === was) return ops;
  ctx.notes.push({ id: "@world", component: "environment", why: "the sky's old exposure and fog are environment's now: moved there, so the world looks as it did" });
  const set = followUp(setOp("@world", "environment", now));
  return sent ? ops.map((o) => (o !== sent ? o : sent.op === "delete" ? set : { ...o, value: now })) : [...ops, set];
}
function commit(w, actor, verb, args, build) {
  CTX.mintW = w;
  const sent = clone(args);
  const st = w.state();
  const ctx = { st, actor, w, notes: [], refs: new Set() };
  const ops = verb === "fork-copy" ? build(ctx) : stampModelHash(ctx, stampMedia(ctx, stampResetHomes(ctx, stampHomes(ctx, stampShapes(ctx, carryOldSkyLook(ctx, dropImportedShadows(ctx, build(ctx), verb), verb))))));
  if (ops.some((o) => o.op === "delete" && (o.comp === undefined || o.comp.startsWith("material-def:")))) {
    const after = scratch(st, ops);
    const inlines = planMaterialDefDeleteInlines(st, after, ops);
    for (const { id: inlId, comp: inlComp, value: inlVal, slug } of inlines) {
      ops.push(followUp(setOp(inlId, inlComp, inlVal)));
      ctx.notes.push({ id: inlId, component: inlComp, why: `material-def:${slug} was deleted; its fields were copied inline so ${inlId} keeps its appearance` });
      ctx.refs.add(inlId);
    }
    const gone = new Set(ops.filter((o) => o.op === "delete" && o.comp === undefined && !after.entities[o.id]).map((o) => o.id));
    if (gone.size) ops.push(...clearRefsTo({ ...ctx, st: after }, gone));
  }
  const plan = admit(w, st, { actor, cap: ctx.cap, restores: ctx.restores }, ops); ctx.notes.push(...plan.notes);
  const settle = planResettle(w, actor, plan.ops, st, plan.after);
  if (args.dry) { const woke = (ctx.launches ?? []).filter((b) => plan.after.entities[b.id]).map((b) => b.id);
    const lifted = liftsOf(w, ctx, plan).map((e) => e.body.id);
    return { ok: true, dry: true, would: opsSaid(plan.ops), ...(ctx.reply ?? {}), notes: [...ctx.notes, ...(settle?.note ? [settle.note] : []), ...handsLetGo(w, plan, plan.after).map(handNote)],
      ...(plan.vacate.length ? { vacates: plan.vacate.map((u) => ({ who: u.who, socket: u.socket })) } : {}),
      ...(settle?.occupants?.length ? { resettles: settle.occupants } : {}), ...(woke.length ? { wakes: woke } : {}), ...(lifted.length ? { lifts: lifted } : {}),
      ...warnOrNot(warnings(plan.after, [...ctx.refs])) }; }
  const actE = { ...requestOf(w, actor, verb, sent, CTX.operator && CTX.operator === actor && !ctx.cap ? { ...(ctx.requestExtra ?? {}), operator: true } : ctx.requestExtra), ...(ctx.cause !== undefined ? { cause: ctx.cause } : {}) };
  const changeE = changeShape(plan, w.entries.length, w);
  const wakes = (ctx.launches ?? []).filter((b) => plan.after.entities[b.id]).map((b) => ({ kind: "physics", actor, cause: w.entries.length, verb: "launch", body: b }));
  const lifts = liftsOf(w, ctx, plan);
  w.fits(actE, changeE, ...resettleEntries(w, settle, w.entries.length), ...wakes, ...lifts);
  if (rated(ctx.cap)) rateCheck(w, actor, "act", utf8Len(JSON.stringify(actE)) + utf8Len(JSON.stringify(changeE)));
  const act = w.append(actE);
  const seq = changeEntry(w, plan, act);
  const after = w.state();
  onVarDefChange(w, st, after, plan.ops);
  // Emit `removed` once when a socketed thing leaves its socket via delete, undo, reset, or parent edit
  {
    const emitted = new Set();
    for (const op of plan.ops) {
      const id = op.id;
      if (!id || emitted.has(id)) continue;
      const oldSock = st.entities[id]?.c?.parent?.to;
      if (!oldSock || !isSocketC(st.entities[oldSock]?.c)) continue;
      const newEnt = after.entities[id];
      const leftSocket = !newEnt || newEnt.c?.parent?.to !== oldSock;
      if (!leftSocket) continue;
      if (w.presence?.holds?.[id]?.removedFromSocket === oldSock) continue;
      emitted.add(id);
      w.emitEvent?.({
        event: "removed",
        from: oldSock,
        thing: id,
        by: actor,
        data: { id, socket: oldSock, host: st.entities[oldSock]?.c?.parent?.to ?? null, how: verb },
        ts: w.now(),
      });
    }
  }
  applyResettle(w, settle, act, ctx.notes);
  for (const e of wakes) w.append({ ...e, cause: act });
  for (const e of lifts) w.append({ ...e, cause: act });
  letGoEdited(w, plan, act, st, after, actor, ctx.notes);
  return { ok: true, seq, head: w.headAt(seq), act, refs: [...ctx.refs].filter((id) => after.entities[id]).map((id) => ({ id, born: after.entities[id].born })),
    after: touched(plan.ops, after), ...(ctx.reply ?? {}), ...(ctx.undid ? { undid: ctx.undid } : {}), ...(ctx.notes.length ? { notes: ctx.notes } : {}), ...warnOrNot(warnings(after, [...ctx.refs])) };
}

const liftsOf = (w, ctx, plan) => { const released = new Set(handsLetGo(w, plan, plan.after).map((g) => g.id));
  return (ctx.lifts ?? []).filter((id) => plan.after.entities[id] && w.presence.holds?.[id] && !released.has(id))
    .map((id) => ({ kind: "physics", actor: w.presence.holds[id].by, cause: w.entries.length, verb: "lift", body: { id } })); };

function handsLetGo(w, plan, after) {
  const out = []; const seen = new Set(); const holds = w.presence.holds ?? {};
  for (const o of plan.ops) { const h = holds[o.id]; if (!h || seen.has(o.id) || !ends(o)) continue;
    seen.add(o.id); out.push({ id: o.id, by: h.by, why: "an edit moved it, so it left the hand that held it" }); }
  const offed = plan.ops.filter(endsUnder).map((o) => o.id);
  if (offed.length) for (const [id, h] of Object.entries(holds)) {
    if (seen.has(id) || !after.entities[id] || !ancestors(after, id).some((p) => offed.includes(p))) continue;
    seen.add(id); out.push({ id, by: h.by, why: "what it hangs under was switched off, so it left the hand that held it" }); }
  return out;
}
const handNote = (g) => ({ id: g.id, tookFromHand: g.by, why: g.why });

function letGoEdited(w, plan, act, st, after, actor, notes = []) {
  { const gone = handsLetGo(w, plan, after);
    for (const g of gone) { delete w.presence.holds[g.id]; heldEvent(w, "release", g.id, { by: g.by, how: "edited", seq: act }); notes.push(handNote(g)); }
    if (gone.length) w.savePresence(); }
  for (const who of Object.keys(w.presence.occupants ?? {})) if (!occupantOf(w, after, who)) { const to = w.presence.occupants[who]?.to; const why = "the socket they occupied was switched off or removed";
    const at = typeof to === "string" && st.entities[to] ? vacateAt(w, st, who, to) : null; clearOccupant(w, who); notes.push({ who, vacated: true, socket: to, why });
    if (typeof to === "string") inboxPush(w.presence, who, { type: "vacated", socket: to, by: actor, why: `${saidTo(w, who)(to)}: ${why}`, ...(at ? { at } : {}) }); }
}
function offRefuse(st, id, what) { const k = offChain(st, id); if (k) refuse("disabled", k === id ? `${id} is switched off, so it can't be ${what}` : `${id} hangs under ${k}, which is switched off, so it can't be ${what}`, `an editor switches it back on: delete {id: '${k}', component: 'disabled'}`); }
function refuseSocket(st, id, what) { const c = st.entities[id]?.c;
  if (isSocketC(c)) refuse("not-a-thing", `${id} is a socket on ${c.parent?.to}, so it can't be ${what}`, `use {id: '${id}'} to sit or attach there, or let go of a thing that fits near it to snap it in`); }
function needEntity(ctx, id) {
  const e = ctx.st.entities[id];
  if (!e) refuse("not-found", `no thing called '${id}'`, "look lists what's here", { didYouMean: guessEntity(String(id), ctx.st) });
  const by = id === "@world" ? null : madeBy(ctx.w, id);
  if (by && by !== ctx.actor && !ctx.__owned?.has(id)) { (ctx.__owned ??= new Set()).add(id); ctx.notes.push({ id, madeBy: by, why: `this is ${said(by)}'s; your change is attributed to you and shows in their "changes to my things"` }); }
  return e;
}

const MOTION_AXES = AXES;
const boundsOf = (st) => { const B = st.entities["@world"]?.c.bounds; const v3 = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
  return B && v3(B.min) && v3(B.max) ? B : null; };
function resolve(ctx, id, comp, value, prev) {
  const def = !comp.includes(":") || comp.startsWith("look-at:") ? defOf(comp) : undefined;
  if (comp === "transform") {
    const v = { ...COMPONENTS.transform.defaults, ...(prev ?? {}), ...(value ?? {}) };
    if (value && "yaw" in value) { bareYaw(value.yaw); v.q = yawQ(value.yaw).map((n) => r3(n)); delete v.yaw; ctx.notes.push({ id, component: "transform", field: "yaw", sent: value.yaw, kept: v.q, why: "yaw (radians) is a convenience; the log stores q" }); }
    if (typeof v.scale === "number") v.scale = [v.scale, v.scale, v.scale];
    for (const k of ["pos", "q", "scale"]) if (!Array.isArray(v[k]) || v[k].some((n) => !Number.isFinite(n))) refuse("shape", `transform.${k} must be numbers`, "pos [x,y,z], q [x,y,z,w], scale [x,y,z] or a number");
    v.pos = v.pos.map(r3);
    return unitTransform(v);
  }
  if (!defOf(comp) && isNamespaced(comp)) ctx.notes.push({ id, component: comp, why: `'${comp}' is a namespaced component this world's engine doesn't know: it is kept (and will be preserved), but nothing here will draw or run it` });
  if (comp === "home" && value && typeof value === "object" && !Array.isArray(value) && typeof value.scale === "number") value = { ...value, scale: [value.scale, value.scale, value.scale] };
  if (comp === "grass") { let r;
    try { r = atWrite(comp, value); } catch (x) { refuse("shape", `${id}.${comp}: ${String(x?.message ?? x).replace(/^\[flora\] /, "")}`, COMPONENTS.grass.help); }
    for (const n of r.notes) ctx.notes.push({ id, component: comp, ...n }); value = r.value; }
  if (comp === "sky" && value && typeof value === "object" && !Array.isArray(value) && value.ts === undefined) value = { ...value, ts: Math.floor(ctx.w.now()) };
  // every parameter written down (PROTOCOL §4): the definition's defaults and per-kind rules (componentspec materialize)
  const filled = (v, list) => { if (list.length) ctx.notes.push({ id, component: comp, filled: list, why: "defaults written out so the engine can't change them later" }); return v; };
  if (isLookAt(comp) && value && typeof value === "object" && !Array.isArray(value)) { const AXV = POSITIVE_AXES;
    for (const f of ["forward", "up"]) if (typeof value[f] === "string" && AXV[value[f]]) value = { ...value, [f]: AXV[value[f]].slice() }; }
  // an axis is a vector (PROTOCOL §9.2): the letters the readers take are stored as their vectors
  if ((comp === "motion" || comp.startsWith("motion:")) && value && typeof value === "object" && !Array.isArray(value) && typeof value.axis === "string" && MOTION_AXES[value.axis.toLowerCase()]) {
    ctx.notes.push({ id, component: comp, field: "axis", sent: value.axis, kept: MOTION_AXES[value.axis.toLowerCase()], why: "an axis is stored as a vector" }); value = { ...value, axis: MOTION_AXES[value.axis.toLowerCase()].slice() }; }
  if (comp === "parent" && value && typeof value === "object" && !Array.isArray(value) && "order" in value) { const { order, ...rest } = value; ctx.notes.push({ id, component: comp, field: "order", sent: order, why: "siblings have no stored order: dropped" }); value = rest; }
  if (comp === "motion" && value && typeof value === "object") { const m = materialize("motion", value); const v = filled(m.value, m.filled);
    if (v.t0 === undefined) { v.t0 = ctx.w.now(); ctx.notes.push({ id, component: "motion", field: "t0", kept: v.t0, why: "stamped by the authority" }); } return v; }
  if (comp.startsWith("motion:") && value && typeof value === "object" && !Array.isArray(value)) {
    if (!(typeof value.node === "string" && value.node)) { value = { ...value, node: comp.slice(7) }; ctx.notes.push({ id, component: comp, field: "node", kept: value.node, why: "the node it moves, written down (absent, its key's tag)" }); }
    const m = materialize("motion", value); const v = filled(m.value, m.filled);
    if (v.t0 === undefined) { v.t0 = ctx.w.now(); ctx.notes.push({ id, component: comp, field: "t0", kept: v.t0, why: "stamped by the authority" }); } return v; }
  // a light keeps what its kind reads and drops the rest, as Godot's Change Type keeps same-named properties (componentspec
  // LIGHT_READS): a lamp made a sun loses its reach, a spot made a point its cone. Stored values are never judged here (undo,
  // duplicate and fork don't come through), and an unknown kind is left for the enum check to refuse
  if (comp === "light" && value && typeof value === "object" && !Array.isArray(value)) {
    const kind = value.kind ?? "point", reads = Object.hasOwn(LIGHT_READS, kind) ? LIGHT_READS[kind] : null;
    const gone = reads ? Object.keys(value).filter((k) => Object.hasOwn(COMPONENTS.light.fields, k) && !reads.includes(k)) : [];
    if (gone.length) { value = Object.fromEntries(Object.entries(value).filter(([k]) => !gone.includes(k))); ctx.notes.push({ id, component: comp, dropped: gone, why: `a ${kind} light doesn't use ${gone.length < 2 ? gone[0] : `${gone.slice(0, -1).join(", ")} or ${gone.at(-1)}`}, so ${gone.length < 2 ? "it was" : "they were"} dropped` }); }
    const m = materialize(comp, value), v = filled(m.value, m.filled), was = ctx.st.entities[id]?.c?.light;
    const cone = spotConeRefusal(v, was); if (cone) refuse("bounds", `${id}.light: ${cone}`, "set light with inner below angle (both radians: a spot's cone half-angle and where its edge starts to soften)");
    return v;
  }
  if ((comp === "material" || comp.startsWith("material:") || comp.startsWith("material-def:")) && value && typeof value === "object" && !Array.isArray(value)) {
    value = normalizeMaterialWrite(value);
  }
  if (comp === "decal" && value && typeof value === "object" && !Array.isArray(value) && typeof value.texture === "string") {
    const norm = normalizeTextureSource(value.texture);
    if (norm !== value.texture) value = { ...value, texture: norm };
  }
  if (comp.startsWith("bind:") && value && typeof value === "object" && !Array.isArray(value) && typeof value.field === "string") {
    const norm = normalizeBindField(value.field);
    if (norm !== value.field) value = { ...value, field: norm };
  }
  if (comp.startsWith("timeline:") && value && typeof value === "object" && !Array.isArray(value) && Array.isArray(value.tracks)) {
    let changed = false;
    const tracks = value.tracks.map((tr) => {
      if (tr && typeof tr === "object" && !Array.isArray(tr) && typeof tr.field === "string") {
        const norm = normalizeBindField(tr.field);
        if (norm !== tr.field) { changed = true; return { ...tr, field: norm }; }
      }
      return tr;
    });
    if (changed) value = { ...value, tracks };
  }
  if (comp === "instances" && value && typeof value === "object" && !Array.isArray(value)) {
    value = normalizeInstancesWrite(value);
  }
  if (comp.startsWith("clip-def:") && value && typeof value === "object" && !Array.isArray(value)) {
    value = normalizeClipDefWrite(value);
  }
  if (comp.startsWith("anim-layer:") && value && typeof value === "object" && !Array.isArray(value)) {
    value = normalizeAnimLayerWrite(value);
  }
  if ((comp === "rope" || comp === "line" || comp === "trail" || comp === "cloth") && value && typeof value === "object" && !Array.isArray(value)) {
    value = normalizeSoftWrite(comp, value);
  }
  if (def && value && typeof value === "object" && !Array.isArray(value)) { const m = materialize(comp, value); return filled(m.value, m.filled); }
  return value;
}
function merge7396(target, patch) {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return clone(patch);
  const out = target && typeof target === "object" && !Array.isArray(target) ? clone(target) : {};
  for (const [k, v] of Object.entries(patch)) { if (v === null) delete out[k]; else out[k] = merge7396(out[k], v); }
  return out;
}
function mint(st, also = null) { const ever = CTX.mintW?.everIds() ?? new Set(); let id;
  do id = mintId(); while (st.entities[id] || ever.has(id) || also?.has(id)); return id; }

const AT_FIX = "at: [x, z] on the ground, [x, y, z] exactly, or {pos: [x, y, z], yaw} (or q); or place {…} instead";
function createAt(a, comps) {
  const at = a.at; if (at === undefined) return null;
  if (a.place) refuse("shape", "create takes at or place, not both", AT_FIX);
  const nums = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
  if (nums(at, 2)) return [at[0], at[1]];
  if (nums(at, 3)) { comps.transform = { ...(comps.transform ?? {}), pos: [...at] }; return null; }
  if (!at || typeof at !== "object" || Array.isArray(at)) refuse("shape", `create's at is a point or {pos, yaw}: got ${JSON.stringify(at)?.slice(0, 80)}`, AT_FIX);
  checkAtObject(at, AT_FIX);
  comps.transform = { ...(comps.transform ?? {}), ...at }; return null;
}
function buildCreate(ctx, a) {
  if (a.from) return stored(buildCreateFrom(ctx, a));
  const comps = { ...(a.components ?? {}) };
  if (a.model) comps.model = a.model;
  const placeAt = createAt(a, comps);
  const id = a.id ?? mint(ctx.st);
  if (!isEntityId(id) || id === "@world") refuse("shape", `'${id}' isn't an id you can make`, "§3.1: a–z, 0–9 and '-', up to 64; leave id out and the authority mints one");
  if (ctx.st.entities[id]) refuse("exists", `'${id}' already exists`, "leave id out and the authority mints one");
  for (const k of Object.keys(comps)) if (!isComponent(k)) refuse("shape", `'${k}' isn't a component name`, "§3.1: [a-z][a-z0-9-]*, optionally <domain>/, @<n> and :<key>", { didYouMean: guess(k, Object.keys(COMPONENTS)) });
  for (const k of Object.keys(comps)) handWrite(ctx, id, k);
  const out = {};
  for (const [k, v] of Object.entries(comps)) out[k] = resolve(ctx, id, k, v);
  if (!out.transform) out.transform = resolve(ctx, id, "transform", {});
  // Guest plot auto-parenting (spec §5.8): top-level create by a non-builder whose `at` falls inside a plot
  // matching admits(plot.who) auto-parents to plotId and converts world transform into plotId's local frame.
  if (!out.parent && !effective(ctx.st, ctx.actor)?.can?.build) {
    const p = plotContainingPoint(ctx.st, out.transform.pos);
    if (p && admits(ctx.st, ctx.actor, p.plot.who)) {
      out.parent = { to: p.id };
      out.transform = localFrom(ctx.st, p.id, out.transform);
      ctx.notes.push({ id, component: "parent", kept: { to: p.id }, why: `auto-parented to plot '${p.id}' (world coordinates converted into plot's local frame)` });
    }
  }
  if (a.part !== true && out["object-root"] === undefined && out.socket === undefined && objectsOn(ctx.w)) out["object-root"] = {};   // what is made is an object (objects.js), unless asked for a part; a socket is never one
  ctx.refs.add(id);
  const made = createOps(id, out);
  const place = placeAt ? { at: placeAt } : a.place;
  if (!place) return made;
  admit(ctx.w, ctx.st, { actor: ctx.actor }, made);
  const placed = buildPlace({ ...ctx, st: scratch(ctx.st, made) }, { ...place, id, __made: true });
  return [...made.filter((o) => !(o.op === "set" && (o.comp === "transform" || o.comp === "parent"))), ...placed.filter((o) => o.op === "set" || o.op === "create" || (o.op === "delete" && o.comp !== undefined && o.comp !== "parent"))];   // a hang may make a body part and move what it draws there
}

const serverWritten = (at) => refuse("server-written", `${at} is written by the server (on a copy of a blueprint, a duplicate or a rebase), not by hand`, "create {from: <blueprint hash or a thing's id>} makes a copy that carries it; update {copy, to} moves a copy to a newer record");
const handWrite = (ctx, id, comp) => { if (defOf(comp)?.writtenBy === "server" && roleOf(ctx.st, ctx.actor) !== "owner") serverWritten(`${id}.${comp}`); };
function buildSet(ctx, a) {
  const e = needEntity(ctx, a.id); handWrite(ctx, a.id, a.component);
  if (!isComponent(a.component)) refuse("shape", `'${a.component}' isn't a component name`, "§3.1: [a-z][a-z0-9-]*, optionally <domain>/, @<n> and :<key> (ASCII only)", { didYouMean: guess(String(a.component), Object.keys(COMPONENTS)) });
  const lt = lastTouch(ctx.w, a.id, a.component); const base = a.base === undefined ? undefined : versionSeq(ctx.w, a.base, "base");
  if (base !== undefined && lt && lt.seq > base) refuse("stale", `${a.id}.${a.component} changed since version ${base}: ${said(lt.actor)} set it at ${lt.seq}`, a.merge ? `inspect {id: '${a.id}'} for the current value and its new version, then re-send with that base` : `inspect {id: '${a.id}'} for the current value and version, then decide; or re-send without base and with merge: true to change only your fields`, { version: lt.seq, by: lt.actor });
  if (a.base === undefined && !a.merge && lt && lt.actor !== ctx.actor && a.component in e.c) ctx.notes.push({ id: a.id, component: a.component, overwrote: { by: lt.actor, seq: lt.seq }, why: "you replaced someone else's value without a base version; send base (from inspect) to be refused instead if it changed" });
  let v = a.merge ? merge7396(a.component === "sky" ? withoutDropped("sky", e.c.sky) : e.c[a.component], writtenRoles(a.id, a.component, a.value)) : a.value;
  if (a.component === "parent") {
    if (v?.to && !ctx.st.entities[v.to]) refuse("not-found", `no thing called '${v.to}'`, "check the id: didYouMean lists the closest, and look shows what's around you", { didYouMean: guessEntity(v.to, ctx.st) });
    if (v?.to && (v.to === a.id || ancestors(ctx.st, v.to).includes(a.id))) refuse("loop", `${a.id} can't be inside ${v.to}: that makes a loop`, `choose a parent that isn't ${a.id} or inside it`);
    const wt = worldT(ctx.st, a.id);
    const t = v?.to ? localFrom(ctx.st, v.to, wt) : wt;
    ctx.notes.push({ id: a.id, component: "transform", why: "re-expressed in its new parent's frame so it stays where it is (stamped)" });
    ctx.refs.add(a.id);
    return [setOp(a.id, "parent", resolve(ctx, a.id, "parent", v)), setOp(a.id, "transform", t)];
  }
  if (a.id === "@world" && a.component === "physics-engine") return buildEpoch(ctx, v, a);
  for (const f of defOf(a.component)?.stamped ?? []) { const path = f.split("."); let x = a.value;
    for (const k of path) x = x && typeof x === "object" && !Array.isArray(x) ? x[k] : undefined;
    if (x !== undefined) refuse("stamped", `${a.id}.${a.component}.${f} is stamped by the authority, never written`, a.component === "sky" ? "leave it out: the sky act stamps ts and a forecast's epoch, the weather act an override (sky {…} / weather {weather})" : "leave it out"); }
  if (a.component === "sky" && a.merge && v && typeof v === "object" && a.value && typeof a.value === "object" && (Object.hasOwn(a.value, "hours") || Object.hasOwn(a.value, "rate"))) {
    const old = e.c.sky && typeof e.c.sky === "object" ? e.c.sky : null; const { ts, ...rest } = v;
    v = Object.hasOwn(a.value, "hours") || !old ? rest : { ...rest, hours: Math.round(ratedHoursAt(old, ctx.w.now()) * 1e6) / 1e6 }; }
  v = resolve(ctx, a.id, a.component, v);
  ctx.refs.add(a.id);
  return [setOp(a.id, a.component, v)];
}

function buildDelete(ctx, a) {
  const e = needEntity(ctx, a.id);
  if (a.id === "@world" && a.component === "physics-engine") return buildEpoch(ctx, null, a);
  if (a.component !== undefined) {
    if (a.component === "parent" && e.c.parent) {
      const wt = worldT(ctx.st, a.id); ctx.refs.add(a.id);
      return [delOp(a.id, "parent"), setOp(a.id, "transform", { ...wt, pos: wt.pos.map(r3) })];
    }
    // someone without inspect deletes here only a role on @world (authority.js withoutBuild): they are told of perceived names
    const has = Object.keys(e.c).filter((k) => !CTX.seen || perceivedComp(a.id, k));
    if (!has.includes(a.component)) refuse("not-found", `${a.id} has no ${a.component}`, `it has: ${has.join(", ")}`);
    ctx.refs.add(a.id);
    return [delOp(a.id, a.component)];
  }
  const kids = descendants(ctx.st, a.id);
  if (kids.length) ctx.notes.push({ id: a.id, why: `its ${kids.length} children went with it: ${kids.join(", ")}` });
  const gone = new Set([a.id, ...kids]); const ops = [...kids.reverse(), a.id].map((id) => delOp(id));
  const after = scratch(ctx.st, ops); const setDown = [];
  const ixb = spatial(ctx.st); const over = new Set();
  for (const g of gone) for (const s of ixb.rec.get(g)?.surfs ?? []) for (const id of near(ctx.st, [s.min[0], s.y - 0.02, s.min[1]], [s.max[0], Infinity, s.max[1]])) over.add(objectIn(ctx.st, id));   // the index files parts: what rests is their object
  const sf = ctx.w?.sim?.();
  for (const id of Object.keys(after.entities)) { if (!over.has(id)) continue; const b = objectAabb(after, id); if (!b || after.entities[id].c.parent) continue;
    if (ctx.w?.presence.holds?.[id] || sf?.launched?.[id]) continue;
    const before = supportBelow(ctx.st, (b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2, b.min[1], familyOf(ctx.st, id));   // its own parts never hold it up
    if (!gone.has(before.part)) continue;   // the very thing it stood on is going (a part deleted alone, its object staying, counts)
    const now = supportBelow(after, (b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2, b.min[1], familyOf(after, id));
    const t = worldT(after, id); ops.push(followUp(setOp(id, "transform", { ...t, pos: [t.pos[0], r3(t.pos[1] - (b.min[1] - now.y)), t.pos[2]] }))); setDown.push({ id, onto: now.id }); ctx.refs.add(id); }
  if (setDown.length) ctx.notes.push({ setDown, why: "they were resting on what you deleted, so they were set down on what's below" });
  // as grab does (body-verbs.js): a dynamic thing parented to something that stays, whose box TOUCHES one of the deleted
  // things' tops, falls from rest (a zero-velocity launch, logged after the change), since the engine never wakes a
  // sleeper when its second support goes. Held, flying, locked (or under a lock) things stay; so does everything while
  // the ground is still loading, said so.
  const spec = ctx.st.entities["@world"]?.c["physics-engine"];
  if (spec) { const wake = [];
    const tops = [...gone].flatMap((g) => ixb.rec.get(g)?.surfs ?? []);
    for (const k of over) { const c = after.entities[k]?.c;
      if (!c || gone.has(k) || !c.parent || c.physics?.kind !== "dynamic" || ctx.w?.presence.holds?.[k] || sf?.launched?.[k] || [k, ...ancestors(after, k)].some((x) => lockedC(after.entities[x]?.c))) continue;
      if (tops.some((s) => hitsIx(ctx.st, { min: [s.min[0], s.y - 0.01, s.min[1]], max: [s.max[0], s.y + 0.03, s.max[1]] }, k, 0))) wake.push(k); }
    if (wake.length && !carried(spec)) refuseForeign(spec, `deleting that would set ${wake.join(", ")} falling (they rest on it as well as on what they hang from)`);
    if (wake.length && !groundReady(ctx.st)) ctx.notes.push({ kept: wake, why: "they were resting on what you deleted too, but this world's ground is still loading: they are left as they are rather than fall onto a guessed height" });
    else if (wake.length) { const rot = ENGINES[spec.engine]?.rotates;
      (ctx.launches ??= []).push(...wake.map((k) => { const t = worldT(after, k); return { id: k, p: t.pos.slice(), yaw: qYaw(t.q), ...(rot ? { q: t.q.slice() } : {}), v: [0, 0, 0], handled: [ctx.actor] }; }));
      ctx.notes.push({ fell: wake, why: "they were resting on what you deleted as well as on what they hang from; they fall from rest, and physics decides whether what's left holds them" }); } }
  return ops;
}


function buildTurn(ctx, a) {
  const e = needEntity(ctx, a.id); const st = ctx.st;
  const AX = POSITIVE_AXES;
  const ax0 = typeof a.axis === "string" ? AX[a.axis] : Array.isArray(a.axis) && a.axis.length === 3 && a.axis.every((v) => typeof v === "number" && Number.isFinite(v)) ? a.axis : null;
  const len = ax0 ? Math.hypot(...ax0) : 0;
  if (!ax0 || len < 1e-9) refuse("shape", `axis is 'x', 'y', 'z' or [x, y, z] (not zero)`, "e.g. turn {id, axis: 'x', deg: 30}");
  if (typeof a.deg !== "number" || !Number.isFinite(a.deg)) refuse("shape", "deg is a number of degrees", "e.g. deg: 90 (positive = counter-clockwise looking down the axis)");
  const space = a.space ?? "object";
  if (!["object", "parent", "world"].includes(space)) refuse("shape", `space is 'object', 'parent' or 'world'`, "object = its own axes (the default), parent = its parent's (the world's for a root), world = the world's");
  const t = { ...COMPONENTS.transform.defaults, ...(e.c.transform ?? {}) };
  let ax = ax0.map((v) => v / len);
  if (space === "world" && e.c.parent?.to && st.entities[e.c.parent.to]) ax = qrot(qinv(worldT(st, e.c.parent.to).q), ax);
  const h = (a.deg * Math.PI / 180) / 2; const R = [ax[0] * Math.sin(h), ax[1] * Math.sin(h), ax[2] * Math.sin(h), Math.cos(h)];
  const q2 = space === "object" ? qmul(t.q, R) : qmul(R, t.q);
  const piv = Array.isArray(e.c.pivot?.pos) ? e.c.pivot.pos : null;
  const about = a.about ?? (piv ? "pivot" : "origin");
  if (!["pivot", "origin"].includes(about)) refuse("shape", "about is 'pivot' or 'origin'", "");
  if (about === "pivot" && !piv) refuse("shape", `${a.id} has no pivot`, `add one first: set {id: '${a.id}', component: 'pivot', value: {pos: [x, y, z]}}`);
  let pos = t.pos;
  if (about === "pivot") { const sp = piv.map((v, i) => v * t.scale[i]); const P = qrot(t.q, sp).map((v, i) => v + t.pos[i]); const off = qrot(q2, sp); pos = P.map((v, i) => v - off[i]); }
  ctx.refs.add(a.id);
  return [setOp(a.id, "transform", { pos: pos.map((v) => Math.round(v * 1e4) / 1e4), q: q2.map((v) => Math.round(v * 1e9) / 1e9), scale: t.scale })];
}

function buildPlace(ctx, a) {
  const e = needEntity(ctx, a.id);
  const m = objectGeom(ctx.st, a.id); if (!m) refuse("shape", modelOf(e.c.model) ? `${a.id}'s model hasn't been measured here, so it has no size to place` : `${a.id} has no model or mesh, so it has no size to place`, "set its transform directly");
  if (!a.__made) admit(ctx.w, ctx.st, { actor: ctx.actor }, [setOp(a.id, "transform", COMPONENTS.transform.defaults)]);
  const st = ctx.st, cur = worldT(st, a.id), scale = cur.scale;
  const fam = familyOf(st, a.id, 32);
  let yaw = a.yaw ?? qYaw(cur.q);
  let tilt = [0, 0, 0, 1];
  if (a.lying) { const d = m.size.map((v, i) => v * scale[i]); const k = d.indexOf(Math.min(...d)); const r = Math.SQRT1_2;
    tilt = k === 2 ? [r, 0, 0, r] : k === 0 ? [0, 0, r, r] : tilt; }
  const [mlo, mhi] = boxOfM(m); const lc = []; for (const x of [mlo[0], mhi[0]]) for (const y of [mlo[1], mhi[1]]) for (const z of [mlo[2], mhi[2]]) lc.push(qrot(tilt, [x * scale[0], y * scale[1], z * scale[2]]));
  const lo = [0, 1, 2].map((i) => Math.min(...lc.map((c) => c[i]))), hi = [0, 1, 2].map((i) => Math.max(...lc.map((c) => c[i])));
  const S = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]], C = [(hi[0] + lo[0]) / 2, 0, (hi[2] + lo[2]) / 2];
  const half = (y) => { const c = Math.abs(Math.cos(y)), s = Math.abs(Math.sin(y)); const hx = S[0] / 2, hz = S[2] / 2; return [c * hx + s * hz, s * hx + c * hz]; };
  const QB = { min: [0, 0, 0], max: [0, 0, 0] }, QO = { c: [0, 0, 0], ax: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], h: [0, 0, 0] };
  const free = (x, y, z, yw, ignore, local = null) => { const [hx, hz] = half(yw);
    const box = local ? QB : { min: [0, 0, 0], max: [0, 0, 0] }; box.min[0] = x - hx; box.min[1] = y; box.min[2] = z - hz; box.max[0] = x + hx; box.max[1] = y + S[1]; box.max[2] = z + hz;
    const B = local ? QO : null; if (B) for (let i = 0; i < 3; i++) { B.c[i] = (box.min[i] + box.max[i]) / 2; B.h[i] = (box.max[i] - box.min[i]) / 2; }
    const ix = local && spatial(st);
    for (const id of local ?? near(st, box.min, box.max)) { if (fam.has(id) || ignore.has(id)) continue;
      if (local) { const q = ix.rec.get(id).q; if (q.min[0] > box.max[0] || q.max[0] < box.min[0] || q.min[1] > box.max[1] || q.max[1] < box.min[1] || q.min[2] > box.max[2] || q.max[2] < box.min[2]) continue; spend(1); }
      if (B ? hitsIx(st, box, id, 0.01, B) : hitsIx(st, box, id, 0.01)) return id; } return null; };
  const relaxed = []; let pos, support;
  const centreOf = (id) => { const b = objectAabb(st, id); if (b) return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]; return worldT(st, id)?.pos; };
  const faceYaw = (p) => { if (!a.facing) return yaw; const tgt = Array.isArray(a.facing) ? [a.facing[0], 0, a.facing[1]] : centreOf(a.facing);
    if (!tgt) refuse("not-found", `can't face '${a.facing}': facing takes a thing's id or an [x, z] point, not a direction word`, "e.g. facing: 'door-1', or facing: [0, -5] to face north-ish (−z)", { didYouMean: guessEntity(String(a.facing), st) }); const d = [tgt[0] - p[0], tgt[2] - p[2]]; return Math.atan2(d[0], d[1]) + (a.away ? Math.PI : 0); };
  if (a.on) {
    const surfs = objectSurfaces(st, a.on); if (!st.entities[a.on]) refuse("not-found", `no '${a.on}'`, "check the id: didYouMean lists the closest, and look shows what's around you", { didYouMean: guessEntity(a.on, st) });
    if (!surfs.length) refuse("no-surface", `${a.on} has no surface to put things on`, `measure {id: '${a.on}'} shows its surfaces`);
    const s = surfs[a.level ?? surfs.length - 1] ?? refuse("no-surface", surfs.length === 1 ? `${a.on} has one level, 0` : `${a.on} has levels 0–${surfs.length - 1}`,
      `level takes ${surfs.length === 1 ? "0" : `0–${surfs.length - 1}`} (measure {id: '${a.on}'} shows each), or leave it out for the top one`);
    const want = a.offset ? [(s.min[0] + s.max[0]) / 2 + a.offset[0], (s.min[1] + s.max[1]) / 2 + a.offset[1]] : [(s.min[0] + s.max[0]) / 2, (s.min[1] + s.max[1]) / 2];
    let best = null, lastBlock = null; const whatWas = CTX.work.what;
    for (let pass = 0; pass < 2; pass++) {
      const [hx, hz] = half(yaw);
      const fq = yawQ(yaw), foot = [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([sx, sz]) => { const r = qrot(fq, [sx * S[0] / 2, 0, sz * S[2] / 2]); return [r[0], r[2]]; });
      if ((s.max[0] - s.min[0]) / 0.025 > 2e5 || (s.max[1] - s.min[1]) / 0.025 > 2e5) spend(Infinity, `finding room for ${a.id} on ${a.on} (${r3(s.max[0] - s.min[0])}×${r3(s.max[1] - s.min[1])} m at 2.5 cm)`);
      const xs = [], zs = []; for (let x = s.min[0] + hx; x <= s.max[0] - hx + 1e-9; x += 0.025) xs.push(x); for (let z = s.min[1] + hz; z <= s.max[1] - hz + 1e-9; z += 0.025) zs.push(z);
      const nx = xs.length, nz = zs.length; let lastIdx = -1;
      const nearestIx = (arr, v) => { let lo = 0, hi = arr.length - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < v) lo = mid + 1; else hi = mid; } return lo > 0 && Math.abs(arr[lo - 1] - v) <= Math.abs(arr[lo] - v) ? lo - 1 : lo; };
      if (nx && nz) { const ci = nearestIx(xs, want[0]), ck = nearestIx(zs, want[1]);
        CTX.work.what = `finding room for ${a.id} on ${a.on}`;
        const region = near(st, [s.min[0], s.y, s.min[1]], [s.max[0], s.y + S[1], s.max[1]]); const local = region.length <= 32 ? region : null;
        const cell = (i, k) => { spend(1); const x = xs[i], z = zs[k], d = Math.hypot(x - want[0], z - want[1]), idx = i * nz + k;
          if (best && (d > best.d || (d === best.d && idx > best.idx))) return;
          if (s.rect && !foot.every(([dx, dz]) => inRect(s, x + dx, z + dz))) return;
          spend(4); const bl = free(x, s.y, z, yaw, NONE, local); if (!bl) best = { x, z, d, idx }; else if (idx > lastIdx) { lastIdx = idx; lastBlock = bl; } };
        const side = (i0, i1, k0, k1) => Math.hypot(Math.min(Math.max(want[0], xs[i0]), xs[i1]) - want[0], Math.min(Math.max(want[1], zs[k0]), zs[k1]) - want[1]);
        for (let r = 0, R = Math.max(ci, nx - 1 - ci, ck, nz - 1 - ck); r <= R; r++) {
          const i0 = Math.max(0, ci - r), i1 = Math.min(nx - 1, ci + r), k0 = Math.max(0, ck - r), k1 = Math.min(nz - 1, ck + r);
          if (best) { let lb = Infinity;
            for (const k of [ck - r, ck + r]) if (k >= 0 && k < nz) lb = Math.min(lb, side(i0, i1, k, k));
            for (const i of [ci - r, ci + r]) if (i >= 0 && i < nx) lb = Math.min(lb, side(i, i, k0, k1));
            if (lb > best.d) break; }
          if (r === 0) { cell(ci, ck); continue; }
          for (const k of [ck - r, ck + r]) if (k >= 0 && k < nz) for (let i = i0; i <= i1; i++) cell(i, k);
          for (const i of [ci - r, ci + r]) if (i >= 0 && i < nx) for (let k = Math.max(0, ck - r + 1); k <= Math.min(nz - 1, ck + r - 1); k++) cell(i, k); } }
      if (!best) break; if (a.facing && pass === 0) { yaw = faceYaw([best.x, 0, best.z]); best = null; } else break;
    }
    CTX.work.what = whatWas;
    if (!best) { const [hx, hz] = half(yaw); refuse("no-room", `${a.id} (${s.rect ? `${r3(S[0])}×${r3(S[2])}` : `${r3(2 * hx)}×${r3(2 * hz)}`} m) doesn't fit free on ${a.on}'s level ${s.level} (${s.rect ? `${r3(2 * s.rect.hx)}×${r3(2 * s.rect.hz)} m, turned` : `${r3(s.max[0] - s.min[0])}×${r3(s.max[1] - s.min[1])} m`})${lastBlock ? `; ${lastBlock} is in the way` : ""}`, "try another level, a smaller thing, or move what's there"); }
    if (best.d > 0.01) relaxed.push(`moved ${r3(best.d)} m from where you asked to stay clear and fully supported`);
    pos = [best.x, s.y, best.z]; support = a.on; if (a.attach === undefined) a.attach = true;
  } else if (a.hang) {
    const ft = worldT(st, a.hang), fb = objectAabb(st, a.hang); if (!fb) refuse("not-found", `no solid '${a.hang}'`, "", { didYouMean: guessEntity(a.hang, st) });
    yaw = qYaw(ft.q); const right = qrot(ft.q, [1, 0, 0]); const along = a.along ?? 0; const h = a.height ?? 0.5;
    if (h + m.size[1] * scale[1] > fb.max[1]) refuse("no-room", `${a.id} can't hang ${h} m up from ${a.hang}: its top is at ${r3(fb.max[1])} m`, "use a lower height");
    const fc = centreOf(a.hang); pos = [fc[0] + right[0] * along, h, fc[2] + right[2] * along]; support = a.hang; a.attach = true;
    { const [hx, hz] = half(yaw); const box = { min: [pos[0] - hx, h, pos[2] - hz], max: [pos[0] + hx, h + S[1], pos[2] + hz] };
      if (objectHits(box, st, a.hang, 0.01)) refuse("inside", `hanging there would put ${a.id} inside ${a.hang}'s solid parts`, `${a.hang} isn't something to hang from at that spot; hang from a frame or beam (find {query: 'frame'}), or use along to move clear`); }
  } else if (a.beside) {
    const nb = objectAabb(st, a.beside); const nt = worldT(st, a.beside); if (!nb) refuse("not-found", `no solid '${a.beside}'`, "", { didYouMean: guessEntity(a.beside, st) });
    yaw = qYaw(nt.q); const right = qrot(nt.q, [1, 0, 0]), fwd = qrot(nt.q, [0, 0, 1]); const dir = a.side === "left" ? -1 : 1;
    const nm = objectGeom(st, a.beside);
    const nh = nm.size[0] * nt.scale[0] / 2, mh = m.size[0] * scale[0] / 2, gap = a.gap ?? 0.005;
    const flush = ((m.size[2] * scale[2]) - (nm.size[2] * nt.scale[2])) / 2;
    let k = nh + mh + gap, p, blocker = null;
    const ncx = (nb.min[0] + nb.max[0]) / 2, ncz = (nb.min[2] + nb.max[2]) / 2;
    for (let tries = 0; tries < 40; tries++, k += 0.02) { p = [ncx + right[0] * k * dir + fwd[0] * flush, nt.pos[1], ncz + right[2] * k * dir + fwd[2] * flush];
      blocker = free(p[0], p[1], p[2], yaw, new Set()); if (!blocker) break; p = null; }
    if (!p) refuse("no-room", `${a.id} won't fit ${a.side ?? "right"} of ${a.beside}: it would overlap ${blocker}`, "try the other side, or move " + blocker);
    if (k > nh + mh + gap + 1e-6) relaxed.push(`shifted ${r3(k - nh - mh - gap)} m further to clear something`);
    pos = p; support = supportBelow(st, p[0], p[2], p[1] + 0.01, fam).id; if (a.attach === undefined) a.attach = true;
    const sb = supportBelow(st, p[0], p[2], p[1] + 0.01, fam); if (Math.abs(sb.y - p[1]) > 0.02) refuse("unsupported", `there's nothing to stand on ${a.side ?? "right"} of ${a.beside}`, "try the other side, or 'on' with an offset");
  } else if (a.against) {
    const b = objectAabb(st, a.against); if (!b) refuse("not-found", `no solid '${a.against}'`, "look lists what's here", { didYouMean: guessEntity(a.against, st) });
    const thinX = b.max[0] - b.min[0] < b.max[2] - b.min[2];
    const c = [(b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2];
    const side = a.side ?? (thinX ? Math.sign(cur.pos[0] - c[0]) || 1 : Math.sign(cur.pos[2] - c[1]) || 1);
    yaw = thinX ? (side > 0 ? Math.PI / 2 : -Math.PI / 2) : (side > 0 ? 0 : Math.PI);
    const [hx, hz] = half(yaw); const gap = a.gap ?? 0.01; const along = a.along ?? 0;
    pos = thinX ? [side > 0 ? b.max[0] + hx + gap : b.min[0] - hx - gap, 0, c[1] + along] : [c[0] + along, 0, side > 0 ? b.max[2] + hz + gap : b.min[2] - hz - gap];
    if (a.height !== undefined) {
      if (a.height + m.size[1] * scale[1] > b.max[1]) refuse("no-room", `${a.id} at ${a.height} m would stick out above ${a.against} (top ${r3(b.max[1])} m)`, "use a lower height");
      pos[1] = a.height; support = a.against; if (a.attach === undefined) a.attach = true; a.__mounted = true; }
    if (a.facing) relaxed.push("'facing' ignored: against a wall, a thing faces away from it");
  } else if (a.near) {
    const t = worldT(st, a.near); const b = objectAabb(st, a.near); if (!t) refuse("not-found", `no '${a.near}'`, "");
    const gap = a.gap ?? 0.3; let ok = null;
    for (let i = 0; i < 16 && !ok; i++) { const ang = (a.side ?? 0) + i * Math.PI / 8 * (i % 2 ? 1 : -1) * Math.ceil(i / 2) / Math.max(1, i);
      const R = (b ? Math.max(b.max[0] - b.min[0], b.max[2] - b.min[2]) / 2 : 0) + Math.max(...half(yaw)) + gap;
      const tc = b ? [(b.min[0] + b.max[0]) / 2, 0, (b.min[2] + b.max[2]) / 2] : t.pos;
      const p = [tc[0] + Math.sin(ang) * R, 0, tc[2] + Math.cos(ang) * R]; const yw = a.facing ? faceYaw(p) : yaw;
      const level = (b ? b.min[1] : t.pos[1]) + 0.02;
      if (!free(p[0], supportBelow(st, p[0], p[2], level, fam).y, p[2], yw, new Set())) { ok = p; yaw = yw; } }
    if (!ok) refuse("no-room", `no free spot within ${gap} m of ${a.near}`, "try a larger gap");
    pos = ok; a.__level = (b ? b.min[1] : t.pos[1]) + 0.02;
  } else if (a.at) {
    pos = [a.at[0], 0, a.at[1]];
  } else refuse("shape", "place needs one of: on, beside, hang, against, near, at", "e.g. place {id, on: 'table-1'} or {id, near: 'bed-2', facing: 'door-1'}");
  if (!a.on && !a.beside && !a.hang && !a.__mounted) { if (a.facing && !a.against) yaw = faceYaw(pos); const sup = supportBelow(st, pos[0], pos[2], a.__level ?? a.at?.[2] ?? 10, fam); pos[1] = sup.y; support = sup.id;
    const hit = free(pos[0], pos[1], pos[2], yaw, new Set()); if (hit) relaxed.push(`overlaps ${hit}: nothing nearer was free`); }
  const off = qrot(yawQ(yaw), C); const restsAt = pos[1];
  const wt = { pos: [pos[0] - off[0], pos[1] - lo[1], pos[2] - off[2]].map(r3), q: qr3(qmul(yawQ(yaw), tilt)), scale };
  const ops = []; let at = wt.pos;   // where its origin stands, for the placed note (a hang may move it to the hinge)
  if (a.attach && support !== "ground") {
    ops.push(setOp(a.id, "parent", { to: support }));
    const s2 = scratch(st, [setOp(a.id, "parent", { to: support })]);
    ops.push(setOp(a.id, "transform", localFrom(s2, support, wt)));
  } else {
    if (e.c.parent) ops.push(delOp(a.id, "parent"));
    ops.push(setOp(a.id, "transform", wt));
  }
  if (a.hang && !e.c.pivot) {
    const tie = objectObbs(st, a.hang).map((o) => { const ext = [0, 1, 2].map((i) => o.ax.reduce((acc, axv, j) => acc + Math.abs(axv[i]) * o.h[j], 0)); return { min: o.c.map((v, i) => v - ext[i]), max: o.c.map((v, i) => v + ext[i]) }; })
      .filter((b) => pos[0] >= b.min[0] - 1e-6 && pos[0] <= b.max[0] + 1e-6 && pos[2] >= b.min[2] - 1e-6 && pos[2] <= b.max[2] + 1e-6 && b.min[1] >= pos[1] + S[1] - 1e-6)
      .reduce((best, b) => (best === null || b.min[1] < best ? b.min[1] : best), null);
    if (tie !== null) {
      const d = qrot(qinv(wt.q), [pos[0] - wt.pos[0], tie - wt.pos[1], pos[2] - wt.pos[2]]).map((v, i) => r3(v / (scale[i] || 1)));
      // its origin moves to the tie (objects.js originPlan); what that can't carry yet keeps a pivot there
      const ti = ops.findLastIndex((o) => o.op === "set" && o.id === a.id && o.comp === "transform");
      const kids = Object.keys(st.entities).filter((k) => st.entities[k].c.parent?.to === a.id).map((k) => [k, st.entities[k].c]);
      const plan = objectsOn(ctx.w) ? originPlan({ ...e.c, transform: ops[ti].value }, kids, d) : null;
      if (!plan) { ops.push(setOp(a.id, "pivot", { pos: d }));   // a world without objects hangs it as it always has
        ctx.notes.push({ id: a.id, hinge: { y: r3(tie), why: `it swings from the underside of ${a.hang} right above it (its pivot)` } }); }
      else if (plan.refused) { ops.push(setOp(a.id, "pivot", { pos: d }));
        ctx.notes.push({ id: a.id, hinge: { y: r3(tie), why: `${a.id} hangs from the underside of ${a.hang} above it, and its pivot is at that hinge. ${a.id}'s origin can't move to the hinge yet, because ${plan.refused}` } }); }
      else {
        ops[ti] = setOp(a.id, "transform", plan.transform);
        at = wt.pos.map((v, i) => r3(v + qrot(wt.q, d.map((x, k) => x * (scale[k] || 1)))[i]));
        const bid = plan.body ? mint(ctx.st) : null;
        if (bid) { ops.push(...createOps(bid, { ...plan.body, transform: plan.bodyTransform, parent: { to: a.id } })); ctx.refs.add(bid); }   // no object-root: a part of the hung object
        for (const k of plan.drop) ops.push(delOp(a.id, k));
        for (const [k, v] of plan.comps) ops.push(setOp(a.id, k, v));
        for (const [k, t] of plan.kids) { ops.push(setOp(k, "transform", t)); ctx.refs.add(k); }
        for (const [k, c, v] of plan.kidComps) ops.push(setOp(k, c, v));
        ctx.notes.push({ id: a.id, hinge: { y: r3(tie), why: `${a.id} hangs from the underside of ${a.hang} above it. Its origin is now at the hinge${bid ? `, and its model or mesh is in a part called ${bid}` : ""}` }, ...(bid ? { body: bid } : {}) });
      }
    } else ctx.notes.push({ id: a.id, why: `nothing of ${a.hang} is right above the top of ${a.id}, so it has no hinge: it stays where it was put, and would swing about its own origin. along moves it under a beam` });
  }
  ctx.notes.push({ id: a.id, placed: { pos: at, restsAt: r3(restsAt), ...(a.lying ? { lying: true } : {}), yawDeg: r3(yaw * 180 / Math.PI), on: support, ridesWith: a.attach && support !== "ground" ? support : null }, ...(relaxed.length ? { relaxed } : {}) });
  ctx.refs.add(a.id);
  return ops;
}
export { requestEntry, requestOf, boundsOf, buildCreate, buildDelete, buildPlace, buildSet, buildTurn, changeEntry, changeShape, commit, letGoEdited, mint, needEntity, refuseSocket, offRefuse, outsideWorld, resolve, serverWritten };

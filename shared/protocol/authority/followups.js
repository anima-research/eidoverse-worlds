import { foldedValue, REDACTED } from "../fold.js";
import { baseOf, mapRefs, refsOf, refFields } from "../componentspec.js";
import { mediaTier, tierWords } from "../../mediasrc.js";
import { ENGINES, carried } from "../simlayer.js";
import { refuseForeign } from "./physics.js";
import { eidoHex } from "../../eido.js";
import { r3, r6 } from "../round.js";
import { CTX, UP } from "./ctx.js";
import { Refusal, said } from "./refuse.js";
import { geomOf, boxOfM, bookShape, meshShape } from "./catalogue.js";
import { delOp, followUp, cascadeOf, isE, lockedC, opsQuiet, qr3, scratch, setOp } from "./storage.js";
import { tileSaid } from "../../terrainshape.js";
import { ancestors, descendants, localFrom, qYaw, satCost, satDepth, worldT } from "./math.js";
import { familyOf, groundOf, groundReady, near, partsIn, spatial, spend, supportBelow, supportUnder, objectAabb, objectGeom } from "./spatial.js";
import { backward, entryBy } from "./rights.js";
import { admit } from "./gate.js";
import { objectIn } from "../objects.js";
const boundsOf = (...a) => UP.boundsOf(...a);
const changeEntry = (...a) => UP.changeEntry(...a);
const outsideWorld = (...a) => UP.outsideWorld(...a);

const sameBox = (a, b) => !!a && !!b && [0, 1, 2].every((i) => Math.abs(a.min[i] - b.min[i]) < 5e-4 && Math.abs(a.max[i] - b.max[i]) < 5e-4);
function planResettle(w, asker, ops, before, after0) { let after = after0; const actor = "system";
  // an object's shape is its own and its parts' (objectGeom, in its own frame), so reshaping a part reshapes its object. An
  // object whose box still stands where it stood wasn't reshaped: its origin moved under it (objects.js originPlan)
  const geomKey = (st, id) => { const e = st.entities[id]; const m = e ? objectGeom(st, id) : null;
    return JSON.stringify([m ? boxOfM(m).map((v) => v.map(r6)) : null, e?.c.transform?.scale ?? [1, 1, 1], e?.c.book !== undefined ? m?.surfaces?.map((x) => r6(x.y)) : null]); };
  const touched = ops.filter((o) => o.op === "create" || ((o.op === "set" || o.op === "delete") && (o.comp === undefined || o.comp === "mesh" || o.comp === "book" || o.comp === "model" || o.comp === "transform" || o.comp === "parent")));
  const hosts = new Set(touched.flatMap((o) => [before.entities[o.id] ? objectIn(before, o.id) : null, after.entities[o.id] ? objectIn(after, o.id) : null])
    .filter((t) => t && before.entities[t] && after.entities[t] && geomKey(before, t) !== geomKey(after, t) && (after.entities[t].c.book !== undefined || !sameBox(objectAabb(before, t), objectAabb(after, t)))));
  if (!hosts.size) return null;
  const spec = after.entities["@world"]?.c["physics-engine"];
  // On a book, which anybody opens and shuts, nothing that stood on it stays where it was put. What else hangs there (a sign, a lamp over it) is
  // fixed to it, and so is, on anything but a book, whatever isn't dynamic.
  const book = (id) => after.entities[id]?.c.book !== undefined, falls = (k) => after.entities[k].c.physics?.kind === "dynamic", held = (id) => !!w.presence.holds[id];
  const stood = (k, host) => { const b = before.entities[k] ? objectAabb(before, k) : null, under = b && supportUnder(before, b, new Set([k, ...descendants(before, k)])); return !!under && under.id === host && Math.abs(b.min[1] - under.y) < 0.02; };
  const occupants = Object.keys(after.entities).filter((k) => { const c = after.entities[k].c, host = c.parent?.to; if (!hosts.has(host) || lockedC(c) || held(k) || c.disabled || !objectAabb(after, k)) return false;
    return falls(k) ? !held(host) : book(host) && c.socket === undefined && objectIn(after, k) === k && stood(k, host); });
  if (!occupants.length) return null;
  if (!groundReady(after)) return { actor, asker, hosts, occupants: [], admitted: null, launches: [], note: { kept: occupants, why: "they were resting on a thing whose shape changed, but this world's ground is still loading: they are left as they are on it (a rescaled host carries them with it) rather than fall onto a guessed height" } };
  if (spec && !carried(spec)) refuseForeign(spec, `reshaping that would re-drop ${occupants.join(", ")} (resting on it)`);
  /** Straight down onto what is under it now. Beside a book it belongs to that; on one in somebody's hand it stays on the book, or level with its foot. */
  const setDown = (k) => { const host = after.entities[k].c.parent.to; const b = objectAabb(after, k); const hb = objectAabb(after, host); const wt = worldT(after, k);
    const lift = hb ? Math.max(0, hb.max[1] - b.min[1]) : 0; const probe = { min: [b.min[0], b.min[1] + lift, b.min[2]], max: [b.max[0], b.max[1] + lift, b.max[2]] };
    const below = supportUnder(after, probe, new Set([k, ...descendants(after, k)])), beside = book(host) && below.id !== host;
    const wpos = [wt.pos[0], r3(wt.pos[1] - (b.min[1] - (beside && held(host) && hb ? hb.min[1] : below.y))), wt.pos[2]], onGround = () => [delOp(k, "parent"), setOp(k, "transform", { pos: wpos, q: qr3(wt.q), scale: wt.scale.map(r3) })];
    if (!hb) return onGround();
    if (beside && !held(host)) return after.entities[below.id] ? [setOp(k, "parent", { to: below.id }), setOp(k, "transform", localFrom(after, below.id, { ...wt, pos: wpos }))] : onGround();
    const lt = localFrom(after, host, { ...wt, pos: wpos }), cur = after.entities[k].c.transform;
    return lt.pos.every((x, i) => Math.abs(x - (cur?.pos?.[i] ?? 0)) < 5e-4) ? [] : [setOp(k, "transform", { ...cur, pos: lt.pos })]; };
  const flying = new Set(Object.keys((spec && w.sim?.()?.launched) || {})), dropped = spec ? occupants.filter((k) => falls(k) && !flying.has(k)) : [];
  const was = (k) => (before.entities[k] ? worldT(before, k) : null) ?? worldT(after, k);
  const free = dropped.flatMap((k) => { const t = was(k); return [delOp(k, "parent"), setOp(k, "transform", { pos: t.pos.map(r3), q: qr3(t.q), scale: t.scale.map(r3) })]; });
  const put = occupants.filter((k) => !spec || !falls(k)).flatMap(setDown), moved = [...new Set(put.map((o) => o.id))];
  if (!free.length && !put.length) return null;
  const admitted = admit(w, after, { actor, cap: { kind: "system", ids: [...dropped, ...moved], comps: ["transform", "parent"] } }, [...free, ...put]);
  const launches = dropped.map((k) => { const t = was(k); return { id: k, p: t.pos.slice(), yaw: qYaw(t.q), ...(ENGINES[spec.engine]?.rotates ? { q: t.q.slice() } : {}), v: [0, 0, 0], handled: [asker] }; });
  const why = "they were resting on a thing whose shape changed; ";
  return { actor, asker, hosts, occupants: [...dropped, ...moved], admitted, launches, note: dropped.length ? { fell: dropped, ...(moved.length ? { setDown: moved } : {}), why: `${why}they fall to its new top (physics will log where they land)${moved.length ? ", and what has no fall of its own was set straight down" : ""}` }
    : { setDown: moved, why: `${why}${spec ? "what has no fall of its own was" : "with no physics running they were"} set straight down onto what is under them now` } };
}
function resettleEntries(w, plan, askerAct) {
  if (!plan || (!plan.admitted && !plan.launches.length)) return [];
  const own = askerAct + 2;
  const act = { kind: "request", actor: plan.actor, verb: "resettle", cause: askerAct, body: { hosts: [...plan.hosts], occupants: plan.occupants, asked: plan.asker } };
  return [act, ...(plan.admitted ? [UP.changeShape(plan.admitted, own, w)] : []), ...plan.launches.map((b) => ({ kind: "physics", actor: plan.actor, cause: own, verb: "launch", body: b }))];
}
function applyResettle(w, plan, cause, notes) {
  if (!plan) return;
  if (plan.admitted || plan.launches.length) {
    const act = w.append({ kind: "request", actor: plan.actor, verb: "resettle", cause, body: { hosts: [...plan.hosts], occupants: plan.occupants, asked: plan.asker } });
    if (plan.admitted) changeEntry(w, plan.admitted, act);
    for (const b of plan.launches) w.append({ kind: "physics", actor: plan.actor, cause: act, verb: "launch", body: b });
  }
  notes.push(plan.note);
}
const r4 = (n) => Math.round(n * 1e4) / 1e4;
const shapeFor = (model, req) => { const m = geomOf(model); if (!m) return null; const b = boxOfM(m);
  if (req === "sphere") return { type: "sphere", radius: r4(Math.max(...[0, 1, 2].map((k) => (b[1][k] - b[0][k]) / 2))), pos: [0, 1, 2].map((k) => r4((b[0][k] + b[1][k]) / 2)) };
  return b.map((c) => c.map(r4)); };
const SHAPE_COMPS = new Set(["physics", "model", "collider", "mesh", "book", "openable"]);
function stampShapes(ctx, ops) {
  // a book opened, shut or read on has another shape, and nobody wrote it: the authority's own follow-up
  const read = !!ctx.cap && ops.some((o) => o.comp === "book"); if ((ctx.cap && !read) || !ops.length) return ops;
  if (!ops.some((o) => o.op === "create" || o.comp === undefined || SHAPE_COMPS.has(o.comp) || o.comp.startsWith("motion:") || o.comp === "motion" || o.comp === "physics-engine")) return ops;
  const after = scratch(ctx.st, ops); const simOn = !!after.entities["@world"]?.c["physics-engine"];
  const ids = new Set();
  for (const o of ops) if ((o.op === "set" || o.op === "delete") && o.comp && (o.comp === "physics" || o.comp === "model" || o.comp === "collider" || o.comp === "mesh" || o.comp === "book")) ids.add(o.id);
  for (const o of ops) if (o.op === "set" && o.comp && (o.comp === "motion" || o.comp.startsWith("motion:") || o.comp === "openable")) ids.add(o.id);
  const moves = (id) => { for (let k = id, n = 0; k && n < 33; k = after.entities[k]?.c.parent?.to, n++) { const c = after.entities[k]?.c; if (!c) break;
    if (c.openable !== undefined || Object.keys(c).some((x) => x === "motion" || x.startsWith("motion:"))) return true; } return false; };
  if (simOn) for (const o of ops) if (o.op === "create") ids.add(o.id);
  if (ops.some((o) => o.id === "@world" && o.comp === "physics-engine" && o.op === "set") && simOn) for (const id of Object.keys(after.entities)) ids.add(id);
  ids.delete("@world");
  const out = ops.slice(); const stamped = [], unstamped = [], rounded = [];
  for (const id of ids) {
    const e = after.entities[id]; if (!e) continue;
    const ph = e.c.physics; const want = typeof e.c.model === "string" ? shapeFor(e.c.model, e.c.collider?.shape) : e.c.mesh !== undefined ? meshShape(e.c.mesh) : e.c.book !== undefined ? bookShape(e.c.book) : null;
    let next;
    if (ph === undefined || ph === null) { if (!simOn || !want) continue; next = { kind: moves(id) ? "kinematic" : "static", shape: want }; }
    else if (typeof ph !== "object" || Array.isArray(ph)) continue;
    else if (ph.kind === "static" && moves(id) && !ops.some((o) => o.op === "set" && o.comp === "physics" && o.id === id)) next = { ...ph, kind: "kinematic", ...(want ? { shape: want } : {}) };
    else {
      const kept = !want && typeof e.c.model === "string" && !ops.some((o) => o.id === id && (o.comp === "model" || o.comp === "mesh")) ? ctx.st.entities[id]?.c.physics?.shape : undefined;
      if (kept !== undefined) { if (JSON.stringify(ph.shape ?? null) === JSON.stringify(kept)) continue; next = { ...ph, shape: kept };
        if (ops.some((o) => o.op === "set" && o.comp === "physics" && o.id === id && o.value?.shape !== undefined))
          ctx.notes.push({ id, component: "physics", field: "shape", why: "stamped by the authority: a shape is its measurement of the model (Covenant III), never the asker's" }); }
      else { if (JSON.stringify(ph.shape ?? null) === JSON.stringify(want)) continue;
      next = { ...ph }; if (want) next.shape = want; else delete next.shape;
      if (ph.shape !== undefined && ops.some((o) => o.op === "set" && o.comp === "physics" && o.id === id && o.value?.shape !== undefined))
        ctx.notes.push({ id, component: "physics", field: "shape", why: "stamped by the authority: a shape is its measurement of the model (Covenant III), never the asker's" }); } }
    let found = false; out.forEach((o, k) => { if (o.op === "set" && o.comp === "physics" && o.id === id) { out[k] = setOp(id, "physics", next); found = true; } });
    if (!found) { out.push(read ? followUp(setOp(id, "physics", next)) : setOp(id, "physics", next)); if (read) continue; if (next.shape) stamped.push(id); else unstamped.push(id); }
    if (want && (e.c.mesh?.shape === "cylinder" || e.c.mesh?.shape === "capsule")) rounded.push(id);
  }
  if (stamped.length) ctx.notes.push({ component: "physics", stamped: stamped.length <= 12 ? stamped : stamped.length, why: "this world runs physics: things with a model or a mesh are colliders, with the authority's measured shape" });
  if (unstamped.length) ctx.notes.push({ component: "physics", unstamped: unstamped.length <= 12 ? unstamped : unstamped.length, why: "its body is gone, so its measured shape is gone with it: it is no collider now" });
  if (rounded.length) ctx.notes.push({ component: "physics", field: "shape", ids: rounded.length <= 12 ? rounded : rounded.length, why: "a cylinder or a capsule is stamped as its bounding BOX: no carried engine reads a cylinder, so it collides, stacks and measures as a box" });
  return out;
}
const MEDIA = { sound: ["src", "audio"], picture: ["src", "image"], material: ["texture", "image"] };
function stampMedia(ctx, ops) {
  if (!ops.some((o) => o.op === "set" && Object.hasOwn(MEDIA, o.comp))) return ops;
  return ops.map((o) => {
    if (o.op !== "set" || !Object.hasOwn(MEDIA, o.comp) || !o.value || typeof o.value !== "object" || Array.isArray(o.value)) return o;
    const v = o.value; const prev = ctx.st.entities[o.id]?.c[o.comp]; const [f, kind] = MEDIA[o.comp];
    if (typeof v[f] === "string" && /^https:/i.test(v[f]) && (!prev || prev[f] !== v[f])) { const t = mediaTier(v[f], kind);
      if (t.tier === "host" || t.tier === "link") ctx.notes.push({ id: o.id, component: o.comp, field: f, reach: t.tier === "host" ? "everyone" : "opted-in", why: tierWords(t, kind) }); }
    if (o.comp !== "sound" || v.playing === false) return o;
    const p = prev && typeof prev === "object" && !Array.isArray(prev) ? prev : null;
    if (p && p.playing !== false && p.src === v.src && v.t0 !== undefined) return o;
    const t0 = ctx.w.now(); ctx.notes.push({ id: o.id, component: "sound", field: "t0", kept: t0, why: "stamped by the authority: it starts now, for everyone at once" });
    return { ...o, value: { ...v, t0 } };
  });
}
const hashOfModel = (m) => { if (typeof m !== "string") return null; const a = eidoHex(m); if (a) return `sha256:${a}`;
  let h = null; try { h = CTX.cat.get(m)?.sha256; } catch { h = null; } return typeof h === "string" && /^[0-9a-f]{64}$/.test(h) ? `sha256:${h}` : null; };
function stampModelHash(ctx, ops) {
  const ids = new Set(); for (const o of ops) if ((o.op === "set" || o.op === "delete") && o.comp === "model") ids.add(o.id);
  if (!ids.size) return ops;
  const after = scratch(ctx.st, ops); const out = ops.slice();
  for (const id of ids) {
    const e = after.entities[id]; if (!e) continue;
    const was = ctx.st.entities[id]?.c.model, now = e.c.model; if (now === was) continue;
    const want = ctx.cap ? null : hashOfModel(now), have = e.c["model-hash"];
    if (want) { if (have !== want) { const k = out.findIndex((o) => o.op === "set" && o.comp === "model-hash" && o.id === id); if (k >= 0) out[k] = setOp(id, "model-hash", want); else out.push(setOp(id, "model-hash", want)); } }
    else if (have !== undefined && !ops.some((o) => o.id === id && o.comp === "model-hash")) out.push(delOp(id, "model-hash"));
  }
  return out;
}
const opsSaid = (ops) => ops.map((o) => (o.op === "set" && tileSaid(o.comp, o.value) !== o.value ? { ...o, value: tileSaid(o.comp, o.value) } : o));
function touched(ops, st) {
  const out = {};
  for (const o of ops) { const e = st.entities[o.id]; out[o.id] ??= {};
    if (!e) { out[o.id] = null; continue; }
    if (o.op === "create") Object.assign(out[o.id], e.c);
    else if (o.comp !== undefined) out[o.id][o.comp] = tileSaid(o.comp, e.c[o.comp]) ?? null; else out[o.id] = null; }
  return out;
}
const stripDry = ({ dry, ...rest }) => rest;
const warnOrNot = (ws) => (ws.length ? { warnings: ws } : {});

function lastTouch(w, id, comp, { editsOnly = false, authored = false } = {}) {
  let restored = false;
  for (const i of backward(w, id)) { const e = w.entries[i]; if (!isE(e) || e.kind !== "change") continue;
    if (editsOnly && w.entries[e.cause]?.body?.capability) continue;
    const ops = opsQuiet(e), fu = authored ? cascadeOf(e) : null;
    for (let k = ops.length - 1; k >= 0; k--) { const o = ops[k]; if (o.id !== id) continue;
      if (o.op === "create" || o.comp === comp || (o.op === "delete" && o.comp === undefined)) {
        if (fu?.has(k)) { if (o.op === "set") { restored = true; continue; } if (o.op === "delete" && restored) { restored = false; continue; } return null; }
        return { seq: i, actor: authored ? entryBy(w, e).rights : e.actor }; } } }
  return null;
}
export const TOUCH_HORIZON = 200;
function touchedOf(w, id, comps, horizon = TOUCH_HORIZON) {
  const out = {}; const want = new Set(comps); let seen = 0, oldest = null;
  for (const i of backward(w, id)) { if (!want.size || seen >= horizon) break; const e = w.entries[i]; if (!isE(e) || e.kind !== "change") continue;
    seen++; oldest = i; const fu = cascadeOf(e);
    opsQuiet(e).forEach((o, k) => { if (o.id !== id) return;
      const hit = o.op === "create" ? [...want] : want.has(o.comp) ? [o.comp] : [];
      for (const c of hit) { out[c] = { seq: i, by: e.actor, who: said(e.actor), ts: e.ts, ...(o.op === "create" ? { created: true } : {}), ...(fu.has(k) ? { followUp: true } : {}) }; want.delete(c); } }); }
  for (const c of want) out[c] = { beyond: oldest ?? 0 };
  return out;
}
const opsTouching = (e, id) => opsQuiet(e).filter((o) => o.id === id);
function historyDiff(w, id, at, ops) {
  const out = {};
  const prevOf = (comp) => { for (const j of backward(w, id)) { if (j >= at) continue; const e = w.entries[j]; if (!isE(e) || e.kind !== "change") continue;
    const os = opsTouching(e, id); for (let k = os.length - 1; k >= 0; k--) { const o = os[k]; if (o.op === "set" && o.comp === comp) return foldedValue(id, comp, o.value); if (o.op === "delete" && (o.comp === comp || o.comp === undefined)) return undefined; if (o.op === "create") return undefined; } }
    return undefined; };
  const word = (v) => v === undefined ? "none" : v === true ? "on" : v === false ? "off" : typeof v === "number" ? String(+v.toPrecision(4)) : typeof v === "string" ? JSON.stringify(v.length > 24 ? v.slice(0, 23) + "…" : v)
    : Array.isArray(v) && v.length <= 4 && v.every((n) => typeof n === "number") ? `(${v.map((n) => +n.toPrecision(3)).join(", ")})` : Array.isArray(v) ? `[${v.length}]` : "{…}";
  for (const o of ops) {
    if (!o.comp || (o.op !== "set" && o.op !== "delete")) continue;
    const was = prevOf(o.comp), now = o.op === "delete" ? undefined : foldedValue(id, o.comp, o.value); const bits = [];   // both as the fold reads them
    if (was && now && typeof was === "object" && typeof now === "object" && !Array.isArray(was) && !Array.isArray(now)) {
      for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) if (JSON.stringify(was[k]) !== JSON.stringify(now[k])) bits.push(`${k} ${word(was[k])} → ${word(now[k])}`);
    } else if (JSON.stringify(was) !== JSON.stringify(now)) bits.push(was === undefined ? `set ${word(now)}` : now === undefined ? `removed (was ${word(was)})` : `${word(was)} → ${word(now)}`);
    if (bits.length) out[o.comp] = bits.slice(0, 4).join(", ") + (bits.length > 4 ? ` (+${bits.length - 4})` : "");
  }
  return Object.keys(out).length ? out : null;
}
const refComps = new Map();
const holdsRefs = (k) => { let v = refComps.get(k); if (v === undefined) { v = refFields(k).length > 0; refComps.set(k, v); } return v; };
function withoutRefs(id, k, v, gone, cleared = [], dropped = []) {
  const r = mapRefs(k, v, (x, at) => { if (!gone.has(x)) return x; cleared.push({ from: `${id}.${at.replace(/^[^.]*/, k)}`, was: x }); return null; });
  let nv = r.value;
  if (nv !== undefined && baseOf(k) === "reactions") { nv = { ...nv };
    for (const [act, hd] of Object.entries(nv)) if (hd && typeof hd === "object" && Array.isArray(hd.targets) && !hd.targets.length) { delete nv[act]; dropped.push(`${id}.${k}.${act}`); } }
  if (nv !== undefined && baseOf(k) === "home" && nv.parent && typeof nv.parent === "object" && nv.parent.to === undefined) { const { parent, ...rest } = nv; nv = rest; }
  if (nv === undefined || (baseOf(k) === "reactions" && !Object.keys(nv).length)) { dropped.push(`${id}.${k}`); return undefined; }
  return nv;
}
function clearRefsTo(ctx, gone) {
  const ops = [], cleared = [], dropped = [];
  for (const [id, e] of Object.entries(ctx.st.entities)) { if (gone.has(id)) continue;
    for (const [k, v] of Object.entries(e.c)) { if (k === "parent" || baseOf(k) === "script" || baseOf(k) === "parent" || !holdsRefs(k) || v === REDACTED) continue;
      if (!refsOf(k, v).some((r) => gone.has(r.id))) continue;
      const nv = withoutRefs(id, k, v, gone, cleared, dropped);
      if (nv === undefined) ops.push(followUp(delOp(id, k)));
      else ops.push(followUp(setOp(id, k, nv)));
      ctx.refs.add(id); } }
  if (cleared.length) ctx.notes.push({ cleared, ...(dropped.length ? { removed: dropped } : {}), why: `references to what you deleted were cleared in the same act${dropped.length ? " (a value that can't stand without its reference, or a reset left with nothing to send home, went with it)" : ""}` });
  return ops;
}
function danglingRefs(st, ids) {
  const out = [];
  for (const id of ids) { const e = st.entities[id]; if (!e) continue;
    for (const [k, v] of Object.entries(e.c)) { if (v === REDACTED || !holdsRefs(k)) continue;
      for (const r of refsOf(k, v)) if (!st.entities[r.id]) out.push({ id, kind: "dangling", at: `${id}.${r.path.replace(/^[^.[]*/, k)}`, names: r.id, fix: `nothing here is called '${r.id}': point it at something that is, or clear it` }); } }
  return out;
}
// a part's own use, grab or drive never runs (they go to its object: objects.js); eidosim has no compound shape for a
// dynamic object with parts
const PART_SHADOWED = ["reactions", "openable", "book", "grabbable", "drive"];
function partWarnings(st, id) {
  const c = st.entities[id]?.c; if (!c) return [];
  const out = [];
  const obj = objectIn(st, id);
  if (obj !== id) { const comps = PART_SHADOWED.filter((k) => c[k] !== undefined).concat(c.physics?.kind === "dynamic" ? ["physics"] : []);
    if (comps.length) out.push({ id, kind: "part-acts", object: obj, comps }); }
  if (c.physics?.kind === "dynamic" && partsIn(st, id).length) out.push({ id, kind: "dynamic-parts" });
  return out;
}
function warnings(st, ids, strict = false) {
  const out = []; const ix = spatial(st); const pairs = new Map();
  const B = boundsOf(st), ground = groundReady(st); let k = 0; const W = CTX.work, was = W.what;
  // a non-strict check that runs out gives back the budget it was handed: the write's cascades (drainAll) run on that, not on
  // the spent, latched one (Carbon r3 SHOULD 1), as offClock gives back the clock
  const before = strict ? null : { left: W.left, until: W.until, k: W.k, spent: W.spent };
  CTX.work.what = ids.length === 1 ? `checking ${ids[0]}` : `checking ${ids.length} things`;
  // an object is judged whole, by its own shape and its parts' (a part named here is checked as its object)
  const things = [...new Set(ids.map((id) => (st.entities[id] ? objectIn(st, id) : id)))];
  try {
  for (const id of ids) out.push(...partWarnings(st, id));
  for (; k < things.length; k++) { const id = things[k];
    const recs = [id, ...partsIn(st, id)].map((p) => ix.rec.get(p)).filter((g) => g?.box);
    const b = recs.length ? objectAabb(st, id) : null; if (!b) continue;
    const fam = familyOf(st, id); const deep = new Map();
    for (const g of recs) for (const o of near(st, g.q.min, g.q.max)) { if (fam.has(o)) continue; const go = ix.rec.get(o); const ot = objectIn(st, o);
      if (pairs.get(ot)?.has(id)) continue;
      for (let i = 0; i < g.obbs.length; i++) for (let j = 0; j < go.obbs.length; j++) { const x = g.ext[i], y = go.ext[j]; spend(1);
        if (x.min[0] > y.max[0] || x.max[0] < y.min[0] || x.min[1] > y.max[1] || x.max[1] < y.min[1] || x.min[2] > y.max[2] || x.max[2] < y.min[2]) continue;
        spend(satCost(g.obbs[i], go.obbs[j])); const p = satDepth(g.obbs[i], go.obbs[j]); if (p > 0.02 && p > (deep.get(ot) ?? -Infinity)) deep.set(ot, p); } }
    for (const [o, d] of deep) { spend(10); out.push({ id, kind: "overlap", with: o, by: r3(d) }); let m = pairs.get(id); if (!m) pairs.set(id, (m = new Set())); m.add(o); }
    const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
    if (!ground) { if (strict) groundOf(st).height(cx, cz);
      if (B && (outsideWorld(B, b.min) || outsideWorld(B, b.max))) out.push({ id, kind: "out-of-bounds", bounds: B }); continue; }
    const sup = supportBelow(st, cx, cz, b.min[1], fam);
    const hungFrom = ancestors(st, id).find((p) => { const pb = objectAabb(st, p); return pb && pb.max[1] > b.max[1]; });
    if (!hungFrom && sup.y - b.min[1] > 0.005 && sup.y - b.min[1] < 0.3) out.push({ id, kind: "sunk", depth: r3(sup.y - b.min[1]), into: sup.id });
    const mounted = ancestors(st, id).some((p) => { const pb = objectAabb(st, p); return pb && pb.min[1] <= b.min[1] && pb.max[1] >= b.max[1]; });
    const under = supportUnder(st, b, fam);
    if (b.min[1] - under.y > 0.03 && !hungFrom && !mounted) out.push({ id, kind: "floating", gap: r3(b.min[1] - under.y), above: under.id });
    if (B && (outsideWorld(B, b.min) || outsideWorld(B, b.max))) out.push({ id, kind: "out-of-bounds", bounds: B });
  }
  } catch (e) {
    if (strict || !(e instanceof Refusal) || (e.code !== "too-costly" && e.code !== "busy")) throw e;
    Object.assign(W, before);
    out.push({ kind: "unchecked", things: things.length - k, why: e.code === "busy" ? "the authority was too busy to check the rest just now; lint {id} checks one thing" : "checking the rest would take more of the authority's time than one request may have; lint {id} checks one thing" });
  } finally { W.what = was; }
  return out;
}
export { applyResettle, clearRefsTo, danglingRefs, historyDiff, holdsRefs, lastTouch, opsSaid, opsTouching, planResettle, resettleEntries, stampMedia, stampModelHash, stampShapes, stripDry, touched, touchedOf, warnOrNot, warnings, withoutRefs };

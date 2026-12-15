import { sha256 } from "./hash.js";
import { fold, opsOf, applyOps, applyInPlace, emptyState, Malformed, REDACTED, redactionsIn } from "./fold.js";
import * as eidosim from "../sim.js";
import { isBoxShape, shapeError } from "./shapes.js";
import { r3, r2 } from "./round.js";
import { composePose, qAxisAngle } from "../rot.js";
import { scale3 } from "../scale3.js";
import { groundArgs } from "../terrainshape.js";

export const ENGINES = { [eidosim.SIM_ID]: { module: eidosim, rotates: true, maxSpeed: 20,
  about: "eidosim: rigid boxes and spheres that tumble and roll, soft contacts (after Box3D), swept against what rests, terrain; free dynamic things at rest can be knocked" } };
export const DEFAULT_ENGINE = eidosim.SIM_ID;
export const TICK_MS = eidosim.TICK_MS;
export const advanceSim = (sim, tick) => eidosim.advanceSim(sim, tick);
/** A copy of a sim to step on its own, standing on the ground its source stands on (shared/sim.js simCopy). */
export const simCopy = (sim) => eidosim.simCopy(sim);
export const tickOf = (sim, ts) => eidosim.tickOf(sim, ts);
export const carried = (spec) => !!spec && typeof spec.engine === "string" && Object.hasOwn(ENGINES, spec.engine);
export const engineName = (e) => String(e).split("@")[0];
const semver = (e) => (String(e).split("@")[1] ?? "").split(".").map((x) => Number(x) || 0);
const newer = (a, b) => { const x = semver(a), y = semver(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return false; };
/** the version of `name` this server would stamp today (its newest carried one), or null when it carries none of that name */
export const stampOf = (name) => Object.keys(ENGINES).filter((k) => engineName(k) === name).reduce((best, k) => (best === null || newer(k, best) ? k : best), null);

const PHYSICAL = new Set(["transform", "parent", "model", "mesh", "physics", "collider", "disabled"]);
export const ends = (o) => (o.op === "delete" ? o.comp === undefined || o.comp === "transform" || o.comp === "parent" : o.comp === "transform" || o.comp === "parent" || (o.comp === "disabled" && o.value === true));
export const endsUnder = (o) => (o.op === "delete" && o.comp === undefined) || (o.op === "set" && o.comp === "disabled" && o.value === true);

const yawOf = (q) => (Array.isArray(q) ? 2 * Math.atan2(q[1], q[3]) : 0);
// A thing's world pose, composed down its parent chain by shared/rot.js composePose (glTF's rule, PROTOCOL §9.3). The
// chain stops at a missing parent or 33 links up.
export function worldPose(st, id) {
  if (!st.entities[id]) return null;
  const chain = [];
  for (let k = id; ;) {
    const e = st.entities[k], t = e.c.transform ?? {};
    chain.unshift({ pos: t.pos ?? [0, 0, 0], q: t.q ?? [0, 0, 0, 1], scale: scale3(t.scale ?? [1, 1, 1]) });
    const p = e.c.parent?.to;
    if (!p || chain.length > 33 || !st.entities[p]) break;
    k = p;
  }
  return composePose(chain);
}
/** A thing's live world pose (holds -> physics engine -> logged transform), matching grab's precedence
 *  (bodyverbs.js): walks up the parent chain until the nearest held or launched ancestor, then composes
 *  local transforms below it via composePose(). */
export function liveWorldPose(st, id, { holds = null, simFrame = null } = {}) {
  if (!st?.entities?.[id]) return null;
  const chain = [];
  for (let k = id; ;) {
    const e = st.entities[k];
    const h = holds?.[k]?.pose;
    if (h && Array.isArray(h.pos)) {
      const base = worldPose(st, k);
      chain.unshift({
        pos: h.pos,
        q: Array.isArray(h.q) ? h.q : (base?.q ?? [0, 0, 0, 1]),
        scale: scale3(h.scale ?? base?.scale ?? [1, 1, 1]),
      });
      break;
    }
    const eb = simFrame?.launched?.[k] ? simFrame.sim?.bodies?.[k] : null;
    if (eb && Array.isArray(eb.p)) {
      const base = worldPose(st, k);
      const q = Array.isArray(eb.q) ? eb.q : typeof eb.yaw === "number" ? qAxisAngle([0, 1, 0], eb.yaw) : (base?.q ?? [0, 0, 0, 1]);
      chain.unshift({ pos: eb.p, q, scale: scale3(base?.scale ?? [1, 1, 1]) });
      break;
    }
    const t = e.c?.transform ?? {};
    chain.unshift({ pos: t.pos ?? [0, 0, 0], q: t.q ?? [0, 0, 0, 1], scale: scale3(t.scale ?? [1, 1, 1]) });
    const p = e.c?.parent?.to;
    if (!p || chain.length > 33 || !st.entities[p]) break;
    k = p;
  }
  return composePose(chain);
}
export const engineBox = (ph) => (isBoxShape(ph?.shape) ? ph.shape : null);
const meshKey = (ph) => { const b = engineBox(ph); return b ? `mesh:${b[0].join(",")}|${b[1].join(",")}` : undefined; };
export const libOf = (e) => (typeof e?.c.model === "string" ? e.c.model : e?.c.mesh !== undefined ? meshKey(e.c.physics) : undefined);
const lockedC = (c) => { const v = c?.lock; return v !== undefined && v !== REDACTED && !!v; };
const sphereShape = (ph) => ph?.shape?.type === "sphere" && !shapeError(ph.shape);
function fixedSet(st) {
  const fixed = new Set(), up = (k) => st.entities[k]?.c.parent?.to;
  for (const id of Object.keys(st.entities)) { if (!lockedC(st.entities[id].c)) continue;
    fixed.add(id); for (let p = up(id), n = 0; p && n++ < 32; p = up(p)) fixed.add(p); }
  for (const id of Object.keys(st.entities)) for (let p = up(id), n = 0; p && n++ < 32; p = up(p)) if (lockedC(st.entities[p]?.c)) { fixed.add(id); break; }
  return fixed;
}
export function offChain(st, id) { for (let k = id, n = 0; k && n < 33; k = st.entities[k]?.c.parent?.to, n++) if (st.entities[k]?.c.disabled === true) return k; return null; }
export const LAYERS = Object.freeze(["bodies", "hulls", "things"]);
export const solidOff = (c, kind, mask = LAYER_DEFAULT) => !!c && c.collider !== REDACTED && (c.collider?.enabled === false || (kind !== undefined && ((Array.isArray(c.collider?.blocks) && !c.collider.blocks.includes(kind)) || (mask !== null && !scans(mask, c)))));
// Godot's collision layers (CollisionObject3D collision_layer / collision_mask; collides_with): a mover meets what is IN a layer its mask SCANS; absent, both are [1]
export const LAYER_DEFAULT = Object.freeze([1]);
const listOr1 = (v) => (Array.isArray(v) ? v : LAYER_DEFAULT);
export const layerOf = (c) => listOr1(c?.collider?.layer);
export const maskOf = (c) => listOr1(c?.collider?.mask);
export const scans = (mask, c) => layerOf(c).some((x) => mask.includes(x));
const purgedPhysical = (c) => [...PHYSICAL].some((k) => c[k] === REDACTED);
export function lostPlace(st, id) {
  for (let k = id, n = 0; k && n < 33; n++) { const c = st.entities[k]?.c; if (!c) return false;
    if (c.transform === REDACTED || c.parent === REDACTED) return true; k = c.parent?.to; }
  return false;
}
function lostBody(st, id, models) {
  const e = st.entities[id], c = e?.c; if (!c || !(purgedPhysical(c) || lostPlace(st, id))) return false;
  if (solidOff(c, "things")) return false;
  if (offChain(st, id)) return false;
  return c.model === REDACTED || c.physics === REDACTED || !!(models[c.model] || engineBox(c.physics) || sphereShape(c.physics));
}
function engineEntity(st, id, models = {}, fixed = null) {
  const e = st.entities[id]; if (!e || purgedPhysical(e.c) || lostPlace(st, id) || !(models[e.c.model] || engineBox(e.c.physics) || sphereShape(e.c.physics)) || solidOff(e.c, "things")) return null;
  if (offChain(st, id)) return null;
  const t = worldPose(st, id);
  const sh = e.c.physics?.shape;
  return { pos: t.pos, yaw: yawOf(t.q), q: t.q, model: libOf(e), scale: t.scale[1], scale3: t.scale, ...(sh && !isBoxShape(sh) ? { shape: sh } : {}),
    ...(e.c.physics?.kind === "dynamic" && !(fixed ?? fixedSet(st)).has(id) ? { kind: "dynamic" } : {}) };
}
export function engineViewM(st, models = {}) {
  const entities = {}, fixed = fixedSet(st);
  for (const id of Object.keys(st.entities)) { const v = engineEntity(st, id, models, fixed); if (v) entities[id] = v; }
  const terr = groundArgs(st.entities["@world"]?.c);
  return { entities, terrain: terr ?? { amplitude: 0 } };
}
const catalogueBox = (m) => [[-m.size[0] / 2, 0, -m.size[2] / 2], [m.size[0] / 2, m.size[1], m.size[2] / 2]];
function boxesForM(st, models = {}) {
  const out = Object.fromEntries(Object.entries(models).map(([k, m]) => [k, catalogueBox(m)]));
  for (const id of Object.keys(st.entities)) { const e = st.entities[id]; const lib = libOf(e); if (engineBox(e.c.physics) && typeof lib === "string") out[lib] = e.c.physics.shape; }
  return out;
}
const opsSafe = (e) => { try { return opsOf(e); } catch (x) { if (x instanceof Malformed) return []; throw x; } };
const isEntry = (e) => e && !(e instanceof Malformed) && typeof e === "object";
const isCommitStub = (b) => !!b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).length === 1 && "commitment" in b;
const bodyIn = (entries, purged, seq) => { const e = entries[seq]; if (!isEntry(e) || !e.body || typeof e.body !== "object") return null;
  return purged?.has(`${seq}:-`) || isCommitStub(e.body) ? null : e.body; };

export function simFold(entries, now, opts = {}) {
  const blind = fold(entries);
  const bad = new Set(blind.diagnostics.filter(([, c]) => c.startsWith("malformed")).map(([q]) => q));
  const f = simFolder(entries, { ...opts, purged: redactionsIn(entries) });
  if (blind.status === "ok") for (let s = 0; s < entries.length; s++) if (isEntry(entries[s]) && !bad.has(s)) f.feed(s);
  return f.view(now);
}
export function simFolder(entries, { models = {}, from = null, purged = null } = {}) {
  const st = from?.st ?? emptyState(); let clock = from?.clock ?? 0;
  const out = { st, spec: from?.spec ?? null, foreign: from?.foreign ?? false, sim: from?.sim ?? null, launched: from?.launched ?? {}, lifted: new Set(from?.lifted ?? []), rested: [], checks: from?.checks ?? { agree: 0, disagree: [] }, restTicks: {},
    unknownEpoch: !!from?.unknownEpoch, unknownHold: !!from?.unknownHold };
  const E = () => eidosim;
  out.rev = from?.rev ?? 0; const SE = (...args) => { out.rev++; return eidosim.simEntry(...args); };
  const tickOf = (ts) => (out.sim ? E().tickOf(out.sim, ts) : 0);
  const advance = (ts) => {
    if (!out.sim) return;
    const target = tickOf(ts);
    while (out.sim.tick < target) {
      const flying = Object.keys(out.sim.bodies).filter((id) => !out.sim.bodies[id].resting);
      if (!flying.length) { E().advanceSim(out.sim, target); break; }
      E().advanceSim(out.sim, out.sim.tick + 1);
      for (const id of flying) if (out.sim.bodies[id]?.resting && out.launched[id]) out.launched[id].restTick ??= out.sim.tick;
      for (const [id, l] of Object.entries(out.launched)) if (l.restTick !== undefined && out.sim.bodies[id] && !out.sim.bodies[id].resting) delete l.restTick;
      // a body a flight woke is that launch's to rest (PHYSICS §1): it rests and is logged under the launch the engine names
      for (const [id, b] of Object.entries(out.sim.bodies)) if (b.woken && !b.resting && out.launched[id]?.seq !== b.seq) {
        const src = Object.values(out.launched).find((l) => l.seq === b.seq);
        out.launched[id] = { seq: b.seq, cause: src?.cause, by: src?.by, handled: src?.handled ?? [], woken: true };
      }
    }
  };
  const disagree = (x) => out.checks.disagree.push(x);
  const unknown = () => out.unknownEpoch || out.unknownHold;
  const mayLose = (purged?.size ?? 0) > 0 || (!!from?.st && Object.values(from.st.entities).some((e) => Object.values(e.c).some((v) => v === REDACTED)));
  const engineView = (s) => { const v = engineViewM(s, models); for (const id of out.lifted) delete v.entities[id];
    if (mayLose && !out.unknownEpoch && Object.keys(s.entities).some((id) => !v.entities[id] && !out.lifted.has(id) && lostBody(s, id, models))) out.unknownEpoch = true;
    return v; }, boxesFor = (s) => boxesForM(s, models);
  const feed = (seq) => {
    const e = entries[seq];
    if (typeof e.ts === "number" && e.ts > clock) clock = e.ts;
    if (out.sim) advance(clock);
    if (e.kind === "physics" && e.verb === "digest" && out.sim) { const b = bodyIn(entries, purged, seq); if (!b || unknown()) return;
      const mine = digestOf(out.sim); if (mine !== b.digest) disagree({ seq, logged: b.digest, mine }); return; }
    if (e.kind === "change") {
      const ops = opsSafe(e);
      const causeE = entries[e.cause];
      const isRest = isEntry(causeE) && causeE.kind === "physics" && !!bodyIn(entries, purged, e.cause);
      const wasSpec = JSON.stringify(st.entities["@world"]?.c["physics-engine"] ?? null);
      if (out.sim && unknown()) { }
      else if (out.sim && isRest) {
        const ids = [...new Set(ops.map((o) => o.id))];
        const after = applyOps(st, ops, seq, purged, e.op === "batch"), B = boundsIn(st);
        if (causeE.verb !== "launch") disagree({ seq, why: `caused by a ${causeE.verb}, which starts no motion` });
        else for (const id of ids) {
          const b = out.sim.bodies[id], l = out.launched[id];
          if (id !== causeE.body.id && !l?.woken) disagree({ seq, id, why: "a rest may only move the bodies its launch set moving" });
          else if (!l || l.seq !== e.cause) disagree({ seq, id, why: "its launch is not this body's current flight (caught, re-thrown or moved since)" });
          else if (!b || (!b.resting && !(B && outside(B, b.p)))) disagree({ seq, id, why: "the engine still has it in flight" });
          else if (after.entities[id]?.c.transform === REDACTED) out.unknownEpoch = true;
          else { const wp = worldPose(after, id), mine = wp?.pos; if (JSON.stringify(mine) !== JSON.stringify(b.p) || (b.q && JSON.stringify(wp?.q) !== JSON.stringify(b.q))) disagree({ seq, id, logged: mine, engine: b.p, ...(b.q ? { loggedQ: wp?.q, engineQ: b.q } : {}) }); else { out.checks.agree++; out.restTicks[seq] = l.restTick ?? out.sim.tick; } }
        }
      } else if (out.sim) {
        const cut = ops.some((o) => o.id === "@world" && o.comp === "physics-engine");
        for (const o of ops) { const l = out.launched[o.id]; if (!l) continue; const b = out.sim.bodies[o.id];
          if (b && !b.resting && !cut) disagree({ seq, id: o.id, why: `touches a body in flight (launch ${l.seq}); only its rest may (L6, 33 F1)` });
          else if (PHYSICAL.has(o.comp) && !(e.cause > l.seq)) disagree({ seq, id: o.id, why: `changes a body in flight, but its cause (${e.cause}) is not after the launch (${l.seq})` }); }
      }
      applyInPlace(st, ops, seq, purged, e.op === "batch");
      for (const o of ops) if (o.id !== "@world") {
        if (out.lifted.has(o.id) && ends(o)) out.lifted.delete(o.id);
        if (endsUnder(o)) for (const k of [...out.lifted]) if (isUnder(st, k, o.id) || !st.entities[k]) out.lifted.delete(k);
      }
      const spec = st.entities["@world"]?.c["physics-engine"] ?? null;
      if (JSON.stringify(spec) !== wasSpec) {
        out.spec = spec; out.launched = {}; out.foreign = !!spec && !carried(spec); out.sim = null; out.rev++; out.unknownEpoch = false;
        if (spec && !out.foreign) {
          out.sim = eidosim.emptySim();
          SE(out.sim, { seq, ts: clock, actor: "system", verb: "epoch", args: { sim: spec.engine, tickMs: spec.tickMs, boxes: boxesFor(st) } }, engineView(st));
        }
        return;
      }
      if (!out.sim) return;
      let relock = false, reground = false;
      for (const o of ops) {
        if (o.id === "@world") {
          if (!reground && (o.comp === "terrain" || o.comp?.startsWith("terrain-feature:") || o.comp?.startsWith("terrain-tile:"))) { reground = true;
            SE(out.sim, { seq, ts: clock, actor: e.actor, verb: "terrain", args: groundArgs(st.entities["@world"].c) ?? { amplitude: 0 } }, engineView(st)); out.launched = {}; }
          continue; }
        const shape = engineBox(st.entities[o.id]?.c.physics), model = libOf(st.entities[o.id]);
        if (shape && out.sim.boxes && typeof model === "string") out.sim.boxes[model] ??= shape;
        const whole = o.op === "create" || (o.op === "delete" && o.comp === undefined);
        if (o.comp === "lock" || o.comp === "parent" || whole) relock = true;
        if (!whole && !PHYSICAL.has(o.comp)) continue;
        if (out.lifted.has(o.id)) continue;
        const ids = [o.id, ...Object.keys(st.entities).filter((k) => isUnder(st, k, o.id))];
        const view = engineView(st);
        for (const id of ids) {
          if (id !== o.id && out.lifted.has(id)) continue;
          if (id !== o.id && out.launched[id] && out.sim.bodies[id]) continue;
          const gone = !view.entities[id];
          SE(out.sim, { seq, ts: clock, actor: e.actor, verb: gone ? "remove" : "place", args: { id } }, view);
          if (out.launched[id]) delete out.launched[id];
        }
      }
      if (relock) { const view = engineView(st);
        for (const id of Object.keys(out.sim.statics ?? {})) if (!!out.sim.statics[id].dyn !== (view.entities[id]?.kind === "dynamic"))
          SE(out.sim, { seq, ts: clock, actor: e.actor, verb: view.entities[id] ? "place" : "remove", args: { id } }, view); }
    } else if (e.kind === "physics") {
      const a = bodyIn(entries, purged, seq); if (!a) { if (e.verb === "launch") { if (out.sim) out.unknownEpoch = true; } else if (e.verb === "lift" || e.verb === "catch") out.unknownHold = true; return; }
      if (e.verb === "launch" && st.entities[a.id] && Array.isArray(a.p) && Array.isArray(a.v)) {
        out.lifted.delete(a.id); if (!out.sim) return;
        const view = engineView(st); const base = view.entities[a.id]; if (!base) return;
        view.entities[a.id] = { ...base, pos: a.p, yaw: typeof a.yaw === "number" ? a.yaw : base.yaw };
        SE(out.sim, { seq, ts: clock, actor: e.actor, verb: "launch", args: { id: a.id, p: a.p, v: a.v, q: a.q, w: a.w } }, view);
        out.launched[a.id] = { seq, cause: e.cause, by: e.actor, handled: a.handled ?? [e.actor] };
      } else if ((e.verb === "lift" || e.verb === "catch") && st.entities[a.id]) {
        if (out.sim) SE(out.sim, { seq, ts: clock, actor: e.actor, verb: "remove", args: { id: a.id } }, { entities: {} });
        delete out.launched[a.id];
        out.lifted.add(a.id);
      }
    }
  };
  const view = (now) => {
    if (now !== undefined) { if (now > clock) clock = now; advance(clock); }
    out.clock = clock;
    out.rested = [];
    const B = boundsIn(st);
    if (out.sim) for (const [id, l] of Object.entries(out.launched)) {
      const b = out.sim.bodies[id]; if (!b) continue;
      if (b.resting) out.rested.push({ id, ...l, p: b.p, yaw: b.yaw, ...(b.q ? { q: b.q } : {}), tick: l.restTick ?? out.sim.tick });
      else if (B && outside(B, b.p)) out.rested.push({ id, ...l, p: b.p, yaw: b.yaw, ...(b.q ? { q: b.q } : {}), tick: out.sim.tick, lost: true });
    }
    out.rested.sort((x, y) => x.tick - y.tick);
    return out;
  };
  const capTs = (maxTicks) => { if (!out.sim) return null;
    if (!Object.values(out.sim.bodies).some((b) => !b.resting)) return null;
    return out.sim.epoch.ts + (out.sim.tick + maxTicks) * out.sim.epoch.tickMs; };
  return { feed, view, capTs };
}
function isUnder(st, k, id) { let p = st.entities[k]?.c.parent?.to, n = 0; while (p && n++ < 32) { if (p === id) return true; p = st.entities[p]?.c.parent?.to; } return false; }

const outside = (B, p) => p[0] < B.min[0] || p[0] > B.max[0] || p[2] < B.min[2] || p[2] > B.max[2] || p[1] > B.max[1];
const boundsIn = (st) => { const B = st.entities["@world"]?.c.bounds; const v3 = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
  return B && v3(B.min) && v3(B.max) ? B : null; };
export function restsOf(entries) {
  const out = []; const purged = redactionsIn(entries);
  entries.forEach((e, seq) => {
    if (!isEntry(e) || e.kind !== "change") return; const c = entries[e.cause];
    if (!isEntry(c) || c.kind !== "physics" || c.verb !== "launch") return; const cb = bodyIn(entries, purged, e.cause);
    // PHYSICS §1: a launch's rest covers every body its flight set moving: each transform is one
    const ops = opsSafe(e).filter((o) => o.comp === "transform" && typeof o.id === "string");
    for (const op of ops.length ? ops : cb ? [{ id: cb.id }] : []) {
      const after = entries.slice(seq + 1).find((x) => isEntry(x) && x.kind === "request" && x.actor === "system" && x.body?.rest === seq && (x.body?.id ?? cb?.id) === op.id);
      out.push({ seq, id: op.id, cause: e.cause, at: op.value?.pos, handled: cb?.handled ?? [c.actor],
        ...(after?.verb === "return-lost" ? { lost: true } : {}), ...(after?.verb === "settle" ? { onto: after.body.onto } : {}) });
    }
  });
  return out;
}

export function livePoses(sf) {
  const out = {};
  if (!sf.sim) return out;
  for (const [id, b] of Object.entries(sf.sim.bodies)) if (!b.resting && sf.launched[id]) out[id] = { pos: b.p.map(r3), v: b.v.map(r2) };
  return out;
}
/** Where the engine has each body it owns (launched, its rest not logged yet): {pos, v} while it flies, {pos, resting: true} once
 *  it has stopped but its rest isn't on the record yet (a launch's rests are logged together). livePoses stays the flying ones. */
export function enginePoses(sf) {
  const out = {};
  if (!sf.sim) return out;
  for (const [id, b] of Object.entries(sf.sim.bodies)) if (sf.launched[id]) out[id] = b.resting ? { pos: b.p.map(r3), resting: true } : { pos: b.p.map(r3), v: b.v.map(r2) };
  return out;
}
/** The sim's cut for a joiner (the authority's side of simFolder's opts.from), as plain JSON: where the engine stands at the
 *  view's clock, what is in flight, and the launch entries those flights came from (so a later rest's cause resolves). */
export function simSnapshotOf(sf, entries) {
  const launched = JSON.parse(JSON.stringify(sf.launched ?? {}));
  const launches = {}; for (const l of Object.values(launched)) if (entries[l.seq]) launches[l.seq] = entries[l.seq];
  return { clock: sf.clock ?? 0, spec: sf.spec ?? null, foreign: !!sf.foreign, sim: sf.sim ? JSON.parse(JSON.stringify(sf.sim)) : null, launched, launches, lifted: [...(sf.lifted ?? [])].sort(),
    ...(sf.unknownEpoch ? { unknownEpoch: true } : {}), ...(sf.unknownHold ? { unknownHold: true } : {}) };
}
export const digestOf = (sim) => sha256(JSON.stringify(eidosim.simSnapshot(sim))).slice(0, 16);
export const snapshotOf = (sim) => JSON.parse(JSON.stringify(eidosim.simSnapshot(sim)));
export function restEta(sf) {
  if (!sf.sim) return null;
  const s = eidosim.simCopy(sf.sim); const live = () => Object.values(s.bodies).filter((b) => !b.resting).length;
  if (!live()) return 0;
  const t0 = s.tick; let k = t0;
  while (live() && k < t0 + 20000) { k++; eidosim.advanceSim(s, k); }
  return (k - t0) * sf.spec.tickMs;
}

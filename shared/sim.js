import { createWorld, VERSION } from './eidosim.js';
import { terrainParams, makeHeightField } from './terrain-math.js';
import { sinT, cosT } from './sim-math.js';

export const SIM_ID = VERSION;
const MIN_TICK_MS = 16, MAX_TICK_MS = 1000;
export const TICK_MS = { min: MIN_TICK_MS, max: MAX_TICK_MS };
const MAX_FLIGHT_TICKS = 20000;
const SUBSTEPS = 4, DENSITY = 1000, FRICTION = 0.6, GRAVITY = [0, -9.81, 0];
const ROLLING = 0.05;
const MAX_SPEED = 20;
function spinCap(w, half) {
  const r = Math.sqrt(half[0] * half[0] + half[1] * half[1] + half[2] * half[2]), m = Math.sqrt(w[0] * w[0] + w[1] * w[1] + w[2] * w[2]);
  if (!(r > 0) || m * r <= MAX_SPEED) return w;
  const k = MAX_SPEED / (m * r); return [w[0] * k, w[1] * k, w[2] * k];
}

export const emptySim = () => ({ epoch: null, tick: 0, bodies: {}, terrain: null, boxes: {}, statics: {}, e2: null });

export function tickOf(sim, ts) {
  if (!sim.epoch) return 0;
  const t = Math.ceil((ts - sim.epoch.ts) / sim.epoch.tickMs);
  return t > 0 ? t : 0;
}

const vec3ok = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
const quatOk = (q) => Array.isArray(q) && q.length === 4 && q.every(Number.isFinite) && q.some((x) => x !== 0);
const boxOk = (b) => Array.isArray(b) && b.length === 2 && vec3ok(b[0]) && vec3ok(b[1]) && b[0].every((x, i) => x <= b[1][i]);
const scale3 = (s) => (vec3ok(s) ? s.map((x) => (Math.abs(x) > 0 ? Math.abs(x) : 1)) : Number.isFinite(s) && s !== 0 ? [Math.abs(s), Math.abs(s), Math.abs(s)] : [1, 1, 1]);
const qrot = (q, v) => {
  const tx = 2 * (q[1] * v[2] - q[2] * v[1]), ty = 2 * (q[2] * v[0] - q[0] * v[2]), tz = 2 * (q[0] * v[1] - q[1] * v[0]);
  return [v[0] + q[3] * tx + (q[1] * tz - q[2] * ty), v[1] + q[3] * ty + (q[2] * tx - q[0] * tz), v[2] + q[3] * tz + (q[0] * ty - q[1] * tx)];
};
function geometry(box, scale) {
  const half = [0, 1, 2].map((k) => (box[1][k] - box[0][k]) * 0.5 * scale[k]);
  const off = [0, 1, 2].map((k) => (box[0][k] + box[1][k]) * 0.5 * scale[k]);
  return { half: half.map((h) => (h > 0.005 ? h : 0.005)), off };
}
function collider(sim, ent) {
  const sc = scale3(ent.scale3 ?? ent.scale), sh = ent.shape;
  if (sh && sh.type === 'sphere' && Number.isFinite(sh.radius) && sh.radius > 0) {
    const k = Math.max(sc[0], sc[1], sc[2]), r = sh.radius * k, at = vec3ok(sh.pos) ? sh.pos : [0, 0, 0];
    return { shape: 'sphere', radius: r, half: [r, r, r], off: [at[0] * k, at[1] * k, at[2] * k] };
  }
  const box = typeof ent.model === 'string' ? sim.boxes[ent.model] : null; if (!box) return null;
  return { shape: 'box', ...geometry(box, sc) };
}
const centreOf = (pos, q, off) => { const r = qrot(q, off); return [pos[0] + r[0], pos[1] + r[1], pos[2] + r[2]]; };
const originOf = (c, q, off) => { const r = qrot(q, off); return [c[0] - r[0], c[1] - r[1], c[2] - r[2]]; };
const quatOf = (ent) => (quatOk(ent?.q) ? ent.q.slice() : [0, sinT((ent?.yaw ?? 0) / 2), 0, cosT((ent?.yaw ?? 0) / 2)]);

function nextUid(sim) { const u = sim.e2.nextUid; sim.e2.nextUid = u + 1; return u; }
function material(ent) {
  const m = ent?.material ?? {};
  return {
    friction: Number.isFinite(m.friction) ? m.friction : FRICTION,
    frictionCombine: typeof m.frictionCombine === 'string' ? m.frictionCombine : 'average',
    ...(Number.isFinite(m.restitution) && m.restitution > 0 ? { restitution: m.restitution, restitutionCombine: typeof m.restitutionCombine === 'string' ? m.restitutionCombine : 'max' } : {}),
  };
}

function setStatic(sim, id, ent) {
  const col = ent ? collider(sim, ent) : null;
  if (!col || !vec3ok(ent.pos)) { delete sim.statics[id]; return; }
  const q = quatOf(ent);
  sim.statics[id] = { uid: sim.statics[id]?.uid ?? nextUid(sim), c: centreOf(ent.pos, q, col.off), q, half: col.half, ...(col.shape === 'sphere' ? { shape: 'sphere', radius: col.radius } : {}),
    ...(ent.kind === 'dynamic' ? { dyn: true, off: col.off } : {}), ...material(ent) };
}

export function simEntry(sim, entry, st) {
  const a = entry.args ?? {};
  if (entry.verb === 'epoch') {
    if (a.sim === null) { Object.assign(sim, emptySim()); return; }
    if (typeof a.sim !== 'string' || !Number.isInteger(a.tickMs) || a.tickMs < MIN_TICK_MS || a.tickMs > MAX_TICK_MS) return;
    Object.assign(sim, emptySim());
    sim.epoch = { sim: a.sim, tickMs: a.tickMs, ts: entry.ts, seq: entry.seq, ...(a.sim === SIM_ID ? {} : { foreign: true }) };
    if (sim.epoch.foreign) return;
    sim.e2 = { nextUid: 0, stepNo: 0, impulses: [], manifolds: [], pairs: [] };
    sim.terrain = st?.terrain ? terrainParams(st.terrain) : null; groundOf(sim);
    if (a.boxes && typeof a.boxes === 'object') for (const lib of Object.keys(a.boxes)) if (boxOk(a.boxes[lib])) sim.boxes[lib] = a.boxes[lib];
    for (const id of Object.keys(st?.entities ?? {})) setStatic(sim, id, st.entities[id]);
    return;
  }
  if (!sim.epoch || sim.epoch.foreign) return;
  if (entry.verb === 'terrain') {
    advanceSim(sim, tickOf(sim, entry.ts));
    sim.terrain = terrainParams(a); groundOf(sim);
    sim.bodies = {}; sim.statics = {};
    for (const id of Object.keys(st?.entities ?? {})) setStatic(sim, id, st.entities[id]);
    return;
  }
  if (entry.verb === 'launch') {
    const ent = st?.entities?.[a.id]; if (!ent || !vec3ok(a.p) || !vec3ok(a.v)) return;
    const col = collider(sim, ent); if (!col) return;
    advanceSim(sim, tickOf(sim, entry.ts));
    const q = quatOk(a.q) ? a.q.slice() : quatOf(ent), { half, off } = col;
    const uid = sim.statics[a.id]?.uid ?? sim.bodies[a.id]?.uid ?? nextUid(sim);
    delete sim.statics[a.id]; delete sim.bodies[a.id];
    const c = centreOf(a.p, q, off);
    sim.bodies[a.id] = { uid, c, q, v: a.v.slice(), w: spinCap(vec3ok(a.w) ? a.w.slice() : [0, 0, 0], half), half, off, ...(col.shape === 'sphere' ? { shape: 'sphere', radius: col.radius } : {}), dyn: ent.kind === 'dynamic', ...material(ent),
      p: a.p.slice(), resting: false, seq: entry.seq, born: sim.tick, awake: true, sleepTime: 0, sleepTag: null };
    return;
  }
  if (entry.verb === 'spawn' && typeof a.lib === 'string' && boxOk(a.box)) sim.boxes[a.lib] = a.box;
  if (RELEASERS.has(entry.verb) && a.id != null) {
    advanceSim(sim, tickOf(sim, entry.ts));
    delete sim.bodies[a.id];
    if (RESEATERS.has(entry.verb)) setStatic(sim, a.id, st?.entities?.[a.id]); else delete sim.statics[a.id];
  }
}
const RELEASERS = new Set(['place', 'spawn', 'remove', 'mount', 'dismount', 'motion', 'light']);
const RESEATERS = new Set(['place', 'spawn', 'dismount', 'light']);

const fields = new WeakMap();
function groundOf(sim) {
  if (!sim.terrain) return { height: () => 0 };
  let f = fields.get(sim.terrain); if (!f) { f = makeHeightField(sim.terrain); fields.set(sim.terrain, f); }
  return { height: f };
}

function staticBox(s) {
  const [x, y, z, w] = s.q, h = s.half;
  const m = [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]];
  const e = [0, 1, 2].map((k) => Math.abs(m[k][0]) * h[0] + Math.abs(m[k][1]) * h[1] + Math.abs(m[k][2]) * h[2]);
  return [s.c[0] - e[0], s.c[1] - e[1], s.c[2] - e[2], s.c[0] + e[0], s.c[1] + e[1], s.c[2] + e[2]];
}
const SBOX = new WeakMap();
const hits = (a, b) => !(a[0] > b[3] || a[3] < b[0] || a[1] > b[4] || a[4] < b[1] || a[2] > b[5] || a[5] < b[2]);
const CULL_SLACK = 1;
function reachBox(b, dt, slack) {
  const r = Math.sqrt(b.half[0] * b.half[0] + b.half[1] * b.half[1] + b.half[2] * b.half[2]);
  const sp = Math.sqrt(b.v[0] * b.v[0] + b.v[1] * b.v[1] + b.v[2] * b.v[2]) + Math.sqrt(b.w[0] * b.w[0] + b.w[1] * b.w[1] + b.w[2] * b.w[2]) * r;
  const g = r + (2 * sp + 9.81 * dt) * dt + slack;
  return [b.c[0] - g, b.c[1] - g, b.c[2] - g, b.c[0] + g, b.c[1] + g, b.c[2] + g];
}
function hydrate(sim, keep = null) {
  const rows = [];
  for (const id of Object.keys(sim.statics)) { const s = sim.statics[id]; if (keep && !keep.has(id)) continue;
    rows.push({ spec: { uid: s.uid, shape: s.shape ?? 'box', half: s.half, radius: s.radius, ...(s.shape === 'sphere' ? { rollingResistance: ROLLING } : {}), pos: s.c, rot: s.q, ...(s.dyn ? { ccd: true } : { static: true }), friction: s.friction, frictionCombine: s.frictionCombine, ...(s.restitution > 0 ? { restitution: s.restitution, restitutionCombine: s.restitutionCombine } : {}) },
      p: s.c, q: s.q, v: [0, 0, 0], w: [0, 0, 0], awake: false, sleepTime: 0, sleepTag: s.dyn ? `s${s.uid}` : null }); }
  const ids = [];
  for (const id of Object.keys(sim.bodies)) { const b = sim.bodies[id]; if (b.resting) continue; ids.push(id);
    rows.push({ spec: { uid: b.uid, shape: b.shape ?? 'box', half: b.half, radius: b.radius, ...(b.shape === 'sphere' ? { rollingResistance: ROLLING } : {}), pos: b.c, rot: b.q, ccd: true, friction: b.friction, frictionCombine: b.frictionCombine, ...(b.restitution > 0 ? { restitution: b.restitution, restitutionCombine: b.restitutionCombine } : {}) },
      p: b.c, q: b.q, v: b.v, w: b.w, awake: b.awake, sleepTime: b.sleepTime, sleepTag: b.sleepTag }); }
  rows.sort((x, y) => x.spec.uid - y.spec.uid);
  const W = createWorld({ gravity: GRAVITY, substeps: SUBSTEPS, friction: FRICTION, density: DENSITY, ground: groundOf(sim) },
    { stepNo: sim.e2.stepNo, bodies: rows, joints: [], impulses: sim.e2.impulses, manifolds: sim.e2.manifolds, pairs: sim.e2.pairs });
  const index = new Map(W.bodies.map((b, i) => [b.uid, i]));
  return { W, ids, index };
}

export const cullStats = { redo: 0 };
export const _cull = { off: false, slack: null };
export function advanceSim(sim, toTick) {
  if (!sim.epoch || sim.epoch.foreign || !sim.e2) { if (toTick > sim.tick) sim.tick = toTick; return sim; }
  const live = () => Object.keys(sim.bodies).filter((id) => !sim.bodies[id].resting);
  if (!live().length) { if (toTick > sim.tick) sim.tick = toTick; return sim; }
  const dt = sim.epoch.tickMs / 1000; let W, ids, index;
  const save = () => { const ex = W.exportState(); sim.e2.stepNo = ex.stepNo; sim.e2.impulses = ex.impulses; sim.e2.manifolds = ex.manifolds; sim.e2.pairs = ex.pairs; };
  const sbox = (id) => { const row = sim.statics[id]; let b = SBOX.get(row); if (!b) SBOX.set(row, (b = staticBox(row))); return b; };
  while (sim.tick < toTick) {
    const flyers = Object.keys(sim.bodies).filter((id) => !sim.bodies[id].resting).map((id) => sim.bodies[id]);
    const reach = flyers.map((b) => reachBox(b, dt, _cull.slack ?? CULL_SLACK)), keep = new Set();
    const named = new Set();
    for (const M of [sim.e2.impulses, sim.e2.manifolds, sim.e2.pairs]) for (const [key] of M) { const [i, j] = key.split(":"); named.add(+i); named.add(+j); }
    for (const id of Object.keys(sim.statics)) if (_cull.off || named.has(sim.statics[id].uid) || reach.some((r) => hits(r, sbox(id)))) keep.add(id);
    const before = keep.size < Object.keys(sim.statics).length ? JSON.stringify(sim.e2) : null;
    ({ W, ids, index } = hydrate(sim, keep));
    W.step(dt);
    const woke = [...keep].filter((id) => sim.statics[id].dyn && W.bodies[index.get(sim.statics[id].uid)].awake);
    if (before !== null) {
      const movers = [...ids.map((id) => sim.bodies[id]), ...woke.map((id) => sim.statics[id])];
      const swept = movers.map((b) => { const e = W.bodies[index.get(b.uid)], r = Math.sqrt(b.half[0] ** 2 + b.half[1] ** 2 + b.half[2] ** 2) + 0.05;
        return [Math.min(b.c[0], e.p[0]) - r, Math.min(b.c[1], e.p[1]) - r, Math.min(b.c[2], e.p[2]) - r, Math.max(b.c[0], e.p[0]) + r, Math.max(b.c[1], e.p[1]) + r, Math.max(b.c[2], e.p[2]) + r]; });
      const missed = Object.keys(sim.statics).some((id) => !keep.has(id) && swept.some((s) => hits(s, sbox(id))));
      if (missed) { cullStats.redo++; sim.e2 = JSON.parse(before); ({ W, ids, index } = hydrate(sim)); W.step(dt);
        woke.length = 0; for (const id of Object.keys(sim.statics)) if (sim.statics[id].dyn && W.bodies[index.get(sim.statics[id].uid)].awake) woke.push(id); }
    }
    const seqOfUid = new Map(Object.values(sim.bodies).filter((b) => !b.resting).map((b) => [b.uid, b.seq]));
    const latest = Math.max(...flyers.map((b) => b.seq));
    sim.tick++;
    let flying = 0, rested = 0;
    for (const id of ids) {
      const b = sim.bodies[id]; if (b.resting) continue;
      const e = W.bodies[index.get(b.uid)];
      b.c = e.p.slice(); b.q = e.q.slice(); b.v = e.v.slice(); b.w = e.w.slice(); b.awake = e.awake; b.sleepTime = e.sleepTime; b.sleepTag = e.sleepTag ?? null;
      b.p = originOf(b.c, b.q, b.off);
      if (!e.awake || sim.tick - b.born > MAX_FLIGHT_TICKS) { restBody(sim, id, b); rested++; }
      else flying++;
    }
    for (const id of woke) { const s = sim.statics[id], e = W.bodies[index.get(s.uid)];
      delete sim.statics[id];
      sim.bodies[id] = { uid: s.uid, c: e.p.slice(), q: e.q.slice(), v: e.v.slice(), w: e.w.slice(), half: s.half, off: s.off, ...(s.shape === 'sphere' ? { shape: 'sphere', radius: s.radius } : {}),
        friction: s.friction, frictionCombine: s.frictionCombine, p: originOf(e.p, e.q, s.off), resting: false, seq: seqOfUid.get(e.wokeBy) ?? latest, born: sim.tick, dyn: true, awake: true, sleepTime: e.sleepTime, sleepTag: null, woken: true };
      flying++; }
    save();
    if (!flying) break;
  }
  if (toTick > sim.tick) sim.tick = toTick;
  return sim;
}
function restBody(sim, id, b) {
  b.resting = true; b.v = [0, 0, 0]; b.w = [0, 0, 0]; b.awake = false; b.sleepTag = null;
  sim.statics[id] = { uid: b.uid, c: b.c.slice(), q: b.q.slice(), half: b.half, ...(b.shape === 'sphere' ? { shape: 'sphere', radius: b.radius } : {}), ...(b.dyn ? { dyn: true, off: b.off } : {}), friction: b.friction, frictionCombine: b.frictionCombine };
}

export function simPose(sim, id) { const b = sim.bodies[id]; return b ? { p: b.p, q: b.q, resting: b.resting } : null; }
export const simSnapshot = (sim) => JSON.parse(JSON.stringify(sim));
/** A copy of a sim to step on its own (a prediction, a rest's forecast): its state, with the ground its source stands on. */
export function simCopy(sim) { const s = JSON.parse(JSON.stringify(sim)); const f = sim?.terrain && fields.get(sim.terrain); if (f && s.terrain) fields.set(s.terrain, f); return s; }

import { offChain, solidOff } from "../sim-layer.js";
import { CTX, clockMs } from "./ctx.js";
import { refuse } from "./refuse.js";
import { NO_CATALOGUE, boxOfM, geomE } from "./catalogue.js";
import { boxToObb, inRect, overlap, ownAabb, ownObbs, ownSurfaces, qinv, qrot, rectMeets, satCost, satDepth, worldT } from "./math.js";
import { objectIn, partsOf } from "../objects.js";
import { ROOTS, VOLATILE, isRoot } from "./storage.js";
import { perceivedAround } from "../perceive.js";
import { effectiveEntity } from "../play.js";
import { terrainParams, makeHeightField } from "../../terrain-math.js";
import { groundArgs, shapeParams, shapeReady, waterParams, worldWater } from "../../terrain-shape.js";
export const WORK_BUDGET = { units: 350000, ms: 150 };
export const WORK_METER = { units: 0 };
// units judge the work (too-costly); the clock only shares the host's thread and says busy, never "too big" (ruling 1, 12-16: refusal-codes.js)
const trip = (code, what, fix) => { const W = CTX.work; W.spent ??= code; W.left = -1; W.until = -Infinity;
  if (W.spent === "busy") refuse("busy", `the authority's thread was too busy to finish ${what} in the time one request may have (it's shared by every world on this server); this is the host's clock, not the work budget`, "ask again in a moment");
  refuse("too-costly", `${what} would take more of the authority's time than one request may have (it's shared by every world on this server)`, fix); };
const spend = (n, what = CTX.work.what ?? "this", fix = "ask about less at once: lint {id} checks one thing; place onto a smaller surface, or at a spot (at: [x, z])") => {
  if (Number.isFinite(n)) WORK_METER.units += n;
  if ((CTX.work.left -= n) < 0) trip("too-costly", what, fix);
  if ((CTX.work.k += n) >= 64 && ((CTX.work.k = 0), clockMs() > CTX.work.until)) trip("busy", what, fix); };
/** The request's clock, read between steps (a batch's requests): past it, busy. */
const clockCheck = (what) => { if (clockMs() > CTX.work.until) trip("busy", what); };
const GEO = new WeakMap(); const SPATIAL = new WeakMap(); const CELL = 4, BIG = 64;
function geoOf(st, id) {
  const e = st.entities[id]; if (!e) return null;
  const m = geomE(e); const chain = [e.c.transform, e.c.parent]; let p = e.c.parent?.to, n = 0;
  while (p && n++ <= 33 && st.entities[p]) { const x = st.entities[p]; chain.push(x, x.c.transform, x.c.parent); p = x.c.parent?.to; }
  const g = GEO.get(e);
  if (g && g.id === id && g.m === m && g.chain.length === chain.length && g.chain.every((x, i) => x === chain[i])) return g;
  const box = m ? ownAabb(st, id) : null; const ob = box ? ownObbs(st, id) : []; const surfs = box ? ownSurfaces(st, id) : [];   // the index files each entity, a part under its own id
  const ext = ob.map((o) => { const h = [0, 1, 2].map((i) => o.ax.reduce((a, axv, j) => a + Math.abs(axv[i]) * o.h[j], 0)); return { h, min: o.c.map((v, i) => v - h[i]), max: o.c.map((v, i) => v + h[i]) }; });
  let q = null;
  if (box) { q = { min: box.min.slice(), max: box.max.slice() };
    for (const x of ext) for (let i = 0; i < 3; i++) { q.min[i] = Math.min(q.min[i], x.min[i]); q.max[i] = Math.max(q.max[i], x.max[i]); }
    for (const s of surfs) { q.min[0] = Math.min(q.min[0], s.min[0]); q.max[0] = Math.max(q.max[0], s.max[0]); q.min[2] = Math.min(q.min[2], s.min[1]); q.max[2] = Math.max(q.max[2], s.max[1]); q.max[1] = Math.max(q.max[1], s.y); } }
  const rec = { id, m, chain, box, obbs: ob, ext, surfs, q };
  GEO.set(e, rec); return rec;
}
const cellOf = (v) => Math.floor(v / CELL);
const cellKey = (i, k) => (i + 1e6) * 2e6 + (k + 1e6);
// a cell cellKey can name: within ±1e6, so keys don't collide and x++ advances (past 2^53 it doesn't). A thing with a cell
// outside goes on the big list, and a query that reaches outside reads every filed thing
const inGrid = (c) => Number.isInteger(c) && Math.abs(c) < 1e6;
const cellsOf = (g) => { if (g.cells !== undefined) return g.cells;
  const x0 = cellOf(g.q.min[0]), x1 = cellOf(g.q.max[0]), z0 = cellOf(g.q.min[2]), z1 = cellOf(g.q.max[2]);
  if (![x0, x1, z0, z1].every(inGrid) || (x1 - x0 + 1) * (z1 - z0 + 1) > BIG) return (g.cells = null);
  const out = []; for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) out.push(cellKey(x, z)); return (g.cells = out); };
const LASTIX = new WeakMap();
const LASTIX_PLAY = new WeakMap();
export const playIndexStats = { rebuilds: 0, incrementalUpdates: 0, lastDirtyCount: 0 };

function removeFromIx(ix, id, cloned) {
  const old = ix.rec.get(id);
  if (!old) return;
  ix.rec.delete(id);
  const cs = cellsOf(old);
  if (cs) {
    for (const k of cs) {
      const a = ix.grid.get(k);
      if (!a) continue;
      const b = a.filter((x) => x !== id);
      if (b.length) ix.grid.set(k, b);
      else ix.grid.delete(k);
      cloned?.add(k);
    }
  } else {
    const idx = ix.big.indexOf(id);
    if (idx >= 0) ix.big.splice(idx, 1);
  }
}

function unindexedEff(st, play, id) {
  const e = effectiveEntity(st, play, id);
  if (!e) return true;
  if (e.c.disabled === true) return true;
  for (let p = e.c.parent?.to, n = 0; p && n < 33; p = st.entities[p]?.c.parent?.to, n++) {
    const pe = effectiveEntity(st, play, p);
    if (pe?.c.disabled === true) return true;
  }
  return solidOff(e.c, "bodies");
}

/** Incremental play spatial index (`LASTIX_PLAY`): updates only `play.dirtySolidIds` in O(|dirty|)
 *  rather than rebuilding the authored spatial index. */
export function spatialPlay(st, play) {
  if (!play || play.sharedCount === 0 && play.dirtySolidIds.size === 0) return spatial(st);
  const base = spatial(st);
  const prev = LASTIX_PLAY.get(play);
  if (prev && prev.base === base && prev.solidRev === play.solidRev) return prev.ix;

  if (prev && prev.base === base) {
    const dirty = play.drainDirtySolidIds();
    const ix = prev.ix;
    const kids = kidsOfIx(base, st.entities);
    const touched = new Set();
    const todo = [...dirty];
    while (todo.length) {
      const t = todo.pop();
      if (touched.has(t)) continue;
      touched.add(t);
      for (const k of kids.get(t) ?? []) if (!touched.has(k)) todo.push(k);
    }
    for (const id of touched) {
      removeFromIx(ix, id, null);
      if (st.entities[id] === undefined || unindexedEff(st, play, id)) continue;
      const g = geoOf(st, id);
      if (!g?.q) continue;
      ix.rec.set(id, g);
      fileIx(ix, id, g, null);
    }
    prev.solidRev = play.solidRev;
    playIndexStats.incrementalUpdates++;
    playIndexStats.lastDirtyCount = touched.size;
    return ix;
  }

  // First build on this base: shallow-clone base index and apply only active spatial overrides
  play.drainDirtySolidIds();
  const ix = {
    cat: base.cat,
    ver: base.ver,
    ents: base.ents,
    order: base.order,
    next: base.next,
    rec: new Map(base.rec),
    grid: new Map(base.grid),
    big: base.big.slice(),
    kids: base.kids,
    memo: new Map(),
    roots: base.roots,
  };
  const cloned = new Set();
  const activeIds = new Set();
  for (const entry of play.entriesWorld()) {
    if (st.entities[entry.id]) activeIds.add(entry.id);
  }
  const kids = kidsOfIx(base, st.entities);
  const touched = new Set();
  const todo = [...activeIds];
  while (todo.length) {
    const t = todo.pop();
    if (touched.has(t)) continue;
    touched.add(t);
    for (const k of kids.get(t) ?? []) if (!touched.has(k)) todo.push(k);
  }
  for (const id of touched) {
    removeFromIx(ix, id, cloned);
    if (unindexedEff(st, play, id)) continue;
    const g = geoOf(st, id);
    if (!g?.q) continue;
    ix.rec.set(id, g);
    fileIx(ix, id, g, cloned);
  }
  LASTIX_PLAY.set(play, { base, solidRev: play.solidRev, ix });
  playIndexStats.rebuilds++;
  playIndexStats.lastDirtyCount = touched.size;
  return ix;
}
function spatial(st) { const ix = spatialIx(st); ROOTS.set(st.entities, ix.roots); return ix; }
function spatialIx(st) {
  const ver = CTX.cat.version ?? 0; let ix = SPATIAL.get(st);
  if (ix && ix.cat === CTX.cat && ix.ver === ver) return ix;
  if (VOLATILE.has(st.entities)) { ix = buildIx(st, ver); SPATIAL.set(st, ix); return ix; }
  const prev = LASTIX.get(CTX.cat);
  ix = (prev && prev.ver === ver && deriveIx(prev, st)) || buildIx(st, ver);
  SPATIAL.set(st, ix); LASTIX.set(CTX.cat, ix); return ix;
}
function fileIx(ix, id, g, cloned) {
  const cs = cellsOf(g); if (!cs) { ix.big.push(id); return; }
  for (const k of cs) { let a = ix.grid.get(k); if (!a) ix.grid.set(k, (a = [])); else if (cloned && !cloned.has(k)) { ix.grid.set(k, (a = a.slice())); } cloned?.add(k); a.push(id); }
}
const unindexed = (st, id) => !!offChain(st, id) || solidOff(st.entities[id]?.c, "bodies");
const HULLONLY = new WeakMap();
/** The things a hull may meet that bodies don't (by collider.blocks or layer), in key order: outside the index, so the hull sweep asks here too (each hull's mask decides). */
function hullOnly(st) { let a = HULLONLY.get(st.entities); if (a) return a;
  a = Object.keys(st.entities).filter((id) => !offChain(st, id) && !solidOff(st.entities[id].c, "hulls", null) && solidOff(st.entities[id].c, "bodies"));
  if (!VOLATILE.has(st.entities)) HULLONLY.set(st.entities, a); return a; }
function buildIx(st, ver) {
  const ix = { cat: CTX.cat, ver, ents: st.entities, order: new Map(), next: 0, rec: new Map(), grid: new Map(), big: [], kids: null, memo: new Map(), roots: 0 };
  for (const id of Object.keys(st.entities)) { ix.order.set(id, ix.next++); if (isRoot(st.entities[id])) ix.roots++;   // counted: a world with none never walks for parts
    if (unindexed(st, id)) continue;
    const g = geoOf(st, id); if (!g?.q) continue; ix.rec.set(id, g); fileIx(ix, id, g, null); }
  return ix;
}
function deriveIx(prev, st) {
  const E = st.entities, P = prev.ents; if (E === P) return null;
  const keys = Object.keys(E); const changed = [];
  for (const id of keys) if (E[id] !== P[id]) { changed.push(id); if (changed.length > 256) return null; }
  const added = changed.filter((id) => !prev.order.has(id));
  if (added.some((id) => /^(0|[1-9]\d*)$/.test(id))) return null;   // an integer-like key sorts first, not last: build whole
  const removed = prev.order.size + added.length > keys.length ? [...prev.order.keys()].filter((id) => E[id] === undefined) : [];
  const pk = kidsOfIx(prev, P); const touched = new Set([...changed, ...removed]); const todo = [...touched];
  if (added.length) { const nu = new Set(added); for (const id of keys) if (nu.has(E[id].c.parent?.to)) todo.push(id); }
  while (todo.length) { const t = todo.pop(); touched.add(t); for (const k of pk.get(t) ?? []) if (!touched.has(k)) todo.push(k); if (touched.size > 2048) return null; }
  const ix = { cat: CTX.cat, ver: prev.ver, ents: E, order: prev.order, next: prev.next, rec: new Map(prev.rec), grid: new Map(prev.grid), big: prev.big, kids: prev.kids, memo: new Map(),
    roots: prev.roots + changed.reduce((n, id) => n + isRoot(E[id]) - isRoot(P[id]), 0) - removed.reduce((n, id) => n + isRoot(P[id]), 0) };
  if (added.length || removed.length) { ix.order = new Map(prev.order); for (const id of removed) ix.order.delete(id); for (const id of added) ix.order.set(id, ix.next++);
    let last = -1; for (const id of keys) { const o = ix.order.get(id); if (!(o > last)) return null; last = o; } }
  const cloned = new Set();
  for (const id of touched) { const old = prev.rec.get(id);
    if (old) { ix.rec.delete(id); const cs = cellsOf(old);
      if (cs) for (const k of cs) { const a = ix.grid.get(k); if (!a) continue; const b = a.filter((x) => x !== id); if (b.length) ix.grid.set(k, b); else ix.grid.delete(k); cloned.add(k); } } }
  ix.big = prev.big.filter((x) => !touched.has(x));
  for (const id of touched) { if (E[id] === undefined || unindexed(st, id)) continue; const g = geoOf(st, id); if (!g?.q) continue; ix.rec.set(id, g); fileIx(ix, id, g, cloned); }
  if (added.length || removed.length || changed.some((id) => P[id]?.c.parent?.to !== E[id]?.c.parent?.to)) ix.kids = null;
  return ix;
}
function kidsOfIx(ix, ents) {
  if (ix.kids) return ix.kids; const kids = new Map();
  for (const id of Object.keys(ents)) { const p = ents[id].c.parent?.to; if (p) { let a = kids.get(p); if (!a) kids.set(p, (a = [])); a.push(id); } }
  return (ix.kids = kids);
}
const kidsMap = (st) => kidsOfIx(spatial(st), st.entities);
// R2: an object's shape is its own and its parts' (objects.js). Every reader of a named object's box, boxes, surfaces or
// size goes through these; math.js's own* read one entity, for the index and what walks it (object-root-check SH1).
const partsIn = (st, id) => (!(ROOTS.get(st.entities) ?? spatial(st).roots) ? [] : partsOf((k) => st.entities[k]?.c, (k) => kidsMap(st).get(k), id));
const withParts = (st, id) => [id, ...partsIn(st, id)];
function unionBox(bs) {
  if (!bs.length) return null;
  return { min: [0, 1, 2].map((i) => Math.min(...bs.map((b) => b.min[i]))), max: [0, 1, 2].map((i) => Math.max(...bs.map((b) => b.max[i]))) };
}
const objectAabb = (st, id) => unionBox(withParts(st, id).map((k) => ownAabb(st, k)).filter(Boolean));
/** An object as place reads a model: {box, size} in its own frame before scale (its own model's, or its parts' together). */
function objectGeom(st, id) {
  const ps = partsIn(st, id); const own = geomE(st.entities[id]); if (!ps.length) return own;
  const rt = worldT(st, id), cs = [];
  for (const k of [id, ...ps]) { const m = geomE(st.entities[k]); if (!m) continue; const [lo, hi] = boxOfM(m); const t = worldT(st, k);
    for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) {
      const w = qrot(t.q, [x * t.scale[0], y * t.scale[1], z * t.scale[2]]).map((v, i) => v + t.pos[i] - rt.pos[i]);
      cs.push(qrot(qinv(rt.q), w).map((v, i) => v / (rt.scale[i] || 1))); } }
  if (!cs.length) return null;
  const lo = [0, 1, 2].map((i) => Math.min(...cs.map((c) => c[i]))), hi = [0, 1, 2].map((i) => Math.max(...cs.map((c) => c[i])));
  return { box: [lo, hi], size: hi.map((v, i) => v - lo[i]) };
}
const objectObbs = (st, id) => withParts(st, id).flatMap((k) => ownObbs(st, k));
function objectSurfaces(st, id) {
  const ps = partsIn(st, id); if (!ps.length) return ownSurfaces(st, id);
  return [id, ...ps].flatMap((k) => ownSurfaces(st, k)).sort((p, q) => p.y - q.y).map((x, i) => ({ ...x, id, level: i }));
}
const objectHits = (box, st, id, eps) => { const B = boxToObb(box); return objectObbs(st, id).some((o) => satDepth(B, o) > eps); };
/** The surfaces the index filed for an object and its parts (what rests on it rests on one of these). */
const objectSurfsIx = (st, id) => withParts(st, id).flatMap((k) => spatial(st).rec.get(k)?.surfs ?? []);

/** For tests: does the index this state's queries use (built or derived) file exactly what a fresh build files? A list
 *  of differences, empty when it does. */
export function indexAudit(w) {
  const prevCat = CTX.cat; CTX.cat = w.catalogue ?? NO_CATALOGUE;
  try { const st = w.state(); const ix = spatial(st); const fresh = buildIx(st, ix.ver); const out = [];
    const norm = (x) => ({ ids: [...x.rec.keys()].sort().join(), grid: [...x.grid.entries()].map(([k, a]) => `${k}:${[...a].sort().join()}`).sort().join(";"), big: [...x.big].sort().join(),
      order: Object.keys(st.entities).filter((id) => x.order.has(id)).sort((a, b) => x.order.get(a) - x.order.get(b)).join(), boxes: [...x.rec.entries()].map(([id, g]) => `${id}:${JSON.stringify(g.q)}`).sort().join(), roots: String(x.roots) });
    const a = norm(ix), b = norm(fresh); for (const k of Object.keys(a)) if (a[k] !== b[k]) out.push(k);
    if (JSON.stringify([...kidsMap(st).entries()]) !== JSON.stringify([...kidsOfIx({ kids: null }, st.entities).entries()])) out.push("kids");
    for (const id of Object.keys(st.entities)) { const box = unindexed(st, id) ? null : ownAabb(st, id);
      if (JSON.stringify(ix.rec.get(id)?.box ?? null) !== JSON.stringify(box) || JSON.stringify(ix.rec.get(id)?.surfs ?? []) !== JSON.stringify(box ? ownSurfaces(st, id) : [])) { out.push(`geometry of ${id}`); break; } }
    return out; } finally { CTX.cat = prevCat; }
}
function near(st, min, max) {
  const ix = spatial(st);
  const x0 = cellOf(min[0]), x1 = cellOf(max[0]), z0 = cellOf(min[2]), z1 = cellOf(max[2]);
  const wide = ![x0, x1, z0, z1].every(inGrid) || !((x1 - x0 + 1) * (z1 - z0 + 1) <= ix.grid.size); const k0 = wide ? 0 : cellKey(x0, z0), k1 = wide ? -1 : cellKey(x1, z1);
  let m1 = ix.memo.get(k0); if (!m1) { if (ix.memo.size > 4096) ix.memo.clear(); ix.memo.set(k0, (m1 = new Map())); }
  let cand = m1.get(k1);
  if (!cand) { const seen = new Set(); cand = [];
    const take = (id) => { if (!seen.has(id)) { seen.add(id); cand.push(id); } };
    if (wide) { for (const a of ix.grid.values()) a.forEach(take); }
    else for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) ix.grid.get(cellKey(x, z))?.forEach(take);
    ix.big.forEach(take);
    if (cand.length > 1) cand.sort((a, b) => ix.order.get(a) - ix.order.get(b));
    m1.set(k1, cand); }
  const out = [];
  for (const id of cand) { const q = ix.rec.get(id).q;
    if (q.min[0] <= max[0] && q.max[0] >= min[0] && q.min[1] <= max[1] && q.max[1] >= min[1] && q.min[2] <= max[2] && q.max[2] >= min[2]) out.push(id); }
  spend(10 + cand.length + (cand.length >> 2));
  return out;
}
function hitsIx(st, box, id, eps, B = boxToObb(box)) {
  const g = spatial(st).rec.get(id); if (!g) return false;
  for (let k = 0; k < g.obbs.length; k++) { const x = g.ext[k], o = g.obbs[k]; spend(1);
    if (B.h[0] + x.h[0] - Math.abs(o.c[0] - B.c[0]) <= eps || B.h[1] + x.h[1] - Math.abs(o.c[1] - B.c[1]) <= eps || B.h[2] + x.h[2] - Math.abs(o.c[2] - B.c[2]) <= eps) continue;
    spend(satCost(B, o)); if (satDepth(B, o) > eps) return true; }
  return false;
}
function familyOf(st, id, depth = Infinity) { const kids = kidsMap(st); const out = new Set([id]); let level = [id];
  for (let d = 0; level.length && d < depth; d++) { const next = []; for (const p of level) for (const k of kids.get(p) ?? []) if (!out.has(k)) { out.add(k); next.push(k); } level = next; } return out; }

const GROUND = new WeakMap();
const GROUND_AT = new WeakMap();
const FLAT = Object.freeze({ terrain: false, ready: true, height: () => 0, level: null });
const loading = () => refuse("ground-loading", "this world's ground is still loading: its heightmap's grid isn't on this server yet, and the authority won't stand anything (or judge a step) on a guessed height",
  "try again in a moment; if it stays missing, an owner can upload the heightmap image again");
function groundOf(st) {
  const vol = VOLATILE.has(st.entities);
  if (!vol) { const g = GROUND_AT.get(st); if (g) return g; }
  const g = groundNow(st);
  if (!vol && g.ready) GROUND_AT.set(st, g);
  return g;
}
function groundNow(st) {
  const worldComp = st.entities["@world"]?.c; const t = groundArgs(worldComp); const w = worldWater(worldComp);
  const level = waterParams({ water: w })?.level ?? null;
  if (!t || typeof t !== "object") return level === null ? FLAT : { ...FLAT, level };
  let g = GROUND.get(t);
  if (!g || g.water !== w) {
    if (!shapeReady(shapeParams(t))) return { terrain: true, ready: false, height: loading, level };
    g = Object.freeze({ terrain: true, ready: true, height: g?.height ?? makeHeightField(terrainParams(t)), level, water: w }); GROUND.set(t, g);
  }
  return g;
}
const groundReady = (st) => groundOf(st).ready;
const terrainAt = (st, x, z) => { const y = groundOf(st).height(x, z); return Number.isFinite(y) ? y : 0; };

// what holds something up is an object: a part's surface is reported as its object's (id), and `part` names the very
// thing whose surface it is (the part, or the object itself), for a reader that asks whether that one is going
function supportBelow(st, x, z, y, ignore = new Set()) {
  let best = { y: terrainAt(st, x, z), id: "ground" };
  const ix = spatial(st);
  for (const id of near(st, [x, -Infinity, z], [x, Infinity, z])) {
    if (ignore.has(id)) continue;
    for (const s of ix.rec.get(id).surfs)
      if (inRect(s, x, z) && s.y <= y + 0.02 && s.y > best.y) best = { y: s.y, id };
  }
  return best.id === "ground" ? best : { ...best, id: objectIn(st, best.id), part: best.id };
}

function supportUnder(st, b, ignore) {
  const G = groundOf(st); let gy = 0;
  if (G.terrain) { gy = -Infinity; for (const fx of [0, 0.5, 1]) for (const fz of [0, 0.5, 1]) { const y = G.height(b.min[0] + (b.max[0] - b.min[0]) * fx, b.min[2] + (b.max[2] - b.min[2]) * fz); if (Number.isFinite(y) && y > gy) gy = y; }
    if (!Number.isFinite(gy)) gy = 0; }
  let best = { y: gy, id: "ground" };
  const ix = spatial(st);
  for (const id of near(st, [b.min[0], -Infinity, b.min[2]], [b.max[0], Infinity, b.max[2]])) { if (ignore.has(id)) continue;
    for (const s of ix.rec.get(id).surfs) if (rectMeets(s, [b.min[0], b.min[2]], [b.max[0], b.max[2]]) && s.y <= b.min[1] + 0.02 && s.y > best.y) best = { y: s.y, id }; }
  return best.id === "ground" ? best : { ...best, id: objectIn(st, best.id) };
}

/** These things as the request's asker may know them (authority.js askerSees; perceive.js perceivedAround), or the fold
 *  itself for one who inspects. A small fold of its own: its index is built apart, never in the shared one's place. */
function seenAround(st, ids) {
  if (!CTX.seen) return st;
  const s = perceivedAround(st, ids, (k) => kidsMap(st).get(k)); VOLATILE.add(s.entities); return s;
}
export { seenAround, GEO, LASTIX, LASTIX_PLAY, SPATIAL, buildIx, groundOf, groundReady, terrainAt, cellKey, cellOf, cellsOf, clockCheck, clockMs, deriveIx, familyOf, fileIx, geoOf, hitsIx, hullOnly, kidsMap, kidsOfIx, near, partsIn, spatial, spend, supportBelow, supportUnder, objectAabb, objectGeom, objectHits, objectObbs, objectSurfaces, objectSurfsIx };

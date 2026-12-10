import { COMPONENTS } from "../componentspec.js";
import { r3 } from "../round.js";
import { boxOfM, geomE } from "./catalogue.js";
import { qr3 } from "./storage.js";
const yawQ = (y) => [0, Math.sin(y / 2), 0, Math.cos(y / 2)];
const qYaw = (q) => 2 * Math.atan2(q[1], q[3]);
function qmul(a, b) {
  return [a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1], a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],
          a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3], a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]];
}
function qrot(q, v) {
  const [x, y, z, w] = q; const [vx, vy, vz] = v;
  const tx = 2*(y*vz - z*vy), ty = 2*(z*vx - x*vz), tz = 2*(x*vy - y*vx);
  return [vx + w*tx + (y*tz - z*ty), vy + w*ty + (z*tx - x*tz), vz + w*tz + (x*ty - y*tx)];
}
const qinv = (q) => [-q[0], -q[1], -q[2], q[3]];

function worldT(st, id, depth = 0) {
  const e = st.entities[id]; if (!e) return null;
  const t = { ...COMPONENTS.transform.defaults, ...(e.c.transform ?? {}) };
  const p = e.c.parent?.to;
  if (!p || depth > 32 || !st.entities[p]) return t;
  const pt = worldT(st, p, depth + 1);
  const off = qrot(pt.q, t.pos.map((v, i) => v * pt.scale[i]));
  return { pos: pt.pos.map((v, i) => v + off[i]), q: qmul(pt.q, t.q), scale: t.scale.map((v, i) => v * pt.scale[i]) };
}
function localFrom(st, parentId, wt) {
  const pt = worldT(st, parentId);
  const d = qrot(qinv(pt.q), wt.pos.map((v, i) => v - pt.pos[i]));
  return { pos: d.map((v, i) => r3(v / pt.scale[i])), q: qr3(qmul(qinv(pt.q), wt.q)), scale: wt.scale.map((v, i) => r3(v / pt.scale[i])) };
}
function aabb(st, id) {
  const e = st.entities[id]; const m = geomE(e); if (!m) return null;
  const t = worldT(st, id); const [lo0, hi0] = boxOfM(m);
  const corners = [];
  for (const x of [lo0[0], hi0[0]]) for (const y of [lo0[1], hi0[1]]) for (const z of [lo0[2], hi0[2]]) {
    const p = qrot(t.q, [x * t.scale[0], y * t.scale[1], z * t.scale[2]]);
    corners.push(p.map((v, i) => v + t.pos[i]));
  }
  const min = [0, 1, 2].map((i) => Math.min(...corners.map((c) => c[i])));
  const max = [0, 1, 2].map((i) => Math.max(...corners.map((c) => c[i])));
  return { min, max };
}
function solids(st, id) {
  const e = st.entities[id]; const m = geomE(e); if (!m) return [];
  if (!m.solids) { const b = aabb(st, id); return b ? [b] : []; }
  const t = worldT(st, id);
  return m.solids.map(([lo, hi]) => { const cs = [];
    for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) { const p = qrot(t.q, [x * t.scale[0], y * t.scale[1], z * t.scale[2]]); cs.push(p.map((v, i) => v + t.pos[i])); }
    return { min: [0, 1, 2].map((i) => Math.min(...cs.map((c) => c[i]))), max: [0, 1, 2].map((i) => Math.max(...cs.map((c) => c[i]))) }; });
}
function obbs(st, id) {
  const e = st.entities[id]; const m = geomE(e); if (!m) return [];
  const t = worldT(st, id); const boxes = m.solids ?? [boxOfM(m)];
  const ax = [qrot(t.q, [1, 0, 0]), qrot(t.q, [0, 1, 0]), qrot(t.q, [0, 0, 1])];
  return boxes.map(([lo, hi]) => { const lc = [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2 * t.scale[i]);
    const off = qrot(t.q, lc); return { c: t.pos.map((v, i) => v + off[i]), ax, h: [0, 1, 2].map((i) => Math.abs(hi[i] - lo[i]) / 2 * Math.abs(t.scale[i])) }; });
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const satCost = (A, B) => (isI(A.ax) && isI(B.ax) ? 1 : 10);
const NONE = new Set();
const isI = (ax) => ax[0][0] === 1 && ax[0][1] === 0 && ax[0][2] === 0 && ax[1][0] === 0 && ax[1][1] === 1 && ax[1][2] === 0 && ax[2][0] === 0 && ax[2][1] === 0 && ax[2][2] === 1;
function satDepth(A, B) {
  if (isI(A.ax) && isI(B.ax)) { let b = Infinity; for (let i = 0; i < 3; i++) { const p = A.h[i] + B.h[i] - Math.abs(B.c[i] - A.c[i]); if (p < b) b = p; if (b <= 0) return b; } return b; }
  const Ah = A.h, Bh = B.h, Aa = A.ax, Ba = B.ax; const d0 = B.c[0] - A.c[0], d1 = B.c[1] - A.c[1], d2 = B.c[2] - A.c[2]; let best = Infinity;
  const p = (L0, L1, L2) => (0 + Ah[0] * Math.abs(Aa[0][0] * L0 + Aa[0][1] * L1 + Aa[0][2] * L2) + Ah[1] * Math.abs(Aa[1][0] * L0 + Aa[1][1] * L1 + Aa[1][2] * L2) + Ah[2] * Math.abs(Aa[2][0] * L0 + Aa[2][1] * L1 + Aa[2][2] * L2))
    + (0 + Bh[0] * Math.abs(Ba[0][0] * L0 + Ba[0][1] * L1 + Ba[0][2] * L2) + Bh[1] * Math.abs(Ba[1][0] * L0 + Ba[1][1] * L1 + Ba[1][2] * L2) + Bh[2] * Math.abs(Ba[2][0] * L0 + Ba[2][1] * L1 + Ba[2][2] * L2))
    - Math.abs(d0 * L0 + d1 * L1 + d2 * L2);
  for (const ax of [Aa, Ba]) for (let i = 0; i < 3; i++) { const q = p(ax[i][0], ax[i][1], ax[i][2]); if (q < best) best = q; if (best <= 0) return best; }
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const a = Aa[i], b = Ba[j];
    const c0 = a[1] * b[2] - a[2] * b[1], c1 = a[2] * b[0] - a[0] * b[2], c2 = a[0] * b[1] - a[1] * b[0]; const n = Math.hypot(c0, c1, c2); if (!(n > 1e-6)) continue;
    const q = p(c0 / n, c1 / n, c2 / n); if (q < best) best = q; if (best <= 0) return best; }
  return best;
}
const boxToObb = (b) => ({ c: [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2), ax: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], h: [0, 1, 2].map((i) => (b.max[i] - b.min[i]) / 2) });
const hits = (box, st, id, eps) => { const B = boxToObb(box); return obbs(st, id).some((o) => satDepth(B, o) > eps); };
const overlap = (a, b, eps = 0.01) => [0, 1, 2].every((i) => a.min[i] < b.max[i] - eps && b.min[i] < a.max[i] - eps);
const descendants = (st, id) => Object.keys(st.entities).filter((k) => {
  let p = st.entities[k].c.parent?.to, n = 0; while (p && n++ < 32) { if (p === id) return true; p = st.entities[p]?.c.parent?.to; } return false;
});
const ancestors = (st, id) => { const out = []; let p = st.entities[id]?.c.parent?.to, n = 0; while (p && n++ < 32) { out.push(p); p = st.entities[p]?.c.parent?.to; } return out; };

// R2: a thing's shape is its own and its pieces' (parent.piece). Only readers of a named thing's shape use these (measure,
// a place target, a grab's reach); the spatial index files each piece under its own id, as before.
const piecesOf = (st, id, n = 0) => (n > 32 ? [] : Object.keys(st.entities).filter((k) => k !== id && st.entities[k].c.parent?.to === id && st.entities[k].c.parent.piece === true)
  .flatMap((k) => [k, ...piecesOf(st, k, n + 1)]));
function thingAabb(st, id) {
  const bs = [id, ...piecesOf(st, id)].map((k) => aabb(st, k)).filter(Boolean); if (!bs.length) return null;
  return { min: [0, 1, 2].map((i) => Math.min(...bs.map((b) => b.min[i]))), max: [0, 1, 2].map((i) => Math.max(...bs.map((b) => b.max[i]))) };
}
/** A thing with pieces as place reads a model ({box, size} in its own frame, before scale); null for one without. */
function thingGeom(st, id) {
  const ps = piecesOf(st, id); if (!ps.length) return null;
  const rt = worldT(st, id), cs = [];
  for (const k of [id, ...ps]) { const m = geomE(st.entities[k]); if (!m) continue; const [lo, hi] = boxOfM(m); const t = worldT(st, k);
    for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) {
      const w = qrot(t.q, [x * t.scale[0], y * t.scale[1], z * t.scale[2]]).map((v, i) => v + t.pos[i] - rt.pos[i]);
      cs.push(qrot(qinv(rt.q), w).map((v, i) => v / (rt.scale[i] || 1))); } }
  if (!cs.length) return null;
  const lo = [0, 1, 2].map((i) => Math.min(...cs.map((c) => c[i]))), hi = [0, 1, 2].map((i) => Math.max(...cs.map((c) => c[i])));
  return { box: [lo, hi], size: hi.map((v, i) => v - lo[i]) };
}
const thingObbs = (st, id) => [id, ...piecesOf(st, id)].flatMap((k) => obbs(st, k));
function thingSurfaces(st, id) {
  const ps = piecesOf(st, id); if (!ps.length) return surfacesOf(st, id);
  return [id, ...ps].flatMap((k) => surfacesOf(st, k)).sort((p, q) => p.y - q.y).map((x, i) => ({ ...x, level: i }));
}

const UPRIGHT = Math.cos(10 * Math.PI / 180);
function surfacesOf(st, id) {
  const e = st.entities[id]; const m = geomE(e); const b = aabb(st, id); if (!m || !b) return [];
  const t = worldT(st, id);
  const at = (x, y, z) => { const p = qrot(t.q, [x * t.scale[0], y * t.scale[1], z * t.scale[2]]); return [p[0] + t.pos[0], p[1] + t.pos[1], p[2] + t.pos[2]]; };
  const rectOf = (cs, k) => { const ex = [cs[2][0] - cs[0][0], cs[2][2] - cs[0][2]], ez = [cs[1][0] - cs[0][0], cs[1][2] - cs[0][2]];
    const lx = Math.hypot(...ex); if (!(lx > 1e-9)) return null; const u = [ex[0] / lx, ex[1] / lx];
    if (Math.abs(u[0]) < 1e-9 || Math.abs(u[1]) < 1e-9) return null;
    const hz = Math.abs(ez[0] * -u[1] + ez[1] * u[0]) / 2;
    return { c: [(cs[0][0] + cs[3][0]) / 2, (cs[0][2] + cs[3][2]) / 2], u, hx: Math.max(0, lx / 2 - k), hz: Math.max(0, hz - k) }; };
  if (qrot(t.q, [0, 1, 0])[1] * Math.sign(t.scale[1] || 1) < UPRIGHT) {
    if (m.round) return [];
    const out = []; const boxes = obbs(st, id);
    const buried = (p, self) => boxes.some((o, k) => k !== self && o.ax.every((ax, i) => Math.abs(dot([p[0] - o.c[0], p[1] - o.c[1], p[2] - o.c[2]], ax)) < o.h[i] - 1e-6));
    for (const [bi, o] of boxes.entries()) for (let j = 0; j < 3; j++) {
      const u = o.ax[j][1]; if (Math.abs(u) < UPRIGHT) continue;
      const n = o.ax[j].map((v) => v * Math.sign(u)); const top = o.c.map((v, i) => v + n[i] * o.h[j]);
      if (buried([top[0] + n[0] * 0.002, top[1] + n[1] * 0.002, top[2] + n[2] * 0.002], bi)) continue;
      const [a, c] = [0, 1, 2].filter((k) => k !== j);
      const cs = [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([sa, sc]) => [0, 2].map((i) => top[i] + o.ax[a][i] * o.h[a] * sa + o.ax[c][i] * o.h[c] * sc));
      const rect = rectOf(cs.map(([x, z]) => [x, 0, z]), 0);
      out.push({ id, level: 0, y: top[1], ar: 4 * o.h[a] * o.h[c], min: [Math.min(...cs.map((p) => p[0])), Math.min(...cs.map((p) => p[1]))], max: [Math.max(...cs.map((p) => p[0])), Math.max(...cs.map((p) => p[1]))], ...(rect ? { rect } : {}) });
    }
    out.sort((p, q) => p.y - q.y);
    for (let i = 0; i < out.length;) { let k = i + 1; while (k < out.length && out[k].y - out[i].y <= 1e-6) k++;
      const y = out[k - 1].y; const g = out.slice(i, k).map((x) => ({ ...x, y })).sort((p, q) => p.ar - q.ar); out.splice(i, k - i, ...g); i = k; }
    return out.map(({ ar, ...x }, i) => ({ ...x, level: i }));
  }
  const yawOnly = t.q[0] === 0 && t.q[2] === 0;
  const yOf = (sy) => (yawOnly ? t.pos[1] + sy * t.scale[1] : at(0, sy, 0)[1]);
  return (m.surfaces ?? []).map((s, i) => { const k = s.inset ?? 0;
    if (s.x && s.z) {
      const cs = [[s.x[0], s.z[0]], [s.x[0], s.z[1]], [s.x[1], s.z[0]], [s.x[1], s.z[1]]].map(([x, z]) => at(x, s.y, z));
      const rect = rectOf(cs, k);
      return { id, level: i, y: yawOnly ? yOf(s.y) : Math.max(...cs.map((c) => c[1])), min: [Math.min(...cs.map((c) => c[0])) + k, Math.min(...cs.map((c) => c[2])) + k], max: [Math.max(...cs.map((c) => c[0])) - k, Math.max(...cs.map((c) => c[2])) - k], ...(rect ? { rect } : {}) };
    }
    const [lo, hi] = boxOfM(m); const rect = rectOf([[lo[0], lo[2]], [lo[0], hi[2]], [hi[0], lo[2]], [hi[0], hi[2]]].map(([x, z]) => at(x, s.y, z)), k);
    return { id, level: i, y: yOf(s.y), min: [b.min[0] + k, b.min[2] + k], max: [b.max[0] - k, b.max[2] - k], ...(rect ? { rect } : {}) }; });
}
/** (x, z) over surface s: its box, and its own rectangle when it has one */
const inRect = (s, x, z) => x >= s.min[0] && x <= s.max[0] && z >= s.min[1] && z <= s.max[1]
  && (!s.rect || ((dx, dz) => Math.abs(dx * s.rect.u[0] + dz * s.rect.u[1]) <= s.rect.hx + 1e-9 && Math.abs(-dx * s.rect.u[1] + dz * s.rect.u[0]) <= s.rect.hz + 1e-9)(x - s.rect.c[0], z - s.rect.c[1]));
/** an axis-aligned footprint (min/max as [x, z]) overlapping surface s: the box test, and a 2D separating-axis test against its rectangle */
function rectMeets(s, min, max) {
  if (!(max[0] > s.min[0] && min[0] < s.max[0] && max[1] > s.min[1] && min[1] < s.max[1])) return false;
  if (!s.rect) return true; const { c, u, hx, hz } = s.rect; const v = [-u[1], u[0]];
  const bc = [(min[0] + max[0]) / 2 - c[0], (min[1] + max[1]) / 2 - c[1]], bh = [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2];
  const d2 = (a, b) => a[0] * b[0] + a[1] * b[1];
  for (const ax of [u, v, [1, 0], [0, 1]]) if (Math.abs(d2(bc, ax)) >= hx * Math.abs(d2(u, ax)) + hz * Math.abs(d2(v, ax)) + bh[0] * Math.abs(ax[0]) + bh[1] * Math.abs(ax[1])) return false;
  return true;
}
export { NONE, UPRIGHT, aabb, piecesOf, thingAabb, thingGeom, thingObbs, thingSurfaces, inRect, rectMeets, ancestors, boxToObb, crs, descendants, dot, hits, isI, localFrom, obbs, overlap, qYaw, qinv, qmul, qrot, satCost, satDepth, solids, surfacesOf, worldT, yawQ };

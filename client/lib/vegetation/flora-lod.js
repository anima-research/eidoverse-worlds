export const BLADE_VERTS = 10;
export const BLADE_INDICES = 24;

/** Far-LOD index subset: keeps ceil(blades * keep) whole blades strided across the tuft (not the first k, since
 *  construction scatters blades radially). Returns a same-typed index array, or null if not blade-shaped / nothing dropped. */
export function bladeLodIndex(index, vertexCount, keep) {
  if (!index || !(keep > 0) || keep >= 1) return null;
  const blades = index.length / BLADE_INDICES;
  if (!Number.isInteger(blades) || blades < 2) return null;
  if (vertexCount !== blades * BLADE_VERTS) return null;
  for (let b = 0; b < blades; b++) {
    const lo = b * BLADE_VERTS, hi = lo + BLADE_VERTS;
    for (let e = b * BLADE_INDICES; e < (b + 1) * BLADE_INDICES; e++) {
      const v = index[e];
      if (v < lo || v >= hi) return null;
    }
  }
  const kept = Math.ceil(blades * keep);
  if (kept >= blades) return null;
  const out = new index.constructor(kept * BLADE_INDICES);
  for (let i = 0; i < kept; i++) {
    const b = Math.floor((i * blades) / kept);
    const s = b * BLADE_INDICES, d = i * BLADE_INDICES;
    for (let e = 0; e < BLADE_INDICES; e++) out[d + e] = index[s + e];
  }
  return out;
}

export const BLADE_COARSE_INDICES = 12;
const COARSE_QUADS = [0, 1, 4, 1, 5, 4, 4, 5, 8, 5, 9, 8];

/** Coarse far index: every blade at 2 segments instead of 4. Same structural
 *  proof as bladeLodIndex: a count mismatch or a cross-blade reference degrades
 *  to null. A reorder WITHIN a blade passes the proof and is not caught. */
export function bladeCoarseIndex(index, vertexCount) {
  if (!index) return null;
  const blades = index.length / BLADE_INDICES;
  if (!Number.isInteger(blades) || blades < 1) return null;
  if (vertexCount !== blades * BLADE_VERTS) return null;
  for (let b = 0; b < blades; b++) {
    const lo = b * BLADE_VERTS, hi = lo + BLADE_VERTS;
    for (let e = b * BLADE_INDICES; e < (b + 1) * BLADE_INDICES; e++) {
      const v = index[e];
      if (v < lo || v >= hi) return null;
    }
  }
  const out = new index.constructor(blades * BLADE_COARSE_INDICES);
  for (let b = 0; b < blades; b++) {
    const base = b * BLADE_VERTS, d = b * BLADE_COARSE_INDICES;
    for (let e = 0; e < BLADE_COARSE_INDICES; e++) out[d + e] = base + COARSE_QUADS[e];
  }
  return out;
}

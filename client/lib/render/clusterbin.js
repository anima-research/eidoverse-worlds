// clusterbin — which lamps reach which part of the view (the arithmetic of render/clusterlights.js; no imports, so a
// test runs it without a renderer). The view is cut into a grid of cells: nx × ny across the picture, nz slices in depth
// that grow with distance (each slice `ratio` times as deep as the one before, as Godot's and three's cluster builders
// slice). Each cell lists the lamps whose reach touches it, best first, at most `per`: a pixel then pays only for the
// lamps that can light it. Built on the CPU each time a camera draws the lit scene, as Unity URP's Forward+ builds its
// tiles (jobs, no compute pass), because WebGL 2 has no compute and three r186's own ClusteredLighting lights nothing
// there (measured 12-22; notes in docs/guide/LOOK.md).
//
// The grid's numbers: 4 to a texel (RGBA), per/4 texels to a cell, the cells in order (slice · nx·ny + row · nx + column).
// The k-th lamp of a cell is channel k&3 of its texel k>>2, as the lamp's index + 1; 0 ends the list. So at most 255 lamps.
export const GRID = Object.freeze({ nx: 16, ny: 9, nz: 16, per: 32, far: 250, max: 255 });
/** How many numbers the grid holds (4 per texel). */
export const gridLength = (g = GRID) => g.nx * g.ny * g.nz * g.per;
const clampI = (v, hi) => (v < 0 ? 0 : v > hi ? hi : v);

/** The depth slicing for a camera's near plane: {near, k} with slice = floor(log(depth / near) · k), clamped to the grid. */
export function slicing(camNear, g = GRID) { const near = Math.max(0.05, camNear || 0.05); return { near, k: g.nz / Math.log(g.far / near) }; }

/** Fill `out` from `at` on (gridLength numbers: the grid's part of the texture) for `n` lamps. `view`: world → view, column-major (camera.matrixWorldInverse.elements);
 *  `proj`: the projection (camera.projectionMatrix.elements), perspective or orthographic, off-axis or not;
 *  `lamps`: 4 floats each, world x y z and range (0: no cutoff), best first. `count`: a Uint8Array of one byte per cell,
 *  scratch. Returns how many (lamp, cell) entries a full cell turned away. */
export function binLights(out, count, view, proj, camNear, lamps, n, g = GRID, at = 0) {
  const { nx, ny, nz, per } = g, W = nx * ny, per4 = per >> 2, { near, k } = slicing(camNear, g);
  out.fill(0, at, at + gridLength(g)); count.fill(0);
  const persp = proj[15] === 0, ratio = Math.exp(1 / k);
  const sliceOf = (d) => (d <= near ? 0 : clampI(Math.floor(Math.log(d / near) * k), nz - 1));
  let dropped = 0;
  for (let i = 0; i < n && i < g.max; i++) {
    const x = lamps[i * 4], y = lamps[i * 4 + 1], z = lamps[i * 4 + 2], r = lamps[i * 4 + 3] > 0 ? lamps[i * 4 + 3] : Infinity;
    const cx = view[0] * x + view[4] * y + view[8] * z + view[12], cy = view[1] * x + view[5] * y + view[9] * z + view[13];
    const d = -(view[2] * x + view[6] * y + view[10] * z + view[14]);   // depth in front of the eye
    if (persp && d + r <= 0) continue;                                   // wholly behind the eye
    const z0 = sliceOf(d - r), z1 = sliceOf(d + r);
    for (let s = z0; s <= z1; s++) {
      // the part of the lamp's sphere inside this slice: depths lo..hi, and its widest circle there
      const zn = s === 0 ? -Infinity : near * ratio ** s, zf = s === nz - 1 ? Infinity : near * ratio ** (s + 1);
      const lo = Math.max(zn, d - r), hi = Math.min(zf, d + r);
      const dz = d < lo ? lo - d : d > hi ? d - hi : 0, rr = r === Infinity ? Infinity : Math.sqrt(Math.max(0, r * r - dz * dz));
      let x0 = -1, x1 = 1, y0 = -1, y1 = 1;
      if (rr !== Infinity) {
        if (persp) {
          // ndc = P·v / depth: over lo..hi the extremes are at the ends (a depth at or behind the eye opens the whole side)
          const a = Math.max(lo, 1e-4), b = Math.max(hi, 1e-4);
          const fx = (v, dd) => (proj[0] * v) / dd - proj[8], fy = (v, dd) => (proj[5] * v) / dd - proj[9];
          // all four: a projection may be flipped (three flips y to draw into a render target; a mirror flips x)
          const xa = fx(cx - rr, a), xb = fx(cx - rr, b), xc = fx(cx + rr, a), xd = fx(cx + rr, b); x0 = Math.min(xa, xb, xc, xd); x1 = Math.max(xa, xb, xc, xd);
          const ya = fy(cy - rr, a), yb = fy(cy - rr, b), yc = fy(cy + rr, a), yd = fy(cy + rr, b); y0 = Math.min(ya, yb, yc, yd); y1 = Math.max(ya, yb, yc, yd);
          if (lo <= 1e-4) { x0 = y0 = -1; x1 = y1 = 1; }
        } else {
          x0 = proj[0] * (cx - rr) + proj[12]; x1 = proj[0] * (cx + rr) + proj[12];
          y0 = proj[5] * (cy - rr) + proj[13]; y1 = proj[5] * (cy + rr) + proj[13];
          if (x0 > x1) [x0, x1] = [x1, x0]; if (y0 > y1) [y0, y1] = [y1, y0];
        }
        if (x1 < -1 || x0 > 1 || y1 < -1 || y0 > 1) continue;
      }
      const tx0 = clampI(Math.floor((x0 * 0.5 + 0.5) * nx), nx - 1), tx1 = clampI(Math.floor((x1 * 0.5 + 0.5) * nx), nx - 1);
      const ty0 = clampI(Math.floor((y0 * 0.5 + 0.5) * ny), ny - 1), ty1 = clampI(Math.floor((y1 * 0.5 + 0.5) * ny), ny - 1);
      for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
        const cell = ty * nx + tx, c = s * W + cell, kth = count[c];
        if (kth >= per) { dropped++; continue; }
        count[c] = kth + 1;
        out[at + (c * per4 + (kth >> 2)) * 4 + (kth & 3)] = i + 1;
      }
    }
  }
  return dropped;
}

/** The lamps listed for the cell that holds a world point: what the shader reads there (tests; the same arithmetic). */
export function lampsAt(out, view, proj, camNear, p, g = GRID, at = 0) {
  const { nx, ny, nz, per } = g, W = nx * ny, per4 = per >> 2, { near, k } = slicing(camNear, g);
  const vx = view[0] * p[0] + view[4] * p[1] + view[8] * p[2] + view[12], vy = view[1] * p[0] + view[5] * p[1] + view[9] * p[2] + view[13];
  const d = -(view[2] * p[0] + view[6] * p[1] + view[10] * p[2] + view[14]);
  const persp = proj[15] === 0, w = persp ? d : 1;
  const nxc = (proj[0] * vx - (persp ? proj[8] * d : 0) + (persp ? 0 : proj[12])) / w, nyc = (proj[5] * vy - (persp ? proj[9] * d : 0) + (persp ? 0 : proj[13])) / w;
  const tx = clampI(Math.floor((nxc * 0.5 + 0.5) * nx), nx - 1), ty = clampI(Math.floor((nyc * 0.5 + 0.5) * ny), ny - 1);
  const s = d <= near ? 0 : clampI(Math.floor(Math.log(d / near) * k), nz - 1), cell = ty * nx + tx, list = [];
  for (let kth = 0; kth < per; kth++) { const v = out[at + ((s * W + cell) * per4 + (kth >> 2)) * 4 + (kth & 3)]; if (!v) break; list.push(v - 1); }
  return list;
}

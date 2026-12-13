export const TOPGRID_VERSION = 1;
export const LIE_GRID = 24;
export const SPARSE_MIN_CELLS = 8;
const ROOM_MIN_AREA = 16;
const ROOM_MIN_H = 2.2;
const FLOOR_MIN_AREA = 2;
const FLOOR_MAX_H = 1.0;
export const UNEVEN_MIN_LIE = 0.10;
export const TOPGRID_MAX_JSON = 8192;
/** Per-cell certification: a cell is OFFERED as support only when a within-cell
 *  ray subsample (4×4, 8×8 for a rough cell: server/geometry.ts) finds its surface varies by no more than this
 *  (model metres; a gap between the rays goes unseen);
 *  uncertified cells serve as null. 0.03 keeps the world bound (0.05m) up to
 *  scale ~1.66; consumers must refuse grids their scale stretches. */
export const CERT_SPREAD = 0.03;
export const CERT_MAX_WORLD = 0.05;
export const CERT_SUBSAMPLE = 4;

/** Bucket model-local vertices into a LIE_GRID² footprint grid, max-y per
 *  cell. Both adapters feed this: the browser walks THREE meshes, the
 *  server walks gltf-transform accessors — the math is this one function. */
export function gridAccumulator(minX, minZ, w, d) {
  if (!(w > 0) || !(d > 0)) return null;
  const n = LIE_GRID;
  const cells = new Float64Array(n * n).fill(-Infinity);
  return {
    n,
    add(x, y, z) {
      const cx = Math.min(n - 1, Math.max(0, Math.floor(((x - minX) / w) * n)));
      const cz = Math.min(n - 1, Math.max(0, Math.floor(((z - minZ) / d) * n)));
      const k = cz * n + cx;
      if (y > cells[k]) cells[k] = y;
    },
    /** lie = box top − median occupied cell top; sparse grids accuse nobody. */
    finish(boxTopY) {
      const tops = [];
      for (let i = 0; i < cells.length; i++) if (cells[i] !== -Infinity) tops.push(cells[i]);
      let lie = 0;
      if (tops.length >= SPARSE_MIN_CELLS) {
        tops.sort((a, b) => a - b);
        const h = tops.length >> 1;
        lie = boxTopY - (tops.length % 2 ? tops[h] : (tops[h - 1] + tops[h]) / 2);
      }
      return { cells, occupied: tops.length, lie };
    },
  };
}

/** The decision arithmetic, verbatim from decide() (colliders.js). ALL
 *  inputs are WORLD-SCALED metres — callers multiply by the entity scale.
 *  `lie` may be 0/omitted when only the shape gates are being asked. */
export function decideSupportClass({ w, d, h, lie = 0 }) {
  const roomScale = w * d >= ROOM_MIN_AREA && h >= ROOM_MIN_H;
  const floorShaped = !roomScale && w * d >= FLOOR_MIN_AREA && h <= FLOOR_MAX_H;
  const uneven = floorShaped && lie > UNEVEN_MIN_LIE;
  return { roomScale, floorShaped, uneven };
}

/** Is a served topGrid payload usable as support? Anything not versioned, finite
 *  and bounded is refused; on refusal the caller ABSTAINS, never falls back to
 *  the box top. Unoccupied cells are explicit nulls. */
export function validTopGrid(g) {
  if (!g || typeof g !== "object") return false;
  if (g.version !== TOPGRID_VERSION) return false;
  if (g.n !== LIE_GRID) return false;
  if (!Array.isArray(g.minXZ) || g.minXZ.length !== 2 || !g.minXZ.every(Number.isFinite)) return false;
  if (!Array.isArray(g.sizeXZ) || g.sizeXZ.length !== 2 || !g.sizeXZ.every((v) => Number.isFinite(v) && v > 0)) return false;
  if (!Number.isFinite(g.lie)) return false;
  if (!Number.isFinite(g.certSpread) || g.certSpread <= 0 || g.certSpread > CERT_SPREAD) return false;
  if (!Array.isArray(g.cells) || g.cells.length !== LIE_GRID * LIE_GRID) return false;
  let occupied = 0;
  for (const c of g.cells) {
    if (c === null) continue;
    if (!Number.isFinite(c)) return false;
    occupied++;
  }
  if (occupied < SPARSE_MIN_CELLS) return false;
  try { if (JSON.stringify(g).length > TOPGRID_MAX_JSON) return false; } catch { return false; }
  return true;
}

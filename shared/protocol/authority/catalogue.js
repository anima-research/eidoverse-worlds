import { REDACTED } from "../fold.js";
import { COMPONENTS } from "../componentspec.js";
import { collisionBoxes } from "../../structure.js";
import { CTX } from "./ctx.js";
import { isNum } from "../is.js";
import { bookBox, bookNow, bookTops } from "../../book.js";
export const NO_CATALOGUE = Object.freeze({ get: () => undefined, list: () => [] });
CTX.cat = NO_CATALOGUE;
const modelOf = (name) => (typeof name === "string" ? CTX.cat.get(name) : undefined);
const geomOf = (name) => { const m = modelOf(name); return m && m.size ? m : undefined; };
const boxOfM = (m) => m.box ?? [[-m.size[0] / 2, 0, -m.size[2] / 2], [m.size[0] / 2, m.size[1], m.size[2] / 2]];
const STRUCT_MAX = 512; const STRUCTGEO = new WeakMap();
function structGeom(v) {
  if (!v || typeof v !== "object" || Array.isArray(v) || v === REDACTED) return undefined;
  if (STRUCTGEO.has(v)) return STRUCTGEO.get(v);
  let boxes = []; try { boxes = collisionBoxes(v); } catch (e) { boxes = []; console.warn(`[authority] a structure's collision boxes couldn't be derived, so nothing in it is solid here: ${String(e?.message ?? e).slice(0, 200)}`); }
  const ok = (b) => [b.x0, b.y0, b.z0, b.x1, b.y1, b.z1].every(Number.isFinite);
  const lohi = (b) => [[Math.min(b.x0, b.x1), Math.min(b.y0, b.y1), Math.min(b.z0, b.z1)], [Math.max(b.x0, b.x1), Math.max(b.y0, b.y1), Math.max(b.z0, b.z1)]];
  const walls = boxes.filter((b) => ok(b) && b.kind !== "floor").map(lohi);
  const rows = new Map(); for (const b of boxes) if (ok(b) && b.kind === "floor") { const [lo, hi] = lohi(b); const k = `${hi[1]}|${lo[2]}|${hi[2]}`; let a = rows.get(k); if (!a) rows.set(k, (a = [])); a.push([lo[0], hi[0], lo[1]]); }
  const surfaces = [], floors = [];
  for (const [k, a] of rows) { const [y, z0, z1] = k.split("|").map(Number); a.sort((p, q) => p[0] - q[0]);
    for (let i = 0; i < a.length;) { let x0 = a[i][0], x1 = a[i][1], y0 = a[i][2]; i++; while (i < a.length && a[i][0] <= x1 + 1e-6) { x1 = Math.max(x1, a[i][1]); y0 = Math.min(y0, a[i][2]); i++; }
      surfaces.push({ y, x: [x0, x1], z: [z0, z1] }); floors.push([[x0, y0, z0], [x1, y, z1]]); } }
  const all = [...walls, ...floors];
  let g;
  if (!all.length) g = undefined;
  else { const lo = [0, 1, 2].map((i) => Math.min(...all.map((b) => b[0][i]))), hi = [0, 1, 2].map((i) => Math.max(...all.map((b) => b[1][i])));
    g = { label: "a building", structure: true, box: [lo, hi], size: hi.map((x, i) => x - lo[i]), surfaces, solids: walls.length > STRUCT_MAX ? [[lo, hi]] : walls }; }
  STRUCTGEO.set(v, g); return g;
}
const r4 = (n) => Math.round(n * 1e4) / 1e4;
export const MESH_SIZE = COMPONENTS.mesh.ranges.size;
const MESHGEO = new WeakMap();
const meshOk = (v) => v && typeof v === "object" && !Array.isArray(v) && v !== REDACTED && COMPONENTS.mesh.enums.shape.includes(v.shape)
  && Array.isArray(v.size) && v.size.length === 3 && v.size.every((x) => isNum(x) && x >= MESH_SIZE.min && x <= MESH_SIZE.max);
/** What a mesh value measures, by shape (the client's readMesh reads the same): a sphere is x³; a cylinder is x wide and y tall;
 *  a capsule is at least its diameter tall; a plane is 0.05 thick. */
export const meshSize = ({ shape, size: [x, y, z] }) => (shape === "sphere" ? [x, x, x] : shape === "cylinder" ? [x, y, x] : shape === "capsule" ? [x, Math.max(x, y), x] : shape === "plane" ? [x, MESH_SIZE.min, z] : [x, y, z]);
export function meshGeom(v) {
  if (!meshOk(v)) return undefined;
  if (MESHGEO.has(v)) return MESHGEO.get(v);
  const size = meshSize(v);
  const round = v.shape === "sphere" || v.shape === "capsule";
  const g = { label: `a ${v.shape}`, mesh: v.shape, size, surfaces: round ? [] : [{ y: size[1] }], ...(round ? { round: true } : {}) };
  MESHGEO.set(v, g); return g;
}
/** The engine's shape of a mesh thing (PHYSICS §3.1): box → [[min], [max]]; sphere → {sphere}; plane → a thin box; a cylinder or
 *  a capsule its bounding box, since no carried engine reads a cylinder. In the thing's frame, base-centred, as geomE
 *  places. */
export function meshShape(v) {
  const g = meshGeom(v); if (!g) return null; const r = r4(g.size[0] / 2);
  if (v.shape === "sphere") return { type: "sphere", radius: r, pos: [0, r, 0] };
  return boxOfM(g).map((c) => c.map(r4));
}
/** What a book measures as it lies, shut or open (shared/book.js bookBox). An open one has two tops, a half each. */
const BOOKGEO = new WeakMap();
export function bookGeom(v) {
  if (!bookNow(v)) return undefined; let g = BOOKGEO.get(v); if (g) return g;
  const [lo, hi] = bookBox(v), halves = () => { const fold = (lo[0] + hi[0]) / 2, [left, right] = bookTops(v); return [[[lo[0], fold], left], [[fold, hi[0]], right]]; };
  const tops = bookNow(v).open ? halves() : null, box = [lo, tops ? [hi[0], Math.max(tops[0][1], tops[1][1]), hi[2]] : hi];
  g = { label: "a book", box, size: box[1].map((x, i) => x - lo[i]), surfaces: tops ? tops.map(([x, y]) => ({ y, x, z: [lo[2], hi[2]] })) : [{ y: hi[1] }],
    ...(tops ? { solids: tops.map(([x, y]) => [[x[0], lo[1], lo[2]], [x[1], y, hi[2]]]) } : {}) };
  BOOKGEO.set(v, g); return g;
}
/** The engine's shape of a book: its box as it lies, its height by 2 mm and, open, its sides by 5, so that not every page turned is a new shape. */
export const bookShape = (v) => { const g = bookGeom(v); if (!g) return null; const [lo, hi] = boxOfM(g), up = (x, by) => Math.ceil(x / by - 1e-6) * by, side = (x) => (v.open ? up(x, 0.005) : x);
  return [[-side(-lo[0]), lo[1], lo[2]], [side(hi[0]), Math.max(0.002, up(hi[1], 0.002)), hi[2]]].map((c) => c.map(r4)); };
/** A thing's geometry: its building's (structure) if it has one, else its mesh's, else its model's, else its book's. */
const geomE = (e) => (e?.c.structure !== undefined ? structGeom(e.c.structure) : e?.c.mesh !== undefined ? meshGeom(e.c.mesh) : e?.c.model === undefined && e?.c.book !== undefined ? bookGeom(e.c.book) : geomOf(e?.c.model));
/** Run fn with world w's catalogue in force (also for callers outside request(), e.g. a server's settle tick). */
export function withCatalogue(w, fn) { const prev = CTX.cat; CTX.cat = w.catalogue ?? NO_CATALOGUE; try { return fn(); } finally { CTX.cat = prev; } }
export { modelOf, geomOf, boxOfM, geomE };

// terrainmesh — a standing terrain given other numbers (its relief, seed, size, flat middle, segments), on the mesh it has: the
// heights are worked out a few milliseconds a frame and put in at once, so nothing is compiled and nobody's frame is long.
// What it leaves is what the toolkit's makeTerrain and world.js reshapeTerrain leave for the same args.
import { THREE } from './core.js';
import { makeHeightField, terrainParams } from '../../shared/terrain-math.js';
import { shapedHeightAt } from '../../shared/terrain-shape.js';

const SLICE_MS = 4;   // of each frame
/** What a terrain's material is made of: its layers but for their colours, which are painted. */
export const madeOf = (args) => JSON.stringify((Array.isArray(args?.layers) ? args.layers : []).slice(0, 3).map((l) => l?.repeat ?? 16));

/** The next frame (a page nobody looks at has none, and goes on by the clock). */
const frame = () => new Promise((r) => { const t = setTimeout(done, 100), f = requestAnimationFrame(done); function done() { clearTimeout(t); cancelAnimationFrame(f); r(); } });
/** For work done a few milliseconds a frame: await it between pieces, and it lets a frame by when the time is up. */
export function sliced() { let till = performance.now() + SLICE_MS; return async () => { if (performance.now() > till) { await frame(); till = performance.now() + SLICE_MS; } }; }
const sm = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Give `t` ({mesh, heightAt, …}: world.js's) the ground `args` say, `segs` lines a side. Resolves when it stands. */
export async function remold(t, args, segs) {
  const P = terrainParams({ ...args }), base = makeHeightField({ ...P, shape: undefined }), hf = shapedHeightAt(base, args);
  const n = segs + 1, N = n * n, layers = Math.min(3, args.layers?.length ?? 0), step = P.size / segs, half = P.size / 2;
  const at = new Float32Array(N * 3), up = new Float32Array(N * 3), breathe = sliced();
  const rows = async (to, fn) => { for (let j = 0; j < to; j++) { fn(j); await breathe(); } };
  const heights = (h) => rows(n, (j) => { const z = Math.fround(j * step - half); for (let i = 0, k = j * n * 3; i < n; i++, k += 3) { at[k] = i * step - half; at[k + 1] = h(at[k], z); at[k + 2] = z; } });
  /** three's computeVertexNormals over PlaneGeometry's own two triangles a square, a row at a time. */
  const normals = async () => {
    up.fill(0);
    const face = (a, b, c) => { const ax = at[a] - at[b], ay = at[a + 1] - at[b + 1], az = at[a + 2] - at[b + 2], cx = at[c] - at[b], cy = at[c + 1] - at[b + 1], cz = at[c + 2] - at[b + 2];
      const x = cy * az - cz * ay, y = cz * ax - cx * az, z = cx * ay - cy * ax; for (const k of [a, b, c]) { up[k] += x; up[k + 1] += y; up[k + 2] += z; } };
    await rows(segs, (j) => { for (let i = 0; i < segs; i++) { const a = (j * n + i) * 3, b = a + n * 3, c = b + 3, d = a + 3; face(a, b, d); face(b, c, d); } });
    await rows(n, (j) => { for (let k = j * n * 3, e = k + n * 3; k < e; k += 3) { const l = Math.hypot(up[k], up[k + 1], up[k + 2]) || 1; up[k] /= l; up[k + 1] /= l; up[k + 2] /= l; } });
  };
  let weigh = null;
  if (layers > 1) {   // which layer lies where is told from the ground before it is shaped, as makeTerrain bakes it
    weigh = new Float32Array(N * 3); await heights(base); await normals();
    const noise = makeHeightField({ ...P, shape: undefined, size: 1, frequency: 1, amplitude: 0.5, flatRadius: 0 }), hi = args.highStart ?? P.amplitude * 0.45, [s0, s1] = args.slopeSteep ?? [0.25, 0.55];
    await rows(n, (j) => { for (let i = 0; i < n; i++) { const k = (j * n + i) * 3, steep = layers >= 3 ? sm((1 - up[k + 1] - s0) / (s1 - s0)) : 0;
      const mid = sm((at[k + 1] - hi + noise(at[k] * 0.15 + 31.2, at[k + 2] * 0.15 + 6.8) * P.amplitude) / Math.max(0.001, P.amplitude * 0.5)) * (1 - steep);
      weigh[k] = Math.max(0, 1 - mid - steep); weigh[k + 1] = mid; weigh[k + 2] = steep; } });
  }
  if (!weigh || hf !== base) { await heights(hf); await normals(); }
  const old = t.mesh.geometry; let geo = old;
  if (old.attributes.position.count !== N) {
    geo = new THREE.PlaneGeometry(1, 1, segs, segs); const c = new Float32Array(N * 3); for (let k = 0; k < c.length; k += 3) c[k] = 1;
    geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  }
  for (const [k, a] of [['position', at], ['normal', up], ['color', weigh]]) if (a) { geo.attributes[k].array.set(a); geo.attributes[k].needsUpdate = true; }
  geo.computeBoundingBox(); geo.computeBoundingSphere();
  if (geo !== old) { t.mesh.geometry = geo; old.dispose(); }
  t.base = base; t.heightAt = hf;
}

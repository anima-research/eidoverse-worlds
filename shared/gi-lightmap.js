// gilightmap — a gi-volume's lightmap: the file beside its baked probes (shared/gi-bake.js names it by sha256), and the arithmetic
// both ends share. Pure: the server checks an upload with it, a page writes and reads one. What it is for: the still, flat
// surfaces of a room (walls, floors, anything built of flat faces) hold the light of the room's STATIC lamps texel by texel, with
// the shadows probes are too coarse for; everything else is lit by the probes. Godot's LightmapGI, Unity's baked lightmaps.
//
// Little-endian: 'EILM'; u16 version; u16 width; u16 height; u16 how many meshes; f32 texels a metre; then for each mesh 8 bytes
// (the hash of the thing it is part of, as the probes' file lists it), u16 which of that thing's meshes (in the order they are
// met under it), u16 0, u32 its triangles; then for each mesh in turn, for each triangle corner as the mesh draws them, u, v as
// u16 (0..65535 across the atlas); then width × height texels, rows from v = 0, each a u32 of red, green, blue with one shared
// exponent (RGB9E5, as OpenGL's GL_RGB9_E5): the light arriving there (irradiance, three's lightMap), the volume's energy 1.
//
// The corners are stored, never worked out again by a viewer: what unwraps a mesh may change, and a file must not.
export const MAGIC = "EILM", VERSION = 1, MAX_SIDE = 2048, MAX_MESHES = 1024, MAX_TRIANGLES = 200_000;
const HEAD = 16, ENTRY = 16, LITTLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;   // the processor's own byte order: a file of megabytes is read in one piece where it is the file's
/** The longest file there can be, in bytes: what the server reads of one before it says no. */
export const MAX_BYTES = HEAD + ENTRY * MAX_MESHES + 12 * MAX_TRIANGLES + 4 * MAX_SIDE * MAX_SIDE;

// ---- RGB9E5 ----
const N = 9, B = 15, EMAX = 31, MAXV = ((2 ** N - 1) / 2 ** N) * 2 ** (EMAX - B);
/** r, g, b ≥ 0 → the u32 (the OpenGL spec's own rounding). */
export function packRGB9E5(r, g, b) {
  const c = (v) => (v > 0 ? Math.min(v, MAXV) : 0); r = c(r); g = c(g); b = c(b);
  const m = Math.max(r, g, b); if (m === 0) return 0;
  let e = Math.max(-B - 1, Math.floor(Math.log2(m))) + 1 + B; if (Math.round(m / 2 ** (e - B - N)) === 2 ** N) e++;
  const s = 2 ** (e - B - N);
  return ((e << 27) | (Math.round(b / s) << 18) | (Math.round(g / s) << 9) | Math.round(r / s)) >>> 0;
}
/** The u32 → out[o..o+2] = r, g, b. */
export function unpackRGB9E5(u, out, o = 0) { const s = 2 ** ((u >>> 27) - B - N); out[o] = (u & 511) * s; out[o + 1] = ((u >>> 9) & 511) * s; out[o + 2] = ((u >>> 18) & 511) * s; return out; }

/** {width, height, density, meshes: [{thing (8-byte hash, hex), nth, uv: Uint16Array (triangles × 6)}], texels: Uint32Array (width × height)} → bytes. */
export function encodeLightmap({ width, height, density, meshes, texels }) {
  const corners = meshes.reduce((n, m) => n + m.uv.length, 0), out = new Uint8Array(HEAD + ENTRY * meshes.length + 2 * corners + 4 * texels.length), v = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = MAGIC.charCodeAt(i);
  v.setUint16(4, VERSION, true); v.setUint16(6, width, true); v.setUint16(8, height, true); v.setUint16(10, meshes.length, true); v.setFloat32(12, density, true);
  let at = HEAD;
  for (const m of meshes) { for (let k = 0; k < 8; k++) out[at + k] = parseInt(m.thing.slice(2 * k, 2 * k + 2), 16); v.setUint16(at + 8, m.nth, true); v.setUint32(at + 12, m.uv.length / 6, true); at += ENTRY; }
  for (const m of meshes) for (let i = 0; i < m.uv.length; i++, at += 2) v.setUint16(at, m.uv[i], true);
  for (let i = 0; i < texels.length; i++, at += 4) v.setUint32(at, texels[i], true);
  return out;
}
/** The bytes read back as encodeLightmap took them, or {error}. Everything is checked: a file is a stranger's until then. */
export function decodeLightmap(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEAD || String.fromCharCode(...bytes.subarray(0, 4)) !== MAGIC) return { error: "not a lightmap file" };
  if (v.getUint16(4, true) !== VERSION) return { error: `a lightmap of version ${v.getUint16(4, true)}; this reads ${VERSION}` };
  const width = v.getUint16(6, true), height = v.getUint16(8, true), n = v.getUint16(10, true), density = v.getFloat32(12, true);
  if (!(width >= 1 && height >= 1 && width <= MAX_SIDE && height <= MAX_SIDE)) return { error: `a lightmap of ${width} × ${height}: at most ${MAX_SIDE} a side` };
  if (n > MAX_MESHES || !(density > 0 && density <= 1024) || bytes.length < HEAD + ENTRY * n) return { error: "its length is not what its header says" };
  const meshes = []; let tris = 0, at = HEAD;
  for (let i = 0; i < n; i++, at += ENTRY) {
    const t = v.getUint32(at + 12, true); tris += t; if (tris > MAX_TRIANGLES || v.getUint16(at + 10, true) !== 0) return { error: `more than ${MAX_TRIANGLES} triangles in it` };
    meshes.push({ thing: Array.from(bytes.subarray(at, at + 8), (b) => b.toString(16).padStart(2, "0")).join(""), nth: v.getUint16(at + 8, true), triangles: t });
  }
  if (bytes.length !== at + 12 * tris + 4 * width * height) return { error: "its length is not what its header says" };
  for (const m of meshes) { m.uv = new Uint16Array(m.triangles * 6); for (let i = 0; i < m.uv.length; i++, at += 2) m.uv[i] = v.getUint16(at, true); delete m.triangles; }
  const texels = LITTLE ? new Uint32Array(bytes.slice(at, at + 4 * width * height).buffer) : new Uint32Array(width * height); if (!LITTLE) for (let i = 0; i < texels.length; i++, at += 4) texels[i] = v.getUint32(at, true);
  return { width, height, density, meshes, texels };
}

// ---- charts: a mesh's flat faces, each laid flat ----
/** The most flat faces a mesh may have and still be lightmapped. A box has 6, a 32-sided column 34; a ball has hundreds, and is lit by the probes. */
export const MAX_CHARTS = 64;
const QN = 1e3, QD = 1e3;   // a plane's normal to a thousandth, its offset to a millimetre
/** A mesh's triangles sorted into the planes they lie in: `pos` (Float32Array, triangles × 9, metres, the volume's frame) →
 *  [{n: [x, y, z], u: [..], v: [..] (the plane's own axes, v = n × u), min: [u, v], max: [u, v] (m), tris: [index]}], or null when
 *  there are more than MAX_CHARTS: not a thing of flat faces. Triangles with no area belong to no chart. */
export function chartsOf(pos) {
  const by = new Map(), n = pos.length / 9;
  for (let t = 0; t < n; t++) {
    const o = t * 9, ax = pos[o + 3] - pos[o], ay = pos[o + 4] - pos[o + 1], az = pos[o + 5] - pos[o + 2], bx = pos[o + 6] - pos[o], by_ = pos[o + 7] - pos[o + 1], bz = pos[o + 8] - pos[o + 2];
    let nx = ay * bz - az * by_, ny = az * bx - ax * bz, nz = ax * by_ - ay * bx; const len = Math.hypot(nx, ny, nz); if (!(len > 1e-10)) continue;
    nx /= len; ny /= len; nz /= len;
    const key = `${Math.round(nx * QN)},${Math.round(ny * QN)},${Math.round(nz * QN)},${Math.round((nx * pos[o] + ny * pos[o + 1] + nz * pos[o + 2]) * QD)}`;
    let c = by.get(key);
    if (!c) {
      if (by.size >= MAX_CHARTS) return null;
      // the plane's axes: along the world axis the normal leans on least, so a wall's texels run along the wall
      const a = Math.abs(nx) <= Math.abs(ny) && Math.abs(nx) <= Math.abs(nz) ? [1, 0, 0] : Math.abs(ny) <= Math.abs(nz) ? [0, 1, 0] : [0, 0, 1];
      let ux = a[1] * nz - a[2] * ny, uy = a[2] * nx - a[0] * nz, uz = a[0] * ny - a[1] * nx; const ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul; uz /= ul;
      by.set(key, c = { n: [nx, ny, nz], u: [ux, uy, uz], v: [ny * uz - nz * uy, nz * ux - nx * uz, nx * uy - ny * ux], min: [Infinity, Infinity], max: [-Infinity, -Infinity], tris: [] });
    }
    c.tris.push(t);
    for (let k = 0; k < 3; k++) { const x = pos[o + k * 3], y = pos[o + k * 3 + 1], z = pos[o + k * 3 + 2], cu = x * c.u[0] + y * c.u[1] + z * c.u[2], cv = x * c.v[0] + y * c.v[1] + z * c.v[2];
      if (cu < c.min[0]) c.min[0] = cu; if (cv < c.min[1]) c.min[1] = cv; if (cu > c.max[0]) c.max[0] = cu; if (cv > c.max[1]) c.max[1] = cv; }
  }
  return [...by.values()];
}
/** A chart's size in texels at `density` a metre: a texel centre on each edge, so its light never mixes with the next chart's. */
export const chartTexels = (c, density) => [Math.max(2, Math.ceil((c.max[0] - c.min[0]) * density) + 1), Math.max(2, Math.ceil((c.max[1] - c.min[1]) * density) + 1)];
const GUTTER = 1;   // texels between charts
/** Lay rectangles ([w, h] texels each) out on shelves: {width, height, at: [[x, y]]} with a gutter round each, or null past `side`. */
export function pack(sizes, side = MAX_SIDE) {
  const area = sizes.reduce((a, [w, h]) => a + (w + GUTTER) * (h + GUTTER), 0), widest = Math.max(1, ...sizes.map(([w]) => w + 2 * GUTTER));
  if (widest > side) return null;
  for (let width = Math.min(side, Math.max(widest, 2 ** Math.ceil(Math.log2(Math.max(4, Math.sqrt(area)))))); ; width = Math.min(side, width * 2)) {
    const order = sizes.map((_, i) => i).sort((a, b) => sizes[b][1] - sizes[a][1] || sizes[b][0] - sizes[a][0] || a - b), at = new Array(sizes.length);
    let x = GUTTER, y = GUTTER, shelf = 0;
    for (const i of order) { const [w, h] = sizes[i]; if (x + w + GUTTER > width) { x = GUTTER; y += shelf + GUTTER; shelf = 0; } at[i] = [x, y]; x += w + GUTTER; shelf = Math.max(shelf, h); }
    const height = y + shelf + GUTTER;
    if (height <= side) return { width, height, at };
    if (width >= side) return null;
  }
}

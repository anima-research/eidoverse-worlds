// gilightmap — a gi-volume's lightmap on a page: which of the room's still meshes get one, how each is laid out, how its texels
// are lit (a builder's bake), and how a stored one is put on the meshes it was made for (any viewer shown the bake). The file
// and the layout arithmetic are shared/gilightmap.js; the rays are gidirect.js's.
//
// The shape, and why:
// - WHICH: a plain, opaque, lit mesh made of flat faces (at most MAX_CHARTS planes: a wall, a floor, a box, a column, a
//   low-poly building). Each plane is one chart, laid flat by projection, so there is nothing to unwrap and nothing to get
//   wrong: no dependency, no seams inside a face. A curved or dense mesh is not lightmapped. It is lit by the probes, which hold
//   the same lamps (VRC Light Volumes' advice for props; our own unwrap test 11-28: props need 8.6× their ideal texels).
// - LIT HOW: each texel asks every static lamp that reaches it whether it sees it (one ray; an answer, not an estimate, so
//   there is no noise and no denoiser), and takes the room's bounce light from the probes the same bake has just made.
// - A face no part of which is inside the volume's box (the outside of a room's walls: a third of the 11-28 atlas) gets no
//   texels of its own: it shares one dark texel.
// - A mesh that holds a lightmap is not lit by the probe grid as well (gigrid.js): the texels hold what the probes would give.
import { THREE } from '../core.js';
import { chartsOf, chartTexels, pack, packRGB9E5, unpackRGB9E5, MAX_SIDE, MAX_MESHES, MAX_TRIANGLES } from '../../../shared/gilightmap.js';
import { lit } from './gidirect.js';

/** Texels a metre: 20 kept a contact shadow's edge in the 11-28 prototype, 10 softened it, 40 was not visibly better. Fewer when a room's faces don't fit MAX_SIDE². */
export const DENSITY = 20;
const MESH_TRIANGLES = 20000, EDGE = 0.05, LIFT = 0.005;   // m: a face this close to the box counts as in it; a texel's rays start this far off its face

/** May this mesh hold a lightmap (before its faces are counted)? */
export function mappable(x) {
  const g = x.geometry, m = x.material, p = g?.attributes?.position;
  if (!x.isMesh || x.isInstancedMesh || x.isSkinnedMesh || x.isBatchedMesh || !p || !m || Array.isArray(m) || m.transparent || m.lights === false || !('lightMap' in m) || m.lightMap) return false;
  if (g.morphAttributes?.position?.length || x.userData?.isGizmo) return false;
  return Math.floor((g.index ? g.index.count : p.count) / 3) <= MESH_TRIANGLES;
}
const _v = new THREE.Vector3(), _m = new THREE.Matrix4();
/** A mesh's triangles in the volume's frame, in the order it draws them: Float32Array, triangles × 9. */
export function trianglesOf(x, toLocal) {
  const g = x.geometry, p = g.attributes.position, ix = g.index, n = Math.floor((ix ? ix.count : p.count) / 3), out = new Float32Array(n * 9);
  _m.multiplyMatrices(toLocal, x.matrixWorld);
  for (let i = 0; i < n * 3; i++) { _v.fromBufferAttribute(p, ix ? ix.getX(i) : i).applyMatrix4(_m); out[i * 3] = _v.x; out[i * 3 + 1] = _v.y; out[i * 3 + 2] = _v.z; }
  return out;
}
/** Every mesh under a thing's object, in the order they are met, never entering another thing's (`roots`): a mesh's place in this list names it in the file. */
export function meshesUnder(obj, roots) { const out = []; const walk = (o) => { if (o !== obj && roots.has(o)) return; if (o.isMesh) out.push(o); for (const c of o.children) walk(c); }; walk(obj); return out; }

const at3 = (c, cu, cv, out) => out.set(c.n[0] * c.d + c.u[0] * cu + c.v[0] * cv, c.n[1] * c.d + c.u[1] * cu + c.v[1] * cv, c.n[2] * c.d + c.u[2] * cu + c.v[2] * cv);
/** Lay out the lightmap of a room: `found` ([{mesh, thing (hash), nth}], mappable ones) → {width, height, density, meshes: [{mesh,
 *  thing, nth, pos, charts}], dark: [x, y], skipped}, or null (nothing to map). Each chart gains {d, at: [x, y], size: [w, h]} or {dark: true}. */
export function layout(found, toLocal, size, density = DENSITY) {
  const meshes = [], half = size.map((e) => e / 2 + EDGE); let tris = 0, skipped = 0;
  for (const f of found) {
    if (meshes.length >= MAX_MESHES) { skipped++; continue; }
    const pos = trianglesOf(f.mesh, toLocal), charts = chartsOf(pos); if (!charts?.length || tris + pos.length / 9 > MAX_TRIANGLES) { skipped++; continue; }
    for (const c of charts) {
      const t = c.tris[0] * 9; c.d = c.n[0] * pos[t] + c.n[1] * pos[t + 1] + c.n[2] * pos[t + 2]; c.dark = true;
      for (let a = 0; a <= 4 && c.dark; a++) for (let b = 0; b <= 4; b++) { at3(c, c.min[0] + (c.max[0] - c.min[0]) * a / 4, c.min[1] + (c.max[1] - c.min[1]) * b / 4, _v); if (Math.abs(_v.x) <= half[0] && Math.abs(_v.y) <= half[1] && Math.abs(_v.z) <= half[2]) { c.dark = false; break; } }
    }
    if (charts.every((c) => c.dark)) { skipped++; continue; }   // wholly outside the box: the probes fade there, and so does it
    tris += pos.length / 9; meshes.push({ ...f, pos, charts });
  }
  if (!meshes.length) return null;
  const lit = meshes.flatMap((m) => m.charts.filter((c) => !c.dark));
  for (let d = density; ; d *= 0.8) {
    const sizes = [[2, 2], ...lit.map((c) => chartTexels(c, d))], p = pack(sizes, MAX_SIDE);
    if (!p) { if (d < 0.5) return null; continue; }
    lit.forEach((c, i) => { c.at = p.at[i + 1]; c.size = sizes[i + 1]; });
    return { width: p.width, height: p.height, density: d, meshes, dark: p.at[0], skipped };
  }
}
/** The corners of a laid-out mesh as the file stores them: Uint16Array, triangles × 6 (u, v across the atlas). */
export function cornersOf(m, plan) {
  const uv = new Uint16Array(m.pos.length / 9 * 6), q = (t, n) => Math.round(Math.min(1, Math.max(0, t / n)) * 65535);
  for (const c of m.charts) for (const t of c.tris) for (let k = 0; k < 3; k++) {
    const o = t * 9 + k * 3, x = m.pos[o], y = m.pos[o + 1], z = m.pos[o + 2]; let tx = plan.dark[0] + 1, ty = plan.dark[1] + 1;
    if (!c.dark) { const eu = c.max[0] - c.min[0], ev = c.max[1] - c.min[1];
      tx = c.at[0] + 0.5 + (eu > 0 ? ((x * c.u[0] + y * c.u[1] + z * c.u[2] - c.min[0]) / eu) * (c.size[0] - 1) : 0); ty = c.at[1] + 0.5 + (ev > 0 ? ((x * c.v[0] + y * c.v[1] + z * c.v[2] - c.min[1]) / ev) * (c.size[1] - 1) : 0); }
    uv[t * 6 + k * 2] = q(tx, plan.width); uv[t * 6 + k * 2 + 1] = q(ty, plan.height);
  }
  return uv;
}

// ---- the room's bounce light at a point, from the probes just baked (what gigrid.js's shader reads, on the processor) ----
const _sh = new Float64Array(27);
/** `sh`: Float32Array probes × 27 (stored order), the bounce alone. out[0..2] += what a surface at `p` facing `n` receives. */
export function addBounce(sh, counts, size, falloff, p, n, out) {
  const [nx, ny, nz] = counts, f = [0, 0, 0], i0 = [0, 0, 0]; let fade = 1, past = 0;
  for (let k = 0; k < 3; k++) {
    const range = size[k], last = counts[k] - 1, x = [p.x, p.y, p.z][k] + [n.x, n.y, n.z][k] * (range / last) * 0.5, over = Math.max(0, Math.abs([p.x, p.y, p.z][k]) - range / 2); past += over * over;
    const g = Math.min(1, Math.max(0, (x + range / 2) / range)) * last; i0[k] = Math.min(last - 1, Math.floor(g)); f[k] = g - i0[k];
  }
  if (past > 0) { if (!(falloff > 0)) return; const t = Math.min(1, Math.sqrt(past) / falloff); fade = 1 - t * t * (3 - 2 * t); if (fade <= 0) return; }
  _sh.fill(0);
  for (let c = 0; c < 8; c++) { const dx = c & 1, dy = (c >> 1) & 1, dz = c >> 2, w = (dx ? f[0] : 1 - f[0]) * (dy ? f[1] : 1 - f[1]) * (dz ? f[2] : 1 - f[2]); if (w === 0) continue;
    const o = (((i0[2] + dz) * ny + i0[1] + dy) * nx + i0[0] + dx) * 27; for (let k = 0; k < 27; k++) _sh[k] += sh[o + k] * w; }
  // three's getShIrradianceAt
  const x = n.x, y = n.y, z = n.z, b = [0.886227, 2 * 0.511664 * y, 2 * 0.511664 * z, 2 * 0.511664 * x, 2 * 0.429043 * x * y, 2 * 0.429043 * y * z, 0.743125 * z * z - 0.247708, 2 * 0.429043 * x * z, 0.429043 * (x * x - y * y)];
  for (let ch = 0; ch < 3; ch++) { let e = 0; for (let k = 0; k < 9; k++) e += _sh[k * 3 + ch] * b[k]; if (e > 0) out[ch] += e * fade; }
}

// ---- lighting the texels ----
const TILE = 16, _p = new THREE.Vector3(), _q = new THREE.Vector3(), _n = new THREE.Vector3(), _d = new THREE.Vector3(), _ray = new THREE.Ray(), _e = [0, 0, 0];
/** Light a laid-out room, a chart's row at a time: a generator that yields its progress (0..1) and returns the atlas (Uint32Array,
 *  RGB9E5). `lamps`: gidirect.js lampsIn's, each with `own` as indices into the ROOM's meshes; `room`: roomTriangles's;
 *  `bounce`: {sh, counts, size, falloff} or null. */
export function* light(plan, room, lamps, bounce) {
  const W = plan.width, H = plan.height, rgb = new Float32Array(W * H * 3), have = new Uint8Array(W * H), step = 1 / plan.density;
  const charts = plan.meshes.flatMap((m) => m.charts.filter((c) => !c.dark).map((c) => ({ c, m }))), total = charts.reduce((a, { c }) => a + c.size[1], 0); let rows = 0;
  for (const { c, m } of charts) {
    const [w, h] = c.size, eu = c.max[0] - c.min[0], ev = c.max[1] - c.min[1], cov = new Uint8Array(w * h);
    // which texels a triangle of the chart covers (to within a texel: the filter reads one past every edge)
    for (const t of c.tris) {
      const P = [0, 1, 2].map((k) => { const o = t * 9 + k * 3, x = m.pos[o], y = m.pos[o + 1], z = m.pos[o + 2]; return [eu > 0 ? ((x * c.u[0] + y * c.u[1] + z * c.u[2] - c.min[0]) / eu) * (w - 1) : 0, ev > 0 ? ((x * c.v[0] + y * c.v[1] + z * c.v[2] - c.min[1]) / ev) * (h - 1) : 0]; });
      const x0 = Math.max(0, Math.floor(Math.min(P[0][0], P[1][0], P[2][0]) - 1)), x1 = Math.min(w - 1, Math.ceil(Math.max(P[0][0], P[1][0], P[2][0]) + 1)), y0 = Math.max(0, Math.floor(Math.min(P[0][1], P[1][1], P[2][1]) - 1)), y1 = Math.min(h - 1, Math.ceil(Math.max(P[0][1], P[1][1], P[2][1]) + 1));
      const edge = (a, b2, x, y) => { const ex = b2[0] - a[0], ey = b2[1] - a[1], l = Math.hypot(ex, ey) || 1; return ((x - a[0]) * ey - (y - a[1]) * ex) / l; }, turn = Math.sign(edge(P[0], P[1], P[2][0], P[2][1])) || 1;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (!cov[y * w + x] && edge(P[0], P[1], x, y) * turn >= -1 && edge(P[1], P[2], x, y) * turn >= -1 && edge(P[2], P[0], x, y) * turn >= -1) cov[y * w + x] = 1;
    }
    // the lamps that can light this face at all, then those that reach each tile of it
    _n.set(...c.n); at3(c, (c.min[0] + c.max[0]) / 2, (c.min[1] + c.max[1]) / 2, _p); const reach = Math.hypot(eu, ev) / 2;
    const mine = lamps.filter((L) => L.pos.dot(_n) - c.d > 0 && (!(L.range > 0) || L.pos.distanceTo(_p) <= L.range + reach)), tiles = new Map(), tileR = Math.SQRT2 * TILE * step / 2 + step;
    const lampsAt = (x, y) => { const k = (y >> 4) * 4096 + (x >> 4); let l = tiles.get(k); if (!l) { at3(c, c.min[0] + ((x >> 4) * TILE + TILE / 2) * step, c.min[1] + ((y >> 4) * TILE + TILE / 2) * step, _q); l = mine.filter((L) => !(L.range > 0) || L.pos.distanceTo(_q) <= L.range + tileR); tiles.set(k, l); } return l; };
    const own = new Float32Array(w * h * 3), moved = new Uint8Array(w * h);   // the lamps' light alone at each texel's centre; texels moved out of a wall
    const lamplight = (x, y, ls, out) => { out[0] = out[1] = out[2] = 0; for (const L of ls) { const e = lit(room, L, _p, _n); if (e > 0) { out[0] += L.rgb[0] * e; out[1] += L.rgb[1] * e; out[2] += L.rgb[2] * e; } } };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x; if (!cov[i]) continue;
        at3(c, c.min[0] + (w > 1 ? x / (w - 1) : 0) * eu, c.min[1] + (h > 1 ? y / (h - 1) : 0) * ev, _p).addScaledVector(_n, LIFT);
        // a texel whose centre is inside another thing (the floor under a wall) is moved out to the face it lies behind,
        // or its dark would bleed along the foot of the wall (Godot's lightmapper does the same before it lights a texel)
        if (room) for (let k = 0; k < 4; k++) { _d.set(...(k < 2 ? c.u : c.v)).multiplyScalar(k % 2 ? -1 : 1); _ray.origin.copy(_p); _ray.direction.copy(_d);
          const hit = room.bvh.raycastFirst(_ray, THREE.DoubleSide, 0, step); if (hit && hit.face.normal.dot(_d) > 0) { _p.addScaledVector(_d, hit.distance + LIFT); moved[i] = 1; } }
        lamplight(x, y, lampsAt(x, y), _e); own[i * 3] = _e[0]; own[i * 3 + 1] = _e[1]; own[i * 3 + 2] = _e[2];
        if (bounce) addBounce(bounce.sh, bounce.counts, bounce.size, bounce.falloff, _p, _n, _e);
        const o = ((c.at[1] + y) * W + c.at[0] + x); rgb[o * 3] = _e[0]; rgb[o * 3 + 1] = _e[1]; rgb[o * 3 + 2] = _e[2]; have[o] = 1;
      }
      rows++; if ((y & 3) === 3) yield rows / total;
    }
    // where a shadow's edge or a cone's crosses a texel (it and a neighbour differ), four points in it are asked, not its
    // centre: a hard edge then steps by quarters of a texel, which the filter smooths, where whole texels showed as stairs
    const sum = (i) => own[i * 3] + own[i * 3 + 1] + own[i * 3 + 2], differ = (a, b) => Math.abs(a - b) > 0.08 * Math.max(a, b) + 1e-5;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (!cov[i] || moved[i]) continue; const s = sum(i);
      if (!((x > 0 && cov[i - 1] && differ(s, sum(i - 1))) || (x < w - 1 && cov[i + 1] && differ(s, sum(i + 1))) || (y > 0 && cov[i - w] && differ(s, sum(i - w))) || (y < h - 1 && cov[i + w] && differ(s, sum(i + w))))) continue;
      const ls = lampsAt(x, y), o = ((c.at[1] + y) * W + c.at[0] + x) * 3, acc = [0, 0, 0];
      for (let k = 0; k < 4; k++) { at3(c, c.min[0] + (x + (k & 1 ? 0.25 : -0.25)) * (w > 1 ? eu / (w - 1) : 0), c.min[1] + (y + (k & 2 ? 0.25 : -0.25)) * (h > 1 ? ev / (h - 1) : 0), _p).addScaledVector(_n, LIFT); lamplight(x, y, ls, _e); for (let ch = 0; ch < 3; ch++) acc[ch] += _e[ch] / 4; }
      for (let ch = 0; ch < 3; ch++) rgb[o + ch] += acc[ch] - own[i * 3 + ch];
    }
  }
  // spread each chart's edge texels one texel outward, twice: the filter reads past a face's edge, into the gutter and uncovered corners
  for (let pass = 0; pass < 2; pass++) { const add = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = y * W + x; if (have[o]) continue; let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; const q = yy * W + xx; if (have[q]) { r += rgb[q * 3]; g += rgb[q * 3 + 1]; b += rgb[q * 3 + 2]; n++; } }
      if (n) add.push(o, r / n, g / n, b / n); }
    for (let i = 0; i < add.length; i += 4) { const o = add[i]; rgb[o * 3] = add[i + 1]; rgb[o * 3 + 1] = add[i + 2]; rgb[o * 3 + 2] = add[i + 3]; have[o] = 1; }
    yield 1;
  }
  // the dark texel's block stays dark, whatever stood beside it
  for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) { const o = (plan.dark[1] + y) * W + plan.dark[0] + x; rgb[o * 3] = rgb[o * 3 + 1] = rgb[o * 3 + 2] = 0; }
  const texels = new Uint32Array(W * H); for (let i = 0; i < W * H; i++) texels[i] = packRGB9E5(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
  return texels;
}

// ---- showing a stored one ----
const HALF_MAX = 65504;
/** A stored lightmap (shared/gilightmap.js decodeLightmap's) as a texture three's material.lightMap reads through the second UVs. */
export function textureOf({ width, height, texels }) {
  const data = new Uint16Array(width * height * 4), c = [0, 0, 0], one = THREE.DataUtils.toHalfFloat(1);
  for (let i = 0; i < texels.length; i++) { unpackRGB9E5(texels[i], c); for (let k = 0; k < 3; k++) data[i * 4 + k] = THREE.DataUtils.toHalfFloat(Math.min(HALF_MAX, c[k])); data[i * 4 + 3] = one; }
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.channel = 1; tex.flipY = false; tex.colorSpace = THREE.NoColorSpace; tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false; tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.name = 'stored lightmap'; tex.needsUpdate = true;
  return tex;
}
/** A mesh's geometry drawn corner by corner with the stored second UVs, or null when it is not the mesh the file was made for. */
export function geometryWith(g, uv) {
  const p = g?.attributes?.position; if (!p || Math.floor((g.index ? g.index.count : p.count) / 3) * 6 !== uv.length) return null;
  const out = g.index ? g.toNonIndexed() : g.clone(), uv1 = new Float32Array(uv.length); for (let i = 0; i < uv.length; i++) uv1[i] = uv[i] / 65535;
  out.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2)); out.userData = { ...out.userData, giLightmap: true }; return out;
}
/** What a shown lightmap has on the scene's meshes, and takes off again: make(map) → {tex, sync(wanted), intensity(x), count(), free()}.
 *  `wanted`: [{mesh, uv}] as the room stands now; a mesh no longer wanted, or whose geometry or material somebody else has
 *  since changed, gets its own back. A lightmapped material is a copy of the mesh's own, one for each material.
 *  `warmer(standIns) → Promise`: a lightmapped copy is another program (and another for each shadow it casts into); built at its
 *  first draw they froze the room for 3 to 5 s (12-23, RTX 4080, 8 meshes). So a copy is first compiled as a stand-in that is in
 *  no scene, and goes on its mesh when that is done; with no warmer it goes on at once. */
export function makeShown(map, warmer = null) {
  const tex = textureOf(map), on = new Map(), mats = new Map(), waiting = new Map(); let want = new Set(), freed = false;   // mesh → {geo, mat, was: {geo, mat}}; the mesh's own material → its copy; mesh → what is being compiled for it
  const copyOf = (m) => { let c = mats.get(m); if (!c) { c = m.clone(); c.name = `${m.name || ''}+lightmap`; c.lightMap = tex; c.userData = { ...c.userData, giLightmap: true }; c.needsUpdate = true; mats.set(m, c); } return c; };
  const off = (mesh) => { const a = on.get(mesh); if (!a) return; if (mesh.geometry === a.geo) mesh.geometry = a.was.geo; if (mesh.material === a.mat) mesh.material = a.was.mat; a.geo.dispose(); on.delete(mesh); };
  return {
    tex,
    sync(wanted) {
      const keep = new Set(), fresh = [];
      for (const { mesh, uv } of wanted) {
        const a = on.get(mesh); if (a && mesh.geometry === a.geo && mesh.material === a.mat) { keep.add(mesh); continue; }
        if (a) off(mesh);
        const w = waiting.get(mesh); if (w && w.was.geo === mesh.geometry && w.was.mat === mesh.material) { keep.add(mesh); continue; }
        if (!mappable(mesh)) continue; const geo = geometryWith(mesh.geometry, uv); if (!geo) continue;
        const was = { geo: mesh.geometry, mat: mesh.material }, mat = copyOf(mesh.material), put = { geo, mat, was }; keep.add(mesh);
        if (!warmer) { mesh.geometry = geo; mesh.material = mat; on.set(mesh, put); continue; }
        const stand = new THREE.Mesh(geo, mat); stand.matrixAutoUpdate = false; stand.matrixWorld.copy(mesh.matrixWorld); stand.frustumCulled = false; stand.receiveShadow = mesh.receiveShadow; stand.castShadow = mesh.castShadow; stand.layers.mask = mesh.layers.mask;
        waiting.set(mesh, put); fresh.push([mesh, put, stand]);
      }
      want = keep;
      for (const mesh of [...on.keys()]) if (!keep.has(mesh)) off(mesh);
      if (fresh.length) void Promise.resolve().then(() => warmer(fresh.map((f) => f[2]))).catch(() => {}).then(() => { for (const [mesh, put] of fresh) {
        if (waiting.get(mesh) !== put) { put.geo.dispose(); continue; } waiting.delete(mesh);
        if (freed || !want.has(mesh) || mesh.geometry !== put.was.geo || mesh.material !== put.was.mat) { put.geo.dispose(); continue; }   // the room moved on while it compiled: asked again at the next sync
        mesh.geometry = put.geo; mesh.material = put.mat; on.set(mesh, put); } });
      return on.size;
    },
    intensity(x) { for (const c of mats.values()) if (c.lightMapIntensity !== x) c.lightMapIntensity = x; },
    count: () => on.size,
    free() { freed = true; waiting.clear(); for (const mesh of [...on.keys()]) off(mesh); for (const c of mats.values()) c.dispose(); mats.clear(); tex.dispose(); },
  };
}

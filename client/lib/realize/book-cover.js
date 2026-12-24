import { mulberry32 } from '../../../shared/rand.js';

/** One shader for all books: three compiles once per node graph and tells graphs apart by their node objects, so each kind of
 *  surface is built once here, and whatever belongs to one book is looked up on the mesh being drawn (userData.book): a room full
 *  of books compiles what one does. On the mesh, not its material: the shadow pass draws a mesh with a material of its own. */
const kinds = new Map();
export const kindOf = (key, make) => { let k = kinds.get(key); if (!k) kinds.set(key, k = make()); return k; };
export const ownValue = (T, name, type) => T.reference('userData.book.' + name, type);
export const ownTexture = (T, name, uv) => T.reference('userData.book.' + name, 'texture').context({ getUV: () => uv });
export let sharpen = (t) => t;

/** What keeps its own textures sharp at a slant: `f` is given each of them before its upload, and sets its anisotropy. */
export const setSharpen = (f) => { sharpen = f; };
const TILE = 0.0144;
const tiles = new Map();

function tile(THREE, kind) {
  if (tiles.has(kind)) return tiles.get(kind);
  const S = 256, H = new Float32Array(S * S), A = new Float32Array(S * S);
  const rnd = mulberry32(11);
  if (kind === 'cloth') {
    const N = 32, P = S / N, own = () => Array.from({ length: N }, () => [0.86 + 0.16 * rnd(), 0.90 + 0.20 * rnd(), rnd() * TAU, 0.5 * rnd()]), warp = own(), weft = own();
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const bar = (t, across, along, odd) => {
        const i = Math.floor(across / P) % N, [width, tone, ph, wander] = t[i], off = (across / P - Math.floor(across / P) - 0.5) * 2 + 0.10 * wander * Math.sin(TAU * along / S * 3 + ph);
        const e = Math.abs(off) / width; if (e >= 1) return [-1, tone];
        const up = Math.cos(Math.PI * (along / P - 0.5) + (odd(i) ? Math.PI : 0));
        return [0.55 * Math.sqrt(1 - e * e) + 0.36 * up + 0.05 * Math.sin(TAU * (along / P * 2.5 + off * 0.8)), tone];
      };
      const a = bar(warp, x, y, (i) => i & 1), b = bar(weft, y, x, (i) => !(i & 1)), top = a[0] > b[0] ? a : b, k = y * S + x;
      H[k] = Math.max(-0.35, top[0]); A[k] = top[1];
    }
  } else if (kind === 'paper') {
    for (let q = 0; q < 2600; q++) {
      let x = rnd() * S, y = rnd() * S, a = rnd() * TAU; const bend = (rnd() - 0.5) * 0.18, up = (rnd() - 0.45) * 0.6, tint = rnd() < 0.04 ? -0.30 : (rnd() - 0.5) * 0.16, L = 8 + 26 * rnd();
      for (let l = 0; l < L; l++) { const k = ((Math.round(y) + S) % S) * S + ((Math.round(x) + S) % S), w = Math.sin(Math.PI * l / L); H[k] += up * w; A[k] += tint * w; x += Math.cos(a); y += Math.sin(a); a += bend; }
    }
    for (let k = 0; k < S * S; k++) { H[k] = 0.62 + 0.30 * Math.tanh(H[k]) + 0.06 * (rnd() - 0.5); A[k] = 1 + Math.max(-0.26, Math.min(0.10, A[k])); }
  } else {
    const N = 34, P = S / N, M = S - 1, pts = Array.from({ length: N * N }, () => [0.12 + 0.76 * rnd(), 0.12 + 0.76 * rnd(), 0.30 * rnd() * rnd(), rnd()]);
    const deep = Float32Array.from({ length: 977 }, () => 0.22 + 0.78 * rnd() ** 0.7), sin = Float32Array.from({ length: S }, (_, q) => Math.sin(TAU * q / S)), U = new Float32Array(S * S), V = new Float32Array(S * S);
    for (let w = 0; w < 6; w++) { const i = 1 + (w % 3), j = 1 + ((w * 2 + 1) % 4), a = Math.floor(rnd() * S), b = Math.floor(rnd() * S); for (let y = 0, k = 0; y < S; y++) for (let x = 0; x < S; x++, k++) { U[k] += 0.16 * sin[(i * y + j * x + a) & M]; V[k] += 0.16 * sin[(j * y - i * x + b) & M]; } }
    const d1 = new Float32Array(S * S).fill(9), own = new Int16Array(S * S), valley = new Float32Array(S * S), R = Math.ceil(1.9 * P);
    for (let pass = 0; pass < 2; pass++) for (let q = 0; q < N * N; q++) {
      const qx = q % N + pts[q][0], qy = Math.floor(q / N) + pts[q][1], big = pts[q][2]; let X = Math.round(qx * P), Y = Math.round(qy * P); const k0 = (Y & M) * S + (X & M); X -= Math.round(U[k0] * P); Y -= Math.round(V[k0] * P);
      for (let y = Y - R; y <= Y + R; y++) for (let x = X - R, o = (y & M) * S; x <= X + R; x++) {
        const k = o + (x & M), dx = x / P + U[k] - qx, dy = y / P + V[k] - qy, e = dx * dx + dy * dy; if (e > 3) continue; const d = Math.sqrt(e) - big, id = own[k];
        if (!pass) { if (d < d1[k]) { d1[k] = d; own[k] = q; } }
        else if (q !== id) { const t = (d - d1[k]) / 0.36; if (t < 2.2) valley[k] = Math.max(valley[k], deep[(id < q ? id * 31 + q * 17 : q * 31 + id * 17) % 977] * Math.exp(-t * t)); }
      }
    }
    for (let k = 0; k < S * S; k++) { H[k] = 0.86 - 0.62 * valley[k] - 0.30 * Math.max(0, d1[k] + 0.15) ** 2; A[k] = 0.97 + 0.06 * pts[own[k]][3]; }
    for (let q = 0; q < 900; q++) { const px = rnd() * S, py = rnd() * S, r = 0.6 + 0.6 * rnd(); for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const x = Math.round(px) + i, y = Math.round(py) + j; H[(y & M) * S + (x & M)] -= 0.12 * Math.exp(-((x - px) ** 2 + (y - py) ** 2) / (r * r)); } }
  }
  const d = new Uint8Array(S * S * 4), at = (x, y) => H[((y + S) % S) * S + ((x + S) % S)], steep = kind === 'cloth' ? 2.6 : kind === 'paper' ? 1.5 : 1.25, byte = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const k = y * S + x, sx = (at(x - 1, y) - at(x + 1, y)) * steep, sy = (at(x, y - 1) - at(x, y + 1)) * steep, l = Math.hypot(sx, sy, 1);
    d[k * 4] = byte(sx / l * 0.5 + 0.5); d[k * 4 + 1] = byte(sy / l * 0.5 + 0.5); d[k * 4 + 2] = byte(H[k] * 0.72 + 0.28); d[k * 4 + 3] = byte(A[k] / 1.12);
  }
  const t = new THREE.DataTexture(d, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; sharpen(t); t.needsUpdate = true;
  tiles.set(kind, t);
  return t;
}
export const TAU = 2 * Math.PI;

/** Clouds, as a tile: red big soft ones, green small ones. Dye, rubbing and tarnish are uneven by them. */
function clouds(THREE) {
  if (tiles.has('clouds')) return tiles.get('clouds');
  const S = 256, rnd = mulberry32(5), ease = (t) => t * t * (3 - 2 * t), d = new Uint8Array(S * S * 4).fill(255);
  [[4, 8, 16, 32], [24, 48, 96]].forEach((cells, c) => {
    const sum = new Float32Array(S * S); let lo = Infinity, hi = -Infinity;
    cells.forEach((n, o) => {
      const g = Float32Array.from({ length: n * n }, rnd), w = 0.6 ** o;
      for (let y = 0, k = 0; y < S; y++) { const v = y / S * n, j = Math.floor(v), b = ease(v - j), r0 = j * n, r1 = ((j + 1) % n) * n; for (let x = 0; x < S; x++, k++) { const u = x / S * n, i = Math.floor(u), a = ease(u - i), i1 = (i + 1) % n; sum[k] += w * ((g[r0 + i] * (1 - a) + g[r0 + i1] * a) * (1 - b) + (g[r1 + i] * (1 - a) + g[r1 + i1] * a) * b); } }
    });
    for (const v of sum) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    for (let k = 0; k < S * S; k++) d[k * 4 + c] = Math.round((sum[k] - lo) / (hi - lo) * 255);
  });
  const t = new THREE.DataTexture(d, S, S, THREE.RGBAFormat); tiles.set('clouds', t);
  return Object.assign(t, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, needsUpdate: true });
}
const TONE = 0.173;

function clothTone(THREE) {
  if (!tiles.has('tone')) tiles.set('tone', Object.assign(new THREE.DataTexture(new Uint8Array([128]), 1, 1, THREE.RedFormat), { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, needsUpdate: true }));
  return tiles.get('tone');
}

/** Gives all cloth covers their photograph: its bytes, a blob or a bitmap. Once is enough, before or after the covers are made. */
export async function setClothTone(THREE, picture) {
  const im = await drawable(picture), { width: w, height: h } = im, { ctx } = canvas2d(w, h, true); ctx.drawImage(im, 0, 0);
  const px = ctx.getImageData(0, 0, w, h).data, d = new Uint8Array(w * h); for (let i = 0; i < d.length; i++) d[i] = px[i * 4];
  const t = clothTone(THREE); t.dispose(); t.image = { data: d, width: w, height: h }; sharpen(t); t.needsUpdate = true;
}

/** One covering material over the case's own coordinates (attributes `cloth`: metres along it; `tangent`; `plain`: 0 where the picture lies, 1 turned in, 2
 *  a board's very edge). map: the cover's picture over the whole wrap (composeWrapTexture's: its alpha is metal leaf), or none: plain `color`, as on
 *  its rims. orm, relief: an authored wrap's own occlusion/roughness/metal and slope maps. finish: 'cloth' | 'leather' | 'paper'. seed: any number;
 *  no two books are dyed and rubbed alike. */
export function coverMaterial(THREE, T, { map = null, color = '#8a1420', finish = 'cloth', orm = null, relief = null, imageUp = 1, seed = 0 } = {}) {
  const m = new THREE.MeshStandardNodeMaterial(), woven = finish === 'cloth', board = finish === 'paper', foil = !!map?.userData.leaf, painted = !!relief || !!map?.userData.painted;
  const off = (k) => { const v = Math.sin((seed + 1) * k) * 43758.5453; return v - Math.floor(v); };
  m.userData.trims = true; m.userData.book = { map, orm, relief, cloth: new THREE.Color(color), seed: new THREE.Vector2(off(12.9898), off(78.233)), span: new THREE.Vector4(9, 9, 9, 9) };
  const look = kindOf(['cover', finish, !!map, foil, painted, !!orm, !!relief, imageUp].join(), () => {
    const uv = T.uv(), at = T.attribute('cloth', 'vec2'), where = T.varying(T.attribute('plain', 'float')), seeds = ownValue(T, 'seed', 'vec2'), span = ownValue(T, 'span', 'vec4');
    const big = T.texture(clouds(THREE), at.div(0.23).add(seeds)).r.toVar(), small = T.texture(clouds(THREE), at.div(0.051).add(seeds.yx)).g.toVar(), uneven = big.sub(0.5).toVar();
    const wander = woven ? T.texture(clouds(THREE), at.div(0.31).add(seeds.yx)).rg.sub(0.5).mul(0.0022) : T.vec2(0), weave = T.texture(tile(THREE, finish), at.add(wander).div(TILE * (woven ? 1 : board ? 1.6 : 2.4))).toVar(), high = weave.b;
    const bareCloth = ownValue(T, 'cloth', 'color'), rim = map ? where.min(1).toVar() : T.float(1), printed = T.float(1).sub(rim), art = map ? ownTexture(T, 'map', uv).toVar() : null, ormAt = orm ? ownTexture(T, 'orm', uv).toVar() : null;
    const base = (art ? T.mix(art.rgb, bareCloth, rim) : bareCloth).toVar(), lum = (c) => c.dot(T.vec3(0.2126, 0.7152, 0.0722));

    const away = T.min(at.x, span.x.sub(at.x)).toVar(), tall = span.y.sub(at.y.abs()).toVar(), by = (d, w) => T.exp(d.max(0).div(-w)), brink = where.sub(1).clamp(0, 1).toVar();

    const lines = T.max(by(at.y, 0.00042), by(T.float(0.0025).sub(at.y), 0.00042)), ends = T.select(at.x.greaterThan(5), by(span.y.sub(at.x.sub(10).abs()), 0.0036), by(away, 0.0036));
    const edge = T.mix(T.max(by(away, 0.0010), by(tall, 0.0010)), board ? lines : lines.mul(0.55).add(0.40), brink), corner = T.mix(by(away.add(tall), 0.0042), ends.mul(0.9), brink), ridge = by(away.sub(span.z).abs(), 0.0011).mul(0.42), caps = by(tall, 0.0024).mul(T.step(span.w, away)).mul(0.55);
    const rub = edge.add(corner).add(T.mix(ridge.add(caps), 0, brink)).toVar(), touch = rub.mul(big.mul(1.15).add(0.22).add(small.sub(0.5).mul(0.7)).add(high.sub(0.6).mul(0.55)));
    const worn = (board ? T.smoothstep(0.86, 1.02, touch) : T.smoothstep(0.34, 1.05, touch).mul(woven ? 0.72 : 0.80)).toVar();
    const valley = by(away.sub(span.z.add(span.w).mul(0.5)).abs(), 0.0016).mul(T.float(1).sub(brink)).mul(painted ? 0.10 : 0.30);

    const dx = 1.25 / 2048, dy = 1.25 / 690, tap = (x, y) => (orm ? ownTexture(T, 'orm', uv.add(T.vec2(x, y))).b : ownTexture(T, 'map', uv.add(T.vec2(x, y))));
    const leafAll = (ormAt ? ormAt.b : foil ? art.a : T.float(0)).mul(printed).toVar(); let press = T.vec2(0), ring = T.float(0), inner = T.float(0), threads = null;
    if (ormAt || foil) {
      const [E, W, N, Z] = [[dx, 0], [-dx, 0], [0, dy], [0, -dy]].map(([x, y]) => tap(x, y).toVar()), [e, w, n, z] = orm ? [E, W, N, Z] : [E.a, W.a, N.a, Z.a], soft = e.add(w).add(n).add(z).mul(0.25).mul(printed).toVar();
      press = T.vec2(e.sub(w), n.sub(z)).mul(printed); ring = soft.sub(leafAll).clamp(0, 1).toVar(); inner = leafAll.sub(soft).clamp(0, 1).toVar();
      if (painted && !orm) {
        const rise = (a, b) => { const p = lum(a.rgb), q = lum(b.rgb), d = p.sub(q).div(p.add(q).add(0.015)); return d.mul(T.float(1).sub(T.smoothstep(0.30, 0.65, d.abs()))); };
        threads = T.vec2(rise(W, E), rise(Z, N)).mul(T.float(1).sub(soft.mul(4).clamp(0, 1))).mul(printed);
      }
    }
    const crinkle = foil || ormAt ? T.texture(tile(THREE, 'paper'), at.div(0.021).add(seeds.yx)).toVar() : T.vec4(0.5, 0.5, 0.73, 0.9);
    const gone = T.smoothstep(0.62, 1.02, high.oneMinus().mul(woven ? 0.86 : board ? 0.45 : 0.85).add(crinkle.b.oneMinus().mul(0.62)).add(small.sub(0.5).mul(0.80)).add(uneven.mul(0.30))).mul(woven ? 0.85 : 0.6), leaf = leafAll.mul(T.float(1).sub(gone)).mul(T.float(1).sub(worn.mul(0.85))).toVar();

    const dye = woven ? T.texture(clothTone(THREE), at.add(wander.mul(0.6)).div(TONE).add(seeds)).r.mul(2).toVar() : T.float(1), tint = woven ? T.mix(T.float(1), dye, painted ? 0.20 : 0.78).toVar() : T.float(1);
    const shade = woven ? T.mix(0.56, 1.10, high).mul(weave.a.mul(0.5).add(0.62)) : board ? weave.a.mul(1.12) : T.mix(1, T.mix(0.56, 1.10, high).mul(weave.a.mul(1.12)), 0.55);
    let skin = base.mul(shade).mul(tint).mul(uneven.mul(board ? 0.13 : woven ? 0.16 : 0.26).add(1)).mul(T.float(1).sub(valley)).toVar();
    if (woven) skin = T.mix(skin, T.vec3(lum(skin)).mul(0.6).add(skin.mul(0.4)).add(0.012), T.smoothstep(1.05, 1.9, tint).mul(0.45));
    const own = lum(base).toVar(), dark = T.float(1).sub(T.smoothstep(0.22, 0.60, own)).toVar();
    const bared = woven ? T.mix(T.vec3(0.36, 0.32, 0.27), T.mix(base, T.vec3(own), 0.35).mul(1.9).add(0.055), dark) : board ? T.mix(T.vec3(0.37, 0.31, 0.23), T.vec3(0.66, 0.62, 0.54), dark).mul(small.mul(0.35).add(0.80)) : T.mix(T.vec3(0.40, 0.33, 0.25), base.mul(1.7).add(T.vec3(0.060, 0.034, 0.017)), dark);
    skin = T.mix(skin, bared.mul(shade), worn).mul(T.float(1).sub(ring.mul(0.10)));
    const metal = base.mul(uneven.mul(0.30).add(small.sub(0.5).mul(0.30)).add(1.58)).mul(T.mix(0.86, 1.05, high)).mul(T.mix(0.45, 1.20, crinkle.b)).mul(T.float(1).sub(inner.mul(1.1).clamp(0, 0.5)));

    const matt = woven ? T.float(0.93).sub(high.mul(0.10)).sub(tint.sub(1).mul(0.06)) : board ? T.float(0.46).add(uneven.mul(0.16)).add(worn.mul(0.34)) : T.float(0.80).sub(high.mul(0.34)).add(uneven.mul(0.12)).sub(worn.mul(0.10));
    const gloss = T.float(0.22).add(high.oneMinus().mul(0.16)).add(crinkle.b.oneMinus().mul(0.30)).add(small.mul(0.12)).add(uneven.mul(0.10)), roughness = T.mix(ormAt ? T.mix(ormAt.g, matt, T.max(rim, 0.35)) : matt, gloss, leaf).clamp(0.12, 1);

    let slope = weave.xy.mul(2).sub(1).mul(board ? 0.8 : relief ? 0.45 : painted ? T.mix(0.55, 1, leafAll) : 1).mul(leaf.mul(woven ? -0.84 : -0.55).add(1)).mul(T.float(1).sub(ring.mul(0.6)));
    if (woven && !painted) {
      const d = 1 / 1024, u = at.add(wander.mul(0.6)).div(TONE).add(seeds), t = (x, y) => T.texture(clothTone(THREE), u.add(T.vec2(x, y))).r;
      slope = slope.add(T.vec2(t(-d, 0).sub(t(d, 0)), t(0, -d).sub(t(0, d))).mul(1.2).mul(T.float(1).sub(leaf.mul(0.7))));
    }
    if (relief) slope = slope.add(ownTexture(T, 'relief', uv).xy.mul(2).sub(1).mul(T.vec2(1, imageUp)).mul(printed));
    if (threads) slope = slope.add(threads.mul(0.95));
    if (foil || ormAt) slope = slope.add(crinkle.xy.mul(2).sub(1).mul(leaf).mul(relief ? 0.6 : 2.1));
    slope = slope.add(press.mul(relief ? 0.22 : 0.42));
    return { color: T.vec4(T.mix(skin, metal, leaf), 1), roughness, metal: leaf.mul(0.62), normal: T.normalize(T.tangentView.mul(slope.x).add(T.bitangentView.mul(slope.y)).add(T.normalView)) };
  });
  m.colorNode = look.color; m.roughnessNode = look.roughness; m.metalnessNode = look.metal; m.normalNode = look.normal;
  return m;
}

/** A 2D canvas that works everywhere this runs: browsers, and the deno
 *  render harness (whose OffscreenCanvas is WebGPU-only — its 2d context
 *  is null, so document.createElement's shim canvas comes FIRST). */
export function canvas2d(W, H, readBack = false) {
  if (typeof document !== 'undefined') {
    const c = Object.assign(document.createElement('canvas'), { width: W, height: H });
    const ctx = c.getContext('2d', { willReadFrequently: readBack });
    if (ctx) return { c, ctx };
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(W, H);
    const ctx = c.getContext('2d', { willReadFrequently: readBack });
    if (ctx) return { c, ctx };
  }
  throw new Error('[BookCore] no 2d canvas available');
}

/** The outside of a case as one picture along its cross-section, from `wrap` or from `front`, `back` and `spine` (bytes, blobs or
 *  bitmaps). `title`: stamped on the front and the spine that have no picture. `foil`: whatever is drawn in this colour is metal
 *  leaf; the picture's alpha then says where, and its userData.leaf is true. `panel`: a cover's width by its height, to crop art
 *  of another shape; `joint`: how much of the way from its fore-edge to the spine is groove. A cover's art fills the board, and its edge runs
 *  on into the groove: a frame drawn round it would be bent there. `echo`: a back without a picture shows the front's, faintly. */
export async function composeWrapTexture(THREE, { wrap, front, back, spine, title = '', color = '#8a1420', foil = null, panel = 0, joint = 0, echo = false }, uJoint, res = 4096) {
  const W = res, H = Math.round(res * 1380 / 4096), xJ = Math.round(W * uJoint), xJ2 = W - xJ, wide = Math.round(xJ * (1 - joint));
  const [wi, fi, bi, si] = await Promise.all([wrap, front, back, spine].map(drawable)), named = !!title && !wi && !(fi && si), { c, ctx } = canvas2d(W, H, !!foil || named);
  ctx.fillStyle = color; ctx.fillRect(0, 0, W, H);
  ctx.translate(0, H); ctx.scale(1, -1);
  /** Stretched into its panel up to a seventh; the rest of a wrong shape is cropped, evenly. */
  const put = (im, x, w, shape) => {
    const k = shape ? im.width / im.height / shape : 1, sw = k > 1.15 ? im.width * 1.15 / k : im.width, sh = k < 0.87 ? im.height * k / 0.87 : im.height, sx = (im.width - sw) / 2, sy = (im.height - sh) / 2;
    ctx.drawImage(im, sx, sy, sw, sh, x, 0, w, H);
    return (edge, from, to) => { if (to > from) ctx.drawImage(im, Math.round(edge > 0 ? sx + sw - 1 : sx), sy, 1, sh, from, 0, to - from, H); };
  };
  const done = (t) => Object.assign(sharpen(t).userData, { painted: !!wi }) && t;
  if (wi) put(wi, 0, W, 0);
  else {
    if (bi) put(bi, 0, wide, panel)(1, wide, xJ); else if (fi && echo) { ctx.globalAlpha = 0.05; put(fi, 0, wide, panel); ctx.globalAlpha = 1; }
    if (si) put(si, xJ, xJ2 - xJ, 0);
    if (fi) put(fi, W - wide, wide, panel)(-1, xJ2, W - wide);
  }
  const leaf = foil ?? '#c9a84c', sheet = named ? canvas2d(W, H, true) : null;
  if (sheet) {
    const s = sheet.ctx, squeeze = panel ? wide / H / panel : 1; s.translate(0, H); s.scale(1, -1);
    if (!si) stampSpine(s, title, leaf, xJ, xJ2 - xJ, H, squeeze); if (!fi) stampFront(s, title, leaf, W - wide, wide, H, squeeze);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(sheet.ctx.canvas, 0, 0);
  }
  if (!foil && !sheet) { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return done(t); }
  const px = ctx.getImageData(0, 0, W, H).data, on = sheet?.ctx.getImageData(0, 0, W, H).data, want = new THREE.Color(leaf).getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace), r = want.r * 255, g = want.g * 255, b = want.b * 255, near = (0.18 * 255) ** 2, far = (0.34 * 255) ** 2;
  for (let i = 0; i < px.length; i += 4) { const x = px[i] - r, y = px[i + 1] - g, z = px[i + 2] - b, d = x * x + y * y + z * z; px[i + 3] = Math.max(on ? on[i + 3] : 0, !foil || d >= far ? 0 : d <= near ? 255 : 255 * (0.34 - Math.sqrt(d) / 255) / 0.16); }
  const t = new THREE.DataTexture(new Uint8Array(px.buffer), W, H, THREE.RGBAFormat);
  t.flipY = true; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.colorSpace = THREE.SRGBColorSpace; t.userData.leaf = true; t.needsUpdate = true;
  return done(t);
}

/** Something this environment's canvas can draw: a browser draws ImageBitmaps, the render harness has its own loadCanvasImage. */
async function drawable(v) {
  if (!v || (v.width > 0 && (v.close || v.src !== undefined))) return v || null;
  const bytes = typeof v === 'string' ? await (await fetch(v)).arrayBuffer() : v instanceof Blob ? await v.arrayBuffer() : v;
  return typeof globalThis.loadCanvasImage === 'function' ? globalThis.loadCanvasImage(new Uint8Array(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength)) : createImageBitmap(new Blob([bytes]));
}
const FACE = "Georgia, 'Times New Roman', 'DejaVu Serif', serif";

/** The lines `text` breaks into within `wide`, at the largest size up to `size` that needs no more than `rows` of them. */
function setLines(ctx, text, wide, size, rows) {
  const words = text.trim().split(/\s+/);
  for (let px = size; ; px *= 0.9) {
    ctx.font = `600 ${px}px ${FACE}`; const lines = []; let line = '';
    for (const w of words) { const more = line ? `${line} ${w}` : w; if (line && ctx.measureText(more).width > wide) { lines.push(line); line = w; } else line = more; }
    lines.push(line);
    if ((lines.length <= rows && lines.every((l) => ctx.measureText(l).width <= wide)) || px < size * 0.2) return { px, lines: lines.slice(0, rows) };
  }
}

/** `wide`: how much wider than high a pixel of this picture lies on the book's cover, so that letters keep their shape. */
function stampFront(ctx, title, color, x, w, H, squeeze) {
  ctx.save(); ctx.translate(x, 0); ctx.scale(squeeze, 1); const W = w / squeeze, m = W * 0.085, r = W * 0.012;
  ctx.strokeStyle = ctx.fillStyle = color; ctx.lineWidth = r * 0.8; ctx.strokeRect(m, m, W - 2 * m, H - 2 * m); ctx.lineWidth = r * 0.35; ctx.strokeRect(m + r * 2, m + r * 2, W - 2 * m - r * 4, H - 2 * m - r * 4);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const { px, lines } = setLines(ctx, title, W * 0.68, W * 0.115, 5), y = H * 0.36; lines.forEach((l, i) => ctx.fillText(l, W / 2, y + (i - (lines.length - 1) / 2) * px * 1.24));
  const d = W * 0.022, oy = Math.max(H * 0.62, y + lines.length * px * 0.62 + d * 3); ctx.beginPath(); ctx.moveTo(W / 2 - d, oy); ctx.lineTo(W / 2, oy - d * 1.5); ctx.lineTo(W / 2 + d, oy); ctx.lineTo(W / 2, oy + d * 1.5); ctx.closePath(); ctx.fill();
  for (const s of [-1, 1]) ctx.fillRect(W / 2 + (s > 0 ? d * 2 : -d * 2 - W * 0.12), oy - r * 0.25, W * 0.12, r * 0.5);
  ctx.restore();
}

/** Along the spine, its head at the top of the letters' line: readable as the book lies with its front cover up. */
function stampSpine(ctx, title, color, x, w, H, squeeze) {
  ctx.save(); ctx.translate(x, 0); ctx.scale(squeeze, 1); const W = w / squeeze; ctx.strokeStyle = ctx.fillStyle = color; ctx.lineWidth = Math.max(1, W * 0.02);
  for (const y of [0.055, 0.075, 0.925, 0.945]) { ctx.beginPath(); ctx.moveTo(0, H * y); ctx.lineTo(W, H * y); ctx.stroke(); }
  ctx.translate(W / 2, H / 2); ctx.rotate(Math.PI / 2); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const { px, lines } = setLines(ctx, title, H * 0.76, Math.min(W * 0.52, H * 0.09), 1); if (px * 0.7 < W) ctx.fillText(lines[0], 0, 0);
  ctx.restore();
}

// texture-filter — the viewer's anisotropy dial (render/anisotropy.js; why it is set before the upload: its header) reaches
// each door's textures at the upload: the real assets.js loader and image door over test/stubs/texture-filter-stub.mjs.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/texture-filter-test.ts
import { plugin } from 'bun';
import { fileURLToPath } from 'node:url';
import { stubResolve } from '../harness/stub.ts';
import { suite } from '../gate/suite.ts';
import { glbOf } from '../fixtures/body-fixture.ts';

const S = suite('texture-filter');
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// ---- the page's surfaces Bun has no copy of: storage, image decode, ProgressEvent (below the seam, like the renderer)
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => store.clear(),
};
(globalThis as any).createImageBitmap = async () => ({ width: 4, height: 4, close() {} });
if (!(globalThis as any).ProgressEvent) {
  (globalThis as any).ProgressEvent = class ProgressEvent extends Event {
    lengthComputable: boolean; loaded: number; total: number;
    constructor(type: string, init: any = {}) { super(type); this.lengthComputable = !!init.lengthComputable; this.loaded = init.loaded ?? 0; this.total = init.total ?? 0; }
  };
}

// ---- a glTF with one triangle and one material carrying two textures (base colour + normal), all data URIs
const b64 = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
const png = (i: number) => 'data:image/png;base64,' + b64(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, i]));   // never decoded: createImageBitmap is shimmed
const GLB = glbOf({
  asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
  materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, normalTexture: { index: 1 } }],
  samplers: [{ magFilter: 9729, minFilter: 9987 }],   // LINEAR / LINEAR_MIPMAP_LINEAR: where anisotropy applies
  images: [{ uri: png(0) }, { uri: png(1) }],   // two distinct images: three shares one texture between equal URIs
  textures: [{ sampler: 0, source: 0 }, { sampler: 0, source: 1 }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }, { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' }],
  bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 24 }],
  buffers: [{ byteLength: 60, uri: 'data:application/octet-stream;base64,' + b64(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1])) }],
});

// ---- the network seam: /version absent, every library URL the glTF; blob: and data: (three's image path) pass through
const realFetch = globalThis.fetch;
const RealRequest = globalThis.Request;
globalThis.Request = class extends RealRequest { constructor(input: any, init?: any) { super(typeof input === 'string' && input.startsWith('/') ? 'http://page.invalid' + input : input, init); } } as any;
globalThis.fetch = (async (input: any, init?: any) => {
  const url: string = typeof input === 'string' ? input : input.url;
  if (/^(blob|data):/.test(url)) return realFetch(input, init);
  if (url.includes('/library/')) return new Response(GLB, { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
  return new Response('', { status: 404 });
}) as any;

const STUB = fileURLToPath(new URL('../stubs/texture-filter-stub.mjs', import.meta.url));
plugin({ name: 'texture-filter-stub', setup(b) {
  for (const f of ['^\\./core\\.js$', '^(\\.\\.?/)+(render/)?loadwork\\.js$', '^(\\.\\.?/)+(render/)?warmqueue\\.js$', '^(\\.\\.?/)+(render/)?materials\\.js$', '^(\\.\\.?/)+(render/)?draw_batches\\.js$'])
    stubResolve(b, new RegExp(f), () => ({ path: STUB }));
  stubResolve(b, /^\.\.\/(core|render\/warmqueue)\.js$/, (a) => (/\/vegetation\/foliage\.js$/.test(a.importer.replace(/\\/g, '/')) ? { path: STUB } : undefined));
} });

const stub: any = await import('../stubs/texture-filter-stub.mjs');
const A: any = await import('../../client/lib/assets.js');
await A.negotiationReady;
const M: any = await import('../../client/lib/render/anisotropy.js');
const SET: any = await import('../../client/lib/settings.js');   // the level is the settings table's textures.anisotropy row
const ROW = 'textures.anisotropy';
const storedRow = () => JSON.parse(localStorage.getItem('ew-settings') || '{}').set?.[ROW];
// the page reads the level once, at boot: each row stores its level and boots it. A pref that is not a level stores nothing,
// as the settings table refuses it (what an old ew-anisotropy of junk reads as: OLD below)
function bootAt(v: string | null) {
  SET.settings.set(ROW, null);
  if (v !== null && String(Number(v)) === v) SET.settings.set(ROW, Number(v));
  M.__resetForTest();
}

console.log('LEVEL — textureAnisotropy: the stored pref, capped by a caller\'s stated level and the renderer\'s maximum');
{ const J = Symbol('none');
  const rows: [string | null, unknown, number, number][] = [   // stored pref, stated cap (J: none), renderer max -> level
    [null, J, 16, 4], ...['3', '0', '32', 'abc', '', '8.5', '-8'].map((v): [string, symbol, number, number] => [v, J, 16, 4]),
    ...[1, 2, 4, 8, 16].map((v): [string, symbol, number, number] => [String(v), J, 16, v]),
    ['16', J, 8, 8], ['8', J, 0, 1],
    ['1', 16, 16, 1], ['2', 4, 16, 2], ['16', 4, 16, 4], ['16', 1, 16, 1], ['16', 16, 8, 8], ['4', 4, 0, 1], ['16', 2.5, 16, 2],
    ...[0, 0.5, -2, NaN, Infinity, '4', null].map((v): [string, unknown, number, number] => ['8', v, 16, 8]),
  ];
  const miss = rows.filter(([pref, level, max, want]) => {
    bootAt(pref);
    return M.textureAnisotropy({ getMaxAnisotropy: () => max }, level === J ? undefined : level) !== want;
  }).map(([pref, level, max, want]) => ({ pref, level: String(level), max, want }));
  check(`T ${rows.length} cases: default 4, junk prefs read as 4, each level, clamped to the maximum, floored at 1, a stated level caps the dial and never raises it (rounded down), junk stated levels ignored`, miss.length === 0, miss); }

// one fresh model per call (a new library path: the proto cache keys on it), the pref and the GPU's maximum as given
let n = 0;
async function load(pref: string | null | undefined, max = 16) {
  if (pref !== undefined) bootAt(pref);
  stub.gpu.maxAnisotropy = max;
  const from = stub.uploads.length;
  let obj: any = null, error = '';
  try { obj = await A.loadGLB(`aniso/m${n++}.glb`); } catch (e: any) { error = String(e?.stack ?? e).split('\n')[0]; }
  const up = stub.uploads.slice(from);
  const maps: any[] = [];
  obj?.traverse((o: any) => { if (o.material) for (const k of ['map', 'normalMap']) if (o.material[k]) maps.push(o.material[k]); });
  return { error, levels: up.map((u: any) => u.anisotropy), now: maps.map((t) => t.anisotropy) };
}
const all = (r: any, v: number) => r.levels.length === 2 && r.levels.every((x: number) => x === v) && r.now.length === 2 && r.now.every((x: number) => x === v);

console.log('MODEL — primeTextures sets the level on a model\'s textures before their upload');
{ const r = await load(null);
  check('A1 no level set: both textures upload at 4', all(r, 4), r);
  const c = await load('16', 8);
  check('A4 16 on a GPU that reports 8: the textures upload at 8', all(c, 8), c); }

console.log('IMAGE — the image door (a material component\'s texture, a picture) sets it before the upload too');
async function image(pref: string | null | undefined, opts: any = { srgb: true, flipY: false }) {
  if (pref !== undefined) bootAt(pref);
  stub.gpu.maxAnisotropy = 16;
  const from = stub.uploads.length;
  let tex: any = null, error = '';
  try { tex = await (globalThis as any).loadImageTexture(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n++ & 255]), opts); } catch (e: any) { error = String(e?.stack ?? e).split('\n')[0]; }
  for (let i = 0; i < 4; i++) await Promise.resolve();   // the prime queue's pump starts on a microtask
  return { error, at: stub.uploads.slice(from).map((u: any) => u.anisotropy), now: tex?.anisotropy };
}
{ const s = await image('16');
  check('I2 dial 16, a caller that states nothing (a sprite, a sky): it uploads at 1, as before the dial', s.at.join() === '1' && s.now === 1, s);
  const all16 = await image('16', { srgb: true, anisotropy: 16 });
  check('I3 dial 16, a caller that states 16 (a picture): it uploads at 16', all16.at.join() === '16' && all16.now === 16, all16);
  const one = await image('16', { srgb: true, anisotropy: 1 });
  check('C1b dial 16, the caller states 1: it uploads at 1', one.at.join() === '1' && one.now === 1, one);
  const low = await image('2', { srgb: true, anisotropy: 16 });
  check('C2 dial 2, the caller states 16: it uploads at 2 (the dial is a ceiling)', low.at.join() === '2' && low.now === 2, low); }
{ // the cache keys on the level that uploads: requests that resolve alike share one texture, others cannot
  bootAt('4'); stub.gpu.maxAnisotropy = 16;
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xc1, n++ & 255]);
  const L = (globalThis as any).loadImageTexture;
  const none = await L(bytes, { srgb: true }), t1 = await L(bytes, { srgb: true, anisotropy: 1 });
  const t4 = await L(bytes, { srgb: true, anisotropy: 4 }), t16 = await L(bytes, { srgb: true, anisotropy: 16 });
  check('C5 dial 4: unstated and a stated 1 are one texture at 1; a stated 4 and 16 are one texture at 4; the two differ',
    none === t1 && t4 === t16 && t1 !== t4 && t1.anisotropy === 1 && t4.anisotropy === 4,
    { none1: none === t1, same416: t4 === t16, levels: [none.anisotropy, t1.anisotropy, t4.anisotropy, t16.anisotropy] }); }

// the REAL vegetation.js createFlora, its atlases read through a Deno.readFile shim and loaded through the real door
console.log('VEGETATION — the grass atlases state their own level (4; the fast-shade albedo 1), under the dial');
const VEG: any = await (async () => {
  const W: any = await import('../../client/node_modules/three/build/three.webgpu.js');
  const TSL: any = await import('../../client/node_modules/three/build/three.tsl.js');
  const prev = (globalThis as any).THREE;
  (globalThis as any).THREE = { ...W, ...TSL };   // vegetation.js reads THREE (node build + TSL) at module scope, as the page gives it
  try { return await import('../../client/lib/vegetation/vegetation.js'); } finally { (globalThis as any).THREE = prev; }
})();
const GRASS = JSON.parse(await Bun.file(fileURLToPath(new URL('../../defs/flora/grass.json', import.meta.url))).text());
async function flora(fastShade: boolean, pref = '16') {
  bootAt(pref); stub.gpu.maxAnisotropy = 16;
  const g: any = globalThis, D = g.Deno;
  const saved = { readFile: D.readFile, readTextFile: D.readTextFile, fetch: g.fetch, door: g.loadImageTexture };
  const pathOf = new WeakMap<object, string>();
  const maps = new Map<string, any>();   // albedo / normal / roughness / translucency -> the texture the door returned
  D.readFile = async (p: string) => { const b = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xd0, n++ & 255]); pathOf.set(b, p); return b; };
  D.readTextFile = async () => { throw new Error('no fit data in this suite'); };
  g.fetch = async (u: any, i?: any) => (String(typeof u === 'string' ? u : u.url).endsWith('/defs') ? new Response(JSON.stringify({ flora: { grass: GRASS } })) : saved.fetch(u, i));
  g.loadImageTexture = async (bytes: any, opts: any) => { const t = await saved.door(bytes, opts); maps.set(String(pathOf.get(bytes)).split('_').pop()!.replace('.png', ''), t); return t; };
  const from = stub.uploads.length;
  let error = '';
  try { await VEG.createFlora({ species: 'grass', width: 2, depth: 2, fastShade }); } catch (e: any) { error = String(e?.stack ?? e).split('\n')[0]; }
  finally { Object.assign(D, { readFile: saved.readFile, readTextFile: saved.readTextFile }); g.fetch = saved.fetch; g.loadImageTexture = saved.door; }
  const up = stub.uploads.slice(from);
  const out: Record<string, { at: number[]; now: number }> = {};
  for (const [name, t] of maps) out[name] = { at: up.filter((u: any) => u.tex === t).map((u: any) => u.anisotropy), now: t.anisotropy };
  return { out, error };
}
const at = (r: any, name: string, v: number) => r.out[name]?.at.length === 1 && r.out[name].at[0] === v && r.out[name].now === v;
{ const r = await flora(false);
  check('V1 dial 16, full shade: the build completes, and all four atlases upload at 4 and still say 4 after it', !r.error && ['albedo', 'normal', 'roughness', 'translucency'].every((k) => at(r, k, 4)), r);
  const f = await flora(true, '2');
  check('V2 dial 2, fast shade: the build completes, the albedo uploads at 1 and still says 1, the other three at the dial\'s 2', !f.error && at(f, 'albedo', 1) && ['normal', 'roughness', 'translucency'].every((k) => at(f, k, 2)), f); }

// KTX2Loader's parse needs a transcoder worker bun has not: the row answers it with a CompressedTexture
console.log('KTX2 — a compressed image takes its level before the upload too');
{ const K: any = await import('../../client/node_modules/three/examples/jsm/loaders/KTX2Loader.js');
  const T: any = await import('../../client/node_modules/three/build/three.webgpu.js');
  const real = K.KTX2Loader.prototype.parse; let parsed = 0;
  K.KTX2Loader.prototype.parse = function (_b: any, res: any) { parsed++; res(new T.CompressedTexture([{ data: new Uint8Array(16), width: 4, height: 4 }], 4, 4)); };
  bootAt('16'); stub.gpu.maxAnisotropy = 16;
  const from = stub.uploads.length;
  const magic = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
  let err = '', t1: any = null, td: any = null;
  try { t1 = await (globalThis as any).loadImageTexture(new Uint8Array([...magic, 1]), { anisotropy: 16 }); td = await (globalThis as any).loadImageTexture(new Uint8Array([...magic, 2]), {}); } catch (e: any) { err = String(e?.stack ?? e).slice(0, 300); }
  for (let i = 0; i < 4; i++) await Promise.resolve();
  K.KTX2Loader.prototype.parse = real;
  const up = stub.uploads.slice(from);
  check('K1 the KTX2 branch, dial 16: a stated 16 uploads at 16, an unstated one at 1', parsed === 2 && up.find((u: any) => u.tex === t1)?.anisotropy === 16 && up.find((u: any) => u.tex === td)?.anisotropy === 1, { parsed, err, up: up.map((u: any) => u.anisotropy) }); }

console.log('PREF — setAnisotropy, an old ew-anisotropy, storage that throws, and the level read once at boot');
{ bootAt(null);
  M.setAnisotropy(8);
  for (const bad of [3, 0, 32, 'x', NaN]) M.setAnisotropy(bad);
  check('M2 setAnisotropy(8) stores 8 in the settings row and storedAnisotropy() reads it back; 3, 0, 32, "x", NaN after it store nothing', storedRow() === 8 && M.storedAnisotropy() === 8, storedRow());
  // #449's own key, ew-anisotropy, is the row's old key: a browser that set it before the settings table keeps its level
  const fake = (m: Record<string, string>) => ({ getItem: (k: string) => m[k] ?? null, setItem: (k: string, v: string) => { m[k] = v; } });
  const old = (raw: string) => SET.makeSettings({ store: fake({ 'ew-anisotropy': raw }) }).get(ROW);
  const OLD: [string, number][] = [['8', 8], ['16', 16], ['1', 1], ...['3', '0', '32', 'abc', '', '8.5', '-8'].map((v): [string, number] => [v, 4])];
  const missOld = OLD.filter(([raw, want]) => old(raw) !== want).map(([raw, want]) => ({ raw, want, got: old(raw) }));
  check(`OLD ${OLD.length} old ew-anisotropy values: a level carries over into the settings row, junk reads as 4`, missOld.length === 0, missOld);
  let threw = false, got: unknown;
  try { const S = SET.makeSettings({ store: { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } } }); got = S.get(ROW); S.set(ROW, 8); } catch { threw = true; }
  check('M3 storage that throws (site data blocked): the row reads 4, and saving does not throw', !threw && got === 4, { threw, got }); }
{ bootAt('8');
  const pic = { srgb: true, anisotropy: 16 };
  const before = await load(undefined), img = await image(undefined, pic);
  M.setAnisotropy(16);
  const after = await load(undefined), img2 = await image(undefined, pic);
  check('R1 booted at 8, the dial set to 16 mid-session: a new model and a new picture still upload at 8, and 16 is what is stored',
    all(before, 8) && all(after, 8) && img.at.join() === '8' && img2.at.join() === '8' && M.storedAnisotropy() === 16,
    { before: before.levels, after: after.levels, img: img.at, img2: img2.at, stored: M.storedAnisotropy() }); }

// every texture level the client writes goes through the dial: a fixed level anywhere in client/lib is a texture the
// viewer's ceiling cannot reach (the XR panels, signs, pointer and ring icons each had a fixed 4; an HTMLMesh a vendored 16)
console.log('EVERY SITE — each anisotropy the client writes is textureAnisotropy\'s, or a level the loader took from it');
{ const { Glob } = await import('bun');
  const root = fileURLToPath(new URL('../../client/lib/', import.meta.url));
  const loaderOwn = new Set(['assets.js:t.anisotropy = aniso;', 'assets.js:tex.anisotropy = level;']);   // primeTextures, queueTexturePrime: computed by textureAnisotropy above them
  const fixed: string[] = []; let sites = 0;
  for await (const f of new Glob('**/*.js').scan(root)) {
    const src = await Bun.file(root + f).text();
    for (const m of src.matchAll(/[\w.]+\.anisotropy\s*=\s*[^;\n]+;?/g)) {
      sites++;
      if (!/=\s*textureAnisotropy\(/.test(m[0]) && !loaderOwn.has(`${f.split('/').pop()}:${m[0].trim()}`)) fixed.push(`${f}: ${m[0]}`);
    }
  }
  const htmlMeshes: string[] = [];
  for await (const f of new Glob('**/*.js').scan(root)) {
    const src = await Bun.file(root + f).text();
    for (const m of src.matchAll(/new HTMLMesh\([^\n]*\n(?:[^\n]*\n){0,8}/g)) if (!/prepareQuadMaterial\(/.test(m[0])) htmlMeshes.push(f);
  }
  const dq = await Bun.file(root + 'xr/domquad.js').text();
  const prep = /export const prepareQuadMaterial[\s\S]{0,200}?map\.anisotropy = textureAnisotropy\(/.test(dq);
  check(`X1 ${sites} anisotropy writes in client/lib: none is a fixed level, and every HTMLMesh passes prepareQuadMaterial, which caps its vendored 16`,
    sites >= 9 && fixed.length === 0 && htmlMeshes.length === 0 && prep, { sites, fixed, htmlMeshes, prep }); }

S.done();

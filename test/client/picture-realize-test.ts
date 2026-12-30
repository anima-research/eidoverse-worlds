// picture-realize-test — client/lib/realize/pictures.js without a browser (happy-dom + the guard-label stubs; a quad hung
// on a real page, by a create's bag replay, is batch2-probe's PIC rows):
//   U the Inspector's upload sends the file through the image door and refuses an answer outside the image store;
//   7 a quad disposes only a texture it owns; 8 a held load against a changed intent; 9 a picture before its thing
//   spawns; 10 a picture's anisotropy.
// (Its rows 0–6 tested the World panel's html picture editor and its status line, retired with the scene tab, #543.)
//
//   bun test/client/picture-realize-test.ts
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { suite } from '../gate/suite.ts';
import { tryUntil, until } from '../gate/wait.ts';

const here = (p: string) => join(dirname(fileURLToPath(import.meta.url)), p);
const S = suite("picture-realize");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

plugin({ name: 'picture-realize-stubs', setup(b) {
  for (const m of ['core', 'base', 'assets', 'world', 'edit/inspect', '(ui/)?ui', 'render/materials'])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: here('../stubs/guard-label-stub.mjs') }));
} });

import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();

const stub: any = await import('../stubs/guard-label-stub.mjs');
const pics: any = await import('../../client/lib/realize/pictures.js');

console.log('\nU. the Inspector\'s upload (ported from the html editor\'s U1/U2, #543: the door itself is image-upload\'s)');
{
  const upload = stub.handlers.find(([type]: [string]) => type === 'picture')?.[1];
  check('(setup) pictures.js registered the Inspector\'s picture handler', typeof upload === 'function');
  const realFetch = globalThis.fetch, realClick = HTMLInputElement.prototype.click, asked: string[] = [];
  let answer = { path: 'store/images/00112233aabbccdd.png' }, picked = '';
  (globalThis as any).fetch = async (url: string, init: any) => { asked.push(`${init?.method} ${url}`); return { ok: true, json: async () => answer, text: async () => '' }; };
  // the file dialog: a picked file, as the browser hands it to the input's change
  HTMLInputElement.prototype.click = function (this: HTMLInputElement) { if (this.type !== 'file') return realClick.call(this);
    Object.defineProperty(this, 'files', { configurable: true, value: [new File([new Uint8Array([137, 80, 78, 71])], picked, { type: 'image/png' })] }); (this as any).onchange?.(); };
  const pick = async (name: string) => { picked = name; const c = stub.commits.length, t = stub.toasts.length; upload('console', null, 'upload', undefined, {});
    await tryUntil('the upload settles', () => (stub.commits.length > c || stub.toasts.length > t ? true : null), { ms: 2000 });
    return { commit: stub.commits.slice(c), toast: stub.toasts.slice(t) }; };
  try {
    const one = await pick('red square.png');
    check('U1 a file picked goes to the image door, named, and picture.src takes the store path it returned',
      asked[0] === `POST /upload?${new URLSearchParams({ as: 'image', name: 'red square.png' })}` && one.commit.length === 1 && one.commit[0][0] === 'console' && one.commit[0][1] === 'picture.src' && one.commit[0][2] === answer.path,
      JSON.stringify({ asked, one }));
    answer = { path: 'store/audio/00112233aabbccdd.wav' };
    const two = await pick('not a picture.png');
    check('U2 a door answer outside the image store is refused, never set', two.commit.length === 0 && /unexpected path/.test(two.toast.join(' ')), JSON.stringify(two));
  } finally { (globalThis as any).fetch = realFetch; HTMLInputElement.prototype.click = realClick; }
}

console.log('\n7. a quad frees a link\'s texture, never a store file\'s (#565)');
{
  Object.assign(stub.THREE, { PlaneGeometry: class { translate() {} dispose() {} }, MeshStandardMaterial: class { dispose() {} } });
  const texOf = (owned: boolean) => { const t: any = { userData: owned ? { owned: true } : {}, disposed: 0, dispose() { this.disposed++; } }; return t; };
  const link = texOf(true), store = texOf(false);
  pics._quadOf({ width: 1 }, 1, link).userData.dispose();
  pics._quadOf({ width: 1 }, 1, store).userData.dispose();
  check('a link\'s (owned) texture is disposed with its quad', link.disposed === 1, `disposed=${link.disposed}`);
  check('a store file\'s (cached) texture is left to the cache', store.disposed === 0, `disposed=${store.disposed}`);
}


console.log('\n8. held image loads against a changed intent (ported from picture-race-probe 12-06)');
// Mica, #186 blocker 1: a load that outlives its intent installs nothing. Each leg holds the load, changes the intent,
// releases it, and reads the quad once the load has settled (installed, or refused), never after a sleep.
// enough of three for pictures.js quadOf: a group that holds a quad, meshes that carry a material, and a world scale
class Node {
  children: any[] = []; userData: any = {}; parent: any = null; name = ''; position = { z: 0 }; rotation = { y: 0 }; scale = { setScalar() {} };
  add(...kids: any[]) { for (const k of kids) { k.parent?.remove(k); this.children.push(k); k.parent = this; } return this; }
  remove(k: any) { this.children = this.children.filter((c) => c !== k); k.parent = null; return this; }
  traverse(f: (o: any) => void) { f(this); for (const k of this.children) k.traverse(f); }
  getWorldScale(v: any) { v.x = v.y = v.z = 1; return v; }
}
class Mesh extends Node { isMesh = true; constructor(public geometry: any, public material: any) { super(); } }
class Material { constructor(o: any = {}) { Object.assign(this, o); } dispose() {} }
Object.assign(stub.THREE, { Group: Node, Mesh, PlaneGeometry: class { translate() {} dispose() {} }, MeshBasicMaterial: class extends Material {}, MeshStandardMaterial: class extends Material {} });

// the held loads: every load waits for its leg to let it go; its texture says whether it was installed or disposed
// (a src in `cached` comes back as the asset cache's texture, unowned: a refused one is left alone, so its load is
// settled once hang has run, a macrotask after the release)
type Load = { src: string; tex: any; ran: boolean; release: () => void };
const loads: Load[] = [], cached = new Set<string>();
(globalThis as any).Deno = { readFileSync: (src: string) => src };
(globalThis as any).loadImageTexture = (src: string) => new Promise((res) => {
  const tex = { src, image: { width: 4, height: 2 }, userData: cached.has(src) ? {} : { owned: true }, disposed: false, dispose() { this.disposed = true; } };
  const l: Load = { src, tex, ran: false, release: () => { res(tex); setTimeout(() => { l.ran = true; }, 0); } }; loads.push(l);
});

const comp = (id: string, data: unknown) => stub.bus.emit('comp', { id, type: 'picture', data });
const spawn = (id: string) => { const r = new Node(); stub.entities.set(id, r); stub.bus.emit('entity', { id, kind: 'spawn' }); return r; };
const remove = (id: string) => { stub.entities.delete(id); stub.bus.emit('entity', { id, kind: 'remove' }); };
const quadsOn = (r: any) => { let n = 0; r.traverse((o: any) => { if (o.userData?.pictureQuad) n++; }); return n; };
const mapOf = (id: string) => matOf(id)?.map?.src ?? null;
const textured = (r: any) => { let n = 0; r.traverse((o: any) => { if (o.isMesh && o.material?.map) n++; }); return n; };
const matOf = (id: string) => { let m: any = null; pics._hung.get(id)?.quad?.traverse((o: any) => { if (o.isMesh && !m) m = o.material; }); return m; };
let litScene: any = null;   // F's material (lit: scene, the default), for P2
const shown = (id: string, r: any) => ({ hung: pics._hung.has(id), map: mapOf(id), quads: quadsOn(r), textured: textured(r) });
/** The next load of `src` to start: a leg asserts its hold engaged before it changes the intent. */
const held = (src: string, after = 0) => until(`a load of ${src} in flight`, () => loads.slice(after).find((l) => l.src === src), { ms: 2000 });
/** A released load, settled: installed (its texture is a quad's map) or refused (disposed). */
const settled = (l: Load) => until(`the load of ${l.src} settled`, () => l.tex.disposed || (!l.tex.userData.owned && l.ran) || [...pics._hung.values()].some((h: any) => { let on = false; h.quad.traverse((o: any) => { if (o.material?.map === l.tex) on = true; }); return on; }), { ms: 2000 });
const IMG = (k: string) => `store/images/${k.padEnd(16, '0')}.png`;

try {
{ // B
  const r = spawn('easel'), n = loads.length; cached.add(IMG('b1'));   // the older is a store file's, from the cache
  comp('easel', { src: IMG('b1'), description: 'a held image' }); const older = await held(IMG('b1'), n);
  comp('easel', { src: IMG('b2'), description: 'a held image' }); const newer = await held(IMG('b2'), n);
  newer.release(); await settled(newer);
  check('B1 the newer picture hangs while the older load is still held', mapOf('easel') === IMG('b2') && quadsOn(r) === 1, shown('easel', r));
  older.release(); await settled(older);
  check('B2 the older load (the cache\'s texture), released late, does not overwrite it and is left to the cache', !older.tex.disposed && mapOf('easel') === IMG('b2') && quadsOn(r) === 1, shown('easel', r));
  remove('easel');
}
{ // W: its width dragged while it loads, and after: the image isn't asked for again, and the picture never goes back to its empty plate
  const r = spawn('easel'), n = loads.length, wide = (width: number) => comp('easel', { src: IMG('w'), width, description: 'a held image' });
  wide(1); const l = await held(IMG('w'), n); wide(2); wide(3); l.release(); await settled(l);
  const landed = [pics._hung.get('easel')?.picture.width, mapOf('easel')], quad = pics._hung.get('easel')?.quad; wide(4);
  check('W1 a picture dragged wider keeps its image: one load, and the width it ends on', loads.length === n + 1 && landed[0] === 3 && landed[1] === IMG('w') && pics._hung.get('easel')?.quad === quad && pics._hung.get('easel')?.picture.width === 4 && textured(r) === 2, JSON.stringify([loads.length - n, landed, shown('easel', r)]));
  remove('easel');
}
{ // C
  const r = spawn('easel'), n = loads.length;
  comp('easel', { src: IMG('c'), description: 'a held image' }); const l = await held(IMG('c'), n);
  remove('easel');
  l.release(); await settled(l);
  // (the removed subtree is discarded with its empty plate: models.js; what must not happen is the image landing on it,
  // or the picture waiting to come back: the id spawned again is another thing, with nothing authored on it)
  const again = spawn('easel'), back = pics._hung.has('easel') || quadsOn(again) > 0; remove('easel');
  check('C1 a load released after the thing left installs nothing and keeps nothing', l.tex.disposed && !back && !pics._hung.has('easel') && textured(r) === 0, { ...shown('easel', r), back });
}
{ // E
  const r = spawn('easel'), n = loads.length;
  comp('easel', { src: IMG('e'), description: 'a held image' }); const l = await held(IMG('e'), n);
  stub.bus.emit('world-reset', {});
  l.release(); await settled(l);
  check('E1 a load released after a world reset installs nothing', l.tex.disposed && !pics._hung.has('easel') && quadsOn(r) === 0, shown('easel', r));
  remove('easel');
}
{ // F
  const r = spawn('easel'), n = loads.length;
  comp('easel', { src: IMG('f'), description: 'a held image' }); const l = await held(IMG('f'), n);
  const plate = quadsOn(r) === 1 && !mapOf('easel');   // the empty plate is up on the thing while its image loads
  l.release(); await settled(l);
  check('F1 the empty plate hangs while the image loads, and the image then hangs: the happy path is untouched', plate && !l.tex.disposed && mapOf('easel') === IMG('f') && quadsOn(r) === 1, shown('easel', r));
  litScene = matOf('easel');
  comp('easel', null);
  check('F2 data:null takes the hung quad down', !pics._hung.has('easel') && quadsOn(r) === 0, shown('easel', r));
  remove('easel');
}
{ // G
  spawn('easel'); const n = loads.length;
  comp('easel', { src: IMG('g'), description: 'a held image' }); const first = await held(IMG('g'), n);
  stub.bus.emit('entity', { id: 'easel', kind: 'demote' });
  const r = spawn('easel');   // promoted: the same thing, still present and its picture still authored, realized afresh (models.js realizeModel)
  const second = await held(IMG('g'), loads.indexOf(first) + 1);
  first.release(); await settled(first);
  second.release(); await settled(second);
  check('G1 demote + promote under a held load: the still-authored picture rehangs, once, from the second load (the first is disposed)', mapOf('easel') === IMG('g') && quadsOn(r) === 1 && first.tex.disposed && !second.tex.disposed, { ...shown('easel', r), first: first.tex.disposed ? 'refused' : 'installed', second: second.tex.disposed ? 'refused' : 'installed' });
}
{ // H: one row per clause of hang's guard (pictures.js hang: current(id, rev) || the root || the plate): on the bus every
  // change moves two of them, so each leg stages one, alone
  const r = spawn('easel'), n = loads.length;
  comp('easel', { src: IMG('h1'), description: 'a held image' }); const l = await held(IMG('h1'), n);
  stub.entities.delete('easel'); comp('easel', { src: IMG('h1b'), description: 'a newer image' }); stub.entities.set('easel', r);   // a newer intent while the thing is out of the map: only the revision moves
  l.release(); await settled(l);
  check('H1 a newer intent (the revision alone moved) refuses the held load', l.tex.disposed && textured(r) === 0, shown('easel', r));
  remove('easel');
}
{
  const r = spawn('easel'), n = loads.length;
  comp('easel', { src: IMG('h2'), description: 'a held image' }); const l = await held(IMG('h2'), n);
  const other = new Node(); stub.entities.set('easel', other);   // another root under the id, before its spawn is announced: only the root moves
  l.release(); await settled(l);
  check('H2 another root under the id (the root alone moved) refuses the held load', l.tex.disposed && textured(r) === 0 && textured(other) === 0, shown('easel', r));
  remove('easel');
}
{
  const r = spawn('easel'), n = loads.length;
  comp('easel', { src: IMG('h3'), description: 'a held image' }); const l = await held(IMG('h3'), n);
  const plate = pics._hung.get('easel'); pics._hung.set('easel', { ...plate, quad: new Node() });   // another plate hung: only the plate moves
  l.release(); await settled(l);
  check('H3 another plate hung (the plate alone moved) refuses the held load', l.tex.disposed && textured(r) === 0, shown('easel', r));
  pics._hung.delete('easel'); remove('easel');
}
} catch (e) {   // a load that never started (a leg's wait threw) is a failed row, named, not a crash
  check('8. the legs ran to their end', false, String((e as Error)?.message ?? e));
}

try {
console.log('\n9. a picture set before its thing spawns (ported from batch2-probe PIC2/PIC4, 12-07)');
{ // here no bag replay follows the spawn, so only pictures.js's pending can hang it
  const n = loads.length;
  comp('lamp', { src: IMG('p'), lit: 'self', description: 'a self-lit picture, set before its thing' });
  const early = pics._hung.has('lamp');
  const r = spawn('lamp');
  const l = await tryUntil('the lamp\'s load in flight', () => loads.slice(n).find((x) => x.src === IMG('p')), { ms: 2000 });
  l?.release(); if (l) await settled(l);
  check('P1 a picture set before its thing spawns waits, and hangs at the spawn: one quad carrying its image', !early && mapOf('lamp') === IMG('p') && quadsOn(r) === 1, { early, ...shown('lamp', r) });
  const self = matOf('lamp');
  check('P2 lit "self" is a basic material (unlit, the image as it is); lit "scene" a standard one',
    self instanceof stub.THREE.MeshBasicMaterial && litScene instanceof stub.THREE.MeshStandardMaterial, { self: self?.constructor?.name, color: self?.color, scene: litScene?.constructor?.name });
  comp('lamp', null); remove('lamp');
}
} catch (e) {
  check('9. the pending leg ran to its end', false, String((e as Error)?.message ?? e));
}

console.log('\n10. a picture takes the viewer\'s anisotropy, a library file and a link alike (render/anisotropy.js)');
{
  const { settings } = await import('../../client/lib/settings.js');   // the dial is the settings table's textures.anisotropy row
  settings.set('textures.anisotropy', 8);
  (await import('../../client/lib/render/anisotropy.js')).__resetForTest();
  const g: any = globalThis;
  const saved = { door: g.loadImageTexture, Deno: g.Deno, Image: g.Image, bitmap: g.createImageBitmap, make: document.createElement.bind(document), CT: stub.THREE.CanvasTexture };
  const asked: any[] = [];
  g.loadImageTexture = async (_b: unknown, opts: any) => { asked.push(opts); return { anisotropy: 1 }; };
  g.Deno = { ...(g.Deno ?? {}), readFileSync: () => new Uint8Array(8) };
  g.Image = class { onload: any; set src(_u: string) { queueMicrotask(() => this.onload()); } };
  g.createImageBitmap = async () => ({ width: 4, height: 4, close() {} });
  (document as any).createElement = (t: string) => (t === 'canvas' ? { getContext: () => ({ drawImage() {} }) } : saved.make(t));
  stub.THREE.CanvasTexture = class { userData: any = {}; anisotropy = 1; };
  let link: any = null, err = '';
  try { await pics.imageTexture('store/images/0123456789abcdef.png', true); link = await pics.imageTexture('https://example.com/a.png', true); } catch (e: any) { err = String(e); }
  Object.assign(g, { loadImageTexture: saved.door, Deno: saved.Deno, Image: saved.Image, createImageBitmap: saved.bitmap });
  (document as any).createElement = saved.make; stub.THREE.CanvasTexture = saved.CT;
  settings.set('textures.anisotropy', null); (await import('../../client/lib/render/anisotropy.js')).__resetForTest();
  check('A1 a library picture asks the image door for up to 16, and a link\'s texture is set to the booted 8 before its upload',
    !err && asked.length === 1 && asked[0]?.anisotropy === 16 && link?.anisotropy === 8, { err, asked, link: link?.anisotropy });
}

console.log('\n11. promote replay (entity: spawn + comp) does not double-load, and demote cleans up owned CanvasTextures + quads');
{
  const matReal: any = await import('../../client/lib/realize/material.js');
  // 11a: pictures.js demote detaches quad from old root, and spawn + immediate comp replay triggers 1 load (not 2)
  {
    const r1 = spawn('frame'), n0 = loads.length;
    comp('frame', { src: IMG('p1'), description: 'promote test' });
    const l1 = await held(IMG('p1'), n0); l1.release(); await settled(l1);
    stub.bus.emit('entity', { id: 'frame', kind: 'demote' });
    const oldRootCleared = quadsOn(r1) === 0 && l1.tex.disposed;
    const n1 = loads.length;
    const r2 = spawn('frame');
    comp('frame', { src: IMG('p1'), description: 'promote test' });
    const l2 = await held(IMG('p1'), n1); l2.release(); await settled(l2);
    check('11a picture demote detaches quad from old root and spawn + comp replay starts one load, not two',
      oldRootCleared && loads.length === n1 + 1 && mapOf('frame') === IMG('p1') && quadsOn(r2) === 1,
      JSON.stringify({ oldRootCleared, newLoads: loads.length - n1, quads: quadsOn(r2) }));
    remove('frame');
  }

  // 11b: material.js owned CanvasTexture disposal on demote + no double-load on spawn + comp replay + stale completion disposal
  {
    const makeHost = () => {
      const root = new Node();
      const mat: any = {
        disposed: 0,
        dispose() { this.disposed++; },
        clone() { return { ...this, disposed: 0, dispose() { this.disposed++; } }; },
      };
      const screen = new Mesh(null, mat); screen.name = 'Screen';
      root.add(screen);
      return { root, screen, orig: mat };
    };
    const mComp = (id: string, data: unknown) => stub.bus.emit('comp', { id, type: 'material', data });
    const h1 = makeHost(); stub.entities.set('tv', h1.root); stub.bus.emit('entity', { id: 'tv', kind: 'spawn' });
    const n0 = loads.length;
    mComp('tv', { node: 'Screen', texture: IMG('m1'), description: 'screen' });
    const l1 = await held(IMG('m1'), n0); l1.release();
    await until('tv wears m1', () => matReal._worn.has('tv'), { ms: 2000 });
    const clone1 = h1.screen.material;

    // demote must restore original material, dispose clone, and dispose owned texture
    stub.bus.emit('entity', { id: 'tv', kind: 'demote' });
    const demoteClean = h1.screen.material === h1.orig && clone1.disposed === 1 && l1.tex.disposed;

    // promote: spawn immediately followed by comp replay (as models.js emitCompBag does) must start ONE load
    const h2 = makeHost(); stub.entities.set('tv', h2.root);
    const n1 = loads.length;
    stub.bus.emit('entity', { id: 'tv', kind: 'spawn' });
    mComp('tv', { node: 'Screen', texture: IMG('m1'), description: 'screen' });
    const l2 = await held(IMG('m1'), n1); l2.release();
    await until('tv re-wears m1', () => matReal._worn.has('tv'), { ms: 2000 });
    check('11b material demote restores original & disposes owned texture; spawn + comp replay starts one load',
      demoteClean && loads.length === n1 + 1 && !l2.tex.disposed && h2.screen.material?.map === l2.tex,
      JSON.stringify({ demoteClean, newLoads: loads.length - n1, l2Disposed: l2.tex.disposed }));

    // stale in-flight load released after remove must dispose its owned texture
    const n2 = loads.length;
    mComp('tv', { node: 'Screen', texture: IMG('m2'), description: 'screen 2' });
    const l3 = await held(IMG('m2'), n2);
    stub.entities.delete('tv'); stub.bus.emit('entity', { id: 'tv', kind: 'remove' });
    l3.release();
    await until('stale material texture disposed', () => l3.tex.disposed, { ms: 2000 });
    check('11c stale material load released after remove disposes its owned texture',
      l3.tex.disposed && l2.tex.disposed && !matReal._worn.has('tv'),
      JSON.stringify({ l3Disposed: l3.tex.disposed, l2Disposed: l2.tex.disposed, worn: matReal._worn.has('tv') }));
  }
}

S.done();

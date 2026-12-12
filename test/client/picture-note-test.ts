// picture-note-test — the editor block's status line has a lifecycle, and
// this pins it without a browser (happy-dom + the guard-label stubs; a quad
// hung on a real page, by a create's bag replay, is batch2-probe's PIC rows).
//
//   bun test/client/picture-note-test.ts
//
// A line is about ONE entity and ONE bag (Mica, #191 round 2):
//   1. it survives a repaint (the round-1 fix; nothing here may undo it);
//   2. it survives a demote/promote — the SAME entity leaving and re-entering
//      residency (`entity` kind 'demote' then 'spawn');
//   3. it does NOT survive a true remove: a later spawn under the same id is
//      another thing and opens with no line;
//   4. a picture echo that disagrees with the bag the line was about retires
//      it (someone else's hand moved the world past it);
//   5. an echo that AGREES keeps it — the hang's own echo, a repeat of it, or
//      the null echo after `take down`.
// Also here: 6 an update keeps the fields the block doesn't show; 6b the
// description's cap is normalizePicture's; 7 a quad disposes only a texture it owns;
// 8 a held load against a changed intent; 9 a picture before its thing spawns.
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { suite } from '../gate/suite.ts';
import { tryUntil, until } from '../gate/wait.ts';

const here = (p: string) => join(dirname(fileURLToPath(import.meta.url)), p);
const S = suite("picture-note");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

plugin({ name: 'picture-note-stubs', setup(b) {
  for (const m of ['core', 'base', 'assets', 'world', 'edit/inspect', '(ui/)?ui'])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: here('../stubs/guard-label-stub.mjs') }));
} });

import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();

const stub: any = await import('../stubs/guard-label-stub.mjs');
const pics: any = await import('../../client/lib/realize/pictures.js');
const editor = stub.editors[0];
check('pictures.js registered its editor', typeof editor === 'function');

// a placed, unguarded model with one named part (the block offers itself only there)
const part = { isMesh: true, name: 'screenplane', material: {} };
const model = { userData: {}, traverse(f: (c: unknown) => void) { f(this); f(part); } };
stub.entities.set('console', model);
stub.entityMeta.set('console', { actor: 'ra', kind: 'model', ts: 1 });
stub.comps.set('console', {});
const committed: any[] = [];
const ctx = () => ({ id: 'console', obj: model, meta: stub.entityMeta.get('console'), bag: stub.bagOf('console'), commit: (v: string, a: unknown) => committed.push([v, a]), esc: (t: string) => t });
const host = document.createElement('div'); document.body.appendChild(host);
/** the scene panel's repaint: a fresh block from a fresh render */
const paint = () => { const r = editor(ctx()); host.innerHTML = r.html; r.wire(host); return host.querySelector('[data-pe="msg"]')?.textContent ?? ''; };
const q = (k: string) => host.querySelector(`[data-pe="${k}"]`) as any;
/** the world moving: comps first, then the echo, as world.js does */
const echo = (data: unknown) => { const bag = stub.bagOf('console'); if (data == null) delete bag.picture; else bag.picture = data; stub.bus.emit('comp', { id: 'console', type: 'picture', data }); };
const refuse = () => { q('src').value = 'http://example.com/x.png'; q('hang').click(); return q('msg').textContent; };

// first, before any hang has run (a hang on these stubs throws, unawaited, and the first wait would print it)
console.log('\n0. the upload button (ported from picture-editor-probe B, 12-06: the door itself is image-upload\'s)');
{
  const realFetch = globalThis.fetch, asked: string[] = [];
  let answer = { path: 'store/images/00112233aabbccdd.png' };
  (globalThis as any).fetch = async (url: string, init: any) => { asked.push(`${init?.method} ${url}`); return { ok: true, json: async () => answer, text: async () => '' }; };
  const pick = async (name: string) => {
    paint();
    const file = q('file');
    Object.defineProperty(file, 'files', { configurable: true, value: [new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' })] });
    file.dispatchEvent(new Event('change'));
    return tryUntil('the upload line settles', () => (/in the store|failed/.test(q('msg').textContent) ? q('msg').textContent : null), { ms: 2000 });
  };
  try {
    const said = await pick('red square.png');
    check('U1 a file picked goes to the image door, named, and src takes the store path it returned', asked[0] === `POST /upload?${new URLSearchParams({ as: 'image', name: 'red square.png' })}` && q('src').value === answer.path && /in the store as 00112233aabbccdd\.png/.test(said ?? ''),
      JSON.stringify({ asked, src: q('src').value, said }));
    answer = { path: 'store/audio/00112233aabbccdd.wav' };
    const refused = await pick('not a picture.png');
    check('U2 a door answer outside the image store is refused, not put in src', /upload failed: .*unexpected path/.test(refused ?? '') && q('src').value !== answer.path, JSON.stringify({ src: q('src').value, said: refused }));
  } finally { (globalThis as any).fetch = realFetch; }
}

console.log('\n1. a line survives a repaint');
paint();
check('an http link is refused in the block', /only https/.test(refuse()));
check('…and the line is still there after a repaint', /only https/.test(paint()));

console.log('\n2. …and a demote/promote (same entity)');
stub.bus.emit('entity', { id: 'console', kind: 'demote' });
stub.bus.emit('entity', { id: 'console', kind: 'spawn' });
check('after demote + promote the line is still there', /only https/.test(paint()));

console.log('\n3. …but not a remove');
stub.bus.emit('entity', { id: 'console', kind: 'remove' });
check('after a remove the next block has no line', paint() === '', JSON.stringify(paint()));

console.log('\n4. a disagreeing echo retires the line');
paint(); refuse();
check('the refusal is back (about: no picture)', /only https/.test(paint()));
echo({ src: 'store/images/0123456789abcdef.png', description: 'someone else hung this' });
check('someone else hangs a picture: the line is gone', paint() === '', JSON.stringify(paint()));

console.log('\n5. an agreeing echo keeps it');
committed.length = 0;
q('src').value = 'store/images/fedcba9876543210.png'; q('description').value = 'mine'; q('hang').click();
const mine = committed[0]?.[1];
check('hang commits one picture, the form\'s, and says so', committed.length === 1 && committed[0][0] === 'picture' && /^hung$/.test(q('msg').textContent)
  && JSON.stringify(mine) === JSON.stringify({ src: 'store/images/fedcba9876543210.png', width: 1, lit: 'scene', description: 'mine' }), JSON.stringify(committed));
echo({ ...mine });
check('the hang\'s own echo keeps "hung" through the repaint', /^hung$/.test(paint()));
const { width: _w, lit: _l, ...bare } = mine;
echo(bare);
check('…a repeat that leaves the defaults unsaid still agrees', /^hung$/.test(paint()));
echo({ ...mine, description: 'changed by another hand' });
check('…an echo that changed the description retires it', paint() === '', JSON.stringify(paint()));
committed.length = 0; q('down').click();
check('take down commits null and says so', JSON.stringify(committed) === '[["picture",null]]' && /taken down/.test(q('msg').textContent), JSON.stringify(committed));
echo(null);
check('the null echo agrees: "taken down" survives the repaint', /taken down/.test(paint()));
echo({ src: 'store/images/0123456789abcdef.png' });
check('a later hang by someone else retires "taken down"', paint() === '', JSON.stringify(paint()));

console.log('\n6. update keeps what the block doesn\'t show');
echo({ src: 'store/images/0123456789abcdef.png', width: 4, lit: 'scene', description: 'four metres wide' });
paint(); committed.length = 0;
q('description').value = 'four metres wide, still'; q('hang').click();
const kept = committed.at(-1)?.[1];
check('updating a hung picture keeps its stored width', (kept?.data ?? kept)?.width === 4, JSON.stringify(committed));

console.log('\n6b. the description\'s cap is normalizePicture\'s, in graphemes, never the browser\'s (bot #333 111)');
paint(); committed.length = 0;
check('the description field carries no maxlength (a browser would cut a paste in UTF-16 units)', !q('description').hasAttribute('maxlength'), q('description').outerHTML.slice(0, 80));
q('src').value = 'store/images/0123456789abcdef.png'; q('description').value = '🖼'.repeat(150); q('hang').click();
check('150 emoji (within 200 graphemes) hang whole', committed.length === 1 && [...new Intl.Segmenter().segment(committed[0][1]?.description ?? '')].length === 150, JSON.stringify(committed[0]?.[1]?.description?.length));
committed.length = 0; q('description').value = 'x'.repeat(201); q('hang').click();
check('201 characters are refused, not cut', committed.length === 0 && /200/.test(q('msg').textContent), q('msg').textContent);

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
  localStorage.setItem('ew-anisotropy', '8');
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
  localStorage.removeItem('ew-anisotropy'); (await import('../../client/lib/render/anisotropy.js')).__resetForTest();
  check('A1 a library picture asks the image door for up to 16, and a link\'s texture is set to the booted 8 before its upload',
    !err && asked.length === 1 && asked[0]?.anisotropy === 16 && link?.anisotropy === 8, { err, asked, link: link?.anisotropy });
}

S.done();

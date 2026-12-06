// picture-race-test — pictures.js under HELD image loads (Mica, #186 review, blocker 1), without a browser. The bag in the
// fold is the authority and a load only realizes it, so a load that outlives its intent must install nothing. Each leg
// holds the image load (loadImageTexture answers only when the leg releases it), changes the intent while it is held,
// releases it, and reads the thing's quad:
//   A. picture removed (data:null) under a held load: nothing installs;
//   B. replaced under a held load: the newer picture hangs, and the older load, released late, doesn't overwrite it;
//   C. the thing removed under a held load: nothing installs, nothing kept;
//   D. the thing removed and its id re-realized (a new subtree) under a held load: nothing lands on the new one;
//   E. a world reset under a held load: nothing installs;
//   F. an unheld load still hangs (only a STALE load is refused);
//   G. demote + promote with the thing present, under a held load: the still-authored picture rehangs.
// A refused load disposes the texture it made (pictures.js hang: the texture is the load's own), so "installs nothing"
// is read once that has happened, never after a sleep. Ported from picture-race-probe (12-06), which drove these legs
// through a real page and a 40 MB model and ran past 600 s; the browser's own half (a quad drawn with its map) is
// batch2-probe's PIC rows.
//   bun test/client/picture-race-test.ts
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { suite } from '../gate/suite.ts';
import { until } from '../gate/wait.ts';

const here = (p: string) => join(dirname(fileURLToPath(import.meta.url)), p);
const S = suite('picture-race');
plugin({ name: 'picture-race-stubs', setup(b) {
  for (const m of ['core', 'base', 'assets', 'world', 'edit/inspect', '(ui/)?ui'])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: here('../stubs/guard-label-stub.mjs') }));
} });
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();

const stub: any = await import('../stubs/guard-label-stub.mjs');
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
type Load = { src: string; tex: any; release: () => void };
const loads: Load[] = [];
(globalThis as any).Deno = { readFileSync: (src: string) => src };
(globalThis as any).loadImageTexture = (src: string) => new Promise((res) => {
  const tex = { src, image: { width: 4, height: 2 }, userData: { owned: true }, disposed: false, dispose() { this.disposed = true; } };
  loads.push({ src, tex, release: () => res(tex) });
});
const pics: any = await import('../../client/lib/realize/pictures.js');

const comp = (id: string, data: unknown) => stub.bus.emit('comp', { id, type: 'picture', data });
const spawn = (id: string) => { const r = new Node(); stub.entities.set(id, r); stub.bus.emit('entity', { id, kind: 'spawn' }); return r; };
const remove = (id: string) => { stub.entities.delete(id); stub.bus.emit('entity', { id, kind: 'remove' }); };
const quadsOn = (r: any) => { let n = 0; r.traverse((o: any) => { if (o.userData?.pictureQuad) n++; }); return n; };
const mapOf = (id: string) => { let m: any = null; pics._hung.get(id)?.quad?.traverse((o: any) => { if (o.isMesh && !m) m = o.material; }); return m?.map?.src ?? null; };
const textured = (r: any) => { let n = 0; r.traverse((o: any) => { if (o.isMesh && o.material?.map) n++; }); return n; };
const shown = (id: string, r: any) => ({ hung: pics._hung.has(id), map: mapOf(id), quads: quadsOn(r), textured: textured(r) });
/** The next load of `src` to start: a leg asserts its hold engaged before it changes the intent. */
const held = (src: string, after = 0) => until(`a load of ${src} in flight`, () => loads.slice(after).find((l) => l.src === src), { ms: 2000 });
/** A released load, settled: installed (its texture is a quad's map) or refused (disposed). */
const settled = (l: Load) => until(`the load of ${l.src} settled`, () => l.tex.disposed || [...pics._hung.values()].some((h: any) => { let on = false; h.quad.traverse((o: any) => { if (o.material?.map === l.tex) on = true; }); return on; }), { ms: 2000 });
const IMG = (k: string) => `store/images/${k.padEnd(16, '0')}.png`;

try {
{ // A
  const r = spawn('easel');
  comp('easel', { src: IMG('a'), description: 'a held image' });
  const l = await held(IMG('a'));
  S.check('A0 the hold engaged: the empty plate hangs while its image is held', pics._hung.has('easel') && !mapOf('easel') && quadsOn(r) === 1, shown('easel', r));
  comp('easel', null);
  l.release(); await settled(l);
  S.check('A1 a load released after data:null installs nothing', l.tex.disposed && !pics._hung.has('easel') && quadsOn(r) === 0, shown('easel', r));
  remove('easel');
}
{ // B
  const r = spawn('easel'), n = loads.length;
  comp('easel', { src: IMG('b1'), description: 'a held image' }); const older = await held(IMG('b1'), n);
  comp('easel', { src: IMG('b2'), description: 'a held image' }); const newer = await held(IMG('b2'), n);
  newer.release(); await settled(newer);
  S.check('B1 the newer picture hangs while the older load is still held', mapOf('easel') === IMG('b2') && quadsOn(r) === 1, shown('easel', r));
  older.release(); await settled(older);
  S.check('B2 the older load, released late, does not overwrite it', older.tex.disposed && mapOf('easel') === IMG('b2') && quadsOn(r) === 1, shown('easel', r));
  remove('easel');
}
{ // C
  const r = spawn('easel'), n = loads.length;
  comp('easel', { src: IMG('c'), description: 'a held image' }); const l = await held(IMG('c'), n);
  remove('easel');
  l.release(); await settled(l);
  // (the removed subtree is discarded with its empty plate: models.js; what must not happen is the image landing on it)
  S.check('C1 a load released after the thing left installs nothing and keeps nothing', l.tex.disposed && !pics._hung.has('easel') && textured(r) === 0, shown('easel', r));
}
{ // D
  spawn('easel'); const n = loads.length;
  comp('easel', { src: IMG('d'), description: 'a held image' }); const l = await held(IMG('d'), n);
  remove('easel');
  const again = spawn('easel');   // the id realized again, a new subtree, with no picture authored on it
  l.release(); await settled(l);
  S.check('D1 the stale load does not land on the re-realized subtree', l.tex.disposed && !pics._hung.has('easel') && quadsOn(again) === 0, shown('easel', again));
  remove('easel');
}
{ // E
  const r = spawn('easel'), n = loads.length;
  comp('easel', { src: IMG('e'), description: 'a held image' }); const l = await held(IMG('e'), n);
  stub.bus.emit('world-reset', {});
  l.release(); await settled(l);
  S.check('E1 a load released after a world reset installs nothing', l.tex.disposed && !pics._hung.has('easel') && quadsOn(r) === 0, shown('easel', r));
  remove('easel');
}
{ // F
  const r = spawn('easel'), n = loads.length;
  comp('easel', { src: IMG('f'), description: 'a held image' }); const l = await held(IMG('f'), n);
  l.release(); await settled(l);
  S.check('F1 an unheld load still hangs: the happy path is untouched', !l.tex.disposed && mapOf('easel') === IMG('f') && quadsOn(r) === 1, shown('easel', r));
  comp('easel', null); remove('easel');
}
{ // G
  spawn('easel'); const n = loads.length;
  comp('easel', { src: IMG('g'), description: 'a held image' }); const first = await held(IMG('g'), n);
  stub.bus.emit('entity', { id: 'easel', kind: 'demote' });
  const r = spawn('easel');   // promoted: the same thing, still present and its picture still authored, realized afresh (models.js realizeModel)
  const second = await held(IMG('g'), loads.indexOf(first) + 1);
  first.release(); await settled(first);
  second.release(); await settled(second);
  S.check('G1 demote + promote under a held load: the still-authored picture rehangs, once', mapOf('easel') === IMG('g') && quadsOn(r) === 1, { ...shown('easel', r), first: first.tex.disposed ? 'refused' : 'installed', second: second.tex.disposed ? 'refused' : 'installed' });
}
} catch (e) {   // a load that never started (a leg's wait threw) is a failed row, named, not a crash
  S.check('the legs ran to their end', false, String((e as Error)?.message ?? e));
}
S.done();

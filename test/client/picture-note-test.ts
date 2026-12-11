// picture-note-test — the editor block's status line has a lifecycle, and
// this pins it without a browser (happy-dom + the guard-label stubs; the
// owned-browser leg is picture-editor-probe F/G).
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
// description's cap is normalizePicture's; 7 a quad disposes only a texture it owns.
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { suite } from '../gate/suite.ts';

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
check('hang commits one picture and says so', committed.length === 1 && committed[0][0] === 'picture' && /^hung$/.test(q('msg').textContent), JSON.stringify(committed));
const mine = committed[0][1];
echo({ ...mine });
check('the hang\'s own echo keeps "hung" through the repaint', /^hung$/.test(paint()));
const { width: _w, lit: _l, ...bare } = mine;
echo(bare);
check('…a repeat that leaves the defaults unsaid still agrees', /^hung$/.test(paint()));
echo({ ...mine, description: 'changed by another hand' });
check('…an echo that changed the description retires it', paint() === '', JSON.stringify(paint()));
q('down').click();
check('take down says so', /taken down/.test(q('msg').textContent));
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

console.log('\n8. a picture takes the viewer\'s anisotropy, a library file and a link alike (render/anisotropy.js)');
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
  check('P1 a library picture asks the image door for up to 16, and a link\'s texture is set to the booted 8 before its upload',
    !err && asked.length === 1 && asked[0]?.anisotropy === 16 && link?.anisotropy === 8, { err, asked, link: link?.anisotropy });
}

S.done();

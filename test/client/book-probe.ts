// gate: lane=browser
// book-probe — a PDF becomes a book in a real browser, and is read there. Dropped on the page it is uploaded, the server counts its pages and
// reads their words, and it stands where the camera looks. A real click opens it; the reader window shows the words of the open pages, turns
// them by keyboard and by a number typed in, and goes with Escape. pdf.js draws a page under the server's Content-Security-Policy.
// How a book moves and what it is made of: test/client/{book-rig,book-motion,books}-test.ts (headless Chrome stops drawing after a second).
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/book-probe.ts
//
// Mutations (must go red): in client/lib/edit/catalog.js drop the .pdf line (BP1); in client/lib/realize/books.js answer null from onSpot
// (BP2 opens, BP3's click no longer turns); in client/lib/ui/book-reader.js drop onKey's `turn` line (BP4).
import { scratchBench, mkCheck } from '../harness/harness.ts';
import { tryUntil } from '../gate/wait.ts';
import { pdfBytes } from '../fixtures/pdf-fixture.ts';

const { evalJson, boot, pageErrors, cleanup, die, cdp, BASE } = await scratchBench('book', { worlds: ['shelf'], owner: 'binder', serverEnv: { TRUST_NAMES: '1' }, args: ['--use-webgpu-adapter=swiftshader'] });
const { check: check0, tally } = mkCheck();
const check = (name: string, ok: any, detail?: any) => check0(name, !!ok, detail === undefined ? '' : (JSON.stringify(detail) ?? '').slice(0, 700));
const page = (js: string) => evalJson(`(async () => { ${js} })()`);
/** What `js` answers once `on` holds for it, or its last answer. */
const sees = async (what: string, js: string, on: (x: any) => boolean, ms = 15_000) => { let last: any = null; await tryUntil(what, async () => on(last = await page(js).catch((e: any) => ({ threw: String(e).slice(0, 200) }))), { ms, step: 150 }); return { ok: on(last), last }; };
const PAGES = [['A Field Guide to Bogs'], ['The sundew is patient.'], ['Sphagnum holds the rain.'], ['A curlew calls at dusk.'], ['Peat remembers.']];
const BOOK = `const { entities, bagOf } = await import('/lib/world.js'); for (const id of entities.keys()) { const b = bagOf(id); if (b?.book) return { id, label: b.label, ...b.book }; } return null;`;
const READER = `const f = document.querySelector('[data-frame="reader"]'), t = f?.querySelector('.bk-text'); return { shown: !!f && getComputedStyle(f).display !== 'none', title: f?.querySelector('.bk-title')?.textContent ?? '', text: t?.textContent ?? '', busy: t?.getAttribute('aria-busy') ?? null };`;
const press = async (key: string, vk: number) => { for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: vk }); };
/** A real click on the book, `x` across it (-1 its left edge, 1 its right one) as it lies now. */
const clickBook = async (id: string, x: number) => {
  const [px, py] = await page(`const { THREE, camera, renderer } = await import('/lib/core.js'), { entities } = await import('/lib/world.js'), { bookBox } = await import('/shared/book.js'), { bagOf } = await import('/lib/world.js');
    const o = entities.get('${id}'), [lo, hi] = bookBox(bagOf('${id}').book); o.updateWorldMatrix(true, true); camera.updateWorldMatrix(true, false);
    const p = new THREE.Vector3((lo[0] + hi[0]) / 2 + ${x} * (hi[0] - lo[0]) / 2, hi[1], 0).applyMatrix4(o.matrixWorld).project(camera), r = renderer.domElement.getBoundingClientRect(); return [r.left + (p.x + 1) / 2 * r.width, r.top + (1 - p.y) / 2 * r.height];`);
  // all three on their way at once: a release that waits for the press to be answered comes after clickuse's half second on a slow machine, and is no click
  await Promise.all(['mouseMoved', 'mousePressed', 'mouseReleased'].map((type) => cdp.send('Input.dispatchMouseEvent', { type, x: px, y: py, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 })));
  return [Math.round(px), Math.round(py)];
};

let gpuNote = '';
try {
  const booted = await boot(`${BASE}/?name=binder&world=shelf`, { ms: 80_000 });
  check('boot: the client comes up', booted); if (!booted) await die(1, 'the client did not boot');
  await sees('the editor listens for files', `const m = await import('/lib/edit/catalog.js'); return !!m;`, (x) => x === true);

  await page(`const bytes = Uint8Array.from(atob('${Buffer.from(pdfBytes(PAGES, { title: 'Bogs' })).toString('base64')}'), (c) => c.charCodeAt(0));
    const dt = new DataTransfer(); dt.items.add(new File([bytes], 'bogs.pdf', { type: 'application/pdf' })); document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return true;`);
  const made = await sees('the book stands in the world', BOOK, (b) => !!b?.src, 40_000), id = made.last?.id;
  check('BP1 a dropped PDF is uploaded and stands in the world as a book: its name and its pages by the server, shut', made.ok && made.last.pages === 5 && made.last.label === 'Bogs' && /^store\/pdfs\//.test(made.last.src) && !made.last.open, made.last);
  if (!made.ok) await die(1, 'no book was made');

  // within reach, before the visitor: what a click does from afar is clickuse-test's
  await page(`const { sendRequest } = await import('/lib/net.js'), { myState } = await import('/lib/player/controller.js'), { camera } = await import('/lib/core.js'); const { setBuildMode } = await import('/lib/edit/build.js'); setBuildMode(false);
    const dx = myState.pos.x - camera.position.x, dz = myState.pos.z - camera.position.z, l = Math.hypot(dx, dz) || 1; await sendRequest('set', { id: '${id}', component: 'transform', value: { pos: [+(myState.pos.x + dx / l).toFixed(3), +(myState.pos.y + 0.6).toFixed(3), +(myState.pos.z + dz / l).toFixed(3)], q: [0, 0, 0, 1], scale: [1, 1, 1] } }); return true;`);
  const near = await sees('the book is within reach', `const { entities } = await import('/lib/world.js'), { myState } = await import('/lib/player/controller.js'), o = entities.get('${id}'); return o ? Math.hypot(o.position.x - myState.pos.x, o.position.z - myState.pos.z) : 99;`, (d) => d < 1.5);
  const where = await clickBook(id, 0), opened = await sees('the book lies open', BOOK, (b) => b?.open === true);
  check('BP2 a click opens it, for everyone', opened.ok, { near: near.last, where, book: opened.last });
  const reads = await sees('the reader shows the first page', READER, (r) => r.shown && r.busy === null && r.text.includes(PAGES[0][0]));
  check('BP2 …and its words stand in the reader window', reads.ok && reads.last.title === 'Bogs', reads.last);
  await clickBook(id, 0.5); const on = await sees('the pages 2 and 3 lie open', BOOK, (b) => b?.page >> 1 === 1), words = await sees('their words', READER, (r) => r.busy === null && r.text.includes(PAGES[1][0]) && r.text.includes(PAGES[2][0]));
  check('BP3 a click on the right page turns on: the reader shows both open pages', on.ok && words.ok, { book: on.last, reader: words.last });

  await page(`document.querySelector('[data-frame="reader"] .bk-text').focus(); return true;`); await press('ArrowRight', 39);
  const last = await sees('the last pages lie open', BOOK, (b) => b?.page >> 1 === 2); await press('ArrowLeft', 37); const back = await sees('back at the pages 2 and 3', BOOK, (b) => b?.page >> 1 === 1);
  check('BP4 → and ← turn it while the window has the keyboard', last.ok && back.ok, { last: last.last, back: back.last });
  const type = async (text: string) => { await page(`document.querySelector('[data-frame="reader"] input').focus(); return true;`); await cdp.send('Input.insertText', { text }); };
  await type('5'); await press('Enter', 13);
  const typed = await sees('page 5 lies open', READER, (r) => r.busy === null && r.text.includes(PAGES[4][0]));
  check('BP5 a page number typed in goes there', typed.ok && (await page(BOOK)).page >> 1 === 2, typed.last);
  await type('2'); await page(`document.activeElement.blur(); return true;`); const done = await sees('page 2 lies open', READER, (r) => r.busy === null && r.text.includes(PAGES[1][0]));
  check('BP5 …and when the field is only left, as a phone\'s Done leaves it', done.ok, done.last); await page(`document.querySelector('[data-frame="reader"] .bk-text').focus(); return true;`);
  await press('Escape', 27); const gone = await sees('the window is gone', READER, (r) => !r.shown, 5000);
  check('BP6 Escape closes the window; the book stays open', gone.ok && (await page(BOOK)).open === true, gone.last);

  // SwiftShader in headless Chrome: no more frames come, and pdf.js waits for one (a timer stands in); a readback through the GPU process hangs
  // the page (the canvases stay in memory)
  const ink = await page(`const { bookPages } = await import('/lib/realize/book-pages.js'), { renderer } = await import('/lib/core.js'); const init = renderer.initTexture, own = HTMLCanvasElement.prototype.getContext, raf = window.requestAnimationFrame; let c = null;
    window.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 16);
    HTMLCanvasElement.prototype.getContext = function (kind, o) { return own.call(this, kind, kind === '2d' ? { ...o, willReadFrequently: true } : o); };
    renderer.initTexture = (t) => { const s = t.image, x = s.getContext('2d').getImageData(0, 0, s.width, s.height).data; let left = 0, right = 0; for (let i = 0; i < x.length; i += 4) if (x[i] < 128) { if ((i / 4) % s.width < s.width / 2) left++; else right++; } c = { left, right, size: [s.width, s.height] }; };
    try { const p = bookPages('${made.last.src}', { pages: 5, aspect: 2 / 3 }); await p.get(1); p.close(); } finally { renderer.initTexture = init; HTMLCanvasElement.prototype.getContext = own; window.requestAnimationFrame = raf; } return c;`).catch((e: any) => ({ threw: String(e).slice(0, 300) }));
  check('BP7 pdf.js draws both pages of an opening, its worker let in by the page\'s policy', ink?.left > 100 && ink?.right > 100, ink);
  // Add Component ▸ Book on an empty thing, and another document for it: the file picker is answered as if a person had chosen
  const PICK = (pages: string[][], title: string) => `const bytes = Uint8Array.from(atob('${Buffer.from(pdfBytes(pages, { title })).toString('base64')}'), (c) => c.charCodeAt(0)), own = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () { if (this.type !== 'file') return own.call(this); HTMLInputElement.prototype.click = own; const dt = new DataTransfer(); dt.items.add(new File([bytes], 'x.pdf', { type: 'application/pdf' })); this.files = dt.files; this.dispatchEvent(new Event('change')); };`;
  const plain = await page(`const { sendRequest } = await import('/lib/net.js'); const r = await sendRequest('create', { id: '$e', components: { label: 'a plain thing', transform: { pos: [2, 0.5, 0] } } }); return r.ids?.$e ?? r;`);
  const ITS = `const { bagOf } = await import('/lib/world.js'); return bagOf('${plain}')?.book ?? null;`;
  await sees('the empty thing is here', `const { entities } = await import('/lib/world.js'); return entities.has('${plain}');`, (x) => x === true);
  await page(`${PICK(PAGES, 'Bogs')} const { commitEdit } = await import('/lib/edit/inspect.js'); commitEdit('${plain}', 'comp.add:book', true); return true;`);
  const became = await sees('the empty thing is a book', ITS, (b) => b?.pages === 5, 40_000);
  check('BP8 Add Component ▸ Book makes an empty thing the book', became.ok, became.last);
  await page(`const { sendRequest } = await import('/lib/net.js'); await sendRequest('set', { id: '${plain}', component: 'book', value: { cloth: 0x224466, open: true, page: 5 }, merge: true }); return true;`);
  await sees('it lies open in blue', ITS, (b) => b?.cloth === 0x224466 && b.open === true);
  await page(`${PICK(PAGES.slice(0, 3), 'Less')} const { commitEdit } = await import('/lib/edit/inspect.js'); commitEdit('${plain}', 'book.upload', true); return true;`);
  const other = await sees('it has the other document', ITS, (b) => b?.pages === 3, 40_000);
  check('BP9 …and its card takes another document: shut at its first page, in the cover it had', other.ok && other.last.cloth === 0x224466 && other.last.open === false && other.last.page === 1, other.last);
  await page(`const { sendRequest } = await import('/lib/net.js'); for (const id of ['${id}', '${plain}']) await sendRequest('delete', { id }); return true;`);
  const left = await sees('nothing of it is left', `const { _shelf } = await import('/lib/realize/books.js'), { entities } = await import('/lib/world.js'); return { shelf: _shelf.size, there: entities.has('${id}') || entities.has('${plain}') };`, (x) => x.shelf === 0 && !x.there);
  check('BP10 deleted, nothing of them is left', left.ok, left.last);
  gpuNote = await pageErrors(check0, 'no page errors');
} catch (e: any) { check('the probe ran to its end', false, String(e?.stack ?? e)); } finally {
  console.log(`\n[book-probe] ${tally.passed} passed, ${tally.failed} failed${gpuNote}`);
  await cleanup(tally.failed ? 1 : 0);
}
process.exit(tally.failed ? 1 : 0);

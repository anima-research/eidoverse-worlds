import { THREE, renderer } from '../core.js';
import { textureAnisotropy } from '../render/anisotropy.js';
import { turn, spent } from '../render/framebudget.js';

const PAGE_PX = 1100, ENGINE = '/node_modules/pdfjs-dist/', AGAIN_MS = [3000, 60000], later = (n) => Math.min(AGAIN_MS[1], AGAIN_MS[0] * 2 ** n);
let engine = null;
/** pdf.js, and the one worker all documents share. */
const pdfjs = () => (engine ??= import('pdfjs-dist').then((m) => { m.GlobalWorkerOptions.workerSrc = `${ENGINE}build/pdf.worker.min.mjs`; return { getDocument: m.getDocument, worker: new m.PDFWorker() }; }, (e) => { engine = null; throw e; }));

/** The pages of the PDF `src` (library-relative) as pictures, two to an opening: {count, get(spread, wanted) -> its texture, failed(spread), close()}. One is
 *  drawn after the other, and an opening that isn't `wanted()` any more when its turn comes is left out (null). The document is opened by the first page asked for. What fails is tried again when it is asked for some seconds later, and later still. `aspect`: a page's width by its
 *  height in the book; one of another shape stands in the middle, on white. */
export function bookPages(src, { pages, aspect }) {
  const W = Math.round(PAGE_PX * aspect / 4) * 4, H = PAGE_PX;
  let task = null, doc = null, closed = false, tries = 0, broken = false; const bad = new Map();
  const open = async () => {
    const { getDocument, worker } = await pdfjs(); if (closed) throw new Error('closed');
    task = getDocument({ worker, url: `/library/${src}`, isEvalSupported: false, enableXfa: false, cMapUrl: `${ENGINE}cmaps/`, cMapPacked: true, standardFontDataUrl: `${ENGINE}standard_fonts/`, verbosity: 0 });
    const d = await task.promise; if (d.numPages !== pages) console.warn(`[books] ${src} has ${d.numPages} pages, the book says ${pages}`);
    tries = 0; broken = false; return d;
  };
  const lost = (e) => {
    broken = true; if (closed) return;
    if (!tries) console.warn(`[books] ${src} could not be opened`, e);
    setTimeout(() => { doc = null; }, later(tries++));
  };
  async function draw(ctx, n, x) {
    const d = await doc; if (n < 1 || n > Math.min(pages, d.numPages)) return;
    const page = await d.getPage(n), own = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: Math.min(W / own.width, H / own.height) });
    const c = document.createElement('canvas'); c.width = Math.round(viewport.width); c.height = Math.round(viewport.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport }).promise;
    ctx.drawImage(c, x + Math.round((W - c.width) / 2), Math.round((H - c.height) / 2)); c.width = c.height = 0; page.cleanup();
  }
  let line = Promise.resolve();
  const get = (spread, wanted = () => true) => { const mine = line.then(() => (closed || !wanted() ? null : make(spread))); line = mine.catch(() => {}); return mine; };
  async function make(spread) {
    if (performance.now() < (bad.get(spread)?.until ?? 0)) throw new Error('not again yet');
    doc ??= open().catch((e) => { lost(e); throw e; });
    await doc;
    const c = document.createElement('canvas'); c.width = 2 * W; c.height = H;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    try { await draw(ctx, 2 * spread, 0); await draw(ctx, 2 * spread + 1, W); bad.delete(spread); }
    catch (e) {
      const n = (bad.get(spread)?.n ?? 0) + 1; bad.set(spread, { n, until: performance.now() + later(n - 1) });
      if (n === 1 && !closed) console.warn(`[books] page ${2 * spread} or ${2 * spread + 1} of ${src} can't be drawn`, e);
      throw e;
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = textureAnisotropy(renderer, 8);
    const grant = await turn('books'), t0 = performance.now(); renderer.initTexture(t); spent('books', performance.now() - t0, t0, grant);
    c.width = c.height = 1;   // it is on the GPU now (not 0: a shader all pages share may upload it once more, books.js letGo)
    return t;
  }
  return { count: Math.floor(pages / 2) + 1, get, failed: (spread) => broken || bad.has(spread), close: () => { closed = true; void task?.destroy(); } };
}

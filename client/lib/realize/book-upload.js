import { claimStatus, releaseStatus, flashHint, toast } from '../ui/ui.js';
import { RIGHTS_WARNING } from '../mediaprefs.js';
import { pickFile, uploadAs } from '../media-upload.js';
import { registerHandler, commitEdit, commitMany, recordFor } from '../edit/inspect.js';
import { sendOps } from '../edit/writes.js';
import { pickPicture } from './pictures.js';
import * as OP from '../../../shared/requests.js';
import { enc } from '../../../shared/protocol/names.js';
import { BOOK_IMAGES, BOOK_PAGES_MAX, BOOK_STORE } from '../../../shared/book.js';

/** Sends a PDF through the store door: {book (a value for the component), label}, or null (failed, said in a toast). */
export async function takeBook(file) {
  claimStatus('book-upload', { priority: 2.2, content: `uploading ${file.name} (${(file.size / 1e6).toFixed(1)} MB)…` });
  try {
    const { pages, label, book } = await uploadAs('pdf', file, BOOK_STORE);
    if (pages > BOOK_PAGES_MAX) toast(`${label} has ${pages} pages: one book holds the first ${BOOK_PAGES_MAX}`, 'info', 8000);
    return { book, label };
  } catch (err) { toast(`book upload failed — ${err.message}`, 'warn', 8000); return null; } finally { releaseStatus('book-upload'); }
}
export async function pickBook() {
  flashHint(RIGHTS_WARNING, 4000);
  const file = await pickFile('application/pdf,.pdf'); return file ? takeBook(file) : null;
}
const said = (r) => { if (r?.errors?.length) flashHint(r.errors.join(' · '), 6000); };
/** Another document for the thing's book, or its first: it lies shut at its first page, and keeps the covers it has. A thing without a name of its own
 *  (Create ▸ Empty calls it "empty") takes the document's. */
async function uploadThenSet(id) {
  const got = await pickBook(); if (!got) return;
  const label = recordFor(id)?.label, named = typeof label === 'string' && label.trim() && label.trim() !== 'empty';
  said(commitMany(id, Object.fromEntries(Object.entries({ ...got.book, open: false, page: 1 }).map(([k, v]) => [`book.${k}`, v]).concat(named ? [] : [['flags.label', got.label]])), 'book'));
}
/** Add Component ▸ Book: an empty thing becomes the book; one with a body gets a book lying on it. */
async function addBook(id) {
  const c = recordFor(id); if (!c) return;
  if (c.model == null && c.mesh == null) return uploadThenSet(id);
  const got = await pickBook(); if (!got) return;
  const { topOf, selectWhenHere } = await import('../facemedia.js');
  const r = await sendOps([OP.create('$book', { transform: topOf(id) ?? { pos: [0, 0, 0] }, components: { parent: { to: enc(String(id)) }, 'object-root': {}, label: got.label, book: got.book } })], { what: `put a book on ${id}`, expect: false });
  if (r?.ok && r.ids?.$book) selectWhenHere(r.ids.$book);
}
registerHandler('book', (id, _obj, k, _v, opts) => {
  if (opts?.live) return false;
  if (k === 'upload') { void uploadThenSet(id); return true; }
  const art = k.startsWith('upload|') ? k.slice(7) : null; if (!BOOK_IMAGES.includes(art)) return false;
  void pickPicture().then((src) => { if (src) said(commitEdit(id, `book.${art}`, src)); });
  return true;
});
registerHandler('comp', (id, _obj, k, _v, opts) => { if (k !== 'add:book' || opts?.live) return false; void addBook(id); return true; });

import { THREE, renderer } from '../core.js';
import { ANISO_MAX, textureAnisotropy } from '../render/anisotropy.js';
import { CONFIG, bus } from '../base.js';
import { primeFiles } from '../assets.js';
import { entities, bags } from '../world.js';
import { registerHandler, commitEdit } from '../edit/inspect.js';
import { toast, flashHint } from '../ui/ui.js';
import { normalizePicture, PICTURE_STORE } from '../../../shared/picture.js';
import { clientMayFetch, mediaUrl } from '../../../shared/media-src.js';
import { allowUntrusted, RIGHTS_WARNING } from '../media-prefs.js';
import { setCookieSource, retryCookies } from '../render/cookies.js';

const QUAD_MAX_EXTENT = 50;
const MAX_TEXTURE_PX = 2048;
const blocked = new Map();
export const _blocked = blocked;
export const _quadOf = (...a) => quadOf(...a);
// A link is loaded as an image, not fetched: the page's CSP lets images come from any https host (img-src) but keeps
// connect-src to this server and its known services (server/csp.ts). crossOrigin 'anonymous' sends credentials only to
// this origin and needs the host's CORS answer (a texture must be clean).
async function linkImage(url) {
  const img = new Image();
  img.crossOrigin = 'anonymous'; img.referrerPolicy = 'no-referrer'; img.decoding = 'async';
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('the image did not load')); img.src = url; });
  return img;
}
// the picture a spotlight shines through (render/cookies.js), by the same rule as one that hangs
setCookieSource((src) => { if (!clientMayFetch(src, 'image', allowUntrusted())) throw new Error('it links to a site this viewer does not trust'); return linkImage(mediaUrl(src)); });
async function linkTexture(url) {
  const img = await linkImage(url);
  const bmp = await createImageBitmap(img);
  const k = Math.min(1, MAX_TEXTURE_PX / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(bmp.width * k)); cv.height = Math.max(1, Math.round(bmp.height * k));
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height); bmp.close?.();
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.userData.owned = true; return tex;
}
function quadOf(picture, aspect, tex) {
  const g = new THREE.Group(); g.name = 'picture-quad'; g.userData.pictureQuad = true;
  const M = picture.lit === 'self' ? THREE.MeshBasicMaterial : THREE.MeshStandardMaterial;
  const mat = new M(tex ? { map: tex, alphaTest: 0.5, ...(M === THREE.MeshStandardMaterial ? { roughness: 0.9, metalness: 0 } : {}) } : { color: 0x9aa3ad, transparent: true, opacity: 0.3 });
  const front = new THREE.Mesh(undefined, mat), back = new THREE.Mesh(undefined, mat);
  back.rotation.y = Math.PI; front.position.z = 0.001; back.position.z = -0.001;
  g.add(front, back);
  const size = g.userData.size = (w, h) => { const old = front.geometry, geo = new THREE.PlaneGeometry(w, h); geo.translate(0, h / 2, 0); front.geometry = back.geometry = geo; old?.dispose(); };
  size(picture.width ?? 1, (picture.width ?? 1) * aspect);
  g.userData.dispose = () => { front.geometry.dispose(); mat.dispose(); if (tex?.userData?.owned) tex.dispose(); };
  return g;
}
function holdExtent(root, g, picture, aspect) {
  const s = root.getWorldScale(new THREE.Vector3()); const big = Math.max(picture.width ?? 1, (picture.width ?? 1) * aspect) * Math.max(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
  g.scale.setScalar(big > QUAD_MAX_EXTENT ? QUAD_MAX_EXTENT / big : 1);
}

const hung = new Map();
const revision = new Map();
const bump = (id) => { const r = (revision.get(id) ?? 0) + 1; revision.set(id, r); return r; };
const current = (id, r) => revision.get(id) === r;
const pending = new Map();

/** An image's texture, by the media rule (shared/media-src.js): a link decoded here, a library file through the asset
 *  cache. flipY: a PlaneGeometry's UVs are WebGL's (v up: true); a modelled node's are glTF's (false). Both take the
 *  viewer's anisotropy (render/anisotropy.js) before their upload: a picture or a worn image is often seen at a slant. */
export async function imageTexture(src, flipY) {
  if (/^https:/i.test(src)) {
    const t = await linkTexture(src); t.flipY = flipY; t.anisotropy = textureAnisotropy(renderer, ANISO_MAX); t.needsUpdate = true; return t;
  }
  await primeFiles([src]);
  return globalThis.loadImageTexture(globalThis.Deno.readFileSync(src), { srgb: true, flipY, anisotropy: ANISO_MAX });
}

function takeDown(id) {
  const h = hung.get(id);
  if (!h) return;
  hung.delete(id);
  h.quad.parent?.remove(h.quad); h.quad.userData.dispose?.();
}

async function hang(id, picture, rev) {
  pending.set(id, picture);
  const root = entities.get(id);
  if (!root) return;
  const mayFetch = clientMayFetch(picture.src, 'image', allowUntrusted());
  if (!mayFetch) blocked.set(id, 'untrusted'); else blocked.delete(id);
  takeDown(id);
  const plate = quadOf(picture, 1, null); root.add(plate); holdExtent(root, plate, picture, 1);
  hung.set(id, { picture, quad: plate, root, aspect: null });
  pending.delete(id);
  if (!mayFetch) return;
  let tex;
  try { tex = await imageTexture(picture.src, true); }
  catch (e) { console.warn(`[pictures] ${id}: ${picture.src} could not be loaded — the plate stays empty`, e); return; }
  if (!current(id, rev) || entities.get(id) !== root || hung.get(id)?.quad !== plate) { if (tex.userData?.owned) tex.dispose(); return; }
  const img = tex.image; const aspect = img?.width > 0 ? img.height / img.width : 1;
  picture = hung.get(id).picture; takeDown(id);   // it may have been made wider while it loaded
  const q = quadOf(picture, aspect, tex); root.add(q); holdExtent(root, q, picture, aspect);
  hung.set(id, { picture, quad: q, root, aspect });
}

/** The picture that hangs there, wider or narrower: true when that is all that changed. */
function resize(id, picture) {
  const h = hung.get(id), was = h?.picture; if (!was || entities.get(id) !== h.root || was.src !== picture.src || was.lit !== picture.lit || was.width === picture.width) return false;
  if (clientMayFetch(picture.src, 'image', allowUntrusted()) === blocked.has(id)) return false;
  h.picture = picture; h.quad.userData.size(picture.width ?? 1, (picture.width ?? 1) * (h.aspect ?? 1)); holdExtent(h.root, h.quad, picture, h.aspect ?? 1);
  return true;
}
function applyFrom(id, data) {
  const norm = data == null ? null : normalizePicture(data, { clip: true });
  if (norm?.ok && resize(id, norm.picture)) return;
  const rev = bump(id);
  if (data == null) { pending.delete(id); takeDown(id); return; }
  if (!norm.ok) {
    console.warn(`[pictures] ${id}: ${norm.why}`);
    pending.delete(id); takeDown(id);
    return;
  }
  if (norm.notes?.length) console.warn(`[pictures] ${id}: ${norm.notes.join(' · ')}`);
  void hang(id, norm.picture, rev);
}

bus.on('comp', ({ id, type, data }) => {
  if (type !== 'picture') return;
  applyFrom(id, data);
});

bus.on('entity', ({ id, kind }) => {
  if (kind === 'remove' || kind === 'demote') {
    bump(id);
    const h = hung.get(id);
    if (h) { hung.delete(id); h.quad.userData.dispose?.(); if (kind === 'demote') pending.set(id, h.picture); }
    if (kind === 'remove') pending.delete(id);
  } else if (kind === 'spawn') {
    const rev = bump(id);
    const h = hung.get(id);
    if (h) { hung.delete(id); h.quad.userData.dispose?.(); pending.set(id, h.picture); }
    if (pending.has(id)) void hang(id, pending.get(id), rev);
  }
});

bus.on('world-reset', () => clearPictures());
bus.on('media:trust', () => { retryCookies(); for (const [id, c] of bags()) if (c?.picture) applyFrom(id, c.picture); });

function clearPictures() {
  pending.clear();
  for (const id of revision.keys()) bump(id);
  for (const id of [...hung.keys()]) takeDown(id);
}

export const _hung = hung;

const PICTURE_ACCEPT = 'image/png,image/jpeg,image/webp';

async function uploadPicture(file) {
  const q = new URLSearchParams({ as: 'image', name: file.name });
  const r = await fetch(`/upload?${q}`, { method: 'POST', body: file, headers: CONFIG.token ? { authorization: `Bearer ${CONFIG.token}` } : {} });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  const { path } = await r.json();
  if (typeof path !== 'string' || !path.startsWith(PICTURE_STORE)) throw new Error(`upload answered with an unexpected path: ${path}`);
  return path;
}

/** The browser's file chooser: the file picked, or with `multiple` an array of them. */
export function pickFile(accept, multiple = false) {
  return new Promise((resolve) => {
    const inp = Object.assign(document.createElement('input'), { type: 'file', accept, multiple });
    inp.onchange = () => resolve(multiple ? [...inp.files] : inp.files?.[0] ?? null);
    inp.click();
  });
}
/** A picture's height over its width. */
export async function pictureAspect(src) { const i = await linkImage(mediaUrl(src)); return i.naturalWidth > 0 ? i.naturalHeight / i.naturalWidth : 1; }
/** Pick an image and send it through the store door, with the rights reminder: its library path, or null (cancelled
 *  or failed, said in a toast). Create ▸ Picture's first step (edit/build.js holdPicture). */
export async function pickPicture() {
  flashHint(`🖼 ${RIGHTS_WARNING}`, 4000);
  const file = await pickFile(PICTURE_ACCEPT); if (!file) return null;
  flashHint(`uploading ${file.name}…`);
  try { return await uploadPicture(file); } catch (err) { toast(`picture upload failed — ${err.message}`, 'warn', 8000); return null; }
}
async function uploadThenSet(id, key) {
  flashHint(`🖼 ${RIGHTS_WARNING}`, 4000);
  const file = await pickFile(PICTURE_ACCEPT); if (!file) return;
  flashHint(`uploading ${file.name}…`);
  try {
    const path = await uploadPicture(file);
    const r = commitEdit(id, key, path);
    if (r.errors?.length) flashHint(`🖼 ${r.errors.join(' · ')}`, 6000);
    else flashHint(key === 'light.projector' ? `🖼 the light shines through ${path.split('/').pop()}` : `🖼 hung ${path.split('/').pop()}`, 3000);
  } catch (err) { toast(`picture upload failed — ${err.message}`, 'warn', 8000); }
}
registerHandler('picture', (id, _obj, k) => {
  if (k !== 'upload') return false;
  uploadThenSet(id, 'picture.src'); return true;
});
registerHandler('light', (id, _obj, k) => {
  if (k !== 'upload') return false;
  uploadThenSet(id, 'light.projector'); return true;
});
registerHandler('decal', (id, _obj, k) => {
  if (k !== 'upload') return false;
  uploadThenSet(id, 'decal.texture'); return true;
});
registerHandler('comp', (id, _obj, k) => {
  if (k !== 'add:decal') return false;
  uploadThenSet(id, 'decal.texture'); return true;
});
registerHandler('comp', (id, _obj, k) => {
  if (k !== 'add:picture') return false;
  uploadThenFace(id); return true;
});
async function uploadThenFace(id) {
  const fm = await import('../face-media.js');
  if (!fm.frontOf(id)) return uploadThenSet(id, 'picture.src');
  flashHint(`🖼 ${RIGHTS_WARNING}`, 4000);
  const file = await pickFile(PICTURE_ACCEPT); if (!file) return;
  flashHint(`uploading ${file.name}…`);
  try {
    const path = await uploadPicture(file);
    const r = await fm.addOnFace(id, 'picture', { src: path });
    if (r?.ok) flashHint(`🖼 hung ${path.split('/').pop()} on its front`, 3000);
  } catch (err) { toast(`picture upload failed — ${err.message}`, 'warn', 8000); }
}

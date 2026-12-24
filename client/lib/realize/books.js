import { THREE, TSL, renderer, scene, camera } from '../core.js';
import { bus } from '../base.js';
import { entities, bagOf } from '../world.js';
import { state } from '../state.js';
import { fetchBytes } from '../assets.js';
import { prepareObject } from '../render/materials.js';
import { textureAnisotropy } from '../render/anisotropy.js';
import { discardNow } from '../render/discard.js';
import { enqueue, nextFrame } from '../render/loadwork.js';
import { warm } from '../render/warmqueue.js';
import { onSpot } from '../player/spots.js';
import { imageTexture } from './pictures.js';
import { bodyChanged, residencyDistance } from './models.js';
import { composeWrapTexture, coverMaterial, setClothTone, setSharpen } from './book-cover.js';
import { makeBookRig, solveWrapLayout } from './book-rig.js';
import { advanceBook, arrived, atRest, layBook } from './book-motion.js';
import { bookPages } from './book-pages.js';
import { bookCue, wakeSounds } from './book-sounds.js';
import { bookBars, bookBox, bookNow, bookSize, checkBook, leavesOf, spineOf } from '../../../shared/book.js';
import { COMPONENTS } from '../../../shared/protocol/componentspec.js';

const RIG_OPEN_M = 20, RIGS_OPEN = 8, RIG_SHUT_M = 4, RIGS_SHUT = 3, SLACK_M = 2, STAY_M = 0.3, SEEN_M = 60, NEAR_M = 3, REVIEW_MS = 500, MAKING = 3, WARM_MS = 4, AGAIN_MS = 30000;
/** Pixels along a cover's picture (back, spine and front): for the FINE nearest books within NEAR_M, and for the others. */
const COVER_PX = { near: 2048, far: 512 }, FINE = 12;
/** The longest side of an ordinary book, metres: one drawn larger is looked at from as much further off. */
const ORDINARY_M = 0.4;
const DEF = COMPONENTS.book.defaults;
const shelf = new Map();
export const _shelf = shelf;
/** Books still being made, without the print of their open pages, or (`moving`) with something in the air: a screenshot waits for them (main.js). */
export function booksComing(moving = true) {
  review(); let n = 0;   // for a picture of one book the camera has just jumped to it
  for (const h of shelf.values()) if (!h.away && !h.failed && (h.coming || !h.shown || (h.ready && h.wants && ((moving && !arrived(h)) || !(h.rig.inked() || h.pages.failed(h.vis.spread)))))) n++;
  return n;
}
const live = (h) => shelf.get(h.id) === h, noRay = () => {};
const hex = (n) => `#${n.toString(16).padStart(6, '0')}`;
/** The cover it is shut with: past its middle the back one is the nearer. */
const sideOf = (now) => (now.opening * 2 > now.last ? 'back' : 'front');
setSharpen((t) => { t.anisotropy = textureAnisotropy(renderer, 8); return t; });

/** The name stamped on a cover without a picture. */
const titleOf = (id, v) => { const l = bagOf(id)?.label; return v.wrap || (v.front && v.spine) || typeof l !== 'string' ? '' : l.trim(); };
const specOf = (id, v) => { const { open: _open, page: _page, ...spec } = v; return JSON.stringify([spec, titleOf(id, v)]); };

// ---- its body: what rays, boxes and the collider meet. The pages are posed on the GPU, so their geometry is not where it is drawn.
const SOLID = new THREE.MeshBasicMaterial({ visible: false });
function makeBody() {
  const body = new THREE.Group();
  for (const side of ['left', 'right']) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0.5, 0.5), SOLID);
    Object.assign(m.userData, { bookSide: side, noMaterialOverride: true, noWet: true, noCloudShadow: true }); body.add(m);
  }
  return body;
}
/** Two boxes that meet at the fold; a shut book is all one side. */
function layBody(h) {
  const { w, t } = bookSize(h.book), { lip, round } = spineOf(t), [lo, hi] = bookBox(h.book), fold = -(w + lip + round) / 2 + lip + round, [left, right] = h.body.children, open = h.target.open;
  const from = open ? fold : lo[0];
  right.position.set(from, lo[1], lo[2]); right.scale.set(hi[0] - from, hi[1] - lo[1], hi[2] - lo[2]);
  left.position.set(lo[0], lo[1], lo[2]); left.scale.set(open ? fold - lo[0] : 1e-4, open ? hi[1] - lo[1] : 1e-4, open ? hi[2] - lo[2] : 1e-4);
  bodyChanged(h.id);
}

// ---- the shade it stands in: the sun's shadow map is too coarse for a thing two centimetres thick
const SHADE_M = 0.018, SHADE_LIFT = 0.0004;
let shadeMat = null;
function shadeMaterial() {
  if (shadeMat) return shadeMat;
  const half = TSL.reference('userData.half', 'vec2'), p = TSL.positionGeometry.xz.mul(half.add(SHADE_M)), out = p.abs().sub(half).max(0).length().div(SHADE_M).min(1);
  shadeMat = Object.assign(new THREE.MeshBasicNodeMaterial(), { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, colorNode: TSL.vec3(0), opacityNode: out.oneMinus().pow(2.2).mul(0.5) });
  shadeMat.userData.envWrapped = shadeMat.userData.shadowFade = true;
  return shadeMat;
}
function makeShade() {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), shadeMaterial());
  m.geometry.boundingBox = new THREE.Box3(); m.raycast = noRay; m.visible = false; m.renderOrder = 1;
  Object.assign(m.userData, { half: new THREE.Vector2(), collision: false, noMaterialOverride: true, noWet: true, noCloudShadow: true });
  return m;
}
/** Under the book as it lies; none while it is carried, thrown or tilted: it needs to have stood still, and upright, since the last look. */
function layShade(h) {
  const { matrixWorld: at } = h.root, e = at.elements, was = h.stood; h.stood = `${e.map((x) => x.toFixed(4))}`;
  h.shade.visible = !!h.shown && was === h.stood && e[5] > 0.995 * Math.hypot(e[4], e[5], e[6]); if (!h.shade.visible) return;
  const [lo, hi] = bookBox(h.book), { half } = h.shade.userData; half.set((hi[0] - lo[0]) / 2, (hi[2] - lo[2]) / 2);
  h.shade.position.set((hi[0] + lo[0]) / 2, SHADE_LIFT, 0); h.shade.scale.set(half.x + SHADE_M, 1, half.y + SHADE_M);
}

// ---- its looks
const wraps = new Map();
/** Takes a book's meshes into this world's weather and light. The wrap makes new shader nodes for every material, and new nodes are a new
 *  program: so each kind of surface is wrapped once, and the next book's takes the nodes it got. */
function dress(root) {
  const fresh = [];
  root.traverse((o) => { if (!o.isMesh) return;
    o.name = ''; o.raycast = noRay; o.geometry.boundingBox = new THREE.Box3(); if (o.isSkinnedMesh) o.boundingBox = new THREE.Box3();
    Object.assign(o.userData, { collision: false, noMaterialOverride: true });
    for (const m of [o.material].flat()) {
      if (m.userData.envWrapped) continue;
      const kind = [m.colorNode, m.roughnessNode, m.metalnessNode].map((n) => n?.id ?? '').join(), as = wraps.get(kind); m.userData.noPuddles = true;
      if (as) { Object.assign(m, as); m.userData.envWrapped = m.userData.shadowFade = true; } else fresh.push([kind, m]);
    } });
  prepareObject(root, { kind: 'model', foliage: false });
  for (const [kind, m] of fresh) wraps.set(kind, { colorNode: m.colorNode, roughnessNode: m.roughnessNode, metalnessNode: m.metalnessNode, maskShadowNode: m.maskShadowNode });
  return root;
}
const plain = (color, roughness) => Object.assign(new THREE.MeshStandardNodeMaterial(), { color: new THREE.Color(color), roughness });
let line = Promise.resolve();
/** One after the other, a frame apart: composing the covers of a whole shelf is seconds of work. */
const inTurn = (f) => { const p = line.then(f); line = p.catch(() => {}).then(nextFrame); return p; };
/** The picture round its case at `px` pixels, or null for plain cloth. A picture that can't be had is left out, and asked for again later (`h.lacks`). */
async function coverArt(h, px) {
  const { book, title } = h, { w, h: high, t } = bookSize(book), { lip, round } = spineOf(t);
  if (!title && !book.wrap && !book.front && !book.back && !book.spine) return null;
  let lacks = false;
  const [wrap, front, back, spine] = await Promise.all(['wrap', 'front', 'back', 'spine'].map((k) => (book[k] ? fetchBytes(`/library/${book[k]}`).then((b) => createImageBitmap(new Blob([b]))).catch((e) => { lacks = true; if (!h.lacks) console.warn(`[books] ${book[k]} could not be loaded`, e); return null; }) : null)));
  h.lacks = lacks ? performance.now() : 0;
  const map = await inTurn(() => composeWrapTexture(THREE, { wrap, front, back, spine, title, color: hex(book.cloth ?? DEF.cloth), foil: book.foil === undefined ? null : hex(book.foil), panel: w / high, joint: lip / (w + lip) }, solveWrapLayout({ boardLen: w, lip, round, halfT: t / 2 }), px));
  for (const im of [wrap, front, back, spine]) im?.close?.();
  map.onUpdate = () => { map.onUpdate = null; const im = map.image; if (im?.data) map.image = { width: im.width, height: im.height, data: null }; else if (im?.getContext) im.width = im.height = 1; };   // it is on the GPU now
  return map;
}
/** Lets go of a cover's picture. All books share their shaders, and the next book of its kind starts from whatever picture they held last: three uploads
 *  that one once more, so something must be left of it. */
function letGo(map) { if (!map) return; map.dispose(); map.onUpdate = null; if (map.image && 'data' in map.image) map.image = { width: 1, height: 1, data: new Uint8Array(4) }; }
/** Paper seen at its cut: a little darker and warmer than the page. */
const cutOf = (paper) => new THREE.Color(paper).multiply(new THREE.Color(0.90, 0.86, 0.78)).getHex();
/** The photograph all cloth covers are dyed by, fetched with the first of them. Without it they are dyed evenly. */
let tone = null;
const clothTone = () => (tone ??= fetchBytes('/library/eidoverse/assets/book_materials/cloth_tone.jpg').then((b) => setClothTone(THREE, new Blob([b]))).catch((e) => { console.warn('[books] the photograph of cloth could not be loaded', e); }));
/** A number of its own for each copy, the same for everyone: no two are dyed and rubbed alike. */
const seedOf = ({ id }) => [...String(id)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7);
async function makeLooks(h) {
  const { book } = h, paper = hex(book.paper ?? DEF.paper), px = h.fine ? COVER_PX.near : COVER_PX.far, map = await coverArt(h, px);
  const endpaper = book.endpaper ? await imageTexture(book.endpaper, false).catch((e) => { console.warn(`[books] ${book.endpaper} could not be loaded`, e); return null; }) : null;
  const lining = plain(endpaper ? 0xffffff : paper, 0.94); if (endpaper) lining.map = endpaper;
  const finish = book.finish ?? DEF.finish; if (finish === 'cloth') await clothTone();
  h.bare = !!h.lacks; h.px = px; h.looks = { cloth: coverMaterial(THREE, TSL, { map, color: hex(book.cloth ?? DEF.cloth), finish, seed: seedOf(h) }), lining, edge: plain(book.edges === undefined ? cutOf(paper) : hex(book.edges), 0.92), spread: plain(paper, 0.9) };
}
/** Its cover's picture again, at the size it is seen now. */
async function resizeCover(h, px) {
  h.px = px; const own = h.looks.cloth.userData.book; if (!own.map) return;
  const map = await coverArt(h, px); if (!live(h) || h.px !== px || (h.lacks && !h.bare)) { letGo(map); return; }   // (the cover it has is better than one without its pictures)
  h.bare = !!h.lacks;
  letGo(own.map); own.map = map;
}
function makeRig(h) {
  const { book, looks } = h, { w, h: high, t } = bookSize(book), { lip, round } = spineOf(t), spec = { boardLen: w, halfH: high / 2, halfT: t / 2, lip, round };
  const rig = makeBookRig(THREE, { ...spec, uJoint: solveWrapLayout(spec), liningFit: true, pages: leavesOf(book.pages), bandColors: [hex(DEF.paper), hex(book.cloth ?? DEF.cloth)] }, looks, { tsl: TSL, log: () => {} });
  h.pages = bookPages(book.src, { pages: book.pages, aspect: rig.metrics.LEAF_W / rig.metrics.LEAF_H }); rig.setSpreadSource(h.pages);
  rig.layFlat(); rig.root.position.set((lip + round) / 2, -rig.seatBox().min.y, 0);
  return rig;
}
/** Compiles what it draws before it is shown: a mesh is only compiled visible, uncut and with something to draw. */
function warmBook(h, root) {
  const meshes = []; root.traverse((o) => { if (o.isMesh && !o.userData.bookSide) meshes.push(o); });
  return warm(`book ${String(h.id).slice(0, 24)}`, async () => {
    let since = performance.now();
    for (const m of meshes) {
      if (!live(h)) return;
      const { visible, frustumCulled, geometry: g } = m, n = g.instanceCount; m.visible = true; m.frustumCulled = false; if (n === 0) g.instanceCount = 1;
      try { await renderer.compileAsync(m, camera, scene).catch(() => {}); } finally { m.visible = visible; m.frustumCulled = frustumCulled; if (n === 0 && g.instanceCount === 1) g.instanceCount = 0; }
      if (performance.now() - since > WARM_MS) { await nextFrame(); since = performance.now(); }   // after the first book of its kind there is nothing left to compile
    }
  });
}
/** What stands for an open book too far off for its pages: a cover plate and two stacks of paper. */
function makeFar(h) {
  const { w, h: high, t } = bookSize(h.book), g = new THREE.Group(), { looks } = h;
  for (const [x, y, z, sx, sy, sz, m] of [[0, 0, 0, 2 * w, t * 0.12, high, plain(hex(h.book.cloth ?? DEF.cloth), 0.9)], [-w / 2, t * 0.12, 0, w * 0.94, t * 0.4, high * 0.94, looks.spread], [w / 2, t * 0.12, 0, w * 0.94, t * 0.4, high * 0.94, looks.spread]]) {
    const o = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz).translate(x - w / 2, y + sy / 2, z), m); g.add(o);
  }
  return dress(g);
}

// ---- its life. It has one of three bodies: a still copy while it lies shut, the rig while it moves or lies open, a far one beyond that.
/** Which body fits it now. */
const bodyFor = (h) => (h.ready ? (atRest(h) ? 'still' : 'rig') : !h.target.open ? 'still' : h.wants ? 'rig' : 'far');
const hasBody = (h, which) => (which === 'rig' ? h.ready : !!h[which] && (which !== 'still' || h.stillAt === placeOf(h.ready ? h.vis : h.target)));
/** Where a shut one lies: from its front cover always in one place, from its back in another for every opening (shared/book.js bookBox). */
function placeOf({ side, spread }) { return side === 'back' ? spread : 'front'; }
function makeStill(h) {
  const still = dress(h.rig.still()); drop(h, 'still');   // in this order: the shaders of the one that goes stay in use
  h.still = still; h.stillAt = atRest(h) ? placeOf(h.vis) : null; still.visible = false; h.group.add(still);   // (null: taken of an open one, to be shown nowhere)
}
/** Shows the body that fits, once it is there; until then what stood there stays. */
function show(h) {
  const which = bodyFor(h); if (which === 'still' && h.ready && !hasBody(h, which)) makeStill(h);
  if (!hasBody(h, which)) return;
  if (h.still) h.still.visible = which === 'still'; if (h.far) h.far.visible = which === 'far'; if (h.rig) h.rig.root.visible = which === 'rig';
  if (!h.rig) restAt(h);                                   // nothing moves it: what is seen is what its state says
  h.shown = h.group.visible = true; if (h.before) { bury(h.before); h.before = null; }
}
function drop(h, part) {
  const o = part === 'rig' ? h.rig?.root : h[part]; if (!o) return;
  o.removeFromParent(); discardNow(o);
  if (part === 'rig') { h.ready = false; h.rig.dispose(); h.pages.close(); h.pages = null; }
  else { const kept = Object.values(h.looks); o.traverse((m) => { if (!m.isMesh) return; m.geometry.dispose(); for (const x of [m.material].flat()) if (!kept.includes(x)) x.dispose(); }); }
  h[part] = null;
}
/** Frees all of it. */
function bury(h) {
  for (const part of ['rig', 'still', 'far']) drop(h, part);
  h.group.removeFromParent(); discardNow(h.shade); for (const m of [...h.body.children, h.shade]) m.geometry.dispose();
  if (h.looks) { letGo(h.looks.cloth.userData.book.map); for (const m of Object.values(h.looks)) m.dispose(); }
}
/** Makes the body it lacks: the far one, or its rig, and with it the still copy, which is the rig's, held still, so that nothing jumps when one
 *  takes the other's place. What is seen now stays until then. */
async function make(h, far) {
  h.coming = true;
  try {
    if (!h.looks) await makeLooks(h);
    if (live(h) && far) { h.far = makeFar(h); h.far.visible = false; h.group.add(h.far); await warmBook(h, h.far); }
    else if (live(h)) {
      wakeSounds(); drop(h, 'rig'); const rig = await enqueue(() => (live(h) ? makeRig(h) : null));      // (nothing moves here yet: a good moment)
      if (rig) {
        h.rig = rig; rig.root.visible = false; h.group.add(dress(rig.root));
        // seen already, it is taken up as it was seen: what has been asked of it since, one sees it do
        if (h.shown) { const { vis } = h; vis.spread = Math.min(vis.spread, rig.maxPage); vis.flight = null; rig.setPage(vis.spread); rig.setOpen(vis.open, vis.side); } else layBook(h);
        if (!h.still || (atRest(h) && !hasBody(h, 'still'))) makeStill(h);   // an open one too: its shaders are there when it is first shut
        await warmBook(h, h.group); h.ready = true;
      }
    }
  } catch (e) { h.failed = performance.now(); if (live(h)) console.warn(`[books] ${h.id} could not be made`, e); }
  h.coming = false; reviewAt = -Infinity;
  if (live(h)) show(h); else if (!h.kept) bury(h);
}
function retire(h) { if (h.coming) h.group.removeFromParent(); else bury(h); }
function takeDown(id) {
  const h = shelf.get(id); if (!h) return;
  shelf.delete(id); if (h.before) bury(h.before); retire(h); bodyChanged(id);
}
function applyFrom(id, data) {
  const root = entities.get(id), have = shelf.get(id), now = data?.src === undefined ? null : bookNow(data), bad = now ? checkBook(data) : null;   // (without a src it stands for a hidden one: solid, not drawn)
  if (data?.src !== undefined && (!now || bad)) console.warn(`[books] ${id}: ${bad?.reason ?? 'it has no pages'}`);
  if (!now || bad || !root || root.userData.placeholder) { takeDown(id); return; }
  const key = specOf(id, data), target = { open: now.open, spread: now.opening, side: sideOf(now) }, lies = JSON.stringify([bookBox(data), now.open]);
  reviewAt = -Infinity;
  if (have?.key === key) {
    if (have.root !== root) { root.add(have.group); have.root = root; }
    have.book = data; have.target = target; if (!have.rig && have.d >= RIG_OPEN_M) restAt(have);
    if (have.lies !== lies) { have.lies = lies; layBody(have); }
    return;
  }
  const group = new THREE.Group(), body = makeBody(), shade = makeShade(); group.name = 'book'; group.add(body, shade); root.add(group);
  const h = { id, root, group, body, shade, key, book: data, title: titleOf(id, data), target, lies, vis: {}, rig: null, ready: false, still: null, far: null, looks: null, before: null, d: Infinity }; restAt(h);
  if (have) {   // while the changed book is made, the one before it stays to be seen
    have.body.removeFromParent(); h.before = have.shown ? have : have.before; have.kept = have.shown; have.before = null; if (!have.shown) retire(have);
  }
  shelf.set(id, h); layBody(h);
}
/** What it lies at, without a way there. */
const restAt = (h) => { Object.assign(h.vis, { open: h.target.open ? 1 : 0, spread: h.target.spread, side: h.target.side, flight: null }); };

let reviewAt = -Infinity;
const _at = new THREE.Vector3(), _eye = new THREE.Vector3(), _size = new THREE.Vector3();
/** How far off it looks: from its place, or from where it is drawn now (in a hand, on a ferry) if that is nearer, and as much less as it is larger than
 *  an ordinary book. */
function distanceOf(h) {
  const ent = state.st.entities[h.id]; if (!ent) return Infinity;
  h.root.updateWorldMatrix(true, false); const { w, h: high } = bookSize(h.book), s = h.root.getWorldScale(_size), side = Math.max(w, high) * Math.max(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
  return Math.min(residencyDistance(ent), h.root.getWorldPosition(_at).distanceTo(_eye) / Math.max(1, side / ORDINARY_M));
}
/** Gives the rig to the open books in sight and to the nearest shut ones, so that opening them needs no wait, and has what is missing made, the nearest first. */
/** Looks round: how far off each is, which body it needs, which cover. `frame`: from the frame loop, whose looks are some time apart; what lies in one
 *  place at two of them has its shade laid under it. */
function review(frame = false) {
  const near = [...shelf.values()], now = performance.now(); let making = 0, shut = 0, open = 0; camera.getWorldPosition(_eye);
  for (const h of near) { h.d = distanceOf(h); h.away = h.d >= SEEN_M; h.group.visible = !!h.shown && !h.away; if (h.coming) making++; }
  const first = (has) => (a, b) => a.d - (a[has] ? STAY_M : 0) - (b.d - (b[has] ? STAY_M : 0));   // among equals the one that has it keeps it
  const fine = new Set(near.filter((h) => h.d < NEAR_M + (h.fine ? SLACK_M : 0)).sort(first('fine')).slice(0, FINE)); near.sort(first('rig'));
  for (const h of near) {
    const slack = h.rig ? SLACK_M : 0; h.wants = h.target.open ? h.d < RIG_OPEN_M + slack && open++ < RIGS_OPEN : h.d < RIG_SHUT_M + slack && shut++ < RIGS_SHUT;
    h.fine = fine.has(h);
    if (h.failed && now - h.failed > AGAIN_MS) h.failed = 0;
    if (h.away && h.ready && !h.coming) { drop(h, 'rig'); restAt(h); }
    if (h.failed || h.coming || h.away) continue;
    if (h.ready && !h.wants && (h.target.open ? h.far : atRest(h))) { drop(h, 'rig'); restAt(h); }
    const far = h.target.open && !h.wants && !h.far;
    if ((far || !hasBody(h, bodyFor(h)) || (h.wants && !h.rig)) && making < MAKING) { making++; void make(h, far); } else show(h);
    if (frame) layShade(h);
    if (h.ready && h.vis.open > 0 && !h.vis.flight) h.rig.inked();
    const px = h.fine ? COVER_PX.near : COVER_PX.far; if (h.looks && (px !== h.px || (h.lacks && now - h.lacks > AGAIN_MS))) void resizeCover(h, px).catch(() => {});
  }
}
const CUES = { open: (h, sec) => void bookCue(h, 'open', sec), close: (h, sec) => void bookCue(h, 'close', sec), page: (h, sheets) => void bookCue(h, sheets > 1 ? 'fan' : 'page') };
/** Per frame (main.js). */
export function tickBooks(dt, now = performance.now()) {
  if (!shelf.size) return;
  if (now - reviewAt > REVIEW_MS) { reviewAt = now; review(true); }
  for (const h of shelf.values()) { if (!h.ready) continue; const rest = atRest(h); if (!rest) advanceBook(h, dt, CUES); if (!rest || !h.rested) show(h); h.rested = rest; }
}

const _along = new THREE.Vector3();
/** A click opens a shut book and turns the page it lands on; on the case round the pages, and where there is no page left, it shuts it. While it
 *  still swings open its pages aren't there to be hit: then the half counts, or a second click would shut it again. */
onSpot('book', (id, { object, point, from }) => {
  const h = shelf.get(id), half = object?.userData.bookSide; if (!h || !half) return null;
  if (!h.target.open) return 'open';
  const side = h.ready && h.vis.open === 1 && from ? h.rig.pageAt(from, _along.subVectors(point, from)) : half === 'left' ? -1 : 1, want = side < 0 ? 'prev' : side > 0 ? 'next' : 'close';
  return bookBars(h.book, want) ? 'close' : want;
});
bus.on('comp', ({ id, type, data }) => { if (type === 'book') applyFrom(id, data); else if (type === 'label' && shelf.has(id)) applyFrom(id, bagOf(id)?.book); });
bus.on('realized', ({ id, phase }) => { if (phase === 'swap') shelf.get(id)?.group.removeFromParent(); });
bus.on('entity', ({ id, kind }) => {
  if (kind === 'remove' || kind === 'demote') takeDown(id);
  else if (kind === 'spawn') { const h = shelf.get(id), root = entities.get(id); if (h && root && h.root !== root) { root.add(h.group); h.root = root; } }
});
bus.on('world-reset', () => { for (const id of [...shelf.keys()]) takeDown(id); });

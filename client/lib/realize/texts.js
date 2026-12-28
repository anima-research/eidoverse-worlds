import { THREE, camera, renderer } from '../core.js';
import { textureAnisotropy } from '../render/anisotropy.js';
import { bus } from '../base.js';
import { entities, drawnBagOf } from '../world.js';
import { net, replica } from '../net.js';
import { getPlayValue, nameSent, onPlayChange } from '../play-values.js';
import { layoutLines } from '../../../shared/text.js';
import { formatSignText, resolveVar } from '../../../shared/vars.js';
import { COMPONENTS } from '../../../shared/protocol/component-spec.js';

const D = COMPONENTS.text.defaults;
const LINE_PX = 96, MAX_PX = 2048, MAX_EXTENT = 30;
export const FONT = (px) => `600 ${px}px system-ui, "Segoe UI", "Noto Sans", "Noto Sans CJK JP", "Noto Sans Arabic", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"`;
const signs = new Map();
const pending = new Map();
export const _signs = signs;

const lumaOf = (c) => { const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255; return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
const css = (c) => `#${(c >>> 0).toString(16).padStart(6, '0')}`;

function paintSign(v) {
  const size = v.size ?? D.size, width = v.width ?? D.width;
  const fontPx = Math.round(LINE_PX * 0.8);
  const cv = document.createElement('canvas'); const ctx = cv.getContext('2d');
  ctx.font = FONT(fontPx);
  const maxW = (width / size) * LINE_PX;
  const lines = layoutLines(v.text ?? '', maxW, (s) => ctx.measureText(s).width);
  const pad = Math.round(LINE_PX * 0.25);
  const textW = Math.min(maxW, Math.max(1, ...lines.map((l) => ctx.measureText(l.text).width)));
  let W = Math.ceil(textW + pad * 2), H = Math.ceil(lines.length * LINE_PX + pad * 2);
  const k = Math.min(1, MAX_PX / Math.max(W, H));
  cv.width = Math.max(2, Math.round(W * k)); cv.height = Math.max(2, Math.round(H * k));
  ctx.scale(k, k); ctx.font = FONT(fontPx); ctx.textBaseline = 'middle';
  if (Number.isInteger(v.background)) {
    ctx.fillStyle = css(v.background); ctx.beginPath(); ctx.roundRect?.(0, 0, W, H, pad) ?? ctx.rect(0, 0, W, H); ctx.fill();
  }
  const color = Number.isInteger(v.color) ? v.color : D.color;
  const outline = v.outline !== false; const edge = Number.isInteger(v.outlineColor) ? css(v.outlineColor) : lumaOf(color) > 0.5 ? '#000' : '#fff';
  lines.forEach((l, i) => {
    const y = pad + (i + 0.5) * LINE_PX; const align = v.align ?? D.align;
    ctx.direction = l.dir; ctx.textAlign = align === 'center' ? 'center' : (align === 'left') !== (l.dir === 'rtl') ? 'left' : 'right';
    const x = ctx.textAlign === 'center' ? W / 2 : ctx.textAlign === 'left' ? pad : W - pad;
    if (outline) { ctx.lineWidth = fontPx / 6; ctx.lineJoin = 'round'; ctx.strokeStyle = edge; ctx.strokeText(l.text, x, y); }
    ctx.fillStyle = css(color); ctx.fillText(l.text, x, y);
  });
  return { canvas: cv, w: (W / LINE_PX) * size, h: (H / LINE_PX) * size, lines: lines.length };
}

function drop(id) {
  const s = signs.get(id); if (!s) return;
  signs.delete(id); s.group.parent?.remove(s.group); s.geo.dispose(); s.tex.dispose(); for (const m of s.mats) m.dispose();
}
function holdExtent(root, group, p) {
  const s = root.getWorldScale(new THREE.Vector3()), big = Math.max(p.w, p.h) * Math.max(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
  group.scale.setScalar(big > MAX_EXTENT ? MAX_EXTENT / big : 1);
}
function build(id, v) {
  const root = entities.get(id); if (!root) { pending.set(id, v); return; }
  pending.delete(id);
  const key = JSON.stringify(v);
  if (signs.get(id)?.key === key && signs.get(id).group.parent === root) return;
  const p = paintSign(v);
  const tex = new THREE.CanvasTexture(p.canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = textureAnisotropy(renderer, 4);
  const was = signs.get(id);
  if (was && was.group.parent === root && (was.v.lit ?? D.lit) === (v.lit ?? D.lit) && (was.v.billboard ?? D.billboard) === (v.billboard ?? D.billboard)) {   // the same sign painted again: another size, colour or word
    const geo = new THREE.PlaneGeometry(p.w, p.h); for (const m of was.group.children) m.geometry = geo; was.mats[0].map = tex; was.geo.dispose(); was.tex.dispose();
    holdExtent(root, was.group, p); Object.assign(was, { v, key, tex, geo, w: p.w, h: p.h, lines: p.lines }); return;
  }
  drop(id);
  const M = v.lit === 'scene' ? THREE.MeshStandardMaterial : THREE.MeshBasicMaterial;
  const mat = new M({ map: tex, transparent: true, alphaTest: 0.02, ...(M === THREE.MeshStandardMaterial ? { roughness: 0.95, metalness: 0 } : {}) });
  const geo = new THREE.PlaneGeometry(p.w, p.h);
  const group = new THREE.Group(); group.name = 'sign'; group.userData.sign = id;
  const front = new THREE.Mesh(geo, mat); front.position.z = 0.002; group.add(front);
  if ((v.billboard ?? D.billboard) === 'off') { const back = new THREE.Mesh(geo, mat); back.rotation.y = Math.PI; back.position.z = -0.002; group.add(back); }
  root.add(group);
  holdExtent(root, group, p);
  signs.set(id, { v, key, group, tex, mats: [mat], geo, w: p.w, h: p.h, lines: p.lines });
}
function resolveSignText(id, text) {
  if (typeof text !== 'string' || !text.includes('{{') || !replica.st) return text;
  const myActor = typeof net.actor === 'string' ? net.actor : null;
  return formatSignText(text, (name) => {
    const found = resolveVar(replica.st, id, name);
    if (!found || found.resolved.seenBy === 'nobody') return null;
    const pv = getPlayValue(`${found.ownerId}/${found.comp}`, found.resolved.per === 'person' ? myActor : null);
    if (pv === undefined && found.def.start === undefined && found.resolved.seenBy !== 'everyone' && found.resolved.seenBy !== 'self') return null;
    return { def: found.resolved, value: pv !== undefined ? pv : found.resolved.start };
  }, nameSent);
}
function applyFrom(id, data) {
  if (data == null || typeof data !== 'object' || typeof data.text !== 'string') { pending.delete(id); drop(id); return; }
  const liveText = getPlayValue(`${id}/text.text`, null);
  const rawText = typeof liveText === 'string' ? liveText : data.text;
  const shown = resolveSignText(id, rawText);
  const eff = shown !== data.text ? { ...data, text: shown } : data;
  build(id, eff);
}
function refreshTemplateSigns() {
  for (const id of new Set([...signs.keys(), ...pending.keys()])) {
    const base = drawnBagOf(id)?.text;
    if (typeof base?.text === 'string' && base.text.includes('{{')) applyFrom(id, base);
  }
}

const _q = new THREE.Quaternion(), _pq = new THREE.Quaternion(), _p = new THREE.Vector3(), _c = new THREE.Vector3(), _m = new THREE.Matrix4(), _up = new THREE.Vector3(0, 1, 0);
/** Per frame: billboards turn toward this viewer (yaw: about world up; full: facing, world up kept). */
export function tickTexts() {
  if (!signs.size) return;
  camera.getWorldPosition(_c);
  for (const s of signs.values()) {
    const mode = s.v.billboard ?? D.billboard; if (mode === 'off' || !s.group.parent) continue;
    s.group.getWorldPosition(_p);
    const to = _c.clone().sub(_p); if (mode === 'yaw') to.y = 0;
    if (to.lengthSq() < 1e-8) continue;
    _m.lookAt(to.normalize(), new THREE.Vector3(0, 0, 0), _up);
    _q.setFromRotationMatrix(_m);
    s.group.parent.getWorldQuaternion(_pq);
    s.group.quaternion.copy(_pq.invert().multiply(_q));
  }
}

bus.on('comp', ({ id, type, data }) => {
  if (type === 'text') applyFrom(id, data);
  else if (typeof type === 'string' && type.startsWith('var:')) refreshTemplateSigns();
});
onPlayChange((msg) => {
  if (!Array.isArray(msg?.values)) return;
  let anyVar = msg.full === true;
  for (const item of msg.values) {
    if (typeof item?.addr !== 'string') continue;
    if (item.addr.endsWith('/text.text')) {
      const id = item.addr.slice(0, -'/text.text'.length);
      const base = drawnBagOf(id)?.text ?? signs.get(id)?.v;
      if (base) applyFrom(id, base);
    } else if (item.addr.includes('/var:')) {
      anyVar = true;
    }
  }
  if (anyVar) refreshTemplateSigns();
});
bus.on('entity', ({ id, kind }) => {
  if (kind === 'remove') { pending.delete(id); drop(id); }
  else if (kind === 'demote') { const s = signs.get(id); if (s) { pending.set(id, s.v); drop(id); } }
  else if (kind === 'spawn' || kind === 'placeholder') { const v = pending.get(id) ?? signs.get(id)?.v ?? drawnBagOf(id)?.text; if (v) { drop(id); build(id, v); } }
});
bus.on('world-reset', () => { pending.clear(); for (const id of [...signs.keys()]) drop(id); });

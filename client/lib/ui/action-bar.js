import { onScreen } from '../render/frame-budget.js';
import { makeFrame, chromeCost } from './windows.js';
import { bus } from '../base.js';
import { ANIM_ORDER, ANIM_ICONS } from './anim-names.js';
import { escapeHtml } from './markup.js';
import { getMe } from '../player/my-body.js';
import { registerXRPanel } from '../xr/xr-panels.js';
import { register as registerAction } from './actions.js';
import { myState, setPosture, sitHere, standUp, getPosture, loopAnim } from '../player/controller.js';
const POSTURES = ['sit', 'stand', 'lie'];
// one path each: a second dismount in the same tick reads as the escape's repeat press (local-body.js dismountMe)
function posture(k) {
  if (k === 'sit') sitHere();
  else if (k === 'stand') standUp();
  else setPosture('lie');
}
let litAnim = null, litUntil = 0;

export function canPlayAnim(me, name) {
  if (!me?.vrm || me.vrm.humanoid) return true;
  const clips = me.vrm.userData?.bodyTags?.clips;
  return Boolean(clips && Object.hasOwn(clips, name) && me.actions?.[name]);
}
/** One press of an anim's button: play it, or stop it if it is the loop already playing. False: this body can't. */
export function triggerAnim(name) {
  const me = getMe();
  if (me && !canPlayAnim(me, name)) {
    bus.emit('anim-unsupported', { name });
    return false;
  }
  if (getPosture() === name) { setPosture(null); return true; }
  if (loopAnim(name)) return true;
  me?.playOnce(name);
  myState.anim = name;
  litAnim = name; litUntil = performance.now() + 1500;
  return true;
}

const GLYPH = { wave: '👋', cheer: '🙌', dance: '💃', point: '👉', salute: '🫡', clap: '👏' };

export function initActionBar() {
  const TILE = 32, GAP = 6, PAD = 7, ROW_H = 32;
  const widthFor = (cols) => cols * TILE + (cols - 1) * GAP + PAD * 2 + 2;
  const POSTURE_TILES = 3;
  const rowsFor = (cols) => Math.ceil((POSTURE_TILES + ANIM_ORDER.length) / cols);
  const heightFor = (cols) => rowsFor(cols) * ROW_H + (rowsFor(cols) - 1) * GAP;
  let snapT = null;
  const ALL = 9;
  const f = makeFrame('actions', {
    title: 'action bar', x: 'center', y: -10, w: widthFor(ALL), h: ROW_H,
      minW: widthFor(1), minH: ROW_H, hidden: true,
    onResize: (w) => { clearTimeout(snapT); snapT = setTimeout(() => snapTo(w), 180); },
  });

  const snapTo = (w) => {
    if (!ANIM_ORDER.length) return;
    const cols = Math.max(1, Math.min(POSTURE_TILES + ANIM_ORDER.length, Math.floor((w - PAD * 2 - 2 + GAP) / (TILE + GAP))));
    f._state.w = widthFor(cols); f._state.h = heightFor(cols);
    if (f._fit) f._fit(); else f._paint();
  };
  const roomFor = () => {
    let costL = 0, costR = 0;
    for (const sel of ['#dock', '#micbtn', '#earbtn', '#hudstatus']) {
      const g = document.querySelector(sel)?.getBoundingClientRect();
      if (g && g.width && g.top < 60 && g.bottom > 8) {
        const c = chromeCost(sel, g, innerWidth);
        costL = Math.max(costL, c.left); costR = Math.max(costR, c.right);
      }
    }
    const clearRight = costL;
    const room = innerWidth - 8 - Math.max(clearRight + 8, 8) - costR;
    if (!Number.isFinite(room)) return null;
    return Math.max(widthFor(1), room);
  };
  f.onShow(() => {
    const room = f._placed ? null : roomFor();
    snapTo(room == null ? f._state.w : room);
  });
  const grid = document.createElement('div');
  grid.className = 'tiles fixed';
  const tiles = new Map();
  let unregs = [];
  const fill = () => {
    grid.innerHTML = ''; tiles.clear();
    for (const off of unregs) off();
    unregs = [];
    for (const [k, em] of [['sit', '🪑'], ['stand', '🧍'], ['lie', '🛏️']]) {
      const b = document.createElement('button');
      b.className = 'tile posture';
      b.dataset.posture = k;
      b.title = k;
      b.innerHTML = emojiRenders(em) ? `<span class="tile-glyph" aria-hidden="true">${em}</span>` : `<span class="tile-word">${k}</span>`;
      b.onclick = () => { posture(k); paint(); };
      if (k === 'stand') { b.onpointerdown = () => bus.emit('escape-hold', true); b.onpointerup = b.onpointerleave = b.onpointercancel = () => bus.emit('escape-hold', false); }
      grid.appendChild(b);
      tiles.set(`posture:${k}`, b);
    }
    ANIM_ORDER.forEach((name, i) => {
      const b = document.createElement('button');
      b.className = 'tile';
      b.dataset.anim = name;
      b.title = i < 9 ? `${name} — key ${i + 1}` : name;   // main.js binds Digit1-9 only (G2-042)
      b.dataset.baseTitle = b.title;
      const em = ANIM_ICONS[name] ?? GLYPH[name] ?? '✨';
      b.innerHTML = emojiRenders(em) ? `<span class="tile-glyph" aria-hidden="true">${escapeHtml(em)}</span>` : `<span class="tile-word">${escapeHtml(name)}</span>`;
      b.onclick = () => { triggerAnim(name); paint(); };
      grid.appendChild(b);
      tiles.set(name, b);
      unregs.push(registerAction({ id: `bar:${name}`, title: name, group: 'action bar', keywords: ['action', 'gesture'],
        icon: emojiRenders(em) ? em : undefined, key: i < 9 ? String(i + 1) : undefined, run: b.onclick }));
    });
    unregs.push(registerAction({ id: 'posture:stand', title: 'stand up', group: 'body', keywords: ['posture', 'get up'], icon: 'personStanding',
      run: () => { posture('stand'); paint(); } }));
    if (f._state) snapTo(f._state.w);
  };
  const paint = () => {
    const me = getMe();
    const lit = myState.anim ?? (performance.now() < litUntil ? litAnim : null);
    for (const [n, b] of tiles) {
      if (n.startsWith('posture:')) {
        b.classList.toggle('on', myState.clip === n.slice(8) || (n === 'posture:sit' && myState.clip === 'sitchair'));
      } else {
        const ok = canPlayAnim(me, n);
        b.classList.toggle('on', ok && (lit === n || getPosture() === n));
        b.style.opacity = ok ? '' : '0.35';
        if (b.dataset.baseTitle) b.title = ok ? b.dataset.baseTitle : `${n} — not on this body`;
      }
    }
  };
  fill();
  bus.on('animnames-updated', fill);
  f.onShow(paint);
  // a headset draws this frame's DOM even while it is closed on the desktop (xr/dom-quad.js)
  setInterval(() => { if (onScreen() && (f.visible || f.el.closest('#xr-stage'))) paint(); }, 500);
  f.body.appendChild(grid);
  // the same bar as a VR quad; names, not emoji (a canvas fillText of a missing glyph paints nothing)
  registerXRPanel({
    id: 'actions', title: 'action bar',
    fields: () => [...POSTURES.map((k) => ({ t: 'btn', k, label: k })), ...ANIM_ORDER.map((name) => ({ t: 'btn', k: name, label: name }))],
    dispatch: (k) => { if (POSTURES.includes(k)) posture(k); else if (ANIM_ORDER.includes(k)) triggerAnim(k); },
  });
  return f;
}

const emojiCache = new Map();
function emojiRenders(s) {
  if (emojiCache.has(s)) return emojiCache.get(s);
  let ok = true;
  try {
    const cv = document.createElement('canvas'); cv.width = cv.height = 24;
    const g = cv.getContext('2d');
    g.textBaseline = 'top'; g.font = '20px system-ui, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    g.fillStyle = '#000'; g.fillText(s, 0, 0);
    const d = g.getImageData(0, 0, 24, 24).data;
    let chroma = 0, ink = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 40) continue; ink++;
      const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
      if (mx - mn > 24) chroma++;
    }
    ok = ink > 0 && chroma > 4;
  } catch { ok = true; }
  emojiCache.set(s, ok);
  return ok;
}

const nameSvg = (t) => `<svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 26 26"><text x="13" y="16" font-family="system-ui, sans-serif" font-size="${t.length > 6 ? 5.5 : 7}" font-weight="600" text-anchor="middle" fill="#f2f7f5">${escapeHtml(t)}</text></svg>`;   // a name is the world's data: escaped, or a bare & blanks the image
export function ringActionEntries() {
  return [
    ...POSTURES.map((k) => ({ svg: nameSvg(k), label: k, on: () => (k === 'lie' ? getPosture() === 'lie' : k === 'sit' ? getPosture() === 'sit' : false), close: true, act: () => posture(k) })),
    ...ANIM_ORDER.map((name) => ({ svg: nameSvg(name), label: name, on: () => getPosture() === name, close: true, act: () => triggerAnim(name) })),
    ...['unstuck', 'respawn'].map((cmd) => ({ svg: nameSvg(cmd), label: cmd, close: true, act: () => bus.emit('command', { cmd }) })),
  ];
}

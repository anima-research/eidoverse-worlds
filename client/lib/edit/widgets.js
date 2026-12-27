import { svg as strokeSvg, rsvg, has as hasIcon, fsvg, hasFill, hasLine, stroke as strokeIcon } from '../ui/icons.js';
import { EDIT as T, EDIT_VR as V, pictoRuns, hasPicto } from './theme.js';
import { KEYHINTS, onEscape, withKeys } from './key-hints.js';
import { makeColorWheel } from './color-wheel.js';

export const R2D = 180 / Math.PI;
export const iconSvg = (name, size = 18) => (hasIcon(name) ? strokeSvg(name, size) : hasFill(name) ? fsvg(name, size) : '');
const IN = (V.rowH - V.minHit) / 2;
const openPickers = new Set();
const RECENT_KEY = 'eido-recent-colours', RECENT_MAX = 12;
let recent = null;
function recentColours() {
  if (recent) return recent;
  try { const r = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); recent = Array.isArray(r) ? r.filter(Number.isInteger).slice(0, RECENT_MAX) : []; } catch { recent = []; }
  return recent;
}
function noteRecent(c) {
  recent = [c, ...recentColours().filter((x) => x !== c)].slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch {}
}
const PAL = [0xffffff, 0xffd9a0, 0xff8a5c, 0xe05a5a, 0x7cc47c, 0x5fa8ff, 0xb48cff, 0x202020];
const ACTION_ICON = { '✕': 'x' };
const TILE_COLS = 3;

/** Where a slider's bar with a soft end (`softMax`) ends for a value: its own end, or, for a value typed past it, the next 1, 2 or 5 with noughts (Blender's soft range). */
export function barEnd(max, v) {
  if (!(v > max)) return max;
  const p = 10 ** Math.floor(Math.log10(v) + 1e-9), end = [1, 2, 5, 10].map((k) => +(k * p).toPrecision(12)).find((x) => x >= v * (1 - 1e-9)); return Number.isFinite(end) ? end : v;
}
/** The descriptor facts every surface reads the same way (step/dp/unit/deg on a number, the slider's range, a colour's
 *  hex, a reference's face, a console's last line). The canvas painters and the DOM stepper all read through here, so a
 *  default (step 0.1, dp 2, a slider 0..1 by 0.01) is stated once. */
export const FACTS = {
  delta: (f) => (f.deg ? (f.step ?? 1) / R2D : (f.step ?? 0.1)),
  range: (f) => ({ lo: f.min ?? 0, hi: f.softMax !== undefined ? barEnd(f.softMax, +f.value) : f.max ?? 1, st: f.step ?? 0.01, dp: f.dp ?? 2, unit: f.unit ?? '' }),
  hex: (v) => '#' + (v ?? 0xffffff).toString(16).padStart(6, '0'),
  ref: (f) => (f.arming ? 'click a target…' : (f.value ?? '— pick —')),
  lastLine: (f) => String((f.lines ?? []).at(-1) ?? f.empty ?? ''),
};

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/** Set an element's text; in edit chrome (ro.icons) a mapped pictograph becomes its icons.js glyph —
 *  the same glyph the VR painter draws, so the two surfaces agree and no emoji font is relied on. */
export function put(e, s, icons) {
  s = String(s ?? '');
  if (!icons || !hasPicto(s)) { e.textContent = s; return e; }
  e.textContent = '';
  for (const r of pictoRuns(s)) {
    if (typeof r === 'string') e.append(r);
    else { const i = document.createElement('span'); i.className = 'sp-ico'; i.innerHTML = iconSvg(r.icon, 13); e.append(i); }
  }
  return e;
}

/** A number as build mode writes it (Maya's channel box): no trailing zeros, a bare 0, a leading 0 before a fraction:
 *  0.5 not 0.50, 0 not 0.00, 2 not 2.00. `dp` is the most decimals shown. */
export function trimNum(v, dp = 2) {
  let s = (+v).toFixed(dp);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

const treeScroll = new Map();
let treeDrag = null;

const ROW = {
  legacy(r, parent, P) { const { g, regions, C, font, pad, width, rowH, y } = P;
    const tree = parent.t === 'tree';
    const ind = tree ? (r.depth ?? 0) * 18 : 0;
    g.fillStyle = r.active ? 'rgba(143,232,200,0.16)' : C.row;
    g.fillRect(pad, y + 2, width - pad * 2, rowH - 4);
    const lx = pad + 10 + ind + (tree ? 26 : 0);
    const stop = tree ? width - pad - 34 - (r.mine != null ? 40 : 0) - 8 : width - pad;
    const fit = (t, w) => { t = String(t); if (w <= 0) return ''; if (g.measureText(t).width <= w) return t; while (t.length && g.measureText(t + '…').width > w) t = t.slice(0, -1); return t ? t + '…' : ''; };
    font(15, r.active ? 600 : 400); g.fillStyle = r.off ? C.label : C.text;
    const name = fit(String(r.idText != null && r.idFirst ? r.idText : r.label).slice(0, 34), stop - lx);
    g.fillText(name, lx, y + rowH * 0.62);
    if (tree && (r.sub || r.idText != null || r.badges?.length)) {
      const sx = lx + Math.min(220, g.measureText(name).width + 14);
      font(11); g.fillStyle = C.label;
      const sub = fit([r.idText != null ? (r.idFirst ? r.label : r.idText) : null, r.sub, ...(r.badges ?? [])].filter(Boolean).join(' · ').slice(0, 40), stop - sx);
      if (sub) g.fillText(sub, sx, y + rowH * 0.62);
    }
    regions.push({ x: pad, y, w: width * 0.6, h: rowH, action: parent.k ?? 'row', payload: r.id });
    if (tree && r.kids) {
      font(13); g.fillStyle = C.label; g.fillText(r.open === false ? '▸' : '▾', pad + ind - 4, y + rowH * 0.62);
      regions.unshift({ x: pad + ind - 8, y, w: 16, h: rowH, action: 'open', payload: r.id });
    }
    if (tree && r.enabled != null) {
      const s = 18, bx = pad + 10 + ind, by = y + (rowH - s) / 2;
      g.strokeStyle = C.label; g.lineWidth = 2; g.strokeRect(bx, by, s, s);
      if (r.enabled) { g.strokeStyle = C.accent; g.lineWidth = 3; g.beginPath(); g.moveTo(bx + s * 0.2, by + s * 0.55); g.lineTo(bx + s * 0.45, by + s * 0.8); g.lineTo(bx + s * 0.85, by + s * 0.2); g.stroke(); }
      if (r.offable !== false) regions.unshift({ x: bx - 4, y, w: s + 8, h: rowH, action: 'enable', payload: { id: r.id, on: !r.enabled } });
    }
    if (tree) {
      const bw = 34, bx = width - pad - bw;
      if (r.mine != null) {
        const ex = bx - bw - 6;
        g.fillStyle = r.mine ? C.mine : '#2a3342'; g.fillRect(ex, y + 7, bw, rowH - 14);
        g.save(); g.translate(ex + bw / 2, y + rowH / 2); g.strokeStyle = r.mine ? '#14100c' : C.text; strokeIcon(g, r.mine ? 'eyeOff' : 'eye', 20, 2); g.restore();
        regions.push({ x: ex, y: y + 7, w: bw, h: rowH - 14, action: 'myhide', payload: r.id });
      }
      g.fillStyle = r.locked ? C.accent : '#2a3342';
      g.fillRect(bx, y + 7, bw, rowH - 14);
      font(13, 600); g.fillStyle = r.locked ? '#14100c' : C.text;
      g.fillText(r.locked ? 'L' : 'l', bx + 12, y + rowH * 0.62);
      if (r.lockable !== false) regions.push({ x: bx, y: y + 7, w: bw, h: rowH - 14, action: 'lock', payload: r.id });
      return;
    }
    let bx = width - pad;
    for (const a of [...(r.actions ?? [])].reverse()) {
      const bw = Math.max(52, a.label.length * 9 + 18);
      bx -= bw + 6;
      g.fillStyle = a.danger ? C.danger : C.well;
      g.fillRect(bx, y + 7, bw, rowH - 14);
      font(13, 500); g.fillStyle = C.text;
      g.fillText(a.label, bx + 9, y + rowH * 0.6);
      regions.push({ x: bx, y: y + 7, w: bw, h: rowH - 14, action: a.k, payload: r.id });
    }
  },
  edit(r, parent, P) { const { g, regions, font, text, fill, box, icon, quietButton, pad, width, rowH, y } = P;
    const tree = parent.t === 'tree';
    const ind = tree ? (r.depth ?? 0) * 18 : 0;
    if (r.active) { fill(g, T.accentBg, 0, y, width, rowH); fill(g, T.accent, 0, y, 3, rowH); }
    else if (r.multi) fill(g, T.accentBg, 0, y, width, rowH);
    if (tree) for (let d = 1; d <= (r.depth ?? 0); d++) fill(g, T.line, pad + d * 18 - 9, y, V.minLine, rowH);
    const x0 = pad + ind + (tree ? 22 + 30 : 8);
    font(V.minText, r.active ? 600 : 400);
    const lockW = tree && r.locked != null ? V.minHit + 8 : 0;
    const eyeW = tree && r.mine != null ? V.minHit + 8 : 0;
    let right = width - pad - lockW - eyeW;
    if (!tree) {
      for (const a of [...(r.actions ?? [])].reverse()) {
        const ic = ACTION_ICON[a.label];
        font(V.minText, 500);
        const bw = ic ? V.minHit : Math.max(52, g.measureText(a.label).width + 20);
        right -= bw + 6;
        quietButton(right, y + IN, bw, V.minHit, a.label, a.danger, ic);
        regions.push({ x: right, y: y + IN, w: bw, h: V.minHit, action: a.k, payload: r.id });
      }
    }
    font(V.minText, r.active ? 600 : 400);
    const lw = text(g, r.idText != null && r.idFirst ? r.idText : r.label, x0, y + rowH / 2, r.dim || r.off ? T.dim : T.text, right - x0 - 8);
    if (tree && (r.sub || r.idText != null || r.badges?.length)) {
      font(V.minText); text(g, [r.idText != null ? (r.idFirst ? r.label : r.idText) : null, r.sub, ...(r.badges ?? [])].filter(Boolean).join(' · '), x0 + lw + 10, y + rowH / 2, T.dim, right - (x0 + lw + 10) - 8);
    }
    regions.push({ x: pad, y, w: width * 0.6, h: rowH, action: parent.k ?? 'row', payload: r.id });
    if (tree && r.kids) {
      icon(g, r.open === false ? 'chevronRight' : 'chevronDown', pad + ind + 9, y + rowH / 2, 18, T.dim);
      regions.unshift({ x: pad + ind - 8, y, w: 28, h: rowH, action: 'open', payload: r.id });
    }
    if (tree && r.enabled != null) {
      const s = 24, bx = pad + ind + 24, by = y + rowH / 2 - s / 2;
      if (r.enabled) { box(g, bx, by, s, s, T.well, T.accent, 4); icon(g, 'check', bx + s / 2, by + s / 2, 18, T.accent, 3); }
      else box(g, bx, by, s, s, T.well, T.dim, 4);
      if (r.offable !== false) regions.unshift({ x: bx - 4, y: y + IN, w: s + 8, h: V.minHit, action: 'enable', payload: { id: r.id, on: !r.enabled } });
    }
    if (tree && r.mine != null) {
      const bx = width - pad - lockW - V.minHit, by = y + IN;
      if (r.mine) box(g, bx, by, V.minHit, V.minHit, T.press, null);
      icon(g, r.mine ? 'eyeOff' : 'eye', bx + V.minHit / 2, by + V.minHit / 2, 20, r.mine ? T.mine : T.dim);
      regions.push({ x: bx, y: by, w: V.minHit, h: V.minHit, action: 'myhide', payload: r.id });
    }
    if (tree && r.locked != null) {
      const bx = width - pad - V.minHit, by = y + IN;
      if (r.locked) box(g, bx, by, V.minHit, V.minHit, T.press, null);
      icon(g, r.locked ? 'lock' : 'lockOpen', bx + V.minHit / 2, by + V.minHit / 2, 20, r.locked ? T.accent : T.dim);
      if (r.lockable !== false) regions.push({ x: bx, y: by, w: V.minHit, h: V.minHit, action: 'lock', payload: r.id });
    }
  },
};

/** The browser's own search-as-you-type list of timezones, this computer's first. One for the page. */
function zoneList() {
  const id = 'sp-timezones'; if (document.getElementById(id)) return id;
  const list = document.createElement('datalist'), mine = Intl.DateTimeFormat().resolvedOptions().timeZone; list.id = id;
  for (const z of [mine, ...Intl.supportedValuesOf('timeZone').filter((z) => z !== mine)]) list.append(new Option(z === mine ? 'where you are' : '', z));
  document.body.append(list); return id;
}
export const WIDGETS = {
  info: {
    dom(f, D) { const { row, setLabel, ro, el, put } = D;
      const s = put(el('span', 'sp-info'), f.value, ro.icons);
      if (f.role) s.setAttribute('role', f.role);
      // a long value is cut at the panel's edge: hover shows it whole, a click unfolds it in place
      // a short value carries no title of its own: an empty one would hide the row's hint (an element's title="" is 'no advice')
      const wraps = /\bsp-wrap\b|\bsp-title-ro\b/.test(f.cls ?? '');
      const full = () => { const t = s.textContent ?? ''; const long = !wraps && t.length > 40; if (long) s.title = t; else s.removeAttribute('title'); s.classList.toggle('sp-info-long', long); };
      full(); s.onclick = () => { if (s.classList.contains('sp-info-long')) s.classList.toggle('sp-info-open'); };
      row.append(s);
      row.update = (nf) => { setLabel(nf); put(s, nf.value, ro.icons); full(); };
    },
    legacy(f, P) { const { g, C, font, vx, rowH, y } = P;
      font(15); g.fillStyle = C.text; g.fillText(String(f.value ?? '').slice(0, 30), vx, y + rowH * 0.6);
    },
    edit(f, P) { const { g, X, W, mid, font, text } = P;
      font(); text(g, String(f.value ?? ''), X, mid, T.text, W);
    },
  },
  log: {
    dom(f, D) { const { row, el } = D;
      const pre = el('pre', 'sp-log');
      const put = (nf) => {
        const atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 8;
        pre.textContent = (nf.lines ?? []).length ? nf.lines.join('\n') : (nf.empty ?? '');
        pre.classList.toggle('empty', !(nf.lines ?? []).length);
        if (atBottom) pre.scrollTop = pre.scrollHeight;
      };
      put(f);
      row.append(pre);
      row.update = (nf) => put(nf);
    },
    legacy(f, P) { const { g, C, font, pad, rowH, y } = P;
      font(13); g.fillStyle = C.label; g.fillText(FACTS.lastLine(f).slice(0, 44), pad, y + rowH * 0.6);
    },
    edit(f, P) { const { g, mid, pad, width, font, text } = P;
      font(); text(g, FACTS.lastLine(f), pad, mid, T.dim, width - pad * 2);
    },
  },
  num: {
    dom(f, D) { const { row, label, setLabel, edit, ro, el, stepper } = D;
      const st = stepper(f.value ?? 0, f, (v, o) => edit(f.k, v, null, o));
      if (f.driven && ro.icons) { const d = el('span', 'sp-drv', '~'); d.title = `driven by ${f.drivenBy ? `its ${f.drivenBy} (${f.driven})` : f.driven} — click to go to its card`;
        d.style.cursor = 'pointer'; d.onpointerdown = (e) => e.stopPropagation(); d.onclick = (e) => { e.stopPropagation(); edit('goto', f.driven); }; st.prepend(d); }
      row.append(st); row._st = st;
      row.update = (nf) => { setLabel(nf); st.update(nf); };
      if (label && ro.icons && !f.disabled) {
        label.classList.add('sp-chan');
        st.key = f.k; st.commitRun = (pairs) => edit('__run', pairs);
        const scope = () => row.closest?.('.schema-scroll') ?? row.parentElement;
        st.peers = () => (row.classList.contains('chan-sel') ? [...(scope()?.querySelectorAll('.sp-row.chan-sel') ?? [])].map((r) => r._st).filter((x) => x && x !== st) : []);
        const chans = () => [...(scope()?.querySelectorAll('.sp-row') ?? [])].filter((r) => r.querySelector('.sp-chan'));
        const selectRun = (a, b, keep) => { const L = chans(); const i = L.indexOf(a), j = L.indexOf(b); if (i < 0 || j < 0) return;
          if (!keep) for (const r of L) r.classList.remove('chan-sel'); for (let k = Math.min(i, j); k <= Math.max(i, j); k++) L[k].classList.add('chan-sel'); };
        const selectKey = (e) => {
          const sc = scope();
          const sel = [...(sc?.querySelectorAll('.sp-row.chan-sel') ?? [])];
          if (e.ctrlKey || e.metaKey) { row.classList.toggle('chan-sel'); if (sc) sc._chanAnchor = row; return; }   // keys: selectExtend
          if (e.shiftKey && sc?._chanAnchor?.isConnected) { selectRun(sc._chanAnchor, row, false); return; }   // keys: selectExtend
          const only = sel.length === 1 && sel[0] === row;
          for (const r of sel) r.classList.remove('chan-sel');
          if (!only) row.classList.add('chan-sel');
          if (sc) sc._chanAnchor = row;
        };
        st.bindScrub(label, (e) => { if (label._ranged) { label._ranged = false; return; } selectKey(e); });
        st.onSelectKey = selectKey;
        const rangeDrag = (src) => src.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; const y0 = e.clientY, x0 = e.clientX, keep = e.ctrlKey || e.metaKey;   // keys: selectExtend
          const move = (ev) => { if (!src._ranging) { if (st.scrubbing?.()) return; if (Math.abs(ev.clientY - y0) < 6 || Math.abs(ev.clientY - y0) < Math.abs(ev.clientX - x0)) return; src._ranging = true; src._ranged = true; src.blur?.(); }
            const over = document.elementFromPoint(x0, ev.clientY)?.closest?.('.sp-row'); const sc = scope(); if (over && chans().includes(over)) { selectRun(row, over, keep); if (sc) sc._chanAnchor = row; } };
          const up = () => { removeEventListener('pointermove', move, true); removeEventListener('pointerup', up, true); setTimeout(() => { src._ranging = false; src._ranged = false; }, 0); };
          addEventListener('pointermove', move, true); addEventListener('pointerup', up, true); });
        rangeDrag(label); rangeDrag(st.num);
      }
    },
    legacy(f, P) { const { vx, y, paintStepper } = P;
      paintStepper(f, +(f.value ?? 0), vx, y, f.k, null, f.dp);
    },
    edit(f, P) { const { X, W, y, stepper } = P;
      stepper(f, +(f.value ?? 0), X, y, Math.min(W, 240), f.k, null);
    },
  },
  range: {
    // a bar, and its number beside it to type or drag: typed, it may pass the bar's end, up to what the field takes
    dom(f, D) { const { row, setLabel, edit, el, stepper } = D;
      let { lo, hi, st, dp } = FACTS.range(f); const numOf = (v) => ({ ...f, value: v, min: lo, max: undefined, softMax: hi, step: st, dp, compact: true });
      const sl = el('input', 'sp-range'); sl.type = 'range'; const ends = () => { sl.min = lo; sl.max = hi; sl.step = st; };
      ends(); sl.value = f.value ?? lo; sl.disabled = !!f.disabled;
      const paint = () => sl.style.setProperty('--p', `${((sl.value - lo) / (hi - lo || 1)) * 100}%`);
      const num = stepper(+(f.value ?? lo), numOf(f.value ?? lo), (v, o) => { sl.value = v; paint(); edit(f.k, v, null, o); });
      paint();
      const face = () => { paint(); num.update({ ...numOf(+sl.value), mixed: false }); };
      // a bar let go after Esc still says input and change, by the pointer: until it lifts, they put it back where it was
      let from = +sl.value, gone = false, unlisten = null;
      const over = () => { unlisten?.(); unlisten = null; };
      const cancel = () => { over(); gone = true; sl.value = from; paint(); num.update(numOf(from)); edit(f.k, from, null, { live: true, end: true }); };
      sl.onpointerdown = () => { gone = false; from = +sl.value; };
      sl.onpointerup = () => setTimeout(() => { if (unlisten) (f.mixed ? sl.onchange : cancel)(); }, 0);   // back where it began: the browser says no change. Several that differ all show it, so it is one
      sl.onpointercancel = () => { if (unlisten) cancel(); else gone = true; };
      sl.oninput = () => { if (gone) { sl.value = from; return; } unlisten ??= onEscape(cancel); face(); edit(f.k, +sl.value, null, { live: true }); };
      sl.onchange = () => { over(); if (gone) return; face(); edit(f.k, +sl.value); };
      row.update = (nf, other) => { setLabel(nf); sl.disabled = num.num.disabled = !!nf.disabled; if (unlisten) return;
        const stretched = other ? -Infinity : hi;   // the bar grows with the value, once the write is taken, and stays: one that shrank would move under the hand. Another thing's bar is its own
        f = nf; ({ lo, hi, st, dp } = FACTS.range(f)); hi = Math.max(hi, stretched); ends();
        if (!num.scrubbing()) { sl.value = f.value ?? lo; paint(); } num.update(numOf(f.value ?? lo)); };
      row.append(sl, num);
    },
    legacy(f, P) { const { g, regions, C, font, pad, vx, width, rowH, y, roundRect } = P;
      const { lo, hi, st, dp } = FACTS.range(f);
      const v = Math.min(hi, Math.max(lo, +(f.value ?? lo)));
      const tw = width - pad - vx - 64, ty = y + rowH / 2, frac = (v - lo) / (hi - lo || 1);
      g.fillStyle = C.well; roundRect(g, vx, ty - 4, tw, 8, 4); g.fill();
      g.fillStyle = C.accent; roundRect(g, vx, ty - 4, Math.max(8, tw * frac), 8, 4); g.fill();
      g.beginPath(); g.arc(vx + tw * frac, ty, 9, 0, Math.PI * 2); g.fillStyle = C.text; g.fill();
      font(15); g.fillStyle = C.text; g.textAlign = 'right'; g.fillText(`${trimNum(v, dp)}${f.unit ?? ''}`, width - pad, y + rowH * 0.62); g.textAlign = 'left';
      regions.push({ x: vx - 6, y: y + 4, w: tw + 12, h: rowH - 8, action: f.k, slider: { lo, hi, st } });
    },
    edit(f, P) { const { g, regions, X, W, mid, y, pad, width, font, text, box } = P;
      const { lo, hi, st, dp } = FACTS.range(f);
      const v = Math.min(hi, Math.max(lo, +(f.value ?? lo)));
      const tw = W - 84, frac = (v - lo) / (hi - lo || 1);
      box(g, X, mid - 4, tw, 8, T.well, T.line, 4);
      box(g, X, mid - 4, Math.max(8, tw * frac), 8, T.accent, null, 4);
      g.beginPath(); g.arc(X + tw * frac, mid, 10, 0, Math.PI * 2); g.fillStyle = T.text; g.fill();
      font(); text(g, `${trimNum(v, dp)}${f.unit ?? ''}`, width - pad, mid, T.text, 80, 'right');
      regions.push({ x: X - 6, y: y + IN, w: tw + 12, h: V.minHit, action: f.k, slider: { lo, hi, st } });
    },
  },
  vec3: {
    editH: (_f, S) => S.rowH * 3,
    dom(f, D) { const { row, setLabel, edit, el, stepper } = D;
      const box = el('span', 'sp-vec');
      let cur = [...(f.value ?? [0, 0, 0])];
      const parts = cur.map((c, i) => stepper(c, f, (v, o) => {
        if (f.link) { cur = [v, v, v]; edit(f.k, cur, null, o); return; }
        cur = [...cur]; cur[i] = v; edit(f.k, cur, i, o);
      }));
      box.append(...parts);
      row.append(box);
      row.update = (nf) => { setLabel(nf); cur = [...(nf.value ?? cur)]; parts.forEach((p, i) => p.update({ value: cur[i] })); };
    },
    legacy(f, P) { const { pad, vx, width, y, paintStepper } = P;
      const seg = (width - vx - pad) / 3;
      (f.value ?? [0, 0, 0]).forEach((c, i) =>
        paintStepper(f, +c, vx + seg * i, y, f.k, f.link ? null : i, f.dp, seg - 8));
    },
    edit(f, P) { const { g, X, W, y, pad, rowH, labelW, font, text, stepper } = P;
      const AX = ['x', 'y', 'z'];
      (f.value ?? [0, 0, 0]).forEach((c, i) => {
        const yy = y + i * rowH;
        font(); text(g, `${f.label ?? ''} ${AX[i]}`.trim(), pad + labelW, yy + rowH / 2, T[AX[i]], labelW, 'right');
        stepper(f, +c, X, yy, Math.min(W, 240), f.k, f.link ? null : i);
      });
    },
  },
  enum: {
    editH: (f, S) => { S.font(); return S.rowH * S.enumLines(S.g, f, S.vw).length; },
    dom(f, D) { const { row, setLabel, edit, el } = D;
      const sel = el('select', 'sp-enum');
      sel.disabled = !!f.disabled;
      for (const o of f.options ?? []) {
        const op = new Option(o.label ?? String(o.v), String(o.v));
        op.selected = o.v === f.value;
        sel.append(op);
      }
      sel.onchange = () => { const o = (f.options ?? []).find((x) => String(x.v) === sel.value); edit(f.k, o ? o.v : sel.value); };
      row.append(sel);
      row.update = (nf) => { setLabel(nf); if (document.activeElement !== sel) sel.value = String(nf.value); };
    },
    legacy(f, P) { const { g, regions, C, font, pad, vx, width, rowH, y } = P;
      let bx = vx;
      for (const o of f.options ?? []) {
        const lab = String(o.label ?? o.v); const bw = Math.max(40, lab.length * 8 + 16);
        const on = o.v === f.value;
        g.fillStyle = on ? C.accent : '#2a3342';
        g.fillRect(bx, y + 7, bw, rowH - 14);
        font(13, on ? 600 : 400); g.fillStyle = on ? '#14100c' : C.text;
        g.fillText(lab, bx + 8, y + rowH * 0.62);
        regions.push({ x: bx, y: y + 7, w: bw, h: rowH - 14, action: f.k, payload: o.v });
        bx += bw + 4;
        if (bx > width - pad - 40) break;
      }
    },
    edit(f, P) { const { g, regions, X, W, y, rowH, font, text, box, enumLines } = P;
      const lines = enumLines(g, f, W);
      lines.forEach((line, li) => {
        for (const { o, x, w } of line) {
          const on = o.v === f.value, yy = y + li * rowH + IN;
          box(g, X + x, yy, w, V.minHit, on ? T.accent : T.well, on ? null : T.line);
          font(V.minText, on ? 600 : 400); text(g, String(o.label ?? o.v), X + x + w / 2, yy + V.minHit / 2, on ? '#ffffff' : T.text, w - 8, 'center');
          regions.push({ x: X + x, y: yy, w, h: V.minHit, action: f.k, payload: o.v });
        }
      });
    },
  },
  color: {
    // One swatch opens the picker in place: a wheel (color-wheel.js), red, green and blue and the hex to type, and the last
    // colours used. A drag on the wheel is seen as it goes and written once. A click anywhere else closes it.
    dom(f, D) { const { row, setLabel, edit, el, stepper } = D;
      const hex = FACTS.hex;
      let cur = f.value ?? 0xffffff, dis = !!f.disabled;
      const sw = el('div', 'sp-color sp-color-sw');
      sw.setAttribute('role', 'button'); sw.tabIndex = 0;
      const pick = el('div', 'sp-picker'), recentRow = el('div', 'sp-pick-row sp-pick-recent'), nums = el('div', 'sp-pick-nums');
      const wheel = makeColorWheel(el, (c, done) => { if (dis) return; if (done) commit(c); else { cur = c; show(); edit(f.k, c, null, { live: true, end: done === null }); } }, onEscape);
      const hexIn = el('input', 'sp-pick-hex'); hexIn.type = 'text'; hexIn.spellcheck = false; hexIn.maxLength = 7; hexIn.setAttribute('aria-label', 'hex');
      const SHIFT = [16, 8, 0], byte = (i) => cur >> SHIFT[i] & 255, one = (i, v) => ({ value: v, min: 0, max: 255, step: 1, dp: 0, compact: true });
      const rgb = ['R', 'G', 'B'].map((name, i) => { const st = stepper(byte(i), one(i, byte(i)), (v, o) => {
        const c = (cur & ~(255 << SHIFT[i])) | Math.min(255, Math.max(0, Math.round(v))) << SHIFT[i];
        if (o?.live) { cur = c; show(); edit(f.k, c, null, o); } else commit(c); });
        st.num.setAttribute('aria-label', name); const l = el('span', 'sp-pick-ch', name); nums.append(l, st); return st; });
      const cell = (c) => { const d = el('div', 'sp-pick-cell'); d.setAttribute('role', 'button'); d.style.background = hex(c); d.title = hex(c); d.dataset.c = c; d.onclick = () => commit(c); return d; };
      const paintRecent = () => { const rc = recentColours(); recentRow.replaceChildren(...rc.map(cell)); recentRow.hidden = !rc.length; mark(); };
      const mark = () => { for (const d of recentRow.children) d.classList.toggle('on', +d.dataset.c === cur); };
      const show = () => { sw.style.background = hex(cur); if (pick.hidden) return; if (document.activeElement !== hexIn) hexIn.value = hex(cur); wheel.show(cur, dis); rgb.forEach((st, i) => { if (!st.scrubbing()) st.update(one(i, byte(i))); }); mark(); };
      const away = (e) => { if (!row.isConnected) { document.removeEventListener('pointerdown', away, true); return; } if (!pick.contains(e.target) && e.target !== sw) setOpen(false); };
      const setOpen = (on) => { if (on && dis) return; openPickers[on ? 'add' : 'delete'](f.k); pick.hidden = !on; sw.classList.toggle('open', on); document[on ? 'addEventListener' : 'removeEventListener']('pointerdown', away, true); if (on) { paintRecent(); show(); } };
      function commit(c) { if (dis || !Number.isInteger(c)) return; cur = c; noteRecent(c); paintRecent(); show(); edit(f.k, c); }
      sw.onclick = () => setOpen(pick.hidden);
      sw.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(pick.hidden); } };   // keys: none — a focused swatch's Enter / Space (a button's own keys)
      hexIn.onchange = () => { const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hexIn.value.trim()); if (!m) { hexIn.value = hex(cur); return; } const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1]; commit(parseInt(h, 16)); };
      nums.append(el('span', 'sp-pick-ch', '#'), hexIn);
      pick.append(wheel.root, nums, recentRow);
      row.append(sw, pick);
      setOpen(openPickers.has(f.k)); show();
      row.update = (nf) => { setLabel(nf); dis = !!nf.disabled; if (dis && !pick.hidden) setOpen(false); if (wheel.busy() || rgb.some((st) => st.scrubbing())) return; cur = nf.value ?? cur; show(); };
    },
    legacy(f, P) { const { g, regions, C, vx, rowH, y } = P;
      const s = rowH - 14;
      g.fillStyle = FACTS.hex(f.value);
      g.fillRect(vx, y + 7, s * 1.6, s);
      g.strokeStyle = C.label; g.lineWidth = 1; g.strokeRect(vx, y + 7, s * 1.6, s);
      let bx = vx + s * 1.6 + 8;
      for (const c of PAL) {
        g.fillStyle = FACTS.hex(c);
        g.fillRect(bx, y + 9, s - 4, s - 4);
        regions.push({ x: bx, y: y + 9, w: s - 4, h: s - 4, action: f.k, payload: c });
        bx += s;
      }
    },
    edit(f, P) { const { g, regions, X, W, y, box } = P;
      const sw = 48;
      box(g, X, y + IN, sw, V.minHit, FACTS.hex(f.value), T.line);
      let bx = X + sw + 10;
      const cw = Math.max(20, Math.min(30, Math.floor((W - sw - 10) / PAL.length) - 4));
      for (const c of PAL) {
        box(g, bx, y + IN + (V.minHit - cw) / 2, cw, cw, FACTS.hex(c), c === f.value ? T.accent : T.line);
        regions.push({ x: bx - 2, y: y + IN, w: cw + 4, h: V.minHit, action: f.k, payload: c });
        bx += cw + 4;
      }
    },
  },
  check: {
    dom(f, D) { const { row, setLabel, edit, el } = D;
      const inp = el('input');
      inp.type = 'checkbox';
      inp.checked = !!f.value;
      inp.indeterminate = !!f.mixed;
      inp.disabled = !!f.disabled;
      let pending = null, rec = !!f.value, settle = f.settle;
      inp.onchange = () => { inp.indeterminate = false; pending = { v: inp.checked, until: performance.now() + 3000 }; edit(f.k, inp.checked);
        setTimeout(() => { if (pending && performance.now() >= pending.until) { pending = null; inp.checked = rec; } }, 3050); };
      inp.onmousedown = (e) => e.preventDefault();
      row.append(inp);
      row.update = (nf) => { setLabel(nf); const v = !!nf.value; rec = v;
        if (nf.settle !== settle) { settle = nf.settle; pending = null; }
        if (pending && v !== pending.v && performance.now() < pending.until) { inp.checked = pending.v; return; }
        pending = null; inp.checked = v; inp.indeterminate = !!nf.mixed; };
    },
    legacy(f, P) { const { g, regions, C, vx, rowH, y } = P;
      const s = rowH - 16;
      g.strokeStyle = C.label; g.lineWidth = 2;
      g.strokeRect(vx, y + 8, s, s);
      if (f.value) {
        g.strokeStyle = C.accent; g.lineWidth = 3;
        g.beginPath();
        g.moveTo(vx + s * 0.2, y + 8 + s * 0.55);
        g.lineTo(vx + s * 0.45, y + 8 + s * 0.8);
        g.lineTo(vx + s * 0.85, y + 8 + s * 0.2);
        g.stroke();
      }
      regions.push({ x: vx, y: y + 8, w: s, h: s, action: f.k, payload: !f.value });
    },
    edit(f, P) { const { g, regions, X, mid, y, box, icon } = P;
      const s = 24, bx = X, by = mid - s / 2;
      if (f.value) { box(g, bx, by, s, s, T.well, T.accent, 4); icon(g, 'check', bx + s / 2, by + s / 2, 18, T.accent, 3); }
      else box(g, bx, by, s, s, T.well, T.dim, 4);
      regions.push({ x: bx - 4, y: y + IN, w: Math.max(V.minHit, s + 8), h: V.minHit, action: f.k, payload: !f.value });
    },
  },
  text: {
    dom(f, D) { const { row, setLabel, edit, el } = D;
      const inp = f.multiline ? el('textarea', 'sp-text sp-textarea') : el('input', 'sp-text');
      if (f.multiline) { inp.rows = 4; inp.style.cssText = 'width:100%;min-height:4.5em;resize:vertical;font:inherit;font-size:12px';
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { inp.blur(); e.stopPropagation(); } else if (e.key !== 'Escape') e.stopPropagation(); });   // keys: jsonCommit
        inp.title = withKeys(f.hint, 'jsonCommit'); }
      else if (f.hint) inp.title = f.hint;
      let base = f.value ?? '';
      inp.value = base;
      inp.disabled = !!f.disabled;
      if (f.placeholder) inp.placeholder = f.placeholder;
      if (f.suggest === 'timezone') inp.setAttribute('list', zoneList());
      inp.onchange = () => { edit(f.k, inp.value); inp.blur(); };
      inp.onkeydown = (e) => { if (e.key === 'Escape') { inp.value = base; inp.blur(); e.stopPropagation(); } };
      row.append(inp);
      row.update = (nf) => { setLabel(nf); base = nf.value ?? ''; if (document.activeElement !== inp) inp.value = base; };
    },
    legacy(f, P) { const { g, C, font, vx, rowH, y } = P;
      font(15); g.fillStyle = C.label; g.fillText(String(f.value ?? '—').slice(0, 26), vx, y + rowH * 0.6);
    },
    edit(f, P) { const { g, X, W, mid, y, font, text, field } = P;
      // display-only in a headset (no keyboard): a sunken field showing the value, or the placeholder
      field(X, y + IN, W, V.minHit);
      const v = f.value ? String(f.value) : (f.placeholder ?? '—');
      font(); text(g, v, X + 8, mid, f.value ? T.text : T.dim, W - 16);
    },
  },
  json: {
    dom(f, D) { const { row, setLabel, edit, el } = D;
      const wrap = el('div', 'sp-json');
      const tog = el('button', 'sp-json-tog', '{ } JSON');
      const ta = el('textarea', 'sp-json-ta'); ta.spellcheck = false; ta.disabled = !!f.disabled; ta.title = withKeys(f.hint, 'jsonCommit');
      const err = el('div', 'sp-json-err');
      let base = f.value ?? '', open = !f.collapsed;
      const size = () => { ta.rows = Math.min(14, Math.max(3, ta.value.split('\n').length)); };
      const valid = () => {
        try { if (ta.value.trim()) JSON.parse(ta.value); err.textContent = ''; ta.classList.remove('bad'); return true; }
        catch (e) { err.textContent = String(e.message).replace(/^JSON\.parse: /, ''); ta.classList.add('bad'); return false; }
      };
      const show = () => { ta.hidden = !open; err.hidden = !open; tog.classList.toggle('on', open); };
      ta.value = base; size();
      tog.onclick = () => { open = !open; show(); if (open) ta.focus(); };
      ta.oninput = () => { size(); valid(); };
      ta.onblur = () => { if (ta.value !== base && valid()) edit(f.k, ta.value); };
      ta.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ta.blur(); }   // keys: jsonCommit
        else if (e.key === 'Escape') { ta.value = base; valid(); size(); ta.blur(); }
      };
      if (f.collapsed) wrap.append(tog);
      wrap.append(ta, err); show();
      row.append(wrap);
      row.update = (nf) => { setLabel(nf); base = nf.value ?? ''; ta.disabled = !!nf.disabled; if (document.activeElement !== ta) { ta.value = base; size(); valid(); } };
    },
    legacy(f, P) { const { g, C, font, vx, rowH, y } = P;
      font(13); g.fillStyle = C.label; g.fillText(String(f.value ?? '—').replace(/\s+/g, ' ').slice(0, 34), vx, y + rowH * 0.6); // display-only: no keyboard in a headset
    },
    edit(f, P) { const { g, X, W, mid, font, text } = P;
      font(); text(g, String(f.value ?? '—').replace(/\s+/g, ' '), X, mid, T.dim, W);
    },
  },
  ref: {
    dom(f, D) { const { row, setLabel, edit, el } = D;
      const wrap = el('div', 'sp-ref');
      const name = el('button', `sp-btn sp-ref-name${f.arming ? ' arming' : ''}`,
        FACTS.ref(f));
      name.disabled = !!f.disabled;
      name.title = f.value ? `target: ${f.value} — click to re-pick` : 'click, then click the target';
      name.onclick = () => edit(f.k);
      wrap.append(name);
      if (f.value != null && !f.arming) {
        const clr = el('button', 'sp-btn sp-ref-clear', '✕');
        clr.title = 'clear this reference';
        clr.disabled = !!f.disabled;
        clr.onclick = () => edit(f.k, null);
        wrap.append(clr);
      }
      row.append(wrap);
      row.update = (nf) => {
        setLabel(nf);
        name.classList.toggle('arming', !!nf.arming);
        name.textContent = FACTS.ref(nf);
      };
    },
    legacy(f, P) { const { g, regions, C, font, vx, rowH, y } = P;
      const txt = FACTS.ref(f);
      const bw = Math.max(120, txt.length * 8 + 24);
      g.fillStyle = f.arming ? C.accent : C.row;
      g.fillRect(vx, y + 6, bw, rowH - 12);
      font(15); g.fillStyle = f.arming ? '#14100c' : C.text;
      g.fillText(txt, vx + 10, y + rowH * 0.62);
      regions.push({ x: vx, y: y + 6, w: bw, h: rowH - 12, action: f.k });
      if (f.value != null && !f.arming) {
        const cx = vx + bw + 8;
        g.fillStyle = C.danger; font(15, 600);
        g.fillText('✕', cx, y + rowH * 0.62);
        regions.push({ x: cx - 4, y: y + 6, w: 24, h: rowH - 12, action: f.k, payload: null });
      }
    },
    edit(f, P) { const { g, regions, X, W, mid, y, font, text, box, quietButton } = P;
      const txt = FACTS.ref(f);
      const bw = Math.min(W - V.minHit - 8, Math.max(140, (font(), g.measureText(txt).width + 24)));
      box(g, X, y + IN, bw, V.minHit, f.arming ? T.accentBg : T.well, f.arming ? T.accent : T.line);
      font(); text(g, txt, X + 10, mid, T.text, bw - 20);
      regions.push({ x: X, y: y + IN, w: bw, h: V.minHit, action: f.k });
      if (f.value != null && !f.arming) {
        const cx = X + bw + 6;
        quietButton(cx, y + IN, V.minHit, V.minHit, '', true, 'x');
        regions.push({ x: cx, y: y + IN, w: V.minHit, h: V.minHit, action: f.k, payload: null });
      }
    },
  },
  btn: {
    dom(f, D) { const { row, edit, el } = D;
      const b = el('button', `sp-btn${f.danger ? ' danger' : ''}${f.icon ? ' sp-btn-ico' : ''}`);
      if (f.k) b.dataset.act = f.k;
      if (f.name) b.setAttribute('aria-label', f.name);
      const txt = el('span', '', f.label); txt.hidden = !f.label;
      let ico = f.icon ?? null; if (ico) b.innerHTML = iconSvg(ico, 14);
      b.append(txt);
      b.disabled = !!f.disabled; b.classList.toggle('on', !!f.on); if (!f.label && f.hint) b.title = f.hint;
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });   // keys: none — a focused button's Enter / Space
      b.onclick = () => edit(f.k);
      row.append(b);
      row.update = (nf) => { txt.textContent = nf.label; txt.hidden = !nf.label; b.classList.toggle('on', !!nf.on); if (!nf.label && nf.hint) b.title = nf.hint;
        if ((nf.icon ?? null) !== ico) { ico = nf.icon ?? null; b.querySelector('svg')?.remove(); if (ico) b.insertAdjacentHTML('afterbegin', iconSvg(ico, 14)); } };
    },
    legacy(f, P) { const { g, regions, C, font, pad, rowH, y } = P;
      const bw = Math.max(90, f.label.length * 9 + 24);
      g.fillStyle = f.danger ? C.danger : C.accent;
      g.fillRect(pad, y + 6, bw, rowH - 12);
      font(15, 600); g.fillStyle = f.danger ? C.text : '#14100c';
      g.fillText(f.label, pad + 12, y + rowH * 0.62);
      regions.push({ x: pad, y: y + 6, w: bw, h: rowH - 12, action: f.k });
    },
    edit(f, P) { const { g, regions, mid, y, pad, width, font, text, box, icon, quietButton } = P;
      font(V.minText, 500);
      const iw = f.icon ? 26 : 0;
      const bw = Math.min(width - pad * 2, Math.max(110, g.measureText(f.label).width + 32 + iw));
      if (f.danger) quietButton(pad, y + IN, bw, V.minHit, f.label, true);
      else {
        box(g, pad, y + IN, bw, V.minHit, T.press, null); font(V.minText, 500);
        const tw = Math.min(g.measureText(f.label).width, bw - 12 - iw);
        if (f.icon) icon(g, f.icon, pad + bw / 2 - (tw + iw) / 2 + 9, mid, 18, f.disabled ? T.faint : T.dim);
        text(g, f.label, pad + bw / 2 + iw / 2, mid, f.disabled ? T.dim : T.text, bw - 12 - iw, 'center');
      }
      regions.push({ x: pad, y: y + IN, w: bw, h: V.minHit, action: f.k });
    },
  },
  pop: {
    dom(f, D) { const { row, edit, el, openPop } = D;
      const b = el('button', `sp-btn sp-pop-btn${f.icon ? ' sp-btn-ico' : ''}`, f.label);
      if (f.icon) b.insertAdjacentHTML('afterbegin', iconSvg(f.icon, 14));
      b.title = f.hint ?? '';
      b.onclick = (e) => { e.stopPropagation(); openPop(b, f, (k) => edit(k)); };
      row.append(b);
      row.update = (nf) => { b.lastChild.textContent = nf.label; f = nf; };
    },
  },
  tiles: {
    editH: (f, S) => S.rowH * Math.max(1, Math.ceil((f.options ?? []).length / TILE_COLS)),
    dom(f, D) { const { row, edit, el } = D;
      const box = el('div', `sp-tiles${(f.options ?? []).some((o) => o.img) ? ' sp-tiles-img' : ''}`);
      if (!f.options?.length) box.append(el('div', 'sp-empty', f.empty ?? 'nothing here'));
      for (const o of f.options ?? []) {
        const b = el('button', `sp-tile${o.v === f.value ? ' on' : ''}`);
        b.dataset.v = String(o.v);
        b.title = o.hint ? `${o.label} — ${o.hint}` : o.label;
        b.disabled = !!f.disabled;
        if (o.img) {
          const pic = el('span', 'sp-tile-pic');
          const img = el('img'); img.alt = ''; img.loading = 'lazy'; img.src = o.img;
          img.onerror = () => { img.style.visibility = 'hidden'; };
          pic.append(img); b.append(pic);
        } else if (o.icon) b.insertAdjacentHTML('beforeend', iconSvg(o.icon, 18));
        b.append(el('span', 'sp-tile-label', o.label));
        b.onclick = () => edit(f.k, o.v);
        box.append(b);
      }
      row.append(box);
      row.update = (nf) => {
        const byV = new Map((nf.options ?? []).map((o) => [String(o.v), o]));
        for (const b of box.querySelectorAll('.sp-tile')) {
          b.classList.toggle('on', b.dataset.v === String(nf.value));
          const o = byV.get(b.dataset.v);
          if (o) b.title = o.hint ? `${o.label} — ${o.hint}` : o.label;
        }
      };
    },
    legacy(f, P) { const { g, regions, C, font, pad, width, rowH, y } = P;
      let bx = pad;
      for (const o of f.options ?? []) {
        const lab = String(o.label ?? o.v); const bw = Math.max(40, lab.length * 8 + 16);
        if (bx + bw > width - pad) break;
        const on = o.v === f.value;
        g.fillStyle = on ? C.accent : '#2a3342';
        g.fillRect(bx, y + 7, bw, rowH - 14);
        font(13, on ? 600 : 400); g.fillStyle = on ? '#14100c' : C.text;
        g.fillText(lab, bx + 8, y + rowH * 0.62);
        regions.push({ x: bx, y: y + 7, w: bw, h: rowH - 14, action: f.k, payload: o.v });
        bx += bw + 4;
      }
    },
    edit(f, P) { const { g, regions, mid, y, pad, width, rowH, font, text, box, icon } = P;
      const opts = f.options ?? [];
      if (!opts.length) { font(); text(g, f.empty ?? 'nothing here', pad, mid, T.dim, width - pad * 2); return; }
      const gap = 6, tw = Math.floor((width - pad * 2 - gap * (TILE_COLS - 1)) / TILE_COLS);
      opts.forEach((o, i) => {
        const tx = pad + (i % TILE_COLS) * (tw + gap), ty = y + Math.floor(i / TILE_COLS) * rowH + IN;
        const on = o.v === f.value;
        box(g, tx, ty, tw, V.minHit, on ? T.press : T.well, on ? null : T.line);
        const iw = o.icon ? 26 : 0;
        font(V.minText, on ? 600 : 400);
        const lw = Math.min(g.measureText(String(o.label ?? o.v)).width, tw - 16 - iw);
        const x0 = tx + tw / 2 - (lw + iw) / 2;
        if (o.icon) icon(g, o.icon, x0 + 9, ty + V.minHit / 2, 18, on ? T.accent : T.dim);
        text(g, String(o.label ?? o.v), x0 + iw, ty + V.minHit / 2, T.text, tw - 16 - iw);
        regions.push({ x: tx, y: ty, w: tw, h: V.minHit, action: f.k, payload: o.v });
      });
    },
  },
  group: {
    dom(f, D) { const { row, edit, ro, el, put } = D;
      row.classList.add(f.open === false ? 'closed' : 'open');
      const DOT = { draft: ['draft', 'a draft component: not part of the engine yet (it can still change); unproven: this client reads it, the engine doesn\'t'], trusted: ['trusted here', 'not engine-official, but used and trusted in this world (the owner\'s word); the engine still doesn\'t read it'], foreign: ['unknown', 'a component this client has no reader for: kept and replayed, not drawn'] };
      const head = (hh, ff) => { hh.textContent = ''; hh.append(document.createTextNode(`${ff.open === false ? '▸' : '▾'} `));
        if (ff.dot && DOT[ff.dot]) { const d = el('span', `sp-pill sp-pill-${ff.dot}`, DOT[ff.dot][0]); d.title = DOT[ff.dot][1]; hh.append(d); }
        hh.append(put(el('span', 'sp-group-name'), ff.label, ro.icons));
        if (ff.sub) { const d = el('span', 'sp-group-sub', ` · ${ff.sub}`); if (ff.subHint) d.title = ff.subHint; hh.append(d); }
        return hh; };
      const h = head(el('button', 'sp-group'), f);
      h.onclick = () => edit('fold', f.k);
      row.innerHTML = ''; row.append(h);
      if (f.actions?.length) {
        const acts = el('span', 'sp-gacts');
        for (const a of f.actions) { const b = el('button', `sp-gact${a.danger ? ' danger' : ''}`); b.type = 'button'; b.title = a.title ?? a.label ?? ''; b.setAttribute('aria-label', b.title);
          if (a.icon && hasIcon(a.icon)) b.innerHTML = iconSvg(a.icon, 13); else b.textContent = a.label ?? '';
          b.onclick = (e) => { e.stopPropagation(); edit(a.k); }; acts.append(b); }
        row.append(acts); row.classList.add('has-acts');
      }
      row.update = (nf) => { head(h, nf); };
    },
    legacy(f, P) { const { g, regions, C, font, pad, width, rowH, y } = P;
      g.fillStyle = C.line; g.fillRect(pad, y + rowH - 6, width - pad * 2, 1);
      font(14, 600); g.fillStyle = C.accent;
      g.fillText(`${f.open === false ? '▸' : '▾'} ${f.label}${f.sub ? ` · ${f.sub}` : ''}`, pad, y + rowH * 0.62);
      regions.push({ x: pad, y, w: width - pad * 2, h: rowH, action: 'fold', payload: f.k });
    },
    edit(f, P) { const { g, regions, font, text, fill, icon, pad, width, rowH, y } = P;
      fill(g, T.bg2, 0, y + 2, width, rowH - 2);
      fill(g, T.line, 0, y, width, V.minLine);
      icon(g, f.open === false ? 'chevronRight' : 'chevronDown', pad + 9, y + rowH / 2 + 1, 18, T.dim);
      font(V.minText, 600); text(g, f.sub ? `${f.label} · ${f.sub}` : f.label, pad + 24, y + rowH / 2 + 1, T.text, width - pad * 2 - 24);
      regions.push({ x: pad, y, w: width - pad * 2, h: rowH, action: 'fold', payload: f.k });
    },
  },
  list: {
    dom(f, D) { const { row, edit, el } = D;
      const box = el('div', 'sp-list');
      if (!f.rows?.length) box.append(el('div', 'sp-empty', f.empty ?? 'nothing here'));
      for (const r of f.rows ?? []) {
        const line = el('div', `sp-item${r.active ? ' active' : ''}${r.indent ? ' sp-item-sub-row' : ''}`);
        if (r.id != null) line.dataset.id = String(r.id);
        const main = el('span', 'sp-item-main');
        if (r.icon) {
          const head = el('span', 'sp-item-head'), i = el('span', 'sp-ico'); i.innerHTML = (hasIcon(r.icon) ? iconSvg : hasLine(r.icon) || !hasFill(r.icon) ? rsvg : fsvg)(r.icon, 14);
          const lab = el('span', 'sp-item-label'); if (r.kind) lab.append(el('span', 'sp-item-kind', r.kind)); lab.append(r.label);
          head.append(i, lab); main.append(head);
        } else main.append(el('span', 'sp-item-label', r.label));
        if (r.sub) main.append(el('span', 'sp-item-sub', r.sub));
        if (r.title) main.title = r.title;
        main.onclick = () => edit(f.k ?? 'row', r.id);
        line.append(main);
        for (const a of r.actions ?? []) {
          const b = el('button', `sp-mini${a.danger ? ' danger' : ''}${a.hover ? ' sp-hov' : ''}`, a.label); if (a.title) b.title = a.title;
          b.onclick = (e) => { e.stopPropagation(); edit(a.k, r.id); };
          line.append(b);
        }
        box.append(line);
      }
      row.append(box);
    },
    row: ROW,
  },
  tree: {
    dom(f, D) { const { row, edit, ro, el, put, contextMenu, menuButton } = D;
      const box = el('div', 'sp-tree');
      if (!f.rows?.length) box.append(el('div', 'sp-empty', f.empty ?? 'nothing here'));
      // drag a row onto another to reparent it (edit('drop', {id, onto})); onto empty space makes it a root. The dragged
      // id rides a module variable, not dataTransfer (synthetic DragEvents in a headless bench carry no data)
      const dropOn = (onto) => (e) => { e.preventDefault(); e.stopPropagation(); box.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop')); if (treeDrag && treeDrag !== onto) edit('drop', { id: treeDrag, onto }); treeDrag = null; };
      box.ondragover = (e) => { if (treeDrag) { e.preventDefault(); e.dataTransfer && (e.dataTransfer.dropEffect = 'move'); } };
      box.ondrop = dropOn(null);
      const boxes = new Map();
      let settle = f.settle;
      for (const r of f.rows ?? []) {
        const line = el('div', `sp-item sp-tree-row${r.active ? ' active' : ''}${r.multi ? ' multi' : ''}`);
        if (r.id != null) line.dataset.id = String(r.id);
        if (!r.noDrag) {
          line.draggable = true;
          line.ondragstart = (e) => { treeDrag = r.id; line.classList.add('dragging'); box.classList.add('dragging'); e.dataTransfer?.setData('text/plain', String(r.id)); };
          line.ondragend = () => { treeDrag = null; line.classList.remove('dragging'); box.classList.remove('dragging'); box.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop')); };
          line.ondragover = (e) => { if (treeDrag && treeDrag !== r.id) { e.preventDefault(); e.stopPropagation(); line.classList.add('drop'); } };
          line.ondragleave = () => line.classList.remove('drop');
          line.ondrop = dropOn(r.id);
        }
        line.style.paddingLeft = `${4 + (r.depth ?? 0) * 14}px`;
        line.style.setProperty('--d', String(r.depth ?? 0));
        if (r.dim) line.classList.add('dim');
        const disc = el('button', `sp-disc${r.kids ? '' : ' none'}`, r.kids ? (r.open === false ? '▸' : '▾') : '');
        disc.tabIndex = -1;
        if (r.kids) disc.onclick = (e) => { e.stopPropagation(); edit('open', e.shiftKey || e.altKey ? { id: r.id, deep: true } : r.id); };   // keys: treeFold
        if (r.kids) disc.title = KEYHINTS.treeFold.before;
        line.append(disc);
        if (r.enabled != null) {
          const on = el('input', 'sp-row-on'); on.type = 'checkbox'; on.checked = !!r.enabled; on.tabIndex = -1;
          on.disabled = r.offable === false;
          on.title = r.enabled ? 'enabled: untick to switch it off for everyone (it stays here as a link)' : 'switched off for everyone: tick to switch it back on';
          on.onclick = (e) => e.stopPropagation(); on.onpointerdown = (e) => e.stopPropagation();
          on.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); };
          on._rec = !!r.enabled; boxes.set(String(r.id), on);
          on.onchange = () => { on._pend = { v: on.checked, until: performance.now() + 3000, settle }; edit('enable', { id: r.id, on: on.checked });
            setTimeout(() => { if (on._pend && performance.now() >= on._pend.until) { on._pend = null; on.checked = on._rec; } }, 3050); };
          line.append(on);
        } else line.append(el('span', 'sp-row-on gap'));
        if (r.off) line.classList.add('off');
        const main = el('span', 'sp-item-main');
        main.append(put(el('span', 'sp-item-label'), r.label, ro.icons));
        if (r.idText != null) main[r.idFirst ? 'prepend' : 'append'](el('span', 'sp-item-id', String(r.idText)));
        if (r.sub || r.badges?.length) main.append(put(el('span', 'sp-item-sub'), [r.sub, ...(r.badges ?? [])].filter(Boolean).join(' · '), ro.icons));
        main.onclick = (e) => edit(f.k, r.id, f, { extend: e.shiftKey || e.ctrlKey || e.metaKey, toggle: e.ctrlKey || e.metaKey, range: e.shiftKey });   // keys: treeSelect
        main.title = withKeys(r.title ?? (r.sub ? `${r.label} — ${r.sub}` : r.label), 'treeSelect');
        let beginRename = null;
        if (r.rename != null) {
          const lab = main.querySelector('.sp-item-label');
          beginRename = () => {
            const inp = el('input', 'sp-rename'); inp.value = r.rename; inp.placeholder = String(r.id);
            lab.replaceWith(inp); line.draggable = false; inp.focus(); inp.select();
            let done = false;
            const end = (commit) => {
              if (done) return; done = true;
              const v = inp.value.trim();
              inp.replaceWith(lab); line.draggable = !r.noDrag;
              if (commit && v !== r.rename) edit('rename', r.id, f, { value: v });
            };
            inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); end(true); } else if (e.key === 'Escape') { e.preventDefault(); end(false); } };
            inp.onblur = () => end(true);
            inp.onclick = (e) => e.stopPropagation();
          };
          main.ondblclick = (e) => { e.stopPropagation(); beginRename(); };
          line.dataset.id = String(r.id);
          line._rename = beginRename;
        }
        const items = r.menu ?? f.menu;
        if (items?.length) line.oncontextmenu = (e) => { e.preventDefault(); contextMenu(e.clientX, e.clientY, items, (k) => (k === 'rename' && beginRename ? beginRename() : edit(k, r.id))); };
        line.append(main);
        if (r.mine != null) {
          const eye = el('button', `sp-mini sp-eye${r.mine ? ' on' : ''}`);
          eye.innerHTML = iconSvg(r.mine ? 'eyeOff' : 'eye', 14);
          eye.title = r.mine ? 'Only you: hidden in your view (not drawn, not clickable, still solid). Click to show it again.' : 'Only you: click to hide it in your view. Nobody else is affected.';
          eye.onclick = (e) => { e.stopPropagation(); edit('myhide', r.id); };
          line.append(eye);
        }
        if (r.locked != null) {
          const held = !r.locked && !!r.heldBy;
          const lock = el('button', `sp-mini sp-lock${r.locked ? ' on' : ''}${held ? ' inherited' : ''}`);
          lock.innerHTML = iconSvg(r.locked || held ? 'lock' : 'lockOpen', 14);
          const lv = r.lockLevel ? ` (${r.lockLevel})` : '';
          lock.title = r.locked ? `locked${lv} — click to unlock` : held ? `held by ${r.heldByLabel ?? r.heldBy}'s lock — it moves only with it; unlock that to move this on its own` : 'click to lock in place';
          if (held) lock.dataset.heldBy = r.heldBy;
          if (r.lockable === false) { lock.disabled = true; lock.title = r.locked ? `locked (${r.lockLevel ?? 'its setter\'s rank and up'} can unlock it)` : held ? lock.title : 'not locked (builders and owners can lock it)'; }
          lock.onclick = (e) => { e.stopPropagation(); if (lock.disabled) return; if (held) edit('find', r.heldBy); else edit('lock', r.id); };
          line.append(lock);
        }
        if (items?.length) line.append(menuButton(line));
        box.append(line);
      }
      if (f.rootDrop && f.rows?.length) {
        const zone = el('div', 'sp-tree-root', f.rootDrop);
        zone.ondragover = (e) => { if (treeDrag) { e.preventDefault(); e.stopPropagation(); zone.classList.add('drop'); } };
        zone.ondragleave = () => zone.classList.remove('drop');
        zone.ondrop = dropOn(null);
        box.append(zone);
      }
      row.append(box);
      const tkey = f.k ?? 'tree';
      box.addEventListener('scroll', () => treeScroll.set(tkey, box.scrollTop), { passive: true });
      const back = () => { const y = treeScroll.get(tkey); if (y && box.isConnected) box.scrollTop = y; };
      queueMicrotask(back); requestAnimationFrame(back);
      row.update = (nf) => { settle = nf.settle; for (const r of nf.rows ?? []) { const b = boxes.get(String(r.id)); if (!b || r.enabled == null) continue; b._rec = !!r.enabled;
        if (b._pend && b._pend.settle === nf.settle && performance.now() < b._pend.until) { b.checked = b._pend.v; continue; }
        b._pend = null; b.checked = !!r.enabled; } };
    },
    row: ROW,
  },
};

function layout(fields, S) {
  const items = [];
  let folded = false;
  for (const f of fields) {
    if (f.t === 'group') { folded = f.open === false; items.push({ f, h: S.rowH }); continue; }
    if (folded || f.deskOnly) continue;
    if (f.t === 'list' || f.t === 'tree') {
      if (!S.edit || f.label) items.push({ f, h: S.rowH });
      if (S.edit && !(f.rows ?? []).length && f.empty) items.push({ f: { t: 'info', label: '', value: f.empty }, h: S.rowH });
      for (const r of f.rows ?? []) items.push({ row: r, parent: f, h: S.rowH });
      continue;
    }
    items.push({ f, h: (S.edit && WIDGETS[f.t]?.editH?.(f, S)) || S.rowH });
  }
  return items;
}

/** Paint `fields` on a canvas surface S and return its hit regions. S is {kind: 'legacy' | 'edit', edit, g, regions,
 *  rowH, pad, width, begin(items) → y, prep(f, y, h) → P}: begin sizes the canvas and paints its ground and title,
 *  prep paints a field's label and hands back the per-field surface (its y, value column, width) the widget draws in. */
export function paintFields(fields, S) {
  const items = layout(fields, S);
  let y = S.begin(items);
  for (const it of items) {
    if (it.row) { WIDGETS[it.parent.t]?.row?.[S.kind]?.(it.row, it.parent, S.prep(null, y, it.h)); y += it.h; continue; }
    const f = it.f, W = WIDGETS[f.t];
    if (f.t === 'group') { W[S.kind](f, S.prep(null, y, it.h)); y += it.h; continue; }
    const mark = S.regions.length;
    const P = S.prep(f, y, it.h);
    W?.[S.kind]?.(f, P);
    if (f.disabled) S.regions.length = mark;
    y += it.h;
  }
  return S.regions;
}

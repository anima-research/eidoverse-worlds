// gradientbar — a row for a colour field that takes a flat colour or a gradient (shared/gradient.js). Press the bar to add a
// stop, drag one to move it, pick one to recolour or remove it. `preview` runs while something moves, `commit` once when it
// is let go, so one drag is one write and one undo. Arrow keys move the picked stop, Delete removes it.
import { MAX_STOPS, BLENDS, SPACES, GRADIENT_DEFAULTS, isGradient, gradientReader, gradientRamp, hexOf } from '../../../shared/gradient.js';
import { selectRow, colorRow } from './rows.js';

const css = (c) => `#${c.toString(16).padStart(6, '0')}`;
const el = (tag, cls, style) => { const e = document.createElement(tag); if (cls) e.className = cls; if (style) e.style.cssText = style; return e; };
const place = (x) => Math.round(Math.min(1, Math.max(0, x)) * 1000) / 1000;

/** {el, set(value)}: value is a colour, a gradient or null (none of its own). start: what each first pick opens on. */
export function gradientBar({ label, none, ends, start, preview, commit }) {
  let v = null, sel = 0, held = false, queued = false;
  const root = el('div', 'gradient-field');
  const kind = () => (v == null ? '' : isGradient(v) ? 'gradient' : 'flat');
  const show = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; if (held) preview(v); }); };
  const done = () => { held = false; if (isGradient(v)) { const picked = v.stops[sel]; v = { ...v, stops: v.stops.map((s, i) => [s, i]).sort((a, b) => a[0].at - b[0].at || a[1] - b[1]).map(([s]) => s) }; sel = v.stops.indexOf(picked); } paint(); commit(v); };
  const change = (next) => { v = next; held = true; paint(); show(); };
  const patchStop = (p) => change({ ...v, stops: v.stops.map((s, i) => (i === sel ? { ...s, ...p } : s)) });
  const remove = () => { if (v.stops.length < 2) return; v = { ...v, stops: v.stops.filter((_, i) => i !== sel) }; sel = Math.max(0, sel - 1); done(); };

  const { row: kindRow, select } = selectRow(label, [['', none], ['flat', 'One colour'], ['gradient', 'Gradient']], '', (k) => {
    if (k === '') v = null;
    else if (k === 'flat') v = isGradient(v) ? v.stops[0].color : start.flat;
    else v = { ...GRADIENT_DEFAULTS, stops: typeof v === 'number' ? [{ at: 0, color: v }, { at: 1, color: start.gradient[1] }] : start.gradient.map((color, at) => ({ at, color })) };
    sel = 0; done(); });

  const wrap = el('div', 'gradient-bar', 'position:relative; height:34px; margin:2px 8px 0; touch-action:none; cursor:copy;');
  wrap.title = 'press to add a colour, drag to move one';
  const strip = el('canvas', '', 'display:block; width:100%; height:18px; border-radius:4px;'); strip.width = 256; strip.height = 1;
  const handles = el('div'); wrap.append(strip, handles);
  const foot = el('div', '', 'display:flex; justify-content:space-between; margin:0 8px 4px; font-size:10px; opacity:.7;');
  for (const t of ends) { const s = el('span'); s.textContent = t; foot.append(s); }

  const atOf = (e) => { const r = strip.getBoundingClientRect(); return place((e.clientX - r.left) / (r.width || 1)); };
  const drag = (e) => {
    e.preventDefault(); wrap.setPointerCapture?.(e.pointerId);
    let moved = false;
    const move = (m) => { if (m.pointerId !== e.pointerId) return; moved = true; patchStop({ at: atOf(m) }); };
    const end = (m) => { if (m.pointerId !== e.pointerId) return; for (const [t, f] of [['pointermove', move], ['pointerup', end], ['pointercancel', end]]) wrap.removeEventListener(t, f);
      if (moved || added) done(); else { held = false; paint(); } };
    const added = !e.target.dataset?.stop;
    if (added) { const at = atOf(e); change({ ...v, stops: [...v.stops, { at, color: hexOf(gradientReader(v)(at)) }] }); sel = v.stops.length - 1; } else sel = +e.target.dataset.stop;
    paint();
    for (const [t, f] of [['pointermove', move], ['pointerup', end], ['pointercancel', end]]) wrap.addEventListener(t, f);
  };
  wrap.addEventListener('pointerdown', (e) => { if (e.button || held || !isGradient(v) || (!e.target.dataset?.stop && v.stops.length >= MAX_STOPS)) return; drag(e); });
  wrap.addEventListener('keydown', (e) => { const step = { ArrowLeft: -0.01, ArrowRight: 0.01 }[e.key]; if (!isGradient(v)) return;
    if (step) { e.preventDefault(); e.stopPropagation(); patchStop({ at: place(v.stops[sel].at + step) }); } else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); remove(); } });
  wrap.addEventListener('keyup', (e) => { if (held && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) done(); });

  const { row: colourRow, input: colour } = colorRow('Colour', '#ffffff', (hex) => { const c = parseInt(hex.slice(1), 16); if (isGradient(v)) patchStop({ color: c }); else change(c); });
  colour.onchange = () => { if (held) done(); };
  const del = el('button'); del.textContent = 'remove'; del.title = 'take this colour out of the gradient'; del.onclick = remove; colourRow.querySelector('.ctl').append(del);
  const { row: blendRow, select: blend } = selectRow('Blend', BLENDS, null, (b) => { v = { ...v, blend: b }; done(); }, { hint: 'linear: even. smooth: eased at each colour. step: hard bands' });
  const { row: spaceRow, select: space } = selectRow('Mix in', SPACES, null, (s) => { v = { ...v, space: s }; done(); }, { hint: 'oklab keeps the colours between two picks clear; srgb and linear are the plain mixes' });
  root.append(kindRow, wrap, foot, colourRow, blendRow, spaceRow);

  function paint() {
    const k = kind(), g = k === 'gradient';
    select.value = k;
    for (const e of [wrap, foot, blendRow, spaceRow, del]) e.style.display = g ? e === foot ? 'flex' : '' : 'none';
    colourRow.style.display = k ? '' : 'none';
    if (!k) return;
    colour.value = css(g ? v.stops[sel].color : v);
    if (!g) return;
    del.disabled = v.stops.length < 2; blend.value = v.blend; space.value = v.space;
    const ctx = strip.getContext?.('2d'), ramp = gradientRamp(v, 256);
    if (ctx) for (let i = 0; i < 256; i++) { ctx.fillStyle = css(hexOf([...ramp.subarray(i * 4, i * 4 + 3)])); ctx.fillRect(i, 0, 1, 1); }
    while (handles.children.length > v.stops.length) handles.lastChild.remove();
    while (handles.children.length < v.stops.length) handles.append(el('button'));
    v.stops.forEach((s, i) => { const h = handles.children[i]; h.dataset.stop = i; h.type = 'button';
      h.setAttribute('aria-label', `colour ${i + 1} of ${v.stops.length}, at ${s.at}`); h.title = `${css(s.color)} at ${s.at}`; h.onfocus = () => { if (!held && sel !== i) { sel = i; paint(); } };
      h.style.cssText = `position:absolute; top:12px; left:${s.at * 100}%; width:14px; height:20px; margin-left:-7px; padding:0; min-width:0; border-radius:4px; cursor:ew-resize; background:${css(s.color)}; border:2px solid ${i === sel ? '#fff' : 'rgba(0,0,0,.6)'}; z-index:${i === sel ? 2 : 1};`; });
  }
  paint();
  return { el: root, set(next) { if (held) return; v = next ?? null; if (!isGradient(v) || sel >= v.stops.length) sel = 0; if (isGradient(v)) v = { ...GRADIENT_DEFAULTS, ...v }; paint(); } };
}

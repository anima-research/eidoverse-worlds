import { escapeHtml } from '../ui/markup.js';

const mk = (tag, className, cssText) => {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (cssText) n.style.cssText = cssText;
  return n;
};

export const SELECT_CSS = 'font:11px var(--font); background:rgba(4,14,20,.9); '
  + 'color:var(--fg); border:1px solid var(--edge); border-radius:5px; padding:5px;';

/** A column of labelled sliders over a mutable table.
 *
 *  fields: [key, lo, hi, step][] — a field whose current value reads undefined
 *  is skipped (the joint panel's specs differ per joint).
 *  opts:
 *    get/set   — indirection for nested tables (default: obj[key])
 *    fmt(k, v) — readout text (default String(v))
 *    label(k)  — row name (default the key itself)
 *    onSet(k)  — called after every write (live retune hooks)
 *    vW        — the value column's width (the label column's is CSS's: index.html's row rule)
 *  Returns { el, repaint } — repaint re-reads the table into fresh rows, which
 *  is the whole reset story: write the defaults, call repaint. */
export function sliderTable(fields, obj, {
  get = (k) => obj[k], set = (k, v) => { obj[k] = v; },
  fmt = (k, v) => String(v), label = (k) => k, onSet = null,
  title = null,
  vW = '44px',
} = {}) {
  const el = mk('div', null, 'display:flex;flex-direction:column;gap:4px');
  const repaint = () => {
    el.textContent = '';
    for (const [f, lo, hi, st] of fields) {
      if (get(f) === undefined) continue;
      const wrap = mk('div', 'row wide');
      const tip = typeof title === 'function' ? title(f) : '';
      if (tip) wrap.title = tip;
      const nm = mk('span', 'nm');
      nm.textContent = label(f);
      if (tip) nm.title = tip;
      const sl = mk('input');
      sl.type = 'range'; sl.min = lo; sl.max = hi; sl.step = st; sl.value = get(f);
      const val = mk('span', 'v');
      val.style.minWidth = vW;
      const show = () => { val.textContent = fmt(f, get(f)); };
      sl.oninput = () => { set(f, Number(sl.value)); show(); onSet?.(f); };
      show();
      const ctl = mk('span', 'ctl'); ctl.append(sl, val);
      wrap.append(nm, ctl);
      el.appendChild(wrap);
    }
  };
  repaint();
  return { el, repaint };
}

/** A single labelled slider row matching the house VR-tab kit. Returns { row, input, out }. */
export function sliderRow(labelText, {
  min = 0, max = 1, step = 0.05, value = 0,
  fmt = (v) => String(v), onInput = null, onChange = null,
  hint = '', ariaLabel = '', vW = '34px',
} = {}) {
  const row = mk('div', 'row wide');
  if (hint) row.title = hint;
  const nm = mk('span', 'nm');
  nm.textContent = labelText;
  if (hint) nm.title = hint;
  const input = mk('input');
  input.type = 'range';
  input.min = String(min); input.max = String(max); input.step = String(step); input.value = String(value);
  if (hint) input.title = hint;
  if (ariaLabel || labelText) input.setAttribute('aria-label', ariaLabel || labelText);
  const out = mk('span', 'v');
  out.style.minWidth = vW;
  out.textContent = fmt(Number(value));
  input.oninput = () => {
    const raw = Number(input.value);
    const next = onInput ? onInput(raw, input, row) : raw;
    out.textContent = fmt(next !== undefined ? next : raw);
  };
  if (onChange) {
    input.onchange = () => {
      const raw = Number(input.value);
      const next = onChange(raw, input, row);
      if (next !== undefined) out.textContent = fmt(next);
    };
  }
  const ctl = mk('span', 'ctl'); ctl.append(input, out);
  row.append(nm, ctl);
  return { row, input, out };
}

let rowIdSeq = 0;
const nextRowId = () => `ew-row-${++rowIdSeq}`;

/** A labelled checkbox (or pill toggle when `toggle: true`) row. Uses a <div> wrapper with <label for>
 *  on the text so a trailing per-field ↺ button sits outside <label> and clean-gutter clicks never toggle it. */
export function checkRow(labelText, get, set, { className = 'row', hint = '', ariaLabel = '', toggle = false } = {}) {
  const baseCls = className === 'row' ? 'row wide' : className;
  const wrap = mk('div', toggle ? `${baseCls} is-toggle` : baseCls);
  if (hint) wrap.title = hint;
  const id = nextRowId();
  const cb = mk('input');
  cb.type = 'checkbox';
  cb.id = id;
  cb.checked = !!get();
  if (hint) cb.title = hint;
  if (ariaLabel) cb.setAttribute('aria-label', ariaLabel);
  cb.onchange = () => set(cb.checked, cb, wrap);
  const nm = mk('label', 'nm');
  nm.htmlFor = id;
  nm.textContent = labelText;
  if (hint) nm.title = hint;
  const ctl = mk('span', 'ctl'); ctl.append(cb);
  wrap.append(nm, ctl);
  return wrap;
}

/** Convenience wrapper for live on/off Settings toggles (pill switch style). */
export const toggleRow = (labelText, get, set, opts = {}) =>
  checkRow(labelText, get, set, { ...opts, toggle: true });

/** A labelled <select> row in the house skin. `options` is a key list or
 *  [value, text] pairs. Returns { row, select }. */
export function selectRow(labelText, options, value, onChange, { hint = '', ariaLabel = '' } = {}) {
  const row = mk('div', 'row wide');
  if (hint) row.title = hint;
  const nm = mk('span', 'nm');
  nm.textContent = labelText;
  if (hint) nm.title = hint;
  const sel = mk('select');
  if (ariaLabel) sel.setAttribute('aria-label', ariaLabel);
  for (const o of options) {
    const [v, t] = Array.isArray(o) ? o : [o, o];
    sel.appendChild(new Option(t, v));
  }
  if (value != null) sel.value = String(value);
  if (onChange) sel.onchange = () => onChange(sel.value, row);
  const ctl = mk('span', 'ctl'); ctl.append(sel);
  row.append(nm, ctl);
  return { row, select: sel };
}

/** A labelled colour swatch row matching the house .row.wide grid. Returns { row, input }. */
export function colorRow(labelText, value, onInput, { hint = '' } = {}) {
  const row = mk('div', 'row wide');
  if (hint) row.title = hint;
  const id = nextRowId();
  const nm = mk('label', 'nm');
  nm.htmlFor = id;
  nm.textContent = labelText;
  const input = mk('input');
  input.type = 'color';
  input.id = id;
  input.value = value;
  if (onInput) input.oninput = () => onInput(input.value, input, row);
  const ctl = mk('span', 'ctl'); ctl.append(input);
  row.append(nm, ctl);
  return { row, input };
}

/** A full-width quiet caption/note inside a menu pane (never squished into the left label column). */
export function noteRow(text, { className = 'row-note', dataNote = '' } = {}) {
  const d = mk('div', className);
  if (dataNote) d.dataset.note = dataNote;
  d.textContent = text;
  return d;
}

/** Append an inline "reload" chip inside a row's `.ctl` when a setting takes effect on page reload. */
export function needsReload(row, title) {
  if (row.querySelector('.reload')) return;
  const b = document.createElement('button');
  b.className = 'reload'; b.textContent = 'reload';
  b.title = title;
  b.style.padding = '2px 7px';
  b.onclick = () => location.reload();
  const ctl = row.querySelector('.ctl');
  if (ctl) {
    ctl.style.flexWrap = 'wrap';
    ctl.appendChild(b);
  }
}

/** Toggle the inline "reload" chip to match whether a setting still differs from its boot value. */
export function syncReload(row, needed, title) {
  if (needed) needsReload(row, title);
  else row.querySelector('.reload')?.remove();
}

export function btn(labelText, fn, cssText = '') {
  const b = mk('button', null, cssText);
  b.textContent = labelText;
  b.onclick = fn;
  return b;
}

/** A row of buttons that share the width. */
export function btnRow(...buttons) {
  const wrap = mk('div', null, 'display:flex; flex-wrap:wrap; gap:3px;');
  for (const b of buttons) { b.style.flex = '1 0 auto'; wrap.appendChild(b); }
  return wrap;
}

export function sectionHead(text) {
  const h = mk('div', 'sec-cap');
  h.textContent = text;
  return h;
}

const INFO_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 16v-4.5"/><circle cx="12" cy="8.2" r="1" fill="currentColor" stroke="none"/></svg>';

/** A compact SVG info disclosure button: shows hover tooltip on desktop AND toggles an inline detail line on click/tap (touch + VR). */
export function infoBadge(tip, label = 'More information') {
  const frag = document.createDocumentFragment();
  const b = mk('button', 'info-tip');
  b.type = 'button';
  b.innerHTML = INFO_SVG;
  b.title = tip;
  b.setAttribute('aria-label', label);
  b.setAttribute('aria-expanded', 'false');
  const detail = mk('span', 'info-detail');
  detail.textContent = tip;
  detail.hidden = true;
  b.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const open = detail.hidden;
    detail.hidden = !open;
    b.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  frag.append(b, detail);
  return frag;
}

/** A titled group of rows wrapped in a subtle card surface (.sec-group > .sec-cap + .sec-card). */
export function sectionCard(title, ...children) {
  const group = mk('div', 'sec-group');
  if (title) group.appendChild(sectionHead(title));
  const card = mk('div', 'sec-card');
  for (const c of children) if (c) card.appendChild(c);
  group.appendChild(card);
  return { group, card };
}

/** HTML string sibling of the house .row.wide grid (for panels that repaint tables/lists from state).
 *  `label` is escaped; `ctl` is trusted markup produced by the caller. */
export function rowHtml(label, ctl, { title = '', cls = '', tag = 'label' } = {}) {
  const t = title ? ` title="${escapeHtml(title)}"` : '';
  return `<${tag} class="row wide${cls ? ` ${cls}` : ''}"${t}><span class="nm"${t}>${escapeHtml(label)}</span> <span class="ctl">${ctl}</span></${tag}>`;
}

/** HTML string sibling of sectionCard() (.sec-group > .sec-cap + .sec-card). */
export function cardHtml(title, innerHtml, { headCls = '', cardCls = '' } = {}) {
  const head = title ? `<h4 class="sec-cap${headCls ? ` ${headCls}` : ''}">${escapeHtml(title)}</h4>` : '';
  return `<div class="sec-group">${head}<div class="sec-card${cardCls ? ` ${cardCls}` : ''}">${innerHtml}</div></div>`;
}

import { makeFrame } from '../ui/windows.js';
import { parseEntry } from '../../../shared/edit-schema.js';
import { paintEdit } from './paint.js';
import { WIDGETS, FACTS, paintFields, el, put, trimNum, R2D } from './widgets.js';
export { trimNum, WIDGETS } from './widgets.js';
import { KEYHINTS, engage, onEscape, release } from './key-hints.js';
export { parseEntry };

export function makeSchemaFrame(key, opts) {
  const frame = makeFrame(key, opts);
  frame.body.classList.add('schema-panel');
  const ro = { icons: /\bedit\b/.test(opts?.className ?? '') };
  const scroll = document.createElement('div');
  scroll.className = 'schema-scroll';
  frame.body.append(scroll);
  // a rebuild would take the field out from under the pointer: it waits for the lift
  const pressed = guardActions(scroll, () => { if (owed) set(...owed); });
  let live = null, owed = null;
  let lastFields = null, pendingWhileFocused = false;

  /** `subject`: what the fields are of. Another subject's fields never wait. */
  function set(fields, edit, subject = null) {
    lastFields = { fields, edit }; owed = null;
    const key = shapeKey(fields);
    if (live && live.key === key) {
      live.box.edit = edit; const other = live.subject !== subject; live.subject = subject;
      fields.forEach((f, i) => { const r = live.rows[i]; r?.update?.(f, other); if (r && f.t === 'group' && (r.title ?? '') !== (f.hint ?? '')) r.title = f.hint ?? ''; });
      holdUntilBlur();
      return;
    }
    if (pressed() && live?.subject === subject) { owed = [fields, edit, subject]; return; }
    if (holdUntilBlur()) return;
    const top = scroll.getBoundingClientRect().top; let anchor = null;
    if (scroll.scrollTop > 0) for (const e of scroll.querySelectorAll('[data-id]')) { const t = e.getBoundingClientRect().top; if (t >= top) { anchor = { id: e.dataset.id, at: t }; break; } }
    live = { key, subject, ...renderDOM(scroll, fields, edit, ro) };
    if (anchor) { const e = [...scroll.querySelectorAll('[data-id]')].find((x) => x.dataset.id === anchor.id); if (e) scroll.scrollTop += e.getBoundingClientRect().top - anchor.at; }
  }
  function holdUntilBlur() {
    const a = document.activeElement;
    if (!scroll.contains(a) || !/INPUT|TEXTAREA/.test(a.tagName) || a.type === 'range') return false;   // a bar holds nothing half typed
    if (!pendingWhileFocused) {
      pendingWhileFocused = true;
      // repaint directly, not via set() (during 'blur' the input may still read as active and the hold would re-arm);
      // a tick later, so a Tab into ANOTHER field of this panel holds again on that one
      a.addEventListener('blur', () => setTimeout(() => {
        pendingWhileFocused = false;
        if (holdUntilBlur()) return;
        if (pressed()) { owed = lastFields && [lastFields.fields, lastFields.edit, live?.subject]; return; }
        if (lastFields) live = { key: shapeKey(lastFields.fields), subject: live?.subject, ...renderDOM(scroll, lastFields.fields, lastFields.edit, ro) };
      }, 0), { once: true });
    }
    return true;
  }
  return { frame, set };
}

/** What makes two paints the same SHAPE: types, keys, disabled/driven, fold state, enum and tile options, a tree's or
 *  list's whole rows (and a list's empty text), a vec3's link, a ref's filled/arming state. A field's own value and label are not shape — they
 *  update in place. */
export function shapeKey(fields) {
  return fields.map((f) => [f.t, f.k ?? '', f.disabled ? 1 : 0, f.driven ?? '',
    f.t === 'group' ? (f.open !== false ? 'o' : 'c') : '',
    f.t === 'enum' ? JSON.stringify(f.options ?? []) : '',
    f.t === 'tiles' ? JSON.stringify((f.options ?? []).map((o) => [o.v, o.label, o.img ?? '', o.icon ?? ''])) : '',
    (f.t === 'tree' || f.t === 'list') ? JSON.stringify(f.rows ?? []) + (f.t === 'list' ? `|${f.empty ?? ''}` : '') : '',
    f.t === 'vec3' ? (f.link ? 'L' : '') : '',
    f.t === 'ref' ? ((f.value == null ? '0' : '1') + (f.arming ? 'A' : '')) : '',
  ].join('|')).join('\n');
}

/** Is a pointer down in `root`? `lifted` runs once it no longer is. */
function guardActions(root, lifted) {
  let down = null;
  root.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; }, true);
  // forget the origin on release, or the next keyboard activation (clientX/Y 0) reads as travel and is swallowed
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { setTimeout(() => { down = null; lifted(); }, 0); }, true);
  root.addEventListener('click', (e) => {
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > 6 && !e.target.closest('.sp-num')) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  return () => down !== null;
}

let fieldClip = null;

export function renderDOM(body, fields, edit, ro = {}) {
  body.innerHTML = '';
  const box = { edit };
  const via = (...a) => box.edit(...a);
  const rows = [];
  let folded = false;
  let cardBody = null;
  for (const f of fields) {
    let row = null;
    if (f.t === 'group') {
      folded = f.open === false || !!f.vrOnly;
      cardBody = null;
      row = f.vrOnly ? null : fieldDOM(f, via, ro);
      rows.push(row);
      if (row) {
        if (f.card) {
          const card = el('div', `sp-card${f.open !== false ? ' open' : ''}`);
          card.append(row);
          if (f.open !== false) { cardBody = el('div', 'sp-card-body'); card.append(cardBody); }
          body.append(card);
        } else {
          body.append(row);
        }
      }
      continue;
    }
    if (f.unfold) cardBody = null;
    if ((!folded || f.unfold) && !f.vrOnly) row = fieldDOM(f, via, ro);
    rows.push(row);
    if (row) (cardBody ?? body).append(row);
  }
  return { rows, box };
}

/** One context menu at a time, anywhere; closes on a click, Esc, or scroll. An item is a choice, or an element shown as it is. */
export function contextMenu(x, y, items, pick) {
  closeContextMenu();
  const m = el('div', 'sp-ctx');
  for (const it of items) {
    if (it instanceof Element) { m.append(it); continue; }
    const b = el('button', `sp-ctx-item${it.danger ? ' danger' : ''}`, it.label);
    if (Array.isArray(it.parts)) { b.textContent = ''; b.append(it.parts[0], el('span', 'sp-ctx-name', it.parts[1]), it.parts[2] ?? ''); }
    if (it.title) b.title = it.title;
    b.onclick = () => { closeContextMenu(); pick(it.k); };
    m.append(b);
  }
  m.style.maxHeight = 'min(70vh, 420px)';
  m.style.overflowY = 'auto';
  m.style.overscrollBehavior = 'contain';
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(6, Math.min(x, innerWidth - r.width - 6))}px`;
  m.style.top = `${Math.max(6, Math.min(y, innerHeight - r.height - 6))}px`;
  const off = (e) => { if (e.type === 'keydown' && e.key !== 'Escape') return; if ((e.type === 'pointerdown' || e.type === 'wheel') && m.contains(e.target)) return; if (e.type === 'keydown') e.preventDefault(); closeContextMenu(); };
  m._off = off;
  for (const ev of ['pointerdown', 'keydown', 'wheel']) document.addEventListener(ev, off, true);
  return m;
}
export function closeContextMenu() {
  const m = document.querySelector('.sp-ctx');
  if (!m) return;
  for (const ev of ['pointerdown', 'keydown', 'wheel']) document.removeEventListener(ev, m._off, true);
  m.remove();
}


export const SCRUB_SPEEDS = { slow: 0.3, medium: 1, fast: 3 };
let scrubFeel = { speed: 'medium', accel: true };
try { scrubFeel = { ...scrubFeel, ...JSON.parse(localStorage.getItem('ew-scrub-feel') ?? '{}') }; } catch { }
export const getScrubFeel = () => ({ ...scrubFeel });
export function setScrubFeel(next) { scrubFeel = { ...scrubFeel, ...next }; try { localStorage.setItem('ew-scrub-feel', JSON.stringify(scrubFeel)); } catch { } return getScrubFeel(); }
/** pixels dragged → effective pixels of travel (speed, and acceleration when on); the caller multiplies by perPx */
export const scrubTravel = (px) => { const k = SCRUB_SPEEDS[scrubFeel.speed] ?? 1; return scrubFeel.accel ? px * k * (1 + Math.abs(px) / 120) : px * k; };
const SCRUB_TIP = KEYHINTS.scrub.before;
function scrubHint(on) { if (on) engage('scrub'); else release(); }

function stepper(value, f, commit) {
  const cur = { step: 0.1, dp: 2, ...f };
  const { unit, deg, compact, disabled } = cur;
  const wrap = el('span', `sp-step${compact ? ' compact' : ''}`);
  const num = el('input', 'sp-num');
  num.type = 'text'; num.inputMode = 'decimal'; num.autocomplete = 'off'; num.spellcheck = false;
  if (disabled) num.disabled = true;
  const toFace = (w) => { const v = deg ? w * R2D : w, dp = deg ? 0 : cur.dp; return trimNum(v, Math.abs(v - +v.toFixed(dp)) > 1e-9 ? Math.max(dp, 3) : dp); };
  const toWire = (face) => (deg ? face / R2D : face);
  const hard = (w) => Math.min(cur.max ?? Infinity, Math.max(cur.min ?? -Infinity, w));
  // a drag stays in the soft range, widened to take in where it started: a stored value outside it isn't snapped on the first pixel
  const soft = (w, w0 = w) => Math.min(Math.max(cur.softMax ?? cur.max ?? Infinity, Math.min(w0, cur.max ?? Infinity)), Math.max(Math.min(cur.softMin ?? cur.min ?? -Infinity, Math.max(w0, cur.min ?? -Infinity)), w));
  let wire = +value;
  let shownFace = '';
  const show = (w) => { num.value = cur.mixed ? '—' : toFace(w); shownFace = num.value; };
  show(wire);
  const send = (w, o) => { cur.mixed = false; wire = hard(w); show(wire); commit(wire, o); };
  const sendTyped = (w) => { cur.mixed = false; wire = w; show(wire); commit(wire); };

  num.onchange = () => {
    if (num.value === shownFace) return;
    const face = parseEntry(num.value, +toFace(wire), { deg: !!deg, unit });
    if (face == null) { show(wire); return; }
    if (face === +toFace(wire) && !cur.mixed) { show(wire); num.blur(); return; }
    sendTyped(toWire(face));
    num.blur();
  };
  num.onkeydown = (e) => {
    if (e.key === 'Escape') { show(wire); num.blur(); e.stopPropagation(); }
    else if (e.key === 'Enter') { e.preventDefault(); num.onchange(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {   // keys: scrub
      e.preventDefault();
      const d = (e.key === 'ArrowUp' ? 1 : -1) * cur.step * (e.shiftKey ? 10 : 1);   // keys: scrub
      send(toWire(+toFace(wire) + d));
    }
  };

  const perPx = () => cur.drag ?? cur.step * 0.2;
  let drag = null, unlisten = null;
  const cancelDrag = () => {
    if (!drag) return;
    const d = drag; drag = null;
    unlisten?.();
    num.classList.remove('scrub');
    try { (d.src ?? num).releasePointerCapture(d.id); } catch { }
    scrubHint(false);
    if (d.armed) { cur.mixed = d.mixed; for (const q of d.peers ?? []) q.p.peer.restore(); show(d.w0); commit(d.w0, { live: true, end: true }); wire = d.w0; }
  };
  let was = null;   // where this one stood when another's drag took it along
  wrap.peer = { begin: () => { was = { wire, mixed: cur.mixed }; return { face0: +toFace(wire) }; },
    to: (face, live) => { cur.mixed = false; const w = soft(toWire(face), was.wire); wire = w; show(w); commit(w, live ? { live: true } : undefined); },
    restore: () => { ({ wire, mixed: cur.mixed } = was); show(wire); commit(wire, { live: true }); } };
  const peersOf = () => (wrap.peers?.() ?? []).filter((p) => p && p !== wrap && p.peer).map((p) => ({ p, ...p.peer.begin() }));
  const liftDrag = (d) => {
    unlisten?.();
    num.classList.remove('scrub');
    scrubHint(false);
    try { d.src.releasePointerCapture(d.id); } catch { /* fine */ }
    const moved = d.cur != null && (d.mixed || d.cur !== d.w0);   // several that differ all show where it was let go, wherever that is
    if (moved && d.peers?.length && wrap.commitRun && wrap.key) {
      const pairs = { [wrap.key]: +toFace(d.cur) };
      for (const q of d.peers) { const face = q.face0 + (d.dFace ?? 0); q.p.peer.to(face, true); if (q.p.key) pairs[q.p.key] = face; }
      wrap.commitRun(pairs);
    } else {
      if (moved) { commit(d.cur); for (const q of d.peers ?? []) q.p.peer.to(q.face0 + (d.dFace ?? 0), false); }
      else if (d.cur != null) { for (const q of d.peers ?? []) q.p.peer.restore(); commit(d.w0, { live: true, end: true }); }
    }
  };
  const bindScrub = (src, onClick) => {
  const other = (e) => drag && e.pointerId !== undefined && e.pointerId !== drag.id;
  src.addEventListener('pointerdown', (e) => {
    if (disabled || e.button !== 0) return;
    if (drag?.armed) {
      if (other(e)) return;
      const d = drag; drag = null; liftDrag(d);
    }
    if ((e.shiftKey || e.ctrlKey || e.metaKey) && wrap.onSelectKey) { e.preventDefault(); wrap.onSelectKey(e); return; }   // keys: selectExtend
    drag = { id: e.pointerId, x0: e.clientX, lastX: e.clientX, w0: wire, face0: +toFace(wire), dist: 0, armed: false, src, onClick, peers: [] };
  });
  src.addEventListener('pointermove', (e) => {
    if (!drag || drag.src !== src || other(e)) return;
    if (src._ranging) { drag = null; return; }
    const dx = e.clientX - drag.lastX; drag.lastX = e.clientX;
    drag.dist += dx * (e.shiftKey ? 0.1 : 1);   // keys: scrub
    if (!drag.armed) {
      if (Math.abs(e.clientX - drag.x0) < 4) return;
      drag.armed = true; drag.mixed = !!cur.mixed; cur.mixed = false;
      try { src.setPointerCapture(drag.id); } catch { }
      num.classList.add('scrub');
      num.blur();
      scrubHint(true);
      unlisten = onEscape(cancelDrag);
      drag.peers = peersOf();
    }
    let face = drag.face0 + scrubTravel(drag.dist) * perPx();
    if (e.ctrlKey || e.metaKey || (cur.dp === 0 && !deg)) face = Math.round(face);   // keys: scrub. A field of whole numbers is dragged through them
    const w = soft(toWire(face), drag.w0);
    drag.cur = w; wire = w; show(w);
    commit(w, { live: true });
    drag.dFace = face - drag.face0;
    for (const q of drag.peers) q.p.peer.to(e.ctrlKey || e.metaKey ? Math.round(q.face0 + drag.dFace) : q.face0 + drag.dFace, true);   // keys: scrub
  });
  const endDrag = (e) => {
    if (!drag || drag.src !== src || other(e)) return;
    const d = drag; drag = null;
    if (d.armed) liftDrag(d);
    else if (e.type === 'pointerup') { if (d.onClick) d.onClick(e); else { num.focus(); num.select(); } }
  };
  src.addEventListener('pointerup', endDrag);
  // the browser says pointercancel when it takes the touch for a pan or zoom: not a lift
  src.addEventListener('pointercancel', (e) => { if (!drag || drag.src !== src || other(e)) return; cancelDrag(); });
  src.addEventListener('lostpointercapture', () => { if (drag?.armed && drag.src === src) endDrag({ type: 'lost' }); });
  };
  bindScrub(num, null);
  wrap.bindScrub = bindScrub; wrap.num = num;
  wrap.scrubbing = () => !!drag?.armed;

  if (!compact) {
    const minus = el('button', 'sp-bump', '−');
    const plus = el('button', 'sp-bump', '+');
    minus.disabled = plus.disabled = !!disabled;
    minus.onclick = () => send(toWire(+toFace(wire) - cur.step));
    plus.onclick = () => send(toWire(+toFace(wire) + cur.step));
    wrap.append(minus, num, plus);
  } else wrap.append(num);
  if (unit || deg) wrap.append(el('span', 'sp-unit', deg ? (cur.rate ? '°/s' : '°') : unit));

  wrap.update = (nf) => {
    Object.assign(cur, nf); cur.mixed = !!nf.mixed && !drag?.armed;
    if (drag || document.activeElement === num) return;
    wire = +nf.value; show(wire);
  };
  return wrap;
}

let popOpen = null;
function openPop(anchor, f, pick) {
  popOpen?.close();
  const LS = `ew-recent-${f.recentKey ?? 'pop'}`;
  let recent = []; if (!f.plain) try { recent = JSON.parse(localStorage.getItem(LS) ?? '[]'); } catch { }
  const box = el('div', 'sp-pop');
  const W = 260, H = 360, M = 8;
  Object.assign(box.style, { position: 'fixed', zIndex: 10000, width: `${W}px`, maxHeight: `${Math.min(H, innerHeight - 2 * M)}px`, boxSizing: 'border-box', display: 'flex', flexDirection: 'column' });
  const r = anchor.getBoundingClientRect();
  const h = Math.min(H, innerHeight - 2 * M);
  box.style.left = `${Math.round(Math.max(M, Math.min(r.left, innerWidth - W - M)))}px`;
  const top = r.bottom + 4 + h <= innerHeight - M ? r.bottom + 4 : r.top - 4 - h >= M ? r.top - 4 - h : innerHeight - M - h;
  box.style.top = `${Math.round(Math.max(M, top))}px`;
  const inp = el('input', 'sp-pop-search'); inp.type = 'search'; inp.placeholder = f.placeholder ?? 'search components…';
  const list = el('div', 'sp-pop-list');
  if (f.plain) { inp.style.cssText = 'position:absolute;opacity:0;height:0;border:0;padding:0;pointer-events:none'; box.style.width = '190px'; }
  box.append(inp, list);
  const items = f.items ?? [];
  const take = (it) => {
    if (it.disabled) return;
    if (!f.plain) try { localStorage.setItem(LS, JSON.stringify([it.k, ...recent.filter((k) => k !== it.k)].slice(0, 5))); } catch { }
    close(); pick(it.k);
  };
  let shown = [], active = 0, rows = [];
  const light = () => { rows.forEach((row, i) => row.classList.toggle('active', i === active)); rows[active]?.scrollIntoView?.({ block: 'nearest' }); };
  const paint = () => {
    const q = inp.value.trim().toLowerCase();
    list.textContent = ''; rows = [];
    const word = (it) => (it.keywords ?? []).some((k) => k.toLowerCase().startsWith(q) || q.startsWith(k.toLowerCase()));
    const hit = (it) => !q || it.label.toLowerCase().includes(q) || word(it) || String(it.hint ?? '').toLowerCase().includes(q);
    const rank = (it) => (!q ? 0 : it.label.toLowerCase().includes(q) ? 2 : word(it) ? 1 : 0);
    const ranked = items.filter(hit).sort((a, b) => rank(b) - rank(a));
    const groups = [];
    if (!q) { const rec = recent.map((k) => items.find((it) => it.k === k)).filter(Boolean); if (rec.length) groups.push(['recent', rec]); }
    for (const cat of [...new Set(ranked.map((it) => it.category ?? ''))]) groups.push([cat, ranked.filter((it) => (it.category ?? '') === cat)]);
    shown = q ? ranked : groups.flatMap(([, xs]) => xs);
    for (const [cat, xs] of (q ? [['', ranked]] : groups)) {
      if (cat && !q) list.append(el('div', 'sp-pop-cat', cat));
      for (const it of xs) {
        const row = el('button', 'sp-pop-item', it.label);
        if (it.chip === 'amber' || it.chip === 'blue') row.prepend(el('span', `sp-pill sp-pill-${it.chip === 'blue' ? 'trusted' : 'draft'}`, it.chip === 'blue' ? 'trusted' : 'draft'));
        row.title = it.hint ?? ''; row.disabled = !!it.disabled;
        row.onclick = () => take(it);
        const i = rows.length; row.onpointerenter = () => { active = i; light(); };
        list.append(row); rows.push(row);
      }
    }
    if (!shown.length) list.append(el('div', 'sp-empty', `nothing matches "${inp.value}"`));
    active = Math.max(0, rows.findIndex((row) => !row.disabled)); light();
  };
  const onDoc = (e) => { if (!box.contains(e.target)) close(); };
  const close = () => { box.remove(); document.removeEventListener('pointerdown', onDoc, true); if (popOpen?.box === box) popOpen = null; };
  inp.oninput = paint;
  inp.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (rows.length) { active = (active + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length; light(); } }   // keys: none — the context menu list's own ↑↓
    else if (e.key === 'Enter') { const row = rows[active]; if (row && !row.disabled) row.click(); else { const first = shown.find((x) => !x.disabled); if (first) take(first); } }
  };
  document.addEventListener('pointerdown', onDoc, true);
  document.body.append(box);
  popOpen = { box, close };
  paint(); inp.focus();
}

/** The row's menu as a BUTTON, for VR where there is no right-click (Resonite's inspector does the same).
 *  It opens exactly what a right-click on the row opens. CSS shows it only on a frame staged for a headset
 *  (#xr-stage: dom-quad.js), so the desktop row is unchanged. */
function menuButton(row) {
  const b = el('button', 'sp-ctxbtn', '⋯'); b.tabIndex = -1; b.title = 'menu'; b.setAttribute('aria-label', 'menu for this row');
  b.onpointerdown = (e) => e.stopPropagation();
  b.onclick = (e) => { e.stopPropagation(); const r = b.getBoundingClientRect();
    row.oncontextmenu?.(new MouseEvent('contextmenu', { bubbles: false, cancelable: true, clientX: r.left, clientY: r.bottom })); };
  return b;
}
const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)) : a === b);
/** Is there a default to go back to? Several things that differ aren't all at it. */
const canReset = (f) => f.def !== undefined && !f.disabled && (!!f.mixed || !same(f.value, f.def));
function fieldDOM(f, edit, ro = {}) {
  const row = el('div', `sp-row sp-f-${f.t}${f.bar ? ' sp-bar' : ''}${f.cls ? ' ' + f.cls : ''}`);
  const ax = /(?:^|:)(?:pos|rot|scale)\.s?([xyz])$/.exec(f.k ?? '');
  if (ax) row.dataset.axis = ax[1];
  if (f.disabled) row.classList.add('disabled');
  if (f.dim) { row.style.opacity = '0.55'; row.style.fontSize = '0.9em'; }
  if (f.driven) { row.classList.add('driven'); row.title = `driven by ${f.driven} — editing moves its rest pose`; }
  else if (f.hint) row.title = f.hint;
  if (f.t === 'num' && !f.disabled) row.title = row.title ? `${row.title}\n${SCRUB_TIP}` : SCRUB_TIP;
  let label = null;
  if (f.label != null && f.t !== 'btn' && f.t !== 'group' && f.t !== 'pop') { label = el('label', 'sp-label', f.label); row.append(label); }
  if (label && ro.icons) put(label, f.label, true);
  const setLabel = (nf) => { if (label && nf.label != null) put(label, nf.label, ro.icons); };
  WIDGETS[f.t]?.dom?.(f, { row, label, setLabel, edit, ro, el, put, stepper, openPop, contextMenu, menuButton });
  if (f.k != null && ['num', 'text', 'enum', 'check', 'color', 'range', 'json'].includes(f.t)) {
    let live = f;
    const upd = row.update;
    row.update = (nf, other) => { live = nf; upd?.(nf, other); };
    row._reset = (dry = false) => { const can = canReset(live); if (can && !dry) edit(live.k, live.def); return can; };
    row.oncontextmenu = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(e.target?.tagName ?? '') && e.target.type !== 'checkbox' && e.target.type !== 'color') return;
      e.preventDefault();
      const canPaste = fieldClip != null && typeof fieldClip.value === typeof live.value && !live.disabled;
      const items = [
        ...(live.mixed ? [] : [{ k: 'copy', label: 'copy value' }]),
        ...(canPaste ? [{ k: 'paste', label: `paste value  (${String(fieldClip.value).slice(0, 18)})` }] : []),
        ...(live.path ? [{ k: 'path', label: `copy path  (${live.path})` }] : []),
        ...((() => { const sc = row.closest?.('.schema-scroll') ?? row.parentElement; const many = row.classList.contains('chan-sel') ? [...(sc?.querySelectorAll('.sp-row.chan-sel') ?? [])].filter((r) => r._reset?.(true)) : [];
          return many.length > 1 ? [{ k: 'resetsel', label: `reset the ${many.length} selected channels` }] : canReset(live) ? [{ k: 'reset', label: 'reset to default' }] : []; })()),
      ];
      contextMenu(e.clientX, e.clientY, items, (k) => {
        if (k === 'copy') { fieldClip = { value: live.value }; try { void navigator.clipboard?.writeText?.(typeof live.value === 'string' ? live.value : JSON.stringify(live.value))?.catch(() => { }); } catch { } }
        else if (k === 'paste') edit(live.k, fieldClip.value);
        else if (k === 'path') { fieldClip = { value: live.path }; try { void navigator.clipboard?.writeText?.(live.path)?.catch(() => { }); } catch { } }
        else if (k === 'reset') edit(live.k, live.def);
        else if (k === 'resetsel') void (async () => {
          const sc = row.closest?.('.schema-scroll') ?? row.parentElement;
          for (const r of [...(sc?.querySelectorAll('.sp-row.chan-sel') ?? [])]) {
            if (!r._reset?.()) continue;
            for (let t = 0; t < 30 && r._reset?.(true); t++) await new Promise((z) => setTimeout(z, 50));
          }
        })();
      });
    };
    row.append(menuButton(row));
    if (['num', 'enum', 'color', 'range'].includes(f.t) && !/(?:^|:)(?:pos|rot)\./.test(f.k)) {
      const rv = el('button', 'sp-revert', '↺'); rv.tabIndex = -1;
      rv.onclick = (e) => { e.stopPropagation(); edit(live.k, live.def); };
      const offer = () => { rv.hidden = !canReset(live); if (!rv.hidden) rv.title = `revert to default (${live.t === 'color' ? FACTS.hex(+live.def) : live.deg ? `${Math.round(live.def * R2D)}°` : live.def})`; };
      const up = row.update; row.update = (nf, other) => { up(nf, other); offer(); };
      offer(); row.append(rv);
    }
  }
  return row;
}

function tokens() {
  let cs = null;
  try { cs = getComputedStyle(document.documentElement); } catch { }
  const t = (n, fb) => { const v = cs?.getPropertyValue(n)?.trim(); return v || fb; };
  const rgb = t('--panel-rgb', '16 19 24').split(/[ ,]+/).map(Number);
  const bg = `rgb(${rgb[0] ?? 16}, ${rgb[1] ?? 19}, ${rgb[2] ?? 24})`;
  return {
    bg, row: 'rgba(255,255,255,0.04)', well: 'rgba(0,0,0,0.4)',
    label: t('--dim', '#97979b'), text: t('--fg', '#ebebe9'),
    accent: t('--brand', '#8fe8c8'), danger: '#6e2a2a', line: 'rgba(255,255,255,0.10)',
    head: 'rgba(255,255,255,0.06)', driven: '#b48cff', mine: '#b08ad8',
  };
}
export function renderCanvas(canvas, fields, { width = 512, rowH = 44, pad = 12, title = '', theme = null } = {}) {
  if (theme === 'edit') return paintEdit(canvas, fields, { width, title });
  const C = tokens();
  const g = canvas.getContext('2d');
  const regions = [];
  const font = (px, w = 400) => { g.font = `${w} ${px}px system-ui, sans-serif`; };
  const S = {
    kind: 'legacy', edit: false, g, regions, C, font, width, rowH, pad, vx: width * 0.34,
    paintStepper: (f, val, x, y, k, axis, dp, w) => paintStepper(g, regions, C, f, val, x, y, rowH, k, axis, dp, w),
    roundRect,
    begin(items) {
      const HEAD = title ? 30 : 0;
      const H = HEAD + items.length * rowH + pad * 2;
      canvas.width = width; canvas.height = H;
      g.fillStyle = C.bg; g.fillRect(0, 0, width, H);
      let y = 0;
      if (title) {
        g.fillStyle = C.head; g.fillRect(0, 0, width, HEAD);
        g.fillStyle = C.line; g.fillRect(0, HEAD - 1, width, 1);
        font(13, 600); g.fillStyle = C.label;
        g.fillText(title.toUpperCase(), pad, HEAD * 0.66);
        y = HEAD;
      }
      return y + pad;
    },
    prep(f, y, h) {
      const lab = f?.vrLabel ?? f?.label;
      if (f && lab != null) { font(13); g.fillStyle = f.driven ? C.driven : C.label; g.fillText(lab, pad, y + rowH * 0.6); }
      return { ...S, y, h };
    },
  };
  return paintFields(fields, S);
}

function paintStepper(g, regions, C, f, val, x, y, rowH, k, axis, dp = 2, w = 150) {
  const bump = 26, mid = w - bump * 2;
  g.fillStyle = C.well;
  g.fillRect(x, y + 7, bump, rowH - 14);
  g.fillRect(x + bump + mid, y + 7, bump, rowH - 14);
  g.fillStyle = C.row; g.fillRect(x + bump, y + 7, mid, rowH - 14);
  g.font = '600 16px system-ui'; g.fillStyle = C.text;
  g.fillText('−', x + 8, y + rowH * 0.62);
  g.fillText('+', x + bump + mid + 7, y + rowH * 0.62);
  g.font = '500 14px system-ui';
  const face = f.mixed ? '—' : f.deg ? `${Math.round(val * R2D)}°` : trimNum(val, dp) + (f.unit ? ` ${f.unit}` : '');
  g.fillText(face, x + bump + 8, y + rowH * 0.62);
  const d = FACTS.delta(f);
  regions.push({ x, y: y + 7, w: bump, h: rowH - 14, action: k, payload: { axis, delta: -d } });
  regions.push({ x: x + bump + mid, y: y + 7, w: bump, h: rowH - 14, action: k, payload: { axis, delta: +d } });
}

/** A canvas stepper reports { axis, delta } (it has no value to add to); a
 *  dispatcher that expects the NUMBER the DOM path sends resolves it here
 *  against the painted field. Numbers pass through untouched. */
export function resolveDelta(fields, k, payload) {
  if (!(typeof payload === 'object' && payload && 'delta' in payload)) return payload;
  const f = fields.find((x) => x.k === k);
  if (!f) return null;
  if (f.t === 'vec3') { const v = [...(f.value ?? [0, 0, 0])]; const i = payload.axis ?? 0; v[i] = +v[i] + payload.delta; return v; }
  return +(f.value ?? 0) + payload.delta;
}
/** resolveDelta over a multi-selection: each id steps from its OWN value (fieldOf(id), its schema field), not the
 *  painted (active) thing's, or every selected thing would be set to the active one's value plus the delta. A thing with
 *  no field of its own falls back to the painted row. Map id → value (null: nothing to step). */
export function resolveDeltaEach(ids, k, payload, fieldOf, painted) {
  const out = new Map();
  for (const id of ids) { const f = fieldOf(id); out.set(id, resolveDelta(f ? [{ ...f, k }] : painted, k, payload)); }
  return out;
}

export const DIFFERS = '__differs';
const SHARED = new Set(['num', 'range', 'check', 'enum', 'color', 'text']), speaks = (f) => `${f?.t} ${f?.unit ?? ''} ${!!f?.deg} ${!!f?.rate}`;
/** A row that stands for several things: the active one's (`r`), with the others' rows at its address. Null when they aren't the same field:
 *  another type, unit or conversion, or no choice in common. Nor for a row that is only this viewer's (`client`): it is no value to write. Where their values differ it is `mixed`: it has no value to show or copy. */
export function sharedRow(r, others) {
  if (r.client || !SHARED.has(r.t) || others.some((x) => speaks(x) !== speaks(r))) return null;
  const options = r.options?.filter((o) => others.every((x) => x.options.some((y) => y.v === o.v))); if (options?.length === 0) return null;
  const mixed = others.some((x) => (typeof r.value === 'number' && typeof x.value === 'number' ? Math.abs(x.value - r.value) > 1e-9 : JSON.stringify(x.value ?? null) !== JSON.stringify(r.value ?? null)));
  const face = !mixed ? {} : r.t === 'text' ? { value: '', placeholder: '—' } : r.t === 'enum' ? { value: DIFFERS, options: [{ v: DIFFERS, label: '—' }, ...options] } : r.t === 'color' ? { label: `${r.label ?? ''} —` } : {};
  return { ...r, ...(options ? { options } : {}), ...face, def: others.every((x) => x.def === r.def) ? r.def : undefined, disabled: r.disabled || others.some((x) => x.disabled) || undefined, driven: undefined, mixed,
    ...(mixed ? { hint: `They differ. ${r.t === 'num' || r.t === 'text' ? 'Typing' : 'Choosing'} sets every one.${r.hint ? `\n${r.hint}` : ''}` } : {}) };
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.arcTo(x + w, y, x + w, y + r, r);
  g.lineTo(x + w, y + h - r); g.arcTo(x + w, y + h, x + w - r, y + h, r); g.lineTo(x + r, y + h);
  g.arcTo(x, y + h, x, y + h - r, r); g.lineTo(x, y + r); g.arcTo(x, y, x + r, y, r); g.closePath();
}

/** Resolve a UV hit (0..1, v measured from the top) against regions (xr-panels.js). */
export function hitRegion(regions, canvas, u, v) {
  const x = u * canvas.width, y = v * canvas.height;
  const r = regions.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) ?? null;
  if (r?.slider) {
    const { lo, hi, st } = r.slider;
    const frac = Math.min(1, Math.max(0, (x - (r.x + 6)) / Math.max(1, r.w - 12)));
    const raw = lo + frac * (hi - lo);
    r.payload = +(Math.round(raw / st) * st).toFixed(6);
  }
  return r;
}

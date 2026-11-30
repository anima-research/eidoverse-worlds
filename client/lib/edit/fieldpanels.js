// fieldpanels — schema-driven edit surfaces. A panel is a FRAME on desktop and a laser-clickable QUAD in VR because it
// never owns bespoke DOM: it declares FIELDS (a serializable schema) and a renderer builds them (the widgets are
// widgets.js's WIDGETS table):
//
//   renderDOM(body, fields, edit)              → frame body (desktop)
//   renderCanvas(canvas, fields) → hit regions → quad texture (VR); a laser UV-hit resolves to a region
//     (hitRegion) and dispatches the SAME edit(action, payload)
//
// Every field is operable with no keyboard: numbers are steppers, actions are buttons, lists are rows. Free text
// (rename, comp JSON) is desktop-only and display-only in VR.
//
// field specs (plain JSON, no closures — actions are string keys):
//   { t:'info',   label, value }
//   { t:'num',    k, label, value, step=0.1, dp=2, min?, max?, softMin?, softMax?,
//                 unit?, deg?, compact?, drag? }                  → edit(k, newValue)
//   { t:'vec3',   k, label, value:[x,y,z], step=0.1, dp=2, link? } → edit(k, [x,y,z], axis|null)
//   { t:'text',   k, label, value, placeholder? }                 → edit(k, string)  [desktop only]
//   { t:'ref',    k, label, value:id|null, arming?, filter? }      → edit(k) to arm the pick;
//                 the next thing clicked (a tree row or the thing in the world) names the
//                 target and commits edit(k, id). value shows the current target or '—'.
//                 A ✕ on a filled ref clears it: edit(k, null).
//   { t:'btn',    k, label, danger?, icon?, on? }                 → edit(k)   (icon: an icons.js glyph before the label)
//   { t:'pop',    k, label, icon?, items:[{k, label, category?, hint?, keywords?, disabled?}], recentKey?, plain? }
//                 one button opening a searchable list (Add Component) → edit(item.k)   [desktop only]
//   { t:'tiles',  k, value, options:[{v, label, icon?, img?, hint?}], empty? }
//                 a grid of tiles — an icon or a picture over a short label; the tile whose v is
//                 `value` reads as armed. Clicking dispatches edit(k, v) (the owner decides
//                 whether clicking the armed one disarms it)        → edit(k, v)
//   { t:'json',   k, label, value:string, collapsed? }            → edit(k, jsonText)  [desktop; the quad shows a one-line summary]
//   { t:'log',    lines:[string], empty? }   a scrolling console tail; the VR quad shows the newest line
//   { t:'range',  k, label, value, min=0, max=1, step=0.01, dp=2, unit? } → edit(k, number)  [a slider on BOTH renderers]
//   { t:'list',   k?, label, empty?, rows:[{ id, label, sub?, active?,
//                 actions:[{k, label, danger?}] }] }              → edit(a.k, rowId) / edit(k ?? 'row', rowId)
//   { t:'check',  k, label, value, hint? }                        → edit(k, bool)
//   { t:'enum',   k, label, value, options:[{v,label}] }          → edit(k, v)
//   { t:'color',  k, label, value:0xRRGGBB }                      → edit(k, int)
//   { t:'group',  k, label, open? }   marker: rows until the next marker belong to it;
//                 collapsed groups skip their rows                → edit('fold', k)
//   { t:'tree',   k, rows:[{ id, label, sub?, depth, active?, multi?, badges?:[], locked?, menu?, kids?, open?, dim? }],
//                 a Shift/Ctrl-click row dispatches edit(k, id, f, {extend:true}); dragging a row onto
//                 another dispatches edit('drop', {id, onto}) — onto empty tree space: {onto: null};
//                 rootDrop?: a label for a strip at the tree's foot, shown while a row is dragged, that drops {onto: null}
//                 menu?:[{k, label, danger?}] }   right-click a row → its menu (row.menu wins)
//                 rename?: current label — double-click / menu 'rename' edits it inline → edit('rename', id, f, {value})
//                 kids>0 draws a disclosure → edit('open', id)   → edit(k, id) / edit('lock', id) / edit(item.k, id)
// Every field also takes { disabled?, driven?, hint?, vrOnly?, def? }. def: the value ↺ reverts to. vrOnly: painted on
// the VR quad, skipped on desktop (a button standing in for a key a headset lacks). disabled draws it read-only (a
// locked thing's pose). driven names what owns the value (a motion comp composes onto this rest pose) and marks the
// FIELD: edit chrome draws an amber edge and a `~` on the value, so an axis label keeps its x/y/z colour.
//
// The dispatcher is edit(k, value, field?, opts?). `field` is an axis index for vec3, so a multi-select can set one
// component. `opts.live` is true while a drag is in progress: PREVIEW locally, no log traffic; a call without it is
// the gesture ending: commit ONE request.
//
// num entry (desktop): drag the number to scrub (Godot's EditorSpinSlider shape): the value is start + perPx × travel
// (perPx: the field's `drag`, else step × 0.2). Travel sums each move, Shift weighting it 0.1×, then goes through the
// viewer's scrub feel (scrubTravel), so a drag that wanders comes back to where it began only with the same modifiers.
// Ctrl = whole units, Esc mid-drag restores the start. A click without travel focuses the box to type; typed entry
// takes relative math: `+=2`, `-=.5`, `*=-1`, `/=2`, `+=10%`. Soft limits bound the drag; hard limits bound the drag and
// the stepper (typed values go as typed: editOps refuses).

import { makeFrame } from '../ui/windows.js';
import { parseEntry } from '../../../shared/editschema.js';
import { paintEdit } from './paint.js';
import { WIDGETS, FACTS, paintFields, el, put, trimNum, R2D } from './widgets.js';
export { trimNum, WIDGETS } from './widgets.js';
import { KEYHINTS, engage, release } from './keyhints.js';
export { parseEntry };

// ---------------------------------------------------------------- DOM renderer

export function makeSchemaFrame(key, opts) {
  const frame = makeFrame(key, opts);
  frame.body.classList.add('schema-panel');
  const ro = { icons: /\bedit\b/.test(opts?.className ?? '') };   // edit chrome draws pictographs as icons.js glyphs (theme.js PICTO_ICON)
  // inner scroller (.schema-scroll in index.html): a scrollbar on the body itself would steal the edge-resize band
  const scroll = document.createElement('div');
  scroll.className = 'schema-scroll';
  frame.body.append(scroll);
  guardActions(scroll);
  let live = null;                 // { key, rows, box } of the current paint
  let lastFields = null, pendingWhileFocused = false;

  function set(fields, edit) {
    lastFields = { fields, edit };
    // same shape as what is on screen → update values in place: no node destroyed, hover and scroll hold
    const key = shapeKey(fields);
    if (live && live.key === key) {
      live.box.edit = edit;
      // a hint is not shape either: provenance (who set it, when) arrives a moment after the paint and must reach the tooltip
      fields.forEach((f, i) => { const r = live.rows[i]; r?.update?.(f); if (r && f.t === 'group' && (r.title ?? '') !== (f.hint ?? '')) r.title = f.hint ?? ''; });
      // a focused input's update() skips itself (caret safety): repaint it once focus leaves
      holdUntilBlur();
      return;
    }
    // rebuilding under a focused input eats the caret: hold the refresh until focus leaves the panel
    if (holdUntilBlur()) return;
    // keep what is in view where it is (a line added above the rows must not make every row jump):
    // the first row in view, by its id, sits at the same height
    const top = scroll.getBoundingClientRect().top; let anchor = null;
    if (scroll.scrollTop > 0) for (const e of scroll.querySelectorAll('[data-id]')) { const t = e.getBoundingClientRect().top; if (t >= top) { anchor = { id: e.dataset.id, at: t }; break; } }
    live = { key, ...renderDOM(scroll, fields, edit, ro) };
    if (anchor) { const e = [...scroll.querySelectorAll('[data-id]')].find((x) => x.dataset.id === anchor.id); if (e) scroll.scrollTop += e.getBoundingClientRect().top - anchor.at; }
  }
  function holdUntilBlur() {
    const a = document.activeElement;
    if (!scroll.contains(a) || !/INPUT|TEXTAREA/.test(a.tagName)) return false;
    if (!pendingWhileFocused) {
      pendingWhileFocused = true;
      // repaint directly, not via set() (during 'blur' the input may still read as active and the hold would re-arm);
      // a tick later, so a Tab into ANOTHER field of this panel holds again on that one
      a.addEventListener('blur', () => setTimeout(() => {
        pendingWhileFocused = false;
        if (holdUntilBlur()) return;
        if (lastFields) live = { key: shapeKey(lastFields.fields), ...renderDOM(scroll, lastFields.fields, lastFields.edit, ro) };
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
    (f.t === 'tree' || f.t === 'list') ? JSON.stringify(f.rows ?? []) + (f.t === 'list' ? `|${f.empty ?? ''}` : '') : '',   // a list has no update(): its empty text is shape
    f.t === 'vec3' ? (f.link ? 'L' : '') : '',
    f.t === 'ref' ? ((f.value == null ? '0' : '1') + (f.arming ? 'A' : '')) : '',
  ].join('|')).join('\n');
}

/** A drag that BEGINS on a button must scroll, never fire the button: a click that travelled since pointerdown is
 *  swallowed at capture. */
function guardActions(root) {
  let down = null;
  root.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; }, true);
  // forget the origin on release, or the next keyboard activation (clientX/Y 0) reads as travel and is swallowed
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { setTimeout(() => { down = null; }, 0); }, true);
  root.addEventListener('click', (e) => {
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > 6 && !e.target.closest('.sp-num')) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
}

let fieldClip = null;   // { value } — a copied field value, pasted by type (the OS clipboard gets a copy too)

export function renderDOM(body, fields, edit, ro = {}) {
  body.innerHTML = '';
  const box = { edit };
  const via = (...a) => box.edit(...a);
  const rows = [];
  let folded = false;
  for (const f of fields) {
    let row = null;
    if (f.t === 'group') { folded = f.open === false || !!f.vrOnly; row = f.vrOnly ? null : fieldDOM(f, via, ro); }   // a vrOnly group hides its rows too
    else if ((!folded || f.unfold) && !f.vrOnly) row = fieldDOM(f, via, ro);   // vrOnly: the quad's stand-in for a key the desktop has; unfold: shown even under a folded card (the Add Component bar)
    rows.push(row);
    if (row) body.append(row);
  }
  return { rows, box };
}

/** One context menu at a time, anywhere; closes on a click, Esc, or scroll. */
export function contextMenu(x, y, items, pick) {
  closeContextMenu();
  const m = el('div', 'sp-ctx');
  for (const it of items) {
    const b = el('button', `sp-ctx-item${it.danger ? ' danger' : ''}`, it.label);
    if (Array.isArray(it.parts)) { b.textContent = ''; b.append(it.parts[0], el('span', 'sp-ctx-name', it.parts[1]), it.parts[2] ?? ''); }   // a thing's name, in the accent colour
    if (it.title) b.title = it.title;
    b.onclick = () => { closeContextMenu(); pick(it.k); };
    m.append(b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.min(x, innerWidth - r.width - 6)}px`;
  m.style.top = `${Math.min(y, innerHeight - r.height - 6)}px`;
  const off = (e) => { if (e.type === 'keydown' && e.key !== 'Escape') return; if (e.type === 'pointerdown' && m.contains(e.target)) return; closeContextMenu(); };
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


// scrub feel (Maya's Channel Box): how dragging a number feels, per viewer. speed: slow / medium / fast; accel: the
// further you drag the faster it goes (the default). The modifiers are said in every number's tooltip (keyhints.js).
export const SCRUB_SPEEDS = { slow: 0.3, medium: 1, fast: 3 };
let scrubFeel = { speed: 'medium', accel: true };
try { scrubFeel = { ...scrubFeel, ...JSON.parse(localStorage.getItem('ew-scrub-feel') ?? '{}') }; } catch { /* defaults */ }
export const getScrubFeel = () => ({ ...scrubFeel });
export function setScrubFeel(next) { scrubFeel = { ...scrubFeel, ...next }; try { localStorage.setItem('ew-scrub-feel', JSON.stringify(scrubFeel)); } catch { /* fine */ } return getScrubFeel(); }
/** pixels dragged → effective pixels of travel (speed, and acceleration when on); the caller multiplies by perPx */
export const scrubTravel = (px) => { const k = SCRUB_SPEEDS[scrubFeel.speed] ?? 1; return scrubFeel.accel ? px * k * (1 + Math.abs(px) / 120) : px * k; };
const SCRUB_TIP = KEYHINTS.scrub.before;
// while scrubbing, the keys go on the status line (keyhints.js); the speed rides along
function scrubHint(on) { if (on) engage('scrub'); else release(); }

function stepper(value, f, commit) {
  const cur = { step: 0.1, dp: 2, ...f };   // options are LIVE: update() refreshes them (a typed value past softMax raises the next drag's cap)
  const { unit, deg, compact, disabled } = cur;
  const wrap = el('span', `sp-step${compact ? ' compact' : ''}`);
  const num = el('input', 'sp-num');
  num.type = 'text'; num.inputMode = 'decimal'; num.autocomplete = 'off'; num.spellcheck = false;
  if (disabled) num.disabled = true;
  // a value finer than the row's dp (a typed 0.5 m in a whole-metre row) shows as it is, not rounded to what it isn't
  const toFace = (w) => { const v = deg ? w * R2D : w, dp = deg ? 0 : cur.dp; return trimNum(v, Math.abs(v - +v.toFixed(dp)) > 1e-9 ? Math.max(dp, 3) : dp); };
  const toWire = (face) => (deg ? face / R2D : face);
  const hard = (w) => Math.min(cur.max ?? Infinity, Math.max(cur.min ?? -Infinity, w));
  const soft = (w) => Math.min(cur.softMax ?? cur.max ?? Infinity, Math.max(cur.softMin ?? cur.min ?? -Infinity, w));
  let wire = +value;
  let shownFace = '';   // the text show() last put in the field (onchange: the same text is no edit)
  // mixed: the selection disagrees on this value, so the field says — (Unity's multi-object convention)
  // until an edit makes them one; a drag or an arrow starts from the value shown on the active thing
  const show = (w) => { num.value = cur.mixed ? '—' : toFace(w); shownFace = num.value; };
  show(wire);
  const send = (w, o) => { cur.mixed = false; wire = hard(w); show(wire); commit(wire, o); };
  // typed: written AS TYPED, unclamped: editschema editOps refuses what the authority would and says why
  // (test/shared/editor-range-test.ts)
  const sendTyped = (w) => { cur.mixed = false; wire = w; show(wire); commit(wire); };

  // typed entry: relative math against the current face value. ONE commit per typing: Enter commits and blurs, and
  // the blur's own `change` must not commit again (a change whose text is what the field last showed is no edit)
  num.onchange = () => {
    if (num.value === shownFace) return;
    const face = parseEntry(num.value, +toFace(wire));
    if (face == null) { show(wire); return; }
    if (face === +toFace(wire) && !cur.mixed) { show(wire); num.blur(); return; }   // the value it already has: nothing to write (a mixed one: it makes them one)
    sendTyped(toWire(face));
    num.blur();   // release focus so held repaints resume
  };
  num.onkeydown = (e) => {
    if (e.key === 'Escape') { show(wire); num.blur(); e.stopPropagation(); }
    else if (e.key === 'Enter') { e.preventDefault(); num.onchange(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const d = (e.key === 'ArrowUp' ? 1 : -1) * cur.step * (e.shiftKey ? 10 : 1);   // keys: scrub
      send(toWire(+toFace(wire) + d));
    }
  };

  // drag-to-scrub: absolute from origin, on the FACE scale, soft limits
  const perPx = () => cur.drag ?? cur.step * 0.2;
  let drag = null;
  // Esc while scrubbing: the input was blurred when the drag armed, so the key lands on the document; listen there
  const onDragKey = (e) => { if (e.key === 'Escape' && drag?.armed) { e.stopImmediatePropagation(); e.preventDefault(); cancelDrag(); } };   // immediate: the global key router (controller.js) must not also see it and deselect
  const cancelDrag = () => {
    if (!drag) return;
    const d = drag; drag = null;
    document.removeEventListener('keydown', onDragKey, true);
    num.classList.remove('scrub');
    try { (d.src ?? num).releasePointerCapture(d.id); } catch { /* already released */ }
    scrubHint(false);
    // the peers first, then the leader's restore says the scrub ends writing nothing ({live, end}): the thing it held goes back
    // where the log has it (edit/inspect.js finish; #352 follow-up)
    if (d.armed) { cur.mixed = d.mixed; for (const q of d.peers ?? []) q.p.peer.restore(q.w0); show(d.w0); commit(d.w0, { live: true, end: true }); wire = d.w0; }
  };
  // the same drag from the value box and from the channel's NAME (Maya's channel box)
  // a peer is another selected channel's stepper: it begins where it stands, follows the same face delta, and commits
  // or restores with the leader
  wrap.peer = { begin: () => ({ w0: wire, face0: +toFace(wire) }),
    to: (face, live) => { cur.mixed = false; const w = soft(toWire(face)); wire = w; show(w); commit(w, live ? { live: true } : undefined); },
    restore: (w0) => { show(w0); commit(w0, { live: true }); wire = w0; } };
  const peersOf = () => (wrap.peers?.() ?? []).filter((p) => p && p !== wrap && p.peer).map((p) => ({ p, ...p.peer.begin() }));
  // an armed scrub's lift: the run or the leader commits where it ended; back at the start writes nothing and says end
  const liftDrag = (d) => {
    document.removeEventListener('keydown', onDragKey, true);
    num.classList.remove('scrub');
    scrubHint(false);
    try { d.src.releasePointerCapture(d.id); } catch { /* fine */ }
    if (d.cur != null && d.cur !== d.w0 && d.peers?.length && wrap.commitRun && wrap.key) {
      // the run commits as ONE edit (one request, one Ctrl+Z): every peer shows its final face and the leader carries them all
      const pairs = { [wrap.key]: +toFace(d.cur) };
      for (const q of d.peers) { const face = q.face0 + (d.dFace ?? 0); q.p.peer.to(face, true); if (q.p.key) pairs[q.p.key] = face; }
      wrap.commitRun(pairs);
    } else {
      // back at the start writes nothing: the peers go back first, then the leader says the scrub ends ({live, end}), as Esc does
      if (d.cur != null && d.cur !== d.w0) { commit(d.cur); for (const q of d.peers ?? []) q.p.peer.to(q.face0 + (d.dFace ?? 0), false); }
      else if (d.cur != null) { for (const q of d.peers ?? []) q.p.peer.restore(q.w0); commit(d.w0, { live: true, end: true }); }
    }
  };
  const bindScrub = (src, onClick) => {
  // one pointer scrubs: another pointer (a second finger, a pen) pressing, moving or lifting meanwhile is ignored, so it can't
  // overwrite an armed scrub and leave its Esc listener, its scrub class and its hold behind (cold read, round 3)
  const other = (e) => drag && e.pointerId !== undefined && e.pointerId !== drag.id;
  src.addEventListener('pointerdown', (e) => {
    if (disabled || e.button !== 0) return;
    if (drag?.armed) {
      if (other(e)) return;
      // the SAME pointer pressing again: its lift never reached us (setPointerCapture refused, the lift landed elsewhere), so
      // that scrub ends as its lift would have, and this press begins afresh (cold read, round 4)
      const d = drag; drag = null; liftDrag(d);
    }
    if ((e.shiftKey || e.ctrlKey || e.metaKey) && wrap.onSelectKey) { e.preventDefault(); wrap.onSelectKey(e); return; }   // keys: selectExtend — Shift/Ctrl-click a value box: select, as on its name
    drag = { id: e.pointerId, x0: e.clientX, lastX: e.clientX, w0: wire, face0: +toFace(wire), dist: 0, armed: false, src, onClick, peers: [] };
  });
  src.addEventListener('pointermove', (e) => {
    if (!drag || drag.src !== src || other(e)) return;
    if (src._ranging) { drag = null; return; }   // a channel name dragged UP/DOWN selects channels (widgets.js), never scrubs
    const dx = e.clientX - drag.lastX; drag.lastX = e.clientX;
    // accumulate BEFORE the arm check: the pixels inside the click slop still count, or a drag that wanders back
    // lands short of where it began
    drag.dist += dx * (e.shiftKey ? 0.1 : 1);   // keys: scrub
    if (!drag.armed) {
      if (Math.abs(e.clientX - drag.x0) < 4) return;           // click-vs-drag slop
      drag.armed = true; drag.mixed = !!cur.mixed; cur.mixed = false;   // a scrub shows numbers; Esc puts the — back
      try { src.setPointerCapture(drag.id); } catch { /* no capture here */ }
      num.classList.add('scrub');
      num.blur();
      scrubHint(true);
      document.addEventListener('keydown', onDragKey, true);
      drag.peers = peersOf();
    }
    let face = drag.face0 + scrubTravel(drag.dist) * perPx();
    if (e.ctrlKey || e.metaKey) face = Math.round(face);   // keys: scrub
    const w = soft(toWire(face));
    drag.cur = w; wire = w; show(w);
    commit(w, { live: true });
    drag.dFace = face - drag.face0;
    for (const q of drag.peers) q.p.peer.to(e.ctrlKey || e.metaKey ? Math.round(q.face0 + drag.dFace) : q.face0 + drag.dFace, true);   // keys: scrub (the peers round with the leader)
  });
  const endDrag = (e) => {
    if (!drag || drag.src !== src || other(e)) return;
    const d = drag; drag = null;
    if (d.armed) liftDrag(d);
    else if (e.type === 'pointerup') { if (d.onClick) d.onClick(e); else { num.focus(); num.select(); } }   // a click: type (the box), select (the name)
  };
  src.addEventListener('pointerup', endDrag);
  // a cancel (the browser taking the touch for a pan or zoom) is not a lift: the scrub writes nothing, as Esc (cold read, round 4)
  src.addEventListener('pointercancel', (e) => { if (!drag || drag.src !== src || other(e)) return; cancelDrag(); });
  src.addEventListener('lostpointercapture', () => { if (drag?.armed && drag.src === src) endDrag({ type: 'lost' }); });
  };
  bindScrub(num, null);
  wrap.bindScrub = bindScrub; wrap.num = num;
  // an armed scrub owns its pointer: the name's up/down range-select (widgets.js) stands down for it, or a scrub that drifted
  // down past its sideways travel was dropped mid-gesture, its hold and its Esc listener left behind (cold read, SE7)
  wrap.scrubbing = () => !!drag?.armed;

  if (!compact) {
    const minus = el('button', 'sp-bump', '−');
    const plus = el('button', 'sp-bump', '+');
    minus.disabled = plus.disabled = !!disabled;
    minus.onclick = () => send(toWire(+toFace(wire) - cur.step));
    plus.onclick = () => send(toWire(+toFace(wire) + cur.step));
    wrap.append(minus, num, plus);
  } else wrap.append(num);
  if (unit || deg) wrap.append(el('span', 'sp-unit', deg ? '°' : unit));

  // in-place update from a repaint: never under a caret or a drag
  wrap.update = (nf) => {
    Object.assign(cur, nf); cur.mixed = !!nf.mixed;   // a field that stopped differing must stop saying —
    if (drag || document.activeElement === num) return;
    wire = +nf.value; show(wire);
  };
  return wrap;
}

let popOpen = null;
function openPop(anchor, f, pick) {
  popOpen?.close();
  const LS = `ew-recent-${f.recentKey ?? 'pop'}`;
  let recent = []; if (!f.plain) try { recent = JSON.parse(localStorage.getItem(LS) ?? '[]'); } catch { /* none */ }   // plain: a short menu of switches, no search box, no recents
  // opaque, inside the viewport, one row lit. Its look is index.html's .sp-pop rules.
  const box = el('div', 'sp-pop');
  const W = 260, H = 360, M = 8;
  Object.assign(box.style, { position: 'fixed', zIndex: 10000, width: `${W}px`, maxHeight: `${Math.min(H, innerHeight - 2 * M)}px`, boxSizing: 'border-box', display: 'flex', flexDirection: 'column' });
  const r = anchor.getBoundingClientRect();
  const h = Math.min(H, innerHeight - 2 * M);
  box.style.left = `${Math.round(Math.max(M, Math.min(r.left, innerWidth - W - M)))}px`;
  // below the button when it fits, else above it, else as low as the viewport allows
  const top = r.bottom + 4 + h <= innerHeight - M ? r.bottom + 4 : r.top - 4 - h >= M ? r.top - 4 - h : innerHeight - M - h;
  box.style.top = `${Math.round(Math.max(M, top))}px`;
  const inp = el('input', 'sp-pop-search'); inp.type = 'search'; inp.placeholder = f.placeholder ?? 'search components…';
  const list = el('div', 'sp-pop-list');
  if (f.plain) { inp.style.cssText = 'position:absolute;opacity:0;height:0;border:0;padding:0;pointer-events:none'; box.style.width = '190px'; }   // kept for the keys (↑↓ Enter Esc), unseen
  box.append(inp, list);
  const items = f.items ?? [];
  const take = (it) => {
    if (it.disabled) return;
    if (!f.plain) try { localStorage.setItem(LS, JSON.stringify([it.k, ...recent.filter((k) => k !== it.k)].slice(0, 5))); } catch { /* fine */ }
    close(); pick(it.k);
  };
  let shown = [], active = 0, rows = [];
  const light = () => { rows.forEach((row, i) => row.classList.toggle('active', i === active)); rows[active]?.scrollIntoView?.({ block: 'nearest' }); };
  const paint = () => {
    const q = inp.value.trim().toLowerCase();
    list.textContent = ''; rows = [];
    const word = (it) => (it.keywords ?? []).some((k) => k.toLowerCase().startsWith(q) || q.startsWith(k.toLowerCase()));
    const hit = (it) => !q || it.label.toLowerCase().includes(q) || word(it) || String(it.hint ?? '').toLowerCase().includes(q);
    // a name hit ranks above a search word ("seat" → Sockets), which ranks above a description hit ("swi" finds Pendulum by its "swings")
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
    e.stopPropagation();   // typing here is not a shortcut (G/E/R, Delete…)
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (rows.length) { active = (active + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length; light(); } }
    else if (e.key === 'Enter') { const row = rows[active]; if (row && !row.disabled) row.click(); else { const first = shown.find((x) => !x.disabled); if (first) take(first); } }
  };
  document.addEventListener('pointerdown', onDoc, true);
  document.body.append(box);
  popOpen = { box, close };
  paint(); inp.focus();
}

/** The row's menu as a BUTTON, for VR where there is no right-click (Resonite's inspector does the same).
 *  It opens exactly what a right-click on the row opens. CSS shows it only on a frame staged for a headset
 *  (#xr-stage: domquad.js), so the desktop row is unchanged. */
function menuButton(row) {
  const b = el('button', 'sp-ctxbtn', '⋯'); b.tabIndex = -1; b.title = 'menu'; b.setAttribute('aria-label', 'menu for this row');
  b.onpointerdown = (e) => e.stopPropagation();   // not a scrub, not a drag of the row
  b.onclick = (e) => { e.stopPropagation(); const r = b.getBoundingClientRect();
    row.oncontextmenu?.(new MouseEvent('contextmenu', { bubbles: false, cancelable: true, clientX: r.left, clientY: r.bottom })); };
  return b;
}
function fieldDOM(f, edit, ro = {}) {
  const row = el('div', `sp-row sp-f-${f.t}${f.bar ? ' sp-bar' : ''}${f.cls ? ' ' + f.cls : ''}`);   // cls: a field's own look (the Inspector's name line)   // sp-f- prefix: never collide with element classes; sp-bar: side by side
  const ax = /(?:^|:)(?:pos|rot|scale)\.s?([xyz])$/.exec(f.k ?? '');   // pos.x, rot.y, pos.sz (scale's channels)
  if (ax) row.dataset.axis = ax[1];   // the channel's axis: edit chrome colours its label x/y/z
  if (f.disabled) row.classList.add('disabled');
  if (f.dim) { row.style.opacity = '0.55'; row.style.fontSize = '0.9em'; }   // secondary: an id beside its name
  if (f.driven) { row.classList.add('driven'); row.title = `driven by ${f.driven} — editing moves its rest pose`; }
  else if (f.hint) row.title = f.hint;
  if (f.t === 'num' && !f.disabled) row.title = row.title ? `${row.title}\n${SCRUB_TIP}` : SCRUB_TIP;   // the modifiers, where the hand is
  let label = null;
  if (f.label != null && f.t !== 'btn' && f.t !== 'group' && f.t !== 'pop') { label = el('label', 'sp-label', f.label); row.append(label); }   // a pop's label is its button's face
  if (label && ro.icons) put(label, f.label, true);
  const setLabel = (nf) => { if (label && nf.label != null) put(label, nf.label, ro.icons); };
  WIDGETS[f.t]?.dom?.(f, { row, label, setLabel, edit, ro, el, put, stepper, openPop, contextMenu, menuButton });
  // right-click a value field → copy value / paste value / copy path / reset to default. Reads
  // the LIVE field (update() keeps it current: the closure's f is the value at build time).
  if (f.k != null && ['num', 'text', 'enum', 'check', 'color', 'range', 'json'].includes(f.t)) {
    let live = f;
    const upd = row.update;
    row.update = (nf) => { live = nf; upd?.(nf); };
    // a selected channel resets with the others (dry: would it change anything?)
    row._reset = (dry = false) => { const can = live.def !== undefined && live.value !== live.def && !live.disabled; if (can && !dry) edit(live.k, live.def); return can; };
    row.oncontextmenu = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(e.target?.tagName ?? '') && e.target.type !== 'checkbox' && e.target.type !== 'color') return;   // keep the native text menu in a text box
      e.preventDefault();
      const canPaste = fieldClip != null && typeof fieldClip.value === typeof live.value && !live.disabled;
      const items = [
        { k: 'copy', label: 'copy value' },
        ...(canPaste ? [{ k: 'paste', label: `paste value  (${String(fieldClip.value).slice(0, 18)})` }] : []),
        ...(live.path ? [{ k: 'path', label: `copy path  (${live.path})` }] : []),
        ...((() => { const many = row.classList.contains('chan-sel') ? [...(row.parentElement?.querySelectorAll('.sp-row.chan-sel') ?? [])].filter((r) => r._reset?.(true)) : [];
          return many.length > 1 ? [{ k: 'resetsel', label: `reset the ${many.length} selected channels` }] : live.def !== undefined && live.value !== live.def && !live.disabled ? [{ k: 'reset', label: 'reset to default' }] : []; })()),
      ];
      contextMenu(e.clientX, e.clientY, items, (k) => {
        if (k === 'copy') { fieldClip = { value: live.value }; try { navigator.clipboard?.writeText?.(typeof live.value === 'string' ? live.value : JSON.stringify(live.value)); } catch { /* the in-page clip is enough */ } }
        else if (k === 'paste') edit(live.k, fieldClip.value);
        else if (k === 'path') { fieldClip = { value: live.path }; try { navigator.clipboard?.writeText?.(live.path); } catch { /* ok */ } }
        else if (k === 'reset') edit(live.k, live.def);
        else if (k === 'resetsel') void (async () => {
          // one after another: each write names the value it replaces, so the next must see the last one land (two at once
          // and the authority refuses the second as 'changed')
          for (const r of [...(row.parentElement?.querySelectorAll('.sp-row.chan-sel') ?? [])]) {
            if (!r._reset?.()) continue;
            for (let t = 0; t < 30 && r._reset?.(true); t++) await new Promise((z) => setTimeout(z, 50));
          }
        })();
      });
    };
    row.append(menuButton(row));
  }
  // revert-to-default (Godot's ↺ / Blender's Backspace): a field that declares `def` grows a
  // small ↺ while its value differs; clicking commits the default through the same edit path
  // …except pos/rot channels: their reset lives in the right-click menu
  if (f.def !== undefined && ['num', 'enum', 'color', 'range'].includes(f.t) && !/(?:^|:)(?:pos|rot)\./.test(f.k ?? '')) {
    const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)) : a === b);
    const face = f.t === 'color' ? FACTS.hex(+f.def) : f.deg ? `${Math.round(f.def * R2D)}°` : String(f.def);
    const rv = el('button', 'sp-revert', '↺'); rv.tabIndex = -1; rv.title = `revert to default (${face})`;
    rv.onclick = (e) => { e.stopPropagation(); edit(f.k, f.def); };
    rv.hidden = same(f.value, f.def) || !!f.disabled;
    row.append(rv);
    const up = row.update;
    row.update = (nf) => { up?.(nf); rv.hidden = same(nf.value, nf.def) || !!nf.disabled; };
  }
  return row;
}

// ---------------------------------------------------------------- canvas renderer
// The VR seam: the same fields painted to a 2D canvas, returning hit REGIONS in canvas pixels so xrpanels.js can turn
// a laser UV-hit into the same edit() call. Text fields are display-only here.

// The legacy quad wears the panels' skin: the desktop frames' tokens, read at paint time; a quad has no alpha, so the
// ground is the solid --panel-rgb. Fallbacks keep a headless page painting.
function tokens() {
  let cs = null;
  try { cs = getComputedStyle(document.documentElement); } catch { /* no DOM */ }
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
  if (theme === 'edit') return paintEdit(canvas, fields, { width, title });   // build mode's frames: their own look, under the VR floor (paint.js)
  const C = tokens();
  const g = canvas.getContext('2d');
  const regions = [];
  const font = (px, w = 400) => { g.font = `${w} ${px}px system-ui, sans-serif`; };
  const S = {
    kind: 'legacy', edit: false, g, regions, C, font, width, rowH, pad, vx: width * 0.34,
    paintStepper: (f, val, x, y, k, axis, dp, w) => paintStepper(g, regions, C, f, val, x, y, rowH, k, axis, dp, w),
    roundRect,
    begin(items) {
      const HEAD = title ? 30 : 0;                       // the frame's small always-on header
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
      const lab = f?.vrLabel ?? f?.label;   // vrLabel: the word a quad paints where the desktop row shows none (the header's box, its name)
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
  const face = f.mixed ? '—' : f.deg ? `${Math.round(val * R2D)}°` : trimNum(val, dp) + (f.unit ? ` ${f.unit}` : '');   // mixed: the selection differs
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

function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.arcTo(x + w, y, x + w, y + r, r);
  g.lineTo(x + w, y + h - r); g.arcTo(x + w, y + h, x + w - r, y + h, r); g.lineTo(x + r, y + h);
  g.arcTo(x, y + h, x, y + h - r, r); g.lineTo(x, y + r); g.arcTo(x, y, x + r, y, r); g.closePath();
}

/** Resolve a UV hit (0..1, v measured from the top) against regions (xrpanels.js). */
export function hitRegion(regions, canvas, u, v) {
  const x = u * canvas.width, y = v * canvas.height;
  const r = regions.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) ?? null;
  if (r?.slider) {
    // a slider's payload is WHERE you clicked along the track, snapped to step
    const { lo, hi, st } = r.slider;
    const frac = Math.min(1, Math.max(0, (x - (r.x + 6)) / Math.max(1, r.w - 12)));
    const raw = lo + frac * (hi - lo);
    r.payload = +(Math.round(raw / st) * st).toFixed(6);
  }
  return r;
}

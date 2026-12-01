// ttslist — the text-to-speech voices you have, as a visible list (not a dropdown: the user adds
// and removes them). Two kinds of source: a local .onnx model and a remote speech-server endpoint.
// ttsrow.js is its pair; voice*.js is the WebRTC transport, not this.
import { why } from '../debuglog.js';

const ROW = `
.vl { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
/* the voices scroll, the add-rows don't; max-height so one voice doesn't sit in an empty box */
.vl-pane { display: flex; flex-direction: column; gap: 2px; max-height: 88px;
  overflow-y: auto; overscroll-behavior: contain; }
.vl-row { display: flex; align-items: center; gap: 6px; padding: 2px 4px;
  border-radius: 3px; cursor: pointer; }
/* the house's active/hover row colour (index.html .ac-row.on) */
.vl-row:hover { background: var(--accent-dk); }
.vl-row .vl-x { opacity: 0; margin-left: auto; padding: 0 4px; border: 0;
  background: none; color: inherit; cursor: pointer; font-size: 13px; line-height: 1; }
/* the × shows on keyboard focus too: it's destructive, so it must be reachable without a mouse */
.vl-row:hover .vl-x, .vl-row .vl-x:focus { opacity: .75; }
.vl-row .vl-x:hover { opacity: 1; color: var(--err); }
.vl-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vl-note { margin-left: auto; font-size: 11px; font-variant-numeric: tabular-nums; }
.vl-loading { opacity: .85; }
.vl-add { opacity: .6; }
.vl-add:hover { opacity: 1; }
/* voice rows (nouns) carry a ●/○ marker, add-rows (verbs) don't and sit below a hairline (.vl-verbs-start) */
.vl-radio { width: 12px; height: 12px; border-radius: 50%; flex: 0 0 12px;
  border: 1.5px solid currentColor; opacity: .45; box-sizing: border-box;
  transition: opacity .12s, box-shadow .12s; }
.vl-radio.on { opacity: 1; box-shadow: inset 0 0 0 2.5px currentColor; }
.vl-row:hover .vl-radio { opacity: .85; }
/* an add-row pads symmetrically, as one shorthand (a separate .vl-add padding-left would be lost to it); a voice row's marker stands in for its left pad */
.vl-add { padding: 3px 6px; }
.vl-row:not(.vl-add) { padding-left: 2px; }
/* the separator owns the space above the verbs (its margin); no row pads it, so both verbs are the same height */
.vl-verbs-start { border-top: 1px solid var(--edge); margin-top: 8px; }
.vl-dim { color: var(--dim); font-style: italic; }
`;
function ensureCss() {
  if (document.getElementById('vl-css')) return;
  const st = document.createElement('style');
  st.id = 'vl-css';
  st.textContent = ROW;
  document.head.appendChild(st);
}

/** Update selection + status in place. Returns false when the DOM does not match these items
 *  (membership, order, loading row), so the caller rebuilds. */
function syncSelection(host, { items, selected, busy, loading }) {
  const rows = host.querySelectorAll?.('.vl-row[data-id]');
  // each guard names itself on the debuglog 'tts-list' topic (__why('tts-list'))
  const no = (reason) => { why('tts-list', `rebuilt: ${reason}`); return false; };
  // an empty list is a steady state: no data-id rows, only the two add-verbs
  if (!rows.length && !items.length) {
    if (!!host.querySelector('.vl-loading') !== !!loading) return no(`loading row vs ${!!loading} (empty list)`);
    if (loading) {
      const note = host.querySelector('.vl-loading .vl-note');
      if (note) note.textContent = busy || loading.status || 'loading…';
    }
    why('tts-list', 'in place (empty list)');
    return !!host.querySelector('.vl-pane');   // false on first paint
  }
  if (!rows || !rows.length) return no(`no data-id rows, but ${items.length} item(s) expected`);
  const want = items.map((i) => i.id);
  if (rows.length !== want.length) return no(`row count ${rows.length} != items ${want.length}`);
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].dataset.id !== want[i]) return no(`row ${i} is ${rows[i].dataset.id}, wanted ${want[i]}`);
  }
  // a loading row appearing or clearing is structural
  const hasLoadingRow = !!host.querySelector('.vl-loading');
  if (hasLoadingRow !== !!loading) return no(`loading row ${hasLoadingRow} vs ${!!loading}`);

  for (const row of rows) {
    const on_ = row.dataset.id === selected;
    const mark = row.querySelector('.vl-radio');
    if (!mark) return no('a row has no .vl-radio');
    mark.classList.toggle('on', on_);
    mark.setAttribute('aria-checked', on_ ? 'true' : 'false');
  }
  why('tts-list', 'in place');
  if (loading) {
    const note = host.querySelector('.vl-loading .vl-note');
    if (note) note.textContent = busy || loading.status || 'loading…';
  }
  return true;
}

/** Build the list.
 *  items:    [{id, name, note}]   — the voices this person has
 *  selected: id | null
 *  on:       {select(id), remove(id), addFile(), addEndpoint()}
 */
export function renderVoiceList(host, { items, selected, on, busy, loading }) {
  ensureCss();
  host.classList.add('vl');   // add, don't overwrite: ttsrow finds the host by `.tts-list`
  // a selection change must not rebuild the list; only structural changes fall through
  if (syncSelection(host, { items, selected, busy, loading })) return;
  host.textContent = '';
  // only the voices scroll; the "+ add" rows stay below the pane
  const pane = document.createElement('div');
  pane.className = 'vl-pane';
  host.appendChild(pane);
  // a voice being imported appears at once with a running clock (the first import can take ~30s),
  // unless it already has a row, which then shows the status itself
  if (loading && !items.some((it) => it.id === loading.id)) {
    const row = document.createElement('div');
    row.className = 'vl-row vl-loading';
    row.title = 'preparing this voice — the first one also builds the speech engine';
    const mark = document.createElement('span');
    mark.textContent = '◌';
    mark.style.opacity = '.6';
    const name = document.createElement('span');
    name.className = 'vl-name';
    name.textContent = loading.name;
    name.style.opacity = '.7';
    const clock = document.createElement('span');
    clock.className = 'vl-note';
    clock.style.opacity = '.7';
    // prefer the engine's own progress text; our clock fills the gap before the first event
    const t0 = loading.since || Date.now();
    const paint = () => {
      const s = Math.round((Date.now() - t0) / 1000);
      clock.textContent = loading.status
        ? (/\d+s/.test(loading.status) ? loading.status : `${loading.status} — ${s}s`)
        : `starting — ${s}s`;
    };
    // the first paint skips the isConnected stop: the row isn't in the page yet
    const timer = setInterval(() => (clock.isConnected ? paint() : clearInterval(timer)), 1000);
    paint();
    row.append(mark, name, clock);
    host.appendChild(row);
  }
  for (const it of items) {
    const row = document.createElement('div');
    row.className = 'vl-row';
    row.dataset.id = it.id;   // so an in-place update can find its row
    row.tabIndex = 0;
    row.title = it.note || it.name;
    const mark = document.createElement('span');
    // a drawn ring, not a ●/○ glyph: reads as a control and needs no colour (VR)
    mark.className = 'vl-radio' + (it.id === selected ? ' on' : '');
    mark.setAttribute('role', 'radio');
    mark.setAttribute('aria-checked', it.id === selected ? 'true' : 'false');
    const name = document.createElement('span');
    name.className = 'vl-name' + (it.dim ? ' vl-dim' : '');
    name.textContent = it.name;
    const x = document.createElement('button');
    x.className = 'vl-x';
    x.textContent = '×';
    // "the file stays on your computer": otherwise × beside a filename reads as delete
    x.title = `forget ${it.name} — the file stays on your computer`;
    x.setAttribute('aria-label', `forget ${it.name}`);
    // no confirm: removing only forgets a handle, the worst case is re-picking a file.
    // stopPropagation, or clicking × also selects the row.
    x.onclick = (e) => { e.stopPropagation(); on.remove?.(it.id); };
      // a listed voice that is loading shows its status (and clock) on its own row
      if (loading && loading.id === it.id) {
        row.classList.add('vl-loading');
        const st = document.createElement('span');
        st.className = 'vl-note';
        const t0 = loading.since || Date.now();
        const paintRow = () => {
          const s = Math.round((Date.now() - t0) / 1000);
          st.textContent = loading.status
            ? (/\d+s/.test(loading.status) ? loading.status : `${loading.status} — ${s}s`)
            : `starting — ${s}s`;
        };
        const rowTimer = setInterval(() => (st.isConnected ? paintRow() : clearInterval(rowTimer)), 1000);
        paintRow();
        row.append(mark, name, st, x);
      } else {
        row.append(mark, name, x);
      }
    row.onclick = () => on.select?.(it.id);
    row.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); on.select?.(it.id); }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); on.remove?.(it.id); }
    };
    pane.appendChild(row);
  }
  // the add-verbs, below the voices; with an empty list they are the whole UI
  const add = document.createElement('div');
  add.className = 'vl-row vl-add vl-verbs-start';
  add.tabIndex = 0;
  // status lives in the header note only; a verb row stays the verb
  add.textContent = '+ add a text-to-speech model…';
  add.title = 'a Piper .onnx model and its matching .onnx.json, from this computer';
  if (busy) { add.style.opacity = '.3'; add.style.pointerEvents = 'none'; }
  else {
    add.onclick = () => on.addFile?.();
    add.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); on.addFile?.(); } };
  }
  host.appendChild(add);
  const ep = document.createElement('div');
  ep.className = 'vl-row vl-add';
  ep.tabIndex = 0;
  ep.textContent = '+ add a speech server…';
  ep.title = 'the address of a text-to-speech server you are already running (ws:// or http://)';
  ep.onclick = () => on.addEndpoint?.();
  ep.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); on.addEndpoint?.(); } };
  host.appendChild(ep);
  return host;
}
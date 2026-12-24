// look-tip.js — right-click › look at <thing>: its name and description in a small floating tooltip where you clicked.
import { componentMapOf } from '../world.js';
import { nameOf } from './entity-names.js';
import { readOut } from '../../../shared/a11y.js';

const GAP = 6;
let tip = null;

export function closeLook() {
  if (!tip) return;
  for (const ev of ['pointerdown', 'keydown', 'wheel']) document.removeEventListener(ev, onAway, true);
  tip.remove(); tip = null;
}
/** The next click, key or scroll puts it away; Escape does only that. */
function onAway(e) { if (e.type === 'keydown' && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); } closeLook(); }

/** Show what `id` is at (x, y). The words come from this viewer's own copy of the thing, which holds only what they may see. */
export function lookAt(id, x, y) {
  closeLook();
  const r = readOut(componentMapOf(id), { name: nameOf(id) });
  tip = document.createElement('div'); tip.className = 'look-tip'; tip.setAttribute('role', 'status');
  const name = document.createElement('b'), text = document.createElement('p');
  name.textContent = r.name ?? 'that thing'; text.textContent = r.description?.trim() ?? 'No description yet.';
  if (!r.description) text.className = 'none';
  tip.append(name, text); document.body.append(tip);
  const b = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(GAP, Math.min(x, innerWidth - b.width - GAP))}px`;
  tip.style.top = `${Math.max(GAP, Math.min(y, innerHeight - b.height - GAP))}px`;
  for (const ev of ['pointerdown', 'keydown', 'wheel']) document.addEventListener(ev, onAway, true);
  return tip;
}

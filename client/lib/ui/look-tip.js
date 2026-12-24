// look-tip.js — right-click › look at <thing>: its name and description in a small floating tooltip where you clicked.
import { componentMapOf } from '../world.js';
import { nameOf } from './entity-names.js';
import { contextMenu } from '../edit/field-panels.js';
import { readOut } from '../../../shared/a11y.js';

/** Show what `id` is at (x, y). The words come from this viewer's own copy of the thing, which holds only what they may see. */
export function lookAt(id, x, y) {
  const r = readOut(componentMapOf(id), { name: nameOf(id) });
  const tip = document.createElement('div'), name = document.createElement('b'), text = document.createElement('p');
  tip.className = 'look-tip'; tip.setAttribute('role', 'status');
  name.textContent = r.name ?? 'that thing'; text.textContent = r.description?.trim() ?? 'No description yet.';
  if (!r.description) text.className = 'none';
  tip.append(name, text);
  return contextMenu(x, y, [tip]);
}

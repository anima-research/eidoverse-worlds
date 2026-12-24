import { ANIM_ORDER, ANIM_ICONS } from './anim-names.js';
import { bus } from '../base.js';

const GLYPH_FALLBACK = '\u2728';

/** @param {(name: string) => void} gesture fires ONE gesture. NOT a verb sender: there is no
 *  gesture verb (the set is closed by design; the authority refuses 'gesture' as unknown-verb).
 *  A gesture is a one-shot field on the presence pose - see lite.js. */
export function initLiteActions(host, gesture) {
  const row = document.createElement('div');
  row.className = 'lite-actions';

  const paint = () => {
    row.textContent = '';
    if (!ANIM_ORDER.length) {
      const w = document.createElement('span');
      w.className = 'lite-actions-wait';
      w.textContent = 'loading actions\u2026';
      row.appendChild(w);
      return;
    }
    for (const name of ANIM_ORDER) {
      const b = document.createElement('button');
      b.className = 'lite-action';
      b.type = 'button';
      b.dataset.anim = name;
      b.title = name;
      b.setAttribute('aria-label', name);
      b.textContent = ANIM_ICONS[name] ?? GLYPH_FALLBACK;
      b.addEventListener('click', () => {
        gesture(name);
        b.classList.add('fired');
        setTimeout(() => b.classList.remove('fired'), 600);
      });
      row.appendChild(b);
    }
  };

  paint();
  bus.on('animnames-updated', paint);
  host.appendChild(row);
  return row;
}

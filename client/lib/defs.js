import { bus } from './base.js';

let reg = null;
bus.on('defs-updated', () => { reg = null; });

/** The parsed /defs registry — {flora, floraColors, floraPresets, avatars,
 *  animations, skyPresets, …}. Rejections clear the memo so the next
 *  caller retries. */
export function defsRegistry() {
  reg ??= fetch('/defs', { cache: 'no-store' })
    .then((r) => { if (!r.ok) throw new Error(`GET /defs -> ${r.status}`); return r.json(); })
    .catch((e) => { reg = null; throw e; });
  return reg;
}

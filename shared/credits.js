import { opsQuiet } from './protocol/fold.js';

export const SESSION_MS = 5 * 60 * 1000;
const BUILDING = new Set(['create', 'set', 'delete', 'place', 'turn', 'batch', 'undo', 'redo', 'publish', 'update', 'spawn', 'comp', 'light', 'motion', 'remove', 'mount', 'move', 'scale', 'unmount', 'label', 'edit']);
const SYSTEM = new Set(['sim', 'system', 'world']);
/** The phrase for one change, from one table (the History tab's rows use the same words: client/lib/edit/historyrows.js). */
export function phraseOf(op) {
  if (op.op === 'create') return 'made it';
  if (op.op === 'delete' && op.comp === undefined) return 'took it away';
  const c = String(op.comp ?? '');
  if (c === 'transform' || c === 'parent') return 'moved it';
  if (c === 'model') return 'gave it its shape';
  if (c === 'light') return 'lit it';
  if (c === 'picture') return 'hung its picture';
  if (c === 'book') return 'bound it as a book';
  if (c === 'sound') return 'gave it sound';
  if (c === 'text') return 'wrote on it';
  if (c === 'story') return 'told its story';
  if (c === 'label') return 'named it';
  if (c === 'motion' || c.startsWith('motion:') || c === 'look-at' || c.startsWith('look-at:')) return 'set it moving';
  if (c === 'reactions' || c === 'sockets' || c === 'grabbable') return 'made it usable';
  if (c.startsWith('script:')) return 'scripted it';
  if (c === 'lock') return 'locked it';
  return `changed its ${c}`;
}

export function creditsOf(entries, id, { nameOf = (x) => x } = {}) {
  const bySeq = new Map(); for (const e of entries) if (e && typeof e === 'object' && Number.isInteger(e.seq)) bySeq.set(e.seq, e);
  const at = (i) => bySeq.get(i) ?? entries[i];
  const caused = new Map();
  for (const e of entries) { if (!e || e.kind !== 'change') continue;
    const ops = opsQuiet(e).filter((o) => o.id === id); if (!ops.length) continue;
    const k = e.cause; caused.set(k, [...(caused.get(k) ?? []), ...ops]); }
  const people = new Map(); let last = null;
  for (const e of entries) {
    if (!e || e.kind !== 'request') continue;
    const ops = caused.get(e.seq); if (!ops) continue;
    const verb = e.verb === 'imported' ? e.body?.verb : e.verb;
    if (!BUILDING.has(verb)) continue;
    let first = e; for (let n = 0; first?.verb === 'undo' && n < 64; n++) first = at(first.body?.undoes);
    if (first !== e && first?.verb === 'use') continue;   // a use is play, and so is taking it back, and doing it again
    if (SYSTEM.has(e.actor)) continue;
    const by = e.actor, ts = e.ts ?? at(e.seq)?.ts ?? 0;
    const made = ops.some((o) => o.op === 'create');
    const whats = made ? ['made it'] : [...new Set(ops.map(phraseOf))];
    let p = people.get(by); if (!p) { p = { by, who: nameOf(by), did: [], first: ts, last: ts }; people.set(by, p); }
    p.last = ts;
    for (const what of whats) {
      if (last && last.by === by && last.what === what && ts - last.at < SESSION_MS) { last.at = ts; continue; }
      const d = p.did.find((x) => x.what === what); if (d) { d.n++; d.at = ts; } else p.did.push({ what, n: 1, at: ts });
      last = { by, what, at: ts };
    }
  }
  return [...people.values()].sort((a, b) => a.first - b.first);
}

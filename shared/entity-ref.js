import { oneLine } from './text.js';

export const HANDLE_MIN = 4;
export const WHOLE_UP_TO = 12;

/** The shortest unique prefix (≥ HANDLE_MIN) of `id` among `ids` (an iterable of every id here), or the id itself. */
export function handleOf(id, ids) {
  id = String(id);
  if (id.length <= WHOLE_UP_TO) return id;
  const others = []; for (const x of ids) if (x !== id) others.push(String(x));
  for (let n = HANDLE_MIN; n < id.length; n++) { const p = id.slice(0, n); if (!others.some((x) => x.startsWith(p))) return p; }
  return id;
}

const SHOWN_PERSON = /^⟨(.*)⟩$/u;
const inside = (s) => oneLine(s).replace(/‹‹/g, '«').replace(/››/g, '»');
/** A name as it was written, from how a reader shows it (shared/text.js words, protocol/names.js nameShown): «the ‹‹old›› house»
 *  → the «old» house, ⟨Bo Peep⟩ → Bo Peep; "Bo Peep" too. One written plainly comes back as it is, its blanks on one line. */
export function unshown(s) {
  const t = oneLine(s), who = SHOWN_PERSON.exec(String(s ?? '').trim());
  if (who) return who[1].replace(/\\u(?:\{([0-9a-f]{5,6})\}|([0-9a-f]{4}))/g, (m, long, short) => { const c = parseInt(long ?? short, 16); return c <= 0x10ffff ? String.fromCodePoint(c) : m; });
  if (/^"(?:[^"\\]|\\.)*"$/.test(t)) try { return JSON.parse(t); } catch { /* not a quoted name */ }
  return inside(t.replace(/^«(.*)»$/, '$1'));
}
/** The name of somebody in `people` (a Map by name) that `raw` says, written plainly or as it's shown; else `raw` itself. */
export function personNamed(raw, people) { const n = String(raw ?? '').trim(); return people?.has(n) || !people?.has(unshown(n)) ? n : unshown(n); }
/** Is `raw` this name: as it's stored, as it's shown, or as it's shown without its outer marks? Case doesn't matter. */
export function isNamed(raw, name) {
  if (typeof name !== 'string' || !name.trim()) return false;
  const n = inside(name).toLowerCase();
  return inside(raw).toLowerCase() === n || inside(unshown(raw)).toLowerCase() === n;
}

/** The form a filter looks for text in, both sides of it: lower case, on one line, without the marks and quotes a reader adds. */
export const searchForm = (s) => oneLine(s).replace(/[«»‹›⟨⟩"]/g, '').toLowerCase();

/**
 * @param {string} raw what was typed: an id, a label (as it's stored or as it's shown) or the start of an id
 * @param {{id: string, label?: unknown}[]} things every thing here
 * @returns {{id: string, by: "id" | "label" | "prefix"} | {ambiguous: {id: string, label?: string}[], by: "label" | "prefix"} | {none: true}}
 */
export function resolveEntity(raw, things) {
  const q = String(raw ?? "").trim(); if (!q) return { none: true };
  const list = [...things];
  const exact = list.find((t) => t.id === q); if (exact) return { id: exact.id, by: "id" };
  const lq = q.toLowerCase();
  let byLabel = list.filter((t) => typeof t.label === "string" && t.label.trim().toLowerCase() === lq);
  if (!byLabel.length && !SHOWN_PERSON.test(q)) byLabel = list.filter((t) => isNamed(q, t.label));
  if (byLabel.length === 1) return { id: byLabel[0].id, by: "label" };
  if (byLabel.length > 1) return { ambiguous: byLabel, by: "label" };
  if (q.length >= HANDLE_MIN) {
    const byPrefix = list.filter((t) => t.id.startsWith(q));
    if (byPrefix.length === 1) return { id: byPrefix[0].id, by: "prefix" };
    if (byPrefix.length > 1) return { ambiguous: byPrefix, by: "prefix" };
  }
  return { none: true };
}

/** Which of `things` share a label with another of them: id → true (the Hierarchy marks only these twins). */
export function labelTwins(things) {
  const seen = new Map(); for (const t of things) { const l = typeof t.label === "string" ? t.label.trim().toLowerCase() : ""; if (!l) continue; seen.set(l, (seen.get(l) ?? 0) + 1); }
  const out = new Set(); for (const t of things) { const l = typeof t.label === "string" ? t.label.trim().toLowerCase() : ""; if (l && seen.get(l) > 1) out.add(t.id); }
  return out;
}

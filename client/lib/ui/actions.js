const actions = new Map();

export function register(spec) {
  if (!spec || typeof spec.id !== 'string' || !spec.id) throw new Error('actions.register: id required');
  const prev = actions.get(spec.id);
  const next = { ...(prev ?? {}) };
  for (const [k, v] of Object.entries(spec)) if (v !== undefined) next[k] = v;
  if (typeof next.title !== 'string' || !next.title) throw new Error(`actions.register(${spec.id}): title required`);
  if (typeof next.run !== 'function' && typeof next.fill !== 'string') throw new Error(`actions.register(${spec.id}): run or fill required`);
  next.keywords = [...new Set([...(prev?.keywords ?? []), ...(spec.keywords ?? [])])];
  next.group ??= 'other';
  actions.set(spec.id, next);
  return () => { if (actions.get(spec.id) === next) actions.delete(spec.id); };
}

export const unregister = (id) => actions.delete(id);
export const get = (id) => actions.get(id) ?? null;
export const all = () => [...actions.values()];
export function clear() { actions.clear(); }

const visible = (a) => { try { return a.when ? !!a.when() : true; } catch { return false; } };

const WORD_SPLIT = /[\s\-_/·:▸.,()'"]+/;

function tier(q, text) {
  if (!text) return 0;
  const t = text.toLowerCase();
  if (t === q) return 1000;
  if (t.startsWith(q)) return 900 - Math.min(49, t.length - q.length);
  const words = t.split(WORD_SPLIT).filter(Boolean);
  if (words.some((w) => w.startsWith(q))) return 700;
  const qw = q.split(/\s+/).filter(Boolean);
  if (qw.length > 1 && qw.every((p) => words.some((w) => w.startsWith(p)))) return 650;
  if (q.length < 2) return 0;
  if (t.includes(q)) return 400;
  let i = 0, start = -1, end = -1;
  for (let j = 0; j < t.length && i < q.length; j++) {
    if (t[j] === q[i]) { if (start < 0) start = j; end = j; i++; }
  }
  if (i < q.length) return 0;
  const span = end - start + 1;
  return 100 + Math.round(99 * (q.length / span));
}

export function score(query, a) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return 1;
  let s = tier(q, a.title);
  for (const k of a.keywords ?? []) { const t = tier(q, String(k)); if (t >= 650) s = Math.max(s, t - 100); }
  if (a.key && String(a.key).toLowerCase() === q) s = Math.max(s, 850);
  return s;
}

export const STRONG = 850;

export function list(query = '', { limit = 50 } = {}) {
  const out = [];
  let order = 0;
  for (const a of actions.values()) {
    order++;
    if (!visible(a)) continue;
    const s = score(query, a);
    if (s > 0) out.push({ action: a, score: s, order });
  }
  out.sort((x, y) => y.score - x.score || x.action.title.length - y.action.title.length || x.order - y.order);
  return out.slice(0, limit).map(({ action, score: s }) => ({ action, score: s }));
}

/** Group ranked results for display, keeping the best row FIRST: a group sits
 *  where its best row ranks, and rows keep their rank inside it. */
export function grouped(results) {
  const groups = new Map();
  for (const r of results) {
    const g = r.action.group;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  return [...groups].map(([group, rows]) => ({ group, rows }));
}

export function run(id) {
  const a = actions.get(id);
  if (!a || !visible(a) || typeof a.run !== 'function') return false;
  a.run();
  return true;
}

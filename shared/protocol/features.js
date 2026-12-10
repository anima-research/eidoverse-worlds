/** namespace:name@major, ≤ 88 characters (LOG-VOCABULARY §F; this grammar's longest is 86); a new major is a new id. */
export const FEATURE_ID = /^[a-z][a-z0-9-]{0,31}:[a-z][a-z0-9-]{0,47}@[1-9][0-9]{0,3}$/;
export const MAX_FEATURES = 64;
export const MAX_FEATURE_ID_LEN = 88;
/** Pieces: parent {to, piece: true} makes a child part of its parent's thing (shared/protocol/pieces.js). A world declares
 *  it before its first piece; a world with none carries no tag, and an engine without it still reads that world. */
export const PIECES = "eidoverse:pieces@1";
/** The feature ids this reader implements (a world requiring any other id is unsupported here). */
export const KNOWN_FEATURES = new Set([PIECES]);
/** What a new world declares when its founding names no requires (R 12-10: "pieces on from the start in new worlds"); a
 *  founding that passes requires: [] declares none, and a fork passes its source's. The v1 translator declares these too. */
export const NEW_WORLD_FEATURES = Object.freeze([PIECES]);
/** verb → the feature id that owns it, registered by the feature's implementation; the authority refuses a use before the world declares it. */
export const FEATURE_VERBS = new Map();
/** "component.field" → the feature id that owns that field: a write that gives the field a value is a use of the feature,
 *  refused before the world declares it (gate.js admit). */
export const FEATURE_FIELDS = new Map([["parent.piece", PIECES]]);
/** A use of features a world didn't declare, in words: {reason, fix} (the ids ride along for an operator). */
export function undeclared(ids) {
  const one = ids.length === 1 && ids[0] === PIECES;
  return { reason: one ? "This world was made without pieces, so nothing in it can be a piece." : `This world was made without ${ids.join(" and ")}, so nothing in it can use ${ids.length > 1 ? "them" : "it"}.`,
    fix: `A world chooses its features when it is founded. This world was founded without ${one ? "pieces" : ids.length > 1 ? "these" : "this one"}, so it works as it is without ${one || ids.length > 1 ? "them" : "it"}.` };
}
/** The feature a set op uses through FEATURE_FIELDS, or null. */
export function featureOfOp(op) {
  if (op?.op !== "set" || !op.value || typeof op.value !== "object") return null;
  for (const [k, id] of FEATURE_FIELDS) { const [c, f] = k.split("."); if (op.comp === c && op.value[f] !== undefined) return id; }
  return null;
}

const sortedUnique = (xs) => xs.every((x, i) => i === 0 || xs[i - 1] < x);
/** Why `list` is not a feature list ({code, detail}), or null. Absent (undefined) is the empty list. */
export function checkRequires(list, at = "requires") {
  if (list === undefined) return null;
  if (!Array.isArray(list)) return { code: `${at}-shape`, detail: `${at} is a list of feature ids` };
  if (list.length > MAX_FEATURES) return { code: `${at}-count`, detail: `${list.length} ids; at most ${MAX_FEATURES} per world` };
  for (const id of list) if (typeof id !== "string" || id.length > MAX_FEATURE_ID_LEN || !FEATURE_ID.test(id)) return { code: `${at}-id`, detail: `${JSON.stringify(id)} is not namespace:name@major` };
  if (!sortedUnique(list)) return { code: `${at}-order`, detail: "ids are sorted and unique" };
  return null;
}

/** The monotonic union: `current` plus `add` (both checked lists). `add` may not remove, reorder or repeat what is there. */
export function requiresAdd(current, add) {
  const bad = checkRequires(add, "requiresAdd"); if (bad) return { ok: false, ...bad };
  if (!add.length) return { ok: false, code: "requiresAdd-empty", detail: "requiresAdd adds at least one feature id" };
  const have = new Set(current);
  const dup = add.find((id) => have.has(id)); if (dup !== undefined) return { ok: false, code: "requiresAdd-present", detail: `${dup} is already required` };
  const out = [...current, ...add].sort();
  if (out.length > MAX_FEATURES) return { ok: false, code: "requiresAdd-count", detail: `${out.length} ids; at most ${MAX_FEATURES} per world` };
  return { ok: true, requires: out };
}

/** Walk a log's declarations: genesis `requires`, then each governance `requiresAdd` in order, against the ids this reader
 *  knows. {requires, declaredAt: {id: seq}, unsupported: null | {seq, ids}, malformed?: {seq, code, detail}}. The walk stops
 *  at the first unsupported or malformed declaration; from `unsupported.seq` on, nothing is applied. */
export function featureDecision(entries, known) {
  const declaredAt = Object.create(null); let requires = [];
  const unknownIn = (ids, seq) => { const u = ids.filter((id) => !known.has(id)); return u.length ? { seq, ids: u } : null; };
  const g = entries[0]?.body ?? {};
  const bad0 = checkRequires(g.requires); if (bad0) return { requires, declaredAt, unsupported: null, malformed: { seq: 0, ...bad0 } };
  requires = g.requires ?? [];
  for (const id of requires) declaredAt[id] = 0;
  const u0 = unknownIn(requires, 0); if (u0) return { requires, declaredAt, unsupported: u0 };
  for (let seq = 1; seq < entries.length; seq++) {
    const e = entries[seq]; if (!e || e.kind !== "governance" || e.body?.requiresAdd === undefined) continue;
    const r = requiresAdd(requires, e.body.requiresAdd);
    if (!r.ok) return { requires, declaredAt, unsupported: null, malformed: { seq, code: r.code, detail: r.detail } };
    for (const id of e.body.requiresAdd) declaredAt[id] = seq;
    requires = r.requires;
    const u = unknownIn(e.body.requiresAdd, seq); if (u) return { requires, declaredAt, unsupported: u };
  }
  return { requires, declaredAt, unsupported: null };
}

/** May an entry at `seq` use feature `id`? Only once declared at an earlier (or the same governance) seq. */
export const declaredBefore = (decision, id, seq) => decision.declaredAt[id] !== undefined && decision.declaredAt[id] <= seq;

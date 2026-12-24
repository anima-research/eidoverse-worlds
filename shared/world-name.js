// shared/world-name.js — the one world-name grammar across browser, server, MCPL, and tools.
// Serving/read/wire (WORLD_NAME_RE) matches main's forgiving rule (1–64 letters, digits, - or _, /i)
// so existing unique worlds with uppercase or leading _/- keep being served; every new creation /
// fork / translate-dest uses WORLD_CREATE_RE (lowercase only, starting with a letter or digit), and
// self-service browser /newworld uses FOUND_NAME_RE (strict subset: 3–32 lowercase letters, digits, -).

/** Serving / read / wire grammar: 1–64 letters, digits, - or _ (/i for existing unique worlds). */
export const WORLD_NAME_RE = /^[a-z0-9_-]{1,64}$/i;
/** CLI & old-world grammar: 1–64 letters, digits, - or _, starting with a letter or digit (so -x is never read as a flag). */
export const WORLD_CLI_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
/** Creation / fork / translate-dest grammar: 1–64 lowercase letters, digits, - or _, starting with a letter or digit. */
export const WORLD_CREATE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** Self-service /newworld grammar: 3–32 lowercase letters, digits or -, starting with a letter or digit. */
export const FOUND_NAME_RE = /^[a-z0-9][a-z0-9-]{2,31}$/;

export const isWorldName = (w) => typeof w === "string" && WORLD_NAME_RE.test(w);
export const isNewWorldName = (w) => typeof w === "string" && WORLD_CREATE_RE.test(w);
export const isFoundWorldName = (w) => typeof w === "string" && FOUND_NAME_RE.test(w);
export const foldWorldName = (name) => String(name ?? "").toLowerCase();

/** Every entry in `entries` that differs from `name` only in letter case, sorted. */
export function caseVariantsIn(entries, name) {
  const folded = foldWorldName(name);
  const out = new Set();
  for (const e of entries) {
    if (e !== name && foldWorldName(e) === folded) out.add(e);
  }
  return [...out].sort();
}

/** Map<folded, sorted siblings> for every folded name with > 1 distinct entry in `entries`. */
export function caseCollisionGroups(entries) {
  const by = new Map();
  for (const e of new Set(entries)) {
    const k = foldWorldName(e);
    let list = by.get(k);
    if (!list) { list = []; by.set(k, list); }
    list.push(e);
  }
  const out = new Map();
  for (const [k, list] of by) {
    if (list.length > 1) out.set(k, list.sort());
  }
  return out;
}

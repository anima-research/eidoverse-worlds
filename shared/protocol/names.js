// shared/protocol/names.js — the ONE mapping from an engine name (an actor, entity id, role key, component name) to the
// §2.3 grammar, used by both the translator (old logs) and the live authority (server: who is asking). If the two ever
// spelled one person differently, nobody in a translated world would match their own role.
//
//   enc(s)     an identity / entity id / key: [a-z0-9-]{1,64}. A name the grammar already accepts, and that doesn't
//              start with an escape prefix, is kept as it is. Anything else becomes "x--" + hex(utf8) or, when that
//              would pass 64 characters, "h--" + the first 61 hex of its sha256 (not invertible: decode says so).
//              An id already in that hashed form is kept as it is: it's what readers hold and send back.
//   encName(s) a component name: [a-z][a-z0-9-]* (+ domain/version/key per §2.3). A name the grammar accepts is
//              kept; anything else is escaped the same way (x--/h--, which start with a letter), except the hashed form.
//   dec(s)     the inverse of enc for x-- names, but for a lone surrogate (below), which comes back as U+FFFD; null for
//              an h-- name (a hash can't be read back).
//
// Injective but for two cases: a kept name never starts with x--, and starts with h-- only in the hashed form; an escaped
// one always starts with one or the other, and x-- names are distinct hex; h-- names collide only if sha256 does. The
// cases: a literal name in the hashed form is kept, so it encodes to the same key as the name whose sha256 it prefixes
// (HASHED, below); and a lone surrogate (half of a UTF-16 pair, with no other half) is written in UTF-8 as U+FFFD's
// bytes, so names that differ only in which lone surrogate they hold escape alike. Import (translate-v1.js) maps an old
// log's names with encRaw and encNameRaw (below), which escape a name in the hashed form like any other, so the first
// case can't arise there. Nor can the second: a log holding a lone surrogate anywhere (an actor, an id, a key, any text)
// is refused by translate itself before anything is mapped (translate-v1.js loneSurrogateIn, naming the entry), so
// nothing is written.
//
// A component name the grammar refuses always takes the x-- form ("0abc" → "x--30616263"), never a letter prefix,
// which would collide with a genuine name ("n0abc").
import { sha256, utf8Hex } from "./hash.js";
import { isComponent } from "./fold.js";

const ESC = /^[xh]--/;
// a hashed id is the one spelling the view can't decode (dec gives null), so readers hold it and send it back as it is:
// enc keeps it. Anyone can compute a name's sha256 and write that spelling as a literal name, which then encodes to the
// same key as the name it was computed from (what import does with both is above)
const HASHED = /^h--[0-9a-f]{61}$/;
const escape = (s) => { const hex = utf8Hex(s); return hex.length + 3 <= 64 ? `x--${hex}` : `h--${sha256(s).slice(0, 61)}`; };

/** @param {unknown} s @returns {string} */
export function enc(s) {
  s = String(s);
  return HASHED.test(s) || (/^[a-z0-9-]{1,64}$/.test(s) && !ESC.test(s)) ? s : escape(s);
}
/** @param {unknown} s @returns {string} */
export function encName(s) {
  s = String(s);
  return HASHED.test(s) || (isComponent(s) && !ESC.test(s)) ? s : escape(s);
}
/** enc and encName for a name that was never an id: an old log's (the translator's, tools/import-v1). Old logs
 *  never held a hashed id, so a name already in that form is escaped like any other, never kept: a raw name equal to a long
 *  name's hashed form would otherwise be that long name's id.
 *  @param {unknown} s @returns {string} */
export function encRaw(s) {
  s = String(s);
  return /^[a-z0-9-]{1,64}$/.test(s) && !ESC.test(s) ? s : escape(s);
}
/** @param {unknown} s @returns {string} */
export function encNameRaw(s) {
  s = String(s);
  return isComponent(s) && !ESC.test(s) ? s : escape(s);
}
/** The local tag of the component that moves one node of a thing's model: motion:<partSlot(node)> {node, …}. A node's name
 *  comes from a model file and is DATA (any characters: tripo_part_3, "Seat Plank", 座席); the key needs a §2.3 tag
 *  ([a-z0-9-]{1,64}). A name that already is one, and isn't an escape, is its own tag ("seat", "arm-2"); any other is
 *  lowercased, its runs of other characters become one dash, cut to 48, and given 8 hex of its sha256 so two names that
 *  sanitize alike ("Tripo_Part", "tripo-part") still differ: tripo_part_3 → tripo-part-3-<8 hex>. Pure: every server, the
 *  maintenance command's repair, the translator and the editors write the same key for the same node. Readers never parse it: they read
 *  the value's `node`.
 *  @param {unknown} node @returns {string} */
export function partSlot(node) {
  const s = String(node);
  if (/^[a-z0-9-]{1,64}$/.test(s) && !ESC.test(s)) return s;
  const base = s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/, "");
  return `${base || "node"}-${sha256(s).slice(0, 8)}`;
}
// The node a motion moves, by its key and value (a node's name is DATA): a keyed motion's `node`
// (motion:<slot> {node}); a keyed one stored before the node was data, its key's tag (the maintenance command's
// repair writes that down); a whole motion naming `part` (the first spelling, before that repair), that part. Null: the whole
// thing. The one reading every reader shares (renderer, seat signals, editor, agent).
/** @param {string} key @param {any} m @returns {string | null} */
export function motionNode(key, m) {
  if (key === "motion") return m && typeof m.part === "string" && m.part ? m.part : null;
  if (typeof key !== "string" || !key.startsWith("motion:")) return null;
  return m && typeof m.node === "string" && m.node ? m.node : key.slice(7);
}

/** A spin's or an orbit's rate in °/s: degPerSec, else 360 / period (seconds a turn), else an old rpm × 6, else `def`. */
export function rateOf(m, def) {
  if (Number.isFinite(m?.degPerSec)) return m.degPerSec;
  if (Number.isFinite(m?.period) && m.period > 0) return 360 / m.period;
  if (Number.isFinite(m?.rpm)) return m.rpm * 6;
  return def;
}

/** @param {string} s @returns {string | null} the original name, or null when it was hashed (h--) */
export function dec(s) {
  if (typeof s !== "string") return null;
  if (s.startsWith("h--")) return null;
  if (!s.startsWith("x--")) return s;
  const hex = s.slice(3);
  if (!/^(?:[0-9a-f]{2})+$/.test(hex)) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)))); }
  catch { return null; }
}
const unsafe = (c) => { const h = c.codePointAt(0).toString(16); return h.length > 4 ? `\\u{${h}}` : `\\u${h.padStart(4, "0")}`; };
const quoted = (s) => JSON.stringify(s).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, unsafe);
/** Text for a person to read, as it is but with every control, format or line or paragraph separator shown as \uXXXX (no
 *  quotes): for a message that holds old-world data, such as ownerWarning's, printed or shown. The data itself stays as written. */
export const escapedText = (s) => String(s).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, unsafe);
/** An id with the name it escapes beside it, quoted, for a person to read: x--4d6964 → x--4d6964 ("Mid"); any other id as
 *  it is. The name is old-world data, so it is quoted as JSON, and every control, format (bidi, zero-width, tag, a leading
 *  U+FEFF) or line or paragraph separator shows as \uXXXX (\u{XXXXX} above U+FFFF): it can't break a line on a terminal,
 *  colour it or reorder it. */
export const idWithName = (id) => { const d = dec(id), n = d != null && /^x--efbbbf/.test(id) ? `\ufeff${d}` : d;   // dec drops a leading U+FEFF (main's reading); shown, it is kept
  return n != null && n !== id ? `${id} (${quoted(n)})` : id; };
/** A person's name, for a person to read: as it is when it is a letter or digit then letters, marks, digits, _ and - (no
 *  blank Hangul filler), else quoted and escaped
 *  as idWithName's, so a name can't break a line, pose as more of the line ("Zed: bound to …", "Bob, Carol") or vanish. */
export const nameShown = (s) => (/^[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*$/u.test(String(s)) && !/[\u115f\u1160\u3164\uffa0]/u.test(String(s)) ? String(s) : quoted(String(s)));

// ---- display names for actors ----
// An actor is an opaque id, u- + 20 base32 (server/directory.ts) or 24 (reserved: docs/decisions/LOG-VOCABULARY.md P3).
// Its display name lives in the authority's directory, outside the log (§2.3), and reaches clients beside the entries
// ({names: {id: name}}). Every client in a process feeds this one registry (ids are random, so worlds and doors can't
// collide), and every place that shows a person reads it: actorName(id) is the name, else an old escaped identity read
// back, else the id itself.
export const ACTOR_ID = /\bu-[a-z2-7]{20}(?:[a-z2-7]{4})?\b/g;
const NAMES = Object.create(null);
export function learnNames(o) { if (o && typeof o === "object") for (const [k, n] of Object.entries(o)) if (typeof n === "string" && n) NAMES[k] = n; }
export const actorName = (id) => NAMES[String(id)] ?? dec(String(id)) ?? String(id);

import { sha256, utf8Hex } from "./hash.js";
import { isComponent } from "./fold.js";

const ESC = /^[xh]--/;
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
 *  sanitize alike ("Tripo_Part", "tripo-part") still differ: tripo_part_3 → tripo-part-3-<8 hex>. Pure: every server,
 *  the translator and the editors write the same key for the same node. Readers never parse it: they read
 *  the value's `node`.
 *  @param {unknown} node @returns {string} */
export function partSlot(node) {
  const s = String(node);
  if (/^[a-z0-9-]{1,64}$/.test(s) && !ESC.test(s)) return s;
  const base = s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/, "");
  return `${base || "node"}-${sha256(s).slice(0, 8)}`;
}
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
/** Whose name this is, for a reader: ⟨Ann⟩, ⟨Bo Peep⟩, ⟨Owner⟩. Every participant's name is marked, plain or not, so none
 *  can pass for the world's own words; what somebody wrote is «…» (text.js words). What acts for the world itself (world,
 *  system, sim: names nobody can join under, server.ts) stays bare. Inside, whatever could seem to close the name, break the
 *  line or vanish shows as \uXXXX (brackets like these, a backslash, control and format characters, letters that look like a
 *  blank, a leading accent). entity-ref.js unshown reads it back. */
export const nameShown = (s) => { const n = String(s); return /^(?:world|system|sim)$/.test(n) ? n : `⟨${n.replace(/^\p{M}|[⟨⟩\u2329\u232a\u3008\u3009\u276c\u276d\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u2800\u3164\uffa0]/gu, unsafe)}⟩`; };

export const ACTOR_ID = /\bu-[a-z2-7]{20}(?:[a-z2-7]{4})?\b/g;
const NAMES = Object.create(null);
export function learnNames(o) { if (o && typeof o === "object") for (const [k, n] of Object.entries(o)) if (typeof n === "string" && n) NAMES[k] = n; }
export const actorName = (id) => NAMES[String(id)] ?? dec(String(id)) ?? String(id);

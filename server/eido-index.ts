import fs from "node:fs";
import path from "node:path";
import { OPT_DIR, LIBRARY_DIR } from "./config.ts";
import { sha256Bytes } from "../shared/protocol/hash.js";

const INDEX = path.join(OPT_DIR, "eido-index.json");
let index: Record<string, string> | null = null, indexMtime = -1;
function load(): Record<string, string> {
  let m = -1; try { m = fs.statSync(INDEX).mtimeMs; } catch { }
  if (index && m === indexMtime) return index;
  try { index = m >= 0 ? JSON.parse(fs.readFileSync(INDEX, "utf8")) : {}; } catch { index = {}; }
  indexMtime = m; return index!;
}
const hashed = new Map<string, { size: number; mtimeMs: number; hex: string }>();
const sha = (p: string) => { const st = fs.statSync(p), h = hashed.get(p);
  if (h && h.size === st.size && h.mtimeMs === st.mtimeMs) return h.hex;
  const hex = sha256Bytes(fs.readFileSync(p));
  if (hashed.size > 4096) hashed.clear();
  hashed.set(p, { size: st.size, mtimeMs: st.mtimeMs, hex }); return hex; };
const inside = (base: string, rel: string) => { const p = path.normalize(path.join(base, rel)); return p.startsWith(base + path.sep) ? p : null; };
/** The rung holding a library path's ORIGINAL bytes on this host, or null: a store/ blob in the upload overlay, else in
 *  the asset library's own store/; any other path in the library (the overlay holds its optimized copies). Never the
 *  patch rung: a patch is a modified copy. The one answer for originalOf, /library's ?native=1 and servedGlbPath. */
export function originalRung(rel: string): string | null {
  if (typeof rel !== "string" || rel.split(/[\/\\]/).includes("..")) return null;
  for (const base of rel.startsWith("store/") ? [OPT_DIR, LIBRARY_DIR] : [LIBRARY_DIR]) {
    const p = inside(base, rel); if (p && fs.existsSync(p)) return base;
  }
  return null;
}
/** The original file a library-style path names on this host (the store's blob, or the library's own file), or null. */
export function originalOf(rel: string): string | null {
  if (typeof rel !== "string" || !/\.(glb|vrm|gi)$/i.test(rel)) return null;
  const base = originalRung(rel); return base ? inside(base, rel) : null;
}
/** The full sha256 of the original bytes a path names on this host, or null (no such file). */
export function contentAddressOf(rel: string): string | null {
  const p = originalOf(rel); return p ? sha(p) : null;
}
/** Whether a store blob's bytes still hash to its name (true for anything that isn't a store blob). */
export function storeNameMatches(rel: string): boolean {
  if (!rel.startsWith("store/")) return true; const h = contentAddressOf(rel);
  return !!h && h.startsWith(path.basename(rel).replace(/\.(glb|vrm)$/i, ""));
}
/** Remember that `hex` is `rel` here (the translator, after computing it). */
export function recordEido(hex: string, rel: string) {
  const I = { ...load(), [hex]: rel }; fs.mkdirSync(OPT_DIR, { recursive: true });
  const tmp = `${INDEX}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(I, null, 1)); fs.renameSync(tmp, INDEX); index = I; indexMtime = fs.statSync(INDEX).mtimeMs;
}
const checked = new Map<string, string | null>();
/** Remember, for this process, that `rel`'s original bytes hash to `hex` (the catalogue, having just hashed them at measure),
 *  so a model-hash's bytes are fetchable here by /eido/sha256/<hex>. Nothing is written to disk. */
export function noteEido(hex: string, rel: string) { if (/^[0-9a-f]{64}$/.test(hex) && typeof rel === "string" && !checked.get(hex)) checked.set(hex, rel); }
/** The library-style path on this host whose ORIGINAL bytes are `hex`, or null. */
export function eidoRel(hex: string): string | null {
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  if (checked.has(hex)) return checked.get(hex)!;
  const cands = [load()[hex], ...["glb", "vrm"].map((x) => `store/${hex.slice(0, 16)}.${x}`), `store/gi/${hex.slice(0, 16)}.gi`].filter((x): x is string => typeof x === "string");
  for (const rel of cands) if (contentAddressOf(rel) === hex) { checked.set(hex, rel); return rel; }
  return null;
}
/** The file holding the bytes `hex` names, or null: verified once per process (a file replaced in place under the same
 *  name is served until restart; the store is content-addressed and only an operator writes over it). */
export const eidoFile = (hex: string): string | null => { const rel = eidoRel(hex); return rel ? originalOf(rel) : null; };

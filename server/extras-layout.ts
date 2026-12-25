import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, normalize, resolve, sep } from "node:path";

type Layout = { extras: boolean; moved: Record<string, string> | null };
const cache = new Map<string, Layout>();

function layoutOf(dir: string): Layout {
  const root = resolve(dir), hit = cache.get(root);
  if (hit) return hit;
  let moved: Record<string, string> | null = null;
  try {
    const raw = JSON.parse(readFileSync(join(root, "moved.json"), "utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) moved = raw;
  } catch { }
  const extras = moved !== null
    || (existsSync(join(root, "manifest.json")) && existsSync(join(root, "assets")) && existsSync(join(root, "extensions")));
  const info = { extras, moved };
  cache.set(root, info);
  return info;
}

export const isExtrasLayout = (dir: string): boolean => layoutOf(dir).extras;

export function defaultLibraryDir(root: string): string {
  if (process.env.EIDOVERSE_DIR) return resolve(process.env.EIDOVERSE_DIR);
  const extras = resolve(root, "..", "eidoverse-extras");
  return isExtrasLayout(extras) ? extras : resolve(root, "..", "eidoverse-video");
}

const inside = (base: string, rel: string): string | null => {
  const b = resolve(base), p = normalize(join(b, rel));
  return p.startsWith(b + sep) ? p : null;
};

/** Map a library-relative path (`eidoverse/...` via moved.json, or canonical `assets/...` / `extensions/...`) to disk. */
export function libraryDiskPath(libraryDir: string, rel: string): string | null {
  if (!rel || rel.includes("\0") || rel.split(/[\\/]/).includes("..")) return null;
  const clean = rel.replace(/^\/+/, "");
  return clean ? inside(libraryDir, layoutOf(libraryDir).moved?.[clean] ?? clean) : null;
}

/** Enumerate files under `relDir` in `libraryDir` by combining `moved.json` matches with any direct on-disk walk. */
export function listLibraryFiles(
  libraryDir: string, relDir: string,
  { maxDepth = 4, filter }: { maxDepth?: number; filter?: (name: string) => boolean } = {},
): { rel: string; file: string; size: number }[] {
  if (relDir.includes("\0") || relDir.split(/[\\/]/).includes("..")) return [];
  const prefix = relDir.replace(/^\/+|\/+$/g, ""), { extras, moved } = layoutOf(libraryDir);
  const out: { rel: string; file: string; size: number }[] = [], seen = new Set<string>();
  const add = (rel: string, file: string) => {
    if (seen.has(rel)) return;
    let st; try { st = statSync(file); } catch { return; }
    if (st.isFile()) { seen.add(rel); out.push({ rel, file, size: st.size }); }
  };
  if (moved && prefix) {
    const pre = `${prefix}/`;
    for (const [oldRel, target] of Object.entries(moved)) {
      if (!oldRel.startsWith(pre) || oldRel.slice(pre.length).split("/").length - 1 > maxDepth) continue;
      if (filter && !filter(basename(oldRel))) continue;
      const file = inside(libraryDir, target);
      if (file) add(oldRel, file);
    }
  }
  const walk = (dir: string, pre: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name), next = pre ? `${pre}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, next, depth + 1);
      else if (!filter || filter(e.name)) add(next, p);
    }
  };
  const r = resolve(libraryDir);
  if (!prefix && extras) { walk(join(r, "assets"), "assets", 1); walk(join(r, "extensions"), "extensions", 1); }
  else { const abs = prefix ? inside(libraryDir, prefix) : r; if (abs) walk(abs, prefix, 0); }
  return out;
}

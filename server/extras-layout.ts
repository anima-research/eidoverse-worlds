import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, normalize, resolve, sep } from "node:path";

/** True when `dir` is an `eidoverse-extras` checkout (manifest.json + assets/ + extensions/). */
export function isExtrasLayout(dir: string): boolean {
  return existsSync(join(dir, "manifest.json"))
    && existsSync(join(dir, "assets"))
    && existsSync(join(dir, "extensions"));
}

/** Default library root: EIDOVERSE_DIR if set; else sibling `eidoverse-extras` when present, else `eidoverse-video`. */
export function defaultLibraryDir(root: string): string {
  if (process.env.EIDOVERSE_DIR) return resolve(process.env.EIDOVERSE_DIR);
  const extras = resolve(root, "..", "eidoverse-extras");
  return isExtrasLayout(extras) ? extras : resolve(root, "..", "eidoverse-video");
}

function inside(base: string, rel: string): string | null {
  const b = resolve(base);
  const p = normalize(join(b, rel));
  return p.startsWith(b + sep) ? p : null;
}

type ExtrasIndex = { models: Map<string, string>; extensions: Map<string, string> };
const indexCache = new Map<string, ExtrasIndex>();

function extrasIndex(dir: string): ExtrasIndex {
  const root = resolve(dir);
  const hit = indexCache.get(root);
  if (hit) return hit;
  const models = new Map<string, string>();
  try {
    const m = JSON.parse(readFileSync(join(root, "assets/models/manifest.json"), "utf8"));
    for (const f of m.files ?? []) {
      if (typeof f?.path !== "string") continue;
      const full = `assets/models/${f.path}`;
      models.set(f.path, full);
      const b = basename(f.path);
      if (!models.has(b)) models.set(b, full);
    }
  } catch { }
  const extensions = new Map<string, string>();
  try {
    const m = JSON.parse(readFileSync(join(root, "extensions/manifest.json"), "utf8"));
    for (const pkg of Object.values<any>(m.packages ?? {})) {
      for (const p of [pkg?.entry, pkg?.system, pkg?.audio, ...(pkg?.modules ?? []), ...(pkg?.checks ?? [])]) {
        if (typeof p === "string") extensions.set(basename(p), `extensions/${p}`);
      }
    }
  } catch { }
  const idx = { models, extensions };
  indexCache.set(root, idx);
  return idx;
}

// Order matters: more specific prefixes (`sky/audio`) come before `sky`.
const ASSET_PREFIXES: [legacy: string, extras: string][] = [
  ["vrms", "assets/avatars"],
  ["animations", "assets/animations"],
  ["fonts", "assets/fonts"],
  ["sky/audio", "assets/audio/weather"],
  ["sky", "assets/textures/sky"],
  ["grass", "assets/textures/foliage"],
  ["particle_textures", "assets/textures/particles"],
  ["book_sfx", "assets/audio/books"],
  ["sets", "assets/sets"],
];

/** Map a library-relative path (legacy `eidoverse/...` or canonical `assets/...` / `extensions/...`) to its disk path
 *  under `libraryDir`, or null on path traversal. Only `eidoverse-extras` checkouts are remapped; legacy `eidoverse-video`
 *  (and PATCH_DIR / OPT_DIR) resolve `join(libraryDir, rel)` directly. */
export function libraryDiskPath(libraryDir: string, rel: string): string | null {
  if (!rel || rel.includes("\0") || rel.split(/[\\/]/).includes("..")) return null;
  const clean = rel.replace(/^\/+/, "");
  if (!clean) return null;
  if (!isExtrasLayout(libraryDir)) return inside(libraryDir, clean);
  if (clean.startsWith("assets/") || clean.startsWith("extensions/")) return inside(libraryDir, clean);
  if (!clean.startsWith("eidoverse/")) return inside(libraryDir, clean);

  const sub = clean.slice("eidoverse/".length);
  const idx = extrasIndex(libraryDir);
  const ext = idx.extensions.get(sub);
  if (ext) return inside(libraryDir, ext);

  if (sub.startsWith("assets/")) {
    const rest = sub.slice("assets/".length);
    if (rest === "models" || rest.startsWith("models/")) {
      const tail = rest.slice("models".length).replace(/^\//, "");
      if (!tail) return inside(libraryDir, "assets/models");
      const mapped = idx.models.get(tail);
      return inside(libraryDir, mapped ?? `assets/models/${tail}`);
    }
    if (rest === "audio" || rest.startsWith("audio/")) {
      const tail = rest.slice("audio".length).replace(/^\//, "");
      if (!tail) return inside(libraryDir, "assets/audio/ambient");
      const amb = inside(libraryDir, `assets/audio/ambient/${tail}`);
      if (amb && existsSync(amb)) return amb;
      return inside(libraryDir, `assets/audio/${tail}`);
    }
    for (const [legacy, target] of ASSET_PREFIXES) {
      if (rest === legacy) return inside(libraryDir, target);
      if (rest.startsWith(`${legacy}/`)) return inside(libraryDir, `${target}/${rest.slice(legacy.length + 1)}`);
    }
    return inside(libraryDir, `assets/${rest}`);
  }
  return inside(libraryDir, clean);
}

/** Enumerate files under `relDir` in `libraryDir`, returning `{ rel, file, size }` where `rel` keeps the requested
 *  prefix (so `eidoverse/assets/models` yields flat `eidoverse/assets/models/<name>` and `eidoverse/assets/sky` also
 *  includes `eidoverse/assets/sky/audio/...` on `eidoverse-extras`). */
export function listLibraryFiles(
  libraryDir: string,
  relDir: string,
  { maxDepth = 4, filter }: { maxDepth?: number; filter?: (name: string) => boolean } = {},
): { rel: string; file: string; size: number }[] {
  if (relDir.includes("\0") || relDir.split(/[\\/]/).includes("..")) return [];
  const prefix = relDir.replace(/^\/+|\/+$/g, "");
  const out: { rel: string; file: string; size: number }[] = [];
  const walk = (diskDir: string, relPrefix: string, depth: number, flatten = false) => {
    if (depth > maxDepth || !existsSync(diskDir)) return;
    let entries;
    try { entries = readdirSync(diskDir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(diskDir, e.name);
      if (e.isDirectory()) {
        walk(p, flatten ? relPrefix : (relPrefix ? `${relPrefix}/${e.name}` : e.name), depth + 1, flatten);
      } else if (!filter || filter(e.name)) {
        let size = 0; try { size = statSync(p).size; } catch { continue; }
        out.push({ rel: relPrefix ? `${relPrefix}/${e.name}` : e.name, file: p, size });
      }
    }
  };

  if (!isExtrasLayout(libraryDir)) {
    const abs = prefix ? inside(libraryDir, prefix) : resolve(libraryDir);
    if (abs) walk(abs, prefix, 0);
    return out;
  }

  if (prefix === "eidoverse/assets/models") {
    const abs = inside(libraryDir, "assets/models");
    if (abs) walk(abs, prefix, 0, true);
    return out;
  }
  const abs = prefix ? libraryDiskPath(libraryDir, prefix) : resolve(libraryDir);
  if (abs) walk(abs, prefix, 0);
  if (prefix === "eidoverse/assets/sky") {
    const audio = inside(libraryDir, "assets/audio/weather");
    if (audio) walk(audio, "eidoverse/assets/sky/audio", 0);
  }
  return out;
}

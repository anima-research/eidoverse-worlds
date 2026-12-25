import { resolveLibFile } from "./lib-file.ts";
import { r3 } from "../shared/protocol/round.js";
import { isEido, eidoHex, modelWord } from "../shared/eido.js";
import { eidoRel, originalOf, noteEido } from "./eido-index.ts";
import { summarizeGlb } from "./geometry.ts";
import { statSync, readFileSync, createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { creditsFor } from "../shared/lib-credits.js";
import { join } from "node:path";
import { OPT_DIR, LIBRARY_DIR, ROOT } from "./config.ts";
import { isExtrasLayout, listLibraryFiles } from "./extras-layout.ts";

export type Entry = { label: string; size?: number[]; box?: number[][]; surfaces: { y: number; x?: number[]; z?: number[] }[]; solids?: number[][][]; credits?: Record<string, unknown> | null; sha256?: string };
let CREDITS: Record<string, any> | null = null;
export function libraryCredits(): Record<string, any> {
  if (CREDITS) return CREDITS;
  try { CREDITS = JSON.parse(readFileSync(join(ROOT, "defs", "library", "credits.json"), "utf8")); } catch { CREDITS = {}; }
  return CREDITS!;
}
const cache = new Map<string, Entry>();
const pending = new Map<string, Promise<void>>();
export const isLibPath = (s: unknown): s is string => isEido(s) || (typeof s === "string" && s.length <= 512 && !s.includes("..") && /^[A-Za-z0-9_./-]+\.(glb|vrm)$/i.test(s));
const MIN_ZONE = 0.02;

const hashFile = (file: string): Promise<string | null> => new Promise((res) => {
  const h = createHash("sha256"); const s = createReadStream(file);
  s.on("data", (b) => h.update(b)); s.on("end", () => res(h.digest("hex"))); s.on("error", () => res(null)); });
const pathOfAddress = (m: string): string | null => (isEido(m) ? eidoRel(eidoHex(m)!) : null);

async function measure(lib: string): Promise<void> {
  const named = pathOfAddress(lib) ?? lib;
  const label = modelWord(named).replace(/[_-]+/g, " ");
  let entry: Entry = { label, surfaces: [] };
  try {
    const hex = isEido(lib) ? eidoHex(lib) : (() => { const o = originalOf(lib); return o ? hashFile(o) : null; })();
    const h = await hex; if (h) { entry.sha256 = h; if (!isEido(lib)) noteEido(h, lib); }
  } catch { }
  try {
    const file = resolveLibFile(lib);
    const sum = file ? await summarizeGlb(file, { solids: true }) : null;
    const bb = sum?.bbox;
    if (bb && [...bb.min, ...bb.max].every(Number.isFinite)) {
      const box = [bb.min.map(r3), bb.max.map(r3)];
      const surfaces = (sum!.topSurfaces ?? []).filter((s) => s.area >= MIN_ZONE && [s.y, ...s.x, ...s.z].every(Number.isFinite))
        .map((s) => ({ y: r3(s.y), x: s.x.map(r3), z: s.z.map(r3) })).sort((a, b) => a.y - b.y);
      entry = { ...entry, label, box, size: box[1].map((v, i) => r3(v - box[0][i])), surfaces, ...(sum!.solids ? { solids: sum!.solids } : {}) };
    }
  } catch { }
  cache.set(lib, entry); version++;
}
let version = 0;

/** Make every lib in `libs` answerable synchronously. */
export async function warm(libs: Iterable<unknown>): Promise<void> {
  const jobs: Promise<void>[] = [];
  for (const lib of new Set(libs)) {
    if (!isLibPath(lib) || cache.has(lib)) continue;
    let j = pending.get(lib);
    if (!j) { j = measure(lib).finally(() => pending.delete(lib)); pending.set(lib, j); }
    jobs.push(j);
  }
  await Promise.all(jobs);
}

/** Every string under a `model` key anywhere in a request (create {model}, components.model, set {component:
 *  'model', value}, batch ops…): what to warm before the authority sees it. */
export function modelsIn(args: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 16 || !args || typeof args !== "object") return out;
  const a = args as Record<string, unknown>;
  if (typeof a.model === "string") out.push(a.model);
  if (a.component === "model" && typeof a.value === "string") out.push(a.value);
  for (const v of Object.values(a)) if (v && typeof v === "object") modelsIn(v, out, depth + 1);
  return out;
}

let listing: string[] | null = null, listedAt = -1;
function libraryListing(): string[] {
  let at = 0; try { at = statSync(join(OPT_DIR, "store")).mtimeMs; } catch { }
  if (listing && at === listedAt) return listing;
  listedAt = at;
  const isGlb = (n: string) => /\.glb$/i.test(n) && !/\.(lod|ktx2)\./i.test(n);
  const out = listLibraryFiles(OPT_DIR, "", { maxDepth: 6, filter: isGlb }).map((f) => f.rel);
  if (isExtrasLayout(LIBRARY_DIR)) {
    const seen = new Set<string>();
    for (const dir of ["eidoverse/assets/models", "assets/models", "assets/sets"]) {
      for (const f of listLibraryFiles(LIBRARY_DIR, dir, { maxDepth: 6, filter: isGlb })) {
        if (!seen.has(f.file)) { seen.add(f.file); out.push(f.rel); }
      }
    }
  } else {
    for (const f of listLibraryFiles(LIBRARY_DIR, "", { maxDepth: 6, filter: isGlb })) out.push(f.rel);
  }
  return (listing = [...new Set(out)].sort());
}

function oneOffs(): Set<string> {
  try {
    const man = JSON.parse(readFileSync(join(OPT_DIR, "store", "manifest.json"), "utf8")) as Record<string, { catalog?: false }>;
    return new Set(Object.entries(man).filter(([, m]) => m?.catalog === false).map(([hash]) => `store/${hash}.glb`));
  } catch { return new Set(); }
}

export const ENGINE_CATALOGUE = {
  get version() { return version; },
  get(name: string): Entry | undefined {
    if (!isLibPath(name)) return undefined;
    const e = cache.get(name) ?? { label: isEido(name) ? modelWord(name, pathOfAddress) : name.split("/").pop()!, surfaces: [] };
    if (e.credits === undefined) e.credits = creditsFor(libraryCredits(), pathOfAddress(name) ?? name);
    return e;
  },
  /** The library path an old content address (eido:sha256/<hex>, an older world's) names on this host, or null. */
  pathOf(name: string): string | null { return typeof name === "string" ? pathOfAddress(name) : null; },
  list(q: string): [string, Entry][] {
    const ql = String(q ?? "").toLowerCase(), hide = oneOffs();
    return libraryListing().filter((l) => !hide.has(l) && l.toLowerCase().includes(ql)).slice(0, 200).map((l) => [l, cache.get(l) ?? { label: l.split("/").pop()!, surfaces: [] }]);
  },
};

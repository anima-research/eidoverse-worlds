import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join, basename } from "node:path";
import { currentToolsDigest, toolVersions, toolsStamp } from "./tools-stamp.ts";
import { R_BASE, DIAG_K, LOD_FRACTION, LOD_HYST } from "../shared/lod-distance.js";
import { sha256Bytes } from "../shared/protocol/hash.js";
import { libraryDiskPath } from "./extras-layout.ts";

/** The variant suffix. `<hash>.glb` + this = the KTX2 shadow's file name. */
export const KTX2_SUFFIX = ".ktx2.glb";

// ---- the texel budget ------------------------------------------------------
// The KTX2 arm takes the webp shadow's house budget (1024², optimize.ts), GPU-native: downscale (never up) so the
// longest side is KTX2_TEXEL_CAP, 4-aligned for the block format (toktx --resize). Why: docs/research/store-variants-design.md#the-texel-budget-ktx2_texel_cap
export const KTX2_TEXEL_CAP = 1024;

/** The resize a texture of `size` needs to fit the budget, or null when it
 *  already does. Aspect kept; both sides rounded to a multiple of 4. */
export function capTexels(size: [number, number] | null | undefined, cap = KTX2_TEXEL_CAP): [number, number] | null {
  if (!size || !(size[0] > 0) || !(size[1] > 0)) return null;
  const [w, h] = size;
  if (w <= cap && h <= cap) return null;
  const k = cap / Math.max(w, h);
  const r = (v: number) => Math.max(4, Math.round((v * k) / 4) * 4);
  return [r(w), r(h)];
}

export const KTX2_RECIPE = "texel1024";
export const recipeStamp = (recipe = KTX2_RECIPE) => `recipe=${recipe}`;
/** Does `content` carry the stamp for exactly `recipe`? Delimited, never a prefix: `recipe=…-min12000` must not
 *  answer for `…-min120000`. */
export const hasStamp = (content: string, recipe: string) => {
  const v = structuredVerdict(content);
  if (v) return v.recipe === recipe;
  return new RegExp(`(^|\\s)${recipeStamp(recipe).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(content);
};

export const LOD_GEN = 3;
export const LOD_RATIO = 0.25;
export const LOD_PX = 2;
export const LOD_PPD = 25;
export const LOD_TEXELS_PER_PX = 1;
export const LOD_TEX_ONLY = 0.5;
export const LOD_MIN_VERTS = 12_000;

/** The recipe string DERIVES from every parameter a variant or a verdict depends on. It is in the URL and in every
 *  filename, so a change to any of them is a new generation BY CONSTRUCTION: fresh filenames, a fresh sweep. */
export function lodRecipeFor({ gen = LOD_GEN, ratio = LOD_RATIO, px = LOD_PX, ppd = LOD_PPD, tpp = LOD_TEXELS_PER_PX,
  texOnly = LOD_TEX_ONLY, texel = KTX2_TEXEL_CAP, minVerts = LOD_MIN_VERTS,
  rBase = R_BASE, diagK = DIAG_K, fraction = LOD_FRACTION, hyst = LOD_HYST } = {}): string {
  const frac = (x: number, what: string) => {
    const s = x.toString();
    if (!(x > 0 && x < 1) || !/^0\.\d+$/.test(s)) throw new Error(`lod ${what} must be a plain decimal in (0, 1): ${s}`);
    return s.slice(2);
  };
  const dec = (x: number, what: string) => {
    const s = x.toString();
    if (!(x > 0) || !/^\d+(\.\d+)?$/.test(s)) throw new Error(`lod ${what} must be a plain positive decimal: ${s}`);
    return s.replace(".", "p");
  };
  if (!Number.isInteger(texel) || !Number.isInteger(minVerts) || !Number.isInteger(gen) || !Number.isInteger(ppd) || !(ppd > 0))
    throw new Error("lod gen/ppd/texel/minVerts must be integers");
  return `lod${gen}-r${frac(ratio, "ratio")}-px${dec(px, "px")}ppd${ppd}-tpp${dec(tpp, "tpp")}-tx${frac(texOnly, "texOnly")}`
    + `-d${dec(rBase, "rBase")}k${dec(diagK, "diagK")}f${frac(fraction, "fraction")}h${frac(hyst, "hyst")}-texel${texel}-min${minVerts}`;
}
export const LOD_RECIPE = lodRecipeFor();

export type LodVerdictKind = "structural" | "light" | "ineffective" | "preservation" | "gpu";
const LOD_KINDS = new Set<string>(["structural", "light", "ineffective", "preservation", "gpu"]);
/** Which class of typed refusal a lod `.failed` marker records — or null for anything else. Read through readVerdict,
 *  the ONE reader: the route (serve time) and classifyVariant (the catalog's card) both call it, so the wire and the
 *  card cannot disagree. */
export function lodVerdictKind(content: string): LodVerdictKind | null {
  const k = readVerdict(content).kind;
  return LOD_KINDS.has(k) ? k as LodVerdictKind : null;
}
/** Does this marker make the original the FINAL answer under `recipe`? A
 *  content-only class (structural, light) stamped with the running recipe —
 *  the filename binds the recipe too; the stamp is the belt to that brace. */
export function lodVerdictFinal(content: string, recipe = LOD_RECIPE): boolean {
  const kind = lodVerdictKind(content);
  return (kind === "structural" || kind === "light") && hasStamp(content, recipe);
}

export type SourceIdentity = { size: number; mtimeMs: number; sha?: string };
export type StatFn = (p: string) => SourceIdentity | null;
const digestCache = new Map<string, { key: string; sha: string }>();
export const identityIo = { bytes: 0 };
export const diskIdentity: StatFn = (p) => {
  try {
    const s = statSync(p);
    const key = `${s.size}:${s.mtimeMs}:${s.ino}:${s.ctimeMs}`;
    let hit = digestCache.get(p);
    if (hit?.key !== key) {
      const bytes = readFileSync(p);
      identityIo.bytes += bytes.length;
      hit = { key, sha: sha256Bytes(bytes) };
      digestCache.set(p, hit);
    }
    return { size: s.size, mtimeMs: s.mtimeMs, sha: hit.sha };
  } catch { return null; }
};
/** Where a VARIANT's recorded source identity lives (a verdict marker carries its own, inline). */
export const sourceSidecar = (variant: string) => `${variant}.srcid`;
export const sameIdentity = (a: SourceIdentity | null, b: SourceIdentity | null) => !!a && !!b && a.size === b.size && a.mtimeMs === b.mtimeMs
  && (a.sha == null || b.sha == null || a.sha === b.sha);
/** The marker's token for a source identity — its own line, so no reader of the verdict line ever sees it. */
export const sourceToken = (id: SourceIdentity) => `source=${id.size}:${id.mtimeMs}`;
export function parseSourceToken(content: string): SourceIdentity | null {
  const m = /(?:^|\s)source=(\d+):(\d+(?:\.\d+)?)(?:\s|$)/.exec(content);
  return m ? { size: Number(m[1]), mtimeMs: Number(m[2]) } : null;
}
/** The identity a derived file recorded: a `.failed` marker's inline token, a variant's `.srcid` sidecar. */
export function recordedSource(derived: string, read: (p: string) => string): SourceIdentity | null {
  if (derived.endsWith(".failed")) return readVerdict(read(derived)).source;
  try {
    const j = JSON.parse(read(sourceSidecar(derived)) || "null");
    return asId(j);
  } catch { return null; }
}
const readOrEmpty = (p: string) => { try { return readFileSync(p, "utf8"); } catch { return ""; } };
export function freshOver(derived: string, source: string | null,
  { read = readOrEmpty, stat = diskIdentity }: { read?: (p: string) => string; stat?: StatFn } = {}): boolean {
  if (source == null) return true;
  const cur = stat(source);
  if (!cur) return false;
  const rec = recordedSource(derived, read);
  if (rec) return sameIdentity(rec, cur);
  const d = stat(derived);
  return !!d && d.mtimeMs > cur.mtimeMs;
}
/** The source a library/store rel's variants and verdicts are ABOUT — the file the sweep hands the pump, so the route
 *  and the catalog compare against the same file the build read. null = content-addressed (store/). A GLB is built
 *  from the LIBRARY file (the /library route's OPT mirror and PATCH copy are never a build input); a VRM from the
 *  overlay if it has one, else the library (sweepLibrary walks the overlay first). */
export function variantSource(rel: string, dirs: { opt: string; library: string }): string | null {
  if (rel.startsWith("store/")) return null;
  const inside = (base: string) => { const p = join(base, rel); return p.startsWith(base) ? p : null; };
  if (rel.endsWith(".vrm")) {
    const o = inside(dirs.opt);
    if (o && existsSync(o)) return o;
  }
  return libraryDiskPath(dirs.library, rel) ?? "";
}

export type VerdictKind = LodVerdictKind | "size" | "nothing" | "unsupported" | "unsuitable" | "failure" | "unknown";
const VERDICT_KINDS = new Set<string>(["structural", "light", "ineffective", "preservation", "gpu", "size", "nothing", "unsupported", "unsuitable", "failure", "unknown"]);
const TOOL_KINDS = new Set<string>(["size", "ineffective", "preservation", "gpu", "failure"]);
export type Verdict = {
  kind: VerdictKind; reason: string; recipe: string | null; toolsDigest: string | null;
  tools: Record<string, string> | null; source: SourceIdentity | null; exit: number | null;
};
export const VERDICT_PREFIX = "[verdict] ";
/** The CLI's machine line for a refusal it just printed: kind, display reason, the recipe and the tools it ran with. */
export function verdictLine(kind: VerdictKind, reason: string, recipe: string | null): string {
  return VERDICT_PREFIX + JSON.stringify({ kind, reason, recipe, toolsDigest: currentToolsDigest(), tools: toolVersions() });
}
function asId(x: any): SourceIdentity | null {
  if (!x || !Number.isFinite(x.size) || !Number.isFinite(x.mtimeMs)) return null;
  return typeof x.sha === "string" && /^[0-9a-f]{64}$/.test(x.sha) ? { size: x.size, mtimeMs: x.mtimeMs, sha: x.sha } : { size: x.size, mtimeMs: x.mtimeMs };
}
function fromJson(j: any, exit: number | null = null): Verdict | null {
  if (!j || typeof j !== "object" || !VERDICT_KINDS.has(j.kind)) return null;
  return {
    kind: j.kind, reason: typeof j.reason === "string" && j.reason ? j.reason : "refused (no reason recorded)",
    recipe: typeof j.recipe === "string" ? j.recipe : null, toolsDigest: typeof j.toolsDigest === "string" ? j.toolsDigest : null,
    tools: j.tools && typeof j.tools === "object" ? j.tools : null, source: asId(j.source), exit: Number.isInteger(j.exit) ? j.exit : exit,
  };
}
function structuredVerdict(content: string): Verdict | null {
  const t = content.trimStart();
  if (t.startsWith("{")) { try { const j = JSON.parse(t); if (j?.v === 1) return fromJson(j); } catch { } }
  const line = content.split("\n").reverse().find((l) => l.startsWith(VERDICT_PREFIX));
  if (line) { try { return fromJson(JSON.parse(line.slice(VERDICT_PREFIX.length))); } catch { } }
  return null;
}
function textKind(content: string): VerdictKind {
  if (/\bunsupported: (skinned\/avatar asset|morph targets|animated object)/i.test(content)) return "structural";
  if (/\balready light \(\d+ verts < \d+(; textures \d+% of the full tier)?\)/i.test(content)) return "light";
  if (/\breduction ineffective \(\d+ -> \d+ verts(, permissive too)?(; textures \d+% of the full tier)?\)/i.test(content)) return "ineffective";
  if (/\bpreservation failed:/i.test(content)) return "preservation";
  if (/\bnot lighter on the GPU \(textures /i.test(content)) return "gpu";
  if (/not smaller/i.test(content)) return "size";
  if (/no convertible|nothing to/i.test(content)) return "nothing";
  if (/unsupported:/i.test(content)) return "unsupported";
  return "unknown";
}
const textReason = (raw: string): string => {
  const ls = raw.split("\n").filter((l) => !l.startsWith("source=")), line = [...ls].reverse().find((l) => /^\[optimize\]/.test(l)) ?? ls[0] ?? "";
  return line.replace(/^\[optimize\]\s*(?:lod:\s*)?/, "").replace(/\s*\(\d+ms\).*$/, "").replace(/,\s*\d+ms\)/, ")").replace(/\s+—\s+.*$/, "")
    .replace(/\s*recipe=\S+/, "").replace(/\s*tools=\S+/, "").trim() || "refused (no reason recorded)";
};
/** THE reader of a verdict, whatever its vintage. Never null: unreadable content is kind `unknown` (not final, stands
 *  as the old rule did). */
export function readVerdict(content: string): Verdict {
  const v = structuredVerdict(content);
  if (v) return v;
  return {
    kind: textKind(content), reason: textReason(content),
    recipe: /(?:^|\s)recipe=(\S+)/.exec(content)?.[1] ?? null, toolsDigest: /(?:^|\s)tools=([0-9a-f]+)(?:\s|$)/.exec(content)?.[1] ?? null,
    tools: null, source: parseSourceToken(content), exit: null,
  };
}
/** The marker the pump writes for a pass that exited `exit` with stderr `err`: the CLI's own record when it printed one,
 *  else its text read by the legacy grammar (an older or stand-in optimizer); a non-2 exit is a `failure`, stamped with
 *  THIS process's tools (the CLI printed no verdict). `source`: what the pass read (freshOver), null for a store hash. */
export function verdictMarker(err: string, exit: number, source: SourceIdentity | null, now = new Date()): string {
  const v = readVerdict(err);
  const failure = exit !== 2;
  const kind: VerdictKind = failure ? "failure" : v.kind;
  const toolsDigest = failure ? currentToolsDigest() : v.toolsDigest;
  const tools = v.tools ?? (failure ? toolVersions() : null);
  const reason = failure ? (err.trim() ? v.reason : `exit ${exit}`) : v.reason;
  const stamp = [v.recipe ? recipeStamp(v.recipe) : "", toolsDigest ? toolsStamp(toolsDigest) : ""].filter(Boolean).join(" ");
  return JSON.stringify({ v: 1, kind, reason, stamp, recipe: v.recipe, toolsDigest, tools, source, exit,
    tail: err.slice(-2000), at: now.toISOString() });
}

/** A geometry-LOD serving artifact — ANY recipe generation's, not only the
 *  current one (old generations must stay unlisted and uncatalogued too). */
export function isLodVariant(name: string): boolean {
  return /\.lod\.[a-z0-9.-]+\.glb$/i.test(name);
}

/** Where the LOD shadow of an original lives: beside it, with the RECIPE IN THE NAME as in the URL, so a recipe change
 *  never serves yesterday's reduction under today's address (the pump prunes the old generation). */
export function lodVariantPath(original: string, recipe = LOD_RECIPE): string {
  return `${original}.lod.${recipe}.glb`;
}

/** Is this verdict a refusal a different tool could overturn (the size gate, an ineffective or unpreservable reduce, the GPU
 *  gate)? A content fact (a skinned body, under the floor, no raster images) is not: it is about the file (tools-stamp.ts). */
export function toolDependent(content: string): boolean {
  return TOOL_KINDS.has(readVerdict(content).kind);
}
/** Does a `.failed` verdict still stand? A size verdict only under the current recipe; a tool-dependent one only under
 *  the current TOOLS (re-asked once, without renaming a variant URL; one with no tools stamp too); anything else stands. */
export function verdictStands(content: string, recipe = KTX2_RECIPE, tools = currentToolsDigest()): boolean {
  const v = readVerdict(content);
  if (v.kind === "size" && !hasStamp(content, recipe)) return false;
  if (TOOL_KINDS.has(v.kind) && v.toolsDigest !== tools) return false;
  return true;
}

/** Any KTX2 serving artifact: `<rel>.ktx2.glb`, `<rel>.ktx2.vrm`, `<img>.ktx2`. Reached only through the original's path +
 *  the ?ktx2=<key> negotiation; never a listing entry of its own. */
export function isKtx2Variant(name: string): boolean {
  return /\.ktx2(\.glb|\.vrm)?$/i.test(name);
}

/** Anything the opt tree holds that a client never addresses by name: a KTX2 or LOD variant, a `.failed` marker, a
 *  `.tmp`, a `.deferred` (upload.ts), a `.srcid` (freshOver). None is a listing entry: the prefetcher fetches every
 *  listed store path. */
export function isServingArtifact(name: string): boolean {
  return isKtx2Variant(name) || isLodVariant(name) || /\.(failed|tmp|deferred|srcid)$/i.test(name);
}

/** Is this store/ entry an upload, as opposed to a variant of one? The predicate every store/*.glb enumeration must use. */
export function isStoreOriginal(name: string): boolean {
  return name.endsWith(".glb") && !isKtx2Variant(name) && !isLodVariant(name);
}

/** Where the KTX2 shadow of a store original lives: beside it, `<path>.ktx2.glb`, as routes.ts resolves a flagged fetch. */
export function ktx2VariantPath(original: string): string {
  return `${original}${KTX2_SUFFIX}`;
}

/** Which shadows a store original still lacks. A standing `.failed` marker counts as present (verdictStands: an older
 *  recipe's size verdict is a question again). `exists`/`read` are injectable for tests. */
export function storeShadowsMissing(
  original: string,
  minDir: string,
  exists: (p: string) => boolean = existsSync,
  read: (p: string) => string = (p) => { try { return readFileSync(p, "utf8"); } catch { return ""; } },
): { min: boolean; ktx2: boolean; lod: boolean } {
  const min = join(minDir, basename(original));
  const k = ktx2VariantPath(original);
  const kFailed = `${k}.failed`;
  const l = lodVariantPath(original);
  const lFailed = `${l}.failed`;
  return {
    min: !exists(min) && !exists(`${min}.failed`),
    ktx2: !exists(k) && !(exists(kFailed) && verdictStands(read(kFailed))),
    lod: !exists(l) && !(exists(lFailed) && verdictStands(read(lFailed), LOD_RECIPE)),
  };
}

export type VariantState = "built" | "not-needed" | "unsupported" | "refused" | "stale" | "deferred" | "pending";
export type VariantStatus = { state: VariantState; reason: string | null };

/** How classifyVariant reads one pass. `lod`: the marker is read through lodVerdictKind — the route's own reader of the
 *  reducer's grammar, so the card and the x-eidoverse-lod header name the same verdict. `source`: the MUTABLE file the
 *  pass judges (a library model, variantSource); a variant or a marker not freshOver it is `stale` — the one rule the
 *  sweep, the pump and the route use. Store originals are content-addressed, so they pass no source. `stat` is
 *  injectable for tests (the recorded identity is read through `read`). */
export type ClassifyOpts = { lod?: boolean; source?: string | null; stat?: StatFn };

/** Classify one variant from what is on disk beside it. `recipe` is the one its size verdicts are stamped with. */
export function classifyVariant(path: string, exists: (p: string) => boolean, read: (p: string) => string, recipe?: string,
  opts: ClassifyOpts = {}): VariantStatus {
  const fresh = (p: string) => freshOver(p, opts.source ?? null, { read, stat: opts.stat });
  const failed = `${path}.failed`;
  const failedNow = exists(failed);
  if (exists(path)) {
    if (!fresh(path)) return { state: "stale", reason: "the model changed after this variant was built; the sweep rebuilds it" };
    if (failedNow && recipe !== undefined) {
      const raw = read(failed);
      if (verdictStands(raw, recipe) && fresh(failed)) return { state: "refused", reason: `rebuild refused (${readVerdict(raw).reason}); the earlier variant still serves` };
    }
    return { state: "built", reason: null };
  }
  if (failedNow) {
    const raw = read(failed);
    const verdict = readVerdict(raw), reason = verdict.reason;
    if (recipe !== undefined && !verdictStands(raw, recipe)) return { state: "stale", reason };
    if (!fresh(failed)) return { state: "stale", reason: `the model changed after this verdict: ${reason}` };
    if (opts.lod) {
      switch (verdict.kind) {
        case "structural": return { state: "unsupported", reason: reason.replace(/^unsupported:\s*/i, "") };
        case "light": return { state: "not-needed", reason };
        default: return { state: "refused", reason };
      }
    }
    switch (verdict.kind) {
      case "nothing": return { state: "not-needed", reason };
      case "structural": case "unsupported": return { state: "unsupported", reason: reason.replace(/^unsupported:\s*/i, "") };
      default: return { state: "refused", reason };
    }
  }
  if (exists(`${path}.deferred`)) return { state: "deferred", reason: read(`${path}.deferred`).trim().slice(0, 200) || null };
  return { state: "pending", reason: null };
}

/** Every optimization's status for one store/library original. `source` is the mutable file the passes judge (the
 *  LIBRARY model — the one the sweep builds from and compares against); omit it for a content-addressed store upload. */
export function variantStatus(
  original: string,
  minDir: string,
  { exists = existsSync, read = (p: string) => { try { return readFileSync(p, "utf8"); } catch { return ""; } },
    simplifyOf = lodSimplifyOf, source = null, stat }: {
    exists?: (p: string) => boolean; read?: (p: string) => string; simplifyOf?: (p: string) => string | null;
    source?: string | null; stat?: StatFn;
  } = {},
): { min: VariantStatus; ktx2: VariantStatus; lod: VariantStatus } {
  const lodPath = lodVariantPath(original);
  let lod = classifyVariant(lodPath, exists, read, LOD_RECIPE, { lod: true, source, stat });
  if (lod.state === "built" && simplifyOf(lodPath) === "permissive") lod = { state: "built", reason: "permissive: collapsed across UV seams" };
  return {
    min: classifyVariant(join(minDir, basename(original)), exists, read),
    ktx2: classifyVariant(ktx2VariantPath(original), exists, read, KTX2_RECIPE, { source, stat }),
    lod,
  };
}

const simplifyCache = new Map<string, { key: string; v: string | null }>();
/** asset.extras.simplify of a LOD variant, read from the GLB's JSON chunk only (the catalog asks per card); cached on
 *  (size, mtime). null = absent or unreadable. */
export function lodSimplifyOf(path: string): string | null {
  try {
    const st = statSync(path), key = `${st.size}:${st.mtimeMs}`, hit = simplifyCache.get(path);
    if (hit?.key === key) return hit.v;
    const fd = openSync(path, "r");
    try {
      const head = Buffer.alloc(20); readSync(fd, head, 0, 20, 0);
      let v: string | null = null;
      if (head.readUInt32LE(0) === 0x46546c67 && head.readUInt32LE(16) === 0x4e4f534a) {   // 'glTF', chunk 0 = 'JSON'
        const len = head.readUInt32LE(12), json = Buffer.alloc(len); readSync(fd, json, 0, len, 20);
        const x = JSON.parse(json.toString("utf8"))?.asset?.extras?.simplify; v = typeof x === "string" ? x : null;
      }
      simplifyCache.set(path, { key, v }); return v;
    } finally { closeSync(fd); }
  } catch { return null; }
}

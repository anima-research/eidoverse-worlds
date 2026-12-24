import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, statSync, statfsSync, rmSync, unlinkSync } from "node:fs";
import { addressOf } from "./peer.ts";
import { bearerOf, principalStillHolds } from "./caller.ts";
import { join, basename, dirname, relative } from "node:path";
import { JOIN_TOKEN, UPLOAD_CAP, IMAGE_CAP, ROOT, OPT_DIR, PATCH_DIR, STORE_MIN, LIBRARY_DIR, SKIP_OPT_SWEEP, OPT_MEM_BUDGET_MB, OPT_COST_FACTOR, optChildTimeoutMs, optStopGraceMs } from "./config.ts";
import { isStoreOriginal, ktx2VariantPath, lodVariantPath, storeShadowsMissing, verdictStands, freshOver, diskIdentity, sourceSidecar, recordedSource, sameIdentity, verdictMarker, readVerdict, KTX2_RECIPE, LOD_RECIPE } from "./store-variants.ts";
import { worldCaller } from "./auth.ts";
import { worlds } from "./world.ts";
import { atomicWrite } from "./fsutil.ts";
import { storeNew, mkdirDurable, replaceDurable, syncFile, syncDir } from "./durable.ts";
import { ingestHeightmap } from "./heightmap.ts";
import { readCappedBytes } from "./request-body.ts";
import { checkFile } from "./buildcheck-queue.ts";
import { pdfText, PdfUnreadable } from "./pdf-text.ts";
import { bookOfDocument, nameOfDocument } from "../shared/book.js";
import { envNumber } from "./limits.ts";
import { sha256Bytes } from "../shared/protocol/hash.js";
import { avatarDefs } from "./defs.ts";
import { resolveLibFile } from "./libfile.ts";
import { bodyProfileForAvatarPath } from "./vrmheight.ts";
import { bodyTagsFromGltf } from "../shared/bodytags.js";
import { ipBucketKey } from "./clientlog.ts";
import { disposable } from "./disposable.ts";

type UploadSrv = { requestIP(req: Request): { address: string } | null };

/** Uploads a minute for one uploader: the identity an upload stands on (a person's sign-in, an agent's bearer), or, when
 *  it proves none (an open server's anonymous upload, the door key everyone shares), the address it comes from. */
export const UPLOADS_PER_MINUTE = 30;
const uploadWin = new Map<string, { t: number; n: number }>();
/** What the store may take. perDayBytes (UPLOAD_MB_PER_DAY, default 2000): the bytes one uploader may store in a day
 *  (refusals and bytes already stored are free), twenty uploads at the 100 MB cap, far past a busy builder's day. minFreeBytes (UPLOAD_MIN_FREE_MB, default 2048): uploads stop
 *  while the store's disk has less free than this, so world logs keep room to grow. 0 turns either off. */
export const uploadBudget = {
  perDayBytes: envNumber("UPLOAD_MB_PER_DAY", 2000) * 1_000_000,
  minFreeBytes: envNumber("UPLOAD_MIN_FREE_MB", 2048) * 1_000_000,
};
const DAY_MS = 86_400_000;
const uploadDay = new Map<string, { t: number; bytes: number }>();
/** The number of free bytes on the store's disk, or null when it can't be read. */
export const storeDisk = {
  free(): number | null {
    try { mkdirSync(OPT_DIR, { recursive: true }); const f = statfsSync(OPT_DIR); return Number(f.bavail) * Number(f.bsize); } catch { return null; }
  },
};
/** Whether storing `need` more bytes would take the store's disk under UPLOAD_MIN_FREE_MB (false when that is off or unknown). */
export function diskNearlyFull(need = 0): boolean {
  if (uploadBudget.minFreeBytes <= 0) return false;
  const free = storeDisk.free(); return free !== null && free - need < uploadBudget.minFreeBytes;
}
function pruneWindows(now: number) {
  if (uploadWin.size > 10_000) for (const [k, w] of uploadWin) if (now - w.t >= 60_000) uploadWin.delete(k);
  if (uploadDay.size > 10_000) for (const [k, w] of uploadDay) if (now - w.t >= DAY_MS) uploadDay.delete(k);
}
let tripoImportBusy = false;

// ---- store optimization -----------------------------------------------------
// Every uploaded GLB gets a draco+webp shadow in store-min/, a KTX2 variant and a geometry LOD beside the original
// (store-variants.ts), each built by a subprocess: draco encoding is CPU-seconds of synchronous wasm that would freeze pose
// relay for every world. One file at a time; the server never waits on it.
type OptItem = { src: string; dest: string; mode?: "--ktx2" | "--ktx2-vrm" | "--ktx2-img" | "--lod"; force?: boolean };
const optQueue: OptItem[] = [];
let optRunning = false;
let ktx2Skip = false;
let lodEncoderWarned = false;
function pruneOldLodGenerations(src: string, dest: string) {
  const base = basename(src), dir = dirname(dest);
  const keep = new Set([dest, `${dest}.failed`, `${dest}.deferred`, `${dest}.srcid`]);
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (f.startsWith(`${base}.lod.`) && /\.glb(\.failed|\.deferred|\.srcid)?$/.test(f) && !keep.has(p))
      try { rmSync(p); } catch { }
  }
}

const optDeferred = new Set<string>();
if (process.env.OPT_CMD) console.warn(`[optimize] OPT_CMD=${process.env.OPT_CMD} — a stand-in optimizer is in charge of every variant this boot`);
export function optStatus() {
  return { budgetMB: OPT_MEM_BUDGET_MB, queued: optQueue.length, running: optRunning, deferred: optDeferred.size };
}
function undefer(dest: string) {
  optDeferred.delete(dest);
  if (existsSync(`${dest}.deferred`)) try { rmSync(`${dest}.deferred`); } catch { }
}
function defer(dest: string, why: string) {
  optDeferred.add(dest);
  try { mkdirSync(dirname(dest), { recursive: true }); writeFileSync(`${dest}.deferred`, why); } catch { }
  console.log(`[optimize] deferred ${basename(dest)} — ${why}`);
}
export function queueOptimize(absPath: string) {
  let pushed = false;
  if (!optQueue.some((q) => q.src === absPath && !q.mode)) {
    optQueue.push({ src: absPath, dest: join(STORE_MIN, basename(absPath)) });
    pushed = true;
  }
  if (ktx2Skip) undefer(ktx2VariantPath(absPath));
  else if (!optQueue.some((q) => q.src === absPath && q.mode === "--ktx2")) {
    optQueue.push({ src: absPath, dest: ktx2VariantPath(absPath), mode: "--ktx2" });
    pushed = true;
  }
  if (!optQueue.some((q) => q.src === absPath && q.mode === "--lod")) {
    optQueue.push({ src: absPath, dest: lodVariantPath(absPath), mode: "--lod" });
    pushed = true;
  }
  if (pushed) pumpOptimize();
}
const lastRebuild = new Map<string, number>();
/** Rebuild one placeable object's KTX2 + LOD variants on request (a Build card's rebuild button, POST /rebuild).
 *  `rel` is the catalog path: `eidoverse/assets/models/<f>.glb` (source in the library, variants in the OPT mirror —
 *  the boot sweep's layout) or `store/<hash>.glb`. Its verdict markers (.failed, .deferred) are cleared so a refusal
 *  is asked again, and the passes are FORCED: a built variant keeps serving until the new one lands over it
 *  (optimize.ts writes atomically). null = not a rebuildable object. */
export function rebuildAsset(rel: string): { queued: string[]; cooldownS?: number; busy?: boolean } | null {
  if (!/^(eidoverse\/assets\/models\/[^/]+|store\/[^/]+)\.glb$/.test(rel) || rel.includes("..")) return null;
  const store = rel.startsWith("store/");
  const src = store ? join(OPT_DIR, rel) : join(LIBRARY_DIR, rel);
  if (!isStoreOriginal(basename(rel))) return null;
  if (!existsSync(src)) return null;
  const dests = store
    ? { "--ktx2": ktx2VariantPath(src), "--lod": lodVariantPath(src) }
    : { "--ktx2": join(OPT_DIR, ktx2VariantPath(rel)), "--lod": join(OPT_DIR, lodVariantPath(rel)) };
  const cool = envNumber("REBUILD_COOLDOWN_MS", 600_000), last = lastRebuild.get(src) ?? -Infinity;
  if (cool > 0 && Date.now() - last < cool) return { queued: [], cooldownS: Math.ceil((cool - (Date.now() - last)) / 1000) };
  const cap = envNumber("REBUILD_WAIT_CAP", 4);
  const waitingForced = optQueue.filter((q) => q.force).length;
  const adds = (Object.keys(dests) as NonNullable<OptItem["mode"]>[])
    .filter((mode) => !(mode === "--ktx2" && ktx2Skip) && !optQueue.some((q) => q.src === src && q.mode === mode && q.force)).length;
  if (cap > 0 && waitingForced > 0 && waitingForced + adds > cap) return { queued: [], busy: true };
  const queued: string[] = [];
  for (const [mode, dest] of Object.entries(dests) as [NonNullable<OptItem["mode"]>, string][]) {
    if (mode === "--ktx2" && ktx2Skip) { undefer(dest); continue; }
    for (const m of [`${dest}.failed`, `${dest}.deferred`]) if (existsSync(m)) try { rmSync(m); } catch { }
    optDeferred.delete(dest);
    const waiting = optQueue.find((q) => q.src === src && q.mode === mode);
    if (waiting) waiting.force = true; else optQueue.push({ src, dest, mode, force: true });
    queued.push(mode.slice(2));
  }
  if (queued.length) { lastRebuild.set(src, Date.now()); pumpOptimize(); }
  return { queued };
}
// a child's stderr up to EOF, or up to graceMs once asked: a grandchild that inherited the pipe holds EOF off forever
const STDERR_GRACE_MS = 2000;
function drain(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader(), dec = new TextDecoder(); let text = "";
  const eof = (async () => { for (let r; !(r = await reader.read()).done;) text += dec.decode(r.value, { stream: true }); })().catch(() => {});
  return async (graceMs: number) => {
    let t: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([eof, new Promise((r) => { t = setTimeout(r, graceMs); })]); clearTimeout(t);
    reader.cancel().catch(() => {}); return text;
  };
}
let optPump: Promise<void> = Promise.resolve();
/** Resolves when the pump has drained (a harness awaits this; the server never does). */
export const optIdle = () => optPump;
async function pumpOptimize() {
  if (optRunning) return;
  optRunning = true;
  let done!: () => void; optPump = new Promise<void>((r) => { done = r; });
  try {
    while (optQueue.length) {
      const next = optQueue.findIndex((q) => !q.force);
      const { src, dest, mode, force } = optQueue.splice(next < 0 ? 0 : next, 1)[0];
      const base = basename(src);
      const failed = `${dest}.failed`;
      const source = !mode || dirname(src) === join(OPT_DIR, "store") ? null : src;
      const refused = existsSync(failed)
        && (!mode || verdictStands(readFileSync(failed, "utf8"), mode === "--lod" ? LOD_RECIPE : KTX2_RECIPE))
        && freshOver(failed, source);
      if (!existsSync(src) || (refused && !force)) continue;
      if (!force && existsSync(dest) && freshOver(dest, source)) { undefer(dest); continue; }
      const srcId = source ? diskIdentity(source) : null;
      const estMB = Math.ceil(Bun.file(src).size * OPT_COST_FACTOR / 1_000_000);
      if (OPT_MEM_BUDGET_MB && estMB > OPT_MEM_BUDGET_MB) { defer(dest, `estimated ${estMB}MB > budget ${OPT_MEM_BUDGET_MB}MB`); continue; }
      mkdirSync(dirname(dest), { recursive: true });
      // process.execPath = the running bun binary (PATH under systemd has no bun). The memory cap is the unit's cgroup, with
      // the child as the kernel's first pick (docs/research/service-hardening.md); the wrapper's 126 and 127 are no verdict.
      const linux = process.platform === "linux";
      // OPT_CMD: a harness may own the child (test/server/optimize-pump-test.ts) — the real optimizer otherwise (logged at boot)
      // a .js/.ts OPT_CMD runs under this bun: a shebang script is no executable on Windows (EFTYPE)
      const opt = process.env.OPT_CMD, viaBun = !!opt && /\.(m?js|ts)$/.test(opt);
      const cmd = [...(opt && !viaBun ? [opt] : [process.execPath, "run", opt || join(ROOT, "server", "optimize.ts")]), ...(mode ? [mode] : []), src, dest];
      let proc: ReturnType<typeof Bun.spawn>;
      try {
        proc = Bun.spawn(disposable(cmd), { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, OPT_PARENT_PIPE: "1" } });
      } catch (e) {
        console.error(`[optimize] cannot spawn the optimizer (${String(e).split("\n")[0]}) — nothing marked`);
        optQueue.length = 0; break;
      }
      const stderr = drain(proc.stderr as ReadableStream<Uint8Array>), limitMs = optChildTimeoutMs();
      let timedOut = false;
      // the stop at the child timeout: closing the pipe asks the optimizer to end its encoder and exit (optimize.ts
      // OPT_PARENT_PIPE); SIGKILL follows if it hasn't exited after OPT_STOP_GRACE_MS (config.ts)
      let hard: ReturnType<typeof setTimeout> | null = null;
      const killer = limitMs > 0 ? setTimeout(() => {
        timedOut = true;
        try { (proc.stdin as { end(): void }).end(); } catch { }
        const grace = optStopGraceMs();
        if (grace === 0) proc.kill("SIGKILL"); else hard = setTimeout(() => proc.kill("SIGKILL"), grace);
      }, limitMs) : null;
      const code = await proc.exited; if (killer) clearTimeout(killer); if (hard) clearTimeout(hard);
      // a pass that finished inside its stop grace (exit 0, its output written) is a success: the bookkeeping below runs
      if (timedOut && !(code === 0 && existsSync(dest))) { await stderr(STDERR_GRACE_MS); defer(dest, `no answer in ${Math.round(limitMs / 1000)}s — killed (OPT_CHILD_TIMEOUT_MS)`); continue; }
      if (code === 0 && existsSync(dest)) {
        if (srcId) try { writeFileSync(sourceSidecar(dest), JSON.stringify(srcId)); } catch { }
        else if (existsSync(sourceSidecar(dest))) try { rmSync(sourceSidecar(dest)); } catch { }
      }
      const err = (await stderr(STDERR_GRACE_MS)).trim();
      if (linux && (code === 126 || code === 127)) {
        console.error(`[optimize] the optimizer could not start (exit ${code}: ${err.split("\n").pop() || "sh"}) — nothing marked`);
        optQueue.length = 0; break;
      }
      // killed, or 137: its encoder was (optimize.ts EncoderKilledError); either is the box's memory, not the item's verdict
      if (linux && (proc.signalCode || code >= 128)) {
        defer(dest, `child died (${proc.signalCode ?? `exit ${code}`})`);
        continue;
      }
      if (code === 0) {
        undefer(dest);
        if (existsSync(failed)) try { rmSync(failed); } catch { }
        if (mode === "--lod") pruneOldLodGenerations(src, dest);
        const ratio = (Bun.file(src).size / Math.max(1, Bun.file(dest).size)).toFixed(1);
        console.log(mode ? `[ktx2] ${base} → ${basename(dest)} (${ratio}x)` : `[store] optimized ${base} (${ratio}x)`);
      } else if (code === 2) {
        writeFileSync(failed, verdictMarker(err, 2, srcId)); undefer(dest);
        try {
          if (srcId && existsSync(dest)) {
            const rec = recordedSource(dest, (p) => readFileSync(p, "utf8"));
            if (rec ? !sameIdentity(rec, srcId) : statSync(dest).mtimeMs < srcId.mtimeMs) {
              rmSync(dest); try { rmSync(sourceSidecar(dest)); } catch { }
              console.log(`[${mode ? "ktx2" : "store"}] ${base} — removed ${basename(dest)}: built from another version of its source, and the re-measure refused`);
            }
          }
        } catch { }
        if (mode === "--lod") pruneOldLodGenerations(src, dest);
        console.log(mode ? `[ktx2] ${base} — no variant (${readVerdict(err).kind}: ${readVerdict(err).reason})`
          : `[store] ${base} already lean — serving original`);
      } else if (code === 4) {
        console.error(`[${mode ? "ktx2" : "store"}] ${base} REFUSED — optimized output failed its image check, `
          + `serving the original: ${err.split("\n").filter((l) => l.includes("declares")).join(" | ") || err.split("\n").pop()}`);
      } else if (code === 3 && mode === "--lod") {
        undefer(dest);
        if (!lodEncoderWarned) { console.log("[lod] no KTX2 encoder — textured objects keep their originals until one lands (docs/operator/KTX2-ENCODER.md)"); lodEncoderWarned = true; }
      } else if (code === 3 && mode) {
        undefer(dest);
        console.log("[ktx2] no encoder — set KTX2_TOKTX or put toktx/ktx on PATH (docs/operator/KTX2-ENCODER.md); variants skipped this boot");
        ktx2Skip = true;
        for (let i = optQueue.length - 1; i >= 0; i--) if (optQueue[i].mode && optQueue[i].mode !== "--lod") { undefer(optQueue[i].dest); optQueue.splice(i, 1); }
      } else if (code === 6) {   // optimize.ts OPT_PARENT_PIPE: its pipe closed, so it stopped; a stop is no verdict
        console.error(`[${mode ? "ktx2" : "store"}] ${base}: the pass stopped (its pipe closed) — nothing marked`);
      } else if (code === 5 && mode) {
        console.error(`[ktx2] ${base} REFUSED — partial conversion, serving the original: ${err.split("\n").pop() ?? `exit ${code}`}`);
      } else {
        const envFail = /cannot find module|cannot resolve|error: script not found/i.test(err);
        if (!envFail) { writeFileSync(failed, verdictMarker(err, code, srcId)); undefer(dest); }
        console.error(`[${mode ? "ktx2" : "store"}] optimize ${envFail ? "unavailable (deps?)" : `FAILED ${base}`}: ${err.split("\n")[0] || `exit ${code}`}`);
        if (envFail) { optQueue.length = 0; break; }
      }
    }
  } finally { optRunning = false; done(); }
}
/** The store's boot sweep: every original missing a shadow is queued (deferred so boot serves worlds first;
 *  SKIP_OPT_SWEEP in config.ts). Named so a harness can drive it. */
export function sweepStore() {
  if (SKIP_OPT_SWEEP) return;
  const dir = join(OPT_DIR, "store");
  if (!existsSync(dir)) return;
  const pending = readdirSync(dir).filter((f) => {
    if (!isStoreOriginal(f)) return false;
    const m = storeShadowsMissing(join(dir, f), STORE_MIN);
    return m.min || m.ktx2 || m.lod;
  });
  if (!pending.length) return;
  console.log(`[store] boot sweep: ${pending.length} upload(s) missing a shadow queued`);
  for (const f of pending) queueOptimize(join(dir, f));
}
setTimeout(sweepStore, 5000).unref?.();
/** The library sweep: variants at OPT_DIR/<rel>.ktx2.glb / .ktx2.vrm / .ktx2 and LODs, served only on ?ktx2=<key> (routes.ts,
 *  shared/ktx2.js). Path-preserving (basenames collide across library rels), through the same serial pump. VRMs get --ktx2-vrm
 *  only (textures swapped, the rest byte-preserved). Avatars come from the overlay first, then the library, as serving does. */
export function sweepLibrary() {
  if (SKIP_OPT_SWEEP) return;
  if (ktx2Skip) return;
  const items: OptItem[] = [];
  const seen = new Set<string>();
  const walk = (base: string, dir: string, exts: string[], mode: OptItem["mode"]) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { walk(base, p, exts, mode); continue; }
      const ext = exts.find((x) => e.name.toLowerCase().endsWith(x));
      if (!ext) continue;
      if (e.name.endsWith(`.ktx2${ext}`)) continue;
      const rel = relative(base, p);
      if (seen.has(`${mode}:${rel}`)) continue;
      seen.add(`${mode}:${rel}`);
      const dest = join(OPT_DIR, mode === "--ktx2-img" ? `${rel}.ktx2` : mode === "--lod" ? lodVariantPath(rel) : `${rel}.ktx2${ext}`);
      if (existsSync(`${dest}.failed`) && verdictStands(readFileSync(`${dest}.failed`, "utf8"), mode === "--lod" ? LOD_RECIPE : KTX2_RECIPE)
        && freshOver(`${dest}.failed`, p)) continue;
      if (existsSync(dest) && freshOver(dest, p)) continue;
      if (optQueue.some((q) => q.src === p && q.mode === mode)) continue;
      items.push({ src: p, dest, mode });
    }
  };
  walk(LIBRARY_DIR, join(LIBRARY_DIR, "eidoverse", "assets", "models"), [".glb"], "--ktx2");
  walk(LIBRARY_DIR, join(LIBRARY_DIR, "eidoverse", "assets", "models"), [".glb"], "--lod");
  walk(OPT_DIR, join(OPT_DIR, "eidoverse", "assets", "vrms"), [".vrm"], "--ktx2-vrm");
  walk(LIBRARY_DIR, join(LIBRARY_DIR, "eidoverse", "assets", "vrms"), [".vrm"], "--ktx2-vrm");
  walk(LIBRARY_DIR, join(LIBRARY_DIR, "eidoverse", "assets", "grass"), [".png"], "--ktx2-img");
  walk(LIBRARY_DIR, join(LIBRARY_DIR, "eidoverse", "assets", "sky"), [".png", ".jpg", ".jpeg"], "--ktx2-img");
  walk(LIBRARY_DIR, join(LIBRARY_DIR, "eidoverse", "assets", "particle_textures"), [".png"], "--ktx2-img");
  if (!items.length) return;
  console.log(`[ktx2] boot sweep: ${items.length} library asset(s) queued for variants`);
  optQueue.push(...items);
  pumpOptimize();
}
setTimeout(sweepLibrary, 15_000).unref?.();

/** Which image container these bytes are, by magic — the three the picture
 *  allow-list admits. `null` for anything else (a GLB, a script, a renamed
 *  GIF): the name someone typed is not evidence. */
export function sniffImage(b: Uint8Array): "png" | "jpg" | "webp" | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
    && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
    && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "webp";
  return null;
}

/** The most pixels an uploaded image may have on a side. */
export const MAX_IMAGE_PX = 8192;
/** Why an upload's image is refused for its size: past MAX_IMAGE_PX on a side, or a size its header doesn't give: the cap
 *  holds only if every image's size is known. */
export function imageSizeRefusal(b: Uint8Array, kind: "png" | "jpg" | "webp"): { status: number; why: string } | null {
  const dims = imageDims(b, kind);
  if (!dims) return { status: 415, why: `this ${kind === "jpg" ? "JPEG" : kind.toUpperCase()}'s header doesn't say its pixel size, so it can't be checked against the ${MAX_IMAGE_PX}-px cap; sending these bytes again won't change that. Upload a copy whose header gives its size: any encoder writes one (a PNG always has it), so re-encode it with whatever made it, or a library such as sharp or Pillow` };
  if (Math.max(dims[0], dims[1]) > MAX_IMAGE_PX) return { status: 413, why: `image is ${dims[0]}×${dims[1]} px; at most ${MAX_IMAGE_PX} on a side (viewers draw it at 2048)` };
  return null;
}
/** An image's pixel size from its header (PNG IHDR, JPEG SOFn, WebP VP8/VP8L/VP8X), or null when it can't be read. A zero
 *  on either side (a 0×0 WebP, a JPEG whose SOF defers its height) is no size either. */
export function imageDims(b: Uint8Array, kind: "png" | "jpg" | "webp"): [number, number] | null {
  const d = headerDims(b, kind);
  return d && d[0] > 0 && d[1] > 0 ? d : null;
}
function headerDims(b: Uint8Array, kind: "png" | "jpg" | "webp"): [number, number] | null {
  const u16 = (i: number) => (b[i] << 8) | b[i + 1], u32 = (i: number) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
  const le16 = (i: number) => b[i] | (b[i + 1] << 8), le24 = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  try {
    if (kind === "png") return b.length >= 24 ? [u32(16), u32(20)] : null;
    if (kind === "jpg") { let i = 2; while (i + 9 < b.length) { if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1];
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [u16(i + 7), u16(i + 5)];
        if (m === 0xff) { i++; continue; }   // a fill byte (any number may pad a marker): the marker is the byte after the last
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } i += 2 + u16(i + 2); } return null; }
    if (kind === "webp" && b.length >= 30) { const c = String.fromCharCode(b[12], b[13], b[14], b[15]);
      if (c === "VP8X") return [1 + le24(24), 1 + le24(27)];
      if (c === "VP8 ") return [le16(26) & 0x3fff, le16(28) & 0x3fff];
      if (c === "VP8L") { const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24); return [1 + (v & 0x3fff), 1 + ((v >> 14) & 0x3fff)]; } }
  } catch { }
  return null;
}
/** Which audio container these bytes are, by magic — the five the sound
 *  allow-list admits. `null` for anything else: the name is not evidence. */
export function sniffAudio(b: Uint8Array): "mp3" | "ogg" | "wav" | "webm" | "m4a" | null {
  const tag = (off: number, s: string) => b.length >= off + s.length && [...s].every((ch, i) => b[off + i] === ch.charCodeAt(0));
  if (tag(0, "ID3")) return "mp3";
  if (b.length >= 3 && b[0] === 0xff && (b[1] & 0xe6) === 0xe2 && (b[2] & 0xf0) !== 0xf0) return "mp3";
  if (tag(0, "OggS")) return "ogg";
  if (tag(0, "RIFF") && tag(8, "WAVE")) return "wav";
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "webm";
  if (tag(4, "ftyp")) return "m4a";
  return null;
}
/** Whether these bytes are a PDF, by magic: "%PDF-" within the first 1024 bytes, where pdf.js looks for it. */
export function sniffPdf(b: Uint8Array): boolean {
  return new TextDecoder("latin1").decode(b.subarray(0, 1024)).includes("%PDF-");
}


export const SCRIPT_MOVED = "not stored: /upload?as=script went with the old protocol. Send the source as the world's upload {text} request (an agent: act {verb: \"upload\", args: {text}}); its reply's src goes in set {id, component: \"script:<name>\", value: {src, …}} (docs/guide/SCRIPTS.md)";

/** A stored PDF read, and the answer to whoever sent it: the book it makes. One that can't be read is taken off the disk again and costs nothing;
 *  not `fresh`, it was here before, and somebody's book may show it. */
async function bookFrom(rel: string, hash: string, { file, by, mb, fresh, refund }: { file: string | null; by: string; mb: string; fresh: boolean; refund: () => void }): Promise<Response> {
  const at = join(OPT_DIR, rel); let read;
  try { read = await pdfText(at); }
  catch (err) {
    if (fresh) { try { unlinkSync(at); } catch { } refund(); }
    return new Response(`${fresh ? "not stored: " : ""}${(err as Error)?.message ?? err}`, { status: err instanceof PdfUnreadable ? 422 : 503 });
  }
  const { pages, size, title } = read, name = (file ?? "").replace(/\.[a-z0-9]+$/i, "").replace(/[^a-zA-Z0-9 _-]/g, "").slice(0, 64).trim(), mp = join(OPT_DIR, "store", "pdfs", "manifest.json");
  let man: Record<string, { name?: string; by: string; ts: number }> = {};
  try { if (existsSync(mp)) man = JSON.parse(readFileSync(mp, "utf8")); } catch { }
  if (!man[hash]) man[hash] = { ...(name ? { name } : {}), by, ts: Date.now() }; else if (!man[hash].name && name) man[hash].name = name;
  atomicWrite(mp, JSON.stringify(man));
  console.log(`[upload] pdf ${rel}${name ? ` ("${name}")` : ""} (${mb}MB) by ${by}`);
  return new Response(JSON.stringify({ path: rel, pages, size, label: nameOfDocument(title, file), book: bookOfDocument({ path: rel, pages, size }), text: `/pdf?lib=${encodeURIComponent(rel)}` }), { headers: { "content-type": "application/json" } });
}

// made out here: what is made in uploadBy keeps its whole body in memory for as long as it waits
const refundTo = (who: string, n: number) => () => { const d = uploadDay.get(who); if (d) d.bytes = Math.max(0, d.bytes - n); };
const readLater = (...a: Parameters<typeof bookFrom>) => () => bookFrom(...a);

const warnedQuery = new Set<string>();
let inFlight = 0;
export async function handleUpload(req: Request, url: URL, srv: UploadSrv, opts?: { importScript?: string }): Promise<Response> {
  const stated = Number(req.headers.get("content-length")), holds = stated > 0 ? Math.min(stated, UPLOAD_CAP) : UPLOAD_CAP;
  if (inFlight > 0 && inFlight + holds > 2 * UPLOAD_CAP)
    return new Response("busy: other uploads are being read; try again in a few seconds", { status: 503, headers: { "retry-after": "5" } });
  inFlight += holds;
  let r: Response, rest: (() => Promise<Response>) | null = null;
  try { r = await uploadBy(req, url, srv, opts, (f) => { rest = f; }); } finally { inFlight -= holds; }
  if (rest) r = await (rest as () => Promise<Response>)();
  if (url.searchParams.has("token") && !bearerOf(req)) {
    const ip = addressOf(req, srv);
    if (!warnedQuery.has(ip) && warnedQuery.size < 1024) { warnedQuery.add(ip); console.warn(`[upload] ?token= is deprecated; send Authorization: Bearer (from ${ip})`); }
    try { r.headers.set("Deprecation", "@1793664000"); } catch { /* an immutable response keeps its headers */ }
  }
  return r;
}
const UPLOAD_CALLER_POLICY = {
  allowSession: true,
  sessionScopes: ["worlds:join"],
  allowAgentToken: true,
  allowAid1: true,
  aid1Kind: "any" as const,
  allowJoinToken: true,
  allowQueryToken: true,
};
/** `later`: what is left to do when the bytes are stored and no longer held, if that takes a while; its answer is the upload's. */
async function uploadBy(req: Request, url: URL, srv: UploadSrv, opts: { importScript?: string } | undefined, later: (f: () => Promise<Response>) => void): Promise<Response> {
  const resolveUploadCaller = () => worldCaller({ req, url }, UPLOAD_CALLER_POLICY);
  const first = resolveUploadCaller(), stoodOn = first.principal;
  if (JOIN_TOKEN && !stoodOn)
    return new Response("sign in, or bring the door key (token required)", { status: 401 });
  const upAgent = first.enrolledAgent ?? first.aid1?.slug ?? null;
  const upPerson = first.session?.name ?? null;
  const upBy = (upPerson ?? url.searchParams.get("by") ?? upAgent ?? "?").slice(0, 64);
  const uploader = stoodOn && stoodOn !== "key" && !first.key ? stoodOn : `address:${ipBucketKey(addressOf(req, srv))}`;
  const confirmRefusal = (after: string) => new Response(
    stoodOn!.startsWith("person:")
      ? `not stored: your sign-in ended ${after} (sign in again and resend)`
      : `not stored: the bearer this upload came with could not be confirmed ${after} (revoked, expired, or the registry unreadable); renew it and resend`,
    { status: 401 },
  );
  pruneWindows(Date.now());
  const u = uploadWin.get(uploader) ?? { t: 0, n: 0 };
  if (Date.now() - u.t >= 60_000) { u.t = Date.now(); u.n = 0; }
  u.n++; uploadWin.set(uploader, u);
  if (u.n > UPLOADS_PER_MINUTE) {
    const wait = Math.max(1, Math.ceil((60_000 - (Date.now() - u.t)) / 1000));
    return new Response(`upload rate limit (${UPLOADS_PER_MINUTE} uploads a minute); try again in ${wait}s`, { status: 429, headers: { "retry-after": String(wait) } });
  }
  const stated = Math.max(0, Math.min(Number(req.headers.get("content-length")) || 0, UPLOAD_CAP));
  const diskFull = () => new Response("the server's disk is nearly full, so uploads are paused; ask whoever runs this server", { status: 507 });
  if (diskNearlyFull(stated)) return diskFull();
  const day = uploadDay.get(uploader) ?? { t: Date.now(), bytes: 0 }; uploadDay.set(uploader, day);
  if (Date.now() - day.t >= DAY_MS) { day.t = Date.now(); day.bytes = 0; }
  const dayRefused = () => { const wait = Math.max(1, Math.ceil((DAY_MS - (Date.now() - day.t)) / 1000));
    return new Response(`upload limit (${Math.round(uploadBudget.perDayBytes / 1e6)} MB a day) reached; try again in ${Math.ceil(wait / 3600)}h`, { status: 429, headers: { "retry-after": String(wait) } }); };
  if (uploadBudget.perDayBytes > 0 && day.bytes + stated > uploadBudget.perDayBytes) return dayRefused();
  const body = await readCappedBytes(req, UPLOAD_CAP);
  if (body === null) return new Response(`too large (${UPLOAD_CAP / 1e6}MB cap)`, { status: 413 });
  if (uploadBudget.perDayBytes > 0 && day.bytes + body.length > uploadBudget.perDayBytes) return dayRefused();
  if (diskNearlyFull(body.length)) return diskFull();
  const charge = () => { day.bytes += body.length; uploadDay.set(uploader, day); };
  if (stoodOn && !principalStillHolds(first, resolveUploadCaller()))
    return confirmRefusal("after the read");
  if (url.searchParams.get("as") === "script") return new Response(SCRIPT_MOVED, { status: 415 });
  if (url.searchParams.get("as") === "image") {
    if (body.length > IMAGE_CAP) return new Response(`image too large (${IMAGE_CAP / 1e6}MB cap)`, { status: 413 });
    const kind = sniffImage(body);
    if (!kind) return new Response("not a PNG, JPEG or WebP image (judged by content, not by name)", { status: 415 });
    { const no = imageSizeRefusal(body, kind); if (no) return new Response(no.why, { status: no.status }); }
    const ihash = sha256Bytes(body).slice(0, 16);
    const idir = join(OPT_DIR, "store", "images");
    mkdirDurable(idir);
    const irel = `store/images/${ihash}.${kind}`;
    if (storeNew(join(OPT_DIR, irel), body)) charge();
    const iname = (url.searchParams.get("name") ?? "").replace(/\.[a-z0-9]+$/i, "").replace(/[^a-zA-Z0-9 _-]/g, "").slice(0, 64).trim();
    {
      const mp = join(idir, "manifest.json");
      let man: Record<string, { name?: string; by: string; ts: number }> = {};
      try { if (existsSync(mp)) man = JSON.parse(readFileSync(mp, "utf8")); } catch { }
      const prev = man[ihash];
      if (!prev) man[ihash] = { ...(iname ? { name: iname } : {}), by: upBy, ts: Date.now() };
      else if (!prev.name && iname) prev.name = iname;
      atomicWrite(mp, JSON.stringify(man));
    }
    console.log(`[upload] image ${irel}${iname ? ` ("${iname}")` : ""} (${(body.length / 1e3).toFixed(0)}KB) by ${upBy}`);
    return new Response(JSON.stringify({ path: irel }), { headers: { "content-type": "application/json" } });
  }
  if (url.searchParams.get("as") === "heightmap") {
    if (body.length > IMAGE_CAP) return new Response(`heightmap too large (${IMAGE_CAP / 1e6}MB cap)`, { status: 413 });
    if (sniffImage(body) !== "png") return new Response("a heightmap must be a PNG (16-bit grayscale is best)", { status: 415 });
    const hhash = sha256Bytes(body).slice(0, 16);
    const hfresh = !existsSync(join(OPT_DIR, "store", "heightmaps", `${hhash}.png`));
    const r = ingestHeightmap(body, hhash);
    if ("error" in r) return new Response(r.error, { status: r.status });
    if (hfresh) charge();
    console.log(`[upload] heightmap ${r.grid} (${r.w}×${r.h}, ${r.bits}-bit) by ${upBy}`);
    return new Response(JSON.stringify(r), { headers: { "content-type": "application/json" } });
  }
  if (url.searchParams.get("as") === "audio") {
    const kind = sniffAudio(body);
    if (!kind) return new Response("not an MP3, Ogg, WAV, WebM or M4A audio file (judged by content, not by name)", { status: 415 });
    const ahash = sha256Bytes(body).slice(0, 16);
    const adir = join(OPT_DIR, "store", "audio");
    mkdirDurable(adir);
    const arel = `store/audio/${ahash}.${kind}`;
    if (storeNew(join(OPT_DIR, arel), body)) charge();
    const aname = (url.searchParams.get("name") ?? "").replace(/\.[a-z0-9]+$/i, "").replace(/[^a-zA-Z0-9 _-]/g, "").slice(0, 64).trim();
    {
      const mp = join(adir, "manifest.json");
      let man: Record<string, { name?: string; by: string; ts: number }> = {};
      try { if (existsSync(mp)) man = JSON.parse(readFileSync(mp, "utf8")); } catch { }
      const prev = man[ahash];
      if (!prev) man[ahash] = { ...(aname ? { name: aname } : {}), by: upBy, ts: Date.now() };
      else if (!prev.name && aname) prev.name = aname;
      atomicWrite(mp, JSON.stringify(man));
    }
    console.log(`[upload] audio ${arel}${aname ? ` ("${aname}")` : ""} (${(body.length / 1e6).toFixed(1)}MB) by ${upBy}`);
    return new Response(JSON.stringify({ path: arel }), { headers: { "content-type": "application/json" } });
  }
  if (url.searchParams.get("as") === "pdf") {
    if (!sniffPdf(body)) return new Response("not a PDF (judged by content, not by name)", { status: 415 });
    const hash = sha256Bytes(body).slice(0, 16), rel = `store/pdfs/${hash}.pdf`, mb = (body.length / 1e6).toFixed(1);
    mkdirDurable(join(OPT_DIR, "store", "pdfs"));
    const fresh = storeNew(join(OPT_DIR, rel), body); if (fresh) charge();
    later(readLater(rel, hash, { file: url.searchParams.get("name"), by: upBy, mb, fresh, refund: refundTo(uploader, body.length) }));
    return new Response(null, { status: 202 });
  }
  if (body.length < 12 || new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(0, true) !== 0x46546c67)
    return new Response("not a GLB container (glb/vrm)", { status: 415 });
  if (url.searchParams.get("as") === "avatar") {
    if (body.length < 20) return new Response("invalid GLB JSON chunk", { status: 400 });
    const raw = url.searchParams.get("name") ?? "unnamed";
    const name = raw.replace(/\.(?:vrm|glb)$/i, "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "unnamed";
    if (existsSync(join(PATCH_DIR, "eidoverse/assets/vrms", `${name}.vrm`)) || existsSync(join(PATCH_DIR, "eidoverse/assets/vrms", `${name}.glb`)))
      return new Response(`"${name}" is a patched body: patched/ wins over uploads, so this one would never be served. Upload it under another name.`, { status: 409 });
    const def = avatarDefs()[name]?.vrm;
    if (def && resolveLibFile(def))
      return new Response(`"${name}" is declared by a def (defs/avatars/${name}.json → ${def}), which wins over uploads, so this one would never be served. Upload it under another name.`, { status: 409 });
    const dir = join(OPT_DIR, "eidoverse/assets/vrms");
    mkdirDurable(dir);
    let gjson: any = null;
    try {
      const dv = new DataView(body.buffer, body.byteOffset, body.byteLength);
      const jsonLen = dv.getUint32(12, true);
      const chunkType = dv.getUint32(16, true);
      if (chunkType !== 0x4e4f534a || 20 + jsonLen > body.byteLength) {
        return new Response("invalid GLB JSON chunk", { status: 400 });
      }
      gjson = JSON.parse(new TextDecoder().decode(body.subarray(20, 20 + jsonLen)));
    } catch {
      return new Response("invalid GLB JSON chunk", { status: 400 });
    }
    const tagRes = bodyTagsFromGltf(gjson);
    if (!tagRes.ok) {
      return new Response(`invalid body tags: ${tagRes.error}`, { status: 400 });
    }
    const tagWarnings = tagRes.warnings ?? [];
    const isVRM = !!(gjson?.extensions?.VRMC_vrm || gjson?.extensions?.VRM);
    const hasExplicitBodyTags = Boolean(
      gjson?.asset?.extras?.eidoverse?.body
      || (gjson?.nodes ?? []).some((n: any) => Array.isArray(n?.extras?.eidoverse?.tags) && n.extras.eidoverse.tags.length > 0),
    );
    const nodeNames = new Set((gjson?.nodes ?? []).map((n: any) => n.name));
    let outExt = isVRM ? ".vrm" : ".glb";
    if (!isVRM && !hasExplicitBodyTags && ["Hip", "L_Thigh", "L_Upperarm"].every((b) => nodeNames.has(b))) {
      if (tripoImportBusy) {
        return new Response("an avatar import is already running — try again in a minute", { status: 429 });
      }
      // Re-verify caller right before spawning the up-to-5-minute import subprocess.
      if (stoodOn && !principalStillHolds(first, resolveUploadCaller())) {
        return confirmRefusal("while the body arrived");
      }
      tripoImportBusy = true;
      const tmpIn = join(OPT_DIR, `.import-${name}.glb`);
      const stagedVrm = join(OPT_DIR, `${name}.vrm`);
      let killer: ReturnType<typeof setTimeout> | null = null;
      let installed = false;
      try {
        writeFileSync(tmpIn, body);
        // process.execPath, never "bun" (docs/history/INCIDENTS.md, the Windows shim)
        const spawnArgs = [process.execPath, "run", opts?.importScript ?? join(ROOT, "tools/assets/import-tripo-avatar.ts"),
          tmpIn, "--name", name, "--out", OPT_DIR];
        if (process.env.EW_AVATAR_DONOR) spawnArgs.push("--donor", process.env.EW_AVATAR_DONOR);
        const proc = Bun.spawn(disposable(spawnArgs), { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
        killer = setTimeout(() => proc.kill(), 300_000);
        const code = await proc.exited;
        clearTimeout(killer); killer = null;
        const log = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text());
        if (code !== 0) {
          console.log(`[upload] tripo import "${name}" FAILED verification\n${log.slice(-800)}`);
          return new Response(`tripo import failed verification — not installed:\n${log.slice(-800)}`,
            { status: 422 });
        }
        if (stoodOn) {
          const afterImport = resolveUploadCaller();
          // Caller P3 (#553): an aid1 that was valid before spawn and merely reached `exp` during the long import
          // is not revoked; refuse only when the credential was revoked/removed or replaced.
          const expiredOnly = first.kind === "agent" && !!first.aid1 && afterImport.aid1Reason === "expired";
          if (!principalStillHolds(first, afterImport) && !expiredOnly) {
            return confirmRefusal("while the avatar import ran");
          }
        }
        syncFile(stagedVrm);
        renameSync(stagedVrm, join(dir, `${name}.vrm`));
        try { rmSync(join(dir, `${name}.glb`), { force: true }); } catch { }
        installed = true;
        syncDir(dir);
        outExt = ".vrm";
        charge();
        console.log(`[upload] tripo→vrm "${name}" imported by ${upBy}\n${log.split("\n").slice(-8).join("\n")}`);
      } finally {
        if (killer) clearTimeout(killer);
        try { unlinkSync(tmpIn); } catch { }
        if (!installed) { try { unlinkSync(stagedVrm); } catch { } }
        tripoImportBusy = false;
      }
    } else {
      replaceDurable(join(dir, `${name}${outExt}`), body); charge();
      const staleExt = outExt === ".vrm" ? ".glb" : ".vrm";
      try { rmSync(join(dir, `${name}${staleExt}`), { force: true }); } catch { }
      console.log(`[upload] avatar "${name}${outExt}" (${(body.length / 1e6).toFixed(1)}MB) by ${upBy}`);
    }
    const rel = `eidoverse/assets/vrms/${name}${outExt}`;
    const v = Date.now();
    const update = JSON.stringify({ type: "avatar-updated", name, path: rel, v });
    let notified = 0;
    for (const w of worlds.values()) {
      let updatedHere = false;
      for (const c of w.clients) {
        const curBase = c.avatar ? c.avatar.split(/[?#]/, 1)[0] : "";
        if (curBase === `eidoverse/assets/vrms/${name}.vrm` || curBase === `eidoverse/assets/vrms/${name}.glb`) {
          c.avatar = rel;
          const prof = bodyProfileForAvatarPath(rel, String(v));
          c.contacts = prof.contacts;
          c.bounds = prof.bounds;
          c.reachLimbs = prof.reachLimbs;
          updatedHere = true;
        }
        c.ws.send(update); notified++;
      }
      if (updatedHere) w.regateReaches?.();
    }
    if (notified) console.log(`[upload] avatar-updated "${name}" → ${notified} client(s)`);
    return new Response(JSON.stringify({ name, path: rel, ...(tagWarnings.length ? { warnings: tagWarnings } : {}) }),
      { headers: { "content-type": "application/json" } });
  }
  const hash = sha256Bytes(body).slice(0, 16);
  const dir = join(OPT_DIR, "store");
  mkdirDurable(dir);
  const rel = `store/${hash}.glb`;
  const fresh = storeNew(join(OPT_DIR, rel), body);
  if (fresh) charge();
  queueOptimize(join(OPT_DIR, rel));
  const upName = (url.searchParams.get("name") ?? "").replace(/\.glb$/i, "").replace(/[^a-zA-Z0-9 _-]/g, "").slice(0, 64).trim();
  const forCatalog = !/^(0|false|no)$/i.test(url.searchParams.get("catalog") ?? "");
  let listed = forCatalog;
  {
    const mp = join(dir, "manifest.json");
    let man: Record<string, { name?: string; by: string; ts: number; catalog?: false }> = {};
    try { if (existsSync(mp)) man = JSON.parse(readFileSync(mp, "utf8")); } catch { }
    const prev = man[hash];
    if (forCatalog) man[hash] = { ...(upName ? { name: upName } : prev?.name ? { name: prev.name } : {}), by: upBy, ts: Date.now() };
    else if (fresh) man[hash] = { ...(upName ? { name: upName } : {}), by: upBy, ts: Date.now(), catalog: false };
    else { listed = prev?.catalog !== false; if (prev && !prev.name && upName) prev.name = upName; }
    atomicWrite(mp, JSON.stringify(man));
  }
  console.log(`[upload] model ${rel}${upName ? ` ("${upName}")` : ""}${listed ? "" : " (a one-off: not in the catalog)"} (${(body.length / 1e6).toFixed(1)}MB) by ${upBy}`);
  void checkFile(join(OPT_DIR, rel), 1, body).catch((err) => console.warn(`[check] ${rel}: ${String(err?.message ?? err)}`));
  return new Response(JSON.stringify({ path: rel, check: `/check?lib=${encodeURIComponent(rel)}`, catalog: listed }), { headers: { "content-type": "application/json" } });
}

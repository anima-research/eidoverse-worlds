import fs from "node:fs";
import path from "node:path";
import { custodyFileIn } from "./key-files.ts";
import { writePrivate } from "./fs-util.ts";
import { readLog, fold, opsOf, applyInPlace, redactionsIn, jcs, sha256, Malformed, DIALECT, VERSION, isE, opsQuiet } from "../shared/protocol/fold.js";
import { worldOf, posAt } from "../shared/protocol/authority.js";
import { simFolder, carried, digestOf } from "../shared/protocol/sim-layer.js";
import { readLogBytes, appendDurable, putBlobFile } from "./durable.ts";
import { custodyAt, modLogAt } from "./custody.ts";
import { custodyVerdict, readOnlyCustody } from "./custody-check.ts";
import { serverProvenance } from "./provenance.ts";
import { directoryFor } from "./directory.ts";
import { SANDBOX } from "../shared/protocol/sandbox.js";
import { readCache, readCacheFile, checkCache, resumeFold, writeCache, dropCache, CACHE_FILE } from "./state-cache.ts";
import { logIndex, captureViews, seedViews, viewsCarried, viewsAfterPurge, simFromCut } from "./fold-views.ts";
import { openTail } from "./lazy-log.ts";
import { cloneState } from "../shared/protocol/fold.js";
import { seedPurgedSeqs } from "../shared/protocol/authority/storage.js";
import { offClock } from "../shared/protocol/authority/ctx.js";
import { foldWorldName } from "../shared/world-name.js";
import { PlayValues } from "./play-values.ts";

type Any = any;


/** Apply one change entry's ops to a COPY of st that shares every entity the entry doesn't touch. */
export function applyShared(st: Any, ops: Any[], seq: number) {
  const entities = Object.create(null);
  for (const id of Object.keys(st.entities)) entities[id] = st.entities[id];
  const copied = new Set<string>();
  for (const o of ops) { const id = o?.id; if (typeof id !== "string" || copied.has(id)) continue; copied.add(id);
    const e = entities[id]; if (e) entities[id] = { born: e.born, c: Object.assign(Object.create(null), e.c) }; }
  return applyInPlace({ ...st, entities, diagnostics: st.diagnostics }, ops, seq);
}

export type LiveOpts = { /** the act rate (server/config.ts RATE_POLICY); default: gate.js RATE_DEFAULT */ rate?: { n: number; says: number; ms: number; bytes: number; anonBytes: number }; now?: () => number; /** the speed track's elapsed-time clock (ms); default: performance.now, or `now` when given */ pace?: () => number;
  /** one request's work clock in ms (server/world-log.ts: WORK_BUDGET.ms × EIDO_METER_SCALE); default WORK_BUDGET.ms */ workClockMs?: number; /** a script activation's wall backstop (server/world-log.ts: scriptrules LIMITS.wallMs × EIDO_METER_SCALE) */ scriptWallMs?: number; catalogue?: Any; simModels?: Any; onAppend?: (seq: number, e: Any) => void;
  /** the authority's governance keys file (§2.4); default <worlds dir>/.custody.json, shared by every world in it */ custodyFile?: string;
  /** id → display name (the authority directory, server/directory.ts); default: that worlds dir's directory */ nameOf?: (id: string) => string | null;
  /** id → account|anon|imported (the directory; the authority reads only "anon"); default: that worlds dir's directory */ kindOf?: (id: string) => string | null;
  /** the script sandbox (default QuickJS, shared/protocol/sandbox.js; null = none) */ scripts?: Any;
  /** who is connected beyond the authority's own bodies: [{id, at}] (server/world-log.ts, from the World's clients) */ present?: () => { id: string; at: number[] | null }[];
  /** speech is arrival-only: the seq at or below which this asker may not read a say's body; null = no floor (storage.js worldOf) */ sayFloor?: (actor: string) => number | null;
  /** proximity & audio-volume speech gate (#67): whether `actor` could hear `seq` live */ sayAudible?: (actor: string, seq: number) => boolean;
  /** proximity & audio-volume script gate (#67): whether a script on `scriptEntityId` may hear a say by `speakerActor` */ scriptHearsSay?: (st: any, scriptEntityId: string, sponsorActor: string | null, speakerActor: string) => boolean;
  /** proximity & audio-volume privacy check (#67): whether `speakerActor` is currently inside an inOut===0 booth */ sayIsPrivate?: (speakerActor: string) => boolean;
  /** body-advertised contacts, receivers, and live pose (#14) for `actor` */ bodyProfileOf?: (actor: string) => { contacts: Record<string, Any> | null; bounds: Any; pose: Any } | null;
  /** target-authored clear of active incoming reaches (#183) */ clearIncomingReaches?: (target: string, from: string | null, limb: string | null) => Any[] | null;
  /** a sim checkpoint once `every` entries follow the last one (authority checkpointSim; server policy SIM_CHECKPOINT_EVERY); none: only after launches */ simCheckpoint?: { every: number };
  /** the derived fold cache (server/state-cache.ts): written every `every` entries; onRefold after a re-derive disagreed */ stateCache?: { every: number; onRefold?: () => void };
  /** read the whole log even when the fold cache would let the boot read only its tail (the fallback; the suites' control) */ eager?: boolean;
  /** a reader's open (info, a dry run): the torn tail is left for the writer to cut, purged leftovers are left in place */ readOnly?: boolean;
  /** whether this world already knows `id` (server/world-log.ts knownIds) */ knownActor?: (id: string) => boolean;
  /** listener hook receiving every authority event { event, from, thing, by, data, ts } */ onEvent?: (ev: Any) => void };

/** If any entry in `dir` matches `name` ignoring letter case (exact match or case-only variant), return that entry's
 *  spelling; else null. Prefers any case-variant (`e !== name`, sorted) over an exact match so callers checking
 *  `conflict !== name` are 100% deterministic regardless of filesystem readdir order. */
export function worldDirConflict(dir: string, name: string): string | null {
  const folded = foldWorldName(name);
  let entries: string[];
  try { entries = fs.readdirSync(dir); } catch { return null; }
  let variant: string | null = null, exact: string | null = null;
  for (const e of entries) {
    if (foldWorldName(e) !== folded) continue;
    if (e !== name) { if (variant === null || e < variant) variant = e; }
    else exact = e;
  }
  return variant ?? exact;
}
/** Does `dir` hold a world (current saved world, old-format log, pre-names log, or interrupted in-place swap)?
 *  Shared by world-index.ts and tools/world.ts so case-collision detection uses one predicate everywhere. */
export function isWorldBearing(dir: string): boolean {
  try { if (!fs.lstatSync(dir).isDirectory()) return false; } catch { return false; }
  return isSwapUnfinished(dir) || isWorldDir(dir) || isPreNamesDir(dir) || fs.existsSync(path.join(dir, "log.jsonl"));
}

/** An in-place translation's in-progress marker, like git's index.lock (tools/world.ts translateInPlace). */
export const SWAP_MARKER = "translation.lock";
/** Does `dir` hold an in-place swap that hasn't finished (its bans and identities may not be in yet)? Never served. */
export const isSwapUnfinished = (dir: string): boolean => fs.existsSync(path.join(dir, SWAP_MARKER));
/** What the operator does about an unfinished swap (boot notice, openLive's refusal). */
export const swapRecovery = (name: string, tool = "bun tools/world.ts") => `its in-place translation was interrupted mid-swap (${SWAP_MARKER} is still in its directory), so its bans and identity mappings may not be in place yet. `
  + `Finish it: ${tool} translate ${name} --no-founder-key (renames and moves only; it says what it did). If the translated world landed and you want the old one back: ${tool} rollback ${name}.`;

const RETRY = Symbol("the tail boot's whole-log retry: its refusal was said once");
/** Open (or prepare to found) the world stored in `dir`. */
export function openLive(dir: string, name: string, opts: LiveOpts = {}) {
  if (isSwapUnfinished(dir)) throw new Error(`"${name}" can't be served: ${swapRecovery(name)}`);
  const logPath = path.join(dir, "world.jsonl");
  const blobDir = path.join(dir, "blobs");
  const cache = opts.stateCache, refused = (why: string) => { if (!(opts as Any)[RETRY]) console.warn(`[world:${name}] fold cache not used (${why}): folded from genesis`); };
  const cfile = cache ? readCacheFile(dir, refused) : null;
  const lazy = cfile?.views && cfile.at && !opts.eager ? openTail(logPath, cfile.coversIndex, cfile.coversHead, cfile.at, refused) : null;
  const V = lazy ? cfile.views : null, from0 = lazy ? cfile.coversIndex : 0;
  let logEnd = 0, lastStart = 0, genEnd = 0;
  let entries: Any[];
  let torn = false;
  if (lazy) { entries = lazy.entries; genEnd = cfile.at.g; logEnd = lazy.size; lastStart = lazy.lastStart; }
  else { const buf = readLogBytes(logPath, { cut: false }); entries = readLog(buf).map(posAt); torn = fs.existsSync(logPath) && fs.statSync(logPath).size !== buf.length;
    logEnd = buf.length; genEnd = buf.indexOf(0x0a) + 1; lastStart = logEnd ? buf.lastIndexOf(0x0a, logEnd - 2) + 1 : 0; }
  { let g = -1; for (let s = from0; s < entries.length; s++) if (isE(entries[s]) && entries[s].kind === "governance") { g = s; break; }
    if (g >= 0) throw new Error(`"${name}" can't be served: its log holds a governance entry at seq ${g}, and governance is reserved in this server (PROTOCOL §13): it can't check who that entry made the writer, so it won't write after it. Nothing was changed.`); }
  if (torn && !opts.readOnly) readLogBytes(logPath);
  const blobPath = (h: string) => path.join(blobDir, `${String(h).replace(/[^a-z0-9]/g, "-")}.json`);
  const getBlob = (h: string) => {
    if (!/^sha256:[0-9a-f]{64}$/.test(String(h))) throw new Error(`not a blob name: ${h}`);
    const s = fs.readFileSync(blobPath(h), "utf8");
    if (`sha256:${sha256(s)}` !== h) throw new Error(`blob ${h} doesn't match its name`);
    return JSON.parse(s);
  };
  const putBlob = (v: unknown) => {
    const s = jcs(v); const h = `sha256:${sha256(s)}`;
    putBlobFile(blobPath(h), s, h);
    return h;
  };
  let lastNow = 0;
  for (let i = entries.length - 1; i >= 0; i--) if (isE(entries[i]) && Number.isInteger(entries[i].ts)) { lastNow = entries[i].ts; break; }
  const wall = opts.now ?? (() => Date.now());
  const now = () => (lastNow = Math.max(lastNow, Math.floor(wall())));
  // the speed track's pace: elapsed time from the monotonic clock, since the wall can be stepped back (NTP, a VM's host sync)
  // and `now` then holds still. A host that brings its own clock is paced by it.
  const pace = opts.pace ?? (opts.now ? now : () => performance.now());

  const custodyFile = opts.custodyFile ?? custodyFileIn(path.dirname(dir));
  const cv = custodyVerdict(custodyFile, entries, from0);
  if (!cv.ok) console.warn(`[world:${name}] read-only: ${cv.why} (expected ${cv.expected}, held ${cv.held ?? "none"}); no key is minted`);
  const playValues = new PlayValues(dir);
  const w: Any = worldOf({
    name, entries, getBlob, putBlob, now, pace, catalogue: opts.catalogue, rate: opts.rate, workClockMs: opts.workClockMs, scriptWallMs: opts.scriptWallMs,
    scripts: opts.scripts === undefined ? SANDBOX : opts.scripts, present: opts.present, sayFloor: opts.sayFloor, sayAudible: opts.sayAudible, scriptHearsSay: opts.scriptHearsSay, sayIsPrivate: opts.sayIsPrivate, bodyProfileOf: opts.bodyProfileOf, clearIncomingReaches: opts.clearIncomingReaches,
    play: playValues.store, playValues, knownActor: opts.knownActor, onEvent: opts.onEvent,
    writeLine: (line: string) => appendDurable(logPath, line),
    presence: { bodies: {}, holds: {}, ...loadConsent(dir) }, savePresence: saveConsent(dir),
    custody: cv.ok ? custodyAt(custodyFile) : readOnlyCustody(custodyFile, cv.why), provenance: serverProvenance,
    nameOf: opts.nameOf ?? directoryFor(path.dirname(dir)).nameOf,
    kindOf: opts.kindOf ?? ((id: string) => directoryFor(path.dirname(dir)).entry(id)?.kind ?? null),
    ...modLogAt(path.join(dir, "world.mod.jsonl")),
  });

  if (!lazy && !opts.readOnly) dropPurgedLeftovers(dir, entries, blobPath, cfile);

  try {
  let X = logIndex();
  const ckpt = (() => {
    let lastPurge = -1; for (let s = entries.length - 1; s >= from0; s--) if (isE(entries[s]) && entries[s].kind === "redaction") { lastPurge = s; break; }
    const cands = function* () { for (let s = entries.length - 1; s > Math.max(lastPurge, from0 - 1); s--) yield s; if (V && lastPurge < 0) for (let k = V.ckpts.length - 1; k >= 0; k--) if (V.ckpts[k] < from0) yield V.ckpts[k]; };
    for (const s of cands()) { const e = entries[s]; if (!isE(e) || e.kind !== "physics" || e.verb !== "checkpoint") continue;
      const b = e.body ?? {}; if (b.seq !== s - 1 || typeof b.state !== "string") { w.log?.(`checkpoint at ${s} malformed; skipped`); continue; }
      let blob: Any; try { blob = getBlob(b.state); } catch (err) { console.warn(`[world:${name}] checkpoint ${s}: ${(err as Error).message}; skipped`); continue; }
      let cut: Any = null; try { const j = blob?.snapshotJson; cut = typeof j === "string" ? JSON.parse(j) : null; } catch { cut = null; }
      if (cut?.clock === null && cut.sim?.tick === null) { cut.clock = b.clock; cut.sim.tick = b.tick; }
      if (!cut?.spec || !carried(cut.spec) || !cut.sim || digestOf(cut.sim) !== b.sim) { console.warn(`[world:${name}] checkpoint ${s}: ${!cut ? "no cut in the blob" : !carried(cut.spec) ? `engine ${cut.spec?.engine}@${cut.spec?.build} not carried` : "digest mismatch"}; skipped`); continue; }
      return { seq: s, cut }; }
    return null;
  })();
  const hit = lazy ? checkCache(cfile, entries, refused) : cache ? readCache(dir, entries, refused) : null;
  const simCover = !!(V?.sim && hit && (!ckpt || ckpt.seq < hit.coversIndex));
  const atCover = hit && (simCover || (ckpt && V && ckpt.seq < hit.coversIndex && V.lastChange <= ckpt.seq)) ? cloneState(hit.base) : null;
  const resumed = hit ? resumeFold(hit, entries, refused, ckpt && ckpt.seq >= hit.coversIndex ? ckpt.seq : undefined) : null;
  if (lazy && !resumed) return openLive(dir, name, { ...opts, eager: true, [RETRY]: true } as LiveOpts);
  let st = resumed?.st ?? fold(entries);
  if (st.status === "ok") playValues.loadWorld(st);
  let cachedAt = resumed ? hit!.coversIndex : -1;
  const useCk = ckpt && !simCover ? ckpt : null;
  const ckptSt = useCk ? (resumed?.snap ?? atCover ?? (lazy?.prefix.loadAll(), fold(entries, { until: useCk.seq }))) : null;
  const ckptAtBoot = ckptSt && cloneState(ckptSt);
  const simFrom = useCk ? { ...useCk.cut, st: ckptSt } : simCover ? simFromCut(V, atCover, entries[hit!.coversIndex].ts) : null;
  for (let s = entries.length - 1; s >= from0; s--) { const e = entries[s]; if (isE(e) && e.kind === "physics" && e.verb === "checkpoint") { if (Number.isFinite(e.body?.clock)) lastNow = Math.max(lastNow, Math.floor(e.body.clock)); break; } }
  if (Number.isFinite(simFrom?.clock)) lastNow = Math.max(lastNow, Math.floor(simFrom!.clock));
  let sim = simFolder(entries, { models: opts.simModels ?? {}, purged: lazy ? new Map() : redactionsIn(entries), ...(simFrom ? { from: simFrom } : {}) });
  const fedFrom = useCk ? useCk.seq : simCover ? hit!.coversIndex : -1;
  if (V) seedViews(w, X, V, st);
  const bad = new Set(st.diagnostics.filter(([, c]: Any) => String(c).startsWith("malformed")).map(([q]: Any) => q));
  for (let s = V ? V.n : 0; s < entries.length; s++) X.add(s, entries[s]);
  for (let s = fedFrom + 1; s < entries.length; s++) if (st.status === "ok" && isE(entries[s]) && !bad.has(s)) sim.feed(s);
  if (V) w.seedHead(hit!.coversIndex, hit!.coversHead);
  w.bootedFrom = useCk ? useCk.seq : null;
  w.simFromCache = simCover ? hit!.coversIndex : null;
  w.prefixOnDisk = () => lazy?.prefix.onDisk() ?? 0;
  const loadPrefix = () => lazy?.prefix.loadAll();
  w.actors = () => X.actors; w.saySeqs = () => X.says; w.speechActiveSince = () => X.speechActiveSince;
  w.viewsNow = () => captureViews(w, X, sim.view());
  if (opts.simCheckpoint?.every) w.simCheckpointEvery = opts.simCheckpoint.every;

  if (st.status === "ok" && Object.values(st.entities ?? {}).some((e: Any) => Object.keys(e.c).some((k) => k.startsWith("script:")))) w.scripts?.warm?.();
  w.state = () => st;
  w.sim = () => sim.view(w.now());
  w.simCapTs = (maxTicks: number) => sim.capTs(maxTicks);
  w.simPeek = () => sim.view();
  w.touching = (id: string) => X.touching.get(id) ?? [];
  const resim = () => { loadPrefix(); const bad = new Set(st.diagnostics.filter(([, c]: Any) => String(c).startsWith("malformed")).map(([q]: Any) => q));
    sim = simFolder(entries, { models: opts.simModels ?? {}, purged: redactionsIn(entries) });
    if (st.status === "ok") for (let s = 0; s < entries.length; s++) if (isE(entries[s]) && !bad.has(s)) sim.feed(s); };
  let atCk: { seq: number; st: Any } | null = useCk && resumed?.snap && hit!.coversIndex === useCk.seq ? { seq: useCk.seq, st: ckptAtBoot } : null;
  const baseAppend = w.append;
  w.append = (e: Any, token: Any) => {
    const seq = baseAppend(e, token); const x = entries[seq];
    lastStart = logEnd; logEnd += x.bytes + 1; if (seq === 0) genEnd = logEnd;
    if (x.kind === "redaction") { loadPrefix(); viewsAfterPurge(w); }
    if (x.kind === "genesis" || x.kind === "redaction") st = fold(entries);
    else if (x.kind === "change") st = applyShared(st, opsOf(x), seq);
    if (x.kind === "redaction") for (const e of entries) if (isE(e) && e.kind === "physics" && e.verb === "checkpoint" && typeof e.body?.state === "string") {
      try { fs.unlinkSync(blobPath(e.body.state)); } catch { } }
    X.add(seq, x);
    if (x.kind === "redaction") resim();
    else if (st.status === "ok") sim.feed(seq);
    if (x.kind === "redaction") atCk = null;
    else if (x.kind === "physics" && x.verb === "checkpoint") atCk = { seq, st };
    if (cache) { if (x.kind === "redaction") { dropCache(dir); cachedAt = -1; }
      if (seq - cachedAt >= cache.every || seq === atCk?.seq) offClock(saveCache); }
    opts.onAppend?.(seq, x);
    return seq;
  };
  const saveCache = () => { if (!cache || entries.length - 1 <= cachedAt) return;
    const near = atCk && entries.length - 1 - atCk.seq < cache.every; if (near && cachedAt === atCk!.seq) return;
    const [at, s] = near ? [atCk!.seq, atCk!.st] : [entries.length - 1, st];
    try { const views = at === entries.length - 1 && viewsCarried(s, X) ? captureViews(w, X, sim.view()) : null;
      if (writeCache(dir, entries, s, at, views && { views, bytes: { g: genEnd, start: lastStart, end: logEnd } })) cachedAt = at; }
    catch (x) { console.warn(`[world:${name}] fold cache not written: ${(x as Error).message}`); } };
  w.saveCache = saveCache;
  w.bootedFromCache = resumed ? hit!.coversIndex : null;
  w.cacheChecked = !hit || !resumed ? Promise.resolve(null) : verifyCache(path.join(dir, "world.jsonl"), hit.coversIndex, V ? { sim: !!V.sim } : null).then((r: Any) => {
    if (r.error) { console.warn(`[world:${name}] the fold cache (line ${hit.coversIndex}) couldn't be verified (${r.error}): kept, checked again at the next boot`); return null; }
    const agrees = r.digest === hit.digest && r.head === hit.coversHead && r.n === hit.coversIndex + 1 && (!V || r.views === hit.viewsDigest);
    if (agrees) return true;
    console.error(`[world:${name}] BUG: the fold cache (${CACHE_FILE}, line ${hit.coversIndex}) disagrees with the log folded from genesis (${r.head !== hit.coversHead ? "chain head" : r.digest !== hit.digest ? "state" : "views"}): discarded it and refolded from the log; please report this`);
    dropCache(dir); cachedAt = -1; atCk = null;
    if (V) { try { loadPrefix(); } catch (x) {
        w.wedged.log = `the log on disk isn't the one its fold cache described (${(x as Error).message}); restart the server`; console.error(`[world:${name}] ${w.wedged.log}: writes refused until then`); return false; }
      X = logIndex(); entries.forEach((e, s) => X.add(s, e)); resetViews(w); }
    st = fold(entries); resim(); cache?.onRefold?.();
    return false;
  }).catch((x: Any) => { console.error(`[world:${name}] the fold cache's re-derive failed: ${x?.message ?? x}`); return null; });
  return w;
  } catch (x) { if (!lazy) throw x; refused(`its views don't fit the log: ${(x as Error)?.message ?? x}`); return openLive(dir, name, { ...opts, eager: true, [RETRY]: true } as LiveOpts); }
}

function dropPurgedLeftovers(dir: string, entries: Any[], blobPath: (h: string) => string, cfile: Any) {
  let last = -1; for (let s = entries.length - 1; s >= 0; s--) if (isE(entries[s]) && entries[s].kind === "redaction") { last = s; break; }
  if (last < 0) return;
  const ck = (e: Any) => isE(e) && e.kind === "physics" && e.verb === "checkpoint" && typeof e.body?.state === "string";
  const after = new Set<string>(); for (let s = last + 1; s < entries.length; s++) if (ck(entries[s])) after.add(entries[s].body.state);
  for (let s = 0; s < last; s++) if (ck(entries[s]) && !after.has(entries[s].body.state)) try { fs.unlinkSync(blobPath(entries[s].body.state)); } catch { }
  if (!(Number.isInteger(cfile?.coversIndex) && cfile.coversIndex >= last)) dropCache(dir);
}

function resetViews(w: Any) { for (const k of ["__actIndex", "__guests", "ckptScan", "__orphans"]) delete w[k]; w.__ever.n = 0; w.__ever.ids = new Set(); seedPurgedSeqs(w, 0); w.seedHead(-1, null); }
function verifyCache(logPath: string, coversIndex: number, views: { sim: boolean } | null = null): Promise<Any> {
  return new Promise((resolve) => {
    let worker: Worker; try { worker = new Worker(new URL("./state-cache-verify.ts", import.meta.url).href); } catch (x) { resolve({ error: `no worker: ${(x as Error).message}` }); return; }
    const done = (r: Any) => { try { worker.terminate(); } catch { } resolve(r); };
    worker.onmessage = (ev: MessageEvent) => done(ev.data);
    worker.onerror = (ev: Any) => done({ error: String(ev?.message ?? ev) });
    (worker as Any).unref?.();
    worker.postMessage({ logPath, coversIndex, views });
  });
}

function genesisAt(p: string): any {
  if (!fs.existsSync(p)) return null;
  try {
    const fd = fs.openSync(p, "r"); const buf = Buffer.alloc(1 << 16); const n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
    const [g] = readLog(buf.subarray(0, n).toString("utf8").split("\n")[0]);
    return isE(g) && g.kind === "genesis" ? g : null;
  } catch { return null; }
}
// consent outlives a restart, the rest of presence doesn't: a block is a safety tool (spec/PROTOCOL.md §5 "Consent")
export const CONSENT_FILE = "consent.json";
const CONSENT_KEYS = ["consent", "consentShape"] as const;
/** the world's saved consent tables ({consent, consentShape}); none yet: {}. An unreadable file stops the boot (a block is never dropped quietly). */
export function loadConsent(dir: string): Any {
  const f = path.join(dir, CONSENT_FILE); let s: string;
  try { s = fs.readFileSync(f, "utf8"); } catch (e: Any) { if (e?.code === "ENOENT") return {}; throw e; }
  let v: Any; try { v = JSON.parse(s); } catch { v = null; }
  if (!v || typeof v !== "object" || Array.isArray(v) || (v.consent !== undefined && (typeof v.consent !== "object" || Array.isArray(v.consent))))
    throw new Error(`${f} isn't a consent file (people's blocks live there): fix or remove it, then open the world again`);
  const tables = Object.create(null); for (const [who, t] of Object.entries<Any>(v.consent ?? {})) tables[who] = protoless(t);
  return { consent: tables, ...(v.consentShape !== undefined ? { consentShape: v.consentShape } : {}) };
}
const protoless = (v: Any): Any => (v && typeof v === "object" && !Array.isArray(v) ? Object.assign(Object.create(null), Object.fromEntries(Object.entries(v).map(([k, x]) => [k, protoless(x)]))) : v);
function saveConsent(dir: string) {
  let last: string | null = null;
  return (p: Any) => { const s = JSON.stringify(Object.fromEntries(CONSENT_KEYS.filter((k) => p?.[k] !== undefined).map((k) => [k, p[k]])));
    if (last === null) { try { last = fs.readFileSync(path.join(dir, CONSENT_FILE), "utf8"); } catch { last = "{}"; } }
    if (s === last) return; writePrivate(path.join(dir, CONSENT_FILE), s); last = s; };
}

/** Is `dir` a world this server reads? Its log exists and line 0 is a genesis saying {dialect: "eidoverse-log", v: 4}
 *  (§2.4: the protocol's number is stated there and nowhere else). */
export function isWorldDir(dir: string): boolean {
  const g = genesisAt(path.join(dir, "world.jsonl"));
  return !!g && g.body?.dialect === DIALECT && g.body?.v === VERSION;
}
/** A log of this protocol's family (an entry-kind genesis) that this server can't read: saved before the names
 *  pass (an older file name, or a genesis that stated its number in its own field). Refounded, or re-translated
 *  from its original log; never opened. */
export function isPreNamesDir(dir: string): boolean {
  if (isWorldDir(dir) || !fs.existsSync(dir)) return false;
  try { return fs.readdirSync(dir).some((f) => f.endsWith(".jsonl") && !!genesisAt(path.join(dir, f))); } catch { return false; }
}

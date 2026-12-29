import { opsOf, applyInPlace, emptyState, REDACTED, Malformed, DIALECT, VERSION } from "./fold.js";
import { simFolder, simSnapshotOf, advanceSim, simCopy, tickOf, carried } from "./sim-layer.js";
import { viewState, idOut } from "./view.js";
import { learnNames, actorName } from "./names.js";
import { simInputsMissing } from "./sim-inputs.js";
import { effectiveClock } from "../forecast.js";

export const spokenOf = (b) => (b?.spoken === true && Number.isSafeInteger(b.utt) ? { spoken: true, utt: b.utt, ...(Number.isFinite(b.t0) ? { t0: b.t0 } : {}) } : {});
/** ASCII BCP 47 language tag (RFC 5646 structural check, <= 35 chars, Intl-free for cross-runtime determinism). Absent = unknown, never English. */
export const LANG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z]{3}){0,3}(?:-[A-Za-z]{4})?(?:-(?:[A-Za-z]{2}|[0-9]{3}))?(?:-(?:[A-Za-z0-9]{5,8}|[0-9][A-Za-z0-9]{3}))*$/;
export const isValidLang = (v) => typeof v === "string" && v.length > 0 && v.length <= 35 && LANG_RE.test(v);
export const langOf = (b) => (isValidLang(b?.lang) ? { lang: b.lang } : {});

/** The fold ON THE WIRE (server side): {id: {born, c: {comp: {v: value} | {redacted: true}}}}, the digest's own wrapping
 *  (§2.4), so a redacted value can't be mistaken for a value. Not a view: view.js viewState is what readers draw from. */
export function wireState(st) {
  const out = {};
  for (const id of Object.keys(st.entities)) { const e = st.entities[id]; const c = {};
    for (const k of Object.keys(e.c)) c[k] = e.c[k] === REDACTED ? { redacted: true } : { v: e.c[k] };
    out[id] = { born: e.born, c }; }
  return out;
}
/** …and back into a fold state (null prototypes, REDACTED as the fold's own sentinel). */
export function stateFromWire(wire) {
  const st = emptyState();
  for (const id of Object.keys(wire ?? {})) { const c = Object.create(null); const e = wire[id];
    for (const k of Object.keys(e.c ?? {})) c[k] = e.c[k]?.redacted === true && !("v" in e.c[k]) ? REDACTED : e.c[k]?.v;
    st.entities[id] = { born: e.born ?? 0, c }; }
  return st;
}

function freezeRecord(e) {
  if (!e || Object.isFrozen(e.c)) return;
  const deep = (x) => { if (x && typeof x === "object" && !Object.isFrozen(x)) { Object.freeze(x); for (const k of Object.keys(x)) deep(x[k]); } };
  deep(e.c);
}
const thawed = (e) => ({ born: e.born, c: Object.assign(Object.create(null), e.c) });

/** `freeze`: dev-mode guard (on by default for every caller, so every suite runs with it; client/lib/net.js
 *  passes CONFIG.dev, so the browser has it only on a dev host): the fold's records are frozen, so a reader that mutates one throws where it stands. */
export function makeReplica({ freeze = true } = {}) {
  const v = { active: false, status: null, st: null, seq: -1, world: null, you: null, names: Object.create(null), stats: { ingested: 0, resyncs: 0 }, frozen: !!freeze };
  const freezeAll = () => { if (freeze && v.st) for (const id of Object.keys(v.st.entities)) freezeRecord(v.st.entities[id]); };
  const kids = new Map(), par = new Map();
  const link = (id, to) => { let s = kids.get(to); if (!s) kids.set(to, (s = new Set())); s.add(id); par.set(id, to); };
  const unlink = (id) => { const was = par.get(id); if (was === undefined) return; const s = kids.get(was); if (s) { s.delete(id); if (!s.size) kids.delete(was); } par.delete(id); };
  const reindex = (id) => { const to = v.st?.entities?.[id]?.c?.parent?.to; const want = typeof to === "string" ? to : null; if (par.get(id) === want) return; unlink(id); if (want !== null) link(id, want); };
  const rebuildIndex = () => { kids.clear(); par.clear(); if (v.st) for (const id of Object.keys(v.st.entities)) reindex(id); };
  /** Children of `id` in id order (the fold's edges; [] for an id with none). */
  v.childrenOf = (id) => { const s = kids.get(id); return s ? [...s].sort() : []; };
  v.parentOf = (id) => par.get(id) ?? null;
  /** The ids above `id`, nearest first; stops at a carrier that is absent or a cycle (an old log may hold one). */
  v.ancestors = (id) => { const out = []; const seen = new Set([id]); for (let p = par.get(id); p !== undefined && v.st?.entities?.[p] && !seen.has(p); p = par.get(p)) { out.push(p); seen.add(p); } return out; };
  const learn = (names) => { if (names && typeof names === "object") { learnNames(names); for (const [k, n] of Object.entries(names)) if (typeof n === "string") v.names[k] = n; } };
  v.nameOf = (id) => actorName(id);
  let E = [], folder = null;
  v.sim = null; v.simVersion = 0;
  let waiting = null; const WAIT_MAX = 5000;
  const feedOne = (seq, e) => { E[seq] = e; folder.feed(seq); if (!(e.kind === "physics" && e.verb === "launch")) delete E[seq]; };
  const snapNow = () => { const f = folder.view(); return JSON.parse(JSON.stringify({ state: wireState(f.st), physics: simSnapshotOf(f, E) })); };
  const inputsLanded = () => {
    if (!waiting || simInputsMissing(v.st).length) return;
    const { snap, fed } = waiting; waiting = null;
    startSim(snap); for (const [seq, e] of fed) feedOne(seq, e);
    v.sim = folder.view(); v.simVersion++;
  };
  v.settleInputs = inputsLanded;
  const startSim = (snap) => {
    E = []; const cut = snap.physics ?? null;
    for (const [q, e] of Object.entries(cut?.launches ?? {})) E[Number(q)] = e;
    const spec = cut?.spec ?? null, foreign = !!spec && (!carried(spec) || !cut?.sim);
    folder = simFolder(E, { models: {}, from: { st: stateFromWire(snap.state), clock: cut?.clock ?? 0, spec, foreign, sim: foreign ? null : cut?.sim ?? null, launched: cut?.launched ?? {}, lifted: cut?.lifted ?? [], unknownEpoch: !!cut?.unknownEpoch, unknownHold: !!cut?.unknownHold } });
    v.sim = folder.view(); v.simVersion++;
  };
  /** Adopt a join snapshot. False, with v.status "unknown-version" and no state, when its {dialect, v} isn't this reader's: never a half-read. */
  v.adopt = (snap) => {
    if (!snap || typeof snap !== "object" || snap.dialect !== DIALECT || snap.v !== VERSION) { v.reset(); v.status = "unknown-version"; return false; }
    v.status = "ok"; v.st = stateFromWire(snap.state); v.seq = Number.isInteger(snap.seq) ? snap.seq : -1; v.world = snap.world ?? null; v.active = true;
    v.you = typeof snap.actor === "string" ? snap.actor : null;
    learn(snap.names);
    freezeAll();
    rebuildIndex();
    startSim(snap);
    waiting = simInputsMissing(v.st).length ? { snap: snapNow(), fed: [] } : null;
    return true;
  };
  v.reset = () => { waiting = null; v.active = false; v.status = null; v.st = null; v.seq = -1; v.world = null; E = []; folder = null; v.sim = null; v.simVersion++; kids.clear(); par.clear(); };
  /** A copy of the canonical sim (null when the world runs no carried engine), to advance for display. */
  v.simClone = () => (v.sim?.sim ? simCopy(v.sim.sim) : null);
  /** The engine's state at display time t (ms, the authority's clock): a cached copy, advanced forward only. */
  let pres = null, presV = -1;
  v.simAt = (t) => {
    inputsLanded();
    if (!v.sim?.sim) return null;
    if (presV !== v.simVersion || !pres || tickOf(pres, t) < pres.tick) { pres = v.simClone(); presV = v.simVersion; }
    const k = tickOf(pres, t); if (k > pres.tick) advanceSim(pres, k);
    return pres;
  };
  /** The view the renderer and panels read, carrying a chat window (chat isn't in the fold). */
  v.view = (chat) => viewState(v.st, { recentChat: chat?.recentChat ?? [], chatTotal: chat?.chatTotal ?? 0 });
  /** Fold the authority's fresh entries. Returns {changed, says: [chat lines], resync, why?, ts?, actor?, sky?, clock?}. `sky`
   *  names the last entry that wrote the sky, and `clock` names the last entry that changed the time of day.
   *  `after` (optional): server-attested last seq previously sent to this connection; when `after === v.seq && from > v.seq`,
   *  the skipped entries were intentionally withheld (e.g. out-of-range or private-booth says) rather than dropped packets.
   *  `speech` (optional): per-say listener vantage metadata `{[seq]: {loudness, distance}}`. */
  v.ingest = (entries, from, names, after = undefined, speech = undefined) => {
    learn(names);
    if (!v.active) return { changed: false, says: [], resync: false };
    inputsLanded();
    if (after !== undefined && Number.isInteger(after) && after === v.seq && Number.isInteger(from) && from > v.seq) {
      v.seq = from - 1;
    }
    const says = []; let changed = false, ts = null, actor = null, lastAct = null, sky = null, clock = null;
    for (let i = 0; i < (entries?.length ?? 0); i++) {
      const seq = from + i; const e = entries[i];
      if (seq <= v.seq) continue;
      if (seq !== v.seq + 1) { v.stats.resyncs++; return { changed: false, says: [], resync: true, why: `gap ${v.seq} → ${seq}` }; }
      if (e && typeof e === "object" && (e.kind === "redaction" || e.kind === "genesis" || e.kind === "governance")) { v.stats.resyncs++; return { changed: false, says: [], resync: true, why: e.kind }; }
      let ok = !!(e && typeof e === "object" && !(e instanceof Malformed));
      if (e?.kind === "change") {
        try {
          const ops = opsOf(e);
          if (freeze) for (const o of ops) { const ent = typeof o?.id === "string" ? v.st.entities[o.id] : undefined; if (ent && Object.isFrozen(ent.c)) v.st.entities[o.id] = thawed(ent); }
          const skyWrite = ops.some(({ id, comp } = {}) => id === "@world" && comp === "sky");
          const skyWas = skyWrite ? structuredClone(v.st.entities["@world"]?.c?.sky ?? null) : null;
          if (skyWrite) sky = { seq, by: lastAct ?? v.nameOf(e.actor) };
          try { applyInPlace(v.st, ops, seq); changed = true; }
          finally { for (const o of ops) if (typeof o?.id === "string") { if (freeze) freezeRecord(v.st.entities[o.id]); reindex(o.id); } }
          if (skyWrite && clockMoved(skyWas, v.st.entities["@world"]?.c?.sky ?? null, Number.isInteger(e.ts) ? e.ts : 0)) clock = sky;
        } catch (x) { if (!(x instanceof Malformed)) throw x; ok = false; }
      }
      if (ok && folder) { const rev = v.sim?.rev;
        if (!waiting && e.kind === "change" && simInputsMissing(v.st).length) waiting = { snap: snapNow(), fed: [] };
        feedOne(seq, e);
        if (waiting && waiting.fed.push([seq, e]) > WAIT_MAX) waiting = null;
        if (v.sim?.rev !== rev) v.simVersion++; }
      if (e?.kind === "say" && typeof e.body?.text === "string") {
        const sp = speech?.[seq] ?? speech?.[String(seq)];
        says.push({ seq, ts: e.ts, actor: v.nameOf(e.actor), by: String(e.actor), text: String(e.body?.text ?? ""),
          ...(e.body?.to ? { to: v.nameOf(e.body.to) } : {}), ...langOf(e.body), ...spokenOf(e.body),
          ...(sp && typeof sp.loudness === "number" ? { loudness: sp.loudness } : {}),
          ...(sp && typeof sp.distance === "number" ? { distance: sp.distance } : {}) });
      }
      if (e?.kind === "request") { lastAct = v.nameOf(e.actor); if (actor === null) actor = lastAct; }
      if (Number.isInteger(e?.ts)) ts = e.ts;
      v.seq = seq; v.stats.ingested++;
    }
    return { changed, says, resync: false, ts, actor, ...(sky ? { sky } : {}), ...(clock ? { clock } : {}) };
  };
  return v;
}

/** The snapshot a joining client adopts (server side; server/world-log.ts clientSnapshot): the fold, its seq, and the physics layer
 *  where the authority's clock stands (what flies, from which launch), so a joiner sees a flight already in the air. */
export function clientSnapshotOf(w) {
  const sf = w.sim();
  return { ...snapshotVersion(), state: wireState(w.state()), seq: w.entries.length - 1, world: w.worldId ?? null, physics: simSnapshotOf(sf, w.entries) };
}
/** The version a snapshot carries ({dialect, v}: what adopt checks first), for a snapshot built by hand. */
export const snapshotVersion = () => ({ dialect: DIALECT, v: VERSION });

function clockMoved(was, now, t) {
  const a = effectiveClock(was, t), b = effectiveClock(now, t), dh = Math.abs(a.hour - b.hour) % 24;
  return a.mode !== b.mode || a.tz !== b.tz || a.requestedTz !== b.requestedTz || (a.rate ?? 0) !== (b.rate ?? 0) || Math.min(dh, 24 - dh) > 1e-6;
}

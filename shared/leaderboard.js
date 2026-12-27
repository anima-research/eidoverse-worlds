// shared/leaderboard.js — @world.leaderboard:<k> validation, scoring, ranking, and forgetActor purge.
// Pure JS: zero Node/DOM dependencies.

import { SLUG_KEY_RE } from "./rules.js";

export const MAX_LEADERBOARDS_PER_WORLD = 16;
export const MAX_LEADERBOARD_TITLE = 80;
export const MAX_LEADERBOARD_UNIT = 16;
export const MIN_LEADERBOARD_ENTRIES = 1;
export const MAX_LEADERBOARD_ENTRIES = 100;
export const DEFAULT_LEADERBOARD_ENTRIES = 25;

const ALLOWED_KEYS = new Set(["title", "order", "update", "unit", "decimals", "maxEntries"]);
const ALLOWED_ORDER = new Set(["desc", "asc"]);
const ALLOWED_UPDATE = new Set(["best", "latest", "increment"]);

/** Validate `@world.leaderboard:<k>` component value. Returns null or `{ code, reason, fix }`. */
export function checkLeaderboardDef(at, v, comp) {
  if (typeof comp === "string") {
    const slug = comp.startsWith("leaderboard:") ? comp.slice(12) : comp;
    if (!SLUG_KEY_RE.test(slug)) {
      return { code: "schema", reason: `${at}: leaderboard key '${slug}' must match SLUG_KEY`, fix: "use lowercase slug like 'golf-par'" };
    }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { title: 'Course Record', order: 'asc', update: 'best', unit: 'strokes' }" };
  }
  for (const k of Object.keys(v)) {
    if (!ALLOWED_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: title, order, update, unit, decimals, maxEntries" };
    }
  }
  if (v.title !== undefined && (typeof v.title !== "string" || v.title.length > MAX_LEADERBOARD_TITLE)) {
    return { code: "shape", reason: `${at}.title must be a string <= ${MAX_LEADERBOARD_TITLE} chars`, fix: "shorten title" };
  }
  if (v.order !== undefined && !ALLOWED_ORDER.has(v.order)) {
    return { code: "shape", reason: `${at}.order must be 'desc' or 'asc'`, fix: "use 'asc' for golf/speedruns or 'desc' for high scores" };
  }
  if (v.update !== undefined && !ALLOWED_UPDATE.has(v.update)) {
    return { code: "shape", reason: `${at}.update must be 'best', 'latest', or 'increment'`, fix: "use 'best', 'latest', or 'increment'" };
  }
  if (v.unit !== undefined && (typeof v.unit !== "string" || v.unit.length > MAX_LEADERBOARD_UNIT)) {
    return { code: "shape", reason: `${at}.unit must be a string <= ${MAX_LEADERBOARD_UNIT} chars`, fix: "use a short unit like 'pts' or 'strokes'" };
  }
  if (v.decimals !== undefined && (!Number.isInteger(v.decimals) || v.decimals < 0 || v.decimals > 3)) {
    return { code: "bounds", reason: `${at}.decimals must be an integer 0..3`, fix: "set decimals to 0, 1, 2, or 3" };
  }
  if (v.maxEntries !== undefined && (!Number.isInteger(v.maxEntries) || v.maxEntries < MIN_LEADERBOARD_ENTRIES || v.maxEntries > MAX_LEADERBOARD_ENTRIES)) {
    return { code: "bounds", reason: `${at}.maxEntries must be an integer 1..100`, fix: "set maxEntries between 1 and 100" };
  }
  return null;
}

/** Normalized leaderboard config with defaults. */
export function leaderboardConfig(v) {
  const src = v && typeof v === "object" ? v : {};
  return {
    title: typeof src.title === "string" ? src.title : "",
    order: ALLOWED_ORDER.has(src.order) ? src.order : "desc",
    update: ALLOWED_UPDATE.has(src.update) ? src.update : "best",
    unit: typeof src.unit === "string" ? src.unit : "",
    decimals: Number.isInteger(src.decimals) ? Math.max(0, Math.min(3, src.decimals)) : 0,
    maxEntries: Number.isInteger(src.maxEntries) ? Math.max(MIN_LEADERBOARD_ENTRIES, Math.min(MAX_LEADERBOARD_ENTRIES, src.maxEntries)) : DEFAULT_LEADERBOARD_ENTRIES,
  };
}

export const leaderboardAddr = (slug) => `@world/leaderboard:${slug}.entries`;

function sortEntries(entries, order) {
  return [...entries].sort((a, b) => {
    const diff = order === "asc" ? a.score - b.score : b.score - a.score;
    if (diff !== 0) return diff;
    if ((a.at ?? 0) !== (b.at ?? 0)) return (a.at ?? 0) - (b.at ?? 0);
    return String(a.actor) < String(b.actor) ? -1 : String(a.actor) > String(b.actor) ? 1 : 0;
  });
}

function isBetter(order, next, prev) {
  return order === "asc" ? next < prev : next > prev;
}

/** Format a numeric score with decimals & optional unit. */
export function formatLeaderboardScore(score, cfg) {
  const num = Number(score);
  if (!Number.isFinite(num)) return "0";
  const str = cfg.decimals > 0 ? num.toFixed(cfg.decimals) : String(Math.round(num));
  return cfg.unit ? `${str} ${cfg.unit}` : str;
}

/** Record a score for `actorId` on `@world/leaderboard:<slug>.entries` in `play` (`keep: "world"`).
 *  Returns `{ changed, rank, entry, entries }`. */
export function recordScore(play, slug, def, actorId, value, now = Date.now()) {
  if (!play || typeof actorId !== "string" || !actorId) return { changed: false, rank: null, entry: null, entries: [] };
  if (typeof value !== "number" || !Number.isFinite(value)) return { changed: false, rank: null, entry: null, entries: [] };
  const cfg = leaderboardConfig(def);
  const addr = leaderboardAddr(slug);
  const raw = play.getValue(addr, null);
  const current = Array.isArray(raw) ? raw.filter((e) => e && typeof e.actor === "string" && typeof e.score === "number" && Number.isFinite(e.score)) : [];
  const ts = Math.floor(now);

  const idx = current.findIndex((e) => e.actor === actorId);
  let nextEntries;
  let changed = false;

  if (idx >= 0) {
    const prev = current[idx];
    let nextScore = value;
    if (cfg.update === "increment") {
      nextScore = prev.score + value;
      changed = nextScore !== prev.score;
    } else if (cfg.update === "best") {
      if (!isBetter(cfg.order, value, prev.score)) {
        const sorted = sortEntries(current, cfg.order).slice(0, cfg.maxEntries);
        const r = sorted.findIndex((e) => e.actor === actorId);
        return { changed: false, rank: r >= 0 ? r + 1 : null, entry: prev, entries: sorted };
      }
      changed = true;
    } else {
      // latest
      changed = value !== prev.score || ts !== prev.at;
    }
    nextEntries = current.map((e, i) => (i === idx ? { actor: actorId, score: nextScore, at: ts } : e));
  } else {
    changed = true;
    nextEntries = [...current, { actor: actorId, score: value, at: ts }];
  }

  const sorted = sortEntries(nextEntries, cfg.order).slice(0, cfg.maxEntries);
  const rankIdx = sorted.findIndex((e) => e.actor === actorId);
  if (changed) {
    play.set(addr, sorted, { actor: null, keep: "world", seenBy: "everyone", by: actorId, ts });
  }
  return { changed, rank: rankIdx >= 0 ? rankIdx + 1 : null, entry: rankIdx >= 0 ? sorted[rankIdx] : null, entries: sorted };
}

/** Read ranked leaderboard rows with live name resolution. */
export function readLeaderboard(play, slug, def, resolveName = (a) => a) {
  const cfg = leaderboardConfig(def);
  const raw = play?.getValue?.(leaderboardAddr(slug), null);
  const entries = Array.isArray(raw) ? sortEntries(raw, cfg.order).slice(0, cfg.maxEntries) : [];
  return entries.map((e, i) => ({
    rank: i + 1,
    actor: e.actor,
    name: typeof resolveName === "function" ? (resolveName(e.actor) ?? e.actor) : e.actor,
    score: e.score,
    formatted: formatLeaderboardScore(e.score, cfg),
    at: e.at ?? 0,
  }));
}

/** Purge `actorId` from every `@world.leaderboard:<k>` entry list (`forgetActor` support). */
export function forgetLeaderboardActor(play, st, actorId, now = Date.now()) {
  if (!play || !actorId) return 0;
  let removed = 0;
  const wc = st?.entities?.["@world"]?.c ?? {};
  const slugs = new Set();
  for (const k of Object.keys(wc)) {
    if (k.startsWith("leaderboard:")) slugs.add(k.slice(12));
  }
  // Also scan play store entries directly in case a leaderboard component was edited
  if (typeof play.snapshot === "function") {
    for (const addr of Object.keys(play.snapshot().world ?? {})) {
      const m = /^@world\/leaderboard:([^.]+)\.entries$/.exec(addr);
      if (m) slugs.add(m[1]);
    }
  }
  for (const slug of slugs) {
    const addr = leaderboardAddr(slug);
    const raw = play.getValue(addr, null);
    if (!Array.isArray(raw)) continue;
    const filtered = raw.filter((e) => e && e.actor !== actorId);
    if (filtered.length !== raw.length) {
      removed += raw.length - filtered.length;
      play.set(addr, filtered, { actor: null, keep: "world", seenBy: "everyone", by: null, ts: Math.floor(now) });
    }
  }
  return removed;
}

export const WEATHERS = ['clear', 'fair', 'sunshower', 'overcast', 'rain', 'storm', 'cyclone', 'darkstorm'];
export const CLOUDS = ['clear', 'cumulus', 'stratus', 'cirrus'];

const _tzFmt = new Map();
function tzFormatter(tz) {
  if (_tzFmt.has(tz)) return _tzFmt.get(tz);
  let f = null;
  try {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour12: false, hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
  } catch { }
  _tzFmt.set(tz, f);
  return f;
}

export const isRealClock = (sky) => !!sky && typeof sky.tz === 'string';
/** Whether a sky moves by itself (a rate, the wall clock, a forecast): the client re-renders it ~1 Hz (sky.js updateSky). */
export const skyTicks = (sky) => !!sky && ((sky.rate ?? 0) !== 0 || isRealClock(sky) || !!sky.forecast);
/** The rated clock's hour at tMs: hours + rate × elapsed since ts. */
export function ratedHoursAt(sky, tMs) {
  if (!sky) return 12;
  return ((sky.hours ?? 12) + (sky.rate ?? 0) * (tMs - (sky.ts ?? tMs)) / 3600e3 + 24000) % 24;
}
/** The hour of day a sky's authored epoch implies at time `tMs`. This is THE
 *  formula — sky.js's sun calls it, and the fold's rebase calls its rated half
 *  (ratedHoursAt), which is what keeps a weather verb from snapping the day (see
 *  foldSkyEntry). No ambient Date.now() even in clock mode: the wall hour is
 *  derived from the caller's tMs, so tests can freeze time and every plane
 *  derives identically. */
export function hoursAt(sky, tMs) {
  if (!sky) return 12;
  if (isRealClock(sky)) {
    const f = tzFormatter(sky.tz ?? 'America/Los_Angeles');
    if (f) {
      const get = Object.fromEntries(f.formatToParts(new Date(tMs)).map((p) => [p.type, p.value]));
      return (Number(get.hour) % 24) + Number(get.minute) / 60 + Number(get.second) / 3600;
    }
  }
  return ratedHoursAt(sky, tMs);
}

function hashSeed(seed) {
  const s = String(seed ?? 1);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function segRng(seed, idx) {
  let h = (seed ^ Math.imul(idx + 1, 0x9e3779b9)) >>> 0;
  return () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DWELL_FLOOR_S = 60;
const DWELL_CAP_S = 6 * 3600;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(x) ? x : lo));

/** A forecast policy's old field names → today's: the door refuses them, naming today's (the sky act and a set of the sky). */
export const FORECAST_WAS = Object.freeze({ dwellSec: 'dwell', transitionSec: 'transition' });
/** The door's refusal for a forecast that says an old field name, or null. @param {any} f @param {string} at */
export function forecastSpellingRefusal(f, at) {
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  for (const [old, now] of Object.entries(FORECAST_WAS)) if (Object.hasOwn(f, old))
    return { code: 'schema', reason: `${at}.forecast: '${old}' is the old spelling of '${now}'`, fix: `forecast {…, ${now}: …}`, didYouMean: [now] };
  return null;
}
/** Validate + normalize an authored policy bag. Returns null when the bag
 *  doesn't amount to a usable policy (no valid states, not an object) —
 *  callers treat null as "forecast off". */
export function normalizePolicy(f) {
  if (!f || typeof f !== 'object') return null;
  const states = [];
  for (const s of Array.isArray(f.states) ? f.states : []) {
    const name = typeof s === 'string' ? s : s?.state;
    const weight = (s && typeof s === 'object' && Number.isFinite(s.weight)) ? Math.max(0, s.weight) : 1;
    if (WEATHERS.includes(name) && weight > 0) states.push({ state: name, weight });
  }
  if (!states.length) return null;
  const d = Array.isArray(f.dwell) ? f.dwell : [600, 1800];
  const dwellMin = clamp(d[0], DWELL_FLOOR_S, DWELL_CAP_S);
  const dwellMax = clamp(d[1] ?? dwellMin, dwellMin, DWELL_CAP_S);
  const k = Array.isArray(f.k) ? f.k : [0.7, 1];
  const kMin = clamp(k[0], 0.1, 1.5);
  const kMax = clamp(k[1] ?? kMin, kMin, 1.5);
  return {
    seed: hashSeed(f.seed),
    states,
    dwellMinMs: dwellMin * 1000,
    dwellMaxMs: dwellMax * 1000,
    kMin, kMax,
    transitionSec: clamp(f.transition ?? 30, 1, Math.min(600, dwellMin)),
    epoch: Number.isFinite(f.epoch) ? f.epoch : 0,
    seq: f.seq, by: f.by,
  };
}

function pickState(states, prev, r) {
  const pool = states.filter((s) => s.state !== prev);
  const use = pool.length ? pool : states;
  let x = r() * use.reduce((t, s) => t + s.weight, 0);
  for (const s of use) { x -= s.weight; if (x < 0) return s.state; }
  return use[use.length - 1].state;
}

/** The forecast segment containing `nowMs`. Pure oracle: same answer from a
 *  cold walk or a resumed cursor (the returned segment IS the cursor — feed
 *  it back on the next tick and the walk is O(1) from then on). */
export function segmentAt(p, nowMs, cursor = null) {
  let idx = 0, start = p.epoch, prev = null;
  if (cursor && cursor.seed === p.seed && cursor.epoch === p.epoch
      && cursor.startMs <= nowMs && Number.isFinite(cursor.startMs)) {
    ({ idx, startMs: start, prevState: prev } = cursor);
  }
  for (;;) {
    const r = segRng(p.seed, idx);
    const dwellMs = p.dwellMinMs + r() * (p.dwellMaxMs - p.dwellMinMs);
    const state = pickState(p.states, prev, r);
    const k = p.kMin + r() * (p.kMax - p.kMin);
    const endMs = start + dwellMs;
    if (nowMs < endMs) {
      return { idx, startMs: start, endMs, state, k, prevState: prev, seed: p.seed, epoch: p.epoch };
    }
    prev = state; start = endMs; idx++;
  }
}

/** What the sky should SHOW at `nowMs` — the one question client, agent, and
 *  tests all ask. Sources:
 *    'authored' — no active policy; the folded weather verb is the truth
 *    'forecast' — the policy's current segment
 *    'manual'   — a weather verb landed inside the current segment; it holds
 *                 until the segment boundary, then the forecast resumes
 *  `cursor` in / `cursor` out keeps live ticking O(1); omit it for a cold
 *  (late-join / test) derivation. */
export function effectiveSky(sky, nowMs, cursor = null) {
  const authored = {
    source: 'authored',
    weather: WEATHERS.includes(sky?.weather) ? sky.weather : null,
    k: sky?.weatherIntensity ?? sky?.weatherK ?? 1,
    seconds: sky?.transition,
    cursor: null,
  };
  const p = normalizePolicy(sky?.forecast);
  if (!p || !p.epoch) return authored;
  const seg = segmentAt(p, Math.max(nowMs, p.epoch), cursor);
  const o = sky.override;
  if (o && WEATHERS.includes(o.state) && nowMs >= o.ts && o.ts >= seg.startMs && o.ts < seg.endMs) {
    return {
      source: 'manual', weather: o.state, k: o.k ?? 1,
      seconds: sky.transition, seg, cursor: seg,
      by: o.by, seq: o.seq, resumesMs: seg.endMs,
    };
  }
  return {
    source: 'forecast', weather: seg.state, k: seg.k,
    seconds: p.transitionSec, seg, cursor: seg,
    by: p.by, seq: p.seq, untilMs: seg.endMs,
    inTransition: nowMs - seg.startMs < p.transitionSec * 1000,
  };
}

/** Fold a `sky` or `weather` log entry onto the standing sky state. The
 *  sequencer, the live browser client, and the embodied agent all fold
 *  through here — one code path, three planes, no drift.
 *
 *  Server-owned stamps (`forecast.{epoch,seq,by}`, the whole `override` bag,
 *  and the top-level `seq`/`by`: the effective clock's provenance, issue #65)
 *  come from the ENTRY, never from the authored args, so a policy bag cannot
 *  spoof its own provenance. Exception: synthetic pre-history replay (negative
 *  seqs, a snapshot re-read as entries) passes stamps through untouched, or
 *  every late join would re-epoch the forecast.
 *
 *  A weather verb under a rated sky also REBASES `hours` to the hour the old
 *  epoch implies at the entry's ts, so the sun doesn't snap back on every
 *  weather change. */
export function foldSkyEntry(prev, { verb, args = {}, ts, seq, actor }) {
  const synthetic = (seq ?? 0) < 0;
  if (verb === 'sky') {
    const out = { ...args, ts: synthetic ? (args.ts ?? ts) : ts };
    if (!synthetic) {
      delete out.override;
      if (args.forecast && typeof args.forecast === 'object') {
        out.forecast = { ...args.forecast, epoch: ts, seq, by: actor };
      } else {
        delete out.forecast;
      }
      out.seq = seq; out.by = actor;
    }
    return out;
  }
  const base = args.keepSky === false ? {} : (prev ?? {});
  const out = { ...base, ...args, ts };
  delete out.keepSky;
  if ((base.rate ?? 0) !== 0 && args.hours == null) out.hours = ratedHoursAt(base, ts);
  if (!synthetic) {
    if (base.forecast) out.forecast = base.forecast; else delete out.forecast;
    if (base.forecast && WEATHERS.includes(args.weather)) {
      out.override = {
        state: args.weather,
        ...((args.weatherIntensity ?? args.weatherK) != null ? { k: args.weatherIntensity ?? args.weatherK } : {}),
        ts, seq, by: actor,
      };
    } else if (base.override) out.override = base.override;
    else delete out.override;
    if (base.seq != null) out.seq = base.seq; else delete out.seq;
    if (base.by != null) out.by = base.by; else delete out.by;
  }
  if (isRealClock(base)) { if (base.hours !== undefined) out.hours = base.hours; else delete out.hours; if (base.rate !== undefined) out.rate = base.rate; else delete out.rate;
    if ((base.rate ?? 0) !== 0) out.hours = ratedHoursAt(base, ts); }
  return out;
}

/** The canonical answer to "what clock governs this sky?" (issue #65) — no
 *  precedence folklore. Mirrors hoursAt's ACTUAL behavior, including the
 *  unknown-tz fallback: `mode` is what is effective right now, never what was
 *  merely requested. Shapes:
 *    { mode:'real',  tz, hour, seq?, by? }
 *    { mode:'rated', rate, hour, seq?, by?, requestedTz? }
 *    { mode:'fixed', hour, seq?, by?, requestedTz? }
 *  `requestedTz` appears only when a tz was authored that Intl
 *  cannot resolve — the fallback governs and says so. `seq`/`by` are the
 *  fold-stamped provenance of the sky entry that authored this bag. */
export function effectiveClock(sky, nowMs) {
  if (!sky) return { mode: 'fixed', hour: 12 };
  const hour = hoursAt(sky, nowMs);
  const prov = {
    ...(sky.seq != null ? { seq: sky.seq } : {}),
    ...(sky.by != null ? { by: sky.by } : {}),
  };
  if (isRealClock(sky)) {
    const tz = sky.tz ?? 'America/Los_Angeles';
    if (tzFormatter(tz)) return { mode: 'real', tz, hour, ...prov };
    const rate = sky.rate ?? 0;
    return rate !== 0
      ? { mode: 'rated', rate, hour, requestedTz: tz, ...prov }
      : { mode: 'fixed', hour, requestedTz: tz, ...prov };
  }
  const rate = sky.rate ?? 0;
  return rate !== 0 ? { mode: 'rated', rate, hour, ...prov } : { mode: 'fixed', hour, ...prov };
}

export function dayPhase(hours) {
  if (hours >= 5 && hours < 8) return 'dawn';
  if (hours >= 8 && hours < 18) return 'day';
  if (hours >= 18 && hours < 21) return 'dusk';
  return 'night';
}

export function describeSky(sky, nowMs) {
  if (!sky) return null;
  const bits = [];
  const ck = effectiveClock(sky, nowMs);
  bits.push(`hour ${ck.hour.toFixed(1)}${ck.mode === 'real'
    ? ` (real time, ${ck.tz})`
    : ck.mode === 'rated' ? ` (advancing ×${ck.rate})` : ''}${ck.requestedTz
    ? ` (requested real-time tz "${ck.requestedTz}" is unknown — fallback clock in effect)` : ''}`);
  const eff = effectiveSky(sky, nowMs);
  const mins = (t) => Math.max(0, Math.round((t - nowMs) / 60000));
  if (eff.source === 'forecast') {
    bits.push(`weather ${eff.weather} (forecast — policy sky seq ${eff.seq ?? '?'} by ${eff.by ?? '?'}, `
      + `seed ${sky.forecast?.seed ?? '?'}, seg ${eff.seg.idx}, ~${mins(eff.untilMs)}m to next)`);
  } else if (eff.source === 'manual') {
    bits.push(`weather ${eff.weather} (manual override by ${eff.by ?? '?'} seq ${eff.seq ?? '?'} — `
      + `forecast resumes in ~${mins(eff.resumesMs)}m)`);
  } else if (eff.weather) {
    bits.push(`weather ${eff.weather}`);
  }
  return bits.join(', ');
}

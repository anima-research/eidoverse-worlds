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

/** The hour of day a sky's authored epoch implies at time `tMs`. This is THE
 *  formula — sky.js's sun and the fold's rebase both call it, which is what
 *  keeps a weather verb from snapping the day (see foldSkyEntry). No ambient
 *  Date.now() even in clock mode: the wall hour is derived from the caller's
 *  tMs, so tests can freeze time and every plane derives identically. */
export function hoursAt(sky, tMs) {
  if (!sky) return 12;
  if (sky.clock === 'real') {
    const f = tzFormatter(sky.tz ?? 'America/Los_Angeles');
    if (f) {
      const get = Object.fromEntries(f.formatToParts(new Date(tMs)).map((p) => [p.type, p.value]));
      return (Number(get.hour) % 24) + Number(get.minute) / 60 + Number(get.second) / 3600;
    }
    const d = sky.dormantRated;
    if (d && typeof d === 'object') {
      return ((((d.hours ?? 12) + (d.rate ?? 0) * (tMs - (d.ts ?? sky.ts ?? tMs)) / 3600e3) % 24) + 24) % 24;
    }
  }
  return ((sky.hours ?? 12) + (sky.rate ?? 0) * (tMs - (sky.ts ?? tMs)) / 3600e3 + 24000) % 24;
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
  const d = Array.isArray(f.dwellSec) ? f.dwellSec : [600, 1800];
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
    transitionSec: clamp(f.transitionSec ?? 30, 1, Math.min(600, dwellMin)),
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
 *  it back on the next tick and the walk is O(1) from then on; fence #3). */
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
    k: sky?.weatherK ?? 1,
    seconds: sky?.weatherSeconds,
    cursor: null,
  };
  const p = normalizePolicy(sky?.forecast);
  if (!p || !p.epoch) return authored;
  const seg = segmentAt(p, Math.max(nowMs, p.epoch), cursor);
  const o = sky.override;
  if (o && WEATHERS.includes(o.state) && nowMs >= o.ts && o.ts >= seg.startMs && o.ts < seg.endMs) {
    return {
      source: 'manual', weather: o.state, k: o.k ?? 1,
      seconds: sky.weatherSeconds, seg, cursor: seg,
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

function sanitizeDormant(d) {
  if (!d || typeof d !== 'object') return null;
  const s = {};
  if (Number.isFinite(d.hours)) s.hours = d.hours;
  if (Number.isFinite(d.rate)) s.rate = d.rate;
  if (Number.isFinite(d.ts)) s.ts = d.ts;
  return (s.hours != null || s.rate != null) ? s : null;
}

function normalizeClock(out, prior) {
  delete out.dormantRated;
  if (out.clock === 'real') {
    const parked = {};
    if (Number.isFinite(out.hours)) parked.hours = out.hours;
    if (Number.isFinite(out.rate)) parked.rate = out.rate;
    const d = (parked.hours != null || parked.rate != null)
      ? { ...(prior ?? {}), ...parked, ts: out.ts }
      : prior;
    delete out.hours; delete out.rate;
    if (d) out.dormantRated = d;
  }
  return out;
}

/** Fold a `sky` or `weather` log entry onto the standing sky state. The
 *  sequencer, the live browser client, and the embodied agent all fold
 *  through here — one code path, three planes, no drift.
 *
 *  Server-owned stamps: `forecast.{epoch,seq,by}`, the whole `override` bag,
 *  and the top-level `seq`/`by` (which sky entry authored this bag — the
 *  effective clock's provenance, issue #65) come from the ENTRY, never from
 *  the authored args — a policy bag cannot spoof its own provenance. The one
 *  exception is synthetic pre-history replay (stateToEntries' negative seqs):
 *  those args ARE the already-stamped fold, so stamps pass through untouched —
 *  restamping them with the synthetic entry would re-epoch the forecast on
 *  every late join.
 *
 *  A weather verb under a rated sky also REBASES `hours` to the hour the old
 *  epoch implies at the entry's ts. Without this the merge re-epochs t0 while
 *  `hours` stays at the authored value, and the sun snaps back to it on every
 *  weather change — on both planes, live and fold. */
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
    return normalizeClock(out, sanitizeDormant(args.dormantRated));
  }
  const base = args.keepSky === false ? {} : (prev ?? {});
  const out = { ...base, ...args, ts };
  delete out.keepSky;
  if ((base.rate ?? 0) !== 0 && args.hours == null) out.hours = hoursAt(base, ts);
  if (!synthetic) {
    if (base.forecast) out.forecast = base.forecast; else delete out.forecast;
    if (base.forecast && WEATHERS.includes(args.weather)) {
      out.override = {
        state: args.weather,
        ...(args.weatherK != null ? { k: args.weatherK } : {}),
        ts, seq, by: actor,
      };
    } else if (base.override) out.override = base.override;
    else delete out.override;
    if (base.seq != null) out.seq = base.seq; else delete out.seq;
    if (base.by != null) out.by = base.by; else delete out.by;
  }
  if (base.clock === 'real') { delete out.hours; delete out.rate; }
  return normalizeClock(out, sanitizeDormant(base.dormantRated));
}

/** The canonical answer to "what clock governs this sky?" (issue #65) — no
 *  precedence folklore. Mirrors hoursAt's ACTUAL behavior, including the
 *  unknown-tz fallback: `mode` is what is effective right now, never what was
 *  merely requested. Shapes:
 *    { mode:'real',  tz, hour, seq?, by? }
 *    { mode:'rated', rate, hour, seq?, by?, requestedTz? }
 *    { mode:'fixed', hour, seq?, by?, requestedTz? }
 *  `requestedTz` appears only when `clock:'real'` was authored with a tz Intl
 *  cannot resolve — the fallback governs and says so. `seq`/`by` are the
 *  fold-stamped provenance of the sky entry that authored this bag. */
export function effectiveClock(sky, nowMs) {
  if (!sky) return { mode: 'fixed', hour: 12 };
  const hour = hoursAt(sky, nowMs);
  const prov = {
    ...(sky.seq != null ? { seq: sky.seq } : {}),
    ...(sky.by != null ? { by: sky.by } : {}),
  };
  if (sky.clock === 'real') {
    const tz = sky.tz ?? 'America/Los_Angeles';
    if (tzFormatter(tz)) return { mode: 'real', tz, hour, ...prov };
    const rate = (sky.dormantRated && typeof sky.dormantRated === 'object')
      ? (sky.dormantRated.rate ?? 0) : (sky.rate ?? 0);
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

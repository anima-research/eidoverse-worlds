// The web has no API for a flat display's refresh, and a rAF interval under load is longer than the refresh (a missed vsync
// doubles it), so the estimate is the fastest sustained cadence seen, read in pairs of intervals. Below 45 Hz nothing is
// believed: a 30 Hz panel and a 60 Hz panel vsync-locked at half rate both read a steady 33.3 ms.

const BLOCK = 15;
const PAIR_TOL = 0.12;
const AGREE = 0.02;
const RUN_MEDIAN = 9;
const MIN_HZ = 45;
const SLOW_PANEL_HZ = 57;
const SLOW_PANEL_BLOCKS = 8;
const RATES = [24, 30, 48, 50, 60, 72, 75, 80, 90, 100, 120, 144, 165, 240];
const MIN_MS = 2, MAX_MS = 100;

const snap = (hz) => {
  for (const r of RATES) if (Math.abs(hz - r) <= r * 0.04) return r;
  return Math.round(hz * 10) / 10;
};
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const agree = (a, b) => snap(a) === snap(b) || Math.abs(a - b) <= b * AGREE;

/** One estimator: note(ms) per frame interval; hz() is the estimate, or null while there is none worth trusting. */
export function makeRefreshEstimator() {
  let block = [];
  let best = 0;
  let run = [];
  let runLen = 0;
  const closeBlock = () => {
    const b = block; block = [];
    const pairs = [];
    for (let i = 1; i < b.length; i++) pairs.push(b[i - 1] + b[i]);
    const mean = pairs.reduce((a, x) => a + x, 0) / pairs.length;
    if (!pairs.every((p) => Math.abs(p - mean) <= mean * PAIR_TOL)) { run = []; runLen = 0; return; }
    const raw = (b.length * 1000) / b.reduce((a, x) => a + x, 0);
    if (run.length && !agree(raw, median(run))) { run = []; runLen = 0; }
    run.push(raw); runLen++;
    if (run.length > RUN_MEDIAN) run.shift();
    if (runLen < 2) return;
    const hz = snap(median(run));
    if (hz < MIN_HZ) return;
    if (hz < SLOW_PANEL_HZ && runLen < SLOW_PANEL_BLOCKS) return;
    if (hz > best) best = hz;
  };
  return {
    note(ms) {
      if (!(ms >= MIN_MS && ms <= MAX_MS)) { block = []; return; }
      block.push(ms);
      if (block.length >= BLOCK) closeBlock();
    },
    hz: () => best || null,
    reset() { block = []; best = 0; run = []; runLen = 0; },
    debug: () => ({ best, runLen, run: run.map((x) => +x.toFixed(2)), pending: block.length }),
  };
}

const flat = makeRefreshEstimator();
const xr = makeRefreshEstimator();
let wasPresenting = false;

export function noteFrameInterval(ms, presenting = false) {
  presenting = !!presenting;
  if (presenting !== wasPresenting) { xr.reset(); wasPresenting = presenting; }
  (presenting ? xr : flat).note(ms);
}

export const refreshEstimate = (presenting = false) => (presenting ? xr : flat).hz();

export function resetRefresh() { flat.reset(); xr.reset(); wasPresenting = false; }

export const refreshDebug = () => ({ flat: flat.debug(), xr: xr.debug() });

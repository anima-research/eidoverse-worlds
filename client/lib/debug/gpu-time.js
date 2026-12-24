// Three's per-context timestamp pool cannot nest, and EXT_disjoint_timer_query frames flagged DISJOINT must be discarded.
import { renderer, scene } from '../core.js';
import { reassertShadowPref, holdShadowCache } from '../render/light-rig.js';

const S = { on: false, supported: null, reason: null, gl: null, ext: null, active: null, pending: [], free: [],
  samples: [], ab: null, abResult: null };
const WINDOW = 120, MAX_PENDING = 8;

function probe() {
  if (S.supported !== null) return;
  const gl = renderer.backend?.gl ?? null;
  if (!gl) { S.supported = false; S.reason = 'WebGPU backend — the GPU timer needs WebGL 2 here'; return; }
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) { S.supported = false; S.reason = 'this browser does not expose EXT_disjoint_timer_query_webgl2'; return; }
  S.gl = gl; S.ext = ext; S.supported = true;
}

export function setGpuTimer(on) {
  probe();
  S.on = !!on && S.supported;
  if (!S.on) {
    S.samples.length = 0;
    if (S.ab && !S.ab.closing) { for (const [l, a] of S.ab.saved) l.shadow.autoUpdate = a; reassertShadowPref(); holdShadowCache(false); S.ab.resolve({ error: 'cancelled (gpu timer turned off)' }); }
    S.ab = null;
  }
  return gpuTimerState();
}
export const gpuTimerOn = () => S.on;

function poll() {
  const { gl, ext } = S;
  const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
  while (S.pending.length) {
    const p = S.pending[0];
    if (!gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) break;
    S.pending.shift();
    const ns = gl.getQueryParameter(p.q, gl.QUERY_RESULT);
    S.free.push(p.q);
    if (disjoint) continue;
    const ms = ns / 1e6;
    if (p.tag) { if (S.ab) S.ab[p.tag].push(ms); }
    else { S.samples.push(ms); if (S.samples.length > WINDOW) S.samples.shift(); }
  }
}

export function gpuBegin() {
  if (!S.on || S.active) return;
  poll();
  if (S.pending.length >= MAX_PENDING) return;
  const tag = S.ab && !S.ab.closing ? abStep() : null;
  const q = S.free.pop() ?? S.gl.createQuery();
  S.gl.beginQuery(S.ext.TIME_ELAPSED_EXT, q);
  S.active = { q, tag };
}
export function gpuEnd() {
  if (!S.active) return;
  S.gl.endQuery(S.ext.TIME_ELAPSED_EXT);
  S.pending.push(S.active);
  S.active = null;
}

const casters = () => { const out = []; scene.traverse((o) => { if (o.isLight && o.castShadow && o.shadow) out.push(o); }); return out; };

function abStep() {
  const ab = S.ab;
  if (ab.i >= ab.frames * 2) { finishAB(); return null; }
  const tag = ab.i++ % 2 ? 'held' : 'drawn';
  for (const [l] of ab.saved) l.shadow.autoUpdate = tag === 'drawn';
  return tag;
}
function finishAB() {
  const ab = S.ab;
  for (const [l, a] of ab.saved) l.shadow.autoUpdate = a;
  reassertShadowPref();
  holdShadowCache(false);
  S.ab = { ...ab, closing: true };
  setTimeout(() => {
    const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN);
    const d = mean(ab.drawn), h = mean(ab.held);
    S.abResult = { drawnMs: +d.toFixed(2), heldMs: +h.toFixed(2), shadowPassMs: +(d - h).toFixed(2),
      frames: `${ab.drawn.length}/${ab.held.length}`, casters: ab.saved.length };
    ab.resolve(S.abResult);
    if (S.ab?.resolve === ab.resolve) S.ab = null;
  }, 500);
}

/** A/B the shadow-map draw: `frames` frames re-rendering the maps, interleaved with `frames` holding them. */
export function measureShadowPass(frames = 60) {
  probe();
  if (!S.supported) return Promise.resolve({ error: S.reason });
  if (S.ab) return Promise.resolve({ error: 'a measurement is already running' });
  if (!S.on) setGpuTimer(true);
  const saved = casters().map((l) => [l, l.shadow.autoUpdate]);
  if (!saved.length) return Promise.resolve({ error: 'no shadow-casting light (shadows off?)' });
  holdShadowCache(true);
  return new Promise((resolve) => { S.ab = { frames, i: 0, saved, drawn: [], held: [], resolve }; });
}

export function gpuTimerState() {
  probe();
  const s = [...S.samples].sort((a, b) => a - b);
  const avg = s.length ? s.reduce((a, v) => a + v, 0) / s.length : null;
  const p95 = s.length ? s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] : null;
  return { supported: S.supported, reason: S.reason, on: S.on, frames: s.length,
    avgMs: avg == null ? null : +avg.toFixed(2), p95Ms: p95 == null ? null : +p95.toFixed(2),
    measuring: !!S.ab, abStepping: !!S.ab && !S.ab.closing, shadowPass: S.abResult };
}

export function gpuLine() {
  const st = gpuTimerState();
  if (!st.supported) return `gpu: unavailable — ${st.reason}`;
  if (!st.on) return 'gpu: timer off';
  if (!st.frames) return 'gpu: measuring…';
  return `gpu ${st.avgMs.toFixed(1)} ms avg · ${st.p95Ms.toFixed(1)} p95 (${st.frames} frames)`;
}
export function shadowPassLine() {
  const r = S.abResult;
  if (S.ab) return 'shadow pass: measuring…';
  if (!r) return 'shadow pass: not measured';
  return `shadow pass ${r.shadowPassMs.toFixed(2)} ms/frame (drawn ${r.drawnMs} vs held ${r.heldMs}; ${r.casters} caster light${r.casters === 1 ? '' : 's'})`;
}

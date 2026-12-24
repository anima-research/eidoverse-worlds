import { sendOps } from './writes.js';
import * as OP from '../../../shared/requests.js';
import { withoutDropped } from '../../../shared/protocol/component-spec.js';
import { bus, report } from '../base.js';
import { serverNow } from '../server-clock.js';
import { defsRegistry } from '../defs.js';
import { selectRow } from './rows.js';
import { gradientBar } from './gradient-bar.js';
import { isGradient } from '../../../shared/gradient.js';
import { previewSky, skyArgs, skyImpl, WEATHERS, CLOUDS } from '../sky/sky.js';
import { loggedSky, skyPreviewing, skyRendering, skyDegraded, skyExtrasAvailable, getCloudQuality, cloudsOffByBudget } from '../sky/sky.js';
import { loggedEnvironment, previewEnvironment } from '../sky/sky.js';
import { effectiveClock } from '../../../shared/forecast.js';
import { stateLines } from '../ui/override-status.js';

const SLIDERS = [
  ['hours', 'Time', 0, 24, 0.1, 12],
  ['rate', 'Rate', 0, 48, 0.5, 0],
  ['azimuth', 'Azimuth', 0, 360, 5, 180],
  ['sun', 'Sun', 0, 2.5, 0.05, 1],
  ['ambient', 'Ambient', 0, 2.5, 0.05, 1],
  ['fill', 'Fill', 0, 2.5, 0.05, 1],
];
// the world's environment (its own component, not the sky's): written with a merge, only the fields you moved
const ENV_SLIDERS = [
  ['tonemapExposure', 'Exposure', 0.3, 1.8, 0.05, 1],
  ['fogDensity', 'Fog', 0, 0.054, 0.001, 0.018],
];

export function paintSky(body) {
  if (body.dataset.init) { body._sync?.(); body._readState?.(); return; }
  body.dataset.init = '1';
  body.innerHTML = '';
  const inputs = {};
  const commit = document.createElement('button');

  const lines = stateLines();
  lines.el.classList.add('sky-state');
  body.appendChild(lines.el);
  let lastLogged;   // undefined = never read; null = read, and no sky logged yet
  const readState = () => {
    const L = loggedSky();
    if (L !== lastLogged) {
      // someone (maybe you) logged a sky, the world's first included: follow it, unless you're mid-edit
      const first = lastLogged === undefined;
      lastLogged = L;
      if (L && !first && !commit.classList.contains('dirty')) body._sync?.();
    }
    if (!L) { lines.set('no sky logged yet', skyRendering() ? 'loading…' : null); return; }
    const a = L.args;
    const parts = [];
    if (a.system === 'skymesh') parts.push('basic sky');
    if (a.color != null) parts.push(isGradient(a.color) ? 'gradient' : 'one colour');
    const ec = effectiveClock({ ...a, ts: L.t0 }, serverNow());
    if (ec.mode === 'real') parts.push(`real clock (${ec.tz})`);
    else {
      const h = ((ec.hour % 24) + 24) % 24;
      parts.push(`${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`
        + `${ec.mode === 'rated' ? ' (running)' : ''}${ec.requestedTz ? ` (tz ${ec.requestedTz} not recognised)` : ''}`);
    }
    if (a.weather) parts.push(a.weather);
    const basic = a.system === 'skymesh' || !skyExtrasAvailable();
    const clouds = basic ? a.clouds : (CLOUDS.includes(a.clouds) ? a.clouds : 'cumulus');
    if (clouds) parts.push(`clouds ${clouds}`);
    if (a.world && a.world !== 'earth') parts.push(a.world);
    const you = [];
    if (skyRendering()) you.push('loading…');
    if (skyPreviewing()) you.push('previewing (not logged)');
    else if (commit.classList.contains('dirty')) you.push("your unsaved edits aren't shown — a new sky was logged");
    if (!basic && getCloudQuality() === 'off' && clouds !== 'clear') you.push(cloudsOffByBudget() ? 'no clouds (the shader limit: see the sky chip)' : 'no clouds (your clouds setting in Video settings is off)');
    if (skyDegraded() && a.system !== 'skymesh') you.push("the basic sky (this GPU can't run the full one)");
    else if (!skyExtrasAvailable() && a.system === 'eidoverse') you.push('built-in sky (detailed sky extras not installed)');
    lines.set(parts.join(' · '), you.join(' · '));
  };
  bus.on('sky-state', readState);
  bus.on('sky-degraded', readState);
  setInterval(() => { if (body.getClientRects().length) readState(); }, 30000);
  body._readState = readState;

  const local = {};
  const preview = (patch) => {
    Object.assign(local, patch);
    previewSky({ ...gather() }).catch((e) => report('sky preview', e));
    commit.classList.add('dirty');
  };

  const gather = () => {
    const a = { ...withoutDropped('sky', loggedSky()?.args ?? {}), ...local };
    for (const [key, , , , , dflt] of SLIDERS) {
      const v = Number(inputs[key].value);
      if (key === 'hours' || key === 'azimuth' || v !== dflt) a[key] = key === 'azimuth' ? v * Math.PI / 180 : v;
    }
    delete a.world;
    return a;
  };

  const mkRow = (label, ...nodes) => {
    const row = document.createElement('div');
    row.className = 'row wide';
    const nm = document.createElement('span');
    nm.className = 'nm'; nm.textContent = label;
    const ctl = document.createElement('span');
    ctl.className = 'ctl'; ctl.append(...nodes);
    row.append(nm, ctl);
    return row;
  };

  const presetWrap = document.createElement('div');
  presetWrap.style.cssText = 'display:flex; flex-wrap:wrap; gap:3px; margin-bottom:4px;';
  const fillPresets = () => defsRegistry().then((reg) => {
    presetWrap.innerHTML = '';
    for (const [name, vals] of Object.entries(reg.skyPresets ?? {})) {
      const b = document.createElement('button');
      b.textContent = name;
      b.style.flex = '1 0 auto';
      b.onclick = () => {
        if (vals.hours != null) inputs.hours.value = vals.hours;
        if (vals.clouds) cl.value = vals.clouds;
        inputs.hours.dispatchEvent(new Event('input'));
        preview({ ...vals });
      };
      presetWrap.appendChild(b);
    }
  }).catch((e) => report('sky presets', e));
  fillPresets();
  bus.on('defs-updated', fillPresets);
  body.appendChild(presetWrap);

  const { row: wxRow, select: wx } = selectRow('Weather', WEATHERS, null,
    (v) => preview({ weather: v, transition: 12 }));
  body.appendChild(wxRow);

  const { row: clRow, select: cl } = selectRow('Clouds', CLOUDS, 'cumulus',
    (v) => preview({ clouds: v }));
  body.appendChild(clRow);

  const { row: syRow, select: sy } = selectRow('Sky', [['skymesh', 'SkyMesh (built-in)'], ['eidoverse', 'Detailed (extras)']], 'skymesh',
    (v) => preview({ system: v }));
  body.appendChild(syRow);
  // the sky's own colour: written as you let go (a merge of `color` alone), so each drag is one act and one undo, and the
  // unsaved sliders stay unsaved
  const bar = gradientBar({ label: 'Sky colour', none: 'The sky\'s own', ends: ['horizon', 'straight up'], start: { flat: 0x7fb2e5, gradient: [0xff7ab8, 0x4a2a8a] },
    preview: (color) => previewSky({ ...gather(), color: color ?? undefined }).catch((e) => report('sky preview', e)),
    commit: async (color) => { const before = loggedSky();
      const r = await sendOps([OP.set('@world', 'sky', { color }, { merge: true })], { what: 'the sky colour', expect: false });
      if (!r?.ok && loggedSky() === before && before) { bar.set(before.args.color); previewSky({ ...gather(), color: before.args.color }).catch((e) => report('sky preview', e)); } } });   // refused: what stands
  body.appendChild(bar.el);
  const BASIC_ONLY = new Set(['azimuth', 'fill']);
  const basicRows = [];
  const syncBasicOnly = () => {
    const dead = skyImpl() === 'eidoverse';
    const hasExtras = skyExtrasAvailable();
    const detailedOpt = [...sy.options].find((o) => o.value === 'eidoverse');
    if (detailedOpt && detailedOpt.disabled !== !hasExtras) detailedOpt.disabled = !hasExtras;
    if (!hasExtras && !skyArgs().system && sy.value === 'eidoverse') sy.value = 'skymesh';
    for (const { row, input } of basicRows) {
      if (input.disabled !== dead) input.disabled = dead;
      const d = dead ? 'none' : '';
      if (row.style.display !== d) row.style.display = d;
    }
  };

  for (const [key, label, min, max, step, dflt] of SLIDERS) {
    const input = document.createElement('input');
    input.type = 'range';
    input.min = min; input.max = max; input.step = step; input.value = dflt;
    const val = document.createElement('span');
    val.className = 'v';
    val.textContent = dflt;
    input.oninput = () => {
      val.textContent = input.value;
      previewSky(gather()).catch((e) => report('sky preview', e));
      commit.classList.add('dirty');
    };
    inputs[key] = input;
    const row = mkRow(label, input, val);
    if (BASIC_ONLY.has(key)) basicRows.push({ row, input });
    body.appendChild(row);
  }
  const envInputs = {}, envTouched = new Set();
  let envDirty = false;
  const envGather = () => Object.fromEntries([...envTouched].map((k) => [k, Number(envInputs[k].value)]));
  for (const [key, label, min, max, step, dflt] of ENV_SLIDERS) {
    const input = document.createElement('input');
    input.type = 'range';
    input.min = min; input.max = max; input.step = step; input.value = dflt;
    const val = document.createElement('span');
    val.className = 'v';
    val.textContent = dflt;
    input.oninput = () => {
      val.textContent = input.value;
      envTouched.add(key); envDirty = true;
      previewEnvironment({ ...loggedEnvironment(), ...envGather() });
      commit.classList.add('dirty');
    };
    envInputs[key] = input;
    const row = mkRow(label, input, val);
    row.title = 'the world\'s environment, not the sky: it holds whatever lights the world';
    body.appendChild(row);
  }
  const syncEnv = () => {
    if (envDirty) return;
    const e = loggedEnvironment();
    for (const [key, , , , , dflt] of ENV_SLIDERS) {
      envInputs[key].value = e[key] ?? dflt;
      envInputs[key].parentNode.querySelector('.v').textContent = envInputs[key].value;
    }
  };
  bus.on('environment-state', syncEnv);
  syncBasicOnly();
  bus.on('sky-ready', syncBasicOnly);
  bus.on('sky-state', syncBasicOnly);

  const { row: ckRow, select: ck } = selectRow('Clock',
    [['', 'Authored (slider)']], '', null);
  const fillClocks = () => defsRegistry().then((reg) => {
    const sa = skyArgs(); const want = typeof sa.tz === 'string' ? sa.tz : ck.value;
    ck.textContent = '';
    ck.appendChild(new Option('Authored (slider)', ''));
    for (const c of Object.values(reg.skyClocks ?? {})) {
      if (c?.tz) ck.appendChild(new Option(c.label ?? c.tz, c.tz));
    }
    if (want && ![...ck.options].some((o) => o.value === want)) {
      ck.appendChild(new Option(`real time — ${want}`, want));
    }
    ck.value = want;
  }).catch((e) => report('sky clocks', e));
  fillClocks();
  bus.on('defs-updated', fillClocks);
  const syncClockUi = () => {
    const g = gather(); const real = typeof g.tz === 'string' && g.tz !== '';
    for (const k of ['hours', 'rate']) {
      const input = inputs[k], row = input?.closest?.('.row') ?? input?.parentNode; if (!input || !row) continue;
      input.disabled = real;
      const d = real ? 'none' : '';
      if (row.style.display !== d) row.style.display = d;
    }
    presetWrap.title = real ? 'under a real clock the presets set the look, not the hour' : '';
  };
  ck.onchange = () => {
    if (ck.value !== '') local.tz = ck.value;
    else {
      local.tz = undefined;
    }
    syncClockUi();
    previewSky(gather()).catch((e) => report('sky preview', e));
    commit.classList.add('dirty');
  };
  syncClockUi();
  ckRow.title = 'real time: the sun tracks the named city’s actual clock — noon is noon';
  body.appendChild(ckRow);

  commit.textContent = '✓ Log to world';
  commit.title = 'Share this sky with everyone, permanently';
  let loggedTimer = 0, commitSeq = 0;
  commit.onclick = async () => {
    // clean at once, so the write's own echo (which can beat its reply) forgets `local`; a refusal makes it unsaved again.
    // A ✓ logged still showing is the last write's, not this one's
    clearTimeout(loggedTimer); commit.textContent = '✓ Log to world';
    commit.classList.remove('dirty');
    const seq = ++commitSeq;
    const before = loggedSky();
    const envPatch = envDirty && envTouched.size ? envGather() : null;
    envDirty = false; envTouched.clear();   // clean at once, as the sky's mark is; a refusal makes it unsaved again
    const ops = [{ verb: 'sky', args: gather() }, ...(envPatch ? [OP.set('@world', 'environment', envPatch, { merge: true })] : [])];
    const r = await sendOps(ops, { what: envPatch ? 'the sky and its environment' : 'the sky', expect: false });
    if (seq !== commitSeq) return;
    // writes.js said why; never "logged" (G2-084). Unsaved again only if no log landed meanwhile (a timeout that landed,
    // or someone else's sky): then the log speaks, and an unsaved mark would sit over its values
    if (!r?.ok) {
      if (loggedSky() === before) commit.classList.add('dirty');
      if (envPatch && !envDirty) { for (const k of Object.keys(envPatch)) envTouched.add(k); envDirty = true; commit.classList.add('dirty'); }
      return;
    }
    commit.textContent = '✓ Logged';
    loggedTimer = setTimeout(() => { commit.textContent = '✓ Log to world'; }, 1200);
  };
  body.appendChild(commit);

  body._sync = () => {
    if (!commit.classList.contains('dirty')) for (const k of Object.keys(local)) delete local[k];
    const a = skyArgs();
    for (const [key, , , , , dflt] of SLIDERS) {
      inputs[key].value = key === 'azimuth' ? (typeof a.azimuth === 'number' ? +(a.azimuth * 180 / Math.PI).toFixed(1) : dflt) : (a[key] ?? dflt);
      inputs[key].parentNode.querySelector('.v').textContent = inputs[key].value;
    }
    if (a.weather) wx.value = a.weather;
    if (a.clouds) cl.value = a.clouds;
    bar.set(a.color);
    sy.value = a.system === 'skymesh' || (!a.system && !skyExtrasAvailable()) ? 'skymesh' : 'eidoverse';
    const realTz = typeof a.tz === 'string' ? a.tz : '';
    ck.value = realTz;
    if (realTz && ck.value !== realTz) fillClocks();
    syncClockUi();
    syncBasicOnly();
    syncEnv();
  };
  body._sync();
  readState();
}

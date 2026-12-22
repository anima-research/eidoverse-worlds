import { sendOps } from './writes.js';
import { bus, report } from '../base.js';
import { serverNow } from '../serverclock.js';
import { defsRegistry } from '../defs.js';
import { flashHint } from '../ui/ui.js';
import { selectRow } from './rows.js';
import { previewSky, skyArgs, skyImpl, WEATHERS, CLOUDS, SKY_QUALITY, skyQuality, setSkyQuality,
  CLOUD_QUALITY, getCloudChoice, setCloudQuality, cloudCap, skyInXR } from '../sky/sky.js';
import { GRASS_QUALITY, getGrassQuality, setGrassQuality,
  getGrassDensity, getGrassShed, getGrassApplied } from '../terrain.js';
import { MODEL_QUALITY } from '../render/lod_policy.js';
import { loggedSky, skyPreviewing, skyRendering, skyDegraded, skyExtrasAvailable, getCloudQuality, cloudsOffByBudget } from '../sky/sky.js';
import { effectiveClock } from '../../../shared/forecast.js';
import { stateLines } from '../ui/statelines.js';
import { modelQuality, dialModelQuality } from '../realize/models.js';

const SLIDERS = [
  ['hours', 'Time', 0, 24, 0.1, 12],
  ['rate', 'Rate', 0, 48, 0.5, 0],
  ['azimuth', 'Azimuth', 0, 360, 5, 180],
  ['sun', 'Sun', 0, 2.5, 0.05, 1],
  ['ambient', 'Ambient', 0, 2.5, 0.05, 1],
  ['fill', 'Fill', 0, 2.5, 0.05, 1],
  ['exposure', 'Exposure', 0.3, 1.8, 0.05, 1],
  ['fog', 'Fog', 0, 3, 0.05, 1],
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
    if (a.gradient) parts.push('gradient sky');
    else if (a.system === 'skymesh') parts.push('basic sky');
    const ec = effectiveClock({ ...a, ts: L.t0 }, serverNow());
    if (ec.mode === 'real') parts.push(`real clock (${ec.tz})`);
    else {
      const h = ((ec.hour % 24) + 24) % 24;
      parts.push(`${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`
        + `${ec.mode === 'rated' ? ' (running)' : ''}${ec.requestedTz ? ` (tz ${ec.requestedTz} not recognised)` : ''}`);
    }
    if (a.weather) parts.push(a.weather);
    const basic = a.system === 'skymesh' || !!a.gradient || !skyExtrasAvailable();
    const clouds = basic ? a.clouds : (CLOUDS.includes(a.clouds) ? a.clouds : 'cumulus');
    if (clouds) parts.push(`clouds ${clouds}`);
    if (a.world && a.world !== 'earth') parts.push(a.world);
    const you = [];
    if (skyRendering()) you.push('loading…');
    if (skyPreviewing()) you.push('previewing (not logged)');
    else if (commit.classList.contains('dirty')) you.push("your unsaved edits aren't shown — a new sky was logged");
    if (!basic && getCloudQuality() === 'off' && clouds !== 'clear') you.push(cloudsOffByBudget() ? 'no clouds (the shader limit: see the sky chip)' : 'no clouds (your clouds⚙ is off)');
    if (skyDegraded() && a.system !== 'skymesh' && !a.gradient) you.push("the basic sky (this GPU can't run the full one)");
    else if (!skyExtrasAvailable() && a.system === 'eidoverse' && !a.gradient) you.push('built-in sky (detailed sky extras not installed)');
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
    const a = { ...skyArgs(), ...local };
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
    (v) => preview({ system: v, gradient: undefined }));
  body.appendChild(syRow);
  const { row: sqRow, select: sq } = selectRow('Detail ⚙', SKY_QUALITY, skyQuality(), (v) => { setSkyQuality(v); flashHint(`sky detail ${v}: applies when the sky is next built (reload to see it now)`); });
  sqRow.title = 'Local performance setting — not shared with the world'; void sq;
  body.appendChild(sqRow);

  const { row: cqRow, select: cq } = selectRow('Clouds ⚙', CLOUD_QUALITY, getCloudChoice(),
    (v) => { setCloudQuality(v); flashHint(`clouds: ${v} (yours only). The first time a setting is used, your GPU may pause a few seconds to compile it`); });
  cqRow.title = 'Local performance setting — not shared with the world';
  body.appendChild(cqRow);
  const cqNote = document.createElement('div');
  cqNote.className = 'cloud-cap-note';
  cqNote.style.cssText = 'font-size:10px;color:var(--dim);padding:0 2px 4px;line-height:1.35';
  cqNote.hidden = true;
  body.appendChild(cqNote);
  let inXR = skyInXR();
  const syncCap = () => {
    const live = [...cq.options].find((o) => o.value === 'high');
    if (live && live.disabled !== inXR) live.disabled = inXR;
    const cap = cloudCap();
    const text = inXR && cap ? `In VR your clouds run at medium (baked). High clouds march every pixel for each eye, which halves a headset's frame rate; your high setting comes back when you leave VR.` : '';
    if (cqNote.textContent !== text) cqNote.textContent = text;
    if (cqNote.hidden !== !text) cqNote.hidden = !text;
    cq.value = getCloudChoice();
  };
  bus.on('xr:state', (on) => { inXR = !!on; syncCap(); });
  bus.on('cloud-cap', syncCap);
  syncCap();

  const { row: gqRow, select: gq } = selectRow('Grass ⚙', GRASS_QUALITY, null, null);
  gq.setAttribute('aria-label', 'grass quality — local only, never shared with the world');
  const gqState = document.createElement('span');
  gqState.style.cssText = 'margin-left:auto; white-space:nowrap; color:var(--accent); font-size:10px;';
  gqState.setAttribute('aria-live', 'polite');
  const gqStateEye = document.createElement('span');
  gqStateEye.setAttribute('aria-hidden', 'true');
  const gqStateEar = document.createElement('span');
  gqStateEar.style.cssText = 'position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0);';
  gqState.append(gqStateEye, gqStateEar);
  gqRow.appendChild(gqState);
  const syncGrassRow = () => {
    gq.value = getGrassQuality();
    const shed = getGrassShed(), eff = getGrassDensity();
    const active = shed < 1 && gq.value !== 'off';
    const rep = getGrassApplied();
    const bad = rep.field && rep.status !== 'applied';
    if (bad) {
      const names = rep.strokes.filter((s) => !s.ok).map((s) => s.stroke).join(', ');
      gqStateEye.textContent = `⚠${rep.status}`;
      gqStateEar.textContent = `grass cap ${gq.value} ${rep.status}` +
        (names ? `: stroke ${names} has no working density dial` : '');
      gqRow.title = `your cap asked for ×${eff} but the renderer did not fully apply it` +
        ` (${rep.status}${names ? `: ${names}` : ''}) — affected strokes draw at their built density`;
      return;
    }
    gqStateEye.textContent = active ? `⚙${shed}→${eff}` : '';
    gqStateEar.textContent = active ? `auto governor dial ${shed}, drawing ${eff}` : '';
    gqRow.title = active
      ? `your cap: ${gq.value} — the auto governor's session dial is ×${shed}; the field draws the lower of the two`
      : 'local performance setting — not shared with the world';
  };
  gq.onchange = () => {
    setGrassQuality(gq.value);
    syncGrassRow();
    flashHint(`grass: ${gq.value} (yours only)`);
  };
  syncGrassRow();
  bus.on('grass-budget', syncGrassRow);
  body.appendChild(gqRow);

  const { row: mqRow, select: mq } = selectRow('Models ⚙',
    MODEL_QUALITY.map((v) => [v, v === 'auto' ? 'Auto' : v === 'full' ? 'Full detail' : 'Eco (reduce sooner)']),
    modelQuality.quality,
    (v) => flashHint(dialModelQuality(v)));
  mq.setAttribute('aria-label', 'model detail tier — local only, never shared with the world');
  mqRow.title = 'local performance setting — not shared with the world';
  body.appendChild(mqRow);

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
    const r = await sendOps([{ verb: 'sky', args: gather() }], { what: 'the sky', expect: false });
    if (seq !== commitSeq) return;
    // writes.js said why; never "logged" (G2-084). Unsaved again only if no log landed meanwhile (a timeout that landed,
    // or someone else's sky): then the log speaks, and an unsaved mark would sit over its values
    if (!r?.ok) { if (loggedSky() === before) commit.classList.add('dirty'); return; }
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
    sy.value = a.system === 'skymesh' || (!a.system && !skyExtrasAvailable()) ? 'skymesh' : 'eidoverse';
    const realTz = typeof a.tz === 'string' ? a.tz : '';
    ck.value = realTz;
    if (realTz && ck.value !== realTz) fillClocks();
    syncClockUi();
    syncBasicOnly();
    syncGrassRow();
  };
  body._sync();
  readState();
}

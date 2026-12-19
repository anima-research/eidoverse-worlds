import { makeSection, flashHint } from './ui.js';
import { selectRow as kitSelectRow, toggleRow as kitToggleRow, noteRow, syncReload, sectionCard, infoBadge } from '../edit/rows.js';
import { createResetGroup } from './settingsreset.js';
import { RENDER_SCALES, getRenderScale, setRenderScale,
  PARTICLE_TIERS, getParticleTier, setParticleTier,
  AVATAR_DETAILS, getAvatarDetail, setAvatarDetail, getFullDetail, setFullDetail } from '../render/governor.js';
import { shadowsOn, setShadows, shadowRes, setShadowRes, SHADOW_RES, CASTER_CHOICES, getCasterCeiling, setCasterCeiling } from '../render/lightrig.js';
import { ANISO_LEVELS, ANISO_DEFAULT, storedAnisotropy, setAnisotropy } from '../render/anisotropy.js';
import { backendName, PREF_MSAA, PREF_BACKEND, PREF_HEADSET_SEEN, WEBGPU_XR, WEBGPU_POSSIBLE, headsetSeenRecently } from '../core.js';
import { CONFIG, bus } from '../base.js';
import { FOLIAGE_MODES, getFoliageMode, setFoliageMode } from '../vegetation/foliage.js';
import { registerXRPanel } from '../xr/xrpanels.js';
import { allowUntrusted, setAllowUntrusted, UNTRUSTED_WORDS } from '../mediaprefs.js';
import { initConsentPanel } from './consentpanel.js';
import { myShadowPref, setMyShadowPref } from '../render/materials.js';

// storage can throw (private mode, quota) — never let a preference read kill the panel
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
const lsDel = (k) => { try { localStorage.removeItem(k); } catch { /* private mode */ } };
const selectRow = (label, hint, options, value, onChange) =>
  kitSelectRow(label, options, value, onChange, { hint, ariaLabel: `${label} — local only, never shared with the world` });
const checkRow = (label, hint, checked, onChange) =>
  kitToggleRow(label, () => checked, (on, _cb, row) => onChange(on, row), { hint });
const builtWith = (override) => `Applies on page reload (${override} in the URL overrides it).`;
const pct = (v) => v === 'auto' ? 'Auto (adaptive)' : `${Math.round(v * 100)}%`;
const SHADOW_LABELS = { 1024: 'Low (1024)', 2048: 'Medium (2048)', 4096: 'High (4096)' };
const capFirst = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

function videoFields() {
  const pick = (k, values, cur, label) => ({ t: 'list', label,
    rows: values.map((v) => ({ id: String(v), label: String(v), active: String(v) === String(cur),
      actions: String(v) === String(cur) ? [] : [{ k, label: 'use' }] })) });
  const msaaOn = (CONFIG.params.get('msaa') ?? lsGet(PREF_MSAA)) !== '0';
  return [
    { t: 'check', k: 'fulldetail', label: 'keep full detail', value: getFullDetail() },
    pick('scale', RENDER_SCALES, getRenderScale(), 'render scale'),
    { t: 'check', k: 'shadows', label: 'shadows', value: shadowsOn() },
    ...(shadowsOn() ? [pick('shadowres', SHADOW_RES, shadowRes(), 'shadow resolution'), pick('casters', CASTER_CHOICES, getCasterCeiling(), 'shadow casters'),
      { t: 'check', k: 'myshadow', label: 'my body casts a real shadow', value: myShadowPref() }] : []),
    pick('aniso', ANISO_LEVELS, storedAnisotropy(), 'texture filtering (on reload)'),
    pick('particles', PARTICLE_TIERS, getParticleTier(), 'particles'),
    pick('foliage', FOLIAGE_MODES, getFoliageMode(), 'textured transparency'),
    pick('detail', Object.keys(AVATAR_DETAILS), getAvatarDetail(), 'avatar detail'),
    { t: 'check', k: 'msaa', label: 'antialiasing (on reload)', value: msaaOn },
    { t: 'check', k: 'untrusted', label: UNTRUSTED_WORDS.label.toLowerCase(), value: allowUntrusted(), hint: UNTRUSTED_WORDS.hint },
  ];
}
function videoDispatch(k, v) {
  if (k === 'fulldetail') setFullDetail(!!v);
  else if (k === 'scale') setRenderScale(v);
  else if (k === 'shadows') setShadows(!!v);
  else if (k === 'shadowres') setShadowRes(+v);
  else if (k === 'casters') setCasterCeiling(+v);
  else if (k === 'myshadow') setMyShadowPref(!!v);
  else if (k === 'aniso') setAnisotropy(+v);
  else if (k === 'particles') setParticleTier(v);
  else if (k === 'foliage') setFoliageMode(v);
  else if (k === 'detail') setAvatarDetail(v);
  else if (k === 'msaa') lsSet(PREF_MSAA, v ? '1' : '0');
  else if (k === 'untrusted') setAllowUntrusted(!!v);
  else return;
  bus.emit('xr:repaint');
}

const BOOT_BACKEND_PREF = lsGet(PREF_BACKEND) || 'auto';
const BOOT_ANISO = storedAnisotropy();
const BOOT_MSAA = (CONFIG.params.get('msaa') ?? lsGet(PREF_MSAA)) !== '0';

export function initVideoPanel() {
  registerXRPanel({ id: 'settings', title: 'settings · video', fields: videoFields, dispatch: videoDispatch });
  makeSection('Video', (body) => {
    if (body.dataset.init) return;
    body.dataset.init = '1';
    const reset = createResetGroup('Video');

    const backend = backendName();
    const forced = CONFIG.params.has('webgl') || CONFIG.params.has('webgpu');
    const rpref = lsGet(PREF_BACKEND) || 'auto';
    const bootBackendPref = BOOT_BACKEND_PREF;
    const bootAniso = BOOT_ANISO;
    const bootMsaa = BOOT_MSAA;
    // HISTORY, not presence: nothing clears this when a headset is unplugged, and isSessionSupported stays
    // optimistic after one is switched off (mictoggle.js). So the copy says what is known: a headset was USED here.
    const headsetSeen = headsetSeenRecently();
    const autoTail = headsetSeen
      ? (WEBGPU_XR ? 'A headset has been used here before, and this browser supports WebGPU VR, so Auto uses WebGPU.'
                   : 'A headset has been used here before, so Auto uses WebGL 2 so VR enters without reloading.')
      : (WEBGPU_POSSIBLE ? 'No headset has been used here recently, so Auto uses WebGPU.' : 'WebGPU is unavailable here, so Auto uses WebGL 2.');
    const running = `Using ${backend === 'webgl' ? 'WebGL 2' : 'WebGPU'}${forced ? ' (set by URL)' : ''}. `;
    const applyRendererPref = (val, row) => {
      if (val === 'auto') lsDel(PREF_BACKEND); else lsSet(PREF_BACKEND, val);
      syncReload(row, val !== bootBackendPref, builtWith('?webgl=1 or ?webgpu=1'));
      const w = row.querySelector('.rwarn'); if (w) w.remove();
      if (val === 'webgpu' && headsetSeen && !WEBGPU_XR) {
        const warn = document.createElement('div'); warn.className = 'note rwarn';
        warn.style.cssText = 'margin-top:4px;opacity:.85';
        warn.textContent = '⚠ A headset has been used here, so entering VR will reload onto WebGL 2.';
        row.appendChild(warn);
      }
    };
    const { row: rrow, select: rsel } = selectRow('Renderer',
      `${running}${autoTail} Applies on reload.`,
      [['auto', 'Auto'], ['webgpu', 'Force WebGPU'], ['webgl', 'Force WebGL 2']],
      rpref,
      (val, row) => applyRendererPref(val, row));
    if (!WEBGPU_POSSIBLE) { const o = rrow.querySelector('select option[value=webgpu]'); if (o) { o.disabled = true; o.text = 'Force WebGPU (unavailable)'; } }
    reset.bind(rrow, { get: () => lsGet(PREF_BACKEND) || 'auto', def: 'auto', set: (v) => applyRendererPref(v, rrow), repaint: () => { rsel.value = lsGet(PREF_BACKEND) || 'auto'; } });

    const fdRow = checkRow('Keep full detail',
      'Disables automatic quality scaling when frame rate drops.',
      getFullDetail(), (on) => { setFullDetail(on); flashHint(on ? 'Keeping full detail' : 'Automatic quality scaling on'); });
    const fdCb = fdRow.querySelector('input');
    reset.bind(fdRow, { get: () => getFullDetail(), def: false, set: (v) => setFullDetail(!!v), repaint: () => { fdCb.checked = getFullDetail(); } });

    const { row: scaleRow, select: scaleSel } = selectRow('Render scale',
      'Internal rendering resolution relative to your screen. Auto adjusts under load.',
      RENDER_SCALES.map((v) => [v, pct(v)]), getRenderScale(),
      (v) => { setRenderScale(v); flashHint(`Render scale: ${pct(v)}`); });
    reset.bind(scaleRow, { get: () => getRenderScale(), def: 'auto', set: (v) => setRenderScale(v), repaint: () => { scaleSel.value = String(getRenderScale()); } });

    const { row: resRow, select: resSel } = selectRow('Shadow resolution',
      'Sharpness of cast shadows. Changes live.',
      SHADOW_RES.map((v) => [v, SHADOW_LABELS[v] ?? String(v)]), shadowRes(),
      (v) => { setShadowRes(+v); flashHint(`Shadow resolution: ${SHADOW_LABELS[+v] ?? v}`); });
    resRow.hidden = !shadowsOn();
    reset.bind(resRow, { get: () => shadowRes(), def: 2048, set: (v) => setShadowRes(+v), repaint: () => { resSel.value = String(shadowRes()); } });

    const { row: castRow, select: castSel } = selectRow('Shadow casters',
      'Maximum nearby objects casting shadows at once.',
      CASTER_CHOICES.map((v) => [v, `${v} nearest`]), getCasterCeiling(),
      (v) => { setCasterCeiling(+v); flashHint(`Shadow casters: ${v} nearest`); });
    castRow.hidden = !shadowsOn();
    reset.bind(castRow, { get: () => getCasterCeiling(), def: 24, set: (v) => setCasterCeiling(+v), repaint: () => { castSel.value = String(getCasterCeiling()); } });

    const meRow = checkRow('Own body shadow',
      'Cast a real shadow from your own avatar in addition to the foot contact shadow.',
      myShadowPref(), (on) => { setMyShadowPref(on); flashHint(`Own body shadow: ${on ? 'real' : 'blob only'}`); });
    const meCb = meRow.querySelector('input');
    meRow.hidden = !shadowsOn();
    reset.bind(meRow, { get: () => myShadowPref(), def: false, set: (v) => setMyShadowPref(!!v), repaint: () => { meCb.checked = myShadowPref(); } });

    const syncShadowVis = () => { const on = shadowsOn(); resRow.hidden = !on; castRow.hidden = !on; meRow.hidden = !on; };
    const shRow = checkRow('Shadows',
      'Turn off cast shadows for the biggest frame-rate gain on slower GPUs.',
      shadowsOn(), (on) => { setShadows(on); syncShadowVis(); flashHint(`Shadows: ${on ? 'on' : 'off'}`); });
    const shCb = shRow.querySelector('input');
    reset.bind(shRow, { get: () => shadowsOn(), def: true, set: (v) => { setShadows(!!v); syncShadowVis(); }, repaint: () => { shCb.checked = shadowsOn(); syncShadowVis(); } });

    const { row: anisoRow, select: anisoSel } = selectRow('Texture filtering',
      'Keeps angled textures sharp. Default is 4×; applies on reload.',
      ANISO_LEVELS.map((v) => [v, `${v}×`]), storedAnisotropy(),
      (v, row) => {
        setAnisotropy(+v);
        syncReload(row, storedAnisotropy() !== bootAniso, 'Reload the page so textures use the new filtering level.');
        flashHint(`Texture filtering: ${v}× (on reload)`);
      });
    reset.bind(anisoRow, {
      get: () => storedAnisotropy(),
      def: ANISO_DEFAULT,
      set: (v) => { setAnisotropy(+v); syncReload(anisoRow, storedAnisotropy() !== bootAniso, 'Reload the page so textures use the new filtering level.'); },
      repaint: () => { anisoSel.value = String(storedAnisotropy()); },
    });

    const { row: partRow, select: partSel } = selectRow('Particles',
      'Particle density. Auto thins effects under load.',
      PARTICLE_TIERS.map((v) => [v, capFirst(v)]), getParticleTier(),
      (v) => { setParticleTier(v); flashHint(`Particles: ${v}`); });
    reset.bind(partRow, { get: () => getParticleTier(), def: 'auto', set: (v) => setParticleTier(v), repaint: () => { partSel.value = getParticleTier(); } });

    const { row: folRow, select: folSel } = selectRow('Foliage blending',
      'Soft blends edges smoothly; Fast skips hidden layers; Auto uses Fast in VR and Soft on desktop.',
      FOLIAGE_MODES.map((v) => [v, capFirst(v)]), getFoliageMode(),
      (v) => { setFoliageMode(v); flashHint(`Foliage blending: ${v}`); });
    reset.bind(folRow, { get: () => getFoliageMode(), def: 'auto', set: (v) => setFoliageMode(v), repaint: () => { folSel.value = getFoliageMode(); } });

    const { row: detRow, select: detSel } = selectRow('Avatar detail',
      'How often distant avatars update.',
      Object.keys(AVATAR_DETAILS).map((v) => [v, capFirst(v)]), getAvatarDetail(),
      (v) => { setAvatarDetail(v); flashHint(`Avatar detail: ${v}`); });
    reset.bind(detRow, { get: () => getAvatarDetail(), def: 'auto', set: (v) => setAvatarDetail(v), repaint: () => { detSel.value = getAvatarDetail(); } });

    const msaaPref = () => (CONFIG.params.get('msaa') ?? lsGet(PREF_MSAA)) !== '0';
    const msaaRow = checkRow('Antialiasing',
      '4× MSAA edge smoothing. Applies on reload.',
      msaaPref(), (on, row) => { lsSet(PREF_MSAA, on ? '1' : '0'); syncReload(row, !CONFIG.params.has('msaa') && msaaPref() !== bootMsaa, builtWith('?msaa=')); });
    const msaaCb = msaaRow.querySelector('input');
    reset.bind(msaaRow, {
      get: () => lsGet(PREF_MSAA) !== '0',
      def: true,
      set: (v) => { if (v) lsDel(PREF_MSAA); else lsSet(PREF_MSAA, '0'); syncReload(msaaRow, !CONFIG.params.has('msaa') && msaaPref() !== bootMsaa, builtWith('?msaa=')); },
      repaint: () => { msaaCb.checked = msaaPref(); },
    });

    body.append(
      sectionCard('Display', rrow, scaleRow, fdRow, msaaRow).group,
      sectionCard('Shadows', shRow, resRow, castRow, meRow).group,
      sectionCard('Quality', anisoRow, partRow, folRow, detRow).group,
      reset.footer(),
    );

    bus.on('xr:repaint', () => {
      fdCb.checked = getFullDetail();
      scaleSel.value = String(getRenderScale());
      shCb.checked = shadowsOn();
      syncShadowVis();
      resSel.value = String(shadowRes());
      castSel.value = String(getCasterCeiling());
      meCb.checked = myShadowPref();
      anisoSel.value = String(storedAnisotropy());
      partSel.value = getParticleTier();
      folSel.value = getFoliageMode();
      detSel.value = getAvatarDetail();
      msaaCb.checked = msaaPref();
      reset.sync();
    });
  }, { id: 'video', host: 'settings' });
  makeSection('Safety', (body) => {
    if (body.dataset.init) return;
    body.dataset.init = '1';
    const reset = createResetGroup('Safety');
    const utRow = checkRow(UNTRUSTED_WORDS.label, UNTRUSTED_WORDS.hint, allowUntrusted(), (on) => {
      setAllowUntrusted(on); flashHint(on ? 'External media from any site allowed' : 'Only server and trusted-host media allowed');
    });
    const utCb = utRow.querySelector('input');
    reset.bind(utRow, { get: () => allowUntrusted(), def: false, set: (v) => setAllowUntrusted(!!v), repaint: () => { utCb.checked = allowUntrusted(); } });
    const note = noteRow('Off by default: only this server and trusted media hosts load automatically.');
    note.appendChild(infoBadge(UNTRUSTED_WORDS.hint, 'External media hosts'));
    body.append(
      sectionCard('External media', utRow, note).group,
      reset.footer(),
    );
    bus.on('media:trust', () => { utCb.checked = allowUntrusted(); reset.sync(); });
  }, { id: 'safety', host: 'settings' });
  initConsentPanel();
}

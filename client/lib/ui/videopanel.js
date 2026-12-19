import { makeSection, flashHint } from './ui.js';
import { selectRow as kitSelectRow, checkRow as kitCheckRow, noteRow, syncReload } from '../edit/rows.js';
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
  kitCheckRow(label, () => checked, (on, _cb, row) => onChange(on, row), { hint });
const builtWith = (override) => `this setting applies when the renderer is built — reload now to apply it (a ${override} in the address overrides it)`;
const pct = (v) => v === 'auto' ? 'auto (adaptive)' : `${Math.round(v * 100)}%`;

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
  makeSection('🖥 video', (body) => {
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
      ? (WEBGPU_XR ? 'A headset has been used here before, and this browser can present VR from WebGPU, so auto is WebGPU and VR enters without a reload.'
                   : 'A headset has been used here before, but this browser can’t present VR from WebGPU (the WebGPU-XR flag is off), so auto uses WebGL 2 so VR can enter without a reload.')
      : (WEBGPU_POSSIBLE ? 'No headset has been used here recently, so auto is WebGPU.' : 'This machine has no WebGPU, so auto is WebGL 2.');
    const running = `Running on ${backend === 'webgl' ? 'WebGL 2' : 'WebGPU'}${forced ? ' (forced by the URL)' : ''}. `;
    const applyRendererPref = (val, row) => {
      if (val === 'auto') lsDel(PREF_BACKEND); else lsSet(PREF_BACKEND, val);
      syncReload(row, val !== bootBackendPref, builtWith('?webgl=1 or ?webgpu=1'));
      const w = row.querySelector('.rwarn'); if (w) w.remove();
      if (val === 'webgpu' && headsetSeen && !WEBGPU_XR) {
        const warn = document.createElement('div'); warn.className = 'note rwarn';
        warn.style.cssText = 'margin-top:4px;opacity:.85';
        warn.textContent = '⚠ A headset has been used here but WebGPU-XR flags aren’t enabled — entering VR will reload the page onto WebGL, adding a few seconds. Use auto or force WebGL to avoid it.';
        row.appendChild(warn);
      }
    };
    const { row: rrow, select: rsel } = selectRow('renderer',
      `${running}auto: WebGPU, the standard full renderer — with one exception: on a browser that can’t present VR from WebGPU, auto uses WebGL 2 whenever a headset has been used here, so VR enters with no reload. ${autoTail} `
      + `force WebGPU: always WebGPU${WEBGPU_POSSIBLE ? '' : ' (unavailable on this machine)'} — if a headset is in use but the browser can’t present VR from it, entering VR reloads onto WebGL 2 first (a few seconds). `
      + `force WebGL: always WebGL 2 — for A/B tests or a machine where WebGPU misbehaves. Applies on reload.`,
      [['auto', 'auto'], ['webgpu', 'force WebGPU'], ['webgl', 'force WebGL']],
      rpref,
      (val, row) => applyRendererPref(val, row));
    if (!WEBGPU_POSSIBLE) { const o = rrow.querySelector('select option[value=webgpu]'); if (o) { o.disabled = true; o.text = 'force WebGPU (unavailable)'; } }
    reset.bind(rrow, { get: () => lsGet(PREF_BACKEND) || 'auto', def: 'auto', set: (v) => applyRendererPref(v, rrow), repaint: () => { rsel.value = lsGet(PREF_BACKEND) || 'auto'; } });
    body.appendChild(rrow);

    const fdRow = checkRow('keep full detail',
      'Never lower quality to keep the frame rate up — no thinned grass, dimmed lights, lost shadows or lower resolution. Ticking it gives back anything already lowered. Your own dials below still apply.',
      getFullDetail(), (on) => { setFullDetail(on); flashHint(on ? 'keeping full detail' : 'auto quality: may lower detail when the frame rate sags'); });
    const fdCb = fdRow.querySelector('input');
    reset.bind(fdRow, { get: () => getFullDetail(), def: false, set: (v) => setFullDetail(!!v), repaint: () => { fdCb.checked = getFullDetail(); } });
    body.appendChild(fdRow);

    const { row: scaleRow, select: scaleSel } = selectRow('render scale',
      'Resolution the world is drawn at, as a share of your screen. The single biggest lever on a pixel-bound machine. auto lets the engine step it down when the frame rate sags and back up when it recovers; a pinned value is yours and the engine leaves it alone.',
      RENDER_SCALES.map((v) => [v, pct(v)]), getRenderScale(),
      (v) => { setRenderScale(v); flashHint(`render scale: ${pct(v)}`); });
    reset.bind(scaleRow, { get: () => getRenderScale(), def: 'auto', set: (v) => setRenderScale(v), repaint: () => { scaleSel.value = String(getRenderScale()); } });
    body.appendChild(scaleRow);

    const { row: resRow, select: resSel } = selectRow('shadow resolution',
      'Detail of every cast shadow — the sun’s map (the size shown) and the lamp shadow, which scales with it. 2048 is the default; 4096 sharpens edges at four times the memory and fill; 1024 is the cheap tier the engine also drops to under load. Changes live.',
      SHADOW_RES.map((v) => [v, `${v}²`]), shadowRes(),
      (v) => { setShadowRes(+v); flashHint(`shadow resolution: ${v}²`); });
    resRow.hidden = !shadowsOn();
    reset.bind(resRow, { get: () => shadowRes(), def: 2048, set: (v) => setShadowRes(+v), repaint: () => { resSel.value = String(shadowRes()); } });

    const { row: castRow, select: castSel } = selectRow('shadow casters',
      'About how many things near you cast shadows at once (the nearest win; a few on the edge linger while they fade; your own body and lamp-wearers are extra; the rest still receive them). More looks richer and costs a shadow draw each. Under load the engine sheds some and brings them back after.',
      CASTER_CHOICES.map((v) => [v, `${v} nearest`]), getCasterCeiling(),
      (v) => { setCasterCeiling(+v); flashHint(`shadows from the ${v} nearest things`); });
    castRow.hidden = !shadowsOn();
    reset.bind(castRow, { get: () => getCasterCeiling(), def: 24, set: (v) => setCasterCeiling(+v), repaint: () => { castSel.value = String(getCasterCeiling()); } });

    const meRow = checkRow('my body casts a real shadow',
      'Your own body throws a real shadow from the sun and lamps, instead of only the soft blob under your feet (the blob stays as the contact cue). Only your body — other people keep theirs unless they wear a lamp. Costs a few shadow draws; the first switch-on compiles its lit and depth shaders off the frame, so the shadow appears a moment after the tick.',
      myShadowPref(), (on) => { setMyShadowPref(on); flashHint(`my shadow: ${on ? 'real' : 'blob only (a lamp keeps its real one)'}`); });
    const meCb = meRow.querySelector('input');
    meRow.hidden = !shadowsOn();
    reset.bind(meRow, { get: () => myShadowPref(), def: false, set: (v) => setMyShadowPref(!!v), repaint: () => { meCb.checked = myShadowPref(); } });

    const syncShadowVis = () => { const on = shadowsOn(); resRow.hidden = !on; castRow.hidden = !on; meRow.hidden = !on; };
    const shRow = checkRow('shadows',
      'All cast shadows — the sun’s and the lamp shadow. Off is the cheapest single change on a weak GPU; flipping it recompiles nothing.',
      shadowsOn(), (on) => { setShadows(on); syncShadowVis(); flashHint(`shadows ${on ? 'on' : 'off'}`); });
    const shCb = shRow.querySelector('input');
    reset.bind(shRow, { get: () => shadowsOn(), def: true, set: (v) => { setShadows(!!v); syncShadowVis(); }, repaint: () => { shCb.checked = shadowsOn(); syncShadowVis(); } });
    body.append(shRow, resRow, castRow, meRow);

    const { row: anisoRow, select: anisoSel } = selectRow('texture filtering',
      'Keeps textures sharp when you see a surface at a slant, such as a long wall or a floor. This setting covers the textures of models, pictures, grass, shrubs, signs and VR panels, though grass, shrubs, signs and VR panels stop at 4×. A higher level costs a little more GPU work, and the default is 4×. A change applies when you reload the page. The terrain ground, the sky and particles keep their own level.',
      ANISO_LEVELS.map((v) => [v, `${v}×`]), storedAnisotropy(),
      (v, row) => {
        setAnisotropy(+v);
        syncReload(row, storedAnisotropy() !== bootAniso, 'Reload the page so that textures take the new level.');
        flashHint(`texture filtering: ${v}× (on reload)`);
      });
    reset.bind(anisoRow, {
      get: () => storedAnisotropy(),
      def: ANISO_DEFAULT,
      set: (v) => { setAnisotropy(+v); syncReload(anisoRow, storedAnisotropy() !== bootAniso, 'Reload the page so that textures take the new level.'); },
      repaint: () => { anisoSel.value = String(storedAnisotropy()); },
    });
    body.appendChild(anisoRow);

    const { row: partRow, select: partSel } = selectRow('particles',
      'How many sprites particle effects draw. auto lets the engine thin them under load and restore them after.',
      PARTICLE_TIERS.map((v) => [v, v]), getParticleTier(),
      (v) => { setParticleTier(v); flashHint(`particles: ${v}`); });
    reset.bind(partRow, { get: () => getParticleTier(), def: 'auto', set: (v) => setParticleTier(v), repaint: () => { partSel.value = getParticleTier(); } });
    body.appendChild(partRow);

    const { row: folRow, select: folSel } = selectRow('textured transparency',
      'How surfaces that are see-through because of their TEXTURE are drawn — leaves, fronds, fences, lace, decals; anything blended whose texture carries the holes. (Glass and tinted panels, see-through by a single opacity, are not affected.) soft: one blended pass, the smoothest edges. fast: the solid part of each surface is drawn opaque first, so layers hidden behind it are skipped — about half the cost on a dense palm, with a few crisper pixels where many layers stack. auto: fast in a headset, soft on the desktop.',
      FOLIAGE_MODES.map((v) => [v, v]), getFoliageMode(),
      (v) => { setFoliageMode(v); flashHint(`textured transparency: ${v}`); });
    reset.bind(folRow, { get: () => getFoliageMode(), def: 'auto', set: (v) => setFoliageMode(v), repaint: () => { folSel.value = getFoliageMode(); } });
    body.appendChild(folRow);

    const { row: detRow, select: detSel } = selectRow('avatar detail',
      'How often other people’s bodies update as they get farther away. Lower spends less on a crowded world.',
      Object.keys(AVATAR_DETAILS).map((v) => [v, v]), getAvatarDetail(),
      (v) => { setAvatarDetail(v); flashHint(`avatar detail: ${v}`); });
    reset.bind(detRow, { get: () => getAvatarDetail(), def: 'auto', set: (v) => setAvatarDetail(v), repaint: () => { detSel.value = getAvatarDetail(); } });
    body.appendChild(detRow);

    const msaaPref = () => (CONFIG.params.get('msaa') ?? lsGet(PREF_MSAA)) !== '0';
    const msaaRow = checkRow('antialiasing',
      '4× MSAA smooths edges; off measured about +10 fps on a 2× screen (core.js §22n). Set when the renderer is built, so it applies on reload'
        + (CONFIG.params.has('msaa') ? ' (this page’s ?msaa= overrides it until you drop it from the address).' : '.'),
      msaaPref(), (on, row) => { lsSet(PREF_MSAA, on ? '1' : '0'); syncReload(row, !CONFIG.params.has('msaa') && msaaPref() !== bootMsaa, builtWith('?msaa=')); });
    const msaaCb = msaaRow.querySelector('input');
    reset.bind(msaaRow, {
      get: () => lsGet(PREF_MSAA) !== '0',
      def: true,
      set: (v) => { if (v) lsDel(PREF_MSAA); else lsSet(PREF_MSAA, '0'); syncReload(msaaRow, !CONFIG.params.has('msaa') && msaaPref() !== bootMsaa, builtWith('?msaa=')); },
      repaint: () => { msaaCb.checked = msaaPref(); },
    });
    body.appendChild(msaaRow);
    body.appendChild(reset.footer());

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
  makeSection('🛡 safety', (body) => {
    if (body.dataset.init) return;
    body.dataset.init = '1';
    const reset = createResetGroup('Safety');
    const utRow = checkRow(UNTRUSTED_WORDS.label, UNTRUSTED_WORDS.hint, allowUntrusted(), (on) => {
      setAllowUntrusted(on); flashHint(on ? 'links from any site play for you now' : 'only this server\'s files and trusted hosts play for you');
    });
    const utCb = utRow.querySelector('input');
    reset.bind(utRow, { get: () => allowUntrusted(), def: false, set: (v) => setAllowUntrusted(!!v), repaint: () => { utCb.checked = allowUntrusted(); } });
    body.appendChild(utRow);
    body.appendChild(noteRow(UNTRUSTED_WORDS.hint));
    body.appendChild(reset.footer());
    bus.on('media:trust', () => { utCb.checked = allowUntrusted(); reset.sync(); });
  }, { id: 'safety', host: 'settings' });
  initConsentPanel();
}

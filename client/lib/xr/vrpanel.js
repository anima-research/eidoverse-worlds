import { makeSection, flashHint } from '../ui/ui.js';
import { checkRow, selectRow, btn, sliderRow, noteRow } from '../edit/rows.js';
import { createResetGroup } from '../ui/settingsreset.js';
import { currentGrade, setGrade, GRADE_DEFAULT, GRADE_RANGE } from './quadcolour.js';
import { recentreXR, isPresenting } from './xr.js';
import { xrPrefs, setXrPref, XR_PREF_DEFAULTS } from './xr-prefs.js';
import { pointerVisibilityMode } from './xrpointer.js';
import { xrGlyphAvailable } from '../audio/mictoggle.js';
import { bus } from '../base.js';

export function initVRPanel() {
  makeSection('🥽 VR', (body) => {
    if (body.dataset.init) return;
    body.dataset.init = '1';
    const reset = createResetGroup('VR');

    const sensed = xrGlyphAvailable();
    body.appendChild(noteRow(sensed
      ? 'This browser reports a VR runtime (a headset that is off or unplugged can still refuse entry). The visor glyph in the HUD enters and leaves VR.'
      : 'No headset sensed. Chrome finds the OpenXR runtime only at browser start — if SteamVR came up after Chrome, use chrome://restart. These settings apply once one is found.'));

    const { row: turn, select: turnSel } = selectRow('turning', [['snap', 'snap (30°)'], ['smooth', 'smooth']], xrPrefs.turn,
      (v) => { setXrPref('turn', v); flashHint(`VR turning: ${v}`); });
    turn.title = 'smooth: continuous, like a desktop mouse — the default. snap: the world pivots 30° per stick flick, a comfort option.';
    reset.bind(turn, { get: () => xrPrefs.turn, def: XR_PREF_DEFAULTS.turn, set: (v) => setXrPref('turn', v), repaint: () => { turnSel.value = xrPrefs.turn; } });
    body.appendChild(turn);

    const POINTER_VIS_OPTS = [['always', 'always'], ['never', 'never (still points)'], ['contextual', 'contextual']];
    const { row: pointerVis, select: pointerVisSel } = selectRow('pointer visibility', POINTER_VIS_OPTS, pointerVisibilityMode(xrPrefs.pointerVisibility),
      (v) => { setXrPref('pointerVisibility', pointerVisibilityMode(v)); flashHint(`VR pointer visibility: ${pointerVisibilityMode(v)}`); });
    pointerVisSel.id = 'vr-pointer-visibility';
    pointerVis.title = 'contextual (the default): the beam shows while it rests on a panel or a name, or while you hold grip or trigger. always: always drawn, faint when it points at nothing. never: no beam, but pointing, clicking and name hover still work (the surface dot has its own setting, below).';
    reset.bind(pointerVis, {
      get: () => pointerVisibilityMode(xrPrefs.pointerVisibility),
      def: XR_PREF_DEFAULTS.pointerVisibility,
      set: (v) => setXrPref('pointerVisibility', pointerVisibilityMode(v)),
      repaint: () => { pointerVisSel.value = pointerVisibilityMode(xrPrefs.pointerVisibility); },
    });
    body.appendChild(pointerVis);

    const { row: dotVis, select: dotVisSel } = selectRow('surface dot visibility', POINTER_VIS_OPTS.map(([v, t]) => [v, v === 'never' ? 'never' : t]), pointerVisibilityMode(xrPrefs.dotVisibility),
      (v) => { setXrPref('dotVisibility', pointerVisibilityMode(v)); flashHint(`VR surface dot visibility: ${pointerVisibilityMode(v)}`); });
    dotVisSel.id = 'vr-dot-visibility';
    dotVis.title = 'the small mark where the laser lands, showing what a press would do there. contextual (the default): on panels, names and things you can use. always: on any surface the laser meets. never: no mark.';
    reset.bind(dotVis, {
      get: () => pointerVisibilityMode(xrPrefs.dotVisibility),
      def: XR_PREF_DEFAULTS.dotVisibility,
      set: (v) => setXrPref('dotVisibility', pointerVisibilityMode(v)),
      repaint: () => { dotVisSel.value = pointerVisibilityMode(xrPrefs.dotVisibility); },
    });
    body.appendChild(dotVis);

    const RES_OPTS = [['auto', 'auto (the headset asks)'], ['85', '85% (≈ ¾ the pixels)'], ['70', '70% (≈ ½ the pixels)'], ['50', '50% (¼ the pixels)']];
    const { row: res, select: resSel } = selectRow('resolution', RES_OPTS, String(xrPrefs.res ?? 'auto'),
      (v) => { setXrPref('res', v); flashHint(`VR resolution ${RES_OPTS.find(([k]) => k === v)?.[1] ?? v}${isPresenting() ? ' — applies next time you enter VR' : ''}`); });
    res.title = 'auto: the size your headset runtime asks for (in SteamVR, its own resolution slider sets this; it is larger than the panel because the lens magnifies the centre). Lower is softer and faster. Takes effect when a session starts.';
    reset.bind(res, { get: () => String(xrPrefs.res ?? 'auto'), def: XR_PREF_DEFAULTS.res, set: (v) => setXrPref('res', v), repaint: () => { resSel.value = String(xrPrefs.res ?? 'auto'); } });
    body.appendChild(res);

    const vig = checkRow('comfort vignette', () => !!xrPrefs.vignette,
      (on) => { setXrPref('vignette', !!on); flashHint(`VR vignette ${on ? 'on' : 'off'}`); });
    const vigCb = vig.querySelector('input');
    vig.title = 'darkens the edges of your view while you move or smooth-turn on the stick (a snap turn does not close it); opens again when you stop.';
    reset.bind(vig, { get: () => !!xrPrefs.vignette, def: XR_PREF_DEFAULTS.vignette, set: (v) => setXrPref('vignette', !!v), repaint: () => { vigCb.checked = !!xrPrefs.vignette; } });
    body.appendChild(vig);

    const { row: mir, select: mirSel } = selectRow('desktop view', [['off', 'off (black)'], ['first', 'mirror my eyes'], ['third', 'third person']], xrPrefs.mirror,
      (v) => { setXrPref('mirror', v); flashHint(`desktop view: ${v}`); });
    mir.title = 'what the browser window shows while you are in the headset. off costs nothing; the others draw one extra frame per tick.';
    reset.bind(mir, { get: () => xrPrefs.mirror, def: XR_PREF_DEFAULTS.mirror, set: (v) => setXrPref('mirror', v), repaint: () => { mirSel.value = xrPrefs.mirror; } });
    body.appendChild(mir);

    const seated = checkRow('seated', () => !!xrPrefs.seated,
      (on) => { setXrPref('seated', !!on); flashHint(`VR seated ${on ? 'on' : 'off'}`); if (isPresenting()) recentreXR('seated'); });
    const seatedCb = seated.querySelector('input');
    seated.title = 'playing from a chair: the body stands at its own height under your head, and your real height is not measured. Recentres when toggled.';
    reset.bind(seated, {
      get: () => !!xrPrefs.seated,
      def: XR_PREF_DEFAULTS.seated,
      set: (v) => { setXrPref('seated', !!v); if (isPresenting()) recentreXR('seated'); },
      repaint: () => { seatedCb.checked = !!xrPrefs.seated; },
    });
    body.appendChild(seated);

    const gradeHint = 'VR panels only: how saturated and how contrasty the panels look in the headset. The desktop and your style colours are untouched.';
    const sat = sliderRow('panel sat', {
      min: GRADE_RANGE.saturation[0], max: GRADE_RANGE.saturation[1], step: 0.05,
      value: currentGrade().saturation, vW: '34px', hint: gradeHint,
      fmt: (v) => Number(v).toFixed(2),
      onInput: (v) => setGrade({ saturation: v }).saturation,
    });
    reset.bind(sat.row, {
      get: () => currentGrade().saturation,
      def: GRADE_DEFAULT.saturation,
      set: (v) => setGrade({ saturation: v }),
      repaint: () => { const v = currentGrade().saturation; sat.input.value = String(v); sat.out.textContent = v.toFixed(2); },
    });
    const contr = sliderRow('panel contr', {
      min: GRADE_RANGE.contrast[0], max: GRADE_RANGE.contrast[1], step: 0.02,
      value: currentGrade().contrast, vW: '34px', hint: gradeHint,
      fmt: (v) => Number(v).toFixed(2),
      onInput: (v) => setGrade({ contrast: v }).contrast,
    });
    reset.bind(contr.row, {
      get: () => currentGrade().contrast,
      def: GRADE_DEFAULT.contrast,
      set: (v) => setGrade({ contrast: v }),
      repaint: () => { const v = currentGrade().contrast; contr.input.value = String(v); contr.out.textContent = v.toFixed(2); },
    });
    body.append(sat.row, contr.row);

    const rc = btn('recentre now', () => { if (!recentreXR('settings')) flashHint('recentre: enter VR first'); else flashHint('recentred'); });
    rc.title = 'body under your head, facing where you face. Also on the VR ring (right-stick press).';
    body.appendChild(rc);
    body.appendChild(reset.footer());

    bus.on('xr:prefs', () => {
      turnSel.value = xrPrefs.turn;
      pointerVisSel.value = pointerVisibilityMode(xrPrefs.pointerVisibility);
      dotVisSel.value = pointerVisibilityMode(xrPrefs.dotVisibility);
      resSel.value = String(xrPrefs.res ?? 'auto');
      vigCb.checked = !!xrPrefs.vignette;
      mirSel.value = xrPrefs.mirror;
      seatedCb.checked = !!xrPrefs.seated;
      reset.sync();
    });
  }, { id: 'vr', host: 'settings' });
}

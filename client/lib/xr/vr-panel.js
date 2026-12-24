import { makeSection, flashHint } from '../ui/ui.js';
import { toggleRow, selectRow, btn, sliderRow, noteRow, sectionCard, infoBadge } from '../edit/rows.js';
import { createResetGroup } from '../ui/settings-reset.js';
import { currentGrade, setGrade, GRADE_DEFAULT, GRADE_RANGE } from './quad-colour.js';
import { recentreXR, isPresenting } from './xr.js';
import { xrPrefs, setXrPref, XR_PREF_DEFAULTS } from './xr-prefs.js';
import { pointerVisibilityMode } from './xr-pointer.js';
import { xrGlyphAvailable } from '../audio/mic-toggle.js';
import { bus } from '../base.js';

export function initVRPanel() {
  makeSection('VR', (body) => {
    if (body.dataset.init) return;
    body.dataset.init = '1';
    const reset = createResetGroup('VR');

    const sensed = xrGlyphAvailable();
    const status = noteRow(sensed ? 'VR runtime detected. Use the visor button to enter VR.' : 'No VR runtime detected yet.');
    status.appendChild(infoBadge(sensed
      ? 'A headset that is off or unplugged can still refuse entry.'
      : 'Chrome detects OpenXR runtimes only at browser startup. If SteamVR started after Chrome, visit chrome://restart.',
      'VR runtime status'));
    body.appendChild(status);

    const { row: turn, select: turnSel } = selectRow('Turning', [['snap', 'Snap (30°)'], ['smooth', 'Smooth']], xrPrefs.turn,
      (v) => { setXrPref('turn', v); flashHint(`VR turning: ${v}`); });
    turn.title = 'Smooth turns continuously; Snap pivots 30° per stick flick.';
    reset.bind(turn, { get: () => xrPrefs.turn, def: XR_PREF_DEFAULTS.turn, set: (v) => setXrPref('turn', v), repaint: () => { turnSel.value = xrPrefs.turn; } });

    const vig = toggleRow('Comfort vignette', () => !!xrPrefs.vignette,
      (on) => { setXrPref('vignette', !!on); flashHint(`VR vignette: ${on ? 'on' : 'off'}`); });
    const vigCb = vig.querySelector('input');
    vig.title = 'Darkens the edges of your view while moving or smooth-turning.';
    reset.bind(vig, { get: () => !!xrPrefs.vignette, def: XR_PREF_DEFAULTS.vignette, set: (v) => setXrPref('vignette', !!v), repaint: () => { vigCb.checked = !!xrPrefs.vignette; } });

    const seated = toggleRow('Seated mode', () => !!xrPrefs.seated,
      (on) => { setXrPref('seated', !!on); flashHint(`VR seated: ${on ? 'on' : 'off'}`); if (isPresenting()) recentreXR('seated'); });
    const seatedCb = seated.querySelector('input');
    seated.title = 'Play from a chair at your avatar height instead of real standing height. Recentres on toggle.';
    reset.bind(seated, {
      get: () => !!xrPrefs.seated,
      def: XR_PREF_DEFAULTS.seated,
      set: (v) => { setXrPref('seated', !!v); if (isPresenting()) recentreXR('seated'); },
      repaint: () => { seatedCb.checked = !!xrPrefs.seated; },
    });

    const POINTER_VIS_OPTS = [['always', 'Always'], ['never', 'Hidden (still points)'], ['contextual', 'Contextual']];
    const { row: pointerVis, select: pointerVisSel } = selectRow('Pointer beam', POINTER_VIS_OPTS, pointerVisibilityMode(xrPrefs.pointerVisibility),
      (v) => { setXrPref('pointerVisibility', pointerVisibilityMode(v)); flashHint(`Pointer beam: ${pointerVisibilityMode(v)}`); });
    pointerVisSel.id = 'vr-pointer-visibility';
    pointerVis.title = 'Contextual shows the beam on panels, names, or while holding trigger/grip.';
    reset.bind(pointerVis, {
      get: () => pointerVisibilityMode(xrPrefs.pointerVisibility),
      def: XR_PREF_DEFAULTS.pointerVisibility,
      set: (v) => setXrPref('pointerVisibility', pointerVisibilityMode(v)),
      repaint: () => { pointerVisSel.value = pointerVisibilityMode(xrPrefs.pointerVisibility); },
    });

    const { row: dotVis, select: dotVisSel } = selectRow('Surface dot', POINTER_VIS_OPTS.map(([v, t]) => [v, v === 'never' ? 'Hidden' : t]), pointerVisibilityMode(xrPrefs.dotVisibility),
      (v) => { setXrPref('dotVisibility', pointerVisibilityMode(v)); flashHint(`Surface dot: ${pointerVisibilityMode(v)}`); });
    dotVisSel.id = 'vr-dot-visibility';
    dotVis.title = 'Small cursor dot where the VR laser meets a surface.';
    reset.bind(dotVis, {
      get: () => pointerVisibilityMode(xrPrefs.dotVisibility),
      def: XR_PREF_DEFAULTS.dotVisibility,
      set: (v) => setXrPref('dotVisibility', pointerVisibilityMode(v)),
      repaint: () => { dotVisSel.value = pointerVisibilityMode(xrPrefs.dotVisibility); },
    });

    const RES_OPTS = [['auto', 'Auto (runtime default)'], ['85', '85%'], ['70', '70%'], ['50', '50%']];
    const { row: res, select: resSel } = selectRow('Resolution', RES_OPTS, String(xrPrefs.res ?? 'auto'),
      (v) => { setXrPref('res', v); flashHint(`VR resolution: ${RES_OPTS.find(([k]) => k === v)?.[1] ?? v}${isPresenting() ? ' (applies next session)' : ''}`); });
    res.title = 'Lower resolution is faster and softer. Applies when entering VR.';
    reset.bind(res, { get: () => String(xrPrefs.res ?? 'auto'), def: XR_PREF_DEFAULTS.res, set: (v) => setXrPref('res', v), repaint: () => { resSel.value = String(xrPrefs.res ?? 'auto'); } });

    const { row: mir, select: mirSel } = selectRow('Desktop view', [['off', 'Off'], ['first', 'First person'], ['third', 'Third person']], xrPrefs.mirror,
      (v) => { setXrPref('mirror', v); flashHint(`Desktop view: ${v}`); });
    mir.title = 'What the desktop window shows while in VR. Off saves an extra render pass.';
    reset.bind(mir, { get: () => xrPrefs.mirror, def: XR_PREF_DEFAULTS.mirror, set: (v) => setXrPref('mirror', v), repaint: () => { mirSel.value = xrPrefs.mirror; } });

    const gradeHint = 'Adjusts VR panel saturation and contrast in the headset without changing desktop colors.';
    const sat = sliderRow('Panel saturation', {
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
    const contr = sliderRow('Panel contrast', {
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

    const rc = btn('Recenter view', () => { if (!recentreXR('settings')) flashHint('Enter VR first to recenter'); else flashHint('View recentered'); });
    rc.title = 'Align your body under your head facing forward (also right-stick press in VR).';

    body.append(
      sectionCard('Comfort', turn, vig, seated).group,
      sectionCard('Pointer', pointerVis, dotVis).group,
      sectionCard('Headset display', res, mir, sat.row, contr.row, rc).group,
      reset.footer(),
    );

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

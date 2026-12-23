// Settings panels (desktop UI): the style dial, the video rows, the profile's presence and the bodies list, through the
// REAL stylepanel/videopanel/profile/bodies/mybody/presence/ui/windows/fieldpanels.js with only the renderer-bound edge
// stubbed (test/stubs/settings-panels-stub.mjs). Each block names the product line that must turn it red:
//   · setPanelAlpha not persisted (stylepanel.js)          → "survives a re-apply from storage"
//   · renderer select without needsReload (videopanel.js) → "grows the reload button"
//   · a row not generated from the registry (videopanel.js)  → "auto is first and says what it is now"
//   · presence dispatch not reaching setPresence (profile.js) → "presence() is busy" / "dock dot"
//   · announceWorn not emitting avatar-worn (mybody.js)          → "announceWorn emits avatar-worn with the name (the switch site and the initial body call it)"
//   · "never allow" waiting on a re-read (consentpanel.js)     → "never allow folds the row at once"
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/settings-panels-test.ts
import { fileURLToPath } from "node:url";
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({ name: 'settings-stubs', setup(b) {
  const OLD_ROOT = /\/client\/lib\/((ui|render|player)\/)?[^/]+$/;   // the importers these stubs were written for: files of the lib root before tier two
  for (const m of ['core', 'base', 'assets', '(render/)?lightrig', '(xr/)?xrpanels', 'net', 'edit/catalog', '(avatar/)?avatar(-thumbnail)?', '(player/)?controller', '(player/)?remotes', '(player/)?reachnet', '(audio/)?mictoggle'])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), (a) => (OLD_ROOT.test(a.importer.replace(/\\/g, '/')) ? { path: here('../stubs/settings-panels-stub.mjs') } : undefined));
} });

import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { suite } from "../gate/suite.ts";
import { pause } from "../gate/wait.ts";
GlobalRegistrator.register();
// happy-dom's global registrar ships no `Option`; videopanel builds its selects with `new Option(text, value)`
(globalThis as any).Option = function (text: string, value?: string) { const o = document.createElement('option'); o.text = text; if (value !== undefined) o.value = value; return o; };
// mybody starts a roster fetch at import on a cold cache; nothing to fetch here
globalThis.fetch = (async () => new Response('[]', { status: 200 })) as any;
// the elements ui.js binds at import, plus the sheet's own tokens the style panel reads back
for (const id of ['hud', 'loading', 'toasts', 'hintbar', 'door', 'help', 'dock', 'touch']) { const d = document.createElement('div'); d.id = id; document.body.append(d); }
const sheet = document.createElement('style');
sheet.textContent = ':root{--panel-a:.9;--xr-panel-a:1;--panel-rgb:20 24 28;--brand:#aabbcc;--attn:#ff5533;--fg:#eeeeee}';
document.head.append(sheet);
// the dock's profile button: what paintPresence (ui.js) repaints on presence:me
const dockBtn = document.createElement('button'); dockBtn.dataset.toggles = 'profile'; document.getElementById('dock')!.append(dockBtn);

const stub = await import('../stubs/settings-panels-stub.mjs');
const { calls, emitted, xrPanels, net, bus } = stub;
const ui = await import('../../client/lib/ui/ui.js');
await import('../../client/lib/ui/ui-menu.js');   // the ∃ menu, as the page loads it (it was part of ui.js)
const { getFrame } = await import('../../client/lib/ui/windows.js');
const style = await import('../../client/lib/ui/stylepanel.js');
const video = await import('../../client/lib/ui/videopanel.js');
const profile = await import('../../client/lib/ui/profile.js');
const mybody = await import('../../client/lib/player/mybody.js');
const presence = await import('../../client/lib/ui/presence.js');

const S = suite("settings-panels");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

console.log("ESCAPER — ui.js's escapeHtml is markup.js's, the one that escapes ' (a single-quoted attribute)");
{ const m = await import('../../client/lib/ui/markup.js'); const said = ui.escapeHtml("O'Neil <b>");
  check("ui.escapeHtml escapes ' and < (markup.js's)", said === "O&#39;Neil &lt;b&gt;" && ui.escapeHtml === m.escapeHtml, said); }
const tick = () => new Promise((r) => setImmediate(r));
const root = () => document.documentElement.style;
const computed = (k: string) => getComputedStyle(document.documentElement).getPropertyValue(k).trim();
const tokens = () => JSON.parse(localStorage.getItem('ew-style-tokens') || '{}');
const since = (i: number, name: string) => calls.slice(i).filter((c) => c[0] === name);
const emits = (i: number, t: string) => emitted.slice(i).filter((e) => e[0] === t).length;
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true }));
// Settings is TABBED (ui.js makeSection): #sec-<id>-tab chooses the pane #sec-<id>
const openSection = async (id: string) => { (document.getElementById(`sec-${id}-tab`) as HTMLElement).click(); await tick(); return document.getElementById(`sec-${id}`)!.querySelector('.body')!; };

// ============================================================ style: every swatch and dial
console.log('STYLE — every swatch and dial repaints its token, persists it, survives a re-apply; reset clears them all');
{ // Pre-populate inline documentElement.style as index.html's pre-paint script does on reload (Carbon MUST #1)
  localStorage.setItem('ew-style-tokens', JSON.stringify({ '--panel-a': '0.55' }));
  document.documentElement.style.setProperty('--panel-a', '0.55');
  style.initStylePanel();
  const body = await openSection('style');
  const SHEET: Record<string, string> = { '--panel-rgb': '20 24 28', '--brand': '#aabbcc', '--attn': '#ff5533', '--fg': '#eeeeee', '--panel-a': '.9', '--xr-panel-a': '1' };
  const preDial = [...body.querySelectorAll('input[type=range]')][0] as HTMLInputElement;
  const preRev = preDial.closest('.row')!.querySelector('.row-revert') as HTMLButtonElement;
  check('reload with pre-painted inline override still recognizes sheet default and lights ↺ (MUST #1)',
    computed('--panel-a') === '0.55' && !preRev.classList.contains('clean'), `${computed('--panel-a')} clean=${preRev.classList.contains('clean')}`);
  preRev.click();
  check('clicking ↺ after pre-painted reload returns to sheet default and clears ↺ cleanly (no stuck loop)',
    computed('--panel-a') === SHEET['--panel-a'] && preRev.classList.contains('clean') && Object.keys(tokens()).length === 0,
    `${computed('--panel-a')} clean=${preRev.classList.contains('clean')} ${JSON.stringify(tokens())}`);
  const inline = () => Object.fromEntries(Array.from({ length: root().length }, (_, i) => root().item(i)).map((k) => [k, root().getPropertyValue(k)]));
  // the key a control wrote is read off :root, not off its own emit, so a swatch that forgets to emit still has a row
  const wrote = (before: Record<string, string>) => Object.keys(inline()).filter((k) => before[k] !== root().getPropertyValue(k));
  const survives = (key: string) => {
    const v = computed(key);
    root().removeProperty(key);
    const fellBack = computed(key) === SHEET[key];
    style.applyStyleTokens();
    check(`${key}: survives a re-apply from storage (what the next boot does)`, fellBack && computed(key) === v, `${computed(key)} (sheet fallback=${fellBack})`);
  };
  const swatchKeys: string[] = [];
  for (const [i, sw] of ([...body.querySelectorAll('input[type=color]')] as HTMLInputElement[]).entries()) {
    const before = inline(), e0 = emitted.length;
    sw.value = `#1122${(0x30 + i).toString(16)}`; fire(sw, 'input');
    const [key, ...more] = wrote(before);
    const name = sw.closest('.row')?.querySelector('.nm')?.textContent ?? sw.nextElementSibling?.textContent ?? `swatch ${i}`;
    check(`the ${name} swatch repaints one token the sheet declares`, !!key && key in SHEET && more.length === 0 && computed(key) !== SHEET[key], `${key} ${more}`);
    // which token, and to the colour picked (the label is what the person reads; the panel token is an r,g,b triple)
    const WANT: Record<string, string> = { Panel: '--panel-rgb', Accent: '--brand', Attention: '--attn', Text: '--fg' };
    const hex = sw.value.toLowerCase(), rgb = [1, 3, 5].map((o) => parseInt(hex.slice(o, o + 2), 16)).join(',');
    check(`the ${name} swatch writes ${WANT[name] ?? '(a token its label names)'}, the colour picked`, key === WANT[name] && computed(key).toLowerCase().split(/[\s,]+/).join(key === '--panel-rgb' ? ',' : '') === (key === '--panel-rgb' ? rgb : hex), `${key} = ${computed(key ?? '')}, picked ${hex}`);
    if (!key) continue;
    swatchKeys.push(key);
    check(`${key}: …persists it`, tokens()[key] === computed(key), JSON.stringify(tokens()));
    check(`${key}: …and emits style{${key}} (what token-baked sprites repaint on)`, emitted.slice(e0).some((e) => e[0] === 'style' && e[1]?.key === key));
  }
  survives('--panel-rgb');
  check('every colour token the sheet declares has a swatch', ['--panel-rgb', '--brand', '--attn', '--fg'].every((k) => swatchKeys.includes(k)), swatchKeys.join(' '));

  // the two opacity dials: the desktop one says it is the desktop's, and VR has its own
  const DIALS = [
    { label: 'Desktop opacity', key: '--panel-a', start: '0.9', min: '0.3', max: '1', drag: '0.5', set: style.setPanelAlpha, code: 0.66, emits: true, follows: true },
    { label: 'VR opacity', key: '--xr-panel-a', start: '1', min: '0.6', max: '1', drag: '0.6', set: style.setXrPanelAlpha, code: 0.7, emits: true, follows: true, clamp: [0.2, '0.6'] as const },
  ];
  const dials = [...body.querySelectorAll('input[type=range]')] as HTMLInputElement[];
  const label = (el: Element) => el.closest('.row')?.querySelector('.nm')?.textContent ?? '';
  for (const [i, d] of DIALS.entries()) {
    const el = dials[i]!, readout = el.nextElementSibling as HTMLElement;
    const others = () => DIALS.filter((o) => o !== d).map((o) => computed(o.key)).join();
    check(`${d.key}: "${d.label}" starts from the sheet's value and spans ${d.min}–${d.max}`,
      dials.length === DIALS.length && label(el) === d.label && el.value === d.start && el.min === d.min && el.max === d.max,
      `${dials.length} "${label(el)}" ${el.value} ${el.min}–${d.max}`);
    const o0 = others(), e0 = emitted.length;
    el.value = d.drag; fire(el, 'input');
    check(`${d.key}: dragging the dial repaints it on :root, and leaves the other dial's token alone`, computed(d.key) === d.drag && others() === o0, `${computed(d.key)} ${others()}`);
    check(`${d.key}: the readout follows`, readout.textContent === Number(d.drag).toFixed(2), readout.textContent ?? '');
    check(`${d.key}: …persists it with the style tokens`, tokens()[d.key] === d.drag, JSON.stringify(tokens()));
    if (d.emits) check(`${d.key}: …and emits style{${d.key}} (what the VR quads re-raster on)`, emitted.slice(e0).some((e) => e[0] === 'style' && e[1]?.key === d.key));
    const e1 = emitted.length; d.set(d.code);
    if (d.emits) check(`${d.key}: setting it from code emits style{${d.key}} too`, emitted.slice(e1).some((e) => e[0] === 'style' && e[1]?.key === d.key && e[1]?.value === String(d.code)));
    check(`${d.key}: setting it from code (${d.code}) repaints and persists`, computed(d.key) === String(d.code) && tokens()[d.key] === String(d.code), `${computed(d.key)} ${JSON.stringify(tokens())}`);
    if (d.follows) check(`${d.key}: …and moves the dial too (value and readout)`, el.value === String(d.code) && readout.textContent === d.code.toFixed(2), `${el.value} ${readout.textContent}`);
    if (d.clamp) { d.set(d.clamp[0]); check(`${d.key}: setting it from code clamps to the dial's range`, computed(d.key) === d.clamp[1], computed(d.key)); }
  }
  survives('--panel-a');

  // Godot-style per-field ↺ + right-click Reset to default + per-tab Reset with Undo toast (#552 R4)
  {
    const tabBtn = body.querySelector('.tab-reset-btn') as HTMLButtonElement;
    check('Reset this tab button exists and is enabled when style fields differ from default', !!tabBtn && !tabBtn.disabled);
    const dial0Row = dials[0]!.closest('.row') as HTMLElement;
    const dial0Rev = dial0Row.querySelector('.row-revert') as HTMLButtonElement;
    const dial1Row = dials[1]!.closest('.row') as HTMLElement;
    const dial1Rev = dial1Row.querySelector('.row-revert') as HTMLButtonElement;
    await Promise.resolve();
    check('modified desktop panel opacity shows its per-field ↺ button', !!dial0Rev && !dial0Rev.classList.contains('clean') && dial0Rev.tabIndex === 0);
    // Per-field ↺ resets ONLY desktop panel opacity, leaving VR panel opacity modified
    dial0Rev.click();
    check('per-field ↺ reverts desktop panel opacity to default and hides ↺', computed('--panel-a') === SHEET['--panel-a'] && dial0Rev.classList.contains('clean') && dial0Rev.tabIndex === -1);
    check('per-field ↺ leaves sibling VR panel opacity untouched', computed('--xr-panel-a') !== SHEET['--xr-panel-a']);
    // Right-click on a clean field does NOT open context menu; on a modified field opens "Reset to default"
    dial0Row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    check('right-click on an unmodified field opens no Reset context menu', !document.querySelector('.sp-ctx'));
    dial1Row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    const ctxBtn = document.querySelector('.sp-ctx .sp-ctx-item') as HTMLButtonElement;
    check('right-click on a modified field opens "Reset to default"', !!ctxBtn && /Reset to default/i.test(ctxBtn.textContent ?? ''));
    ctxBtn?.click();
    check('clicking right-click "Reset to default" reverts VR panel opacity', computed('--xr-panel-a') === SHEET['--xr-panel-a'] && dial1Rev.classList.contains('clean'));
    // Re-modify both dials so Reset this tab + Undo toast can prove full round-trip
    style.setPanelAlpha(0.5); style.setXrPanelAlpha(0.7);
    await Promise.resolve();
  }

  const tabResetBtn = body.querySelector('.tab-reset-btn') as HTMLButtonElement;
  tabResetBtn.click();   // Reset this tab (with Undo toast)
  const all = [...swatchKeys, ...DIALS.map((d) => d.key)];
  const left = all.filter((k) => computed(k) !== SHEET[k]);
  check('reset clears every live token back to the sheet', left.length === 0, left.map((k) => `${k}=${computed(k)}`).join(' '));
  check('reset empties the store', Object.keys(tokens()).length === 0, JSON.stringify(tokens()));
  check('reset repaints every dial from the sheet', DIALS.every((d, i) => dials[i]!.value === d.start), dials.map((x) => x.value).join(' '));
  check('Reset this tab disables once all fields are at default', tabResetBtn.disabled === true);
  // Undo toast restores pre-reset values cleanly — even after switching tabs — and subsequent edit invalidates Undo (MUST #3, SHOULD #4)
  const namesRow = body.querySelector('#style-always-names') as HTMLElement;
  const namesCb = namesRow.querySelector('input[type=checkbox]') as HTMLInputElement;
  check('checkbox row uses <div> wrapper (not <label>) so clean gutter clicks never toggle it (MUST #2)', namesRow.tagName === 'DIV');
  const wasChecked = namesCb.checked;
  namesRow.click();
  check('clicking empty row gutter does not toggle the checkbox (MUST #2)', namesCb.checked === wasChecked);
  const undoBtn = document.querySelector('#toasts .toast-act') as HTMLButtonElement;
  check('Reset this tab shows an Undo toast button', !!undoBtn && undoBtn.textContent === 'Undo');
  await openSection('style');   // re-open tab before Undo (simulating tab switch, MUST #3)
  undoBtn?.click();
  check('clicking Undo after tab re-open restores pre-reset style dials and re-enables Reset this tab', computed('--panel-a') === '0.5' && computed('--xr-panel-a') === '0.7' && !tabResetBtn.disabled, `${computed('--panel-a')} ${computed('--xr-panel-a')}`);
  // Edit after Reset invalidates Undo so newer edits are never clobbered (SHOULD #4)
  document.querySelector('#toasts')?.replaceChildren();
  tabResetBtn.click();
  const undoBtn2 = document.querySelector('#toasts .toast-act') as HTMLButtonElement;
  check('second Reset this tab shows a fresh Undo button', !!undoBtn2 && !undoBtn2.disabled);
  dials[0]!.value = '0.42'; fire(dials[0]!, 'input');
  undoBtn2?.click();
  check('subsequent edit invalidates Undo toast so newer edit (0.42) is preserved (SHOULD #4)', computed('--panel-a') === '0.42', computed('--panel-a'));
  tabResetBtn.click();
  document.querySelector('#toasts')?.replaceChildren();
}

// ============================================================ video rows
console.log('VIDEO — every row is the registry\'s (client/lib/settings.js); the renderer persists and needs a reload');
{ const { settings } = await import('../../client/lib/settings.js');
  const stored = () => JSON.parse(localStorage.getItem('ew-settings') || '{}').set ?? {};
  settings.set('textures.anisotropy', 2); video.initVideoPanel();
  const body = await openSection('video');
  const sel = (label: string) => body.querySelector(`select[aria-label^="${label}"]`) as HTMLSelectElement;
  const row = (el: Element) => el.closest('.row') as HTMLElement;
  const renderer = sel('Renderer');
  check('renderer row exists with three choices', !!renderer && renderer.options.length === 3);
  check('no reload button before a change', !row(renderer).querySelector('.reload'));
  renderer.value = 'webgl'; fire(renderer, 'change');
  check('force WebGL is stored as the viewer\'s render.backend', stored()['render.backend'] === 'webgl', JSON.stringify(stored()));
  check('grows the reload button (the row needs a reload)', !!row(renderer).querySelector('button.reload'));
  renderer.value = 'webgpu'; fire(renderer, 'change');
  check('force WebGPU is stored', stored()['render.backend'] === 'webgpu');
  check('the reload button is not duplicated', row(renderer).querySelectorAll('button.reload').length === 1);
  { const t = (row(renderer).querySelector('button.reload') as HTMLElement).title;
    check('its reload title names the renderer\'s own override (?webgl=1 / ?webgpu=1), not ?msaa= (G2-050)', t.includes('?webgl=1 or ?webgpu=1') && !t.includes('msaa'), t); }
  renderer.value = 'auto'; fire(renderer, 'change');
  check('auto clears the viewer\'s value', !('render.backend' in stored()) && settings.source('render.backend') === 'tier');
  check('…and back at the booted value the reload button goes', !row(renderer).querySelector('button.reload'));
  check('force WebGPU is greyed on a machine without WebGPU (stub: WEBGPU_POSSIBLE=false)', (renderer.querySelector('option[value=webgpu]') as HTMLOptionElement).disabled);

  console.log('VIDEO — render scale: auto is plain (the governor moves the pixel ratio outside the registry); a choice is stored as a number');
  const scale = sel('Render scale');
  check('auto is first, and claims no "now" it cannot know: render scale says it adapts, and clouds (the shader limit and the VR cap move them outside the registry) say plain Auto',
    scale.options[0]?.value === 'auto' && scale.options[0]?.text === 'Auto (adaptive)' && scale.value === 'auto' && sel('Clouds').options[0]?.text === 'Auto', [scale.options[0]?.text, sel('Clouds').options[0]?.text]);
  scale.value = '0.7'; fire(scale, 'change');
  check('choosing 70% stores render.scale = 0.7', settings.get('render.scale') === 0.7 && stored()['render.scale'] === 0.7, JSON.stringify(stored()));
  check('the hint bar repaints "Render scale: 70%"', ui.el.hint.innerHTML.includes('Render scale: 70%'), ui.el.hint.innerHTML);
  check('the select shows 70%', scale.selectedOptions[0]?.text === '70%', scale.selectedOptions[0]?.text);

  console.log('VIDEO — particles: auto (now: …) follows the governor');
  const particles = sel('Particles');
  settings.shed('particles.density');
  check('a governor shed repaints the auto label', particles.options[0]?.text === 'Auto (now: Med)', particles.options[0]?.text);
  settings.restore('particles.density');
  check('…and its restore', particles.options[0]?.text === 'Auto (now: Full)', particles.options[0]?.text);

  console.log('VIDEO — shadows / shadow resolution / antialiasing');
  const res = sel('Shadow resolution');
  res.value = '4096'; fire(res, 'change');
  check('shadow resolution 4096 is stored as a NUMBER', settings.get('shadows.sunResolution') === 4096, JSON.stringify(stored()));
  check('the hint says High (4096)', ui.el.hint.innerHTML.includes('High (4096)'), ui.el.hint.innerHTML);
  const resHint = (row(res).querySelector('.nm') as HTMLElement)?.title ?? '';
  check('…its hint does not say the engine drops it under load (the governor leaves the sun\'s map alone since the casting-slot fixes)', resHint.length > 0 && !/under load|engine (also )?drops/.test(resHint), resHint);
  const boxes = [...body.querySelectorAll('input[type=checkbox]')] as HTMLInputElement[];
  const shadows = boxes.find((b) => row(b).querySelector('.nm')?.textContent === 'Shadows')!;
  const msaa = boxes.find((b) => row(b).querySelector('.nm')?.textContent === 'Antialiasing')!;
  check('shadows row starts on; resolution row shown', shadows.checked && !row(res).hidden);
  shadows.checked = false; fire(shadows, 'change');
  check('unchecking sets shadows.enabled false', settings.get('shadows.enabled') === false);
  check('…and hides the resolution row', row(res).hidden === true);
  shadows.checked = true; fire(shadows, 'change');
  check('re-checking shows it again', row(res).hidden === false && settings.get('shadows.enabled') === true);
  const lampSel = sel('Shadowed lamps');
  check('a "shadowed lamps" row offers auto, 1, 2, 4, 8 and follows the tier until chosen', !!lampSel && [...lampSel.options].map((o) => o.value).join(',') === 'auto,1,2,4,8' && lampSel.value === 'auto', lampSel && [...lampSel.options].map((o) => o.value));
  const lampHint = lampSel ? (row(lampSel).querySelector('.nm') as HTMLElement)?.title ?? '' : '';
  check('…a choice this GPU cannot bind beside a fully mapped material is marked as capped (the stub fits 4)', !!lampSel && /fits 4/.test([...lampSel.options].find((o) => o.value === '8')?.text ?? '') && ![...lampSel.options].filter((o) => +o.value <= 4).some((o) => /fits/.test(o.text)), lampSel && [...lampSel.options].map((o) => o.text));
  check('…its hint says the dial counts spots too, and what each kind costs (a point light six views, a spot one), still on reload', /spot/.test(lampHint) && /six views[^.]*point light|point light[^.]*six views/.test(lampHint) && /\bone (view )?for a spot|spot[^.]*\bone view/.test(lampHint) && /on reload/.test(lampHint), lampHint);
  shadows.checked = false; fire(shadows, 'change');
  check('…hidden while shadows are off, like its neighbours', !!lampSel && row(lampSel).hidden === true);
  shadows.checked = true; fire(shadows, 'change');
  check('…and shown again with them', !!lampSel && row(lampSel).hidden === false);
  if (lampSel) { lampSel.value = '4'; fire(lampSel, 'change'); }
  check('choosing 4 stores shadows.lampCount as the NUMBER 4', stored()['shadows.lampCount'] === 4, JSON.stringify(stored()));
  check('…and the row needs a reload (the casting slots are born at boot)', !!lampSel && !!row(lampSel).querySelector('button.reload'));
  check('antialiasing starts on', msaa.checked);
  msaa.checked = false; fire(msaa, 'change');
  check('unchecking stores render.msaa false', stored()['render.msaa'] === false, JSON.stringify(stored()));
  check('…and the row needs a reload', !!row(msaa).querySelector('button.reload'));
  { const t = (row(msaa).querySelector('button.reload') as HTMLElement).title;
    check('its reload title names ?msaa=, not the renderer\'s parameters (G2-050)', t.includes('?msaa=') && !t.includes('webgl'), t); }
  // texture filtering (render/anisotropy.js reads it from the registry's textures.anisotropy row): the viewer's dial, on reload
  const aniso = sel('Texture filtering');
  check('a "texture filtering" row offers auto, 1, 2, 4, 8, 16 (×) and shows the stored 2', !!aniso && [...aniso.options].map((o) => o.value).join(',') === 'auto,1,2,4,8,16' && aniso.value === '2' && aniso.selectedOptions[0]?.text === '2×', aniso && { options: [...aniso.options].map((o) => [o.value, o.text]), value: aniso.value, shown: aniso.selectedOptions[0]?.text });
  aniso.value = '8'; fire(aniso, 'change');
  { const t = (row(aniso).querySelector('button.reload') as HTMLElement)?.title ?? '';
    check('choosing 8× stores 8, the hint says so (on reload), and the row offers a reload with its own title (no address override, no "undefined")', stored()['textures.anisotropy'] === 8 && ui.el.hint.innerHTML.includes('Texture filtering: 8×') && ui.el.hint.innerHTML.includes('on reload') && !!t && !t.includes('undefined') && !t.includes('address'), { stored: stored()['textures.anisotropy'], hint: ui.el.hint.innerHTML, title: t }); }

  console.log('VIDEO — the four rows that left the sky panel (clouds, sky detail, grass, model detail) are Video rows');
  for (const label of ['Sky detail', 'Clouds', 'Grass', 'Model detail']) check(`${label} is a Video row`, !!sel(label));
  const clouds = sel('Clouds');
  const detail = sel('Sky detail');
  detail.value = 'high'; fire(detail, 'change');
  check('sky detail high is stored, and needs a reload (the sky reads it when it is next built)', settings.get('sky.detail') === 'high' && !!row(detail).querySelector('button.reload'));
  check('…its reload title names no address override (there is none)', !/address/.test((row(detail).querySelector('button.reload') as HTMLElement).title));
  // bounce light and ambient occlusion need a reload only where the graphics card has no texture unit to spare (textureroom.js)
  { const { countRoom } = await import('../../client/lib/render/textureroom.js');
    const gi = [...body.querySelectorAll('.row')].find((r) => r.textContent!.includes('Global illumination'))!, chip = () => !!gi.querySelector('button.reload');
    countRoom({ ao: false, gi: false, units: 1 }); settings.set('post.ao', 0); settings.set('gi.enabled', true);
    check('global illumination offers no reload where there is room', !chip());
    settings.set('post.ao', 100);
    check('…and offers one where it waits for room', chip());
    settings.set('post.ao', 0);
    check('…which goes when another effect gives its room up', !chip());
    settings.set('gi.enabled', null); settings.set('post.ao', null); }
  { const tierRow = row(sel('Quality')), before = settings.get('tier'), chip = () => !!tierRow.querySelector('button.reload');
    for (const id of ['shadows.lampCount', 'sky.detail']) settings.set(id, null);   // left to the level
    settings.set('tier', 'medium'); check('quality at the booted level offers no reload', !chip());
    settings.set('tier', 'ultra'); check('…and offers one when rows it moves (shadowed lamps, sky detail) wait for it', chip());
    settings.set('tier', before); }
  { const models = sel('Model detail');
    stub.lod.askable = true;
    models.value = 'eco'; fire(models, 'change');
    check('model detail where reduced tiers can be asked: the hint carries no note', ui.el.hint.innerHTML.includes('Model detail: Eco (reduce sooner)') && !ui.el.hint.innerHTML.includes('be asked'), ui.el.hint.innerHTML);
    stub.lod.askable = false;
    models.value = 'full'; fire(models, 'change');
    check('…and where none can be asked yet (lodNegotiable false), the hint says so', ui.el.hint.innerHTML.includes('Model detail: Full detail — reduced tiers can’t be asked here yet'), ui.el.hint.innerHTML);
    stub.lod.askable = true;
    models.value = 'auto'; fire(models, 'change'); }
  const capNote = row(clouds).nextElementSibling as HTMLElement;
  for (const inXR of [false, true]) for (const capped of [false, true]) {
    bus.emit('xr:state', inXR); bus.emit('cloud-cap', capped ? { from: 'high', to: 'medium' } : null);
    const high = clouds.querySelector('option[value="high"]') as HTMLOptionElement;
    const noted = capNote?.classList.contains('cloud-cap-note') && !capNote.hidden && /medium \(baked\)/.test(capNote.textContent ?? '');
    check(`clouds ${inXR ? 'in VR' : 'out of VR'}, ${capped ? 'high chosen (capped)' : 'not capped'}: high ${inXR ? 'greyed' : 'available'}, ${inXR && capped ? 'a note' : 'no note'}`,
      high.disabled === inXR && noted === (inXR && capped), JSON.stringify({ disabled: high.disabled, note: capNote?.hidden ? null : capNote?.textContent }));
  }
  bus.emit('xr:state', false); bus.emit('cloud-cap', null);

  console.log('VIDEO — the same dials as a VR quad');
  const quad = xrPanels.get('settings');
  check('registered under the rail\'s settings id', !!quad && quad.title === 'settings · video');
  const e2 = emitted.length;
  quad.dispatch('render.scale', '0.85');
  check('quad dispatch(render.scale) stores 0.85', settings.get('render.scale') === 0.85);
  check('…and asks the quad to repaint', emits(e2, 'xr:repaint') === 1);
  check('…and the desktop select follows', scale.value === '0.85', scale.value);
  quad.dispatch('shadows.sunResolution', '1024');
  check('quad dispatch(shadows.sunResolution) is numeric', settings.get('shadows.sunResolution') === 1024);
  quad.dispatch('render.scale', '0.42');
  check('a value the row does not have is refused, and the viewer\'s choice stands', settings.get('render.scale') === 0.85 && settings.source('render.scale') === 'viewer', [settings.get('render.scale'), settings.source('render.scale')]);
  const f = quad.fields();
  const scaleList = f.find((x: any) => x.label === 'Render scale');
  check('the quad\'s scale list marks the current value active', scaleList?.rows.find((r: any) => r.active)?.id === '0.85', JSON.stringify(scaleList?.rows.map((r: any) => [r.id, r.active])));
  check('the quad\'s msaa check reads the setting', f.find((x: any) => x.k === 'render.msaa')?.value === false);
  check('the quad lists the renderer too (it had no row before the registry)', f.some((x: any) => x.label === 'Renderer'));
  quad.dispatch('quality.fullDetail', true);
  check('quad dispatch(quality.fullDetail) sets it', settings.get('quality.fullDetail') === true);
  check('…and the quad\'s full-detail check reads it back', quad.fields().find((x: any) => x.k === 'quality.fullDetail')?.value === true);
  quad.dispatch('shadows.enabled', false);
  check('with shadows off the quad hides the rows that need them', !quad.fields().some((x: any) => x.label === 'Shadow resolution'));
  quad.dispatch('shadows.enabled', true);
  quad.dispatch('render.scale', 'auto');
  check('quad auto clears the viewer\'s value', settings.source('render.scale') === 'tier');
  quad.dispatch('shadows.lampCount', '2');
  check('quad dispatch(shadows.lampCount) stores the number', settings.get('shadows.lampCount') === 2, settings.get('shadows.lampCount'));
  const lampList = quad.fields().find((x: any) => x.label === 'Shadowed lamps');
  check('the quad lists shadowed lamps with the chosen count active', lampList?.rows.find((r: any) => r.active)?.id === '2', JSON.stringify(lampList));
  const anisoList = (fs: any[]) => fs.find((x: any) => x.label === 'Texture filtering');
  check('the quad lists texture filtering, auto then 1–16, the stored 8 active', anisoList(f)?.rows.map((r: any) => r.id).join(',') === 'auto,1,2,4,8,16' && anisoList(f)?.rows.find((r: any) => r.active)?.id === '8', JSON.stringify(anisoList(f)));
  quad.dispatch('textures.anisotropy', '2');
  check('quad dispatch(textures.anisotropy, "2") stores 2 and the quad shows 2 active', stored()['textures.anisotropy'] === 2 && anisoList(quad.fields())?.rows.find((r: any) => r.active)?.id === '2', { stored: stored()['textures.anisotropy'], list: anisoList(quad.fields()) });

  console.log('VIDEO — quality: one row moves every row still on auto, and leaves a chosen one');
  { const tier = sel('Quality'), first = [...body.querySelectorAll('.row .nm')][0]?.textContent, auto = (l: string) => sel(l)?.options[0]?.text;
    check('Quality is the first row, offering auto (which says it is medium), low, medium, high, ultra', first === 'Quality' && !!tier && [...tier.options].map((o) => o.text).join() === 'Auto (Medium),Low,Medium,High,Ultra' && tier.value === 'auto', { first, options: tier && [...tier.options].map((o) => o.text) });
    settings.set('shadows.casters', 48); const before = auto('Particles');
    if (tier) { tier.value = 'low'; fire(tier, 'change'); }
    check('low: a row on auto takes low\'s value and says so, one the viewer chose stays', settings.tier() === 'low' && stored().tier === 'low' && before === 'Auto (now: Full)' && auto('Particles') === 'Auto (now: Low)' && settings.get('shadows.casters') === 48, { before, after: auto('Particles'), casters: settings.get('shadows.casters') });
    check('…it is on the VR quad too', quad.fields().find((x: any) => x.label === 'Quality')?.rows.find((r: any) => r.active)?.id === 'low');
    if (tier) { tier.value = 'auto'; fire(tier, 'change'); } settings.set('shadows.casters', null); check('auto again is medium', settings.tier() === 'medium'); }

  console.log('VIDEO — cards and reset: every row in a card, ↺ and Reset this tab give back the unset value (the tier\'s), Undo what was chosen');
  { const caps = [...body.querySelectorAll('.sec-cap')].map((e) => e.textContent), loose = [...body.querySelectorAll('.row')].filter((x) => !x.closest('.sec-card'));
    check('the rows sit in the cards Display, Shadows, Effects, Quality', caps.join() === 'Display,Shadows,Effects,Quality' && !loose.length, { caps, loose: loose.length }); }
  quad.dispatch('render.scale', '0.7'); await tick();
  const rev = row(scale).querySelector('.row-revert') as HTMLButtonElement;
  check('a choice made on the VR quad lights the desktop row\'s ↺', !rev.classList.contains('clean'));
  rev.click();
  check('↺ clears the viewer\'s value, not writes the default over it', settings.source('render.scale') === 'tier' && !('render.scale' in stored()) && scale.value === 'auto' && rev.classList.contains('clean'), stored());
  quad.dispatch('shadows.casters', '48'); await tick();
  document.querySelector('#toasts')?.replaceChildren();
  const before = JSON.stringify(stored()), tabReset = body.querySelector('.tab-reset-btn') as HTMLButtonElement;
  tabReset.click();
  check('Reset this tab puts every Video row at its default (a toggle left stored at it counts) and then has nothing to reset',
    Object.entries(stored()).every(([id, v]) => v === settings.onTier(id, settings.tier())) && settings.source('shadows.casters') === 'tier' && tabReset.disabled, stored());
  (document.querySelector('#toasts .toast-act') as HTMLButtonElement)?.click();
  const sorted = (s: string) => JSON.stringify(Object.entries(JSON.parse(s)).sort());
  check('Undo puts the choices back', sorted(JSON.stringify(stored())) === sorted(before) && before !== '{}', { before, after: stored() });
  tabReset.click(); document.querySelector('#toasts')?.replaceChildren();
}

console.log('BODY — "never allow" on a refused try folds its row at once, even while the authority still reads it as open');
{ stub.replies.consent = { ok: true, attempts: [{ from: 'u-pest', cls: 'touch', n: 2, last: Date.now() }, { from: 'guests', cls: 'move', n: 1, last: Date.now() - 1 }], blocked: [] };
  const body = await openSection('body'); await tick();
  const tries = body.querySelector('[data-tries]')!, inOpen = () => [...tries.children].filter((e) => e.tagName !== 'DETAILS').map((e) => (e as HTMLElement).dataset.try).filter(Boolean);
  check('setup: both rows are open, only the person has a button', inOpen().join() === 'u-pest,guests' && tries.querySelectorAll('button').length === 1, tries.innerHTML);
  (tries.querySelector('[data-try="u-pest"] button') as HTMLElement).click(); await tick();   // the stub's read still says attempts: consentsync's block hasn't landed
  check('never allow folds the row at once', inOpen().join() === 'guests' && tries.querySelector('details [data-try="u-pest"]') !== null, tries.innerHTML);
  delete stub.replies.consent; }

console.log('BODY — distance guard (#559): local toggle persists without wire traffic, reads back on fresh load, and syncs via lantern action');
{ const body = await openSection('body'); await tick();
  const dgMod = await import('../../client/lib/player/distanceguard.js');
  const { get: getAction } = await import('../../client/lib/ui/actions.js');
  const dgCb = body.querySelector('[data-distance-guard]') as HTMLInputElement;
  const reqBefore = since(0, 'sendRequest').length;
  check('distance guard checkbox renders off by default', !!dgCb && dgCb.checked === false && dgMod.distanceGuard() === false);
  dgCb.checked = true; dgCb.dispatchEvent(new Event('change')); await tick();
  check('toggling distance guard on persists locally with zero wire traffic',
    dgMod.distanceGuard() === true && localStorage.getItem('ew-distance-guard') === '1' && since(0, 'sendRequest').length === reqBefore,
    { on: dgMod.distanceGuard(), ls: localStorage.getItem('ew-distance-guard'), reqs: since(0, 'sendRequest').length - reqBefore });
  const freshDg = await import('../../client/lib/player/distanceguard.js?reload=1');
  check('fresh module load restores persisted ew-distance-guard=1', freshDg.distanceGuard() === true);
  const act = getAction('consent:distance-guard');
  check('lantern action consent:distance-guard toggles off, syncs checkbox, and persists 0',
    !!act && (act.run(), dgMod.distanceGuard() === false && dgCb.checked === false && localStorage.getItem('ew-distance-guard') === '0'),
    { found: !!act, on: dgMod.distanceGuard(), checked: dgCb.checked, ls: localStorage.getItem('ew-distance-guard') });
}

// ============================================================ profile: presence
console.log('PROFILE — presence dispatch reaches setPresence; the dock dot repaints on presence:me');
{ const frame = profile.initProfile();
  const quad = xrPanels.get('profile');
  check('profile quad registered', !!quad && quad.title === 'Profile');
  check('starts present', presence.presence() === 'present');
  // the desk frame paints only while visible (profile.js paint); open it first so the header follows
  frame.show(); await tick();
  const e0 = emitted.length;
  quad.dispatch('presence', 'busy');
  check('presence() is busy', presence.presence() === 'busy', presence.presence());
  check('presence:me was emitted', emits(e0, 'presence:me') === 1);
  check('the dock dot repaints (data-presence=busy)', dockBtn.dataset.presence === 'busy', String(dockBtn.dataset.presence));
  check('the dock title names the state', dockBtn.title === 'Profile · busy', dockBtn.title);
  check('the quad repaints', emits(e0, 'xr:repaint') >= 1);
  check('the quad lists busy as active', quad.fields().find((x: any) => x.label.toLowerCase() === 'presence').rows.find((r: any) => r.active).id === 'busy');
  // the desk: the portrait IS the presence control
  const b = frame.body as HTMLElement;
  const portrait = b.querySelector('.pf-portrait') as HTMLElement;
  check('the portrait carries the state', portrait?.dataset.presence === 'busy', String(portrait?.dataset.presence));
  portrait.click();
  const pop = b.querySelector('.pf-pop');
  check('clicking opens a three-way pop', !!pop && pop.querySelectorAll('.pf-pop-row').length === 3);
  check('aria-expanded flips', portrait.getAttribute('aria-expanded') === 'true');
  (pop!.querySelector('.pf-pop-row[data-presence=away]') as HTMLElement).click();
  check('choosing away sets presence()', presence.presence() === 'away', presence.presence());
  check('the pop closes and the header repaints', !b.querySelector('.pf-pop') && b.querySelector('.pf-state')?.textContent === 'away', b.querySelector('.pf-state')?.textContent ?? '');
  check('the dock dot follows', dockBtn.dataset.presence === 'away');
  // Esc closes the pop and GOES NO FURTHER: profile.js's onKey stops propagation so the global Esc (windows.js
  // close-all) yields to an open pop, and dismiss() takes the capture listeners down with it
  portrait.click();
  check('the pop reopens', !!b.querySelector('.pf-pop'));
  let globalEsc = 0;
  const spy = (ev: any) => { if (ev.key === 'Escape') globalEsc++; };
  addEventListener('keydown', spy);            // bubble phase: profile's capture listener runs first
  dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  check('Escape closes the presence pop', !b.querySelector('.pf-pop'));
  check('...and the global Esc never sees it (stopPropagation)', globalEsc === 0, `globalEsc=${globalEsc}`);
  globalEsc = 0;
  dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  check('a second Escape is NOT swallowed — the pop took its listeners down with it', globalEsc === 1, `globalEsc=${globalEsc}`);
  removeEventListener('keydown', spy);

  quad.dispatch('presence', 'present');
  check('present hands control back', presence.presence() === 'present' && dockBtn.dataset.presence === 'present');
}

// ============================================================ profile: the bodies list
console.log('BODIES — the list populates on avatar-worn, which setMe emits');
{ const frame = profile.initProfile();
  const b = frame.body as HTMLElement;
  net.avatars = [{ name: 'fox', path: 'library/fox.vrm', height: 1.52 }, { name: 'owl', path: 'library/owl.vrm' }];
  bus.emit('avatars', net.avatars);
  const pane = () => b.querySelector('.pf-pane[data-tab=avatars] .pf-bodies') as HTMLElement;
  check('the avatars tab hosts the bodies list', !!pane());
  // NO BODY IS IN THE SCENE here (setMe is never called): getMyAvatarName() is INTENT (never cleared on a failed load),
  // getMe() is fact, and the header must say the fact
  check('with no body in the scene the HEADER says None, not the intended name', /wearing <b>None<\/b>/.test(document.body.innerHTML), (document.body.innerHTML.match(/wearing <b>[^<]*<\/b>/) ?? ['(no header)'])[0]);
  check("...and the bodies panel agrees — no 'claude' beside 'nothing worn yet'", pane().querySelector('.sp-f-info .sp-info')?.textContent === 'None', pane().querySelector('.sp-f-info .sp-info')?.textContent ?? '');
  check('nothing worn yet', /^nothing worn yet/i.test(pane().querySelector('.sp-empty')?.textContent ?? ''), pane().querySelector('.sp-list')?.textContent ?? '');
  const e0 = emitted.length;
  mybody.announceWorn('fox', 'library/fox.vrm');
  check('announceWorn emits avatar-worn with the name (the switch site and the initial body call it)', emitted.slice(e0).some((e) => e[0] === 'avatar-worn' && e[1]?.name === 'fox'), JSON.stringify(emitted.slice(e0)));
  check('the list shows the worn body', !pane().querySelector('.sp-empty') && pane().querySelector('.sp-list')?.textContent?.includes('fox') === true, pane().querySelector('.sp-list')?.textContent ?? '');
  check('…with its height', pane().querySelector('.sp-list')?.textContent?.includes('1.52 m') === true);
  check('worn is remembered per browser (ew-worn)', JSON.parse(localStorage.getItem('ew-worn') || '[]')[0] === 'fox', String(localStorage.getItem('ew-worn')));
  // a REAL switch: palette.switchAvatar → mybody's wireAvatarSwitch handler → makeAvatar (an Avatar with no name/path) → announceWorn
  { const e1 = emitted.length; await stub.switchAvatar('library/owl.vrm', 'owl'); await tick();
    const w = emitted.slice(e1).find((e) => e[0] === 'avatar-worn');
    check('a real switch announces the SWITCH\'s name, not a field on the Avatar (it has none)', w?.[1]?.name === 'owl' && w?.[1]?.path === 'library/owl.vrm', JSON.stringify(w ?? null)); }
  const txt = pane().querySelector('.sp-list')?.textContent ?? '';
  check('a second body lists newest first', txt.indexOf('owl') < txt.indexOf('fox') && txt.indexOf('owl') >= 0, txt);
  const c0 = calls.length;
  const wear = [...pane().querySelectorAll('button')].find((x) => /^wear$/i.test(x.textContent ?? '')) as HTMLElement;
  check('a body that is not current offers "wear"', !!wear);
  wear?.click(); await tick();
  check('wear dispatches into switchAvatar(path, name)', since(c0, 'switchAvatar').length === 1 && since(c0, 'switchAvatar')[0][1].startsWith('library/'), JSON.stringify(since(c0, 'switchAvatar')));
}
  // re-wearing a body already in the list MOVES it to the front, never duplicates (bodies.js noteWorn)
  { const e2 = emitted.length;
    mybody.announceWorn('fox', 'library/fox.vrm');
    const stored = JSON.parse(localStorage.getItem('ew-worn') || '[]');
    check('re-wearing an existing body does not duplicate it', stored.filter((n: string) => n === 'fox').length === 1, JSON.stringify(stored));
    check('...and moves it to the front (newest first)', stored[0] === 'fox', JSON.stringify(stored));
    void e2; }

// ============================================================ tabs
console.log('TABS — every registered section is a tab; choosing one shows its pane alone, and its action opens it');
{ const actions = await import('../../client/lib/ui/actions.js');
  const frame = ui.settingsFrame() as any;
  const strip = frame.strip as HTMLElement;
  // every section the host registered, whoever registered it: the built-ins, the bodies list, a mod's
  const secs = () => frame.sections as Array<{ key: string; box: HTMLElement; head: HTMLElement }>;
  check('the settings frame carries a tab strip with one tab per section, in registration order (style, video, safety among them)',
    [...strip.querySelectorAll('.pf-tab')].every((b, i) => b === secs()[i]?.head) && strip.querySelectorAll('.pf-tab').length === secs().length
      && ['style', 'video', 'safety'].every((k) => secs().some((x) => x.key === k)),
    [...strip.querySelectorAll('.pf-tab')].map((b) => b.id).join());
  check('no pane lives in the strip, no tab in a pane (a strip, not an accordion)',
    !strip.querySelector('.sec') && secs().every((x) => !x.box.querySelector('.pf-tab')));
  const state = () => secs().map((x) => `${x.key}:${x.box.classList.contains('open') ? 'open' : '-'}/${x.head.classList.contains('on') ? 'on' : '-'}/${x.head.getAttribute('aria-selected')}`).join(' ');
  const alone = (key: string) => secs().map((x) => (x.key === key ? `${x.key}:open/on/true` : `${x.key}:-/-/false`)).join(' ');
  for (const x of secs()) {
    x.head.click(); await tick();
    check(`clicking the ${x.key} tab shows its pane ALONE, the tab marked chosen`, state() === alone(x.key), state());
  }
  frame.hide();
  for (const x of secs()) {
    const actId = `section:settings:${x.head.title.toLowerCase()}`;
    actions.run(actId); await tick(); await tick();
    check(`the lantern action ${actId} opens the frame on the ${x.key} tab`, frame.visible && state() === alone(x.key), `${frame.visible} ${state()}`);
  }
  // a frame shown with no tab chosen opens the one last chosen (never an empty pane)
  ui.collapseAll(); await tick();
  check('collapseAll folds the pane away (placing a ghost wants the view)', !secs().some((x) => x.box.classList.contains('open')), state());
  { const ws = ui.makeSection('WS probe', () => {}, { id: 'ws-probe', host: 'world-settings' }); ws.toggle(true); await tick();
    const opened = ws.box.classList.contains('open'); ui.collapseAll(); await tick();
    check('...and a World Settings tab too (every tabbed frame, #577)', opened && !ws.box.classList.contains('open'), { opened, after: ws.box.className }); }
  // collapseAll before a new tab's queued ensureTab has run (gates under load, 11-19..11-24): the queue must not reopen it
  { const ws2 = ui.makeSection('WS probe 2', () => {}, { id: 'ws-probe-2', host: 'world-settings' }); await ws2.toggle(true);
    const opened = ws2.box.classList.contains('open');
    ui.collapseAll(); await pause('let the cancelled ensureTab\'s turn pass: timers fire in order', 0); await tick();
    check('...and a collapse made before a new tab\'s queued pass stays collapsed after it', opened && !ws2.box.classList.contains('open'), { opened, after: ws2.box.className }); }
  frame.hide(); frame.show(); await tick();
  check('shown again with nothing chosen, the frame opens its last tab (the last of them)', state() === alone(secs().at(-1)!.key), state());

  // a mod's section may share a built-in's label (mods.js passes no id): removing the mod's must keep the built-in's row
  const builtinRun = actions.get('section:settings:video')?.run;
  const mod = ui.makeSection('video', () => {}, { host: 'settings' });
  mod.remove(); await tick();
  check('removing a mod section that shares a label keeps the built-in\'s lantern row',
    !!actions.get('section:settings:video') && actions.get('section:settings:video')!.run === builtinRun,
    `row=${!!actions.get('section:settings:video')} sameRun=${actions.get('section:settings:video')?.run === builtinRun}`);
  const again = ui.makeSection('🎨 extra', () => {}, { host: 'settings' });
  check('a removed section\'s own row goes with it', (again.remove(), await tick(), actions.get('section:settings:extra') === null));


  // toggle() with no argument flips, as the accordion's did (mods call ctx.ui.section(…).toggle())
  const video = frame.sections.find((x: any) => x.key === 'video');
  await video.toggle(true);
  await video.toggle();
  check('toggle() on the chosen tab folds it', !video.isOpen, state());
  await video.toggle();
  check('toggle() on a folded tab chooses it', video.isOpen, state());
}

console.log('WORLD — a viewport restore opens a tab, like show() does');
{
  // World's sections register while the viewport has auto-hidden it, so the queued ensureTab finds it closed; when the
  // viewport rule un-hides it WITHOUT show(), it must still open a tab, not come back as an empty pane
  check('setup: World is not built yet', !getFrame('world'));
  localStorage.setItem('ew-frame-world', JSON.stringify({ x: 700, y: 52, w: 280, h: 320, hidden: true, autoHidden: true }));
  const sec = ui.makeSection('🧪 probe', () => {}, { id: 'probe' });
  await tick();
  const w: any = getFrame('world');
  check('setup: World comes up auto-hidden, no tab open', !w.visible && !sec.isOpen, JSON.stringify({ visible: w.visible, open: sec.isOpen }));
  const vp = (x: number, y: number) => { (window as any).innerWidth = x; (window as any).innerHeight = y; window.dispatchEvent(new Event('resize')); };
  const w0 = innerWidth, h0 = innerHeight;
  vp(390, 844); vp(w0, h0); await tick();
  check('setup: the viewport restores World', w.visible === true);
  check('…with its remembered (or first) tab open, not an empty pane', sec.isOpen, JSON.stringify(w.sections.map((x: any) => [x.key, x.isOpen])));
}

S.done();

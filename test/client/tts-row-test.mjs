// ttsrow-test: the audio panel's TTS section, executed headlessly (client/lib/audio/tts-row.js + tts-list.js, tts.js, mic-state.js,
// voice-engines.js and engine-piper.js's file matching shipped). Stubbed: the browser's file pickers and storage, net.js,
// the voice store, and the Piper engine's load.
//   bun test/client/tts-row-test.mjs
import { fileURLToPath } from 'node:url';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { mock } from 'bun:test';
import { pause, tryUntil } from '../gate/wait.ts';
GlobalRegistrator.register({ url: 'http://localhost/?world=t&name=p' });
const M = (p) => fileURLToPath(new URL(`../../client/lib/${p}`, import.meta.url));

let ok = 0, bad = 0;
const t = (n, cond, detail = '') => { cond ? ok++ : bad++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${n}${cond || !detail ? '' : ` — ${detail}`}`); };
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

// the remembered voices; a load parks on `gate` when set, and fails when `loadFails`
let voices = [], gate = null, loadFails = false, report = null;   // report: the running load's progress callback
const opened = [], loaded = [];
let tts;
mock.module(M('net.js'), () => ({ sendTyping: () => {}, requestHistory: () => {} }));
mock.module(M('audio/voice-store.js'), () => ({
  canRemember: () => true,
  listVoices: async () => voices.map((v) => ({ ...v })),
  voiceReadable: async () => 'granted',
  openVoice: async (entry) => { opened.push(entry.id); return [new File(['m'], `${entry.name}.onnx`), new File(['{}'], `${entry.name}.onnx.json`)]; },
  voiceIdentity: async (onnx) => ({ id: `id:${onnx.name}` }),
  rememberVoice: async (id, name) => { voices.push({ id, name }); },
  forgetVoice: async (id) => { voices = voices.filter((v) => v.id !== id); },
}));
// Piper registers only where the page has WebAssembly and an origin-private file system (engine-piper.js supported)
Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => { throw new Error('no OPFS in this test'); } } });
const epCalls = []; let epAnswer;
mock.module(M('audio/browser-voice.js'), () => ({ setEndpointVoice: async (url) => { epCalls.push(url); await pause('an endpoint takes its time', 5); return epAnswer; } }));

tts = await import('../../client/lib/audio/tts.js');
// the shipped engine registry and Piper's own file matching; only the load (the runtime, the OPFS copy) is replaced
const engines = await import('../../client/lib/audio/voice-engines.js');
await import('../../client/lib/audio/engines.js');
const piper = engines.matchEngine([new File(['m'], 'p.onnx'), new File(['{}'], 'p.onnx.json')]);
engines.registerEngine({ ...piper, load: async (files, onProgress) => {
  loaded.push(files.map((f) => f.name).join('+'));
  report = onProgress;
  if (gate) await gate.promise;
  if (loadFails) throw new Error('engine refused');
  tts.setTtsSource(async () => ({ pcm: new Int16Array(1), sampleRate: 22050 }), files[0].name.replace(/\.onnx$/, ''));
  return {};
} });
const { bus } = await import('../../client/lib/base.js');
const { ttsSection } = await import('../../client/lib/audio/tts-row.js');
const { lastWhy } = await import('../../client/lib/debug-log.js');

let micLive = false;
window.__sfuMicOn = () => micLive;
const host = document.createElement('div');
document.body.appendChild(host);
const note = () => host.querySelector('.row.wide .note')?.textContent ?? '(no note)';
const dimmed = () => host.querySelector('.row.wide .nm')?.style.opacity === '.45';
const box = () => host.querySelector('.row.wide input[type=checkbox]');
const rows = () => [...host.querySelectorAll('.vl-row[data-id]')];
const row = (id) => rows().find((r) => r.dataset.id === id);
const marked = () => rows().filter((r) => r.querySelector('.vl-radio')?.classList.contains('on')).map((r) => r.dataset.id);
const repaint = async () => { bus.emit('audio:mic'); await flush(); };
const tick = async (on) => { const b = box(); b.checked = on; b.dispatchEvent(new Event('change')); await flush(10); };
const reset = async ({ list = [], source = false, enabled = false, mic = false } = {}) => {
  voices = list.map((id) => ({ id, name: id })); micLive = mic; gate = null; loadFails = false;
  opened.length = 0; loaded.length = 0;
  tts.setTtsSource(source ? async () => ({ pcm: new Int16Array(1), sampleRate: 22050 }) : null, 'test-voice');
  tts.setTtsEnabled(enabled);
  await repaint();
};

ttsSection(host);
await flush();
t('Setup: the shipped engine registry matches a .onnx file and its .onnx.json file to Piper.', piper?.id === 'piper', String(piper?.id));
t('first paint of an empty list draws the pane and the add-verbs', !!host.querySelector('.vl-pane') && host.querySelectorAll('.vl-add').length === 2);

// ── the header: what it says and whether it greys; a live mic outranks TTS and is SAID ──
for (const [name, st, wantNote, wantDim] of [
  ['fresh, no voice', {}, '', true],
  ['voice loaded, tts off', { source: true }, 'ready', true],
  ['tts on, mic off', { source: true, enabled: true }, 'test-voice', false],
  ['tts on, MIC ON', { source: true, enabled: true, mic: true }, 'not available while your mic is on', true],
]) {
  await reset(st);
  t(`head: ${name} → "${wantNote}", dim=${wantDim}`, note() === wantNote && dimmed() === wantDim, `note="${note()}" dim=${dimmed()}`);
}
{
  await reset({ list: ['a', 'b'], source: true, enabled: true, mic: true });
  gate = deferred();
  row('b').click(); await flush();
  t('head: loading beats the mic note', /^loading b/.test(note()) && dimmed(), `note="${note()}"`);
  gate.resolve(); await flush(10);
}

// ── selecting a radio: marking is free while TTS is off, a live switch while on ──
{
  await reset({ list: ['voice-a', 'voice-b'] });
  const before = rows();
  row('voice-a').click(); await flush();
  t('select, tts OFF: no load', opened.length === 0 && loaded.length === 0, `opened=${opened}`);
  t('select, tts OFF: the voice is marked and remembered', marked().join() === 'voice-a' && localStorage.getItem('eido.tts.lastVoice') === 'voice-a', marked().join());
  t('select, tts OFF: re-marked in place (same row nodes)', rows().length === 2 && rows().every((r, i) => r === before[i]));
  tts.setTtsSource(async () => ({ pcm: new Int16Array(1), sampleRate: 22050 }), 'voice-a'); tts.setTtsEnabled(true);
  row('voice-b').click(); await flush(10);
  t('select, tts ON: the switch loads at once', opened.join() === 'voice-b' && loaded.length === 1 && tts.isTtsEnabled(), `opened=${opened}`);
}

// ── the tick: it enables only after its own load, a failed load unticks, and every exit clears the pending flag ──
{
  await reset({ list: ['v1'] });
  gate = deferred();
  const pending = tick(true);
  await flush();
  t('tick: the box is ticked and faded while the load runs (the held loader was entered)', loaded.length === 1 && box().checked && box().style.opacity === '.45' && !tts.isTtsEnabled(), `loads entered: ${loaded.length}`);
  await repaint();
  t('tick: a repaint mid-load keeps the box ticked (in-place writer agrees)', box().checked === true, `checked=${box().checked}`);
  gate.resolve(); await pending; await flush(10);
  t('tick: a successful load enables TTS', tts.isTtsEnabled() === true && loaded.length === 1);
  t('tick: …and the box is no longer faded', box().checked && box().style.opacity === '', `opacity="${box().style.opacity}"`);
}
{
  await reset({ list: ['v1'] });
  loadFails = true;
  await tick(true); await flush(10);
  t('tick: a failed load unticks and leaves TTS off', box().checked === false && tts.isTtsEnabled() === false);
  loadFails = false;
  await tick(true); await flush(10);
  t('tick: the next tick after a failure still loads (pending flag cleared)', loaded.length === 2 && tts.isTtsEnabled() === true, `loads=${loaded.length}`);
}
{
  await reset({});
  await tick(true); await flush();
  t('tick with no voice: says so and does not claim the tick', box().checked === false && /add a voice/.test(note()), `note="${note()}"`);
}

// ── G2-041: a voice marked while speech is off is the one a re-tick speaks with ──
{
  await reset({ list: ['va', 'vb'] });
  localStorage.setItem('eido.tts.lastVoice', 'va');
  await tick(true); await flush(10);
  const before = { on: tts.isTtsEnabled(), voice: tts.ttsVoiceName() };
  await tick(false);
  row('vb').click(); await flush();
  const markedOnly = loaded.length === 1 && marked().join() === 'vb';
  await tick(true); await flush(10);
  t('re-tick: a voice marked while speech was off is loaded and speaks, not the one still loaded',
    before.on && before.voice === 'va' && markedOnly && tts.isTtsEnabled() && tts.ttsVoiceName() === 'vb' && opened.at(-1) === 'vb',
    JSON.stringify({ before, markedOnly, on: tts.isTtsEnabled(), voice: tts.ttsVoiceName(), opened }));
  await tick(false); await tick(true); await flush(10);
  t('re-tick: with nothing newly marked, a re-tick speaks at once with the loaded voice (no second load)',
    tts.isTtsEnabled() && tts.ttsVoiceName() === 'vb' && loaded.length === 2, `loads=${loaded.length}`);
}

{ // #440 review 5: marking the voice that is already loaded, with speech off, does not reload it
  await reset({ list: ['la', 'lb'] });
  localStorage.setItem('eido.tts.lastVoice', 'la');
  await tick(true); await flush(10);
  await tick(false);
  row('la').click(); await flush();
  await tick(true); await flush(10);
  t('re-tick: marking the already-loaded voice while speech is off speaks at once, with no second load',
    tts.isTtsEnabled() && tts.ttsVoiceName() === 'la' && loaded.length === 1, JSON.stringify({ loaded, voice: tts.ttsVoiceName() }));
}

{ // #440 review 3: a voice marked while another loads is the one that ends up speaking
  await reset({ list: ['ma', 'mb'] });
  tts.setTtsSource(async () => ({ pcm: new Int16Array(1), sampleRate: 22050 }), 'm0'); tts.setTtsEnabled(true);
  gate = deferred();
  row('ma').click(); await flush();
  await tick(false);
  row('mb').click(); await flush();
  const p = tick(true);
  gate.resolve(); gate = null; await p; await flush(20);
  t('switch: start loading ma, untick, mark mb, tick again: mb loads and speaks once ma lands',
    tts.isTtsEnabled() && tts.ttsVoiceName() === 'mb' && opened.includes('mb'), JSON.stringify({ voice: tts.ttsVoiceName(), on: tts.isTtsEnabled(), opened }));
}

{ // #440 review 4: while a voice loads, the box shows what the load will do: an untick shows off at once, a re-tick shows on
  await reset({ list: ['ua', 'ub'] });
  tts.setTtsSource(async () => ({ pcm: new Int16Array(1), sampleRate: 22050 }), 'u0'); tts.setTtsEnabled(true);
  gate = deferred();
  row('ub').click(); await flush();
  await tick(false); await repaint();
  const offMid = box().checked;
  await tick(true); await repaint();
  const onMid = box().checked;
  gate.resolve(); gate = null; await flush(12);
  t('switch: unticked while a voice loads, the box shows off at once (and a re-tick shows on), not the load',
    offMid === false && onMid === true && tts.isTtsEnabled() && tts.ttsVoiceName() === 'ub', JSON.stringify({ offMid, onMid, on: tts.isTtsEnabled(), voice: tts.ttsVoiceName() }));
}

{ // #440 review minor 11: forgetting a voice that is only marked leaves the loaded voice loaded
  await reset({ list: ['ka', 'kb'] });
  localStorage.setItem('eido.tts.lastVoice', 'ka');
  await tick(true); await flush(10);
  await tick(false);
  row('kb').click(); await flush();
  row('kb').querySelector('.vl-x').click(); await flush(10);
  await tick(true); await flush(10);
  t('forget: removing a voice that was only marked keeps the loaded one, and a tick speaks with it at once',
    tts.ttsAvailable() && tts.isTtsEnabled() && tts.ttsVoiceName() === 'ka' && loaded.length === 1, JSON.stringify({ voice: tts.ttsVoiceName(), on: tts.isTtsEnabled(), loaded }));
}

// ── #440 round 2: the last voice the person picked is the one that speaks, whatever is loading when they pick it ──
const settledOn = (voice, why) => tryUntil(why, () => (tts.isTtsEnabled() && tts.ttsVoiceName() === voice) || undefined, { ms: 3_000 });
{ // bot 5: A speaking, switch to B, pick A again before B lands
  await reset({ list: ['pa', 'pb'] });
  localStorage.setItem('eido.tts.lastVoice', 'pa');
  await tick(true); await settledOn('pa', 'pa speaking');
  gate = deferred();
  row('pb').click(); await tryUntil('pb is loading', () => opened.includes('pb') || undefined);
  row('pa').click(); await flush();
  gate.resolve(); gate = null;
  await tryUntil('pb has landed and pa is loaded again', () => (!host.querySelector('.vl-loading') && opened.filter((o) => o === 'pa').length === 2) || undefined, { ms: 3_000 });
  t('switch: picking A again while B loads ends with A speaking', tts.isTtsEnabled() && tts.ttsVoiceName() === 'pa', JSON.stringify({ voice: tts.ttsVoiceName(), opened }));
}
{ // bots 11 and 12: speech off with A loaded, mark B and tick, then mark C (or A) while B loads
  for (const last of ['qc', 'qa']) {
    await reset({ list: ['qa', 'qb', 'qc'] });
    localStorage.setItem('eido.tts.lastVoice', 'qa');
    await tick(true); await settledOn('qa', 'qa speaking');
    await tick(false);
    row('qb').click(); await flush();
    gate = deferred();
    const p = tick(true); await tryUntil('qb is loading', () => opened.includes('qb') || undefined);
    row(last).click(); await flush();
    gate.resolve(); gate = null; await p;
    t(`re-tick: marking ${last} while qb loads ends with ${last} speaking`, !!(await settledOn(last, `${last} speaking`)), JSON.stringify({ voice: tts.ttsVoiceName(), opened }));
  }
}
{ // bot 13: a speech server picked while a voice loads, then forgotten before its turn, is never connected
  localStorage.setItem('eido.ttsEndpoints', JSON.stringify(['ws://gone.test']));
  await reset({ list: ['ra2'] });
  tts.setTtsSource(async () => ({ pcm: new Int16Array(1), sampleRate: 22050 }), 'r0'); tts.setTtsEnabled(true);
  epCalls.length = 0;
  gate = deferred();
  row('ra2').click(); await tryUntil('ra2 is loading', () => opened.includes('ra2') || undefined);
  row('ep:ws://gone.test').click(); await flush();
  row('ep:ws://gone.test').querySelector('.vl-x').click(); await flush();
  gate.resolve(); gate = null;
  await tryUntil('ra2 has landed', () => (!host.querySelector('.vl-loading') && tts.ttsVoiceName() === 'ra2') || undefined, { ms: 3_000 });
  await flush(20);
  t('forget: a speech server picked during a load and forgotten before its turn is never connected', !epCalls.includes('ws://gone.test') && tts.ttsVoiceName() === 'ra2', JSON.stringify({ voice: tts.ttsVoiceName(), epCalls }));
  localStorage.removeItem('eido.ttsEndpoints');
}
{ // a voice program that isn't there, or that the browser won't let the page reach
  localStorage.setItem('eido.ttsEndpoints', JSON.stringify(['ws://127.0.0.1:9']));
  await reset(); epCalls.length = 0; epAnswer = false;
  await tick(true); row('ep:ws://127.0.0.1:9')?.click(); await flush();
  await pause('a panel that keeps trying has tried many times', 200);
  t('a voice program that doesn\'t answer is tried a time or two, not for ever, and the row says so', epCalls.length >= 1 && epCalls.length <= 2 && /didn.t answer/.test(note()), JSON.stringify({ tries: epCalls.length, note: note() }));
  epAnswer = undefined; localStorage.removeItem('eido.ttsEndpoints'); await reset();
}
{ // bot 3: an import and a pick never overlap; a voice marked during the import is the one that speaks after it
  const handle = (name) => ({ getFile: async () => new File(['x'], name) });
  let answers = [[handle('imx.onnx'), handle('imx.onnx.json')]];
  window.showOpenFilePicker = async () => answers.shift() ?? null;
  await reset({ list: ['sb'] });
  gate = deferred();
  host.querySelector('.vl-add').click(); await tryUntil('the import is loading', () => loaded.some((l) => l.startsWith('imx')) || undefined);
  row('sb').click(); await flush();
  gate.resolve(); gate = null;
  const ok = await settledOn('sb', 'sb speaking after the import');
  t('import: a voice marked while an import loads speaks once the import lands (they load one after the other)',
    !!ok && loaded.indexOf('sb.onnx+sb.onnx.json') > loaded.indexOf('imx.onnx+imx.onnx.json'), JSON.stringify({ voice: tts.ttsVoiceName(), loaded }));
}

// ── #440 round 3 ──
{ // bot 1: a failed load falls back only to a voice the engine still has, so the loop stops
  await reset({ list: ['fa', 'fb'] });
  localStorage.setItem('eido.tts.lastVoice', 'fa');
  await tick(true); await settledOn('fa', 'fa speaking');
  tts.setTtsSource(async () => ({ pcm: new Int16Array(1), sampleRate: 22050 }), 'outside');   // a source set from outside the row
  loadFails = true;
  const before = loaded.length;
  row('fb').click();
  await pause('long enough for a loop that keeps retrying to load again and again', 600);
  loadFails = false;
  t('a failed load with the row\'s old voice gone from the engine stops on the engine\'s voice instead of retrying',
    loaded.length - before === 1 && tts.isTtsEnabled() && tts.ttsVoiceName() === 'outside', JSON.stringify({ loads: loaded.length - before, voice: tts.ttsVoiceName() }));
}

{ // bot 2: a failed import doesn't turn on the voice that was already there
  const handle = (name) => ({ getFile: async () => new File(['x'], name) });
  let answers = [[handle('broken.onnx'), handle('broken.onnx.json')]];
  window.showOpenFilePicker = async () => answers.shift() ?? null;
  await reset({ source: true });
  loadFails = true;
  host.querySelector('.vl-add').click();
  await tryUntil('the broken import was tried and has finished', () => (loaded.includes('broken.onnx+broken.onnx.json') && !host.querySelector('.vl-loading')) || undefined);
  loadFails = false;
  await flush(20);
  t('import: an import that fails leaves speech off, even with another voice loaded', !tts.isTtsEnabled() && !box().checked, JSON.stringify({ on: tts.isTtsEnabled(), checked: box().checked }));
}

{ // bot 6: a switch that fails leaves the working voice as the one remembered
  await reset({ list: ['wa', 'wb'] });
  localStorage.setItem('eido.tts.lastVoice', 'wa');
  await tick(true); await settledOn('wa', 'wa speaking');
  loadFails = true;
  row('wb').click();
  await tryUntil('the switch to wb was tried and has finished', () => (opened.includes('wb') && !host.querySelector('.vl-loading')) || undefined);
  loadFails = false;
  t('switch: a switch whose load fails keeps the working voice remembered for the next page, not the one that failed',
    localStorage.getItem('eido.tts.lastVoice') === 'wa' && tts.ttsVoiceName() === 'wa', JSON.stringify({ saved: localStorage.getItem('eido.tts.lastVoice'), voice: tts.ttsVoiceName() }));
}

{ // bot 7: a voice forgotten while it loads is not installed or turned on when the load finishes
  await reset({ list: ['ga', 'gb'] });
  localStorage.setItem('eido.tts.lastVoice', 'ga');
  await tick(true); await settledOn('ga', 'ga speaking');
  gate = deferred();
  row('gb').click(); await tryUntil('gb is loading', () => opened.includes('gb') || undefined);
  row('gb').querySelector('.vl-x').click(); await flush();
  gate.resolve(); gate = null;
  await tryUntil('the loads settle back on ga', () => (!host.querySelector('.vl-loading') && tts.isTtsEnabled() && tts.ttsVoiceName() === 'ga') || undefined, { ms: 3_000 });
  await flush(20);
  t('forget: a voice forgotten during its own load never speaks and isn\'t remembered; speech goes on with the remembered voice',
    tts.isTtsEnabled() && tts.ttsVoiceName() === 'ga' && localStorage.getItem('eido.tts.lastVoice') === 'ga', JSON.stringify({ voice: tts.ttsVoiceName(), on: tts.isTtsEnabled(), saved: localStorage.getItem('eido.tts.lastVoice') }));
}

// ── G2-014: whatever load is running, an untick made during it is the last word ──
{
  const handle = (name) => ({ getFile: async () => new File(['x'], name) });
  let answers = [];
  window.showOpenFilePicker = async () => answers.shift() ?? null;
  await reset({});
  answers = [[handle('plain.onnx'), handle('plain.onnx.json')]];
  host.querySelector('.vl-add').click(); await flush(12);
  t('import: a voice imported with the box left alone turns speech on', loaded.at(-1) === 'plain.onnx+plain.onnx.json' && tts.isTtsEnabled(), `loaded=${loaded}`);
  await reset({});
  gate = deferred();
  answers = [[handle('late.onnx'), handle('late.onnx.json')]];
  host.querySelector('.vl-add').click(); await flush(12);
  const shownTicked = box().checked;
  await tick(false);
  gate.resolve(); await flush(12);
  t('import: unticked while the import loads, speech stays off once it has loaded',
    shownTicked && loaded.at(-1) === 'late.onnx+late.onnx.json' && tts.ttsAvailable() && !tts.isTtsEnabled() && !box().checked,
    JSON.stringify({ shownTicked, on: tts.isTtsEnabled(), checked: box().checked }));
}
{
  await reset({ list: ['s1', 's2'] });
  tts.setTtsSource(async () => ({ pcm: new Int16Array(1), sampleRate: 22050 }), 's1'); tts.setTtsEnabled(true);
  gate = deferred();
  row('s2').click(); await flush();
  await tick(false);
  gate.resolve(); await flush(10);
  t('switch: unticked while a live switch loads, speech stays off with the new voice ready',
    tts.ttsVoiceName() === 's2' && !tts.isTtsEnabled() && !box().checked, JSON.stringify({ voice: tts.ttsVoiceName(), on: tts.isTtsEnabled() }));
}

{ // G2-014 (review): the last click wins both ways; an untick then a re-tick while the load runs ends with speech on
  const handle = (name) => ({ getFile: async () => new File(['x'], name) });
  let answers = [];
  window.showOpenFilePicker = async () => answers.shift() ?? null;
  await reset({});
  gate = deferred();
  answers = [[handle('back.onnx'), handle('back.onnx.json')]];
  host.querySelector('.vl-add').click(); await flush(12);
  await tick(false); await tick(true);
  gate.resolve(); await flush(12);
  t('import: unticked then ticked again while it loads, speech is on with the imported voice once it lands',
    tts.isTtsEnabled() && tts.ttsVoiceName() === 'back' && box().checked, JSON.stringify({ on: tts.isTtsEnabled(), voice: tts.ttsVoiceName(), checked: box().checked }));
}
{
  await reset({ list: ['r1', 'r2'] });
  tts.setTtsSource(async () => ({ pcm: new Int16Array(1), sampleRate: 22050 }), 'r1'); tts.setTtsEnabled(true);
  gate = deferred();
  row('r2').click(); await flush();
  await tick(false); await tick(true);
  gate.resolve(); await flush(10);
  t('switch: unticked then ticked again while it loads, speech is on with the new voice',
    tts.isTtsEnabled() && tts.ttsVoiceName() === 'r2' && box().checked, JSON.stringify({ voice: tts.ttsVoiceName(), on: tts.isTtsEnabled(), checked: box().checked }));
}

// ── the list repaints in place unless its structure changed ──
{
  await reset({ list: ['a', 'b', 'c'] });
  const before = rows();
  await repaint();
  t('list: same membership → in place (row nodes survive)', rows().length === 3 && rows().every((r, i) => r === before[i]));
  voices.push({ id: 'd', name: 'd' });
  await repaint();
  t('list: a membership change rebuilds', rows().length === 4 && rows()[0] !== before[0]);
  tts.setTtsSource(async () => ({ pcm: new Int16Array(1), sampleRate: 22050 }), 'a'); tts.setTtsEnabled(true);
  gate = deferred();
  row('c').click(); await flush();
  t('list: a loading row appearing is structural (rebuilt, carries .vl-loading)', !!host.querySelector('.vl-loading') && row('c')?.classList.contains('vl-loading'));
  gate.resolve(); await flush(10);
}
{
  await reset({});
  const pane = host.querySelector('.vl-pane');
  await repaint();
  t('list: an empty list already painted stays in place', !!pane && host.querySelector('.vl-pane') === pane);
  voices.push({ id: 'x', name: 'x' });
  await repaint();
  t('list: rows expected but none carry data-id → rebuilt with the rows', rows().map((r) => r.dataset.id).join() === 'x' && host.querySelector('.vl-pane') !== pane);
  t('list: …and the rebuild says so, not "empty list"', /no data-id rows, but 1 item/.test(String(lastWhy('tts-list'))), String(lastWhy('tts-list')));
}
{ // an empty list gains a loading row (a first voice importing) and loses it again: neither repaint is "in place"
  const { renderVoiceList } = await import(M('audio/tts-list.js'));
  const el = document.createElement('div'); document.body.append(el);
  const draw = (loading) => renderVoiceList(el, { items: [], selected: null, on: {}, loading });
  draw(null);
  const pane = el.querySelector('.vl-pane');
  draw({ id: 'file:first', name: 'first', since: Date.now() });
  t('When an empty voice list starts loading a voice, the loading row appears.', !!el.querySelector('.vl-loading') && el.querySelector('.vl-loading .vl-name')?.textContent === 'first' && el.querySelector('.vl-pane') !== pane,
    String(lastWhy('tts-list')));
  draw(null);
  t('When the load ends and the list is still empty, the loading row goes away.', !el.querySelector('.vl-loading'), String(lastWhy('tts-list')));
  el.remove();
}

// ── adding a file: the matching FILE is asked for first; the folder only after a decline; a pending row resumes ──
{
  const calls = [];
  const handle = (name) => ({ getFile: async () => new File(['x'], name) });
  let answers = [];     // what each file prompt returns, in order
  window.showOpenFilePicker = async () => { calls.push('file'); return answers.shift() ?? null; };
  window.showDirectoryPicker = async () => { calls.push('folder'); throw Object.assign(new Error('declined'), { name: 'AbortError' }); };
  const add = () => host.querySelector('.vl-add');
  await reset({});
  answers = [[handle('piper.onnx')], [handle('piper.onnx.json')]];
  add().click(); await flush(12);
  t('add: lone .onnx → asks for the matching FILE; picking it imports, no folder ask', calls.join() === 'file,file' && loaded.at(-1) === 'piper.onnx+piper.onnx.json', `${calls} / ${loaded}`);
  calls.length = 0; voices = [];
  await reset({});
  answers = [[handle('piper.onnx')], null];
  add().click(); await flush(12);
  t('add: the file declined → the folder is offered after it', calls.join() === 'file,file,folder', calls.join());
  t('add: both declined → a resumable pending row', !!row('__pending'), rows().map((r) => r.dataset.id).join());
  calls.length = 0;
  tts.setTtsEnabled(false);
  answers = [[handle('piper.onnx.json')]];
  row('__pending').click(); await flush(12);
  t('select __pending resumes the import whatever the enable state', calls.join() === 'file' && loaded.at(-1) === 'piper.onnx+piper.onnx.json', `${calls} / ${loaded}`);
  // a .json first, then a resume pick with no model in it: Piper does not recognise the pair, so nothing loads
  calls.length = 0; voices = [];
  await reset({});
  answers = [[handle('cfg.onnx.json')], null];
  add().click(); await flush(12);
  const loads = loaded.length;
  answers = [[handle('notes.txt')]];
  row('__pending').click(); await flush(12);
  t('A .json file is pending, and then you pick a file that Piper does not recognise. Nothing loads, and the panel asks you again.', loaded.length === loads && /that was not a \.onnx — try again/.test(note()) && !!row('__pending'),
    `loads ${loads} → ${loaded.length}, note="${note()}"`);
}

{ // a loading row's clock ticks on its own (it was cleared on its first tick, run before the row was in the page)
  const { renderVoiceList } = await import(M('audio/tts-list.js'));
  const since = Date.now() - 5_000, clocks = () => [...document.querySelectorAll('.vl-clocks .vl-loading .vl-note')].map((e) => e.textContent);
  const solo = document.createElement('div'), listed = document.createElement('div'); solo.className = listed.className = 'vl-clocks';
  document.body.append(solo, listed);
  renderVoiceList(solo, { items: [], selected: null, on: {}, loading: { id: 'new', name: 'new', since } });
  renderVoiceList(listed, { items: [{ id: 'v', name: 'v' }], selected: null, on: {}, loading: { id: 'v', name: 'v', since } });
  const first = clocks(); await pause('two of the clocks\' 1 s ticks: elapsed time is what this row reads', 2_200); const later = clocks();
  t('clock: a new voice\'s loading row and a listed voice\'s both count up by themselves', first.length === 2 && later.length === 2 && later.every((x, i) => x !== first[i]), JSON.stringify({ first, later }));
  solo.remove(); listed.remove();
}

{ // an engine's progress text survives the loading row's clock (the clock read the status the row was built with)
  const handle = (name) => ({ getFile: async () => new File(['x'], name) });
  let answers = [];
  window.showOpenFilePicker = async () => answers.shift() ?? null;
  await reset({});
  await pause('the earlier rows\' failure timers (3 s) clear the status; let them run out first', 3_200);
  gate = deferred(); const progress = 'compiling voice model';
  answers = [[handle('slow.onnx')], [handle('slow.onnx.json')]];
  host.querySelector('.vl-add').click(); await flush(12);
  report?.({ text: progress }); await flush();
  const shown = () => host.querySelector('.vl-loading .vl-note')?.textContent ?? '(no row)';
  const at = shown(); await pause('one of the clock\'s 1 s ticks, which repainted the old status', 1_300); const later = shown();
  t('progress: the engine\'s text stays on the loading row past a clock tick (the clock may add its seconds)', at.startsWith(progress) && later.startsWith(progress), JSON.stringify({ at, later }));
  report = null; gate.resolve(); await flush(12);
}

{ // G2-040: an earlier failure's clear timer must not wipe a newer load's loading row
  const handle = (name) => ({ getFile: async () => new File(['x'], name) });
  let answers = [];
  window.showOpenFilePicker = async () => answers.shift() ?? null;
  await reset({ list: ['w1'] });
  loadFails = true;
  answers = [[handle('bad.onnx'), handle('bad.onnx.json')]];
  host.querySelector('.vl-add').click(); await flush(12);
  loadFails = false;
  gate = deferred();
  const pending = tick(true); await flush(10);
  t('timer setup: the newer load shows its loading row, not the old error', !!host.querySelector('.vl-loading') && /^loading w1/.test(note()), `note="${note()}"`);
  report?.({ text: 'warming w1' }); await flush();
  await pause('the failed import\'s 3 s clear timer', 3_200); await flush();
  t('timer: the old failure\'s timer leaves the newer load\'s row and progress note alone', (host.querySelector('.vl-loading .vl-note')?.textContent ?? '').startsWith('warming w1') && /^(loading w1|warming w1)/.test(note()), `row note="${host.querySelector('.vl-loading .vl-note')?.textContent}" head="${note()}"`);
  gate.resolve(); await pending; await flush(10);
}

{ // G2-040: a failed pick's clear timer must not wipe an import that started after it
  const handle = (name) => ({ getFile: async () => new File(['x'], name) });
  let answers = [];
  window.showOpenFilePicker = async () => answers.shift() ?? null;
  await reset({ list: ['p1'] });
  loadFails = true;
  await tick(true); await tryUntil('the failed pick is reported', () => /engine refused/.test(note()) || undefined);
  loadFails = false;
  gate = deferred();
  answers = [[handle('imp.onnx'), handle('imp.onnx.json')]];
  const before = loaded.length;
  host.querySelector('.vl-add').click(); await tryUntil('the import\'s load has begun', () => loaded.length > before || undefined);
  report?.({ text: 'warming imp' }); await flush();
  await pause('the failed pick\'s 2.5 s clear timer', 2_700); await flush();
  const rowNote = host.querySelector('.vl-loading .vl-note')?.textContent ?? '(no row)';
  t('timer: a failed pick\'s timer leaves a later import\'s progress alone', rowNote.startsWith('warming imp'), `row note="${rowNote}"`);
  gate.resolve(); await flush(12);
}

{ // G2-040 (bot #391 19): nor may it wipe an add that is waiting on its matching-file picker, a status no load started
  const handle = (name) => ({ getFile: async () => new File(['x'], name) });
  let second = null;
  const answers = [[handle('lone.onnx')], new Promise((r) => { second = r; })];   // the matching-file pick stays open
  window.showOpenFilePicker = async () => answers.shift() ?? null;
  window.showDirectoryPicker = async () => { throw Object.assign(new Error('declined'), { name: 'AbortError' }); };
  await reset({ list: ['q1'] });
  loadFails = true;
  await tick(true); await tryUntil('the failed pick is reported', () => /engine refused/.test(note()) || undefined);   // its 2.5 s clear timer starts
  loadFails = false;
  host.querySelector('.vl-add').click(); await flush(12);
  const asked = note();
  await pause('the failed pick\'s 2.5 s clear timer', 2_700); await flush();
  t('timer: a failed pick\'s timer leaves an add\'s "now pick the matching" instruction alone', /now pick the matching/.test(asked) && note() === asked, JSON.stringify({ asked, now: note() }));
  second(null); await flush(12);
}

{ // bot 4 of cad74b399's review: a failed resume's clear timer must not wipe the next resume's "try again". The timer is
  // held and run by hand once the newer status is up, so the order is fixed
  const handle = (name) => ({ getFile: async () => new File(['x'], name) });
  let answers = [];
  window.showOpenFilePicker = async () => answers.shift() ?? null;
  window.showDirectoryPicker = async () => { throw Object.assign(new Error('declined'), { name: 'AbortError' }); };
  await reset({});
  answers = [[handle('r.onnx.json')], null];
  host.querySelector('.vl-add').click(); await flush(12);
  const held = [], realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => (ms === 3000 ? (held.push(fn), 0) : realSetTimeout(fn, ms, ...a));
  try {
    loadFails = true; answers = [[handle('r.onnx')]];
    row('__pending').click(); await flush(12);
    loadFails = false;
    const failed = note();
    answers = [[handle('notes.txt')]];
    row('__pending').click(); await flush(12);
    const asked = note();
    for (const f of held.splice(0)) f(); await flush();
    t('resume: a failed resume\'s clear timer leaves the next resume\'s "try again" alone',
      /engine refused/.test(failed) && /that was not a \.onnx — try again/.test(asked) && note() === asked, JSON.stringify({ failed, asked, now: note() }));
  } finally { globalThis.setTimeout = realSetTimeout; }
}

console.log(`\n${ok} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);

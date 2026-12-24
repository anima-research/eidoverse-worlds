// voiceconsent-test — speech-to-text consent (client/lib/audio/voice-consent.js), headless: the question is a stub that
// records what it was asked and answers as told.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/voice-consent-test.mjs
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";
import { fileURLToPath } from 'node:url';
import { suite } from '../gate/suite.ts';
GlobalRegistrator.register({ url: "http://localhost/" });

const lib = (p) => fileURLToPath(new URL(`../../client/lib/${p}`, import.meta.url));
const handlers = new Map(), emitted = [];
mock.module(lib('base.js'), () => ({ bus: {
  on(t, f) { if (!handlers.has(t)) handlers.set(t, []); handlers.get(t).push(f); },
  emit(t, p) { emitted.push([t, p]); for (const f of handlers.get(t) ?? []) f(p); } } }));
const asks = []; let answer = null;
mock.module(lib('edit/confirm-center.js'), () => ({ chooseCenter: (q) => { asks.push(q); return Promise.resolve(answer); } }));

const KEY = 'eido.audio.prefs';
const S = suite('voiceconsent');
// a stored false from before #386: a Not now, or a dismissal (both were saved as false), so not an answer anyone can be held to
localStorage.setItem(KEY, JSON.stringify({ sttConsent: false }));
const vc = await import('../../client/lib/audio/voice-consent.js');
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}').sttConsent ?? null;
// another tab writing the prefs: its storage event, as this tab receives it
const otherTab = (prefs) => { const v = prefs === null ? null : JSON.stringify(prefs); if (v === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, v);
  dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: v })); };

{ answer = null; asks.length = 0;
  const got = await vc.ensureSttConsent();
  S.check('VC2 a false stored before #386 (a Not now or a dismissal, the same then) is not a refusal: the next mic-on asks', asks.length === 1 && got === false && stored() === false, JSON.stringify({ asks: asks.length, got }));
  const q = asks[0] ?? {}, no = q.choices?.find((c) => c.v === 'no');
  S.check('VC3 the question says a no is kept and where it changes, and its no button says what it does', /remembered/i.test(q.body ?? '') && /settings → audio → speech-to-text/.test(q.body ?? '') && no?.label === 'Keep it off' && q.focus === 'no', JSON.stringify({ body: q.body, choices: q.choices }));
  answer = 'no'; asks.length = 0;
  const no1 = await vc.ensureSttConsent(), no2 = await vc.ensureSttConsent();
  S.check('VC4 Keep it off is remembered: the next mic-on says no without asking', no1 === false && no2 === false && asks.length === 1 && stored() === false, JSON.stringify({ no1, no2, asks: asks.length }));
  otherTab(JSON.parse(localStorage.getItem(KEY))); asks.length = 0;
  const no3 = await vc.ensureSttConsent();
  S.check('VC4b …and read back from storage it is still an answer, not the old ambiguous false', no3 === false && asks.length === 0, JSON.stringify({ no3, asks: asks.length, stored: JSON.parse(localStorage.getItem(KEY)) })); }
{ otherTab(null); answer = null; asks.length = 0;
  const d1 = await vc.ensureSttConsent(), d2 = await vc.ensureSttConsent();
  S.check('VC5 a dismissal is not remembered: no for now, and the next mic-on asks again', d1 === false && d2 === false && asks.length === 2 && stored() === null, JSON.stringify({ d1, d2, asks: asks.length, stored: stored() })); }
{ vc.setSttConsent(true); emitted.length = 0;
  otherTab({ ...vc.audioPrefs(), sttConsent: false, sttAnswered: true });
  S.check('VC1 consent withdrawn in another tab is withdrawn here, and said (stt.js stops the recognizer on it)', vc.sttConsented() === false && emitted.some(([t, p]) => t === 'audio:stt-consent' && p === false), JSON.stringify(emitted));
  otherTab(null);
  emitted.length = 0; dispatchEvent(new StorageEvent('storage', { key: 'some.other.key', newValue: '1' }));
  S.check('VC1b …a storage event for another key changes nothing', emitted.length === 0, JSON.stringify(emitted));
  answer = null; asks.length = 0;
  const got = await vc.ensureSttConsent();
  S.check('VC1c …and the prefs cleared there: never asked here either, so the next ask asks', asks.length === 1 && got === false && stored() === null, JSON.stringify({ asks: asks.length, got, stored: stored() })); }
{ emitted.length = 0;
  vc.setMaxHearingRadius(4.5);
  const e1 = vc.maxHearingRadius();
  vc.setMaxHearingRadius(null);
  const e2 = vc.maxHearingRadius();
  S.check('VC6 maxHearingRadius preference persists (clamped) and emits audio:max-hearing-radius on change/clear',
    e1 === 4.5 && e2 === null && emitted.some(([t, p]) => t === 'audio:max-hearing-radius' && p === 4.5) && emitted.some(([t, p]) => t === 'audio:max-hearing-radius' && p === null),
    JSON.stringify({ e1, e2, emitted })); }
S.done();

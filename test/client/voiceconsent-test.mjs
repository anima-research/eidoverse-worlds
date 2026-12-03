// voiceconsent-test — speech-to-text consent (client/lib/audio/voiceconsent.js), headless: the question is a stub that
// records what it was asked and answers as told.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/voiceconsent-test.mjs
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
mock.module(lib('edit/confirmcenter.js'), () => ({ chooseCenter: (q) => { asks.push(q); return Promise.resolve(answer); } }));

const KEY = 'eido.audio.prefs';
const S = suite('voiceconsent');
const vc = await import('../../client/lib/audio/voiceconsent.js');
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}').sttConsent ?? null;
// another tab writing the prefs: its storage event, as this tab receives it
const otherTab = (prefs) => { const v = prefs === null ? null : JSON.stringify(prefs); if (v === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, v);
  dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: v })); };

{ vc.setSttConsent(true); emitted.length = 0;
  otherTab({ ...vc.audioPrefs(), sttConsent: false, sttAnswered: true });
  S.check('VC1 consent withdrawn in another tab is withdrawn here, and said (stt.js stops the recognizer on it)', vc.sttConsented() === false && emitted.some(([t, p]) => t === 'audio:stt-consent' && p === false), JSON.stringify(emitted));
  otherTab(null);
  emitted.length = 0; dispatchEvent(new StorageEvent('storage', { key: 'some.other.key', newValue: '1' }));
  S.check('VC1b …a storage event for another key changes nothing', emitted.length === 0, JSON.stringify(emitted));
  answer = null; asks.length = 0;
  const got = await vc.ensureSttConsent();
  S.check('VC1c …and the prefs cleared there: never asked here either, so the next ask asks', asks.length === 1 && got === false && stored() === null, JSON.stringify({ asks: asks.length, got, stored: stored() })); }
S.done();

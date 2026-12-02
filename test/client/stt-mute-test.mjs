// STT under mute: EXECUTE stt.js with a fake SpeechRecognition and count the `say`s. Your own mute means the room gets
// nothing from you, captions included (micstate.js toggleMute). A moderator's voice mute is the server's, on voice
// only: captions are says, which the moderator's chat mute governs (the server refuses them), so they keep posting.
// Captions post only for speech the room heard (micstate.js roomHears): the recognizer hears you below the voice gate,
// where the room does not, so a final result posts only if the room heard you at some point since the last one.
//
// Run: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/stt-mute-test.mjs
import { fileURLToPath } from "node:url";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";
import { pause } from '../gate/wait.ts';
GlobalRegistrator.register({ url: "http://localhost/?world=t&name=p" });

const said = [];
mock.module(fileURLToPath(new URL('../../client/lib/net.js', import.meta.url)), () => ({
  say: (text) => { said.push(text); }, sendTyping: () => {}, sendRequest: async () => ({ ok: true }), net: {},
}));
mock.module(fileURLToPath(new URL('../../client/lib/ui/ui.js', import.meta.url)), () => ({ flashHint: () => {} }));

// the recognizer: `running` is whether it holds the mic; final() delivers a result as Chrome would
let rec = null;
class FakeSR {
  constructor() { rec = this; this.running = false; this.starts = 0; }
  start() { if (this.running) throw new Error('already started'); this.running = true; this.starts++; this.onstart?.(); }
  stop() { if (!this.running) return; this.running = false; this.onend?.(); }
  abort() { if (!this.running) return; this.running = false; this.onend?.(); }
  final(text) { const r = [{ transcript: text }]; r.isFinal = true; this.onresult?.({ resultIndex: 0, results: [r] }); }
}
window.SpeechRecognition = FakeSR;
window.__sfuMicOn = () => true;   // the transport's answer ignores mute: the device stays published while muted

localStorage.clear();
const vc = await import('../../client/lib/audio/voiceconsent.js');
const ms = await import('../../client/lib/audio/micstate.js');
await import('../../client/lib/audio/stt.js');
const { bus } = await import('../../client/lib/base.js');

// the voice: a synthetic lane the transport carries; the room hears it while it is audible (voice.at, its last audible
// moment: Infinity is speaking now, 0 is never)
const voice = { at: Infinity };
ms.gateFor({ synthetic: true, getTracks: () => [{ enabled: true, readyState: 'live' }], audibleAt: () => voice.at });
ms.setLaneCarrier(() => true);

let ok = 0, bad = 0;
const t = (n, cond) => { cond ? ok++ : bad++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${n}`); };
const posted = (s) => said.some((x) => x.includes(s));

vc.setSttConsent(true);
bus.emit('audio:mic', true);
t('setup: a recognizer was built and started', !!rec && rec.running);
rec.final('open line');
t('unmuted: a final result is posted', posted('open line'));

// a result already in flight when mute lands: the emit gate must refuse it
const inflight = rec;
ms.toggleMute(true);
inflight.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: 'in flight at mute' }], { isFinal: true })] });
t('muted: a result arriving after mute is NOT posted', !posted('in flight at mute'));
t('muted: the recognizer lets go of the mic', !inflight.running);

ms.toggleMute(false);
t('unmuted: the recognizer listens again', !!rec && rec.running);
rec.final('after unmute');
t('unmuted: a final result is posted again', posted('after unmute'));

ms.setModeratorMute(true);
rec.final('under a voice mute');
t('a moderator\'s voice mute: captions still post (a chat mute is what refuses them), and the recognizer keeps listening',
  posted('under a voice mute') && rec.running);
ms.setModeratorMute(false);

// below the gate: the recognizer hears what the room never did
voice.at = 0;
t('setup: the room does not hear a silent lane', !ms.roomHears());
rec.final('below the gate');
t('a final result the room never heard is NOT posted', !posted('below the gate'));
t('...and leaves a mark in the caption diagnostics, not the chat', /drop:unheard×1/.test(window.__sttTally()));

// heard, then finalized after the voice went quiet (Chrome finalizes on the silence after speech)
voice.at = Infinity;
await pause('the room hears you for a few of stt.js\'s 100 ms samples', 300);
voice.at = 0;
rec.final('heard then finalized');
t('a final result the room heard at some point since the last one is posted', posted('heard then finalized'));
rec.final('next one unheard');
t('the latch resets after a final: the next unheard result is NOT posted', !posted('next one unheard'));

// a session that ends without a final does not carry what the room heard into the next one
voice.at = Infinity;
await pause('the room hears you, then the session ends without a final', 300);
voice.at = 0;
const before = rec.starts;
rec.stop();
t('setup: the recognizer restarted after its session ended', rec.running && rec.starts === before + 1);
rec.final('next session unheard');
t('the latch resets when a session ends: an unheard result in the next one is NOT posted', !posted('next session unheard'));

console.log(`\n${ok} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);

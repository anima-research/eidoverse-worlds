// test/client/chat-speech-test.mjs — chat mention parity (mention-rx.js vs mcpl/mention.ts) and TTS spokenForm/ttsChunks.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/chat-speech-test.mjs
import { mentionRx, mentionPattern } from '../../client/lib/ui/mention-rx.js';
import { mentionRegexFor } from '../../mcpl/mention.ts';
import { spokenForm, ttsChunks } from '../../client/lib/audio/tts-chunk.js';
import { speechGain, audioVolumeNotice, clampEarmuffs, speechConfigOf } from '../../shared/speech.js';
import { SpeechGate } from '../../server/speech-gate.ts';
import { makeReplica } from '../../shared/protocol/replica.js';
import { DIALECT, VERSION } from '../../shared/protocol/fold.js';
import { suite } from '../gate/suite.ts';

const S = suite('chat-speech');
const check = (name, cond, detail) => S.check(name, cond, detail);

// ---- 1. chat-mention (client/lib/ui/mention-rx.js & mcpl/mention.ts parity) ----
{
  const rx = mentionRx, pattern = mentionPattern;
  const chips = (text, names) => [...text.matchAll(pattern(names))].filter((m) => m[2]).map((m) => m[2]);
  const links = (text, names) => [...text.matchAll(pattern(names))].filter((m) => m[1]).length;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const line = (x) => `Take one more step with it, ${x}, please`;

  const ROWS = [
    ['R1', ['helen', 'cairn', 'cairn-bridge'], line('cairn-bridge'), ['cairn-bridge'], false],
    ['R2', ['helen', 'cairn-bridge', 'cairn'], line('cairn-bridge'), ['cairn-bridge'], false],
    ['R3', ['helen', 'cairn', 'bridge-cairn'], line('bridge-cairn'), ['bridge-cairn'], false],
    ['R4', ['helen', 'cairn', 'cairnbridge'], line('cairnbridge'), ['cairnbridge'], false],
    ['R5', ['helen', 'cairn', 'cairn2'], line('cairn2'), ['cairn2'], false],
    ['R6', ['helen', 'cairn', 'cairn-bridge'], '@cairn-bridge and @cairn', ['@cairn-bridge', '@cairn'], true],
    ['R7a', ['helen', 'cairn', 'cairn-bridge'], 'a word (cairn-bridge) aside', ['cairn-bridge'], false],
    ['R7b', ['helen', 'cairn', 'cairn-bridge'], 'that one goes to cairn-bridge.', ['cairn-bridge'], false],
    ['R8', ['helen', 'cairn', 'mythos'], 'cairn, mythos: hi', ['cairn', 'mythos'], true],
    ['R10', ['helen', 'cairn', 'cairn-0042'], line('cairn-0042'), ['cairn-0042'], false],
    ['R11', ['helen', 'cairn'], 'xcairn and @@cairn', [], false],
    ['R12', ['helen', 'Ann', 'Ann Lee'], '@Ann Lee, hi', ['@Ann Lee'], false],
  ];
  for (const [id, roster, text, want, pinged] of ROWS) {
    const got = chips(text, roster);
    check(`${id} chips`, same(got, want), `got ${JSON.stringify(got)}`);
    check(`${id} ping`, rx('cairn').test(text) === pinged, `cairn pinged: ${!pinged}`);
  }
  {
    const text = 'see https://eidoverse.animalabs.ai/?who=cairn now';
    check('R9 link only', links(text, ['helen', 'cairn']) === 1 && chips(text, ['helen', 'cairn']).length === 0);
  }
  {
    const groups = (text, names, o) => [...text.matchAll(mentionPattern(names, o))].map((m) => [m[1] ?? null, m[2] ?? null]);
    check('R13 links:false: a URL or a NUL is no link', !groups('see https://x.example/ and a\u0000b', ['helen'], { links: false }).some(([l]) => l != null));
    check('R14 an empty roster chips nothing, a NUL included', groups('a \u0000 b', []).length === 0);
  }
  const TEXTS = [...ROWS.map((r) => r[2]), 'see https://eidoverse.animalabs.ai/?who=cairn now'];
  const NAMES = [...new Set(ROWS.flatMap((r) => r[1]))];
  for (const name of NAMES) {
    const door = mentionRegexFor([name]);
    const differ = TEXTS.filter((t) => rx(name).test(t) !== door.test(t));
    check(`P ${name}`, differ.length === 0, `differs on ${JSON.stringify(differ)}`);
  }
}

// ---- 2. spoken-form (client/lib/audio/tts-chunk.js) ----
{
  const t = (name, got, want) => check(name, got === want, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  t('``` fenced code never speaks', spokenForm('before ```js\nconst x = 1;\n``` after'), 'before after');
  t('a mid-line ~~~ is spoken (a pause), as on main', spokenForm('the wave goes ~~~ like this'), 'the wave goes, like this');
  t('a trailing yay~~~ is spoken, as on main', spokenForm('yay~~~ that was fun, see you tomorrow'), 'yay~~~ that was fun, see you tomorrow');
  t('unterminated fence drops to end', spokenForm('look: ```raw dump of everything'), 'look:');
  t('a ~~~ fence with its closing line never speaks', spokenForm('before\n~~~py\nx = 1\n~~~\nafter'), 'before after');
  t('a ~~~ fence whose info string follows a space never speaks', spokenForm('before\n~~~ python\nx = 1\n~~~\nafter'), 'before after');
  t('a ~~~~ fence closes only on four or more tildes, not on a ~~~ line inside it', spokenForm('a\n~~~~\n~~~\ncode\n~~~~\nb'), 'a b');
  t('a ~~~ fence in CRLF text never speaks', spokenForm('a\r\n~~~\r\ncode\r\n~~~\r\nb'), 'a b');
  { const said = spokenForm('~~~~\ncode\n~~~\nprose after');
    t('a ~~~~ opener is not closed by a shorter ~~~ line: with no closing line, all of it is spoken', String(/code/.test(said) && /prose after/.test(said)), 'true'); }
  t('an empty ~~~ fence never speaks', spokenForm('a\n~~~\n~~~\nb'), 'a b');
  t('a ``` fence holding a ~~~ line is one fence', spokenForm('a ```\n~~~\nx\n``` b ~~~ c'), 'a b, c');
  t('a line opening ~~~ with no closing line is spoken, words and all', spokenForm('hi\n~~~ waves to everyone\nbye'), 'hi, waves to everyone\nbye');
  t('bare URL becomes link', spokenForm('grab https://a-b.trycloudflare.com/?k=v&x=1 now'), 'grab link now');
  t('markdown link keeps its label', spokenForm('see [the runbook](https://x.y/z) here'), 'see the runbook here');
  t('world:staging pauses instead of naming the colon', spokenForm('join world:staging'), 'join world, staging');
  t('times keep their colon', spokenForm('at 6:04 sharp'), 'at 6:04 sharp');
  t('arrows become pauses', spokenForm('a -> b => c'), 'a , b , c');
  t('bullets become pauses', spokenForm('x · y • z'), 'x , y , z');
  t('emphasis + emoji still stripped', spokenForm('*hello* 🌒 **there**'), 'hello there');
  t('spaced colon untouched (prosodic already)', spokenForm('one thing: the gate'), 'one thing: the gate');
  t('fence-only utterance is silent', JSON.stringify(ttsChunks('```\nlogs\n```')), '[]');
  t('a skin-toned emoji is stripped whole', spokenForm('nice 👍🏽 work'), 'nice work');
  t('a toned-emoji-only utterance is silent', JSON.stringify(ttsChunks('👍🏽')), '[]');
  t('a flag is stripped whole', spokenForm('go 🇫🇷 team'), 'go team');
  t('a keycap keeps its digit, not the keycap mark', spokenForm('step 1\uFE0F\u20E3 now'), 'step 1 now');
  t('a tag-sequence flag is stripped whole', spokenForm('hi 🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F} there'), 'hi there');
}

// ---- 3. proximity speech, audio-volumes & replica `after` cursor (#67) ----
{
  const proxCfg = { proximity: true, near: 3, radius: 20 };
  const legacyCfg = speechConfigOf({});
  const makeBoxVol = (id, center, size, opts = {}) => {
    const half = size.map((s) => s / 2);
    const toLocal = (p) => [p[0] - center[0], p[1] - center[1], p[2] - center[2]];
    return {
      id, shape: 'box', size, half, toLocal, priority: opts.priority ?? 0,
      label: opts.label ?? id, inOut: opts.inOut ?? 1, outIn: opts.outIn ?? 1,
      audioNear: opts.near ?? null, audioRadius: opts.radius ?? null,
    };
  };

  // PS1: open-air rolloff + 1.10x exit hysteresis
  const gClose = speechGain(proxCfg, [], [0, 0, 0], [2, 0, 0]);
  const gMid = speechGain(proxCfg, [], [0, 0, 0], [10, 0, 0]);
  const gFar = speechGain(proxCfg, [], [0, 0, 0], [25, 0, 0]);
  const gEdgeNew = speechGain(proxCfg, [], [0, 0, 0], [21, 0, 0], { wasInRange: false });
  const gEdgeStay = speechGain(proxCfg, [], [0, 0, 0], [21, 0, 0], { wasInRange: true });
  const gEdgeExit = speechGain(proxCfg, [], [0, 0, 0], [22.5, 0, 0], { wasInRange: true });
  check('PS1 open-air proximity: <=near full gain, mid attenuates, >radius silent',
    gClose.audible && gClose.gain === 1 && gMid.audible && gMid.gain > 0 && gMid.gain < 1 && !gFar.audible && gFar.gain === 0,
    JSON.stringify({ gClose, gMid, gFar }));
  check('PS1b 1.10x exit hysteresis holds at 21 m once heard, drops at 22.5 m, refuses fresh entry at 21 m',
    !gEdgeNew.audible && gEdgeStay.audible && gEdgeStay.gain > 0 && !gEdgeExit.audible,
    JSON.stringify({ gEdgeNew, gEdgeStay, gEdgeExit }));

  // PS2: legacy world (absent @world.speech) keeps global text while voice stays 3..20 m
  const legText = speechGain(legacyCfg, [], [0, 0, 0], [100, 0, 0], { mode: 'text' });
  const legVoice = speechGain(legacyCfg, [], [0, 0, 0], [25, 0, 0], { mode: 'voice' });
  check('PS2 absent @world.speech keeps legacy global text while voice stays 3..20 m',
    legacyCfg.proximity === false && legText.audible && legText.gain === 1 && !legVoice.audible,
    JSON.stringify({ legacyCfg, legText, legVoice }));

  // PS3: privacy booth (inOut=0, outIn=0) + spectator never inside any volume
  const booth = makeBoxVol('booth', [0, 0, 0], [4, 4, 4], { label: 'Booth', inOut: 0, outIn: 0 });
  const inToIn = speechGain(proxCfg, [booth], [0, 0, 0], [1, 0, 0]);
  const inToOut = speechGain(proxCfg, [booth], [0, 0, 0], [3, 0, 0]);
  const outToIn = speechGain(proxCfg, [booth], [3, 0, 0], [0, 0, 0]);
  const specAtCenter = speechGain(proxCfg, [booth], [0, 0, 0], [0, 0, 0], { bodilessListener: true });
  check('PS3 inOut=0 booth isolates inside↔outside and blocks a bodiless spectator even at booth center',
    inToIn.audible && !inToOut.audible && !outToIn.audible && !specAtCenter.audible,
    JSON.stringify({ inToIn, inToOut, outToIn, specAtCenter }));

  // PS4: honest privacy disclosure strictly when inOut === 0
  const quietRoom = makeBoxVol('quiet', [10, 0, 0], [4, 4, 4], { label: 'Study', inOut: 0.3, outIn: 0 });
  const nBooth = audioVolumeNotice(booth);
  const nQuiet = audioVolumeNotice(quietRoom);
  check('PS4 audioVolumeNotice fires strictly when inOut===0 and discloses owner readChat access',
    typeof nBooth === 'string' && /owners can read it/i.test(nBooth) && /Booth/.test(nBooth) && nQuiet === null,
    JSON.stringify({ nBooth, nQuiet }));

  // PS5: stage widening + earmuffs narrow-only clamp (never widens past world or booth)
  const stage = makeBoxVol('stage', [50, 0, 0], [6, 4, 6], { label: 'Stage', inOut: 1, outIn: 1, near: 15, radius: 60 });
  const stFar = speechGain(proxCfg, [stage], [50, 0, 0], [95, 0, 0]);
  const stTooFar = speechGain(proxCfg, [stage], [50, 0, 0], [115, 0, 0]);
  const earNarrow = speechGain(proxCfg, [stage], [50, 0, 0], [60, 0, 0], { earmuffs: 5 });
  const earCantWidenWorld = speechGain(proxCfg, [], [0, 0, 0], [25, 0, 0], { earmuffs: 100 });
  const earCantWidenBooth = speechGain(proxCfg, [booth], [0, 0, 0], [3, 0, 0], { earmuffs: 100 });
  check('PS5 stage widens range to 60 m; earmuffs narrows without ever widening past world or booth',
    stFar.audible && !stTooFar.audible && !earNarrow.audible && !earCantWidenWorld.audible && !earCantWidenBooth.audible && clampEarmuffs(0.1) === 0.5 && clampEarmuffs(0) === null,
    JSON.stringify({ stFar, stTooFar, earNarrow, earCantWidenWorld, earCantWidenBooth }));

  // PS6: replica `after` cursor advances intentionally withheld gaps while still catching real dropped packets
  const mkRep = () => {
    const r = makeReplica();
    r.adopt({ dialect: DIALECT, v: VERSION, state: { '@world': { born: 0, c: {} } }, seq: 5 });
    return r;
  };
  const r1 = mkRep();
  const okAfter = r1.ingest([{ kind: 'say', actor: 'u-a', body: { text: 'hi' }, ts: 1000 }], 8, { 'u-a': 'Ann' }, 5, { '8': { loudness: 0.75, distance: 6.5 } });
  const r2 = mkRep();
  const realGap = r2.ingest([{ kind: 'say', actor: 'u-a', body: { text: 'hi' }, ts: 1000 }], 8, { 'u-a': 'Ann' }, 6);
  const r3 = mkRep();
  const oldClient = r3.ingest([{ kind: 'say', actor: 'u-a', body: { text: 'hi' }, ts: 1000 }], 8, { 'u-a': 'Ann' });
  check('PS6 replica after===head advances withheld gap + carries loudness/distance; mismatched or missing after still resyncs',
    !okAfter.resync && r1.seq === 8 && okAfter.says[0]?.loudness === 0.75 && okAfter.says[0]?.distance === 6.5
    && realGap.resync && /^gap/.test(realGap.why) && oldClient.resync && /^gap/.test(oldClient.why),
    JSON.stringify({ okAfter, seq: r1.seq, realGap, oldClient }));

  // PS7: non-finite cfg/volume inputs never fail open or bypass earmuffs
  const badCfg = { proximity: true, near: NaN, radius: NaN };
  const badRes = speechGain(badCfg, [], [0, 0, 0], [10, 0, 0], { earmuffs: 5 });
  const zeroNear = speechGain({ proximity: true, near: 0, radius: 20 }, [], [0, 0, 0], [0, 0, 0]);
  const nanVol = makeBoxVol('nanv', [0, 0, 0], [4, 4, 4], { inOut: NaN, outIn: NaN });
  const nanVolRes = speechGain(proxCfg, [nanVol], [0, 0, 0], [5, 0, 0]);
  check('PS7 non-finite cfg/volume inputs sanitize cleanly and never bypass earmuffs',
    !badRes.audible && zeroNear.audible && zeroNear.gain === 1 && Number.isFinite(nanVolRes.gain),
    JSON.stringify({ badRes, zeroNear, nanVolRes }));

  // PS8: SpeechGate sayAudible fails closed on unrecorded/evicted seqs, and text/voice hysteresis stay independent
  const fakeWorld = { name: 'w', clients: new Set(), log: { seq: 0, live: { state: () => ({ entities: { '@world': { c: {} } } }) } } };
  const sg = new SpeechGate(fakeWorld);
  const cLis = { id: 'Lis', actorId: 'u-lis', spectator: false, surface: 'world', lastPose: { p: [21, 0, 0] } };
  const textAt21 = sg.evalSpeech('u-spk', 'u-spk', [0, 0, 0], cLis, 'text', true);
  const voiceAt21 = sg.evalSpeech('u-spk', 'u-spk', [0, 0, 0], cLis, 'voice', true);
  check('PS8 sayAudible fails closed on unrecorded/evicted seqs; legacy global text at 21 m never widens voice entry past 20 m',
    sg.sayAudible('u-lis', 99999) === false && textAt21.audible === true && voiceAt21.audible === false,
    JSON.stringify({ unrecorded: sg.sayAudible('u-lis', 99999), textAt21: textAt21.audible, voiceAt21: voiceAt21.audible }));
}

S.done();

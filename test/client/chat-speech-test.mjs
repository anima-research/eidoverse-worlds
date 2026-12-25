// test/client/chat-speech-test.mjs — chat mention parity (mention-rx.js vs mcpl/mention.ts) and TTS spokenForm/ttsChunks.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/chat-speech-test.mjs
import { mentionRx, mentionPattern } from '../../client/lib/ui/mention-rx.js';
import { mentionRegexFor } from '../../mcpl/mention.ts';
import { spokenForm, ttsChunks } from '../../client/lib/audio/tts-chunk.js';
import { speechGain, audioVolumeNotice, readChatRolesOf, stepSpeechNotice, clampMaxHearingRadius, speechConfigOf } from '../../shared/speech.js';
import { SpeechGate, PRIVACY_LOST_GRACE_MS } from '../../server/speech-gate.ts';
import { makeReplica } from '../../shared/protocol/replica.js';
import { DIALECT, VERSION } from '../../shared/protocol/fold.js';
import { suite } from '../gate/suite.ts';
import { pause } from '../gate/wait.ts';
import { withFakeClock } from '../harness/fake-clock.ts';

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
    ['R1', ['helen', 'cairn', 'cairn-bridge'], line('@cairn-bridge'), ['@cairn-bridge'], false],
    ['R2', ['helen', 'cairn-bridge', 'cairn'], line('@cairn-bridge'), ['@cairn-bridge'], false],
    ['R3', ['helen', 'cairn', 'bridge-cairn'], line('@bridge-cairn'), ['@bridge-cairn'], false],
    ['R4', ['helen', 'cairn', 'cairnbridge'], line('@cairnbridge'), ['@cairnbridge'], false],
    ['R5', ['helen', 'cairn', 'cairn2'], line('@cairn2'), ['@cairn2'], false],
    ['R6', ['helen', 'cairn', 'cairn-bridge'], '@cairn-bridge and @cairn', ['@cairn-bridge', '@cairn'], true],
    ['R7a', ['helen', 'cairn', 'cairn-bridge'], 'a word (@cairn-bridge) aside', ['@cairn-bridge'], false],
    ['R7b', ['helen', 'cairn', 'cairn-bridge'], 'that one goes to @cairn-bridge.', ['@cairn-bridge'], false],
    ['R8', ['helen', 'cairn', 'mythos'], 'cairn, @mythos: hi', ['@mythos'], false],
    ['R10', ['helen', 'cairn', 'cairn-0042'], line('@cairn-0042'), ['@cairn-0042'], false],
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
    check('R15 a system line still finds the names it says bare', same(groups('helen arrived', ['helen'], { bare: true }), [[null, 'helen']]));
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

  // PS4: honest privacy disclosure strictly when inOut === 0 (default + dynamic readChat roles + personal hedge + default-role.can)
  const quietRoom = makeBoxVol('quiet', [10, 0, 0], [4, 4, 4], { label: 'Study', inOut: 0.3, outIn: 0 });
  const nBooth = audioVolumeNotice(booth);
  const nBoothOwners = audioVolumeNotice(booth, proxCfg, null, true, readChatRolesOf({ entities: { '@world': { c: {} } } }));
  const nBoothMods = audioVolumeNotice(booth, proxCfg, null, true, readChatRolesOf({ entities: { '@world': { c: { 'role-defs': { moderator: { can: { readChat: true } } } } } } }));
  const nBoothCustom = audioVolumeNotice(booth, proxCfg, null, false, readChatRolesOf({ entities: { '@world': { c: { 'role-defs': { moderator: { can: { readChat: true } }, steward: { name: 'Steward', rank: 150, can: { readChat: true } } } } } } }));
  const nBoothDefaultCan = audioVolumeNotice(booth, proxCfg, null, true, readChatRolesOf({ entities: { '@world': { c: { 'default-role': { role: 'builder', can: { readChat: true } }, 'role-defs': { moderator: { can: { readChat: true } } } } } } }));
  const nBoothBasic = audioVolumeNotice(booth, proxCfg, null, true, readChatRolesOf({ entities: { '@world': { c: { 'role-defs': { basic: { can: { readChat: true } } } } } } }));
  const nQuiet = audioVolumeNotice(quietRoom, proxCfg);
  const nQuietLegacy = audioVolumeNotice(quietRoom, legacyCfg);
  const nWide = audioVolumeNotice(makeBoxVol('w', [0, 0, 0], [4, 4, 4], { label: 'Stage', inOut: 1, outIn: 1, radius: 100 }), proxCfg);
  const nWideEdited = audioVolumeNotice(makeBoxVol('w', [0, 0, 0], [4, 4, 4], { label: 'Stage', inOut: 1, outIn: 1, radius: 100 }), proxCfg, null, false);
  const nNarrow = audioVolumeNotice(makeBoxVol('n', [0, 0, 0], [4, 4, 4], { label: 'Nook', inOut: 1, outIn: 1, radius: 6 }), proxCfg);
  const nOneWayBooth = audioVolumeNotice(makeBoxVol('ow', [0, 0, 0], [4, 4, 4], { label: 'Glass', inOut: 0, outIn: 1 }), proxCfg);
  check('PS4 audioVolumeNotice discloses readChat holders (S5: default + live world roles + default-role.can + personal hedge), non-outBlocked booth wording, attenuated text range (PE), and reach widening/narrowing + stationary edit wording (M1)',
    typeof nBooth === 'string' && /read all chat here \(owners by default, and anyone else the owners have given it to\)/i.test(nBooth) && /and you can't hear them/.test(nBooth) && /Booth/.test(nBooth)
    && /read all chat here \(owners, and anyone else the owners have given it to\)/i.test(nBoothOwners)
    && /read all chat here \(owners, moderators, and anyone else the owners have given it to\)/i.test(nBoothMods)
    && /^Booth changed:.*read all chat here \(owners, moderators, Steward, and anyone else the owners have given it to\)/i.test(nBoothCustom)
    && /read all chat here \(owners, moderators, everyone with an account, and anyone else the owners have given it to\)/i.test(nBoothDefaultCan)
    && /read all chat here \(owners, basic members, and anyone else the owners have given it to\)/i.test(nBoothBasic)
    && typeof nOneWayBooth === 'string' && /People outside can't hear or read you here\. People allowed to read all chat here \(owners by default, and anyone else the owners have given it to\) can read it\./.test(nOneWayBooth) && !/and you can't hear them/.test(nOneWayBooth)
    && typeof nQuiet === 'string' && /Voice is quieter outside/.test(nQuiet) && /20 m/.test(nQuiet)
    && typeof nQuietLegacy === 'string' && /whole world/.test(nQuietLegacy)
    && typeof nWide === 'string' && /^Entered Stage\..*carry 100 m here/i.test(nWide)
    && typeof nWideEdited === 'string' && /^Stage changed:.*carry 100 m here/i.test(nWideEdited)
    && typeof nNarrow === 'string' && /only heard within 6 m here/i.test(nNarrow),
    JSON.stringify({ nBooth, nBoothOwners, nBoothMods, nBoothCustom, nBoothDefaultCan, nBoothBasic, nOneWayBooth, nQuiet, nQuietLegacy, nWide, nWideEdited, nNarrow }));

  // PS4c (SHOULD #4): shared stepSpeechNotice replay (used by both client/lib/net.js and mcpl/agent.ts)
  // Verifies top-level notice WITHOUT privacyLost prints the reach line and clears lastZone (never "Left Quiet.").
  const s0 = stepSpeechNotice(null, { zone: { id: 'q', label: 'Quiet', notice: 'Entered Quiet. You are only heard within 5 m here.' } }, 'w1');
  const s1 = stepSpeechNotice(s0.next, { notice: "Quiet no longer applies here — you're heard within 20 m now.", zone: { id: 'hall', label: 'Hall' } }, 'w1');
  const s2 = stepSpeechNotice(s1.next, { zone: { id: 'hall', label: 'Hall' } }, 'w1');
  const s3 = stepSpeechNotice(s0.next, { zone: null }, 'w1');
  const s4 = stepSpeechNotice(s0.next, { privacyLost: true, notice: 'This room is no longer private — people outside can hear you now.', zone: null }, 'w1');
  check('PS4c stepSpeechNotice replays top-level notice without privacyLost (no Left line, no warn toast), walk-out Left line, and privacyLost warn',
    s0.lines.length === 1 && /Entered Quiet/.test(s0.lines[0])
    && s1.lines.length === 1 && /Quiet no longer applies here/.test(s1.lines[0]) && !s1.lines.some((l) => /^Left /.test(l)) && s1.warn === null && s1.next === null
    && s2.lines.length === 0
    && s3.lines.length === 1 && s3.lines[0] === 'Left Quiet.'
    && s4.lines.length === 1 && s4.warn === s4.lines[0],
    JSON.stringify({ s0, s1, s2, s3, s4 }));

  // PS4b (PB + uncovered mutant #1): higher-priority enclosing volume CANNOT dissolve an inner inOut===0 booth,
  // and inOut===0 booths still isolate outside listeners in legacy (proximity: false) worlds.
  const wrapper = { ...makeBoxVol('wrap', [0, 0, 0], [30, 6, 30], { label: 'Booth', inOut: 1, outIn: 1 }), priority: 10 };
  const nestedVols = [booth, wrapper]; // priority ascending: wrapper wins audioVolumeAt, booth still contains speaker
  const pbOut = speechGain(proxCfg, nestedVols, [0, 0, 0], [5, 0, 0]);
  const pbIn = speechGain(proxCfg, nestedVols, [0, 0, 0], [1, 0, 0]);
  const pbNotice = audioVolumeNotice(wrapper, proxCfg, [wrapper, booth]);
  const legacyBooth = speechGain(legacyCfg, [booth], [0, 0, 0], [5, 0, 0]);
  const paSpecProx = speechGain(proxCfg, [], [0, 0, 0], [0, 0, 0], { bodilessListener: true });
  check('PS4b higher-priority enclosing volume never dissolves inner inOut===0 booth (PB); legacy world booth still blocks outside; prox spectator hears nothing (PA)',
    !pbOut.audible && pbIn.audible && typeof pbNotice === 'string' && /read all chat here \(owners by default, and anyone else the owners have given it to\)/i.test(pbNotice)
    && !legacyBooth.audible && !paSpecProx.audible,
    JSON.stringify({ pbOut, pbIn, pbNotice, legacyBooth, paSpecProx }));

  // PS5: stage widening + earmuffs narrow-only clamp (never widens past world or booth)
  const stage = makeBoxVol('stage', [50, 0, 0], [6, 4, 6], { label: 'Stage', inOut: 1, outIn: 1, near: 15, radius: 60 });
  const stFar = speechGain(proxCfg, [stage], [50, 0, 0], [95, 0, 0]);
  const stTooFar = speechGain(proxCfg, [stage], [50, 0, 0], [115, 0, 0]);
  const earNarrow = speechGain(proxCfg, [stage], [50, 0, 0], [60, 0, 0], { maxHearingRadius: 5 });
  const earCantWidenWorld = speechGain(proxCfg, [], [0, 0, 0], [25, 0, 0], { maxHearingRadius: 100 });
  const earCantWidenBooth = speechGain(proxCfg, [booth], [0, 0, 0], [3, 0, 0], { maxHearingRadius: 100 });
  check('PS5 stage widens range to 60 m; maxHearingRadius narrows without ever widening past world or booth',
    stFar.audible && !stTooFar.audible && !earNarrow.audible && !earCantWidenWorld.audible && !earCantWidenBooth.audible && clampMaxHearingRadius(0.1) === 0.5 && clampMaxHearingRadius(0) === null,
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
  const badRes = speechGain(badCfg, [], [0, 0, 0], [10, 0, 0], { maxHearingRadius: 5 });
  const zeroNear = speechGain({ proximity: true, near: 0, radius: 20 }, [], [0, 0, 0], [0, 0, 0]);
  const nanVol = makeBoxVol('nanv', [0, 0, 0], [4, 4, 4], { inOut: NaN, outIn: NaN });
  const nanVolRes = speechGain(proxCfg, [nanVol], [0, 0, 0], [5, 0, 0]);
  check('PS7 non-finite cfg/volume inputs sanitize cleanly and never bypass earmuffs',
    !badRes.audible && zeroNear.audible && zeroNear.gain === 1 && Number.isFinite(nanVolRes.gain),
    JSON.stringify({ badRes, zeroNear, nanVolRes }));

  // PS8: legacy worlds skip sayAudible (exact main parity); proximity worlds fail closed on unrecorded/evicted seqs;
  // text/voice hysteresis stay independent; real SpeechGate.canHearVoice enforces distance, booth, and earmuffs.
  const legacyWorld = { name: 'w', clients: new Set(), isAdmin: () => false, log: { seq: 0, live: { state: () => ({ entities: { '@world': { c: {} } } }) } } };
  const sgLegacy = new SpeechGate(legacyWorld);
  const cLis = { id: 'Lis', actorId: 'u-lis', spectator: false, surface: 'world', lastPose: { p: [21, 0, 0] } };
  const textAt21 = sgLegacy.evalSpeech('u-spk', 'u-spk', [0, 0, 0], cLis, 'text', true);
  const voiceAt21 = sgLegacy.evalSpeech('u-spk', 'u-spk', [0, 0, 0], cLis, 'voice', true);

  const cSpkV = { id: 'Spk', actorId: 'u-spk', spectator: false, surface: 'world', lastPose: { p: [0, 0, 0] } };
  const cLisV = { id: 'Lis', actorId: 'u-lis', spectator: false, surface: 'world', lastPose: { p: [10, 0, 0] }, maxHearingRadius: null };
  let proxSeq = 1, proxRad = 20;
  const proxWorld = {
    name: 'p', clients: new Set([cSpkV, cLisV]), isAdmin: () => false,
    log: { get seq() { return proxSeq; }, live: { state: () => ({ entities: { '@world': { c: { speech: { proximity: true, near: 3, radius: proxRad } } } } }) } },
  };
  const sgProx = new SpeechGate(proxWorld);
  const voiceIn = sgProx.canHearVoice('Lis', 'Spk');
  cLisV.unheard = new Set(['u-spk']);
  const voiceUnheard = sgProx.canHearVoice('Lis', 'Spk'), backAnyway = sgProx.canHearVoice('Spk', 'Lis');
  cLisV.unheard = new Set();
  check('PS8b the server sends a listener no voice of someone they hid or muted (a voice pipe of theirs included: it hears as its body does), and that person still hears them',
    voiceIn && !voiceUnheard && backAnyway && sgProx.canHearVoice('Lis', 'Spk'), JSON.stringify({ voiceIn, voiceUnheard, backAnyway }));
  cLisV.maxHearingRadius = 5;
  const voiceEar = sgProx.canHearVoice('Lis', 'Spk');
  cLisV.maxHearingRadius = null; cLisV.lastPose = { p: [30, 0, 0] };
  const voiceFar = sgProx.canHearVoice('Lis', 'Spk');
  // Direct SpeechGate voice prevGeos + per-client/world flood check (R6/R7):
  //   - widening 5->20 m keeps voice held at 10 m during 1 s prevGeos hold
  //   - 17 rapid cfg edits trigger worldFloodUntil so voice fails closed even at 2 m
  cLisV.lastPose = { p: [10, 0, 0] };
  proxRad = 5; proxSeq++;
  const voiceNarrow = sgProx.canHearVoice('Lis', 'Spk');
  proxRad = 20; proxSeq++;
  const voiceWidenedHeld = sgProx.canHearVoice('Lis', 'Spk');
  cLisV.lastPose = { p: [2, 0, 0] };
  for (let fi = 0; fi < 17; fi++) { proxRad = 15 + (fi % 5); proxSeq++; sgProx.canHearVoice('Lis', 'Spk'); }
  const voiceFloodClosed = sgProx.canHearVoice('Lis', 'Spk');
  sgProx.dispose(); sgLegacy.dispose();
  check('PS8 legacy world skips sayAudible (main parity), prox fails closed, text/voice hysteresis stay separate, real canHearVoice enforces range, earmuffs, prevGeos, and floodUntil',
    sgLegacy.sayAudible(null, 99999) === true && sgProx.sayAudible('u-lis', 99999) === false
    && textAt21.audible === true && voiceAt21.audible === false
    && voiceIn === true && voiceEar === false && voiceFar === false
    && voiceNarrow === false && voiceWidenedHeld === false && voiceFloodClosed === false,
    JSON.stringify({ leg: sgLegacy.sayAudible(null, 99999), prox: sgProx.sayAudible('u-lis', 99999), textAt21: textAt21.audible, voiceAt21: voiceAt21.audible, voiceIn, voiceEar, voiceFar, voiceNarrow, voiceWidenedHeld, voiceFloodClosed }));

  // PS9 (R7 MUST #1, MUST #2, per-client flood, walking speaker, script speaker, HC1 listener-side, HC2 speaker-side, caption/typing hold):
  const mkCli = (id, actorId, p) => {
    const sent = [];
    return { id, actorId, spectator: false, surface: 'world', lastPose: { p }, maxHearingRadius: null, ws: { send: (s) => sent.push(JSON.parse(s)) }, sent };
  };
  const tf = (p) => ({ pos: p, q: [0, 0, 0, 1], scale: [1, 1, 1] });
  const volEnt = (p, size, av, pri = 0) => ({ c: { transform: tf(p), zone: { shape: 'box', size, priority: pri }, 'audio-volume': av } });

  // PS9a (MUST #1): deleting an enclosing wrapper while occupant is mid-flicker outside unchanged booth MUST keep 250 ms debounce (no false privacyLost)
  {
    const inA = mkCli('InA', 'u-ina', [60, 0, 0]), outA = mkCli('OutA', 'u-outa', [63, 0, 0]);
    let seq = 1;
    let ents = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 20 } } },
      booth: volEnt([60, 0, 0], [4, 4, 4], { label: 'Booth', inOut: 0, outIn: 0 }, 0),
      wrap: volEnt([60, 0, 0], [20, 4, 20], { label: 'Wrap', inOut: 1, outIn: 1 }, 10),
    };
    const w = { name: 'r7a', clients: new Set([inA, outA]), isAdmin: () => false, broadcast: () => {}, log: { get seq() { return seq; }, live: { state: () => ({ entities: ents }) } } };
    const sg = new SpeechGate(w);
    sg.syncStates(Date.now());
    inA.lastPose = { p: [63, 0, 0] }; // 1-frame flicker outside booth
    sg.onPoseMoved(inA);
    const kBefore = inA.sent.length;
    delete ents.wrap; seq++;
    sg.syncStates(Date.now(), true); // geoChanged=true flush while mid-flicker!
    const falseLost = inA.sent.slice(kBefore).some((m) => m.privacyLost === true);
    sg.dispose();
    check('PS9a MUST #1 deleting wrapper mid-flicker keeps 250 ms anti-flicker debounce on unchanged booth (no false privacyLost)', !falseLost, JSON.stringify({ falseLost, msgs: inA.sent.slice(kBefore) }));
  }

  // PS9b (MUST #2): setting proximity:false with 0 volumes keeps isActive() true during 1 s prevGeos hold across say, caption, and typing
  {
    const spk = mkCli('Spk', 'u-spk', [0, 0, 0]), far = mkCli('Far', 'u-far', [60, 0, 0]);
    let seq = 1, prox = true;
    const w = { name: 'r7b', clients: new Set([spk, far]), isAdmin: () => false, broadcast: (m, _from, { to = () => true } = {}) => { if (to(far)) far.sent.push(m); },
      log: { get seq() { return seq; }, live: { state: () => ({ entities: { '@world': { c: { speech: { proximity: prox, near: 3, radius: 20 } } } } }) } } };
    const sg = new SpeechGate(w);
    sg.isActive(); // seed seq=1
    prox = false; seq++;
    const activeDuringHold = sg.isActive();
    const kf0 = far.sent.length;
    sg.broadcastEntries(seq, [{ kind: 'say', actor: 'u-spk', body: { text: 'held-after-off' } }], null);
    sg.broadcastSpeech(spk, { type: 'caption', text: 'cap-held' });
    sg.broadcastSpeech(spk, { type: 'typing', who: 'Spk' });
    const farHeardAny = far.sent.slice(kf0).length > 0;
    sg.dispose();
    check('PS9b MUST #2 flipping proximity:false with 0 volumes keeps isActive() true during grace across say, caption, and typing',
      activeDuringHold && !farHeardAny, JSON.stringify({ activeDuringHold, farMsgs: far.sent.slice(kf0) }));
  }

  // PS9c (Per-client flood isolation + flood notice + inRange=[] + walking speaker inside 16 ms + HC1 listener-side + HC2 speaker-side + script speaker):
  {
    const a = mkCli('A', 'u-a', [0, 0, 0]), aNear = mkCli('ANear', 'u-anear', [2, 0, 0]);
    const b = mkCli('B', 'u-b', [500, 0, 0]), c = mkCli('C', 'u-c', [502, 0, 0]);
    const wLis = mkCli('WLis', 'u-wlis', [100, 0, 0]), wSpk = mkCli('WSpk', 'u-wspk', [105.25, 0, 0]);
    let seq = 1;
    let ents = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 20 } } },
      farV: volEnt([900, 0, 0], [2, 2, 2], { label: 'Far', inOut: 1, outIn: 1, radius: 10 }),
      roomA: volEnt([0, 0, 0], [6, 4, 6], { label: 'RoomA', inOut: 1, outIn: 1, radius: 10 }),
      walkRm: volEnt([100, 0, 0], [16, 4, 16], { label: 'WalkRm', inOut: 1, outIn: 1, radius: 20 }),
      scrEnt: { c: { transform: tf([200, 0, 0]), 'script:s': { src: 'sha256:0' } } },
      scrRm: volEnt([200, 0, 0], [4, 4, 4], { label: 'ScrRm', inOut: 1, outIn: 1, radius: 20 }),
    };
    const scrLis = mkCli('ScrLis', 'u-scrlis', [205.25, 0, 0]);
    const w = { name: 'r7c', clients: new Set([a, aNear, b, c, wLis, wSpk, scrLis]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq; }, live: { state: () => ({ entities: ents }) } } };
    const sg = new SpeechGate(w);
    sg.syncStates(Date.now());
    // HC1 listener-side + script-speaker hysteresis warm at 5.25 m (1.05x of 5 m)
    const hc1Warm = sg.evalSpeech('u-wspk', 'u-wspk', [105.25, 0, 0], wLis, 'text', true).audible;
    const scrWarm = sg.evalSpeech('script:scrEnt', 'script:scrEnt', [200, 0, 0], scrLis, 'text', true).audible;
    ents.walkRm = volEnt([100, 0, 0], [16, 4, 16], { label: 'WalkRm', inOut: 1, outIn: 1, radius: 5 });
    ents.scrRm = volEnt([200, 0, 0], [4, 4, 4], { label: 'ScrRm', inOut: 1, outIn: 1, radius: 5 });
    seq++;
    const hc1Cleared = !sg.evalSpeech('u-wspk', 'u-wspk', [105.25, 0, 0], wLis, 'text', false).audible;
    const scrCleared = !sg.evalSpeech('script:scrEnt', 'script:scrEnt', [200, 0, 0], scrLis, 'text', false).audible;
    sg.syncStates(Date.now(), true); // wSpk is now told about 5 m WalkRm before it is deleted

    // Walking speaker inside 16 ms coalescing window: delete walkRm, then wSpk takes a pose step BEFORE flush
    const kw0 = wSpk.sent.length;
    delete ents.walkRm; seq++;
    sg.onWorldSpeechChanged(); // schedules 16 ms timer
    wSpk.lastPose = { p: [105.5, 0, 0] };
    sg.onPoseMoved(wSpk); // pose arrives BEFORE 16 ms flush!
    const walkSpkTold = wSpk.sent.slice(kw0).some((m) => /WalkRm no longer applies here/.test(m.notice ?? ''));

    // Per-client flood isolation: fill 16 prevGeos with far edits, then edit roomA (17th) -> A floods with notice & inRange:[],
    // while innocent pair B <-> C at 500 m keeps talking freely!
    for (let i = 0; i < 16; i++) {
      ents.farV = volEnt([900, 0, 0], [2, 2, 2], { label: `F${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seq++; sg.isActive();
    }
    const ka0 = a.sent.length;
    ents.roomA = volEnt([0, 0, 0], [6, 4, 6], { label: 'RoomA', inOut: 1, outIn: 1, radius: 50 });
    seq++; sg.isActive();
    const aFloodBlocked = !sg.evalSpeech('u-a', 'u-a', [0, 0, 0], aNear, 'text', false).audible;
    const bcStillFree = sg.evalSpeech('u-b', 'u-b', [500, 0, 0], c, 'text', false).audible;
    sg.syncStates(Date.now());
    const aFloodMsg = a.sent.slice(ka0).find((m) => /too fast/i.test(m.notice ?? ''));
    const aFloodInRangeEmpty = Array.isArray(aFloodMsg?.inRange) && aFloodMsg.inRange.length === 0;
    // Wait 150 ms: flood still active (kills 1000->100 ms duration mutant)
    await pause('confirm per-client flood lasts past 150 ms', 150);
    const aStillBlockedAt150 = !sg.evalSpeech('u-a', 'u-a', [0, 0, 0], aNear, 'text', false).audible;
    sg.dispose();
    check('PS9c per-client flood isolates A (with notice, inRange=[], >150 ms) while B<->C stays free; walking speaker told inside 16 ms; HC1 listener & script-speaker hysteresis cleared',
      hc1Warm && hc1Cleared && scrWarm && scrCleared && walkSpkTold && aFloodBlocked && bcStillFree && !!aFloodMsg && aFloodInRangeEmpty && aStillBlockedAt150,
      JSON.stringify({ hc1Warm, hc1Cleared, scrWarm, scrCleared, walkSpkTold, aFloodBlocked, bcStillFree, aFloodMsg: aFloodMsg?.notice, aFloodInRangeEmpty, aStillBlockedAt150 }));
  }

  // PS10a (R8 MUST #1): ONE full resolved volume signature catches resize, sphere radius, entity scale, parent scale, origin rotation, and box->sphere
  {
    const spk = mkCli('Spk', 'u-spk', [4, 0, 0]), out12 = mkCli('Out12', 'u-out12', [12, 0, 0]);
    const tfRot = (p, q = [0, 0, 0, 1], scale = [1, 1, 1]) => ({ pos: p, q, scale });
    let seq = 1;
    let ents = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 20 } } },
      par: { c: { transform: tfRot([0, 0, 0], [0, 0, 0, 1], [1, 1, 1]) } },
      room: { c: { transform: tfRot([0, 0, 0]), parent: { to: 'par' }, zone: { shape: 'box', size: [10, 4, 4] }, 'audio-volume': { label: 'Quiet', inOut: 1, outIn: 1, radius: 5 } } },
    };
    const w = { name: 'r8a', clients: new Set([spk, out12]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq; }, live: { state: () => ({ entities: ents }) } } };
    const sg = new SpeechGate(w);
    sg.syncStates(Date.now());
    const k0 = spk.sent.length;
    ents.room = { c: { transform: tfRot([0, 0, 0]), parent: { to: 'par' }, zone: { shape: 'box', size: [4, 4, 4] }, 'audio-volume': { label: 'Quiet', inOut: 1, outIn: 1, radius: 5 } } };
    seq++;
    const heldAfterSizeShrink = !sg.evalSpeech('u-spk', 'u-spk', [4, 0, 0], out12, 'text', false).audible;
    sg.syncStates(Date.now(), true);
    const toldAfterSizeShrink = spk.sent.slice(k0).some((m) => /Quiet no longer applies here/.test(m.notice ?? ''));
    // 2) Origin-centred 90 deg Y rotation changes box [10,4,2] (x in [-5,5], z in [-1,1]) -> [2,4,10], removing speaker at [4,0,0]!
    ents.room = { c: { transform: tfRot([0, 0, 0]), parent: { to: 'par' }, zone: { shape: 'box', size: [10, 4, 2] }, 'audio-volume': { label: 'Quiet', inOut: 1, outIn: 1, radius: 5 } } };
    seq++; sg.syncStates(Date.now(), true);
    const q90 = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    ents.room = { c: { transform: tfRot([0, 0, 0], q90), parent: { to: 'par' }, zone: { shape: 'box', size: [10, 4, 2] }, 'audio-volume': { label: 'Quiet', inOut: 1, outIn: 1, radius: 5 } } };
    seq++;
    const heldAfterOriginRot = !sg.evalSpeech('u-spk', 'u-spk', [4, 0, 0], out12, 'text', false).audible;
    // 3) Parent scale shrink [1,1,1] -> [0.5,1,1], entity scale shrink, sphere radius shrink, box->sphere all flip geoKey!
    const prevKey = (sg).geoKey;
    ents.par = { c: { transform: tfRot([0, 0, 0], [0, 0, 0, 1], [0.5, 1, 1]) } }; seq++; sg.isActive();
    const parScaleChanged = (sg).geoKey !== prevKey;
    const k1 = (sg).geoKey;
    ents.room = { c: { transform: tfRot([0, 0, 0], [0, 0, 0, 1], [0.5, 1, 1]), parent: { to: 'par' }, zone: { shape: 'box', size: [10, 4, 2] }, 'audio-volume': { label: 'Quiet', inOut: 1, outIn: 1, radius: 5 } } };
    seq++; sg.isActive();
    const entScaleChanged = (sg).geoKey !== k1;
    const k2 = (sg).geoKey;
    ents.room = { c: { transform: tfRot([0, 0, 0]), zone: { shape: 'sphere', radius: 6 }, 'audio-volume': { label: 'Quiet', inOut: 1, outIn: 1, radius: 5 } } };
    seq++; sg.isActive();
    const boxToSphereChanged = (sg).geoKey !== k2;
    const k3 = (sg).geoKey;
    ents.room = { c: { transform: tfRot([0, 0, 0]), zone: { shape: 'sphere', radius: 2 }, 'audio-volume': { label: 'Quiet', inOut: 1, outIn: 1, radius: 5 } } };
    seq++; sg.isActive();
    const sphereRadChanged = (sg).geoKey !== k3;
    sg.dispose();
    check('PS10a MUST #1 unified volSigOne catches box resize, origin rotation, parent scale, entity scale, box->sphere, and sphere radius',
      heldAfterSizeShrink && toldAfterSizeShrink && heldAfterOriginRot && parScaleChanged && entScaleChanged && boxToSphereChanged && sphereRadChanged,
      JSON.stringify({ heldAfterSizeShrink, toldAfterSizeShrink, heldAfterOriginRot, parScaleChanged, entScaleChanged, boxToSphereChanged, sphereRadChanged }));
  }

  // PS10b (R8 MUST #2 + NIT #2 + NIT #3): flood never hides geometry reach notice, floodTimer auto-resyncs inRange on lapse,
  // second flood after lapse still notifies, and flood notice inside unchanged room does not re-print "Entered X."
  {
    const spk = mkCli('Spk', 'u-spk', [0, 0, 0]), lis12 = mkCli('Lis12', 'u-lis12', [12, 0, 0]);
    let seq = 1;
    let ents = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 20 } } },
      farV: volEnt([900, 0, 0], [2, 2, 2], { label: 'Far', inOut: 1, outIn: 1, radius: 10 }),
      quiet: volEnt([0, 0, 0], [6, 4, 6], { label: 'Quiet', inOut: 1, outIn: 1, radius: 5 }),
    };
    const w = { name: 'r8b', clients: new Set([spk, lis12]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq; }, live: { state: () => ({ entities: ents }) } } };
    const sg = new SpeechGate(w);
    sg.syncStates(Date.now());
    // NIT #3 check: stepSpeechNotice with top-level flood notice while still inside Quiet MUST NOT re-emit Quiet's zone notice!
    const entered = stepSpeechNotice(null, spk.sent[spk.sent.length - 1], 'r8b');
    const floodedSame = stepSpeechNotice(entered.next, { ...spk.sent[spk.sent.length - 1], notice: 'Room edits are happening too fast — your speech is paused for a moment until they settle.' }, 'r8b');
    const noDuplicateEnter = floodedSame.lines.length === 1 && /too fast/i.test(floodedSame.lines[0]);

    // Fill 16 far snapshots, then 17th edit deletes Quiet -> speaker gets BOTH flood notice AND "Quiet no longer applies here"
    for (let i = 0; i < 16; i++) {
      ents.farV = volEnt([900, 0, 0], [2, 2, 2], { label: `F${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seq++; sg.isActive();
    }
    const ks0 = spk.sent.length;
    delete ents.quiet; seq++;
    sg.syncStates(Date.now(), true);
    const floodAndReach = spk.sent.slice(ks0).find((m) => /too fast/i.test(m.notice ?? '') && /Quiet no longer applies here/.test(m.notice ?? ''));
    const emptyDuringFlood = Array.isArray(floodAndReach?.inRange) && floodAndReach.inRange.length === 0;
    // Wait for floodTimer (~1015 ms): MUST auto-resync without any client pose/sync call and restore Lis12 in inRange!
    await pause('wait for floodTimer auto-resync after 1 s flood lapse', 1100);
    const latestAfterLapse = spk.sent[spk.sent.length - 1];
    const autoRestoredInRange = Array.isArray(latestAfterLapse?.inRange) && latestAfterLapse.inRange.includes('Lis12') && !latestAfterLapse.notice;
    // Second flood after lapse still emits flood notice (NIT #2)
    ents.quiet = volEnt([0, 0, 0], [6, 4, 6], { label: 'Quiet', inOut: 1, outIn: 1, radius: 5 }); seq++; sg.syncStates(Date.now(), true);
    for (let i = 0; i < 16; i++) {
      ents.farV = volEnt([900, 0, 0], [2, 2, 2], { label: `G${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seq++; sg.isActive();
    }
    const ks2 = spk.sent.length;
    delete ents.quiet; seq++; sg.syncStates(Date.now(), true);
    const secondFloodNoticed = spk.sent.slice(ks2).some((m) => /too fast/i.test(m.notice ?? ''));
    sg.dispose();
    check('PS10b MUST #2 flood preserves geometry reach notice, floodTimer auto-resyncs inRange on lapse, 2nd flood re-notifies, no duplicate Entered X',
      noDuplicateEnter && !!floodAndReach && emptyDuringFlood && autoRestoredInRange && secondFloodNoticed,
      JSON.stringify({ noDuplicateEnter, floodAndReach: floodAndReach?.notice, emptyDuringFlood, autoRestoredInRange, latestAfterLapse, secondFloodNoticed }));
  }

  // PS10c (R9 isolated guards — ONLY the guard under test can close each pair; zero overlapping prevGeos/lastSentPrivate):
  //   1) speaker-only flood, listener-only flood, aux-as-primary flood (clean SpeechGate: all 16 prevGeos are far-away decoys!)
  //   2) aux-leg listener hysteresis clear & appeared-over-open snap
  {
    const inA = mkCli('InA', 'u-ina', [0, 0, 0]);
    const auxA = { id: 'InA', actorId: 'u-ina', spectator: false, surface: 'chat', lastPose: null, maxHearingRadius: null, ws: { send: () => {} } };
    const out5 = mkCli('Out5', 'u-out5', [5, 0, 0]);
    const openSpk = mkCli('OpenSpk', 'u-open', [40, 0, 0]);
    let seq = 1;
    let ents = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 20 } } },
      farV: volEnt([900, 0, 0], [2, 2, 2], { label: 'Far', inOut: 1, outIn: 1, radius: 10 }),
      roomA: volEnt([0, 0, 0], [4, 4, 4], { label: 'RoomA', inOut: 1, outIn: 1, radius: 20 }),
    };
    const w = { name: 'r9c', clients: new Set([inA, auxA, out5, openSpk]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq; }, live: { state: () => ({ entities: ents }) } } };
    const sg = new SpeechGate(w);
    sg.syncStates(Date.now());
    // Fill 16 far snapshots ONLY (every prevGeo keeps A <-> Out5 audible at 5 m!)
    for (let i = 0; i < 16; i++) {
      ents.farV = volEnt([900, 0, 0], [2, 2, 2], { label: `H${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seq++; sg.isActive();
    }
    // 17th edit widens roomA (20 -> 30 m): ONLY InA is flooded; Out5 is NOT flooded; all 16 prevGeos say audible=true at 5 m!
    ents.roomA = volEnt([0, 0, 0], [4, 4, 4], { label: 'RoomA', inOut: 1, outIn: 1, radius: 30 });
    seq++; sg.isActive();
    const spkOnlyFlooded = !sg.evalSpeech('u-ina', 'u-ina', [0, 0, 0], out5, 'text', false).audible;
    const lisOnlyFlooded = !sg.evalSpeech('u-out5', 'u-out5', [5, 0, 0], inA, 'text', false).audible;
    const auxPrimaryFlooded = !sg.evalSpeech('u-out5', 'u-out5', [5, 0, 0], auxA, 'text', false).audible;
    // Appeared-over-open snap: create 5 m room over stationary openSpk -> snaps zoneHold immediately without 250 ms debounce
    const ko0 = openSpk.sent.length;
    ents.overOpen = volEnt([40, 0, 0], [4, 4, 4], { label: 'OverOpen', inOut: 1, outIn: 1, radius: 5 });
    seq++; sg.syncStates(Date.now(), true);
    const appearedSnap = openSpk.sent.slice(ko0).some((m) => m.zone?.id === 'overOpen');
    sg.dispose();

    // Separate clean SpeechGate for aux-leg hysteresis clear (out5 in unchanged 5 m room, roomA around inA edits outIn 1->0.5)
    let seq2 = 1;
    let ents2 = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 20 } } },
      roomA: volEnt([0, 0, 0], [4, 4, 4], { label: 'RoomA', inOut: 1, outIn: 1, radius: 20 }),
      outRm: volEnt([5.25, 0, 0], [3, 4, 3], { label: 'OutRm', inOut: 1, outIn: 1, radius: 5 }),
    };
    inA.lastPose = { p: [1, 0, 0] };
    const w2 = { name: 'r9c2', clients: new Set([inA, auxA, out5]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq2; }, live: { state: () => ({ entities: ents2 }) } } };
    const sg2 = new SpeechGate(w2);
    sg2.evalSpeech('u-out5', 'u-out5', [5.25, 0, 0], auxA, 'text', true); // warm at 4.25 m
    inA.lastPose = { p: [0, 0, 0] }; // 5.25 m -> audible ONLY via warm auxA hysteresis
    const auxWarm = sg2.evalSpeech('u-out5', 'u-out5', [5.25, 0, 0], auxA, 'text', false).audible;
    ents2.roomA = volEnt([0, 0, 0], [4, 4, 4], { label: 'RoomA', inOut: 1, outIn: 0.5, radius: 20 }); seq2++;
    const auxCleared = !sg2.evalSpeech('u-out5', 'u-out5', [5.25, 0, 0], auxA, 'text', false).audible;
    sg2.dispose();

    check('PS10c isolated speaker-only, listener-only, and aux-primary flood (only guard under test closes pair); aux hysteresis clear; appeared-over-open snap',
      spkOnlyFlooded && lisOnlyFlooded && auxPrimaryFlooded && appearedSnap && auxWarm && auxCleared,
      JSON.stringify({ spkOnlyFlooded, lisOnlyFlooded, auxPrimaryFlooded, appearedSnap, auxWarm, auxCleared }));
  }

  // PS10d (R9 isolated guards):
  //   1) narrowed unsettled-hold flood ALONE (non-private room so no lastSentPrivate, far decoys so prevGeos open!) + unrelated unsettled walker 500 m away NOT flooded
  //   2) parented script worldPose + scriptFloodUntil ALONE (listener outside scrRm, far decoys so prevGeos open!)
  //   3) isActive() clientFloodUntil term ALONE & worldFloodUntil term ALONE (cacheSeq already synced, prevGeos=[], proximity=false, volumes=[])
  {
    // (1) Narrowed unsettled-hold flood vs innocent walker 500 m away
    const flk = mkCli('Flk', 'u-flk', [80, 0, 0]), flkNear = mkCli('FlkNear', 'u-flknear', [83, 0, 0]);
    const walk = mkCli('Walk', 'u-walk', [500, 0, 0]), walkNear = mkCli('WalkNear', 'u-walknear', [503, 0, 0]);
    let seq = 1;
    let ents = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 20 } } },
      farV: volEnt([900, 0, 0], [2, 2, 2], { label: 'Far', inOut: 1, outIn: 1, radius: 10 }),
      flkRm: volEnt([80, 0, 0], [4, 4, 4], { label: 'FlkRm', inOut: 1, outIn: 1, radius: 20 }), // non-private: no lastSentPrivate!
      walkRm: volEnt([500, 0, 0], [4, 4, 4], { label: 'WalkRm', inOut: 1, outIn: 1, radius: 20 }),
    };
    const w = { name: 'r9d1', clients: new Set([flk, flkNear, walk, walkNear]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq; }, live: { state: () => ({ entities: ents }) } } };
    const sg = new SpeechGate(w);
    sg.syncStates(Date.now()); // both settled inside their respective rooms
    flk.lastPose = { p: [83, 0, 0] }; sg.onPoseMoved(flk); // unsettled outside flkRm (mid-250ms debounce)
    walk.lastPose = { p: [503, 0, 0] }; sg.onPoseMoved(walk); // unsettled outside walkRm 500 m away
    for (let i = 0; i < 16; i++) {
      ents.farV = volEnt([900, 0, 0], [2, 2, 2], { label: `U${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seq++; sg.isActive();
    }
    // 17th edit changes ONLY flkRm (not walkRm): flk is outside flkRm under both old & new -> ONLY unsettled-hold rule floods flk!
    ents.flkRm = volEnt([80, 0, 0], [4, 4, 4], { label: 'FlkRm', inOut: 1, outIn: 1, radius: 30 });
    seq++; sg.isActive();
    const unsettledAffectedFlooded = !sg.evalSpeech('u-flk', 'u-flk', [83, 0, 0], flkNear, 'text', false).audible;
    const unsettledUnrelatedFree = sg.evalSpeech('u-walk', 'u-walk', [503, 0, 0], walkNear, 'text', false).audible;
    sg.dispose();

    // (2) Parented script worldPose hysteresis clear + isolated scriptFloodUntil (listener outside scrRm, far decoys only)
    const scrLis = mkCli('ScrLis', 'u-scrlis', [125, 0, 0]);
    let seqS = 1;
    let entsS = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 20 } } },
      farV: volEnt([900, 0, 0], [2, 2, 2], { label: 'Far', inOut: 1, outIn: 1, radius: 10 }),
      scrPar: { c: { transform: tf([120, 0, 0]) } },
      scrChild: { c: { transform: tf([0, 0, 0]), parent: { to: 'scrPar' }, 'script:s': { src: 'sha256:0' } } },
      scrRm: volEnt([120, 0, 0], [4, 4, 4], { label: 'ScrRm', inOut: 1, outIn: 1, radius: 20 }),
    };
    const wS = { name: 'r9d2', clients: new Set([scrLis]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seqS; }, live: { state: () => ({ entities: entsS }) } } };
    const sgS = new SpeechGate(wS);
    sgS.syncStates(Date.now());
    for (let i = 0; i < 16; i++) {
      entsS.farV = volEnt([900, 0, 0], [2, 2, 2], { label: `S${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seqS++; sgS.isActive();
    }
    // 17th edit widens scrRm (20 -> 30 m): scrLis is OUTSIDE scrRm, all 16 prevGeos say audible=true at 5 m,
    // and scrChild local pos [0,0,0] is outside scrRm -> ONLY worldPose + scriptFloodUntil closes this pair!
    entsS.scrRm = volEnt([120, 0, 0], [4, 4, 4], { label: 'ScrRm', inOut: 1, outIn: 1, radius: 30 });
    seqS++; sgS.isActive();
    const scriptFloodAlone = !sgS.evalSpeech('script:scrChild', 'script:scrChild', [120, 0, 0], scrLis, 'text', false).audible;
    sgS.dispose();

    // (3a) isActive() clientFloodUntil term ALONE (no seq bump, prevGeos=[], worldFloodUntil=0, proximity=false, volumes=[])
    const ca = mkCli('CA', 'u-ca', [0, 0, 0]);
    let seqA = 1, entsA = { '@world': { c: { speech: { proximity: false } } }, farV: volEnt([900, 0, 0], [2, 2, 2], { label: 'F', inOut: 1, outIn: 1, radius: 10 }), rm: volEnt([0, 0, 0], [4, 4, 4], { label: 'R', inOut: 1, outIn: 1, radius: 20 }) };
    const wA = { name: 'r9d3a', clients: new Set([ca]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seqA; }, live: { state: () => ({ entities: entsA }) } } };
    const sgA = new SpeechGate(wA);
    sgA.isActive();
    for (let i = 0; i < 16; i++) { entsA.farV = volEnt([900, 0, 0], [2, 2, 2], { label: `A${i}`, inOut: 1, outIn: 1, radius: 10 + i }); seqA++; sgA.isActive(); }
    entsA.rm = volEnt([0, 0, 0], [4, 4, 4], { label: 'R', inOut: 1, outIn: 1, radius: 30 }); seqA++; sgA.isActive(); // sets clientFloodUntil(ca)
    entsA = { '@world': { c: { speech: { proximity: false } } } }; seqA++; sgA.isActive(); // syncs cacheSeq to empty inactive world
    (sgA).prevGeos.length = 0; // now seqA is UNCHANGED (refresh is a no-op), proximity=false, volumes=[], prevGeos=[], worldFloodUntil=0!
    const activeByClientFloodAlone = sgA.isActive();
    sgA.dispose();

    // (3b) isActive() worldFloodUntil term ALONE (no seq bump, prevGeos=[], clientFloodUntil empty, proximity=false, volumes=[])
    let seqB = 1, proxB = true, farB = volEnt([900, 0, 0], [2, 2, 2], { label: 'F', inOut: 1, outIn: 1, radius: 10 });
    let hasFarB = true;
    const wB = { name: 'r9d3b', clients: new Set(), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seqB; }, live: { state: () => ({ entities: { '@world': { c: { speech: { proximity: proxB, near: 3, radius: 20 } } }, ...(hasFarB ? { farV: farB } : {}) } }) } } };
    const sgB = new SpeechGate(wB);
    sgB.isActive();
    for (let i = 0; i < 16; i++) { farB = volEnt([900, 0, 0], [2, 2, 2], { label: `B${i}`, inOut: 1, outIn: 1, radius: 10 + i }); seqB++; sgB.isActive(); }
    proxB = false; hasFarB = false; seqB++; sgB.isActive(); // 17th edit with cfgChanged=true sets worldFloodUntil, volumes=[]
    (sgB).prevGeos.length = 0; // seqB UNCHANGED (refresh is a no-op), proximity=false, volumes=[], prevGeos=[], clientFloodUntil empty!
    const activeByWorldFloodAlone = sgB.isActive();
    sgB.dispose();

    check('PS10d isolated narrowed unsettled-hold flood (unrelated walker free), parented-script worldPose+scriptFloodUntil, and standalone isActive clientFlood/worldFlood terms',
      unsettledAffectedFlooded && unsettledUnrelatedFree && scriptFloodAlone && activeByClientFloodAlone && activeByWorldFloodAlone,
      JSON.stringify({ unsettledAffectedFlooded, unsettledUnrelatedFree, scriptFloodAlone, activeByClientFloodAlone, activeByWorldFloodAlone }));
  }

  // PS10e (CAP3 on fake-clock SpeechGate — deterministic replacement for the 75-fsync live CAP3 decoy loops):
  //   1) Room delete + 14 decoys (control) + 3 overflow decoys (non-eviction of prevGeos[0]) + exact PRIVACY_LOST_GRACE_MS lapse
  //   2) Full-prevGeos 17th room edit -> clientFloodUntil holds until exact PRIVACY_LOST_GRACE_MS lapse
  //   3) World-radius narrow -> widen + 16 overflow decoys (non-eviction) + full-prevGeos 17th world edit -> worldFloodUntil + exact lapse
  withFakeClock({ date: 1_700_000_000_000 }, (clock) => {
    const inQ = mkCli('InQ', 'u-inq', [160, 0, 0]);
    const outQ = mkCli('OutQ', 'u-outq', [175, 0, 0]); // 15 m away: blocked at radius 5, audible at radius 20

    // (1) Room delete -> 14 decoys (control) -> 17 decoys (prevGeos[0] NOT evicted!) -> exact grace lapse
    let seq1 = 1;
    let ents1 = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 20 } } },
      farV: volEnt([900, 0, 0], [2, 2, 2], { label: 'Far', inOut: 1, outIn: 1, radius: 10 }),
      capRoom: volEnt([160, 0, 0], [6, 4, 6], { label: 'CapRoom', inOut: 1, outIn: 1, radius: 5 }),
    };
    const sg1 = new SpeechGate({
      name: 'cap3r1', clients: new Set([inQ, outQ]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq1; }, live: { state: () => ({ entities: ents1 }) } },
    });
    sg1.syncStates(clock.date());
    delete ents1.capRoom; seq1++; sg1.isActive(); // prevGeos[0] = CapRoom (radius 5)
    for (let i = 1; i <= 14; i++) {
      ents1.farV = volEnt([900, 0, 0], [2, 2, 2], { label: `C${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seq1++; sg1.isActive();
    }
    clock.advance(500);
    const room14Held = !sg1.evalSpeech('u-inq', 'u-inq', [160, 0, 0], outQ, 'text', false).audible;
    for (let i = 15; i <= 17; i++) {
      ents1.farV = volEnt([900, 0, 0], [2, 2, 2], { label: `C${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seq1++; sg1.isActive();
    }
    clock.advance(PRIVACY_LOST_GRACE_MS - 501); // t = 999 ms
    const room17NonEvicted = !sg1.evalSpeech('u-inq', 'u-inq', [160, 0, 0], outQ, 'text', false).audible;
    clock.advance(1); // t = 1000 ms (exact expiry)
    const roomAfterGrace = sg1.evalSpeech('u-inq', 'u-inq', [160, 0, 0], outQ, 'text', false).audible;
    sg1.dispose();

    // (2) Full prevGeos (16 far decoys, all audible at 15 m) + 17th room edit over InQ -> clientFloodUntil holds until exact lapse
    let seq2 = 1;
    let ents2 = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 20 } } },
      farV: volEnt([900, 0, 0], [2, 2, 2], { label: 'Far', inOut: 1, outIn: 1, radius: 10 }),
      capRoom2: volEnt([160, 0, 0], [6, 4, 6], { label: 'CapRoom2', inOut: 1, outIn: 1, radius: 20 }),
    };
    const sg2 = new SpeechGate({
      name: 'cap3r2', clients: new Set([inQ, outQ]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq2; }, live: { state: () => ({ entities: ents2 }) } },
    });
    sg2.syncStates(clock.date());
    for (let i = 1; i <= 16; i++) {
      ents2.farV = volEnt([900, 0, 0], [2, 2, 2], { label: `F${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seq2++; sg2.isActive();
    }
    ents2.capRoom2 = volEnt([160, 0, 0], [6, 4, 6], { label: 'CapRoom2', inOut: 1, outIn: 1, radius: 30 });
    seq2++; sg2.isActive();
    clock.advance(PRIVACY_LOST_GRACE_MS - 1);
    const roomFloodHeld = !sg2.evalSpeech('u-inq', 'u-inq', [160, 0, 0], outQ, 'text', false).audible;
    clock.advance(1);
    const roomFloodLapsed = sg2.evalSpeech('u-inq', 'u-inq', [160, 0, 0], outQ, 'text', false).audible;
    sg2.dispose();

    // (3a) World-radius narrow 20 -> 5 -> 20 + 16 far decoys -> prevGeos[1] (radius 5) NOT evicted -> exact lapse
    let seq3 = 1, rad3 = 20;
    let far3 = volEnt([900, 0, 0], [2, 2, 2], { label: 'Far', inOut: 1, outIn: 1, radius: 10 });
    const sg3 = new SpeechGate({
      name: 'cap3w1', clients: new Set([inQ, outQ]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq3; }, live: { state: () => ({ entities: { '@world': { c: { speech: { proximity: true, near: 2, radius: rad3 } } }, farV: far3 } }) } },
    });
    sg3.syncStates(clock.date());
    rad3 = 5; seq3++; sg3.isActive();
    rad3 = 20; seq3++; sg3.isActive();
    for (let i = 1; i <= 16; i++) {
      far3 = volEnt([900, 0, 0], [2, 2, 2], { label: `W${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seq3++; sg3.isActive();
    }
    clock.advance(PRIVACY_LOST_GRACE_MS - 1);
    const worldNonEvicted = !sg3.evalSpeech('u-inq', 'u-inq', [160, 0, 0], outQ, 'text', false).audible;
    clock.advance(1);
    const worldAfterGrace = sg3.evalSpeech('u-inq', 'u-inq', [160, 0, 0], outQ, 'text', false).audible;
    sg3.dispose();

    // (3b) Full prevGeos (16 far decoys, all radius 20) + 17th @world.speech edit -> worldFloodUntil holds until exact lapse
    let seq4 = 1, rad4 = 20;
    let far4 = volEnt([900, 0, 0], [2, 2, 2], { label: 'Far', inOut: 1, outIn: 1, radius: 10 });
    const sg4 = new SpeechGate({
      name: 'cap3w2', clients: new Set([inQ, outQ]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq4; }, live: { state: () => ({ entities: { '@world': { c: { speech: { proximity: true, near: 2, radius: rad4 } } }, farV: far4 } }) } },
    });
    sg4.syncStates(clock.date());
    for (let i = 1; i <= 16; i++) {
      far4 = volEnt([900, 0, 0], [2, 2, 2], { label: `WF${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seq4++; sg4.isActive();
    }
    rad4 = 30; seq4++; sg4.isActive();
    clock.advance(PRIVACY_LOST_GRACE_MS - 1);
    const worldFloodHeld = !sg4.evalSpeech('u-inq', 'u-inq', [160, 0, 0], outQ, 'text', false).audible;
    clock.advance(1);
    const worldFloodLapsed = sg4.evalSpeech('u-inq', 'u-inq', [160, 0, 0], outQ, 'text', false).audible;
    sg4.dispose();

    check('PS10e CAP3 fake-clock room & world-radius non-eviction (14 control / 17 overflow), clientFlood/worldFlood overflow, and exact grace lapse',
      room14Held && room17NonEvicted && roomAfterGrace && roomFloodHeld && roomFloodLapsed
        && worldNonEvicted && worldAfterGrace && worldFloodHeld && worldFloodLapsed,
      JSON.stringify({ room14Held, room17NonEvicted, roomAfterGrace, roomFloodHeld, roomFloodLapsed,
        worldNonEvicted, worldAfterGrace, worldFloodHeld, worldFloodLapsed }));
  });

  // PS11 (#505): scriptHearsSay obeys speechGain at entity worldPose (near/far, parented, stage, outIn=0, booth PD, legacy, cascade, @world)
  {
    const spk = mkCli('Spk', 'u-spk', [0, 0, 0]);
    const st = {
      entities: {
        '@world': { c: { speech: { proximity: true, near: 3, radius: 20 } } },
        nearScr: { c: { transform: tf([5, 0, 0]), 'script:s': { src: 'sha256:0' } } },
        farScr: { c: { transform: tf([50, 0, 0]), 'script:s': { src: 'sha256:0' } } },
        parFar: { c: { transform: tf([50, 0, 0]) } },
        childFar: { c: { transform: tf([0, 0, 0]), parent: { to: 'parFar' }, 'script:s': { src: 'sha256:0' } } },
        stage: volEnt([100, 0, 0], [6, 4, 6], { label: 'Stage', inOut: 1, outIn: 1, radius: 60 }),
        stageScr: { c: { transform: tf([145, 0, 0]), 'script:s': { src: 'sha256:0' } } },
        quiet: volEnt([200, 0, 0], [4, 4, 4], { label: 'Quiet', inOut: 1, outIn: 0 }),
        quietScr: { c: { transform: tf([200, 0, 0]), 'script:s': { src: 'sha256:0' } } },
        booth: volEnt([300, 0, 0], [4, 4, 4], { label: 'Booth', inOut: 0, outIn: 1 }),
        boothScr: { c: { transform: tf([300, 0, 0]), 'script:s': { src: 'sha256:0' } } },
        casSrc: { c: { transform: tf([400, 0, 0]), 'script:a': { src: 'sha256:0' } } },
        casNear: { c: { transform: tf([405, 0, 0]), 'script:b': { src: 'sha256:0' } } },
        casFar: { c: { transform: tf([450, 0, 0]), 'script:c': { src: 'sha256:0' } } },
      },
    };
    let seq = 1;
    const may = (actor, cap) => cap === 'readChat' && actor === 'u-owner';
    const w = { name: 'ps11', clients: new Set([spk]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq; }, may, live: { state: () => st } } };
    const sg = new SpeechGate(w);

    const nearOk = sg.scriptHearsSay(st, 'nearScr', 'u-builder', 'u-spk');
    const farNo = !sg.scriptHearsSay(st, 'farScr', 'u-builder', 'u-spk');
    const parentedFarNo = !sg.scriptHearsSay(st, 'childFar', 'u-builder', 'u-spk');
    const ownerFarOk = sg.scriptHearsSay(st, 'farScr', 'u-owner', 'u-spk');
    const worldNo = !sg.scriptHearsSay(st, '@world', 'u-builder', 'u-spk');
    const worldOwnerOk = sg.scriptHearsSay(st, '@world', 'u-owner', 'u-spk');

    // Stage widening (100 -> 145 = 45 m < 60 m on stage; off stage at 110 -> 145 = 35 m >= 20 m)
    spk.lastPose = { p: [100, 0, 0] };
    const onStageOk = sg.scriptHearsSay(st, 'stageScr', 'u-builder', 'u-spk');
    spk.lastPose = { p: [110, 0, 0] };
    const offStageNo = !sg.scriptHearsSay(st, 'stageScr', 'u-builder', 'u-spk');

    // Quiet room (outIn === 0) blocks builder script inside even at 3 m; readChat sponsor still hears
    spk.lastPose = { p: [203, 0, 0] };
    const quietNo = !sg.scriptHearsSay(st, 'quietScr', 'u-builder', 'u-spk');
    const quietOwnerOk = sg.scriptHearsSay(st, 'quietScr', 'u-owner', 'u-spk');

    // Privacy booth (inOut === 0) STILL blocks builder script placed INSIDE the same booth (PD)
    spk.lastPose = { p: [300, 0, 0] };
    const boothInsideNo = !sg.scriptHearsSay(st, 'boothScr', 'u-builder', 'u-spk');
    const boothOwnerOk = sg.scriptHearsSay(st, 'boothScr', 'u-owner', 'u-spk');

    // Script-to-script cascade obeys speaker entity worldPose
    const casNearOk = sg.scriptHearsSay(st, 'casNear', 'u-builder', 'script:casSrc');
    const casFarNo = !sg.scriptHearsSay(st, 'casFar', 'u-builder', 'script:casSrc');
    sg.dispose();

    // Pure legacy global world (proximity: false, no volumes) + narrow room in legacy world
    const spkL = mkCli('SpkL', 'u-spkl', [0, 0, 0]);
    const stL = {
      entities: {
        '@world': { c: {} },
        farL: { c: { transform: tf([500, 0, 0]), 'script:s': { src: 'sha256:0' } } },
        nearL: { c: { transform: tf([3, 0, 0]), 'script:s': { src: 'sha256:0' } } },
      },
    };
    let seqL = 1;
    const wL = { name: 'ps11leg', clients: new Set([spkL]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seqL; }, may: () => false, live: { state: () => stL } } };
    const sgL = new SpeechGate(wL);
    const legacyFarOk = sgL.scriptHearsSay(stL, 'farL', 'u-builder', 'u-spkl');
    const legacyWorldOk = sgL.scriptHearsSay(stL, '@world', 'u-builder', 'u-spkl');
    stL.entities.narrow = volEnt([0, 0, 0], [4, 4, 4], { label: 'Narrow', inOut: 1, outIn: 1, radius: 5 }); seqL++;
    const narrowNearOk = sgL.scriptHearsSay(stL, 'nearL', 'u-builder', 'u-spkl');
    const narrowFarNo = !sgL.scriptHearsSay(stL, 'farL', 'u-builder', 'u-spkl');
    const narrowWorldNo = !sgL.scriptHearsSay(stL, '@world', 'u-builder', 'u-spkl');
    sgL.dispose();

    check('PS11 #505 scriptHearsSay matches speechGain at worldPose (near/far/parented/stage/outIn=0/booth-PD/cascade/legacy/@world)',
      nearOk && farNo && parentedFarNo && ownerFarOk && worldNo && worldOwnerOk
        && onStageOk && offStageNo && quietNo && quietOwnerOk && boothInsideNo && boothOwnerOk
        && casNearOk && casFarNo && legacyFarOk && legacyWorldOk && narrowNearOk && narrowFarNo && narrowWorldNo,
      JSON.stringify({ nearOk, farNo, parentedFarNo, ownerFarOk, worldNo, worldOwnerOk,
        onStageOk, offStageNo, quietNo, quietOwnerOk, boothInsideNo, boothOwnerOk,
        casNearOk, casFarNo, legacyFarOk, legacyWorldOk, narrowNearOk, narrowFarNo, narrowWorldNo }));
  }

  // PS11b (#505 isolated narrow-hold & flood guards on scriptHearsSay — each guard tested alone)
  {
    // (1) prevGeos narrow hold ALONE: widening @world.speech radius 20 -> 100 holds far script (40 m) silent until grace expires
    const spk = mkCli('Spk', 'u-spk', [0, 0, 0]);
    let seq1 = 1, rad1 = 20;
    const st1 = () => ({
      entities: {
        '@world': { c: { speech: { proximity: true, near: 3, radius: rad1 } } },
        farScr: { c: { transform: tf([40, 0, 0]), 'script:s': { src: 'sha256:0' } } },
      },
    });
    const w1 = { name: 'ps11b1', clients: new Set([spk]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq1; }, may: () => false, live: { state: st1 } } };
    const sg1 = new SpeechGate(w1);
    sg1.isActive();
    rad1 = 100; seq1++;
    const heldByPrevGeo = !sg1.scriptHearsSay(st1(), 'farScr', 'u-builder', 'u-spk');
    sg1.prevGeos.length = 0;
    const openAfterPrevGeo = sg1.scriptHearsSay(st1(), 'farScr', 'u-builder', 'u-spk');
    sg1.dispose();

    // (2) Isolated clientFloodUntil on speaker, scriptFloodUntil on listener script, scriptFloodUntil on speaker script
    const spkF = mkCli('SpkF', 'u-spkf', [10, 0, 0]);
    let seq2 = 1;
    const ents2 = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 20 } } },
      farV: volEnt([900, 0, 0], [2, 2, 2], { label: 'Far', inOut: 1, outIn: 1, radius: 10 }),
      spkRm: volEnt([10, 0, 0], [4, 4, 4], { label: 'SpkRm', inOut: 1, outIn: 1, radius: 20 }),
      lisRm: volEnt([200, 0, 0], [4, 4, 4], { label: 'LisRm', inOut: 1, outIn: 1, radius: 20 }),
      lisScr: { c: { transform: tf([15, 0, 0]), 'script:l': { src: 'sha256:0' } } },
      rmLisScr: { c: { transform: tf([200, 0, 0]), 'script:rl': { src: 'sha256:0' } } },
      rmSpkScr: { c: { transform: tf([205, 0, 0]), 'script:rs': { src: 'sha256:0' } } },
    };
    const w2 = { name: 'ps11b2', clients: new Set([spkF]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq2; }, may: () => false, live: { state: () => ({ entities: ents2 }) } } };
    const sg2 = new SpeechGate(w2);
    sg2.isActive();
    for (let i = 0; i < 16; i++) {
      ents2.farV = volEnt([900, 0, 0], [2, 2, 2], { label: `F${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seq2++; sg2.isActive();
    }
    // 17th edit widens spkRm -> floods spkF ONLY (lisScr at 15 m outside spkRm, all prevGeos audible at 5 m)
    ents2.spkRm = volEnt([10, 0, 0], [4, 4, 4], { label: 'SpkRm', inOut: 1, outIn: 1, radius: 30 });
    seq2++; sg2.isActive();
    const spkClientFlooded = !sg2.scriptHearsSay({ entities: ents2 }, 'lisScr', 'u-builder', 'u-spkf');
    // 18th edit widens lisRm -> floods script:rmLisScr ONLY (rmSpkScr at 205 m outside lisRm, all prevGeos audible at 5 m)
    ents2.lisRm = volEnt([200, 0, 0], [4, 4, 4], { label: 'LisRm', inOut: 1, outIn: 1, radius: 30 });
    seq2++; sg2.isActive();
    const lisScriptFlooded = !sg2.scriptHearsSay({ entities: ents2 }, 'rmLisScr', 'u-builder', 'script:rmSpkScr');
    const spkScriptFlooded = !sg2.scriptHearsSay({ entities: ents2 }, 'rmSpkScr', 'u-builder', 'script:rmLisScr');
    sg2.dispose();

    // (3) Isolated worldFloodUntil on scriptHearsSay (prevGeos cleared, proximity=true, distance=5 m < 20 m)
    const spkW = mkCli('SpkW', 'u-spkw', [0, 0, 0]);
    let seq3 = 1, rad3 = 20;
    let far3 = volEnt([900, 0, 0], [2, 2, 2], { label: 'FW', inOut: 1, outIn: 1, radius: 10 });
    const st3 = () => ({
      entities: {
        '@world': { c: { speech: { proximity: true, near: 3, radius: rad3 } } },
        farV: far3,
        nearScr: { c: { transform: tf([5, 0, 0]), 'script:s': { src: 'sha256:0' } } },
      },
    });
    const w3 = { name: 'ps11b3', clients: new Set([spkW]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq3; }, may: () => false, live: { state: st3 } } };
    const sg3 = new SpeechGate(w3);
    sg3.isActive();
    for (let i = 0; i < 16; i++) { far3 = volEnt([900, 0, 0], [2, 2, 2], { label: `W${i}`, inOut: 1, outIn: 1, radius: 10 + i }); seq3++; sg3.isActive(); }
    rad3 = 30; seq3++; sg3.isActive(); // 17th edit cfgChanged -> sets worldFloodUntil
    sg3.prevGeos.length = 0;
    const worldFlooded = !sg3.scriptHearsSay(st3(), 'nearScr', 'u-builder', 'u-spkw');
    sg3.dispose();

    check('PS11b #505 isolated prevGeos narrow hold, speaker clientFlood, listener/speaker scriptFlood, and worldFlood on scriptHearsSay',
      heldByPrevGeo && openAfterPrevGeo && spkClientFlooded && lisScriptFlooded && spkScriptFlooded && worldFlooded,
      JSON.stringify({ heldByPrevGeo, openAfterPrevGeo, spkClientFlooded, lisScriptFlooded, spkScriptFlooded, worldFlooded }));
  }

  // PS11c (#505 R2/R3 liveWorldPose resolver: holds + heldQNow holder turn -> engine -> log, speakerPosOf, held flood, @world flood S1)
  {
    const atPickup = mkCli('AtPickup', 'u-pick', [0, 0, 0]);
    const atHolder = mkCli('AtHolder', 'u-hold', [45, 0, 0]); // outside holdRm (4x4x4 @ 40), within 10 m of 40
    const atNearOrigin = mkCli('AtNearOrig', 'u-orig', [5, 0, 0]); // outside origRm (4x4x4 @ 0), within 10 m of 0
    const atOldSide = mkCli('AtOldSide', 'u-oldside', [48, 0, 0]); // 5.1 m from unturned child [43,1.1,0], 11.1 m from turned [37,1.1,0]
    const atTurnedSide = mkCli('AtTurnedSide', 'u-turned', [29, 0, 0]); // 14.0 m from unturned [43,1.1,0], 8.1 m from turned [37,1.1,0]
    let seq = 1;
    const holds = {
      heldScr: { by: 'u-hold', pose: { pos: [40, 1.1, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } },
      heldTray: { by: 'u-hold', facing: 0, pose: { pos: [40, 1.1, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } },
    };
    const simFrame = {
      launched: { thrownScr: { seq: 1 } },
      sim: { bodies: { thrownScr: { p: [40, 2, 0], q: [0, 0, 0, 1] } } },
    };
    const ents = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 10 }, 'script:ws': { src: 'sha256:0' } } },
      heldScr: { c: { transform: tf([0, 0, 0]), 'script:h': { src: 'sha256:0' } } },
      heldTray: { c: { transform: tf([0, 0, 0]) } },
      childMic: { c: { transform: tf([3, 0, 0]), parent: { to: 'heldTray' }, 'script:m': { src: 'sha256:0' } } },
      thrownScr: { c: { transform: tf([0, 0, 0]), 'script:t': { src: 'sha256:0' } } },
      farV: volEnt([900, 0, 0], [2, 2, 2], { label: 'Far', inOut: 1, outIn: 1, radius: 10 }),
      holdRm: volEnt([40, 1.1, 0], [4, 4, 4], { label: 'HoldRm', inOut: 1, outIn: 1, radius: 10 }),
      origRm: volEnt([0, 0, 0], [4, 4, 4], { label: 'OrigRm', inOut: 1, outIn: 1, radius: 10 }),
    };
    const st = () => ({ entities: ents });
    const w = {
      name: 'ps11c', clients: new Set([atPickup, atHolder, atNearOrigin, atOldSide, atTurnedSide]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq; }, may: () => false,
        live: { state: st, presence: { holds }, present: () => [{ id: 'u-hold', yaw: Math.PI }], simPeek: () => simFrame } },
    };
    const sg = new SpeechGate(w);
    sg.isActive();

    const heldSilentAtPickup = !sg.scriptHearsSay(st(), 'heldScr', 'u-builder', 'u-pick');
    const heldHearsHolder = sg.scriptHearsSay(st(), 'heldScr', 'u-builder', 'u-hold');
    const childSilentAtPickup = !sg.scriptHearsSay(st(), 'childMic', 'u-builder', 'u-pick');
    const childFollowsTurn = !sg.scriptHearsSay(st(), 'childMic', 'u-builder', 'u-oldside')
      && sg.scriptHearsSay(st(), 'childMic', 'u-builder', 'u-turned');
    const thrownSilentAtLog = !sg.scriptHearsSay(st(), 'thrownScr', 'u-builder', 'u-pick');
    const thrownHearsFlight = sg.scriptHearsSay(st(), 'thrownScr', 'u-builder', 'u-hold');
    const spkPosHeld = sg.speakerPosOf('script:heldScr', st());
    const spkAtHolder = Array.isArray(spkPosHeld) && Math.abs(spkPosHeld[0] - 40) < 0.01;

    // Flood classifier uses live held pose (holdRm @ 40 floods heldScr ONLY; atHolder @ 45 is outside holdRm)
    // and includes @world (origRm @ 0 floods script:@world ONLY; atNearOrigin @ 5 is outside origRm, S1)
    for (let i = 0; i < 16; i++) {
      ents.farV = volEnt([900, 0, 0], [2, 2, 2], { label: `F${i}`, inOut: 1, outIn: 1, radius: 10 + i });
      seq++; sg.isActive();
    }
    ents.holdRm = volEnt([40, 1.1, 0], [4, 4, 4], { label: 'HoldRm', inOut: 1, outIn: 1, radius: 15 });
    seq++; sg.isActive();
    const heldFloodedAtHoldRm = !sg.scriptHearsSay(st(), 'heldScr', 'u-builder', 'u-hold');
    ents.origRm = volEnt([0, 0, 0], [4, 4, 4], { label: 'OrigRm', inOut: 1, outIn: 1, radius: 15 });
    seq++; sg.isActive();
    const worldScriptFloodedAtOrigin = !sg.evalSpeech('script:@world', 'script:@world', [0, 0, 0], atNearOrigin, 'text').audible;
    sg.dispose();

    check('PS11c #505 live thing pose (holds+heldQNow -> engine -> log) for held, rotated child-of-held, thrown, speakerPosOf, held flood, and @world flood (S1)',
      heldSilentAtPickup && heldHearsHolder && childSilentAtPickup && childFollowsTurn
      && thrownSilentAtLog && thrownHearsFlight && spkAtHolder
      && heldFloodedAtHoldRm && worldScriptFloodedAtOrigin,
      JSON.stringify({ heldSilentAtPickup, heldHearsHolder, childSilentAtPickup, childFollowsTurn,
        thrownSilentAtLog, thrownHearsFlight, spkPosHeld, heldFloodedAtHoldRm, worldScriptFloodedAtOrigin }));
  }

  // PS11d (#573 I.M. R1): stepping into an overlapping outIn===0 volume inside an inOut===0, outIn===1 booth refreshes zone.notice
  {
    const walker = mkCli('Walk', 'u-walk', [0, 0, 0]);
    let seq = 1;
    const ents = {
      '@world': { c: { speech: { proximity: true, near: 3, radius: 20 }, 'role-defs': { moderator: { can: { readChat: true } } } } },
      glass: volEnt([0, 0, 0], [10, 4, 10], { label: 'Glass', inOut: 0, outIn: 1 }),
      quiet: volEnt([3, 0, 0], [4, 4, 4], { label: 'Quiet', inOut: 1, outIn: 0 }),
    };
    const w = {
      name: 'ps11d', clients: new Set([walker]), isAdmin: () => false, broadcast: () => {},
      log: { get seq() { return seq; }, may: () => false, live: { state: () => ({ entities: ents }) } },
    };
    const sg = new SpeechGate(w);
    sg.syncStates(1000, false);
    const n1 = walker.sent.at(-1)?.zone?.notice ?? '';
    walker.lastPose = { p: [3, 0, 0], yaw: 0 };
    sg.onPoseMoved(walker);
    const n2 = walker.sent.at(-1)?.zone?.notice ?? '';
    // Unrelated movement inside the same overlap must not revert "Glass changed:" back to "Entered Glass."
    walker.lastPose = { p: [3.2, 0, 0], yaw: 0 };
    sg.onPoseMoved(walker);
    const n3 = walker.sent.at(-1)?.zone?.notice ?? '';
    sg.dispose();
    check('PS11d stepping into an overlapping outIn===0 volume inside a one-way booth updates zone.notice without reverting on the next move',
      /^Entered Glass\./.test(n1) && !/and you can't hear them/.test(n1)
      && /^Glass changed:.*and you can't hear them/.test(n2)
      && n3 === n2,
      JSON.stringify({ n1, n2, n3 }));
  }
}

S.done();

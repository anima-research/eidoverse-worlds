// test/client/chat-speech-test.mjs — chat mention parity (mention-rx.js vs mcpl/mention.ts) and TTS spokenForm/ttsChunks.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/chat-speech-test.mjs
import { mentionRx, mentionPattern } from '../../client/lib/ui/mention-rx.js';
import { mentionRegexFor } from '../../mcpl/mention.ts';
import { spokenForm, ttsChunks } from '../../client/lib/audio/tts-chunk.js';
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

S.done();

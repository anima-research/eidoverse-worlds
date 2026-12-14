// test/client/client-ui-pure-test.mjs — pure client UI unit checks consolidated from worn-name, media-trust-tabs,
// retired-commands, dwell, icons, namereveal, chat-mention, spoken-form, edit-tabs, and keyhints.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/client-ui-pure-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { wornNameOf } from '../../client/lib/base.js';
import { makeDwell, DWELL_MS } from '../../client/lib/ui/dwell.js';
import * as I from '../../client/lib/ui/icons.js';
import { mentionRx, mentionPattern } from '../../client/lib/ui/mention-rx.js';
import { mentionRegexFor } from '../../mcpl/mention.ts';
import { spokenForm, ttsChunks } from '../../client/lib/audio/tts-chunk.js';
import { canon } from '../../shared/components.js';
import { TABS, openingTab, useTab, TAB_V } from '../../client/lib/edit/tabs.js';
import { KEYHINTS } from '../../client/lib/edit/keyhints.js';
import { suite } from '../gate/suite.ts';

const S = suite('client-ui-pure');
const check = (name, ok, detail) => S.check(name, ok, detail);
const ok = (c, name, detail) => S.check(name, c, detail);

// ---- 1. worn-name (client/lib/base.js wornNameOf) ----
{
  ok(wornNameOf('aporia') === 'aporia', 'a string is its own name');
  ok(wornNameOf({ name: 'tigerbee', path: 'eidoverse/assets/vrms/tigerbee.vrm' }) === 'tigerbee', '{ name, path } yields the name');
  ok(wornNameOf(undefined) === '' && wornNameOf(null) === '' && wornNameOf({}) === '', 'nothing yields the empty string, never "[object Object]"');
  ok(String(wornNameOf({ name: undefined })) !== '[object Object]', 'an object never leaks as a key');
}

// ---- 2. media-trust-tabs (client/lib/mediaprefs.js storage event sync) ----
{
  const prevLS = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const prevAdd = Object.getOwnPropertyDescriptor(globalThis, 'addEventListener');
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: (k) => { store.delete(k); } };
  const storageListeners = [];
  const realAdd = globalThis.addEventListener?.bind(globalThis);
  globalThis.addEventListener = (t, fn, ...rest) => { if (t === 'storage') storageListeners.push(fn); else realAdd?.(t, fn, ...rest); };
  try {
    const { bus } = await import('../../client/lib/base.js');
    const M = await import('../../client/lib/mediaprefs.js');
    const seen = []; const off = bus.on('media:trust', (p) => seen.push(p));
    check('setup: mediaprefs registered a storage listener', storageListeners.length === 1, String(storageListeners.length));
    M.setAllowUntrusted(true);
    check('this tab: opting in emits media:trust on', seen.length === 1 && seen[0].allowUntrusted === true, JSON.stringify(seen));
    store.set(M.UNTRUSTED_KEY, '0'); for (const fn of storageListeners) fn({ key: M.UNTRUSTED_KEY, newValue: '0', oldValue: '1' });
    check('another tab\'s revoke reaches this tab: media:trust off, and allowUntrusted() reads off', seen.length === 2 && seen[1].allowUntrusted === false && M.allowUntrusted() === false, JSON.stringify(seen));
    for (const fn of storageListeners) fn({ key: 'ew-something-else', newValue: '1', oldValue: null });
    check('a storage event on another key is ignored', seen.length === 2, JSON.stringify(seen));
    off?.();
  } finally {
    store.clear();
    if (prevLS) Object.defineProperty(globalThis, 'localStorage', prevLS); else delete globalThis.localStorage;
    if (prevAdd) Object.defineProperty(globalThis, 'addEventListener', prevAdd); else delete globalThis.addEventListener;
  }
}

// ---- 3. retired-commands (client/lib/ui/commands/registry.js) ----
{
  const { COMMANDS, resolveCommand } = await import('../../client/lib/ui/commands/registry.js');
  for (const [w, re] of [['w', /whisper/], ['emote', /\/anim/], ['ghost', /ghost was removed/], ['unghost', /ghost was removed/]]) {
    const row = resolveCommand(w);
    check(`/${w} resolves to a retired row that says why`, !!row && row.listed === false && re.test(row.retired ?? ''), JSON.stringify(row));
  }
  check('no retired row is listed in autocomplete', COMMANDS.every((c) => !c.retired || c.listed === false));
}

// ---- 4. dwell (client/lib/ui/dwell.js) ----
console.log('\nDWELL');
{
  check('the delay is the nameplate card\'s 300 ms', DWELL_MS === 300);
  const d = makeDwell();
  d.step('a', 1000);
  check('not ripe on arrival', !d.ripe(1000) && d.ripeKey(1000) === null);
  check('not ripe a frame short', !d.ripe(1000 + DWELL_MS - 1));
  check('ripe once the same key has held the delay', d.step('a', 1000 + DWELL_MS).ripe(1000 + DWELL_MS) && d.ripeKey(1000 + DWELL_MS) === 'a');
  d.step('b', 1400);
  check('a new key restarts the clock', d.key === 'b' && d.since === 1400 && !d.ripe(1500));
  d.step('b', 1650);
  check('…and keeps counting while the key holds', d.since === 1400 && !d.ripe(1650) && d.ripe(1700));
  d.step(null, 1800);
  check('resting on nothing is never ripe', !d.ripe(99999) && d.key === null);
  d.step('b', 1900);
  check('coming back is a fresh dwell', d.since === 1900 && !d.ripe(2000));
  const e = makeDwell(50); e.step(7, 0);
  check('a per-use delay', e.ripe(50) && !e.ripe(49));
  const el = {}; const f = makeDwell(); f.step(el, 0); f.step(el, 200);
  check('object keys (a panel control element) compare by identity', f.since === 0 && f.ripe(300));
  d.reset(5000); check('reset forgets the key', d.key === null && !d.ripe(9e9));
}

// ---- 5. icons (client/lib/ui/icons.js) ----
{
  const { has, svg } = I;
  const SHIPPED = ['ear', 'think', 'wrench', 'mic', 'headphones', 'headphonesOff'];
  const rendered = {};
  for (const name of SHIPPED) {
    check(`${name} exists in the registry`, has(name));
    const markup = svg(name);
    rendered[name] = markup;
    const ds = [...markup.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]).join(' ');
    const commands = (ds.match(/[MLHVCSQTAZmlhvcsqtaz]/g) ?? []).length;
    check(`${name} has substantive path data`, commands >= 4, `${commands} commands`);
    check(`${name} carries path geometry, not empty markup`, ds.length >= 20, `${ds.length} chars`);
  }
  for (let i = 0; i < SHIPPED.length; i++)
    for (let j = i + 1; j < SHIPPED.length; j++)
      check(`${SHIPPED[i]} ≠ ${SHIPPED[j]}`, rendered[SHIPPED[i]] !== rendered[SHIPPED[j]]);

  const avatarSrc = await Bun.file(new URL('../../client/lib/avatar/nameplate.js', import.meta.url)).text();
  const iconFor = avatarSrc.match(/ICON_FOR = \{([^}]*)\}/)?.[1] ?? '';
  const named = [...iconFor.matchAll(/:\s*(['"])(\w+)\1/g)].map((m) => m[2]);
  check("setup: every ICON_FOR entry's glyph name is read from nameplate.js", named.length >= 4 && named.length === (iconFor.match(/:/g) ?? []).length, iconFor);
  for (const n of named) check(`ICON_FOR '${n}' resolves in the registry`, has(n));

  const iconsSrc = await Bun.file(new URL('../../client/lib/ui/icons.js', import.meta.url)).text();
  const pfBlock = iconsSrc.slice(iconsSrc.indexOf('const PF = {'), iconsSrc.indexOf('\n};', iconsSrc.indexOf('const PF = {')));
  const pfNames = [...pfBlock.matchAll(/^\s*'?([\w-]+)'?\s*:/gm)].map((m) => m[1]);
  check("setup: the fill set's names are read from icons.js", pfNames.length >= 10 && pfNames.includes('goggles'), pfNames.join(' '));
  const fsvgBroken = pfNames.filter((n) => { try { return !/<path d="M/.test(I.fsvg(n)); } catch { return true; } });
  check('every fill-set icon renders a path through fsvg', fsvgBroken.length === 0, fsvgBroken.join(' '));
}

// ---- 6. namereveal (client/lib/avatar/namereveal.js) ----
{
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const prevLS = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let active = null;
  globalThis.document = { get activeElement() { return active; } };
  try {
    const R = await import('../../client/lib/avatar/namereveal.js').catch((e) => ({ err: String(e) }));
    const A = await import('../../client/lib/ui/actions.js');
    const { REVEAL_EASE_MS: E } = await import('../../client/lib/avatar/platesize.js');
    check('namereveal.js loads', !R.err && typeof R.setReveal === 'function', R.err);
    if (!R.err) {
      const key = (code, extra = {}) => ({ code, repeat: false, ctrlKey: false, metaKey: false, altKey: false, ...extra });
      check('N starts it', R.revealKeyDown(key('KeyN')));
      check('…not on autorepeat', !R.revealKeyDown(key('KeyN', { repeat: true })));
      check('…not as a chord (Ctrl/⌘/Alt+N belong to the browser and OS)', !R.revealKeyDown(key('KeyN', { ctrlKey: true }))
        && !R.revealKeyDown(key('KeyN', { metaKey: true })) && !R.revealKeyDown(key('KeyN', { altKey: true })));
      check('…not another key', !R.revealKeyDown(key('KeyM')) && !R.revealKeyDown(key('Tab')));
      active = { tagName: 'INPUT', type: 'text' };
      check('…not while typing in a text field', !R.revealKeyDown(key('KeyN')));
      active = { tagName: 'TEXTAREA' };
      check('…nor a textarea', !R.revealKeyDown(key('KeyN')));
      active = { tagName: 'DIV', isContentEditable: true };
      check('…nor contenteditable', !R.revealKeyDown(key('KeyN')));
      active = { tagName: 'INPUT', type: 'range' };
      check('…but a slider in focus does not swallow it', R.revealKeyDown(key('KeyN')));
      active = null;

      const t = 1e6;
      check('rests at 0', R.revealLevel(t) === 0 && !R.revealHeld());
      R.setReveal('key', true, t);
      check('held: half-way (eased ½) at E/2, full at E', Math.abs(R.revealLevel(t + E / 2) - 0.5) < 1e-9 && R.revealLevel(t + E) === 1, `${R.revealLevel(t + E / 2)}`);
      R.setReveal('xr', true, t + 200);
      R.setReveal('key', false, t + 300);
      check('two sources: releasing the key keeps a second source’s hold', R.revealHeld() && R.revealLevel(t + 400) === 1, JSON.stringify(R.revealSources()));
      R.setReveal('xr', false, t + 500);
      check('last source released: eases out, gone at E', !R.revealHeld() && R.revealLevel(t + 500 + E / 2) > 0 && R.revealLevel(t + 500 + E) === 0);
      R.setReveal('key', true, t + 1000); R.setReveal('key', false, t + 1000 + E / 4);
      const ez = (r) => r * r * (3 - 2 * r);
      check('a quick tap turns back from where it got to (no snap)', Math.abs(R.revealLevel(t + 1000 + E / 4) - ez(0.25)) < 1e-9
        && Math.abs(R.revealLevel(t + 1000 + E / 4 + E / 8) - ez(0.125)) < 1e-9 && R.revealLevel(t + 1000 + E / 2) === 0);
      check('the same source twice is one hold', (R.setReveal('key', true, t + 2000), R.setReveal('key', true, t + 2010), R.revealSources().length === 1));
      R.setReveal('key', false, t + 3000);
    }
    const a = A.get('key:names');
    check('registered in actions.js with its key (N) — every binding list reads it', a && a.key === 'N' && typeof a.run === 'function', JSON.stringify(a && { key: a.key, title: a.title }));
    check('…findable by "names"', A.list('names').some((x) => x.action.id === 'key:names'));

    if (!R.err) {
      const store = new Map(); globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
      check('always show names: off by default', !R.alwaysNames());
      R.setAlwaysNames(true);
      check('…on: a reveal source of its own, and persisted', R.alwaysNames() && R.revealHeld() && R.revealSources().includes('always') && store.get(R.ALWAYS_LS) === '1', JSON.stringify(R.revealSources()));
      R.setReveal('key', true); R.setReveal('key', false);
      check('…an N hold and release meanwhile leaves it on', R.revealHeld() && R.alwaysNames());
      R.setAlwaysNames(false);
      check('…off: gone, and stored off', !R.revealHeld() && !R.alwaysNames() && store.get(R.ALWAYS_LS) === '0');
    }
  } finally {
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc); else delete globalThis.document;
    if (prevLS) Object.defineProperty(globalThis, 'localStorage', prevLS); else delete globalThis.localStorage;
  }
}

// ---- 7. chat-mention (client/lib/ui/mention-rx.js & mcpl/mention.ts parity) ----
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

// ---- 8. spoken-form (client/lib/audio/tts-chunk.js) ----
{
  const t = (name, got, want) => S.check(name, got === want, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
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

// ---- 9. edit-tabs (client/lib/edit/tabs.js) ----
console.log('\nthe left column\'s tab memory (edit/tabs.js):');
{
  check('two tabs, Build first', canon(TABS.map(([id]) => id)) === canon(['build', 'hierarchy']));
  check('nothing stored: B opens on Build', openingTab(null) === 'build' && openingTab(undefined) === 'build');
  check('a layout saved before Build existed (leftTab hierarchy or the retired create, no tabV) opens on Build once', openingTab({ leftW: 280, leftTab: 'hierarchy' }) === 'build' && openingTab({ leftTab: 'create' }) === 'build');
  const used = useTab({ leftW: 280, leftTab: 'build' }, 'hierarchy');
  check('after the viewer picks Hierarchy, that is what opens next time (the rest of the layout kept)', openingTab(JSON.parse(JSON.stringify(used))) === 'hierarchy' && used.leftW === 280 && used.tabV === TAB_V);
  check('…and Build again after picking Build', openingTab(useTab(used, 'build')) === 'build');
  const before = canon(used);
  check('an unknown tab changes nothing; a stored unknown tab opens on Build', canon(useTab(used, 'create')) === before && canon(used) === before && openingTab({ leftTab: 'create', tabV: TAB_V }) === 'build');
}

// ---- 10. keyhints (client/lib/edit/keyhints.js source check) ----
{
  const ROOT = path.resolve(import.meta.dir, '..', '..');
  const FILES = ['edit/build', 'edit/gizmo', 'edit/fieldpanels', 'edit/panels', 'edit/layout', 'edit/socketedit', 'edit/structure_ui', 'edit/tabs', 'edit/paint', 'edit/widgets', 'player/controller']
    .map((f) => `client/lib/${f}.js`);
  const MOD = /\be\.(shiftKey|ctrlKey|altKey|metaKey)\b|\bkey\s*===\s*['"](Control|Shift|Alt|Meta)['"]/;
  const untagged = [], badIds = [], shownIds = new Set();
  for (const f of FILES) {
    const lines = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n');
    lines.forEach((line, i) => {
      const tag = /\/\/\s*keys:\s*([A-Za-z]+)/.exec(line)?.[1];
      if (MOD.test(line)) { if (!tag) untagged.push(`${f}:${i + 1}: ${line.trim().slice(0, 100)}`); else if (tag === 'none' ? !/keys:\s*none\s+—\s*\S/.test(line) : !(tag in KEYHINTS)) badIds.push(`${f}:${i + 1}: ${tag}`); }
      const code = line.replace(/\/\/\s*keys:.*$/, '');
      for (const m of code.matchAll(/engage\(\s*['"](\w+)['"]|withKeys\([^)]*['"](\w+)['"]\s*\)|KEYHINTS\.(\w+)/g)) shownIds.add(m[1] ?? m[2] ?? m[3]);
      if (/withKeys\(/.test(code)) {
        for (const m of code.matchAll(/,\s*['"](\w+)['"]\s*\)/g)) shownIds.add(m[1]);
        if (/\{[^}]*:\s*'\w+'/.test(code)) for (const m of code.matchAll(/:\s*'(\w+)'/g)) shownIds.add(m[1]);
      }
    });
  }
  ok(untagged.length === 0, '1 every modifier read in build-mode code is tagged `// keys: <id>`', untagged);
  ok(badIds.length === 0, '1b …and every tag names a keyhints.js entry', badIds);
  const empty = Object.entries(KEYHINTS).filter(([, h]) => !h.before).map(([k]) => k);
  ok(empty.length === 0, '2 every entry has words to show (before)', empty);
  const never = Object.keys(KEYHINTS).filter((k) => !shownIds.has(k));
  ok(never.length === 0, '3 every entry is shown somewhere (a tooltip via withKeys/KEYHINTS, or the status line via engage)', never);
}

S.done();

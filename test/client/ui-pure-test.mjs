// test/client/ui-pure-test.mjs — pure client UI & avatar display unit checks (worn-name, media-trust-tabs,
// retired-commands, dwell, icons, and namereveal).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/ui-pure-test.mjs
import { wornNameOf } from '../../client/lib/base.js';
import { makeDwell, DWELL_MS } from '../../client/lib/ui/dwell.js';
import * as I from '../../client/lib/ui/icons.js';
import { suite } from '../gate/suite.ts';

const S = suite('ui-pure');
const check = (name, cond, detail) => S.check(name, cond, detail);

// ---- 1. worn-name (client/lib/base.js wornNameOf) ----
{
  check('a string is its own name', wornNameOf('aporia') === 'aporia');
  check('{ name, path } yields the name', wornNameOf({ name: 'tigerbee', path: 'eidoverse/assets/vrms/tigerbee.vrm' }) === 'tigerbee');
  check('nothing yields the empty string, never "[object Object]"', wornNameOf(undefined) === '' && wornNameOf(null) === '' && wornNameOf({}) === '');
  check('an object never leaks as a key', String(wornNameOf({ name: undefined })) !== '[object Object]');
}

// ---- 2. media-trust-tabs (client/lib/media-prefs.js storage event sync) ----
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
    const M = await import('../../client/lib/media-prefs.js');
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
  for (const [w, re] of [['w', /whisper/], ['em' + 'ote', /\/anim/], ['ghost', /ghost was removed/], ['unghost', /ghost was removed/]]) {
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

// ---- 6. namereveal (client/lib/avatar/name-reveal.js) ----
{
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const prevLS = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let active = null;
  globalThis.document = { get activeElement() { return active; } };
  try {
    const R = await import('../../client/lib/avatar/name-reveal.js').catch((e) => ({ err: String(e) }));
    const A = await import('../../client/lib/ui/actions.js');
    const { REVEAL_EASE_MS: E } = await import('../../client/lib/avatar/plate-size.js');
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
      check('names show in range until somebody chooses', R.namesMode() === 'range' && !R.revealHeld());
      R.setNamesMode('always');
      check('Always: a reveal source of its own, and kept', R.revealHeld() && R.revealSources().includes('always') && store.get(R.NAMES_LS) === 'always', JSON.stringify(R.revealSources()));
      R.setReveal('key', true); R.setReveal('key', false);
      check('…an N hold and release meanwhile leaves it on', R.revealHeld() && R.namesMode() === 'always');
      R.setNamesMode('never'); const never = !R.revealHeld(); R.setReveal('key', true); const held = R.revealHeld(); R.setReveal('key', false); R.setNamesMode('sideways');
      check('Never: nothing shows until N is held; a word that is no choice changes nothing', never && held && R.namesMode() === 'never' && store.get(R.NAMES_LS) === 'never');
      const load = async (tag, kv) => { store.clear(); for (const [k, v] of Object.entries(kv)) store.set(k, v); return (await import(`../../client/lib/avatar/name-reveal.js?names=${tag}`)).namesMode(); };
      const old = [await load('a', { [R.ALWAYS_LS]: '1' }), await load('b', { [R.ALWAYS_LS]: '0' }), await load('c', { [R.ALWAYS_LS]: '1', [R.NAMES_LS]: 'looking' }), await load('d', { [R.NAMES_LS]: 'toString' })];
      check('the older switch, on, is Always; a choice made since wins; an unknown word is the default', old.join() === 'always,range,looking,range', old.join());
    }
  } finally {
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc); else delete globalThis.document;
    if (prevLS) Object.defineProperty(globalThis, 'localStorage', prevLS); else delete globalThis.localStorage;
  }
}

// load-work.js: the note about loading that the page sends its server names nobody. The file it lands in would say who was near whom.
{
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator'); GlobalRegistrator.register({ url: 'http://localhost/?world=first&name=digi' });
  const real = globalThis.setTimeout, sent = []; let post;
  try {
    globalThis.fetch = async (u, o) => { if (u === '/perflog') sent.push(o.body); return new Response('ok'); };
    globalThis.setTimeout = (f, ms, ...a) => (ms === 40_000 ? (post = f, 0) : real(f, ms, ...a));   // its first note is due at 40 s
    const W = await import('../../client/lib/render/load-work.js'), frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    W.loadNote('vrm digi.vrm', 'pool-hit'); const w = W.beginWork('avatar Digi: the first'); w.phase('body');
    await frame(); await frame(); for (const t = performance.now(); performance.now() - t < 220;); await frame(); await frame(); w.end();   // a freeze while Digi loads
    post(); const n = JSON.parse(sent[0]), here = [...globalThis.__loadLog, ...globalThis.__loadJank].join();
    check('a load note says what kind of thing loaded or froze the page, never whose; this page\'s own console keeps the names', !/digi|first/i.test(sent[0]) && n.load.length === 2
      && n.load[1].startsWith('avatar: body') && /avatar\[body\]/.test(n.jank.join()) && /digi\.vrm/.test(here) && /during: avatar Digi/.test(here), sent[0]);
  } finally { globalThis.setTimeout = real; await GlobalRegistrator.unregister(); }
}

S.done();

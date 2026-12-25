// The lite/full decision is a pure function, but it lives INLINE in client/index.html
// (it has to answer before the module graph exists, so it cannot be imported) — so the
// test extracts it from the served HTML rather than keeping a second copy here. A copy
// would drift, and this decision is exactly the kind that gets silently broken: every
// branch below is a device that either gets in or doesn't.
import { suite } from "../gate/suite.ts";
import { inlineScript, runInPage } from "../harness/inline-script.ts";

// Pull the decision script out by its test seam, then run it with a stubbed globalThis.
const src = inlineScript(/<script>\s*\n\s*\/\/ decideLite[\s\S]*?<\/script>/);
if (!src) { console.log('FAIL  The test could not find the decideLite script in client/index.html.'); process.exit(1); }

// storage and events are real enough to watch the tripwire's lifecycle, not just the decision
const store = new Map(), listeners = {};
const fire = (t, e = {}) => (listeners[t] ?? []).forEach((f) => f(e));
const g = {
  navigator: { deviceMemory: 8, gpu: {} },   // a capable browser, so the page takes the full path and arms
  location: { search: '' },
  localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
  addEventListener: (t, f) => (listeners[t] ??= []).push(f),
  document: { documentElement: { classList: { toggle: () => {} } }, head: { appendChild: () => {} },
              createElement: () => ({}) },
  console: { log: () => {} },
  URLSearchParams,
};
runInPage(src, g);

const decide = g.__ewDecideLite;
if (typeof decide !== 'function') { console.log('FAIL  decideLite was not exposed'); process.exit(1); }

const S = suite("lite-choice");
const check = (name, ok, note) => S.check(name, ok, note);
const d = (q, o = {}) => decide({
  params: new URLSearchParams(q), stored: null, lastBootDied: false,
  deviceMemory: 8, gpuApi: true, mobile: true, ...o,
});

const desk = (q, o = {}) => d(q, { mobile: false, ...o });
// Chrome 2026-12-24: Back after a deploy ran the new page over the old modules, which are no-cache and were taken unasked
{ const first = inlineScript(/<script>[\s\S]*?<\/script>/);
  const kept = new Map(), sessionStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  const did = (type) => { const log = []; runInPage(first, { sessionStorage, performance: { getEntriesByType: () => [{ type }] }, stop: () => log.push('stop'), location: { reload: () => log.push('reload') } }); return log.join(); };
  const seen = ['back_forward', 'reload', 'navigate', 'back_forward', 'back_forward'].map(did);
  check("the page's first script loads it once more after Back or a reopened tab, so a deploy never mixes old modules with a new page; never twice running, even where the second load is called Back too",
    seen.join(' | ') === 'stop,reload |  |  | stop,reload | ', seen.join(' | ')); }
console.log('LITE CHOICE');
check('a capable desktop gets the full world', desk('').lite === false && desk('').why === 'default');
check('a phone starts in lite (owner, 10-01)', d('').lite === true && d('').why === 'phone');
check('a phone that chose 3D (saved) gets the full world', d('', { stored: '0' }).lite === false && d('', { stored: '0' }).why === 'saved');
check('…and a saved 3D that then dies is caught once (crash outranks saved)', d('', { stored: '0', lastBootDied: true }).why === 'crash');
check('?lite=0 gives a phone the full world this load', d('lite=0').lite === false);
check('?lite=1 forces lite', d('lite=1').lite === true && d('lite=1').why === 'url');
check('bare ?lite forces lite', d('lite').lite === true);
check('?lite=0 forces full', d('lite=0').lite === false && d('lite=0').why === 'url');

console.log('  -- the crash tripwire --');
check('a died boot sends this device to lite', d('', { lastBootDied: true }).lite === true && d('', { lastBootDied: true }).why === 'crash');
check('a died boot OUTRANKS a saved full preference (no crash loop)',
  d('', { lastBootDied: true, stored: '0' }).lite === true);
check('?lite=0 still overrides a died boot (the manual way back in)',
  d('lite=0', { lastBootDied: true }).lite === false);
check('a died boot reaches iOS, where deviceMemory is absent',
  d('', { lastBootDied: true, deviceMemory: 0 }).lite === true);

console.log('  -- desktops and headsets are never demoted by inference (owner, 10-01) --');
check('a desktop whose last boot died boots FULL again, told why', desk('', { lastBootDied: true }).lite === false && desk('', { lastBootDied: true }).why === 'retry');
check('a desktop whose RETRY died too lands in lite (crash): the pill never loaded to offer it (review #212)', desk('', { lastBootDied: true, retried: true }).lite === true && desk('', { lastBootDied: true, retried: true }).why === 'crash');
check('a died boot on a desktop with no 3D API says no-gpu, not retry', desk('', { lastBootDied: true, gpuApi: false }).why === 'no-gpu');
check('a desktop reporting 2GB still gets the full world', desk('', { deviceMemory: 2 }).lite === false);
check('a desktop with no 3D API still gets lite (a fact, not a guess)', desk('', { gpuApi: false }).lite === true);
check('a desktop that chose lite keeps it', desk('', { stored: '1' }).lite === true);
check('?lite=1 still works on a desktop', desk('lite=1').lite === true);
const mob = g.__ewIsMobile;
const ua = (s, extra = {}) => mob({ userAgent: s, ...extra });
check('isMobile: Android phone', ua('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36'));
check('isMobile: Android tablet (no "Mobile" token)', ua('Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/130 Safari/537.36'));
check('isMobile: iPhone', ua('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'));
check('isMobile: iPadOS (reports a Mac, has touch)', ua('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', { maxTouchPoints: 5 }));
check('isMobile: a real Mac is not', !ua('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', { maxTouchPoints: 0 }));
check('isMobile: Windows Chrome is not', !ua('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36'));
check('isMobile: Linux Firefox is not', !ua('Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0'));
check('isMobile: a Quest headset is not (it needs the full client for VR)', !ua('Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 OculusBrowser/35.0 Chrome/130 VR Safari/537.36'));
check('isMobile: an older Quest that says Android and Mobile is not', !ua('Mozilla/5.0 (Linux; Android 10; Quest 2) AppleWebKit/537.36 OculusBrowser/23.0 SamsungBrowser/4.0 Chrome/110 Mobile VR Safari/537.36'));
check('isMobile: a Pico headset is not', !ua('Mozilla/5.0 (Linux; Android 10; Pico Neo3 Link) AppleWebKit/537.36 Chrome/105 Mobile VR Safari/537.36'));
check('isMobile: Client Hints mobile:true wins', mob({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', userAgentData: { mobile: true } }));
check('isMobile: an unknown browser is not (the cheap wrong guess)', !mob({}));

console.log('  -- the tripwire lifecycle (armed by the page itself) --');
const K = 'ew-boot-attempt:default';
check('a full boot arms the flag before any engine byte', store.has(K));
fire('pagehide', { persisted: false });
check('closing or reloading MID-LOAD is a clean exit: pagehide clears it', !store.has(K),
  'nothing was listening until arrival (the owner closed Chrome mid-load and landed in lite)');
fire('pageshow', { persisted: true });
check('a bfcache restore mid-load re-arms it', store.has(K));
fire('pagehide', { persisted: true }); g.__ewTripDisarmed = true;
fire('pageshow', { persisted: true });
check('once boot.js has disarmed for good, a restore does not re-arm', !store.has(K));
g.__ewTripDisarmed = false;
// a crash runs no handler, so the flag survives to the next visit: the page block below boots over a tripped store

console.log('  -- hardware --');
check('no 3D API at all → lite', d('', { gpuApi: false }).lite === true && d('', { gpuApi: false }).why === 'no-gpu');
check('a 2GB phone is lite (it starts there anyway: 4b)', d('', { deviceMemory: 2 }).lite === true && d('', { deviceMemory: 1 }).lite === true);
check('a 4GB desktop is allowed to TRY', desk('', { deviceMemory: 4 }).lite === false);
check('absent deviceMemory is not read as 0GB', desk('', { deviceMemory: 0 }).lite === false);

console.log('  -- saved preference --');
check('saved lite is honoured', d('', { stored: '1' }).lite === true && d('', { stored: '1' }).why === 'saved');
check('saved full is honoured on a healthy device', d('', { stored: '0' }).lite === false);
check('saved full still loses to no-GPU? no — an explicit choice outranks inference',
  d('', { stored: '0', gpuApi: false }).lite === false);
check('…but 3D that was tried and failed to start outranks it, and only a ?lite=0 link tries again', d('', { stored: '0', gpuFailed: true }).why === 'no-gpu' && desk('', { gpuFailed: true }).lite && !desk('lite=0', { gpuFailed: true }).lite);
check('?lite=1 overrides saved full', d('lite=1', { stored: '0' }).lite === true);

console.log('  -- the page itself, end to end (the call site, not just the function) --');
/** The page's inline script, run once against a stubbed browser: `search` is location.search, `nav` the navigator
 *  (a 3D-capable one unless it says otherwise), `st` localStorage, `ss` sessionStorage (optional, simulates same tab).
 *  The caller keeps `st`, so consecutive loads can share it. Returns the decision and the keys left in storage. */
const died = (agoMs = 30_000, tab = 'dead-tab') => `${tab}:${Date.now() - agoMs}`;
const runPage = ({ search = '', nav = {}, st = new Map(), ss = new Map(), navigator = { gpu: {}, ...nav }, getContext } = {}) => {
  const h = { ...g, location: { search }, navigator, document: { ...g.document, createElement: () => ({ getContext }) },
    localStorage: { getItem: (k) => (st.has(k) ? st.get(k) : null), setItem: (k, v) => st.set(k, String(v)), removeItem: (k) => st.delete(k) },
    sessionStorage: { getItem: (k) => (ss.has(k) ? ss.get(k) : null), setItem: (k, v) => ss.set(k, String(v)), removeItem: (k) => ss.delete(k) },
    setInterval: () => 1, clearInterval: () => {},
    addEventListener: () => {} };
  runInPage(src, h);
  return { lite: h.__ewLite, why: h.__ewLiteWhy, keys: [...st.keys()], disarm: h.__ewTripDisarm };
};
const boot = (nav, tripped) => runPage({ nav, st: new Map(tripped ? [['ew-boot-attempt:default', died()]] : []) });
const winUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36';
const phoneUA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36';
{ // the page spends the retry when it takes it, so a second death in a row lands in lite
  const st = new Map([['ew-boot-attempt:default', died()]]);
  const ss = new Map([['ew-tab-id', 'same-tab']]);
  const run2 = () => runPage({ nav: { userAgent: winUA, deviceMemory: 8 }, st, ss });
  const a1 = run2();
  check('page: a Windows desktop after a died boot loads FULL (retry), and spends its retry', a1.lite === false && a1.why === 'retry' && st.has('ew-boot-retried:default'), JSON.stringify(a1));
  const a2 = run2();   // that retry died too (no handler ran, same tab reloaded): the trip key is still set
  check('page: …and if the retry dies too, the next visit is lite (crash)', a2.lite === true && a2.why === 'crash', JSON.stringify(a2));
}
{ // the WebGL API without a drawing context (acceleration off) is no 3D; core.js's word that 3D didn't start lasts one load
  const nogpu = { userAgent: winUA }, gl = { getExtension: () => null };
  const dead = runPage({ navigator: nogpu, getContext: () => null }), live = runPage({ navigator: nogpu, getContext: () => gl });
  check('page: a browser that has the WebGL API but gives no context loads lite (no-gpu); one that gives a context loads full', dead.why === 'no-gpu' && live.why === 'default', JSON.stringify([dead, live]));
  const ss = new Map([['ew-no-gpu', '1']]), st = new Map([['ew-lite', '0']]);
  const told = runPage({ ss, st }), next = runPage({ ss, st });
  check("page: after 3D didn't start, this load is lite (no-gpu) over a saved 3D, and the next tries 3D again", told.why === 'no-gpu' && next.why === 'saved' && !next.lite, JSON.stringify([told, next]));
}
{ // Item 12: live second tab, stale flag from hours ago, and genuine recent crash
  const liveTab = runPage({ nav: { userAgent: winUA, deviceMemory: 8 }, st: new Map([['ew-boot-attempt:default', died(2_000, 'tab-a')]]) });
  check('page (Item 12): a live second tab still booting (< 15 s heartbeat) does not false-trip retry', liveTab.lite === false && liveTab.why === 'default', JSON.stringify(liveTab));
  const staleSt = new Map([['ew-boot-attempt:default', died(3_600_000, 'old-tab')], ['ew-boot-retried:default', String(Date.now() - 3_600_000)]]);
  const stale = runPage({ nav: { userAgent: winUA, deviceMemory: 8 }, st: staleSt });
  check('page (Item 12): a stale flag from hours/reboot ago (> 10 min) does not trip retry and clears stale retry', stale.lite === false && stale.why === 'default' && !staleSt.has('ew-boot-retried:default'), JSON.stringify({ stale, keys: [...staleSt.keys()] }));
  const genuine = runPage({ nav: { userAgent: winUA, deviceMemory: 8 }, st: new Map([['ew-boot-attempt:default', died(30_000, 'crashed-tab')]]) });
  check('page (Item 12): a genuine recent mid-boot crash (15 s..10 min untouched) still trips retry', genuine.lite === false && genuine.why === 'retry', JSON.stringify(genuine));
}
{ const r = boot({ userAgent: phoneUA, deviceMemory: 4 }, true); check('page: an Android phone after a died boot loads lite (crash)', r.lite === true && r.why === 'crash', JSON.stringify(r)); }
{ const r = boot({ userAgent: winUA, deviceMemory: 8 }, false); check('page: a healthy desktop loads full (default)', r.lite === false && r.why === 'default', JSON.stringify(r)); }

console.log('  -- the tripwire is per world: capability is a property of the (device, world) pair --');
{ // a page whose pagehide can be fired, so a clean exit is the page's own handler, not a hand-cleared key
  const visit = (world, st, nav = { userAgent: winUA, deviceMemory: 8 }, remembered) => {
    const ls = {}; const ss = new Map();
    const h = { ...g, location: { search: world ? `?world=${world}` : '' }, navigator: { gpu: {}, ...nav }, __ewWorld: remembered ? { world: remembered } : undefined,
      localStorage: { getItem: (k) => (st.has(k) ? st.get(k) : null), setItem: (k, v) => st.set(k, String(v)), removeItem: (k) => st.delete(k) },
      sessionStorage: { getItem: (k) => (ss.has(k) ? ss.get(k) : null), setItem: (k, v) => ss.set(k, String(v)), removeItem: (k) => ss.delete(k) },
      setInterval: () => 1, clearInterval: () => {},
      addEventListener: (t, f) => (ls[t] ??= []).push(f) };
    runInPage(src, h);
    return { lite: h.__ewLite, why: h.__ewLiteWhy, leave: () => (ls.pagehide ?? []).forEach((f) => f({ persisted: false })) };
  };
  const st = new Map([['ew-boot-attempt:alpha', died()]]);
  const beta = visit('beta', st);
  check('page: a different world on the same desktop is not touched by alpha\'s died boot (default, not retry)', beta.lite === false && beta.why === 'default', JSON.stringify(beta));
  check('page: …and beta\'s full boot arms its own tripwire (the flag its clean exit clears below)', st.has('ew-boot-attempt:beta'), JSON.stringify([...st]));
  const phone = visit('beta', new Map([['ew-boot-attempt:alpha', died()], ['ew-boot-retried:alpha', String(Date.now() - 30_000)]]), { userAgent: phoneUA, deviceMemory: 4 });
  check('page: …nor on a phone (phone, not crash)', phone.why === 'phone', JSON.stringify(phone));
  // alpha's died boot takes its retry (the page writes it); beta's died boot must still get one of its own
  const st2 = new Map([['ew-boot-attempt:alpha', died()], ['ew-boot-attempt:beta', died()]]);
  const alpha2 = visit('alpha', st2), beta2 = visit('beta', st2);
  check('page: alpha\'s spent retry is alpha\'s: beta\'s died boot still gets its own retry', alpha2.why === 'retry' && beta2.why === 'retry', JSON.stringify([alpha2.why, beta2.why]));
  // no ?world=: the early-socket script's remembered world (globalThis.__ewWorld) is the world the page opens
  const remembered = visit('', new Map([['ew-boot-attempt:alpha', died()]]), undefined, 'alpha');
  check('page: a bare link opening the remembered alpha finds alpha\'s died boot (retry)', remembered.why === 'retry', JSON.stringify(remembered));
  beta.leave();
  check('page: surviving beta (its clean exit) clears beta\'s flag and not alpha\'s', !st.has('ew-boot-attempt:beta') && st.has('ew-boot-attempt:alpha'), JSON.stringify([...st.keys()]));
  // Cross-tab pagehide ownership: Tab B exiting cleanly must not wipe Tab A's active boot tripwire or spent retry.
  const crossSt = new Map([['ew-boot-attempt:gamma', died(2_000, 'tab-a')], ['ew-boot-retried:gamma', String(Date.now() - 2_000)]]);
  const tabB = visit('gamma', crossSt);
  // Simulate Tab A re-stamping ownership before Tab B leaves:
  crossSt.set('ew-boot-attempt:gamma', died(1_000, 'tab-a'));
  tabB.leave();
  check('page (Item 12): Tab B pagehide does not clear Tab A\'s tripwire or spent retry',
    crossSt.has('ew-boot-attempt:gamma') && crossSt.has('ew-boot-retried:gamma'), JSON.stringify([...crossSt.keys()]));
}

console.log('  -- a renderer is never lite (rule 0; 2026-10-24, the roaming renderers) --');
// The /screenshot renderers' watchdog kills them by design, and a kill runs no pagehide: the tripwire read every kill as a
// device that cannot, two in a row landed four of five roamers in lite, and a lite roamer answered every screenshot in
// the world it was sent to "this client has no renderer".
const macUA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 HeadlessChrome/141 Safari/537.36';
check('a renderer is full on a desktop', desk('renderer').lite === false && desk('renderer').why === 'renderer');
check('a renderer whose last boot AND its retry died is still full (the watchdog\'s kills)',
  desk('renderer&world=roam-lobby-1', { lastBootDied: true, retried: true }).lite === false
    && desk('renderer&world=roam-lobby-1', { lastBootDied: true, retried: true }).why === 'renderer');
check('a renderer outranks an explicit ?lite=1', desk('renderer&lite=1').lite === false);
check('a renderer outranks a saved lite preference', desk('renderer', { stored: '1' }).lite === false);
check('a renderer is full even where a phone would start lite', d('renderer').lite === false);
check('a roaming renderer (?renderer&roam) with a tripped flag and a spent retry is full', desk('renderer&roam', { lastBootDied: true, retried: true }).lite === false && desk('renderer&roam', { lastBootDied: true, retried: true }).why === 'renderer');
check('?spectate is not a renderer: a died boot still counts for it', desk('spectate', { lastBootDied: true, retried: true }).lite === true);
/** The page itself at a given URL, from the given storage. */
const bootAt = (search, nav, seed = []) => runPage({ search, nav, st: new Map(seed) });
{
  const tripped = [['ew-boot-attempt:roam-lobby-1', died()], ['ew-boot-retried:roam-lobby-1', String(Date.now() - 30_000)]];
  const r = bootAt('?world=roam-lobby-1&renderer&roam&name=mac-gpu-roam-roam-lobby-1', { userAgent: macUA, deviceMemory: 8 }, tripped);
  check('page: a roaming renderer with a tripped flag AND a spent retry loads full', r.lite === false && r.why === 'renderer', JSON.stringify(r));
  const fresh = bootAt('?world=roam-lobby-1&renderer&roam', { userAgent: macUA, deviceMemory: 8 });
  check('page: a renderer arms no tripwire (its watchdog\'s kill would leave the flag behind)', fresh.keys.length === 0, JSON.stringify(fresh));
  const person = bootAt('?world=roam-lobby-1', { userAgent: macUA, deviceMemory: 8 });
  check('page: …while a person in the same world still arms it', person.keys.includes('ew-boot-attempt:roam-lobby-1'), JSON.stringify(person));
}

console.log(`\n${S.fail === 0 ? 'PASS' : 'FAIL'} — ${S.pass} ok, ${S.fail} failed`);
process.exit(S.fail === 0 ? 0 : 1);

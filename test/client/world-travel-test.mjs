import { suite } from '../gate/suite.ts';
import { createWorldTravel, initWorldTravel, worldUrl, worldTitle, accessRefusalMessage, popstateTarget } from '../../client/lib/world-travel.js';

const { check, done } = suite('world-travel');

function makeHarness(overrides = {}) {
  const log = [];
  const pushed = [];
  const replaced = [];
  const notices = [];
  const reconnected = [];
  const fetchCalls = [];
  let world = overrides.world ?? 'alpha';
  let joined = overrides.joined ?? true;
  let title = '';
  let lastSpawn = undefined;

  const deps = {
    getWorld: () => world,
    setWorld: (w) => { world = w; },
    isJoined: () => joined,
    isAuthed: () => overrides.authed ?? false,
    getToken: () => overrides.token ?? 'tok123',
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      if (overrides.fetch) return overrides.fetch(url, init);
      return { ok: true, status: 200, json: async () => ({ world: 'beta', exists: true, you: 'enter' }) };
    },
    history: {
      pushState: (s, _t, u) => pushed.push({ s, u }),
      replaceState: (s, _t, u) => replaced.push({ s, u }),
    },
    worldUrl: (w) => worldUrl(w, { href: `https://example.test/?world=${encodeURIComponent(world)}&name=ty` }),
    setTitle: (t) => { title = t; },
    worldAboutName: () => overrides.aboutName ?? null,
    joinWorld: async (w, opts) => {
      log.push(`join:${w}:${opts?.skipRestore ? 'spawn' : 'restore'}`);
      if (overrides.joinWorld) return overrides.joinWorld(w, opts);
      joined = true;
      return { ok: true, world: w };
    },
    reconnect: (w) => { world = w; reconnected.push(w); log.push(`reconnect:${w}`); },
    closeVoice: async () => { log.push('closeVoice'); },
    dismount: () => { log.push('dismount'); },
    releaseHolds: () => { log.push('releaseHolds'); },
    clearEdit: () => { log.push('clearEdit'); },
    clearReach: () => { log.push('clearReach'); },
    prepareSpawn: (s) => { lastSpawn = s; log.push(`spawn:${s ?? ''}`); },
    afterArrival: (info) => { log.push(`arrived:${info.to}`); overrides.afterArrival?.(info); },
    notify: (msg, kind) => notices.push({ msg, kind }),
  };

  const wt = createWorldTravel(deps);
  return { wt, log, pushed, replaced, notices, reconnected, fetchCalls, getWorld: () => world, getTitle: () => title, getLastSpawn: () => lastSpawn };
}

{
  const h = makeHarness();
  const r = await h.wt.travelTo('../bad world!');
  check('invalid world name is refused before /access or departure', !r.ok && r.reason === 'invalid-name' && h.fetchCalls.length === 0 && h.log.length === 0);
}

{
  const h = makeHarness({
    fetch: async () => ({ ok: false, status: 404, json: async () => ({ error: 'No accessible world named "secret".' }) }),
  });
  const r = await h.wt.travelTo('secret');
  check('refused /access stays put without releasing anything', !r.ok && h.log.length === 0 && h.getWorld() === 'alpha' && h.pushed.length === 0);
  check('refused /access reports the server reason', /secret/.test(r.message) && h.notices.length === 1);
}

{
  const hGuest = makeHarness({ authed: false, token: 'join-k' });
  await hGuest.wt.travelTo('beta');
  check('guest /access passes guest=1 and Bearer token', hGuest.fetchCalls[0].url === '/access?world=beta&guest=1' && hGuest.fetchCalls[0].init.headers.authorization === 'Bearer join-k');

  const hAuth = makeHarness({ authed: true, token: '' });
  await hAuth.wt.travelTo('beta');
  check('signed-in /access omits guest=1', hAuth.fetchCalls[0].url === '/access?world=beta');
}

{
  const h = makeHarness({ aboutName: 'Beta Plaza' });
  const r = await h.wt.travelTo('beta', { spawn: 'north-gate' });
  check('successful travel cleans voice/seat/holds/edit/reach without emptying world before join, and skips restore when spawn is named',
    r.ok
    && h.log.slice(0, 7).join(',') === 'closeVoice,dismount,releaseHolds,clearEdit,clearReach,spawn:north-gate,join:beta:spawn');
  check('successful travel updates address bar via pushState and preserves other params',
    h.pushed.length === 1 && h.pushed[0].u === 'https://example.test/?world=beta&name=ty' && h.pushed[0].s.world === 'beta');
  check('successful travel updates document title', h.getTitle() === worldTitle('beta', 'Beta Plaza'));
}

{
  const h = makeHarness();
  const r = await h.wt.travelTo('beta');
  check('travel without explicit spawn allows saved pose restore (skipRestore: false)',
    r.ok && h.log.includes('join:beta:restore'));
}

{
  const h = makeHarness();
  const r = await h.wt.travelTo('beta', { pushHistory: false });
  check('popstate travel (pushHistory: false) does not push history', r.ok && h.pushed.length === 0);
}

{
  const h = makeHarness({
    aboutName: 'Alpha Home',
    fetch: async () => ({ ok: false, status: 403, json: async () => ({ you: 'no', why: 'closed tonight' }) }),
  });
  const r = await h.wt.travelTo('beta', { pushHistory: false });
  check('popstate travel refused by /access restores address bar and title to current world via replaceState',
    !r.ok && h.replaced.length === 1 && /world=alpha/.test(h.replaced[0].u) && h.getTitle() === worldTitle('alpha', 'Alpha Home'));
}

{
  const h = makeHarness({
    joinWorld: async (w) => (w === 'beta' ? { ok: false, code: 4005, reason: 'full', text: '"beta" is full', refused: true } : { ok: true, world: w }),
  });
  const r = await h.wt.travelTo('beta');
  check('destination join refusal rolls back to origin without calling resetWorld or forcing spawn',
    !r.ok && r.rolledBackTo === 'alpha' && h.getWorld() === 'alpha' && !h.log.includes('resetWorld') && h.log.includes('join:alpha:restore'));
  check('rollback updates URL via replaceState (never pushes failed destination) and shows one status sentence',
    h.pushed.length === 0 && h.replaced.length === 1 && /world=alpha/.test(h.replaced[0].u) && h.notices.length === 1 && /returned to "alpha"/.test(h.notices[0].msg));
}

{
  const h = makeHarness({
    joinWorld: async (w) => (w === 'commons' ? { ok: true, world: 'commons' } : { ok: false, code: 4005, reason: 'world-unavailable', text: `No accessible world named "${w}"`, refused: true }),
  });
  const r = await h.wt.travelTo('beta');
  check('if origin is also gone on rollback, falls back to commons', !r.ok && r.rolledBackTo === 'commons' && h.getWorld() === 'commons' && /returned to "commons"/.test(h.notices[0].msg));
}

{
  const h = makeHarness({
    joinWorld: async () => ({ ok: false, code: 1006, reason: '1006', text: 'Connection dropped', refused: false }),
  });
  const r = await h.wt.travelTo('beta');
  check('mid-trip disconnect hands off to ordinary reconnect on origin without falling through to commons',
    !r.ok && h.getWorld() === 'alpha' && h.reconnected.join(',') === 'alpha' && !h.log.some((e) => e.includes('commons')));
}

{
  const h = makeHarness({
    joinWorld: async () => ({ ok: false, code: 4005, reason: 'world-unavailable', text: 'unavailable', refused: true }),
  });
  const r = await h.wt.travelTo('beta');
  check('when destination, origin, and commons all fail, hands off to reconnect on origin instead of stranding offline',
    !r.ok && h.getWorld() === 'alpha' && h.reconnected.join(',') === 'alpha');
}

check('popstate back to plain / (no ?world=, null state) resolves to initialWorld',
  popstateTarget(null, '', 'alpha') === 'alpha'
  && popstateTarget({ world: 'gamma' }, '', 'alpha') === 'gamma'
  && popstateTarget(null, '?world=beta', 'alpha') === 'beta');

{
  let bootReplaced = 0;
  initWorldTravel({ history: { replaceState: () => { bootReplaced++; }, pushState: () => {} } });
  check('initWorldTravel does not write ?world= into history on boot', bootReplaced === 0);
}

{
  let releaseFirst, markFirstStarted;
  const firstStarted = new Promise((res) => { markFirstStarted = res; });
  let resolveSecond;
  const secondDone = new Promise((res) => { resolveSecond = res; });
  let joins = 0;
  const h = makeHarness({
    joinWorld: (w) => {
      joins++;
      if (joins === 1) {
        return new Promise((res) => {
          releaseFirst = () => res({ ok: true, world: w });
          markFirstStarted();
        });
      }
      return Promise.resolve({ ok: true, world: w });
    },
    afterArrival: (info) => { if (info.to === 'gamma') resolveSecond(info); },
  });
  const p1 = h.wt.travelTo('beta');
  await firstStarted;
  const rBusy = await h.wt.travelTo('delta');
  const rPop = await h.wt.travelTo('gamma', { pushHistory: false });
  releaseFirst();
  const r1 = await p1;
  await secondDone;
  check('explicit travelTo while one is in flight is refused as busy', r1.ok && !rBusy.ok && rBusy.reason === 'busy');
  check('popstate mid-trip does not overwrite history via replaceState and follows through to the latest target once the first trip finishes',
    !rPop.ok && h.replaced.length === 0 && h.getWorld() === 'gamma');
}

{
  const savedLoc = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const savedHist = globalThis.history;
  const savedWin = globalThis.window;
  const savedDoc = globalThis.document;
  const savedFetch = globalThis.fetch;
  const listeners = [];
  const stack = [{ state: null, url: 'http://x/' }];
  let at = 0;
  Object.defineProperty(globalThis, 'location', { configurable: true, get: () => new URL(stack[at].url) });
  const fire = () => { for (const f of listeners) f({ state: stack[at].state }); };
  globalThis.history = {
    get state() { return stack[at].state; },
    pushState(s, _, u) { stack.length = at + 1; stack.push({ state: s, url: String(u) }); at++; },
    replaceState(s, _, u) { stack[at] = { state: s, url: String(u) }; },
  };
  globalThis.window = { addEventListener: (t, f) => { if (t === 'popstate') listeners.push(f); } };
  globalThis.document = { title: '' };
  const back = () => { if (at > 0) { at--; fire(); } };
  const forward = () => { if (at < stack.length - 1) { at++; fire(); } };
  const defer = () => { let res; const p = new Promise((r) => { res = r; }); return { p, res }; };
  const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  let fetchGate = null;
  let deny = null;
  globalThis.fetch = async (u) => {
    if (fetchGate) { const g = fetchGate; fetchGate = null; await g.p; }
    const w = new URL(u, 'http://x').searchParams.get('world');
    return new Response(JSON.stringify({ you: w === deny ? 'no' : 'enter' }), { status: w === deny ? 403 : 200 });
  };
  const { CONFIG } = await import('../../client/lib/base.js');
  const prevWorld = CONFIG.world;
  CONFIG.world = 'z0';
  const { travelTo: liveTravel } = await import('../../client/lib/world-travel.js');
  initWorldTravel({ isJoined: () => true, joinWorld: async (w) => { CONFIG.world = w; return { ok: true }; } });
  await liveTravel('z1');
  const g1 = defer();
  fetchGate = g1;
  back();
  forward();
  g1.res();
  await flush();
  const bfEarlyOk = CONFIG.world === 'z1' && new URLSearchParams(location.search).get('world') === 'z1';
  await liveTravel('z2');
  deny = 'z1';
  const g2 = defer();
  fetchGate = g2;
  back();
  back();
  g2.res();
  await flush();
  const doubleBackRefusedOk = CONFIG.world === 'z0' && (new URLSearchParams(location.search).get('world') ?? 'z0') === 'z0';
  CONFIG.world = prevWorld;
  if (savedLoc) Object.defineProperty(globalThis, 'location', savedLoc);
  globalThis.history = savedHist;
  globalThis.window = savedWin;
  globalThis.document = savedDoc;
  globalThis.fetch = savedFetch;
  check('early Back then Forward while /access is in flight settles on the latest address', bfEarlyOk);
  check('early double Back where middle world refuses /access does not overwrite history and lands on final target', doubleBackRefusedOk);
}

check('accessRefusalMessage handles watch-only cleanly', /watch/.test(accessRefusalMessage('gallery', 200, { you: 'watch' })));

done();

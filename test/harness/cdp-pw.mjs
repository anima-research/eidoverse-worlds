// cdp-pw: the slice of playwright's Page the browser probes use, over raw CDP on the runtime's own WebSocket (chrome.ts
// says why the gate never runs playwright). One Chromium per launch; each page() is its own browser context.
// gate: launches a browser
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { findChrome, chromeArgs, evaluateHeld, reapAtExit } from '../gate/chrome.ts';
import { killChild } from '../gate/proc-group.ts';
import { until, tryUntil, pause, WAIT_SCALE } from '../gate/wait.ts';
import { flakyLine } from '../gate/suite.ts';
import { gpuDeath } from './gpu-noise.ts';

const KEYS = {
  Enter: [13, 'Enter', '\r'], Escape: [27, 'Escape'], Tab: [9, 'Tab'], Backspace: [8, 'Backspace'], Delete: [46, 'Delete'],
  Space: [32, 'Space', ' '], ' ': [32, 'Space', ' '], ArrowUp: [38, 'ArrowUp'], ArrowDown: [40, 'ArrowDown'], ArrowLeft: [37, 'ArrowLeft'],
  ArrowRight: [39, 'ArrowRight'], Home: [36, 'Home'], End: [35, 'End'], PageUp: [33, 'PageUp'], PageDown: [34, 'PageDown'],
  Shift: [16, 'ShiftLeft'], Control: [17, 'ControlLeft'], Alt: [18, 'AltLeft'], Meta: [91, 'MetaLeft'],
};
const MOD = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
// No key event sends nativeVirtualKeyCode, as Puppeteer and Playwright never do: Chrome derives it from `code`. The VK
// codes here are Windows', and macOS reads that field as a Mac key code (kVK_*), where VK 87 (W) is the keypad's 5 and
// VK 13 (Enter) is W: Chrome for Testing there then floods the page with keydowns of a key nobody released, until it
// navigates (#359's xr-confirm on macos-latest: one KeyW press typed "wwww…" into every field after it, CI 45283313249
// 45523929491 45632526876). Even a correct Mac code has given trouble elsewhere, so it is left out on every host.
/** Input.dispatchKeyEvent's params for key `d` ({ key, code, vk, text }) with modifier bits `mods`: the one builder */
export function keyParams(type, d, mods = 0) {
  return { type, key: d.key, code: d.code, windowsVirtualKeyCode: d.vk, modifiers: mods,
    ...(type === 'keyDown' && d.text && !(mods & ~MOD.Shift) ? { text: d.text } : {}) };
}
function keyDef(k) {
  if (KEYS[k]) { const [code, c, text] = KEYS[k]; return { key: k === 'Space' ? ' ' : k, code: c, vk: code, text }; }
  if (/^F\d+$/.test(k)) return { key: k, code: k, vk: 111 + Number(k.slice(1)) };
  if (k.length === 1) {
    const up = k.toUpperCase();
    const code = /[a-z]/i.test(k) ? `Key${up}` : /\d/.test(k) ? `Digit${k}` : '';
    return { key: k, code, vk: /[a-z\d]/i.test(k) ? up.charCodeAt(0) : k.charCodeAt(0), text: k };
  }
  // playwright's code names: KeyA-KeyZ and Digit0-Digit9 type their character, as a press of 'a' or '7' does
  const named = /^Key([A-Z])$/.exec(k) ?? /^Digit(\d)$/.exec(k);
  if (named) return { key: named[1].toLowerCase(), code: k, vk: named[1].charCodeAt(0), text: named[1].toLowerCase() };
  return { key: k, code: k, vk: 0 };
}
// playwright's console text (crExecutionContext renderPreview): an object or array prints its preview, null and undefined their names
const renderArg = (o) => o.type === 'undefined' ? 'undefined' : 'value' in o ? String(o.value) : o.unserializableValue ? String(o.unserializableValue)
  : o.description === 'Object' && o.preview ? `{${o.preview.properties.map((p) => `${p.name}: ${p.value}`).join(', ')}}`
  : o.subtype === 'array' && o.preview ? `[${o.preview.properties.filter((p) => +p.name >= 0).map((p) => p.value).join(', ')}]` : o.description;
const fnSource = (fn, arg) => typeof fn === 'function' ? `(${fn})(${arg === undefined ? '' : JSON.stringify(arg)})` : String(fn);
// playwright's timeouts: 0 is no timeout at all (review #375 9), not a deadline already past
const pwMs = (t, d = 30_000) => t === 0 ? Infinity : t ?? d;
// a CDP RemoteObject's value: -0, NaN, ±Infinity and bigints come as unserializableValue, not value (review #375 10)
const valueOf = (ro) => 'value' in ro ? ro.value : ro.unserializableValue === undefined ? undefined
  : ro.unserializableValue.endsWith('n') ? BigInt(ro.unserializableValue.slice(0, -1)) : Number(ro.unserializableValue);
// a route's pattern as playwright reads it: a glob (** anything, * no slash), a RegExp, or a predicate on the URL
const urlMatcher = (pattern) => typeof pattern === 'function' ? (u) => pattern(new URL(u))
  : typeof pattern === 'string' ? ((re) => (u) => re.test(u))(new RegExp('^' + pattern.split('**').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '[^/]*')).join('.*') + '$')) : (u) => pattern.test(u);
// where an action aims, run in the page with `this` the element, once it is scrolled into view: the centre of its box
// clipped to the viewport (a fixed element taller than the window is aimed at its visible part, as playwright clips its
// quads; review #375 6), or false while it is invisible. `mode` is playwright's three cases:
//   'hit'   click/hover/tap: …and false until the element on top there is it or inside it (the hit-target check)
//   'force' the same with {force}: no hit check, and 'outside' when no part is in the viewport (the caller throws, as
//           playwright's NonRecoverableDOMError "Element is outside of the viewport"; a click there would land nowhere)
//   'focus' focus/fill/press/type: visible is enough, in the viewport or not (playwright has no viewport rule for them)
// One evaluation: the point checked is the point returned (review #375 8)
const AIM = function (mode) {
  const r0 = this.getBoundingClientRect(); if (!(r0.width > 0 && r0.height > 0 && getComputedStyle(this).visibility !== 'hidden')) return false;
  this.scrollIntoView({ block: 'center', inline: 'center' });
  const r = this.getBoundingClientRect(), L = Math.max(r.left, 0), R = Math.min(r.right, innerWidth), T = Math.max(r.top, 0), B = Math.min(r.bottom, innerHeight);
  const inView = R > L && B > T;
  if (mode === 'focus') return inView ? { x: (L + R) / 2, y: (T + B) / 2 } : { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  if (!inView) return mode === 'force' ? 'outside' : false;
  const x = (L + R) / 2, y = (T + B) / 2; if (mode === 'force') return { x, y };
  const h = document.elementFromPoint(x, y); return !!h && this.contains(h) ? { x, y } : false;
};

/** A browser-level CDP connection with flat sessions: send(method, params, sessionId, timeoutMs?), listen(fn).
 *  When `callMs > 0` (or per-call `timeoutMs > 0`), each call is bounded so a wedged page fails naming the method;
 *  default `callMs = 0` applies no per-call timeout (probes manage their own deadlines). */
function cdpClient(ws, callMs = 0) {
  let id = 0, answered = 0, last = performance.now(); const waiting = new Map(), listeners = new Set();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.id !== undefined && waiting.has(m.id)) {
      const w = waiting.get(m.id); waiting.delete(m.id); if (w.timer) clearTimeout(w.timer); answered++; last = performance.now();
      m.error ? w.rej(new Error(`${w.method}: ${m.error.message}`)) : w.res(m.result);
      return;
    }
    for (const f of listeners) f(m);
  });
  ws.addEventListener('close', () => { for (const w of waiting.values()) { if (w.timer) clearTimeout(w.timer); w.rej(new Error(`${w.method}: browser connection closed`)); } waiting.clear(); });
  return {
    send(method, params = {}, sessionId, timeoutMs = callMs) {
      if (ws.readyState >= 2) return Promise.reject(new Error(`${method}: browser connection closed`));
      const myId = ++id;
      return new Promise((res, rej) => {
        const timer = timeoutMs > 0 && Number.isFinite(timeoutMs)
          ? setTimeout(() => { if (waiting.delete(myId)) rej(new Error(`${method}: timed out`)); }, timeoutMs)
          : null;
        waiting.set(myId, { res, rej, method, timer, params, t: performance.now() });
        try { ws.send(JSON.stringify({ id: myId, method, params, ...(sessionId ? { sessionId } : {}) })); }
        catch (e) { waiting.delete(myId); if (timer) clearTimeout(timer); rej(e); }
      });
    },
    listen(f) { listeners.add(f); return () => listeners.delete(f); },
    /** where the suite is with the browser: how many calls were answered, and the oldest still open */
    doing() {
      const w = waiting.values().next().value, s = (t) => ((performance.now() - t) / 1000).toFixed(0);
      if (!w) return `${answered} calls answered, none open for ${s(last)} s`;
      const js = String(w.params?.expression ?? w.params?.url ?? '').replace(/^.*?\(0, eval\)\("/, '').replace(/"\); if \(v instanceof Promise[^]*$/, '').replace(/(?:\\n|\s)+/g, ' ').slice(0, 140);   // evaluateHeld's wrapper off
      return `${answered} calls answered, waiting ${s(w.t)} s for ${w.method}${js ? ` ${js}` : ''}`;
    },
  };
}

/** Launch a fresh Chromium (`exe`, else findChrome) driven over raw CDP. Every `page()` runs in its own BrowserContext
 *  (`disposeOnDetach: true`), explicitly disposed on `pg.close()`, and `close()` tears down the browser and profile.
 *  Every `sayMs` it writes one line saying where the suite is: the gate prints a killed suite's last lines, and a slow
 *  suite and a stuck one otherwise look the same there (both silent).
 *  A browser counts as launched once its first blank page has answered. On macos-latest one sometimes stops there: it took
 *  7 calls and never answered the 8th, nor anything after it (CI 52036024561 and 52181530864). No page of ours
 *  is loaded yet, so that is a launch that failed: it is said in a FLAKY line (the gate counts those) and started afresh
 *  once. A second one that stops fails the suite. `firstMs`: the first one's deadline (a healthy page takes 0.06-0.13 s on two
 *  starved cores); the second has three times that. */
export async function connectBrowser({ firstMs = 20_000, ...opts } = {}) {
  try { return await launchOnce(opts, firstMs); }
  catch (e) {
    if (!e?.wedged) throw e;
    console.log(flakyLine('browser-launch', `${e.message}; started afresh`, 2));
    return await launchOnce({ ...opts, again: true }, firstMs * 3);
  }
}
async function launchOnce({ args = [], exe = null, headed = false, logFiles = null, callMs = 0, sayMs = 30_000, again = false }, firstMs) {
  const bin = exe || findChrome();
  if (!bin) throw new Error("no Chromium to launch: set CHROME, or install playwright's (bun node_modules/playwright/cli.js install chromium)");
  const port = await new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-pw-'));
  const errFile = logFiles?.err ?? path.join(profile, 'stderr.log');
  const stdio = ['ignore', logFiles ? fs.openSync(logFiles.out, again ? 'a' : 'w') : 'ignore', fs.openSync(errFile, again ? 'a' : 'w')];
  const child = spawn(bin, [...chromeArgs({ headed, port, profile, extra: args }), 'about:blank'], { stdio, windowsHide: true });
  if (logFiles) fs.closeSync(stdio[1]); fs.closeSync(stdio[2]);
  const unreap = reapAtExit(child, profile);
  let doing = () => 'waiting for Chromium to answer on its debugging port'; const t0 = performance.now();
  const saying = setInterval(() => console.error(`[browser] ${((performance.now() - t0) / 1000).toFixed(0)} s since launch: ${doing()}`), sayMs); saying.unref();
  const killFresh = async () => {
    clearInterval(saying);
    await until('Chrome exits', () => child.exitCode !== null || child.signalCode !== null, { ms: 5000 }).catch(() => {});
    killChild(child);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* locked: goes with the scratch dir */ }
    unreap();   // last: a process that exits during the wait above is still reaped
  };
  let exitWhy = null;
  const info = await until('Chromium answers /json/version', async () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      exitWhy = `browser exited ${child.exitCode ?? child.signalCode} before readiness`;
      return true;
    }
    try { return await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { return null; }
  }, { ms: 60_000 }).catch((e) => { exitWhy = e.message; return null; });
  if (exitWhy || !info?.webSocketDebuggerUrl) {
    let err = '';
    if (logFiles?.err) try { err = fs.readFileSync(logFiles.err, 'utf8').trim().split('\n').filter((l) => !/^\s*(#\d+ 0x|r\d+:|[a-z]{2,3}: )/.test(l)).slice(0, 8).join(' | '); } catch {}
    await killFresh();
    throw new Error(`${exitWhy || `no browser debugging endpoint on :${port}`}${err ? ` (browser said: ${err.slice(0, 900)})` : ''}`);
  }
  let ws = null;
  try {
    ws = new WebSocket(info.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', () => res()); ws.addEventListener('error', () => rej(new Error("the browser's debugging socket didn't open"))); });
  } catch (e) {
    try { ws?.close(); } catch {}
    await killFresh();
    throw e;
  }
  const C = cdpClient(ws, callMs); doing = C.doing;
  const cspViolations = [];
  const disposeContext = async (browserContextId) => {
    if (!browserContextId) return;
    try { await C.send('Target.disposeBrowserContext', { browserContextId }); } catch { /* already disposed */ }
  };
  let closed = false;
  const close = async () => {
    if (closed) return; closed = true;
    try { const died = gpuDeath(fs.readFileSync(errFile, 'utf8')); if (died) console.log(died); } catch { /* no log to read */ }
    C.send('Browser.close').catch(() => { /* it closes the socket as it goes */ });
    await killFresh();
  };
  const blank = async (send) => {
    const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true });
    try {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
      return { browserContextId, targetId, sessionId: (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId };
    } catch (e) { void disposeContext(browserContextId); throw e; }
  };
  // the first page, through the calls every page starts with (makePage _init), against one deadline; the first page() asked for gets it
  let first = null;
  const t1 = performance.now(), firstBy = t1 + firstMs * WAIT_SCALE;
  const soon = (m, p, sid) => C.send(m, p, sid, Math.max(1, firstBy - performance.now()));
  try {
    first = await blank(soon);
    for (const m of ['Runtime.enable', 'Page.enable', 'Log.enable', 'Network.enable']) await soon(m, {}, first.sessionId);
    await soon('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false }, first.sessionId);
  } catch (e) {
    closed = true; killChild(child); try { ws.close(); } catch {} await killFresh();
    throw Object.assign(new Error(`the browser stopped answering before any page was loaded (${e.message}, ${((performance.now() - t1) / 1000).toFixed(1)} s after its first call)`), { wedged: /timed out$/.test(e.message) });   // one that died is not started again: a crash is to be seen
  }
  const page = async ({ initScripts = [], permissions = [], viewport = null, touch = false, mobile = false, deviceScaleFactor = 1, userAgent = null, ctxRoutes = [] } = {}) => {
    const mine = first; first = null;
    const { browserContextId, targetId, sessionId } = mine ?? await blank(C.send);
    try {
      const pg = makePage(C, sessionId, { targetId, browserContextId, metrics: { mobile, deviceScaleFactor }, ctxRoutes, disposeContext, cspViolations });
      await pg._init({ initScripts, permissions, viewport, touch, userAgent });
      return pg;
    } catch (e) {
      await disposeContext(browserContextId);
      throw e;
    }
  };
  // playwright's context: init scripts collected, then applied to each page it opens
  const newContext = async ({ viewport = null, permissions = [], hasTouch = false, isMobile = false, deviceScaleFactor = 1, userAgent = null } = {}) => {
    // …and its routes: one list its pages read at each request, after their own (playwright's precedence; review #375 4), so
    // a route added or removed reaches every open page at once and no page holds a copy to race over (review #375 12)
    const inits = [], pages = new Set(), routes = [];
    // a page closed meanwhile is gone from the set, and one that fails can't keep the others from the change (review #375 13)
    const sync = async () => { for (const p of [...pages]) await p._syncFetch().catch(() => {}); };
    return {
      addInitScript: async (fn, arg) => { inits.push([fn, arg]); },
      route: async (pattern, handler) => { routes.unshift({ pattern, test: urlMatcher(pattern), handler }); await sync(); },
      unroute: async (pattern, handler) => { for (let i = routes.length - 1; i >= 0; i--) if (routes[i].pattern === pattern && (!handler || routes[i].handler === handler)) routes.splice(i, 1); await sync(); },
      newPage: async () => { const p = await page({ viewport, permissions, touch: hasTouch, mobile: isMobile, deviceScaleFactor, userAgent, initScripts: inits, ctxRoutes: routes });
        pages.add(p); const pClose = p.close; p.close = async () => { pages.delete(p); await pClose(); }; return p; },
      close: async () => { for (const p of [...pages]) await p.close(); },
    };
  };
  return { page, newContext, newPage: () => page(), close, cspViolations, port, pid: child.pid ?? null, profile };
}
export const launchCdp = connectBrowser;

function makePage(C, S, { targetId, browserContextId, metrics, ctxRoutes = [], disposeContext = async () => {}, cspViolations = null }) {
  // `_sent` (tests only): the last 64 key events this page sent, as sent, whichever path built them (keyboard or cdp)
  const sentKeys = [];
  const send = (m, p, timeoutMs) => { if (m === 'Input.dispatchKeyEvent') { sentKeys.push(p); if (sentKeys.length > 64) sentKeys.shift(); } return C.send(m, p, S, timeoutMs); };
  const handlers = { console: new Set(), pageerror: new Set(), dialog: new Set(), request: new Set(), requestfinished: new Set(), requestfailed: new Set(), framenavigated: new Set() };
  const routes = [], reqs = new Map(), pageCsp = [];
  let size = { width: 1280, height: 720 };
  C.listen((m) => {
    if (m.sessionId !== S) return;
    const p = m.params;
    if (m.method === 'Runtime.consoleAPICalled') {
      const text = p.args.map(renderArg).join(' '); const type = p.type === 'warning' ? 'warning' : p.type;
      // playwright's ConsoleMessage has location() too: a probe that reads it on an error crashed here (xr-lifecycle, CI 42190828916)
      const at = p.stackTrace?.callFrames?.[0], location = { url: at?.url ?? '', lineNumber: at?.lineNumber ?? 0, columnNumber: at?.columnNumber ?? 0 };
      for (const f of handlers.console) f({ type: () => type, text: () => text, location: () => location });
    }
    else if (m.method === 'Runtime.exceptionThrown') { const d = p.exceptionDetails; const e = new Error(d?.exception?.description ?? d?.text ?? 'page error'); for (const f of handlers.pageerror) f(e); }
    else if (m.method === 'Log.entryAdded' && /Content Security Policy/i.test(String(p?.entry?.text ?? ''))) {
      const text = String(p.entry.text).slice(0, 300);
      pageCsp.push(text);
      if (cspViolations) cspViolations.push(text);
    }
    else if (m.method === 'Page.javascriptDialogOpening') {
      const dialog = { message: () => p.message, type: () => p.type, accept: (t) => send('Page.handleJavaScriptDialog', { accept: true, ...(t !== undefined ? { promptText: t } : {}) }), dismiss: () => send('Page.handleJavaScriptDialog', { accept: false }) };
      if (handlers.dialog.size) for (const f of handlers.dialog) f(dialog); else void dialog.dismiss();
    }
    else if (m.method === 'Network.requestWillBeSent') { const r = { url: () => p.request.url, method: () => p.request.method, postData: () => p.request.postData ?? null, headers: () => Object.fromEntries(Object.entries(p.request.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])), resourceType: () => String(p.type ?? 'other').toLowerCase(), failure: () => null }; const prev = p.redirectResponse ? reqs.get(p.requestId) : null; if (prev) for (const f of handlers.requestfinished) f(prev); reqs.set(p.requestId, r); for (const f of handlers.request) f(r); }   // a redirect finishes its hop (playwright's shape)
    // the same request object the 'request' handlers saw (playwright's identity: a probe's Map/Set of requests matches it)
    else if (m.method === 'Network.loadingFinished') { const r = reqs.get(p.requestId) ?? { url: () => '', resourceType: () => 'other', failure: () => null }; reqs.delete(p.requestId); for (const f of handlers.requestfinished) f(r); }
    else if (m.method === 'Network.loadingFailed') { const r = reqs.get(p.requestId) ?? { url: () => '', resourceType: () => 'other', failure: () => null }; reqs.delete(p.requestId); r.failure = () => ({ errorText: p.errorText }); for (const f of handlers.requestfailed) f(r); }
    else if (m.method === 'Page.frameNavigated' && !p.frame.parentId) { for (const f of handlers.framenavigated) f({ url: () => p.frame.url }); }
    else if (m.method === 'Fetch.requestPaused' && (routes.length || ctxRoutes.length)) {
      const url = p.request.url, done = { v: false };
      const route = {
        // headers() as playwright's: lower-cased names (library-badge-probe reads the rebuild's Authorization off it)
        request: () => ({ url: () => url, method: () => p.request.method, headers: () => Object.fromEntries(Object.entries(p.request.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])) }),
        fulfill: ({ status = 200, body = '', contentType = 'text/plain', headers = {} } = {}) => { done.v = true; const b = Buffer.isBuffer(body) ? body : Buffer.from(body); return send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: status, responseHeaders: [{ name: 'content-type', value: contentType }, ...Object.entries(headers).map(([name, value]) => ({ name, value: String(value) }))], body: b.toString('base64') }); },
        continue: () => { done.v = true; return send('Fetch.continueRequest', { requestId: p.requestId }); },
        abort: () => { done.v = true; return send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'Failed' }); },
      };
      // the latest-registered match first, the page's own before its context's (playwright's order)
      const h = routes.find((r) => r.test(url)) ?? ctxRoutes.find((r) => r.test(url));
      if (h) Promise.resolve(h.handler(route)).catch(() => {}); else void route.continue();
    }
  });
  // as playwright does: an evaluation cut off by a navigation (the client reloading itself) runs again in the new document
  const LOST = /Inspected target navigated or closed|Execution context was destroyed|Cannot find context/;
  const evaluateOnce = async (fn, arg, byValue = true, timeoutMs) => {
    const params = { expression: fnSource(fn, arg), userGesture: true };
    // by value, the promise is held while it settles (chrome.ts evaluateHeld); a handle keeps the plain call
    const r = byValue ? await evaluateHeld(send, params, timeoutMs) : await send('Runtime.evaluate', { ...params, awaitPromise: true, returnByValue: false }, timeoutMs);
    if (r.exceptionDetails) throw new Error(`evaluate: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return byValue ? valueOf(r.result) : r.result;
  };
  const evaluate = async (fn, arg, byValue = true, timeoutMs) => {
    let out, err = null, lost = null;
    const done = await tryUntil('an evaluation outlives a navigation', async () => {
      try { out = await evaluateOnce(fn, arg, byValue, timeoutMs); return true; } catch (e) { if (LOST.test(String(e?.message))) { lost = e; return false; } err = e; return true; }
    }, { ms: 30_000, step: 100 });
    if (err) throw err;
    if (!done) throw lost;
    return out;
  };
  // AIM's point for `sel` in `mode` (above), waited for; a force pointer action outside the viewport throws at once, as playwright
  const aimed = (what, p) => { if (p === 'outside') throw new Error(`${what}: element is outside of the viewport`); return p; };
  const center = async (sel, timeout, mode = 'focus') => aimed(sel, await until(`${sel} is on the page, visible${mode === 'hit' ? ' and not covered' : ''}`,
    () => evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e ? (${AIM}).call(e, ${JSON.stringify(mode)}) : false; })()`), { ms: pwMs(timeout) }));
  const pointer = (force) => force ? 'force' : 'hit';
  let mods = 0, mx = 0, my = 0, buttons = 0;
  const mouse = {
    move: async (x, y) => { mx = x; my = y; await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers: mods, buttons }); },
    down: async ({ button = 'left' } = {}) => { buttons = 1; await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mx, y: my, button, clickCount: 1, modifiers: mods, buttons }); },
    up: async ({ button = 'left' } = {}) => { buttons = 0; await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mx, y: my, button, clickCount: 1, modifiers: mods, buttons }); },
    click: async (x, y, { button = 'left' } = {}) => { await mouse.move(x, y); await mouse.down({ button }); await mouse.up({ button }); },
    wheel: async (dx, dy) => { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: mx, y: my, deltaX: dx, deltaY: dy, modifiers: mods }); },
  };
  // Shift held turns a letter's key and text upper case, as playwright's keyboard does
  const shifted = (d) => (mods & MOD.Shift) && /^[a-z]$/.test(d.key) ? { ...d, key: d.key.toUpperCase(), text: d.text && d.text.toUpperCase() } : d;
  const keyEvent = async (type, d0) => send('Input.dispatchKeyEvent', keyParams(type, shifted(d0), mods));
  const keyboard = {
    down: async (k) => { if (MOD[k]) mods |= MOD[k]; await keyEvent('keyDown', keyDef(k)); },
    up: async (k) => { await keyEvent('keyUp', keyDef(k)); if (MOD[k]) mods &= ~MOD[k]; },
    press: async (combo) => {
      const parts = combo.split('+').filter(Boolean), key = parts.pop() ?? '+';
      for (const m of parts) await keyboard.down(m);
      await keyboard.down(key); await keyboard.up(key);
      for (const m of parts.reverse()) await keyboard.up(m);
    },
    type: async (text) => { for (const ch of text) await keyboard.press(ch); },
    insertText: (text) => send('Input.insertText', { text }),
  };
  // playwright's JSHandle / ElementHandle over a CDP object id: an element's methods run on it (callFunctionOn), not on a selector
  const callOn = async (objectId, fn, args = [], byValue = true) => {
    const r = await send('Runtime.callFunctionOn', { objectId, functionDeclaration: String(fn), arguments: args.map((value) => ({ value })), awaitPromise: true, returnByValue: byValue, userGesture: true });
    if (r.exceptionDetails) throw new Error(`evaluate: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return byValue ? valueOf(r.result) : r.result;
  };
  const handleOf = (ro) => {
    const id = ro.objectId, on = (fn, args, byValue) => callOn(id, fn, args, byValue);
    const h = { jsonValue: async () => id ? on(function () { return this; }) : valueOf(ro), dispose: async () => { if (id) await send('Runtime.releaseObject', { objectId: id }).catch(() => {}); }, asElement: () => null };
    if (ro.subtype !== 'node') return h;
    const el = Object.assign(h, { asElement: () => el,
      evaluate: (fn, a) => on(`function (a) { return (${fn})(this, a); }`, [a]),
      evaluateHandle: async (fn, a) => handleOf(await on(`function (a) { return (${fn})(this, a); }`, [a], false)),
      $: async (s) => { const r = await on(function (s) { return this.querySelector(s); }, [s], false); return r.subtype === 'null' ? null : handleOf(r); },
      // the selector click's wait, on this element: visible and (unless force) taking the pointer, up to its timeout (review #375 3)
      click: async ({ button = 'left', timeout, force = false } = {}) => { const { x, y } = aimed('the element', await until(`the element is visible${force ? '' : ' and not covered'}`, () => on(AIM, [pointer(force)]), { ms: pwMs(timeout) })); await mouse.click(x, y, { button }); },
      focus: () => on(function () { this.focus(); }),
      press: async (k) => { await el.focus(); await keyboard.press(k); },
      getAttribute: (n) => on(function (n) { return this.getAttribute(n); }, [n]),
      textContent: () => on(function () { return this.textContent; }),
    });
    return el;
  };
  const touchscreen = { tap: async (x, y) => { await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); } };
  const pg = {
    _init: async ({ initScripts, permissions, viewport, touch, userAgent }) => {
      await Promise.all([send('Runtime.enable'), send('Page.enable'), send('Log.enable'), send('Network.enable')]);
      if (userAgent) await send('Emulation.setUserAgentOverride', { userAgent });   // navigator.userAgent and the request header
      if (permissions.length) await C.send('Browser.grantPermissions', { permissions: permissions.map((p) => p === 'microphone' ? 'audioCapture' : p), browserContextId });
      await pg.setViewportSize(viewport ?? size);
      if (touch) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      for (const [fn, arg] of initScripts) await pg.addInitScript(fn, arg);
      if (ctxRoutes.length) await pg._syncFetch();
    },
    evaluate,
    waitForTimeout: (ms) => pause("Playwright's waitForTimeout (the bare wait is counted at its caller)", ms),
    evaluateHandle: async (fn, arg) => handleOf(await evaluate(fn, arg, false)),
    waitForFunction: async (fn, arg, { timeout, polling = 100 } = {}) => {
      // each poll is raced against what is left of the timeout: an evaluation that never settles (a hung import) ends the wait
      const ms = pwMs(timeout), end = performance.now() + ms * WAIT_SCALE;   // until's own deadline, scaled the same
      // no deadline (timeout 0): no race either, since setTimeout reads an Infinity delay as 1 ms
      const poll = () => { if (end === Infinity) return evaluate(fn, arg); let t; return Promise.race([evaluate(fn, arg), new Promise((res) => { t = setTimeout(() => res(false), Math.max(0, end - performance.now())); })]).finally(() => clearTimeout(t)); };
      const v = await until(`page condition ${String(fn).slice(0, 80)}`, poll, { ms, step: typeof polling === 'number' ? polling : 100 });
      return { jsonValue: async () => v };
    },
    waitForSelector: async (sel, { state = 'visible', timeout } = {}) => until(`${sel} ${state}`, () => evaluate(([s, st]) => {
      const e = document.querySelector(s);
      if (st === 'detached') return !e; if (st === 'attached') return !!e;
      const vis = !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none';
      return st === 'hidden' ? !vis : vis;
    }, [sel, state]), { ms: pwMs(timeout) }),
    addInitScript: async (fn, arg) => { await send('Page.addScriptToEvaluateOnNewDocument', { source: typeof fn === 'function' ? fnSource(fn, arg) : String(fn) }); },
    goto: async (url, { waitUntil = 'load', timeout } = {}) => {
      const nav = await send('Page.navigate', { url });
      if (nav?.errorText) throw new Error(`goto ${url}: ${nav.errorText}`);
      await until(`the page loaded ${url}`, () => evaluate((w) => w === 'domcontentloaded' ? document.readyState !== 'loading' : document.readyState === 'complete', waitUntil).catch(() => false), { ms: pwMs(timeout) });
    },
    reload: async (o = {}) => pg.goto(await evaluate(() => location.href), o),
    url: () => pg._url,
    on: (ev, f) => { (handlers[ev] ?? new Set()).add(f); },
    off: (ev, f) => { handlers[ev]?.delete(f); },
    waitForEvent: (ev, { timeout } = {}) => new Promise((res, rej) => {
      const f = (x) => { handlers[ev].delete(f); res(x); }; handlers[ev].add(f);
      until(`a ${ev}`, () => !handlers[ev].has(f), { ms: pwMs(timeout) }).catch((e) => { handlers[ev].delete(f); rej(e); });
    }),
    // the latest route first, as playwright (it unshifts)
    route: async (pattern, handler) => { routes.unshift({ pattern, test: urlMatcher(pattern), handler }); await pg._syncFetch(); },
    // playwright's: the routes with this pattern (and this handler, if given) stop; with none left (its context's too), requests go straight through
    unroute: async (pattern, handler) => {
      for (let i = routes.length - 1; i >= 0; i--) if (routes[i].pattern === pattern && (!handler || routes[i].handler === handler)) routes.splice(i, 1);
      await pg._syncFetch();
    },
    _syncFetch: () => routes.length || ctxRoutes.length ? send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }) : send('Fetch.disable'),
    // force: playwright's, skips the hit-target wait (the visible wait stays: cdp-pw needs a box to aim at)
    click: async (sel, { button = 'left', timeout, force = false } = {}) => { const { x, y } = await center(sel, timeout, pointer(force)); await mouse.click(x, y, { button }); },
    hover: async (sel, { timeout, force = false } = {}) => { const { x, y } = await center(sel, timeout, pointer(force)); await mouse.move(x, y); },
    tap: async (sel, { timeout, force = false } = {}) => { const { x, y } = await center(sel, timeout, pointer(force)); await touchscreen.tap(x, y); },
    focus: async (sel) => { await center(sel); await evaluate((s) => document.querySelector(s).focus(), sel); },
    press: async (sel, key) => { await pg.focus(sel); await keyboard.press(key); },
    type: async (sel, text) => { await pg.focus(sel); await keyboard.type(text); },
    fill: async (sel, value) => { await pg.focus(sel); await evaluate(([s, v]) => { const e = document.querySelector(s); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, value]); },
    selectOption: async (sel, value) => { await evaluate(([s, v]) => { const e = document.querySelector(s); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, value]); return [value]; },
    dispatchEvent: async (sel, type) => { await evaluate(([s, t]) => document.querySelector(s).dispatchEvent(new Event(t, { bubbles: true })), [sel, type]); },
    setInputFiles: async (sel, files) => {
      const { root } = await send('DOM.getDocument', { depth: 0 });
      const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: sel });
      await send('DOM.setFileInputFiles', { nodeId, files: [].concat(files).map((f) => path.resolve(typeof f === 'string' ? f : f.name)) });
    },
    getAttribute: async (sel, name) => evaluate(([s, n]) => document.querySelector(s)?.getAttribute(n) ?? null, [sel, name]),
    isVisible: async (sel) => evaluate((s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none'; }, sel),
    $: async (sel) => (await evaluate((s) => !!document.querySelector(s), sel)) ? { click: () => pg.click(sel), getAttribute: (n) => pg.getAttribute(sel, n), isVisible: () => pg.isVisible(sel), textContent: () => evaluate((s) => document.querySelector(s)?.textContent ?? null, sel), boundingBox: () => evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }, sel),
      // playwright's element shot: the page's, clipped to the element's box
      screenshot: async (o = {}) => { const clip = await evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }, sel); return pg.screenshot({ ...o, clip }); } } : null,
    locator: (sel) => ({ click: (o) => pg.click(sel, o), pressSequentially: (t) => pg.type(sel, t),
      evaluate: async (fn, arg) => { await pg.waitForSelector(sel, { state: 'attached' }); return evaluate(`(${fn})(document.querySelector(${JSON.stringify(sel)}), ${arg === undefined ? 'undefined' : JSON.stringify(arg)})`); }, hover: (o) => pg.hover(sel, o), isVisible: () => pg.isVisible(sel), fill: (v) => pg.fill(sel, v), press: (k) => pg.press(sel, k), getAttribute: (n) => pg.getAttribute(sel, n), count: () => evaluate((s) => document.querySelectorAll(s).length, sel), textContent: () => evaluate((s) => document.querySelector(s)?.textContent ?? null, sel), waitFor: (o) => pg.waitForSelector(sel, o) }),
    setViewportSize: async ({ width, height }) => { size = { width, height }; await send('Emulation.setDeviceMetricsOverride', { width, height, ...metrics }); },
    viewportSize: () => size,
    screenshot: async ({ path: out, fullPage = false, clip } = {}) => { const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: fullPage, ...(clip ? { clip: { scale: 1, ...clip } } : {}) }); const b = Buffer.from(data, 'base64'); if (out) fs.writeFileSync(out, b); return b; },
    mouse, keyboard, touchscreen,
    cdp: send, _sent: sentKeys, cspViolations: pageCsp,
    _listen: (fn) => C.listen((m) => { if (m.sessionId === S) fn(m); }),
    _browserSend: (m, p, timeoutMs) => C.send(m, p, undefined, timeoutMs),
    // the page's own session: send, and playwright's on/once for its events (a probe written for a CDPSession listens)
    context: () => ({ newCDPSession: async () => {
      const listen = (ev, fn, one) => { const off = C.listen((m) => { if (m.sessionId === S && m.method === ev) { if (one) off(); fn(m.params); } }); return off; };
      return { send, on: (ev, fn) => { listen(ev, fn, false); }, once: (ev, fn) => { listen(ev, fn, true); } }; } }),
    bringToFront: () => send('Page.bringToFront'),
    close: async () => { try { await C.send('Target.closeTarget', { targetId }); } catch { /* gone */ } await disposeContext(browserContextId); },
  };
  C.listen((m) => { if (m.sessionId === S && m.method === 'Page.frameNavigated' && !m.params.frame.parentId) pg._url = m.params.frame.url; });
  pg._url = 'about:blank';
  return pg;
}

// test/gate/chrome.ts — the one place a Chromium is found and its launch flags are chosen: the gate's preflight
// (run.ts), the bench harness (test/harness/harness.ts), browser-check's CDP launch (cdpPage), and most standalone
// benches (bench/drawbench.ts and test/labs/roaming-renderer.lab.ts pick their own).
//   findChrome()            CHROME, else playwright's own build, else this OS's installed Chrome/Edge, else (Linux) the
//                           newest full Chromium in playwright's cache, else its newest headless shell
//   chromeArgs({…})         a CDP-driven launch: headless, debugging port, fresh profile, quiet profile flags, this OS's flags
//   platformArgs()          only this OS's flags (+ EIDO_CHROME_ARGS): what a playwright launch adds to its own
// EIDO_CHROME_ARGS="<flags>" is appended last, an override for an experiment; a flag every run on an OS needs belongs in
// platformArgs, not in a workflow's env.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import net from "node:net";
import { spawn } from "node:child_process";
import { until } from "./wait.ts";
import { killChild, killSuiteAsync, killSuiteAtExit, winJob, type WinJob } from "./procgroup.ts";

const SYSTEM: Record<string, string[]> = {
  win32: [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ],
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ],
  linux: ["/usr/bin/google-chrome", "/usr/bin/microsoft-edge", "/usr/bin/chromium", "/usr/bin/chromium-browser"],
};

/** A path that exists and isn't a launcher script: on Ubuntu /usr/bin/chromium-browser is a 2 KB shell stub that only
 *  says "snap install chromium", a path that exists and is not a browser. */
export function isBrowser(p: string): boolean {
  let fd: number | undefined;
  try { fd = fs.openSync(p, "r"); const b = Buffer.alloc(2); fs.readSync(fd, b, 0, 2, 0); return b.toString("latin1") !== "#!"; }
  catch { return false; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function playwrightBuild(): string | null {
  try { return createRequire(import.meta.url)("playwright").chromium.executablePath() as string; } catch { return null; }
}

// a playwright version bump shouldn't fail a run for want of a download: any build it already fetched will do
function cachedPlaywrightBuilds(platform: NodeJS.Platform): string[] {
  if (platform !== "linux") return [];
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), ".cache", "ms-playwright");
  let dirs: string[] = []; try { dirs = fs.readdirSync(cache); } catch { return []; }
  const rev = (d: string) => Number(d.split("-").at(-1));
  const of = (re: RegExp, exe: string) => dirs.filter((d) => re.test(d)).sort((a, b) => rev(b) - rev(a)).map((d) => path.join(cache, d, exe));
  return [...of(/^chromium-\d+$/, "chrome-linux64/chrome"), ...of(/^chromium_headless_shell-\d+$/, "chrome-headless-shell-linux64/chrome-headless-shell")];
}

/** Every place findChrome looks, in order (for a "none found" message). */
export function chromeCandidates(platform: NodeJS.Platform = process.platform): string[] {
  return [...new Set([playwrightBuild(), ...(SYSTEM[platform] ?? []), ...cachedPlaywrightBuilds(platform)].filter((p): p is string => !!p))];
}

/** CHROME when set (as given: the caller says if it's missing), else the first real browser among chromeCandidates. */
export function findChrome(platform: NodeJS.Platform = process.platform): string | null {
  if (process.env.CHROME) return process.env.CHROME;
  return chromeCandidates(platform).find(isBrowser) ?? null;
}

/** The flags every run on this OS needs, then EIDO_CHROME_ARGS. */
export function platformArgs(platform: NodeJS.Platform = process.platform): string[] {
  return [
    // Ubuntu 23.10+ (GitHub's ubuntu-latest) disables the unprivileged user namespaces Chrome's sandbox needs: "No usable
    // sandbox!" at launch. playwright passes this on Linux for the same reason.
    ...(platform === "linux" ? ["--no-sandbox"] : []),
    // macOS: run.ts gives each suite a fresh HOME, and Chrome then waits forever on a new login keychain (playwright passes
    // --use-mock-keychain too). On a display-less runner VM Chrome's vsync source barely ticks, so anything that moves on
    // frames ran at ~2 fps: vsync off. Not --disable-frame-rate-limit too: unbounded frames starved a 3-core runner.
    ...(platform === "darwin" ? ["--use-mock-keychain", "--disable-gpu-vsync"] : []),
    // Windows: a GPU-less host (GitHub's windows-latest) has no GPU adapter of its own (a host with a GPU keeps it).
    // --enable-unsafe-webgpu gives its pages a WebGPU adapter: without it a page that doesn't force WebGL never boots
    // (#447). The other two were the WebGL fallback (10-23, c46ae4a5c: client 205/0 in ~60 s; ANGLE's swiftshader backend
    // ran past 300 s, d3d11 alone never booted). On 12-04 the runner's getContext('webgl2') was null even with them
    // (browser-probe 47419843006), so probes that need WebGL 2 are n/a there (probe-harness xrGLOrNa).
    ...(platform === "win32" ? ["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader", "--use-angle=d3d11"] : []),
    ...(process.env.EIDO_CHROME_ARGS ?? "").split(/\s+/).filter(Boolean),
  ];
}

/** A Chromium driven over CDP on `port`, with its own profile dir. `extra` goes before platformArgs, so the env still wins. */
export function chromeArgs({ headed = false, port, profile, extra = [] }: { headed?: boolean; port: number; profile: string; extra?: string[] },
  platform: NodeJS.Platform = process.platform): string[] {
  return [
    ...(headed ? [] : ["--headless=new"]), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking", "--disable-sync", "--mute-audio",
    ...extra, ...platformArgs(platform),
  ];
}

/** Shared shard Chromium args: real-user defaults (no fake-media or autoplay overrides; WebGPU stays platformArgs-gated). */
export function sharedChromeArgs(userDataDir: string, port: number, platform: NodeJS.Platform = process.platform): string[] {
  return chromeArgs({
    port,
    profile: userDataDir,
    extra: ["--window-size=1280,800", "--disable-gpu-watchdog"],
  }, platform);
}

/** A playwright-launched Chrome with a devtools port (0: Chrome picks it and writes DevToolsActivePort to the profile);
 *  playwright sets headless and the profile itself. */
export function playwrightArgs({ port = 0, extra = [] }: { port?: number; extra?: string[] } = {},
  platform: NodeJS.Platform = process.platform): string[] {
  return [`--remote-debugging-port=${port}`, ...extra, ...platformArgs(platform)];
}

export type Cdp = { send<T = any>(m: string, p?: unknown, timeoutMs?: number): Promise<T> };
/** One CDP call's budget. SwiftShader can pin a page's main thread past 60 s on a full world (Commons, 10-15), so a
 *  probe that needs to wait sets CDP_CALL_MS; the default is the old 60 s. */
const CDP_CALL_MS = Math.max(1000, Number(process.env.CDP_CALL_MS) || 60_000);
export function cdpOn(ws: WebSocket): Cdp {
  let id = 0;
  return {
    send<T = any>(method: string, params: unknown = {}, timeoutMs = CDP_CALL_MS): Promise<T> {
      const myId = ++id;
      return new Promise((resolveP, reject) => {
        const finish = (err?: Error, result?: T) => {
          clearTimeout(timer);
          ws.removeEventListener("message", onMsg);
          ws.removeEventListener("close", onClose);
          if (err) reject(err); else resolveP(result!);
        };
        const onMsg = (ev: MessageEvent) => {
          const m = JSON.parse(String(ev.data));
          if (m.id === myId) finish(m.error ? new Error(`${method}: ${m.error.message}`) : undefined, m.result);
        };
        const onClose = () => finish(new Error(`${method}: browser connection closed`));
        const timer = setTimeout(() => finish(new Error(`${method}: timed out`)), timeoutMs);
        ws.addEventListener("message", onMsg);
        ws.addEventListener("close", onClose);
        // closing or closed: a send now is discarded, so no reply can come (and once closed, no close event either): the call
        // would wait out CDP_CALL_MS
        if (ws.readyState >= 2) { finish(new Error(`${method}: browser connection closed`)); return; }
        try { ws.send(JSON.stringify({ id: myId, method, params })); }
        catch (err) { finish(err as Error); }
      });
    },
  };
}

function freeLoopbackPort(): Promise<number> {
  return new Promise<number>((res, rej) => {
    const s = net.createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
  });
}

export type SharedChrome = {
  ensure(suiteName: string): Promise<string>;
  pid(): number | null;
  stop(): Promise<void>;
  stopSync(): void;
  stderrLog: string;
};

/** One shard-scoped headless Chromium owned by run.ts outside every suite's PGID/WinJob. Lazily started before the first
 *  eligible browser suite, verified via /json/version before each suite, swept of stray targets between suites, recycled on
 *  any non-passing suite, and reaped synchronously on gate exit/signal. */
export function createSharedChrome(exe: string, scratchDir: string): SharedChrome {
  type State = {
    proc: ReturnType<typeof spawn>;
    job: WinJob | null;
    port: number;
    profile: string;
    wsUrl: string;
    ws: WebSocket;
    cdp: Cdp;
    keepAliveTargetId: string;
  };
  let seq = 0;
  let state: State | null = null;
  const stderrLog = path.join(scratchDir, "shared-chrome.stderr.log");

  const reap = async (s: State) => {
    try { s.cdp.send("Browser.close", {}, 2000).catch(() => {}); } catch { /* closing */ }
    await until("shared Chromium exits", () => s.proc.exitCode !== null || s.proc.signalCode !== null, { ms: 3000 }).catch(() => {});
    try { s.ws.close(); } catch { /* closed */ }
    if (s.job) { s.job.kill(); s.job.close(); }
    else if (s.proc.pid) await killSuiteAsync(s.proc.pid, "SIGKILL", process.platform, { exited: () => s.proc.exitCode != null || s.proc.signalCode != null });
    try { fs.rmSync(s.profile, { recursive: true, force: true }); } catch { /* removed with GATE_TMP */ }
  };

  const start = async () => {
    const port = await freeLoopbackPort();
    const profile = path.join(scratchDir, `shared-chrome-profile-${++seq}`);
    fs.mkdirSync(profile, { recursive: true });
    const errFd = fs.openSync(stderrLog, "a");
    const proc = spawn(exe, [...sharedChromeArgs(profile, port), "about:blank"], {
      stdio: ["ignore", "ignore", errFd],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    fs.closeSync(errFd);
    const job = process.platform === "win32" && proc.pid ? winJob(proc.pid, { killOnClose: true }) : null;
    let ws: WebSocket | null = null;
    const abortStart = async () => {
      try { ws?.close(); } catch { /* closed */ }
      if (job) { job.kill(); job.close(); }
      else if (proc.pid) await killSuiteAsync(proc.pid, "SIGKILL", process.platform, { exited: () => proc.exitCode != null || proc.signalCode != null });
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
    };
    try {
      let exitWhy: string | null = null;
      const info = await until("shared Chromium answers /json/version", async () => {
        if (proc.exitCode !== null || proc.signalCode !== null) {
          exitWhy = `shared Chromium exited ${proc.exitCode ?? proc.signalCode} before readiness`;
          return true;
        }
        try { return await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) })).json(); } catch { return null; }
      }, { ms: 60_000 });
      if (exitWhy || !info?.webSocketDebuggerUrl) throw new Error(exitWhy ?? `shared Chromium did not expose webSocketDebuggerUrl on :${port}`);
      const wsUrl = String(info.webSocketDebuggerUrl);
      ws = new WebSocket(wsUrl);
      await new Promise<void>((res, rej) => {
        const t = setTimeout(() => rej(new Error("shared Chromium control socket timed out")), 10_000);
        ws!.addEventListener("open", () => { clearTimeout(t); res(); }, { once: true });
        ws!.addEventListener("error", () => { clearTimeout(t); rej(new Error("shared Chromium control socket failed to open")); }, { once: true });
      });
      const cdp = cdpOn(ws);
      const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; type: string }[] }>("Target.getTargets", {}, 5000);
      let keepAliveTargetId = targetInfos.find((t) => t.type === "page")?.targetId ?? "";
      if (!keepAliveTargetId) keepAliveTargetId = (await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" }, 5000)).targetId;
      state = { proc, job, port, profile, wsUrl, ws, cdp, keepAliveTargetId };
    } catch (e) {
      await abortStart();
      throw e;
    }
  };

  const isAlive = async (): Promise<boolean> => {
    if (!state) return false;
    if (state.proc.exitCode !== null || state.proc.signalCode !== null) return false;
    if (state.ws.readyState !== WebSocket.OPEN) return false;
    try {
      const r = await fetch(`http://127.0.0.1:${state.port}/json/version`, { signal: AbortSignal.timeout(1500) });
      if (!r.ok) return false;
      const j = await r.json() as { webSocketDebuggerUrl?: string };
      return !!j?.webSocketDebuggerUrl;
    } catch { return false; }
  };

  const sweep = async () => {
    if (!state) return;
    const { targetInfos } = await state.cdp.send<{ targetInfos: { targetId: string; type: string; browserContextId?: string }[] }>("Target.getTargets", {}, 3000);
    const stray = targetInfos.filter((t) => t.type === "page" && t.targetId !== state!.keepAliveTargetId);
    const ctxIds = new Set<string>();
    for (const t of stray) {
      if (t.browserContextId) ctxIds.add(t.browserContextId);
      else await state.cdp.send("Target.closeTarget", { targetId: t.targetId }, 3000).catch(() => {});
    }
    for (const browserContextId of ctxIds) await state.cdp.send("Target.disposeBrowserContext", { browserContextId }, 3000).catch(() => {});
  };

  const stop = async () => {
    const s = state;
    state = null;
    if (s) await reap(s);
  };

  const stopSync = () => {
    const s = state;
    state = null;
    if (!s) return;
    try { s.ws.close(); } catch { /* closed */ }
    if (s.job) { s.job.kill(); s.job.close(); }
    else if (s.proc.exitCode == null && s.proc.signalCode == null && s.proc.pid) killSuiteAtExit(s.proc.pid);
    try { fs.rmSync(s.profile, { recursive: true, force: true }); } catch { /* removed with GATE_TMP */ }
  };

  const ensure = async (suiteName: string): Promise<string> => {
    if (!state) {
      try { await start(); }
      catch (e) { throw new Error(`the browser died before ${suiteName} (${(e as Error).message})`); }
    } else if (!(await isAlive())) {
      console.log(`[gate] shared browser died before ${suiteName}; restarting...`);
      await stop();
      try { await start(); }
      catch (e) { throw new Error(`the browser died before ${suiteName} and failed to restart (${(e as Error).message})`); }
    }
    try { await sweep(); }
    catch {
      console.log(`[gate] shared browser died before ${suiteName}; restarting...`);
      await stop();
      try { await start(); }
      catch (e) { throw new Error(`the browser died before ${suiteName} and failed to restart (${(e as Error).message})`); }
    }
    return state!.wsUrl;
  };

  return { ensure, pid: () => state?.proc.pid ?? null, stop, stopSync, stderrLog };
}

/** Runtime.evaluate awaited by value, in one command, with the page holding the expression's promise until a task after it
 *  settles (the inspector's own hold is weak: git log -S evaluateHeld). The expression runs by indirect eval, as a script. */
export function evaluateHeld(send: (method: string, params: Record<string, unknown>) => Promise<any>, params: Record<string, unknown>): Promise<any> {
  const expression = `(() => { const v = (0, eval)(${JSON.stringify(String(params.expression))}); if (v instanceof Promise) { const held = (globalThis.__evaluateHeld ??= new Set()); held.add(v);
    const drop = () => setTimeout(() => held.delete(v)); v.then(drop, drop); } return v; })()`;
  return send("Runtime.evaluate", { ...params, expression, awaitPromise: true, returnByValue: true });
}

// Every launched browser not yet closed, reaped as the process exits: a probe or suite that ends early (a process.exit, a throw
// before its try/finally) leaves no Chrome or profile behind. 'exit' runs only synchronous code. Returns what close() calls to take it off the list.
const UNCLOSED = new Set<() => void>();
let reapArmed = false;
export function reapAtExit(child: { pid?: number; exitCode: number | null; signalCode: string | null; kill(sig?: NodeJS.Signals): boolean }, profile: string): () => void {
  // on Windows the browser's own children outlive a plain kill: its tree, synchronously
  const reap = () => {
    if (child.exitCode == null && child.signalCode == null && child.pid) { if (process.platform === "win32") killSuiteAtExit(child.pid); else try { child.kill("SIGKILL"); } catch { /* gone */ } }
    // until it stays gone, for up to 3 s, sleeping synchronously ('exit' has no event loop): Windows frees a killed tree's
    // handles a moment later (EBUSY; Bun's rmSync ignores maxRetries), and on Linux a dying browser's helpers can still write
    const nap = new Int32Array(new SharedArrayBuffer(4)), end = performance.now() + 3000;
    for (;;) {
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* locked: next pass */ }
      if (performance.now() > end) return;
      Atomics.wait(nap, 0, 0, 100);
      if (!fs.existsSync(profile)) return;
    }
  };
  UNCLOSED.add(reap);
  if (!reapArmed) { reapArmed = true; process.on("exit", () => { for (const r of UNCLOSED) r(); }); }
  return () => { UNCLOSED.delete(reap); };
}

/** One headless page, driven over raw CDP on the runtime's own WebSocket: the way every browser suite drives Chrome.
 *  Not playwright: under Bun on Windows its launch (extra pipe descriptors Bun's spawn doesn't pass) and its connectOverCDP
 *  (its websocket transport) both hang to their timeouts (10-22, Burrow: the same launch took 112 ms under Node). The page
 *  starts blank with Runtime enabled, so an error in the first script is caught; `errors` collects uncaught exceptions
 *  and console.error. close() ends the browser and removes its profile. */
export async function cdpPage({ args = [] }: { args?: string[] } = {}) {
  const exe = findChrome();
  if (!exe) throw new Error("no Chromium to launch: set CHROME, or install playwright's (bun node_modules/playwright/cli.js install chromium)");
  const port = await freeLoopbackPort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "cdp-page-"));
  const child = spawn(exe, [...chromeArgs({ port, profile, extra: args }), "about:blank"], { stdio: "ignore", windowsHide: true });
  const unreap = reapAtExit(child, profile);
  let ws: WebSocket | null = null;
  // ask Chrome to quit (it takes its helper processes with it; a kill takes only the main one), then make sure
  const close = async () => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      await new Promise<void>((res) => { ws!.addEventListener("close", () => res()); try { ws!.send(JSON.stringify({ id: 1e9, method: "Browser.close" })); } catch { res(); } setTimeout(res, 3000); });
      await until("Chrome has exited", () => child.exitCode !== null || child.signalCode !== null, { ms: 5000 }).catch(() => {});
    }
    killChild(child); try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* still locked: the scratch dir goes with the suite */ }
    unreap();   // last: a process that exits during the wait above is still reaped
  };
  try {
    const target = await until("Chromium lists its blank page", async () => {
      try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); return l.find((t: any) => t.type === "page") ?? null; } catch { return null; }
    }, { ms: 60_000 });
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((res, rej) => { ws!.addEventListener("open", () => res()); ws!.addEventListener("error", () => rej(new Error("the page's debugging socket didn't open"))); });
    const errors: string[] = [];
    ws.addEventListener("message", (ev: MessageEvent) => {
      const m = JSON.parse(String(ev.data));
      if (m.method === "Runtime.exceptionThrown") errors.push(`pageerror ${m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text}`);
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(`console.error ${m.params.args.map((a: any) => a.value ?? a.description).join(" ")}`);
    });
    const cdp = cdpOn(ws);
    await cdp.send("Runtime.enable"); await cdp.send("Page.enable");
    const evaluate = async (expression: string): Promise<any> => {
      const r: any = await evaluateHeld(cdp.send, { expression });
      if (r.exceptionDetails) throw new Error(`evaluate: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value;
    };
    const goto = async (url: string) => {
      // A navigation can be lost to Chrome restarting its network service just after launch (windows-latest, 10-23: the page
      // sat on about:blank for 30 s). Page.navigate says so in errorText; say it, and ask once more.
      const loaded = async () => (await evaluate(`location.href.startsWith(${JSON.stringify(url)}) && document.readyState === "complete"`)) || null;
      const nav: any = await cdp.send("Page.navigate", { url });
      if (nav?.errorText) {
        console.error(`[cdpPage] navigation to ${url} failed (${nav.errorText}); asking once more`);
        await cdp.send("Page.navigate", { url });
      }
      await until(`the page loaded ${url}`, loaded, { ms: 30_000 });
    };
    return { cdp, evaluate, goto, errors, close };
  } catch (e) { await close(); throw e; }
}

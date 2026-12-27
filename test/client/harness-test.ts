// gate: lane=browser
// Failure paths retain owned server/browser evidence, not just startup errors.
// bun test/client/harness-test.ts
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scratchBench, scratchSequencer, ownedChild, freePort, mkCheck, ROOT } from '../harness/harness.ts';
import { until, tryUntil, pause } from '../gate/wait.ts';
import { spawnSync } from 'node:child_process';
const mode = process.argv[2];
// an answer that settles, then a GC before the inspector's reaction runs: Chromium < 153 lost it as "Promise was collected" (git log -S evaluateHeld)
// …and only with a gc() to run: without --expose-gc (or with EIDO_CHROME_ARGS's own --js-flags in its place) the row says so and fails
const GAP = `(async () => { if (typeof gc !== 'function') return 'no gc() in the page, so no collection ran'; await new Promise((r) => requestAnimationFrame(r)); queueMicrotask(() => gc()); return 42; })()`;
const GC_FLAG = '--js-flags=--expose-gc';
// a rejection the helper hands its caller is no page error: no exceptionThrown, no unhandledrejection (review #406 3)
const REJECTS = [`Promise.reject(new Error('rej-now'))`, `(async () => { throw new Error('rej-before-await'); })()`, `(async () => { await 0; throw new Error('rej-after-await'); })()`];
const LISTEN = `(() => { window.__ur = []; addEventListener('unhandledrejection', (e) => __ur.push(String(e.reason?.message ?? e.reason))); return true; })()`;
const quietRejects = async (ev: (e: string) => Promise<any>, seen: () => string[]) => {
  await ev(LISTEN); const thrown = [];
  for (const e of REJECTS) thrown.push(await ev(e).then(() => 'returned', (x) => /rej-/.test(String(x?.message ?? x))));
  // the barrier, and the control: a rejection nobody handles is reported after the three, so once both records hold it they're complete
  await ev(`Promise.reject(new Error('barrier-unhandled')), true`);
  const barrier = !!(await tryUntil('the unhandled barrier reaches the driver and the page', async () =>
    seen().some((x) => x.includes('barrier-unhandled')) && (await ev('__ur')).includes('barrier-unhandled')));
  return { thrown, barrier, exceptionThrown: seen().filter((x) => x.includes('rej-')), unhandledrejection: (await ev('__ur')).filter((x: string) => x.includes('rej-')) };
};
const quiet = (r: any) => r.barrier && r.thrown.every((t: any) => t === true) && !r.exceptionThrown.length && !r.unhandledrejection.length;
if (mode === 'assertion') {
  const { evalJson, cleanup, SCRATCH, boot, cdp, cws, BASE } = await scratchBench('harness-assertion', { portFrom: 9010 });
  const { check } = mkCheck();
  await evalJson(`console.warn('retained-console-sentinel'); setTimeout(() => { throw Error('retained-runtime-sentinel'); }, 0);`);
  await until('the runtime sentinel is recorded', () => { try { return readFileSync(join(SCRATCH, 'browser.events.jsonl'), 'utf8').includes('retained-runtime-sentinel'); } catch { return false; } }, { ms: 5000 });
  let caught = false;
  try { await evalJson(`throw Error('retained-eval-sentinel')`); } catch { caught = true; }
  check('evalJson surfaces exceptionDetails', caught);
  const viaEval = await evalJson(GAP).catch((e) => String(e?.message ?? e));
  check('evalJson returns the answer when a GC runs just after the page settles', viaEval === 42, String(viaEval));
  const viaEvalRej = await quietRejects(evalJson, () => { try { return readFileSync(join(SCRATCH, 'browser.events.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"Runtime.exceptionThrown"')); } catch { return []; } });
  check('evalJson: a rejecting evaluate writes no page error', quiet(viaEvalRej), JSON.stringify(viaEvalRej));
  // a page that never boots, one of its requests lost
  cws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Fetch.requestPaused') void cdp.send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'ConnectionFailed' }); });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/lost.js' }] });
  await boot(`${BASE}/health`, { ms: 1500, init: "fetch('/lost.js').catch(() => {});" });
  check('intentional assertion failure', false);
  await cleanup(); // must preserve evidence even on this ordinary path
  process.exit(1);
}
if (mode === 'sighup') {   // an owned world, then wait: the parent hangs up on us
  const { ownedWorld } = await import('../harness/probe-harness.mjs');
  const w = await ownedWorld(); console.log(`ORIGIN ${w.origin}`); await new Promise(() => {});
}
if (mode === 'nonce') {
  await scratchSequencer('harness-nonce', { portFrom: 9010, preload: process.argv[3] });
  throw Error('accepted a foreign nonce');
}
const { check, na, tally } = mkCheck();
const scratch = mkdtempSync(join(tmpdir(), 'ew-harness-test-'));
try {
  { // probe-harness xrGLOrNa: a host with no WebGL 2 is n/a only on Windows (windows-latest's gap); anywhere else it FAILS row H0,
    // so Linux and macOS can never pass an ?xr=1 probe with zero rows. A stand-in page answers the context question; done() ends the run
    const { xrGLOrNa, liveArg } = await import('../harness/probe-harness.mjs');
    const ENDED = Symbol('done');
    const runOn = async (platform: string, gl: boolean | 'throws', { ask = 'xr', doneReturns = false, stop = true, rows = null as string[] | null } = {}) => {
      const got = { checks: [] as [string, boolean][], nas: 0, done: 0, closes: 0, said: [] as string[], threw: null as string | null, asked: null as unknown, ret: undefined as unknown };
      const host = async () => ({ evaluate: async (_f: unknown, attrs: unknown) => { got.asked = attrs; if (gl === 'throws') throw new Error('evaluate threw'); return gl; }, close: async () => {} });
      const c = { check: (n: string, ok: unknown) => { got.checks.push([n, !!ok]); }, na: () => { got.nas++; }, say: (l: string) => { got.said.push(l); },
        done: () => { got.done++; if (!doneReturns) throw ENDED; } };
      // a close that finishes a task later: counted only if xrGLOrNa awaits it before done() or a rethrow
      const close = async () => { await new Promise((r) => setImmediate(r)); got.closes++; };
      try { got.ret = await xrGLOrNa('fake', host, c, close, { platform, ask, stop, rows }); } catch (e) { if (e !== ENDED) got.threw = (e as Error)?.message ?? String(e); }
      return got;
    };
    const linux = await runOn('linux', false), darwin = await runOn('darwin', false), win = await runOn('win32', false), withGL = await runOn('linux', true), thrown = await runOn('linux', 'throws');
    const failedH0 = (g: typeof linux) => g.nas === 0 && g.done === 1 && g.closes === 1 && g.checks.length === 1 && /^H0 /.test(g.checks[0][0]) && g.checks[0][1] === false;
    check('xrGLOrNa: on Linux and macOS with no WebGL 2 context, row H0 FAILS (not n/a) and the probe ends', failedH0(linux) && failedH0(darwin), JSON.stringify({ linux, darwin }));
    // run.ts reads the OPTIONAL line to list the probe as "optional, not run"
    check('xrGLOrNa: on Windows with no WebGL 2 context, every row is n/a, nothing fails, and it says OPTIONAL', win.nas === 1 && win.checks.length === 0 && win.done === 1 && win.closes === 1 && win.said.length === 1 && /^OPTIONAL fake: n\/a: /.test(win.said[0]), JSON.stringify(win));
    check('xrGLOrNa: a host with the context passes H0 and goes on to its rows, its browser still open', withGL.checks.length === 1 && withGL.checks[0][1] === true && !withGL.done && withGL.nas === 0 && withGL.closes === 0, JSON.stringify(withGL));
    check('xrGLOrNa: a precondition that throws releases what the probe started, then rethrows', thrown.closes === 1 && thrown.threw === 'evaluate threw' && thrown.checks.length === 0 && !thrown.done, JSON.stringify(thrown));
    // the probe's own done() never returns (process.exit), but the guard must not lean on that: a returning done ends it once
    const winRet = await runOn('win32', false, { doneReturns: true }), linRet = await runOn('linux', false, { doneReturns: true });
    check('xrGLOrNa: when done() returns, the guard stops there: one done, one close, and no row H0 after the Windows n/a', winRet.done === 1 && winRet.closes === 1 && winRet.checks.length === 0 && linRet.done === 1 && linRet.closes === 1 && linRet.checks.length === 1, JSON.stringify({ winRet, linRet }));
    // an ?xr=1 boot asks with xrCompatible; a forced-WebGL page (xr-eye-binding) asks plainly, and its H0 row says which
    const plain = await runOn('linux', false, { ask: 'plain' }), xrAsk = linux.asked as { xrCompatible?: boolean } | null;
    check('xrGLOrNa: each kind of page asks for its own context (xrCompatible for an ?xr=1 boot), and row H0 says which kind it is', xrAsk?.xrCompatible === true && JSON.stringify(plain.asked) === '{}' && /an \?xr=1 boot/.test(linux.checks[0]?.[0] ?? '') && /a forced-WebGL page/.test(plain.checks[0]?.[0] ?? ''), JSON.stringify({ xr: linux.asked, plain: plain.asked, rows: [linux.checks[0]?.[0], plain.checks[0]?.[0]] }));
    // a probe's [origin] is a URL: --only's value (a row id) is not one
    check("liveArg: a probe's origin argument is the first http(s) URL on argv; the value after --only is never one", liveArg(['--only', 'H0']) === null && liveArg(['--full', '--only', 'H0', 'http://127.0.0.1:8080']) === 'http://127.0.0.1:8080' && liveArg([]) === null, JSON.stringify([liveArg(['--only', 'H0']), liveArg(['--full', '--only', 'H0', 'http://127.0.0.1:8080'])]));
    const winKeep = await runOn('win32', false, { stop: false, rows: ['W1', 'W2'] });
    const linKeep = await runOn('linux', false, { stop: false, rows: ['W1', 'W2'] });
    check('xrGLOrNa: stop=false returns the reason without calling done(), and marks each named row n/a on Windows', typeof winKeep.ret === 'string' && winKeep.done === 0 && winKeep.closes === 1 && winKeep.nas === 2 && /^OPTIONAL fake: 2 WebGL rows n\/a: /.test(winKeep.said[0] ?? '') && typeof linKeep.ret === 'string' && linKeep.done === 0 && linKeep.checks.length === 1 && linKeep.checks[0][1] === false, JSON.stringify({ winKeep, linKeep }));
    const { chromeArgs } = await import('../gate/chrome.ts');
    check('chromeArgs: Windows carries --enable-unsafe-webgpu by default (probes need not pass it again)', chromeArgs({ port: 9222, profile: '/tmp/p' }, 'win32').includes('--enable-unsafe-webgpu'));
  }
  { // cdp-pw: a probe that ends before its browser's close finishes (done()'s process.exit, a throw before its try/finally) leaks nothing
    const early = join(scratch, 'early-exit.mjs');
    writeFileSync(early, `import { launchCdp } from ${JSON.stringify(pathToFileURL(join(ROOT, 'test/harness/cdp-pw.mjs')).href)};
const b = await launchCdp();
console.log(JSON.stringify({ pid: b.pid, profile: b.profile }));
if (process.argv[2] === 'mid-close') b.close();   // not awaited: the process exits inside close()'s wait
process.exit(1);
`);
    const alive = (pid?: number) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
    const runEarly = async (mode: string) => {
      const r = spawnSync(process.execPath, [early, mode], { encoding: 'utf8', timeout: 90_000, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' } });
      let got: { pid?: number; profile?: string } = {}; try { got = JSON.parse(r.stdout.trim().split('\n').pop() || '{}'); } catch { /* reported below */ }
      // a SIGKILL is delivered, not done: wait for its effect, briefly
      const gone = !!await tryUntil('the early-exit browser and its profile are gone', () => (!alive(got.pid) && !!got.profile && !existsSync(got.profile)) || null, { ms: 10_000 });
      const detail = JSON.stringify({ ...got, status: r.status, alive: alive(got.pid), profileLeft: !!got.profile && existsSync(got.profile), err: r.stderr?.slice(0, 200) });
      if (!gone) { if (got.pid) try { process.kill(got.pid, 'SIGKILL'); } catch { /* gone */ } if (got.profile) try { rmSync(got.profile, { recursive: true, force: true }); } catch { /* locked */ } }
      return { ok: !!got.pid && gone, detail };
    };
    const never = await runEarly('never-closed'), mid = await runEarly('mid-close');
    check('cdp-pw: a probe that exits without closing its browser leaves no Chrome and no profile behind', never.ok, never.detail);
    check("cdp-pw: …nor one that exits while its browser's close() is still waiting", mid.ok, mid.detail);
  }
  const preload = join(scratch, 'foreign.ts');
  writeFileSync(preload, `process.env.BENCH_NONCE = 'another-child';\n`);
  { // ownedChild: one squatter-retry test for the single primitive backing startServer, startMcpl, scratchSequencer & ownedWorld
    const entry = join(scratch, 'echo-srv.ts');
    writeFileSync(entry, `if (process.env.HANG) await new Promise(() => {});
Bun.serve({ port: Number(process.env.PORT), hostname: '127.0.0.1', fetch: () => Response.json({ nonce: process.env.NONCE }) });
`);
    const held: ReturnType<typeof Bun.serve>[] = [], kids: Bun.Subprocess[] = [];
    const probe = async (port: number, nonce: string): Promise<'ours' | 'other' | 'starting'> => {
      let text: string;
      try { text = await (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(800) })).text(); }
      catch { return 'starting'; }
      let j: { nonce?: string } | null = null; try { j = JSON.parse(text); } catch {}
      return j?.nonce === nonce ? 'ours' : 'other';
    };
    try {
      const s1 = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ nonce: 'squatter' }) });
      held.push(s1);
      const flakyLines: string[] = [];
      const c = await ownedChild({
        entry, name: 'echo', startMs: 10_000,
        ports: [s1.port, freePort(9300)],
        env: (port, nonce) => ({ ...process.env, PORT: String(port), NONCE: nonce, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }),
        healthy: async (port, nonce, proc) => { if (!kids.includes(proc)) kids.push(proc); return probe(port, nonce); },
        onFlaky: (line) => flakyLines.push(line),
      });
      const leaked1 = kids.filter((k) => k !== c.proc && k.exitCode == null && k.signalCode == null).length;
      check('ownedChild: a squatter on port 1 is retried on port 2 with no leaked child and reports FLAKY',
        c.port !== s1.port && leaked1 === 0 && flakyLines.length === 1 && flakyLines[0] === 'FLAKY port-echo: port squatted, 2 attempts',
        JSON.stringify({ port: c.port, squatted: s1.port, leaked1, flakyLines }));
      await c.close();
      const s3 = [0, 1, 2].map(() => Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('<html>not json</html>') }));
      held.push(...s3);
      const hungKids: Bun.Subprocess[] = [];
      const threw = await ownedChild({
        entry, name: 'echo', startMs: 10_000,
        ports: s3.map((s) => s.port),
        env: (port, nonce) => ({ ...process.env, PORT: String(port), NONCE: nonce, HANG: '1', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }),
        healthy: async (port, nonce, proc) => { if (!hungKids.includes(proc)) hungKids.push(proc); return probe(port, nonce); },
      }).then((x) => `returned port ${x.port}`, (e) => e);
      const running = [...kids, ...hungKids].filter((k) => k.exitCode == null && k.signalCode == null).length;
      check('ownedChild: three squatters in turn throws cleanly and leaves no running children', threw instanceof Error && hungKids.length === 3 && running === 0, JSON.stringify({ threw: String(threw), attempts: hungKids.length, running }));
    } finally { for (const h of held) h.stop(true); for (const k of kids) try { k.kill(); } catch { /* gone */ } }
  }
  for (const scenario of ['nonce', 'assertion']) {
    const p = Bun.spawn([process.execPath, import.meta.path, scenario, preload], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, EIDO_CHROME_ARGS: `${process.env.EIDO_CHROME_ARGS ?? ''} ${GC_FLAG}` } });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    const dir = /failure diagnostics retained at ([^\r\n]+)/.exec(err)?.[1];
    check(`${scenario}: fails with an evidence directory`, code === (scenario === 'nonce' ? 2 : 1) && !!dir && existsSync(dir), code === (scenario === 'nonce' ? 2 : 1) && dir ? '' : out + err);
    if (!dir || !existsSync(dir)) continue;
    try {
      check(`${scenario}: server output survives cleanup`, readFileSync(join(dir, 'sequencer.log'), 'utf8').includes('world server on'));
      check(`${scenario}: relay incarnation stays in the scratch directory`, existsSync(join(dir, 'relay-incarnation')));
      if (scenario === 'nonce') {
        check('readiness refuses a different responder nonce', err.includes("another sequencer's nonce"));
      } else {
        const events = readFileSync(join(dir, 'browser.events.jsonl'), 'utf8');
        check('browser process output is retained', existsSync(join(dir, 'browser.stderr.log')) && existsSync(join(dir, 'browser.log')));
        const named = /✗ boot: gave up after \d+ s.*1 request\(s\) failed: \/lost\.js \(net::ERR_CONNECTION_FAILED\)/.test(out);
        check('a boot that gave up names the request the page lost', named, named ? '' : out.slice(-600));
        check('browser console, runtime and evaluate errors survive', ['retained-console-sentinel','retained-runtime-sentinel','retained-eval-sentinel'].every(s => events.includes(s)));
        check('evaluate exceptions are thrown to the caller', /✓[^\n]*evalJson surfaces exceptionDetails/.test(out));
        check('evalJson returns the answer when a GC runs just after the page settles', /✓[^\n]*evalJson returns the answer when/.test(out), out.split('\n').find((l) => l.includes('evalJson returns the answer')) ?? out.slice(-400));
        check('evalJson: a rejecting evaluate writes no page error', /✓[^\n]*evalJson: a rejecting evaluate/.test(out), out.split('\n').find((l) => l.includes('evalJson: a rejecting evaluate')) ?? out.slice(-400));
      }
    } finally { try { rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch { /* best effort: a Windows browser may still hold a log (EBUSY) */ } }
  }
} finally { try { rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch { /* best effort, as harness.ts */ } }
{ // contact-mutation-preload reads a CRLF checkout (autocrlf) as LF: an anchor written with \n still applies (#333 backlog G4-111)
  const dir = mkdtempSync(join(tmpdir(), 'ew-cm-crlf-'));
  try {
    writeFileSync(join(dir, 'crlf-target.js'), 'const a = 1;\r\nconst b = 2;\r\nconsole.log("sum", a + b);\r\n');
    writeFileSync(join(dir, 'entry.js'), "import './crlf-target.js';\n");
    // `to` carries $& and $': a string replacement would splice in the matched and trailing source there (review #375 23)
    const m = { file: 'crlf-target.js', from: 'const a = 1;\nconst b = 2;', to: "const a = 10;\nconst b = 20; console.log('lit $& $\\'');" };
    const p = Bun.spawn([process.execPath, '--preload', join(import.meta.dir, '../harness/contact-mutation-preload.ts'), join(dir, 'entry.js')],
      { cwd: ROOT, env: { ...process.env, CONTACT_MUTATION: JSON.stringify(m) }, stdout: 'pipe', stderr: 'pipe' });
    const [o, e, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    check('contact-mutation-preload: an LF anchor applies to a CRLF file, its replacement taken literally ($& and $\' stay as written)', code === 0 && e.includes('CONTACT_MUTATION_APPLIED') && o.includes('sum 30') && o.includes("lit $& $'"), (o + e).slice(-300));
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
}
if (process.platform === 'win32') na('probe-harness: a hangup (SIGHUP) kills the owned world and exits 129', 'win32: a SIGHUP comes from closing the console window, not from another process');
else { // a closed terminal (SIGHUP) takes a probe's owned world with it, as Ctrl-C does (#333 backlog G2-087)
  const p = Bun.spawn([process.execPath, import.meta.path, 'sighup'], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' });
  let out = ''; void (async () => { for await (const c of p.stdout) out += new TextDecoder().decode(c); })();
  const origin = await until('the owned world is up', () => /ORIGIN (\S+)/.exec(out)?.[1], { ms: 90_000 }).catch(() => null);
  const kids = spawnSync('pgrep', ['-P', String(p.pid)], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number);
  p.kill('SIGHUP'); const code = await p.exited;
  // gone means its process is gone, not that a fetch failed: a server too busy to answer in time is still alive (review #375 22)
  const alive = (k: number) => { try { process.kill(k, 0); return true; } catch { return false; } };
  const gone = !!origin && kids.length > 0 && !!(await tryUntil('the owned world\'s process is gone', () => kids.every((k) => !alive(k)), { ms: 5000 }));
  const left = kids.filter(alive);
  for (const k of left) try { process.kill(k, 'SIGKILL'); } catch { /* gone, as it should be */ }
  check('probe-harness: a hangup (SIGHUP) kills the owned world and exits 129', gone && code === 129, JSON.stringify({ origin, code, gone, kids, left }));
}
{ // cdpPage and cdp-pw keep the answer through a GC, as evalJson does (the 'assertion' child)
  const { cdpPage } = await import('../gate/chrome.ts'); const { launchCdp } = await import('../harness/cdp-pw.mjs');
  const said = (e: any) => String(e?.message ?? e);
  const p = await cdpPage({ args: [GC_FLAG] }); let viaPage, viaPw, pageRej, pwRej, heldGone: any;
  try { viaPage = await p.evaluate(GAP).catch(said); pageRej = await quietRejects(p.evaluate, () => p.errors);
    // the page lets go of what it held: in the Set while it runs, gone by a later timer (review #406 11)
    const during = await p.evaluate(`(async () => { await null; return globalThis.__evaluateHeld?.size; })()`);
    const emptied = !!(await tryUntil('the held promise is let go', () => p.evaluate(`globalThis.__evaluateHeld?.size === 0`)));
    heldGone = { during, emptied }; } finally { await p.close(); }
  const b = await launchCdp({ args: [GC_FLAG] });
  try { const pg = await b.page(), pe: string[] = []; pg.on('pageerror', (e: any) => pe.push(String(e?.message ?? e)));
    viaPw = await pg.evaluate(GAP).catch(said); pwRej = await quietRejects((e) => pg.evaluate(e), () => pe); } finally { await b.close(); }
  check('cdpPage.evaluate returns the answer when a GC runs just after the page settles', viaPage === 42, String(viaPage));
  check('cdp-pw evaluate returns the answer when a GC runs just after the page settles', viaPw === 42, String(viaPw));
  check('cdpPage.evaluate: a rejecting evaluate writes no page error', quiet(pageRej), JSON.stringify(pageRej));
  check('cdp-pw evaluate: a rejecting evaluate writes no page error', quiet(pwRej), JSON.stringify(pwRej));
  check('evaluateHeld lets go of a settled promise', heldGone?.during >= 1 && heldGone?.emptied, JSON.stringify(heldGone));
}
{ // cdp-pw (the probes' driver) gives a console message what playwright's does: type, text, location
  const { launchCdp } = await import('../harness/cdp-pw.mjs');
  const b = await launchCdp(); const msgs: any[] = [];
  try {
    const pg = await b.page();
    pg.on('console', (m: any) => { try { msgs.push({ type: m.type(), text: m.text(), url: m.location().url }); } catch (e) { msgs.push({ threw: String(e) }); } });
    await pg.evaluate(() => { console.error('cdp-pw-console-sentinel'); });
    await until('the console message arrives', () => msgs.length > 0, { ms: 10_000 }).catch(() => {});
  } finally { await b.close(); }
  check('cdp-pw: a console message has type(), text() and location()', msgs.some((m) => m.type === 'error' && m.text === 'cdp-pw-console-sentinel' && typeof m.url === 'string'), JSON.stringify(msgs));
}
{ // cdp-pw hands requestfinished/requestfailed the request object 'request' saw (playwright's identity), so a probe's
  // pending set empties and a failure names its URL (xr-lifecycle-probe's tracking)
  const { launchCdp } = await import('../harness/cdp-pw.mjs');
  const srv = Bun.serve({ port: 0, fetch: (r) => new URL(r.url).pathname === '/' ? new Response(`<link rel="icon" href="data:,"><img src="/a.png"><script src="http://127.0.0.1:1/gone.js"></script>`, { headers: { 'content-type': 'text/html' } }) : new Response('x') });
  const b = await launchCdp(); const pending = new Set<any>(), failed: string[] = [], finished: string[] = [];
  try {
    const pg = await b.page();
    pg.on('request', (r: any) => pending.add(r)); pg.on('requestfinished', (r: any) => { if (pending.delete(r)) finished.push(r.url()); });
    pg.on('requestfailed', (r: any) => { pending.delete(r); failed.push(r.url()); });
    await pg.goto(`http://127.0.0.1:${srv.port}/`);
    await until('the page\'s requests settle', () => pending.size === 0 && failed.length > 0, { ms: 10_000 }).catch(() => {});
  } finally { await b.close(); srv.stop(true); }
  check('cdp-pw: a finished request is the one requested, and a failed one names its URL', pending.size === 0 && failed.some((u) => u.endsWith('/gone.js')) && finished.some((u) => u.endsWith('/a.png')), JSON.stringify({ pending: [...pending].map((r) => r.url()), failed, finished }));
}
{ // the rest of playwright's slice the probes call: a context's userAgent, unroute, and a waitForFunction whose poll never settles
  const { launchCdp } = await import('../harness/cdp-pw.mjs');
  let sawUA = '';
  const srv = Bun.serve({ port: 0, fetch: (r) => { const u = new URL(r.url); if (u.pathname === '/') sawUA = r.headers.get('user-agent') ?? ''; return new Response(u.pathname === '/r.txt' ? 'server' : '<link rel="icon" href="data:,">', { headers: { 'content-type': u.pathname === '/' ? 'text/html' : 'text/plain' } }); } });
  const b = await launchCdp(), UA = 'cdp-pw-ua-sentinel (Linux; Android 14) Mobile';
  const row = async (name: string, f: () => Promise<[boolean, unknown]>) => { try { const [ok, d] = await f(); check(name, ok, JSON.stringify(d)); } catch (e) { check(name, false, String(e)); } };
  try {
    const ctx = await b.newContext({ userAgent: UA }); const pg = await ctx.newPage();
    await pg.goto(`http://127.0.0.1:${srv.port}/`);
    await row('cdp-pw: newContext({userAgent}) is the page\'s navigator.userAgent and its requests\' header', async () => { const nav = await pg.evaluate(() => navigator.userAgent); return [nav === UA && sawUA === UA, { nav, sawUA }]; });
    const get = () => pg.evaluate(() => fetch('/r.txt').then((r) => r.text()));
    await row('cdp-pw: unroute stops a route, and the request reaches the server again', async () => {
      await pg.route('**/r.txt', (r: any) => r.fulfill({ body: 'routed' })); const a = await get();
      await pg.unroute('**/r.txt'); const z = await get(); return [a === 'routed' && z === 'server', { a, z }]; });
    await row('cdp-pw: a route\'s request().headers() are the request\'s, names lower-cased as playwright (library-badge-probe reads the rebuild\'s Authorization)', async () => {
      let h: any = null;
      await pg.route('**/h.txt', (r: any) => { h = r.request().headers(); return r.fulfill({ body: 'ok' }); });
      // bounded: a route whose handler throws never answers (library-badge-probe's 420 s)
      await pg.evaluate(() => fetch('/h.txt', { method: 'POST', headers: { Authorization: 'Bearer sentinel', 'X-Probe': 'Two' }, signal: AbortSignal.timeout(5000) }).then((r) => r.text(), () => 'timed out'));
      await pg.unroute('**/h.txt'); return [h?.authorization === 'Bearer sentinel' && h?.['x-probe'] === 'Two' && !('Authorization' in (h ?? {})), h]; });
    await row('cdp-pw: waitForFunction ends at its timeout when the page\'s promise never settles', async () => {
      const t0 = performance.now(); let threw = false;
      try { await pg.waitForFunction(() => new Promise(() => {}), null, { timeout: 1500 }); } catch { threw = true; }
      const s = (performance.now() - t0) / 1000; return [threw && s < 15, { threw, s }]; });
  } finally { await b.close(); srv.stop(true); }
}
{ // cdp-pw's keys: macOS reads nativeVirtualKeyCode as a Mac key code, where the Windows VK codes cdp-pw has are other
  // keys, and Chrome there floods the page with keydowns of a key never released (#359's xr-confirm: one KeyW typed
  // "wwww…" into every later field, on macos-latest only). So no key event sends it: the builder row, the row on what a
  // real press sent (page._sent, every Input.dispatchKeyEvent as sent: red if keyEvent builds its own params again), and
  // the press row, which is the flood itself (red only where Chrome floods: macOS). Mutation: add the field in keyParams
  const { launchCdp, keyParams } = await import('../harness/cdp-pw.mjs');
  const W = { key: 'w', code: 'KeyW', vk: 87, text: 'w' };
  const built = [keyParams('keyDown', W), keyParams('keyUp', W)];
  check('cdp-pw: a key event carries no nativeVirtualKeyCode (a Windows VK on macOS is another key), and its code and Windows VK',
    built.every((p: any) => !('nativeVirtualKeyCode' in p) && p.windowsVirtualKeyCode === 87 && p.code === 'KeyW'), JSON.stringify(built));
  const b = await launchCdp(); let got: any = null, sent: any[] = [];
  try {
    const pg = await b.page();
    await pg.evaluate(() => { document.body.innerHTML = '<input id="f">'; (globalThis as any).__downs = 0; addEventListener('keydown', () => { (globalThis as any).__downs++; }, true); document.getElementById('f')!.focus(); return true; });
    pg._sent.length = 0;
    await pg.keyboard.press('KeyW');
    sent = [...pg._sent];
    await pause('the row is that nothing more arrives: a flood is thousands of keydowns a second, so 750 ms after the keyup shows it', 750);
    got = await pg.evaluate(() => ({ value: (document.getElementById('f') as HTMLInputElement).value, downs: (globalThis as any).__downs }));
  } catch (e) { got = { threw: String(e) }; } finally { await b.close(); }
  check('cdp-pw: a real press sends a keyDown and a keyUp, neither with nativeVirtualKeyCode',
    sent.length === 2 && sent[0].type === 'keyDown' && sent[1].type === 'keyUp' && sent.every((p) => !('nativeVirtualKeyCode' in p)), JSON.stringify(sent));
  check(`cdp-pw: one press of KeyW is one keydown and one "w" (${process.platform})`, got?.value === 'w' && got?.downs === 1, JSON.stringify(got));
}
{ // playwright's slice the ungated probes stalled on (#333 backlog G6-003/004/005, G4-108/110): each row names the probe
  const { launchCdp } = await import('../harness/cdp-pw.mjs');
  const PAGE = '<link rel="icon" href="data:,"><input id="in"><div id="box"><button id="b" onclick="this.dataset.n=(+(this.dataset.n||0))+1">b</button></div>';
  const srv = Bun.serve({ port: 0, fetch: (r) => { const u = new URL(r.url); return new Response(u.pathname === '/' ? PAGE : 'server', { headers: { 'content-type': u.pathname === '/' ? 'text/html' : 'text/plain' } }); } });
  const b = await launchCdp(), at = `http://127.0.0.1:${srv.port}/`, msgs: string[] = [];
  const row = async (name: string, f: () => Promise<[boolean, unknown]>) => { try { const [ok, d] = await f(); check(name, ok, JSON.stringify(d)); } catch (e) { check(name, false, String(e)); } };
  try {
    const ctx = await b.newContext();
    await row('cdp-pw: a context\'s route() applies to the pages it opens (logo-probe)', async () => {
      await ctx.route('**/r.txt', (r: any) => r.fulfill({ body: 'ctx-routed' }));
      const p = await ctx.newPage(); await p.goto(at); const got = await p.evaluate(() => fetch('/r.txt').then((r) => r.text()));
      return [got === 'ctx-routed', { got }]; });
    await row('cdp-pw: a page\'s own route answers before its context\'s, and the latest route first; a context\'s unroute leaves the page\'s, as playwright (review #375 4; cold review C2 nit)', async () => {
      await ctx.route('**/u.txt', (r: any) => r.fulfill({ body: 'ctx' }));
      const p = await ctx.newPage(); await p.goto(at);
      const fetchU = () => p.evaluate(() => fetch('/u.txt').then((r) => r.text()));
      const ctxOnly = await fetchU();
      await p.route('**/u.txt', (r: any) => r.fulfill({ body: 'page' })); const pageFirst = await fetchU();
      await p.route('**/u.txt', (r: any) => r.fulfill({ body: 'page-later' })); const latest = await fetchU();
      await ctx.unroute('**/u.txt'); const after = await fetchU(); await p.close();
      return [ctxOnly === 'ctx' && pageFirst === 'page' && latest === 'page-later' && after === 'page-later', { ctxOnly, pageFirst, latest, after }]; });
    await row('cdp-pw: a context\'s route() added after a page opened applies to that page too (review #375 24)', async () => {
      // a context with no route yet: its page opened with nothing to intercept, so the route must reach it after the fact
      const c3 = await b.newContext(); const p = await c3.newPage(); await p.goto(at);
      await c3.route('**/late.txt', (r: any) => r.fulfill({ body: 'ctx-late' }));
      const got = await p.evaluate(() => fetch('/late.txt').then((r) => r.text())); await c3.close();
      return [got === 'ctx-late', { got }]; });
    await row('cdp-pw: a context\'s route() still reaches its open pages after one of them closed (review #375 13)', async () => {
      const c2 = await b.newContext(); const p1 = await c2.newPage(), p2 = await c2.newPage(); await p2.goto(at); await p1.close();
      let err = ''; try { await c2.route('**/c.txt', (r: any) => r.fulfill({ body: 'ctx2' })); } catch (e) { err = String(e); }
      const got = await p2.evaluate(() => fetch('/c.txt').then((r) => r.text())); await c2.close();
      return [!err && got === 'ctx2', { err, got }]; });
    const pg = await b.page(); await pg.goto(at);
    pg.on('console', (m: any) => msgs.push(m.text()));
    // #b counts its clicks: each row that reads the count starts it from zero, so a row that threw can't leave one behind (review #375 21)
    const resetB = () => pg.evaluate(() => { delete (document.getElementById('b') as any).dataset.n; });
    const countB = () => pg.evaluate(() => (document.getElementById('b') as any).dataset.n ?? '0');
    // an overlay over the whole page that counts the clicks it takes; only the row removes it (never a timer)
    const cover = (id: string, css = 'position:fixed;inset:0;background:#000') => pg.evaluate(([i, c]) => { const o = document.createElement('div'); o.id = i; o.style.cssText = c; o.onclick = () => { o.dataset.hit = String(+(o.dataset.hit ?? 0) + 1); }; document.body.append(o); }, [id, css]);
    const uncover = (id: string) => pg.evaluate((i) => { const o = document.getElementById(i); const h = o?.dataset.hit ?? '0'; o?.remove(); return h; }, id);
    // a pointer action that waits for the target: still pending with the overlay up (it had time to land, and didn't), done
    // on the target once the row removes it. One that never checks lands on the overlay instead (review #375 18, 3)
    const waitsOutCover = async (act: () => Promise<unknown>) => {
      await resetB(); await cover('cover'); let settled = false, err = '';
      const p = act().then(() => { settled = true; }, (e) => { settled = true; err = String(e); });
      await pause('a click that ignores the overlay has this long to land on it', 600);
      const pendingWhileCovered = !settled, overlayHits = await uncover('cover'); await p;
      return { pendingWhileCovered, overlayHits, n: await countB(), err };
    };
    await row('cdp-pw: console text renders an object, an array, null and undefined as playwright does (boot-check\'s body mark)', async () => {
      await pg.evaluate(() => { console.log('[boot] ready in', 12, { body: 3, why: 'ok' }, [1, 'a'], null, undefined); });
      await until('the console line arrives', () => msgs.some((t) => t.startsWith('[boot]')), { ms: 10_000 });
      const t = msgs.find((x) => x.startsWith('[boot]')); return [t === "[boot] ready in 12 {body: 3, why: ok} [1, a] null undefined", t]; });
    await row('cdp-pw: locator evaluate() hands the element and the arg (lite-banner-probe)', async () => {
      const v = await pg.locator('#in').evaluate((el: any, a: string) => el.id + a, '!'); return [v === 'in!', v]; });
    await row('cdp-pw: locator pressSequentially() types into the element (lite-banner-probe)', async () => {
      await pg.locator('#in').pressSequentially('abc'); const v = await pg.evaluate(() => (document.getElementById('in') as any).value); return [v === 'abc', v]; });
    await row('cdp-pw: click({timeout}) waits out its timeout and then gives up, not a fixed 30 s and not at once (picture-editor-probe; review #375 20)', async () => {
      const t0 = performance.now(); let threw = false; try { await pg.click('#absent', { timeout: 1000 }); } catch { threw = true; }
      const s = (performance.now() - t0) / 1000; return [threw && s >= 0.95 && s < 15, { threw, s }]; });
    await row('cdp-pw: click waits until the target, not an overlay over it, takes the pointer (lite-banner-probe: the splash; review #375 18)', async () => {
      const r = await waitsOutCover(() => pg.click('#b', { timeout: 30_000 })); return [r.pendingWhileCovered && r.overlayHits === '0' && r.n === '1' && !r.err, r]; });
    await row('cdp-pw: an element handle\'s click waits for the pointer the same way (library-badge-probe; review #375 3)', async () => {
      const h = (await pg.evaluateHandle(() => document.getElementById('b'))).asElement();
      const r = await waitsOutCover(() => h.click({ timeout: 30_000 })); return [r.pendingWhileCovered && r.overlayHits === '0' && r.n === '1' && !r.err, r]; });
    await row('cdp-pw: click({timeout: 0}) waits with no deadline, as playwright (review #375 9)', async () => {
      const r = await waitsOutCover(() => pg.click('#b', { timeout: 0 })); return [r.pendingWhileCovered && r.overlayHits === '0' && r.n === '1' && !r.err, r]; });
    await row('cdp-pw: waitForFunction({timeout: 0}) waits with no deadline too (review #375 9)', async () => {
      let settled = false, err = ''; const p = pg.waitForFunction(() => (window as any).__go === 1, null, { timeout: 0 }).then(() => { settled = true; }, (e) => { settled = true; err = String(e); });
      await pause('a wait that took 0 as a deadline has this long to give up', 600); const pending = !settled;
      await pg.evaluate(() => { (window as any).__go = 1; }); await p; return [pending && !err, { pending, err }]; });
    await row('cdp-pw: click aims at the visible part of a fixed element taller than the window (review #375 6)', async () => {
      await pg.evaluate(() => { const t = document.createElement('div'); t.id = 'tall'; t.style.cssText = 'position:fixed;left:0;top:0;width:120px;height:4000px;background:#08f'; t.onclick = () => { t.dataset.n = '1'; }; document.body.append(t); });
      let err = ''; try { await pg.click('#tall', { timeout: 3000 }); } catch (e) { err = String(e); }
      const n = await pg.evaluate(() => { const t = document.getElementById('tall'); const v = t?.dataset.n ?? '0'; t?.remove(); return v; }); return [!err && n === '1', { err, n }]; });
    await row('cdp-pw: the point the hit check passed is the point clicked: nothing runs between them (review #375 8)', async () => {
      // stand-in for a layout that changes between the check and a second read: #b's second scrollIntoView puts an overlay up
      await resetB();
      await pg.evaluate(() => { const b = document.getElementById('b') as any; let calls = 0; b.scrollIntoView = function () { if (++calls === 2) { const o = document.createElement('div'); o.id = 'late'; o.style.cssText = 'position:fixed;inset:0'; document.body.append(o); } }; });
      let err = ''; try { await pg.click('#b', { timeout: 3000 }); } catch (e) { err = String(e); }
      const late = await uncover('late'); await pg.evaluate(() => { delete (document.getElementById('b') as any).scrollIntoView; }); const n = await countB();
      return [!err && n === '1', { err, n, late }]; });
    await row('cdp-pw: fill and focus reach an input under an opacity:0 overlay at once; only pointer actions hit-check, as playwright (cold review C2-1)', async () => {
      await pg.evaluate(() => { const o = document.createElement('div'); o.id = 'glass'; o.style.cssText = 'position:fixed;inset:0;opacity:0'; document.body.append(o); });
      const t0 = performance.now(); let err = '';
      try { await pg.fill('#in', 'xyz'); await pg.evaluate(() => (document.activeElement as any)?.blur()); await pg.focus('#in'); } catch (e) { err = String(e); }
      const s = (performance.now() - t0) / 1000;   // reported, not judged: a fill that waited on the overlay throws at its 30 s (review #375 19)
      const st = await pg.evaluate(() => { document.getElementById('glass')?.remove(); const i = document.getElementById('in') as any; const r = { v: i.value, focused: document.activeElement === i }; i.value = ''; i.blur(); return r; });
      return [!err && st.v === 'xyz' && st.focused, { err, s, ...st }]; });
    await row('cdp-pw: fill, focus and press reach an input outside the viewport (fixed at left:-9999px), as playwright: no viewport rule for them (round 3)', async () => {
      await pg.evaluate(() => { const i = document.createElement('input'); i.id = 'off'; i.style.cssText = 'position:fixed;left:-9999px;top:0;width:100px'; document.body.append(i); });
      let err = ''; try { await pg.fill('#off', 'hello'); await pg.press('#off', 'End'); } catch (e) { err = String(e).slice(0, 160); }
      const st = await pg.evaluate(() => { const i = document.getElementById('off') as any; const r = { v: i.value, focused: document.activeElement === i }; i.remove(); return r; });
      return [!err && st.v === 'hello' && st.focused, { err, ...st }]; });
    await row('cdp-pw: a force click (by selector or handle), hover or tap on a button outside the viewport throws, as playwright ("Element is outside of the viewport"), never a silent no-op (round 4)', async () => {
      await pg.evaluate(() => { const b = document.createElement('button'); b.id = 'offb'; b.textContent = 'x'; b.style.cssText = 'position:fixed;left:-9999px;top:0;width:100px'; b.onclick = () => { b.dataset.n = '1'; }; document.body.append(b); });
      const tryIt = async (f: () => Promise<unknown>) => { try { await f(); return ''; } catch (e) { return String(e).slice(0, 160); } };
      const bySel = await tryIt(() => pg.click('#offb', { force: true, timeout: 3000 }));
      const h = (await pg.evaluateHandle(() => document.getElementById('offb'))).asElement();
      const byHandle = await tryIt(() => h.click({ force: true, timeout: 3000 }));
      const hov = await tryIt(() => pg.hover('#offb', { force: true, timeout: 3000 }));
      const tap = await tryIt(() => pg.tap('#offb', { force: true, timeout: 3000 }));
      const locHov = await tryIt(() => pg.locator('#offb').hover({ force: true, timeout: 3000 }));
      const n = await pg.evaluate(() => { const b = document.getElementById('offb'); const v = b?.dataset.n ?? '0'; b?.remove(); return v; });
      const out = (x: string) => /outside of the viewport/.test(x);
      return [out(bySel) && out(byHandle) && out(hov) && out(tap) && out(locHov) && n === '0', { bySel, byHandle, hov, tap, locHov, n }]; });
    await row('cdp-pw: click({force:true}) skips the hit-target wait, as playwright (it lands on what is on top)', async () => {
      await pg.evaluate(() => { const o = document.createElement('div'); o.id = 'glass'; o.style.cssText = 'position:fixed;inset:0;opacity:0'; o.onclick = () => { o.dataset.hit = '1'; }; document.body.append(o); });
      // the overlay stays up throughout: a click that waited on it throws at its timeout, so no clock is judged (review #375 19)
      let err = ''; try { await pg.click('#b', { force: true, timeout: 3000 }); } catch (e) { err = String(e); }
      const hit = await pg.evaluate(() => { const o = document.getElementById('glass'); const h = o?.dataset.hit ?? '0'; o?.remove(); return h; });
      return [!err && hit === '1', { err, hit }]; });
    await row('cdp-pw: evaluateHandle(...).asElement() is an element handle: $, click, evaluate (library-badge-probe)', async () => {
      await resetB(); const box = (await pg.evaluateHandle(() => document.getElementById('box'))).asElement();
      const btn = await box?.$('#b'); await btn?.click(); await btn?.click();
      const n = await btn?.evaluate((e: any, k: string) => e.dataset[k], 'n');
      const none = (await pg.evaluateHandle(() => 7)).asElement();
      return [n === '2' && none === null && (await box.$('#nope')) === null, { n, none }]; });
    await row('cdp-pw: evaluate and a handle\'s jsonValue keep -0, NaN, Infinity and a bigint (review #375 10)', async () => {
      const bare = { negZero: await pg.evaluate(() => -0), nan: await pg.evaluate(() => NaN), inf: await pg.evaluate(() => Infinity), big: await pg.evaluate(() => 2n ** 70n) };
      const viaHandle = { negZero: await (await pg.evaluateHandle(() => -0)).jsonValue(), big: await (await pg.evaluateHandle(() => 5n)).jsonValue() };
      const okv = Object.is(bare.negZero, -0) && Number.isNaN(bare.nan) && bare.inf === Infinity && bare.big === 2n ** 70n && Object.is(viaHandle.negZero, -0) && viaHandle.big === 5n;
      return [okv, { bare: Object.fromEntries(Object.entries(bare).map(([k, v]) => [k, Object.is(v, -0) ? '-0' : String(v)])), viaHandle: Object.fromEntries(Object.entries(viaHandle).map(([k, v]) => [k, Object.is(v, -0) ? '-0' : String(v)])) }]; });
  } finally { await b.close(); srv.stop(true); }
}
{ // launchBrowser's seeds reach every page a probe opens: page() and a context the probe shapes itself (viewport, UA,
  // touch). Without them a loss reloads the page (gpu-lost.js) and starts the probe's state over (Neon #453 r1: four HUD
  // probes' newContext pages had none). Judged by gpu-lost.js's own rule: the first real loss stops, never reloads.
  const { launchBrowser } = await import('../harness/probe-harness.mjs');
  const { gpuLostAction } = await import('../../client/lib/render/gpu-lost.js');
  const srv = Bun.serve({ port: 0, fetch: () => new Response('<link rel="icon" href="data:,">', { headers: { 'content-type': 'text/html' } }) });
  const { browser, page, close } = await launchBrowser();
  const seeded = async (pg: any) => { await pg.goto(`http://127.0.0.1:${srv.port}/`);
    const s = await pg.evaluate(() => ({ lost: sessionStorage.getItem('ew-gpu-lost'), mic: localStorage.getItem('ew-vr-mic-choice') }));
    let recent: unknown = null; try { recent = JSON.parse(s.lost ?? 'null'); } catch { /* not a list: red below */ }
    return { ...s, reload: Array.isArray(recent) ? gpuLostAction(Date.now(), recent).reload : 'no list' }; };
  let got: any = null;
  try { got = { page: await seeded(await page()), ctx: await seeded(await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage()) }; }
  catch (e) { got = { threw: String(e) }; } finally { await close(); srv.stop(true); }
  check("probe-harness: page() and browser.newContext() pages both start at gpulost.js's stop rule (a loss never reloads) and with the VR mic answered",
    !!got?.page && !!got?.ctx && [got.page, got.ctx].every((x: any) => x.reload === false && x.mic === 'later'), JSON.stringify(got));
}
{ // asking a page whether its GPU is gone changes nothing in it: on a page that never loaded core.js (a lite page, a boot
  // that died) the question must not start a renderer (Neon #453 r3: an import('/lib/core.js') in the question did). Here
  // core.js is a stub that marks the page booted if anything loads it
  const { askGpuGone } = await import('../harness/gpu-noise.ts');
  const { launchCdp } = await import('../harness/cdp-pw.mjs');
  const srv = Bun.serve({ port: 0, fetch: (r) => new URL(r.url).pathname === '/lib/core.js'
    ? new Response("globalThis._r = { booted: true }; document.body.prepend(document.createElement('canvas'));", { headers: { 'content-type': 'text/javascript' } })
    : new Response('<link rel="icon" href="data:,"><body></body>', { headers: { 'content-type': 'text/html' } }) });
  const b = await launchCdp(); let got: any = null;
  try { const pg = await b.page(); await pg.goto(`http://127.0.0.1:${srv.port}/`);
    const gone = await askGpuGone((x: string) => pg.evaluate(x));
    got = { gone, ...(await pg.evaluate(() => ({ r: !!(globalThis as any)._r, canvases: document.querySelectorAll('canvas').length }))) }; }
  catch (e) { got = { threw: String(e) }; } finally { await b.close(); srv.stop(true); }
  check("gpu-noise: asking a page that never loaded core.js whether its GPU is gone loads nothing (no _r, no canvas) and says not gone",
    got?.gone === false && got?.r === false && got?.canvases === 0, JSON.stringify(got));
}
{ // a suite the gate kills leaves only what it printed: the browser harness says, as it goes, what the suite is waiting for
  const { connectBrowser } = await import('../harness/cdp-pw.mjs');
  const said: string[] = [], real = console.error; console.error = (l) => { said.push(String(l)); };
  const b = await connectBrowser({ sayMs: 200 });
  try { const pg = await b.page(); void pg.evaluate('new Promise(() => { /* a hung import */ })').catch(() => {});
    await tryUntil('a line about the hung call', () => said.some((l) => /hung import/.test(l)), { ms: 10_000 }); }
  finally { await b.close(); console.error = real; }
  check('cdp-pw: a suite waiting on the page says so as it goes, naming the call that never answered', said.some((l) => /^\[browser\] \d+ s since launch: \d+ calls answered, waiting \d+ s for Runtime\.evaluate new Promise.*hung import/.test(l)), JSON.stringify(said.slice(-2)));
}
{ // a browser that stops answering before any page is loaded is a launch that failed: said, and started afresh once. The browser
  // here is a fake: it answers `takes` calls of its nth launch, then nothing
  const name = 'cdp-pw: a browser that stops answering at its first page is named, killed and started afresh, once';
  if (process.platform === 'win32') na(name, 'the fake browser is a script with a #! line');
  else {
    const { connectBrowser } = await import('../harness/cdp-pw.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'fake-browser-')), exe = join(dir, 'chrome'), pids = join(dir, 'pids');
    writeFileSync(exe, `#!${process.execPath}
const fs = require('fs'), port = +process.argv.map((a) => /debugging-port=(.*)/.exec(a)?.[1]).find(Boolean);
fs.appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n'); let left = JSON.parse(process.env.FAKE_TAKES)[fs.readFileSync(${JSON.stringify(pids)}, 'utf8').trim().split('\\n').length - 1];
Bun.serve({ port, hostname: '127.0.0.1', fetch: (r, s) => s.upgrade(r) ? undefined : Response.json({ webSocketDebuggerUrl: 'ws://127.0.0.1:' + port + '/' }),
  websocket: { message(ws, m) { const { id, method } = JSON.parse(m); if (left-- <= 0) return; ws.send(JSON.stringify({ id, result: { browserContextId: 'c', targetId: 't', sessionId: 's' } })); if (method === 'Browser.close') setTimeout(() => process.exit(0), 20); } } });
`, { mode: 0o755 });
    const run = async (takes: number[]) => {
      rmSync(pids, { force: true }); process.env.FAKE_TAKES = JSON.stringify(takes); const said: string[] = [], real = console.log; console.log = (l) => { said.push(String(l)); };
      let threw = ''; try { const b = await connectBrowser({ exe, firstMs: 1500 }); try { await b.page(); } finally { await b.close(); } } catch (e) { threw = String(e); } finally { console.log = real; delete process.env.FAKE_TAKES; }
      const all = readFileSync(pids, 'utf8').trim().split('\n').map(Number), alive = all.filter((p) => { try { process.kill(p, 0); return true; } catch { return false; } }).length;
      return { launches: all.length, alive, threw, flaky: said.filter((l) => l.startsWith('FLAKY browser-launch: ') && /Emulation\.setDeviceMetricsOverride: timed out/.test(l)).length };
    };
    const good = await run([999]), once = await run([7, 999]), twice = await run([7, 7]); rmSync(dir, { recursive: true, force: true });
    check(name, good.launches === 1 && !good.threw && good.flaky === 0 && once.launches === 2 && !once.threw && once.flaky === 1 && once.alive === 0
      && twice.launches === 2 && twice.flaky === 1 && /stopped answering before any page was loaded/.test(twice.threw) && twice.alive === 0, JSON.stringify({ good, once, twice }));
  }
}
{ // Windows' random local ports lose about 1 connection in 16,000 (chrome.ts WIN_FEATURES): with them off, each new connection
  // takes the next port up. Red if a Chromium renames the feature, which nothing else here would notice
  const name = 'chromeArgs: on Windows a page\'s new connections take one local port after another';
  if (process.platform !== 'win32') na(name, 'only Windows has the feature');
  else {
    const { launchCdp } = await import('../harness/cdp-pw.mjs');
    const ports: number[] = [], srv = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (r, sv) => { if (new URL(r.url).pathname === '/n') ports.push(sv.requestIP(r)!.port);
      return new Response('<link rel="icon" href="data:,">', { headers: { 'content-type': 'text/html', connection: 'close' } }); } });
    const b = await launchCdp(); let threw = '';
    try { const pg = await b.page(); await pg.goto(`http://127.0.0.1:${srv.port}/`); await pg.evaluate(async () => { for (let i = 0; i < 40; i++) await (await fetch('/n', { cache: 'no-store' })).text(); }); }
    catch (e) { threw = String(e); } finally { await b.close(); srv.stop(true); }
    const near = ports.filter((p, i) => i && p > ports[i - 1] && p - ports[i - 1] <= 64).length;
    check(name, ports.length === 40 && near >= 35, JSON.stringify({ threw, near, ports: ports.slice(0, 12) }));
  }
}
console.log(`${tally.passed} passed, ${tally.failed} failed${tally.nas ? `, ${tally.nas} not applicable` : ''}`);
process.exit(tally.failed ? 1 : 0);

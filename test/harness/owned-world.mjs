// owned-world: a world server this run owns, proved by the nonce it echoes on /version. No browser: a suite that only needs
// a server imports this, and test/harness/probe-harness.mjs re-exports it for the probes.
import { freePort, scratchState, ownChild } from './harness.ts';
import { tryUntil } from '../gate/wait.ts';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, constants as osConstants } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

/** Spawn a world server this run OWNS, prove it's ours, return origin + teardown. `live: "http://host:port"` probes a
 *  deployment instead (identity unchecked). */
const LIVE_CHILDREN = new Set(), scratchOf = new Map();
let signalsArmed = false;
function armSignals() {
  if (signalsArmed) return; signalsArmed = true;
  const onSignal = (sig) => {
    for (const c of LIVE_CHILDREN) { try { c.kill('SIGKILL'); } catch { /* gone */ } try { rmSync(scratchOf.get(c), { recursive: true, force: true }); } catch {} }
    process.exit(128 + (osConstants.signals[sig] ?? 15));   // the shell's code for that signal: 130, 143, 129
  };
  // SIGHUP: a closed terminal (or console window on Windows) ends the probe as Ctrl-C does
  process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal); process.once('SIGHUP', onSignal);
  // an UNCAUGHT throw skips the signal handlers: the same sweep here, so every probe is covered with or without try/finally
  const onThrow = (err) => {
    for (const c of LIVE_CHILDREN) { try { c.kill('SIGKILL'); } catch { /* gone */ } try { rmSync(scratchOf.get(c), { recursive: true, force: true }); } catch {} }
    console.error(err?.stack ?? String(err));
    process.exit(1);
  };
  process.once('uncaughtException', onThrow); process.once('unhandledRejection', onThrow);
}

// `worlds`: founded in the scratch WORLDS_DIR before boot. The server never founds on join (a name with no world is
// refused), so a page reaching ?world=<name> needs it founded; staging and commons always are. `owner` founds them.
export async function ownedWorld({ live = null, key = process.env.JOIN_KEY || 'dev', env: extraEnv = {}, worlds = [], owner = 'owner' } = {}) {
  if (live) return { origin: live, key, owned: false, close: async () => {} };
  const PORT = freePort(8981);   // the nonce echo is what rejects another run's server
  const scratch = mkdtempSync(join(tmpdir(), 'probe-'));
  const NONCE = randomUUID();
  // process.execPath only works under bun (node can't run TS): an absolute bun serves both; BUN_PATH overrides
  const BUN = process.execPath.includes('bun') ? process.execPath
    : (process.env.BUN_PATH || 'bun');
  for (const name of new Set(['staging', 'commons', ...worlds])) {
    const r = spawnSync(BUN, ['tools/world.ts', 'found', name, '--owner', owner], { env: { ...process.env, ...scratchState(extraEnv.OPT_DIR), WORLDS_DIR: scratch, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, encoding: 'utf8' });   // tools/world.ts loads config.ts, which makes OPT_DIR
    if (r.status !== 0) { try { rmSync(scratch, { recursive: true, force: true }); } catch {} throw new Error(`ownedWorld: founding "${name}" failed: ${r.stdout}${r.stderr}`); }
  }
  const srv = ownChild(spawn(BUN, ['server/server.ts'], {
    // SKIP_OPT_SWEEP by default: a probe server needs no variants, and the sweeps cost its boot. A probe that wants them
    // passes it in env. Its store and relay incarnation are scratch too (scratchState), never the checkout's assets/opt
    env: { ...process.env, SKIP_OPT_SWEEP: '1', PORT: String(PORT), JOIN_TOKEN: key, WORLDS_DIR: scratch,
           EIDO_BOOT_NONCE: NONCE, ...extraEnv, ...scratchState(extraEnv.OPT_DIR) },
    stdio: ['ignore', 'ignore', 'ignore'],
  }));
  const origin = `http://127.0.0.1:${PORT}`;
  // identity is the nonce echo ONLY (/version echoes EIDO_BOOT_NONCE): a responder without it fails at once. Every live
  // child dies with us on SIGINT, SIGTERM or an uncaught throw, even mid-poll (one handler over a module-level set).
  LIVE_CHILDREN.add(srv); scratchOf.set(srv, scratch); armSignals();
  const verdict = await proveOwned(origin, NONCE, { alive: () => (srv.exitCode === null ? true : `exited ${srv.exitCode}`) });
  const ours = verdict.ours, reason = verdict.reason;
  const close = async () => {
    LIVE_CHILDREN.delete(srv); scratchOf.delete(srv);
    try { srv.kill('SIGTERM'); } catch { /* gone */ }
    await new Promise((r) => { const t = setTimeout(() => { try { srv.kill('SIGKILL'); } catch {} r(); }, 3000);
      srv.once('exit', () => { clearTimeout(t); r(); }); });
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  if (!ours) { await close(); throw new Error(`owned world never came up as OURS (${reason})`); }
  return { origin, key, owned: true, close };
}

/** The identity check alone, so a test can show the NEGATIVE (a responder without our nonce is refused). Polls
 *  `origin`/version up to `attempts` times, 250ms apart; `alive()` is true while the awaited thing could still come
 *  up, else a reason string. Resolves { ours, reason }. */
export async function proveOwned(origin, nonce, { attempts = 60, alive = () => true } = {}) {
  let ours = false, reason = 'never answered';
  await tryUntil('the server proves it is ours', async () => {
    const a = alive();
    if (a !== true) { reason = String(a); return true; }
    try {
      const v = await (await fetch(`${origin}/version`, { signal: AbortSignal.timeout(1000) })).json();
      if (v.nonce === undefined) { reason = 'responder has no nonce field (stale pre-nonce listener)'; return true; }
      ours = v.nonce === nonce;
      if (!ours) reason = 'wrong nonce (not our child)';
      return true;
    } catch { return false; /* not up yet */ }
  }, { ms: attempts * 250, step: 250 });
  return { ours, reason };
}

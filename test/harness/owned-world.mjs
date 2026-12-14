// owned-world: a world server this run owns, proved by the nonce it echoes on /version. No browser: a suite that only needs
// a server imports this, and test/harness/probe-harness.mjs re-exports it for the probes.
import { ownedChild, scratchState, foundWorlds } from './harness.ts';
import { tryUntil } from '../gate/wait.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, constants as osConstants } from 'node:os';
import { join } from 'node:path';

/** Spawn a world server this run OWNS, prove it's ours, return origin + teardown. `live: "http://host:port"` probes a
 *  deployment instead (identity unchecked). */
const LIVE_CHILDREN = new Set(), LIVE_SCRATCHES = new Set();
let signalsArmed = false;
function armSignals() {
  if (signalsArmed) return; signalsArmed = true;
  const sweep = () => {
    for (const c of LIVE_CHILDREN) try { c.kill('SIGKILL'); } catch { /* gone */ }
    for (const d of LIVE_SCRATCHES) try { rmSync(d, { recursive: true, force: true }); } catch {}
  };
  // SIGHUP: a closed terminal (or console window on Windows) ends the probe as Ctrl-C does
  const onSignal = (sig) => { sweep(); process.exit(128 + (osConstants.signals[sig] ?? 15)); };   // the shell's code for that signal: 130, 143, 129
  process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal); process.once('SIGHUP', onSignal);
  // an UNCAUGHT throw skips the signal handlers: the same sweep here, so every probe is covered with or without try/finally
  const onThrow = (err) => { sweep(); console.error(err?.stack ?? String(err)); process.exit(1); };
  process.once('uncaughtException', onThrow); process.once('unhandledRejection', onThrow);
}

// `worlds`: founded in the scratch WORLDS_DIR before boot. The server never founds on join (a name with no world is
// refused), so a page reaching ?world=<name> needs it founded; staging and commons always are. `owner` founds them.
export async function ownedWorld({ live = null, key = process.env.JOIN_KEY || 'dev', env: extraEnv = {}, worlds = [], owner = 'owner' } = {}) {
  if (live) return { origin: live, key, owned: false, close: async () => {} };
  const scratch = mkdtempSync(join(tmpdir(), 'probe-'));
  LIVE_SCRATCHES.add(scratch);
  armSignals();
  let child;
  try {
    foundWorlds(scratch, [...new Set(['staging', 'commons', ...worlds])], owner, extraEnv.OPT_DIR);
    child = await ownedChild({
      entry: 'server/server.ts',
      from: 8981,
      startMs: 25_000,
      name: 'owned world',
      // SKIP_OPT_SWEEP by default: a probe server needs no variants, and the sweeps cost its boot. A probe that wants them
      // passes it in env. Its store and relay incarnation are scratch too (scratchState), never the checkout's assets/opt
      env: (port, nonce) => ({
        ...process.env, SKIP_OPT_SWEEP: '1', PORT: String(port), JOIN_TOKEN: key, WORLDS_DIR: scratch,
        EIDO_BOOT_NONCE: nonce, ...extraEnv, ...scratchState(extraEnv.OPT_DIR),
      }),
      // identity is the nonce echo ONLY (/version echoes EIDO_BOOT_NONCE): a squatter/impostor retries on a fresh port
      healthy: async (port, nonce) => {
        const r = await fetch(`http://127.0.0.1:${port}/version`, { signal: AbortSignal.timeout(1000) });
        let v = null; try { v = await r.json(); } catch {}
        return v?.nonce === nonce ? true : 'taken';
      },
    });
  } catch (e) {
    LIVE_SCRATCHES.delete(scratch);
    try { rmSync(scratch, { recursive: true, force: true }); } catch {}
    throw new Error(`owned world never came up as OURS (${e instanceof Error ? e.message : String(e)})`);
  }
  LIVE_CHILDREN.add(child.proc);
  const origin = `http://127.0.0.1:${child.port}`;
  const close = async () => {
    LIVE_CHILDREN.delete(child.proc); LIVE_SCRATCHES.delete(scratch);
    await child.close();
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* best effort */ }
  };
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

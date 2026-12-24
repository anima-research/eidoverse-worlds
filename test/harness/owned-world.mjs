// owned-world: a world server this run owns, proved by the nonce it echoes on /health. No browser: a suite that only needs
// a server imports this, and test/harness/probe-harness.mjs re-exports it for the probes.
import { ownedChild, serverHealthy, scratchState, createTestWorlds } from './harness.ts';
import { tryUntil } from '../gate/wait.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Spawn a world server this run OWNS, prove it's ours, return origin + teardown. `live: "http://host:port"` probes a
 *  deployment instead (identity unchecked). Child reaping on exit and SIGINT/SIGTERM/SIGHUP lives in harness.ts ownChild. */
const LIVE_SCRATCHES = new Set();
let scratchExitArmed = false;
function armScratchCleanup() {
  if (scratchExitArmed) return; scratchExitArmed = true;
  process.on('exit', () => {
    for (const d of LIVE_SCRATCHES) try { rmSync(d, { recursive: true, force: true }); } catch {}
  });
}

// `worlds`: founded in the scratch WORLDS_DIR before boot. The server never founds on join (a name with no world is
// refused), so a page reaching ?world=<name> needs it founded; staging and commons always are. `owner` founds them.
export async function ownedWorld({ live = null, key = process.env.JOIN_KEY || 'dev', rendererKey = process.env.RENDERER_TOKEN || (live ? '' : 'dev-renderer'), env: extraEnv = {}, worlds = [], owner = 'owner' } = {}) {
  if (live) return { origin: live, key, rendererKey, owned: false, close: async () => {} };
  const scratch = mkdtempSync(join(tmpdir(), 'probe-'));
  LIVE_SCRATCHES.add(scratch);
  armScratchCleanup();
  let child;
  try {
    createTestWorlds(scratch, [...new Set(['staging', 'commons', ...worlds])], owner, extraEnv.OPT_DIR);
    child = await ownedChild({
      entry: 'server/server.ts',
      from: 8981,
      startMs: 25_000,
      name: 'owned world',
      // SKIP_OPT_SWEEP by default: a probe server needs no variants, and the sweeps cost its boot. A probe that wants them
      // passes it in env. Its store and relay incarnation are scratch too (scratchState), never the checkout's assets/opt
      env: (port, nonce) => ({
        ...process.env, SKIP_OPT_SWEEP: '1', JOIN_TOKEN: key, RENDERER_TOKEN: rendererKey, ...extraEnv, ...scratchState(extraEnv.OPT_DIR),
        PORT: String(port), WORLDS_DIR: scratch, BENCH_NONCE: nonce,
      }),
      healthy: (port, nonce) => serverHealthy(port, nonce, { timeoutMs: 1000 }),
    });
  } catch (e) {
    LIVE_SCRATCHES.delete(scratch);
    try { rmSync(scratch, { recursive: true, force: true }); } catch {}
    throw new Error(`owned world never came up as OURS (${e instanceof Error ? e.message : String(e)})`);
  }
  const origin = `http://127.0.0.1:${child.port}`;
  const close = async () => {
    LIVE_SCRATCHES.delete(scratch);
    await child.close();
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  return { origin, key, rendererKey, owned: true, close };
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

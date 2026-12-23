// surface-matrix-owned.ts — B3 (#57 review): owns the server that
// surface-test.py inspects. The python matrix assumed an externally prepared
// server at SURF_URL, so its checked-in results could not prove WHICH server
// they described. This wrapper is the ownership layer: a pid-derived port, scratch
// worlds dir, per-run join token, child diagnostics preserved. Ownership is the
// house's proof (test/harness/owned-world.mjs proveOwned): /version echoes the
// nonce this run gave its child, so a foreign server on the port, open or not, is
// refused before the matrix runs (bot #453 18: a join with our token used to pass
// an open server that happened to have an `ownprobe` world).
//
//   bun test/labs/surface-matrix-owned.ts
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createTestWorlds, scratchState } from "../harness/harness.ts";
import { proveOwned } from "../harness/owned-world.mjs";

const PORT = 8420 + (process.pid % 150);
const worldsDir = mkdtempSync(join(tmpdir(), "eido-surfmatrix-"));
createTestWorlds(worldsDir, ["surftest", "elsewhere"]);   // joining never founds a world
const TOK = `surf-${Math.random().toString(36).slice(2, 10)}`;   // per-run fixture
const NONCE = randomUUID();   // what /version must echo for the server to be ours

// Own the AGENT-token fixture too (Antra B1): surface-test.py needs the agent
// bearers that reserve hesp/hesp2/hesp3/watcher2-owner, but this wrapper only
// owned the browser JOIN_TOKEN — so the matrix silently borrowed the checkout's
// mcpl/tokens.json. Write the fixture the matrix relies on and point the server
// at it via AGENT_TOKENS_PATH, so the run proves WHICH tokens produced it.
const agentTokensPath = join(worldsDir, "agent-tokens.json");
writeFileSync(agentTokensPath, JSON.stringify({
  "surf-lab-hesp": { id: "hesp" },
  "surf-lab-hesp2": { id: "hesp2" },
  "surf-lab-hesp3": { id: "hesp3" },
  "surf-lab-w2o": { id: "watcher2-owner" },
  "surf-lab-t5": { id: "t5" },
}));

const server = Bun.spawn(["bun", "server/server.ts"], {
  env: { ...process.env, ...scratchState(), PORT: String(PORT), WORLDS_DIR: worldsDir, JOIN_TOKEN: TOK, AGENT_TOKENS_PATH: agentTokensPath,
    SKIP_OPT_SWEEP: "1", EIDO_BOOT_NONCE: NONCE },
  stdout: "pipe", stderr: "pipe",
});
const drain = async (label: string, stream: unknown) => {
  const text = await new Response(stream as ReadableStream).text().catch(() => "");
  if (text.trim()) console.log(`--- server ${label} (tail) ---\n${text.split("\n").slice(-20).join("\n")}`);
};

let code = 1;
try {
  // readiness + ownership in one: /version answers with OUR nonce, or the matrix never runs
  const { ours, reason } = await proveOwned(`http://127.0.0.1:${PORT}`, NONCE, { attempts: 40, alive: () => (server.exitCode === null ? true : `exited ${server.exitCode}`) });
  if (!ours) throw new Error(`port ${PORT} is not our server (${reason}): refusing to run the matrix against it`);
  console.log(`owned server up on :${PORT} (worlds: ${worldsDir}, per-run token)`);

  const py = Bun.spawn(["python3", "test/labs/surface-test.py"], {
    env: { ...process.env, SURF_URL: `ws://127.0.0.1:${PORT}/ws`, SURF_TOK: TOK },
    stdout: "inherit", stderr: "inherit",
  });
  code = await py.exited;
} catch (e) {
  console.log(`\x1b[31mFATAL\x1b[0m ${(e as Error).message}`);
  server.kill();   // before the drains: they read to the stream's end, which a live child never reaches (the run hung here)
  await drain("out", server.stdout); await drain("err", server.stderr);
} finally {
  server.kill();
}
process.exit(code);

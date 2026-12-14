// test/server/agent-tokens-reload-test.ts — server/auth.ts agentTokens fail-closed hot reload.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/agent-tokens-reload-test.ts
import { chmodSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";

const S = suite("agent-tokens-reload");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const root = mkdtempSync(join(tmpdir(), "agent-tokens-reload-"));
try {
  const liveTokens = join(root, "tokens.json");
  const exampleTokens = join(root, "tokens.example.json");
  writeFileSync(exampleTokens, JSON.stringify({ "public-token": { id: "player" } }));
  writeFileSync(liveTokens, JSON.stringify({ "secret-key": { id: "alice", subs: ["agent:aid1:alice"] } }));
  Object.assign(process.env, { AGENT_TOKENS_PATH: liveTokens, MCPL_TOKENS_EXAMPLE: exampleTokens, SESSIONS_PATH: join(root, "sessions.json") });
  const { agentTokens } = await import("../../server/auth.ts");

  const a = agentTokens();
  check("setup: the valid key authorizes alice", a.byToken.get("secret-key") === "alice" && a.bySub.get("agent:aid1:alice") === "alice");

  writeFileSync(liveTokens, "{ not json");
  const later = new Date(Date.now() + 5_000); utimesSync(liveTokens, later, later);
  const b = agentTokens();
  check("a malformed reload: the old key authorizes nobody", !b.byToken.has("secret-key"), JSON.stringify([...b.byToken]));
  check("...nor the old aid1 sub", !b.bySub.has("agent:aid1:alice"), JSON.stringify([...b.bySub]));
  check("...and alice's name stays reserved against plain joins", b.names.has("alice"), JSON.stringify([...b.names]));

  writeFileSync(liveTokens, "[]");
  const arr = new Date(Date.now() + 7_500); utimesSync(liveTokens, arr, arr);
  const c = agentTokens();
  check("an array reload: authorizes nobody and alice's name stays reserved", !c.byToken.has("secret-key") && c.names.has("alice"), JSON.stringify([...c.names]));

  writeFileSync(liveTokens, JSON.stringify({ "secret-key": { id: "alice" } }));
  const fixed = new Date(Date.now() + 10_000); utimesSync(liveTokens, fixed, fixed);
  check("repaired: the key authorizes again", agentTokens().byToken.get("secret-key") === "alice");

  const kept = statSync(liveTokens).mtime;
  writeFileSync(liveTokens, JSON.stringify({ "other-key": { id: "alice" } })); utimesSync(liveTokens, kept, kept);
  check("a rewrite that keeps the mtime: the removed key authorizes nobody", !agentTokens().byToken.has("secret-key"), JSON.stringify([...agentTokens().byToken]));
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    chmodSync(liveTokens, 0);
    try {
      check("tokens.json made unreadable: no key authorizes", agentTokens().byToken.size === 0, JSON.stringify([...agentTokens().byToken]));
    } finally {
      chmodSync(liveTokens, 0o600);
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

S.done();

// agentTokens() hot-reload fails closed: a tokens.json gone malformed or unreadable authorizes nobody (bot #333 5),
// while the agent names it reserved stay reserved.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/agent-tokens-reload-test.ts
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";

const S = suite("agent-tokens-reload");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const said = (f: () => unknown) => { const e = console.error, got: string[] = []; console.error = (...a: unknown[]) => { got.push(a.join(" ")); }; try { f(); } finally { console.error = e; } return got.join("\n"); };

const root = mkdtempSync(join(tmpdir(), "agent-tokens-reload-"));
try {
  const etc = join(root, "etc"); mkdirSync(etc);
  const live = join(etc, "tokens.json"), example = join(root, "tokens.example.json");
  writeFileSync(example, JSON.stringify({ "public-token": { id: "player" } }));
  writeFileSync(live, JSON.stringify({ "secret-key": { id: "alice", subs: ["agent:aid1:alice"] } }));
  Object.assign(process.env, { AGENT_TOKENS_PATH: live, MCPL_TOKENS_EXAMPLE: example, SESSIONS_PATH: join(root, "sessions.json") });
  const { agentTokens } = await import("../../server/auth.ts");

  const a = agentTokens();
  check("setup: the valid key authorizes alice", a.byToken.get("secret-key") === "alice" && a.bySub.get("agent:aid1:alice") === "alice");

  writeFileSync(live, "{ not json");
  const later = new Date(Date.now() + 5_000); utimesSync(live, later, later);
  const b = agentTokens();
  check("a malformed reload: the old key authorizes nobody", !b.byToken.has("secret-key"), JSON.stringify([...b.byToken]));
  check("...nor the old aid1 sub", !b.bySub.has("agent:aid1:alice"), JSON.stringify([...b.bySub]));
  check("...and alice's name stays reserved against plain joins", b.names.has("alice"), JSON.stringify([...b.names]));

  writeFileSync(live, "[]");
  const arr = new Date(Date.now() + 7_500); utimesSync(live, arr, arr);
  const c = agentTokens();
  check("an array reload: authorizes nobody and alice's name stays reserved", !c.byToken.has("secret-key") && c.names.has("alice"), JSON.stringify([...c.names]));

  writeFileSync(live, JSON.stringify({ "secret-key": { id: "alice" } }));
  const fixed = new Date(Date.now() + 10_000); utimesSync(live, fixed, fixed);
  check("repaired: the key authorizes again", agentTokens().byToken.get("secret-key") === "alice");

  const kept = statSync(live).mtime;
  writeFileSync(live, JSON.stringify({ "other-key": { id: "alice" } })); utimesSync(live, kept, kept);
  check("a rewrite that keeps the mtime: the removed key authorizes nobody", !agentTokens().byToken.has("secret-key"), JSON.stringify([...agentTokens().byToken]));
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    chmodSync(live, 0);
    try {
      check("tokens.json made unreadable: no key authorizes", agentTokens().byToken.size === 0, JSON.stringify([...agentTokens().byToken]));
    } finally {
      chmodSync(live, 0o600);
    }
    writeFileSync(live, JSON.stringify({ "secret-key": { id: "alice" } })); utimesSync(live, new Date(Date.now() + 15_000), new Date(Date.now() + 15_000));
    check("setup: the key authorizes again before the directory closes", agentTokens().byToken.get("secret-key") === "alice");
    chmodSync(etc, 0);
    let d!: ReturnType<typeof agentTokens>;
    let dSaid = "", again = "";
    try {
      dSaid = said(() => { d = agentTokens(); });
      again = said(() => agentTokens());
    } finally {
      chmodSync(etc, 0o700);
    }
    check("a registry whose directory can't be searched (a 0700 /etc/eidoverse): no key authorizes, alice's name stays reserved, and it is said once, naming the file and EACCES, never as missing",
      d.byToken.size === 0 && d.names.has("alice") && dSaid.includes(`[perm] ${live} unreadable`) && dSaid.includes("EACCES") && !dSaid.includes("missing") && dSaid.split("\n").length === 1 && !again,
      JSON.stringify({ byToken: [...d.byToken], names: [...d.names], said: dSaid, again }));
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

S.done();

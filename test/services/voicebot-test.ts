// voicebot-test — the show voice bot (services/voicebot) hears a world: DRY_RUN, no Discord, no TTS key. With a voices
// file that maps nobody, every line it would voice logs `no voice for "<speaker>"`, which is the receipt that the line
// reached the synth step, under the speaker's display name, filtered by SPEAKERS.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/services/voicebot-test.ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, foundWorlds, freePort, scratchState } from "../harness/harness.ts";
import { tryUntil, pause } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
import { helloOf } from "../../shared/protocol/hello.js";

const BOT = process.env.VOICEBOT ?? "services/voicebot/index.ts";   // another build, for a red-first control
const W = mkdtempSync(join(tmpdir(), "ew-voicebot-"));
foundWorlds(W, ["commons"]);
const voices = join(W, "voices.json"); writeFileSync(voices, JSON.stringify({ nobody: "REPLACE-me" }));
const PORT = freePort(9740);
const srv = Bun.spawn([process.execPath, "server/server.ts"], { cwd: ROOT,
  env: { ...process.env, ...scratchState(), PORT: String(PORT), WORLDS_DIR: W, JOIN_TOKEN: "", SKIP_OPT_SWEEP: "1" }, stdout: "ignore", stderr: "ignore" });
let bot: Bun.Subprocess | null = null;
const done = (code: number) => { try { bot?.kill(); } catch {} try { srv.kill(); } catch {} rmSync(W, { recursive: true, force: true }); process.exit(code); };
// up = the door answers; with JOIN_TOKEN /worlds is 401 (public reads gated 10-14)
const up = !!(await tryUntil("the scratch server answers", () => fetch(`http://127.0.0.1:${PORT}/worlds`).then((r) => r.status < 500, () => false), { ms: 12_000, step: 150 }));
if (!up) { console.error("scratch server never came up"); done(2); }

const join_ = (id: string) => new Promise<WebSocket>((res, rej) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const t = setTimeout(() => rej(new Error(`${id} join timed out`)), 8000);
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.type === "snapshot") { clearTimeout(t); res(ws); } if (m.type === "error") { clearTimeout(t); rej(new Error(m.error)); } };
  ws.onopen = () => ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: "commons", id, replica: true }));
});
const say = (ws: WebSocket, text: string) => ws.send(JSON.stringify({ type: "request", id: `t-${Math.random()}`, verb: "say", args: { text } }));

const S = suite("voicebot");
const check = (what: string, c: unknown, detail?: unknown) => S.check(what, c, detail);

const alice = await join_("alice"), bob = await join_("bob");
say(alice, "said before the bot came (history)");
await pause("the history line is logged before the bot joins", 300);
bot = Bun.spawn([process.execPath, BOT], { cwd: ROOT,
  env: { ...process.env, DRY_RUN: "1", WORLD_URL: `ws://127.0.0.1:${PORT}/ws`, WORLD_NAME: "commons", SPEAKERS: "alice", VOICES_FILE: voices, ELEVEN_KEY: "", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" },
  stdout: "pipe", stderr: "pipe" });
let out = "";
(async () => { for await (const c of (bot as any).stdout) out += Buffer.from(c).toString(); })();
await tryUntil("the bot is watching", () => /watching world/.test(out), { ms: 4000, step: 100 });
say(bob, "bob is not a configured speaker");
say(alice, "alice is");
await tryUntil("alice's line reaches the synth step", () => /no voice for "alice"/.test(out), { ms: 4000, step: 100 });
await pause("a window for bob's line to (wrongly) reach it too", 400);

console.log("\nvoicebot — hearing a world (DRY_RUN)\n");
check("the bot joins as a replica spectator", /watching world "commons" as spectator/.test(out), out.slice(-300));
check("a configured speaker's live line reaches the synth step, by display name", (out.match(/no voice for "alice"/g) ?? []).length === 1, out.slice(-400));
// the skip line names the text under DRY_RUN, so a pre-join line reaching synth WOULD print "(history)" — alice's live text proves the detector
check("the snapshot carries no recent lines (speech is arrival-only)", /\(0 recent lines skipped/.test(out), out.slice(-300));
check("history from before the join never reaches the synth step", /no voice for "alice" — skipped: alice is/.test(out) && !/\(history\)/.test(out), out.slice(-400));
check("a speaker not in SPEAKERS is not voiced", !/"bob"/.test(out));
{ let joins = 0;
  const fake = Bun.serve({ port: 0, fetch: (req, s) => (s.upgrade(req) ? undefined : new Response("ws only", { status: 400 })),
    websocket: { message(ws, m) { if (JSON.parse(String(m))?.type !== "join") return; joins++;
      ws.send(JSON.stringify({ type: "refused", code: "update-required", need: { dialect: "eidoverse", v: 999 } })); ws.close(4005, "update-required"); } } });
  const p = Bun.spawn([process.execPath, BOT], { cwd: ROOT, env: { ...process.env, DRY_RUN: "1", WORLD_URL: `ws://127.0.0.1:${fake.port}/ws`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  let said = ""; (async () => { for await (const c of p.stdout) said += Buffer.from(c).toString(); })();
  await tryUntil("the refused bot stops", () => p.exitCode !== null, { ms: 5000 });
  const stopped = p.exitCode !== null; try { p.kill(); } catch {} fake.stop(true);
  check("G3-091 a hello refusal is said and the bot stops with 78 (EX_CONFIG): one join, no redial", stopped && p.exitCode === 78 && joins === 1 && /requires a newer version of the engine to run\. Update eidoverse-worlds\./.test(said) && /stopping reconnects/.test(said), `exited ${stopped} (${p.exitCode}), ${joins} joins: ${said.slice(-300)}`); }
console.log(`\n${S.pass} passed, ${S.fail} failed`);
done(S.fail ? 1 : 0);

// bun test/mcpl/mcpl-refused-test.ts — a world's "no" that won't change by itself (#567: an identity whose name a token
// enrolment holds, dialling every 5 s for a week). The door asks the world once, tells the next dials why and when to come
// back without asking again, and asks again after the wait. Real world server, real door, scratch aid1 issuer.
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { generateKeyPairSync, createPublicKey, sign as cryptoSign } from "node:crypto";
import { createTestWorlds, scratchState, startMcpl, startServer } from "../harness/harness.ts";
import { suite } from "../gate/suite.ts";
import { pause, until } from "../gate/wait.ts";

const S = suite("door-refused");
const root = mkdtempSync(join(tmpdir(), "door-refused-")), worlds = join(root, "worlds"), tokens = join(root, "tokens.json");
createTestWorlds(worlds, ["commons"]);
const RESERVED = JSON.stringify({ "robin-token": { id: "robin", name: "Robin", world: "commons" } });
writeFileSync(tokens, RESERVED);
const issuer = generateKeyPairSync("ed25519"), spki = createPublicKey(issuer.privateKey).export({ format: "der", type: "spki" }) as Buffer;
const mint = (exp: number) => { const now = Math.floor(Date.now() / 1000);
  const seg = Buffer.from(JSON.stringify({ v: 1, iss: "id.test", aud: "eidoverse", sub: "agent:robin@guest", kind: "agent", name: "Robin", scopes: ["worlds:join"], claims: { world: "commons" }, iat: now, exp: now + exp })).toString("base64url");
  return `aid1.${seg}.${cryptoSign(null, Buffer.from(`aid1.${seg}`), issuer.privateKey).toString("base64url")}`; };
const AID = { HN_ISSUER_KEY: `ed25519:${spki.subarray(spki.length - 32).toString("base64url")}`, HN_ISS: "id.test", HN_AUD: "eidoverse" };
const WAIT = 4000;
let world: any, door: any;
/** Dial, say initialize, and wait for the door to refuse, hang up, or let the body in (its lane line says "live"). */
const dial = (tok: string) => new Promise<{ said: string; error?: any; ms: number }>((resolve) => {
  const t0 = Date.now(), ws = new WebSocket(`ws://127.0.0.1:${door.port}/?token=${encodeURIComponent(tok)}`);
  const done = (said: string, error?: any) => { clearInterval(ask); ws.close(); resolve({ said, error, ms: Date.now() - t0 }); };
  let n = 1, ready = false; const send = (method: string, params: any) => ws.send(JSON.stringify({ jsonrpc: "2.0", id: n++, method, params }));
  const ask = setInterval(() => { if (ready && ws.readyState === 1) send("tools/call", { name: "worlds", arguments: {} }); if (Date.now() - t0 > 15_000) done("nothing in 15 s"); }, 200);
  ws.on("open", () => send("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "refused", version: "0" } }));
  ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.error) return done("refused", m.error);
    if (m.id === 1) { ws.send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })); ready = true; }
    else if (/you are here/.test(m.result?.content?.[0]?.text ?? "")) done("in"); });
  ws.on("close", () => done("hung up"));
});
const asked = () => (readFileSync(world.logPath, "utf8").match(/join refused: "[^"]*" is a reserved agent name/g) ?? []).length;
try {
  world = await startServer({ ...process.env, ...scratchState(), ...AID, WORLDS_DIR: worlds, AGENT_TOKENS_PATH: tokens, HN_REQUIRE_LOGIN: "0" }, root, { tag: "world" });
  door = await startMcpl({ ...process.env, ...AID, WORLD_URL: `ws://127.0.0.1:${world.port}/ws`, MCPL_TOKENS: tokens, MCPL_STATE: join(root, "state.json"), MCPL_REFUSED_WAIT_MS: String(WAIT) }, root, { tag: "door" });
  const tok = mint(600), first = await dial(tok);
  await until("the world refused the join", () => asked() > 0, { ms: 5000 });
  const second = await dial(tok), third = await dial(mint(601));   // a host may mint a new token for every dial
  S.check("the next dials are told why and when to come back, and the world isn't asked again", first.said === "hung up" && asked() === 1
    && [second, third].every((d) => d.said === "refused" && /reserved agent name/.test(d.error.message) && d.error.data?.retryAfter >= 1 && d.error.data.retryAfter <= WAIT / 1000), { first, second, third, asked: asked() });
  const holder = await dial("robin-token");
  S.check("the enrolled holder of the name isn't kept out by that refusal", holder.said === "in", { holder });
  await until("the door asks the world again after the wait", async () => { await dial(tok); return asked() === 2; }, { ms: WAIT + 5000, step: 300 });
  writeFileSync(tokens, "{}"); const early = await dial(tok);
  await pause("the doubled wait runs out", WAIT * 2 + 300);
  const back = await dial(tok), backAgain = await dial(tok);
  S.check("a second no doubles the wait; once the name is free, the first dial after it gets in, and so does the next one", early.said === "refused" && early.error.data.retryAfter > WAIT / 1000 && back.said === "in" && backAgain.said === "in", { early, back, backAgain });
} finally { await door?.close?.(); await world?.close?.(); rmSync(root, { recursive: true, force: true }); }
S.done();

// Real MCPL routing for display names: speech, both replay cursors (which deliver
// nothing from before a non-admin arrived: speech is arrival-only, R 10-18), history,
// travel, aid1 alias policy, duplicate credentials, and a refused registry reload.
// Own all listeners/state via the scratch harness; never contact a live world.
// Run: bun test/server/mention-delivery-test.ts
import { generateKeyPairSync, sign } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchSequencer, scratchState, startMcpl, startServer } from "../harness/harness.ts";
import { openLive } from "../../server/live-host.ts";
import { until } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";

const pair = generateKeyPairSync("ed25519");
const publicKey = pair.publicKey.export({ type: "spki", format: "der" });
const issuer = `ed25519:${publicKey.subarray(-32).toString("base64url")}`;
const now = Math.floor(Date.now() / 1000);
const payload = Buffer.from(JSON.stringify({
  v: 1, iss: "issuer.example", sub: "agent:visitor@guest", kind: "agent",
  name: "Visitor (guest)", aud: "eidoverse", scopes: ["worlds:join"],
  iat: now, exp: now + 600, claims: { worlds: ["*"], create: true },
})).toString("base64url");
const visitorToken = `aid1.${payload}.${sign(null, Buffer.from(`aid1.${payload}`), pair.privateKey).toString("base64url")}`;
const registry = {
  "artie-token": { id: "artie-kube", name: "Artie (kube)", worlds: ["*"], create: true },
  "listener-token": { id: "listener", name: "Listener", worlds: ["*"], create: true },
  // a case-duplicate id proves nobody, at the world and so at the door (server/auth.ts, 10-28)
  "dup-token": { id: "Twin", name: "Twin" }, "dup-token-2": { id: "twin", name: "Other twin" },
};
const authEnv = { HN_ISSUER_KEY: issuer, HN_ISS: "issuer.example", HN_AUD: "eidoverse", HN_REQUIRE_LOGIN: "0" };
const serverEnv: Record<string, string> = { ...authEnv, SKIP_OPT_SWEEP: "1" };
let tokenPath = "";
// the worlds are founded first: joining never founds one
const h = await scratchSequencer("mention-delivery", {
  worlds: ["commons", "annex"],
  serverEnv,
  prepare: (scratch) => {
    tokenPath = join(scratch, "tokens.json");
    writeFileSync(tokenPath, JSON.stringify(registry));
    serverEnv.AGENT_TOKENS_PATH = tokenPath;
  },
});
const statePath = join(h.SCRATCH, "state.json");
// First visitor admission exercises the older timestamp-only replay path, and legacy ×1000 __seq entries exercise the one-time #571 migration.
writeFileSync(statePath, JSON.stringify({ "visitor-guest": 1, __seq: { "commons:legacy-bot": 42000, "annex:legacy-bot": 7000 } }));
const examplePath = join(h.SCRATCH, "tokens.example.json");
writeFileSync(examplePath, "{}");
const startedDoor = await startMcpl({
  ...process.env, ...authEnv, MCPL_INSTANCE_NONCE: h.NONCE,
  WORLD_URL: h.BASE.replace("http", "ws") + "/ws", WORLD_TOKEN: "", EIDO_MEDIA_PORT: "0",
  MCPL_TOKENS: tokenPath, MCPL_TOKENS_EXAMPLE: examplePath, MCPL_STATE: statePath,
}, h.SCRATCH, { from: h.PORT + 100, tag: "door" });
if (startedDoor.dead) throw new Error(`MCPL door failed to start (exit ${startedDoor.proc.exitCode}); logs at ${startedDoor.logPath}`);
const port = startedDoor.port;
h.track(startedDoor.proc);
const S = suite("mention-delivery"), { ok, done } = S;
const check = (name: string, cond: unknown, detail?: unknown) => ok(cond, name, detail);
const hosts: Host[] = [];
class Host {
  ws: WebSocket;
  incoming: any[] = [];
  pending = new Map<number, (m: any) => void>();
  nextId = 1;
  constructor(token: string, world?: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}${world ? `&world=${world}` : ""}`);
    hosts.push(this);
    this.ws.onmessage = (event) => {
      for (const line of String(event.data).split("\n").filter(Boolean)) {
        const m = JSON.parse(line);
        if (!m.method && this.pending.has(m.id)) { this.pending.get(m.id)!(m); this.pending.delete(m.id); continue; }
        if (m.method === "channels/incoming") this.incoming.push(...m.params.messages);
        if (m.id !== undefined && m.method) this.send({ id: m.id, result: {
          results: (m.params?.added ?? []).map((c: any) => ({ id: c.id, accepted: true })),
        } });
      }
    };
    // a closed socket answers every request still waiting, so a session the door ended fails fast, not at its timeout
    this.ws.onclose = () => { for (const [, answer] of this.pending) answer({ error: { closed: true } }); this.pending.clear(); };
  }
  send(body: any) { this.ws.send(JSON.stringify({ jsonrpc: "2.0", ...body }) + "\n"); }
  request(method: string, params: any = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out`)); }, 8000);
      this.pending.set(id, (m) => { clearTimeout(timer); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); });
      this.send({ id, method, params });
    });
  }
  async init() {
    await until("host socket open", () => this.ws.readyState === WebSocket.OPEN, { ms: 8000 });
    await this.request("initialize", { protocolVersion: "2024-11-05", clientInfo: { name: "mention-test", version: "1" },
      capabilities: { experimental: { mcpl: { version: "0.5" } } } });
    this.send({ method: "notifications/initialized" });
    await this.request("featureSets/update", { effectiveCapabilities: ["tools", "channels.register", "channels.lifecycle", "channels.publish", "channels.incoming"] });
    return this;
  }
  find(text: string) { return this.incoming.find((m) => m.content.some((c: any) => c.text?.includes(text))); }
  message(text: string) { return until(text, () => this.find(text), { ms: 8000 }); }
  async tool(name: string, args: any) {
    const result = await this.request("tools/call", { name, arguments: args });
    if (result.isError) throw new Error(JSON.stringify(result));
    return result;
  }
  say(text: string) { return this.tool("say", { text }); }
  async close() {
    this.ws.close();
    await until("host socket closed", () => this.ws.readyState === WebSocket.CLOSED, { ms: 8000 });
  }
}

try {
  // #571 Row 1 (I.M.): state.json __seq migrates ÷1000 once on first boot and stamps __seqScale: 1
  const stateAfterBoot1 = JSON.parse(readFileSync(statePath, "utf8"));
  check("#571 state.json migrates legacy ×1000 __seq cursors once on boot and stamps __seqScale: 1",
    stateAfterBoot1.__seqScale === 1
    && stateAfterBoot1.__seq?.["commons:legacy-bot"] === 42
    && stateAfterBoot1.__seq?.["annex:legacy-bot"] === 7,
    stateAfterBoot1);
  let listener = await new Host("listener-token").init();
  const artie = await new Host("artie-token").init();
  // #571 server-side guard: an old ×1000 cursor past the log head returns an explicit error naming raw log seqs since #571
  const oldWh = await listener.request("tools/call", { name: "world_history", arguments: { after: 38378000 } });
  const oldCu = await listener.request("tools/call", { name: "catch_up", arguments: { since: 38378000 } });
  check("#571 server guard refuses history cursors past the log head with an explicit raw-log-seq error",
    oldWh?.isError === true && /raw log seqs since #571/.test(oldWh.content?.[0]?.text ?? "")
    && oldCu?.isError === true && /raw log seqs since #571/.test(oldCu.content?.[0]?.text ?? ""),
    { oldWh: oldWh?.content?.[0]?.text, oldCu: oldCu?.content?.[0]?.text });
  let twinSaid = "";
  try { await new Host("dup-token").init(); twinSaid = "admitted"; } catch (error) { twinSaid = String(error); }
  check("a case-duplicate enrolment id proves nobody at the door: its session is refused or closed", /-32001|"closed":true/.test(twinSaid), twinSaid);
  await artie.say("legacy-name-marker");
  const legacy = await listener.message("legacy-name-marker");
  check("speech carries the admitted credential's display name", legacy.author.name === "Artie (kube)");
  check("rendered speech retains the id prefix", legacy.content[0].text === "⟨artie-kube⟩: «legacy-name-marker»");

  await listener.say("@Visitor timestamp-short-marker");
  await listener.say("@Visitor (guest) timestamp-full-marker");
  await artie.message("timestamp-full-marker");
  let visitor = await new Host(visitorToken).init();
  // arrival-only (R 10-18): said before the visitor arrived, so its catch-up replays neither
  // a catch_up round trip on the same socket: its reply comes after the door's own catch-up history read, so any replay is in by now
  const caught = JSON.stringify((await visitor.tool("catch_up", {}))?.content ?? []);
  check("timestamp replay delivers nothing said before a non-admin arrived (arrival-only)", !visitor.find("timestamp-full-marker") && !visitor.find("timestamp-short-marker"));
  check("…and catch_up's own reply carries neither (#260 house I88)", !caught.includes("timestamp-full-marker") && !caught.includes("timestamp-short-marker"), caught.slice(0, 300));
  await listener.say("after-arrival-marker");
  const later = JSON.stringify((await visitor.tool("catch_up", {}))?.content ?? []);
  check("…while a line said after arrival is in catch_up's reply (the control: the reply is read)", later.includes("after-arrival-marker"), later.slice(0, 300));
  await visitor.say("aid1-name-marker");
  check("aid1 speech carries its verified display name", (await listener.message("aid1-name-marker")).author.name === "Visitor (guest)");

  for (const world of ["commons", "annex"]) {
    if (world === "annex") for (const host of [artie, listener, visitor]) await host.tool("travel", { world });
    await artie.request("channels/close", { channelId: `world:${world}` });
    await listener.say(`@Artie (cloud) wrong-qualifier-${world}`);
    await listener.say(`@Artie correct-alias-${world}`);
    check(`operator short mention reaches closed channel in ${world}`, (await artie.message(`correct-alias-${world}`)).metadata.mentioned);
    check(`explicit different qualifier stays silent in ${world}`, !artie.find(`wrong-qualifier-${world}`));
    await visitor.request("channels/close", { channelId: `world:${world}` });
    await listener.say(`@Visitor unowned-alias-${world}`);
    await listener.say(`@Visitor (guest) enrolled-name-${world}`);
    check(`full enrolled mention reaches closed channel in ${world}`, (await visitor.message(`enrolled-name-${world}`)).metadata.mentioned);
    check(`self-enrolled short alias stays silent in ${world}`, !visitor.find(`unowned-alias-${world}`));
  }
  await visitor.say("history-name-marker");
  await listener.message("history-name-marker");
  const history = await listener.request("channels/open", { channelId: "world:annex", history: { limit: 100 } });
  check("history carries aid1 author names", history.history.find((m: any) => m.content[0].text.includes("history-name-marker"))?.author.name === "Visitor (guest)");

  // hide: nothing a hidden person says reaches or wakes this agent, across a reconnect, until it unhides them
  const actText = async (args: any) => (await listener.tool("act", args)).content[0].text as string;
  await actText({ verb: "block", args: { who: "artie-kube" } });
  await artie.say("@Listener hidden-marker-1"); await visitor.say("visible-marker-1"); await listener.message("visible-marker-1");
  const readBack = JSON.stringify([await listener.tool("catch_up", { since: 0 }), await listener.tool("look", {}), await listener.tool("world_history", { limit: 50 })]);
  await listener.tool("activity", { wake_on_name: false });
  await listener.close(); listener = await new Host("listener-token", "annex").init();
  await artie.say("@Listener hidden-marker-2"); await visitor.say("visible-marker-2"); await listener.message("visible-marker-2");
  check("a hidden agent's mention doesn't reach me live, in catch_up, look or world_history, nor after I reconnect (the control: someone else's does)",
    !listener.find("hidden-marker") && !readBack.includes("hidden-marker") && readBack.includes("visible-marker-1"), readBack.slice(0, 1500));
  check("…look still lists them, as blocked by me", /artie-kube[^\n]*blocked by you/.test((await listener.tool("look", {})).content[0].text));
  await visitor.say("a Listener bare-marker-1"); const quiet = await listener.message("bare-marker-1");
  await listener.tool("activity", { wake_on_name: true });
  await visitor.say("a Listener bare-marker-2"); const woken = await listener.message("bare-marker-2");
  check("wake_on_name: false is kept across a reconnect: my bare name is heard and doesn't wake me; on again, it does", !quiet.metadata?.mentioned && woken.metadata?.mentioned === true, { quiet, woken });
  await actText({ verb: "unblock", args: { who: "artie-kube" } });
  await artie.say("@Listener unhidden-marker");
  check("…unhidden, their mention wakes me again", (await listener.message("unhidden-marker")).metadata.mentioned);
  check("…and the world's log and the hidden person heard nothing of it", !/hide|block|consent/.test(JSON.stringify(await artie.tool("world_history", { limit: 100, kinds: ["request", "say", "change"] }))) && !artie.find("blocked by"));

  await visitor.close();
  await listener.say("@Visitor sequence-short-marker");
  await listener.say("@Visitor (guest) sequence-full-marker");
  visitor = await new Host(visitorToken, "annex").init();
  const visitorDefault = JSON.stringify((await visitor.tool("catch_up", {}))?.content ?? []);
  const visitorRevisit = JSON.stringify((await visitor.tool("catch_up", { since: 0 }))?.content ?? []);
  check("sequence replay delivers nothing said while a non-admin was away (arrival-only)",
    !visitor.find("sequence-full-marker") && !visitor.find("sequence-short-marker")
    && !visitorDefault.includes("sequence-full-marker") && !visitorDefault.includes("sequence-short-marker")
    && !visitorRevisit.includes("sequence-full-marker") && !visitorRevisit.includes("sequence-short-marker"),
    visitorRevisit.slice(0, 300));
  check("#546 first omitted-since catch_up({}) does not dump prior-visit cache, while explicit {since: 0} restores both own and heard Visit 1 says without away speech",
    !visitorDefault.includes("history-name-marker") && visitorDefault.includes("catch_up {since: 0}")
    && visitorRevisit.includes("history-name-marker") && visitorRevisit.includes("enrolled-name-annex"),
    { visitorDefault: visitorDefault.slice(0, 260), visitorRevisit: visitorRevisit.slice(0, 260) });

  await listener.close();
  await visitor.say("@Listener absent-author-marker");
  await visitor.close();
  listener = await new Host("listener-token", "annex").init();
  await listener.tool("catch_up", {});
  check("catch-up replays nothing said while a non-admin was away, even a mention of them (arrival-only)", !listener.find("absent-author-marker"));

  writeFileSync(tokenPath, "{");
  const refused = new Host("artie-token");
  await until("refused socket open", () => refused.ws.readyState === WebSocket.OPEN, { ms: 8000 });
  let refusal = "";
  try { await refused.request("initialize", { capabilities: {}, clientInfo: { name: "refused-test", version: "1" } }); }
  catch (error) { refusal = String(error); }
  check("malformed registry still refuses legacy authentication", refusal.includes('"code":-32001'));
  await artie.say("after-failed-reload-marker");
  check("refused reload cannot erase an active author's name", (await listener.message("after-failed-reload-marker")).author.name === "Artie (kube)");

  // #546 real-server redaction check (I.M.): close world + door, append offline redaction for "history-name-marker",
  // restart server + door against the same worlds & chat-cache/, rejoin visitor, and assert redacted say is purged
  // from both catch_up({since: 0}) and disk while sibling non-redacted Visit 1 say survives.
  writeFileSync(tokenPath, JSON.stringify(registry));
  const cacheDir = join(h.SCRATCH, "chat-cache");
  for (const host of hosts.splice(0)) { try { host.ws.close(); } catch { } }
  // Wait for the door to flush per-actor .jsonl before terminating (on Windows, SIGTERM is a hard TerminateProcess).
  await until("door chat-cache flushed before restart", () => {
    try {
      return readdirSync(cacheDir).some((f) => f.endsWith(".jsonl") && readFileSync(join(cacheDir, f), "utf8").includes("history-name-marker"));
    } catch { return false; }
  }, { ms: 4000 });
  startedDoor.proc.kill("SIGTERM");
  h.seq.kill("SIGTERM");
  await Promise.all([startedDoor.proc.exited, h.seq.exited]);

  const annexDir = join(h.SCRATCH, "worlds", "annex");
  const annexLog = openLive(annexDir, "annex");
  const redactTarget = annexLog.entries.findIndex((e: any) => e?.kind === "say" && e?.body?.text === "history-name-marker");
  check("#546 setup: found raw log seq for history-name-marker in closed annex world", redactTarget > 0, { redactTarget });
  if (redactTarget > 0) {
    annexLog.append({ kind: "redaction", actor: "system", body: { values: [{ seq: redactTarget }] } });
  }

  const srv2 = await startServer({
    ...process.env, JOIN_TOKEN: "", EIDOVERSE_DIR: h.EIDOVERSE_DIR, ...scratchState(), ...serverEnv,
    WORLDS_DIR: join(h.SCRATCH, "worlds"), RELAY_STATE_DIR: h.SCRATCH,
  }, h.SCRATCH, { from: h.PORT + 20, tag: "sequencer2" });
  h.track(srv2.proc);
  const door2 = await startMcpl({
    ...process.env, ...authEnv, MCPL_INSTANCE_NONCE: srv2.nonce,
    WORLD_URL: `ws://127.0.0.1:${srv2.port}/ws`, WORLD_TOKEN: "", EIDO_MEDIA_PORT: "0",
    MCPL_TOKENS: tokenPath, MCPL_TOKENS_EXAMPLE: examplePath, MCPL_STATE: statePath,
  }, h.SCRATCH, { from: srv2.port + 100, tag: "door2" });
  h.track(door2.proc);
  if (door2.dead) throw new Error(`MCPL door2 failed to start (exit ${door2.proc.exitCode})`);
  const stateAfterBoot2 = JSON.parse(readFileSync(statePath, "utf8"));
  check("#571 state.json __seq stays unchanged on reboot (not divided by 1000 a second time)",
    stateAfterBoot2.__seqScale === 1
    && stateAfterBoot2.__seq?.["commons:legacy-bot"] === 42
    && stateAfterBoot2.__seq?.["annex:legacy-bot"] === 7,
    stateAfterBoot2);

  const visitor2 = await new Promise<Host>((resolve, reject) => {
    const host = new Host(visitorToken, "annex");
    // Redirect socket to door2.port
    try { host.ws.close(); } catch { }
    host.ws = new WebSocket(`ws://127.0.0.1:${door2.port}/?token=${encodeURIComponent(visitorToken)}&world=annex`);
    host.ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (typeof msg.id === "number" && host.pending.has(msg.id)) {
        host.pending.get(msg.id)!(msg);
        host.pending.delete(msg.id);
      } else if (msg.method === "channels/incoming") {
        host.incoming.push(...(msg.params?.messages ?? []));
      }
    };
    host.init().then(resolve, reject);
  });
  const afterRedact = JSON.stringify((await visitor2.tool("catch_up", { since: 0 }))?.content ?? []);
  const diskText = readdirSync(cacheDir).filter((f) => f.endsWith(".jsonl")).map((f) => readFileSync(join(cacheDir, f), "utf8")).join("\n");
  check("#546 offline redaction scrubs redacted say from door cache on rejoin (snapshot.redactedSays) while keeping unredacted Visit 1 says",
    !afterRedact.includes("history-name-marker") && !diskText.includes("history-name-marker")
    && afterRedact.includes("enrolled-name-annex") && diskText.includes("enrolled-name-annex"),
    { afterRedact: afterRedact.slice(0, 260), diskHasRedacted: diskText.includes("history-name-marker"), diskHasKept: diskText.includes("enrolled-name-annex") });
  await visitor2.close();
  door2.proc.kill("SIGTERM");
  srv2.proc.kill("SIGTERM");
  await Promise.all([door2.proc.exited, srv2.proc.exited]);
} catch (error) {
  check("the sequence ran to its end", false, String(error));
  console.error(readFileSync(startedDoor.errPath, "utf8"));
  console.error(readFileSync(startedDoor.logPath, "utf8"));
  h.record("failure.jsonl", { error: String(error) });
} finally {
  for (const host of hosts) host.ws.close();
}
await h.cleanup(S.fail ? 1 : 0);
done();

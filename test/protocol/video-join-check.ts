// test/protocol/video-join-check.ts: the video broker's two moments a real sequencer owns, run against server/server.ts
// with a fake WHEP appliance in this process and a registry file admitting one source.
//   J1  a join is told the sources' states with its snapshot, not at the next 5 s poll
//   J2  a viewer who travels has its old world's sessions closed (the appliance hears each DELETE) at once, not at the
//       next 1 s sweep
//   bun test/protocol/video-join-check.ts
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch } from "../gate/common.ts";
import { suite } from "../gate/suite.ts";
import { tryUntil } from "../gate/wait.ts";
import { startServer } from "../harness/harness.ts";
import { idAliases } from "../harness/idalias.ts";
import { helloOf } from "../../shared/protocol/hello.js";

const root = scratch("video-join");
const S = suite("video-join-check", { cap: 300 }), { ok } = S;
const IDS = idAliases();

// a fake appliance: WHEP POST → 201 + a session Location; DELETE → 200; every request logged with its arrival time
const FAKE = { log: [] as { method: string; path: string; at: number }[] };
const fake = Bun.serve({ port: 0, async fetch(req) {
  const u = new URL(req.url); FAKE.log.push({ method: req.method, path: u.pathname, at: Date.now() });
  if (req.method === "POST" && u.pathname.endsWith("/whep")) { await req.text(); return new Response("v=0\r\nan-answer", { status: 201, headers: { location: `/screen/whep/s-${FAKE.log.length}` } }); }
  if (req.method === "DELETE") return new Response(null, { status: 200 });
  return new Response("?", { status: 400 });
} });
const REG = path.join(root, "sources.json");
fs.writeFileSync(REG, JSON.stringify({ sources: { solstice: { whep: `http://127.0.0.1:${fake.port}/screen/whep` } } }));

const W = path.join(root, "w"); fs.mkdirSync(W, { recursive: true });
const env = (extra = {}) => ({ ...process.env, WORLDS_DIR: W, OPT_DIR: path.join(root, "opt"), SKIP_OPT_SWEEP: "1", HOST: "127.0.0.1",
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", JOIN_TOKEN: "", SERVER_OPERATORS: "", TRUST_NAMES: "1", SESSIONS_PATH: path.join(root, "sessions.json"),
  VIDEO_SOURCES: REG, ...extra });
for (const name of ["yard", "lane"]) {
  const r = Bun.spawnSync(["bun", "tools/world.ts", "found", name, "--owner", "Ann"], { cwd: ENGINE, env: env() });
  ok(r.exitCode === 0, `(setup) found ${name}, Ann owns it`, r.stderr.toString().slice(-300));
}
const srv = await startServer(env(), root, { from: 9720, tag: "video-join" }), { port, proc } = srv;
let ws: WebSocket | null = null;
const done = (code: number) => { try { ws?.close(); } catch {} try { proc.kill(); } catch {} fake.stop(true); S.done("", code !== 0); };
process.on("exit", () => { try { proc.kill(); } catch {} });
try {
  ok(!srv.dead, "(setup) the server is up"); if (srv.dead) done(1);
  const msgs: any[] = [], at: number[] = [];
  ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws.onmessage = (ev) => { msgs.push(JSON.parse(String(ev.data))); at.push(Date.now()); };
  await new Promise((r, j) => { ws!.onopen = r; ws!.onerror = j; });
  const join = async (world: string) => {
    const from = msgs.length;
    ws!.send(JSON.stringify({ type: "join", hello: helloOf(), world, id: "Ann", avatar: "", replica: true }));
    await tryUntil(`Ann's join to ${world} is answered`, () => msgs.slice(from).some((m) => m.type === "snapshot" || m.type === "error"), { ms: 6000, step: 25 });
    return msgs.slice(from).findIndex((m) => m.type === "snapshot") + from;
  };
  let rn = 0;
  const req = async (verb: string, args: any = {}) => { const id = `q${++rn}`; ws!.send(JSON.stringify({ type: "request", id, verb, args: IDS.out(verb, args) }));
    const r = await tryUntil(`the reply to ${verb}`, () => msgs.find((m) => m.type === "reply" && m.id === id), { ms: 4000, step: 25 }); return r ? IDS.back(r.reply) : { ok: false, timeout: true }; };

  // J1: the frame right after the snapshot (in its next three messages, inside 200 ms), naming the admitted source and
  // nothing of the appliance. The poll's own frame comes every 5 s, so a frame this close to the snapshot is the join's.
  const snap = await join("yard");
  const near = msgs.slice(snap + 1, snap + 4).map((m, i) => ({ m, dt: at[snap + 1 + i] - at[snap] }));
  const vs = near.find((x) => x.m.type === "video-state");
  ok(snap >= 0 && !!vs && vs.dt < 200 && vs.m.admitted?.includes?.("solstice") && !JSON.stringify(vs.m).includes(String(fake.port)),
    "J1 a join is told the video sources' state with its snapshot (inside 200 ms), not at the next 5 s poll",
    { after: near.map((x) => `${x.m.type}@${x.dt}ms`), admitted: vs?.m.admitted });

  // J2: Ann watches a screen in the yard, then travels to the lane on the same socket: the appliance hears the session's
  // DELETE within 300 ms of the lane's snapshot. The sweep (every 1 s) would close it too, so 300 ms is the window.
  const made = await req("create", { id: "$screen", components: { label: "screen", transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, video: { source: "solstice" } } });
  ok(made.ok, "(setup) a screen with a video in the yard", made);
  const screen = IDS.of("screen");
  ws.send(JSON.stringify({ type: "video-offer", id: screen, sdp: "v=0\r\nan-offer", req: "v1" }));
  const answer = await tryUntil("the video answer", () => msgs.find((m) => m.type === "video-answer" || (m.type === "video-error" && m.req === "v1")), { ms: 6000, step: 25 });
  ok(answer?.type === "video-answer", "(setup) the screen's offer is answered", answer);
  const before = FAKE.log.filter((x) => x.method === "DELETE").length;
  const lane = await join("lane"); const landed = at[lane];
  await tryUntil("the old session's DELETE (or 1.5 s)", () => FAKE.log.some((x) => x.method === "DELETE"), { ms: 1500, step: 10 }).catch(() => null);
  const del = FAKE.log.find((x) => x.method === "DELETE");
  ok(before === 0 && lane > 0 && !!del && del.at - landed < 300,
    "J2 traveling closes the old world's video sessions at once (the appliance hears the DELETE inside 300 ms), not at the next sweep",
    { before, deleteAfterMs: del ? del.at - landed : null });
  done(S.fail ? 1 : 0);
} catch (e) { ok(false, "(run) the suite ran to its end", (e as Error)?.stack ?? String(e)); done(1); }

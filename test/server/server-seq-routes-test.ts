// test/server/server-seq-routes-test.ts — live scratch-sequencer route & join checks consolidated from geom-followup,
// request-body-cap, and heightmap-route onto ONE shared scratchSequencer instance.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/server-seq-routes-test.ts
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchSequencer } from "../harness/harness.ts";
import { openLive } from "../harness/lab-host.ts";
import { foundWorld } from "../../server/world-log.ts";
import { request } from "../../shared/protocol/authority.js";
import { helloOf } from "../../shared/protocol/hello.js";
import { until } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";

const S = suite("server-seq-routes");
const { check, ok } = S;

const KEY = "test-door", AGENT = "cap-agent-token";
const terrain = { seed: 11, size: 160, segments: 256, amplitude: 1.2, flatRadius: 12,
  features: [{ type: "hill", x: 42, z: -28, radius: 30, height: 16 }, { type: "ridge", x1: -60, z1: -55, x2: 20, z2: -62, radius: 9, height: 7 }] };

const env: Record<string, string> = { JOIN_TOKEN: KEY, SKIP_OPT_SWEEP: "1" };
const door = await scratchSequencer("server-seq-routes", {
  worlds: ["geomfollow"],
  serverEnv: env,
  prepare: (scratch) => {
    env.OPT_DIR = join(scratch, "opt"); mkdirSync(env.OPT_DIR, { recursive: true });
    env.STORE_DIR = join(scratch, "store"); mkdirSync(env.STORE_DIR, { recursive: true });
    env.EIDOVERSE_DIR = join(scratch, "library"); mkdirSync(env.EIDOVERSE_DIR, { recursive: true });
    env.AGENT_TOKENS_PATH = join(scratch, "tokens.json");
    writeFileSync(env.AGENT_TOKENS_PATH, JSON.stringify({ [AGENT]: { id: "cap-agent" } }));

    // seed the heightmap world with terrain
    const hmDir = join(scratch, "worlds", "hm");
    const { owner } = foundWorld(hmDir, "hm", "builder");
    const r = request(openLive(hmDir, "hm"), owner, "set", { id: "@world", component: "terrain", value: terrain });
    if (!r.ok) throw new Error(`seeding the terrain was refused: ${JSON.stringify(r.refused)}`);
  },
});

// seats.ts loads server/config.ts, which creates OPT_DIR when unset: set process.env.OPT_DIR BEFORE importing it
process.env.OPT_DIR = env.OPT_DIR;
const { MAX_PROPOSAL_BYTES } = await import("../../server/seats.ts");

try {
  // ---- 1. geom-followup ----
  {
    const ws = new WebSocket(door.BASE.replace("http", "ws") + "/ws");
    try {
      const got: any[] = [];
      ws.onmessage = (e) => got.push(JSON.parse(String(e.data)));
      await until("the socket opens", () => ws.readyState === 1, { ms: 8000, step: 25 });
      ws.send(JSON.stringify({ type: "join", hello: helloOf(), token: KEY, world: "geomfollow", id: "joiner", replica: true }));
      const snap = await until("the snapshot", () => got.find((m) => m.type === "snapshot"), { ms: 8000, step: 25 });
      ok(!!snap.state && typeof snap.state === "object" && !JSON.stringify(snap.state).includes('"model"'),
        "G1 setup: the snapshot carries the fold, and no placed model is in it", JSON.stringify(snap.state)?.slice(0, 200));
      const geom = await until("the geom follow-up", () => got.find((m) => m.type === "geom"), { ms: 5000, step: 25 }).catch(() => null);
      ok(geom && geom.geom && typeof geom.geom === "object" && Object.keys(geom.geom).length === 0,
        "G1 a join to a world without models still gets its geom follow-up, empty", JSON.stringify(geom ?? got.map((m) => m.type)));
      ok(got.findIndex((m) => m.type === "geom") > got.findIndex((m) => m.type === "snapshot"), "G2 it comes after the snapshot", got.map((m) => m.type));
    } finally {
      try { ws.close(); } catch { /* closed */ }
    }
  }

  // ---- 2. request-body-cap ----
  {
    const post = async (p: string, body: Uint8Array | ReadableStream<Uint8Array>, bearer: string) => {
      const res = await fetch(`${door.BASE}${p}`, { method: "POST", body, headers: { authorization: `Bearer ${bearer}` } });
      return { status: res.status, text: await res.text() };
    };
    const chunked = (b: Uint8Array) => {
      const parts = [b.subarray(0, b.length >> 1), b.subarray(b.length >> 1)];
      return new ReadableStream<Uint8Array>({ pull(c) { const n = parts.shift(); if (n) c.enqueue(n); else c.close(); } });
    };
    const json = (n: number) => { const b = new Uint8Array(n).fill(0x20); b[0] = 0x7b; b[n - 1] = 0x7d; return b; };

    let r = await post("/seat-profile", json(MAX_PROPOSAL_BYTES + 1), AGENT);
    check(`/seat-profile one byte over MAX_PROPOSAL_BYTES (${MAX_PROPOSAL_BYTES}): 413 in the cap's words`, r.status === 413 && r.text.includes(`proposal exceeds ${MAX_PROPOSAL_BYTES} bytes`), `${r.status} ${r.text.slice(0, 120)}`);
    r = await post("/seat-profile", chunked(json(MAX_PROPOSAL_BYTES + 1)), AGENT);
    check("…and chunked, with no length to trust: 413, the same cap", r.status === 413 && r.text.includes(`proposal exceeds ${MAX_PROPOSAL_BYTES} bytes`), `${r.status} ${r.text.slice(0, 120)}`);
    r = await post("/seat-profile", json(MAX_PROPOSAL_BYTES), AGENT);
    check("…while exactly the cap is read (answered 422 on its content, not 413)", r.status === 422 && !r.text.includes("proposal exceeds"), `${r.status} ${r.text.slice(0, 120)}`);

    const thumb = join(env.OPT_DIR, "thumbs", "capthumb.png");
    const png = (n: number) => { const b = new Uint8Array(n); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 1, 0].slice(0, n)); return b; };
    r = await post("/thumb?name=capthumb", png(400_001), KEY);
    check("/thumb one byte over 400 000: 413 \"thumb too large\", nothing written", r.status === 413 && /thumb too large/.test(r.text) && !existsSync(thumb), `${r.status} ${r.text.slice(0, 80)} written=${existsSync(thumb)}`);
    r = await post("/thumb?name=capthumb", png(400_000), KEY);
    check("…while exactly the cap is stored", r.status === 200 && existsSync(thumb) && statSync(thumb).size === 400_000, `${r.status} ${r.text.slice(0, 80)}`);

    const perflog = join(door.SCRATCH, "worlds", ".perflogs.jsonl");
    const lines = () => existsSync(perflog) ? readFileSync(perflog, "utf8").split("\n").filter(Boolean).length : 0;
    const beacon = (n: number) => { const head = `{"probe":"cap","pad":"`, tail = `"}`; return new TextEncoder().encode(head + "x".repeat(n - head.length - tail.length) + tail); };
    r = await post("/perflog", beacon(100_001), KEY);
    check("/perflog one byte over 100 000: answered ok, nothing appended", r.status === 200 && r.text === "ok" && lines() === 0, `${r.status} ${r.text} lines=${lines()}`);
    r = await post("/perflog", beacon(100_000), KEY);
    check("…while exactly the cap is appended (the control: the beacon itself is well formed)", r.status === 200 && lines() === 1, `${r.status} lines=${lines()}`);
  }

  // ---- 3. heightmap-route ----
  {
    const get = async (q: string, ip = "9.9.9.9") => {
      const t0 = performance.now();
      const r = await fetch(`${door.BASE}/heightmap?world=hm&${q}`, { headers: { "x-real-ip": ip, authorization: `Bearer ${KEY}` } });
      const body = new Uint8Array(await r.arrayBuffer());
      return { status: r.status, ms: performance.now() - t0, bytes: body.length, retry: r.headers.get("retry-after") };
    };
    const json = await get("format=json");
    check("the json range answers without an export", json.status === 200);
    const six = [];
    for (let res = 507; res <= 512; res++) six.push(await get(`res=${res}`));
    check("six new near-maximum exports are served", six.every((r) => r.status === 200 && r.bytes > 100_000), six.map((r) => r.status).join(","));
    const seventh = await get("res=513");
    check("the seventh is refused with 429 and a Retry-After", seventh.status === 429 && Number(seventh.retry) > 0, `${seventh.ms.toFixed(1)} ms vs ${Math.max(...six.map((r) => r.ms)).toFixed(0)} ms for the slowest export`);
    const again = await get("res=513");
    check("asking again is refused again: the refused export was never made or cached", again.status === 429, `${again.status} ${again.bytes}B`);
    const cached = await get("res=509");
    check("an export already made still serves to the same address", cached.status === 200 && cached.bytes > 100_000);
    check("another address has its own budget", (await get("res=513", "8.8.8.8")).status === 200);
  }
} finally {
  await door.cleanup(S.fail ? 1 : 0);
}

S.done();

// upload-cap-test — /upload's whole-body cap (UPLOAD_CAP; server/request-body.ts readCappedBytes, called by server/upload.ts) on a scratch door at UPLOAD_CAP_MB=1:
// one byte over is refused in the cap's own words, with a length or chunked (a stream far past it is cancelled near the cap), and nothing is stored; exactly the cap is read.
// (image-upload-test's oversize row is refused by the narrower IMAGE_CAP, so it never reaches this one.)
// A second door at UPLOAD_CAP_MB=200: a body past Bun's own request-body limit (128 MiB) and under the cap is read too.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/upload-cap-test.ts
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { scratchSequencer } from "../harness/harness.ts";
import { suite } from "../gate/suite.ts";
import { readCappedBytes } from "../../server/request-body.ts";

const S = suite("upload-cap-test"), { check } = S;

const KEY = "test-door";
const env: Record<string, string> = { JOIN_TOKEN: KEY, UPLOAD_CAP_MB: "1", SKIP_OPT_SWEEP: "1" };   // OPT_DIR: the scratch's own store
const door = await scratchSequencer("uploadcap", { serverEnv: env, prepare: (scratch) => { env.OPT_DIR = join(scratch, "opt"); mkdirSync(env.OPT_DIR); } });
const OPT = env.OPT_DIR;
const up = async (body: Uint8Array | ReadableStream<Uint8Array>) => {
  const res = await fetch(`${door.BASE}/upload?name=cap.glb`, { method: "POST", body, headers: { authorization: `Bearer ${KEY}` } });
  return { status: res.status, text: await res.text() };
};
try {
  const over = new Uint8Array(1_000_000 + 1);
  let u = await up(over);
  check("a model upload one byte over UPLOAD_CAP (with Content-Length): 413 in the whole-body cap's words", u.status === 413 && /^too large \(1MB cap\)/.test(u.text), `${u.status} ${u.text.slice(0, 80)}`);
  const chunks = [over.subarray(0, 400_000), over.subarray(400_000, 800_000), over.subarray(800_000)];
  u = await up(new ReadableStream({ pull(c) { const n = chunks.shift(); if (n) c.enqueue(n); else c.close(); } }));
  check("...and chunked, with no length to trust: 413, the same cap", u.status === 413 && /^too large \(1MB cap\)/.test(u.text), `${u.status} ${u.text.slice(0, 80)}`);
  // over the wire the client's pull count is read-ahead until the 413 arrives, not the server's reading, so the row asserts the refusal only
  const block = new Uint8Array(100_000); let pulls = 0;
  u = await up(new ReadableStream({ pull(c) { if (++pulls > 1000) c.close(); else c.enqueue(block); } }));
  check("...and a 100 MB stream is refused in the cap's words", u.status === 413 && /^too large \(1MB cap\)/.test(u.text), `${u.status} ${u.text.slice(0, 80)} after ${pulls} pulls`);
  // in process there is no read-ahead: the reader stops at the pull that passes the cap (11 of 100 kB for 1 MB) and cancels the stream
  let inPulls = 0, cancelled = false;
  const req = new Request("http://x/", { method: "POST", duplex: "half", body: new ReadableStream({
    pull(c) { if (++inPulls > 1000) c.close(); else c.enqueue(block); }, cancel() { cancelled = true; } }) } as RequestInit);
  const out = await readCappedBytes(req, 1_000_000);
  check("readCappedBytes stops at the pull that passes the cap and cancels the rest", out === null && cancelled && inPulls <= 12, `${out === null ? "refused" : "read"} after ${inPulls} pulls, cancelled=${cancelled}`);
  const stored = (() => { try { return readdirSync(join(OPT, "store"), { recursive: true }).length; } catch { return 0; } })();
  check("...and nothing refused was stored", stored === 0, `${stored} entries under store/`);
  u = await up(new Uint8Array(1_000_000));
  check("exactly UPLOAD_CAP is read (refused for what it is, not its size)", u.status !== 413, `${u.status} ${u.text.slice(0, 80)}`);
  // a gi-volume's stored bake (?as=gi-bake): checked before it is kept, and served again by its whole content address
  const { encodeBake } = await import("../../shared/gi-bake.js"), good = encodeBake({ counts: [2, 2, 2], settings: "00".repeat(8), listed: [], sh: new Uint16Array(8 * 27) });
  const send = (body: Uint8Array, key = KEY) => fetch(`${door.BASE}/upload?as=gi-bake`, { method: "POST", body, headers: { authorization: `Bearer ${key}` } });
  const junk = await send(good.slice(0, -2)), stranger = await send(good, "nobody"), none = (() => { try { return readdirSync(join(OPT, "store", "gi")).length; } catch { return 0; } })();
  const kept = await send(good), { bake } = kept.ok ? await kept.json() as any : { bake: "" }, back = await fetch(`${door.BASE}/eido/sha256/${bake.slice(7)}`), same = back.ok && Buffer.from(await back.arrayBuffer()).equals(Buffer.from(good));
  const full = encodeBake({ counts: [10, 10, 10], settings: "00".repeat(8), listed: Array(4096).fill("00".repeat(8)), direct: Array(4096).fill("00".repeat(8)), lightmap: `sha256:${"11".repeat(32)}`, sh: new Uint16Array(27_000) }), fits = await send(full), long = await send(new Uint8Array(full.length + 1)), said = await long.text();
  check("the longest bake there can be is kept; one byte more is not read (the bake's own cap, under UPLOAD_CAP)", fits.ok && long.status === 413 && /^baked light too large/.test(said), `${full.length} ${fits.status} ${long.status} ${said}`);
  check("a stored bake cut short, or sent without the door's key, is refused and not kept; a whole one comes back byte for byte by its address", junk.status === 415 && stranger.status === 401 && none === 0 && same, `${junk.status} ${stranger.status} ${none} ${bake} ${back.status}`);
  // the lightmap a bake names (?as=gi-lightmap): the same door
  const { encodeLightmap } = await import("../../shared/gi-lightmap.js"), map = encodeLightmap({ width: 4, height: 2, density: 20, meshes: [{ thing: "ab".repeat(8), nth: 0, uv: new Uint16Array(12) }], texels: new Uint32Array(8) });
  const sendMap = (body: Uint8Array) => fetch(`${door.BASE}/upload?as=gi-lightmap`, { method: "POST", body, headers: { authorization: `Bearer ${KEY}` } });
  const cut = await sendMap(map.slice(0, -4)), asBake = await send(map), keptMap = await sendMap(map), named = keptMap.ok ? (await keptMap.json() as any).bake : "", mapBack = await fetch(`${door.BASE}/eido/sha256/${named.slice(7)}`);
  check("a lightmap cut short is refused, and one sent as a bake; a whole one comes back byte for byte by its address", cut.status === 415 && asBake.status === 415 && mapBack.ok && Buffer.from(await mapBack.arrayBuffer()).equals(Buffer.from(map)), `${cut.status} ${asBake.status} ${keptMap.status} ${mapBack.status}`);
} finally { await door.cleanup(S.fail ? 1 : 0); }
// A cap an operator raises past Bun's own request-body limit (128 MiB, answered with a bare 413 before any route runs):
// server.ts moves that limit with the cap, so a body between the two is read to its end.
{ const env2: Record<string, string> = { JOIN_TOKEN: KEY, UPLOAD_CAP_MB: "200", SKIP_OPT_SWEEP: "1" };
  const door2 = await scratchSequencer("uploadcap-raised", { serverEnv: env2, prepare: (scratch) => { env2.OPT_DIR = join(scratch, "opt"); mkdirSync(env2.OPT_DIR); } });
  try {
    let left = 135; const block = new Uint8Array(1_000_000);
    const res = await fetch(`${door2.BASE}/upload?name=cap.glb`, { method: "POST", headers: { authorization: `Bearer ${KEY}` },
      body: new ReadableStream({ pull(c) { if (left-- > 0) c.enqueue(block); else c.close(); } }) });
    const text = await res.text();
    check("at UPLOAD_CAP_MB=200 a 135 MB body (past Bun's 128 MiB) is read to its end: refused for what it is, not its size", res.status === 415, `${res.status} ${text.slice(0, 80)}`);
  } finally { await door2.cleanup(S.fail ? 1 : 0); }
}
S.done();

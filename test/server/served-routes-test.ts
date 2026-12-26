// served-routes-test: a route per family the client needs (a sample, not every import), really served, and every response isolated. `bun test/server/served-routes-test.ts`
// One table over a real server: status, a byte floor, COOP same-origin + COEP credentialless per row (server/routes.ts
// isolate()); without COEP on the document (or a worker's script) crossOriginIsolated goes false and wasm silently loses its threads. The
// hashed piper chunk name (piper-o91UDS6e.js) is pinned on purpose: this is what notices a dep bump renaming it.

import { join } from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { suite } from "../gate/suite.ts";
import { serverHealthy, startServer } from "../harness/harness.ts";

const S = suite("served-routes");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// the child's per-run nonce on /health (BENCH_NONCE) is checked before any vector and again after them
const scratch = mkdtempSync(join(tmpdir(), "served-routes-"));
process.on("exit", () => { try { rmSync(scratch, { recursive: true, force: true }); } catch { /* best effort */ } });
const srv = await startServer(
  { ...process.env, JOIN_TOKEN: "served-routes-test", WORLDS_DIR: scratch, GZIP_MAX_MB: "1" },
  scratch,
  { from: 20000, ms: 15_000, tag: "served-routes" },
);
if (srv.dead) {
  const errTail = (() => { try { return readFileSync(srv.errPath, "utf8").trim().slice(-600); } catch { return ""; } })();
  throw new Error(`served-routes server failed to start (exit ${srv.proc.exitCode})${errTail ? `\n${errTail}` : ""}`);
}
const PORT = srv.port, BASE = `http://127.0.0.1:${PORT}`, NONCE = srv.nonce, server = srv.proc;
const childAlive = () => server.exitCode === null && server.signalCode === null;
const ours = async () => (await serverHealthy(PORT, NONCE)) === "ours";
check("listener on a verified-free port is OUR child (nonce round-trip)", childAlive() && await ours(), `:${PORT} child ${childAlive() ? "alive" : `exited ${server.exitCode}`}`);

// containment (#381 bot review 1): the store a test child gets, read in a fresh process under each environment. An OPT_DIR
// inherited from the shell may be a live server's, so it is kept only inside the gate's scratch; a store the test names is its own
{
  const HARNESS = join(import.meta.dir, "..", "harness", "harness.ts");
  const stateIn = (env: Record<string, string | undefined>, opt?: string, relay?: string) => {
    const r = Bun.spawnSync([process.execPath, "-e", `const { scratchState } = await import(${JSON.stringify(HARNESS)}); console.log(JSON.stringify(scratchState(${JSON.stringify(opt ?? null)} ?? undefined, ${JSON.stringify(relay ?? null)} ?? undefined)))`],
      { env: { ...process.env, PROTOCOL_SCRATCH: undefined, OPT_DIR: undefined, RELAY_STATE_DIR: undefined, ...env } });
    try { return JSON.parse(r.stdout.toString().trim().split("\n").pop()!); } catch { return { err: r.stderr.toString().slice(-300) }; }
  };
  const box = mkdtempSync(join(tmpdir(), "served-routes-state-")), live = join(box, "live-opt"), gate = join(box, "gate");
  const fromShell = stateIn({ OPT_DIR: live });
  check("an OPT_DIR inherited from the shell (a live store) is never a test child's: it gets a scratch store, and its relay state follows",
    !!fromShell.OPT_DIR && fromShell.OPT_DIR !== live && !fromShell.OPT_DIR.startsWith(box) && fromShell.RELAY_STATE_DIR === fromShell.OPT_DIR, fromShell);
  const fromGate = stateIn({ PROTOCOL_SCRATCH: gate, OPT_DIR: join(gate, "opt") });
  check("…the gate's own OPT_DIR, inside its PROTOCOL_SCRATCH, is kept (it holds the seeded prop fixtures)", fromGate.OPT_DIR === join(gate, "opt"), fromGate);
  const named = stateIn({ OPT_DIR: live }, join(box, "mine"));
  check("…and a store the test names itself is used, whatever the shell exported", named.OPT_DIR === join(box, "mine"), named);
  const relayed = stateIn({ OPT_DIR: live, RELAY_STATE_DIR: join(box, "shell-relay") }, undefined, join(box, "my-relay")), inheritedRelay = stateIn({ RELAY_STATE_DIR: join(box, "shell-relay") }, undefined, join(box, "shell-relay"));
  check("…a relay dir the test names is kept; one merely inherited from the shell follows the scratch store",
    relayed.RELAY_STATE_DIR === join(box, "my-relay") && inheritedRelay.RELAY_STATE_DIR === inheritedRelay.OPT_DIR && !inheritedRelay.OPT_DIR?.startsWith(box), { relayed, inheritedRelay });
  try { rmSync(box, { recursive: true, force: true }); } catch { /* best effort */ }
}

// [path, expected status, byte floor]; a truncated serve is as dead as a 404. The static tree is rooted AT client/.
const ROUTES: [string, number, number][] = [
  ["/", 200, 500],                                   // the document itself
  ["/main.js", 200, 1_000],
  ["/lib/core.js", 200, 1_000],
  ["/nonexistent-404", 404, 0],                      // a 404 is isolated too
  // the TTS runtime's import-map targets (client/index.html)
  ["/node_modules/@mintplex-labs/piper-tts-web/dist/piper-tts-web.js", 200, 1_000],
  ["/node_modules/onnxruntime-web/dist/ort.bundle.min.mjs", 200, 100_000],
  // the phonemizer chunk piper-phon.js resolves for the worker (hashed name, pinned: see header)
  ["/node_modules/@mintplex-labs/piper-tts-web/dist/piper-o91UDS6e.js", 200, 1_000],
  // ORT's wasm sidecars, fetched relative to the bundle at session build
  ["/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm", 200, 1_000_000],
  ["/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm", 200, 1_000_000],
  // vendored phonemizer runtime (see client/vendor/piper/NOTICE.md)
  ["/vendor/piper/piper_phonemize.wasm", 200, 100_000],
  ["/vendor/piper/piper_phonemize.data", 200, 1_000_000],
  // the credits page (E ▸ About links it), and the vendored GPL runtime's licence and notice it points to
  ["/credits.html", 200, 5_000],
  ["/vendor/piper/LICENSE-GPL-3.0.txt", 200, 30_000],
  ["/vendor/piper/NOTICE.md", 200, 1_000],
  // the worker itself, and the modules it imports at runtime
  ["/lib/audio/phon.worker.js", 200, 500],
  ["/lib/audio/tts.js", 200, 1_000],
  ["/lib/audio/engine-piper.js", 200, 1_000],
  // a missing optional TTS chunk 404s honestly (not index.html), so engine-piper's guarded import gets a catchable failure
  ["/node_modules/@mintplex-labs/piper-tts-web/dist/no-such-chunk.js", 404, 0],
];

console.log(`\n— served routes (:${PORT}) —`);
for (const [path, status, minBytes] of ROUTES) {
  try {
    const res = await fetch(`${BASE}${path}`);
    const body = new Uint8Array(await res.arrayBuffer());
    const coop = res.headers.get("cross-origin-opener-policy"), coep = res.headers.get("cross-origin-embedder-policy");
    const html = status === 404 && new TextDecoder().decode(body).includes("<html");
    // exact credentialless, not require-corp (a different product decision): a "stricter is safer" edit has to argue
    check(`${path} ${status}`, res.status === status && body.byteLength >= minBytes && !html && coop === "same-origin" && coep === "credentialless",
      `status=${res.status} bytes=${body.byteLength} (need ${status}, ≥${minBytes}) html=${html} COOP=${coop} COEP=${coep}`);
  } catch (e) { check(path, false, String(e).slice(0, 60)); }
}

try {
  const page = await (await fetch(`${BASE}/credits.html`)).text();
  const items = page.match(/class="item\b/g)?.length ?? 0, empty = page.match(/href=""/g)?.length ?? 0;
  check("/credits.html lists at least 15 credited works, and no link in it is empty", items >= 15 && empty === 0, `items=${items} empty hrefs=${empty}`);
} catch (e) { check("/credits.html lists its credits", false, String(e).slice(0, 60)); }

// the client tree is served as /shared/ is (the control): gzipped on request, and an ETag revalidation is a 304
for (const path of ["/", "/lib/core.js", "/shared/components.js"]) {
  try {
    const res = await fetch(`${BASE}${path}`, { headers: { "accept-encoding": "gzip" } }); await res.arrayBuffer();
    const etag = res.headers.get("etag");
    const again = etag ? await fetch(`${BASE}${path}`, { headers: { "if-none-match": etag } }) : null;
    check(`${path}: gzipped on request and revalidated to a 304 by its ETag`, res.status === 200 && res.headers.get("content-encoding") === "gzip" && again?.status === 304,
      `status=${res.status} encoding=${res.headers.get("content-encoding")} etag=${etag} again=${again?.status}`);
  } catch (e) { check(path, false, String(e).slice(0, 60)); }
}

// one URL, two encodings: each carries Vary (a shared cache must not hand the plain one to a gzip asker, or back), and
// their ETags differ (a strong ETag names the bytes)
try {
  const gz = await fetch(`${BASE}/lib/core.js`, { headers: { "accept-encoding": "gzip" } }); await gz.arrayBuffer();
  const plain = await fetch(`${BASE}/lib/core.js`, { headers: { "accept-encoding": "identity" } }); await plain.arrayBuffer();
  const vary = (r: Response) => /accept-encoding/i.test(r.headers.get("vary") ?? "");
  check("/lib/core.js: gzip and identity both carry Vary: accept-encoding, under different ETags",
    gz.headers.get("content-encoding") === "gzip" && !plain.headers.get("content-encoding") && vary(gz) && vary(plain) && !!gz.headers.get("etag") && gz.headers.get("etag") !== plain.headers.get("etag"),
    `gz vary=${gz.headers.get("vary")} etag=${gz.headers.get("etag")}; plain vary=${plain.headers.get("vary")} etag=${plain.headers.get("etag")}`);
} catch (e) { check("gzip/identity Vary and ETag", false, String(e).slice(0, 60)); }

// what a browser may keep: our code, asked about each time (no-cache); never the page itself, which names it. A small module is compressed too
for (const [path, want] of [["/", "no-store"], ["/main.js", "no-cache"], ["/lib/version.js", "no-cache"], ["/lib/edge.js", "no-cache"], ["/shared/input.js", "no-cache"]]) {
  try {
    const res = await fetch(`${BASE}${path}`, { headers: { "accept-encoding": "gzip" } }); const n = (await res.arrayBuffer()).byteLength, enc = res.headers.get("content-encoding");
    check(`${path} is ${want}, and gzipped when over 1 KB`, res.headers.get("cache-control") === want && (enc === "gzip") === (n > 1_000), `cache-control=${res.headers.get("cache-control")} encoding=${enc} bytes=${n}`);
  } catch (e) { check(`${path} is ${want}`, false, String(e).slice(0, 60)); }
}

// a file past GZIP_MAX_MB (1 here) is served as it is: gzipping it in-process would hold the serving thread, and its copy
// the gzip cache. It names one encoding, so it carries no Vary and no -gz ETag.
try {
  const big = "/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm";   // 13 MB, a gzippable type
  const res = await fetch(`${BASE}${big}`, { headers: { "accept-encoding": "gzip" } }); const n = (await res.arrayBuffer()).byteLength;
  check(`a file over GZIP_MAX_MB comes back plain, without Vary (${big})`,
    res.status === 200 && !res.headers.get("content-encoding") && !/accept-encoding/i.test(res.headers.get("vary") ?? "") && !/-gz"$/.test(res.headers.get("etag") ?? "") && n > 1_000_000,
    `status=${res.status} encoding=${res.headers.get("content-encoding")} vary=${res.headers.get("vary")} etag=${res.headers.get("etag")} bytes=${n}`);
} catch (e) { check("a file over GZIP_MAX_MB comes back plain", false, String(e).slice(0, 60)); }

// a q of 0 refuses gzip (RFC 9110 12.5.3): the file comes plain
for (const ae of ["gzip;q=0", "br, GZIP; q=0.0, identity"]) {
  try {
    const res = await fetch(`${BASE}/lib/core.js`, { headers: { "accept-encoding": ae } }); await res.arrayBuffer();
    check(`accept-encoding "${ae}": /lib/core.js comes back not gzipped`, res.status === 200 && !res.headers.get("content-encoding"), `status=${res.status} encoding=${res.headers.get("content-encoding")}`);
  } catch (e) { check(ae, false, String(e).slice(0, 60)); }
}

// the websocket upgrade must be untouched: a 101 never reaches fetch(), so the observable is that the socket still opens
const wsOk = await new Promise<boolean>((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const t = setTimeout(() => { try { ws.close(); } catch { /* */ } resolve(false); }, 4000);
  ws.onopen = () => { clearTimeout(t); ws.close(); resolve(true); };
  ws.onerror = () => { clearTimeout(t); resolve(false); };
});
check("websocket upgrade still succeeds under isolate()", wsOk);

// bind the whole run to the child once more: a mid-run crash + stale listener would pass every row above
check("child is still alive and still OURS after the vectors", childAlive() && await ours(), `exitCode=${server.exitCode}`);
await srv.close();

S.done();

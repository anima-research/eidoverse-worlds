// test/server/routes-env-test.ts — server route/store/auth tests sharing import-time scratch env configuration,
// consolidated from perflog, gz-stall, geom-gate, eidoindex-store, and agent-tokens-reload.
// All required scratch process.env.* vars are set BEFORE dynamically importing server/{routes,eidoindex,config,auth}.ts.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/routes-env-test.ts
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";

const S = suite("routes-env");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const root = mkdtempSync(join(tmpdir(), "routes-env-"));
try {

const worldsDir = join(root, "worlds");
const optDir = join(root, "opt");
const libDir = join(root, "lib");
const patchDir = join(root, "patched");
const tokensDir = join(root, "tokens");
const liveTokens = join(tokensDir, "tokens.json");
const exampleTokens = join(tokensDir, "tokens.example.json");
const vdir = join(libDir, "eidoverse/assets/vrms");
const modelsDir = join(libDir, "eidoverse", "models");

for (const d of [worldsDir, optDir, libDir, patchDir, tokensDir, vdir, modelsDir, join(libDir, "store"), join(optDir, "store"), join(patchDir, "store"), join(libDir, "models")]) {
  mkdirSync(d, { recursive: true });
}
writeFileSync(exampleTokens, JSON.stringify({ "public-token": { id: "player" } }));
writeFileSync(liveTokens, JSON.stringify({ "secret-key": { id: "alice", subs: ["agent:aid1:alice"] } }));

Object.assign(process.env, {
  SKIP_OPT_SWEEP: "1",
  WORLDS_DIR: worldsDir,
  OPT_DIR: optDir,
  EIDOVERSE_DIR: libDir,
  PATCH_DIR: patchDir,
  KTX2_TOKTX: "",
  GEOM_PER_ADDRESS: "3",
  GEOM_PER_MINUTE: "100",
  AGENT_TOKENS_PATH: liveTokens,
  MCPL_TOKENS_EXAMPLE: exampleTokens,
  SESSIONS_PATH: join(tokensDir, "sessions.json"),
});

const { route } = await import("../../server/routes.ts");
const { summarizeGlb, geomCached, geomCacheConfig } = await import("../../server/geometry.ts");
const { originalOf, contentAddressOf, storeNameMatches } = await import("../../server/eidoindex.ts");
const { PATCH_DIR } = await import("../../server/config.ts");
const { agentTokens } = await import("../../server/auth.ts");
const { boxes, buildGlb } = await import("../fixtures/two-storey-fixture.ts");

// ---- 1. perflog (POST /perflog rotation) ----
{
  const live = join(worldsDir, ".perflogs.jsonl"), old = join(worldsDir, ".perflogs.1.jsonl");
  const beacon = (ms: number) => route(new Request("http://x/perflog", { method: "POST", body: JSON.stringify({ kind: "load", ms }) }), { requestIP: () => ({ address: "192.0.2.5" }) } as any);
  const has = (f: string, ms: number) => existsSync(f) && readFileSync(f, "utf8").includes(`"ms":${ms}`);

  writeFileSync(live, (JSON.stringify({ ts: 1, addr: "x", kind: "filler", pad: "p".repeat(200) }) + "\n").repeat(26_000));
  const before = statSync(live).size;
  await beacon(4242);
  check("P1 a beacon arriving at a full file still lands (the file is rotated, not left full for good)", has(live, 4242), { before, after: existsSync(live) ? statSync(live).size : 0 });
  check("P1b ...the full file is kept as the one older copy", existsSync(old) && statSync(old).size === before, existsSync(old) ? statSync(old).size : null);
  await beacon(4343);
  check("P1c ...and later beacons keep landing", has(live, 4343));
}

// ---- 2. gz-stall (GZIP_MAX_MB skips gzipping huge avatars) ----
{
  const write = (name: string, mb: number) => {
    const b = new Uint8Array(mb * 1_000_000);
    for (let k = 0; k < b.length; k += 65536) crypto.getRandomValues(b.subarray(k, Math.min(b.length, k + 65536)));
    b.set([0x67, 0x6c, 0x54, 0x46]); writeFileSync(join(vdir, name), b);
  };
  write("big.vrm", 40); write("small.vrm", 1);
  const get = async (name: string) => {
    const t = performance.now();
    const r = await route(new Request(`http://x/library/eidoverse/assets/vrms/${name}`, { headers: { "accept-encoding": "gzip" } }), { requestIP: () => ({ address: "192.0.2.9" }) } as any);
    return { enc: r.headers.get("content-encoding"), ms: Math.round(performance.now() - t), status: r.status };
  };
  const big = await get("big.vrm");
  check("Z1 at the default GZIP_MAX_MB a 40 MB avatar is served uncompressed, and the request doesn't hold the thread to gzip it", big.status === 200 && big.enc === null && big.ms < 800, big);
  const small = await get("small.vrm");
  check("Z1b ...a body under it is gzipped as before", small.status === 200 && small.enc === "gzip", small);
}

// ---- 3. geom-gate (GET /geom?lib= rate limits, broken cache, LRU) ----
{
  const glb = await buildGlb(boxes as any);
  for (let i = 0; i < 8; i++) writeFileSync(join(modelsDir, `m${i}.glb`), glb);
  writeFileSync(join(modelsDir, "broken.glb"), new Uint8Array(4000).fill(0x42));
  const ask = (name: string, address: string) => route(new Request(`http://x/geom?lib=eidoverse/models/${name}.glb`), { requestIP: () => ({ address }) } as any) as Promise<Response>;

  const st: number[] = [];
  for (let i = 0; i < 5; i++) st.push((await ask(`m${i}`, "198.51.100.20")).status);
  check("G1 an address asking for more new parses than GEOM_PER_ADDRESS (3) a minute is refused 429 past them", st.slice(0, 3).every((s) => s === 200) && st.slice(3).every((s) => s === 429), st);
  check("G1b ...an answer already cached is never refused", (await ask("m0", "198.51.100.20")).status === 200);
  check("G1c ...another address has its own", (await ask("m5", "198.51.100.21")).status === 200);
  const local: number[] = []; for (const i of [3, 4, 6, 7]) local.push((await ask(`m${i}`, "127.0.0.1")).status);
  check("G1d ...and the box's own loopback (the agent door) is not limited per address", local.every((s) => s === 200), local);

  const warns: string[] = []; const w = console.warn; console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(" ")); };
  const unread = () => warns.filter((x) => x.includes("unreadable") && x.includes("broken.glb")).length;
  try {
    for (let i = 0; i < 3; i++) await ask("broken", "127.0.0.1");
    check("G2 a model that fails to parse is parsed once, not on every ask", unread() === 1, unread());
    const t = new Date(Date.now() + 5000); utimesSync(join(modelsDir, "broken.glb"), t, t);
    await ask("broken", "127.0.0.1");
    check("G2b ...and again once it changes", unread() === 2, unread());
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const shut = join(modelsDir, "shut.glb"); writeFileSync(shut, glb); chmodSync(shut, 0o000);
      let first: unknown;
      try { first = await summarizeGlb(shut); } finally { chmodSync(shut, 0o644); }
      const then = await summarizeGlb(shut);
      check("G2c ...but a read refused by the system (a permission, EMFILE) is tried again: once readable, the unchanged file parses", first === null && then !== null, { first: first === null ? null : "parsed", then: then === null ? null : "parsed" });
    }
  } finally { console.warn = w; }

  check("G3 the cache holds 256 models by default (a world's worth, with room)", geomCacheConfig.max >= 256, geomCacheConfig);
  const was = geomCacheConfig.max; geomCacheConfig.max = 3;
  try {
    const f = (i: number) => join(modelsDir, `c${i}.glb`);
    for (let i = 0; i < 4; i++) writeFileSync(f(i), glb);
    for (const i of [0, 1, 2]) await summarizeGlb(f(i));
    await summarizeGlb(f(0));
    await summarizeGlb(f(3));
    check("G3b ...past it, the least recently used model goes, not the one asked for again", geomCached(f(0)) && !geomCached(f(1)) && geomCached(f(3)), [0, 1, 2, 3].map((i) => geomCached(f(i))));
  } finally { geomCacheConfig.max = was; }
}

// ---- 4. eidoindex-store (originalOf rungs & traversal checks) ----
{
  const blob = (bytes: string) => { const hex = createHash("sha256").update(bytes).digest("hex"); return { bytes, hex, rel: `store/${hex.slice(0, 16)}.glb` }; };
  const inLib = blob("glTF library-store bytes"), inOpt = blob("glTF overlay-store bytes"), both = blob("glTF in both");
  writeFileSync(join(libDir, inLib.rel), inLib.bytes);
  writeFileSync(join(optDir, inOpt.rel), inOpt.bytes);
  writeFileSync(join(optDir, both.rel), both.bytes); writeFileSync(join(libDir, both.rel), "glTF a different copy");
  const onlyPatched = blob("glTF patched only"); writeFileSync(join(patchDir, onlyPatched.rel), onlyPatched.bytes);
  writeFileSync(join(libDir, "models", "robot..v2.glb"), "glTF a name with two dots");

  check("the test's patch rung is the one the server uses", PATCH_DIR === patchDir, `PATCH_DIR=${PATCH_DIR}`);
  check("a store/ blob only the asset library carries is found", originalOf(inLib.rel) === join(libDir, inLib.rel), String(originalOf(inLib.rel)));
  check("…and content-addresses to its own bytes", contentAddressOf(inLib.rel) === inLib.hex);
  check("…and its name matches its bytes", storeNameMatches(inLib.rel));
  check("an overlay store/ blob is still found", originalOf(inOpt.rel) === join(optDir, inOpt.rel));
  check("the overlay outranks the library, as on /library", originalOf(both.rel) === join(optDir, both.rel), String(originalOf(both.rel)));
  check("a patched copy is never taken for an original", originalOf(onlyPatched.rel) === null, String(originalOf(onlyPatched.rel)));
  check("a missing blob is still null", originalOf("store/0000000000000000.glb") === null);
  check("\"..\" inside a name is a name (robot..v2.glb), as /library reads it (libfile.ts)", originalOf("models/robot..v2.glb") === join(libDir, "models/robot..v2.glb"), String(originalOf("models/robot..v2.glb")));
  check("…while a \"..\" segment is still refused", originalOf("models/../../x.glb") === null && originalOf("store/../store/" + inLib.rel.slice(6)) === null);
}

// ---- 5. agent-tokens-reload (agentTokens fail-closed hot reload) ----
{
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
}
} finally {
  rmSync(root, { recursive: true, force: true });
}

S.done();

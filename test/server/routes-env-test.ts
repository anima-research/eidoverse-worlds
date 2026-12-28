// test/server/routes-env-test.ts — server/routes.ts tests sharing import-time scratch env configuration,
// consolidated from perflog, gz-stall, and geom-gate.
// All required scratch process.env.* vars are set BEFORE dynamically importing server/routes.ts.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/routes-env-test.ts
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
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
const vdir = join(libDir, "eidoverse/assets/vrms");
const modelsDir = join(libDir, "eidoverse", "models");

for (const d of [worldsDir, optDir, libDir, vdir, modelsDir]) {
  mkdirSync(d, { recursive: true });
}

Object.assign(process.env, {
  SKIP_OPT_SWEEP: "1",
  WORLDS_DIR: worldsDir,
  OPT_DIR: optDir,
  EIDOVERSE_DIR: libDir,
  KTX2_TOKTX: "",
  GEOM_PER_ADDRESS: "3",
  GEOM_PER_MINUTE: "100",
});

const { route } = await import("../../server/routes.ts");
const { summarizeGlb, geomCached, geomCacheConfig } = await import("../../server/geometry.ts");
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

  const DAY = 86_400_000, now = Date.now(), { retirePerflogs } = await import("../../server/routes.ts");
  retirePerflogs(now + 6 * DAY); const early = has(live, 4343) && existsSync(old);
  retirePerflogs(now + 8 * DAY); const moved = !existsSync(live) && has(old, 4343); utimesSync(old, (now + 0.5 * DAY) / 1000, (now + 0.5 * DAY) / 1000);
  retirePerflogs(now + 13 * DAY);
  check("P2 no load note outlives 14 days: a file is set aside after 7 and deleted 7 days after its last line", early && moved && !existsSync(old), { early, moved, gone: !existsSync(old) });
  const codes: number[] = []; for (let i = 0; i < 12; i++) codes.push((await beacon(5000 + i)).status);
  check("P3 one address can't fill the file: its notes are refused past the limit, and another's still land", codes.includes(429) && !has(live, 5011) &&
    (await route(new Request("http://x/perflog", { method: "POST", body: '{"ms":6000}' }), { requestIP: () => ({ address: "198.51.100.9" }) } as any)).status === 200 && has(live, 6000), codes);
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
} finally {
  rmSync(root, { recursive: true, force: true });
}

S.done();

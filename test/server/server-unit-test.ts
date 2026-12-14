// test/server/server-unit-test.ts — pure server/ unit contracts consolidated from detach, custody-save, gzcache,
// and tick.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/server-unit-test.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detach } from "../../server/detach.ts";
import { custodyAt } from "../../server/custody.ts";
import { gzConfig, gzipOf, gzipsAt, gzStats, gzReset } from "../../server/gzcache.ts";
import { registerSystem, startTick, tickStats, beat } from "../../server/tick.ts";
import { until } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";

const S = suite("server-unit");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// ---- 1. detach (server/detach.ts) ----
{
  const loose: unknown[] = [];
  const onLoose = (e: unknown) => loose.push(e);
  process.on("unhandledRejection", onLoose);
  const err = console.error;
  const turn = () => new Promise((r) => setImmediate(r));
  try {
    const logged: unknown[][] = [];
    console.error = (...a: unknown[]) => { logged.push(a); };
    try {
      detach(Promise.reject(new Error("boom")), "label-a");
      detach((async () => { await turn(); throw new Error("later"); })(), "label-b");
      detach(Promise.resolve(1), "label-c");
      await turn(); await turn(); await turn();
    } finally { console.error = err; }

    check("a rejection through detach is not an unhandled rejection", loose.length === 0, String(loose[0] ?? ""));
    check("...and is logged under its label", logged.some((a) => a[0] === "[label-a]" && String(a[1]).includes("boom")) && logged.some((a) => a[0] === "[label-b]"), JSON.stringify(logged.map((a) => String(a[0]))));
    check("a promise that resolves logs nothing", !logged.some((a) => a[0] === "[label-c]"));

    const told: string[] = []; const logged2: unknown[][] = [];
    console.error = (...a: unknown[]) => { logged2.push(a); };
    try {
      detach(Promise.reject(new Error("door unreadable")), "join", (e) => told.push(`refused: ${(e as Error).message}`));
      detach(Promise.resolve("fine"), "join", () => told.push("wrongly refused"));
      detach(Promise.reject(new Error("again")), "join", () => { throw new Error("the socket is gone"); });
      await turn(); await turn(); await turn();
    } finally { console.error = err; }
    check("D2 a failure's handler runs once, with the error (the joiner is sent a refusal), and only on failure", told.length === 1 && told[0] === "refused: door unreadable", told);
    check("D2b ...a handler that itself throws is logged too, never an unhandled rejection", loose.length === 0 && logged2.some((a) => String(a[1]).includes("socket is gone")), JSON.stringify(logged2.map((a) => String(a[1]))));
  } finally {
    console.error = err;
    process.off("unhandledRejection", onLoose);
  }
}

// ---- 2. custody-save (server/custody.ts atomic key persistence) ----
{
  const attempt = (f: () => string | null) => { try { return { key: f() }; } catch (e) { return { threw: (e as Error).message }; } };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "custody-save-"));
  try {
    for (const [kind, call] of [
      ["sequencer", (c: ReturnType<typeof custodyAt>) => c.sequencer()],
      ["operator", (c: ReturnType<typeof custodyAt>) => c.operator()],
      ["a founder's key", (c: ReturnType<typeof custodyAt>) => c.keyOf("founder-1", true)],
    ] as const) {
      const file = path.join(dir, kind.replace(/\W+/g, "-"), "keys.json");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const c = custodyAt(file);
      const blocker = `${file}.${process.pid}.tmp`;
      fs.mkdirSync(blocker);
      const first = attempt(() => call(c)), second = attempt(() => call(c));
      check(`${kind}: a call whose save fails throws`, "threw" in first, JSON.stringify(first));
      check(`${kind}: …and the next call hands out no key while the save still fails`, "threw" in second, JSON.stringify(second));
      fs.rmdirSync(blocker);
      const third = attempt(() => call(c)), fourth = attempt(() => call(c));
      const onDisk = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      const key = "key" in third ? third.key : null;
      check(`${kind}: once the save can succeed, the key returned is the one the file holds`, typeof key === "string" && onDisk.includes(key.slice("ed25519:".length)), JSON.stringify({ third, onDisk: onDisk.slice(0, 120) }));
      check(`${kind}: …and the next call returns the same key`, "key" in fourth && fourth.key === key, JSON.stringify({ third, fourth }));
    }
    const file = path.join(dir, "kept", "keys.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const c = custodyAt(file);
    const sequencer = attempt(() => c.sequencer()), founder = c.keyOf("founder", true);
    const blocker = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(blocker);
    const operator = attempt(() => c.operator()), stillHeld = c.keyOf("founder", false), again = attempt(() => c.sequencer());
    const held = fs.readFileSync(file, "utf8");
    fs.rmdirSync(blocker);
    check("a key already held still answers, without minting, after another key's save fails", founder != null && stillHeld === founder, JSON.stringify({ founder, stillHeld }));
    check("a key already on disk is still handed out after another key's save fails, and the file still holds it",
      "key" in sequencer && "threw" in operator && "key" in again && again.key === sequencer.key && held.includes(String(sequencer.key).slice("ed25519:".length)) && !held.includes('"operator"'),
      JSON.stringify({ sequencer, operator, again, held: held.slice(0, 160) }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- 3. gzcache (server/gzcache.ts LRU & size ceiling) ----
{
  const bytesOf = (n: number, _seed: number) => crypto.getRandomValues(new Uint8Array(n));
  let reads = 0;
  const ask = (name: string, n: number, mtime = 1, seed = name.length) => gzipOf(`/f/${name}`, mtime, n, () => { reads++; return bytesOf(n, seed); });

  // at the defaults, a body over 32 MB is served plain, by design (gzip holds the serving thread: test/server/routes-env-test.ts)
  check("Z0 at the default GZIP_MAX_MB (32) a 30 MB file gzips and a 35 MB avatar is served plain", gzipsAt(30_000_000) && !gzipsAt(35_000_000), gzConfig);
  const origMaxBytes = gzConfig.maxBytes, origMaxFile = gzConfig.maxFile;
  try {
    gzConfig.maxBytes = 50_000; gzConfig.maxFile = 30_000; gzReset();
    for (let i = 0; i < 10; i++) ask(`a${i}`, 20_000, 1, i);
    check("the copies kept stay under the byte budget", gzStats().bytes <= 50_000 && gzStats().entries >= 1, gzStats());

    gzReset(); reads = 0;
    ask("x", 20_000, 1, 1); ask("y", 20_000, 1, 2);
    ask("x", 20_000, 1, 1);
    ask("z", 20_000, 1, 3);
    reads = 0; ask("x", 20_000, 1, 1); const xKept = reads === 0;
    reads = 0; ask("y", 20_000, 1, 2); const yMade = reads === 1;
    check("least recently served goes first; a recent one is kept", xKept && yMade, { xKept, yMade });

    gzReset(); reads = 0;
    ask("m", 10_000, 1); ask("m", 10_000, 2);
    check("a changed file (new mtime) is gzipped again and replaces its old copy", reads === 2 && gzStats().entries === 1 && gzStats().bytes < 11_000, { reads, ...gzStats() });

    gzReset(); reads = 0;
    const over = ask("big", 30_001);
    check("a file over GZIP_MAX_MB is not gzipped (null) and not read", over === null && reads === 0 && gzStats().entries === 0);
    const at = ask("edge", 30_000);
    check("...one at the limit is", at instanceof Uint8Array && Bun.gunzipSync(at).length === 30_000);
  } finally {
    gzConfig.maxBytes = origMaxBytes; gzConfig.maxFile = origMaxFile; gzReset();
  }
}

// ---- 4. tick (server/tick.ts cadence, isolation, gauges) ----
{
  let fast = 0, slow = 0, after = 0;
  registerSystem({ name: "fast", everyMs: 20, fn: () => { fast++; } });
  registerSystem({ name: "bomb", everyMs: 20, fn: () => { throw new Error("boom"); } });
  registerSystem({ name: "after-bomb", everyMs: 20, fn: () => { after++; } });
  registerSystem({ name: "slow", everyMs: 150, fn: () => { slow++; } });
  const T0 = 1_000_000;
  for (let k = 1; k <= 20; k++) beat(T0 + 20 * k);
  const st = tickStats();
  const by = Object.fromEntries(st.systems.map((s) => [s.name, s]));

  check("base cadence runs the fast system on every beat", fast === 20, `fast=${fast} in 20 beats`);
  check("coarse cadence rides the accumulator: at least 150 ms apart (beats 1, 9 and 17)", slow === 3, `slow=${slow} in 400ms at 150ms`);
  check("a throwing system never stops its neighbors", after === fast, `after-bomb=${after} vs fast=${fast}`);
  check("the throw is recorded, not swallowed", by.bomb.errors === 20 && by.bomb.lastError!.includes("boom"), JSON.stringify(by.bomb));
  check("healthy systems carry no lastError", by.fast.lastError === null);
  check("gauges measure", by.fast.runs === fast && by.fast.worstMs >= 0, JSON.stringify(by.fast));
  startTick(20);
  check("startTick drives the beat on its interval", await until("a real beat runs the fast system", () => fast > 20, { ms: 2000 }));
  check("double start refuses", (() => { try { startTick(20); return false; } catch { return true; } })());
}

S.done();

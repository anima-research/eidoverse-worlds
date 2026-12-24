// test/server/gz-cache-test.ts — server/gz-cache.ts LRU & size ceiling contracts.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/gz-cache-test.ts
import { gzConfig, gzipOf, gzipsAt, gzStats, gzReset } from "../../server/gz-cache.ts";
import { suite } from "../gate/suite.ts";

const S = suite("gzcache");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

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

S.done();

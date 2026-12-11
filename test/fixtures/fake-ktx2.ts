// test/fixtures/fake-ktx2.ts — a stand-in KTX2 encoder on disk, for suites that test the code around the encoder (the
// argv we pass, the sizes we ask for, what we do with its output or its failure), never the encoder itself.
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
export { CANNED_KTX2, ktx2At, pngSize } from "./fake-ktx2-encoder.ts";

const SCRIPT = fileURLToPath(new URL("./fake-ktx2-encoder.ts", import.meta.url));

/** An executable named `toktx` or `ktx` in a fresh temp dir (optimize.ts tells the two by basename), running
 *  fake-ktx2-encoder.ts with this bun as that tool (FAKE_KTX2_KIND). `env` is set by the wrapper itself
 *  (FAKE_TOKTX_ARGLOG, FAKE_TOKTX_MODE…), so it holds whoever spawns the encoder. Remove `dir` when done. */
export function fakeKtx2Encoder(kind: "toktx" | "ktx" = "toktx", env: Record<string, string> = {}): { path: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), `ew-fake-${kind}-`));
  const sets = Object.entries({ ...env, FAKE_KTX2_KIND: kind });
  // process.execPath, not "bun": the Windows .cmd shim (docs/history/INCIDENTS.md)
  if (process.platform === "win32") {
    const path = join(dir, `${kind}.cmd`);
    writeFileSync(path, `@echo off\r\n${sets.map(([k, v]) => `set "${k}=${v}"\r\n`).join("")}"${process.execPath}" run "${SCRIPT}" %*\r\nexit /b %ERRORLEVEL%\r\n`);
    return { path, dir };
  }
  const path = join(dir, kind);
  writeFileSync(path, `#!/bin/sh\n${sets.map(([k, v]) => `export ${k}='${v.replace(/'/g, "'\\''")}'\n`).join("")}exec "${process.execPath}" run "${SCRIPT}" "$@"\n`);
  chmodSync(path, 0o755);
  return { path, dir };
}

/** The command lines the stand-in logged to FAKE_TOKTX_ARGLOG, one argv per encode, as arrays (a value with a space in it
 *  stays one word). [] when nothing was logged. */
export function argvLog(path: string): string[][] {
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}

/** Whether argv gives each flag of `pairs` (flag, value, flag, value…) exactly once, with its value right after it: a later
 *  copy of a flag would override the first. */
export function hasOnce(argv: string[], ...pairs: string[]): boolean {
  for (let i = 0; i < pairs.length; i += 2) {
    const at = argv.flatMap((x, k) => (x === pairs[i] ? [k] : []));
    if (at.length !== 1 || argv[at[0] + 1] !== pairs[i + 1]) return false;
  }
  return true;
}

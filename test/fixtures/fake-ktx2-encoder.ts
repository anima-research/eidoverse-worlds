// test/fixtures/fake-ktx2-encoder.ts — the stand-in KTX2 encoder that test/fixtures/fake-ktx2.ts wraps as `toktx` or `ktx`.
// argv is the real tool's: toktx [...flags, out, in]; ktx create [...flags, in, out]. It writes a real KTX2 container at
// the size it was asked for (toktx's --resize WxH, else the input PNG's own size), and FAKE_TOKTX_MODE picks a failure.
import fs from "node:fs";
import path from "node:path";

export const CANNED_KTX2 = Uint8Array.from(atob(
  "q0tUWCAyMLsNChoKAAAAAAEAAAAEAAAABAAAAAAAAAAAAAAAAQAAAAMAAAABAAAAmAAAACwAAADEAAAAeAAAAEABAAAAAAAAtwAAAAAAAAD5AQAAAAAAAAEAAAAAAAAAAAAAAAAAAAD4AQAAAAAAAAEAAAAAAAAAAAAAAAAAAAD3AQAAAAAAAAEAAAAAAAAAAAAAAAAAAAAsAAAAAAAAAAIAKACjAQIAAwMAAAgAAAAAAAAAAAA/AAAAAAAAAAAA/////xIAAABLVFhvcmllbnRhdGlvbgByZAAAACcAAABLVFh3cml0ZXIAdG9rdHggdjQuNC4yIC8gbGlia3R4IHY0LjQuMgAALgAAAEtUWHdyaXRlclNjUGFyYW1zAC0tZW5jb2RlIGV0YzFzIC0tcWxldmVsIDEyOAAAAAAAAAADAAMALwAAAA0AAAArAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAALABIAAAAAAACIIEDVAAAAAGBQMu0EYGABMAAAAAAAAIBCAKQAAAAAAEGiR9GgYpPr//4cqVf9XVVVVBQDBRAAAAAAAAPJfbQCYAAAAAAAAQUYATAAQAAAAgEBxADABAAAAAACAAAIMBgo="),
  (c) => c.charCodeAt(0));

/** The width and height a PNG's IHDR declares, or null for anything else (a JPEG keeps the canned size). */
export function pngSize(bytes: Uint8Array): [number, number] | null {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [dv.getUint32(16), dv.getUint32(20)];
}

/** The canned container with its pixelWidth (@20) and pixelHeight (@24) set: the size is all these suites read. */
export function ktx2At([w, h]: [number, number]): Uint8Array {
  const out = CANNED_KTX2.slice(), dv = new DataView(out.buffer);
  dv.setUint32(20, w, true); dv.setUint32(24, h, true);
  return out;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const create = argv[0] === "create";
  const outPath = create ? argv[argv.length - 1] : argv[argv.length - 2], inPath = create ? argv[argv.length - 2] : argv[argv.length - 1];
  const mode = process.env.FAKE_TOKTX_MODE ?? "ok";
  if (process.env.FAKE_TOKTX_ARGLOG) fs.appendFileSync(process.env.FAKE_TOKTX_ARGLOG, argv.join(" ") + "\n");
  const counter = process.env.FAKE_TOKTX_COUNTER;
  let n = 1;
  if (counter) { n = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0) + 1; fs.writeFileSync(counter, String(n)); }
  if (mode === "hang") {   // an encode that never answers, naming itself, the process that started it and its temp dir (a JSON line)
    const release = process.env.FAKE_TOKTX_PIDS + ".release", logs = path.dirname(release);
    fs.appendFileSync(process.env.FAKE_TOKTX_PIDS!, JSON.stringify({ pid: process.pid, ppid: process.ppid, dir: path.dirname(outPath) }) + "\n");
    setInterval(() => { if (fs.existsSync(release) || !fs.existsSync(logs)) process.exit(0); }, 100);   // released, or the suite's logs dir is gone
    await new Promise(() => {});
  }
  if (mode === "fail" || (mode === "fail-second" && n % 2 === 0)) { console.error("fake toktx: refusing " + inPath); process.exit(1); }
  if (mode === "garbage") { fs.writeFileSync(outPath, fs.readFileSync(inPath)); process.exit(0); }   // exit 0, bytes are the input
  const r = argv.indexOf("--resize");
  const size = r >= 0 ? (argv[r + 1].split("x").map(Number) as [number, number]) : pngSize(fs.readFileSync(inPath)) ?? [4, 4];
  const body = ktx2At(size);
  // bloat: a real KTX2 header followed by a megabyte of padding, bigger than any fixture source
  fs.writeFileSync(outPath, mode === "bloat" ? Buffer.concat([body, Buffer.alloc(1 << 20)]) : body);
  process.exit(0);
}

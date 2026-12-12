// test/fixtures/fake-ktx2-encoder.ts — the stand-in KTX2 encoder that test/fixtures/fake-ktx2.ts wraps as `toktx` or `ktx`.
// argv is the real tool's: toktx [...flags, out, in]; ktx create [...flags, in, out]. It writes a real KTX2 container at
// the size it was asked for (toktx's --resize WxH, else the input PNG's own size), and FAKE_TOKTX_MODE picks a failure.
// It is the tool its wrapper names (FAKE_KTX2_KIND): `ktx` without `create`, or `toktx` with it, fails the encode, and so
// does an option the real tool does not have (KTX_CREATE_OPTIONS, TOKTX_OPTIONS).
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

/** The long options each real tool accepts, from KTX-Software v4.4.2's own option tables (toktx: tools/toktx/toktx.cc,
 *  utils/scapp.h, utils/ktxapp.h; ktx create: tools/ktx/command_create.cpp and the command.h, encode_utils_*.h,
 *  metrics_utils.h and deflate_utils.h it combines). The stand-in refuses any other, as the real tool does: a flag
 *  misspelt, or given to the wrong tool (ktx create has no --resize; toktx spells it --assign_oetf), fails the encode. */
export const KTX_CREATE_OPTIONS = new Set([
  "1d", "assign-oetf", "assign-primaries", "assign-texcoord-origin", "assign-tf", "astc-perceptual", "astc-quality",
  "clevel", "compare-psnr", "compare-ssim", "convert-oetf", "convert-primaries", "convert-texcoord-origin",
  "convert-tf", "cubemap", "depth", "encode", "endpoint-rdo-threshold", "fail-on-color-conversions",
  "fail-on-origin-changes", "format", "generate-mipmap", "height", "help", "input-swizzle", "layers", "ld", "levels",
  "max-endpoints", "max-selectors", "mipmap-filter", "mipmap-filter-scale", "mipmap-wrap", "no-endpoint-rdo",
  "no-selector-rdo", "no-sse", "no-warn-on-color-conversions", "normal-mode", "normalize", "qlevel", "raw",
  "runtime-mipmap", "scale", "selector-rdo-threshold", "stdin", "stdout", "swizzle", "testrun", "threads",
  "uastc-quality", "uastc-rdo", "uastc-rdo-b", "uastc-rdo-d", "uastc-rdo-f", "uastc-rdo-l", "uastc-rdo-m",
  "uastc-rdo-s", "version", "warn-on-color-conversions", "warn-on-origin-changes", "width", "zlib", "zstd",
]);
export const TOKTX_OPTIONS = new Set([
  "2d", "assign_oetf", "assign_primaries", "astc_blk_d", "astc_mode", "astc_perceptual", "astc_quality",
  "automipmap", "bcmp", "clevel", "convert_oetf", "convert_primaries", "cubemap", "depth", "encode",
  "endpoint_rdo_threshold", "filter", "fscale", "genmipmap", "help", "input_swizzle", "layers", "ld", "levels",
  "linear", "lower_left_maps_to_s0t0", "max_endpoints", "max_selectors", "mipmap", "no_endpoint_rdo",
  "no_multithreading", "no_selector_rdo", "no_sse", "nometadata", "normal_mode", "normalize", "nowarn", "qlevel",
  "resize", "scale", "selector_rdo_threshold", "separate_rg_to_color_alpha", "srgb", "swizzle", "t2", "target_type",
  "test", "threads", "uastc", "uastc_quality", "uastc_rdo_b", "uastc_rdo_d", "uastc_rdo_f", "uastc_rdo_l",
  "uastc_rdo_m", "uastc_rdo_s", "upper_left_maps_to_s0t0", "verbose", "version", "wrapping", "zcmp",
]);

if (import.meta.main) {
  const argv = process.argv.slice(2), kind = process.env.FAKE_KTX2_KIND;
  const create = kind === "ktx";
  if ((kind !== "ktx" && kind !== "toktx") || create !== (argv[0] === "create")) {
    console.error(`fake ${kind}: not a ${kind} command line: ${argv.join(" ")}`); process.exit(1);
  }
  const known = create ? KTX_CREATE_OPTIONS : TOKTX_OPTIONS;
  const unknown = argv.filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")[0]).filter((o) => !known.has(o));
  if (unknown.length) { console.error(`fake ${create ? "ktx create" : "toktx"}: unknown option --${unknown.join(", --")}`); process.exit(1); }
  const outPath = create ? argv[argv.length - 1] : argv[argv.length - 2], inPath = create ? argv[argv.length - 2] : argv[argv.length - 1];
  const mode = process.env.FAKE_TOKTX_MODE ?? "ok";
  if (process.env.FAKE_TOKTX_ARGLOG) fs.appendFileSync(process.env.FAKE_TOKTX_ARGLOG, JSON.stringify(argv) + "\n");   // one argv per line, read by argvLog()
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

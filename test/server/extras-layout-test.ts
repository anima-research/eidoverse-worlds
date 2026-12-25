// server/extras-layout.ts: moved.json-backed eidoverse-extras layout detection, legacy eidoverse/... path mapping,
// canonical assets/... & extensions/... passthrough, brand-new canonical asset discovery, legacy eidoverse-video
// fallback, directory enumeration, traversal refusal, and HTTP serving with PATCH_DIR precedence.
//   bun test/server/extras-layout-test.ts
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkCheck, scratchSequencer } from "../harness/harness.ts";
import { defaultLibraryDir, isExtrasLayout, libraryDiskPath, listLibraryFiles } from "../../server/extras-layout.ts";

const { check, tally } = mkCheck();
const root = mkdtempSync(join(tmpdir(), "extras-layout-"));
const extras = join(root, "eidoverse-extras");
const legacy = join(root, "eidoverse-video");
const opt = join(root, "opt");
const patched = join(root, "patched");

const put = (p: string, body = "ok") => {
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, body);
};

// Build a minimal eidoverse-extras fixture backed by moved.json covering every asset domain + extensions.
const moved: Record<string, string> = {
  "eidoverse/assets/models/crate.glb": "assets/models/furniture-props/crate.glb",
  "eidoverse/assets/models/crate_preview.jpg": "assets/models/furniture-props/crate_preview.jpg",
  "eidoverse/assets/models/voice_machines/c64.glb": "assets/models/furniture-props/voice-machines/c64.glb",
  "eidoverse/assets/vrms/aletheia.vrm": "assets/avatars/aletheia.vrm",
  "eidoverse/assets/animations/sitting_normal_chair.vrma": "assets/animations/sitting_normal_chair.vrma",
  "eidoverse/assets/audio/crow.wav": "assets/audio/ambient/crow.wav",
  "eidoverse/assets/sky/audio/rain.ogg": "assets/audio/weather/rain.ogg",
  "eidoverse/assets/sky/stars.jpg": "assets/textures/sky/stars.jpg",
  "eidoverse/assets/grass/grass.png": "assets/textures/foliage/grass.png",
  "eidoverse/assets/particle_textures/smoke.png": "assets/textures/particles/smoke.png",
  "eidoverse/assets/fonts/mono.ttf": "assets/fonts/mono.ttf",
  "eidoverse/assets/book_sfx/turn.wav": "assets/audio/books/turn.wav",
  "eidoverse/assets/models/ocean_house.glb": "assets/sets/ocean/ocean_house.glb",
  "eidoverse/sky_system.js": "extensions/sky/sky_system.js",
  "eidoverse/sky_worlds.js": "extensions/sky/sky_worlds.js",
  "eidoverse/ringworld.js": "extensions/sky/ringworld.js",
  "eidoverse/weather_audio.js": "extensions/weather/weather_audio.js",
};
put(join(extras, "manifest.json"), JSON.stringify({ schema: 2, name: "eidoverse-extras" }));
put(join(extras, "moved.json"), JSON.stringify(moved, null, 2));
for (const [oldRel, target] of Object.entries(moved)) {
  put(join(extras, target), `bytes:${oldRel}`);
}
// Brand-new canonical assets placed directly in assets/ (not in moved.json).
put(join(extras, "assets/avatars/fresh_bot.vrm"), "fresh-vrm");
put(join(extras, "assets/animations/fresh_wave.vrma"), "fresh-vrma");
put(join(extras, "assets/models/furniture-props/fresh_lamp.glb"), "fresh-lamp");

// Legacy eidoverse-video fixture (no moved.json).
put(join(legacy, "eidoverse/sky_system.js"), "/* legacy sky */");
put(join(legacy, "eidoverse/assets/models/crate.glb"), "legacy-crate");

// PATCH_DIR keeps legacy eidoverse/... layout and wins over eidoverse-extras.
put(join(patched, "eidoverse/sky_system.js"), "/* patched sky */");
mkdirSync(opt, { recursive: true });

try {
  check("detects extras vs legacy layout",
    isExtrasLayout(extras) && !isExtrasLayout(legacy) && !isExtrasLayout(opt));

  // Legacy eidoverse/... resolution across all domains via moved.json.
  for (const [rel, target] of Object.entries(moved)) {
    const got = libraryDiskPath(extras, rel);
    const want = join(extras, target);
    check(`legacy map ${rel}`, got === want, got === want ? "" : `${got} !== ${want}`);
  }

  // Canonical assets/... and extensions/... passthrough.
  check("canonical assets/ passthrough",
    libraryDiskPath(extras, "assets/avatars/aletheia.vrm") === join(extras, "assets/avatars/aletheia.vrm")
    && libraryDiskPath(extras, "assets/avatars/fresh_bot.vrm") === join(extras, "assets/avatars/fresh_bot.vrm"));
  check("canonical extensions/ passthrough",
    libraryDiskPath(extras, "extensions/sky/sky_system.js") === join(extras, "extensions/sky/sky_system.js"));

  // Legacy eidoverse-video resolves directly without remapping.
  check("legacy eidoverse-video fallback",
    libraryDiskPath(legacy, "eidoverse/sky_system.js") === join(legacy, "eidoverse/sky_system.js")
    && libraryDiskPath(legacy, "eidoverse/assets/models/crate.glb") === join(legacy, "eidoverse/assets/models/crate.glb"));

  // Directory listing enumerates moved.json prefixes (including nested paths) and canonical dirs.
  const models = listLibraryFiles(extras, "eidoverse/assets/models").map((f) => f.rel);
  check("list models includes moved flat, nested, and set models",
    models.includes("eidoverse/assets/models/crate.glb")
    && models.includes("eidoverse/assets/models/crate_preview.jpg")
    && models.includes("eidoverse/assets/models/voice_machines/c64.glb")
    && models.includes("eidoverse/assets/models/ocean_house.glb"));
  const sky = listLibraryFiles(extras, "eidoverse/assets/sky").map((f) => f.rel);
  check("list sky includes textures and weather audio",
    sky.includes("eidoverse/assets/sky/stars.jpg") && sky.includes("eidoverse/assets/sky/audio/rain.ogg"));

  // Traversal refusal and Object.prototype keys.
  check("refuses traversal and NUL",
    libraryDiskPath(extras, "../secret") === null
    && libraryDiskPath(extras, "eidoverse/../../secret") === null
    && libraryDiskPath(extras, "eidoverse\\..\\secret") === null
    && libraryDiskPath(extras, "eidoverse/assets/vrms/a\0.vrm") === null
    && listLibraryFiles(extras, "../eidoverse-video").length === 0);
  check("prototype property names resolve as plain paths without throwing",
    libraryDiskPath(extras, "constructor") === join(extras, "constructor")
    && libraryDiskPath(extras, "toString") === join(extras, "toString")
    && libraryDiskPath(extras, "__proto__") === join(extras, "__proto__"));

  // Corrupt moved.json throws with a clear reason instead of emptying every old world silently.
  const broken = join(root, "broken-extras");
  put(join(broken, "moved.json"), '{ "eidoverse/a.glb": "assets/a.glb", }');
  let parseErr = "";
  try { isExtrasLayout(broken); } catch (e: any) { parseErr = String(e?.message ?? e); }
  check("corrupt moved.json throws instead of being swallowed", /invalid JSON.*moved\.json/.test(parseErr), parseErr);

  // An -extras checkout without moved.json does not shadow a working sibling eidoverse-video.
  const noMovedHost = join(root, "no-moved-host");
  const noMovedExtras = join(noMovedHost, "eidoverse-extras");
  const noMovedWorlds = join(noMovedHost, "eidoverse-worlds");
  put(join(noMovedExtras, "manifest.json"), JSON.stringify({ schema: 2, name: "eidoverse-extras" }));
  mkdirSync(join(noMovedExtras, "assets"), { recursive: true });
  mkdirSync(join(noMovedExtras, "extensions"), { recursive: true });
  mkdirSync(noMovedWorlds, { recursive: true });
  const prevEnv = process.env.EIDOVERSE_DIR;
  delete process.env.EIDOVERSE_DIR;
  try {
    check("extras checkout without moved.json is not picked over eidoverse-video",
      !isExtrasLayout(noMovedExtras) && defaultLibraryDir(noMovedWorlds) === join(noMovedHost, "eidoverse-video"));
  } finally {
    if (prevEnv !== undefined) process.env.EIDOVERSE_DIR = prevEnv;
  }

  // End-to-end HTTP routes against the eidoverse-extras fixture + PATCH_DIR override.
  const run = await scratchSequencer("extras-layout", {
    portFrom: 9790,
    serverEnv: { EIDOVERSE_DIR: extras, OPT_DIR: opt, PATCH_DIR: patched, SKIP_OPT_SWEEP: "1" },
  });
  try {
    const getText = async (p: string) => { const r = await fetch(`${run.BASE}${p}`); return { status: r.status, text: await r.text() }; };
    const patchedSky = await getText("/library/eidoverse/sky_system.js");
    check("PATCH_DIR wins over eidoverse-extras", patchedSky.status === 200 && patchedSky.text === "/* patched sky */", `${patchedSky.status} ${patchedSky.text}`);
    const worldsJs = await getText("/library/eidoverse/sky_worlds.js");
    check("GET /library/eidoverse/sky_worlds.js", worldsJs.status === 200 && worldsJs.text === "bytes:eidoverse/sky_worlds.js");
    const crate = await getText("/library/eidoverse/assets/models/crate.glb");
    check("GET /library/eidoverse/assets/models/crate.glb", crate.status === 200 && crate.text === "bytes:eidoverse/assets/models/crate.glb");
    const c64 = await getText("/library/eidoverse/assets/models/voice_machines/c64.glb");
    check("GET /library/eidoverse/assets/models/voice_machines/c64.glb", c64.status === 200 && c64.text === "bytes:eidoverse/assets/models/voice_machines/c64.glb");
    const canon = await getText("/library/assets/avatars/aletheia.vrm");
    check("GET /library/assets/avatars/aletheia.vrm", canon.status === 200 && canon.text === "bytes:eidoverse/assets/vrms/aletheia.vrm");
    const ctor = await getText("/library/constructor");
    check("GET /library/constructor returns 404 without throwing", ctor.status === 404, `${ctor.status} ${ctor.text}`);

    const avatars = await (await fetch(`${run.BASE}/avatars`)).json() as { name: string }[];
    check("GET /avatars lists moved and brand-new extras avatars",
      avatars.some((a) => a.name === "aletheia") && avatars.some((a) => a.name === "fresh_bot"));
    const anims = await (await fetch(`${run.BASE}/animations`)).json() as { name: string }[];
    check("GET /animations lists moved and brand-new extras clips",
      anims.some((a) => a.name === "sitting_normal_chair") && anims.some((a) => a.name === "fresh_wave"));
    const catalog = await (await fetch(`${run.BASE}/library-models`)).json() as { path: string; preview: string | null; rebuildable: boolean }[];
    const hit = catalog.find((m) => m.path === "eidoverse/assets/models/crate.glb");
    const freshHit = catalog.find((m) => m.path === "assets/models/furniture-props/fresh_lamp.glb");
    check("GET /library-models lists moved model with preview and brand-new canonical model",
      !!hit && hit.preview === "eidoverse/assets/models/crate_preview.jpg" && hit.rebuildable && !!freshHit);
    const skyList = await (await fetch(`${run.BASE}/library-list?dir=eidoverse/assets/sky`)).json() as { path: string }[];
    check("GET /library-list?dir=eidoverse/assets/sky includes audio",
      skyList.some((f) => f.path === "eidoverse/assets/sky/stars.jpg")
      && skyList.some((f) => f.path === "eidoverse/assets/sky/audio/rain.ogg"));
  } finally {
    await run.cleanup(tally.failed ? 1 : 0);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`\n${tally.passed} passed, ${tally.failed} failed`);
process.exitCode = tally.failed ? 1 : 0;

// server/extras-layout.ts: eidoverse-extras layout detection, legacy eidoverse/... path mapping,
// canonical assets/... & extensions/... passthrough, legacy eidoverse-video fallback, directory
// enumeration, traversal refusal, and HTTP serving with PATCH_DIR precedence.
//   bun test/server/extras-layout-test.ts
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkCheck, scratchSequencer } from "../harness/harness.ts";
import { isExtrasLayout, libraryDiskPath, listLibraryFiles } from "../../server/extras-layout.ts";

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

// Build a minimal eidoverse-extras fixture covering every asset domain + extensions.
put(join(extras, "manifest.json"), JSON.stringify({ schema: 2, name: "eidoverse-extras" }));
put(join(extras, "assets/models/manifest.json"), JSON.stringify({
  files: [
    { path: "furniture-props/crate.glb" },
    { path: "furniture-props/crate_preview.jpg" },
  ],
}));
put(join(extras, "extensions/manifest.json"), JSON.stringify({
  packages: {
    sky: { entry: "sky/sky_worlds.js", system: "sky/sky_system.js", modules: ["sky/ringworld.js"] },
    weather: { entry: "weather/weather_system.js", audio: "weather/weather_audio.js" },
  },
}));
put(join(extras, "assets/models/furniture-props/crate.glb"), "crate-glb");
put(join(extras, "assets/models/furniture-props/crate_preview.jpg"), "crate-prev");
put(join(extras, "assets/avatars/aletheia.vrm"), "vrm-bytes");
put(join(extras, "assets/animations/sitting_normal_chair.vrma"), "vrma-bytes");
put(join(extras, "assets/audio/ambient/crow.wav"), "crow-wav");
put(join(extras, "assets/audio/weather/rain.ogg"), "rain-ogg");
put(join(extras, "assets/audio/books/turn.wav"), "turn-wav");
put(join(extras, "assets/textures/sky/stars.jpg"), "stars-jpg");
put(join(extras, "assets/textures/foliage/grass.png"), "grass-png");
put(join(extras, "assets/textures/particles/smoke.png"), "smoke-png");
put(join(extras, "assets/fonts/mono.ttf"), "mono-ttf");
put(join(extras, "assets/sets/ocean/house.glb"), "house-glb");
put(join(extras, "extensions/sky/sky_system.js"), "/* extras sky */");
put(join(extras, "extensions/sky/sky_worlds.js"), "/* extras worlds */");
put(join(extras, "extensions/sky/ringworld.js"), "/* extras ring */");
put(join(extras, "extensions/weather/weather_audio.js"), "/* extras audio */");

// Legacy eidoverse-video fixture.
put(join(legacy, "eidoverse/sky_system.js"), "/* legacy sky */");
put(join(legacy, "eidoverse/assets/models/crate.glb"), "legacy-crate");

// PATCH_DIR keeps legacy eidoverse/... layout and wins over eidoverse-extras.
put(join(patched, "eidoverse/sky_system.js"), "/* patched sky */");
mkdirSync(opt, { recursive: true });

try {
  check("detects extras vs legacy layout",
    isExtrasLayout(extras) && !isExtrasLayout(legacy) && !isExtrasLayout(opt));

  // Legacy eidoverse/... resolution across all domains on eidoverse-extras.
  const expected: [string, string][] = [
    ["eidoverse/assets/models/crate.glb", "assets/models/furniture-props/crate.glb"],
    ["eidoverse/assets/models/crate_preview.jpg", "assets/models/furniture-props/crate_preview.jpg"],
    ["eidoverse/assets/vrms/aletheia.vrm", "assets/avatars/aletheia.vrm"],
    ["eidoverse/assets/animations/sitting_normal_chair.vrma", "assets/animations/sitting_normal_chair.vrma"],
    ["eidoverse/assets/audio/crow.wav", "assets/audio/ambient/crow.wav"],
    ["eidoverse/assets/audio/weather/rain.ogg", "assets/audio/weather/rain.ogg"],
    ["eidoverse/assets/sky/audio/rain.ogg", "assets/audio/weather/rain.ogg"],
    ["eidoverse/assets/sky/stars.jpg", "assets/textures/sky/stars.jpg"],
    ["eidoverse/assets/grass/grass.png", "assets/textures/foliage/grass.png"],
    ["eidoverse/assets/particle_textures/smoke.png", "assets/textures/particles/smoke.png"],
    ["eidoverse/assets/fonts/mono.ttf", "assets/fonts/mono.ttf"],
    ["eidoverse/assets/book_sfx/turn.wav", "assets/audio/books/turn.wav"],
    ["eidoverse/assets/sets/ocean/house.glb", "assets/sets/ocean/house.glb"],
    ["eidoverse/sky_system.js", "extensions/sky/sky_system.js"],
    ["eidoverse/ringworld.js", "extensions/sky/ringworld.js"],
    ["eidoverse/weather_audio.js", "extensions/weather/weather_audio.js"],
  ];
  for (const [rel, target] of expected) {
    const got = libraryDiskPath(extras, rel);
    const want = join(extras, target);
    check(`legacy map ${rel}`, got === want, got === want ? "" : `${got} !== ${want}`);
  }

  // Canonical assets/... and extensions/... passthrough.
  check("canonical assets/ passthrough",
    libraryDiskPath(extras, "assets/avatars/aletheia.vrm") === join(extras, "assets/avatars/aletheia.vrm"));
  check("canonical extensions/ passthrough",
    libraryDiskPath(extras, "extensions/sky/sky_system.js") === join(extras, "extensions/sky/sky_system.js"));

  // Legacy eidoverse-video resolves directly without remapping.
  check("legacy eidoverse-video fallback",
    libraryDiskPath(legacy, "eidoverse/sky_system.js") === join(legacy, "eidoverse/sky_system.js")
    && libraryDiskPath(legacy, "eidoverse/assets/models/crate.glb") === join(legacy, "eidoverse/assets/models/crate.glb"));

  // Directory listing flattens categorized models and merges weather audio into sky/.
  const models = listLibraryFiles(extras, "eidoverse/assets/models").map((f) => f.rel);
  check("list models flattens categories", models.includes("eidoverse/assets/models/crate.glb") && models.includes("eidoverse/assets/models/crate_preview.jpg"));
  const sky = listLibraryFiles(extras, "eidoverse/assets/sky").map((f) => f.rel);
  check("list sky includes textures and weather audio",
    sky.includes("eidoverse/assets/sky/stars.jpg") && sky.includes("eidoverse/assets/sky/audio/rain.ogg"));

  // Traversal refusal.
  check("refuses traversal and NUL",
    libraryDiskPath(extras, "../secret") === null
    && libraryDiskPath(extras, "eidoverse/../../secret") === null
    && libraryDiskPath(extras, "eidoverse\\..\\secret") === null
    && libraryDiskPath(extras, "eidoverse/assets/vrms/a\0.vrm") === null
    && listLibraryFiles(extras, "../eidoverse-video").length === 0);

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
    check("GET /library/eidoverse/sky_worlds.js", worldsJs.status === 200 && worldsJs.text === "/* extras worlds */");
    const crate = await getText("/library/eidoverse/assets/models/crate.glb");
    check("GET /library/eidoverse/assets/models/crate.glb", crate.status === 200 && crate.text === "crate-glb");
    const canon = await getText("/library/assets/avatars/aletheia.vrm");
    check("GET /library/assets/avatars/aletheia.vrm", canon.status === 200 && canon.text === "vrm-bytes");

    const avatars = await (await fetch(`${run.BASE}/avatars`)).json() as { name: string }[];
    check("GET /avatars lists extras avatars", avatars.some((a) => a.name === "aletheia"));
    const anims = await (await fetch(`${run.BASE}/animations`)).json() as { name: string }[];
    check("GET /animations lists extras clips", anims.some((a) => a.name === "sitting_normal_chair"));
    const catalog = await (await fetch(`${run.BASE}/library-models`)).json() as { path: string; preview: string | null; rebuildable: boolean }[];
    const hit = catalog.find((m) => m.path === "eidoverse/assets/models/crate.glb");
    check("GET /library-models lists categorized model with preview",
      !!hit && hit.preview === "eidoverse/assets/models/crate_preview.jpg" && hit.rebuildable);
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

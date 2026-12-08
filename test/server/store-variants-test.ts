// The store's KTX2 shadow (server/store-variants.ts, shared/ktx2.js), headless: helpers, the optimizer's refusal seams,
// and the real sequencer.
//
//   bun test/server/store-variants-test.ts
//   KTX2_TOKTX=/path/to/toktx bun test/server/store-variants-test.ts   # + the real encoder (two encodes)
//
// The contract:
//   · a store upload gets a KTX2 variant BESIDE the original (store/<hash>.glb.ktx2.glb), built from the original
//   · all of it KTX2, or a refusal: RETRYABLE (exit 5, no .failed marker) when the environment failed; exit 2 + marker with
//     nothing to convert or a size verdict (not under 1.25× the source); exit 1 + marker for a file that won't convert (a corrupt GLB)
//   · a variant, marker or .tmp is never listed as an asset (/library-models, /library-list, the boot sweep)
//   · the negotiation key is a GENERATION a browser reads from the RUNNING sequencer's /version (section 8: a pull
//     landing under it can't poison the key)
//   · the texel budget (1024², capTexels → toktx --resize); a size verdict carries its recipe (verdictStands)
//   · a flagged fetch answered by the webp shadow is PROVISIONAL: no-cache, never immutable
// A FAKE toktx (FAKE_TOKTX_MODE) covers the seams; the real encoder runs if present (a small source, then the 2048² budget). Sections 4-8 spawn the real
// sequencer (up means OUR child: it echoes this run's WORLD_INSTANCE_NONCE).

import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync, statSync, realpathSync } from "node:fs";
import { startServer as startServerIn } from "../harness/harness.ts";
import { tryUntil } from "../gate/wait.ts";
import { engineCopy, scratch } from "../gate/common.ts";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Document, NodeIO } from "@gltf-transform/core";
import { PNG } from "pngjs";
import { isStoreOriginal, isKtx2Variant, isServingArtifact, ktx2VariantPath, storeShadowsMissing, KTX2_SUFFIX,
  capTexels, verdictStands, recipeStamp, KTX2_TEXEL_CAP, KTX2_RECIPE,
  LOD_RECIPE, LOD_GEN, LOD_MIN_VERTS, lodRecipeFor, lodVariantPath, isLodVariant, lodVerdictKind, lodVerdictFinal, hasStamp, readVerdict } from "../../server/store-variants.ts";
import { findKtx2Encoder, isKtx2Container, lodGpuRefusal } from "../../server/optimize.ts";
import { toolsStamp, toolsDigest, toolVersions, currentToolsDigest, hasToolsStamp } from "../../server/tools-stamp.ts";
import { KTX2_KEY, KTX2_QUERY, wantsKtx2, withKtx2, keyFromVersion, negotiate } from "../../shared/ktx2.js";

let failures = 0;
const check = (label: string, ok: boolean, detail?: string) => {
  console.log(`  ${ok ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m"} ${label}${!ok && detail ? `\n      ${detail}` : ""}`);
  if (!ok) failures++;
};
const within = async (pred: () => boolean, ms: number, step = 250) => (await tryUntil("The test waits for the optimizer pump to write a variant or a marker file.", pred, { ms, step })) !== undefined || pred();
const ROOT = join(import.meta.dir, "..", "..");
const OPTIMIZE = join(ROOT, "server", "optimize.ts");

console.log("\nthe store's KTX2 shadow (store-variants.ts, shared/ktx2.js):\n");

// ---------------------------------------------- 1. the pure contract
{
  const OPT = "/srv/assets/opt";                    // any base; only the shape matters
  const hash = "305ea80018ad4dbf";                  // #122's lantern
  const rel = `store/${hash}.glb`;
  const original = join(OPT, rel);

  check("an upload is a store original", isStoreOriginal(`${hash}.glb`));
  check("its KTX2 variant is NOT (it is the same model)", !isStoreOriginal(`${hash}.glb${KTX2_SUFFIX}`));
  check("the manifest is not", !isStoreOriginal("manifest.json"));
  check("a .failed marker is not", !isStoreOriginal(`${hash}.glb${KTX2_SUFFIX}.failed`));
  check("a body is not (store holds models only)", !isStoreOriginal("someone.vrm"));

  check("the variant lives beside the original", ktx2VariantPath(original) === join(OPT, `store/${hash}.glb.ktx2.glb`),
    ktx2VariantPath(original));
  // the serving contract as routes.ts states it (a flagged fetch resolves join(OPT_DIR, `${rel}.ktx2.glb`)): the two
  // files must agree on that path WITHOUT importing each other
  const routesResolution = join(OPT, `${rel}.ktx2.glb`);
  check("…which is exactly the path /library?ktx2=<key> resolves (routes.ts)", ktx2VariantPath(original) === routesResolution,
    `wrote ${ktx2VariantPath(original)}, routes reads ${routesResolution}`);

  const minDir = join(OPT, "store-min");
  const missing = (present: string[]) => storeShadowsMissing(original, minDir, (p) => present.includes(p));
  let m = missing([]);
  check("a fresh upload lacks both shadows", m.min && m.ktx2);
  m = missing([join(minDir, `${hash}.glb`)]);
  check("store-min present → only the KTX2 shadow is missing", !m.min && m.ktx2);
  m = missing([join(minDir, `${hash}.glb.failed`)]);
  check("a store-min .failed counts as answered (never re-measured)", !m.min && m.ktx2);
  m = missing([ktx2VariantPath(original)]);
  check("variant present → only store-min is missing", m.min && !m.ktx2);
  m = missing([`${ktx2VariantPath(original)}.failed`]);
  check("a variant .failed counts as answered too", m.min && !m.ktx2);
  m = missing([join(minDir, `${hash}.glb`), ktx2VariantPath(original)]);
  check("both present → nothing to queue", !m.min && !m.ktx2);

  // the texel budget: the shadow's 1024², never more, never UP
  check("the budget is the webp shadow's 1024²", KTX2_TEXEL_CAP === 1024);
  check("a 1024² texture is within budget — no resize", capTexels([1024, 1024]) === null);
  check("a 512² texture is not upscaled", capTexels([512, 512]) === null);
  check("2048² → 1024²", JSON.stringify(capTexels([2048, 2048])) === "[1024,1024]");
  check("2048×1024 → 1024×512 (aspect kept)", JSON.stringify(capTexels([2048, 1024])) === "[1024,512]");
  check("4096×3072 → 1024×768", JSON.stringify(capTexels([4096, 3072])) === "[1024,768]");
  check("2048×1500 → 1024×752 (4-aligned for the block format)", JSON.stringify(capTexels([2048, 1500])) === "[1024,752]");
  check("no size → no resize", capTexels(null) === null && capTexels([0, 0]) === null);

  // the verdict: a size refusal is only as durable as its recipe
  const prodMarker = "[optimize] not smaller (17600988 -> 26716692, 91234ms) — keeping original";   // the show box's real marker
  check("the show box's sixteen refusals carry no stamp → stale, a question again", !verdictStands(prodMarker));
  check("a refusal under the CURRENT recipe and tools stands", verdictStands(`[optimize] not smaller (1 -> 2, 3ms) ${recipeStamp()} ${toolsStamp()} — keeping original`));
  // the tools are the third part of the derivation key (tools-stamp.ts): a new encoder / reducer / sharp re-asks only the
  // REFUSALS it could overturn; no variant URL changes
  {
    const other = toolsDigest({ ...toolVersions(), encoder: "toktx:1:2" });
    check("a size refusal measured with OTHER tools does not stand (re-asked once)", other !== currentToolsDigest()
      && !verdictStands(`[optimize] not smaller (1 -> 2, 3ms) ${recipeStamp()} ${toolsStamp(other)} — keeping original`));
    check("…nor one from before the tools stamp (tools unknown: re-asked once, like an unstamped recipe)",
      !verdictStands(`[optimize] not smaller (1 -> 2, 3ms) ${recipeStamp()} — keeping original`));
    const lodL = (v: string, t = toolsStamp()) => `[optimize] lod: ${v} (47ms) ${recipeStamp(LOD_RECIPE)} ${t} — original stays the only representation`;
    check("the reducer's refusals (ineffective / preservation / gpu) stand only under the tools that measured them",
      ["reduction ineffective (14000 -> 9000 verts, permissive too)", "preservation failed: bounds moved on axis 1", "not lighter on the GPU (textures 1.33 -> 5.33 MB, 912ms)"]
        .every((v) => verdictStands(lodL(v), LOD_RECIPE) && !verdictStands(lodL(v, toolsStamp(other)), LOD_RECIPE) && !verdictStands(lodL(v, ""), LOD_RECIPE)));
    check("CONTENT verdicts stand whatever the tools (a body, under the floor, nothing to convert — facts about the file)",
      [lodL("unsupported: skinned/avatar asset (skins)", toolsStamp(other)), lodL(`already light (981 verts < ${LOD_MIN_VERTS})`, "")].every((c) => verdictStands(c, LOD_RECIPE))
      && verdictStands("[optimize] ktx2: no convertible raster images (12ms) — keeping original", KTX2_RECIPE, other));
    const v0 = toolVersions();
    // the name the contract gives a file: its own basename (bun.exe on Windows, so never a literal "bun:"), its real file's size and mtime
    const encoderName = (f: string) => { const st = statSync(realpathSync(f)); return `${basename(f)}:${st.size}:${st.mtimeMs}`; };
    check("the digest moves with EVERY tool the CLI runs (gltf-transform, meshoptimizer, draco, sharp, the encoder binary)",
      Object.keys(v0).length >= 7 && Object.keys(v0).every((k) => toolsDigest({ ...v0, [k]: `${v0[k]}+1` }) !== toolsDigest(v0)), v0);
    check("…is canonical (key order does not matter) and delimited (a digest that extends this one is not it)",
      toolsDigest(Object.fromEntries(Object.entries(v0).reverse())) === toolsDigest(v0)
      && hasToolsStamp(`x ${toolsStamp()} y`) && !hasToolsStamp(`${toolsStamp()}0`), toolsDigest(v0));
    check("the encoder is named by basename + size + mtime of its real file, never by running it; absent → none",
      toolVersions(null).encoder === "none" && toolVersions(process.execPath).encoder === encoderName(process.execPath), `${toolVersions(process.execPath).encoder} vs ${encoderName(process.execPath)}`);
  }
  check("a refusal under an OLDER recipe does not", !verdictStands(`[optimize] not smaller (1 -> 2, 3ms) ${recipeStamp("texel2048")} — keeping original`));
  check("…nor one whose stamp merely EXTENDS this recipe's (texel10240 is not texel1024): the match is delimited, never a prefix",
    !verdictStands(`[optimize] not smaller (1 -> 2, 3ms) ${recipeStamp("texel10240")} — keeping original`)
    && hasStamp(`x ${recipeStamp("texel1024")} y`, "texel1024") && hasStamp(recipeStamp("texel1024"), "texel1024") && !hasStamp(`${recipeStamp("texel1024")}0`, "texel1024"));
  check("a content verdict stands regardless (nothing to convert)", verdictStands("[optimize] ktx2: no convertible raster images (12ms) — keeping original"));
  check("…and so does a hard failure", verdictStands("exit 1") && verdictStands(""));

  // every exit-2 site in the CLI emits a typed [verdict] line just before it: test/client/one-binding-test.ts
  // the LOD recipe DERIVES from its parameters: a floor change is a generation change by construction
  check("LOD_RECIPE derives from (gen, ratio, screen budget px/ppd/tpp, texture-only share, the switch distance, texel, floor)",
    LOD_RECIPE === lodRecipeFor() && LOD_RECIPE === `lod${LOD_GEN}-r25-px2ppd25-tpp1-tx5-d80k4f45h25-texel${KTX2_TEXEL_CAP}-min${LOD_MIN_VERTS}`, LOD_RECIPE);
  check("a lower floor is a NEW recipe — a new URL and a new filename, nothing pinned under the old",
    lodRecipeFor({ minVerts: LOD_MIN_VERTS / 2 }) !== LOD_RECIPE && lodVariantPath("store/x.glb", lodRecipeFor({ minVerts: LOD_MIN_VERTS / 2 })) !== lodVariantPath("store/x.glb"));
  check("…and so is a reducer generation bump, a ratio, a pixel budget, a pixel density, a texel density, a texel cap",
    new Set([LOD_RECIPE, lodRecipeFor({ gen: LOD_GEN + 1 }), lodRecipeFor({ ratio: 0.5 }), lodRecipeFor({ px: 3 }), lodRecipeFor({ ppd: 20 }), lodRecipeFor({ tpp: 2 }), lodRecipeFor({ texOnly: 0.25 }), lodRecipeFor({ texel: 2048 }),
      // the distance the budget is taken at: tuning the client's switch re-budgets every LOD, so it re-names them
      lodRecipeFor({ rBase: 60 }), lodRecipeFor({ diagK: 3 }), lodRecipeFor({ fraction: 0.5 }), lodRecipeFor({ hyst: 0.2 })]).size === 12);
  check("the recipe is URL- and filename-safe, within the client's bound, and isLodVariant recognizes it",
    /^[a-z0-9.-]+$/.test(LOD_RECIPE) && LOD_RECIPE.length <= 64 && isLodVariant(lodVariantPath("store/x.glb")));
  check("the encoding is INJECTIVE at the reducer's precision: 1.5 px is not 15 px, 0.5 is not 0.05 (a rounded percent read them alike)",
    lodRecipeFor({ px: 1.5 }).includes("-px1p5ppd") && lodRecipeFor({ px: 15 }).includes("-px15ppd") && lodRecipeFor({ px: 1.5 }) !== lodRecipeFor({ px: 15 })
    && lodRecipeFor({ tpp: 0.5 }).includes("-tpp0p5-") && lodRecipeFor({ ratio: 0.5 }) !== lodRecipeFor({ ratio: 0.05 }) && lodRecipeFor({ ratio: 0.5 }).includes("-r5-"), lodRecipeFor({ px: 1.5 }));
  check("a parameter the string cannot carry faithfully is refused, not mangled",
    [() => lodRecipeFor({ ratio: 1 }), () => lodRecipeFor({ px: 0 }), () => lodRecipeFor({ px: 1e-7 }), () => lodRecipeFor({ tpp: -1 }), () => lodRecipeFor({ ppd: 25.5 }), () => lodRecipeFor({ minVerts: 12000.5 })].every((f) => { try { f(); return false; } catch { return true; } }));
  check("the legacy text grammar still reads gen 3's wording (a marker with no structured line: stand-in optimizers)",
    lodVerdictKind("[optimize] lod: already light (500 verts < 1000; textures 80% of the full tier)") === "light"
    && lodVerdictKind("[optimize] lod: reduction ineffective (9600 -> 6269 verts, permissive too; textures 100% of the full tier)") === "ineffective");
  check("LOD_GEN 3, floor 12,000: attribute-aware simplification and the screen-space budget changed what a gen-2 name built",
    LOD_GEN === 3 && LOD_MIN_VERTS === 12_000 && LOD_RECIPE.startsWith("lod3-") && LOD_RECIPE.endsWith("-min12000"), LOD_RECIPE);

  // standing verdicts: which typed refusals make the original the FINAL answer under the running recipe
  {
    const stamp = recipeStamp(LOD_RECIPE);
    const line = (v: string) => `[optimize] lod: ${v} (47ms) ${stamp} — original stays the only representation`;
    const light = line(`already light (981 verts < ${LOD_MIN_VERTS})`);
    check("skinned / VRM / joint-weights / morph / animated refusals are STRUCTURAL — properties of the content alone",
      ["unsupported: skinned/avatar asset (skins)", "unsupported: skinned/avatar asset (VRM metadata)", "unsupported: skinned/avatar asset (joint weights)",
        "unsupported: morph targets the reducer cannot prove preserved", "unsupported: animated object (v1 reduces static geometry only)"]
        .every((v) => lodVerdictKind(line(v)) === "structural"));
    check("'already light' is a FLOOR verdict — and the floor is in the recipe", lodVerdictKind(light) === "light");
    check("'reduction ineffective' and a preservation failure depend on the REDUCER",
      lodVerdictKind(line("reduction ineffective (14000 -> 9000 verts)")) === "ineffective" && lodVerdictKind(line("preservation failed: bounds moved on axis 1")) === "preservation");
    check("…and so does the Permissive retry's phrase (', permissive too') — the same kind, never 'unknown'",
      lodVerdictKind(line("reduction ineffective (20280 -> 13728 verts, permissive too)")) === "ineffective");
    check("the GPU gate's refusal is its own kind, 'gpu' (optimize.ts: not lighter on the GPU)",
      lodVerdictKind(`[optimize] lod: not lighter on the GPU (textures 1.33 -> 5.33 MB, 912ms) ${stamp} — original stays the only representation`) === "gpu");
    check("anything else is unclassified: a ktx2 size verdict, a deferral note, an exit code, nothing",
      [`[optimize] not smaller (1 -> 2, 3ms) ${recipeStamp()}`, "estimated 900MB > budget 512MB", "exit 1", ""].every((c) => lodVerdictKind(c) === null));
    check("FINAL: a structural or floor verdict stamped with the running recipe", lodVerdictFinal(line("unsupported: skinned/avatar asset (skins)")) && lodVerdictFinal(light));
    check("NOT final: ineffective / preservation — a better reducer may succeed under the same content",
      !lodVerdictFinal(line("reduction ineffective (14000 -> 9000 verts)")) && !lodVerdictFinal(line("preservation failed: material assignments changed")));
    const gpuLine = lodGpuRefusal(1.33, 5.33, 912);   // the CLI's own line (optimize.ts --lod GPU gate)
    check("the CLI's GPU-gate refusal carries the running recipe's stamp and reads as kind 'gpu'",
      gpuLine.includes(stamp) && lodVerdictKind(gpuLine) === "gpu" && !lodVerdictFinal(gpuLine), gpuLine);
    check("…and the tools stamp: a new encoder or sharp re-asks it", gpuLine.includes(`${stamp} ${toolsStamp()}`) && verdictStands(gpuLine, LOD_RECIPE), gpuLine);
    check("NOT final: the GPU gate's refusal, stamped — it depends on the encoder and the host, not on the URL",
      !lodVerdictFinal(`[optimize] lod: not lighter on the GPU (textures 1.33 -> 5.33 MB, 912ms) ${stamp} — original stays the only representation`));
    check("NOT final: a floor verdict without the stamp (an older CLI), under another floor, or judged against another generation",
      !lodVerdictFinal(light.replace(stamp, "")) && !lodVerdictFinal(light.replace(stamp, recipeStamp(lodRecipeFor({ minVerts: LOD_MIN_VERTS * 6 })))) && !lodVerdictFinal(light, lodRecipeFor({ gen: LOD_GEN + 1 })));
    check("NOT final: unclassified, however stamped", !lodVerdictFinal(`exit 1 ${stamp}`) && !lodVerdictFinal(stamp) && !lodVerdictFinal(""));
    check("NOT final: a stamp that EXTENDS the running recipe's (min120000 for min12000) — the pull-window case, a newer CLI's verdict in the older server's filename",
      !lodVerdictFinal(light.replace(stamp, recipeStamp(`${LOD_RECIPE}0`))) && !lodVerdictFinal(light, `${LOD_RECIPE}0`) && !lodVerdictFinal(light, LOD_RECIPE.slice(0, -1)));
  }
  {
    const minDir2 = join(OPT, "store-min");
    const marker = `${ktx2VariantPath(original)}.failed`;
    const m1 = storeShadowsMissing(original, minDir2, (p) => p === marker, () => prodMarker);
    check("storeShadowsMissing: a stale size verdict → the KTX2 shadow is MISSING (retry)", m1.ktx2);
    const m2 = storeShadowsMissing(original, minDir2, (p) => p === marker, () => `not smaller ${recipeStamp()} ${toolsStamp()}`);
    check("…a current one → not missing (no retry)", !m2.ktx2);
    const m3 = storeShadowsMissing(original, minDir2, (p) => p === marker, () => `not smaller ${recipeStamp()} ${toolsStamp(toolsDigest({ ...toolVersions(), meshoptimizer: "0.0.1" }))}`);
    check("…one measured with other tools → MISSING (the sweep re-asks it)", m3.ktx2);
  }

  // the negotiation key is a generation, shared by both sides
  check("the current key is 4 (1 and 2 retired — flagged answers pinned immutable; 3 retired — built variants pinned immutable, now rebuildable in place)", KTX2_KEY === "4" && KTX2_QUERY === "ktx2=4");
  check("the current key negotiates", wantsKtx2(new URLSearchParams("ktx2=4")));
  check("the just-retired key (3) does NOT — it is an unflagged fetch now", !wantsKtx2(new URLSearchParams("ktx2=3")));
  check("…nor the rollout key (2)", !wantsKtx2(new URLSearchParams("ktx2=2")));
  check("the original retired key does not negotiate either", !wantsKtx2(new URLSearchParams("ktx2=1")));
  check("no key does not", !wantsKtx2(new URLSearchParams("v=123")));
  check("withKtx2 appends with ? on a bare path", withKtx2("store/x.glb") === "store/x.glb?ktx2=4");
  check("…and with & when ?v= is already there (avatar URLs)", withKtx2("eidoverse/assets/vrms/a.vrm?v=9") === "eidoverse/assets/vrms/a.vrm?v=9&ktx2=4");

  // the browser's half: its key is the one the RUNNING sequencer published on /version, never one read off a served file
  check("keyFromVersion reads the published key", keyFromVersion({ sha: "abc", ktx2Key: "3" }) === "3");
  check("…an older sequencer publishes none → null (the rollout collision, made impossible)", keyFromVersion({ sha: "abc", commitTime: "…" }) === null);
  check("…garbage is not a key", keyFromVersion(null) === null && keyFromVersion("3") === null && keyFromVersion({ ktx2Key: "" }) === null && keyFromVersion({ ktx2Key: "a b?" }) === null);
  check("negotiate with a key appends it", negotiate("store/x.glb", "3") === "store/x.glb?ktx2=3" && negotiate("a.vrm?v=9", "3") === "a.vrm?v=9&ktx2=3");
  check("negotiate with NO key is the bare URL — an unflagged fetch, never pinned wrong", negotiate("store/x.glb", null) === "store/x.glb");
  // the collision itself, as a table: what the client asked vs what the server knew
  const onDisk = "2", running = null;                   // pull landed, restart pending
  check("rollout window: the client, taking the key from /version, does not negotiate (old: it asked ?ktx2=2 off disk and got pinned)",
    negotiate("store/x.glb", keyFromVersion({ sha: "old", ktx2Key: running })) === "store/x.glb" && onDisk !== running);
}

// ---------------------------------------------- 2. the ghost-listing rule
{
  // once variants exist the catalog and boot sweep filter readdirSync(store/) with isStoreOriginal: endsWith(".glb") would
  // list the variant as a second model and queue shadows for it
  const listing = ["305ea80018ad4dbf.glb", "305ea80018ad4dbf.glb.ktx2.glb", "305ea80018ad4dbf.glb.ktx2.glb.failed",
    "a1b2c3d4e5f60718.glb", "manifest.json", "manifest.json.tmp", "scripts"];
  const originals = listing.filter(isStoreOriginal);
  check("the catalog lists each upload once", originals.length === 2 && originals[0] === "305ea80018ad4dbf.glb" && originals[1] === "a1b2c3d4e5f60718.glb",
    originals.join(", "));
  check("…and endsWith(\".glb\") would have listed the ghost (the old predicate)",
    listing.filter((f) => f.endsWith(".glb")).length === 3);

  // the listing rule is one predicate for every asset class the §20 arc shadows: what /library-list must skip so the
  // prefetcher (which fetches every listed store path) never pulls a variant twice…
  for (const v of ["x.glb.ktx2.glb", "aletheia.vrm.ktx2.vrm", "moon_color_1k.jpg.ktx2", "grass_01.png.ktx2", "UPPER.GLB.KTX2.GLB"])
    check(`${v} is a variant`, isKtx2Variant(v) && isServingArtifact(v));
  for (const o of ["x.glb", "aletheia.vrm", "moon_color_1k.jpg", "manifest.json", "sky_system.js"])
    check(`${o} is not`, !isKtx2Variant(o) && !isServingArtifact(o));
  // …nor fetches a marker as a model (#142)
  for (const a of ["x.glb.ktx2.glb.failed", "x.glb.failed", "x.glb.tmp", "manifest.json.tmp", "x.glb.ktx2.glb.tmp", "x.glb.ktx2.glb.deferred", "x.glb.lod.lod1-r25e01-texel1024.glb.deferred", "x.glb.ktx2.glb.srcid", "x.glb.lod.lod2-r25e01-texel1024-min1000.glb.srcid"])
    check(`${a} is a serving artifact, never a listing entry`, isServingArtifact(a));
  check("the listing the prefetcher sees is originals + the manifest only",
    listing.filter((f) => !isServingArtifact(f)).join(",") === "305ea80018ad4dbf.glb,a1b2c3d4e5f60718.glb,manifest.json,scripts");
}

// ---------------------------------------------- fixtures
// varying, 4-aligned PNG textures (prune() drops a solid one; no sharp in the loop); a per-run nonce in the node name
// makes each fixture's store path unique, so it proves the spawned server is ours
const NONCE = crypto.randomUUID();
function pngBytes(seed: number, W = 64): Uint8Array {
  const png = new PNG({ width: W, height: W });
  for (let y = 0; y < W; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      png.data[i] = (x * 4 + seed) & 0xff; png.data[i + 1] = (y * 4) & 0xff; png.data[i + 2] = ((x ^ y) * 4 + seed) & 0xff; png.data[i + 3] = 255;
    }
  return new Uint8Array(PNG.sync.write(png));
}
/** `textures`: 0 = untextured mesh, 1 = baseColor, 2 = baseColor + normal (the normal takes the UASTC branch, a
 *  different encoder argv). */
async function fixtureGlb(tag: string, textures: 0 | 1 | 2, extraNode = false, texSize = 64): Promise<Uint8Array> {
  const doc = new Document();
  const buf = doc.createBuffer();
  const mat = doc.createMaterial("probeMat");
  if (textures >= 1) mat.setBaseColorTexture(doc.createTexture("base").setImage(pngBytes(1, texSize)).setMimeType("image/png"));
  if (textures >= 2) mat.setNormalTexture(doc.createTexture("normal").setImage(pngBytes(7, texSize)).setMimeType("image/png"));
  const prim = doc.createPrimitive().setMaterial(mat)
    .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setBuffer(buf)
      .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])))
    // UVs are load-bearing: without them prune() reads the textures as unreferenced and drops them, leaving nothing to encode
    .setAttribute("TEXCOORD_0", doc.createAccessor().setType("VEC2").setBuffer(buf)
      .setArray(new Float32Array([0, 0, 1, 0, 0, 1])));
  const mesh = doc.createMesh("probeMesh").addPrimitive(prim);
  const scene = doc.createScene("s").addChild(doc.createNode(`${tag}-${NONCE}`).setMesh(mesh));
  // a stand-in variant must differ from its original in SIZE, not just bytes: serveFrom's ETag is size+mtime, and a
  // fixture written in the same millisecond can match
  if (extraNode) scene.addChild(doc.createNode(`${tag}-second-node-so-the-size-differs`));
  return new NodeIO().writeBinary(doc);
}
const hashOf = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex").slice(0, 16);
const glbJson = (bytes: Uint8Array) => {
  const dv = new DataView(bytes.buffer, bytes.byteOffset);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + dv.getUint32(12, true))));
};
/** [pixelWidth, pixelHeight] of every embedded image, read off the KTX2 header (u32 at 20 and 24): the encoder's own word. */
const ktx2Dims = (bytes: Uint8Array): [number, number][] => {
  const j = glbJson(bytes);
  const dv = new DataView(bytes.buffer, bytes.byteOffset);
  const jsonLen = dv.getUint32(12, true), binOff = 20 + jsonLen + 8;
  return (j.images ?? []).map((im: any) => {
    const v = j.bufferViews[im.bufferView], o = binOff + (v.byteOffset ?? 0);
    return [dv.getUint32(o + 20, true), dv.getUint32(o + 24, true)] as [number, number];
  });
};
const isKtx2Glb = (bytes: Uint8Array) => {
  try {
    const j = glbJson(bytes);
    const mimes: string[] = (j.images ?? []).map((im: any) => im.mimeType);
    return (j.extensionsRequired ?? []).includes("KHR_texture_basisu") && mimes.length > 0 && mimes.every((m) => m === "image/ktx2");
  } catch { return false; }
};

// ---------------------------------------------- the fake encoder
// a real 4×4 ETC1S KTX2 (toktx v4.4.2, 506 bytes) for "ok": the optimizer checks the container magic, and "garbage" is
// that check's control
const CANNED_KTX2 = Uint8Array.from(atob(
  "q0tUWCAyMLsNChoKAAAAAAEAAAAEAAAABAAAAAAAAAAAAAAAAQAAAAMAAAABAAAAmAAAACwAAADEAAAAeAAAAEABAAAAAAAAtwAAAAAAAAD5AQAAAAAAAAEAAAAAAAAAAAAAAAAAAAD4AQAAAAAAAAEAAAAAAAAAAAAAAAAAAAD3AQAAAAAAAAEAAAAAAAAAAAAAAAAAAAAsAAAAAAAAAAIAKACjAQIAAwMAAAgAAAAAAAAAAAA/AAAAAAAAAAAA/////xIAAABLVFhvcmllbnRhdGlvbgByZAAAACcAAABLVFh3cml0ZXIAdG9rdHggdjQuNC4yIC8gbGlia3R4IHY0LjQuMgAALgAAAEtUWHdyaXRlclNjUGFyYW1zAC0tZW5jb2RlIGV0YzFzIC0tcWxldmVsIDEyOAAAAAAAAAADAAMALwAAAA0AAAArAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAALABIAAAAAAACIIEDVAAAAAGBQMu0EYGABMAAAAAAAAIBCAKQAAAAAAEGiR9GgYpPr//4cqVf9XVVVVBQDBRAAAAAAAAPJfbQCYAAAAAAAAQUYATAAQAAAAgEBxADABAAAAAACAAAIMBgo="),
  (c) => c.charCodeAt(0));
check("the canned KTX2 carries the container magic", isKtx2Container(CANNED_KTX2));

const FAKE_DIR = mkdtempSync(join(tmpdir(), "ew-fake-toktx-"));
const FAKE_SCRIPT = join(FAKE_DIR, "fake-toktx.ts");
writeFileSync(join(FAKE_DIR, "canned.ktx2"), CANNED_KTX2);
writeFileSync(FAKE_SCRIPT, `// fake toktx — argv shape is toktx's: [...flags, outPath, inPath]
const argv = process.argv.slice(2);
const outPath = argv[argv.length - 2], inPath = argv[argv.length - 1];
const mode = process.env.FAKE_TOKTX_MODE ?? "ok";
if (process.env.FAKE_TOKTX_ARGLOG) (await import("node:fs")).appendFileSync(process.env.FAKE_TOKTX_ARGLOG, argv.join(" ") + String.fromCharCode(10));
const counter = process.env.FAKE_TOKTX_COUNTER;
let n = 1;
if (counter) {
  const fs = await import("node:fs");
  n = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0) + 1;
  fs.writeFileSync(counter, String(n));
}
if (mode === "hang") {   // an encode that never answers, naming itself, the process that started it and its temp dir (a JSON line)
  const dir = (await import("node:path")).dirname(outPath);
  const fs = await import("node:fs"), release = process.env.FAKE_TOKTX_PIDS + ".release";
  fs.appendFileSync(process.env.FAKE_TOKTX_PIDS!, JSON.stringify({ pid: process.pid, ppid: process.ppid, dir }) + String.fromCharCode(10));
  const logs = (await import("node:path")).dirname(release);   // released, or the suite's logs dir is gone (its exit cleanup)
  setInterval(() => { if (fs.existsSync(release) || !fs.existsSync(logs)) process.exit(0); }, 100); await new Promise(() => {});   // no pid is killed
}
if (mode === "fail" || (mode === "fail-second" && n % 2 === 0)) { console.error("fake toktx: refusing " + inPath); process.exit(1); }
const fs = await import("node:fs");
if (mode === "garbage") { fs.writeFileSync(outPath, fs.readFileSync(inPath)); process.exit(0); }   // exit 0, bytes are the PNG
if (mode === "bloat") {   // a real KTX2 header followed by a megabyte of padding — bigger than any fixture source
  const canned = fs.readFileSync(new URL("./canned.ktx2", import.meta.url));
  fs.writeFileSync(outPath, Buffer.concat([canned, Buffer.alloc(1 << 20)])); process.exit(0);
}
fs.copyFileSync(new URL("./canned.ktx2", import.meta.url), outPath);
process.exit(0);
`);
// the wrapper: findKtx2Encoder wants an existing path, and the optimizer spawns it directly and detects toktx by basename.
// process.execPath, not "bun" (the Windows .cmd shim; docs/history/INCIDENTS.md)
let FAKE_TOKTX: string;
if (process.platform === "win32") {
  FAKE_TOKTX = join(FAKE_DIR, "toktx.cmd");
  writeFileSync(FAKE_TOKTX, `@echo off\r\n"${process.execPath}" run "${FAKE_SCRIPT}" %*\r\nexit /b %ERRORLEVEL%\r\n`);
} else {
  FAKE_TOKTX = join(FAKE_DIR, "toktx");
  writeFileSync(FAKE_TOKTX, `#!/bin/sh\nexec "${process.execPath}" run "${FAKE_SCRIPT}" "$@"\n`);
  chmodSync(FAKE_TOKTX, 0o755);
}

/** upload.ts's exact spawn for a --ktx2 item, with the encoder chosen. */
async function runKtx2(src: string, dest: string, env: Record<string, string>) {
  const proc = Bun.spawn([process.execPath, "run", OPTIMIZE, "--ktx2", src, dest],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  const code = await proc.exited;
  const err = (await new Response(proc.stderr).text()).trim();
  const out = (await new Response(proc.stdout).text()).trim();
  return { code, err, out, wrote: existsSync(dest), tmpLeft: existsSync(`${dest}.tmp`) };
}

// ---------------------------------------------- 3. the optimizer's refusal seams
console.log("\n  the optimizer, against the fake encoder:");
{
  const tmp = mkdtempSync(join(tmpdir(), "ew-store-ktx2-"));
  try {
    const store = join(tmp, "store"); mkdirSync(store, { recursive: true });
    const place = (bytes: Uint8Array) => { const p = join(store, `${hashOf(bytes)}.glb`); writeFileSync(p, bytes); return p; };
    const two = place(await fixtureGlb("two", 2));
    const one = place(await fixtureGlb("one", 1));
    const none = place(await fixtureGlb("none", 0));
    const corrupt = join(store, "0000000000000000.glb");
    writeFileSync(corrupt, new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 40, 0, 0, 0, 9, 9, 9, 9]));   // GLB magic, garbage after

    let r = await runKtx2(two, ktx2VariantPath(two), { KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "ok" });
    check("ok: two textures → exit 0, variant written", r.code === 0 && r.wrote, `exit ${r.code}: ${r.err.split("\n").pop()}`);
    check("…and it is really KTX2 — basisu required, every image image/ktx2", r.wrote && isKtx2Glb(new Uint8Array(readFileSync(ktx2VariantPath(two)))));
    check("…the tally says 2/2", r.out.includes("2/2 texture(s)"), r.out);

    r = await runKtx2(one, ktx2VariantPath(one), { KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "fail" });
    check("all-fail: exit 5, NOTHING written (the empty variant main would have shipped)", r.code === 5 && !r.wrote, `exit ${r.code}: ${r.err.split("\n").pop()}`);
    check("…no .tmp left behind", !r.tmpLeft);
    check("…and it names the texture it could not convert", r.err.includes("0/1") && r.err.includes("base"), r.err.split("\n").pop());

    const counter = join(tmp, "counter");
    r = await runKtx2(two, ktx2VariantPath(two) + ".partial", { KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "fail-second", FAKE_TOKTX_COUNTER: counter });
    check("partial-fail: 1 of 2 converts → exit 5, nothing written (the partial variant main would have shipped)", r.code === 5 && !r.wrote,
      `exit ${r.code}: ${r.err.split("\n").pop()}`);
    check("…the tally says 1/2 and names the normal map", r.err.includes("1/2") && r.err.includes("normal"), r.err.split("\n").pop());

    r = await runKtx2(one, ktx2VariantPath(one) + ".garbage", { KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "garbage" });
    check("an encoder that exits 0 but writes non-KTX2 bytes → refused (the container check), exit 5", r.code === 5 && !r.wrote && r.err.includes("not a KTX2 container"),
      `exit ${r.code}: ${r.err.split("\n").pop()}`);

    r = await runKtx2(none, ktx2VariantPath(none), { KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "ok" });
    check("nothing to convert (untextured) → exit 2, nothing written — a content verdict, the marker's business", r.code === 2 && !r.wrote,
      `exit ${r.code}: ${r.err.split("\n").pop()}`);

    r = await runKtx2(corrupt, ktx2VariantPath(corrupt), { KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "ok" });
    check("a corrupt container → exit 1 (a real failure, marker's business too)", r.code === 1 && !r.wrote, `exit ${r.code}`);

    r = await runKtx2(one, ktx2VariantPath(one) + ".noenc", { KTX2_TOKTX: join(tmp, "no-such-toktx"), PATH: tmp, HOME: tmp, USERPROFILE: tmp });
    check("no encoder anywhere → exit 3 (the env-skip, unchanged)", r.code === 3 && !r.wrote, `exit ${r.code}: ${r.err.split("\n").pop()}`);

    // the texel budget as the encoder is asked: a 2048² source gets --resize 1024x1024 in its argv, a 64² source does not
    const big = place(await fixtureGlb("big", 2, false, 2048));
    const arglog = join(tmp, "argv.log");
    r = await runKtx2(big, ktx2VariantPath(big), { KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "ok", FAKE_TOKTX_ARGLOG: arglog });
    let argv = existsSync(arglog) ? readFileSync(arglog, "utf8") : "";
    check("2048² textures: the encoder is asked to --resize 1024x1024, once per texture", r.code === 0 && (argv.match(/--resize 1024x1024/g) ?? []).length === 2, argv.trim().split("\n").map((l) => l.slice(0, 80)).join(" | "));
    rmSync(arglog, { force: true });
    r = await runKtx2(two, ktx2VariantPath(two) + ".small", { KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "ok", FAKE_TOKTX_ARGLOG: arglog });
    argv = existsSync(arglog) ? readFileSync(arglog, "utf8") : "";
    check("64² textures: no --resize (never upscaled)", r.code === 0 && !argv.includes("--resize"));
    // a size refusal names its recipe
    r = await runKtx2(two, ktx2VariantPath(two) + ".bloat", { KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "bloat" });
    check("a size refusal (exit 2) carries the recipe stamp — a later recipe can tell it is stale", r.code === 2 && !r.wrote && r.err.includes(recipeStamp()), `exit ${r.code}: ${r.err.split("\n").pop()}`);
    check("…and a typed [verdict] line: kind `size`, measured under this recipe, with these tools (the record the pump writes)",
      readVerdict(r.err).kind === "size" && readVerdict(r.err).recipe === KTX2_RECIPE && readVerdict(r.err).toolsDigest === toolsDigest(toolVersions(FAKE_TOKTX)), readVerdict(r.err));
    check("…and the stamp of the tools the CLI ran with (this encoder) — a new encoder can tell it is stale",
      r.err.includes(`${recipeStamp()} ${toolsStamp(toolsDigest(toolVersions(FAKE_TOKTX)))}`), r.err.split("\n").pop());

    const real = findKtx2Encoder();
    if (!real) console.log("  - real encoder: skipped — none on this box (KTX2_TOKTX / toktx / ktx; docs/operator/KTX2-ENCODER.md)");
    else {
      r = await runKtx2(two, ktx2VariantPath(two) + ".real", { KTX2_TOKTX: real });
      check(`the real encoder (${real.split(/[\\/]/).pop()}): exit 0, a KTX2 variant`, r.code === 0 && r.wrote && isKtx2Glb(new Uint8Array(readFileSync(ktx2VariantPath(two) + ".real"))),
        `exit ${r.code}: ${r.err.split("\n").pop()}`);
      r = await runKtx2(big, ktx2VariantPath(big) + ".real", { KTX2_TOKTX: real });
      const dims = r.wrote ? ktx2Dims(new Uint8Array(readFileSync(ktx2VariantPath(big) + ".real"))) : [];
      check("…and a 2048² source comes out 1024² in the KTX2 headers — the shadow's budget, GPU-native", r.code === 0 && dims.length === 2 && dims.every((d) => d[0] === 1024 && d[1] === 1024),
        `exit ${r.code} dims=${JSON.stringify(dims)}`);
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

// ---------------------------------------------- the real sequencer
// fixtures go in a store this run owns, never an inherited OPT_DIR (a hand run would sweep and clean someone's real store,
// #438 review 9); the child is handed it, and cleanup removes it whole. The child gets an EMPTY library, so only the store
// sweep runs: it queues what a section planted in the store before boot.
const OPT = mkdtempSync(join(tmpdir(), "ew-store-opt-"));
const STORE = join(OPT, "store"), STORE_MIN = join(OPT, "store-min");
mkdirSync(STORE, { recursive: true }); mkdirSync(STORE_MIN, { recursive: true });
const EMPTY_LIB = mkdtempSync(join(tmpdir(), "ew-empty-lib-"));
// "no encoder" must be TRUE for the child: Bun.which("toktx") finds toktx.cmd through PATHEXT on Windows, so PATH and
// HOME (the ~/.local/ktx fallback) point at an empty dir
const NOWHERE = mkdtempSync(join(tmpdir(), "ew-nowhere-"));
const LOGS = mkdtempSync(join(tmpdir(), "ew-store-log-"));
const NO_ENCODER = { KTX2_TOKTX: join(NOWHERE, "no-such-toktx"), PATH: NOWHERE, HOME: NOWHERE, USERPROFILE: NOWHERE };
const DOOR = "test-door";
let live: { kill(): void } | null = null;
const cleanup = () => {
  try { live?.kill(); } catch { /* gone */ }
  for (const d of [OPT, FAKE_DIR, EMPTY_LIB, NOWHERE, LOGS]) try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
};
process.on("exit", cleanup);

/** Spawn the sequencer with `extra` in its environment (the optimize subprocesses inherit it: how the fake encoder's mode
 *  reaches them). Returns the door, the log so far, and a stop. */
async function startServer(extra: Record<string, string | undefined>, cwd?: string) {
  const nonce = crypto.randomUUID();   // only our child is handed it: a squatter on the port can't echo it
  const s = await startServerIn({ ...process.env, OPT_DIR: OPT, SKIP_OPT_SWEEP: undefined, JOIN_TOKEN: DOOR, WORLD_INSTANCE_NONCE: nonce, WORLDS_DIR: mkdtempSync(join(tmpdir(), "ew-store-serve-")), EIDOVERSE_DIR: EMPTY_LIB, ...extra },
    LOGS, { from: 20000, ms: 15_000, cwd });
  const proc = s.proc, PORT = s.port;
  live = proc;
  const read = (f: string) => { try { return readFileSync(f, "utf8"); } catch { return ""; } }, log = () => read(s.log) + read(s.log + ".err");
  const base = `http://127.0.0.1:${PORT}`;
  // readiness is identity: up only when /version carries this run's nonce, so nothing below reaches a foreign listener.
  // Asked until it answers, within a readiness bound (one slow answer is not a dead child, #381 bot review 15); a child
  // that exits ends the wait
  const version = s.dead ? null : (await tryUntil("the child's /version answers", () => proc.exitCode != null ? { exited: proc.exitCode }
    : fetch(`${base}/version`, { signal: AbortSignal.timeout(1000) }).then((r) => r.json()), { ms: 15_000 })) ?? null;
  const up = !s.dead && version?.instance === nonce;
  const get = async (rel: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}/library/${rel}`, { headers });
    return { status: res.status, cc: res.headers.get("cache-control") ?? "", etag: res.headers.get("etag") ?? "",
      bytes: res.status === 200 ? new Uint8Array(await res.arrayBuffer()) : new Uint8Array(0) };
  };
  const upload = async (bytes: Uint8Array, name: string) => {
    const res = await fetch(`${base}/upload?token=${DOOR}&name=${name}`, { method: "POST", body: bytes });
    return { status: res.status, body: res.ok ? await res.json() : await res.text() };
  };
  const stop = async () => { try { proc.kill(); } catch { /* gone */ } live = null; await proc.exited; };
  // the optimizer has nothing queued or running (/version's opt: upload.ts optStatus). Read it only once the work under
  // test was queued: the boot sweeps queue their passes 5 s (the store) and 15 s (the library) after boot (upload.ts), so
  // an idle optimizer before then means nothing has started yet, not that nothing more will be written
  const drained = async () => (await tryUntil("the optimizer drains", () => fetch(`${base}/version`, { signal: AbortSignal.timeout(1000) }).then((r) => r.json())
    .then((v) => v?.opt?.queued === 0 && v?.opt?.running === false), { ms: 40_000 })) !== undefined;
  // the key THIS child publishes — what a browser would use (assets.js)
  const key = up ? keyFromVersion(version) : null;
  const kill = (signal: NodeJS.Signals) => { try { proc.kill(signal); } catch { /* gone */ } };
  return { up, PORT, base, get, upload, stop, drained, kill, log, key };
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const whichFile = (b: Uint8Array) => { try { return String(glbJson(b).nodes?.[0]?.name ?? "?").split("-")[0]; } catch { return "unparseable"; } };

// ---------------------------------------------- 4. upload → queue → variant → served (fake encoder, ok)
console.log("\n  the real sequencer — an upload becomes a served variant:");
{
  const S = await startServer({ KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "ok" });
  check("child server came up OWNED on its probed port (it echoes this run's nonce)", S.up, `:${S.PORT}`);
  if (S.up) {
    const glb = await fixtureGlb("uploaded", 2);
    const hash = hashOf(glb);
    check("the running sequencer publishes its key on /version — the one a browser negotiates with", S.key === KTX2_KEY, `published ${S.key}, defined ${KTX2_KEY}`);
    const up = await S.upload(glb, "store-variants-test");
    check("POST /upload landed it content-addressed", up.status === 200 && up.body?.path === `store/${hash}.glb`, `${up.status} ${JSON.stringify(up.body)}`);
    // ownership: only the tree we spawned from holds this run's fixture
    const plain = await S.get(`store/${hash}.glb`);
    const owned = plain.status === 200 && same(plain.bytes, glb) || (plain.status === 200 && whichFile(plain.bytes) === "uploaded");
    check("listener is OUR child (the fixture round-trips), not a squatter", owned, `status=${plain.status} file=${whichFile(plain.bytes)}`);
    if (!owned) console.log("\n  refusing to test an unowned server\n");
    else {
      // the pump runs store-min then --ktx2, serially, off the request path: until the variant lands the flagged answer is the
      // unflagged one, marked provisional; once it lands, the variant, short-lived + revalidating (rebuildable in place)
      const early = await S.get(negotiate(`store/${hash}.glb`, S.key));
      const earlyIsVariant = isKtx2Glb(early.bytes);
      check("a flagged fetch is answered either way, and its caching says which", early.status === 200
        && (earlyIsVariant ? early.cc.includes("max-age=60") && !early.cc.includes("immutable") : early.cc === "no-cache"), `variant=${earlyIsVariant} cc=${early.cc}`);
      const landed = await within(() => existsSync(ktx2VariantPath(join(STORE, `${hash}.glb`))), 30_000);
      check("the queue built the KTX2 shadow beside the original", landed, ktx2VariantPath(join(STORE, `${hash}.glb`)));
      if (landed) {   // every image this encoder writes carries the transfer mark — the purge tells fixed from old by it
        const { parseGlb } = await import("../../server/glbparse.ts"); const { KTX2_TF_MARK } = await import("../../server/optimize.ts");
        const ims = (parseGlb(new Uint8Array(readFileSync(ktx2VariantPath(join(STORE, `${hash}.glb`))))).json.images ?? []).filter((i: any) => i.mimeType === "image/ktx2");
        check(`…and every KTX2 image in it carries the transfer mark (${ims.length} image(s))`, ims.length > 0 && ims.every((i: any) => i.extras?.[KTX2_TF_MARK]), ims.map((i: any) => i.extras));
      }
      // the parent logs a beat after the child's rename lands the file — poll
      const logged = await within(() => /\[ktx2\] .*→ .*\.ktx2\.glb/.test(S.log()), 5_000);
      check("…and it says so in the sequencer's log", logged, S.log().split("\n").filter((l) => l.includes("ktx2")).join(" | "));
      const flagged = await S.get(negotiate(`store/${hash}.glb`, S.key));
      check("flagged (current key) → the variant, really KTX2, short-lived + revalidating", flagged.status === 200 && isKtx2Glb(flagged.bytes) && flagged.cc.includes("max-age=60") && !flagged.cc.includes("immutable"),
        `cc=${flagged.cc} ktx2=${isKtx2Glb(flagged.bytes)}`);
      const retired = await S.get(`store/${hash}.glb?ktx2=3`);
      check("the just-retired key (=3) is an unflagged fetch: not the variant, immutable like the address", retired.status === 200 && !isKtx2Glb(retired.bytes) && retired.cc.includes("immutable"),
        `cc=${retired.cc} ktx2=${isKtx2Glb(retired.bytes)}`);
      const bare = await S.get(`store/${hash}.glb`);
      check("unflagged → not the variant, immutable", bare.status === 200 && !isKtx2Glb(bare.bytes) && bare.cc.includes("immutable"), bare.cc);

      // the enumerations, asked of the running server
      const catalog: { path: string }[] = await fetch(`${S.base}/library-models`).then((r) => r.json());
      check("/library-models lists the upload once and the variant never",
        catalog.filter((h) => h.path === `store/${hash}.glb`).length === 1 && !catalog.some((h) => isKtx2Variant(h.path)),
        catalog.filter((h) => h.path.includes(hash)).map((h) => h.path).join(", "));
      // a marker beside it too, so the listing has every artifact class to skip
      writeFileSync(join(STORE, `${hash}.glb.ktx2.glb.tmp`), "mid-write");
      const listing: { path: string }[] = await fetch(`${S.base}/library-list?dir=store`).then((r) => r.json());
      const listedMine = listing.map((f) => f.path).filter((p) => p.includes(hash));
      check("/library-list?dir=store lists the upload and NO artifact (variant, .failed, .tmp) — what the prefetcher fetches",
        listedMine.length === 1 && listedMine[0] === `store/${hash}.glb`, listedMine.join(", "));
      rmSync(join(STORE, `${hash}.glb.ktx2.glb.tmp`), { force: true });

      // exit 2's marker, through the pump: an untextured upload
      const none = await fixtureGlb("untextured", 0);
      const h2 = hashOf(none);
      await S.upload(none, "untextured");
      const marked = await within(() => existsSync(join(STORE, `${h2}.glb.ktx2.glb.failed`)), 30_000);
      check("nothing to convert → the pump writes the .failed marker (exit 2) and no variant", marked && !existsSync(join(STORE, `${h2}.glb.ktx2.glb`)));
      const listing2: { path: string }[] = await fetch(`${S.base}/library-list?dir=store`).then((r) => r.json());
      check("…and the marker is not a listing entry either", !listing2.some((f) => f.path.includes(h2) && f.path !== `store/${h2}.glb`));
    }
  }
  await S.stop();
}

// ---------------------------------------------- 5. boot queuing + exit 5 (fake encoder, fail-second)
console.log("\n  the boot sweep — a partial conversion is refused, retryably:");
{
  const glb = await fixtureGlb("booted", 2);
  const hash = hashOf(glb);
  writeFileSync(join(STORE, `${hash}.glb`), glb);       // an original with no shadows, before the server exists
  const counter = join(FAKE_DIR, `counter-${hash}`);
  const S = await startServer({ KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "fail-second", FAKE_TOKTX_COUNTER: counter });
  check("child server came up", S.up, `:${S.PORT}`);
  if (S.up) {
    // the store sweep fires 5s after boot; store-min first, then --ktx2
    const swept = await within(() => existsSync(join(STORE_MIN, `${hash}.glb`)) || existsSync(join(STORE_MIN, `${hash}.glb.failed`)), 40_000);
    check("the boot sweep queued the pre-existing original (its store-min shadow or verdict appeared)", swept);
    const refused = await within(() => /REFUSED — partial conversion/.test(S.log()), 30_000);
    check("the --ktx2 pass converted 1 of 2 and was REFUSED (exit 5)", refused && /1\/2/.test(S.log()),
      S.log().split("\n").filter((l) => l.includes("ktx2")).join(" | "));
    check("…no variant written", !existsSync(join(STORE, `${hash}.glb.ktx2.glb`)));
    check("…and NO .failed marker — environmental, retried next boot", !existsSync(join(STORE, `${hash}.glb.ktx2.glb.failed`)));
    check("…and no ktx2Skip: the encoder is there (no 'no encoder' line)", !/no encoder/.test(S.log()));
    const flagged = await S.get(negotiate(`store/${hash}.glb`, S.key));
    check("meanwhile a flagged fetch falls through, provisional (no-cache) — not pinned", flagged.status === 200 && !isKtx2Glb(flagged.bytes) && flagged.cc === "no-cache", flagged.cc);
  }
  await S.stop();
}

// ---------------------------------------------- 5b. the boot sweep re-measures a stale verdict — and only a stale one
// a `not smaller` marker without the current stamp is a question again under the texel budget: the boot retries it,
// with no operator step; one carrying the current stamp stands
console.log("\n  the boot sweep — a stale size verdict is re-measured, a current one stands:");
{
  const stale = await fixtureGlb("stale", 1);
  const current = await fixtureGlb("current", 1);
  const hs = hashOf(stale), hc = hashOf(current);
  writeFileSync(join(STORE, `${hs}.glb`), stale);
  writeFileSync(join(STORE, `${hc}.glb`), current);
  // both have a store-min verdict so only the KTX2 arm is in play
  writeFileSync(join(STORE_MIN, `${hs}.glb.failed`), "fixture"); writeFileSync(join(STORE_MIN, `${hc}.glb.failed`), "fixture");
  writeFileSync(`${ktx2VariantPath(join(STORE, `${hs}.glb`))}.failed`, "[optimize] not smaller (17600988 -> 26716692, 91234ms) — keeping original");   // prod's shape
  // current = this recipe AND the tools the child server's CLI runs with (the fake encoder)
  writeFileSync(`${ktx2VariantPath(join(STORE, `${hc}.glb`))}.failed`, `[optimize] not smaller (1 -> 2, 3ms) ${recipeStamp()} ${toolsStamp(toolsDigest(toolVersions(FAKE_TOKTX)))} — keeping original`);
  const S = await startServer({ KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "ok" });
  check("child server came up", S.up, `:${S.PORT}`);
  if (S.up) {
    // one wait for both: the server writes the variant, then retires the marker (server/upload.ts), so they coexist a moment (#303)
    const variant = ktx2VariantPath(join(STORE, `${hs}.glb`));
    await within(() => existsSync(variant) && !existsSync(`${variant}.failed`), 40_000);
    check("the stale verdict was re-measured: its variant landed", existsSync(variant));
    check("…and the old verdict is gone (a landed variant retires it)", !existsSync(`${variant}.failed`));
    check("(setup) the optimizer drained: every queued pass has run", await S.drained());   // G6-141: not a 1.5 s pause
    check("the current verdict stands: no variant, marker intact", !existsSync(ktx2VariantPath(join(STORE, `${hc}.glb`))) && existsSync(`${ktx2VariantPath(join(STORE, `${hc}.glb`))}.failed`));
    const flagged = await S.get(negotiate(`store/${hs}.glb`, S.key));
    check("…and the re-measured one now serves its variant", flagged.status === 200 && isKtx2Glb(flagged.bytes));
  }
  await S.stop();
}

// ---------------------------------------------- 6. ktx2Skip — no encoder, once per boot, and uploads stop queueing
console.log("\n  no encoder on the box — exit 3, once, and no marker:");
{
  const glb = await fixtureGlb("noenc", 1);
  const hash = hashOf(glb);
  writeFileSync(join(STORE, `${hash}.glb`), glb);
  const S = await startServer(NO_ENCODER);
  check("child server came up", S.up, `:${S.PORT}`);
  if (S.up) {
    const said = await within(() => /no encoder/.test(S.log()), 40_000);
    check("the sweep's --ktx2 item exited 3: 'no encoder … variants skipped this boot'", said);
    check("…no variant, no marker (environmental)", !existsSync(join(STORE, `${hash}.glb.ktx2.glb`)) && !existsSync(join(STORE, `${hash}.glb.ktx2.glb.failed`)));
    const glb2 = await fixtureGlb("noenc-upload", 1);
    const h2 = hashOf(glb2);
    const up2 = await S.upload(glb2, "noenc-upload");
    check("(setup) the later upload landed", up2.status === 200 && up2.body?.path === `store/${h2}.glb`, `${up2.status} ${JSON.stringify(up2.body)}`);
    // its store-min pass ran: the upload WAS queued, so the rows below are about a pass that ran, not one that never did
    check("(setup) the upload's store-min pass ran (its shadow or verdict appeared)", await within(() => existsSync(join(STORE_MIN, `${h2}.glb`)) || existsSync(join(STORE_MIN, `${h2}.glb.failed`)), 30_000));
    check("(setup) the optimizer drained: the upload's passes have all run", await S.drained());   // G6-141: not a 1.5 s pause
    const noEncoderLines = S.log().split("\n").filter((l) => l.includes("no encoder")).length;
    check("a later upload does not re-spawn an exit-3 pass — ktx2Skip held (the line appears exactly once)", noEncoderLines === 1, `${noEncoderLines} line(s)`);
    check("…and got no marker either", !existsSync(join(STORE, `${h2}.glb.ktx2.glb.failed`)));
  }
  await S.stop();
}

// ---------------------------------------------- 7. the swap — If-None-Match across the variant landing
console.log("\n  the swap a browser makes when the variant lands:");
{
  const glb = await fixtureGlb("swap", 1);
  const variant = await fixtureGlb("swap-variant", 1, true);   // a stand-in: which FILE answers is the question here
  const hash = hashOf(glb);
  writeFileSync(join(STORE, `${hash}.glb`), glb);
  writeFileSync(join(STORE_MIN, `${hash}.glb.failed`), "fixture");   // "already lean": the unflagged answer is the original, deterministically
  const S = await startServer(NO_ENCODER);
  check("child server came up", S.up, `:${S.PORT}`);
  if (S.up) {
    const before = await S.get(negotiate(`store/${hash}.glb`, S.key));
    check("no variant yet: flagged → the original, no-cache, with an ETag", before.status === 200 && same(before.bytes, glb) && before.cc === "no-cache" && before.etag !== "",
      `cc=${before.cc} etag=${before.etag}`);
    const revalidated = await S.get(negotiate(`store/${hash}.glb`, S.key), { "if-none-match": before.etag });
    check("revalidating while nothing changed is a 304 (no body), still no-cache", revalidated.status === 304 && revalidated.cc === "no-cache", `${revalidated.status} ${revalidated.cc}`);
    writeFileSync(ktx2VariantPath(join(STORE, `${hash}.glb`)), variant);   // the variant lands
    const swapped = await S.get(negotiate(`store/${hash}.glb`, S.key), { "if-none-match": before.etag });
    check("the variant landed: the same If-None-Match now gets a 200 with the VARIANT — the swap", swapped.status === 200 && same(swapped.bytes, variant),
      `${swapped.status} file=${whichFile(swapped.bytes)}`);
    check("…short-lived + revalidating from here on (a rebuild can land under it), under a new ETag", swapped.cc.includes("max-age=60") && !swapped.cc.includes("immutable") && swapped.etag !== before.etag, `cc=${swapped.cc}`);
    const settled = await S.get(negotiate(`store/${hash}.glb`, S.key), { "if-none-match": swapped.etag });
    check("…and revalidating the variant is a 304 carrying the same short-lived policy", settled.status === 304 && settled.cc.includes("max-age=60") && !settled.cc.includes("immutable"), `${settled.status} ${settled.cc}`);
    const bare = await S.get(`store/${hash}.glb`);
    check("the unflagged answer never moved: the original, immutable — the address IS content-addressed", same(bare.bytes, glb) && bare.cc.includes("immutable"), bare.cc);
  }
  await S.stop();
}

// ---------------------------------------------- 8. the canary — pull before restart cannot poison
// a pull lands a new shared/ktx2.js key under a running sequencer. A client that reads the served file asks with a key
// the process doesn't hold, and one that reads /version is answered right; both fetches are made. The sequencer runs from
// a copy of the engine (engineCopy), so its ROOT, and the shared/ it serves, are the copy's. The pull lands in the copy.
// The checkout's own shared/ktx2.js is never written, so a parallel suite can't read the pulled key, and a killed run
// leaves nothing to restore
console.log("\n  the canary — a pull lands under a running sequencer:");
{
  const COPY = engineCopy(join(scratch("ktx2-pull"), "engine"), ["server", "shared"]);
  const SHARED = join(COPY, "shared", "ktx2.js");
  const glb = await fixtureGlb("canary", 1);
  const variant = await fixtureGlb("canary-variant", 1, true);
  const hash = hashOf(glb);
  writeFileSync(join(STORE, `${hash}.glb`), glb);
  writeFileSync(ktx2VariantPath(join(STORE, `${hash}.glb`)), variant);
  writeFileSync(join(STORE_MIN, `${hash}.glb.failed`), "fixture");
  const S = await startServer(NO_ENCODER, COPY);
  check("child server came up from the copy — with the PRISTINE key in memory", S.up && S.key === KTX2_KEY, `${S.up} key=${S.key}`);
  try {
    if (S.up) {
      const NEXT = "99";   // the pulled generation, not yet running anywhere
      const pristine = readFileSync(SHARED, "utf8");
      const bumped = pristine.replace(`export const KTX2_KEY = '${KTX2_KEY}';`, `export const KTX2_KEY = '${NEXT}';`);
      check("(fixture) the pull rewrites the key on disk", bumped !== pristine);
      writeFileSync(SHARED, bumped);
      const served = await fetch(`${S.base}/shared/ktx2.js`, { cache: "no-store" }).then((r) => r.text());
      check("the running sequencer now SERVES the pulled file — key 99 — to any client that reads it", served.includes(`KTX2_KEY = '${NEXT}'`));
      const version = keyFromVersion(await fetch(`${S.base}/version`).then((r) => r.json()));
      check("…but /version still publishes the key the process RUNS with", version === KTX2_KEY, `published ${version}`);
      // the new client: keyed from /version
      const good = await S.get(negotiate(`store/${hash}.glb`, version));
      check("a client keyed from /version asks with the running key → the variant, short-lived + revalidating: correct", good.status === 200 && same(good.bytes, variant) && good.cc.includes("max-age=60") && !good.cc.includes("immutable"), `file=${whichFile(good.bytes)} cc=${good.cc}`);
      // the old client: keyed off the served file
      const bad = await S.get(negotiate(`store/${hash}.glb`, NEXT));
      check("a client keyed off the served file asks ?ktx2=99 → the server does not know it: unflagged, NOT the variant, immutable — this is the poison, and it would have been pinned under the NEXT generation before it ever ran",
        bad.status === 200 && !same(bad.bytes, variant) && bad.cc.includes("immutable"), `file=${whichFile(bad.bytes)} cc=${bad.cc}`);
      check("the two answers differ — the split brain is real, and only the on-disk path walks into it", good.etag !== bad.etag);
    }
  } finally {
    await S.stop();
  }
}

// ---------------------------------------------- 9. a pass ends with its server, or at its timeout
// the optimizer reads its stdin, which the sequencer holds open, and on EOF ends its encoder and then itself (optimize.ts
// OPT_PARENT_PIPE). A sequencer killed outright (no handler runs) closes it, and so does the child timeout's stop. On
// main the encoder outlived both, and the optimizer outlived a killed sequencer (#438 review 4). The fake toktx hangs,
// naming itself, its parent and its temp dir, until the block releases it; a min-pass marker makes --ktx2 the first pass.
console.log("\n  a pass ends with its server, or at its timeout:");
{
  const { processTable } = await import("../../server/procgroup.ts");
  // an empty or failed table read proves nothing: every pid then counts as running (fail closed)
  const table = () => { try { return processTable(); } catch { return []; } };
  const running = (pids: number[]) => { const t = table(); return t.length ? pids.filter((p) => t.some((r) => r.pid === p && !r.zombie)) : pids; };
  const hangingPass = async (tag: string, extra: Record<string, string>) => {
    const glb = await fixtureGlb(tag, 1), hash = hashOf(glb), named = join(LOGS, `${tag}.pids`);
    writeFileSync(join(STORE_MIN, `${hash}.glb.failed`), "fixture");   // "already lean": no min pass
    const S = await startServer({ KTX2_TOKTX: FAKE_TOKTX, FAKE_TOKTX_MODE: "hang", FAKE_TOKTX_PIDS: named, OPT_STOP_GRACE_MS: "3000", ...extra });
    if (S.up) await S.upload(glb, tag);
    const line = await tryUntil("the fake encoder names itself and its optimizer", () => existsSync(named) ? readFileSync(named, "utf8").split("\n")[0] || null : null, { ms: 30_000 });
    const first: { pid: number; ppid: number; dir: string } | null = line ? JSON.parse(line) : null;
    // on Windows the fake is toktx.cmd: its parent is cmd.exe, and the optimizer is cmd.exe's parent, read while both run
    const optimizer = !first ? 0 : process.platform === "win32" ? table().find((r) => r.pid === first.ppid)?.ppid ?? 0 : first.ppid;
    return { S, hash, named, encoder: first?.pid ?? 0, parent: first?.ppid ?? 0, optimizer, dir: first?.dir ?? "" };
  };
  // the fakes exit when the release file appears, including one a later pass started: cleanup kills no pid it recorded
  const release = (named: string) => writeFileSync(`${named}.release`, "");
  const gone = async (pids: number[]) => (await tryUntil("the encoder and its optimizer leave the process table", () => running(pids).length === 0 || undefined, { ms: 15_000 })) === true;
  {
    const { S, hash, named, encoder, parent, optimizer, dir } = await hangingPass("stop", { OPT_CHILD_TIMEOUT_MS: "8000" });
    const pids = [...new Set([encoder, parent, optimizer])];   // POSIX: encoder and optimizer; Windows: encoder, cmd.exe, optimizer
    try {
      check("(fixture) the timed pass reached its encoder, and its optimizer is known", encoder > 0 && optimizer > 0, S.log().slice(-300));
      const ended = encoder > 0 && await gone(pids), left = running(pids);
      const serving = await fetch(`${S.base}/version`).then((r) => r.ok).catch(() => false);
      check("the child timeout's stop ends the encoder and its optimizer, while the sequencer runs on", ended && serving, `still running: ${left.join(" ") || "none"}; serving=${serving}`);
      // the pump writes its note once it has the child's exit and the end of its stderr (up to 2 s), after the process is gone
      const variant = ktx2VariantPath(join(STORE, `${hash}.glb`));
      const noted = await tryUntil("the pump notes the stopped pass", () => existsSync(`${variant}.deferred`) || existsSync(`${variant}.failed`) || undefined, { ms: 15_000 });
      check("…and the pass is deferred, not given a verdict", !!noted && existsSync(`${variant}.deferred`) && !existsSync(`${variant}.failed`),
        `${readdirSync(STORE).filter((f) => f.startsWith(hash)).join(" ")} | ${S.log().split("\n").filter((l) => l.includes(hash)).slice(-3).join(" | ")}`);
      // process.exit skips the encode's own cleanup: the stop removes the decoded textures it left in the temp dir
      check("…and the stopped encode's temp dir is removed", dir !== "" && !existsSync(dir), dir);
    } finally { await S.stop(); release(named); }
  }
  {
    const { S, named, encoder, parent, optimizer } = await hangingPass("orphan", {});
    try {
      check("(fixture) the pass reached its encoder, and its optimizer is known", encoder > 0 && optimizer > 0, S.log().slice(-300));
      S.kill("SIGKILL");
      // on Windows the fake encoder is toktx.cmd. Bun ends its own children when a parent dies, before the optimizer can read
      // EOF, and cmd.exe's own child is out of reach: the optimizer and cmd.exe are checked there, not the fake under cmd.exe.
      // main has the same gap for a .cmd encoder
      const owned = process.platform === "win32" ? [optimizer, parent] : [encoder, optimizer];
      const ended = encoder > 0 && await gone(owned), left = running(owned);
      check(process.platform === "win32" ? "a sequencer killed outright (SIGKILL, no handler) takes its optimizer and the encoder's cmd.exe with it"
        : "a sequencer killed outright (SIGKILL, no handler) takes its encoder and optimizer with it", ended, `still running: ${left.join(" ") || "none"}`);
    } finally { await S.stop(); release(named); }
  }
}

cleanup();
console.log(failures ? `\n\x1b[31m${failures} failed\x1b[0m` : "\n\x1b[32m0 failed\x1b[0m");
process.exit(failures ? 1 : 0);

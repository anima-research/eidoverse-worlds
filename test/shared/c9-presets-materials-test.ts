// Components C-9 tests: Lexical presets (gradient:<k>, curve:<k>, material-def:<k>),
// TextureSource normalization & canvas cycle detection, unsigned 32-bit layer + @world.render-layers,
// @world.ground.material, PBR material + color/metalness compat, Copy-Inline-on-Delete, & @world preset edit rights.

import { worldOf, request } from "../../shared/protocol/authority.js";
import { evalExpr } from "../../shared/expr.js";
import { resolvePreset, sampleGradient, sampleCurve } from "../../shared/presets.js";
import { readMaterial } from "../../shared/material.js";
import {
  normalizeTextureSource,
  parseTextureSource,
  isStaticOrPaintTexture,
  detectCanvasCycle,
} from "../../shared/texture-source.js";
import {
  BUILTIN_LAYER_BITS,
  RENDER_LAYER_PRIVATE_BODY,
  layerBitMask,
  layerMaskOf,
  resolveLayerBit,
  entityLayerMask,
} from "../../shared/layers.js";

let passed = 0, failed = 0;
async function T(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (e: any) {
    failed++;
    console.error(`FAIL ${name}: ${e?.stack ?? e}`);
  }
}
function eq(a: any, b: any, msg = "") {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(`${msg ? msg + ": " : ""}expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
  }
}
function ok(cond: any, msg = "assertion failed") {
  if (!cond) throw new Error(msg);
}
function near(a: number, b: number, eps = 1e-4, msg = "") {
  if (!(Math.abs(a - b) <= eps)) {
    throw new Error(`${msg ? msg + ": " : ""}expected ${a} ≈ ${b} (±${eps})`);
  }
}

const OWNER = "u-aaaaaaaaaaaaaaaaaaaa";
const BUILDER_A = "u-bbbbbbbbbbbbbbbbbbbb";
const BUILDER_B = "u-cccccccccccccccccccc";
const EDITOR_C = "u-dddddddddddddddddddd";

const fakeCustody = {
  operator: () => "ed25519:" + Buffer.alloc(32, 1).toString("base64url"),
  sequencer: () => "ed25519:" + Buffer.alloc(32, 2).toString("base64url"),
};

function makeWorld() {
  const clock = { t: 1_700_000_000_000 };
  const w = worldOf({
    name: "c9-presets-materials-test",
    entries: [],
    now: () => clock.t,
    custody: fakeCustody,
    writeLine: () => {},
    writeMod: () => {},
  });
  ok(request(w, OWNER, "create-world", { title: "C9 Test" }).ok, "create-world");
  return { w, clock };
}

function mk(w: any, actor: string, args: any): string {
  const r = request(w, actor, "create", args);
  ok(r.ok, `create failed: ${JSON.stringify(r)}`);
  return r.refs[0].id;
}

await T("1. Lexical gradient:<k> & curve:<k> resolve object-root -> @world (stopping at plot), eval in expr.js, and curve:constant/gravity refuse conflict", () => {
  const { w } = makeWorld();

  // @world gradient (oklab default, plus srgb and linear variants) and curve
  ok(request(w, OWNER, "set", {
    id: "@world",
    component: "gradient:heat",
    value: {
      stops: [
        { at: 0, color: 0x0000ff, alpha: 0.2 },
        { at: 1, color: 0xff0000, alpha: 1.0 },
      ],
      space: "oklab",
      blend: "linear",
    },
  }).ok, "set @world gradient:heat");

  ok(request(w, OWNER, "set", {
    id: "@world",
    component: "curve:ramp",
    value: {
      keys: [
        [0, 0, "linear"],
        [0.5, 10, "linear"],
        [1, 20, "linear"],
      ],
    },
  }).ok, "set @world curve:ramp");

  // Reserved curve slugs must refuse with conflict
  const rConst = request(w, OWNER, "set", {
    id: "@world",
    component: "curve:constant",
    value: { keys: [[0, 1], [1, 1]] },
  });
  ok(!rConst.ok && rConst.refused?.code === "conflict", `curve:constant should refuse conflict, got ${JSON.stringify(rConst)}`);

  const rGrav = request(w, OWNER, "set", {
    id: "@world",
    component: "curve:gravity",
    value: { keys: [[0, 0], [1, 9.81]] },
  });
  ok(!rGrav.ok && rGrav.refused?.code === "conflict", `curve:gravity should refuse conflict, got ${JSON.stringify(rGrav)}`);

  // Pure gradient sampling across oklab / srgb / linear and step / smooth
  const gSrgb = sampleGradient({ stops: [{ at: 0, color: 0x000000 }, { at: 1, color: 0xffffff }], space: "srgb", blend: "linear" }, 0.5);
  ok(gSrgb.color === 0x7f7f7f || gSrgb.color === 0x808080, `srgb midpoint of black->white is ~0x808080, got 0x${gSrgb.color.toString(16)}`);
  const gLin = sampleGradient({ stops: [{ at: 0, color: 0x000000 }, { at: 1, color: 0xffffff }], space: "linear", blend: "linear" }, 0.5);
  ok(gLin.color > gSrgb.color, "linear 0.5 encodes brighter in sRGB than sRGB 0.5");
  const gStep = sampleGradient({ stops: [{ at: 0, color: 0x112233, alpha: 0.25 }, { at: 1, color: 0x445566, alpha: 0.75 }], space: "oklab", blend: "step" }, 0.9);
  eq(gStep.color, 0x112233, "step blend holds first stop");
  near(gStep.alpha, 0.25, 1e-6, "step blend holds first stop alpha");
  const gSmooth = sampleGradient({ stops: [{ at: 0, color: 0x000000, alpha: 0 }, { at: 1, color: 0xffffff, alpha: 1 }], space: "srgb", blend: "smooth" }, 0.25);
  near(gSmooth.alpha, 0.15625, 1e-5, "smoothstep(0.25) = 0.15625");

  // Enclosing object-root overrides @world; plot boundary stops walk to outer object-root
  const rootId = mk(w, OWNER, {
    components: {
      "object-root": {},
      "gradient:heat": {
        stops: [
          { at: 0, color: 0x00ff00 },
          { at: 1, color: 0xffff00 },
        ],
        space: "srgb",
      },
      "curve:ramp": {
        keys: [
          { t: 0, val: 100, ease: "linear" },
          { t: 1, val: 200, ease: "linear" },
        ],
      },
    },
  });
  const partId = mk(w, OWNER, { components: { parent: { to: rootId } } });
  const plotId = mk(w, OWNER, {
    components: {
      parent: { to: rootId },
      zone: { shape: "box", size: [10, 10, 10] },
      plot: { who: "basic" },
    },
  });
  const inPlotChild = mk(w, OWNER, { components: { parent: { to: plotId } } });

  const st = w.state();
  eq(resolvePreset(st, partId, "gradient", "heat")?.ownerId, rootId, "part resolves object-root gradient");
  eq(resolvePreset(st, partId, "curve", "ramp")?.ownerId, rootId, "part resolves object-root curve");
  eq(resolvePreset(st, inPlotChild, "gradient", "heat")?.ownerId, "@world", "plot stops object-root walk -> falls back to @world");
  eq(resolvePreset(st, inPlotChild, "curve", "ramp")?.ownerId, "@world", "plot stops object-root walk for curve -> @world");

  // Evaluate gradient() and curve() directly in shared/expr.js
  const rootColor = evalExpr('gradient("heat", 0)', { state: st, selfId: partId });
  eq(rootColor, 0x00ff00, "expr gradient() uses object-root preset");
  const worldColor = evalExpr('gradient("heat", 0)', { state: st, selfId: inPlotChild });
  eq(worldColor, 0x0000ff, "expr gradient() inside plot falls back to @world");

  const rootCurve = evalExpr('curve("ramp", 0.5)', { state: st, selfId: partId });
  near(rootCurve, 150, 1e-5, "expr curve() uses object-root preset");
  const worldCurve = evalExpr('curve("ramp", 0.5)', { state: st, selfId: inPlotChild });
  near(worldCurve, 10, 1e-5, "expr curve() inside plot falls back to @world");
  near(sampleCurve(st.entities["@world"].c["curve:ramp"], 0.75), 15, 1e-5, "sampleCurve direct");
});

await T("2. material-def:<k> + material.use resolves PBR fields (color/metalness compat, transmission/clearcoat/sheen), ground.material, and Copy-Inline-on-Delete", () => {
  const { w } = makeWorld();

  // Create @world material-def using legacy color & metalness + glTF scalar glass/coat/sheen
  const rDef = request(w, OWNER, "set", {
    id: "@world",
    component: "material-def:frosted-glass",
    value: {
      color: 0xaaddff,
      metalness: 0.1,
      roughness: 0.25,
      transmission: 0.85,
      ior: 1.52,
      thickness: 0.4,
      attenuationColor: 0x88ccff,
      attenuationDistance: 2.5,
      clearcoat: 0.9,
      clearcoatRoughness: 0.05,
      sheen: 0.2,
      sheenColor: 0xffffff,
      sheenRoughness: 0.4,
    },
  });
  ok(rDef.ok, `set material-def failed: ${JSON.stringify(rDef)}`);
  // Written value normalized color -> baseColor and metalness -> metallic
  const storedDef = w.state().entities["@world"].c["material-def:frosted-glass"];
  eq(storedDef.baseColor, 0xaaddff, "color normalized to baseColor on write");
  eq(storedDef.metallic, 0.1, "metalness normalized to metallic on write");
  eq(storedDef.color, undefined, "legacy color stripped on write");
  eq(storedDef.metalness, undefined, "legacy metalness stripped on write");

  // @world.ground.material optional field
  ok(request(w, OWNER, "set", {
    id: "@world",
    component: "ground",
    value: { style: "tiles", material: "frosted-glass" },
  }).ok, "set @world.ground.material");
  eq(w.state().entities["@world"].c.ground.material, "frosted-glass");

  // Entity referencing material-def via material.use and material:trim.use with local override
  const paneId = mk(w, OWNER, {
    components: {
      material: { use: "frosted-glass", roughness: 0.1 },
      "material:trim": { use: "frosted-glass", baseColor: 0xffcc00 },
    },
  });

  // readMaterial resolves preset + overrides + legacy read compat
  const resolved = readMaterial(w.state().entities[paneId].c.material, w.state(), paneId);
  eq(resolved.baseColor, 0xaaddff, "inherited baseColor");
  eq(resolved.metallic, 0.1, "inherited metallic");
  eq(resolved.roughness, 0.1, "local roughness overrides preset");
  eq(resolved.transmission, 0.85, "inherited transmission");
  eq(resolved.clearcoat, 0.9, "inherited clearcoat");
  eq(resolved.sheen, 0.2, "inherited sheen");

  const legacyRead = readMaterial({ color: 0x112233, metalness: 0.75 });
  eq(legacyRead.baseColor, 0x112233, "readMaterial compat color -> baseColor");
  eq(legacyRead.metallic, 0.75, "readMaterial compat metalness -> metallic");

  // Copy-Inline-on-Delete: deleting @world.material-def:frosted-glass copies fields inline and clears `use`
  const rDel = request(w, OWNER, "delete", { id: "@world", component: "material-def:frosted-glass" });
  ok(rDel.ok, `delete material-def failed: ${JSON.stringify(rDel)}`);
  eq(w.state().entities["@world"].c["material-def:frosted-glass"], undefined, "preset deleted");

  const afterMat = w.state().entities[paneId].c.material;
  eq(afterMat.use, undefined, "use cleared on Copy-Inline-on-Delete");
  eq(afterMat.baseColor, 0xaaddff, "baseColor copied inline");
  eq(afterMat.transmission, 0.85, "transmission copied inline");
  eq(afterMat.clearcoat, 0.9, "clearcoat copied inline");
  eq(afterMat.roughness, 0.1, "entity's own roughness override preserved");

  const afterTrim = w.state().entities[paneId].c["material:trim"];
  eq(afterTrim.use, undefined, "slot material use cleared");
  eq(afterTrim.baseColor, 0xffcc00, "slot material's own baseColor preserved");
  eq(afterTrim.sheen, 0.2, "slot material inherited sheen copied inline");
});

await T("3. TextureSource normalizes legacy eido/sha256/<64>, accepts live camera/canvas/paint, rejects invalid schemes (shape), and detects canvas cycles (loop)", () => {
  const { w } = makeWorld();
  const hex64 = "a".repeat(64);
  const legacyEido = `eido/sha256/${hex64}.png`;
  const canon = `sha256:${hex64}.png`;

  eq(normalizeTextureSource(legacyEido), canon, "eido/sha256/<64>.png normalizes to sha256:<64>.png");
  eq(normalizeTextureSource(`store/images/${hex64}.webp`), `sha256:${hex64}.webp`, "store/images/<64>.webp normalizes");
  ok(parseTextureSource(canon).ok && parseTextureSource(canon).kind === "static", "canonical sha256 is static");
  ok(parseTextureSource("camera:cam-1").ok && parseTextureSource("camera:cam-1").kind === "live", "camera:<id> accepted");
  ok(parseTextureSource("canvas:board-1").ok && parseTextureSource("canvas:board-1").kind === "live", "canvas:<id> accepted");
  ok(isStaticOrPaintTexture(canon), "sha256 is static-or-paint");
  ok(isStaticOrPaintTexture("paint:albedo"), "paint:<k> is static-or-paint");
  ok(!isStaticOrPaintTexture("camera:cam-1"), "camera:<id> is NOT static-or-paint");

  const badScheme = parseTextureSource("ftp://example.com/tex.png");
  ok(!badScheme.ok && badScheme.code === "shape", "ftp:// rejected with shape");
  const badCustom = parseTextureSource("bogus:123");
  ok(!badCustom.ok && badCustom.code === "shape", "unknown scheme rejected with shape");

  // Authority normalizes legacy TextureSource on write
  const entA = mk(w, OWNER, {
    components: {
      material: { texture: legacyEido },
    },
  });
  eq(w.state().entities[entA].c.material.texture, canon, "authority normalized legacy eido/sha256 on write");

  // Authority accepts live camera:<id> and rejects invalid scheme with shape
  ok(request(w, OWNER, "set", { id: entA, component: "material", value: { texture: "camera:cam-1" } }).ok, "camera:<id> admitted");
  const rBad = request(w, OWNER, "set", { id: entA, component: "material", value: { texture: "bogus:xyz" } });
  ok(!rBad.ok && rBad.refused?.code === "shape", `invalid texture scheme refused with shape, got ${JSON.stringify(rBad)}`);

  // Canvas cycle detection: self-cycle and 2-hop cycle both refuse with loop
  const rSelf = request(w, OWNER, "set", { id: entA, component: "material", value: { texture: `canvas:${entA}` } });
  ok(!rSelf.ok && rSelf.refused?.code === "loop", `canvas self-cycle refused with loop, got ${JSON.stringify(rSelf)}`);

  const entB = mk(w, OWNER, { components: { material: { texture: `canvas:${entA}` } } });
  const cyc = detectCanvasCycle(w.state(), entA, `canvas:${entB}`);
  ok(cyc && cyc.code === "loop", "detectCanvasCycle catches 2-hop loop");
  const rLoop = request(w, OWNER, "set", { id: entA, component: "material", value: { texture: `canvas:${entB}` } });
  ok(!rLoop.ok && rLoop.refused?.code === "loop", `2-hop canvas cycle refused with loop, got ${JSON.stringify(rLoop)}`);
});

await T("4. Unsigned 32-bit shared/layers.js maps built-ins, @world.render-layers (bits 7..30), and bit 31 (>>> 0 === 0x80000000, positive)", () => {
  const { w } = makeWorld();

  eq(BUILTIN_LAYER_BITS.environment, 0);
  eq(BUILTIN_LAYER_BITS.people, 1);
  eq(BUILTIN_LAYER_BITS.structure, 2);
  eq(BUILTIN_LAYER_BITS.props, 3);
  eq(RENDER_LAYER_PRIVATE_BODY, 31);

  const bit31Mask = layerBitMask(31);
  eq(bit31Mask, 0x80000000, "bit 31 mask is 0x80000000");
  ok(bit31Mask > 0, "bit 31 mask is strictly positive (unsigned 32-bit)");

  // Authority sets @world.render-layers and thing layer
  ok(request(w, OWNER, "set", {
    id: "@world",
    component: "render-layers",
    value: ["fx-glow", "hud-pins"],
  }).ok, "set @world.render-layers");

  const customLayers = w.state().entities["@world"].c["render-layers"];
  eq(resolveLayerBit("fx-glow", customLayers), 7, "first custom render-layer is bit 7");
  eq(resolveLayerBit("hud-pins", customLayers), 8, "second custom render-layer is bit 8");

  const propId = mk(w, OWNER, {
    components: {
      layer: ["props", "fx-glow", 31],
    },
  });
  const mask = entityLayerMask(w.state(), propId);
  const expected = (((1 << 3) | (1 << 7) | (1 << 31)) >>> 0);
  eq(mask, expected, "combined unsigned 32-bit mask");
  ok(mask > 0, "combined mask with bit 31 is positive");
  eq(layerMaskOf(["environment", "people"]), 0x00000003, "environment (0) | people (1) = 3");

  // Built-in collision in @world.render-layers refused with conflict
  const rDupBuiltin = request(w, OWNER, "set", {
    id: "@world",
    component: "render-layers",
    value: ["people"],
  });
  ok(!rDupBuiltin.ok && rDupBuiltin.refused?.code === "conflict", `built-in name in render-layers refused with conflict, got ${JSON.stringify(rDupBuiltin)}`);

  // > 4 layers on a thing refused with bounds
  const rTooMany = request(w, OWNER, "set", {
    id: propId,
    component: "layer",
    value: [0, 1, 2, 3, 4],
  });
  ok(!rTooMany.ok && rTooMany.refused?.code === "bounds", `>4 layers refused with bounds, got ${JSON.stringify(rTooMany)}`);
});

await T("5. @world preset edit rights: unshared @world.material-def:<k> editable by build; once referenced by another builder's entity, requires editOthers/editWorld (rights)", () => {
  const { w } = makeWorld();

  // Grant BUILDER_A and BUILDER_B `build` only (no editOthers, no editWorld)
  // Grant EDITOR_C `build` + `editOthers`
  ok(request(w, OWNER, "set", { id: "@world", component: `roles:${BUILDER_A}`, value: { role: "basic", can: { build: true } } }).ok, "grant BUILDER_A");
  ok(request(w, OWNER, "set", { id: "@world", component: `roles:${BUILDER_B}`, value: { role: "basic", can: { build: true } } }).ok, "grant BUILDER_B");
  ok(request(w, OWNER, "set", {
    id: "@world",
    component: `roles:${EDITOR_C}`,
    value: { role: "basic", can: { build: true, editOthers: true } },
  }).ok, "grant EDITOR_C");

  // BUILDER_A creates @world.material-def:oak (unshared)
  ok(request(w, BUILDER_A, "set", {
    id: "@world",
    component: "material-def:oak",
    value: { baseColor: 0x8b5a2b, roughness: 0.7 },
  }).ok, "BUILDER_A creates @world.material-def:oak");

  // BUILDER_A can still edit it while unshared (even if BUILDER_A's own entity references it)
  mk(w, BUILDER_A, { components: { material: { use: "oak" } } });
  ok(request(w, BUILDER_A, "set", {
    id: "@world",
    component: "material-def:oak",
    value: { baseColor: 0x9c6b3c, roughness: 0.65 },
  }).ok, "BUILDER_A edits unshared @world.material-def:oak");

  // BUILDER_B creates an entity referencing `oak` -> preset is now shared with another builder!
  mk(w, BUILDER_B, { components: { material: { use: "oak" } } });

  // BUILDER_A (build only, no editOthers/editWorld) can no longer edit or delete `@world.material-def:oak`
  const rEditRefused = request(w, BUILDER_A, "set", {
    id: "@world",
    component: "material-def:oak",
    value: { baseColor: 0x000000, roughness: 0.1 },
  });
  ok(!rEditRefused.ok && rEditRefused.refused?.code === "rights", `shared preset edit by build-only should refuse rights, got ${JSON.stringify(rEditRefused)}`);

  const rDelRefused = request(w, BUILDER_A, "delete", {
    id: "@world",
    component: "material-def:oak",
  });
  ok(!rDelRefused.ok && rDelRefused.refused?.code === "rights", `shared preset delete by build-only should refuse rights, got ${JSON.stringify(rDelRefused)}`);

  // EDITOR_C (has editOthers) CAN edit the shared preset
  ok(request(w, EDITOR_C, "set", {
    id: "@world",
    component: "material-def:oak",
    value: { baseColor: 0x7a4920, roughness: 0.6 },
  }).ok, "EDITOR_C with editOthers edits shared @world.material-def:oak");
});

console.log(`[c9-presets-materials-test] ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

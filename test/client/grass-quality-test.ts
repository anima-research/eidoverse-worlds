// The resident's local grass cap (#60), run headless.
//
//   bun test/client/grass-quality-test.ts
//
// The contract under test: the resident's chosen level (full/medium/low/off,
// persisted per browser) and the frame governor's session shed are separate
// dials, and the field draws their MIN — the governor may thin below the cap
// but can never silently raise above it, `off` genuinely draws zero without
// touching the shared field object, and the cap survives field replacement
// (re-grow) and arrives before the first field loads. None of it is ever a
// world verb.
//
// The APPLIED-TRUTH sections (#74) extend the contract: the dial can
// silently no-op (wireDensityDial leaves a stroke without setDensity when
// its instanced attributes are absent; the composed dial optional-chains),
// so every inspection surface must distinguish chosen / governor shed /
// effective REQUESTED / effective APPLIED, read from live instance counts.
// flora.js's shipped wireDensityDial (source-extracted) demonstrates the
// silent no-op live: request 0.35 while an incompatible stroke draws 800/800.

import { plugin } from "bun";
import { fileURLToPath } from "node:url";
import { stubModule } from "../harness/stub.ts";
import { suite } from "../gate/suite.ts";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({
  name: "grass-stubs",
  setup(b) {
    stubModule(b, /^(\.\.?\/)+core\.js$/, "export * as THREE from 'three'; export const scene={add(){},remove(){}}, ground={visible:true}, grid={visible:true}, axisLines={visible:true}, bus={on(){},emit(){}};");
  },
});

// settings.js reads localStorage at module init — install the fake FIRST, with main's old key already present: the
// "setting exists before any field loads" case, read once into ew-settings.
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
};
store.set("ew-grass-quality", "low");
(globalThis as any)._autoParticleSystems = [];

const S = suite("grass-quality");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps;

// ---- the shipped dial -----------------------------------------------------
// The dial as flora.js ships it (flora-dial.js wireDensityDial): at factor 0 it keeps 0 of 1000 (densityCount),
// where an inline 5% floor would keep 50.
const gqMod = await import("../../client/lib/vegetation/grass_quality.js");
const { wireDensityDial: wireDial } = await import("../../client/lib/vegetation/flora-dial.js");
console.log("\nflora's shipped density dial");
{
  const attr = (itemSize: number) => ({ itemSize, array: new Float32Array(1000 * itemSize), needsUpdate: false });
  const table: any = { aPosRot: attr(4), aScaleVar: attr(2), aPhase: attr(1) };
  const field: any = { count: 1000, mesh: { count: 1000, geometry: { getAttribute: (nm: string) => table[nm] } } };
  wireDial(field); field.setDensity?.(0);
  check("factor 0 keeps ZERO of 1000 instances (an inline 5% floor would keep 50)", field.mesh.count === 0, `keep=${field.mesh.count}`);
}

const { makeGrassQuality, densityCount, QUALITY_DENSITY } = gqMod;
const terrain = await import("../../client/lib/terrain.js");
const { settings, SETTINGS } = await import("../../client/lib/settings.js");
const setCap = (q: string) => settings.set("grass.density", q);

// A field shaped to terrain's setGrass contract, recording what it was told.
const mkField = () => {
  const f: any = {
    mesh: { visible: true },
    calls: [] as number[],
    disposed: false,
    autoHooks: [],
  };
  f.setDensity = (k: number) => f.calls.push(k);
  f.dispose = () => { f.disposed = true; };
  return f;
};
const last = (f: any) => f.calls[f.calls.length - 1];

console.log("\nthe dial itself (makeGrassQuality)");
{
  let level = "full";
  const g = makeGrassQuality(() => level);
  check("the cap is read from the reader (settings.js grass.density), effective 1 at full", g.quality === "full" && near(g.effective(), 1));
  level = "medium";
  check("governor may lower below the cap", near((g.shedTo(0.35), g.effective()), 0.35));
  check("governor cannot raise above the cap", near((g.shedTo(1), g.effective()), 0.6));
  level = "full";
  g.shedTo(0.6);
  check("raising the cap does not un-shed the session", near(g.effective(), 0.6));
  level = "off";
  check("off is zero regardless of shed", near(g.effective(), 0));
  check("shed clamps to [0,1]", near(g.shedTo(2), 1) && near(g.shedTo(-1), 0) && near(g.shedTo(NaN), 1));
  check("the row's levels and the factors agree",
    SETTINGS["grass.density"].values.every((k: string) => QUALITY_DENSITY[k] !== undefined));
}

console.log("\nthe instance-count dial (densityCount)");
{
  check("full keeps the field", densityCount(1000, 1) === 1000);
  check("0.6 keeps 600", densityCount(1000, 0.6) === 600);
  check("tiny factors floor at 5%", densityCount(1000, 0.001) === 50);
  check("a thinned field never reads as mowed", densityCount(3, 0.01) === 1);
  check("off draws ZERO (not one per stroke)", densityCount(1000, 0) === 0);
  check("negative is zero too", densityCount(1000, -0.5) === 0);
}

console.log("\nterrain lifecycle (the real setGrass/setGrassDensity path)");
{
  check("cap set BEFORE any field load is live", terrain.getGrassQuality() === "low");

  const a = mkField();
  terrain.setGrass(a);
  check("field arriving finds the cap waiting", near(last(a), 0.35), String(a.calls));

  check("chosen and effective are separately inspectable",
    terrain.getGrassQuality() === "low" && near(terrain.getGrassDensity(), 0.35)
    && near(terrain.getGrassShed(), 1));

  setCap("medium");
  check("cap change applies to the loaded field", near(last(a), 0.6), String(a.calls));

  const b = mkField();
  terrain.setGrass(b);
  check("replacement field inherits the cap (sticky re-grow)", near(last(b), 0.6), String(b.calls));
  check("replaced field was retired, not mutated", a.disposed === true);

  setCap("off");
  check("off tells the field to draw zero", near(last(b), 0));
  check("off hides the group locally", b.mesh.visible === false);
  check("off leaves the field object whole (shared state untouched)",
    b.disposed === false && typeof b.setDensity === "function");

  setCap("full");
  check("raising the cap restores in place", b.mesh.visible === true && near(last(b), 1));

  terrain.setGrassDensity(0.6);
  check("governor thins the live field", near(last(b), 0.6));
  setCap("low");
  terrain.setGrassDensity(1);
  check("governor recovery still honors the cap", near(last(b), 0.35), String(last(b)));

  check("the chosen level persisted for the next session",
    JSON.parse(store.get("ew-settings") ?? "{}").set?.["grass.density"] === "low", store.get("ew-settings"));

  check("an unknown level is refused, the current one stands",
    setCap("mega") === false && terrain.getGrassQuality() === "low");
}

// ---- applied truth (#74) --------------------------------------------------
// flora's SHIPPED wireDensityDial (flora-dial.js, imported above), so the silent-no-op mechanism is demonstrated
// on the shipped code, not retyped into the test.

/** A stroke shaped to createFlora's contract: instance total, live mesh
 *  count, and (when compatible) the instanced attributes the dial expects. */
const mkStroke = (n: number, { attrs = true, label = "", stem = false } = {}) => {
  const mk = (itemSize: number) => ({
    itemSize,
    array: Float32Array.from({ length: n * itemSize }, (_, i) => i),
    needsUpdate: false,
  });
  const table: any = attrs ? { aPosRot: mk(4), aScaleVar: mk(2), aPhase: mk(1) } : {};
  return {
    count: n,
    strokeLabel: label || undefined,
    mesh: { count: n, geometry: { getAttribute: (nm: string) => table[nm] } },
    ...(stem ? { stemMesh: { count: n } } : {}),
  } as any;
};

const ff = await import("../../client/lib/vegetation/flora_field.js");

console.log("\nthe silent no-op seam (flora's shipped wireDensityDial)");
{
  check("wireDensityDial is flora-dial.js's export", typeof wireDial === "function");
  const good = mkStroke(1000, { label: "0:grass" });
  const yucca = mkStroke(800, { attrs: false, label: "1:yucca" });
  wireDial?.(good); wireDial?.(yucca);
  check("a stroke with instanced attributes gets a dial", typeof good.setDensity === "function");
  check("missing attributes leave NO dial — the seam is real", yucca.setDensity === undefined);
  good.setDensity?.(0.35);
  check("a dialed stroke's LIVE count follows densityCount",
    good.mesh.count === densityCount(1000, 0.35), `count=${good.mesh.count}`);
  const shrub = mkStroke(1000, { label: "shrub", stem: true });
  wireDial?.(shrub); shrub.setDensity?.(0.35);
  check("shrub report covers both leaf and stem draw meshes",
    ff.strokeApplied?.(shrub, 0.35)?.ok === true
      && ff.strokeApplied?.(shrub, 0.35)?.stemDrawn === densityCount(1000, 0.35));
  shrub.stemMesh.count = 900;
  check("shrub stem mismatch makes the live report fail",
    ff.strokeApplied?.(shrub, 0.35)?.ok === false
      && ff.strokeApplied?.(shrub, 0.35)?.stemDrawn === 900,
    JSON.stringify(ff.strokeApplied?.(shrub, 0.35)));

  const group: any = { visible: true };
  const field: any = ff.composeField({ group, fields: [good, yucca], mask: null });
  field.setDensity(0.35);
  check("the composed dial silently no-ops on the dial-less stroke",
    yucca.mesh.count === 800, `count=${yucca.mesh.count}`);
  check("this tree can NAME that no-op (field.applied)",
    typeof field.applied === "function",
    "main claims density 0.35 while 1:yucca draws 800/800 — success from policy arithmetic alone");
  const rep = field.applied?.(0.35);
  check("mixed field reports PARTIAL and identifies the stroke",
    rep?.status === "partial"
      && rep.strokes.some((s: any) => !s.ok && s.stroke === "1:yucca" && s.why === "no-density-dial")
      && rep.strokes.some((s: any) => s.ok && s.stroke === "0:grass"),
    JSON.stringify(rep ?? "no applied() on this tree"));
  check("a planted-nothing stroke is vacuously applied, never a failure",
    ff.strokeApplied?.({ count: 0, mesh: { count: 0 } }, 0.35)?.ok === true);
}

console.log("\nthe applied report through terrain (getGrassApplied)");
{
  const gApplied = (terrain as any).getGrassApplied;
  check("terrain exports getGrassApplied", typeof gApplied === "function",
    "no applied surface on this tree — getGrassDensity() reports intent only");
  const rep0 = gApplied?.() ?? null;

  setCap("low");

  // acceptance 1+2: a compatible field under `low`
  const g2 = mkStroke(1000, { label: "0:grass" }); wireDial?.(g2);
  terrain.setGrass(ff.composeField({ group: { visible: true }, fields: [g2], mask: null }));
  let rep = gApplied?.();
  check("low on a compatible field: APPLIED, consistent with live mesh.count",
    rep?.status === "applied" && rep.strokes[0]?.drawn === g2.mesh.count
      && g2.mesh.count === densityCount(1000, 0.35),
    JSON.stringify(rep ?? rep0));
  check("the report carries the whole chain: chosen, cap, shed, requested",
    rep?.quality === "low" && near(rep?.cap, 0.35) && near(rep?.shed, 1) && near(rep?.requested, 0.35));

  // acceptance 3: an incompatible field must not read as success at 0.35
  const g3 = mkStroke(800, { attrs: false, label: "0:yucca" }); wireDial?.(g3);
  terrain.setGrass(ff.composeField({ group: { visible: true }, fields: [g3], mask: null }));
  rep = gApplied?.();
  check("low on an incompatible field: UNAVAILABLE, not success at 0.35",
    rep?.status === "unavailable" && rep.strokes[0]?.drawn === 800,
    JSON.stringify(rep ?? `getGrassDensity()=${terrain.getGrassDensity()} with stroke drawing 800/800`));
  check("getGrassDensity still names the REQUEST — truth lives in the report",
    near(terrain.getGrassDensity(), 0.35));

  // acceptance 5: off and restore where count dialing is unsupported
  setCap("off");
  rep = gApplied?.();
  check("off is honestly APPLIED via visibility even without a dial",
    rep?.status === "applied" && rep?.via === "visibility", JSON.stringify(rep));
  setCap("low");
  rep = gApplied?.();
  check("restore from off re-evaluates: UNAVAILABLE again, not remembered success",
    rep?.status === "unavailable", JSON.stringify(rep));

  // full asks for every instance — an undialed stroke drawing all of them is truth
  setCap("full");
  rep = gApplied?.();
  check("full on an incompatible field is honestly applied (it IS drawing full)",
    rep?.status === "applied", JSON.stringify(rep));
  setCap("low");

  // acceptance 6: re-grow preserves the choice, re-evaluates capability
  const g4 = mkStroke(600, { label: "0:grass" }); wireDial?.(g4);
  terrain.setGrass(ff.composeField({ group: { visible: true }, fields: [g4], mask: null }));
  rep = gApplied?.();
  check("re-grow preserves the choice and re-evaluates applied capability",
    rep?.quality === "low" && rep?.status === "applied"
      && g4.mesh.count === densityCount(600, 0.35), JSON.stringify(rep));

  // a field that predates draw-state reporting must fail legibly
  terrain.setGrass(mkField());
  rep = gApplied?.();
  check("a field that cannot report draw state is UNKNOWN, not success",
    rep?.status === "unknown", JSON.stringify(rep));

  terrain.clearGrass();
  rep = gApplied?.();
  check("no field at all says so", rep?.status === "no-field" && rep?.field === false);
}

console.log("\none report for every surface (source-level)");
{
  const bsrc = await Bun.file(here("../../client/lib/edit/groundpanel.js")).text();   // the ground panel's "you:" line is the browser's grass readout
  check("the browser's grass readout reads the SAME report (getGrassApplied) as code does",
    /getGrassApplied\(\)/.test(bsrc),
    "groundpanel.js renders grass state from policy arithmetic only");
}

console.log("\nnever a verb (source-level)");
{
  const src = await Bun.file(here("../../client/lib/terrain.js")).text();
  const gq = await Bun.file(here("../../client/lib/vegetation/grass_quality.js")).text();
  check("terrain.js does not import net.js or write to the world (no door requests)",
    !src.includes("net.js") && !src.includes("sendRequest") && !src.includes("sendOps"));
  check("grass_quality.js is dependency-free",
    !gq.includes("import "));
}

// ---- a standing terrain given other numbers (terrainmesh.js) ----
{
  const T3 = { ...(await import("three/webgpu")), ...(await import("three/tsl")) }; (globalThis as any).THREE = T3; globalThis.requestAnimationFrame ??= ((f: any) => setTimeout(f, 0)) as any; globalThis.cancelAnimationFrame ??= clearTimeout as any;
  const { makeHeightField, terrainParams } = await import("../../shared/terrainmath.js"), LIB = process.env.EIDOVERSE_DIR;
  if (LIB) new Function(await Bun.file(`${LIB}/eidoverse/terrain.js`).text())();   // the toolkit's own, where the library is; else the same ground without its layers
  else (globalThis as any).makeTerrain = (a: any) => { const g = new T3.PlaneGeometry(a.size, a.size, a.segments, a.segments).rotateX(-Math.PI / 2), h = makeHeightField(terrainParams(a)), p = g.attributes.position; for (let i = 0; i < p.count; i++) p.setY(i, h(p.getX(i), p.getZ(i))); g.computeVertexNormals(); g.setAttribute("color", new T3.BufferAttribute(new Float32Array(p.count * 3), 3)); return { mesh: new T3.Mesh(g), heightAt: h }; };
  const { remold } = await import("../../client/lib/terrainmesh.js"), { shapedHeightAt, withShaping } = await import("../../shared/terrainshape.js"), make = (globalThis as any).makeTerrain;
  const layers = (n: number) => Array.from({ length: n }, () => ({ map: new T3.Texture() })), far = (a: any, b: any, k: string) => { const x = a.mesh.geometry.attributes[k].array, y = b.mesh.geometry.attributes[k].array; return x.length !== y.length ? Infinity : x.reduce((m: number, v: number, i: number) => Math.max(m, Math.abs(v - y[i])), 0); };
  const from = { seed: 1, size: 80, amplitude: 3, segments: 60, layers: layers(3) }, off: any = {};
  for (const [what, to] of Object.entries({ relief: { ...from, amplitude: 7 }, "seed and flat middle": { ...from, seed: 9, flatRadius: 12 }, size: { ...from, size: 210 }, segments: { ...from, segments: 41 }, "one layer": { ...from, seed: 4, layers: layers(1) } }) as any) {
    const t = make({ ...from, layers: to.layers }), fresh = make(to); await remold(t, to, to.segments);
    off[what] = Math.max(...["position", "normal", ...(LIB ? ["color"] : [])].map((k) => far(t, fresh, k)), Math.abs(t.heightAt(3.3, -7.1) - fresh.heightAt(3.3, -7.1)));
  }
  check("a terrain given other numbers stands as one made anew from them would, so who was here sees what who joins later sees (heights, normals, layers)", Object.values(off).every((x: any) => x < 1e-4), off);
  const shaped = withShaping({ ...from, seed: 2 }, { mound: { type: "hill", x: 5, z: 5, radius: 6, height: 4 } }, {}), t = make(from); await remold(t, shaped, 60);
  const p = t.mesh.geometry.attributes.position, base = make({ ...from, seed: 2 }).heightAt; let worst = 0; for (let i = 0; i < p.count; i++) worst = Math.max(worst, Math.abs(p.getY(i) - shapedHeightAt(base, shaped)(p.getX(i), p.getZ(i))));
  check("...its hills and sculpting with it", worst < 1e-4 && Math.abs(t.heightAt(5, 5) - base(5, 5)) > 1, worst);
}

S.done();

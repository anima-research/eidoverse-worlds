// groundpanel-test — the 🌿 ground panel under happy-dom with its writes, defs and world mocked (333-cm bugs a6, a7).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/groundpanel-test.ts
// Mutations (must go red): in client/lib/edit/groundpanel.js drop grassHeight/grassDensity from the palette guard; send
// ground('grass', grassArgs(...)) without checking it for null.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { suite } from "../gate/suite.ts";
import { pause } from "../gate/wait.ts";
GlobalRegistrator.register({ width: 800, height: 600 });
(globalThis as any).Option ??= function (text = "", value?: string, defSel = false, sel = false) {   // happy-dom has no Option constructor (rows.js selectRow)
  const o = document.createElement("option"); o.text = text; o.value = value ?? text; o.defaultSelected = defSel; o.selected = sel; return o; };
import { mock } from "bun:test";
const S = suite("groundpanel");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const L = "../../client/lib/";
const sent: any[] = [], hints: string[] = [], reports: any[] = [];
let reg: any = {};
const busOn = new Map<string, Set<() => void>>();
mock.module(L + "base.js", () => ({ bus: { on(e: string, f: () => void) { (busOn.get(e) ?? busOn.set(e, new Set()).get(e)!).add(f); return () => busOn.get(e)!.delete(f); }, emit(e: string) { for (const f of busOn.get(e) ?? []) f(); } }, report: (...a: any[]) => reports.push(a), CONFIG: { world: "w" } }));
mock.module(L + "world.js", () => ({ currentTerrainArgs: () => null, terrainEditBase: () => null, noteTerrainSent: (x: any) => x }));
mock.module(L + "defs.js", () => ({ defsRegistry: async () => reg }));
mock.module(L + "edit/writes.js", () => ({ send: async (r: any) => { sent.push(r); return { ok: true }; } }));
mock.module(L + "ui/ui.js", () => ({ flashHint: (s: string) => hints.push(s) }));
const world: any = { st: { entities: {} } };
const worldListeners = new Set<() => void>();
mock.module(L + "state.js", () => ({ state: world, onWorldChange: (f: () => void) => { worldListeners.add(f); return () => worldListeners.delete(f); } }));
const draw: any = { quality: "high", shed: 0, eff: 1, applied: { field: false, status: "no-field", strokes: [] } };
mock.module(L + "terrain.js", () => ({ getGrassQuality: () => draw.quality, getGrassShed: () => draw.shed, getGrassDensity: () => draw.eff,
  getGrassApplied: () => draw.applied }));
(globalThis as any).fetch = async () => new Response("null", { status: 404 });
const { paintGround } = await import(L + "edit/groundpanel.js");
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await pause("one macrotask: the defs promise and the paint behind it", 0); };
const mount = async (pal: any) => { reg = { groundPalette: pal }; reports.length = 0; const b = document.createElement("div"); document.body.append(b); paintGround(b); await settle(); return b; };
const PAL = { tints: { meadow: { layer: "#557744" } }, shapes: { hills: 4 }, grassHeight: { meadow: 0.4 }, grassDensity: { normal: 1 }, plantings: { meadow: { args: { kind: "blades" }, blade: true } } };

// a7: a palette without the grass dials says so, rather than throwing inside paint and leaving the section blank
for (const drop of ["grassHeight", "grassDensity"]) {
  const { [drop]: _, ...pal } = PAL as any;
  const b = await mount(pal);
  check(`a7 a palette without ${drop} paints the no-palette line, no throw`, /serves no ground palette/.test(b.textContent ?? "") && !reports.length, JSON.stringify({ text: b.textContent?.slice(0, 80), reports: reports.map((r) => String(r[1])) }));
  b.remove();
}
// a6: grow with no planting to grow never sends a delete (mow is the only delete)
{
  const b = await mount({ ...PAL, plantings: {} }); sent.length = 0;
  const grow = [...b.querySelectorAll("button")].find((x) => /grow/.test(x.textContent ?? "")) as any;
  check("setup: the grow button is painted", !!grow, JSON.stringify({ buttons: [...b.querySelectorAll("button")].map((x) => x.textContent), reports: reports.map((r) => String(r[1])) }));
  grow?.click(); await settle();
  check("a6 grow with no planting sends nothing (never a delete)", !sent.some((r) => r.verb === "delete"), JSON.stringify(sent));
  b.remove();
}
// G2-028: the "you:" line reads what the renderer applied (getGrassApplied), not only the requested factor
{
  world.st = { entities: {}, grass: { kind: "blades", density: 1 } };
  Object.assign(draw, { quality: "low", shed: 1, eff: 0.5 });
  for (const status of ["applied", "unavailable", "partial", "unknown"]) {
    draw.applied = { field: true, status, requested: 0.5, strokes: status === "applied" ? [] : [{ stroke: "stroke 0", ok: false }] };
    const b = await mount(PAL);
    const you = b.querySelector(".state-you")?.textContent ?? "";
    if (status === "applied") check("G2-028 control: an applied ×0.5 reads as drawing ×0.5", /drawing ×0\.5/.test(you), you);
    else if (status === "unavailable") check("G2-028 an unapplied ×0.5 does not claim to draw ×0.5, and says so", !/drawing ×0\.5/.test(you) && /×0\.5, but the grass isn't drawing at that density/.test(you), you);
    // partial: some strokes took it; unknown: the field can't say. Neither is "isn't drawing at that density"
    else check(`G2-028 ${status}: its own words`, /×0\.5/.test(you) && (status === "partial" ? /applied to some grass patches only/ : /actual density unavailable/).test(you) && !/isn't drawing/.test(you), you);
    b.remove();
  }
  // bot 30: a partial field's other strokes may hold a dial whose count didn't match, so nothing says what they draw
  {
    draw.applied = { field: true, status: "partial", requested: 0.5, strokes: [{ stroke: "stroke 0", ok: true }, { stroke: "stroke 1", ok: false }] };
    const b = await mount(PAL);
    const you = b.querySelector(".state-you")?.textContent ?? "";
    check("bot 30 partial: some grass patches only, not 'full density'", /grass density set to ×0\.5 \(applied to some grass patches only\)/.test(you) && !/full density|as built/.test(you), you);
    b.remove();
  }
  // bot 29: grass in the world but no field built yet (a grow in flight): it says so, not "drawing ×0.5"
  {
    draw.applied = { field: false, status: "no-field", requested: 0.5, strokes: [] };
    const b = await mount(PAL);
    const you = b.querySelector(".state-you")?.textContent ?? "";
    check("bot 29 no field yet: set to ×0.5, grass isn't built yet, not 'drawing'", /grass density set to ×0\.5 \(grass isn't built yet\)/.test(you) && !/drawing/.test(you), you);
    b.remove();
  }
  Object.assign(draw, { quality: "high", shed: 0, eff: 1, applied: { field: false, status: "no-field", strokes: [] } });
  world.st = { entities: {} };
}
// control: the real palette grows a grass set
{
  const b = await mount(PAL); sent.length = 0;
  ([...b.querySelectorAll("button")].find((x) => /grow/.test(x.textContent ?? "")) as any)?.click(); await settle();
  check("control: grow with a planting sends set @world grass", sent.length === 1 && sent[0].verb === "set" && sent[0].args.component === "grass", JSON.stringify(sent));
  b.remove();
}
// the "world:" line says what the world has, above the composer's dials, and follows the log
{
  const pal = { ...PAL, plantings: { ...PAL.plantings, tufts: { args: { species: "galleta_dry" } } } };
  world.st = { entities: {} };
  const b = await mount(pal);
  const line = () => b.querySelector(".ground-now .state-world")?.textContent ?? "";
  const change = (grass: any) => { world.st = { ...world.st, grass }; for (const f of worldListeners) f(); return line(); };
  check("GN1 an empty world: \"world: no grass\"", /^world: no grass$/.test(line()), line());
  const tufts = change({ species: "galleta_dry", width: 40, depth: 40, center: [0, 0], height: 0.42, density: 0.5 });
  check("GN2 a planting reads by the palette's name for its species, with its numbers", /^world: tufts \(galleta_dry\) · density 0\.5 · height 0\.42$/.test(tufts), tufts);
  const meadow = change({ species: "grass", width: 40, depth: 40, center: [0, 0], height: 0.6, density: 0.8 });
  check("GN3 the line follows a new planting", /^world: grass · density 0\.8 · height 0\.6$/.test(meadow), meadow);
  let n = 0; const mo = new MutationObserver((l) => { n += l.length; }); mo.observe(b, { childList: true, characterData: true, subtree: true });
  for (const f of worldListeners) f();
  await settle(); mo.disconnect();
  check("GN4 a change to the log that leaves the grass alone leaves the line untouched (no DOM mutation: in VR the panel re-rasterises on each)", n === 0, `${n} mutations`);
  const you = () => { const y = b.querySelector(".ground-now .state-you") as HTMLElement | null; return y && !y.hidden ? y.textContent ?? "" : null; };
  Object.assign(draw, { quality: "full", shed: 1, eff: 1 }); for (const f of busOn.get("grass-budget") ?? []) f();
  const full = you();
  Object.assign(draw, { quality: "low", shed: 1, eff: 0.5, applied: { field: true, status: "applied", strokes: [] } }); for (const f of busOn.get("grass-budget") ?? []) f();
  const low = you();
  Object.assign(draw, { quality: "off", eff: 0 }); for (const f of busOn.get("grass-budget") ?? []) f();
  const off = you();
  check("GN5 as the grass budget changes, \"you:\" is absent while this client draws all the world has, names your grass⚙ when it caps it, and says when it draws none",
    full === null && /^you: drawing ×0\.5 of it \(your grass⚙ low\)$/.test(low ?? "") && /^you: no grass drawn/.test(off ?? ""), JSON.stringify({ full, low, off }));
  const mown = change(null);
  check("GN6 a mow (grass null) reads \"world: no grass\", and \"you:\" goes", /^world: no grass$/.test(mown) && you() === null, JSON.stringify({ mown, you: you() }));
  Object.assign(draw, { quality: "high", shed: 0, eff: 1, applied: { field: false, status: "no-field", strokes: [] } });
  world.st = { entities: {} };
  b.remove();
}
S.done();

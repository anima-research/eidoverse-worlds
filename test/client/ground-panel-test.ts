// groundpanel-test — the 🌿 ground panel under happy-dom with its writes, defs and world mocked (333-cm bugs a6, a7).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/ground-panel-test.ts
// Mutations (must go red): in client/lib/edit/ground-panel.js drop grassHeight/grassDensity from the palette guard; send
// ground('grass', grassArgs(...)) without checking it for null.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { suite } from "../gate/suite.ts";
import { pause } from "../gate/wait.ts";
GlobalRegistrator.register({ width: 800, height: 600 });
(globalThis as any).Option ??= function (text = "", value?: string, defSel = false, sel = false) {   // happy-dom has no Option constructor (rows.js selectRow)
  const o = document.createElement("option"); o.text = text; o.value = value ?? text; o.defaultSelected = defSel; o.selected = sel; return o; };
import { mock } from "bun:test";
import { readFileSync } from "node:fs";
const S = suite("groundpanel");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const L = "../../client/lib/";
const sent: any[] = [], hints: string[] = [], reports: any[] = [];
let reg: any = {};
const busOn = new Map<string, Set<() => void>>();
mock.module(L + "base.js", () => ({ bus: { on(e: string, f: () => void) { (busOn.get(e) ?? busOn.set(e, new Set()).get(e)!).add(f); return () => busOn.get(e)!.delete(f); }, emit(e: string) { for (const f of busOn.get(e) ?? []) f(); } }, report: (...a: any[]) => reports.push(a), CONFIG: { world: "w" } }));
mock.module(L + "world.js", () => ({ currentTerrainArgs: () => null, terrainEditBase: () => null, noteTerrainSent: (x: any) => x }));
mock.module(L + "defs.js", () => ({ defsRegistry: async () => reg }));
// a write as the server orders it: the log entry (the echo) reaches the writer before the reply, so an accepted grass write is
// in the world when its reply resolves. `hold` keeps the next write in flight until it resolves; `normalize` stands for
// the authority rewriting a grass bag.
let reply: any = { ok: true }, hold: Promise<unknown> | null = null, normalize: ((g: any) => any) | null = null;
mock.module(L + "edit/writes.js", () => ({ send: async (r: any) => {
  sent.push(r);
  if (hold) { const h = hold; hold = null; await h; }
  const answer = reply;
  if (answer.ok && r.args?.component === "grass") {
    const { grass: _, ...rest } = world.st;
    world.st = r.verb === "delete" ? rest : { ...rest, grass: normalize ? normalize(r.args.value) : r.args.value };
    worldChanged();
  }
  return answer;
} }));
mock.module(L + "ui/ui.js", () => ({ flashHint: (s: string) => hints.push(s) }));
const world: any = { st: { entities: {} } };
const worldCbs = new Set<() => void>();
const worldChanged = () => { for (const f of [...worldCbs]) f(); };
mock.module(L + "state.js", () => ({ state: world, onWorldChange: (f: () => void) => { worldCbs.add(f); return () => worldCbs.delete(f); } }));
const draw: any = { quality: "high", shed: 0, eff: 1, applied: { field: false, status: "no-field", strokes: [] } };
mock.module(L + "terrain.js", () => ({ getGrassQuality: () => draw.quality, getGrassShed: () => draw.shed, getGrassDensity: () => draw.eff,
  getGrassApplied: () => draw.applied }));
(globalThis as any).fetch = async () => new Response("null", { status: 404 });
const { paintGround } = await import(L + "edit/ground-panel.js");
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
  const grow = [...b.querySelectorAll("button")].find((x) => /grow/i.test(x.textContent ?? "")) as any;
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
  ([...b.querySelectorAll("button")].find((x) => /grow/i.test(x.textContent ?? "")) as any)?.click(); await settle();
  check("control: grow with a planting sends set @world grass", sent.length === 1 && sent[0].verb === "set" && sent[0].args.component === "grass", JSON.stringify(sent));
  b.remove();
}
// the "world:" line says what the world has, above the composer's dials, and follows the log
{
  const pal = { ...PAL, plantings: { ...PAL.plantings, tufts: { args: { species: "galleta_dry" } } } };
  world.st = { entities: {} };
  const b = await mount(pal);
  const line = () => b.querySelector(".ground-now .state-world")?.textContent ?? "";
  const change = (grass: any) => { world.st = { ...world.st, grass }; for (const f of worldCbs) f(); return line(); };
  check("GN1 an empty world: \"world: no grass\"", /^world: no grass$/.test(line()), line());
  const tufts = change({ species: "galleta_dry", width: 40, depth: 40, center: [0, 0], height: 0.42, density: 0.5 });
  check("GN2 a planting reads by the palette's name for its species, with its numbers", /^world: tufts \(galleta_dry\) · density 0\.5 · height 0\.42$/.test(tufts), tufts);
  const meadow = change({ species: "grass", width: 40, depth: 40, center: [0, 0], height: 0.6, density: 0.8 });
  check("GN3 the line follows a new planting", /^world: grass · density 0\.8 · height 0\.6$/.test(meadow), meadow);
  let n = 0; const mo = new MutationObserver((l) => { n += l.length; }); mo.observe(b, { childList: true, characterData: true, subtree: true });
  for (const f of worldCbs) f();
  await settle(); mo.disconnect();
  check("GN4 a change to the log that leaves the grass alone leaves the line untouched (no DOM mutation: in VR the panel re-rasterises on each)", n === 0, `${n} mutations`);
  const you = () => { const y = b.querySelector(".ground-now .state-you") as HTMLElement | null; return y && !y.hidden ? y.textContent ?? "" : null; };
  Object.assign(draw, { quality: "full", shed: 1, eff: 1 }); for (const f of busOn.get("grass-budget") ?? []) f();
  const full = you();
  Object.assign(draw, { quality: "low", shed: 1, eff: 0.5, applied: { field: true, status: "applied", strokes: [] } }); for (const f of busOn.get("grass-budget") ?? []) f();
  const low = you();
  Object.assign(draw, { quality: "off", eff: 0 }); for (const f of busOn.get("grass-budget") ?? []) f();
  const off = you();
  check("GN5 as the grass budget changes, \"you:\" is absent while this client draws all the world has, names your grass setting when it caps it, and says when it draws none",
    full === null && /^you: drawing ×0\.5 of it \(your grass setting low\)$/.test(low ?? "") && /^you: no grass drawn/.test(off ?? ""), JSON.stringify({ full, low, off }));
  const mown = change(null);
  check("GN6 a mow (grass null) reads \"world: no grass\", and \"you:\" goes", /^world: no grass$/.test(mown) && you() === null, JSON.stringify({ mown, you: you() }));
  Object.assign(draw, { quality: "high", shed: 0, eff: 1, applied: { field: false, status: "no-field", strokes: [] } });
  world.st = { entities: {} };
  b.remove();
}
// G2-023: the grass pickers follow the world's planting. They recommit at once while the world grows a planting the
// palette names, seeded from it (groundChoice), and re-seed only when the world's grass itself changes
{
  const PAL2 = { tints: { meadow: { layer: "#557744", grass: "#88aa55" }, dusk: { layer: "#445566", grass: "#556677" } }, shapes: { hills: 4 },
    grassHeight: { meadow: 0.4, tall: 0.8 }, grassDensity: { normal: 1, thick: 2 },
    plantings: { meadow: { args: { kind: "blades" }, blade: true, tint: "grass" }, corn: { args: { species: "corn" } } } };
  const pick = (b: any, label: string, value: string) => { const row = [...b.querySelectorAll(".row")].find((r: any) => (r.querySelector(".nm")?.textContent ?? "").toLowerCase() === label.toLowerCase()) as any;
    const sel = row?.querySelector("select"); if (sel) { sel.value = value; sel.onchange?.(); } return !!sel; };
  const button = (b: any, re: RegExp) => ([...b.querySelectorAll("button")].find((x: any) => new RegExp(re.source, re.flags.includes("i") ? re.flags : re.flags + "i").test(x.textContent ?? "")) as any);
  const grassSends = () => sent.filter((r) => r.verb === "set" && r.args.component === "grass").map((r) => r.args.value);
  const CORN = { species: "corn", density: 2 };
  const fresh = async (grass: any) => { world.st = { entities: {}, ...(grass ? { grass } : {}) }; worldCbs.clear(); const b = await mount(PAL2); sent.length = 0; return b; };

  let b = await fresh(CORN);
  const shown = (label: string) => ([...b.querySelectorAll(".row")].find((r: any) => (r.querySelector(".nm")?.textContent ?? "").toLowerCase() === label.toLowerCase()) as any)?.querySelector("select")?.value;
  check("G2-023 the pickers show the world's planting and density (corn, thick), not the panel's defaults", shown("plant") === "corn" && shown("grass") === "thick",
    JSON.stringify({ plant: shown("plant"), grass: shown("grass") }));
  pick(b, "tint", "dusk"); await settle();
  check("G2-023 a tint pick on a world growing thick corn changes the ground's tint and leaves the corn alone (never the default meadow)",
    grassSends().length === 0 && sent.some((r) => r.args.component === "terrain"), JSON.stringify(sent));
  sent.length = 0;
  pick(b, "grass", "normal"); await settle();
  check("G2-023 a density pick on that world regrows corn at the new density", grassSends().length === 1 && grassSends()[0].species === "corn" && grassSends()[0].density === 1, JSON.stringify(sent));
  b.remove();

  b = await fresh(null);
  let release!: () => void; hold = new Promise<void>((r) => { release = r; });
  button(b, /grow/)?.click(); await settle();
  worldChanged();   // an unrelated change lands while the grow is in flight: the world still has no grass
  pick(b, "grass", "thick"); await settle();
  release(); await settle(); await settle();
  check("G2-023 guard: a grow here survives an unrelated world change while it is in flight (the density pick regrows after it)",
    grassSends().length === 2 && grassSends()[1].density === 2, JSON.stringify(sent));
  b.remove();

  b = await fresh(CORN);
  hold = new Promise<void>((r) => { release = r; });
  button(b, /mow/)?.click(); await settle();
  worldChanged();   // the world still shows the corn: the mow is in flight
  pick(b, "grass", "normal"); await settle();
  release(); await settle(); await settle();
  check("G2-023 guard: a mow here survives an unrelated world change while it is in flight (the pick waits for grow)",
    grassSends().length === 0 && sent.some((r) => r.verb === "delete"), JSON.stringify(sent));
  b.remove();

  b = await fresh(CORN);
  world.st = { entities: {} }; worldChanged();   // someone else mowed
  pick(b, "grass", "thick"); await settle();
  check("G2-023 guard: once the world's grass is mown elsewhere, a pick waits for grow", grassSends().length === 0, JSON.stringify(sent));
  b.remove();

  b = await fresh({ species: "corn", density: 2, width: 200, depth: 200, color: "#ff00ff" });
  pick(b, "grass", "normal"); await settle();
  const g1 = grassSends()[0] ?? {};
  check("G2-023 guard: a density pick on corn with its own dials (200×200, magenta) changes only the density",
    grassSends().length === 1 && g1.species === "corn" && g1.density === 1 && g1.width === 200 && g1.depth === 200 && g1.color === "#ff00ff", JSON.stringify(sent));
  b.remove();

  b = await fresh({ kind: "blades", height: 0.8, density: 1, width: 150, depth: 120 });
  pick(b, "tint", "dusk"); await settle();
  const g2 = grassSends()[0] ?? {};
  check("G2-023 guard: a tint pick on blade grass changes only its colour (its height and extent stay)",
    grassSends().length === 1 && g2.color === "#556677" && g2.height === 0.8 && g2.width === 150 && g2.depth === 120 && g2.density === 1, JSON.stringify(sent));
  b.remove();

  // two picks before the world confirms the first: the second builds on the first (it was sent), not on the world's older bag
  b = await fresh({ kind: "blades", height: 0.4, density: 1, width: 150 });
  hold = new Promise<void>((r) => { release = r; });
  pick(b, "grass", "thick"); await settle();
  pick(b, "tint", "dusk"); await settle();
  release(); await settle(); await settle();
  const two = grassSends();
  check("G2-023 a density pick then a tint pick while the first is in flight: the tint is sent with density 2 (the first pick isn't lost)",
    two.length === 2 && two[1].density === 2 && two[1].color === "#556677" && two[1].width === 150, JSON.stringify(two));
  pick(b, "height", "tall"); await settle();
  const three = grassSends()[2] ?? {};
  check("G2-023 …and a third pick after both keeps both",
    three.height === 0.8 && three.density === 2 && three.color === "#556677", JSON.stringify(grassSends()));
  world.st = { entities: {}, grass: { kind: "blades", height: 0.4, density: 1, width: 60 } }; worldChanged();   // someone else regrows
  sent.length = 0;
  pick(b, "grass", "thick"); await settle();
  const after = grassSends()[0] ?? {};
  check("G2-023 …and a change that isn't ours drops what was in flight: the next pick builds on the world's grass",
    after.width === 60 && after.density === 2 && after.color === undefined, JSON.stringify(grassSends()));
  b.remove();

  b = await fresh({ species: "moss", density: 1 });
  pick(b, "grass", "thick"); await settle();
  check("G2-023 guard: grass the palette doesn't name is never replaced by a pick (it waits for grow)", grassSends().length === 0, JSON.stringify(sent));
  b.remove();
  world.st = { entities: {} };
}
// review of #440, on the shipped palette (defs/ground/_palette.json)
const REAL = JSON.parse(readFileSync(new URL("../../defs/ground/_palette.json", import.meta.url), "utf8"));
const shownR = (b: any, label: string) => ([...b.querySelectorAll(".row")].find((r: any) => (r.querySelector(".nm")?.textContent ?? "").toLowerCase() === label.toLowerCase()) as any)?.querySelector("select")?.value;
const pickR = (b: any, label: string, value: string) => { const sel = ([...b.querySelectorAll(".row")].find((r: any) => (r.querySelector(".nm")?.textContent ?? "").toLowerCase() === label.toLowerCase()) as any)?.querySelector("select");
  if (!sel) throw new Error(`no ${label} picker`); sel.value = value; sel.onchange(); };
const grassOut = () => sent.filter((r) => r.verb === "set" && r.args.component === "grass").map((r) => r.args.value);
const openR = async (grass: any) => { world.st = { entities: {}, grass }; worldCbs.clear(); reply = { ok: true }; const b = await mount(REAL); sent.length = 0; return b; };
const MEADOW = { species: "grass", width: 90, depth: 80, center: [0, 0], height: 0.42, density: 1 };
{ // #440 1: the tint picker seeds from a blade planting's grass colour
  const b = await openR({ ...MEADOW, color: "straw" });
  check("#440 1: on meadow grass coloured straw, the tint picker shows arid (the tint whose grass colour that is)", shownR(b, "tint") === "arid", shownR(b, "tint"));
  b.remove(); world.st = { entities: {} }; }
{ // #440 7: a tint whose grass colour is none takes the old colour off
  const b = await openR({ ...MEADOW, color: "straw" });
  pickR(b, "tint", "meadow"); await settle();
  const back = grassOut()[0] ?? {};
  check("#440 7: picking the meadow tint (its grass colour is none) on straw grass takes the straw off and keeps the rest",
    grassOut().length === 1 && !("color" in back) && back.species === "grass" && back.density === 1 && back.width === 90, JSON.stringify(grassOut()));
  b.remove(); world.st = { entities: {} }; }
{ // #440 6: a plant pick plants the new planting whole
  const b = await openR({ preset: "mojave", width: 90, depth: 80, center: [0, 0], density: 1 });
  pickR(b, "plant", "meadow"); await settle();
  const planted = grassOut()[0] ?? {};
  check("#440 6: a meadow pick on a Mojave field plants meadow, with no preset left in the bag",
    grassOut().length === 1 && planted.species === "grass" && !("preset" in planted), JSON.stringify(grassOut()));
  b.remove(); world.st = { entities: {} }; }
{ // #440 2: a pick the world refuses leaves nothing behind
  const b = await openR({ ...MEADOW });
  reply = { ok: false, refused: { code: "denied", reason: "no" } };
  pickR(b, "grass", "lush"); await settle();
  reply = { ok: true };
  pickR(b, "tint", "arid"); await settle();
  const after = grassOut()[1] ?? {};
  check("#440 2: a refused density pick leaves nothing behind: the next pick builds on the world's grass (density 1, straw)",
    grassOut().length === 2 && after.density === 1 && after.color === "straw", JSON.stringify(grassOut()));
  b.remove(); world.st = { entities: {} }; }
// #440 round 2, on the shipped palette: one grass write in flight; a refusal puts the pickers back to the world's grass
const held = () => { let release!: () => void; hold = new Promise<void>((r) => { release = r; }); return () => release(); };
{ // bot 4: a pick made while a refused write is in flight is not sent on its back
  const b = await openR({ ...MEADOW });
  const release = held();
  reply = { ok: false, refused: { code: "denied", reason: "no" } };
  pickR(b, "grass", "lush"); await settle();
  pickR(b, "tint", "arid"); await settle();
  release(); await settle(); await settle();
  reply = { ok: true };
  check("#440 r2 4: when the write in flight is refused, the pick made during it isn't sent with the refused density, and the pickers show the world again",
    grassOut().length === 1 && shownR(b, "grass") === "normal" && shownR(b, "tint") === "meadow", JSON.stringify({ out: grassOut(), grass: shownR(b, "grass"), tint: shownR(b, "tint") }));
  b.remove(); world.st = { entities: {} }; }
{ // bot 6: an earlier write's echo doesn't move the pickers while a later pick is still to be written
  const b = await openR({ ...MEADOW });
  const release = held();
  pickR(b, "grass", "lush"); await settle();
  pickR(b, "tint", "arid"); await settle();
  const release2 = held();
  release(); await settle(); await settle();
  const mid = shownR(b, "tint");
  release2(); await settle(); await settle();
  check("#440 r2 6: while the second write is in flight, the first one's echo leaves the tint picker on arid",
    mid === "arid" && grassOut().length === 2 && grassOut()[1].color === "straw" && grassOut()[1].density === 1.4, JSON.stringify({ mid, out: grassOut() }));
  b.remove(); world.st = { entities: {} }; }
{ // bot 7: a refused density pick doesn't come back inside a later plant pick
  const b = await openR({ ...MEADOW });
  reply = { ok: false, refused: { code: "denied", reason: "no" } };
  pickR(b, "grass", "lush"); await settle(); await settle();
  reply = { ok: true };
  pickR(b, "plant", "corn field"); await settle(); await settle();
  const corn = grassOut()[1] ?? {};
  check("#440 r2 7: after a refused density pick the picker shows the world's density again, and a plant pick uses it",
    shownR(b, "grass") === "normal" && corn.species === "corn" && corn.density === 1, JSON.stringify(grassOut()));
  b.remove(); world.st = { entities: {} }; }
{ // bot 8: a refused mow leaves the grass the pickers' to edit
  const b = await openR({ species: "corn", width: 40, depth: 30, center: [0, 0], density: 1 });
  reply = { ok: false, refused: { code: "denied", reason: "no" } };
  ([...b.querySelectorAll("button")].find((x: any) => /mow/i.test(x.textContent ?? "")) as any).click(); await settle(); await settle();
  reply = { ok: true };
  pickR(b, "grass", "lush"); await settle(); await settle();
  check("#440 r2 8: a refused mow leaves the corn growing, and a density pick still edits it",
    grassOut().length === 1 && grassOut()[0].species === "corn" && grassOut()[0].density === 1.4, JSON.stringify(sent));
  b.remove(); world.st = { entities: {} }; }
{ // bot 9: grass whose colour no tint names leaves the tint picker empty, not on an earlier world's tint
  let b = await openR({ ...MEADOW, color: "straw" });
  const before = shownR(b, "tint");
  b.remove();
  b = await openR({ species: "galleta_dry", width: 80, depth: 70, center: [0, 0], height: 0.42, density: 1 });
  check("#440 r2 9: on uncoloured tufts (no tint has a null tufts colour) the tint picker shows no tint, not arid from before",
    before === "arid" && shownR(b, "plant") === "tufts" && shownR(b, "tint") === "", JSON.stringify({ before, now: shownR(b, "tint") }));
  b.remove(); world.st = { entities: {} }; }
{ // bot 15: an echo the authority rewrote is the base for the next pick (no matching of sent bags against echoes)
  const b = await openR({ ...MEADOW });
  normalize = (g) => ({ ...g, spelled: "flora" });
  const release = held();
  pickR(b, "grass", "lush"); await settle();
  pickR(b, "tint", "arid"); await settle();
  release(); await settle(); await settle(); await settle();
  pickR(b, "height", "tall"); await settle(); await settle();
  normalize = null;
  const last = grassOut().at(-1) ?? {};
  check("#440 r2 15: with the authority rewriting each grass write, two picks made during one write and a third after keep all three",
    last.spelled === "flora" && last.density === 1.4 && last.color === "straw" && last.height === 0.7, JSON.stringify(grassOut()));
  b.remove(); world.st = { entities: {} }; }
S.done();

// A structure's anchor model is not support for an agent's body — tested headless.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/mcpl/agent-ground-anchor-test.ts
//
// A `structure` entity's model is only its anchor: the browser fits it no collider (client/lib/realize/models_field.js
// collisionOwnedElsewhere; test/client/models-field-test.ts §8), and the agent's syncSupport (mcpl/agent-ground.ts) must
// register no support for it either. Drives the agent's own syncSupport and comp event, geometry stubbed.

import { noWorldUrl } from "../harness/no-world.ts";
import { WorldAgent } from "../../mcpl/agent.ts";
import { supportHolders, supportShape } from "../../mcpl/physics.ts";
import { tryUntil } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
// registration is detached and waits for the sim to load (seconds, the first time): wait for the box itself
const registered = async (bid: string) => !!(await tryUntil(`support ${bid}`, () => supportHolders()[bid], { ms: 15000 }));
// a refusal or a drop has nothing to wait for: a plain crate synced after it takes the same detached path (one
// `await loadSim()`, resumed in call order), so once its box lands any registration or removal issued before it has
// landed too (false if it never does: the row goes red, not vacuously green)
let sentinels = 0;
const settled = async () => {
  const id = `sentinel${++sentinels}`;
  ag.entities.set(id, { id, model: "crate.glb", pos: [100 + 10 * sentinels, 0, 0], yaw: 0, actor: "x" });
  await ag.ground.syncSupport(id);
  return registered(`anchor/${id}`);
};

const { check, done } = suite("agent-ground-anchor");

const ag: any = new WorldAgent({ url: noWorldUrl(), name: "anchor-bot", world: "anchor" });
const crateGeom = { bbox: { min: [-1.25, 0, -0.75], max: [1.25, 2, 0.75], size: [2.5, 2, 1.5] }, topSurfaces: [] };
// rug.glb: floor-shaped with a lying box top, so it takes the grid path; `onFit` runs when the fit reads the grid (in flight)
let onFit: (() => void) | null = null;
const rugTop = new Proxy({ version: 1, n: 24, minXZ: [-1.25, -0.75], sizeXZ: [2.5, 1.5], lie: 0.2, certSpread: 0.02, cells: Array(24 * 24).fill(0.3) },
  { get(t: any, k) { if (k === "version" && onFit) { const f = onFit; onFit = null; f(); } return t[k]; } });
const rugGeom = { bbox: { min: [-1.25, 0, -0.75], max: [1.25, 0.3, 0.75], size: [2.5, 0.3, 1.5] }, topSurfaces: [], lie: 0.2, topGrid: rugTop };
// badrug.glb: the same rug, its grid one the fitter refuses (a version it doesn't read)
const badRugGeom = { ...rugGeom, topGrid: { version: 2, n: 24, minXZ: [-1.25, -0.75], sizeXZ: [2.5, 1.5], lie: 0.2, certSpread: 0.02, cells: Array(24 * 24).fill(0.3) } };
// held.glb: its geometry answers only when the row releases it; flaky.glb: answers until `flaky` is set, then fails
// every held read is kept and released together: a second read of held.glb must not strand the first
const held: (() => void)[] = []; let flaky = false;
// slowfail.glb: its first read is held and then fails; any read asked while that one is held answers at once
const slowFail: (() => void)[] = [];
let movingDown = false;
// nullheld.glb: no geometry, answered only when the row lets go (so a respawn's own sync can't drop before overtaken runs)
const nullHeld: (() => void)[] = [];   // moving.glb: answers until it is set, then fails (as flaky.glb, for the placement rows)
// hall.glb: room-scale (5×3×5 m) with no top surface filled enough to stand on: the summary has no deck to register
const hallGeom = { bbox: { min: [-2.5, 0, -2.5], max: [2.5, 3, 2.5], size: [5, 3, 5] }, topSurfaces: [] };
ag.ground.geomFor = async (lib: string) => lib === "nullheld.glb" ? new Promise((r) => { nullHeld.push(() => r(null)); }) : lib === "hall.glb" ? hallGeom : lib === "moving.glb" ? (movingDown ? null : crateGeom) : lib === "rug.glb" ? rugGeom : lib === "badrug.glb" ? badRugGeom
  : lib === "held.glb" ? new Promise((r) => { held.push(() => r(crateGeom)); }) : lib === "flaky.glb" ? (flaky ? null : crateGeom)
  : lib === "nogeom.glb" ? null : lib === "slowfail.glb" ? (slowFail.length ? crateGeom : new Promise((r) => { slowFail.push(() => r(null)); })) : crateGeom;
// no model's bytes are served here (noWorldUrl answers 404): the summary path, at once rather than after a round trip
const meshAsked: string[] = [], geomAsked: string[] = [];
ag.ground.meshFor = async (lib: string) => { meshAsked.push(lib); return null; };
{ const geom = ag.ground.geomFor; ag.ground.geomFor = (lib: string) => { geomAsked.push(lib); return geom(lib); }; }
const becomeAnchor = (id: string) => {
  ag.entities.get(id).structure = { levels: [{ y: 0, tiles: [[0, 0]] }] };
  ag.onThingChange({ id, what: "comp", comp: "structure" }, null, true, "x", Date.now());
};
console.log("an agent's support for a structure's anchor:");

// #347 bot 2 (first, while the sim is still loading, so each grid fit waits there: `overlapped` checks it did): a later sync of the same thing
// reuses its bid, so a reservation is told apart by more than the bid. Each rug is resized (scale3, its lie under the
// uneven line) once its grid fit is waiting, and the second sync registers a plain box under the same bid.
const resizedWhileFitting = async (id: string, model: string, x: number) => {
  ag.entities.set(id, { id, model, pos: [x, 0, 0], yaw: 0, actor: "x" });
  let oldDone = false;
  const old = ag.ground.syncSupport(id).then(() => { oldDone = true; });
  // microtasks only, from here to the second sync's end: the sim's load (file reads) can't land in between
  for (let n = 0; n < 1000 && !ag.ground.supportIds.has(id); n++) await null;
  const reserved = ag.ground.supportIds.has(id);
  ag.entities.get(id).scale3 = [1, 0.4, 1];
  await ag.ground.syncSupport(id);
  const overlapped = reserved && !oldDone;   // the later sync finished while the old fit still waited
  await old;
  return overlapped;
};
const [badOverlap, goodOverlap] = await Promise.all([resizedWhileFitting("bad", "badrug.glb", 190), resizedWhileFitting("good", "rug.glb", 210)]);
const ids = () => JSON.stringify({ holders: Object.keys(supportHolders()), supportIds: [...ag.ground.supportIds] });
check("a refused grid fit overtaken by a resize leaves the newer box registered and tracked (no ghost)",
  badOverlap && await settled() && !!supportHolders()["anchor/bad"] && !!ag.ground.supportIds.get("bad")?.includes("anchor/bad"), ids());
check("a grid fit that landed, overtaken by a resize, doesn't take out the newer box under its bid",
  goodOverlap && await settled() && !!supportHolders()["anchor/good"] && supportShape("anchor/good") !== "grid" && !!ag.ground.supportIds.get("good")?.includes("anchor/good"), ids());

// a plain crate is a 2 m deck (the control: the stub and the registry work, and the box is a real one to stand on)
ag.entities.set("crate", { id: "crate", model: "crate.glb", pos: [10, 0, 0], yaw: 0, actor: "x" });
await ag.ground.syncSupport("crate");
const C: any = await import("../../client/lib/colliders.js");   // after the agent has loaded physics (its core shim)
const deck = (x: number) => C.surfaceUnder(x, 0, () => 0);
check("(control) a plain crate registers support: a box whose top stands 2 m up", await registered("anchor/crate") && deck(10).onto != null && Math.abs(deck(10).y - 2) < 1e-6,
  JSON.stringify({ holders: Object.keys(supportHolders()), on: deck(10) }));

// the same model carrying a structure is only an anchor
ag.entities.set("cabin", { id: "cabin", model: "crate.glb", pos: [30, 0, 0], yaw: 0, actor: "x", structure: { levels: [{ y: 0, tiles: [[0, 0]] }] } });
await ag.ground.syncSupport("cabin");
check("a structure's anchor registers none", await settled() && !supportHolders()["anchor/cabin"], JSON.stringify(Object.keys(supportHolders())));
const on = C.surfaceUnder(30, 0, () => 0);
check("…so nothing stands 2 m up at the building's origin", on.onto === null && on.y === 0, JSON.stringify(on));

// a crate that gains a structure after it landed drops the support it had
ag.entities.set("late", { id: "late", model: "crate.glb", pos: [50, 0, 0], yaw: 0, actor: "x" });
await ag.ground.syncSupport("late"); const lateHad = await registered("anchor/late");
ag.entities.get("late").structure = { levels: [{ y: 0, tiles: [[0, 0]] }] };
await ag.ground.syncSupport("late");
check("a crate that becomes a structure's anchor drops its support", lateHad && await settled() && !supportHolders()["anchor/late"], JSON.stringify(Object.keys(supportHolders())));

// the same, through the comp event the agent folds (not a direct syncSupport): a structure set, then removed
ag.entities.set("evt", { id: "evt", model: "crate.glb", pos: [70, 0, 0], yaw: 0, actor: "x" });
await ag.ground.syncSupport("evt"); const evtHad = await registered("anchor/evt");
ag.entities.get("evt").structure = { levels: [{ y: 0, tiles: [[0, 0]] }] };
ag.onThingChange({ id: "evt", what: "comp", comp: "structure" }, null, true, "x", Date.now());
await ag.ground.supportReady();   // the comp event's syncSupport is tracked: wait for it, then settled() for its drop
check("a structure comp event drops the anchor's support", evtHad && await settled() && !supportHolders()["anchor/evt"], JSON.stringify(Object.keys(supportHolders())));
delete ag.entities.get("evt").structure;
ag.onThingChange({ id: "evt", what: "comp", comp: "structure" }, null, true, "x", Date.now());
check("...and removing the structure makes it an ordinary crate again, 2 m up", await registered("anchor/evt") && Math.abs(deck(70).y - 2) < 1e-6, JSON.stringify({ holders: Object.keys(supportHolders()), on: deck(70) }));

// #347 bot 9: the drop before the fetch. With no geometry to be had the sync returns before its re-check, so the
// structure event's only drop is the one issued before it asks
ag.entities.set("nullg", { id: "nullg", model: "flaky.glb", pos: [230, 0, 0], yaw: 0, actor: "x" });
await ag.ground.syncSupport("nullg"); const nullHad = await registered("anchor/nullg");
flaky = true; becomeAnchor("nullg");
await ag.ground.supportReady();
check("a thing that becomes an anchor while its geometry can't be read still drops its support", nullHad && await settled() && !supportHolders()["anchor/nullg"], JSON.stringify(Object.keys(supportHolders())));

// becoming an anchor while its geometry is in flight: the re-check after the fetch refuses it
ag.entities.set("pend", { id: "pend", model: "held.glb", pos: [130, 0, 0], yaw: 0, actor: "x" });
const pending = ag.ground.syncSupport("pend");
const wasHeld = held.length === 1; becomeAnchor("pend"); const reads = held.length; held.splice(0).forEach((r) => r()); await pending;
check("a thing that becomes an anchor while its geometry is in flight registers none, and its event asks no second time", wasHeld && reads === 1 && await settled() && !supportHolders()["anchor/pend"], JSON.stringify(Object.keys(supportHolders())));

// ...and while its grid fit is in flight: the fit that lands is taken back out
ag.entities.set("rug", { id: "rug", model: "rug.glb", pos: [150, 0, 0], yaw: 0, actor: "x" });
await ag.ground.syncSupport("rug");
check("(control) a rug with a lying top registers grid support", await registered("anchor/rug") && supportShape("anchor/rug") === "grid", JSON.stringify(Object.keys(supportHolders())));
ag.entities.set("rug2", { id: "rug2", model: "rug.glb", pos: [170, 0, 0], yaw: 0, actor: "x" });
// (#347 bot 6) the event comes once the fit has landed, its holder added, before the sync resumes from its await
let landedFirst = false; onFit = () => queueMicrotask(() => { landedFirst = !!supportHolders()["anchor/rug2"]; becomeAnchor("rug2"); });
await ag.ground.syncSupport("rug2");
check("a rug that becomes an anchor while its grid fit is in flight keeps none", landedFirst && await settled() && !supportHolders()["anchor/rug2"] && !ag.ground.supportIds.has("rug2"), JSON.stringify(Object.keys(supportHolders())));

// (#347 cold read) a fit in flight overtaken with no drop of its own: the thing vanishes with no "gone" (a rejoin's
// snapshot clears the entities and folds the new cut from an empty view, agent.ts), or it is respawned as a model whose
// geometry can't be read (a new record, as the fold writes one). Only overtaken's own drop takes the landed fit back
// out: the respawn's own sync, which would drop the old model's support too, is held on its read until the row has
// checked (#347 bot 19 on 0c28db5e9: with it answering at once, the row passed with overtaken's drop removed).
for (const [what, id, x, overtake] of [
  ["vanishes without a gone event", "rug3", 250, (id: string) => ag.entities.delete(id)],
  ["is respawned as a model whose geometry can't be read", "rug4", 270, (id: string) => {
    ag.entities.set(id, { ...ag.entities.get(id), model: "nullheld.glb" }); ag.onThingChange({ id, what: "born" }, null, false, "x", Date.now()); }],
] as const) {
  ag.entities.set(id, { id, model: "rug.glb", pos: [x, 0, 0], yaw: 0, actor: "x" });
  let landed = false; onFit = () => queueMicrotask(() => { landed = !!supportHolders()[`anchor/${id}`]; overtake(id); });
  await ag.ground.syncSupport(id);
  const ok = landed && await settled() && !supportHolders()[`anchor/${id}`] && !ag.ground.supportIds.has(id);
  nullHeld.splice(0).forEach((r) => r()); await ag.ground.supportReady();
  check(`a rug whose grid fit is in flight when it ${what} keeps none`, ok, JSON.stringify(Object.keys(supportHolders())));
}

// (#347 bot 1 on 127233507) a re-sync that ends with nothing to fit lets go of the old support: the thing lost its model,
// or its new model can't be read (a rejoin folds every thing as born, and the sweep drops only what the cut lost)
for (const [what, id, x, next] of [
  ["loses its model", "unmodelled", 490, (e: any) => { const { model, ...rest } = e; return rest; }],
  ["is re-born with a model that can't be read", "unreadable", 510, (e: any) => ({ ...e, model: "nogeom.glb" })],
] as const) {
  ag.entities.set(id, { id, model: "crate.glb", pos: [x, 0, 0], yaw: 0, actor: "x" });
  await ag.ground.syncSupport(id); const had = await registered(`anchor/${id}`);
  ag.entities.set(id, next(ag.entities.get(id)));
  ag.onThingChange({ id, what: "born" }, null, false, "x", Date.now()); await ag.ground.supportReady();
  check(`a thing that ${what} lets go of its old support`, had && await settled() && !supportHolders()[`anchor/${id}`] && !ag.ground.supportIds.has(id),
    JSON.stringify(Object.keys(supportHolders())));
}

// ...but a sync whose reads fail after a later sync of the same thing began leaves that later sync's support alone.
// (#347 bot 18 on 0c28db5e9) A guard row, not a scene: the stub answers a second read while the first is held, which
// the real caches don't (geomFor and meshFor share a pending read, so two syncs of one model see the same answer, and
// a failed read is evicted only once it has answered, so a later sync's fresh read resumes after the older one). It
// pins the recorded-fit check against the order the stub forces, should the caches ever let reads differ.
ag.entities.set("raced", { id: "raced", model: "slowfail.glb", pos: [530, 0, 0], yaw: 0, actor: "x" });
const older = ag.ground.syncSupport("raced");
await ag.ground.syncSupport("raced"); const later = await registered("anchor/raced");
slowFail.splice(0).forEach((fail) => fail()); await older;
check("a sync whose reads fail after a later sync of the same thing fitted it leaves that fit alone", later && await settled() && !!supportHolders()["anchor/raced"] && ag.ground.supportIds.has("raced"),
  JSON.stringify(Object.keys(supportHolders())));

// (#347 bot 2 on 0c28db5e9) a thing switched off (componentspec disabled) has no collider in the browser (models_field
// offIn: not loaded, retired): its support goes with it, on the comp event, at birth and while its geometry is in flight,
// and comes back when it is switched on again. (A thing under a carrier rides it and supports nothing here anyway.)
const disable = (id: string, on: boolean) => {
  if (on) ag.entities.get(id).disabled = true; else delete ag.entities.get(id).disabled;
  ag.onThingChange({ id, what: "comp", comp: "disabled" }, null, true, "x", Date.now());
};
ag.entities.set("switch", { id: "switch", model: "crate.glb", pos: [550, 0, 0], yaw: 0, actor: "x" });
await ag.ground.syncSupport("switch"); const switchHad = await registered("anchor/switch");
disable("switch", true); await ag.ground.supportReady();
check("a crate switched off (disabled) lets go of its support", switchHad && await settled() && !supportHolders()["anchor/switch"] && !ag.ground.supportIds.has("switch"),
  JSON.stringify(Object.keys(supportHolders())));
disable("switch", false);
check("...and switched on again it is a crate 2 m up again", await registered("anchor/switch") && Math.abs(deck(550).y - 2) < 1e-6, JSON.stringify(deck(550)));
// born switched off: nothing is fitted, and neither its geometry nor its bytes are asked for (the browser downloads no
// switched-off model). (#379 bot 8) The control is born on: the born event's sync runs and reads both, so a born event
// that synced nothing can't pass the row.
ag.entities.set("bornon", { id: "bornon", model: "bornon.glb", pos: [560, 0, 0], yaw: 0, actor: "x" });
ag.onThingChange({ id: "bornon", what: "born" }, null, false, "x", Date.now()); await ag.ground.supportReady();
check("(control) a crate born on (a join) is read, its geometry and its bytes, and registers its box", geomAsked.includes("bornon.glb") && meshAsked.includes("bornon.glb") && await registered("anchor/bornon"),
  JSON.stringify({ geomAsked: geomAsked.filter((l) => l.startsWith("born")), meshAsked: meshAsked.filter((l) => l.startsWith("born")) }));
ag.entities.set("bornoff", { id: "bornoff", model: "bornoff.glb", pos: [570, 0, 0], yaw: 0, actor: "x", disabled: true });
ag.onThingChange({ id: "bornoff", what: "born" }, null, false, "x", Date.now()); await ag.ground.supportReady();
check("a crate already switched off when it is born (a join) registers none, and asks for neither its geometry nor its bytes",
  !geomAsked.includes("bornoff.glb") && !meshAsked.includes("bornoff.glb") && await settled() && !supportHolders()["anchor/bornoff"] && !ag.ground.supportIds.has("bornoff"),
  JSON.stringify({ geomAsked: geomAsked.filter((l) => l.startsWith("born")), meshAsked: meshAsked.filter((l) => l.startsWith("born")), holders: Object.keys(supportHolders()) }));
ag.entities.set("offpend", { id: "offpend", model: "held.glb", pos: [590, 0, 0], yaw: 0, actor: "x" });
const offPending = ag.ground.syncSupport("offpend");
const offHeld = held.length === 1; ag.entities.get("offpend").disabled = true; held.splice(0).forEach((r) => r()); await offPending;
check("a crate switched off while its geometry is in flight registers none", offHeld && await settled() && !supportHolders()["anchor/offpend"] && !ag.ground.supportIds.has("offpend"),
  JSON.stringify(Object.keys(supportHolders())));

// (#347 bot 6 on 0c28db5e9) a support kept across reads that fail is kept for the same model AT THE SAME PLACE: one
// moved (or resized, or given another collider) while nothing can be read is a ghost floor at its old place, so it goes.
// (#379 bot 6) This stub's geomFor keeps nothing, so moving.glb's second read fails here. The real geomFor keeps a
// summary it once read, so live this is a support fitted from the model's bytes alone (/geom refused it: a 4xx is kept
// as no geometry), whose bytes the mesh cache has since let go (trimMeshCache) and whose next /library read fails.
ag.entities.set("moved", { id: "moved", model: "moving.glb", pos: [610, 0, 0], yaw: 0, actor: "x" });
await ag.ground.syncSupport("moved"); const movedHad = await registered("anchor/moved");
movingDown = true; ag.entities.set("moved", { ...ag.entities.get("moved"), pos: [620, 0, 0] });
ag.onThingChange({ id: "moved", what: "born" }, null, false, "x", Date.now()); await ag.ground.supportReady();
check("a thing re-born somewhere else while its reads fail lets go of the support at its old place", movedHad && await settled() && !supportHolders()["anchor/moved"] && !ag.ground.supportIds.has("moved") && deck(610).onto === null,
  JSON.stringify({ holders: Object.keys(supportHolders()), at: deck(610) }));
// (#347 bot 8 on 0c28db5e9) a position that can't be read keeps the old support only for the model it was fitted for
for (const [what, id, x, model, keeps] of [["(control) the same model", "badpos", 630, "crate.glb", true], ["another model", "badpos2", 650, "rug.glb", false]] as const) {
  ag.entities.set(id, { id, model: "crate.glb", pos: [x, 0, 0], yaw: 0, actor: "x" });
  await ag.ground.syncSupport(id); const had = await registered(`anchor/${id}`);
  ag.entities.set(id, { ...ag.entities.get(id), model, pos: [Number.NaN, 0, 0] });
  ag.onThingChange({ id, what: "born" }, null, false, "x", Date.now()); await ag.ground.supportReady();
  check(`a re-birth as ${what} at a position that can't be read ${keeps ? "keeps" : "lets go of"} the old support`,
    had && await settled() && !!supportHolders()[`anchor/${id}`] === keeps && ag.ground.supportIds.has(id) === keeps, JSON.stringify(Object.keys(supportHolders())));
}

// #17: live changes to the record move an agent's floors with it
const standsAt = (x: number) => Math.abs(deck(x).y - 2) < 1e-6;
ag.entities.set("placed", { id: "placed", model: "crate.glb", pos: [700, 0, 0], yaw: 0, actor: "x" });
await ag.ground.syncSupport("placed"); const placedHad = await registered("anchor/placed") && standsAt(700);
ag.entities.set("placed", { ...ag.entities.get("placed"), pos: [720, 0, 0] });
ag.onThingChange({ id: "placed", what: "pose" }, null, true, "x", Date.now());
const placedThere = !!(await tryUntil("the placed crate holds a body at x 720", () => standsAt(720), { ms: 15000 }));
check("a thing placed elsewhere holds a body up where it now stands, and no longer where it stood", placedHad && placedThere && await settled() && deck(700).onto === null,
  JSON.stringify({ was: deck(700), now: deck(720) }));
ag.entities.set("moving", { id: "moving", model: "crate.glb", pos: [740, 0, 0], yaw: 0, actor: "x" });
await ag.ground.syncSupport("moving"); const movingHad = await registered("anchor/moving");
ag.entities.get("moving").motion = { type: "oscillate", axis: [0, 0, 1], amp: 3, period: 4 };
ag.onThingChange({ id: "moving", what: "comp", comp: "motion" }, null, true, "x", Date.now());
check("a thing given a motion is no floor where it was placed (the browser's collider rides the motion)", movingHad && await settled() && !supportHolders()["anchor/moving"] && deck(740).onto === null,
  JSON.stringify({ holders: Object.keys(supportHolders()), at: deck(740) }));
delete ag.entities.get("moving").motion;
ag.onThingChange({ id: "moving", what: "comp", comp: "motion" }, null, true, "x", Date.now());
check("...and holds a body up again once its motion is taken off", await registered("anchor/moving") && standsAt(740), JSON.stringify(deck(740)));
ag.entities.set("cargo", { id: "cargo", model: "crate.glb", pos: [760, 0, 0], yaw: 0, actor: "x" });
await ag.ground.syncSupport("cargo"); const cargoHad = await registered("anchor/cargo");
ag.mounts.set("cargo", { to: "cart" });
ag.onThingChange({ id: "cargo", what: "parent" }, null, true, "x", Date.now());
check("mounted cargo is no floor at its old place", cargoHad && await settled() && !supportHolders()["anchor/cargo"] && deck(760).onto === null,
  JSON.stringify({ holders: Object.keys(supportHolders()), at: deck(760) }));
ag.mounts.delete("cargo"); ag.entities.set("cargo", { ...ag.entities.get("cargo"), pos: [780, 0, 0] });
ag.onThingChange({ id: "cargo", what: "parent" }, null, true, "x", Date.now());
check("...and set down somewhere else, holds a body up there", await registered("anchor/cargo") && !!(await tryUntil("the cargo holds a body at x 780", () => standsAt(780), { ms: 15000 })) && deck(760).onto === null,
  JSON.stringify({ was: deck(760), now: deck(780) }));
// #17: a body let go of (a drag's end, or a dragger gone quiet) settles only once the floors still being read are in
{
  let began: unknown = null, asked = false, released = false, release: () => void = () => { released = true; };
  const realReady = ag.ground.supportReady, realBody = ag.ensureBody;
  ag.ensureBody = async () => ({ active: false, begin: (o: unknown) => { began = o; }, step: () => null, stop() {} });
  ag.ground.supportReady = () => { asked = true; return released ? Promise.resolve() : new Promise<void>((r) => { release = r; }); };
  let waited = false;
  try {
    const settling = ag.settleFromDrag(null);
    waited = !!(await tryUntil("the settle asks for the floors in flight", () => asked, { ms: 5000 })) && began === null;
    release(); await settling;
  } finally { ag.ground.supportReady = realReady; ag.ensureBody = realBody; }
  check("a body let go of starts to settle only once the floors still being read are in", waited && began !== null, JSON.stringify({ asked, waited, began: !!began }));
}

// (#347 bot 11 on 0c28db5e9) the summary fallback for a room-scale model with no deck registers nothing, and says so
{
  const seams: string[] = []; const realSeam = ag.noteSupportSeam; ag.noteSupportSeam = (id: string, why: string) => { seams.push(`${id}: ${why}`); };
  ag.entities.set("hall", { id: "hall", model: "hall.glb", pos: [670, 0, 0], yaw: 0, actor: "x" });
  await ag.ground.syncSupport("hall"); ag.noteSupportSeam = realSeam;
  check("a room-scale model with no deck to stand on registers none, and declares the abstention", await settled() && !ag.ground.supportIds.has("hall") && seams.some((l) => l.startsWith("hall:")),
    JSON.stringify(seams));
  // (#379 bot 13) ...but one whose collider override is "box" is one box in the browser (colliders.js decide: the
  // override wins over size), so the summary path registers that box and declares no abstention (3 m tall, it is a
  // pillar to stand beside, not on: colliders.js fitSupportBox's rule, decide()'s for any box)
  seams.length = 0; ag.noteSupportSeam = (id: string, why: string) => { seams.push(`${id}: ${why}`); };
  ag.entities.set("boxhall", { id: "boxhall", model: "hall.glb", pos: [690, 0, 0], yaw: 0, actor: "x", collide: "box" });
  await ag.ground.syncSupport("boxhall"); ag.noteSupportSeam = realSeam;
  check("a room-scale model with collider.shape box registers its box, as the browser fits it", await registered("anchor/boxhall") && supportShape("anchor/boxhall") !== "grid" && !seams.some((l) => l.startsWith("boxhall:")),
    JSON.stringify({ seams, shape: supportShape("anchor/boxhall") }));
  // ...and so is a floor-shaped one whose top lies (a rug): the override wins over the lie too, so a box, not its grid
  ag.entities.set("boxrug", { id: "boxrug", model: "rug.glb", pos: [710, 0, 0], yaw: 0, actor: "x", collide: "box" });
  await ag.ground.syncSupport("boxrug");
  check("a rug with collider.shape box registers its box, not its grid", await registered("anchor/boxrug") && supportShape("anchor/boxrug") !== "grid" && Math.abs(deck(710).y - 0.3) < 1e-6,
    JSON.stringify({ shape: supportShape("anchor/boxrug"), on: deck(710) }));
}

// (#347 reader) an anchor still reads its model's own description: its places (the model's `building` extras, read
// with its bytes by meshFor, the only reader), though it stands on nothing, and inside its tracked sync, so they're
// known once supportReady returns. The two-storey fixture declares an arrival `outside`, listed as the place
// `entrance`; no other thing here has loaded the model first.
{
  const { buildGlb, boxes, building } = await import("../fixtures/two-storey-fixture.ts");
  const glb = await buildGlb(boxes, { building });
  // tower-held.glb answers only once the row lets go; tower-404.glb answers 404 the first time, then the model
  const heldTower: (() => void)[] = []; let asked404 = 0, askedHeld = 0, flipDown = false;
  const lib = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(r) {
    const p = new URL(r.url).pathname;
    if (p === "/library/fixtures/tower.glb") return new Response(glb);
    if (p === "/library/fixtures/tower-held.glb") { askedHeld++; await new Promise<void>((go) => heldTower.push(go)); return new Response(glb); }
    if (p === "/library/fixtures/tower-404.glb") return ++asked404 === 1 ? new Response("", { status: 404 }) : new Response(glb);
    if (p === "/library/fixtures/flip.glb") return flipDown ? new Response("", { status: 503 }) : new Response(glb);
    if (p === "/geom") return new Response("", { status: 503 });   // the summary is down throughout: the mesh is the only support
    return new Response("", { status: 404 });
  } });
  const towerAg: any = new WorldAgent({ url: `ws://127.0.0.1:${lib.port}/ws`, name: "places-bot", world: "anchor" });
  const anchorAt = (id: string, model: string, x: number) => towerAg.entities.set(id, { id, model, pos: [x, 0, 0], yaw: 0, actor: "x",
    structure: { levels: [{ y: 0, tiles: [[0, 0]] }] }, places: { yard: { at: [0, 0, 8] } } });
  const namesOf = (id: string) => towerAg.placesOn(towerAg.entities.get(id)).map((p: any) => p.name).sort();
  anchorAt("hut", "fixtures/tower.glb", 300);
  await towerAg.ground.syncSupport("hut");
  const names = namesOf("hut");
  check("an anchor whose model nobody loaded first lists the model's places (entrance) beside its own (yard), and has no support",
    names.includes("entrance") && names.includes("yard") && !towerAg.ground.supportIds.has("hut") && !supportHolders()["anchor/hut"], JSON.stringify({ names, holders: Object.keys(supportHolders()) }));
  // through the agent's own fold (a born, its sync tracked): once supportReady returns, the entrance is known. The model
  // is held until supportReady has been asked, then let go with nothing awaited in between
  anchorAt("held", "fixtures/tower-held.glb", 340);
  towerAg.onThingChange({ id: "held", what: "born" }, null, false, "x", Date.now());
  const fetching = !!(await tryUntil("the held model is asked for", () => askedHeld > 0, { ms: 5000 }));
  const ready = towerAg.ground.supportReady(5000);
  heldTower.splice(0).forEach((go) => go());
  await ready;
  const heldNames = namesOf("held");
  check("an anchor's model-declared entrance is listed once supportReady returns", fetching && heldNames.includes("entrance") && !supportHolders()["anchor/held"], JSON.stringify(heldNames));
  // a 404 on an anchor's model is no lasting answer: a later real fit of the same model asks again, and fits
  anchorAt("hut404", "fixtures/tower-404.glb", 360);
  await towerAg.ground.syncSupport("hut404");
  towerAg.entities.set("plain404", { id: "plain404", model: "fixtures/tower-404.glb", pos: [380, 0, 0], yaw: 0, actor: "x" });
  await towerAg.ground.syncSupport("plain404");
  check("a 404 on an anchor's model doesn't stop a later real fit of that model from asking again (and fitting)",
    asked404 === 2 && await registered("anchor/plain404"), JSON.stringify({ asked404, holders: Object.keys(supportHolders()) }));
  // (#347 round 8) a re-birth of an unchanged model whose reads fail for now keeps its support, as main does: a mesh-only
  // support, the decoded mesh forgotten, then /library answers 503 (and /geom already does)
  towerAg.entities.set("keep", { id: "keep", model: "fixtures/flip.glb", pos: [400, 0, 0], yaw: 0, actor: "x" });
  await towerAg.ground.syncSupport("keep"); const kept = await registered("anchor/keep");
  const { forgetMeshCache } = await import("../../mcpl/agent-ground.ts");
  forgetMeshCache(); flipDown = true;
  towerAg.entities.set("keep", { ...towerAg.entities.get("keep") });
  towerAg.onThingChange({ id: "keep", what: "born" }, null, false, "x", Date.now()); await towerAg.ground.supportReady();
  check("a re-birth of an unchanged model whose reads fail for now (503) keeps its support", kept && await settled() && !!supportHolders()["anchor/keep"] && towerAg.ground.supportIds.has("keep"),
    JSON.stringify(Object.keys(supportHolders())));
  lib.stop(true);
}

done();

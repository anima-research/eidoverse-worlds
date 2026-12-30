// test/mcpl/tool-replies-test.ts — what the agent's tools and body say and send, pure (no server): one row per behaviour.
// finding (38, 41, 53, 62, 63, 92, 105, 106, 107), each red on aeaf71de5; bot-review rows 453/454/458/459/462, each red on 884ae7cef.
// run: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/mcpl/tool-replies-test.ts
import { WorldAgent } from "../../mcpl/agent.ts";
import { handleTool } from "../../mcpl/tools.ts";
import { noWorldUrl } from "../harness/no-world.ts";
import { tryUntil } from "../gate/wait.ts";
let fails = 0; const ok = (c: boolean, what: string, d?: unknown) => { if (c) console.log("  ok", what); else { fails++; console.log("  FAIL", what, d === undefined ? "" : JSON.stringify(d).slice(0, 600)); } };
const textOf = (r: any) => String(r?.content?.[0]?.text ?? "");
const ctxOf = (agent: any): any => ({ agent, canPush: () => false, heldActivity: [], cursor: { caughtUpTo: null } });

// #38: an unresolved seat's notice names the exit that exists (vacate), never a sit tool
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.mounts.set("me", { to: "gone" });
  const head = ag.look(0).split("\n")[0];
  ok(/position unknown/.test(head) && /vacate/.test(head) && /escape: true/.test(head) && !/\bsit\b/.test(head), "38 an unresolved seat's notice says vacate (escape if held), not sit", head); }

// #62: look reads a disabled collider as walk-through; an enabled one still collides
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.myRights = { permissions: ["build", "inspect"] };   // a builder's view (perceive.js)
  ag.entities.set("off", { id: "off", model: "zz/crate.glb", kind: "thing", pos: [1, 0, 1], yaw: 0, actor: "x", scale: 1, collider: { shape: "box", enabled: false } });
  ag.entities.set("on", { id: "on", model: "zz/crate.glb", kind: "thing", pos: [2, 0, 2], yaw: 0, actor: "x", scale: 1, collider: { shape: "box" } });
  const L = ag.look(0).split("\n"), off = L.find((l: string) => l.includes("[off]")) ?? "", on = L.find((l: string) => l.includes("[on]")) ?? "";
  ok(/walk-through/.test(off) && !/collides as/.test(off) && /collides as a box/.test(on), "62 look: a collider with enabled: false reads walk-through; an enabled one collides", { off, on }); }

// #347 bot 4: a structure's anchor has no collider of its own, so look doesn't say it collides as a box
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  ag.entities.set("hut", { id: "hut", model: "zz/crate.glb", kind: "thing", pos: [1, 0, 1], yaw: 0, actor: "x", scale: 1, collider: { shape: "box" }, structure: { levels: [{ y: 0, tiles: [[0, 0]] }] } });
  const hut = ag.look(0).split("\n").find((l: string) => l.includes("[hut]")) ?? "";
  ok(hut !== "" && !/collides as/.test(hut), "347/4 look: a structure's anchor doesn't claim its box collides", hut); }

// #689: mounted non-part cargo collides on its own (matching server solidAt and browser models.js), while a
// switched-off thing has no collider at all (models_field offIn)
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.myRights = { permissions: ["build", "inspect"] };
  ag.entities.set("cart", { id: "cart", model: "zz/cart.glb", kind: "thing", pos: [1, 0, 1], yaw: 0, actor: "x", scale: 1 });
  ag.entities.set("cargo", { id: "cargo", model: "zz/crate.glb", kind: "thing", pos: [1, 1, 1], yaw: 0, actor: "x", scale: 1, collider: { shape: "box" }, parent: { to: "cart", offset: [0, 1, 0] } });
  ag.mounts.set("cargo", { to: "cart", offset: [0, 1, 0] });
  ag.entities.set("dark", { id: "dark", model: "zz/crate.glb", kind: "thing", pos: [2, 0, 2], yaw: 0, actor: "x", scale: 1, collider: { shape: "box" }, disabled: true });
  const L = ag.look(0).split("\n"), cargo = L.find((l: string) => l.includes("[cargo]")) ?? "", dark = L.find((l: string) => l.includes("[dark]")) ?? "";
  ok(cargo !== "" && /collides as a box/.test(cargo), "689 look: mounted non-part cargo still collides as a box", cargo);
  ok(dark !== "" && !/collides as/.test(dark) && /switched off/.test(dark) && !/switched off with/.test(dark) && /edit \{id: "dark", set: \{"flags.disabled": false\}\}/.test(dark), "347/13 look: a switched-off thing doesn't claim its box collides, says it is switched off by its own switch, and names its own id in the edit", dark);
  // switched off through what it hangs under: look names that thing, and the edit that switches it back on
  ag.entities.get("cart").disabled = true;
  const under = ag.look(0).split("\n").find((l: string) => l.includes("[cargo]")) ?? "";
  ok(/switched off with \[cart\]/.test(under) && /edit \{id: "cart", set: \{"flags.disabled": false\}\}/.test(under), "347 look: a thing switched off through its carrier names the carrier and how to switch it on", under); }

// #347 bot 3: measure {check: true} on a thing whose collision is owned elsewhere (a structure's anchor) or off for bodies
// doesn't say its collider.shape "box" makes it one solid box: the browser fits that model no collider
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  const box = { shape: "box" }, base = { model: "zz/hall.glb", kind: "thing", pos: [1, 0, 1], yaw: 0, actor: "x", scale: 1, collide: "box" };
  ag.entities.set("solid", { id: "solid", ...base, collider: box });
  ag.entities.set("hut", { id: "hut", ...base, collider: box, structure: { levels: [{ y: 0, tiles: [[0, 0]] }] } });
  ag.entities.set("ghost", { id: "ghost", ...base, collider: { ...box, enabled: false } });
  const report = { walkIn: { roomScale: true }, levels: [{ y: 0, area: 20, reachable: 20 }], warnings: [] };
  // a small model: the server calls it solid and advises collider.shape "mesh" (server/build-check.ts), which a thing with
  // no collider of its own can't use
  const small = { walkIn: { roomScale: false }, levels: [], warnings: [{ kind: "solid", message: "1.0×1.0m and 1.0m tall is under the walk-in size: the world fits it as one solid box, so nobody can go inside. If it is meant to be entered, give it collider {shape: \"mesh\"}" }] };
  ag.entities.set("smallghost", { id: "smallghost", ...base, model: "zz/crate.glb", collider: { ...box, enabled: false } });
  ag.entities.set("smallsolid", { id: "smallsolid", ...base, model: "zz/crate.glb", collide: undefined, collider: undefined });
  // #689: mounted non-part cargo keeps its own collider; a switched-off thing still has none
  ag.entities.set("cart", { id: "cart", ...base, collider: undefined, collide: undefined });
  ag.entities.set("cargo", { id: "cargo", ...base, collider: box, parent: { to: "cart", offset: [0, 1, 0] } }); ag.mounts.set("cargo", { to: "cart", offset: [0, 1, 0] });
  ag.entities.set("dark", { id: "dark", ...base, collider: box, disabled: true });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: any) => (String(u).includes("/check?") ? new Response(JSON.stringify(String(u).includes("crate") ? small : report)) : realFetch(u))) as typeof fetch;
  let said: Record<string, string> = {};
  try { for (const id of ["solid", "hut", "ghost", "smallghost", "smallsolid", "cargo", "dark"]) said[id] = textOf(await handleTool(ctxOf(ag), "measure", { check: true, id })); }
  finally { globalThis.fetch = realFetch; }
  ok(/SOLID — under the walk-in size/.test(said.smallsolid) && /collider \{shape/.test(said.smallsolid), "347/3 (control) measure check: a small thing is solid, with the server's advice", said.smallsolid);
  ok(!/SOLID|nobody can go inside|shape: \\?"mesh/.test(said.smallghost) && /no collider of its own/.test(said.smallghost) && /collision is off/.test(said.smallghost),
    "347/3 measure check: a small thing with its collision off isn't solid, and isn't told to change its collider shape", said.smallghost);
  // its report has no floors (and, the solid warning dropped, no problems): "every floor ... can be reached" would be vacuous
  ok(!/every floor/.test(said.smallghost) && /no floor/.test(said.smallghost), "347 measure check: a report with no floors doesn't say every floor can be reached", said.smallghost);
  ok(/SOLID — spawned as a box/.test(said.solid), "347/3 (control) measure check: a thing spawned collider.shape box reads as one solid box", said.solid);
  ok(/SOLID — spawned as a box/.test(said.cargo), "689 measure check: mounted non-part cargo spawned collider.shape box reads as one solid box", said.cargo);
  for (const [id, why] of [["hut", /structure/], ["ghost", /collision is off/], ["dark", /switched off/]] as const)
    ok(!/SOLID|nobody can go inside/.test(said[id]) && /no collider of its own/.test(said[id]) && why.test(said[id]) && /walk-in/.test(said[id]),
      `347/3 measure check: ${({ hut: "a structure's anchor", ghost: "a thing with its collision off", dark: "a switched-off thing (347/14)" } as any)[id]} isn't one solid box, and says why`, said[id]); }

// #347 bot 16 and 17 on 0c28db5e9: with no collider of its own, the check's findings are the model's alone (bodies meet
// none of them), and a structure's hidden anchor model's rooms aren't offered to be saved as the structure's places
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  const base = { model: "zz/hall.glb", kind: "thing", pos: [1, 0, 1], yaw: 0, actor: "x", scale: 1 };
  ag.entities.set("open", { id: "open", ...base });
  ag.entities.set("hut", { id: "hut", ...base, structure: { levels: [{ y: 0, tiles: [[0, 0]] }] } });
  ag.entities.set("ghost", { id: "ghost", ...base, collider: { enabled: false } });
  const report = { walkIn: { roomScale: true }, levels: [{ y: 0, area: 20, reachable: 12 }], warnings: [{ kind: "unreachable", message: "8m² of the floor at 0m can't be reached from outside" }],
    suggested: { rooms: [{ id: "back", min: [0, 0, 0], area: 8 }], doors: [], stairs: [], places: { back: { at: [0, 0, 2] } } } };
  const clear = { ...report, levels: [{ y: 0, area: 20, reachable: 20 }], warnings: [] };
  const realFetch = globalThis.fetch; let serve: any = report;
  globalThis.fetch = (async (u: any) => (String(u).includes("/check?") ? new Response(JSON.stringify(serve)) : realFetch(u))) as typeof fetch;
  const said: Record<string, string> = {};
  try { for (const id of ["open", "hut", "ghost"]) said[id] = textOf(await handleTool(ctxOf(ag), "measure", { check: true, id }));
    serve = clear; said.hutClear = textOf(await handleTool(ctxOf(ag), "measure", { check: true, id: "hut" })); }
  finally { globalThis.fetch = realFetch; }
  ok(/^Problems:/m.test(said.open) && /component: "places"/.test(said.open), "347/16 (control) measure check: a solid model's problems are its own, and its rooms can be named", said.open);
  for (const id of ["hut", "ghost"]) ok(/Problems in the model alone/.test(said[id]) && !/^Problems:/m.test(said[id]) && !/rendering cost still counts/.test(said[id]), `347/16 measure check: ${id === "hut" ? "an anchor's" : "a collision-off thing's"} problems are said to be the model's alone`, said[id]);
  ok(!/every floor under its roof can be reached/.test(said.hutClear) && /model alone/.test(said.hutClear), "347/16 measure check: a clear hidden model isn't said to make the structure's floors reachable", said.hutClear);
  ok(!/component: "places"/.test(said.hut) && /not the structure's/.test(said.hut), "347/17 measure check: an anchor's hidden model's rooms aren't offered as the structure's places", said.hut);
  ok(/component: "places"/.test(said.ghost), "347/17 (control) measure check: a collision-off thing's own visible rooms can still be named", said.ghost); }

// #379 bot 1 on bd1e04b7b: a thing switched off by its own switch AND its carrier's: look names both, and both edits
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  ag.entities.set("cart", { id: "cart", model: "zz/cart.glb", kind: "thing", pos: [1, 0, 1], yaw: 0, actor: "x", scale: 1, disabled: true });
  ag.entities.set("crate", { id: "crate", model: "zz/crate.glb", kind: "thing", pos: [1, 1, 1], yaw: 0, actor: "x", scale: 1, disabled: true, parent: { to: "cart", offset: [0, 1, 0] } });
  ag.mounts.set("crate", { to: "cart", offset: [0, 1, 0] });
  const line = ag.look(0).split("\n").find((l: string) => l.includes("[crate]")) ?? "";
  ok(/edit \{id: "crate", set: \{"flags.disabled": false\}\}/.test(line) && /edit \{id: "cart", set: \{"flags.disabled": false\}\}/.test(line) && /\[cart\]/.test(line),
    "379/1 look: a thing off by its own switch and its carrier's gives both edits (one alone leaves it off)", line); }

// (#379 cold read) a parent chain that loops, both switched off: each switch is named once
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  ag.entities.set("a", { id: "a", model: "zz/crate.glb", kind: "thing", pos: [1, 0, 1], yaw: 0, actor: "x", scale: 1, disabled: true, parent: { to: "b", offset: [0, 0, 0] } });
  ag.entities.set("b", { id: "b", model: "zz/crate.glb", kind: "thing", pos: [2, 0, 2], yaw: 0, actor: "x", scale: 1, disabled: true, parent: { to: "a", offset: [0, 0, 0] } });
  const line = ag.look(0).split("\n").find((l: string) => l.includes("[a]")) ?? "";
  ok((line.match(/flags\.disabled/g) ?? []).length === 2, "379 look: a looped chain's switches are each given once", line); }

// #379 bot 2 on bd1e04b7b: a switched-off thing's named places aren't there (the browser loads none of it, as spawn.js
// and zone.js skip it): look doesn't put the body in its room or list it, and move doesn't resolve it. Through a
// carrier too; a control that is on.
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.pos = { x: 0, y: 0, z: 0 };
  const placeRows = (id: string) => ({ look: ag.look(0).split("\n").filter((l: string) => /^You are in|^Places/.test(l)).join(" | "),
    at: ag.placesAt([0, 0.1, 0]).map((x: any) => x.place.name), near: ag.placesNear().map((x: any) => x.ref),
    bare: ag.places.destination("kitchen"), named: ag.places.destination(`${id}/porch`), thing: ag.places.destination(id) });
  ag.entities.set("hall", { id: "hall", model: "", kind: "thing", pos: [0, 0, 0], yaw: 0, actor: "x", scale: 1, places: { kitchen: { min: [-2, 0, -2], max: [2, 3, 2] }, porch: { at: [0, 0, 4] }, entrance: { at: [0, 0, 6] } } });
  const on = placeRows("hall");
  ok(/You are in kitchen/.test(on.look) && on.at.includes("kitchen") && on.near.includes("hall/porch") && !("refusal" in on.bare) && !("refusal" in on.named) && on.thing.label === "hall/entrance",
    "379/2 (control) a thing that is on: look puts the body in its room, and move resolves its places (to the thing: its entrance)", on);
  ag.entities.get("hall").disabled = true;
  const off = placeRows("hall");
  ok(!/kitchen|porch/.test(off.look) && !off.at.length && !off.near.length && "refusal" in off.bare && "refusal" in off.named && /switched off/.test(off.named.refusal ?? "") && off.thing.label !== "hall/entrance",
    "379/2 a switched-off thing's places: not where the body is, not listed, move says it is switched off, and a move to it isn't to its entrance", off);
  ag.entities.get("hall").disabled = false;
  ag.entities.set("barge", { id: "barge", model: "", kind: "thing", pos: [0, 0, 0], yaw: 0, actor: "x", scale: 1, disabled: true });
  ag.entities.set("hall", { ...ag.entities.get("hall"), parent: { to: "barge", offset: [0, 0, 0] } }); ag.mounts.set("hall", { to: "barge", offset: [0, 0, 0] });
  const under = placeRows("hall");
  ok(!/kitchen|porch/.test(under.look) && !under.at.length && !under.near.length && "refusal" in under.bare && /switched off/.test(under.named.refusal ?? "") && under.thing.label !== "hall/entrance",
    "379/2 ...and the places of a thing switched off through its carrier", under); }

// #379 Rookery on 7bf2bc613: name_place never hangs a name where move can't reach it and then says move reaches it. Not
// told where, it skips a switched-off thing (it isn't there: placesAt already skips its rooms) for the nearest thing that
// is on; told `on` a switched-off thing, it writes the name and says move reaches it only once the thing is on. The
// reply's claim is move's own resolver's answer. Control: the same spot while the hall is on.
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.pos = { x: 0, y: 0, z: 0 };
  ag.sendOps = async (ops: any[]) => { for (const o of ops) { const e = ag.entities.get(o.args.id);
    e.places = o.args.merge ? { ...(e.places ?? {}), ...o.args.value } : o.args.value; } return { ok: true }; };
  ag.entities.set("hall", { id: "hall", model: "zz/hall.glb", kind: "thing", pos: [0, 0, 0], yaw: 0, actor: "x", scale: 1, places: { kitchen: { min: [-2, 0, -2], max: [2, 3, 2] } } });
  ag.entities.set("shed", { id: "shed", model: "zz/shed.glb", kind: "thing", pos: [6, 0, 0], yaw: 0, actor: "x", scale: 1 });
  const name = async (n: string, on?: string) => { const r = textOf(await handleTool(ctxOf(ag), "name_place", { name: n, ...(on ? { on } : {}) }));
    const holder = ["hall", "shed"].find((id) => ag.entities.get(id).places?.[n]);
    return { r, holder, reaches: holder ? !("refusal" in ag.places.destination(`${holder}/${n}`)) : null }; };
  const on = await name("nook");
  ok(on.holder === "hall" && on.reaches === true && /move \{to: "hall\/nook"\} reaches it/.test(on.r), "379 name_place (control): inside a hall that is on, the name is the hall's and move reaches it", on);
  ag.entities.get("hall").disabled = true;
  const off = await name("bay");
  ok(off.holder === "shed" && off.reaches === true && /move \{to: "shed\/bay"\} reaches it/.test(off.r), "379 name_place: a switched-off hall isn't the nearest thing; the name goes on the nearest thing that is on, and move reaches it", off);
  const told = await name("alcove", "hall");
  ok(told.holder === "hall" && told.reaches === false && !/reaches it\b/.test(told.r) && /switched off/.test(told.r), "379 name_place {on} a switched-off thing: the name is written, and the reply says move reaches it only once it is on", told);
  // (cold read) off through its carrier: a box on a switched-off cart is no holder either, though its own switch is on
  ag.entities.set("cart", { id: "cart", model: "zz/cart.glb", kind: "thing", pos: [20, 0, 0], yaw: 0, actor: "x", scale: 1, disabled: true });
  ag.entities.set("box", { id: "box", model: "zz/box.glb", kind: "thing", pos: [20, 0, 0], yaw: 0, actor: "x", scale: 1, parent: { to: "cart", offset: [0, 0, 0] } });
  ag.mounts.set("box", { to: "cart", offset: [0, 0, 0] }); ag.pos = { x: 19, y: 0, z: 0 };
  const carried = await name("pallet"), onBox = !!ag.entities.get("box").places?.pallet;
  ok(carried.holder === "shed" && !onBox && /move \{to: "shed\/pallet"\} reaches it/.test(carried.r), "379 name_place: a thing switched off through its carrier isn't the nearest thing either", { ...carried, onBox }); }

// #379 bot 11 on bd1e04b7b: walking to a cup on a table aims beside the table when the spot beside the cup is on its top;
// a switched-off table holds nothing up (it isn't there), so the cup has no such fallback
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.pos = { x: 0, y: 0, z: 0 };
  const T = { kind: "dynamic", shape: [[-1, 0, -1], [1, 1, 1]] }, C = { kind: "dynamic", shape: [[-0.1, 0, -0.1], [0.1, 0.2, 0.1]] };
  ag.replica = { st: { entities: { table: { c: { transform: { pos: [20, 0, 0] }, physics: T } }, cup: { c: { transform: { pos: [20, 1, 0] }, physics: C } } } } };
  ag.entities.set("table", { id: "table", model: "zz/table.glb", kind: "thing", pos: [20, 0, 0], yaw: 0, actor: "x", scale: 1, physics: T });
  ag.entities.set("cup", { id: "cup", model: "zz/cup.glb", kind: "thing", pos: [20, 1, 0], yaw: 0, actor: "x", scale: 1, physics: C });
  const onT = ag.places.destination("cup");
  ag.entities.get("table").disabled = true;
  const offT = ag.places.destination("cup");
  ok(!!onT.orBeside && !("orBeside" in offT), "379/11 move to a cup: beside its table while the table is on (control), no table fallback once it is switched off", { onT, offT }); }

// #379 bot 5 and 7 on bd1e04b7b: with no collider of its own, a rendering cost in the check still counts (it is drawn, or
// will be once on); and a hidden model of a structure bodies don't meet (switched off, or collision off) isn't said to
// have rooms "where bodies walk"
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  const base = { model: "zz/hall.glb", kind: "thing", pos: [1, 0, 1], yaw: 0, actor: "x", scale: 1 };
  const st = { levels: [{ y: 0, tiles: [[0, 0]] }] };
  ag.entities.set("ghost", { id: "ghost", ...base, collider: { enabled: false } });
  ag.entities.set("hut", { id: "hut", ...base, structure: st });
  ag.entities.set("offhut", { id: "offhut", ...base, structure: st, disabled: true });
  ag.entities.set("ghosthut", { id: "ghosthut", ...base, structure: st, collider: { enabled: false } });
  const report = { walkIn: { roomScale: true }, levels: [{ y: 0, area: 20, reachable: 20 }], perf: { rank: "heavy", tris: 90000, draws: 40 },
    warnings: [{ kind: "perf", message: 'rendering cost is "heavy" (90000 triangles, 40 draw calls) — merge static parts' }],
    suggested: { rooms: [{ id: "back", min: [0, 0, 0], area: 8 }], doors: [], stairs: [], places: { back: { at: [0, 0, 2] } } } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: any) => (String(u).includes("/check?") ? new Response(JSON.stringify(report)) : realFetch(u))) as typeof fetch;
  const said: Record<string, string> = {};
  try { for (const id of ["ghost", "hut", "offhut", "ghosthut"]) said[id] = textOf(await handleTool(ctxOf(ag), "measure", { check: true, id })); }
  finally { globalThis.fetch = realFetch; }
  ok(/rendering cost is "heavy"/.test(said.ghost) && !/bodies meet none of them/.test(said.ghost) && /rendering/i.test(said.ghost.split("\n").find((l) => /^Problems/.test(l)) ?? ""),
    "379/5 measure check: a collision-off thing's rendering cost isn't filed under problems bodies never meet", said.ghost);
  ok(/structure's own rooms are where bodies walk/.test(said.hut), "379/7 (control) measure check: a live structure's anchor points to the structure's own rooms", said.hut);
  for (const id of ["offhut", "ghosthut"]) ok(/not the structure's/.test(said[id]) && !/where bodies walk|look names them/.test(said[id]) && !/component: "places"/.test(said[id]),
    `379/7 measure check: the hidden model of a structure ${id === "offhut" ? "switched off" : "with its collision off"} doesn't send bodies to the structure's rooms`, said[id]);
  // (#379 automatic review 1 on 7bf2bc613) a structure's anchor model is never drawn (structure.js hideAnchor; switched
  // off, neither realizer draws it), so its rendering cost doesn't count; an ordinary thing with no collider is drawn
  const heading = (id: string) => said[id].split("\n").find((l) => /^Problems/.test(l)) ?? "";
  ok(/rendering cost still counts/.test(heading("ghost")), "379 measure check (control): a drawn thing with no collider: its rendering cost still counts", heading("ghost"));
  for (const id of ["hut", "offhut", "ghosthut"]) ok(!/still counts/.test(heading(id)) && /isn't drawn/.test(heading(id)) && /rendering cost doesn't count/.test(heading(id)),
    `379 measure check: a structure's anchor (${id}) isn't drawn, so its rendering cost doesn't count`, heading(id)); }

// (#376 review 6) the motion-node refusal sends an agent to measure for a model's named parts: measure lists every part
// the summary has (not the first 12), and the summary says how many named parts it left out past its cap
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  ag.entities.set("rig", { id: "rig", model: "zz/rig.glb", kind: "thing", pos: [0, 0, 0], yaw: 0, actor: "x", scale: 1 });
  const nodes = Array.from({ length: 20 }, (_, i) => ({ name: `part${i + 1}`, center: [0, i, 0], size: [1, 1, 1], origin: [0, 0, 0], local: { center: [0, 0, 0], size: [1, 1, 1] }, tris: 12 }));
  const geom = { id: "rig", model: "zz/rig.glb", pos: [0, 0, 0], yaw: 0, scale: 1, geometry: { bbox: { size: [1, 20, 1], min: [0, 0, 0], max: [1, 20, 1] }, tris: 240, topSurfaces: [], nodes, nodesMore: 5 } };
  const realFetch = globalThis.fetch; let said = "";
  globalThis.fetch = (async (u: any) => (String(u).includes("/geom?") ? new Response(JSON.stringify(geom)) : realFetch(u))) as typeof fetch;
  try { said = textOf(await handleTool(ctxOf(ag), "measure", { id: "rig" })); } finally { globalThis.fetch = realFetch; }
  ok(/part20 @/.test(said) && /5 more/.test(said), "376/6 measure lists every named part the summary has, and says how many it left out", said);
  const { Document, NodeIO } = await import("@gltf-transform/core"); const { summarizeGlb } = await import("../../server/geometry.ts");
  const doc = new Document(); const buf = doc.createBuffer(); const sc = doc.createScene("s");
  for (let i = 0; i < 34; i++) { const prim = doc.createPrimitive().setIndices(doc.createAccessor().setType("SCALAR").setBuffer(buf).setArray(new Uint16Array([0, 1, 2])))
      .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setBuffer(buf).setArray(new Float32Array([i, 0, 0, i + 0.5, 0, 0, i, 0.5, 0])));
    sc.addChild(doc.createNode(`n${i}`).setMesh(doc.createMesh(`m${i}`).addPrimitive(prim))); }
  const f = `${(await import("node:os")).tmpdir()}/tr-nodes-${process.pid}.glb`; await Bun.write(f, await new NodeIO().writeBinary(doc));
  const sum: any = await summarizeGlb(f); (await import("node:fs")).rmSync(f, { force: true });
  ok(sum?.nodes?.length === 32 && sum?.nodesMore === 2, "376/6 the geometry summary lists 32 named parts and counts the 2 past its cap", { listed: sum?.nodes?.length, more: sum?.nodesMore }); }

// (#376 review 10) an unban that recorded nothing still carries the server's warning (an address file it couldn't save)
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); const ZED = "u-" + "z".repeat(20);
  ag.request = async (verb: string) => verb === "unban" ? { ok: true, unbanned: ZED, recorded: false, note: "Zed has no ban in force here: there was nothing to lift", warning: "the lift isn't saved: the address file couldn't be written" } : { ok: false };
  const said = textOf(await handleTool(ctxOf(ag), "act", { verb: "unban", args: { who: ZED } }));
  ok(/nothing changed/.test(said) && /couldn't be written/.test(said), "376/10 an unban that recorded nothing says so, and the server's warning with it", said); }

// #41 (tool side): ban {global: true, days} sends the days with the server ban
{ const sent: any[] = []; const ag: any = { sendMod: (type: string, args: any) => sent.push({ type, ...args }), modOutcome: async () => "u-x is banned from all worlds" };
  await handleTool(ctxOf(ag), "act", { verb: "ban", args: { who: "Moss", days: 2, global: true } });
  ok(sent.length === 1 && sent[0].type === "server-ban" && sent[0].days === 2, "41 ban {global, days} sends days to the server", sent); }

// fake agent for create: things by label, requests captured
const creator = (reply: any = { ok: true, after: {} }) => { const sent: any[] = [];
  const ag: any = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, heightAt: () => 0, handle: (id: string) => id, worldBlueprints: () => ({}), foldRecord: () => null,
    thingRef: (v: string) => (v === "lamp" ? { id: "lamp-0123abcd" } : { id: v }), request: async (verb: string, args: any) => { sent.push({ verb, args }); return reply; } };
  return { ag, sent }; };

// #107: create at a 2D point keeps place's resolved targets
{ const { ag, sent } = creator(); await handleTool(ctxOf(ag), "create", { model: "zz/chair.glb", at: [0, 0], place: { facing: "lamp" } });
  const p = sent[0]?.args?.place;
  ok(p?.facing === "lamp-0123abcd" && JSON.stringify(p?.at) === "[0,0]", "107 create {model, at: [x, z], place: {facing: label}} sends the label's id", sent); }

// #92: a light created with nothing said of its intensity takes the registry's default (no 16 written)
{ const { ag, sent } = creator(); await handleTool(ctxOf(ag), "create", { components: { light: {} } });
  const li = sent[0]?.args?.components?.light;
  ok(!!li && li.intensity === undefined, "92 create {components: {light: {}}} writes no intensity of its own (materialize fills 25.93)", sent); }

// #53: a request with no answer says it may have landed; the create tool doesn't call it refused
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.joined = true; ag.ws = { readyState: 1, send() {} };
  const shipped = ag.requestTimeoutMs; ag.requestTimeoutMs = 20;   // the product's 8 s, pinned below, not waited out
  const r = await ag.request("create", { model: "zz/x.glb" });
  const { ag: c } = creator(r); const out = textOf(await handleTool(ctxOf(c), "create", { model: "zz/x.glb", at: [1, 1] }));
  ok(shipped === 8000 && r?.refused?.code === "timeout" && r?.refused?.mayHaveLanded === true && /may still/.test(out) && !/refused by the authority/.test(out),
    "53 an unanswered create reads 'may still land', never 'refused by the authority'", { r, out }); }

// #63: catch_up pages from the oldest unread; a full page moves the cursor only past what it showed
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  const all = Array.from({ length: 70 }, (_, i) => ({ seq: (i + 1) * 1000, ts: i, actor: "Bea", verb: "say", args: { text: `line ${i + 1}` } }));
  ag.lastSeq = 70000;
  // the server's paging (world-log.ts readHistory): the newest `limit` after `after`, before `before`, hasMore when older remain
  ag.history = async ({ after = -Infinity, before = Infinity, limit = 50 }: any) => { const m = all.filter((e) => e.seq > after && e.seq < before);
    const page = m.slice(-limit); return { entries: page, oldestSeq: page[0]?.seq ?? null, hasMore: m.length > page.length }; };
  const ctx = ctxOf(ag); const one = textOf(await handleTool(ctx, "catch_up", {})), two = textOf(await handleTool(ctx, "catch_up", {}));
  ok(/^60 message/.test(one) && /«line 1»\n/.test(one) && /more remain/.test(one) && /^10 message/.test(two) && /«line 61»\n/.test(two) && /«line 70»$/.test(two),
    "63 70 lines: catch_up shows the first 60 and says more remain; the next shows the last 10", { one: one.slice(0, 120), two: two.slice(0, 120) }); }

// kudzu M6: catch_up {limit: 0} (or a limit that isn't a number) is a page of at least one line, never a throw
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  const all = Array.from({ length: 3 }, (_, i) => ({ seq: (i + 1) * 1000, ts: i, actor: "Bea", verb: "say", args: { text: `line ${i + 1}` } }));
  ag.lastSeq = 3000;
  ag.history = async ({ after = -Infinity, before = Infinity, limit = 50 }: any) => { const m = all.filter((e) => e.seq > after && e.seq < before);
    const page = m.slice(-limit); return { entries: page, oldestSeq: page[0]?.seq ?? null, hasMore: m.length > page.length }; };
  const outs: string[] = []; let threw: unknown = null;
  try { for (const limit of [0, -5, "x"]) outs.push(textOf(await handleTool(ctxOf(ag), "catch_up", { limit }))); } catch (e) { threw = String(e); }
  ok(threw === null && /^1 message/.test(outs[0]) && /^1 message/.test(outs[1]) && /^3 message/.test(outs[2]), "M6 catch_up {limit: 0 | -5 | 'x'}: one line, one line, the default page", { threw, outs: outs.map((o) => o.slice(0, 60)) }); }

// #27 (bot2): a history read that got no answer is not an empty final page — catch_up keeps its cursor and says so
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  const offline = await ag.history({ after: 0 });
  ag.lastSeq = 99000; ag.history = async () => ({ entries: [], oldestSeq: null, hasMore: false, failed: true });
  const ctx = ctxOf(ag); ctx.cursor.caughtUpTo = 5000; const r = await handleTool(ctx, "catch_up", {});
  ok(offline.failed === true && r?.isError === true && /seq 5000/.test(textOf(r)) && ctx.cursor.caughtUpTo === 5000,
    "27 an unanswered history read is an error that leaves the cursor where it was", { offline, r: textOf(r), cursor: ctx.cursor }); }

// 12-23: an agent's inspect says where a GI volume's bake stands, in its card's words: it reads the stored file and judges it itself
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.myRights = { permissions: ["build", "inspect"] }; ag.request = async () => ({ ok: false });
  const G = await import("../../shared/gi-bake.js"), Z = await import("../../shared/zone.js"), { sha256Bytes } = await import("../../shared/protocol/hash.js"), real = globalThis.fetch;
  const put = (r: any) => { ag.entities.set(r.id, r); ag.st.entities[r.id] = r; }, lamp = (intensity: number) => ({ id: "lamp", pos: [0, 2, 0], yaw: 0, scale: 1, light: { kind: "point", intensity, range: 6 } }), room = (bake?: string) => ({ id: "room", pos: [0, 1.5, 0], yaw: 0, scale: 1, zone: { shape: "box", size: [3, 3, 3] }, "gi-volume": { ...(bake ? { bake } : {}) } });
  const said = async () => /^\s*bake: (.*)$/m.exec(textOf(await handleTool(ctxOf(ag), "inspect", { id: "room" })))?.[1];
  put(lamp(20)); put(room()); const none = await said();
  const fold = Z.foldOfView(ag.st), vol = G.giVolumesOf(fold)[0]!, bytes = G.encodeBake({ counts: [2, 2, 2], settings: G.settingsOf(vol), listed: G.listFor(vol, G.roomThings(fold, vol), new Set()), sh: new Uint16Array(216) });
  put(room(`sha256:${sha256Bytes(bytes)}`)); let good: any, old: any, lost: any;
  globalThis.fetch = (async () => new Response(bytes)) as any;
  try { good = await said(); put(lamp(5)); old = await said(); globalThis.fetch = (async () => new Response("", { status: 404 })) as any; lost = await said(); } finally { globalThis.fetch = real; }
  ok(none === "not baked" && good === "baked" && /^out of date: /.test(old ?? "") && /^not shown: its file/.test(lost ?? ""), "inspect on a GI volume: not baked, baked, out of date after a lamp is dimmed, not shown when its file is gone", { none, good, old, lost }); }

// #291: a flight-recorder read that got no answer (not joined, or nothing within 8 s) is `failed`, and world_debug says so
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.myRights = { permissions: ["build", "inspect"] };   // a builder's view (perceive.js)
  const offline = await ag.worldDebug({ limit: 5 }), r = await handleTool(ctxOf(ag), "world_debug", {});
  const sent: any[] = [];
  ag.joined = true; ag.ws = { readyState: 1, send(x: string) { sent.push(JSON.parse(x)); } };
  const realSetTimeout = globalThis.setTimeout, waits: (number | undefined)[] = [];   // the 8 s is pinned: the timeout must be asked for at 8000 ms
  globalThis.setTimeout = ((fn: any, ms?: number, ...x: any[]) => (waits.push(ms), realSetTimeout(fn, ms === 8000 ? 0 : ms, ...x))) as any;
  let late: any, lateTool: any;
  try { late = await ag.worldDebug({ limit: 5 }); lateTool = await handleTool(ctxOf(ag), "world_debug", {}); } finally { globalThis.setTimeout = realSetTimeout; }
  ok(offline.failed === true && late?.failed === true && sent.length === 2 && sent.every((m) => m.type === "debug") && waits.filter((w) => w === 8000).length === 2,
    "291 worldDebug with no answer (offline, the 8 s timeout after a sent request) is failed, not an empty recorder", { offline, late, sent, waits });
  ok([r, lateTool].every((x) => x?.isError === true && /didn't answer/.test(textOf(x)) && !/empty/.test(textOf(x))),
    "291 world_debug with no answer is an error that says the world didn't answer", [r, lateTool].map(textOf));
  // (control) the real worldDebug, answered on the wire with an empty recorder
  ag.ws.send = (x: string) => { const q = JSON.parse(x); queueMicrotask(() => ag.pendingDebug.get(q.reqId)?.({ type: "debug", reqId: q.reqId, events: [] })); };
  const empty = await handleTool(ctxOf(ag), "world_debug", {});
  ok(!empty?.isError && /flight recorder is empty/.test(textOf(empty)), "(control) 291 an answered empty recorder reads empty", textOf(empty)); }

// #296: missedSince (the door's missed-mention replay) passes an unanswered history read on as failed, not as nothing said
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  const offline = await ag.missedSince(5000);
  ag.history = async () => ({ entries: [{ seq: 6000, ts: 0, actor: "Bea", verb: "say", args: { text: "hi me" } }], oldestSeq: 6000, hasMore: false });
  const answered = await ag.missedSince(5000);
  ok(offline?.failed === true && offline.said?.length === 0 && !answered.failed && answered.said?.[0]?.seq === 6000,
    "296 missedSince with no answer is failed; with one, the says", { offline, answered }); }

// #105b (bot2 #105): the cursor after an exhausted read is a seq the read covered, not a say that arrived while it ran
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.lastSeq = 10000;
  ag.history = async () => { ag.lastSeq = 11000; return { entries: [{ seq: 2000, ts: 0, actor: "Bea", verb: "say", args: { text: "hi" } }], oldestSeq: 2000, hasMore: false }; };
  const ctx = ctxOf(ag); await handleTool(ctx, "catch_up", {});
  ok(ctx.cursor.caughtUpTo === 10000, "105b a say arriving mid-read stays unread: the cursor is the lastSeq from before the read", ctx.cursor); }

// #65 (bot2) + #546: past the 100-page cap, catch_up names unread older speech using the same unscaled #log seqs as world_history
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.lastSeq = 30_000; let pages = 0;
  ag.history = async ({ before = 30_000 }: any) => { pages++; const page = Array.from({ length: 200 }, (_, i) => ({ seq: before - 200 + i, ts: 0, actor: "Bea", verb: "say", args: { text: "x" } }));
    return { entries: page, oldestSeq: page[0].seq, hasMore: true }; };
  const ctx = ctxOf(ag); const out = textOf(await handleTool(ctx, "catch_up", { limit: 1 }));
  const outSince = textOf(await handleTool(ctxOf(ag), "catch_up", { since: 365, limit: 1 }));
  ok(pages === 200 && /not read/.test(out) && /world_history \{before: 10000\}/.test(out) && /world_history \{after: 365, before: 10000\}/.test(outSince) && /more remain/.test(out),
    "65 a run longer than 100 pages is named as unread older speech, with matching world_history seqs", { out: out.slice(-240), outSince: outSince.slice(-240) }); }

// #546: floored catch_up and world_history name readChat (quiet on unfloored, non-say, or incremental poll)
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.lastSeq = 5; ag.replica = { seq: 400 };
  ag.joined = true;
  ag.ws = { readyState: 1, send(x: string) { const q = JSON.parse(x); queueMicrotask(() => ag.pendingHistory.get(q.reqId)?.({ type: "history", reqId: q.reqId, entries: [], oldestSeq: null, hasMore: false, floored: true })); } };
  const ctxF = ctxOf(ag);
  const cuFlooredInit = textOf(await handleTool(ctxF, "catch_up", {}));
  const cuFlooredPoll = textOf(await handleTool(ctxF, "catch_up", {}));   // quiet incremental poll: caughtUpTo >= 0, no explicit since
  ag.ws.send = (x: string) => { const q = JSON.parse(x); queueMicrotask(() => ag.pendingHistory.get(q.reqId)?.({ type: "history", reqId: q.reqId, entries: [{ seq: 6, ts: 0, actor: "Bea", verb: "say", args: { text: "hi" } }], oldestSeq: 6, hasMore: false, floored: true })); };
  const cuFlooredSince = textOf(await handleTool(ctxF, "catch_up", { since: 0 }));
  const cuFlooredNext = textOf(await handleTool(ctxF, "catch_up", {}));
  ag.ws.send = (x: string) => { const q = JSON.parse(x); queueMicrotask(() => ag.pendingHistory.get(q.reqId)?.({ type: "history", reqId: q.reqId, entries: [], oldestSeq: null, hasMore: false, floored: false })); };
  const cuClear = textOf(await handleTool(ctxOf(ag), "catch_up", {}));
  ag.request = async () => ({ ok: true, entries: [], floored: true });
  const whFloored = textOf(await handleTool(ctxOf(ag), "world_history", { verbs: ["say"] }));
  const whNoSay = textOf(await handleTool(ctxOf(ag), "world_history", { kinds: ["request"] }));
  ok(/readChat/.test(cuFlooredInit) && !/readChat/.test(cuFlooredPoll) && /readChat/.test(cuFlooredSince) && !/readChat/.test(cuFlooredNext)
    && !/readChat/.test(cuClear) && /readChat/.test(whFloored) && !/readChat/.test(whNoSay),
    "546 floored catch_up/world_history explain readChat (quiet on unfloored, non-say, or incremental poll)",
    { cuFlooredInit, cuFlooredPoll, cuFlooredSince, cuFlooredNext, cuClear, whFloored, whNoSay }); }

// #546 Phase 2: MCPL ChatCache persists per-(worldId, actorId) with 0600 mode across restarts/visits,
// merges with floored catch_up & sayHistory (multi-page), never caches readChat pulls, and isolates resets/actors
{ const { ChatCache } = await import("../../mcpl/chat-cache.ts");
  const { mkdtempSync, rmSync, statSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "eido-chatcache-"));
  const cacheDir = join(dir, "chat-cache");
  const W1 = "sha256:w-one", W2 = "sha256:w-fork", A1 = "u-aaaaaaaaaaaaaaaaaaaa", A2 = "u-bbbbbbbbbbbbbbbbbbbb";
  try {
    const c1 = new ChatCache(cacheDir, { maxPerBucket: 50 });
    const ag1: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl(), chatCache: c1 });
    ag1.snapshot = { dialect: "eidoverse", v: 2, world: W1, name: "w", seq: 10 };
    ag1.actorId = A1;
    ag1.senses.hearSay({ seq: 1000, ts: 100, actor: "Bea", verb: "say", args: { text: "visit1-bea" } }, true);
    ag1.senses.hearSay({ seq: 2000, ts: 200, actor: "me", verb: "say", args: { text: "visit1-mine" } }, true);
    const flushed = c1.flush();
    const a1File = join(cacheDir, `${A1}.jsonl`);
    const modeOk = process.platform === "win32" || (statSync(a1File).mode & 0o777) === 0o600;

    // Reopen cache from disk in a fresh WorldAgent (Visit 2 after restart/travel; seq 3000 happened while away)
    const c2 = new ChatCache(cacheDir, { maxPerBucket: 50 });
    const ag2: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl(), chatCache: c2 });
    ag2.snapshot = { dialect: "eidoverse", v: 2, world: W1, name: "w", seq: 40 };
    ag2.actorId = A1;
    ag2.lastSeq = 4000;
    ag2.history = async () => ({ entries: [{ seq: 4000, ts: 400, actor: "Bea", verb: "say", args: { text: "visit2-live" } }], oldestSeq: 4000, hasMore: false, floored: true });

    // I.M. catch (#546 R2): first omitted-since catch_up({}) of a new visit must open on THIS visit's speech (not oldest cached lines)
    // and point at {since: 0} for prior-visit scrollback; explicit {since: 0} paginates mixed local + server says.
    const ctxFirst = ctxOf(ag2);
    const firstDefault = textOf(await handleTool(ctxFirst, "catch_up", {}));
    const ctxPag = ctxOf(ag2);
    const p1 = textOf(await handleTool(ctxPag, "catch_up", { since: 0, limit: 2 }));
    const p2 = textOf(await handleTool(ctxPag, "catch_up", { limit: 2 }));
    const sh2 = ag2.sayHistory(10);
    const shZero = ag2.sayHistory(0);
    // Server history pull (seq 4000) was NOT persisted into chatCache (preserves readChat revocation boundary)
    const cachedAfterPull = c2.readSince(W1, A1, 0, 10).said.map((s) => s.seq);
    // NaN since falls back to cursor cleanly
    const nanRes = c2.readSince(W1, A1, Number.NaN, 10);

    // Operator redaction scrub (#546 R2/R3): purgeSeqs removes redacted says across all actor files for worldId and rewrites atomically
    c2.record(W1, A2, { seq: 1000, ts: 100, who: "Bea", text: "visit1-bea" });
    c2.flush();
    const purged = c2.purgeSeqs(W1, [1000]);
    const cAfterPurge = new ChatCache(cacheDir, { maxPerBucket: 50 });
    const a1AfterPurge = cAfterPurge.readSince(W1, A1, 0, 10).said.map((s) => s.seq);
    const a2AfterPurge = cAfterPurge.readSince(W1, A2, 0, 10).said.map((s) => s.seq);

    // Isolation: world fork (W2) and other actor (A2) see zero cached lines from (W1, A1)
    const agFork: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl(), chatCache: c2 });
    agFork.snapshot = { dialect: "eidoverse", v: 2, world: W2, name: "w", seq: 1 };
    agFork.actorId = A1;
    agFork.history = async () => ({ entries: [], oldestSeq: null, hasMore: false, floored: true });
    const cuFork = textOf(await handleTool(ctxOf(agFork), "catch_up", { since: 0 }));

    const agOther: any = new WorldAgent({ name: "other", world: "w", url: noWorldUrl(), chatCache: c2 });
    agOther.snapshot = { dialect: "eidoverse", v: 2, world: W1, name: "w", seq: 40 };
    agOther.actorId = A2;
    agOther.history = async () => ({ entries: [], oldestSeq: null, hasMore: false, floored: true });
    const cuOther = textOf(await handleTool(ctxOf(agOther), "catch_up", { since: 0 }));

    // Corrupt JSONL recovery + failed flush keeps pending lines so next flush retries
    const corruptDir = join(dir, "corrupt-dir");
    const cSeed = new ChatCache(corruptDir);
    cSeed.record(W1, A1, { seq: 1000, ts: 1, who: "Bea", text: "ok" });
    cSeed.flush();
    writeFileSync(join(corruptDir, `${A1}.jsonl`), "{broken\n");
    const cCorrupt = new ChatCache(corruptDir);
    const corruptEmpty = cCorrupt.recent(W1, A1, 5).says.length === 0;
    const blockingFile = join(dir, "not-a-dir");
    writeFileSync(blockingFile, "x");
    const cFail = new ChatCache(join(blockingFile, "sub"));
    cFail.record(W1, A1, { seq: 1000, ts: 1, who: "Bea", text: "hi" });
    const fail1 = cFail.flush();
    const fail2 = cFail.flush(); // must STILL attempt write (pending retained) and return false

    // Legacy v1 JSONL (no `v: 2`, old ×1000 seqs) migrates once to unscaled log seqs and rewrites as v: 2 (no double-divide)
    const migDir = join(dir, "mig-dir");
    const cSeedMig = new ChatCache(migDir);
    cSeedMig.record(W1, A1, { seq: 1, ts: 1, who: "Bea", text: "seed" });
    cSeedMig.flush();
    writeFileSync(join(migDir, `${A1}.jsonl`),
      JSON.stringify({ w: W1, seq: 12000, ts: 10, who: "Bea", text: "legacy-12" }) + "\n"
      + JSON.stringify({ w: W1, seq: 25000, ts: 20, who: "Bea", text: "legacy-25" }) + "\n");
    const cMig1 = new ChatCache(migDir);
    const migSeqs1 = cMig1.readSince(W1, A1, 0, 10).said.map((s) => s.seq);
    const cMig2 = new ChatCache(migDir);
    const migSeqs2 = cMig2.readSince(W1, A1, 0, 10).said.map((s) => s.seq);

    ok(flushed && modeOk
      && firstDefault.includes("visit2-live") && !firstDefault.includes("visit1-bea") && /catch_up \{since: 0\}/.test(firstDefault) && ctxFirst.cursor.caughtUpTo === 4000
      && p1.includes("visit1-bea") && p1.includes("visit1-mine") && !p1.includes("visit2-live") && /more remain/.test(p1) && /local transcript from earlier visits/.test(p1)
      && p2.includes("visit2-live") && !/more remain/.test(p2) && ctxPag.cursor.caughtUpTo === 4000
      && sh2.says.some((s: any) => s.text === "visit1-mine") && shZero.says.length === 0 && shZero.truncated === true
      && JSON.stringify(cachedAfterPull) === "[1000,2000]" && nanRes.said.length === 0
      && purged === 2 && JSON.stringify(a1AfterPurge) === "[2000]" && a2AfterPurge.length === 0
      && !cuFork.includes("visit1-mine") && !cuOther.includes("visit1-mine")
      && corruptEmpty && fail1 === false && fail2 === false
      && JSON.stringify(migSeqs1) === "[12,25]" && JSON.stringify(migSeqs2) === "[12,25]",
      "546 Phase 2 ChatCache persists (0600), opens first catch_up({}) on this visit, paginates explicit since, scrubs redactions on disk, migrates legacy ×1000 JSONL once, handles limit=0/NaN/corrupt/failed-flush, and isolates (worldId, actorId)",
      { flushed, modeOk, firstDefault, p1, p2, cursor: ctxPag.cursor.caughtUpTo, shZero, cachedAfterPull, purged, a1AfterPurge, a2AfterPurge, corruptEmpty, fail1, fail2, migSeqs1, migSeqs2 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// #28 (bot2): move {to: "?"} measures from where the body IS — its seat's composed position, as look() does
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.pos = { x: 0, y: 0, z: 0 };
  const thing = (id: string, pos: number[]) => ag.entities.set(id, { id, model: `zz/${id}.glb`, kind: "thing", pos, yaw: 0, actor: "x", scale: 1, places: { spot: { at: [0, 0, 0] } } });
  thing("near", [1, 0, 1]); thing("far", [99, 0, 99]);
  const standing = ag.placeList().split("\n")[1] ?? "";
  ag.mounts.set("me", { to: "ferry.seat" }); const eff0 = ag.eff.bind(ag); ag.eff = (id: string, t: number) => (id === "me" ? { ok: true, pos: [100, 0, 100], moving: null, seat: { state: "profiled" } } : eff0(id, t));
  const seated = ag.placeList().split("\n")[1] ?? "";
  ok(/near\/spot/.test(standing) && /far\/spot/.test(seated) && /\(1\.4 m/.test(seated), "28 seated far from where it boarded, the body's nearest place is the one by its seat", { standing, seated }); }

// #106b (bot2 #106): anim {posture, name} with a bad name changes nothing: the name is checked before the posture is taken
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); const before = ag.posture;
  const r = await handleTool(ctxOf(ag), "anim", { posture: "sit", name: "bad name" });
  ok(r?.isError === true && ag.posture === before, "106b a refused anim name leaves the posture as it was", { before, after: ag.posture, r: textOf(r) }); }

// #83 (bot2): a moderation reply's persistence warning reaches the agent's result
{ const ag: any = { request: async () => ({ ok: true, logged: "the moderator log", warning: "NOT persisted: .bans.json unwritable" }) };
  const out = textOf(await handleTool(ctxOf(ag), "act", { verb: "ban", args: { who: "u-aaaaaaaaaaaaaaaaaaaa" } }));
  ok(/done/.test(out) && /NOT persisted/.test(out), "83 ban: done, and the world's 'NOT persisted' warning with it", out); }

// #105: a fall below the world ends the walk's promise now (false), not at its timeout
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.replica = { st: { entities: { "@world": { c: {} } } } };
  let done: boolean | null = null; ag.target = { x: 5, z: 5 }; ag.walkDone = (v: boolean) => { done = v; };
  await ag.respawnFell();
  ok(done === false && ag.walkDone === null && ag.target === null, "105 respawnFell resolves the pending walk false at once", { done }); }

// #106: a say addressed to me (to) is a mention, so a closed channel still lets it through
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); const ev: any[] = []; ag.onEvent = (e: any) => ev.push(e);
  ag.hearSay({ seq: 5000, ts: 1, actor: "Bea", args: { text: "Hello there", to: "me" } }, true);
  ag.hearSay({ seq: 6000, ts: 2, actor: "Bea", args: { text: "Hello there", to: "Ann" } }, true);
  const says = ev.filter((e) => e.kind === "say");
  ok(says.length === 2 && says[0].mention === true && says[1].mention === false, "106 say {to: me} is a mention; say {to: someone else} is not", says);
  ag.hearSay({ seq: 7000, ts: 3, actor: "Bea", args: { text: "I saw me by the lake" } }, true);
  ag.hearSay({ seq: 8000, ts: 4, actor: "Bea", args: { text: "@me look" } }, true);
  const [to, , bare, at] = ev.filter((e) => e.kind === "say");
  ok(bare.mention === true && bare.at === false && at.at === true && to.at === true, "a bare name said in passing is a mention, told apart from an @", { to, bare, at });
  const saved: any[] = [], before = textOf(await handleTool(ctxOf(ag), "activity", {}));
  const after = textOf(await handleTool({ ...ctxOf(ag), rememberActivity: (c: any) => saved.push(c) }, "activity", { wake_on_name: false })); ev.length = 0;
  ag.hearSay({ seq: 9000, ts: 5, actor: "Bea", args: { text: "I saw me by the lake" } }, true);
  ag.hearSay({ seq: 10000, ts: 6, actor: "Bea", args: { text: "@me look" } }, true);
  const heard = ev.filter((e) => e.kind === "say").map((e) => e.mention);
  ok(/Wake-on-name: on/.test(before) && /Wake-on-name: off/.test(after) && saved[0]?.wakeOnName === false && String(heard) === "false,true",
    "activity {wake_on_name: false}: only an @ is a mention, and it's remembered", { before, after, saved, heard }); }


// bot #458: land {to: [null, 2]} is refused (Number(null) is 0, which used to pass)
{ const ag: any = { flight: null }; const r = await handleTool(ctxOf(ag), "act", { verb: "land", args: { to: [null, 2] } });
  ok(r?.isError === true && /land needs to/.test(textOf(r)), "458 land {to: [null, 2]} is refused, not landed at x=0", textOf(r)); }

// bot #454: move {to: "?"} is a listing, so a seat that holds you still answers it
{ const ag: any = { myOccupancy: { to: "swing" }, mayVacate: () => false, socketName: () => "the swing", placeList: (f: string) => `named places here${f}: none` };
  const r = await handleTool(ctxOf(ag), "move", { to: "?" });
  ok(!r?.isError && /^named places here/.test(textOf(r)), "454 move {to: \"?\"} lists places from a seat that holds you", textOf(r)); }

// bot #459: a malformed anim call (name AND joints) takes no posture
{ const ag: any = { posture: null, anims: [], target: null, clip: "idle" };
  const r = await handleTool(ctxOf(ag), "anim", { posture: "sit", name: "wave", joints: {} });
  ok(r?.isError === true && ag.posture === null, "459 anim {posture, name, joints} is refused and leaves the posture as it was", { text: textOf(r), posture: ag.posture }); }

// bot #462: a shove's refusal is the one naming its target; an unrelated error meanwhile is not read as the shove's
{ const mk = (err: string) => { const ag: any = { joined: false, people: new Map(), pos: { x: 0, y: 0, z: 0 }, lastRefusal: null, puppet() { setTimeout(() => { ag.lastRefusal = { ts: Date.now(), text: err }; }, 0); } }; return ag; };
  const other = await handleTool(ctxOf(mk("insufficient rank for that")), "act", { verb: "shove", args: { target: "Moss" } });
  const mine = await handleTool(ctxOf(mk("Moss's body isn't taking shove right now")), "act", { verb: "shove", args: { target: "Moss" } });
  ok(!other?.isError && /you shove ⟨Moss⟩/.test(textOf(other)) && mine?.isError === true && /shove refused/.test(textOf(mine)),
    "462 shove reads only a refusal that names its target", { other: textOf(other), mine: textOf(mine) }); }

// bot #453: the track moved the body to the spawn before the first step: the legs are planned again from there
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() }); ag.joined = true; ag.ws = { readyState: 1, send() {} };
  ag.replica = { st: { entities: { "@world": { c: { spawn: { pos: [20, 0, 20] } } } } } };
  let asked = 0; ag.request = async (verb: string, args: any) => (verb !== "move" ? { ok: true } : ++asked === 1 ? { refused: { code: "spawn" } } : { ok: true, at: args.to });
  const plannedFrom: number[] = []; const plan0 = ag.planWalk.bind(ag); ag.planWalk = (...a: any[]) => { plannedFrom.push(ag.pos.x); return plan0(...a); };
  const walk = ag.walkTo(2, 2); await tryUntil("the walk replanned from the spawn", () => plannedFrom.length >= 2, { ms: 3000 });
  const still = !!ag.walkDone; ag.stop(); await walk;
  ok(still && JSON.stringify(plannedFrom) === "[0,20]" && /spawn/.test(ag.lastWalkNote ?? ""), "453 a walk arriving at the spawn is planned again from the spawn", { plannedFrom, note: ag.lastWalkNote, still }); }

// bot #462: every targeted presence call (pose {clear}, a ragdoll, a tracks anim) still reports its target's refusal
{ const mk = () => { const ag: any = { name: "me", lastRefusal: null, animEnded() {}, puppet(to: string) { setTimeout(() => { ag.lastRefusal = { ts: Date.now(), text: `${to}'s body isn't taking pose right now` }; }, 0); } }; return ag; };
  const outs = [await handleTool(ctxOf(mk()), "anim", { stop: true, target: "Moss" }), await handleTool(ctxOf(mk()), "anim", { ragdoll: true, target: "Moss" }),
    await handleTool(ctxOf(mk()), "anim", { tracks: { hips: [{ t: 0, q: [0, 0, 0, 1] }] }, dur: 1, target: "Moss" })];
  ok(outs.every((r) => r?.isError === true && /refused/.test(textOf(r))), "462 stop, ragdoll and tracks on a target each report its refusal", outs.map(textOf)); }

// G5-017: help {verb: "force"} says which bodies a blast gates (its push at least BLAST.min, not every body in radius) and
// the other gates body-verbs.js force applies: the body range, a world that runs physics, and punt's own gates on each of
// the nearest things, none further off taking a refused one's place (bot #392 4)
{ const { VERBSPEC } = await import("../../shared/protocol/verb-spec.js"); const { BLAST, bodyRangeWords } = await import("../../shared/protocol/phys-const.js");
  const force = VERBSPEC.force.doc;
  ok(!/each body in radius/.test(force) && force.includes(`${BLAST.min} m/s`) && force.includes(`nearest ${BLAST.things}`) && force.includes(bodyRangeWords()) && /runs physics/.test(force) && /punt's own gates/.test(force) && /none further off/.test(force),
    "G5-017 force's help names the push floor, the loose-thing cap, the body range, the physics gate and punt's gates", force); }

// AGENTS.md allowlisting section: every tool named in the safe/gated lists, Claude Code examples, and smoke check exists in TOOLS
{ const { TOOLS } = await import("../../mcpl/tools.ts");
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const agentsMd = readFileSync(join(import.meta.dir, "../../AGENTS.md"), "utf8");
  const sec = agentsMd.match(/### Allowlisting Eidoverse tools in your harness[\s\S]*?(?=\nEnrollment binds|\n## )/)?.[0] ?? "";
  const valid = new Set(TOOLS.map((t: any) => t.name));
  const safeBullet = sec.match(/- \*\*Safe to auto-allow[\s\S]*?\n- \*\*Prompt/)?.[0] ?? "";
  const gatedBullet = sec.match(/- \*\*Prompt or allow per trust level[\s\S]*?(?=\n\nWhere to allowlist)/)?.[0]?.replace(/\(can mutate[\s\S]*?\)/, "") ?? "";
  const smoke = sec.match(/\*\*First-night smoke check:\*\*[^\n]*(?:\n[^\n]*)*/)?.[0] ?? "";
  const listed = [
    ...[...safeBullet.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]),
    ...[...gatedBullet.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]),
    ...[...sec.matchAll(/"mcp__eidoverse__([a-z_]+)"/g)].map((m) => m[1]),
    ...[...smoke.matchAll(/`([a-z_]+)(?:\s*\{[^}]*\})?`/g)].map((m) => m[1]),
  ];
  const unknown = [...new Set(listed.filter((n) => !valid.has(n)))];
  ok(sec.length > 0 && listed.length >= 30 && unknown.length === 0,
    "AGENTS.md allowlist section names only real mcpl/tools.ts tools", { listedCount: listed.length, unknown }); }

// PR #578: act {verb: "vacate"} routes through HANDLERS.vacate so the agent's body stands up, server occupancy clears,
// and held seats still enforce mayVacate until escape: true (never bypassing the tool to leave the body seated).
{ const seatAgent = (leaveBy?: string) => {
    const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
    ag.joined = true; ag.ws = { readyState: 1, send() {} };
    const sent: [string, any][] = [];
    ag.request = async (verb: string, args: any) => { sent.push([verb, args]); return { ok: true, vacated: true, socket: args?.socket }; };
    ag.entities.set("chair", { id: "chair", model: "", pos: [0, 0, 0], yaw: 0, actor: "test" });
    ag.entities.set("seat", { id: "seat", model: "", pos: [0, 0.5, 0], yaw: 0, actor: "test",
      socket: { name: "seat" }, station: { action: "sit", anim: "sitchair", ...(leaveBy ? { leaveBy } : {}) } });
    ag.mounts.set("seat", { to: "chair", offset: [0, 0.5, 0], yaw: 0 });
    ag.setOccupant({ to: "seat" });
    return { ag, sent };
  };
  const a1 = seatAgent();
  const seatedClip = a1.ag.bodyClip(), seated = a1.ag.bodyStateNow();
  const r1 = await handleTool(ctxOf(a1.ag), "act", { verb: "vacate" });
  const a2 = seatAgent("script");
  const r2 = await handleTool(ctxOf(a2.ag), "act", { verb: "vacate" });
  const heldOcc = a2.ag.myOccupancy?.to, heldClip = a2.ag.bodyClip(), heldSent = a2.sent.length;
  const r3 = await handleTool(ctxOf(a2.ag), "act", { verb: "vacate", args: { escape: true } });
  ok(seatedClip === "sitchair" && seated.support === "held" && seated.posture === "sit"
    && !r1?.isError && a1.ag.myOccupancy === null && !a1.ag.mounts.has("me") && a1.ag.bodyClip() === "idle" && a1.ag.bodyStateNow().posture === undefined
    && a1.sent.length === 1 && a1.sent[0][0] === "vacate" && a1.sent[0][1]?.socket === "seat"
    && r2?.isError === true && heldOcc === "seat" && heldClip === "sitchair" && heldSent === 0
    && !r3?.isError && a2.ag.myOccupancy === null && a2.ag.bodyClip() === "idle" && a2.ag.bodyStateNow().posture === undefined
    && a2.sent.length === 1 && a2.sent[0][0] === "vacate" && a2.sent[0][1]?.socket === "seat",
    "act {verb: \"vacate\"} stands the agent up, sends vacate {socket}, and enforces mayVacate until escape: true",
    { seatedClip, seated, r1: textOf(r1), occ1: a1.ag.myOccupancy, clip1: a1.ag.bodyClip(), state1: a1.ag.bodyStateNow(), sent1: a1.sent, r2: textOf(r2), heldOcc, heldClip, heldSent, r3: textOf(r3), occ2: a2.ag.myOccupancy, sent2: a2.sent }); }

// wake_on_say + earmuffs on activity tool: defaults off, sets & persists both, rejects invalid earmuffs without mutating, and 0/null clears earmuffs
{ const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  const wsSent: any[] = [];
  ag.joined = true; ag.ws = { readyState: 1, send(s: string) { wsSent.push(JSON.parse(s)); } };
  const saved: any[] = [];
  const ctx = { ...ctxOf(ag), rememberActivity: (cfg: any) => saved.push(cfg) };
  const r0 = textOf(await handleTool(ctx, "activity", {}));
  const r1 = textOf(await handleTool(ctx, "activity", { wake_on_say: true, max_hearing_radius: 4 }));
  const rBad = await handleTool(ctx, "activity", { wake_on_say: false, max_hearing_radius: -1 });
  const rOff = textOf(await handleTool(ctx, "activity", { earmuffs: 0 }));   // legacy alias still works
  ok(ag.wakeOnSay === true && ag.maxHearingRadius === null
    && r0.includes("Wake-on-say: off") && r0.includes("Max hearing radius: off")
    && r1.includes("Wake-on-say: on") && r1.includes("Max hearing radius: 4m")
    && rBad?.isError === true
    && rOff.includes("Max hearing radius: off")
    && saved.length === 2 && saved[0]?.wakeOnSay === true && saved[0]?.maxHearingRadius === 4 && saved[1]?.maxHearingRadius === null
    && wsSent.some((m) => m.type === "max-hearing-radius" && m.radius === 4)
    && wsSent.some((m) => m.type === "max-hearing-radius" && m.radius === null),
    "activity {wake_on_say, max_hearing_radius} (and legacy earmuffs alias) defaults off, sets/persists/clears both, and refuses invalid radius without mutating",
    { r0, r1, rBad: textOf(rBad), rOff, saved, wsSent, wakeOnSay: ag.wakeOnSay, maxHearingRadius: ag.maxHearingRadius }); }

console.log(`tool-replies-test: ${fails ? `${fails} failed` : "all ok"}`); process.exit(fails ? 1 : 0);

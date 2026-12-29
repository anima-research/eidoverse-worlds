// editschema — the ONE declaration three surfaces read, proven pure.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/edit-schema-test.ts
//
// Binds: the schema is a function of the folded record (a lamp, a model, a
// mounted thing, a driven thing, unknown comps); channels() flattens every
// num with a dotted address; editOps turns dotted edits into the FEWEST
// door requests (three transform channels = one whole `set transform`;
// a socket is a child entity: the host's Sockets card lists them, del deletes one), honours relative math on the face
// scale (degrees), the door's ranges (a value it takes is written as typed), read-only fields, and never mutates the record
// it reads. Where the old test checked what an edit DOES (a pose, a lock), the
// ops go through the real door on a scratch world (test/harness/scratch-world.ts)
// and the state is read back as the view.
//
// the protocol port (2026-10-06): light-verb lights (kind:'light') and guard/placer are gone — a lamp is a thing
// with a `light` component, guard merged into lock. A lock no longer makes the pose read-only in the schema: the
// door refuses the move (code `locked`), so that is now checked at the door.

import { inspectSchema, channels, editOps, describeSchema, fieldAt, parseEntry, addOps, faceSchema } from "../../shared/edit-schema.js";
import { scratchWorld, flat, foldRecordOf } from "../harness/scratch-world.ts";
import { qHeading } from "../../shared/rot.js";
import { registerDraft } from "../../shared/drafts.js";
import { worldSchema, worldEditOps } from "../../shared/world-entity.js";
import { componentsOf, LIGHT_DEFAULTS } from "../../shared/components.js";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ""}`); }
};
const near = (a: number, b: number, e = 1e-6) => Math.abs(a - b) < e;
// the door ops one edit planned: sets / deletes of one component
const sets = (r: any, comp: string) => flat(r.ops).filter((o: any) => o.verb === "set" && o.args.component === comp);
const dels = (r: any, comp: string) => flat(r.ops).filter((o: any) => o.verb === "delete" && o.args.component === comp);
const val = (r: any, comp: string) => sets(r, comp)[0]?.args.value;

const chair = { model: "furniture/chair.glb", pos: [1, 0, 2], yaw: 1.5708, actor: "r", ts: 1, "local/recipe": { wood: 2 }, lock: true };
// its two socket children (view records): side turned heading 1 rad
const SIDE_Q = [0, 0.479425538604203, 0, 0.8775825618903728];
const seats = { seat: { parent: { to: "c1", offset: [0, 0.5, 0] }, socket: { name: "seat" }, station: {} }, side: { parent: { to: "c1", offset: [0.4, 0.5, 0], q: SIDE_Q }, socket: { name: "side" }, station: {} } };
const chairW = { c1: chair, ...seats };
// a lamp: a thing with a light component (there are no light-verb lights now)
const lamp = { pos: [0, 2, 0], yaw: 0, actor: "r", ts: 1, light: { color: 0xff8800, intensity: 20, range: 6, important: true } };
const swing = { model: "swing.glb", pos: [5, 0, 5], yaw: 0, actor: "r", ts: 1, motion: { type: "pendulum", axis: [1, 0, 0], amp: 0.4, period: 3, t0: 123 }, "motion:plank": { type: "spin", rpm: 10 } };
const cargo = { model: "crate.glb", pos: [9, 9, 9], yaw: 0, actor: "r", ts: 1, parent: { to: "truck", offset: [0, 1, 0] } };

console.log("\nthe fold record is the one input (C7b): every fixture read as `c` gives the schema its view gives");
{
  // (a fixture written with a yaw reaches the ops through qFromYaw once on the view path and twice on the fold path: 1 ulp)
  const J = (v: any) => JSON.stringify(v, (_k, x) => (typeof x === "number" ? +x.toFixed(9) : x));
  for (const [name, rec] of Object.entries({ chair, lamp, swing, cargo })) {
    const c = foldRecordOf(rec);
    check(`${name}: inspectSchema(c) ≡ inspectSchema(view)`, J(inspectSchema(c, name)) === J(inspectSchema(rec, name)));
    check(`${name}: editOps(c) ≡ editOps(view) for a pose + a flag edit`, J(editOps(c, name, { "pos.x": "+=1", "flags.lock": true })) === J(editOps(rec, name, { "pos.x": "+=1", "flags.lock": true })));
  }
  // the authority accepts `delete {component: "transform"}` (review S2-1): a label-only Empty's record is {label} alone —
  // no transform, no model — and must still read as the fold record it is, never as a view
  const bare = Object.assign(Object.create(null), { label: "an empty" });
  check("a record with no transform and no model (transform deleted) is still a fold record: its name reads", fieldAt(inspectSchema(bare, "e1"), "flags.label")?.value === "an empty", JSON.stringify(fieldAt(inspectSchema(bare, "e1"), "flags.label")));
  check("…and componentsOf keeps its Label", componentsOf(bare).components.some((c: any) => c.type === "Label" && c.params.text === "an empty"), JSON.stringify(componentsOf(bare).components.map((c: any) => c.type)));
  const frozen = foldRecordOf(swing); const deep = (x: any) => { if (x && typeof x === "object") { Object.freeze(x); for (const k of Object.keys(x)) deep(x[k]); } }; deep(frozen);
  check("a FROZEN fold record (the client's replica in dev) reads without a throw", (() => { try { inspectSchema(frozen, "s"); editOps(frozen, "s", { "motion.amp": 0.5 }); return true; } catch (e) { return false; } })());
}

console.log("\nschema is a function of the record:");
{
  const s = inspectSchema(chair, "c1", { world: chairW });
  const G = s.groups.map((g) => g.group);
  // step 3: the channel box's Rotate channels are their own group, `rot` (test/shared/channel-box-test.ts)
  check("a chair: pos · rot · parent · flags · sockets · hmat (its Material card, R 10-10) · comp", JSON.stringify(G) === '["pos","rot","parent","flags","sockets","hmat","comp"]', JSON.stringify(G));
  check("locked → transform stays editable and says moving it asks first (the door decides, §7 Locks)", fieldAt(s, "pos.x")!.disabled !== true && /locked — moving it asks first/.test(fieldAt(s, "pos.x")!.hint), JSON.stringify(fieldAt(s, "pos.x")));
  // 09-23: raw rows are `json` fields (multi-line, validated as you type), no longer single-line text
  check("unknown comp 'local/recipe' is a raw-JSON field; sockets/lock are NOT duplicated there", fieldAt(s, "comp.local/recipe")?.t === "json" && !fieldAt(s, "comp.sockets") && !fieldAt(s, "comp.lock"));
  check("sockets: one row per socket child (its id, its name), no per-slot channels (each child is edited as itself)", fieldAt(s, "sockets.slots")?.t === "list" && JSON.stringify(fieldAt(s, "sockets.slots")?.rows.map((r: any) => [r.id, r.label])) === '[["seat","seat"],["side","side"]]' && !fieldAt(s, "sockets.side|rot|1") && fieldAt(s, "sockets.add")?.t === "btn", JSON.stringify(fieldAt(s, "sockets.slots")));
  check("…and no sockets card without socket children", !inspectSchema(chair, "c1", { world: { c1: chair } }).groups.some((g: any) => g.group === "sockets"));
  const l = inspectSchema(lamp, "lamp");
  check("a lamp: a light group from the component's values", fieldAt(l, "light.intensity")?.value === 20 && fieldAt(l, "light.important")?.value === true && fieldAt(l, "light.range")?.value === 6);
  // an older light (no intensity, no decay) draws at 16 / 1.7 (components.js lightOf): the row shows what draws, and still offers the registry default as its reset (#147)
  const old = inspectSchema({ ...lamp, light: { color: 0xff8800, range: 6 } }, "old");
  check("an older lamp's rows show the drawn 16 / 1.7, not the registry default", fieldAt(old, "light.intensity")?.value === 16 && fieldAt(old, "light.decay")?.value === 1.7 && fieldAt(old, "light.intensity")?.def === LIGHT_DEFAULTS.intensity, JSON.stringify([fieldAt(old, "light.intensity"), fieldAt(old, "light.decay")]));
  // a deg field's limits print in degrees too, never the registry's raw radians beside a ° value (#473)
  const dd = describeSchema(inspectSchema({ model: "door.glb", pos: [0, 0, 0], yaw: 0, actor: "r", ts: 1, openable: { angle: Math.PI / 2 } }, "d"));
  check("describeSchema: an Openable angle's limits read -180°…180°, not -3.14…3.14", /openable\.angle = 90°  \(-180°…180°\)/.test(dd) && !/3\.14/.test(dd), dd.split("\n").filter((l) => /openable\.angle/.test(l)).join(" || "));
  const w = inspectSchema(swing, "s");
  // a pendulum about x (no pivot) swings rotate x: that channel is driven; its position isn't, and shows the rest pose
  const wRot = w.groups.flatMap((g: any) => g.fields).find((f: any) => f.label === "rotate x");
  check("a driven thing: the channel its pendulum swings is tinted (rotate x), its position is not, and shows the rest pose", wRot?.driven === "motion" && !fieldAt(w, "pos.x")!.driven && fieldAt(w, "pos.x")!.value === 5, JSON.stringify({ rot: wRot?.driven, pos: fieldAt(w, "pos.x")?.driven }));
  check("motion group covers the whole comp AND the part", fieldAt(w, "motion.amp")?.t === "num" && fieldAt(w, "motion.plank|degPerSec")?.value === 60);
  check("axis vector reads back as a name", fieldAt(w, "motion.axis")?.value === "x");
  const m = inspectSchema(cargo, "k");
  // a child's transform is LOCAL to its parent and editable — the mount's offset, not the fold's pre-mount pos
  check("mounted → transform is local (the mount offset), editable, and says which parent", !fieldAt(m, "pos.x")!.disabled && fieldAt(m, "pos.y")!.value === 1 && fieldAt(m, "pos.x")!.value === 0
    && m.groups.find((g: any) => g.group === "pos")!.local === "truck" && fieldAt(m, "parent.to")!.value === "truck");
  check("null record → empty", inspectSchema(null, "zz").groups.length === 0);
  const ch = channels(w);
  check("channels(): every num, dotted", ch.length >= 8 && ch.every((c) => c.t === "num" && c.key.includes(".")) && ch.some((c) => c.key === "motion.period"));
}

console.log("\nedits → the fewest door ops:");
{
  const unlocked = { ...chair, ...chair.comp, lock: undefined };
  const r = editOps(unlocked, "c1", { "pos.x": "+=1", "pos.z": 4, "pos.yaw": "45" });   // 45°: the chair faces 90° now, so the typed heading must land
  const p = sets(r, "transform");
  check("three transform edits = ONE whole set transform {pos, q, scale}", p.length === 1 && flat(r.ops).length === 1 && p[0].args.value.pos.length === 3 && p[0].args.value.q.length === 4 && p[0].args.value.scale.length === 3, JSON.stringify(r));
  check("…x relative, z absolute, yaw typed in degrees → a q whose heading is π/4", p[0] && p[0].args.value.pos[0] === 2 && p[0].args.value.pos[2] === 4 && near(qHeading(p[0].args.value.q), Math.PI / 4, 1e-4), JSON.stringify(p[0]?.args));
  check("…scale carried unchanged", JSON.stringify(p[0]?.args.value.scale) === "[1,1,1]");
  // the RESULT, through the door: the chair stands at (2, 0, 4) facing +45°
  const W = scratchWorld("editschema").seed({ c1: unlocked });
  const sent = W.send(r.ops[0]);
  const after = W.rec("c1");
  check("…through the door: the chair stands at (2,0,4), heading 45°", sent.ok && JSON.stringify(after.pos) === "[2,0,4]" && near(after.yaw, Math.PI / 4, 1e-3) && after.scale === 1, JSON.stringify([sent.refused, after]));
  const byName = editOps(unlocked, "c1", { "pos.yaw": "-1.5708rad" }), junk = editOps(unlocked, "c1", { "pos.yaw": "90abc" });
  check("…a heading typed as radians by name lands as that heading; one with text after the number is refused by name, nothing sent",
    near(qHeading(sets(byName, "transform")[0]?.args.value.q ?? [0, 0, 0, 1]), -Math.PI / 2, 1e-4) && !junk.ops.length && /heading: "90abc" is not a number of degrees/.test(junk.errors[0] ?? ""), JSON.stringify([byName.errors, junk]));
  // a heading and an Euler channel typed together both land (the heading was dropped for the old q's)
  { const e0 = { ...unlocked, yaw: 0 }, qOf = (r: any) => sets(r, "transform")[0]?.args.value.q;
    const both = qOf(editOps(e0, "c1", { "pos.yaw": "90", "rot.x": "30" })), q1 = qOf(editOps(e0, "c1", { "pos.yaw": "90" }));
    const twoStep = q1 && qOf(editOps({ ...e0, q: q1, yaw: qHeading(q1) }, "c1", { "rot.x": "30" })), rotOnly = qOf(editOps(e0, "c1", { "rot.x": "30" }));
    const same = (a: number[], b: number[]) => !!a && !!b && Math.abs(Math.abs(a.reduce((t, v, i) => t + v * b[i], 0)) - 1) < 1e-6;
    check("heading 90° and rot.x 30° in one edit = the heading, then the tilt (not the tilt alone)", same(both, twoStep) && !same(both, rotOnly), JSON.stringify({ both, twoStep, rotOnly })); }
  // a lock: the planner lets the door ask (no doorLocks gate any more); the door refuses the move and nothing changes
  const rl = editOps(chair, "c1", { "pos.x": 3 });
  check("a locked thing still plans its move (one set transform, no planner error)", rl.errors.length === 0 && sets(rl, "transform").length === 1, JSON.stringify(rl));
  const WL = scratchWorld("editschema").seed({ c1: chair });
  const refused = WL.send(rl.ops[0]);
  check("…and the door refuses it `locked`; the chair hasn't moved", refused.ok === false && refused.refused?.code === "locked" && WL.rec("c1").pos[0] === 1, JSON.stringify(refused));
  const through = WL.send(rl.ops[0], { throughLock: true });
  check("…with throughLock (the person answered \"move anyway\") it moves, lock kept", through.ok && WL.rec("c1").pos[0] === 3 && WL.rec("c1").lock === true,   /* lock true is stored as true: recut B2 */ JSON.stringify(through.refused));
  // a host's sockets are its socket children, each edited as itself (its pos, rot): read and sent against a real world's state
  const WS = scratchWorld("editschema").seed({ c1: unlocked, ...seats }); const SE = WS.state().entities;
  const kid = (name: string) => Object.keys(WS.state().entities).find((k) => WS.state().entities[k].c.parent?.to === "c1" && WS.state().entities[k].c.socket?.name === name);
  const seatId = kid("seat"), sideId = kid("side");
  const r1 = editOps(SE[seatId].c, seatId, { "pos.y": "+=0.1" }, { world: SE }), r2 = editOps(SE[sideId].c, sideId, { "pos.yaw": "*=2" }, { world: SE });
  const ts = [...sets(r1, "transform"), ...sets(r2, "transform")];
  check("a socket child's pos and heading are its own transform (local to its host), one set transform each", flat(r1.ops).length === 1 && flat(r2.ops).length === 1 && ts.length === 2
    && ts[0].args.id === seatId && near(ts[0].args.value.pos[1], 0.6) && ts[1].args.id === sideId && near(ts[1].args.value.q[1], Math.sin(1)) && near(ts[1].args.value.q[3], Math.cos(1)) && ts[1].args.value.pos[0] === 0.4, JSON.stringify([r1, r2]));
  const old = editOps(SE.c1.c, "c1", { "sockets.seat|pos|1": 0.7 }, { world: SE });
  check("the old slot address is an error naming the child's own fields, nothing sent", !old.ops.length && /a socket is a thing of its own/.test(old.errors[0] ?? ""), JSON.stringify(old));
  const sentS = WS.sendAll([...r1.ops, ...r2.ops]);
  check("…through the door: the seat child stands at y 0.6, the side child turned to 2 rad, both still c1's", sentS.ok && near(WS.state().entities[seatId].c.transform.pos[1], 0.6) && near(WS.state().entities[sideId].c.transform.q[1], Math.sin(1)) && WS.state().entities[sideId].c.parent?.to === "c1", JSON.stringify(sentS.refused));
  const rd = editOps(WS.state().entities.c1.c, "c1", { "sockets.del": "seat" }, { world: WS.state().entities });
  check("del deletes that socket child and keeps the rest (no set sockets)", flat(rd.ops).length === 1 && flat(rd.ops)[0].verb === "delete" && flat(rd.ops)[0].args.id === seatId && flat(rd.ops)[0].args.component === undefined, JSON.stringify(rd));
  const sentD = WS.sendAll(rd.ops);
  check("…through the door the seat is gone and the side stays", sentD.ok && !kid("seat") && kid("side") === sideId, JSON.stringify(sentD.refused));
  const rd2 = editOps(WS.state().entities.c1.c, "c1", { "sockets.del": "side" }, { world: WS.state().entities });
  check("deleting the last slot deletes its child: no delete sockets (that spelling is gone)", flat(rd2.ops).length === 1 && flat(rd2.ops)[0].verb === "delete" && flat(rd2.ops)[0].args.id === sideId && dels(rd2, "sockets").length === 0, JSON.stringify(rd2));
  const rL = editOps(lamp, "lamp", { "light.intensity": "-=10%", "light.daytime": true, "light.color": "#00ff00" });
  const lv = sets(rL, "light");
  check("light edits = ONE set light: intensity 18, daytime full (was day:false), color parsed, range and important kept", lv.length === 1 && flat(rL.ops).length === 1 && lv[0].args.value.intensity === 18 && lv[0].args.value.daytime === "full" && lv[0].args.value.color === 0x00ff00 && lv[0].args.value.range === 6 && lv[0].args.value.important === true, JSON.stringify(lv));
  // the Light card's kind, cone and shadows (review 12-10: "light.kind: no such field"); rows follow the kind, as Unity's Light
  { const store = (over: any, L: any = { intensity: 20 }) => { const g = inspectSchema({ ...lamp, light: L }, "k", { giOver: () => over }); return [fieldAt(g, "light.status")?.value, fieldAt(g, "light.store")?.label]; };
    check("a lamp in a GI volume says where its bake stands and can bake it again; one in none, and a sun, say nothing",
      store({ is: "stale", why: "x" }).join() === "out of date,Bake" && store({ is: "none" })[1] === "Bake" && !store(null)[1] && !store({ is: "baked" }, { kind: "directional", intensity: 2 })[1]); }
  const kinds = (L: any) => { const g = inspectSchema({ ...lamp, light: L }, "k"); return ["kind", "range", "angle", "inner", "cookie", "shadows", "size", "daytime", "bakeMode", "skyMode", "angularDistance"].map((k) => fieldAt(g, `light.${k}`) ? k : "-").join(" "); };
  const rK = editOps(lamp, "lamp", { "light.kind": "spot", "light.angle": 30, "light.inner": 10, "light.shadows": true }), kv = sets(rK, "light")[0]?.args.value;
  const rKx = editOps(lamp, "lamp", { "light.kind": "area" });
  const sunL = { ...lamp, light: { kind: "directional", intensity: 2 } }, rS = editOps(sunL, "k", { "light.skyMode": "light-and-sky" });
  { const old = { ...lamp, light: { kind: "directional", intensity: 2, skyMode: "light-and-sky" } }, w = sets(editOps(old, "k", { "light.intensity": 3 }), "light")[0]?.args.value;
    check("a sun put in the sky is coloured by the air from then on, and one that was there keeps the colour it was given (R 12-23)", sets(rS, "light")[0]?.args.value.atmosphere === true && w?.intensity === 3 && w.atmosphere === undefined
      && fieldAt(inspectSchema(old, "k"), "light.atmosphere")?.t === "check" && !fieldAt(inspectSchema(sunL, "k"), "light.atmosphere")); }
  check("light kind, cone and shadows: point shows kind/range/shadows, spot adds the cone, a sun drops reach, cone, shadows and the day cycle and has its part in the sky, a list that can be picked from; one edit makes a point a spot with a 30° cone (inner 10°) that casts; an unknown kind is refused",
    kinds({ intensity: 20 }) === "kind range - - - shadows size daytime bakeMode - -" && kinds({ kind: "spot", intensity: 20 }) === "kind range angle inner cookie shadows size daytime bakeMode - -" && kinds({ kind: "directional", intensity: 2 }) === "kind - - - - - - - - skyMode angularDistance"
      && fieldAt(inspectSchema(sunL, "k"), "light.skyMode")?.t === "enum" && !rS.errors.length && sets(rS, "light")[0]?.args.value.skyMode === "light-and-sky"
      && fieldAt(inspectSchema({ ...lamp, light: { kind: "spot", angle: 0.5 } }, "k"), "light.angle")?.value === 0.5 && fieldAt(inspectSchema(lamp, "lamp"), "light.kind")?.value === "point"
      && !rK.errors.length && kv?.kind === "spot" && near(kv.angle, Math.PI / 6, 1e-6) && near(kv.inner, Math.PI / 18, 1e-6) && kv.shadows === true && kv.range === 6
      && rKx.errors.length === 1 && !rKx.ops.length,
    JSON.stringify({ point: kinds({ intensity: 20 }), spot: kinds({ kind: "spot" }), sun: kinds({ kind: "directional" }), errs: [rK.errors, rKx.errors], kv }));
  { const says = (ent: any, live = {}) => (inspectSchema(ent, "k", live).groups.find((g: any) => g.group === "light")?.fields.find((f: any) => f.label === "mode") as any), cart = { pos: [0, 0, 0], motion: { type: "spin" } };
    const still = says(lamp), carried = says({ ...lamp, grabbable: {} }), riding = says({ ...lamp, parent: { to: "cart" } }, { world: { cart } }), set = editOps(lamp, "lamp", { "light.bakeMode": "disabled" });
    check("a lamp's card offers Realtime, Mixed and Baked; one that moves, itself or on what carries it, says it is Realtime, and offers nothing",
      still?.t === "enum" && still.value === "dynamic" && [carried, riding].every((f) => f?.t === "info" && /Realtime/.test(f.value) && /moves/.test(f.value)) && sets(set, "light")[0]?.args.value.bakeMode === "disabled" && sets(editOps(lamp, "lamp", { "light.bakeMode": "static" }), "light")[0]?.args.value.bakeMode === "static" && editOps(lamp, "lamp", { "light.bakeMode": "baked" }).errors.length === 1, JSON.stringify([still, carried, riding, set])); }
  // round 2 (cold read S6, S9): a kind brings its own brightness; a field the kind doesn't read is refused; a spot's inner stays inside its cone
  { const iv = (r: any) => sets(r, "light")[0]?.args.value?.intensity;
    const toSun = editOps(lamp, "lamp", { "light.kind": "directional" }), toSunAt = editOps(lamp, "lamp", { "light.kind": "directional", "light.intensity": 4 });
    const toLamp = editOps({ ...lamp, light: { kind: "directional", intensity: 2.6 } }, "s", { "light.kind": "point" });
    const coneOnPoint = editOps(lamp, "lamp", { "light.angle": 30 }), reachOnSun = editOps({ ...lamp, light: { kind: "directional", intensity: 2.6 } }, "s", { "light.range": 5 });
    const spot = { ...lamp, light: { kind: "spot", intensity: 20, angle: Math.PI / 4, inner: 0.2 } };
    const wide = editOps(spot, "sp", { "light.inner": 50 }), narrow = editOps(spot, "sp", { "light.angle": 5 }), fine = editOps(spot, "sp", { "light.inner": 30 });
    const W = scratchWorld("editschema-cone"), made = W.call("create", { id: "$s", components: { light: { kind: "spot", angle: 0.5, inner: 0.6 } } }), sun = W.call("create", { id: "$d", components: { light: { kind: "directional" } } });
    const sunI = sun.ok ? W.state().entities[sun.ids?.$d ?? Object.values(sun.ids ?? {})[0]]?.c.light?.intensity : null;
    check("light by kind: a point made a sun takes 2.6 (the sky's noon), unless the edit sets one; a sun made a point takes 25.93; the door writes a new sun 2.6; a point refuses a cone and a sun a range; inner at or past the cone half-angle is refused (editor and door) with why, inside it is fine",
      iv(toSun) === 2.6 && iv(toSunAt) === 4 && iv(toLamp) === 25.93 && sunI === 2.6
        && !coneOnPoint.ops.length && /a point light doesn't use angle\. Only a spot light does/.test(coneOnPoint.errors[0] ?? "") && !reachOnSun.ops.length && /a directional light doesn't use range/.test(reachOnSun.errors[0] ?? "")
        && !wide.ops.length && /inner angle \(50°\) must be smaller than its cone half-angle \(45°\)/.test(wide.errors.join(" ")) && !narrow.ops.length && narrow.errors.length === 1 && !fine.errors.length && fine.ops.length === 1
        && !made.ok && made.refused?.code === "bounds" && /must be smaller than its cone half-angle/.test(made.refused?.reason ?? ""),
      JSON.stringify({ toSun: iv(toSun), toSunAt: iv(toSunAt), toLamp: iv(toLamp), sunI, cone: coneOnPoint.errors, reach: reachOnSun.errors, wide: wide.errors, narrow: narrow.errors, fine: fine.errors, door: made.refused ?? made.ok })); }
  // round 3/4 (cold reads S-1, S-4, B1): one default per kind for the card, and one table of what each kind reads; the door's resolve
  // drops what the written kind doesn't read (a spot made a point loses its cone in the stored value), never refuses it
  { const C = await import("../../shared/components.js"), Z = await import("../../shared/zone.js");
    const sunRow = fieldAt(inspectSchema({ ...lamp, light: { kind: "directional", intensity: 1 } }, "s"), "light.intensity");
    const W = scratchWorld("editschema-kinds"), idOf = (r: any) => Object.values(r.ids ?? {})[0] as string;
    const sp = idOf(W.call("create", { id: "$sp", components: { light: { kind: "spot", intensity: 20, range: 6, angle: 0.5, inner: 0.1 } } }));
    const lp = idOf(W.call("create", { id: "$lp", components: { light: { kind: "point", intensity: 20, range: 6, important: true } } }));
    const sendAll = (id: string, edits: any) => { const r = editOps(W.state().entities[id].c, id, edits); return r.errors.length ? { errors: r.errors } : W.sendAll(r.ops); };
    const toPoint: any = sendAll(sp, { "light.kind": "point" }), toSun: any = sendAll(lp, { "light.kind": "directional" });
    const P = W.state().entities[sp].c.light, S = W.state().entities[lp].c.light;
    const pt = W.call("create", { id: "$p", components: { light: { kind: "point", angle: 0.5 } } }), dl = W.call("create", { id: "$d", components: { light: { kind: "directional", range: 5, shadows: true } } });
    const ptL = pt.ok ? W.state().entities[idOf(pt)]?.c.light : null, dlL = dl.ok ? W.state().entities[idOf(dl)]?.c.light : null;
    const st = { entities: { s: { c: { light: { kind: "directional" }, transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } } } } };
    check("one default and one table per kind: a sun's brightness resets to 2.6; through the door a spot made a point keeps its range and drops its cone, a lamp made a sun keeps only a sun's fields at 2.6; a point sent a cone and a sun sent a range and shadows are written without them, saying so; a sun with no intensity reads 2.6 in lightOf and lookOf",
      sunRow?.def === 2.6 && toPoint.ok && !("angle" in P) && !("inner" in P) && P.range === 6 && toSun.ok && JSON.stringify(Object.keys(S).sort()) === '["color","intensity","kind"]' && S.intensity === 2.6
        && pt.ok && ptL && !("angle" in ptL) && JSON.stringify(pt).includes('"dropped":["angle"]') && dl.ok && dlL && !("range" in dlL) && !("shadows" in dlL)
        && C.lightOf({ light: { kind: "directional" } })?.intensity === 2.6 && Z.lookOf(st)?.sun?.intensity === 2.6,
      JSON.stringify({ def: sunRow?.def, toPoint: toPoint.refused ?? toPoint.errors ?? P, toSun: toSun.refused ?? toSun.errors ?? S, pt: pt.refused ?? ptL, dl: dl.refused ?? dlL, notes: (pt as any).notes })); }
  const rM = editOps(swing, "s", { "motion.amp": "+=10", "motion.plank|degPerSec": 90 });
  const mv = sets(rM, "motion"), cv = sets(rM, "motion:plank");
  check("whole motion → set motion keeping t0; part → set motion:plank; rpm retired", mv.length === 1 && mv[0].args.value.t0 === 123 && near(mv[0].args.value.amp, 0.4 + 10 / 180 * Math.PI, 1e-4) && cv.length === 1 && cv[0].args.value.degPerSec === 90 && cv[0].args.value.rpm === undefined, JSON.stringify(rM));
  const rR = editOps(swing, "s", { "motion.rest": 1 });
  check("rest → delete motion", dels(rR, "motion").length === 1 && flat(rR.ops).length === 1, JSON.stringify(rR));
  const rF = editOps(swing, "s", { "flags.label": "  the swing ", "flags.hidden": "yes", "comp.+": "notice", "comp.nope": "{bad json" });
  check("label trimmed, hidden as comp true, + adds an empty comp, bad JSON reported", val(rF, "label") === "the swing" && val(rF, "hidden") === true && JSON.stringify(val(rF, "notice")) === "{}" && rF.errors.some((e: string) => /comp\.nope/.test(e)), JSON.stringify(rF));
  check("a scale below the slider's 0.01 is written as typed (a mirror, which the door takes)", JSON.stringify(val(editOps({ ...chair }, "c1", { "pos.scale": -3 }), "transform")?.scale) === "[-3,-3,-3]");
  check("an unknown field is an error, not an op", (() => { const x = editOps(chair, "c1", { "light.intensity": 3 }); return x.errors.length === 1 && !x.ops.length; })());
  check("a viewport gesture (sockets.add) is refused with guidance", /gesture/.test(editOps(chair, "c1", { "sockets.add": 1 }, { world: chairW }).errors[0] ?? ""));
  const before = JSON.stringify(chair);
  editOps(chair, "c1", { "sockets.seat|pos|0": 9, "flags.lock": false, "comp.local/recipe": "{\"wood\":3}" });
  check("editOps never mutates the record", JSON.stringify(chair) === before);
}

console.log("\nref field (look-at.target): a pick names another entity as a value (batch 2: the wire name is look-at):");
{
  const looker = { pos: [0, 0, 0], yaw: 0, scale: 1, "look-at": { target: "lamp3" } };
  const sl = inspectSchema(looker, "w1");
  check("a look-at comp declares a ref field carrying its target id", fieldAt(sl, "look-at.target")?.t === "ref" && fieldAt(sl, "look-at.target")?.value === "lamp3", JSON.stringify(fieldAt(sl, "look-at.target")));
  const viewer = inspectSchema({ pos: [0, 0, 0], yaw: 0, scale: 1, "look-at": { target: "@viewer" } }, "w2");
  check("a look-at at the viewer → the ref is empty and the chip says the viewer", fieldAt(viewer, "look-at.target")?.value === null && fieldAt(viewer, "look-at.target@")?.value === "@viewer", JSON.stringify(fieldAt(viewer, "look-at.target@")));
  // a rate in rad/s reads in degrees per second, not degrees: look-at.speed (the registry's rad/s) and a particle param
  // bound to rotation.velocity; a param bound to an angle (rotation.angle) stays degrees
  { const doc = { emitters: { e: { rotation: { velocity: 1 } } }, params: { spin: { type: "number", min: 0, max: 10, to: [{ path: "emitters.e.rotation.velocity" }] }, tilt: { type: "number", min: 0, max: 3, to: [{ path: "emitters.e.rotation.angle" }] } } };
    const rates = inspectSchema({ ...looker, "look-at": { target: "lamp3", speed: Math.PI }, particles: { effect: "sha256:" + "ab".repeat(32), params: { spin: Math.PI, tilt: 0.5 } } }, "w3", { effects: () => doc });
    const txt = describeSchema(rates), face = faceSchema(rates);
    check("a rad/s row reads °/s in the text and the json, an angle row °: look-at.speed and a spin param 180°/s, a tilt param 28.65°",
      /look-at\.speed = 180°\/s/.test(txt) && /param\|spin = 180°\/s/.test(txt) && /param\|tilt = 28\.65°  /.test(txt) && fieldAt(face, "look-at.speed")?.unit === "°/s" && fieldAt(face, "particles.param|tilt")?.unit === "°",
      txt.split("\n").filter((l) => /speed|param\|/.test(l)).join(" | ")); }
  check("no look-at comp → no ref field", !fieldAt(inspectSchema({ pos: [0,0,0], yaw: 0, scale: 1 }, "w3"), "look-at.target"));
  const rset = editOps({ pos: [0,0,0], yaw: 0, scale: 1, "look-at": { target: "@viewer" } }, "w2", { "look-at.target": "lamp3" });
  const lv = sets(rset, "look-at");
  check("picking a target = ONE set look-at carrying the target", lv.length === 1 && flat(rset.ops).length === 1 && lv[0].args.value.target === "lamp3", JSON.stringify(rset));
  const rclr = editOps({ pos: [0,0,0], yaw: 0, scale: 1, "look-at": { target: "lamp3" } }, "w1", { "look-at.target": null });
  check("clearing the target removes the look-at comp", dels(rclr, "look-at").length === 1, JSON.stringify(rclr));
}
console.log("\nthe survivors of the mutation sweep, bound:");
{
  const before = JSON.stringify(swing);
  const r = editOps(swing, "s", { "pos.x": "+=1", "motion.amp": "+=5", "motion.plank|degPerSec": 1 });
  check("editing pos and motion never mutates the record (pos array, motion bags)", JSON.stringify(swing) === before && val(r, "transform").pos[0] === 6);
  const unlocked = { ...chair, ...chair.comp, lock: undefined };
  check("comp.<type> = '' REMOVES the component", dels(editOps(unlocked, "c1", { "comp.local/recipe": "" }), "local/recipe").length === 1);
  check("flags.lock false → delete lock; 'no'/'off'/'false' strings read as false", dels(editOps(chair, "c1", { "flags.lock": false }), "lock").length === 1
    && (() => { const h = { ...unlocked, ...unlocked.comp, hidden: true, lock: true };
      return dels(editOps(h, "c1", { "flags.hidden": "no" }), "hidden").length === 1 && dels(editOps(h, "c1", { "flags.lock": "off" }), "lock").length === 1 && dels(editOps(h, "c1", { "flags.hidden": "false" }), "hidden").length === 1; })());
  check("…and clearing a flag that isn't set sends nothing (no delete of an absent component)", editOps(unlocked, "c1", { "flags.hidden": "no" }).ops.length === 0);
  check("comp.+ of a type already there is refused; comp.+ '' is ignored", /already has/.test(editOps(unlocked, "c1", { "comp.+": "local/recipe" }).errors[0] ?? "") && editOps(unlocked, "c1", { "comp.+": "" }).ops.length === 0);
  check("sockets.del of a missing socket is an error, nothing sent", editOps(unlocked, "c1", { "sockets.del": "nope" }, { world: chairW }).ops.length === 0 && /no socket "nope"/.test(editOps(unlocked, "c1", { "sockets.del": "nope" }, { world: chairW }).errors[0] ?? ""));
  check("remove.sockets deletes every socket child", JSON.stringify(flat(editOps(unlocked, "c1", { "remove.sockets": true }, { world: chairW }).ops)) === '[{"verb":"delete","args":{"id":"seat"}},{"verb":"delete","args":{"id":"side"}}]');
  const ch = channels(inspectSchema(swing, "s"));
  check("channels() carries the group and lists pos before motion", ch[0].group === "pos" && ch.findIndex((c) => c.group === "motion") > ch.findIndex((c) => c.group === "pos"));
  check("flags.clickthrough writes the clickthrough comp (true); off writes no true", val(editOps(unlocked, "c1", { "flags.clickthrough": true }), "clickthrough") === true && sets(editOps(unlocked, "c1", { "flags.clickthrough": false }), "clickthrough").every((o: any) => o.args.value !== true));
  { const signed = { ...unlocked, ...unlocked.comp, text: { text: "hi" } };
    check("text.outlineColor is a colour the card writes", val(editOps(signed, "c1", { "text.outlineColor": "#ff8800" }), "text")?.outlineColor === 0xff8800); }
  const fire = { ...chair, particles: { preset: "fire", count: 150, origin: [0, 0.25, 0] } };
  // R 10-07 + PROTOCOL §9.2: an older value is written back in today's shape on its first edit, preserving its stored legacy origin as `at` so the emitter doesn't silently jump to the host origin
  const pr = editOps(fire, "c1", { "particles.scale": 1.5, "particles.param|count": 900, "particles.param|quality": "low" });
  const pv = sets(pr, "particles");
  check("particles: an older value is edited in today's shape (scale, params; stored legacy origin carried as at), a count past the door's 600 refused in its words (the old 150 stays), quality passes through — ONE set", pv.length === 1 && flat(pr.ops).length === 1 && pv[0].args.value.scale === 1.5 && JSON.stringify(pv[0].args.value.at) === "[0,0.25,0]" && fire.particles.origin[1] === 0.25 && pv[0].args.value.params.count === 150 && pr.errors.length === 1 && /count is a number 1\.\.600/.test(pr.errors[0]) && pv[0].args.value.params.quality === "low" && pv[0].args.value.effect === "fire" && !("preset" in pv[0].args.value), JSON.stringify(pv));
  const sw = sets(editOps({ ...chair, particles: { effect: "fire", params: { count: 90 } } }, "c1", { "particles.effect": "smoke" }), "particles");
  check("particles: changing the effect drops the old effect's params (another effect's knobs aren't these)", sw[0]?.args.value.effect === "smoke" && sw[0]?.args.value.params === undefined, JSON.stringify(sw));
  const st = sets(editOps({ ...chair, particles: { effect: "fire" } }, "c1", { "particles.playing": false }), "particles");
  check("particles: playing off is written (the living finish)", st[0]?.args.value.playing === false, JSON.stringify(st));
  const keepAt = editOps({ ...chair, particles: { effect: "fire", playing: true, scale: 1, at: [0, 0.25, 0] } }, "c1", { "particles.playing": false });
  const keepAtVal = sets(keepAt, "particles")[0]?.args.value;
  check("particles: editor round-trip on a stored particles.at leaves at unchanged (no silent move to host origin)", !keepAt.errors.length && keepAtVal?.playing === false && JSON.stringify(keepAtVal?.at) === "[0,0.25,0]", JSON.stringify({ errors: keepAt.errors, v: keepAtVal }));
  check("particles.out removes it", dels(editOps(fire, "c1", { "particles.out": 1 }), "particles").length === 1);
  const tc = val(editOps(swing, "s", { "motion.type": "spin" }), "motion");
  check("a motion type change keeps t0/axis, DROPS the old type's params, refuses an unknown type", tc.type === "spin" && tc.t0 === 123 && tc.axis && tc.amp === undefined && tc.period === undefined && /type must be/.test(editOps(swing, "s", { "motion.type": "wobble" }).errors[0] ?? ""), JSON.stringify(tc));
  const dm = describeSchema(inspectSchema(swing, "s"));
  check("describeSchema: degrees to two places (0.4 rad is 22.92°, so a value read back and written moves nothing), enum options, the driven suffix, action lines", /motion\.amp = 22\.92°/.test(dm) && /motion\.type = pendulum  \[pendulum\|spin/.test(dm) && /rest pose — driven by motion/.test(dm) && /motion\.rest: action/.test(dm), dm.split("\n").filter((l) => /motion\.(amp|type|rest)|pos\.x/.test(l)).join(" || "));
}

console.log("\ndescribeSchema reads like an inspector:");
{
  const t = describeSchema(inspectSchema(lamp, "lamp"));
  check("names dotted addresses with values and units", /light\.intensity = 20/.test(t) && /light\.range = 6 m/.test(t) && /pos\.y = 2 m/.test(t));
  check("says how to edit", /edit \{id, set:/.test(t));
  check("names what each group writes in the protocol's terms (set <component>), not a v1 verb", /light \(light\.\* → set light\)/.test(t) && /\(pos\.\* → set transform\)/.test(t) && !/→ (place|mount|comp|light)\)/.test(t), t.split("\n").filter((l) => /→/.test(l)).join(" || "));
  const t2 = describeSchema(inspectSchema(cargo, "k"));
  check("a child says its frame and its parent", /frame: local to its parent, truck/.test(t2) && /parent\.to = truck/.test(t2));
  // a read-only field: an occupant on a carrier's MOVING PART socket (its pose is baked at the part's phase)
  const world = { truck: { model: "truck.glb", pos: [0, 0, 0], yaw: 0, sockets: { bed: { pos: [0, 1, 0], yaw: 0, part: "arm" } } },
    k: { ...cargo, parent: { to: "truck", socket: "bed" } } };
  const t3 = describeSchema(inspectSchema(world.k, "k", { world }));
  check("read-only fields say why (a part-socket occupant)", /read-only: rides truck's moving part arm/.test(t3), t3.split("\n").filter((l) => /pos\.x/.test(l)).join(" || "));
  const lw = { ...world, k: { ...world.k, lock: true } }, t3l = describeSchema(inspectSchema(lw.k, "k", { world: lw }));
  check("a locked part-socket occupant (an old-spelling record: parent.socket names the carrier's socket) gives the reason its fields are read-only (it rides the part), not the lock", /read-only: rides truck's moving part arm/.test(t3l) && !/read-only: locked/.test(t3l), t3l.split("\n").filter((l) => /pos\.x/.test(l)).join(" || "));
  const t4 = describeSchema(inspectSchema({ ...cargo, lock: true }, "k"));
  check("a locked thing is NOT read-only in the description (the door asks; §7 Locks)", !/read-only/.test(t4) && /pos\.x = 0/.test(t4), t4.split("\n").filter((l) => /pos\.x/.test(l)).join(" || "));
  // a typed value is read whole: parseFloat read "1.5708rad" as 1.5708° and "90abc" as 90. One table over the cases.
  const DEG = { deg: true }, M = { unit: "m" };
  const typed: [string, unknown, number | null, object?][] = [
    ["a number", 4, 4], ["garbage", "x", null], ["hex", "0x10", null], ["trailing text, not dropped", "90abc", null, DEG],
    ["a degree row's own unit", "90°", 90, DEG], ["…as deg", "+=90deg", 90, DEG], ["radians only by name", "1.5708rad", 1.5708 * 180 / Math.PI, DEG],
    ["no radians in relative math", "+=0.1rad", null, DEG], ["radians on a metre row", "1rad", null, M], ["a metre row's own unit", "2 m", 2, M], ["relative math past the largest number", "+=1e309", null],
  ];
  const misread = typed.filter(([, v, want, o]) => { const got = parseEntry(v, 0, o); return want === null ? got !== null : got === null || Math.abs(got - want) > 1e-9; });
  check("parseEntry reads the whole entry: a row's own unit, radians only by name on a degree row, anything else refused", !misread.length, misread.map((c) => c[0]).join("; "));
}

console.log("\nguard is merged into lock (PROTOCOL §7 Locks): an old habit is taught, never silently turned into a lock:");
{
  const g = editOps({ pos: [0, 0, 0] }, "crate", { "flags.guard": true });
  check("flags.guard is refused, naming flags.lock; nothing sent", g.ops.length === 0 && /merged into `lock`/.test(g.errors[0] ?? "") && /flags\.lock/.test(g.errors[0] ?? ""), JSON.stringify(g));
  check("the schema has no guard field (Flags: lock, hidden, label)", !fieldAt(inspectSchema({ pos: [0, 0, 0], guard: true }, "old"), "flags.guard"));
  check("flags.lock → set lock true / delete lock", JSON.stringify(editOps({ pos: [0, 0, 0] }, "crate", { "flags.lock": true }).ops) === JSON.stringify([{ verb: "set", args: { id: "crate", component: "lock", value: true } }])
    && dels(editOps({ pos: [0, 0, 0], lock: true }, "crate", { "flags.lock": false }), "lock").length === 1);
}

console.log("\npicture + sound: schema groups, validated before any op:");
{
  const PNG = "store/images/abc.png", MP3 = "store/audio/abc.mp3";
  const crate = { pos: [0, 0, 0], model: "crate" };
  const parts = ["screenplane", "frame"];
  const sch = inspectSchema(crate, "c", { parts });
  const addBtns = sch.groups.find((g: any) => g.group === "comp").fields.filter((f: any) => f.t === "btn").map((f: any) => f.k);
  check("no picture/sound yet: Components offers + picture… and + sound… (client gestures)", addBtns.includes("add:picture") && addBtns.includes("add:sound"), JSON.stringify(addBtns));
  check("…and on a thing with no parts list too (batch 2: a picture of its own needs no part)", ["add:picture", "add:sound"].every((k) => inspectSchema(crate, "c").groups.find((g: any) => g.group === "comp").fields.some((f: any) => f.k === k)));
  check("…and + seat… too (the first seat in one step)", addBtns.includes("add:seat"));
  check("…but not once it has sockets", !inspectSchema(crate, "c", { parts, world: { c: crate, s: { parent: { to: "c" }, socket: { name: "seat" } } } }).groups.find((g: any) => g.group === "comp").fields.some((f: any) => f.k === "add:seat"));
  const gesture = editOps(crate, "c", { "comp.add:picture": true }, { parts });
  check("the add button is a gesture: editOps refuses it, sends nothing", !gesture.ops.length && /gesture/.test(gesture.errors[0] ?? ""), JSON.stringify(gesture));
  const hang = editOps(crate, "c", { "picture.src": PNG }, { parts });
  check("setting src on a fresh thing hangs a picture of its own (batch 2: no part = a quad), normalized", val(hang, "picture")?.part === undefined && val(hang, "picture").src === PNG && val(hang, "picture").lit === "scene" && val(hang, "picture").width === 1, JSON.stringify(hang));
  const url = editOps(crate, "c", { "picture.src": "http://evil.example.org/x.png" }, { parts });
  check("an http link is refused with the rule, and nothing is sent", !url.ops.length && /https/.test(url.errors[0] ?? ""), JSON.stringify(url.errors));
  check("an https link is taken (who sees it is each viewer's: shared/media-src.js)", val(editOps(crate, "c", { "picture.src": "https://i.imgur.com/x.png" }, { parts }), "picture")?.src === "https://i.imgur.com/x.png");
  // shape audit 10-16 (render-media-env §5): part and flip are cut (an image on a node is the material component's)
  const model = editOps(crate, "c", { "picture.src": PNG, "picture.part": "frame", "picture.description": "a red square" });
  check("a picture's part is no field any more: it is an error, and never written", /picture\.part: no such field/.test(model.errors.join(" ")) && val(model, "picture")?.part === undefined, JSON.stringify(model));
  const hung = { ...crate, picture: { src: PNG, lit: "scene" } };
  const g = inspectSchema(hung, "c", { parts }).groups.find((x: any) => x.group === "picture");
  check("a hung picture shows no where/flip rows (a quad of its own), a width row", !fieldAt({ groups: [g] }, "picture.part") && !fieldAt({ groups: [g] }, "picture.flip") && !!fieldAt({ groups: [g] }, "picture.width"));
  check("…and the normalizer's advice shows (no description)", g.fields.some((f: any) => f.t === "info" && /no description/.test(f.value)));
  check("…and picture is claimed (no raw-JSON row)", !fieldAt(inspectSchema(hung, "c", { parts }), "comp.picture"));
  const lit = editOps(hung, "c", { "picture.lit": "self" }, { parts });
  check("changing lit keeps src", val(lit, "picture")?.lit === "self" && val(lit, "picture").src === PNG, JSON.stringify(lit));
  { // a decal's card: its box a side at a time, its image by a picture's rule
    const laid = { ...crate, decal: { texture: PNG, size: [1, 0.4, 2] } }, dv = (r: any) => val(r, "decal");
    const deep = editOps(laid, "c", { "decal.size.y": 0.8 }), fresh = editOps(crate, "c", { "decal.texture": PNG }), bad = editOps(laid, "c", { "decal.size.x": 0 }), tint = editOps(laid, "c", { "decal.modulate": "#ff8000", "decal.opacity": 0.5 });
    check("decal: one side of its box is written alone, a side of 0 is refused, and the image, tint and opacity are written as typed",
      JSON.stringify(dv(deep)?.size) === "[1,0.8,2]" && dv(fresh)?.texture === PNG && bad.errors.length === 1 && !dv(bad) && dv(tint)?.modulate === 0xff8000 && dv(tint).opacity === 0.5 && dv(tint).texture === PNG, JSON.stringify([deep, fresh, bad, tint]));
  }
  check("take down → delete picture", dels(editOps(hung, "c", { "picture.down": true }), "picture").length === 1);

  const snd = editOps(crate, "c", { "sound.src": MP3 }, { parts, now: 1000 });
  check("setting a file on a fresh thing makes a sound that plays (R 10-07: no start-paused; the door stamps t0)", val(snd, "sound")?.playing === true && val(snd, "sound").t0 === undefined && val(snd, "sound").src === MP3, JSON.stringify(snd));
  const paused = { ...crate, sound: { src: MP3, playing: false, loop: true, volume: 0.8, radius: 12 } };
  const play = editOps(paused, "c", { "sound.play": true }, { now: 5000 });
  check("play sends no t0: the door stamps it on its clock, so everyone seeks together", val(play, "sound")?.playing === true && val(play, "sound").t0 === undefined, JSON.stringify(play));
  const playing = { ...crate, sound: { src: MP3, playing: true, loop: true, volume: 0.8, radius: 12, t0: 5000 } };
  const vol = editOps(playing, "c", { "sound.volume": "*=0.5" }, { now: 9000 });
  check("tuning a PLAYING sound keeps its t0 (nobody's playhead jumps)", val(vol, "sound")?.t0 === 5000 && val(vol, "sound").volume === 0.4, JSON.stringify(vol));
  const pause = val(editOps(playing, "c", { "sound.pause": true }), "sound");
  check("pause keeps t0 (batch 2: a resume restarts on the door's clock)", pause?.playing === false && pause.t0 === 5000);
  check("silence → delete sound", dels(editOps(playing, "c", { "sound.silence": true }), "sound").length === 1);
  { // a stored over-long description is clipped where it draws (realize/pictures.js, sounds.js {clip: true}), so the inspector shows it as working
    const long = "x".repeat(250), info = (e: any, grp: string) => inspectSchema(e, "c", { parts }).groups.find((x: any) => x.group === grp)?.fields.filter((f: any) => f.t === "info").map((f: any) => f.value) ?? [];
    const pic = info({ ...crate, picture: { src: PNG, lit: "scene", description: long } }, "picture"), son = info({ ...playing, sound: { ...playing.sound, description: long } }, "sound");
    check("a stored picture or sound with a 250-character description isn't shown as 'not shown' / 'not heard' (it draws, clipped)", !pic.some((v: string) => /not shown/.test(v)) && !son.some((v: string) => /not heard/.test(v)), JSON.stringify({ pic, son })); }
  const sg = inspectSchema(playing, "c").groups.find((x: any) => x.group === "sound");
  check("a playing sound offers pause + restart, not play", sg.fields.some((f: any) => f.k === "pause") && sg.fields.find((f: any) => f.k === "play")?.label === "restart");
}

console.log("\nthe JSON escape hatch: every typed group, addressed to its comp, and never a way around the rules:");
{
  const ent = { pos: [0, 0, 0], particles: { preset: "fire", seed: 7 }, "motion:arm": { type: "spin" } };
  const sch = inspectSchema(ent, "x");
  const hatch = (g: string) => sch.groups.find((x: any) => x.group === g)?.fields.find((f: any) => f.t === "json");
  check("particles carries a collapsed JSON hatch that commits comp.particles (its seed has no field)", hatch("particles")?.collapsed === true && hatch("particles")?.commit === "comp.particles" && /"seed": 7/.test(hatch("particles")?.value ?? ""));
  check("a motion:<part> key gets its own hatch", hatch("motion")?.commit === "comp.motion:arm");
  check("a model's description doesn't dump the hatches (comp.<type> is the address)", !/\{ \"seed\"/.test(describeSchema(sch)));
  const url = editOps(ent, "x", { "comp.picture": JSON.stringify({ src: "http://x.example.org/a.png", part: "screen" }) });
  check("comp.picture as JSON still runs normalizePicture: an http link is refused, nothing sent", !url.ops.length && /https/.test(url.errors[0] ?? ""), JSON.stringify(url));
  const bad = editOps(ent, "x", { "comp.local/recipe": "{ nope" });
  check("invalid JSON is an error, not an op", !bad.ops.length && /not valid JSON/.test(bad.errors[0] ?? ""));
}

console.log("\nphysics as fields (R 10-10: 'hard to interact with unless you know code'):");
{
  const box = { model: "eidoverse/assets/models/crate_large_blue.glb", pos: [0, 0, 0], physics: { kind: "dynamic", who: "basic", shape: [[-1, 0, -1], [1, 2, 1]] } };
  const m = inspectSchema(box, "pb1"); const g = m.groups.find((x: any) => x.group === "physics");
  // shape audit 10-16: friction and bounciness are reserved (no engine reads them) and ccd is cut: said, never offered
  check("a physics component gets its own card of fields (body, pushed by, mass; the reserved ones said, not offered) and its JSON hatch",
    !!g && ["kind", "who", "mass"].every((k) => g.fields.some((f: any) => f.k === k)) && !["friction", "restitution", "ccd"].some((k) => g.fields.some((f: any) => f.k === k)) && g.fields.some((f: any) => f.t === "info" && /reserved/.test(f.hint ?? "")) && g.fields.some((f: any) => f.t === "json" && f.collapsed) && !m.groups.find((x: any) => x.group === "comp")?.fields?.some((f: any) => f.k === "physics"));
  const r = editOps(box, "pb1", { "physics.mass": "2.5", "physics.kind": "dynamic" });
  const v = r.ops[0]?.args?.value;
  check("an edit writes the whole physics value once: mass set, the rest kept", r.ops.length === 1 && v?.mass === 2.5 && v?.kind === "dynamic" && Array.isArray(v?.shape), JSON.stringify(r));
  const blank = editOps({ ...box, physics: { ...box.physics, mass: 3 } }, "pb1", { "physics.mass": "" });
  check("…a blank mass is its absence", blank.ops.length === 1 && !("mass" in (blank.ops[0]?.args?.value ?? {})), JSON.stringify(blank));
  const bad = editOps(box, "pb1", { "physics.friction": "0.3" });
  check("friction (reserved) is refused before it is sent", !bad.ops.length && /friction/.test(bad.errors[0] ?? ""), JSON.stringify(bad));
  const plain = { model: "eidoverse/assets/models/crate_large_blue.glb", pos: [0, 0, 0] };
  const addP = addOps(plain, "pb2", "Physics");
  check("Build mode Add Component offers Physics on a model, adds {kind: 'dynamic'}, and hides it once present",
    inspectSchema(plain, "pb2").sections.add.some((a: any) => a.name === "Physics" && !a.blocked)
    && !inspectSchema(box, "pb1").sections.add.some((a: any) => a.name === "Physics")
    && addP.ops.length === 1 && addP.ops[0].args?.component === "physics" && addP.ops[0].args?.value?.kind === "dynamic",
    JSON.stringify(addP));
}

console.log("\nMaterial, the draft hesperus/material (docs/contributing/COMPONENT-LADDER.md):");
{
  const live = { materials: [{ slot: "wood", name: "Wood", color: 0x8a5a2b, roughness: 0.8, metalness: 0, opacity: 1, emissive: 0 }] };
  const plain = { model: "eidoverse/assets/models/crate_large_blue.glb", pos: [0, 0, 0] };
  const m = inspectSchema(plain, "m1", live); const sec = m.sections.list.find((x: any) => x.title === "Material");
  check("every thing with a model has a Material card listing its own materials, marked a draft, with an override button", !!sec && sec.draft && sec.present === false && fieldAt(m, "hmat.override") != null && m.groups.find((g: any) => g.group === "hmat").fields.some((f: any) => f.t === "color" && f.disabled && f.value === 0x8a5a2b));
  const r = editOps(plain, "m1", { "hmat.override": true }, live);
  check("'override' writes an empty hesperus/material (blank fields = the model's own)", r.ops.length === 1 && r.ops[0].args?.component === "hesperus/material" && JSON.stringify(r.ops[0].args?.value) === "{}", JSON.stringify(r));
  const ov = { ...plain, "hesperus/material": { color: 0xff0000 } };
  const r2 = editOps(ov, "m1", { "hmat.roughness": "0.2", "hmat.metalness": "" }, live); const v = r2.ops[0]?.args?.value;
  check("an edit keeps the rest of the override; a blank field stays absent", r2.ops.length === 1 && v?.color === 0xff0000 && v?.roughness === 0.2 && !("metalness" in v), JSON.stringify(r2));
  const bad = editOps(ov, "m1", { "hmat.opacity": "3" }, live);
  check("opacity above 1 is refused before it is sent", !bad.ops.length && /opacity/.test(bad.errors[0] ?? ""));
  const back = editOps(ov, "m1", { "hmat.reset": true }, live);
  check("'back to the model's own' removes the override", back.ops.length === 1 && /unset|delete/.test(back.ops[0].verb ?? ""), JSON.stringify(back));
  { const sp = { id: "s1", model: "x.glb", transform: { pos: [1, 2, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] }, motion: { type: "spin", axis: "y", degPerSec: 45 } };
    const g = inspectSchema(sp, "s1", {}).groups; const nums = g.flatMap((x: any) => x.fields).filter((f: any) => f.t === "num" && /^(translate|rotate|scale) [xyz]$/.test(f.label ?? ""));
    const drv = nums.filter((f: any) => f.driven).map((f: any) => f.label).sort();
    check("a spin about y marks only rotate y as driven (not translate, not scale, not the other rotations)", JSON.stringify(drv) === JSON.stringify(["rotate y"]), JSON.stringify(drv));
    const ax = g.flatMap((x: any) => x.fields).find((f: any) => f.t === "enum" && /axis/.test(f.label ?? ""));
    check("the motion axis menu offers x, y, z (a negative rate turns it the other way)", JSON.stringify(ax?.options?.map((o: any) => o.v)) === JSON.stringify(["x", "y", "z"]), JSON.stringify(ax?.options));
    { const box = { id: "b", model: "box.glb", pos: [5, 0, 7], yaw: 0, motion: { type: "spin", degPerSec: 10 }, "motion:lid": { type: "spin", node: "Lid", degPerSec: 10 } };
      const whole = editOps(box, "b", { "motion.type": "path" }).ops[0]?.args?.value, part = editOps(box, "b", { "motion.lid|type": "path" }).ops[0]?.args?.value;
      check("a whole motion turned to path is seeded where it stands; a node's motion isn't (its points are in the node's frame, which the editor doesn't know)", JSON.stringify(whole?.points) === "[[5,0,7],[5,0,9]]" && part?.type === "path" && part?.node === "Lid" && !("points" in (part ?? {})), JSON.stringify({ whole, part }));
      const t0d = editOps({ ...box, motion: { type: "spin", degPerSec: 10, t0: 5 } }, "b", { "motion.type": "path" }).ops[0]?.args?.value;
      check("a motion turned to path drops its old t0, so the authority stamps a new one and it starts at its first point", t0d?.type === "path" && !("t0" in (t0d ?? {})), JSON.stringify(t0d));
      const own = editOps({ ...box, motion: { type: "path", points: [[3, 0, 0], [8, 0, 0]], speed: 2 } }, "b", { "motion.type": "path" });
      check("re-choosing path on a path keeps its points and speed (nothing changes)", !own.ops.length || JSON.stringify(own.ops[0]?.args?.value?.points) === "[[3,0,0],[8,0,0]]" && own.ops[0]?.args?.value?.speed === 2, JSON.stringify(own)); }
    const hinge = (axis: number[]) => inspectSchema({ id: "d1", model: "door.glb", pos: [0, 0, 0], yaw: 0, openable: { open: false, angle: 1, axis } }, "d1", {}).groups.flatMap((x: any) => x.fields).find((f: any) => f.label === "hinge axis");
    const up = hinge([0, 1, 0]), down = hinge([0, -1, 0]);
    check("the hinge axis menu offers x, y, z; a stored [0,-1,0] shows as its vector, its own option (the door takes no -y for a hinge; main listed all six)", JSON.stringify(up?.options?.map((o: any) => o.v)) === JSON.stringify(["x", "y", "z"]) && down?.value === "[0,-1,0]" && JSON.stringify(down?.options?.map((o: any) => o.v)) === JSON.stringify(["x", "y", "z", "[0,-1,0]"]), JSON.stringify({ up: up?.options, down }));
    const bob = { ...sp, ...sp.comp, motion: { type: "oscillate", amplitude: 0.3 } };
    const bd = inspectSchema(bob, "s1", {}).groups.flatMap((x: any) => x.fields).filter((f: any) => f.t === "num" && f.driven).map((f: any) => f.label).sort();
    check("a bob marks only translate y", JSON.stringify(bd) === JSON.stringify(["translate y"]), JSON.stringify(bd)); }
  const two = { materials: [{ slot: "material-020", name: "Material.020", color: 0x8a5a2b, roughness: 0.8, metalness: 0 }, { slot: "brass-trim", name: "Brass_trim", color: 0xb08d57, roughness: 0.3, metalness: 1 }] };
  const sl = inspectSchema(plain, "m1", two); const own = sl.groups.find((g: any) => g.group === "hmat").fields.filter((f: any) => String(f.k).startsWith("own|"));
  check("its own materials read as people would say them: 'Material.020' is 'material 1', 'Brass_trim' stays 'Brass trim'; each a read-only swatch", own.map((f: any) => f.label).join("|") === "material 1|Brass trim" && own.every((f: any) => f.t === "color" && f.disabled), own.map((f: any) => f.label));
  const add = editOps(plain, "m1", { "hmat.slot|brass-trim|add": true }, two);
  check("'change Brass trim only…' writes hesperus/material:brass-trim", add.ops.length === 1 && add.ops[0].args?.component === "hesperus/material:brass-trim", JSON.stringify(add));
  const slotEnt = { ...plain, "hesperus/material:brass-trim": { color: 0x00ff00 } };
  const se = editOps(slotEnt, "m1", { "hmat.slot|brass-trim|roughness": "0.5" }, two);
  check("…and its fields edit that slot only", se.ops.length === 1 && se.ops[0].args?.component === "hesperus/material:brass-trim" && se.ops[0].args?.value?.color === 0x00ff00 && se.ops[0].args?.value?.roughness === 0.5, JSON.stringify(se));
  const cards = inspectSchema(slotEnt, "m1", two).sections.list.filter((x: any) => x.title === "Material");
  check("a one-slot override lives inside the one Material card (no card of its own)", cards.length === 1 && cards[0].fields.includes("hmat.slot|brass-trim|roughness"), cards.map((x: any) => x.fields));
  const gone = { ...plain, "hesperus/material:old-paint": { color: 0xff0000 } };
  const gf = inspectSchema(gone, "m1", two).groups.find((g: any) => g.group === "hmat").fields;
  check("an override for a material the model no longer has says so, and can be removed", gf.some((f: any) => /no such material/.test(f.value ?? "")) && editOps(gone, "m1", { "hmat.slot|old-paint|reset": true }, two).ops.length === 1);
  let info: any; try { info = editOps(gone, "m1", { "hmat.slot|old-paint|gone": "x" }, two); } catch (e) { info = { threw: String(e) }; }
  check("a Material row that holds no value (the 'no such material' note) is refused as 'no such field', naming it, not thrown", !info.threw && !info.ops?.length && /material\.gone: no such field/.test(info.errors?.[0] ?? ""), JSON.stringify(info));
  const ms = inspectSchema(ov, "m1", live).sections.list.filter((x: any) => x.title === "Material");
  check("with an override there is ONE Material card (the override's), removable", ms.length === 1 && ms[0].removable && ms[0].key === "hesperus/material");
}

// Home (R 10-11: "'Home' should probably get a proper UI"): a card of its own, not only the JSON hatch
{
  const crate = { model: "crate.glb", pos: [1, 0, 2], yaw: 0, actor: "r", ts: 1, home: { pos: [6, 1, 0], q: [0, 0.7071068, 0, 0.7071068], scale: [0.25, 0.25, 0.25] } };
  const g = inspectSchema(crate, "t").groups.find((x) => x.group === "home");
  const f = (k) => g?.fields.find((x) => x.k === k);
  check("HM1 home gets its own card: position x/y/z, turn, size", !!g && f("pos.y")?.value === 1 && Math.round(f("turn")?.value) === 90 && f("scale")?.value === 0.25, JSON.stringify(g?.fields?.map((x) => [x.k, x.value])));
  const r = editOps(crate, "t", { "home.pos.y": 2, "home.turn": 180 });
  const v = sets(r, "home")[0]?.args.value;
  check("HM2 editing it writes the whole home: the new height, a level half turn, the rest kept", v?.pos?.[1] === 2 && v?.pos?.[0] === 6 && Math.abs(v?.q?.[1] - 1) < 1e-6 && v?.scale?.[0] === 0.25, JSON.stringify(r));
  // "set home here" reads where the thing is now, which only the client knows: not offered as an action, refused as a gesture
  const here = editOps(crate, "t", { "home.sethere": true }), told = describeSchema(inspectSchema(crate, "t"));
  check("HM3 home.sethere is the client's: not listed as an action an agent can edit, and an edit of it is refused as a gesture",
    f("sethere")?.client === true && !/home\.sethere/.test(told) && /viewport gesture/.test(here.errors.join(" ")), JSON.stringify({ here, told: told.match(/.*sethere.*/)?.[0] }));
}

// user-visible words carry no internal review tags like "(R 10-11)"
console.log("\nno review tags in what people read:");
{
  const thing = { model: "a.glb", pos: [0, 0, 0], yaw: 0, actor: "r", ts: 1 };
  const ct = inspectSchema(thing, "a").groups.flatMap((g: any) => g.fields).find((f: any) => f.k === "clickthrough");
  const pa = addOps(thing, "a", "Annotation", "physics-area").errors.join(" ");
  const tag = /\bR \d{1,2}-\d{2}\b/;
  check("RT1 the clickthrough hint and the physics-area refusal name no review tag", !!ct?.hint && !tag.test(ct.hint) && /physics-volume/.test(pa) && !tag.test(pa), JSON.stringify({ hint: ct?.hint, pa }));
}

// R 10-12 (primitives): the mesh card, its ops, the Material card on a mesh thing, Add Component on and beside a mesh
console.log("\nmesh (a parametric body with no model):");
{
  const cube = { pos: [0, 0, 0], yaw: 0, actor: "r", ts: 1, mesh: { shape: "box", size: [1, 2, 3] }, label: "box" };
  const s = inspectSchema(cube, "m1", { materials: [{ slot: "surface", name: "surface", color: 0x9a9a9a, roughness: 0.8, metalness: 0, opacity: 1, emissive: 0 }] });
  const G = s.groups.map((g) => g.group);
  check("a mesh thing: a mesh card (shape + size x/y/z) and the Material card (every thing with meshes), no raw-JSON twin", G.includes("mesh") && G.includes("hmat") && !fieldAt(s, "comp.mesh") && fieldAt(s, "mesh.shape")?.value === "box" && fieldAt(s, "mesh.size.y")?.value === 2 && fieldAt(s, "mesh.size.x")?.min === 0.001 && fieldAt(s, "mesh.size.x")?.max === 200, JSON.stringify(G));
  check("the Material card names its one slot 'surface'", s.groups.find((g) => g.group === "hmat")?.fields.some((f: any) => f.k === "own|surface"));
  const r = editOps(cube, "m1", { "mesh.size.x": "+=0.5", "mesh.shape": "cylinder" });
  const v = val(r, "mesh");
  check("mesh edits = ONE set mesh: size x 1.5, shape cylinder, the rest kept", sets(r, "mesh").length === 1 && flat(r.ops).length === 1 && v?.shape === "cylinder" && JSON.stringify(v?.size) === "[1.5,2,3]", JSON.stringify(v));
  check("an unknown shape is an error, not an op (the size range is editor-range-test's sweep)", /one of/.test(editOps(cube, "m1", { "mesh.shape": "cone" }).errors[0] ?? "") && editOps(cube, "m1", { "mesh.shape": "cone" }).ops.length === 0);
  const addL = editOps(cube, "m1", { "comp.+": "Light" });
  check("Add Component ▸ Light on a mesh thing makes a CHILD light (the editor's guidance: its pose is its own), as on a model", flat(addL.ops).some((o: any) => o.verb === "create" && o.args.id === "$light" && o.args.components?.parent?.to === "m1"), JSON.stringify(addL));
  const addM = editOps(chair, "c1", { "comp.+": "Mesh" });
  check("Add Component ▸ Mesh on a model writes the mesh on it (components compose, Mica 11-04)", JSON.stringify(val(addM, "mesh")) === JSON.stringify({ shape: "box", size: [1, 1, 1] }) && !addM.errors.length, JSON.stringify(addM));
  const addM2 = editOps(lamp, "lamp", { "comp.+": "Mesh" });
  check("…and on a light too", JSON.stringify(val(addM2, "mesh")) === JSON.stringify({ shape: "box", size: [1, 1, 1] }) && !addM2.errors.length, JSON.stringify(addM2));
  const addM3 = editOps({ pos: [0, 0, 0], yaw: 0, actor: "r", ts: 1 }, "e", { "comp.+": "Mesh" });
  check("on an Empty it writes mesh {shape: box, size: [1,1,1]}", JSON.stringify(val(addM3, "mesh")) === JSON.stringify({ shape: "box", size: [1, 1, 1] }), JSON.stringify(addM3));
  check("the header says what it is: 'box'", inspectSchema(cube, "m1").sections.libLabel === "box", JSON.stringify(inspectSchema(cube, "m1").sections.libLabel));
  // review round 2 (S2.2, S3): a mesh thing has a body: Grabbable, Sockets and Collider don't ask it for a model; the child
  // light hangs half a metre over its top; a plane's at 0.55
  const gr = editOps(cube, "m1", { "comp.+": "Grabbable" }), so = editOps(cube, "m1", { "comp.+": "Sockets" }), co = editOps(cube, "m1", { "comp.+": "Collider" }, {});
  check("Add ▸ Grabbable and Collider on a mesh thing write their component; Sockets is its own gesture (none says 'needs a model')", sets(gr, "grabbable").length === 1 && !gr.errors.length && !/needs a model/.test(so.errors[0] ?? "") && sets(co, "collider").length === 1 && !co.errors.length, JSON.stringify([gr.errors, so.errors, co.errors, gr.choice ?? null, so.choice ?? null]));
  const lay = (v: string) => (sets(editOps({ ...cube, collider: { shape: "box", layer: [5] } }, "m1", { "collider.layer": v }), "collider")[0] as any)?.args?.value;
  check("the Collider card's layer row writes a list, numbers as numbers and names as names, beside its shape; emptied, it goes; a layer said twice counts once, and a space makes no second one", JSON.stringify([lay("3, walls, 3"), lay(" "), lay("big walls")]) === JSON.stringify([{ shape: "box", layer: [3, "walls"] }, { shape: "box" }, { shape: "box", layer: ["big walls"] }]), JSON.stringify([lay("3, walls, 3"), lay(" "), lay("big walls")]));
  const lt = editOps(cube, "m1", { "comp.+": "Light" }); const ly = flat(lt.ops).find((o: any) => o.verb === "create")?.args.components?.transform?.pos?.[1];
  const pl = editOps({ ...cube, mesh: { shape: "plane", size: [4, 0.05, 4] } }, "p1", { "comp.+": "Light" }); const py = flat(pl.ops).find((o: any) => o.verb === "create")?.args.components?.transform?.pos?.[1];
  check("Add ▸ Light on a 2 m box childs the bulb at 2.5; on a plane at 0.55", ly === 2.5 && py === 0.55, JSON.stringify([ly, py]));
  check("a carried thing with both a lib and a mesh is shown as its model: no mesh card", !inspectSchema({ ...cube, model: "m/crate.glb" }, "m2").groups.some((g) => g.group === "mesh"));
}

// R 10-12 10:09 (the trusted rung, docs/contributing/COMPONENT-LADDER.md): a draft this client reads is offered under "drafts" with an
// amber chip and the unproven hint; once the owner trusts it in this world it sits in the main list with a blue chip
// and no hint; a draft nothing here reads is never offered
console.log("\ntrusted drafts (the ladder's second rung):");
{
  registerDraft("hesperus/material", { title: "Material", summary: "override its look", category: "Look", applies: (e: any) => e?.model != null || e?.mesh != null });
  const plain = { model: "statue.glb", pos: [0, 0, 0], yaw: 0, actor: "r", ts: 1 };
  const un = inspectSchema(plain, "m1", { materials: [] }).sections.add.find((a: any) => a.name === "hesperus/material");
  check("TD1 untrusted: hesperus/material is offered under the 'drafts' heading, amber chip, the unproven hint", un?.category === "drafts" && un?.chip === "amber" && /unproven: this client reads it; the engine doesn't/.test(un?.hint ?? ""), JSON.stringify(un));
  const tr = inspectSchema(plain, "m1", { materials: [], trusted: ["hesperus/material"] }).sections.add.find((a: any) => a.name === "hesperus/material");
  check("TD2 trusted here: it sits in the main list (its own category), blue chip, no hint", tr?.category === "Look" && tr?.chip === "blue" && !/unproven/.test(tr?.hint ?? ""), JSON.stringify(tr));
  const no = inspectSchema({ ...plain, "mica/heart": { beats: 1 } }, "m1", { materials: [], trusted: ["mica/heart"] }).sections.add;
  check("TD3 a draft with no reader here is not offered, trusted or not", !no.some((a: any) => a.name === "mica/heart"), JSON.stringify(no.map((a: any) => a.name)));
  check("TD4 a draft already on the thing is not offered again", !inspectSchema({ ...plain, "hesperus/material": {} }, "m1", { materials: [] }).sections.add.some((a: any) => a.name === "hesperus/material"));
  check("TD5 a draft is offered only where its reader applies (a material needs meshes)", !inspectSchema(lamp, "lamp").sections.add.some((a: any) => a.name === "hesperus/material"));
  const add = editOps(plain, "m1", { "comp.+": "hesperus/material" }, { materials: [] });
  check("TD6 adding it writes the draft's blank value", JSON.stringify(val(add, "hesperus/material")) === "{}" && add.errors.length === 0, JSON.stringify(add));
  const ov = { ...plain, "hesperus/material": { color: 0xff0000 } };
  const card = (live: any) => inspectSchema(ov, "m1", live).sections.list.find((x: any) => x.key === "hesperus/material");
  check("TD7 the card: draft (amber dot) when untrusted, trusted (blue dot) when the world trusts it", card({ materials: [] })?.draft === true && !card({ materials: [] })?.trusted && card({ materials: [], trusted: ["hesperus/material"] })?.trusted === true, JSON.stringify([card({ materials: [] }), card({ materials: [], trusted: ["hesperus/material"] })]));
  const btn = (live: any) => inspectSchema(ov, "m1", live).groups.find((g: any) => g.group === "hmat")?.fields.find((f: any) => f.k === "trust");
  check("TD8 an owner sees 'trust this in this world' / 'stop trusting'; a non-owner sees no button", /trust this in this world/.test(btn({ materials: [], mayTrust: true })?.label ?? "") && /stop trusting/.test(btn({ materials: [], mayTrust: true, trusted: ["hesperus/material"] })?.label ?? "") && !btn({ materials: [] }), JSON.stringify([btn({ materials: [], mayTrust: true }), btn({ materials: [] })]));
  const t1 = editOps(ov, "m1", { "hmat.trust": true }, { materials: [], mayTrust: true, trusted: ["mica/heart"] });
  check("TD9 the button writes @world.trusted with the name added (the rest kept)", JSON.stringify(flat(t1.ops).find((o: any) => o.args.id === "@world")?.args) === JSON.stringify({ id: "@world", component: "trusted-components", value: { components: ["mica/heart", "hesperus/material"] } }), JSON.stringify(t1));
  const t2 = editOps(ov, "m1", { "hmat.trust": true }, { materials: [], mayTrust: true, trusted: ["hesperus/material"] });
  check("TD10 …and removes it when it was trusted (an empty list deletes the component)", flat(t2.ops).some((o: any) => o.verb === "delete" && o.args.id === "@world" && o.args.component === "trusted-components"), JSON.stringify(t2));
  // the World inspector (where sky/weather live): a "trusted components" card listing them, each with remove (owner)
  const ws = (live: any) => worldSchema({ sky: null, terrain: null, grass: null }, live);
  const wcard = ws({ trusted: ["hesperus/material", "mica/heart"], mayTrust: true }).sections.list.find((x: any) => x.key === "trusted-components");
  check("TW1 @world has a Trusted components card listing each name, present when any", wcard?.present === true && JSON.stringify(wcard.info?.map((x: any) => x[1])) === JSON.stringify(["hesperus/material", "mica/heart"]), JSON.stringify(wcard));
  const wg = (live: any) => ws(live).groups.find((g: any) => g.group === "trusted-components")?.fields ?? [];
  check("TW2 an owner has a remove button per name; a non-owner has none; none trusted says so", wg({ trusted: ["mica/heart"], mayTrust: true }).some((f: any) => f.k === "remove|mica/heart") && !wg({ trusted: ["mica/heart"] }).some((f: any) => f.t === "btn") && wg({ trusted: [] }).some((f: any) => f.t === "info" && /none/.test(f.value)), JSON.stringify([wg({ trusted: ["mica/heart"], mayTrust: true }), wg({ trusted: ["mica/heart"] })]));
  const wr = worldEditOps({ sky: null, terrain: null, grass: null }, { "trusted-components.remove|mica/heart": true }, { trusted: ["hesperus/material", "mica/heart"], mayTrust: true });
  check("TW3 remove writes the list without that name", JSON.stringify(flat(wr.ops)[0]?.args) === JSON.stringify({ id: "@world", component: "trusted-components", value: { components: ["hesperus/material"] } }) && wr.errors.length === 0, JSON.stringify(wr));
}

// F2 (10-12): a refused value writes NOTHING. Since C8a a mistyped light colour came back as an error AND a `set light`
// carrying the colour it already had (inspect.js sends whenever there are ops). Every descriptor field the table writes, on
// a thing that has its component: a value it refuses is an error and no op. A refused key in an edit with valid ones drops
// alone; the others still commit (an agent's multi-field edit keeps what was right).
{
  const { DESCRIPTORS, materializedOf } = await import("../../shared/descriptors.js");
  const BAD: Record<string, string> = { num: "zz", range: "zz", color: "zz", enum: "no-such-option" };
  const tried: string[] = [], rowless: string[] = [], wrong: string[] = [], skipped: string[] = [];
  for (const [card, d] of Object.entries<any>(DESCRIPTORS)) {
    for (const fd of d.fields) {
      const ui = fd.ui; if (fd.path == null || !ui || !BAD[ui.t]) continue;
      if (ui.own || (ui.t === "enum" && !ui.closed)) { skipped.push(`${card}.${fd.k}`); continue; }   // the row's own widget, or an open enum: nothing to refuse
      const v = materializedOf(card); if (card === "Path") v.points = [[0, 0, 0], [0, 0, 4]];
      if (card === "Path" && fd.k === "duration") delete v.speed;   // a path shows duration only when it has no speed
      if (card === "Zone") v.shape = fd.k === "radius" || fd.k === "height" ? "cylinder" : "box";   // a zone shows radius and height only on a round shape
      if (card === "Light" && (fd.k === "angle" || fd.k === "inner")) v.kind = "spot";   // a light shows its cone only as a spot
      if (card === "Light" && (fd.k === "skyMode" || fd.k === "angularDistance")) v.kind = "directional";   // …and its part in the sky only as a sun
      if (ui.def === false && v[fd.path] === undefined) v[fd.path] = ui.t === "color" ? 0 : (ui.softMin ?? ui.min ?? 0) + 1;   // a def:false field has a row only once it has a value
      const ent = { ...(d.key === "mesh" ? {} : { model: "crate.glb" }), pos: [0, 0, 0], yaw: 0, actor: "r", ts: 1, [d.key]: v };
      const g = inspectSchema(ent, "x").groups.find((gr: any) => gr.group !== "pos" && gr.fields.some((x: any) => x.k === fd.k && (x.t === ui.t || (ui.t === "num" && x.t === "range"))));
      if (!g) { rowless.push(`${card}.${fd.k}`); continue; }
      const r = editOps(ent, "x", { [`${g.group}.${fd.k}`]: BAD[ui.t] });
      tried.push(`${g.group}.${fd.k}`);
      if (r.ops.length || !r.errors.length) wrong.push(`${card}.${fd.k}: ${JSON.stringify(r)}`);
    }
  }
  check(`F2a every typed, non-own descriptor field refuses a bad value with an error and NO op (${tried.length} tried; ${skipped.length} skipped as own/open: ${skipped.join(", ") || "none"})`,
    tried.length >= 30 && !wrong.length && !rowless.length, [...wrong, ...rowless.map((k) => `${k}: no row on its seed, so never tried`)].join("\n      "));
  const both = editOps(lamp, "l", { "light.color": "zz", "light.intensity": 5 });
  check("F2b a refused field drops alone: the valid field in the same edit still commits, the old colour untouched",
    both.errors.length === 1 && sets(both, "light").length === 1 && val(both, "light").intensity === 5 && val(both, "light").color === 0xff8800, JSON.stringify(both));
  const pos = editOps(chair, "c", { "pos.x": "zz" });
  check("F2c the same for the transform: a bad number is an error and no `set transform` of the pose it already had", !pos.ops.length && pos.errors.length === 1, JSON.stringify(pos));
  const pe = editOps({ model: "brazier.glb", pos: [0, 0, 0], yaw: 0, actor: "r", ts: 1, particles: { effect: "fire" } }, "b", { "particles.effect": "fireworkz" });
  check("F2d a particles effect that is neither an Essential nor an address is refused here, with the door's words", !pe.ops.length && /isn't an Essentials effect/.test(pe.errors.join(" ")), JSON.stringify(pe));
}

// the drafts antra/shader and antra/instances (docs/guide/SHADERS.md, docs/guide/INSTANCES.md): their cards check a value with the
// modules their readers use, so what wouldn't draw is refused here and never sent
console.log("\nShader, the draft antra/shader:");
{
  const live = { materials: [] };
  const plain = { model: "eidoverse/assets/models/crate_large_blue.glb", pos: [0, 0, 0] };
  const sh = { ...plain, "antra/shader": { code: "uniform float speed; color = baseColor * sin(time * speed);" } };
  const m = inspectSchema(sh, "m1", live); const sec = m.sections.list.find((x: any) => x.title === "Shader");
  const row = (k: string) => m.groups.find((g: any) => g.group === "ashader")?.fields.find((f: any) => f.k === k);
  check("SC1 a thing with antra/shader has a Shader card, a draft, removable: its code (multiline), what it writes, its params", !!sec && sec.draft === true && sec.removable === true && sec.key === "antra/shader" && row("code")?.multiline === true && row("says")?.label === "writes" && row("says")?.value === "color" && /speed \(float\)/.test(row("params")?.hint ?? ""));
  check("SC2 a thing without one has no Shader card", !inspectSchema(plain, "m1", live).sections.list.some((x: any) => x.title === "Shader"));
  const good = editOps(sh, "m1", { "ashader.code": "emissive = vec3(1.0, 0.5, 0.0) * fresnel();", "ashader.params": '{"speed": 2, "tint": [1, 0.5, 0.2]}' }, live);
  check("SC3 code and params edit as ONE set of the component", good.errors.length === 0 && good.ops.length === 1 && good.ops[0].args?.component === "antra/shader" && good.ops[0].args.value.code.startsWith("emissive") && JSON.stringify(good.ops[0].args.value.params) === '{"speed":2,"tint":[1,0.5,0.2]}', JSON.stringify(good));
  const bad = editOps(sh, "m1", { "ashader.code": "color = vec3(1.0;" }, live);
  check("SC4 code that doesn't compile is refused under the key that was sent, with its line and column, and nothing is sent", bad.ops.length === 0 && /^ashader\.code: line 1, column 17: '\)' is missing/.test(bad.errors[0] ?? "")
    && /^ashader\.slot\|wood\|code: line 1/.test(editOps({ ...sh, "antra/shader:wood": { code: "roughness = 0.1;" } }, "m1", { "ashader.slot|wood|code": "roughness = ;" }, live).errors[0] ?? ""), JSON.stringify(bad));
  const badP = editOps(sh, "m1", { "ashader.params": '{"speed": "fast"}' }, live);
  check("SC5 params are numbers, or lists of 2 to 4 numbers; blank clears them", badP.ops.length === 0 && /'speed' must be a number/.test(badP.errors[0] ?? "") && !("params" in editOps({ ...plain, "antra/shader": { code: "color = baseColor;", params: { a: 1 } } }, "m1", { "ashader.params": "" }, live).ops[0].args.value));
  const broken = inspectSchema({ ...plain, "antra/shader": { code: "color = nope;" } }, "m1", live).groups.find((g: any) => g.group === "ashader").fields.find((f: any) => f.k === "says");
  check("SC6 a stored shader that doesn't compile says its problem on the card", broken?.label === "problem" && /line 1, column 9: there is no 'nope'/.test(broken.value));
  const slot = { ...sh, "antra/shader:wood": { code: "roughness = 0.1;" } };
  const ms = inspectSchema(slot, "m1", live);
  check("SC7 a one-slot shader lives inside the Shader card, under its slot's name, and edits its own component", ms.sections.list.filter((x: any) => x.title === "Shader").length === 1 && fieldAt(ms, "ashader.slot|wood|code") != null
    && editOps(slot, "m1", { "ashader.slot|wood|code": "roughness = 0.9;" }, live).ops[0]?.args?.component === "antra/shader:wood");
  const only = inspectSchema({ ...plain, "antra/shader:wood": { code: "roughness = 0.1;" }, "antra/shader:steel": { code: "metalness = 1.0;" } }, "m1", live);
  check("SC8 with only one-slot shaders there is still ONE Shader card", only.sections.list.filter((x: any) => x.title === "Shader").length === 1 && fieldAt(only, "ashader.slot|steel|code") != null);
  const json = editOps(plain, "m1", { "comp.antra/shader": { code: "color = vec3(sqrt(-1.0));" } }, live);
  check("SC9 the raw-JSON door checks the code too (an agent's edit {set: {\"comp.antra/shader\": …}})", json.ops.length === 0 && /comp\.antra\/shader: its code: line 1, column 14: sqrt takes/.test(json.errors[0] ?? "") && editOps(plain, "m1", { "comp.antra/shader": { code: "color = vec3(1.0);" } }, live).ops.length === 1, JSON.stringify(json));
  const t1 = editOps(sh, "m1", { "ashader.trust": true }, { materials: [], mayTrust: true });
  check("SC10 an owner's 'trust this in this world' writes @world.trusted-components with the name", JSON.stringify(flat(t1.ops).find((o: any) => o.args.id === "@world")?.args?.value) === JSON.stringify({ components: ["antra/shader"] }) && !fieldAt(m, "ashader.trust"), JSON.stringify(t1));
}
console.log("\nInstances, the draft antra/instances:");
{
  const live = { materials: [] };
  const plain = { model: "eidoverse/assets/models/crate_large_blue.glb", pos: [0, 0, 0] };
  const ring = { ...plain, "antra/instances": { scatter: { count: 14, shape: "ring", radius: 4 } } };
  const m = inspectSchema(ring, "m1", live); const sec = m.sections.list.find((x: any) => x.title === "Instances");
  const says = (ent: any) => inspectSchema(ent, "m1", live).groups.find((g: any) => g.group === "ainst")?.fields.find((f: any) => f.k === "says");
  check("IC1 a thing with antra/instances has an Instances card, a draft, removable, saying in words what it draws", !!sec && sec.draft === true && sec.removable === true && says(ring)?.label === "draws" && says(ring)?.value === "drawn 15 times, spaced round a ring of radius 4 m");
  check("IC2 a stored value that draws nothing says so", says({ ...plain, "antra/instances": { scatter: { count: 0 } } })?.label === "problem");
  const good = editOps(ring, "m1", { "comp.antra/instances": '{"at": [[1, 0, 0], [2, 0, 0]], "original": false}' }, live);
  check("IC3 its value is the card's JSON, written as one set", good.errors.length === 0 && good.ops.length === 1 && good.ops[0].args?.component === "antra/instances" && good.ops[0].args.value.original === false, JSON.stringify(good));
  const bad = editOps(ring, "m1", { "comp.antra/instances": '{"scatter": {"count": 0}}' }, live);
  check("IC4 a value that would draw nothing is refused before it is sent, with the two ways to say something", bad.ops.length === 0 && /this draws no copies: give at:.*or scatter:/.test(bad.errors[0] ?? ""), JSON.stringify(bad));
  check("IC5 removing the card deletes the component", editOps(ring, "m1", { "remove.antra/instances": true }, live).ops[0]?.verb === "delete");
}

// GV (12-09): a GI volume is set in the Inspector, not raw JSON: a Zone card (its extent) and a GI Volume card, fields in
// Godot's and Unity's order (VoxelGI: size, then its data's energy; Unity APV: Size, then Override Probe Spacing; LightmapGI's
// bounces beside its energy), units from the registry, and a status line saying where its stored bake stands (live.gi)
{
  const vol = { pos: [0, 1.5, 0], actor: "r", ts: 1, label: "GI volume", zone: { shape: "box", size: [6, 3, 6] }, "gi-volume": {} };
  const S = inspectSchema(vol, "v", { gi: () => ({ is: "baked" }) });
  const card = (t: string) => S.sections.list.find((x: any) => x.title === t);
  const titles = S.sections.list.map((x: any) => x.title);
  check("GV1 a box zone and a gi-volume read as two cards, Zone then GI Volume, both removable, under Volumes",
    titles.indexOf("Zone") > 0 && titles.indexOf("GI Volume") === titles.indexOf("Zone") + 1 && card("Zone")?.removable && card("GI Volume")?.removable && card("GI Volume")?.category === "Volumes", titles);
  const zrows = (card("Zone")?.fields ?? []).filter((k: string) => !k.includes("json|")), grows = (card("GI Volume")?.fields ?? []).filter((k: string) => !k.includes("json|"));
  check("GV1 …Zone: shape, size x / y / z, blend, weight, priority, global", JSON.stringify(zrows) === JSON.stringify(["zone.shape", "zone.size.x", "zone.size.y", "zone.size.z", "zone.blend", "zone.weight", "zone.priority", "zone.global"]), zrows);
  check("GV1 …GI Volume: probe spacing, energy, bounces, then where its bake stands, and the button that bakes", JSON.stringify(grows) === JSON.stringify(["gi.spacing", "gi.energy", "gi.bounces", "gi.status", "gi.store"]), grows);
  const F = (k: string) => fieldAt(S, k);
  check("GV1 …each row reads its value or what absence means, in the registry's units and range (size 6 3 6 m; spacing 1.5 m in 0.25..8; energy 1 ×; bounces 1 in 0..2; blend 0 m)",
    F("zone.size.x")?.value === 6 && F("zone.size.y")?.value === 3 && F("zone.size.x")?.unit === "m" && F("gi.spacing")?.value === 1.5 && F("gi.spacing")?.unit === "m" && F("gi.spacing")?.min === 0.25 && F("gi.spacing")?.max === 8
      && F("gi.energy")?.value === 1 && F("gi.energy")?.unit === "×" && F("gi.bounces")?.value === 1 && F("gi.bounces")?.max === 2 && F("zone.blend")?.value === 0 && F("zone.blend")?.unit === "m", [F("zone.size.x"), F("gi.spacing"), F("gi.energy")]);
  const r = editOps(vol, "v", { "zone.size.x": 8, "zone.blend": 0.5, "gi.energy": 2, "gi.spacing": 1, "gi.bounces": 1.6 });
  const zs = r.ops.find((o: any) => o.args?.component === "zone")?.args.value, gs = r.ops.find((o: any) => o.args?.component === "gi-volume")?.args.value;
  check("GV2 an edit writes one set per component: the zone's size on that axis only and its blend; the volume's energy, spacing and bounces (a whole number)",
    r.errors.length === 0 && r.ops.length === 2 && JSON.stringify(zs) === JSON.stringify({ shape: "box", size: [8, 3, 6], blend: 0.5 }) && JSON.stringify(gs) === JSON.stringify({ energy: 2, spacing: 1, bounces: 2 }), r);
  const bad = [["gi.spacing", 20], ["gi.energy", -1], ["gi.bounces", 3], ["zone.size.y", 0], ["zone.blend", -1]].map(([k, v]) => ({ k, r: editOps(vol, "v", { [k as string]: v }) }));
  check("GV2 …a value past the registry's range is an error and no op (spacing 20, energy −1, bounces 3, a 0 m side, blend −1)", bad.every((b) => b.r.ops.length === 0 && b.r.errors.length === 1), bad.filter((b) => b.r.ops.length || b.r.errors.length !== 1));
  const door = scratchWorld("gv-door"); door.seed({ v: vol });
  const okd = door.call("batch", { requests: r.ops });
  check("GV2 …and the door takes what the cards write", okd.ok === true, okd.refused);
  const said = (st: any) => (fieldAt(inspectSchema(vol, "v", { gi: () => st }), "gi.status") as any)?.value;
  check("GV3 the status line says where the bake stands: not baked, how far a running one is, baked, out of date or not shown and why, and not known yet",
    said({ is: "none" }) === "not baked" && said({ is: "baking", done: 0.4 }) === "baking… 40%" && said({ is: "baked" }) === "baked" && said({ is: "stale", why: "W" }) === "out of date: W" && said({ is: "refused", why: "W" }) === "not shown: W" && said(null) === "checking…", [{ is: "none" }, { is: "baked" }, null].map(said));
  check("GV3 …a builder who sees no baked light is told why", /setting off/.test((fieldAt(inspectSchema(vol, "v", { gi: () => ({ is: "baked", unseen: "setting off" }) }), "gi.unseen") as any)?.value ?? "") && !fieldAt(S, "gi.unseen"));
  const loose = inspectSchema({ ...vol, zone: undefined }, "v", { gi: () => ({ is: "baked" }) }).groups.find((g: any) => g.group === "gi");
  check("GV3 …a GI volume with no box zone says so first, and shows no status", /box zone/.test(loose?.fields?.[0]?.value ?? "") && !loose?.fields?.some((f: any) => f.k === "status"), loose?.fields?.[0]);
  check("GV4 a zone carrying a GI volume offers only box (the volume reads a box); a plain zone offers all four",
    JSON.stringify(F("zone.shape")?.options?.map((o: any) => o.v)) === '["box"]' && JSON.stringify(fieldAt(inspectSchema({ pos: [0, 0, 0], zone: { shape: "box", size: [2, 2, 2] } }, "z"), "zone.shape")?.options?.map((o: any) => o.v)) === '["box","sphere","capsule","cylinder"]'
      && editOps(vol, "v", { "zone.shape": "sphere" }).errors.length === 1, F("zone.shape")?.options);
  const plain = { pos: [0, 0, 0], actor: "r", ts: 1, zone: { shape: "box", size: [2, 2, 2], blend: 1 } };
  const toSph = editOps(plain, "z", { "zone.shape": "sphere" }).ops[0]?.args?.value, toCyl = editOps(plain, "z", { "zone.shape": "cylinder" }).ops[0]?.args?.value;
  const back = editOps({ ...plain, zone: { shape: "cylinder", radius: 2, height: 3 } }, "z", { "zone.shape": "box" }).ops[0]?.args?.value;
  const d2 = scratchWorld("gv-shapes"); d2.seed({ z: plain });
  check("GV4 …a shape change writes what that shape takes and drops the rest (sphere: radius, no size; cylinder: radius and height; back to box: a size, no radius), and the door takes each",
    JSON.stringify(toSph) === JSON.stringify({ shape: "sphere", blend: 1, radius: 1 }) && JSON.stringify(toCyl) === JSON.stringify({ shape: "cylinder", blend: 1, radius: 1, height: 2 }) && JSON.stringify(back) === JSON.stringify({ shape: "box", size: [6, 3, 6] })
      && [toSph, toCyl].every((v) => d2.call("set", { id: "z", component: "zone", value: v }).ok), [toSph, toCyl, back]);
  const add = addOps({ pos: [0, 0, 0] }, "w", "GiVolume");
  check("GV5 Add Component ▸ GI Volume on a bare thing brings a 6 × 3 × 6 m box zone with it, in one step",
    add.errors.length === 0 && JSON.stringify(add.ops.map((o: any) => [o.args.component, o.args.value])) === JSON.stringify([["zone", { shape: "box", size: [6, 3, 6] }], ["gi-volume", {}]]) && /box zone/.test(add.brings ?? ""), add);
  const ask = addOps({ pos: [0, 0, 0], zone: { shape: "sphere", radius: 2 } }, "w", "GiVolume");
  check("GV5 …on a thing whose zone is a sphere it asks before making it a box, and sends nothing", ask.ops.length === 0 && ask.choice?.options?.[0]?.v === "box" && /GI volume reads a box zone/.test(ask.choice?.prompt ?? ""), ask);
  const rm = editOps(vol, "v", { "remove.zone": true });
  check("GV5 …and removing the zone from under a GI volume asks first (remove both?), sending nothing", rm.ops.length === 0, rm);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

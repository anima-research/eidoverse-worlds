// bun test/shared/gibake-test.ts — a gi-volume's stored bake (shared/gibake.js): the file's bytes, and when it is out of date.
// Pure, over real worlds behind the real authority. What the light looks like is a browser's to show.
// Mutations, each seen red (12-22): the hash left out of a lamp's intensity (SB2 off), the id put into the hash (SB3), the
// volume's turn left out of the frame (SB3), hidden or carried things let in (SB4), the finite check off (SB1), "sure" things
// not asked for (SB2 a new chair), model-hash read (SB5).
import { suite } from "../gate/suite.ts";
import { scratchWorld } from "../harness/scratchworld.ts";
import { encodeBake, decodeBake, settingsOf, roomThings, listFor, whyStale, MAX_PROBES } from "../../shared/gibake.js";
import { wireStateFor } from "../../shared/protocol/perceive.js";
import { worldPose } from "../../shared/protocol/simlayer.js";
const S = suite("gibake"), check = (n: string, ok: any, d?: any) => S.check(n, !!ok, d);

{ // the file
  const counts = [3, 2, 4], sh = Uint16Array.from({ length: 24 * 27 }, (_, i) => (i * 37) % 0x7c00), given = { counts, settings: "00ff10a0b0c0d0e0", listed: ["0123456789abcdef", "fedcba9876543210"], sh };
  const bytes = encodeBake(given), back: any = decodeBake(bytes);
  const edit = (at: number, v: number, b = bytes) => { const c = b.slice(); c[at] = v; return (decodeBake(c) as any).error; };
  const big = encodeBake({ ...given, counts: [11, 10, 10], sh: new Uint16Array(1100 * 27) });
  check("SB1 a file reads back as it was written; a wrong mark, version or length, too many probes, or a value that is no number is refused",
    JSON.stringify([back.counts, back.settings, back.listed]) === JSON.stringify([counts, given.settings, given.listed]) && back.sh.every((x: number, i: number) => x === sh[i])
    && edit(0, 0) && edit(4, 2) && edit(6, 3) && edit(8, 1) && (decodeBake(bytes.slice(0, -1)) as any).error && (decodeBake(new Uint8Array(3)) as any).error && (decodeBake(big) as any).error && edit(bytes.length - 1, 0x7c), [back, MAX_PROBES]);
}

const size = [6, 3, 6], params = { size, spacing: 1.5, bounces: 1 };
const seed = { room: { pos: [0, 1.5, 0], zone: { shape: "box", size }, "gi-volume": {} }, wall: { pos: [0, 0, -3], mesh: { shape: "box", size: [6, 3, 0.2] } }, table: { pos: [1, 0, 0], model: "eidoverse/assets/models/table.glb" },
  lamp: { pos: [0, 2.6, 0], light: { kind: "point", intensity: 20, range: 8 } }, far: { pos: [40, 0, 0], model: "eidoverse/assets/models/table.glb" }, hall: { pos: [30, 0, 0], model: "eidoverse/assets/models/hall.glb" } };
const at = (st: any, id = "room") => { const p = worldPose(st, id); return { pos: p.pos, q: p.q ?? [0, 0, 0, 1] }; };
const things = (st: any, id = "room") => roomThings(st, at(st, id), size);
const made = (st: any) => ({ settings: settingsOf(params), listed: listFor(things(st), new Set(["hall"])) });   // hall: a big model the bake saw, its own origin far off

{ // each change, by what a person would do
  const say: any = {}, W = scratchWorld("gibake").seed(seed as any), bake = made(W.state()), judge = () => whyStale(bake as any, settingsOf(params), things(W.state()));
  const set = (id: string, component: string, value: any, merge = false) => { const r = W.call("set", { id, component, value, merge }); if (!r.ok) throw new Error(JSON.stringify(r.refused)); };
  say.untouched = judge();
  set("far", "transform", { pos: [41, 0, 0] }, true); say["a thing far away moved"] = judge();
  for (const [name, off, on] of [["the lamp dimmed", { intensity: 5 }, { intensity: 20 }], ["the lamp recoloured", { color: 0x2040ff }, { color: 0xffd9a0 }]] as const) { set("lamp", "light", off, true); say[name] = judge(); set("lamp", "light", on, true); say[`${name}, and back`] = judge(); }
  set("lamp", "disabled", true); say["the lamp switched off"] = judge(); W.call("delete", { id: "lamp", component: "disabled" }); say["the lamp switched off, and back"] = judge();
  set("lamp", "light", { important: true, daytime: "full" }, true); say["the lamp made important, and to burn at noon (nothing the bake reads)"] = judge();
  set("wall", "hesperus/material", { color: 0x00ff00 }); say["a wall painted"] = judge(); W.call("delete", { id: "wall", component: "hesperus/material" });
  for (const name of ["antra/shader", "shader:oak"]) { const c = W.state().entities.wall.c as any; c[name] = { code: "color = baseColor;" }; say[`a wall wearing ${name}`] = judge(); delete c[name]; }   // set past the door, which has no bare shader yet
  set("table", "transform", { pos: [1.5, 0, 0] }, true); say["the table moved"] = judge(); set("table", "transform", { pos: [1, 0, 0] }, true);
  const chair = W.call("create", { id: "$c", components: { transform: { pos: [-1, 0, 1] }, model: "eidoverse/assets/models/table.glb" } }).ids.$c; say["a new chair"] = judge(); W.call("delete", { id: chair });
  const sun = W.call("create", { id: "$l", components: { transform: { pos: [0, 3, 12] }, light: { kind: "point", intensity: 5, range: 15 } } }).ids.$l; say["a new lamp outside that reaches in"] = judge(); W.call("delete", { id: sun }); say["both gone again"] = judge();
  set("hall", "transform", { pos: [30, 0, 1] }, true); say["the big model it saw moved"] = judge(); set("hall", "transform", { pos: [30, 0, 0] }, true);
  W.call("delete", { id: "lamp" }); say["the lamp deleted"] = judge();
  const good = ["untouched", "a thing far away moved", "the lamp dimmed, and back", "the lamp recoloured, and back", "the lamp switched off, and back", "the lamp made important, and to burn at noon (nothing the bake reads)", "both gone again"], wrong = Object.keys(say).filter((k) => (say[k] === null) !== good.includes(k));
  check("SB2 the bake stands while the room does: any lamp or thing in it changed, moved, new or gone puts it out of date, and putting that back makes it good again", wrong.length === 0, { wrong, say });
  check("SB2 …and so does the volume's box, spacing and bounces; its energy, × the finished bake, does not", [{ size: [6, 3, 7] }, { spacing: 1 }, { bounces: 2 }].every((x) => settingsOf({ ...params, ...x }) !== settingsOf(params)) && settingsOf({ ...params, energy: 2 } as any) === settingsOf(params));
}
{ // the same room, turned, moved and copied under other ids
  const h = Math.sin(0.7), w = Math.cos(0.7), a = scratchWorld("gibake").seed(seed as any), under = (o: any, name: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== "far" && k !== "hall").map(([k, v]: any) => [`${k}${name}`, { ...v, parent: { to: `site${name}` } }]));
  const b = scratchWorld("gibake").seed({ site2: { pos: [100, 7, -30], q: [0, h, 0, w] }, ...under(seed, "2") } as any);
  const bake = { settings: settingsOf(params), listed: listFor(things(a.state()), new Set()) };
  check("SB3 a copy of the room elsewhere, turned, under other ids, has a good bake", whyStale(bake as any, settingsOf(params), things(b.state(), "room2")) === null, [bake.listed, things(b.state(), "room2")]);
}
{ // what moves, and what isn't there
  const W = scratchWorld("gibake").seed({ ...seed, lantern: { pos: [1, 1, 1], light: { kind: "point", intensity: 9, range: 5 }, grabbable: {} }, fan: { pos: [0, 2, 1], mesh: { shape: "box", size: [1, 0.1, 1] }, motion: { type: "spin" } },
    blade: { pos: [0, 0, 0.5], mesh: { shape: "box", size: [1, 0.1, 0.1] }, parent: { to: "fan" } }, ghost: { pos: [1, 0, 1], mesh: { shape: "box", size: [1, 1, 1] }, hidden: true } } as any), ids = things(W.state()).map((t) => t.id).sort().join();
  check("SB4 a carried lantern, a turning fan and what hangs from it, and a hidden thing are in no bake", ids === "far,hall,lamp,table,wall", ids);
}
{ // a visitor without inspect is sent less of the world than its owner holds
  const W = scratchWorld("gibake").seed({ ...seed, lantern: { pos: [1, 1, 1], light: { kind: "point", intensity: 9, range: 5 }, grabbable: {} }, box: { pos: [2, 0, 2], mesh: { shape: "box", size: [1, 1, 1] }, physics: { kind: "dynamic" } }, ghost: { pos: [1, 0, 1], mesh: { shape: "box", size: [1, 1, 1] }, hidden: true } } as any);
  W.call("set", { id: "wall", component: "hesperus/material", value: { color: 0xff0000 } });
  const st: any = W.state(); st.entities.table.c["model-hash"] = `sha256:${"a".repeat(64)}`;   // the server's stamp, which a visitor isn't sent
  const owner = things(st), seen: any = wireStateFor(st), visitor = things({ entities: Object.fromEntries(Object.entries(seen).map(([k, e]: any) => [k, { c: Object.fromEntries(Object.entries(e.c).map(([n, x]: any) => [n, x.v])) }])) }), key = (l: any[]) => l.map((t) => [t.hash, t.sure]).sort().join();
  check("SB5 a visitor and the owner judge a bake alike, from what each is sent", owner.length > 0 && key(owner) === key(visitor), { owner, visitor });
}
S.done();

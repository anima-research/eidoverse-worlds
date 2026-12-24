// bun test/shared/gi-bake-test.ts — a gi-volume's stored bake (shared/gi-bake.js): the file's bytes, and when it is out of date.
// Pure, over real worlds behind the real authority. What the light looks like is a browser's to show.
// Mutations, each seen red (12-22): the hash left out of a lamp's intensity (SB2 off), the id put into the hash (SB3), the
// volume's turn left out of the frame (SB3), hidden or carried things let in (SB4), the finite check off (SB1), "sure" things
// not asked for (SB2 a new chair), model-hash read (SB5). 12-23: a disabled lamp hashed all the same (SB6 editing it), bakeMode
// left out of the hash (SB6 both ways), the box left off the list (SB2 spacing), a resized box let through (SB2).
// 12-23 static lamps, each seen red: bakedLamps reading `listed` for `direct` (SB7 a bounce-only bake frees no lamp), "static"
// left out of the hash (SB7 stale), `inside` dropped from lampsToBake (SB7 the porch lamp), version 2 written always (SB7 bytes).
import { suite } from "../gate/suite.ts";
import { scratchWorld } from "../harness/scratch-world.ts";
import { encodeBake, decodeBake, settingsOf, roomThings, listFor, giVolumesOf, bakeStanding, bakedLamps, lampsToBake, MAX_PROBES } from "../../shared/gi-bake.js";
import { wireStateFor } from "../../shared/protocol/perceive.js";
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

const size = [6, 3, 6];
const seed = { room: { pos: [0, 1.5, 0], zone: { shape: "box", size }, "gi-volume": {} }, wall: { pos: [0, 0, -3], mesh: { shape: "box", size: [6, 3, 0.2] } }, table: { pos: [1, 0, 0], model: "eidoverse/assets/models/table.glb" },
  lamp: { pos: [0, 2.6, 0], light: { kind: "point", intensity: 20, range: 8 } }, far: { pos: [40, 0, 0], model: "eidoverse/assets/models/table.glb" }, hall: { pos: [30, 0, 0], model: "eidoverse/assets/models/hall.glb" } };
const volOf = (st: any, id = "room") => giVolumesOf(st).find((v: any) => v.id === id)!, things = (st: any, id = "room") => roomThings(st, volOf(st, id));
const made = (st: any) => ({ settings: settingsOf(volOf(st)), listed: listFor(volOf(st), things(st), new Set(["hall"])) });   // hall: a big model the bake saw, its own origin far off
/** null: up to date; else "stale: why" or "refused: why" (the world names some bake; its file is `bake`). */
const judged = (st: any, bake: any, id = "room") => { const s = structuredClone(st); s.entities[id].c["gi-volume"].bake = "sha256:x"; const r: any = bakeStanding(s, id, { bake }); return r.is === "baked" ? null : `${r.is}: ${r.why}`; };

{ // each change, by what a person would do
  const say: any = {}, W = scratchWorld("gibake").seed(seed as any), bake = made(W.state()), judge = () => judged(W.state(), bake);
  const set = (id: string, component: string, value: any, merge = false) => { const r = W.call("set", { id, component, value, merge }); if (!r.ok) throw new Error(JSON.stringify(r.refused)); };
  say.untouched = judge();
  set("far", "transform", { pos: [41, 0, 0] }, true); say["a thing far away moved"] = judge();
  for (const [name, off, on] of [["the lamp dimmed", { intensity: 5 }, { intensity: 20 }], ["the lamp recoloured", { color: 0x2040ff }, { color: 0xffd9a0 }]] as const) { set("lamp", "light", off, true); say[name] = judge(); set("lamp", "light", on, true); say[`${name}, and back`] = judge(); }
  set("lamp", "disabled", true); say["the lamp switched off"] = judge(); W.call("delete", { id: "lamp", component: "disabled" }); say["the lamp switched off, and back"] = judge();
  set("lamp", "light", { important: true }, true); say["the lamp made important (nothing the bake reads)"] = judge(); set("lamp", "light", { daytime: "full" }, true); say["the lamp made to burn at noon"] = judge(); set("lamp", "light", { daytime: "dim" }, true);
  set("wall", "hesperus/material", { color: 0x00ff00 }); say["a wall painted"] = judge(); W.call("delete", { id: "wall", component: "hesperus/material" });
  for (const name of ["antra/shader", "shader:oak"]) { const c = W.state().entities.wall.c as any; c[name] = { code: "color = baseColor;" }; say[`a wall wearing ${name}`] = judge(); delete c[name]; }   // set past the door, which has no bare shader yet
  set("table", "transform", { pos: [1.5, 0, 0] }, true); say["the table moved"] = judge(); set("table", "transform", { pos: [1, 0, 0] }, true);
  const chair = W.call("create", { id: "$c", components: { transform: { pos: [-1, 0, 1] }, model: "eidoverse/assets/models/table.glb" } }).ids.$c; say["a new chair"] = judge(); W.call("delete", { id: chair });
  const sun = W.call("create", { id: "$l", components: { transform: { pos: [0, 3, 12] }, light: { kind: "point", intensity: 5, range: 15 } } }).ids.$l; say["a new lamp outside that reaches in"] = judge(); W.call("delete", { id: sun }); say["both gone again"] = judge();
  set("hall", "transform", { pos: [30, 0, 1] }, true); say["the big model it saw moved"] = judge(); set("hall", "transform", { pos: [30, 0, 0] }, true);
  W.call("delete", { id: "lamp" }); say["the lamp deleted"] = judge();
  const good = ["untouched", "a thing far away moved", "the lamp dimmed, and back", "the lamp recoloured, and back", "the lamp switched off, and back", "the lamp made important (nothing the bake reads)", "both gone again"], wrong = Object.keys(say).filter((k) => (say[k] === null) !== good.includes(k));
  check("SB2 the bake stands while the room does: any lamp or thing in it changed, moved, new or gone puts it out of date, and putting that back makes it good again", wrong.length === 0, { wrong, say });
  const W2 = scratchWorld("gibake").seed(seed as any), b2 = made(W2.state()), after = (component: string, value: any, back: any) => { W2.call("set", { id: "room", component, value }); const r = judged(W2.state(), b2); W2.call("set", { id: "room", component, value: back }); return r; }, box = { shape: "box", size };
  const own = [after("gi-volume", { energy: 2 }, {}), after("gi-volume", { spacing: 1 }, {}), after("gi-volume", { bounces: 2 }, {}), after("zone", { shape: "box", size: [6, 3, 7] }, box), judged(W2.state(), b2)];
  check("SB2 …other spacing or bounces put it out of date, a resized box can't be drawn at all, and energy, × the finished bake, changes nothing", own[0] === null && /^stale: .*settings/.test(own[1] ?? "") && /^stale/.test(own[2] ?? "") && /^refused: .*resized/.test(own[3] ?? "") && own[4] === null, own);
}
{ // the same room, turned, moved and copied under other ids
  const h = Math.sin(0.7), w = Math.cos(0.7), a = scratchWorld("gibake").seed(seed as any), under = (o: any, name: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== "far" && k !== "hall").map(([k, v]: any) => [`${k}${name}`, { ...v, parent: { to: `site${name}` } }]));
  const b = scratchWorld("gibake").seed({ site2: { pos: [100, 7, -30], q: [0, h, 0, w] }, ...under(seed, "2") } as any);
  const bake = { settings: settingsOf(volOf(a.state())), listed: listFor(volOf(a.state()), things(a.state()), new Set()) };
  check("SB3 a copy of the room elsewhere, turned, under other ids, has a good bake", judged(b.state(), bake, "room2") === null, [bake.listed, things(b.state(), "room2")]);
}
{ // what moves, and what isn't there
  const W = scratchWorld("gibake").seed({ ...seed, lantern: { pos: [1, 1, 1], light: { kind: "point", intensity: 9, range: 5 }, grabbable: {} }, fan: { pos: [0, 2, 1], mesh: { shape: "box", size: [1, 0.1, 1] }, motion: { type: "spin" } },
    blade: { pos: [0, 0, 0.5], mesh: { shape: "box", size: [1, 0.1, 0.1] }, parent: { to: "fan" } }, ghost: { pos: [1, 0, 1], mesh: { shape: "box", size: [1, 1, 1] }, hidden: true } } as any), ids = things(W.state()).map((t) => t.id).sort().join();
  check("SB4 a carried lantern, a turning fan and what hangs from it, and a hidden thing are in no bake", ids === "far,hall,lamp,table,wall", ids);
}
{ // light.bakeMode: a lamp the bake leaves out
  const W = scratchWorld("gibake").seed(seed as any), light = (v: any) => { const r = W.call("set", { id: "lamp", component: "light", value: v, merge: true }); if (!r.ok) throw new Error(JSON.stringify(r.refused)); }, say: any[] = [];
  const on = made(W.state()); light({ bakeMode: "disabled" }); say.push(judged(W.state(), on));
  const off = made(W.state()); say.push(judged(W.state(), off));
  light({ intensity: 3, color: 0x2040ff }); W.call("set", { id: "lamp", component: "transform", value: { pos: [1, 2, 1] }, merge: true }); say.push(judged(W.state(), off));
  light({ bakeMode: "dynamic" }); say.push(judged(W.state(), off));
  light({ intensity: 20, color: 0xffd9a0 }); W.call("set", { id: "lamp", component: "transform", value: { pos: [0, 2.6, 0] }, merge: true }); say.push(judged(W.state(), on));
  check("SB6 a lamp set to disabled puts a bake that has it out of date, and set back to dynamic one that has not; while disabled its colour, brightness and place change nothing; dynamic written out is the same as absent",
    /^stale/.test(say[0] ?? "") && say[1] === null && say[2] === null && /^stale/.test(say[3] ?? "") && say[4] === null, say);
}
{ // light.bakeMode static: the lamps a bake holds whole, which alone may go undrawn
  const W = scratchWorld("gibake").seed({ ...seed, porch: { pos: [0, 2, 5], light: { kind: "point", intensity: 5, range: 9, bakeMode: "static" } } } as any), st = () => W.state();
  const set = (id: string, component: string, value: any) => { const r = W.call("set", { id, component, value, merge: true }); if (!r.ok) throw new Error(JSON.stringify(r.refused)); };
  const before = made(st()); set("lamp", "light", { bakeMode: "static" }); const stale = judged(st(), before);
  const take = lampsToBake(things(st())), sh = new Uint16Array(27 * 8), file = (direct: string[]) => decodeBake(encodeBake({ counts: [2, 2, 2], ...made(st()), sh, direct })) as any;
  const whole = file(take.map((t: any) => t.hash)), bounce = file([]), held = () => bakedLamps(things(st()), whole).join();
  const say = [take.map((t: any) => t.id).join(), held(), bakedLamps(things(st()), bounce).join(), judged(st(), whole)];
  set("lamp", "transform", { pos: [1, 2.6, 0] }); say.push(held()); set("lamp", "transform", { pos: [0, 2.6, 0] }); say.push(held());
  set("lamp", "light", { bakeMode: "dynamic" }); say.push(held());
  const v1 = encodeBake({ counts: [2, 2, 2], ...before, sh }), v2 = encodeBake({ counts: [2, 2, 2], ...before, sh, direct: [before.listed[0]] });
  check("SB7 a static lamp standing in the box is baked whole, one outside it as a dynamic lamp is; a bake made while it was dynamic is out of date and frees no lamp; the bake that holds it frees it until it is moved or made dynamic, and again when it is put back",
    /^stale/.test(stale ?? "") && JSON.stringify(say) === JSON.stringify(["lamp", "lamp", "", null, "", "lamp", ""]), [stale, say]);
  check("SB7 …a bake with no static lamp is the file it always was (version 1); one with a lamp says which, and may name only what it lists",
    v1[4] === 1 && v1.length === 24 + 8 * before.listed.length + 2 * sh.length && v2[4] === 2 && v2.length === v1.length + 32 + 8 && (decodeBake(v2) as any).direct?.[0] === before.listed[0] && (decodeBake(v2) as any).lightmap === null
    && /does not list/.test((decodeBake(encodeBake({ counts: [2, 2, 2], ...before, sh, direct: ["00".repeat(8)] })) as any).error ?? ""), [v1.length, v2.length]);
  set("lamp", "light", { kind: "spot", bakeMode: "static" }); const bare = made(st()); set("lamp", "light", { projector: "store/images/leaves.png" });
  check("SB7 …a static lamp that shines through a picture is baked as a dynamic one, since a bake cannot draw the picture; giving it one makes the bake out of date",
    lampsToBake(things(st())).length === 0 && /^stale/.test(judged(st(), bare) ?? ""), [lampsToBake(things(st())).map((t: any) => t.id), judged(st(), bare)]);
}
{ // the lightmap a bake names (shared/gi-lightmap.js): its file, its texels' numbers, and how flat faces are laid out
  const LM: any = await import("../../shared/gi-lightmap.js");
  const given = { width: 5, height: 3, density: 20, meshes: [{ thing: "0123456789abcdef", nth: 2, uv: Uint16Array.from({ length: 12 }, (_, i) => i * 5000) }, { thing: "fedcba9876543210", nth: 0, uv: new Uint16Array(6).fill(65535) }], texels: Uint32Array.from({ length: 15 }, (_, i) => (i * 2654435761) >>> 0) };
  const bytes = LM.encodeLightmap(given), back = LM.decodeLightmap(bytes), bad = (f: (b: Uint8Array) => void) => { const c = bytes.slice(); f(c); return !!LM.decodeLightmap(c).error; };
  check("LM1 a lightmap file reads back as it was written; a wrong mark or version, a side past 2048, a triangle count that does not match its length, or a cut file is refused",
    JSON.stringify([back.width, back.height, back.density, back.meshes.map((m: any) => [m.thing, m.nth, [...m.uv]]), [...back.texels]]) === JSON.stringify([5, 3, 20, given.meshes.map((m) => [m.thing, m.nth, [...m.uv]]), [...given.texels]])
    && bad((c) => { c[0] = 0; }) && bad((c) => { c[4] = 9; }) && bad((c) => { c[7] = 9; }) && bad((c) => { c[16 + 12] = 3; }) && !!LM.decodeLightmap(bytes.slice(0, -1)).error && !!LM.decodeLightmap(new Uint8Array(4)).error, back.error);
  const out = [0, 0, 0], err = [[1, 0.5, 0.25], [0.001, 0.0005, 0], [70, 3, 900], [0.2, 0.2, 0.2], [0, 0, 0], [1e9, 1, 1], [0.9999, 0.5, 0.1]].map((c) => { LM.unpackRGB9E5(LM.packRGB9E5(c[0], c[1], c[2]), out); return Math.max(...c.map((v, i) => Math.abs(out[i] - Math.min(v, 65408)) / Math.max(...c.map((x) => Math.min(x, 65408)), 1e-9))); });
  check("LM2 a texel's light keeps its colour to within a five-hundredth of its brightest channel, from a thousandth to tens of thousands; black is black; past the most it can say it is held there", err.every((e) => e <= 1 / 511) && LM.packRGB9E5(0, 0, 0) === 0 && LM.packRGB9E5(-1, NaN, 0) === 0, err);
  // a 2 × 1 × 0.5 m box as 12 triangles; an eight-sided ball (octahedron) subdivided is many planes
  const boxTris = (sx: number, sy: number, sz: number) => { const P: number[] = [], q = (a: number[], b: number[], c: number[], d: number[]) => P.push(...a, ...b, ...c, ...a, ...c, ...d), x = sx / 2, y = sy / 2, z = sz / 2;
    q([x, -y, -z], [x, y, -z], [x, y, z], [x, -y, z]); q([-x, -y, z], [-x, y, z], [-x, y, -z], [-x, -y, -z]); q([-x, y, -z], [-x, y, z], [x, y, z], [x, y, -z]); q([-x, -y, z], [-x, -y, -z], [x, -y, -z], [x, -y, z]); q([-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]); q([x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]); return new Float32Array(P); };
  const charts = LM.chartsOf(boxTris(2, 1, 0.5)), sizes = charts.map((c: any) => LM.chartTexels(c, 20).sort((a: number, b: number) => b - a)).sort((a: number[], b: number[]) => b[0] * b[1] - a[0] * a[1]);
  const fan = new Float32Array(Array.from({ length: 80 }, (_, i) => { const a = (i / 80) * Math.PI * 2, b = ((i + 1) / 80) * Math.PI * 2; return [0, 1, 0, Math.cos(a), 0, Math.sin(a), Math.cos(b), 0, Math.sin(b)]; }).flat());   // an 80-sided cone
  check("LM3 a box is six flat faces of two triangles each, each as many texels as its size at 20 a metre and one more (a centre on each edge); a thing of more than 64 planes is no thing of flat faces",
    charts.length === 6 && charts.every((c: any) => c.tris.length === 2) && JSON.stringify(sizes) === JSON.stringify([[41, 21], [41, 21], [41, 11], [41, 11], [21, 11], [21, 11]]) && LM.chartsOf(fan) === null, [sizes, charts.length]);
  const rects = [[41, 21], [41, 21], [41, 11], [11, 21], [2, 2], [300, 7], [9, 90]], p = LM.pack(rects), hits = rects.flatMap(([w, h]: number[], i: number) => rects.map(([w2, h2]: number[], j: number) => j > i && p.at[i][0] < p.at[j][0] + w2 + 1 && p.at[j][0] < p.at[i][0] + w + 1 && p.at[i][1] < p.at[j][1] + h2 + 1 && p.at[j][1] < p.at[i][1] + h + 1)).filter(Boolean).length;
  check("LM4 faces are laid out with a texel between any two and round the edge, inside the atlas; what cannot fit 2048 a side is said (the bake then uses fewer texels a metre)",
    hits === 0 && rects.every(([w, h]: number[], i: number) => p.at[i][0] >= 1 && p.at[i][1] >= 1 && p.at[i][0] + w + 1 <= p.width && p.at[i][1] + h + 1 <= p.height) && p.width <= 512 && LM.pack([[3000, 4]]) === null && LM.pack(Array(40).fill([1000, 1000])) === null, [p, hits]);
}
{ // a visitor without inspect is sent less of the world than its owner holds
  const W = scratchWorld("gibake").seed({ ...seed, lantern: { pos: [1, 1, 1], light: { kind: "point", intensity: 9, range: 5 }, grabbable: {} }, box: { pos: [2, 0, 2], mesh: { shape: "box", size: [1, 1, 1] }, physics: { kind: "dynamic" } }, ghost: { pos: [1, 0, 1], mesh: { shape: "box", size: [1, 1, 1] }, hidden: true } } as any);
  W.call("set", { id: "wall", component: "hesperus/material", value: { color: 0xff0000 } });
  const st: any = W.state(); st.entities.table.c["model-hash"] = `sha256:${"a".repeat(64)}`;   // the server's stamp, which a visitor isn't sent
  const owner = things(st), seen: any = wireStateFor(st), visitor = things({ entities: Object.fromEntries(Object.entries(seen).map(([k, e]: any) => [k, { c: Object.fromEntries(Object.entries(e.c).map(([n, x]: any) => [n, x.v])) }])) }), key = (l: any[]) => l.map((t) => [t.hash, t.sure]).sort().join();
  check("SB5 a visitor and the owner judge a bake alike, from what each is sent", owner.length > 0 && key(owner) === key(visitor), { owner, visitor });
}
S.done();

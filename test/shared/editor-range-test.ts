// test/shared/editor-range-test.ts — the editor writes what was typed (refactor plan 2, D4).
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/editor-range-test.ts
//
// Binds, for every descriptor num row (shared/descriptors.js) the Inspector writes: a value the DOOR takes is
// written as typed, though it is outside the row's slider bounds (its hard min/max, and past a softMin/softMax stop:
// the midpoint between the soft stop and the door's own bound); a value the door refuses is refused here with nothing
// sent. The door's verdict is the authority's own (schemaRefusal), never a restated range. Also: an enum row is closed
// exactly where the registry names its enum.

import { inspectSchema, editOps, addOps, fieldAt } from "../../shared/edit-schema.js";
import { DESCRIPTORS } from "../../shared/descriptors.js";
import { COMPONENTS } from "../../shared/protocol/component-spec.js";
import { schemaRefusal } from "../../shared/protocol/authority.js";
import { flat } from "../harness/scratch-world.ts";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ""}`); }
};
const R2D = 180 / Math.PI;

const MOTION = { Pendulum: { type: "pendulum", axis: [1, 0, 0], amp: 0.3, period: 2.4, damp: 0.08, maxAmp: 0.9, phase: 0 },
  Spin: { type: "spin", axis: [0, 1, 0], degPerSec: 36, phase: 0 }, Orbit: { type: "orbit", radius: 2, degPerSec: 36, phase: 0 },
  Oscillate: { type: "oscillate", axis: [0, 1, 0], amp: 0.3, period: 4, phase: 0 }, Path: { type: "path", points: [[0, 0, 0], [1, 0, 0]], speed: 1, duration: 4, loop: "loop" } };
const FIXTURE: Record<string, [string, any][]> = {
  Light: [["light", { light: { color: 0xffd9a0, intensity: 16, range: 10 } }], ["light", { light: { kind: "spot", color: 0xffd9a0, intensity: 16, range: 10, angle: Math.PI / 4, inner: 0.1, projector: "https://example.org/a.png" } }], ["light", { light: { kind: "directional", color: 0xffd9a0, intensity: 2 } }]],   // a spot, so its cone and cookie draw; a sun, so its width does
  ...Object.fromEntries(Object.entries(MOTION).map(([card, m]) => [card, [["motion", { motion: m }]]])),
  Grabbable: [["grabbable", { grabbable: {} }]],
  Openable: [["openable", { openable: { open: false, angle: Math.PI / 2, axis: [0, 1, 0], time: 1 } }]],
  Particles: [["particles", { particles: { effect: "fire" } }]],
  Picture: [["picture", { picture: { src: "https://example.org/a.png", width: 1 } }]],
  Decal: [["decal", { decal: { texture: "https://example.org/a.png", size: [1, 1, 1], opacity: 0.5, description: "a poster" } }]],
  Sound: [["sound", { sound: { src: "https://example.org/a.ogg", playing: true, loop: true, volume: 0.8, radius: 12 } }]],
  Video: [["video", { video: { source: "solstice", volume: 0.8, near: 1.5, radius: 12, spatial: true, width: 4, lit: "self" } }]],
  Text: [["text", { text: { text: "hi" } }]],
  Zone: [["zone", { zone: { shape: "cylinder", radius: 2, height: 3, blend: 0.5, weight: 0.8, priority: 1 } }]],   // round, so radius and height draw
  GiVolume: [["gi", { zone: { shape: "box", size: [6, 3, 6] }, "gi-volume": { spacing: 1.5, energy: 1, bounces: 1 } }]],
  LookAt: [["look-at", { "look-at": { target: "other", speed: 240 * Math.PI / 180, range: 12 } }]],   // speed is rad/s on the wire (componentspec max 20π): 240 made the door refuse every LookAt bag
};
FIXTURE.Path.push(["motion", { motion: { type: "path", points: [[0, 0, 0], [1, 0, 0]], duration: 4, loop: "loop" } }]);

const lowOf = (r: any) => r.gt ?? r.min;
const doorTakes = (comp: string, bag: any, path: string, x: number) => schemaRefusal(comp, { ...bag, [path]: x }) === null;

let rows = 0; const typedRed = new Set<string>(); const softRows = new Set<string>();
for (const [card, d] of Object.entries(DESCRIPTORS) as [string, any][]) {
  for (const fd of d.fields) {
    const ui = fd.ui; if (!ui || ui.t !== "num" || ui.own || fd.path == null) continue;
    if (!FIXTURE[card]) { check(`${card}.${fd.k}: a fixture draws it`, false, "no fixture: add one"); continue; }
    const drawn = FIXTURE[card].map(([group, comp]) => ({ group, comp, ent: { transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, ...comp } }))   // a plain component map (the {pos, comp} entity drew no rows)
      .map((x) => ({ ...x, key: `${x.group}.${fd.k}`, f: fieldAt(inspectSchema(x.ent, "t1", {}), `${x.group}.${fd.k}`) })).find((x) => x.f);
    // a fixture exists for this card, so the row must draw: a row that doesn't is a field nothing checks (Weft on #260, 10-21:
    // the old {pos, comp} entity shape drew no rows, and every media field passed with nothing checked)
    if (!drawn) { check(`${card}.${fd.k}: its row draws from the fixture`, false, "no row drawn"); continue; }
    const { comp, ent, key, f } = drawn;
    rows++;
    const bag = comp[d.key];
    const typed = (x: number) => { const e = fd.wire ? fd.wire.from(x, { ...bag, [fd.path]: x }) : x; return ui.deg ? e * R2D : e; };
    const written = (r: any) => flat(r.ops).find((o: any) => o.verb === "set" && o.args.component === d.key)?.args.value?.[fd.path];
    const lo = f.min, hi = f.max;
    const inside: number[] = [], outside: number[] = [];
    // wire candidates around each slider bound and past the door's: the door's own verdict sorts them
    const probe = [lo, hi].filter((b) => b != null).flatMap((b: number) => [b - 0.04, b - 0.5, b - 1, b + 0.04, b + 0.5, b + 1]);
    const dp = ui.wdp ?? d.writeDp; const q = (v: number) => (dp == null ? v : Math.round(v * 10 ** dp) / 10 ** dp);
    const rowUnit = (e: number) => (ui.deg ? e : q(e));
    const wireOf = (e: number) => (fd.wire ? fd.wire.to(rowUnit(e)) : rowUnit(e));
    // past the slider's SOFT stop (f.softMin/softMax, a cap the door never enforces): a step past it, and the midpoint between
    // it and the door's own bound (in row units) — the accepted in-between value the hard bounds never reach
    { const rr = COMPONENTS[d.key]?.ranges?.[fd.path]; const soft: number[] = [];
      const mid = (s: number, w: number | null | undefined, past: boolean) => { if (w == null) return; const b = typed(w); if (typeof b === "number" && Number.isFinite(b) && (past ? b > s : b < s)) soft.push((s + b) / 2); };
      if (f.softMin != null) { softRows.add(`${card}.${fd.k}`); soft.push(f.softMin - 0.5); mid(f.softMin, rr ? lowOf(rr) : null, false); }
      if (f.softMax != null) { softRows.add(`${card}.${fd.k}`); soft.push(f.softMax + 0.5); mid(f.softMax, rr?.max, true); }
      for (const e of soft) { const x = wireOf(e); if (typeof x !== "number" || !Number.isFinite(x)) continue; (doorTakes(d.key, bag, fd.path, x) ? inside : outside).push(x); } }
    for (const e of probe) {
      const x = wireOf(e); if (typeof x !== "number") continue;
      const back = rowUnit(e);
      if ((lo == null || back >= lo) && (hi == null || back <= hi)) continue;
      (doorTakes(d.key, bag, fd.path, x) ? inside : outside).push(x);
    }
    const r = COMPONENTS[d.key]?.ranges?.[fd.path];
    if (r) for (const x of [lowOf(r) != null ? lowOf(r) - 1 : null, r.max != null ? r.max + 1 : null]) if (x != null && !doorTakes(d.key, bag, fd.path, x) && !outside.includes(x)) outside.push(x);
    for (const x of inside.slice(0, 2)) {
      const res = editOps(ent, "t1", { [key]: typed(x) });
      const w = written(res);
      if (!(!res.errors.length && typeof w === "number" && Math.abs(w - x) < 1e-3)) typedRed.add(`${card}.${fd.k}`);
      check(`${card} ${key}: ${+x.toFixed(4)} (the door takes it; the row's bounds are [${lo ?? ""}, ${hi ?? ""}]) is written as typed`, !res.errors.length && typeof w === "number" && Math.abs(w - x) < 1e-3, `wrote ${JSON.stringify(w)} errors ${JSON.stringify(res.errors)}`);
    }
    for (const x of outside.slice(0, 2)) {
      const res = editOps(ent, "t1", { [key]: typed(x) });
      check(`${card} ${key}: ${+x.toFixed(4)} (the door refuses it) is refused, nothing sent`, res.errors.length > 0 && written(res) === undefined && flat(res.ops).length === 0, `wrote ${JSON.stringify(written(res))} errors ${JSON.stringify(res.errors)}`);
    }
  }
}

check(`≥1 num row has a soft stop, probed past it (${softRows.size}: ${[...softRows].join(", ")})`, softRows.size >= 1);
console.log(`  ${rows} num rows; ${typedRed.size} write something other than a value the door takes${typedRed.size ? `: ${[...typedRed].join(", ")}` : ""}`);

// the "no row yet" writes (a component being made): the same door, the same rule
{
  const bare = { pos: [0, 0, 0], yaw: 0, actor: "r", ts: 1 };
  const SRC = { "picture.src": "https://example.org/a.png", "sound.src": "https://example.org/a.ogg", "look-at.target": "other" };
  const one = (key: string, raw: any, comp: string, path: string) => {
    const srcKey = Object.keys(SRC).find((k) => k.startsWith(key.split(".")[0] + "."))! as keyof typeof SRC;
    const r = editOps(bare, "t1", { [srcKey]: SRC[srcKey], [key]: raw });
    const value = flat(r.ops).find((o: any) => o.verb === "set" && o.args.component === comp)?.args.value;
    return { r, v: value?.[path], src: value?.src, want: SRC[srcKey] };
  };
  let x = one("picture.width", 0.03, "picture", "width"); check("a picture being made: width 0.03 (> 0) is written as typed", x.v === 0.03 && !x.r.errors.length, JSON.stringify(x));
  x = one("picture.width", 0, "picture", "width"); check("a picture being made: width 0 is refused (its src still commits; no 0 travels)", x.r.errors.length > 0 && x.v !== 0 && x.src === x.want, JSON.stringify(x));
  x = one("sound.near", 0.05, "sound", "near"); check("a sound being made: near 0.05 (> 0) is written as typed", x.v === 0.05 && !x.r.errors.length, JSON.stringify(x));
  x = one("sound.radius", 0.5, "sound", "radius"); check("a sound being made: radius 0.5 (< 1) is refused (its src still commits; no 0.5 travels)", x.r.errors.length > 0 && x.v !== 0.5 && x.src === x.want, JSON.stringify(x));
}

// a mesh's size: one door range per element
{
  const cube = { pos: [0, 0, 0], yaw: 0, actor: "r", ts: 1, mesh: { shape: "box", size: [1, 1, 1] } };
  const r0 = editOps(cube, "m1", { "mesh.size.z": "0" });
  check("a mesh size of 0 is refused with the door's words, nothing sent", r0.errors.length > 0 && !flat(r0.ops).length && /must be/.test(r0.errors[0] ?? ""), JSON.stringify(r0.errors));
}

// every text row with a length cap: the cap itself is written as typed; one past it is refused naming the cap, nothing sent
{
  const TEXT: Record<string, [string, any][]> = { ...FIXTURE, Story: [["story", { story: { title: "t", text: "s" } }]],
    Label: [["flags", { label: "x" }]], Description: [["flags", { description: "y" }]] };
  let capped = 0;
  for (const [card, d] of Object.entries(DESCRIPTORS) as [string, any][]) for (const fd of d.fields) {
    const spec = COMPONENTS[d.key]; const cap = fd.path == null ? spec?.maxLen : spec?.ranges?.[fd.path]?.maxLen;
    if (fd.ui?.t !== "text" && !(fd.path == null && cap !== undefined) || fd.ui?.own || cap === undefined) continue;
    const drawn = (TEXT[card] ?? []).map(([group, comp]) => ({ comp, ent: { transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, ...comp }, key: `${group}.${fd.path == null ? d.key : fd.k}` }))
      .find((x) => fieldAt(inspectSchema(x.ent, "t1", {}), x.key));
    if (!drawn) { check(`${card}.${fd.k}: a capped text row draws from a fixture`, false, "no row drawn: add a fixture"); continue; }
    capped++;
    const { ent, key } = drawn;
    const cur = fd.path == null ? ent[d.key] : ent[d.key]?.[fd.path];
    // a link keeps its scheme and extension, so only its length is in question
    const sample = (n: number) => { if (!/^https:\/\//.test(cur)) return "x".repeat(n); const base = cur.slice(0, cur.lastIndexOf("/") + 1), ext = cur.slice(cur.lastIndexOf(".")); return base + "a".repeat(n - base.length - ext.length) + ext; };
    const sent = (r: any) => { const o = flat(r.ops).find((o: any) => o.verb === "set" && o.args.component === d.key); return fd.path == null ? o?.args.value : o?.args.value?.[fd.path]; };
    const at = editOps(ent, "t1", { [key]: sample(cap) });
    check(`${key}: ${cap} characters (its cap) is written as typed`, !at.errors.length && sent(at) === sample(cap), JSON.stringify(at.errors).slice(0, 160));
    const past = editOps(ent, "t1", { [key]: sample(cap + 1) });
    check(`${key}: ${cap + 1} characters is refused in the door's words, naming the cap, nothing sent`, past.errors.some((e: string) => e.includes(`${cap + 1} characters; at most ${cap}`) || e.includes(`(≤ ${cap})`) || e.includes(`${cap + 1} characters (at most ${cap})`) || e.includes(`${cap + 1} characters; it must be ≤ ${cap}`)) && flat(past.ops).length === 0, `${JSON.stringify(past.errors).slice(0, 160)} ops ${flat(past.ops).length}`);
  }
  check("every capped text row the descriptors declare was drawn", capped >= 10, String(capped));
}

// closed rows: exactly the registry's enums
for (const [card, d] of Object.entries(DESCRIPTORS) as [string, any][]) for (const fd of d.fields) {
  if (fd.ui?.t !== "enum" || fd.ui.own) continue;
  const spec = COMPONENTS[d.key]; const has = !!spec?.enums?.[fd.path];
  check(`${card}.${fd.k}: closed ${has ? "(the registry names its enum)" : "no (the registry names no enum)"}`, !!fd.ui.closed === has, `ui.closed ${fd.ui.closed}`);
}

// #368: media writes (picture, sound, video — comp.*, field edits, and addOps) refuse where the door refuses, in the door's words, sending nothing
{
  const bare = { transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } };
  const screen = { ...bare, video: { source: "stage", radius: 12 } };
  const screenDef = { ...bare, video: { source: "stage" } };
  const speaker = { ...bare, sound: { src: "eidoverse/assets/rain.mp3", near: 10, radius: 12 } };
  const badCases: [string, () => any, RegExp][] = [
    ["comp.video bad width/lit/near>radius", () => editOps(bare, "t1", { "comp.video": { source: "stage", width: -1, lit: "typo", near: 20, radius: 12 } }), /video\.near \(20\) is past radius \(12\)/],
    ["comp.video width -1", () => editOps(bare, "t1", { "comp.video": { source: "stage", width: -1 } }), /video\.width is -1; it must be/],
    ["comp.video lit typo", () => editOps(bare, "t1", { "comp.video": { source: "stage", lit: "typo" } }), /video\.lit must be one of/],
    ["comp.sound near past radius", () => editOps(bare, "t1", { "comp.sound": { src: "eidoverse/assets/rain.mp3", near: 20, radius: 12 } }), /sound\.near \(20\) is past radius \(12\)/],
    ["comp.picture width -1", () => editOps(bare, "t1", { "comp.picture": { src: "eidoverse/assets/a.png", width: -1 } }), /picture\.width is -1; it must be/],
    ["comp.picture lit typo", () => editOps(bare, "t1", { "comp.picture": { src: "eidoverse/assets/a.png", lit: "typo" } }), /picture\.lit must be one of/],
    ["video.near=20 past radius 12", () => editOps(screen, "t1", { "video.near": 20 }), /video\.near \(20\) is past radius \(12\)/],
    ["video.near=20 past default radius 12", () => editOps(screenDef, "t1", { "video.near": 20 }), /video\.near \(20\) is past radius \(12\)/],
    ["comp.sound radius 1 below default near 1.5", () => editOps(bare, "t1", { "comp.sound": { src: "eidoverse/assets/rain.mp3", radius: 1 } }), /sound\.near \(1\.5\) is past radius \(1\)/],
    ["comp.video radius 1 below default near 1.5", () => editOps(bare, "t1", { "comp.video": { source: "stage", radius: 1 } }), /video\.near \(1\.5\) is past radius \(1\)/],
    ["video.radius=1 below default near 1.5", () => editOps(screenDef, "t1", { "video.radius": 1 }), /video\.near \(1\.5\) is past radius \(1\)/],
    ["sound.radius=5 below existing near 10", () => editOps(speaker, "t1", { "sound.radius": 5 }), /sound\.near \(10\) is past radius \(5\)/],
    ["addOps Video with near>radius", () => addOps(bare, "t1", "Video", { source: "stage", near: 20, radius: 12 }), /video\.near \(20\) is past radius \(12\)/],
    ["addOps Video with radius 1 below default near 1.5", () => addOps(bare, "t1", "Video", { source: "stage", radius: 1 }), /video\.near \(1\.5\) is past radius \(1\)/],
  ];
  const misses = badCases.filter(([, fn, re]) => { const r = fn(); return !(r.errors.length > 0 && flat(r.ops).length === 0 && r.errors.some((e: string) => re.test(e))); })
    .map(([name, fn]) => `${name}: ${JSON.stringify(fn())}`);
  check("#368: media writes (picture/sound/video) refuse invalid ranges, enums and near>radius in the door's words, sending nothing", misses.length === 0, misses.join("; "));
  const tinyNear = editOps(speaker, "t1", { "sound.near": 0.005 });
  const sn = flat(tinyNear.ops).find((o: any) => o.verb === "set" && o.args.component === "sound")?.args.value;
  check("#368: door-valid sound.near=0.005 commits as typed without clamping to 0.01", !tinyNear.errors.length && sn?.near === 0.005, JSON.stringify(tinyNear));
  const legacyPic = { ...bare, picture: { src: "eidoverse/assets/a.png", part: "top" } };
  const kept = editOps(legacyPic, "t1", { "picture.width": 2 });
  const kv = flat(kept.ops).find((o: any) => o.verb === "set" && o.args.component === "picture")?.args.value;
  const directPart = editOps(bare, "t1", { "comp.picture": { src: "eidoverse/assets/a.png", part: "top" } });
  check("#368: stored legacy picture with dropped key 'part' edits width cleanly (dropping part), while writing 'part' directly is refused",
    !kept.errors.length && kv?.width === 2 && !("part" in kv)
    && directPart.errors.some((e: string) => /picture\.part is gone/.test(e)) && flat(directPart.ops).length === 0,
    JSON.stringify({ kept, directPart }));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

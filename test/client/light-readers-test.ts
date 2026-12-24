// light-readers-test — the readers of a placed light find it by its light component (the light rig's own key), never by a
// userData flag nothing writes (DEBT-SURVEY-2 §2.5, refactor D2).
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/light-readers-test.ts
//
// light-gizmo.js, material-draft.js, inspect.js and realize/models.js boxOf are real. inspect.js runs in the inspect harness
// (test/harness/inspect-harness.ts); the realizer in the lod-client stub cone (test/stubs/lod-client-stub.mjs); the light rig
// is a Set of the keys that hold a slot.
// @ts-nocheck
import { plugin } from "bun";
import { stubResolve } from "../harness/stub.ts";
import { fileURLToPath } from "node:url";
import { inspectHarness } from "../harness/inspect-harness.ts";

const H = inspectHarness("light-readers");
const LOD = fileURLToPath(new URL("../stubs/lod-client-stub.mjs", import.meta.url));
const castingKeys = (globalThis.__castingKeys = new Set());
plugin({
  name: "light-readers",
  setup(b) {
    for (const f of ["^\\.\\./core\\.js$", "^\\.\\./assets\\.js$", "^\\.\\./colliders\\.js$", "^(\\.\\.?/)+(render/)?light-rig\\.js$", "^(\\.\\.?/)+(render/)?light-gizmo\\.js$", "^\\.\\./world\\.js$", "^(\\.\\.?/)+(render/)?materials\\.js$"]) {
      stubResolve(b, new RegExp(f), (a) => (a.importer.replace(/\\/g, "/").includes("/client/lib/realize/") ? { path: LOD } : undefined));
    }
    stubResolve(b, /^(\.\.?\/)+(render\/)?(light-rig|materials)\.js$/, (a) =>
      (/\/client\/lib\/(render\/light-gizmo|realize\/material-draft)\.js$/.test(a.importer.replace(/\\/g, "/")) ? { path: a.path, namespace: "light-readers" } : undefined));
    b.onLoad({ filter: /.*/, namespace: "light-readers" }, (a) => ({
      loader: "js",
      contents: a.path.includes("light-rig")
        ? "export const isCasting = (k) => globalThis.__castingKeys.has(k); export const shedALight = () => false; export const litCount = () => 0;"
        : "export const prepareMaterial = () => {};",
    }));
  },
});

const { makeLightGizmo, lightCasting, lightLines, shapeLightGizmo, radiusFor, sizeShape } = await import("../../client/lib/render/light-gizmo.js");
const { ovalOfHost } = await import("../../client/lib/render/oval-spot.js");
const { materialsOf } = await import("../../client/lib/realize/material-draft.js");
const { liveFor, setEditHooks } = await import("../../client/lib/edit/inspect.js");
const lod: any = await import("../stubs/lod-client-stub.mjs");
const { boxOf } = await import("../../client/lib/realize/models.js");
const { Group } = await import("../../client/node_modules/three/build/three.module.js");

let failures = 0;
const check = (label: string, ok: boolean, detail = "") => {
  console.log(`  ${ok ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m"} ${label}${!ok && detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};
/** A light's shape says its kind and where it points (light-gizmo.js): down -Z, at its own angle and range. */
function shapeRows() {
  const at = (pts: number[]) => Array.from({ length: pts.length / 3 }, (_, i) => pts.slice(i * 3, i * 3 + 3)), far = (pts: number[]) => Math.max(...at(pts).map((p) => Math.hypot(...p)));
  const spot = at(lightLines({ kind: "spot", angle: 0.5 })), rim = spot.filter((p) => Math.hypot(...p) > 0.01);
  check("a spotlight is a cone down -Z at its own half-angle", rim.length > 0 && rim.every((p) => Math.abs(Math.acos(-p[2] / Math.hypot(...p)) - 0.5) < 1e-6));
  check("…and selected, as long as its range", Math.abs(far(lightLines({ kind: "spot", angle: 0.5, range: 9 }, true)) - 9) < 1e-6);
  const sun = at(lightLines({ kind: "directional" })), tip = sun.reduce((a, b) => (b[2] < a[2] ? b : a));
  check("a sun is an arrow down -Z, with no reach (it has none)", tip[2] < -1 && tip[0] === 0 && tip[1] === 0 && lightLines({ kind: "directional", range: 5 }, true).length === 0);
  const lamp = at(lightLines({ kind: "point" })); check("a lamp's spikes point every way alike", [0, 1, 2].every((k) => Math.abs(lamp.reduce((t, p) => t + p[k], 0)) < 1e-6));
  const g = makeLightGizmo(0xffffff), lines = () => g.children.filter((c: any) => c !== g.userData.dot), was = lines()[0]; shapeLightGizmo(g, { kind: "point", color: 0xff0000 });
  check("a new colour is worn without building the shape again", lines()[0] === was && was.material.color.getHex() === 0xff0000 && g.userData.dot.material.color.getHex() === 0xff0000);
  shapeLightGizmo(g, { kind: "spot", angle: 0.5, range: 4, color: 0xff0000 }, true); check("selected, it wears its shape and its reach", lines().length === 2 && lines()[0] !== was);
  { const host = new Group(); host.scale.set(3, 1, 2); host.add(g); sizeShape(g); }
  check("a scaled light wears a bigger shape, its reach still the real one", lines()[0].scale.x === 3 && lines()[0].scale.y === 3 && lines()[1].scale.x === 1 && Math.abs(g.scale.x - 1 / 3) < 1e-9);
  { const host = new Group(), fresh = makeLightGizmo(0xffffff), L = { kind: "spot", angle: 0.5, range: 4 }; host.scale.setScalar(3); host.add(fresh);
    const drawn = () => { host.updateMatrixWorld(); return fresh.children.filter((c: any) => c !== fresh.userData.dot).map((l: any) => +l.matrixWorld.elements[0].toFixed(6)).join(); };
    shapeLightGizmo(fresh, L, true); const first = drawn(); shapeLightGizmo(fresh, { ...L, angle: 0.6 }, true); const again = drawn(); host.scale.setScalar(5);
    check(`a shape is at its size in the first frame it is drawn: new, built again, and mid-drag (${first} / ${again} / ${drawn()})`, first === "3,1" && again === "3,1" && drawn() === "5,1"); }
  { // a spot stretched unevenly is an oval (render/oval-spot.js), and its shape says so
    const shares = (x: number, y: number, z: number, empty = true) => { const h = new Group(); h.userData.empty = empty; h.scale.set(x, y, z); return ovalOfHost(h)?.map((v: number) => +v.toFixed(3)).join() ?? "round"; };
    const got = [shares(3, 3, 3), shares(2, 2, 9), shares(2, 0.5, 1), shares(-1, 4, 1), shares(2, 0.5, 1, false)];
    check("only an uneven X and Y make an oval, its angle the wider one's; a light on a thing with a body keeps a round beam", got.join(" ") === "round round 1,0.25 0.25,1 round", got.join(" "));
    const host = new Group(), m = makeLightGizmo(0xffffff), L = { kind: "spot", angle: 0.5, range: 9 }; host.userData.empty = true; host.add(m); shapeLightGizmo(m, L, true); host.scale.set(2, 0.5, 1); host.updateMatrixWorld();
    const reach = at([...m.children.find((c: any) => c.userData.reach).geometry.attributes.position.array]).filter((p) => Math.hypot(...p) > 0.01), most = (k: number) => Math.max(...reach.map((p) => Math.abs(p[k] / p[2])));
    check("…and stretched while it is dragged, its lines are that oval, each side as long as its range", Math.abs(most(0) - Math.tan(0.5)) < 1e-4 && Math.abs(most(1) - Math.tan(0.5) / 4) < 1e-4 && reach.every((p) => Math.abs(Math.hypot(...p) - 9) < 1e-4), `${most(0)} ${most(1)}`); }
  check("its dot is one size on the screen: twice as far, twice as big in the world", Math.abs(radiusFor(14, 20, 1.7, 720) / radiusFor(14, 10, 1.7, 720) - 2) < 1e-9);
}
shapeRows();
const litEmpty = (id: string) => { const g = new Group(); g.userData.entityId = id; g.userData.empty = true; g.add(makeLightGizmo(0xffd9a0)); return g; };

console.log("\nlight readers — a lit Empty is found by what it is\n");

{
  const obj = litEmpty("lamp");
  check("materialsOf(a lit Empty) is [] — the gizmo is no material slot", materialsOf(obj).length === 0, JSON.stringify(materialsOf(obj).map((m) => m.slot)));
}

{ // two materials whose names normalize to the same 48-character key are still two slots (the "-2" is not cut off)
  const long = "a".repeat(60), mesh = (name: string) => ({ isMesh: true, material: { name }, userData: {}, children: [] });
  const obj = { userData: { entityId: "twin" }, children: [mesh(long), mesh(long.toUpperCase())] };
  const slots = materialsOf(obj).map((m) => m.slot);
  check("two long same-key material names get two distinct slots", slots.length === 2 && slots[0] !== slots[1] && slots.every((k) => k.length <= 48), JSON.stringify(slots));
}

{
  const obj = litEmpty("lamp"); obj.position.set(4, 2, -3); obj.updateMatrixWorld(true);
  lod.entities.set("lamp", obj);
  check("boxOf(a lit Empty) ignores its gizmo — an Empty has no model box", boxOf("lamp") === null, JSON.stringify(boxOf("lamp")));
  lod.entities.delete("lamp");
}

{
  H.W.seed({ bulb: { pos: [0, 2, 0], light: { color: 0xff8800, intensity: 16, range: 6 } }, box: { pos: [1, 0, 0] } });
  H.sync();
  H.entities.set("bulb", litEmpty("bulb")); H.entities.set("box", Object.assign(new Group(), { userData: { entityId: "box", empty: true } }));
  setEditHooks({ casting: lightCasting });
  castingKeys.clear();
  const off = liveFor("bulb");
  check("liveFor(a lit Empty).casting is false while its request holds no slot", off.casting === false, String(off.casting));
  castingKeys.add("complight:bulb");
  const on = liveFor("bulb");
  check("…and true once complight:bulb holds one", on.casting === true, String(on.casting));
  check("…and a light lists no parts or materials", on.parts === undefined && on.materials === undefined, JSON.stringify([on.parts, on.materials]));
  check("an unlit thing has no casting", liveFor("box").casting === undefined, String(liveFor("box").casting));
}

{ // a light whose host isn't realized is placed at the fold's WORLD pose and aimed by its world q
  const M: any = await import("../../client/lib/realize/models.js"), S: any = (await import("../../client/lib/state.js")).state;
  const was = S.st, qy = [0, Math.SQRT1_2, 0, Math.SQRT1_2];   // a quarter turn about +Y
  S.st = { ...was, entities: { pole: { pos: [10, 0, 0], q: qy }, spot: { pos: [0, 2, 1], q: [0, 0, 0, 1], parent: { to: "pole", offset: [0, 2, 1], q: [0, 0, 0, 1] }, light: { kind: "spot", angle: 0.5 } } } };
  const spec = M.lightSpec?.("spot", S.st.entities.spot, { kind: "spot", angle: 0.5, intensity: 1 }, null);
  S.st = was;
  const near = (a: number[], b: number[]) => !!a && a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
  check("an unrealized child's light sits at its world pos (the pole's turn applied: [11, 2, 0]) and carries the world q", !!spec && near(spec.pos, [11, 2, 0]) && near(spec.q, qy), JSON.stringify(spec));
}

console.log(failures ? `\n\x1b[31m${failures} failed\x1b[0m` : "\nall passed");
process.exit(failures ? 1 : 0);

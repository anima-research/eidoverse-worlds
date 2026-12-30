// The selection outline (client/lib/edit/select-outline.js): which meshes of a selected thing go into its mask, and that
// drawing the mask leaves the scene, the camera and the meshes as they were. How the line looks needs a GPU: not here.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/select-outline-test.ts
import { fileURLToPath } from "node:url";
import { plugin } from "bun";
import { stubResolve } from "../harness/stub.ts";
import { suite } from "../gate/suite.ts";

const g: any = (globalThis as any).__so = { hook: null, drawn: null, fail: false, xr: false };
plugin({ name: "select-outline-stubs", setup(b) {
  stubResolve(b, /^(\.\.?\/)+(core|render\/render)\.js$/, (a) => ({ path: a.path.includes("render/render") ? "render" : "core", namespace: "so" }));
  b.onLoad({ filter: /.*/, namespace: "so" }, (a) => ({ loader: "js", contents: a.path === "core"
    ? `import * as THREE from ${JSON.stringify(fileURLToPath(new URL("../../client/node_modules/three/build/three.webgpu.js", import.meta.url)))};
       export { THREE }; export const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
       export const renderer = { xr: { get isPresenting() { return globalThis.__so.xr; } }, getDrawingBufferSize: (v) => v.set(200, 100), getPixelRatio: () => 1,
         clear: [0x223344, 1], getClearColor(c) { return c.setHex(this.clear[0]); }, getClearAlpha() { return this.clear[1]; }, setClearColor(c, a) { this.clear = [c.getHex(), a]; } }; Object.assign(globalThis.__so, { THREE, scene, camera, renderer });`
    : `export const setBeforeWorld = (fn) => { globalThis.__so.hook = fn; };
       export const renderAside = (sc, cam, rt) => { const on = [], mats = []; sc.traverse((o) => { if (o.isMesh && o.layers.test(cam.layers)) { on.push(o.name); mats.push(o.material); } });
         globalThis.__so.drawn = { on, mats, over: !!sc.overrideMaterial, bg: sc.background, clear: globalThis.__so.renderer.clear, size: [rt.width, rt.height] }; if (globalThis.__so.fail) throw new Error('draw'); };` }));
} });
const { syncSelectOutline, clearSelectOutline, selectOutlineDebug } = await import("../../client/lib/edit/select-outline.js");
const { THREE, scene, camera, renderer } = g;
const S = suite("select-outline");

const mesh = (name: string, ud: any = {}) => { const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); m.name = name; m.userData = ud; return m; };
const crate = new THREE.Group(), hidden = mesh("hidden"), part = new THREE.Group(), mounted = new THREE.Group();
hidden.visible = false; part.userData = { entityId: "p", part: true }; part.add(mesh("part")); mounted.userData = { entityId: "kid" }; mounted.add(mesh("mounted"));
crate.add(mesh("body"), hidden, mesh("gizmo", { isGizmo: true }), mesh("emitter", { emitterOf: "crate" }), part, mounted);
scene.add(crate, mesh("other")); const lamp = new THREE.Group(); scene.add(lamp); const sky = scene.background = new THREE.Color(1, 0, 0);
const entities = new Map<string, any>([["other", scene.children[1]], ["crate", crate], ["lamp", lamp]]);
const all = [...crate.children.flatMap((c: any) => c.isMesh ? [c] : c.children)], skyNode = (scene.backgroundNode = {} as any);
const origMats = all.map((m) => m.material);
const state = () => JSON.stringify([scene.background === sky, scene.backgroundNode === skyNode, scene.overrideMaterial, camera.layers.mask, all.map((m) => m.layers.mask), all.map((m, i) => m.material === origMats[i]), renderer.clear]), before = state();

syncSelectOutline([], entities); g.hook(); const warmed = selectOutlineDebug().shown; g.hook();
S.check("the line's shader is drawn once with nothing picked (it compiles on entering, not on the first pick), and only once", warmed && !selectOutlineDebug().shown && g.drawn === null);
syncSelectOutline(["crate", "gone"], entities); g.hook();
S.check("the mask holds the selected thing and its parts: not what is hidden, a gizmo, an emitter, mounted on it, or another thing — and swaps m.material directly without scene.overrideMaterial",
  JSON.stringify({ ...g.drawn, mats: undefined }) === JSON.stringify({ on: ["body", "part"], over: false, bg: null, clear: [0, 0], size: [200, 100] })
    && g.drawn.mats.length === 2 && g.drawn.mats[0] === g.drawn.mats[1] && g.drawn.mats[0].isMeshBasicNodeMaterial && g.drawn.mats[0] !== origMats[0],
  JSON.stringify({ ...g.drawn, mats: g.drawn?.mats?.length }));
S.check("the line is shown, and drawing the mask leaves the sky, the materials and the layers as they were", selectOutlineDebug().shown && state() === before, state());
const quad = scene.children.find((c: any) => c.material?.name === "select-outline");
S.check("the line's own shader survives the wireframe and flat views, and it draws before the name labels", quad.material.allowOverride === false && quad.renderOrder < 99);

{ const posNode = { isNode: true }; const swayMat = new THREE.MeshBasicNodeMaterial(); swayMat.positionNode = posNode;
  const sway = mesh("sway"); sway.material = swayMat; const plain = mesh("plain"); const plant = new THREE.Group(); plant.add(plain, sway); scene.add(plant); entities.set("plant", plant);
  syncSelectOutline(["plant"], entities); g.hook();
  const [mPlain, mSway] = g.drawn.mats;
  S.check("a mesh with a custom positionNode gets its own mask clone carrying positionNode, while plain meshes share maskMat and both restore",
    mPlain !== mSway && mPlain.positionNode === null && mSway.positionNode === posNode && plain.material !== mPlain && sway.material === swayMat,
    JSON.stringify({ same: mPlain === mSway, plainPos: !!mPlain?.positionNode, swayPos: mSway?.positionNode === posNode, restored: sway.material === swayMat }));
  scene.remove(plant); entities.delete("plant"); }

const got = syncSelectOutline(["other", "crate", "lamp"], entities);
S.check("the first thing picked is the bright one, and a thing with nothing to outline is handed back for a box",
  [...got.keys()].join() === "other,crate" && [...selectOutlineDebug().order.values()].join() === "1,3,3", JSON.stringify([[...got.keys()], [...selectOutlineDebug().order.values()]]));
part.visible = false; S.check("a thing inside something hidden is handed back for a box", syncSelectOutline(["p"], new Map([["p", part.children[0]]])).size === 0); part.visible = true;
g.xr = true; g.drawn = null; g.hook();
S.check("in a headset no mask is drawn, no line shown, and every selected thing is handed back for a box", g.drawn === null && !selectOutlineDebug().shown && syncSelectOutline(["crate"], entities).size === 0); g.xr = false;

syncSelectOutline(["crate"], entities); g.fail = true; let threw = false; try { g.hook(); } catch { threw = true; } g.fail = false;
S.check("after a mask that fails to draw, the scene is as it was and the selection is handed back for boxes", threw && state() === before && syncSelectOutline(["crate"], entities).size === 0 && !selectOutlineDebug().shown, state());
clearSelectOutline();
S.check("clearing takes the line out of the scene and stops the extra pass, and the next selection is outlined again", g.hook === null && !quad.parent && syncSelectOutline(["crate"], entities).size === 1);
clearSelectOutline();
const fresh = await import("../../client/lib/edit/select-outline.js?first"); fresh.syncSelectOutline(["crate"], entities); g.fail = true; try { g.hook(); } catch {} g.fail = false;
S.check("a mask that fails on the very first frame leaves no line drawn from it", !fresh.selectOutlineDebug().shown);
S.done();

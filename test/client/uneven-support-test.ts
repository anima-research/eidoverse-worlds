/**
 * Uneven support (#84), end to end: a scratch sequencer serves /geom's topGrid for meshes this file builds into the
 * server's OPT_DIR/store, a WorldAgent registers that grid, and the colliders are asked where a body would ask.
 *
 *   bun test/client/uneven-support-test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Document, NodeIO } from "@gltf-transform/core";
import { WorldAgent } from "../../mcpl/agent.ts";
import { supportHolders, supportShape, inWorld } from "../../mcpl/physics.ts";
import { summarizeGlb } from "../../server/geometry.ts";
import { requester, scratchSequencer } from "../harness/harness.ts";
import { suite } from "../gate/suite.ts";
import { until } from "../gate/wait.ts";
import { qFromYaw } from "../../shared/rot.js";
import { helloOf } from "../../shared/protocol/hello.js";
import { decideSupportClass, CERT_MAX_WORLD } from "../../shared/support-class.js";

const { check, done } = suite("uneven-support");
const WORLD = "uneventest";

/** A GLB of one triangle mesh. */
function meshGlb(name: string, pos: Float32Array, idx: Uint32Array) {
  const doc = new Document(), buf = doc.createBuffer();
  const prim = doc.createPrimitive().setMaterial(doc.createMaterial("m"))
    .setIndices(doc.createAccessor().setType("SCALAR").setBuffer(buf).setArray(idx))
    .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setBuffer(buf).setArray(pos));
  doc.createScene("s").addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
  return new NodeIO().writeBinary(doc);
}
/** A heightfield sheet over [x0, x0 + w] × [z0, z0 + d] in `nx` × `nz` quads, `y(ix, iz)` high at each vertex. */
function sheetGlb(name: string, x0: number, z0: number, w: number, d: number, nx: number, nz: number, y: (ix: number, iz: number) => number) {
  const pos = new Float32Array((nx + 1) * (nz + 1) * 3), idx = new Uint32Array(nx * nz * 6);
  for (let iz = 0; iz <= nz; iz++) for (let ix = 0; ix <= nx; ix++) {
    const i = (iz * (nx + 1) + ix) * 3; pos[i] = x0 + (w * ix) / nx; pos[i + 1] = y(ix, iz); pos[i + 2] = z0 + (d * iz) / nz;
  }
  let k = 0;
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    const a = iz * (nx + 1) + ix, b = a + 1, c = a + nx + 1, e = c + 1;
    idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = e;
  }
  return meshGlb(name, pos, idx);
}
/** A closed box [-hx, hx] × [0, h] × [-hz, hz]. */
const boxGlb = (hx: number, h: number, hz: number) => meshGlb("crate",
  new Float32Array([-hx, 0, -hz, hx, 0, -hz, hx, 0, hz, -hx, 0, hz, -hx, h, -hz, hx, h, -hz, hx, h, hz, -hx, h, hz]),
  new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]));

const CLOTH = { x0: -1.5, z0: -1, w: 3, d: 2, nx: 96, nz: 64, foldIx: 77, foldIz: [24, 40] as const, foldH: 0.25 };
const clothAt = (x: number, z: number) => 0.02 * Math.sin(x * 6.3) * Math.cos(z * 5.1) + 0.3 * Math.exp(-((x + 0.8) ** 2 + z ** 2) / (2 * 0.35 ** 2));
const clothX = (ix: number) => CLOTH.x0 + (CLOTH.w * ix) / CLOTH.nx, clothZ = (iz: number) => CLOTH.z0 + (CLOTH.d * iz) / CLOTH.nz;
const onFold = (ix: number, iz: number) => ix === CLOTH.foldIx && iz >= CLOTH.foldIz[0] && iz <= CLOTH.foldIz[1];
const DOME = { r: 1.2, crown: 0.9, flat: 0.4, n: 64, spike: [44, 32] as const, spikeY: 1.1 };
const domeAt = (x: number, z: number) => { const r = Math.hypot(x, z) / DOME.r;
  return r >= 1 ? 0 : r <= DOME.flat ? DOME.crown : DOME.crown * Math.cos(((r - DOME.flat) / (1 - DOME.flat)) * Math.PI / 2) ** 2; };

const optDir = mkdtempSync(join(process.env.PROTOCOL_SCRATCH || tmpdir(), "ew-uneven-opt-"));
mkdirSync(join(optDir, "store"), { recursive: true });
process.on("exit", () => rmSync(optDir, { recursive: true, force: true }));
const place = async (file: string, bytes: Uint8Array) => { writeFileSync(join(optDir, "store", file), bytes); return { lib: `store/${file}`, sum: (await summarizeGlb(join(optDir, "store", file)))! }; };
const cloth = await place("uneven-cloth.glb", await sheetGlb("cloth", CLOTH.x0, CLOTH.z0, CLOTH.w, CLOTH.d, CLOTH.nx, CLOTH.nz,
  (ix, iz) => clothAt(clothX(ix), clothZ(iz)) + (onFold(ix, iz) ? CLOTH.foldH : 0)));
const dome = await place("uneven-dome.glb", await sheetGlb("dome", -DOME.r, -DOME.r, 2 * DOME.r, 2 * DOME.r, DOME.n, DOME.n,
  (ix, iz) => ix === DOME.spike[0] && iz === DOME.spike[1] ? DOME.spikeY : domeAt(-DOME.r + (2 * DOME.r * ix) / DOME.n, -DOME.r + (2 * DOME.r * iz) / DOME.n)));
const crate = await place("uneven-crate.glb", await boxGlb(0.6, 1, 0.6));

const S = await scratchSequencer("uneven", { worlds: [WORLD], owner: "warden", serverEnv: { OPT_DIR: optDir, TRUST_NAMES: "1", SKIP_OPT_SWEEP: "1" } });
const URL_ = `ws://127.0.0.1:${S.PORT}/ws`;
const warden = new WebSocket(URL_);
const rq = requester(warden);
let joined = false;
warden.addEventListener("message", (ev: MessageEvent) => { try { if (JSON.parse(String(ev.data))?.type === "snapshot") joined = true; } catch { /* not JSON */ } });
warden.onopen = () => warden.send(JSON.stringify({ type: "join", hello: helloOf(), world: WORLD, id: "warden", replica: true }));
await until("the warden has joined", () => joined, { ms: 15_000 });
type T = { pos: number[]; yaw: number; scale: number };
const make = async (id: string, model: string, t: T) => {
  const r = await rq.request("create", { id, model, components: { transform: { pos: t.pos, q: qFromYaw(t.yaw), scale: [t.scale, t.scale, t.scale] } } });
  if (!r?.ok) throw new Error(`${id} wasn't made: ${JSON.stringify(r)}`);
};
const bid = (id: string) => `${WORLD}/${rq.ids.of(id)}`;

// the grid is the agent's fallback for a mesh past its exact-collision limits (mcpl/agent-ground.ts meshFor)
const agent: any = new WorldAgent({ url: URL_, name: "prober", world: WORLD });
agent.ground.meshFor = async () => null;
await agent.connect();

let colliders: any, THREE: any;
/** The ground a body finds at (x, z), asked from above. */
const groundAt = (x: number, z: number): number => inWorld(WORLD, () => colliders.resolveColliders(new THREE.Vector3(x, 10, z), () => 0, 0.05, 0.03));
/** Where a grid cell's centre lies in the world under a thing's transform (three's turn about +Y). */
const cellWorld = (g: any, ix: number, iz: number, t: T) => {
  const lx = g.minXZ[0] + (g.sizeXZ[0] * (ix + 0.5)) / g.n, lz = g.minXZ[1] + (g.sizeXZ[1] * (iz + 0.5)) / g.n;
  const c = Math.cos(t.yaw), s = Math.sin(t.yaw);
  return { x: t.pos[0] + (lx * c + lz * s) * t.scale, z: t.pos[2] + (-lx * s + lz * c) * t.scale, lx, lz };
};
const tallest = (g: any) => { let best: { ix: number; iz: number; top: number } | null = null;
  for (let iz = 0; iz < g.n; iz++) for (let ix = 0; ix < g.n; ix++) { const top = g.cells[iz * g.n + ix]; if (top !== null && (!best || top > best.top)) best = { ix, iz, top }; }
  return best; };

const B: T = { pos: [4, 0.5, 4], yaw: 0.9, scale: 1.25 };
const D: T = { pos: [20, 0, 20], yaw: 0.7, scale: 0.88 };
await make("cloth1", cloth.lib, B);
await make("dome1", dome.lib, D);
await make("crate1", crate.lib, { pos: [40, 0, 40], yaw: 0, scale: 1 });
await until("the cloth, the dome and the crate hold support", () => ["cloth1", "dome1", "crate1"].every((id) => supportHolders()[bid(id)]), { ms: 15_000 });
// once the agent's sim has loaded, its plugin routes client/lib/core.js to mcpl/headless-core.mjs: the colliders it fills are these
colliders = await import("../../client/lib/colliders.js"); ({ THREE } = await import("../../mcpl/headless-core.mjs"));

{
  const g = cloth.sum.topGrid;
  const served: any = await (await fetch(`${S.BASE}/geom?lib=${encodeURIComponent(cloth.lib)}`)).json();
  check("U1 /geom serves the cloth its grid and its lie, past the uneven line, as the model's file reads",
    !!g && cloth.sum.lie! > 0.1 && served.lie === cloth.sum.lie && JSON.stringify(served.topGrid) === JSON.stringify(g), JSON.stringify({ served: served.lie, file: cloth.sum.lie, grid: !!served.topGrid }));
  check("U2 (grid fallback) the agent holds the cloth by that grid, not its box", supportShape(bid("cloth1")) === "grid", supportShape(bid("cloth1")));
  const top = g && tallest(g);
  if (g && top) {
    const p = cellWorld(g, top.ix, top.iz, B), want = B.pos[1] + top.top * B.scale, got = groundAt(p.x, p.z);
    check("U3 on the cushion the ground is the cell's top, turned and scaled into the world", Math.abs(got - want) < 0.02, `ground ${got.toFixed(3)}, want ${want.toFixed(3)}`);
    const tops = (g.cells.filter((c: number | null) => c !== null) as number[]).sort((a, b) => a - b), med = tops[tops.length >> 1];
    const mi = g.cells.findIndex((c: number | null) => c === med), mp = cellWorld(g, mi % g.n, Math.floor(mi / g.n), B), mg = groundAt(mp.x, mp.z);
    const boxTop = B.pos[1] + cloth.sum.bbox.max[1] * B.scale;
    check("U4 bare cloth holds a body at cloth height, not at the box top", Math.abs(mg - (B.pos[1] + med * B.scale)) < 0.02 && boxTop - mg > 0.1, `ground ${mg.toFixed(3)}, box top ${boxTop.toFixed(3)}`);
    const off = cellWorld({ ...g, minXZ: [g.minXZ[0] + g.sizeXZ[0] + 0.5 / B.scale, g.minXZ[1]], sizeXZ: [0, g.sizeXZ[1]] }, 0, g.n >> 1, B);
    const og = groundAt(off.x, off.z);
    check("U5 half a metre off the cloth's edge is terrain, not cloth stretched over air", Math.abs(og) < 1e-6, `ground ${og.toFixed(3)}`);
    const fx = clothX(CLOTH.foldIx), fz = clothZ((CLOTH.foldIz[0] + CLOTH.foldIz[1]) >> 1);
    const fix = Math.floor(((fx - g.minXZ[0]) / g.sizeXZ[0]) * g.n), fiz = Math.floor(((fz - g.minXZ[1]) / g.sizeXZ[1]) * g.n);
    const fc = cellWorld(g, fix, fiz, B), surface = clothAt(fc.lx, fc.lz), vertexTop = clothAt(fx, fz) + CLOTH.foldH;
    check("U6 setup: the fold's cell has a vertex more than 0.1 m above the cloth at the cell's centre", vertexTop - surface > 0.1, { vertexTop, surface });
    const fg = groundAt(fc.x, fc.z), cap = B.pos[1] + surface * B.scale + CERT_MAX_WORLD;
    check("U7 the fold's cell is not offered, and a body there never stands on the fold's top", g.cells[fiz * g.n + fix] === null && fg <= cap + 1e-6,
      `cell ${g.cells[fiz * g.n + fix]}, ground ${fg.toFixed(3)}, cloth there + bound ${cap.toFixed(3)}`);
  }
}

{
  const g = dome.sum.topGrid, [w, h, d] = dome.sum.bbox.size;
  const cls = (s: number) => decideSupportClass({ w: w * s, d: d * s, h: h * s, lie: dome.sum.lie! * s });
  check("U8 setup: the dome is no floor at its own size, and an uneven floor at ×0.88", !cls(1).floorShaped && cls(D.scale).uneven, { h, lie: dome.sum.lie });
  check("U8b setup: its tallest offered cell is the crown, under the box top", !!g && Math.abs((tallest(g)?.top ?? 0) - DOME.crown) < 0.01 && h - DOME.crown > 0.15, { top: g && tallest(g)?.top, h });
  const top = g && tallest(g);
  if (g && top) {
    const p = cellWorld(g, top.ix, top.iz, D), want = D.pos[1] + top.top * D.scale, got = groundAt(p.x, p.z);
    check("U9 (grid fallback) the scaled dome holds a body on its crown, not its box top", supportShape(bid("dome1")) === "grid" && Math.abs(got - want) < 0.02,
      `${supportShape(bid("dome1"))}: ground ${got.toFixed(3)}, want ${want.toFixed(3)} (box top ${(dome.sum.bbox.max[1] * D.scale).toFixed(3)})`);
  } else check("U9 (grid fallback) the dome's grid has a certified cell", false, JSON.stringify(g)?.slice(0, 200));
}

{
  const seams = agent.supportSeams;
  await make("cloth2", cloth.lib, { pos: [80, 0.5, 80], yaw: 0, scale: 2 });
  await until("the agent has decided about the doubled cloth", () => agent.supportSeams > seams || supportHolders()[bid("cloth2")], { ms: 15_000 });
  check("U10 (grid fallback) a grid stretched past its certification registers nothing (no grid, no box), and says so", !supportHolders()[bid("cloth2")] && agent.supportSeams > seams,
    JSON.stringify({ held: Object.keys(supportHolders()), seams: agent.supportSeams }));
}

{
  const want = crate.sum.bbox.max[1], got = groundAt(40, 40);
  check("U11 a crate is held by its box, its top where it is", supportShape(bid("crate1")) === "box" && Math.abs(got - want) < 1e-3, `${supportShape(bid("crate1"))}: ground ${got}, box top ${want}`);
}

agent.close();
try { warden.close(); } catch { /* closed */ }
await S.cleanup();
done();

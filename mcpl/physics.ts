import { plugin } from "bun";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { poseChannels } from "../shared/humanoid.js";
import { clampBodyScale } from "../shared/presencewire.js";
import { isFiniteVec3 } from "../shared/protocol/is.js";
import { CONTACT_POINTS, FAIL_CLOSED_BODY_BOUNDS, contactSeed, bodyProfileFromGltf, resolveContactAnchor, type BodyBounds, type ContactPoint } from "../shared/contact.js";
import { bodyTagsFromGltf, advertisedReachNames } from "../shared/bodytags.js";
import { solveTaggedChain } from "../shared/bodyreach.js";
import { leafForceFor, DEFAULT_LEAF_FORCE } from "../shared/leafforce.js";
import { bodyFrame, fromBody } from "../shared/joints.js";
import { colliderFor } from "../shared/bodyscale.js";
import { NAV_NUDGE, type NavProbe } from "../shared/navgrid.js";
import { findFreeSpot, colliderProbes } from "../shared/unstuck.js";
import { gltfFor, ModelRefusal } from "./rigbones.ts";

const HEADLESS_CORE = fileURLToPath(new URL("./headless-core.mjs", import.meta.url));
const CLIENT_CORE = fileURLToPath(new URL("../client/lib/core.js", import.meta.url));

let simMods: {
  Ragdoll: any;
  Body: any;
  engine: string;
  rig: { glbJson: any; humanBones: any; worldPositions: any; worldRotations: any; makeAvatar: any };
  THREE: any;
  terrain: any;
  colliders: any;
  reachbone: { measureChain: any; solveChain: any };
} | null = null;
let simFailed = false;
let simLoading: Promise<typeof simMods> | null = null;

function loadSim(): Promise<typeof simMods> {
  if (simMods) return Promise.resolve(simMods);
  if (simFailed) return Promise.resolve(null);
  simLoading ??= (async () => {
    try {
      plugin({
        name: "headless-body-core",
        setup(build) {
          build.onResolve({ filter: /^(\.\.?\/)+core\.js$/ }, (a) => (a.path === "./core.js" || resolve(dirname(a.importer), a.path) === CLIENT_CORE ? { path: HEADLESS_CORE } : undefined));
        },
      });
      const core = await import("./headless-core.mjs");
      const rag = await import("../client/lib/ragdoll/ragdoll.js");
      const rig = await import("./rig.ts");
      const terrain = await import("../client/lib/terrain.js");
      const colliders = await import("../client/lib/colliders.js");
      const reachbone = await import("../client/lib/avatar/reachbone.js");
      let Body: any = rag.Ragdoll;
      let engine = "verlet";
      const want = process.env.AGENT_BODY_ENGINE ?? "ammo";
      if (want === "ammo") {
        try {
          const ammo = await import("../client/lib/ragdoll/ammodoll.js");
          if (await (await import("../client/lib/ragdoll/ammo-load.js")).ensureAmmo()) { Body = ammo.AmmoRagdoll; engine = "ammo"; }
          else console.warn("[physics] ammo wasm did not open — falling back to verlet");
        } catch (e) {
          console.warn("[physics] ammodoll unavailable — falling back to verlet:", e);
        }
      }
      console.log(`[physics] headless body engine: ${engine}`);
      simMods = { Ragdoll: rag.Ragdoll, Body, engine, rig, THREE: core.THREE, terrain, colliders, reachbone };
      return simMods;
    } catch (e) {
      simFailed = true;
      console.error("[physics] headless ragdoll unavailable — agents will slump instead:", e);
      return null;
    }
  })();
  return simLoading;
}

/** Hand the sim the world's ground: the same heightAt the walking clamp uses. Null restores flat zero. No-op when
 *  the sim is unavailable. */
export async function setHeightField(fn: ((x: number, z: number) => number) | null) {
  const m = await loadSim();
  if (!m) return;
  m.terrain.setTerrain(fn ? { mesh: null, heightAt: fn } : null);
}

/** Hand the sim the world's water, so a body that falls in floats (ammodoll.js, via terrain.js's seam):
 *  {level, sample(x, z), time()} — the agent's own water analysis and wave clock — or null. */
export async function setWaterField(f: { level: number; sample: (x: number, z: number) => unknown; time: () => number } | null) {
  const m = await loadSim();
  if (!m) return;
  m.terrain.setWaterField(f);
}

const holders = new Map<string, Set<string>>();

const absentOrFiniteVec3 = (v: unknown) => v == null || isFiniteVec3(v);
const stretchOf = (x: { scale3?: number[] }): [number, number, number] | null => {
  if (!Array.isArray(x.scale3)) return null;
  const [a, b, c] = x.scale3.map(Math.abs);
  return a === b && b === c ? null : [a, b, c];
};
const fitXform = <T extends { scale?: number; scale3?: number[] }>(x: T, k: number[] | null): T =>
  ({ ...x, scale: k ? 1 : Math.abs(x.scale ?? 1), scale3: undefined });

/** Register a placed entity's support geometry (a local-frame box + world
 *  transform) so settling bodies rest on it. `holder` is the claiming agent;
 *  the box survives until every holder has removed it. */
export async function registerSupport(
  holder: string, id: string, min: number[], max: number[],
  xform: { position: number[]; yaw?: number; scale?: number; scale3?: number[] },
) {
  if (![min, max, xform?.position].every(isFiniteVec3)
      || !Number.isFinite(xform.yaw ?? 0) || !Number.isFinite(xform.scale ?? 1) || !absentOrFiniteVec3(xform.scale3)) {
    console.error(`[physics] support ${id} abstained — non-finite geometry/transform`);
    return;
  }
  const m = await loadSim();
  if (!m) return;
  (holders.get(id) ?? holders.set(id, new Set()).get(id)!).add(holder);
  const k = stretchOf(xform);
  if (k) m.colliders.fitSupportBox(id, min.map((v, i) => v * k[i]), max.map((v, i) => v * k[i]), fitXform(xform, k));
  else m.colliders.fitSupportBox(id, min, max, fitXform(xform, null));
  generation++;
  scopeEntry(m, id);
}

/** test/debug probe: who holds which support box (copies, not live references). */
export const supportHolders = (): Record<string, string[]> =>
  Object.fromEntries([...holders].map(([id, hs]) => [id, [...hs]]));

/** Register HEIGHTFIELD support from a served topGrid, for floor-shaped assets whose box top is wrong. Same holder
 *  discipline as registerSupport. False when refused: the caller must ABSTAIN, never fall back to the box top. */
export async function registerSupportGrid(
  holder: string, id: string, topGrid: unknown,
  xform: { position: number[]; yaw?: number; scale?: number; scale3?: number[] },
): Promise<boolean> {
  if (!isFiniteVec3(xform?.position)
      || !Number.isFinite(xform.yaw ?? 0) || !Number.isFinite(xform.scale ?? 1) || !absentOrFiniteVec3(xform.scale3)) {
    console.error(`[physics] grid support ${id} abstained — non-finite transform`);
    return false;
  }
  const m = await loadSim();
  if (!m) return false;
  const k = stretchOf(xform);
  const grid: any = topGrid;
  const mm = (v: number) => Math.round(v * 1000) / 1000;
  const fitted = k && grid && typeof grid === "object" && Array.isArray(grid.minXZ) && Array.isArray(grid.sizeXZ) && Array.isArray(grid.cells)
    ? { ...grid, minXZ: [mm(grid.minXZ[0] * k[0]), mm(grid.minXZ[1] * k[2])], sizeXZ: [mm(grid.sizeXZ[0] * k[0]), mm(grid.sizeXZ[1] * k[2])],
        cells: grid.cells.map((c: unknown) => (typeof c === "number" ? mm(c * k[1]) : c)) }
    : topGrid;
  if (!m.colliders.fitSupportGrid(id, fitted, fitXform(xform, k))) return false;
  generation++;
  scopeEntry(m, id);
  (holders.get(id) ?? holders.set(id, new Set()).get(id)!).add(holder);
  return true;
}

const meshGeometries = new WeakMap<object, any>();

/** Register a placed entity's REAL collider, fitted by colliders.js from its triangles (server/geometry.ts
 *  collisionTriangles) with the browser's `collide`/scale/lib arguments (client/lib/realize/models.js); stretched
 *  things in a stretched copy. decide() picks box, pillar or exact trimesh as the browser does, so walls hold an
 *  agent back. Same holder discipline as registerSupport. */
export async function registerMeshSupport(
  holder: string, id: string, mesh: { positions: Float32Array; indices: Uint32Array },
  xform: { position: number[]; yaw?: number; scale?: number; scale3?: number[]; collide?: string; model?: string },
): Promise<boolean> {
  if (!isFiniteVec3(xform?.position)
      || !Number.isFinite(xform.yaw ?? 0) || !Number.isFinite(xform.scale ?? 1) || !absentOrFiniteVec3(xform.scale3)) {
    console.error(`[physics] mesh support ${id} abstained — non-finite transform`);
    return false;
  }
  const m = await loadSim();
  if (!m) return false;
  const { THREE } = m;
  let geom = meshGeometries.get(mesh);
  if (!geom) {
    geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    geom.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    meshGeometries.set(mesh, geom);
  }
  const k = stretchOf(xform);
  if (k) geom = geom.clone().scale(k[0], k[1], k[2]);
  const s = fitXform(xform, k).scale!;
  const root = new THREE.Group();
  root.add(new THREE.Mesh(geom));
  root.position.set(xform.position[0], xform.position[1], xform.position[2]);
  root.rotation.y = xform.yaw ?? 0;
  root.scale.setScalar(s);
  root.updateMatrixWorld(true);
  try {
    const lib = k ? null : xform.model ?? null;
    m.colliders.fitCollider(id, root, { collide: xform.collide, scale: s, lib, localFrame: true });
    scopeEntry(m, id);
  } catch (err) {
    console.error(`[physics] mesh support ${id} abstained — fit failed:`, String(err).split("\n")[0]);
    return false;
  }
  generation++;
  (holders.get(id) ?? holders.set(id, new Set()).get(id)!).add(holder);
  return true;
}

const WALKING = colliderFor(1);
const PLAN_R = WALKING.r * Math.SQRT2 + NAV_NUDGE;

let generation = 0;
export const collidersGeneration = () => generation;
function scopeEntry(m: NonNullable<typeof simMods>, id: string) {
  const e = m.colliders.colliders?.get(id), slash = id.indexOf("/");
  if (e && slash > 0) e.scope = id.slice(0, slash);
}

export function supportShape(id: string): "exact" | "box" | "pillar" | "grid" | "data-box" | null {
  const e = simMods?.colliders.colliders?.get(id);
  if (!e) return null;
  return e.exact ? "exact" : e.grid ? "grid" : e.support ? "data-box" : e.pillar ? "pillar" : "box";
}

/** Run `fn` with the collider queries scoped to `world`: an agent process can
 *  hold several worlds' colliders, and a body in one must not stand on, or
 *  be stopped by, a floor or a wall in another at the same coordinates. */
export function inWorld<T>(world: string | null | undefined, fn: () => T): T {
  const C = simMods?.colliders;
  if (!C?.setColliderScope || !world) return fn();
  const prev = C.colliderScope();
  C.setColliderScope(world);
  try { return fn(); } finally { C.setColliderScope(prev); }
}

/** Are the collision modules loaded? Asking starts the load: a body's feet
 *  use the terrain clamp until the answer is yes. */
export function collidersReady(): boolean {
  if (!simMods) void loadSim();
  return simMods != null;
}
let standProbe: any = null;

/** Where the feet stand at `pos`, by client/lib/player/controller.js's rule: resolveColliders with the walking capsule,
 *  which also PUSHES pos.x/z out of solids. Ground height, or null while unloaded (keep the terrain clamp).
 *  Synchronous: called every walk substep. */
export function standOn(pos: { x: number; y: number; z: number }, heightAt: (x: number, z: number) => number): number | null {
  if (!simMods) { void loadSim(); return null; }
  standProbe ??= new simMods.THREE.Vector3();
  standProbe.set(pos.x, pos.y, pos.z);
  const ground = simMods.colliders.resolveColliders(standProbe, heightAt, WALKING.r, WALKING.tall, true);
  pos.x = standProbe.x; pos.z = standProbe.z;
  return ground;
}

/** Where shared/unstuck.js findFreeSpot puts a walking body stuck at `pos`, on the colliders the feet use (standOn's),
 *  within one walk of `from` (where the authority has it; default `pos`).
 *  → its answer ({x, y, z, how} or null: nothing near is free), or undefined while the collision modules load. */
export function freeSpotFor(pos: { x: number; y: number; z: number }, heightAt: (x: number, z: number) => number, from: { x: number; y: number; z: number } | null = null):
  { x: number; y: number; z: number; how: "on-top" | "free" | "nearby" } | null | undefined {
  if (!simMods) { void loadSim(); return undefined; }
  const P = colliderProbes(simMods.colliders, simMods.THREE.Vector3, heightAt, WALKING);
  return findFreeSpot(P.probe, { x: pos.x, y: pos.y, z: pos.z }, { ...P, from });
}

/** Run `fn` with the colliders `ids` out of every query (colliders.suspendCollider: out of the grid, the entry kept) and
 *  put back after — those already out (a thing in a hand) stay as they were. The route planner's passable things: a loose
 *  thing this body would shove is walked INTO, not round (agent.ts walkNow). Synchronous, so no other query sees the gap. */
export function withoutColliders<T>(ids: Iterable<string>, fn: () => T): T {
  const C = simMods?.colliders;
  if (!C?.suspendCollider) return fn();
  const out: string[] = [];
  for (const id of ids) if (C.colliders?.has(id) && !C.isSuspended(id)) { C.suspendCollider(id, true); out.push(id); }
  try { return fn(); } finally { for (const id of out) C.suspendCollider(id, false); }
}

/** The route planner's view of the world (navgrid.js): the feet's own surfaceUnder and resolveColliders. Null while
 *  unloaded. */
export function navProbe(heightAt: (x: number, z: number) => number): NavProbe | null {
  if (!simMods) { void loadSim(); return null; }
  const C = simMods.colliders, v = new simMods.THREE.Vector3();
  return {
    surfaceUnder: (x, z, maxY) => C.surfaceUnder(x, z, heightAt, maxY).y,
    stand: (x, y, z) => {
      v.set(x, y, z);
      const ground = C.resolveColliders(v, heightAt, PLAN_R, WALKING.tall, true);
      const push = Math.hypot(v.x - x, v.z - z);
      v.set(x, y + WALKING.tall / 2, z);
      C.resolveColliders(v, heightAt, PLAN_R, WALKING.tall, false);
      return { ground, push: Math.max(push, Math.hypot(v.x - x, v.z - z)) };
    },
  };
}

/** Can an eye at `from` see `to`? A ray against the fitted colliders (colliders.raySegment: a model's exact triangles where
 *  it was fitted exact, its box otherwise — the colliders the feet use) and the terrain, sampled every half metre.
 *  null while the collision modules are not loaded: the caller decides by distance alone then, and says so. */
export function lineOfSight(from: number[], to: number[], heightAt: (x: number, z: number) => number): boolean | null {
  if (!simMods) { void loadSim(); return null; }
  const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2], far = Math.hypot(dx, dy, dz);
  if (far < 1e-6) return true;
  const T = simMods.THREE;
  const hit = simMods.colliders.raySegment(new T.Vector3(from[0], from[1], from[2]), new T.Vector3(dx / far, dy / far, dz / far), Math.max(0, far - 0.05));
  if (hit != null) return false;
  const n = Math.ceil(far / 0.5);
  for (let k = 1; k < n; k++) { const t = k / n; if (heightAt(from[0] + dx * t, from[2] + dz * t) > from[1] + dy * t + 0.05) return false; }
  return true;
}

export async function removeSupport(holder: string, id: string) {
  const m = await loadSim();
  if (!m) return;
  const hs = holders.get(id);
  if (!hs) return;
  hs.delete(holder);
  if (hs.size) return;
  holders.delete(id);
  m.colliders.removeCollider(id);
  generation++;
}

const skeletons = new WeakMap<object, Promise<Record<string, any> | null>>();

async function skeletonFor(httpBase: string, avatarPath: string): Promise<Record<string, any> | null> {
  const key = `${httpBase}/library/${avatarPath}`;
  let g;
  try { g = await gltfFor(httpBase, avatarPath); }
  catch (e) {
    if (e instanceof ModelRefusal) {
      console.error(`[physics] ${key} can't be read for skeleton (${e.message}); falling back to slump`);
      return null;
    }
    console.error(`[physics] failed to read ${key} for skeleton (will retry next fall):`, (e as Error).message);
    return null;
  }
  if (!g) { console.error(`[physics] ${key} has no readable GLB/VRM skeleton; falling back to slump`); return null; }
  let P = skeletons.get(g);
  if (!P) skeletons.set(g, P = skeletonOf(g, key));
  return P;
}

/** The skeleton in this glTF, or null for one with none. */
async function skeletonOf(g: any, key: string): Promise<Record<string, any> | null> {
  const m = await loadSim();
  if (!m) return null;
  try {
    const bones = m.rig.humanBones(g);
    if (!bones) throw new Error("no humanoid extension");
    const wp = m.rig.worldPositions(g), wr = m.rig.worldRotations(g);
    const P: Record<string, any> = {}, restAxes: Record<string, number[]> = {};
    for (const [b, n] of Object.entries(bones)) if (g.nodes[n as number]) { P[b] = wp(n); restAxes[b] = wr(n).toArray(); }
    if (!P.hips) throw new Error("no hips bone");
    const { byName, parentOf } = m.rig.walkGltfGraph(g);
    const hairParent: Record<string, string> = {};
    for (const [name, i] of byName) {
      if (!/^Hair_\d+_\d+$/.test(name)) continue;
      P[name] = wp(i);
      const pi = parentOf.get(i);
      const pn = pi != null ? g.nodes[pi]?.name : null;
      hairParent[name] = (pn && /^Hair_\d+_\d+$/.test(pn)) ? pn : "head";
    }

    const wingParent: Record<string, string> = {};
    for (const [name, i] of byName) {
      if (!/^[LR]_Wing_(Upper|Lower)(_\d+)?$/.test(name)) continue;
      P[name] = wp(i);
      const pi = parentOf.get(i);
      const pn = pi != null ? g.nodes[pi]?.name : null;
      wingParent[name] = (pn && /^[LR]_Wing_/.test(pn)) ? pn : "chest";
    }

    const extraParent = { ...hairParent, ...wingParent };
    if (Object.keys(extraParent).length) {
      Object.defineProperty(P, "__hairParent", { value: extraParent, enumerable: false });
      Object.defineProperty(P, "__wingBones", { value: Object.keys(wingParent), enumerable: false });
    }
    // VRM 0.x bodies face -Z; the reach frame algebra needs to know (non-enumerable: not part of P's contract)
    Object.defineProperty(P, "__vrm0", { value: m.rig.isVrm0(g), enumerable: false });
    Object.defineProperty(P, "__restAxes", { value: restAxes, enumerable: false });
    return P;
  } catch (e) {
    console.error(`[physics] cannot read a skeleton out of ${key} — this body will slump:`, e);
    return null;
  }
}

/** One headless body's physics: a stand-in skeleton plus whichever Ragdoll is
 *  currently running on it. The caller owns cadence (call step from its own
 *  ticker) and streaming (read pose/root after each step). */
export class HeadlessBody {
  private m: NonNullable<typeof simMods>;
  private av: any;
  private vrm0: boolean;
  rd: any = null;

  private constructor(m: NonNullable<typeof simMods>, P: Record<string, any>) {
    this.m = m;
    this.vrm0 = !!(P as any).__vrm0;
    // realParent carries the non-humanoid chains (makeAvatar would drop them); vrm0: three-vrm's half-turn pivot,
    // so a VRM0 body is in the browser's frame
    const hp = (P as any).__hairParent;
    this.av = hp ? m.rig.makeAvatar(P, { vrm0: this.vrm0, realParent: { ...(m.rig as any).PARENT, ...hp } })
      : m.rig.makeAvatar(P, { vrm0: this.vrm0 });
  }

  /** This body's water, read on every step it floats (ammodoll.js _water) — set by its agent, so a body
   *  floats on its own world's water whatever another agent in the process last handed setWaterField. */
  waterSource: (() => { level: number; sample: (x: number, z: number) => unknown; time: () => number } | null) | null = null;

  /** null when physics is unavailable for this process or this VRM. */
  static async create(httpBase: string, avatarPath: string): Promise<HeadlessBody | null> {
    const m = await loadSim();
    if (!m) return null;
    const P = await skeletonFor(httpBase, avatarPath);
    if (!P) return null;
    return new HeadlessBody(m, P);
  }

  private pose(x: number, z: number, yaw: number, pose: Record<string, unknown> | null) {
    this.av.root.position.set(x, this.m.terrain.heightAt(x, z), z);
    this.av.root.rotation.y = yaw;
    for (const n of Object.values(this.av.nodes) as any[]) n.quaternion.identity();
    if (pose) {
      for (const [j, v] of Object.entries(pose)) {
        const n = Object.hasOwn(this.av.nodes, j) ? this.av.nodes[j] : null, q = poseChannels(v)?.q;
        if (n && q) n.quaternion.set(q[0], q[1], q[2], q[3]).normalize();
      }
    }
    this.av.root.updateMatrixWorld(true);
  }

  /** The world this body falls in: its ragdoll sees that world's colliders only. */
  scope: string | null = null;
  /** Start a tumble from standing (pose null) or a given pose, with a topple lean or falling free. Everything is
   *  WORLD y (`rootY`, pins, the seed). A held hips drop in `pose` lowers the root first. */
  begin(opts: Parameters<HeadlessBody["beginIn"]>[0]) { return inWorld(this.scope, () => this.beginIn(opts)); }
  step(dt: number) { return inWorld(this.scope, () => this.stepIn(dt)); }
  private beginIn(opts: {
    x: number; z: number; yaw: number;
    lean?: number[] | null;
    pose?: Record<string, unknown> | null;
    rootY?: number;
    pins?: Array<{ j: string; at: number[] }>;
    sim?: { j: string[]; p: number[]; v: number[] } | null;
  }) {
    this.pose(opts.x, opts.z, opts.yaw, opts.pose ?? null);
    if (opts.rootY != null) {
      this.av.root.position.y = opts.rootY;
      this.av.root.updateMatrixWorld(true);
    }
    const hipsT = poseChannels(opts.pose?.hips)?.t;
    if (hipsT) {
      const drop = new this.m.THREE.Vector3(hipsT[0], hipsT[1], hipsT[2]);
      this.av.root.position.add(drop.applyMatrix3(new this.m.THREE.Matrix3().setFromMatrix4(this.av.pivot.matrixWorld)));
      this.av.root.updateMatrixWorld(true);
    }
    const lean = Array.isArray(opts.lean) && opts.lean.length === 3
      ? new this.m.THREE.Vector3(opts.lean[0], opts.lean[1], opts.lean[2]) : null;
    const seed = opts.sim && Array.isArray(opts.sim.j) ? { ...opts.sim } : null;
    // free the previous body first: a Bullet body owns a wasm world, and dropping the reference leaks it
    this.rd?.dispose?.();
    this.rd = new this.m.Body(this.av, lean, this.av.restBonePositions(), seed);
    if (this.rd) this.rd.waterSource = this.waterSource;
    for (const p of opts.pins ?? []) this.setPin(p.j, p.at);
    if (process.env.BODY_DEBUG && this.rd) {
      console.log(`[physics] ${opts.sim ? "handover" : "fresh"} build: `
        + `hipsOffset=${this.rd.hipsOffset?.toFixed(4)} `
        + `rootY=${this.av.root.position.y.toFixed(3)} `
        + `hips=${this.rd.p?.hips?.y?.toFixed(3)}`);
    }
  }

  /** Add/update/remove a pin, in WORLD coordinates. */
  setPin(joint: string | null, at?: number[] | null, firm = true) {
    if (!this.rd) return;
    if (!joint) { this.rd.setPin(null); return; }
    if (!Array.isArray(at)) { this.rd.setPin(joint, null); return; }
    this.rd.setPin(joint, new this.m.THREE.Vector3(at[0], at[1], at[2]), firm);
  }

  /** Aerodynamic forces on every body this step, so a limp fall flutters like a leaf: forces on the real ragdoll,
   *  not a scripted path (shared/leafforce.js: normal drag plus a forward centre of pressure; the tumble emerges).
   *  A no-op on the Verlet fallback. */
  applyLeaf(cfg: any, t: number) {
    const rd: any = this.rd;
    const bodies = rd?._bodies;
    if (!Array.isArray(bodies) || !bodies.length) return 0;
    let pushed = 0;
    for (const rb of bodies) {
      try {
        if (!rb || typeof rb.getLinearVelocity !== "function") continue;
        if (typeof rb.getMotionState !== "function") continue;
        const v = rb.getLinearVelocity();
        const vel = { x: v.x(), y: v.y(), z: v.z() };
        const sp = Math.hypot(vel.x, vel.y, vel.z);
        if (sp < 0.05) continue;
        const shape = rb.getCollisionShape?.();
        const he = shape?.getHalfExtentsWithMargin?.();
        const half = he ? [he.x(), he.y(), he.z()] : [0.05, 0.12, 0.05];
        const mass = 1 / Math.max(1e-6, rb.getInvMass?.() ?? 1);
        const thin = half.indexOf(Math.min(...half));
        const basis = rb.getWorldTransform().getBasis();
        const col = (i: number) => {
          const c = basis.getColumn(i);
          return { x: c.x(), y: c.y(), z: c.z() };
        };
        const normal = col(thin);
        const right = col((thin + 1) % 3);
        const { force, torque } = leafForceFor(cfg, { mass, halfExtents: half, vel, normal, right }, t);
        const F = new this.m.THREE.Vector3(force.x, force.y, force.z);
        const T = new this.m.THREE.Vector3(torque.x, torque.y, torque.z);
        rb.applyCentralForce?.(this.btVec(F));
        rb.applyTorque?.(this.btVec(T));
        rb.activate?.();
        pushed++;
      } catch { }
    }
    return pushed;
  }

  private _bv: any = null;
  private btVec(v: any) {
    const AMMO = (this.m as any).AMMO ?? (globalThis as any).Ammo;
    if (!AMMO) return v;
    this._bv ??= new AMMO.btVector3(0, 0, 0);
    this._bv.setValue(v.x, v.y, v.z);
    return this._bv;
  }

  private stepIn(dt: number): { pose: Record<string, number[]>; p: number[]; hipsY: number; done: boolean; settled: boolean; supported: boolean } | null {
    if (!this.rd) return null;
    this.rd.step(dt);
    const pose = this.rd.done ? this.rd.finalPose : this.rd.pose;
    if (!pose) return null;
    const r = this.av.root.position;
    const out = {
      pose, p: [r.x, r.y, r.z], hipsY: Number(this.rd.p?.hips?.y),
      done: !!this.rd.done, settled: !!this.rd.settled, supported: !!this.rd.supported,
    };
    if (this.rd.done && process.env.BODY_DEBUG) {
      let lo = Infinity, who = "";
      for (const [j, v] of Object.entries(this.rd.p ?? {})) {
        const y = (v as any)?.y;
        if (Number.isFinite(y) && y < lo) { lo = y; who = j; }
      }
      console.log(`[physics] SETTLED: groundY=${this.rd.groundY?.toFixed(3)} `
        + `lowestJoint=${lo.toFixed(3)} (${who}) hips=${this.rd.p?.hips?.y?.toFixed(3)} `
        + `rootY=${r.y.toFixed(3)}  [lowest joint should sit just above groundY]`);
    }
    if (this.rd.done) { this.rd.dispose?.(); this.rd = null; }
    return out;
  }

  get active() { return this.rd != null; }
  /** Drop the body. dispose() before the reference goes: under ammo the
   *  reference is the only handle on a wasm world. */
  stop() { this.rd?.dispose?.(); this.rd = null; }
}

export class ReachBody {
  private m: NonNullable<typeof simMods>;
  av: any;
  readonly contactSpecs: Record<string, ContactPoint>;
  readonly bounds: BodyBounds | null;
  readonly bodyTags: ReturnType<typeof bodyTagsFromGltf> | null;
  private anchorCtx: any;
  private chains = new Map<string, any>();
  private restPositions = new Map<string, any>();
  private restAxes: Record<string, number[]>;
  private landmarks = new Map<string, { node: any; offset: any; normal: any; quality: string }>();
  private drawn = true;

  private constructor(m: NonNullable<typeof simMods>, P: Record<string, any>, realParent: Record<string, string | null> | null = null, gltf: any = null) {
    this.m = m;
    this.av = m.rig.makeAvatar(P, { vrm0: !!(P as any).__vrm0, realParent });
    this.restAxes = (P as any).__restAxes ?? {};
    const anchorCtx = m.rig.makeContactAnchorCtx(this.av, gltf, P, { strict: true });
    this.anchorCtx = anchorCtx;
    this.bodyTags = gltf ? (() => { try { return bodyTagsFromGltf(gltf); } catch { return null; } })() : null;
    let prof: { contacts: Record<string, ContactPoint>; bounds: BodyBounds | null };
    try { prof = gltf ? bodyProfileFromGltf(gltf, anchorCtx, { strict: true }) : { contacts: CONTACT_POINTS, bounds: null }; }
    catch { prof = { contacts: Object.create(null), bounds: FAIL_CLOSED_BODY_BOUNDS }; }
    this.contactSpecs = prof.contacts;
    this.bounds = prof.bounds;
    const body = this, at = new m.THREE.Vector3();
    const updateMatrix = function (this: any) {
      const raw = body.drawn ? this.userData : null;
      this.matrix.compose(raw?.heldT ? at.copy(this.position).add(raw.heldT) : this.position, this.quaternion, this.scale);
      if (raw?.heldScale) this.matrix.multiply(raw.heldScale);
      this.matrixWorldNeedsUpdate = true;
    };
    for (const [name, n] of Object.entries(this.av.nodes) as [string, any][]) {
      this.restPositions.set(name, n.position.clone());
      n.updateMatrix = updateMatrix;
    }

    for (const [point, spec] of Object.entries(this.contactSpecs)) {
      if (Array.isArray(spec.offset) && spec.offset.length === 3) {
        const node = resolveContactAnchor(spec, anchorCtx);
        if (!node) continue;
        const nrm = Array.isArray(spec.normal) && spec.normal.length === 3 ? spec.normal : [0, 1, 0];
        this.landmarks.set(point, {
          node,
          offset: new m.THREE.Vector3(spec.offset[0], spec.offset[1], spec.offset[2]),
          normal: new m.THREE.Vector3(nrm[0], nrm[1], nrm[2]),
          quality: spec.how === "bounds" ? "bounds_fallback" : "declared",
        });
        continue;
      }
      const frame = this.estimateContact(point, spec);
      const node = spec.bone ? this.av.nodes[spec.bone] : null;
      if (!frame || !node) continue;
      const inv = node.matrixWorld.clone().invert();
      this.landmarks.set(point, { node,
        offset: new m.THREE.Vector3(...frame.pos).applyMatrix4(inv),
        normal: new m.THREE.Vector3(...frame.normal).transformDirection(inv),
        quality: "anatomical_estimate" });
    }
    this.av.root.updateMatrixWorld(true);
  }

  static async create(httpBase: string, avatarPath: string): Promise<ReachBody | null> {
    const m = await loadSim();
    if (!m) return null;
    const g = await gltfFor(httpBase, avatarPath).catch(() => null);
    const P = await skeletonFor(httpBase, avatarPath);
    if (!P) return g ? new ReachBody(m, {}, null, g) : null;
    return new ReachBody(m, P, null, g);
  }

  /** Build from an already-parsed skeleton (readback passes real ancestry and optional glTF for body-advertised contacts). Each call gets private nodes. */
  static async fromSkeleton(P: Record<string, any>, realParent: Record<string, string | null> | null = null, gltf: any = null): Promise<ReachBody | null> {
    const m = await loadSim();
    return m ? new ReachBody(m, P, realParent, gltf) : null;
  }

  /** Put the stand-in where the streamed presence says. `pose`: the wire's sparse bone map, or null. `scale`: the
   *  body's size, on the pivot as avatar.js _applyBodyScale does, never the root (root-frame points stay unscaled). */
  poseAt(p: number[], yaw: number, pose: Record<string, unknown> | null, scale: unknown = 1, raw = true) {
    const u = clampBodyScale(scale);
    if (this.av.pivot.scale.x !== u) {
      this.av.pivot.scale.setScalar(u);
      this.chains.clear();
    }
    this.av.root.position.set(p[0], p[1] ?? 0, p[2]);
    this.av.root.rotation.set(0, yaw ?? 0, 0);
    for (const [name, n] of Object.entries(this.av.nodes) as [string, any][]) {
      n.quaternion.identity(); n.position.copy(this.restPositions.get(name));
      n.userData.heldT = null; n.userData.heldScale = null;
    }
    if (pose) this.holdPose(pose, { raw });
    this.av.root.updateMatrixWorld(true);
  }

  /** Lay a held pose over the stand-in, once, after poseAt and any clip, in the renderer's two layers (avatar.js):
   *  - normalized (the solver sees it, as _applyPoseSlot): `q` replaces rotation; hips `t` adds in the pivot frame;
   *  - raw (only drawing sees it, as _applyRawPose; `raw: false` for a limp body): other bones' `t` adds to the
   *    offset from the parent, `s` scales in the bone's rest axes.
   *  Bones are read by shared/humanoid.js poseChannels; unknown, inherited or unusable entries are skipped. */
  holdPose(pose: Record<string, unknown>, { raw = true } = {}) {
    const T = this.m.THREE;
    for (const [j, v] of Object.entries(pose)) {
      const n = Object.hasOwn(this.av.nodes, j) ? this.av.nodes[j] : null, c = poseChannels(v);
      if (!n || !c) continue;
      if (c.q) n.quaternion.set(c.q[0], c.q[1], c.q[2], c.q[3]).normalize();
      if (c.t && j === "hips") n.position.add(new T.Vector3(c.t[0], c.t[1], c.t[2]));
      if (!raw) continue;
      if (c.t && j !== "hips") n.userData.heldT = new T.Vector3(c.t[0], c.t[1], c.t[2]);
      if (c.s) {
        const axes = new T.Matrix4().makeRotationFromQuaternion(new T.Quaternion().fromArray(this.restAxes[j] ?? [0, 0, 0, 1]));
        n.userData.heldScale = axes.clone().multiply(new T.Matrix4().makeScale(c.s[0], c.s[1], c.s[2])).multiply(axes.invert());
      }
    }
  }

  private solverView<R>(fn: () => R): R {
    if (!this.drawn) return fn();
    this.drawn = false;
    this.av.root.updateMatrixWorld(true);
    try { return fn(); }
    finally { this.drawn = true; this.av.root.updateMatrixWorld(true); }
  }

  private chain(limb: string) {
    if (!this.chains.has(limb)) this.chains.set(limb, this.solverView(() => this.m.reachbone.measureChain(this.av, limb)));
    return this.chains.get(limb);
  }

  /** Arm span of one chain (humanoid or tagged `reach:*`), for "get closer" advice. */
  armLength(limb: string): number | null {
    const ch = this.chain(limb);
    if (ch) return ch.L1 + ch.L2;
    const tagChain = this.bodyTags?.ok ? this.bodyTags.chains?.[limb] : null;
    if (!tagChain) return null;
    if (tagChain.mode !== "aim" && tagChain.maxExtendM != null) return tagChain.maxExtendM;
    const joints = this.taggedJoints(tagChain);
    if (!joints || joints.length < 2) return null;
    let total = 0;
    for (let i = 0; i < joints.length - 1; i++) {
      const a = joints[i]!.pos, b = joints[i + 1]!.pos;
      total += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    return total;
  }

  private taggedJoints(tagChain: any): { name: string; pos: number[] }[] | null {
    if (!tagChain || !this.anchorCtx) return null;
    const T = this.m.THREE;
    this.av.root.updateMatrixWorld(true);
    const invRoot = this.av.root.matrixWorld.clone().invert();
    const out: { name: string; pos: number[] }[] = [];
    for (const nm of tagChain.nodes ?? []) {
      const node = this.anchorCtx.rawNode?.(nm) ?? this.anchorCtx.boneNode?.(nm);
      if (!node) return null;
      const wp = this.anchorCtx.localToWorld(node, [0, 0, 0]);
      if (!Array.isArray(wp) || wp.length !== 3) return null;
      const lp = new T.Vector3(wp[0], wp[1], wp[2]).applyMatrix4(invRoot).toArray();
      out.push({ name: nm, pos: lp });
    }
    return out;
  }

  /** Solve one limb toward a world target at the CURRENT pose. Returns plain
   *  data — the same verdict fields the browser's reachStatus reports. */
  solve(limb: string, target: number[] | { pos: number[]; normal?: number[] }, opts: { palm?: boolean; apply?: boolean; history?: any; dt?: number } = {}) {
    return this.solverView(() => this.solveNormalized(limb, target, opts));
  }

  private solveNormalized(limb: string, target: number[] | { pos: number[]; normal?: number[] }, opts: { palm?: boolean; apply?: boolean; history?: any; dt?: number }) {
    const ch = this.chain(limb);
    if (!ch) {
      // Non-humanoid / tagged `reach:<name>` chain via shared `solveTaggedChain` (Aim Chain FK or Stretchy/Floating Position IK)
      const tagChain = this.bodyTags?.ok ? this.bodyTags.chains?.[limb] : null;
      if (!tagChain) {
        if (this.bodyTags?.fromVrm && ["leftHand", "rightHand", "leftFoot", "rightFoot"].includes(limb)) {
          return {
            ok: false as const,
            why: `this body's rig has no measurable ${limb} chain (missing upper/lower/end bones), so the solver can't move this limb; another limb may have one`,
          };
        }
        const adv = advertisedReachNames(this.bodyTags);
        return {
          ok: false as const,
          why: adv.length
            ? `this body has no "${limb}" reach chain; advertised reach tags: ${adv.join(", ")}`
            : `this body has no reach tags`,
        };
      }
      const joints = this.taggedJoints(tagChain);
      if (!joints) return { ok: false as const, why: `tagged chain "${limb}" references nodes missing from this body` };
      const T = this.m.THREE;
      const tw = Array.isArray(target) ? target : target.pos;
      const n = !Array.isArray(target) && opts.palm !== false ? target.normal : null;
      const invRoot = this.av.root.matrixWorld.clone().invert();
      const localTarget = new T.Vector3(tw[0], tw[1], tw[2]).applyMatrix4(invRoot).toArray();
      const localNormal = Array.isArray(n) && n.length === 3
        ? new T.Vector3(n[0], n[1], n[2]).transformDirection(invRoot).toArray()
        : null;
      const solved = solveTaggedChain(tagChain, joints, localTarget, { targetNormal: localNormal });
      if (!solved.ok) return { ok: false as const, why: String(solved.why) };
      if (opts.apply && Array.isArray(solved.joints)) {
        const rootWorldQ = this.av.root.getWorldQuaternion(new T.Quaternion());
        const invRootWorldQ = rootWorldQ.clone().invert();
        const nodeObjs = tagChain.nodes.map((nm: string) => this.av.namedNodes?.get(nm) ?? null);
        const baseRootQs = new Map<any, any>();
        for (const no of nodeObjs) {
          if (no) baseRootQs.set(no, invRootWorldQ.clone().multiply(no.getWorldQuaternion(new T.Quaternion())));
        }
        const applyPos = solved.floating || (typeof solved.stretched === "number" && solved.stretched > 1.0001);
        for (const sj of solved.joints) {
          const no = this.av.namedNodes?.get(sj.name);
          if (!no) continue;
          const solvedWQ = sj.worldQ ?? sj.q;
          if (solvedWQ) {
            const baseRootQ = baseRootQs.get(no) ?? new T.Quaternion();
            const wantRootQ = new T.Quaternion(solvedWQ[0], solvedWQ[1], solvedWQ[2], solvedWQ[3]).multiply(baseRootQ);
            no.parent?.updateWorldMatrix(true, false);
            const pRootQ = no.parent
              ? invRootWorldQ.clone().multiply(no.parent.getWorldQuaternion(new T.Quaternion()))
              : new T.Quaternion();
            no.quaternion.copy(pRootQ.invert().multiply(wantRootQ).normalize());
            no.updateMatrixWorld(true);
          }
          if (applyPos && sj.worldPos) {
            const worldPt = this.av.root.localToWorld(new T.Vector3(sj.worldPos[0], sj.worldPos[1], sj.worldPos[2]));
            no.parent?.updateWorldMatrix(true, false);
            const parentLocal = no.parent ? no.parent.worldToLocal(worldPt) : worldPt;
            no.position.copy(parentLocal);
            no.updateMatrixWorld(true);
          }
        }
        this.av.root.updateMatrixWorld(true);
      }
      const worldShoulder = this.av.root.localToWorld(new T.Vector3(...solved.shoulder)).toArray() as number[];
      const worldTip = this.av.root.localToWorld(new T.Vector3(...solved.tip)).toArray() as number[];
      return {
        ok: true as const,
        gap: Number(solved.gap ?? NaN),
        bound: (solved.bound ?? []) as string[],
        penetration: 0,
        palmResidual: null,
        shoulder: worldShoulder,
        tip: worldTip,
        mode: solved.mode,
        stretched: solved.stretched,
        history: {},
      };
    }
    const tw = Array.isArray(target) ? target : target.pos;
    const n = !Array.isArray(target) && opts.palm !== false ? target.normal : null;
    const palm = Array.isArray(n) && n.length === 3 ? { dir: [-n[0], -n[1], -n[2]] } : null;
    const out = this.m.reachbone.solveChain(ch, this.av, tw, opts.history?.elbowOffset ?? null,
      { palm, ...opts.history, dt: opts.dt });
    if (!out.ok) return { ok: false as const, why: String(out.why) };
    if (opts.apply) {
      ch.nodes.upper.quaternion.fromArray(out.upper);
      ch.nodes.lower.quaternion.fromArray(out.lower);
      if (out.hand) ch.nodes.end.quaternion.fromArray(out.hand);
      this.av.root.updateMatrixWorld(true);
    }
    return {
      ok: true as const,
      gap: Number(out.res.gap ?? NaN),
      bound: (out.res.bound ?? []) as string[],
      penetration: Number(out.penetration ?? 0),
      palmResidual: out.palmResidual == null ? null : Number(out.palmResidual),
      shoulder: ch.nodes.upper.getWorldPosition(new this.m.THREE.Vector3()).toArray() as number[],
      history: { elbowOffset: out.elbowOffset, lastGap: Number(out.res.gap), lastPick: out.pick ?? null,
        lastSwivel: out.swivelUsed ?? null, lastTwist: out.palmTwist ?? null, lastWrist: out.hand ?? null },
    };
  }

  /** A named contact point on THIS body at its current pose — the fallback
   *  derivation (landmarks.js), sans mesh: proportionally off the bone along
   *  the body-frame approach direction, normal facing out the same way. */
  contact(point: string, standoff = 0.02): { pos: number[]; normal: number[] } | null {
    const mark = this.landmarks.get(point);
    if (!mark) return null;
    const p = mark.node.localToWorld(mark.offset.clone());
    const T = this.m.THREE;
    const facing = () => mark.normal.clone().applyMatrix3(new T.Matrix3().getNormalMatrix(mark.node.matrixWorld));
    const m = new T.Matrix3().setFromMatrix4(mark.node.matrixWorld), e = m.elements;
    const widest = Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[3], e[4], e[5]), Math.hypot(e[6], e[7], e[8]));
    const collapsed = Math.abs(m.determinant()) <= 1e-9 * widest ** 3;
    const n = (collapsed ? this.solverView(facing) : facing()).normalize();
    return { pos: p.addScaledVector(n, standoff).toArray(), normal: n.toArray() };
  }

  contactQuality(point: string): string {
    return this.landmarks.get(point)?.quality ?? "unavailable";
  }

  private estimateContact(point: string, spec: ContactPoint = (CONTACT_POINTS as any)[point]): { pos: number[]; normal: number[] } | null {
    if (!spec || !spec.bone || !spec.from) return null;
    const node = this.av.nodes[spec.bone];
    if (!node) return null;
    const P: Record<string, number[]> = {};
    for (const [k, n] of Object.entries(this.av.nodes) as [string, any][]) {
      P[k] = n.getWorldPosition(new this.m.THREE.Vector3()).toArray();
    }
    const F = bodyFrame(P);
    if (!F) return null;
    const d = fromBody(spec.from, F);
    const l = Math.hypot(d[0], d[1], d[2]);
    if (!(l > 1e-9)) return null;
    const dir = [d[0] / l, d[1] / l, d[2] / l];
    const hips = P.hips, head = P.head;
    const scale = hips && head
      ? Math.max(0.2, Math.hypot(head[0] - hips[0], head[1] - hips[1], head[2] - hips[2]))
      : 0.6;
    const seed = contactSeed(P, spec, F, scale);
    if (!seed) return null;
    const at = seed.at;
    const r = Math.min(scale * 0.18, scale * (spec.radius ?? 0.45) * 0.5);
    return {
      pos: [at[0] + dir[0] * r, at[1] + dir[1] * r, at[2] + dir[2] * r],
      normal: dir,
    };
  }
}

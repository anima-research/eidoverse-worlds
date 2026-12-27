import type { WorldAgent } from "./agent.ts";
import { type Entity, bodyStructure, collisionElsewhere, solidOffRecord, switchedOff, WORLD_READ_MS } from "./agent-result.ts";
import { shapeParams, shapedHeightAt, requestGrid, setGridFetcher, waterParams } from "../shared/terrain-shape.js";
import { flatHeightOf } from "../shared/terrain-math.js";
import { analyzeWater, waterGridSeg } from "../shared/water-kind.js";
import { setHeightField, setWaterField, registerSupport, registerSupportGrid, registerMeshSupport, removeSupport, navProbe, inWorld } from "./physics.ts";
import { NAV_STEP } from "../shared/nav-grid.js";
import { collisionTriangles } from "../server/geometry.ts";
import { decideSupportClass, CERT_MAX_WORLD } from "../shared/support-class.js";
import { lyingFrame } from "../shared/rot.js";
import { isFiniteVec3 } from "../shared/protocol/is.js";
import { cellKey, halfFloored, localizePoint, nodeAtPoint, planStructure, ROUTE_STEP_METRES } from "../shared/structure.js";
import { recordComponents } from "../shared/protocol/view.js";

type CollisionMesh = { positions: Float32Array; indices: Uint32Array; building?: unknown };
const meshCache = new Map<string, Promise<CollisionMesh | null>>();
const modelMeta = new Map<string, unknown>();
const MESH_CACHE_BYTES = 256 * 1024 * 1024, MESH_FETCH_MS = 8000;
const meshBytes = new Map<string, number>();
const MESH_CONCURRENCY = 3;
const MESH_MAX_BYTES = 48 * 1024 * 1024, MESH_MAX_TRIS = 1_000_000;
/** What the governor is doing, for debugging and tests: jobs running and
 *  queued now, the most ever running at once, and why any model fell back. */
export const meshGovernor = { active: 0, queued: 0, maxActive: 0, fallbacks: new Map<string, string>() };
const meshWaiting: (() => void)[] = [];
/** Tests: forget every decoded model, so the next sync fetches afresh. */
export function forgetMeshCache() { meshCache.clear(); meshBytes.clear(); }
async function meshSlot<T>(job: () => Promise<T>): Promise<T> {
  if (meshGovernor.active >= MESH_CONCURRENCY) {
    meshGovernor.queued++;
    await new Promise<void>((r) => meshWaiting.push(r));
    meshGovernor.queued--;
  } else meshGovernor.active++;
  meshGovernor.maxActive = Math.max(meshGovernor.maxActive, meshGovernor.active);
  try { return await job(); }
  finally {
    const next = meshWaiting.shift();
    if (next) next(); else meshGovernor.active--;
  }
}
function trimMeshCache(key: string, m: CollisionMesh) {
  meshBytes.set(key, m.positions.byteLength + m.indices.byteLength);
  let total = 0;
  for (const b of meshBytes.values()) total += b;
  for (const k of [...meshCache.keys()]) {
    if (total <= MESH_CACHE_BYTES) break;
    if (k === key || !meshBytes.has(k)) continue;
    total -= meshBytes.get(k)!; meshBytes.delete(k); meshCache.delete(k);
  }
}
/** Whether a structure's level has floor at a point in the structure's own
 *  frame: a tile under the point and, on a cell a diagonal cuts, a floor on
 *  the half the point falls in (the other half is a hole). */
export function floorAtLocal(plan: any, lv: any, lx: number, lz: number): boolean {
  const cx = Math.floor(lx / plan.grid.tile), cz = Math.floor(lz / plan.grid.tile);
  if (!lv.level.tiles.has(cellKey(cx, cz))) return false;
  const node = nodeAtPoint(lv.level, plan.grid, lx, lz);
  return !node.includes(":") || halfFloored(lv.level, cx, cz, node.split(":")[1]);
}
const fillOf = (t: { area: number; x: number[]; z: number[] }) => {
  const rect = (t.x[1] - t.x[0]) * (t.z[1] - t.z[0]);
  return rect > 1e-6 ? t.area / rect : 0;
};
const DECK_FILL = 0.45;
const placeKey = (e: Entity) => JSON.stringify([e.pos, e.yaw ?? 0, e.scale ?? 1, e.scale3 ?? null, e.q ?? null, e.collide ?? null]);
const MESH_SHAPES = new Set(["box", "sphere", "capsule", "cylinder", "plane"]);
/** Local bounding box for a procedural `mesh` primitive (matches client/lib/realize/models.js meshGeometry). */
export function proceduralMeshBox(m: any): { min: [number, number, number]; max: [number, number, number]; key: string } | null {
  if (!m || typeof m !== "object" || Array.isArray(m) || !MESH_SHAPES.has(m.shape)) return null;
  const raw = Array.isArray(m.size) && m.size.length === 3 && m.size.every(Number.isFinite) ? m.size : [1, 1, 1];
  const [x, y, z] = raw.map((v: number) => Math.min(1000, Math.max(0.05, Math.abs(v))));
  let min: [number, number, number], max: [number, number, number];
  switch (m.shape) {
    case "sphere": { const r = x / 2; min = [-r, 0, -r]; max = [r, x, r]; break; }
    case "cylinder": { const r = x / 2; min = [-r, 0, -r]; max = [r, y, r]; break; }
    case "capsule": { const r = x / 2, h = Math.max(x, y); min = [-r, 0, -r]; max = [r, h, r]; break; }
    case "plane": { min = [-x / 2, -0.05, -z / 2]; max = [x / 2, 0, z / 2]; break; }
    default: { min = [-x / 2, 0, -z / 2]; max = [x / 2, y, z / 2]; break; }
  }
  return { min, max, key: `mesh:${m.shape}:${x},${y},${z}` };
}

export class AgentGround {
  constructor(readonly a: WorldAgent) {}

  terrain: { heightAt(x: number, z: number): number } | null = null;
  private terrainSrc: string | null = null;

  terrainRev = 0;
  navTerrainRev = 0;
  pendingTerrain: { args: any; rev: number; grid: string } | null = null;
  /** A terrain whose terrain.js read failed: tick() builds it again at `at`, the wait doubling to a minute. */
  terrainRetry: { args: any; rev: number; at: number; wait: number } | null = null;
  async buildTerrain(args: any) {
    const rev = ++this.terrainRev;
    if (!this.terrainSrc) try {
      const r = await fetch(`${this.a.httpBase}/library/eidoverse/terrain.js`, { signal: AbortSignal.timeout(WORLD_READ_MS) });
      if (!r.ok) throw new Error(`terrain.js: HTTP ${r.status}`);
      const src = await r.text();
      (0, eval)(src);
      this.terrainSrc = src;
    } catch (e) {
      const wait = Math.min(60_000, (this.terrainRetry?.wait ?? 1000) * 2);
      if (rev === this.terrainRev) this.terrainRetry = { args, rev, at: Date.now() + wait, wait };
      throw e;
    }
    const shape = shapeParams(args);
    if (shape?.heightmap) {
      const base = this.a.httpBase;
      setGridFetcher(async (ref: string) => {
        const g = await fetch(`${base}/library/${ref}`, { signal: AbortSignal.timeout(WORLD_READ_MS) });
        if (!g.ok) throw new Error(`${g.status}`); return g.json();
      });
      const g = await requestGrid(shape.heightmap.grid);
      if (rev !== this.terrainRev) return;
      if (!g) {
        this.pendingTerrain = { args, rev, grid: shape.heightmap.grid };
        return;
      }
    }
    if (rev !== this.terrainRev) return;
    if (this.a.closed) return;
    this.pendingTerrain = null; this.terrainRetry = null;
    const flat = flatHeightOf(args);
    const t = flat !== null ? { heightAt: () => flat } : (globalThis as any).makeTerrain({ ...args, layers: [] });
    this.terrain = shape ? { heightAt: shapedHeightAt(t.heightAt, args) } : t;
    this.navTerrainRev++;
    this.a.water = waterParams(args);
    const waterKey = this.a.water ? JSON.stringify([this.a.water.level, args.size, args.water]) : null;
    if (waterKey !== this.a.waterKey) { this.a.waterKey = waterKey; this.a.endFloat(); }
    if (this.a.water && this.a.statureFor !== this.a.avatar) this.a.measureStature();
    const size = typeof args?.size === "number" ? args.size : 80;
    this.a.waterKinds = this.a.water
      ? analyzeWater((x, z) => this.a.heightAt(x, z), size, { level: this.a.water.level, kind: args.water?.kind, flow: args.water?.flow },
        waterGridSeg(size))
      : null;
    void setWaterField(this.a.waterFieldNow());
    void setHeightField((x, z) => this.a.heightAt(x, z));
  }

  heightAt(x: number, z: number): number {
    return this.terrain ? this.terrain.heightAt(x, z) : 0;
  }
  /** The world's terrain is gone: back on the level floor. A build still on its way commits nothing. */
  dropTerrain() {
    this.terrainRev++; this.pendingTerrain = null; this.terrainRetry = null;
    if (!this.terrain) return;
    this.terrain = null; this.navTerrainRev++;
    void setHeightField((x, z) => this.a.heightAt(x, z));
  }
  /** This world's @world.bounds as written (the edge flight banks at; shared/flight.js boxOf reads it), else null. */
  worldBox(): unknown { return this.a.replica?.st?.entities?.["@world"]?.c?.bounds ?? null; }

  plans = new Map<string, { data: object; json: string; plan: ReturnType<typeof planStructure> }>();
  planFor(id: string, data: unknown): ReturnType<typeof planStructure> {
    if (typeof data !== "object" || data === null) return planStructure(data);
    const had = this.plans.get(id);
    if (had?.data === data) return had.plan;
    const json = JSON.stringify(data);
    if (had && had.json === json) { had.data = data; return had.plan; }
    const plan = planStructure(data);
    this.plans.set(id, { data, json, plan });
    return plan;
  }
  private planOf(data: unknown): ReturnType<typeof planStructure> {
    for (const e of this.a.entities.values()) if ((e as any).structure === data) return this.planFor(e.id, data);
    return planStructure(data);
  }

  /** The upper storey of a griddled building the feet stand on at (x, z), if
   *  any: the structure, the level's index and the floor's world height.
   *  Griddled structures are outside the headless colliders, so this is how
   *  the feet, a walk's support and its routes know such a floor is there.
   *  A floor within NAV_STEP of the terrain, or at/below the base, is the
   *  terrain's; where storeys' ranges meet the highest wins; `yHint` only picks
   *  which real floor qualifies, never the height. The full rule:
   *  docs/research/headless-storeys.md. */
  storeyUnder(x: number, z: number, yHint = this.a.pos.y): { entity: string; level: number; height: number } | null {
    const terrain = this.a.heightAt(x, z), nowMs = this.a.serverNow();
    let best: { entity: string; level: number; height: number } | null = null;
    for (const e of this.a.entities.values()) {
      const data = bodyStructure(e, this.a.entities);
      if (!data) continue;
      try {
        const plan = this.planFor(e.id, data);
        if (!plan.levels.some((lv: any) => lv.base > 0)) continue;
        const fx = this.a.eff(e.id, nowMs);
        if (!fx.ok) continue;
        const sc = fx.scale > 0 ? fx.scale : 1;
        const [lx, ly, lz] = localizePoint({ pos: fx.pos, yaw: fx.yaw, scale: sc }, x, yHint, z);
        for (let i = 0; i < plan.levels.length; i++) {
          const lv: any = plan.levels[i];
          if (!(lv.base > 0) || lv.y - ly > ROUTE_STEP_METRES / sc || ly - lv.y >= plan.grid.wallH || !floorAtLocal(plan, lv, lx, lz)) continue;
          const height = fx.pos[1] + lv.y * sc;
          if (height - terrain > NAV_STEP && (!best || height > best.height)) best = { entity: e.id, level: i, height };
        }
      } catch { }
    }
    return best;
  }

  /** The floors a floor walk tells apart at (x, z): the ground (entity null:
   *  the terrain and every floor within a step of it, as in storeyUnder) and
   *  each griddled storey with a floor at the point. Where the walk's own floor
   *  `own` lies within a step of the terrain (a deck's low end), the ground
   *  there is that floor. */
  floorsAt(x: number, z: number, own: { entity: string; level: number }): { entity: string | null; level: number; height: number }[] {
    type Floor = { entity: string | null; level: number; height: number };
    const terrain = this.a.heightAt(x, z), nowMs = this.a.serverNow();
    const floors: Floor[] = [{ entity: null, level: -1, height: terrain }];
    for (const e of this.a.entities.values()) {
      const data = bodyStructure(e, this.a.entities);
      if (!data) continue;
      try {
        const plan = this.planFor(e.id, data);
        const fx = this.a.eff(e.id, nowMs);
        if (!fx.ok) continue;
        const sc = fx.scale > 0 ? fx.scale : 1;
        const [lx, , lz] = localizePoint({ pos: fx.pos, yaw: fx.yaw, scale: sc }, x, 0, z);
        plan.levels.forEach((lv: any, i: number) => {
          if (!(lv.base > 0) || !floorAtLocal(plan, lv, lx, lz)) return;
          const height = fx.pos[1] + lv.y * sc;
          if (height - terrain > NAV_STEP) floors.push({ entity: e.id, level: i, height });
          else if (own.entity === e.id && own.level === i && terrain - height <= NAV_STEP) floors[0] = { entity: e.id, level: i, height };
        });
      } catch { }
    }
    return floors;
  }

  /** Of floorsAt's floors, the one a destination height means, by the navgrid's
   *  rule (shared/nav-grid.js, route): nearest y, at most `above` (NAV_STEP
   *  default) above it and, with `below`, at most that below; null if none.
   *  Ties go to the walk's own floor, then the higher. With `body`, y is a
   *  body's root and the floor is the highest that fits (a body lies up to
   *  RAGDOLL_ROOT_DROP above its root). Placed surfaces: placedNear. */
  floorMeant(x: number, z: number, y: number, near: { above?: number; below?: number },
    own: { entity: string; level: number }, body = false): { entity: string | null; level: number; height: number } | null {
    type Floor = { entity: string | null; level: number; height: number };
    const floors = this.floorsAt(x, z, own);
    const fits = (h: number) => h <= y + (near.above ?? NAV_STEP) && (near.below == null || h >= y - near.below);
    const isOwn = (f: Floor) => f.entity === own.entity && f.level === own.level;
    let best: Floor | null = null;
    for (const f of floors) {
      if (!fits(f.height)) continue;
      const d = body ? -f.height : Math.abs(f.height - y), bd = !best ? Infinity : body ? -best.height : Math.abs(best.height - y);
      if (!best || d < bd - 1e-6 || (Math.abs(d - bd) <= 1e-6 && (isOwn(f) && !isOwn(best) || isOwn(f) === isOwn(best) && f.height > best.height))) best = f;
    }
    return best;
  }

  /** Whether something placed on a floor walk's own floor stands at about y at
   *  (x, z): a collider top within `above`/`below` (a step each by default), no
   *  lower than the floor (as onOrAboveFloor) and under `ceiling`, the next floor up. */
  placedNear(x: number, z: number, y: number, near: { above?: number; below?: number }, floor: number, ceiling = Infinity): boolean {
    const probe = navProbe((px, pz) => this.a.heightAt(px, pz));
    if (!probe) return false;
    const top = inWorld(this.a.world, () => probe.surfaceUnder(x, z, Math.min(y + (near.above ?? NAV_STEP), ceiling - 0.02)));
    return top > this.a.heightAt(x, z) + 1e-6 && top >= y - (near.below ?? NAV_STEP) && top >= floor - 0.02;
  }

  /** The height the feet belong at: an upper storey's floor under them
   *  (storeyUnder), else the terrain. Every standing body's ground goes through
   *  here (a walk's is walkSupport's); a flight under way and a tumble's physics
   *  read the terrain alone, since griddled floors aren't headless colliders. */
  groundAt(x: number, z: number, yHint = this.a.pos.y): number {
    return this.storeyUnder(x, z, yHint)?.height ?? this.a.heightAt(x, z);
  }

  private geomCache = new Map<string, Promise<any | null>>();
  private geomRefused = new Map<string, number>();
  private supportRetry = new Map<string, ReturnType<typeof setTimeout>>();
  private cancelRetry(id: string) {
    const t = this.supportRetry.get(id);
    if (t) { clearTimeout(t); this.supportRetry.delete(id); }
  }
  /** Every id this agent holds a support for or is waiting to fit one for (what a close or a cut lets go of). */
  heldIds(): string[] { return [...new Set([...this.supportIds.keys(), ...this.supportRetry.keys()])]; }
  static readonly RETRY_TRIES = 8;
  supportIds = new Map<string, string[]>();
  private fits = new Map<string, object>();
  private reserve(id: string, bid: string, e: Entity): object {
    const t = {};
    this.hold(id, [bid], e); this.fits.set(id, t);
    return t;
  }
  private readonly supportHolder = `agent#${++AgentGround.holderSeq}`;
  private static holderSeq = 0;
  supportPending = new Set<Promise<void>>();

  /** Resolves once every support sync issued so far has landed. Loops because a
   *  sync can enqueue while we wait; bounded so a hung fetch can't freeze a body. */
  async supportReady(timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (this.supportPending.size && Date.now() < deadline) {
      await Promise.race([
        Promise.all([...this.supportPending]),
        new Promise((r) => setTimeout(r, Math.max(0, deadline - Date.now()))),
      ]);
    }
  }

  trackSupport(p: Promise<void>) {
    this.supportPending.add(p);
    void p.finally(() => this.supportPending.delete(p));
  }

  /** Collides as its carrier, so no support of its own: mounted, and not a part of an object (objects.js). A part
   *  collides itself at its world pose, as the browser fits it into its object's collider (models.js fitThing). */
  carried(id: string): boolean { return this.a.mounts.has(id) && !this.a.isPart(id); }
  /** Something moved, swung, changed parent or changed what it belongs to: everything mounted below it is synced, under
   *  another object too (a lantern's glass, on a tray). syncSupport decides each: a part fits its own support, and one
   *  that just stopped being a part (carried) drops it. */
  syncParts(id: string, depth = 0) {
    if (depth > 32) return;
    for (const [k, m] of this.a.mounts) if (m.to === id && k !== id) { this.trackSupport(this.syncSupport(k)); this.syncParts(k, depth + 1); }
  }

  private openPosed(id: string, e: Entity | undefined): Entity | undefined {
    if (e && this.a.isPart(id)) {   // where its object's pose and swing put it; none while its object moves
      const f = this.a.eff(id, this.a.serverNow());
      return f.ok && !f.moving ? { ...e, pos: f.pos, yaw: f.yaw, q: f.quat, scale: f.scale, scale3: f.scale3 } : undefined;
    }
    const o = (e as any)?.openable;
    if (!e || !o || typeof o !== "object" || o.open !== true || o.part || this.a.mounts.has(id)) return e;
    const f = this.a.eff(id, this.a.serverNow());
    return f.ok ? { ...e, pos: f.pos, yaw: f.yaw, q: f.quat } : e;
  }

  private hasActiveMotion(e: Entity | undefined): boolean {
    if (!e) return false;
    for (const [k, v] of Object.entries(recordComponents(e))) {
      if (k !== "motion" && !k.startsWith("motion:")) continue;
      if (v && (v as any).type != null) return true;
    }
    return false;
  }

  /** A model's box in its own frame ([[min], [max]]), as the server measures it: the pivot's centre/base snaps. */
  async modelBox(lib: string): Promise<number[][] | null> {
    const g = await this.geomFor(lib); const b = g?.bbox;
    return b && Array.isArray(b.min) && Array.isArray(b.max) ? [b.min, b.max] : null;
  }
  /** A model's own description of itself (its `building` extras, modelMeta), once meshFor has read its bytes. */
  modelMetaOf(lib: string): unknown { return modelMeta.get(`${this.a.httpBase}|${lib}`); }
  private meshFor(lib: string): Promise<CollisionMesh | null> {
    const key = `${this.a.httpBase}|${lib}`;
    let p = meshCache.get(key);
    if (p) { meshCache.delete(key); meshCache.set(key, p); return p; }
    const fallback = (why: string) => { meshGovernor.fallbacks.set(key, why); return null; };
    p = meshSlot(async () => {
      const r = await fetch(`${this.a.httpBase}/library/${lib}`, { signal: AbortSignal.timeout(MESH_FETCH_MS) });
      if (!r.ok) return fallback(`HTTP ${r.status}`);
      const len = Number(r.headers.get("content-length"));
      if (len > MESH_MAX_BYTES) { void r.body?.cancel(); return fallback(`${(len / 1e6).toFixed(0)}MB is over the ${MESH_MAX_BYTES / 1e6 | 0}MB exact-collision limit`); }
      const b = await r.arrayBuffer();
      if (b.byteLength > MESH_MAX_BYTES) return fallback(`${(b.byteLength / 1e6).toFixed(0)}MB is over the ${MESH_MAX_BYTES / 1e6 | 0}MB exact-collision limit`);
      const m = await collisionTriangles(new Uint8Array(b));
      if (!m) return fallback("not a readable GLB with triangles");
      if (m.indices.length / 3 > MESH_MAX_TRIS) return fallback(`${m.indices.length / 3} triangles is over the ${MESH_MAX_TRIS} exact-collision limit`);
      return m;
    })
      .then((m) => { if (!m) meshCache.delete(key); else { meshGovernor.fallbacks.delete(key); trimMeshCache(key, m); if (m.building) modelMeta.set(key, m.building); } return m; })
      .catch((err) => { meshCache.delete(key); fallback(String(err?.name === "TimeoutError" ? "fetch timed out" : err?.message ?? err)); return null; });
    meshCache.set(key, p);
    return p;
  }

  private geomFor(lib: string): Promise<any | null> {
    let p = this.geomCache.get(lib);
    if (!p) {
      const q: Promise<any | null> = fetch(`${this.a.httpBase}/geom?lib=${encodeURIComponent(lib)}`,
        { headers: this.a.readHeaders, signal: AbortSignal.timeout(WORLD_READ_MS) })
        .then((r) => {
          if (r.status === 429) this.geomRefused.set(lib, 1000 * (Number(r.headers.get("retry-after")) || 1));
          else this.geomRefused.delete(lib);
          return r.ok ? r.json() : r.status >= 500 || r.status === 429 ? Promise.reject(new Error(`HTTP ${r.status}`)) : null;
        })
        .then((g) => (g && !g.error && g.bbox ? g : null))
        .catch(() => { if (this.geomCache.get(lib) === q) this.geomCache.delete(lib); return null; });
      this.geomCache.set(lib, p = q);
    }
    return p;
  }

  private supportFit = new Map<string, { model: string; place: string }>();
  private hold(id: string, ids: string[], e: Entity) { this.supportIds.set(id, ids); this.supportFit.set(id, { model: e.model, place: placeKey(e) }); }
  async syncSupport(id: string, tries = 0) {
    this.cancelRetry(id);
    const before = this.a.entities.get(id);
    const proc = before && !before.model ? proceduralMeshBox((before as any).mesh ?? recordComponents(before).mesh) : null;
    if (!before?.model && !proc) { this.dropSupport(id); return; }
    if (solidOffRecord(before) || switchedOff(this.a.entities, id)) { this.dropSupport(id); return; }
    if (this.hasActiveMotion(before) || this.carried(id)) { this.dropSupport(id); return; }
    if (proc) {
      if (collisionElsewhere(before)) { this.dropSupport(id); return; }
      const e = this.openPosed(id, this.a.entities.get(id));
      if (!e || this.a.closed) { this.dropSupport(id); return; }
      const s = e.scale ?? 1;
      const s3 = Array.isArray(e.scale3) && e.scale3.length === 3 && e.scale3.every(Number.isFinite) ? e.scale3 as number[] : [s, s, s];
      if (!isFiniteVec3(e.pos) || !Number.isFinite(s) || !Number.isFinite(e.yaw ?? 0)) {
        if (isFiniteVec3(e.pos) || this.supportFit.get(id)?.model !== proc.key) this.dropSupport(id);
        this.a.noteMalformed("support-sync", { id, pos: e.pos, yaw: e.yaw, scale: e.scale });
        return;
      }
      this.dropSupport(id);
      const xform = { position: e.pos, yaw: e.yaw ?? 0, scale: s, ...(Array.isArray(e.scale3) ? { scale3: s3 } : {}) };
      const stretched = Array.isArray(e.scale3) && !(Math.abs(s3[0]) === Math.abs(s3[1]) && Math.abs(s3[1]) === Math.abs(s3[2]));
      const st = (v: number[]) => stretched ? v.map((x, i) => x * Math.abs(s3[i])) : v;
      const lying = Array.isArray(e.q) && e.q.length === 4 ? lyingFrame(e.q, st(proc.min), st(proc.max)) : null;
      const bid = `${this.a.world}/${id}`;
      if (lying) {
        await registerSupport(this.supportHolder, bid, lying.min, lying.max,
          stretched ? { position: e.pos, yaw: lying.yaw, scale: 1 } : { ...xform, yaw: lying.yaw });
      } else {
        await registerSupport(this.supportHolder, bid, proc.min, proc.max, xform);
      }
      this.hold(id, [bid], { ...e, model: proc.key });
      return;
    }
    if (collisionElsewhere(before)) { this.dropSupport(id); await this.meshFor(before.model); return; }
    const [g, mesh] = await Promise.all([this.geomFor(before.model), this.meshFor(before.model)]);
    const e = this.openPosed(id, this.a.entities.get(id));
    const askAgain = () => { if (!g && this.geomRefused.has(before.model)) this.retrySupport(id, before.model, tries); };
    if (!e) { this.dropSupport(id); return; }
    if (e.model !== before.model || this.a.closed) return;
    if (!g && !mesh) { const had = this.supportFit.get(id); if (had?.model !== e.model || had.place !== placeKey(e)) this.dropSupport(id); askAgain(); return; }
    if (this.hasActiveMotion(e) || this.carried(id) || collisionElsewhere(e) || switchedOff(this.a.entities, id)) { this.dropSupport(id); return; }
    const s = e.scale ?? 1;
    const s3 = Array.isArray(e.scale3) && e.scale3.length === 3 && e.scale3.every(Number.isFinite) ? e.scale3 as number[] : [s, s, s];
    if (!isFiniteVec3(e.pos) || !Number.isFinite(s) || !Number.isFinite(e.yaw ?? 0)) {
      if (isFiniteVec3(e.pos) || this.supportFit.get(id)?.model !== e.model) this.dropSupport(id);
      this.a.noteMalformed("support-sync", { id, pos: e.pos, yaw: e.yaw, scale: e.scale });
      return;
    }
    this.dropSupport(id);
    const xform = { position: e.pos, yaw: e.yaw ?? 0, scale: s, ...(Array.isArray(e.scale3) ? { scale3: s3 } : {}) };
    const stretched = Array.isArray(e.scale3) && !(Math.abs(s3[0]) === Math.abs(s3[1]) && Math.abs(s3[1]) === Math.abs(s3[2]));
    const st = (v: number[]) => stretched ? v.map((x, i) => x * Math.abs(s3[i])) : v;
    const lying = Array.isArray(e.q) && e.q.length === 4 && g?.bbox?.min ? lyingFrame(e.q, st(g.bbox.min), st(g.bbox.max)) : null;
    if (lying) {
      const bid = `${this.a.world}/${id}`;
      void registerSupport(this.supportHolder, bid, lying.min, lying.max,
        stretched ? { position: e.pos, yaw: lying.yaw, scale: 1 } : { ...xform, yaw: lying.yaw });
      this.hold(id, [bid], e);
      return;
    }
    if (mesh) {
      const bid = `${this.a.world}/${id}`;
      const t = this.reserve(id, bid, e);
      const ok = await registerMeshSupport(this.supportHolder, bid, mesh, { ...xform, collide: e.collide, model: e.model });
      if (this.overtaken(id, t, e.model)) return;
      if (ok) { if (Array.isArray(e.q) && e.q.length === 4 && lyingFrame(e.q, [-1, -1, -1], [1, 1, 1])) askAgain(); return; }
      this.supportIds.delete(id); this.supportFit.delete(id);
    }
    if (!g) { askAgain(); return; }
    const a3 = s3.map(Math.abs);
    const [w, h, d] = [g.bbox.size[0] * a3[0], g.bbox.size[1] * a3[1], g.bbox.size[2] * a3[2]];
    const ids: string[] = [];
    const box = e.collide === "box", roomScale = !box && w * d >= 16 && h >= 2.2;
    const decks = roomScale
      ? (g.topSurfaces ?? [])
          .filter((t: any) => t.area * a3[0] * a3[2] >= 1 && fillOf(t) >= DECK_FILL)
          .slice(0, 6)
      : [];
    if (roomScale && decks.length) {
      for (let k = 0; k < decks.length; k++) {
        const t = decks[k], bid = `${this.a.world}/${id}#${k}`;
        void registerSupport(this.supportHolder, bid, [t.x[0], t.y - 0.15, t.z[0]], [t.x[1], t.y, t.z[1]], xform);
        ids.push(bid);
      }
    } else if (!roomScale) {
      const bid = `${this.a.world}/${id}`;
      const cls = decideSupportClass({ w, d, h, lie: Number.isFinite(g.lie) ? g.lie * a3[1] : 0 });
      if (cls.uneven && !box) {
        const stretched = Number.isFinite(g.topGrid?.certSpread) && g.topGrid.certSpread * a3[1] > CERT_MAX_WORLD;
        const t = this.reserve(id, bid, e);
        const fit = !stretched && await registerSupportGrid(this.supportHolder, bid, g.topGrid, xform);
        if (this.overtaken(id, t, e.model)) return;
        this.supportIds.delete(id); this.supportFit.delete(id);
        if (fit) ids.push(bid);
        else this.a.noteSupportSeam(id, `uneven top (lie ${(g.lie * a3[1]).toFixed(2)}m) without a usable grid${stretched ? ` (certification stretched past ${CERT_MAX_WORLD}m at ×${a3[1]} high)` : ""} — abstaining, no box`);
      } else {
        void registerSupport(this.supportHolder, bid, g.bbox.min, g.bbox.max, xform);
        ids.push(bid);
      }
    } else this.a.noteSupportSeam(id, `room-scale (${w.toFixed(1)}×${d.toFixed(1)}m, ${h.toFixed(1)}m tall) with no top surface filled enough to stand on — abstaining, no decks (a browser fits its triangles)`);
    if (ids.length) this.hold(id, ids, e);
  }

  private overtaken(id: string, t: object, model: string): boolean {
    if (this.fits.get(id) !== t) return true;
    this.fits.delete(id);
    const now = this.a.entities.get(id);
    if (!this.a.closed && now && now.model === model && !this.carried(id) && !this.hasActiveMotion(now)) return false;
    this.dropSupport(id);
    return true;
  }

  private retrySupport(id: string, model: string, tries: number) {
    if (tries >= AgentGround.RETRY_TRIES || this.a.closed || this.supportRetry.has(id)) return;
    const wait = Math.min(60_000, Math.max(this.geomRefused.get(model) ?? 1000, 1000 * 2 ** tries));
    const t = setTimeout(() => {
      this.supportRetry.delete(id);
      if (this.a.closed || this.a.entities.get(id)?.model !== model) return;
      this.trackSupport(this.syncSupport(id, tries + 1));
    }, wait);
    (t as { unref?: () => void }).unref?.();
    this.supportRetry.set(id, t);
  }

  dropSupport(id: string) {
    this.cancelRetry(id);
    for (const bid of this.supportIds.get(id) ?? []) void removeSupport(this.supportHolder, bid);
    this.supportIds.delete(id); this.supportFit.delete(id); this.fits.delete(id);
  }
}

import { scene, ground } from './core.js';
import { bus } from './base.js';
import { retireField } from './vegetation/flora-field.js';
import { makeGrassQuality } from './vegetation/grass-quality.js';
import { settings } from './settings.js';

let current = null;
let floorY = 0;
export function setFlatGround(y) {
  floorY = Number.isFinite(y) ? y : 0;
  if (ground) ground.position.y = floorY;
  bus.emit('ground-changed');
}
/** The level a world with no terrain stands on (0 under a terrain): where the builder's grid lies. */
export const flatGroundY = () => floorY;

export const heightAt = (x, z) => (current ? current.heightAt(x, z) : floorY);
let water = null;
export const waterField = () => water;
export function setWaterField(f) { water = f ?? null; bus.emit('ground-changed'); }
export const hasTerrain = () => current !== null;

/** Where the rain lands (sky.js groundHeightAt): the terrain or the water over it, whichever is higher; null past
 *  the terrain's edge (no splash); with no terrain, whatever floor heightAt stands on. Baked into a heightfield on 'ground-changed', not called per frame. */
export function rainSurfaceAt(x, z) {
  if (!current) return heightAt(x, z);
  const box = extentOf(current);
  if (box && (x < box.minX || x > box.maxX || z < box.minZ || z > box.maxZ)) return null;
  const h = current.heightAt(x, z);
  const level = water?.level;
  return typeof level === 'number' && level > h ? level : h;
}
const extents = new WeakMap();
function extentOf(t) {
  if (!t.mesh?.geometry) return null;
  let e = extents.get(t);
  if (!e) {
    const g = t.mesh.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const p = t.mesh.position ?? { x: 0, z: 0 };
    e = { minX: g.boundingBox.min.x + p.x, maxX: g.boundingBox.max.x + p.x, minZ: g.boundingBox.min.z + p.z, maxZ: g.boundingBox.max.z + p.z };
    extents.set(t, e);
  }
  return e;
}
/** The standing terrain was given another shape (terrain-mesh.js). */
export function terrainMoved() { if (current) extents.delete(current); bus.emit('ground-changed'); }
/** The terrain mesh, for the perf diagnostics' cost attribution. */
export const getTerrainMesh = () => current?.mesh ?? null;

export function setTerrain(t) {
  if (current) {
    scene.remove(current.mesh);
    // and free it: three pins uploaded geometry/textures; terrain resources are per-build, nothing shared
    current.mesh?.traverse?.((o) => {
      o.geometry?.dispose?.();
      for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) {
        for (const v of Object.values(m)) if (v?.isTexture) v.dispose();
        m.dispose?.();
      }
    });
    // layer textures ride the colorNode, not material properties; world.js stashes them at build for this
    for (const tex of current.layerTextures ?? []) tex?.dispose?.();
  }
  current = t;
  if (t) {
    if (t.mesh) {
      if (t.mesh.userData) { t.mesh.userData.skyExempt = true; t.mesh.userData.odTag = 'terrain'; }
      scene.add(t.mesh);
    }
    if (ground) ground.visible = false;
  } else {
    if (ground) ground.visible = true;
  }
  bus.emit('ground-changed');
}

let currentGrass = null;

export function setGrass(field) {
  retireField(currentGrass, globalThis._autoParticleSystems, scene);
  currentGrass = field ?? null;
  if (field && budget.effective() < 1) applyGrassBudget();
}
export const clearGrass = () => setGrass(null);
export const hasGrass = () => currentGrass !== null;
/** The live field object (grass-diag.js). */
export const getGrassField = () => currentGrass;

const budget = makeGrassQuality(() => settings.get('grass.density'));

function applyGrassBudget() {
  const eff = budget.effective();
  if (currentGrass) {
    if (currentGrass.mesh) currentGrass.mesh.visible = eff > 0;
    currentGrass.setDensity?.(eff);
  }
  bus.emit('grass-budget');
}

export function setGrassDensity(f) {
  budget.shedTo(f);
  applyGrassBudget();
}
/** The requested density; whether the renderer applied it is getGrassApplied()'s answer. */
export const getGrassDensity = () => budget.effective();

/** The budget→draw chain: the resident's level, the governor's shed, the requested factor, and what the renderer
 *  verifiably applied (read from live instance counts). status: 'applied' | 'partial' | 'unavailable' | 'not-applied'
 *  | 'unknown' (the field predates draw-state reporting) | 'no-field'; strokes name any partial failure. */
export function getGrassApplied() {
  const base = {
    quality: budget.quality, cap: budget.cap,
    shed: budget.shed, requested: budget.effective(),
  };
  if (!currentGrass) return { ...base, field: false, status: 'no-field', strokes: [] };
  const rep = currentGrass.applied?.(base.requested);
  if (!rep) return { ...base, field: true, status: 'unknown', strokes: [] };
  return { ...base, field: true, ...rep };
}

/** How each stroke is tiled and what it draws right now (docs/research/meadow-grass-rendering.md). */
export function grassTiles() {
  if (!currentGrass) return { field: false, strokes: [] };
  const strokes = (currentGrass._strokes ?? []).map((f, i) => {
    const tiles = f.tiles ?? [];
    return {
      stroke: f.strokeLabel ?? `stroke ${i}`,
      mode: f.grassMode ?? 'n/a',
      tiled: !!f.tiled,
      planted: tiles.length
        ? tiles.reduce((s, t) => s + (t.userData.fullCount ?? 0), 0)
        : (f.count ?? 0),
      tiles: tiles.length,
      visible: tiles.filter((t) => t.visible).length,
      drawn: tiles.length
        ? tiles.reduce((s, t) => s + t.count, 0)
        : (f.mesh?.count ?? f.count ?? 0),
      lod: tiles.some((t) => t.userData.lodFar !== undefined),
      lodTiles: tiles.filter((t) => t.userData.lodFar === true).length,
    };
  });
  return { field: true, strokes };
}

settings.subscribe('grass.density', applyGrassBudget);
export const getGrassQuality = () => budget.quality;
/** the governor's uncapped session dial, for inspection */
export const getGrassShed = () => budget.shed;

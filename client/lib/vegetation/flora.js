import { THREE, TSL, camera, renderer } from '../core.js';
import { bus, CONFIG } from '../base.js';
import { primeFiles } from '../assets.js';
import { colliders } from '../colliders.js';
import { myState } from '../player/controller.js';
import { remotes } from '../player/remotes.js';
import { mapGrassArgs, presetStrokes, floraArea } from '../../../shared/flora-args.js';
import { composeField } from './flora-field.js';
import { bladeLodIndex, bladeCoarseIndex } from './flora-lod.js';
import { densityCount } from './grass-quality.js';
import { wireDensityDial, shufflePlants } from './flora-dial.js';
import { pushHostHook, releaseHook } from '../render/auto-hooks.js';

let floraMod = null;
/** Import the vegetation engine (client/lib/vegetation/). A lazy dynamic import: it reads globalThis.THREE and
 *  the Deno asset shim, both present by the time flora work starts, and its weight stays off the boot path. */
export async function loadFloraModule() {
  if (!floraMod) {
    floraMod = import('./vegetation.js').then(async (m) => {
      await m.ensureFloraDefs?.();
      globalThis.createFlora = m.createFlora;
      globalThis.FLORA_SPECIES = m.FLORA_SPECIES;
      globalThis.GRASS_COLORS = m.GRASS_COLORS;
      globalThis.resetFloraOccupancy = m.resetFloraOccupancy;
      return m;
    });
  }
  return floraMod;
}

const GRASS_DIR = 'eidoverse/assets/grass';
async function ensureFloraAssets(mod, species) {
  const spec = mod.FLORA_SPECIES[species];
  if (!spec) return;
  const paths = [];
  if (spec.maps) {
    for (const kind of ['albedo', 'normal', 'roughness', 'translucency']) {
      paths.push(`${GRASS_DIR}/${spec.maps}_${kind}.png`);
    }
  }
  if (spec.stem) {
    for (const kind of ['albedo', 'normal', 'roughness']) {
      paths.push(`${GRASS_DIR}/${spec.stem}_${kind}.png`);
    }
  }
  if (spec.archetype === 'blades' || spec.archetype === 'sunflower') {
    paths.push(`${GRASS_DIR}/${spec.maps}_fit.json`);
  }
  if (spec.archetype === 'shrub') paths.push(`${GRASS_DIR}/shrub_anchors.json`);
  await primeFiles(paths);
}

const MASK = 256;

/** Black where a building stands, over `area` (floraArea): the plants there are sunk out of its rooms. */
export function makeClearingMask(area) {
  const span = TSL.uniform(new THREE.Vector2()), corner = TSL.uniform(new THREE.Vector2());
  let W, D, X, Z;
  const cover = ({ center, width, depth }) => { W = width; D = depth; X = center[0] - W / 2; Z = center[1] - D / 2; span.value.set(W, D); corner.value.set(X, Z); };
  cover(area);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = MASK;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  const paint = () => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, MASK, MASK);
    ctx.fillStyle = '#000';
    for (const [, e] of colliders) {
      if (!e.interior) continue;
      const { obj, box } = e;
      const s = obj.scale?.x || 1;
      const hw = ((box.max.x - box.min.x) / 2) * s + 0.15;
      const hd = ((box.max.z - box.min.z) / 2) * s + 0.15;
      const bx = ((box.max.x + box.min.x) / 2) * s, bz = ((box.max.z + box.min.z) / 2) * s;
      const c = Math.cos(obj.rotation.y), n = Math.sin(obj.rotation.y);
      const wx = obj.position.x + bx * c + bz * n;
      const wz = obj.position.z - bx * n + bz * c;
      ctx.save();
      ctx.scale(MASK / W, MASK / D);   // metres first: a turned house on a field that isn't square
      ctx.translate(wx - X, wz - Z);
      ctx.rotate(-obj.rotation.y);
      ctx.fillRect(-hw, -hd, 2 * hw, 2 * hd);
      ctx.restore();
    }
    tex.needsUpdate = true;
  };
  // painting walks every collider and uploads the picture, and joining a world is one event a thing: once a frame. The two
  // kinds left out bring no collider yet (its own event follows).
  let stale = false;
  const unsubscribe = bus.on('entity', ({ kind }) => { if (kind !== 'placeholder' && kind !== 'spawn') stale = true; });
  const tick = pushHostHook(() => { if (stale) { stale = false; paint(); } });
  paint();
  const wire = (mat) => {
    if (!mat) return;
    const { Fn, texture, vec2, vec3, float } = TSL;
    const orig = mat.positionNode;
    mat.positionNode = Fn(() => {
      const p = vec3(orig).toVar();
      const uv = p.xz.sub(corner).div(span);
      const mask = texture(tex, uv).r;
      const sink = float(1).sub(mask).mul(4);
      return p.sub(vec3(0, sink, 0));
    })();
  };
  return { tex, wire, resize: (a) => { cover(a); paint(); }, dispose: () => { unsubscribe(); releaseHook(tick); tex.dispose(); } };
}

// ---- frustum culling -------------------------------------------------------
// Upstream ships frustumCulled = false (instanceMatrix is all identity, so three's own sphere sits at the origin).
// aPosRot IS the world placement, so one pass gives a correct sphere; assigned, it is never recomputed.
function wireFieldCulling(field) {
  const geo = field.mesh.geometry;
  const posRot = geo.getAttribute('aPosRot');
  const scaleVar = geo.getAttribute('aScaleVar');
  if (!posRot || !field.count) return;
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  for (let i = 0; i < field.count; i++) {
    box.expandByPoint(v.set(posRot.getX(i), posRot.getY(i), posRot.getZ(i)));
  }
  geo.computeBoundingBox();
  const plantH = Math.max(0.5, geo.boundingBox.max.y - Math.min(0, geo.boundingBox.min.y));
  let maxScale = 1;
  if (scaleVar) {
    for (let i = 0; i < field.count; i++) maxScale = Math.max(maxScale, scaleVar.getY(i));
  }
  box.expandByScalar(plantH * maxScale + 0.6);
  const sphere = new THREE.Sphere();
  box.getBoundingSphere(sphere);
  field.mesh.boundingSphere = sphere;
  field.mesh.frustumCulled = true;
  if (field.stemMesh) {
    field.stemMesh.boundingSphere = sphere;
    field.stemMesh.frustumCulled = true;
  }
}

let pushersFrozen = false;
let lodForce = null;
let diagScope = null;
const DIAG_SCOPE_EDGE = 20;
export function freezePushers(on) { pushersFrozen = !!on; }
export function forceBladeLod(mode) { lodForce = mode ?? null; }
/** Scope a density cut to the near ring or the far sea (where does a density win come from?). null restores. */
export function setDiagDensityScope(scope) { diagScope = scope ?? null; }

const TILE_MIN_INSTANCES = 2000;
const TILE_MAX_EDGE = 28;
const TILE_MIN_OCC = 256;
const GR_ON = CONFIG.params.get('grassgrank') !== '0';
const GR_MIN_INSTANCES = 1000;
const GR_MIN_OCC = 128;
const GR_MARGIN = 2;
const TILE_MAX_AXIS = 12;
const GRASS_NEAR = 15;
const GRASS_FAR = 90;
const GRASS_FALL_EXP = 2.5;
const BLADE_LOD_KEEP = 0.4;
const DENSE_DEFAULT = 0.65;
export const DENSE_BASE = (() => {
  const v = Number(CONFIG.params.get('grassdense'));
  return Number.isFinite(v) && v > 0 && v <= 1 ? v : DENSE_DEFAULT;
})();
const DENSE_GUARD_NEAR = 2;
const DENSE_GUARD_FAR = 8;
const denseAt = (d) => {
  if (DENSE_BASE >= 1) return 1;
  const t = Math.min(1, Math.max(0, (d - DENSE_GUARD_NEAR) / (DENSE_GUARD_FAR - DENSE_GUARD_NEAR)));
  return 1 + (DENSE_BASE - 1) * t * t * (3 - 2 * t);
};
const VLOD_ON = CONFIG.params.get('grassvlod') === 'on';
const BLADE_LOD_OUT = VLOD_ON ? 45 : Infinity;
const BLADE_LOD_IN = VLOD_ON ? 38 : Infinity;
const _tv = new THREE.Vector3();
const _eye = new THREE.Vector3();

/** The uniform-vs-attribute fork for the identity instanceMatrix, from the live backend's uniform-buffer limit.
 *  `threshold` is the occupancy the grid aims for; `cross` the smallest allocation that takes the shared-program
 *  attribute path (0 when an exotic limit makes forcing it wasteful: per-size programs, degraded, never wrong). */
function matrixPathCaps() {
  let limit = 65536;
  try { limit = renderer.backend.capabilities.getUniformBufferLimit() || 65536; }
  catch { }
  const threshold = Math.floor(Math.min(65536, limit) / 64);
  const cross = Math.floor(limit / 64) + 1;
  return { threshold, cross: cross * 64 <= 262144 ? cross : 0 };
}

/** Where a stroke's plants lie: {minX, spanX, minZ, spanZ, maxScale}. */
function spread({ posRot, scaleVar, count }) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, maxScale = 1;
  for (let i = 0; i < count; i++) {
    const x = posRot[i * 4], z = posRot[i * 4 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    const s = scaleVar[i * 4 + 1];
    if (s > maxScale) maxScale = s;
  }
  return { minX, minZ, spanX: (maxX - minX) || 1, spanZ: (maxZ - minZ) || 1, maxScale };
}
/** How many more plants than it has a tile keeps room for (as vegetation.js ROOM). */
const TILE_ROOM = 2;
const PLANT_ATTRS = [['aPosRot', 'posRot', 4], ['aScaleVar', 'scaleVar', 4], ['aPhase', 'phase', 3]];

function tileField(f, bladeLod = false, globalRank = false) {
  if (f.stemMesh || (f.count ?? 0) < (globalRank ? GR_MIN_INSTANCES : TILE_MIN_INSTANCES)) return false;
  const src = f.mesh.geometry;
  if (PLANT_ATTRS.some(([name]) => !src.getAttribute(name))) return false;
  let n = f.count;
  const first = { count: n, ...Object.fromEntries(PLANT_ATTRS.map(([name, k]) => [k, src.getAttribute(name).array])) };
  const { spanX, spanZ } = spread(first);
  const { threshold, cross } = matrixPathCaps();
  const afford = Math.max(1, Math.floor(n / threshold));
  const axisCap = Number(CONFIG.params.get('grasstiles')) || TILE_MAX_AXIS;
  let nx = Math.min(axisCap, Math.max(1, Math.round(Math.sqrt(afford * spanX / spanZ))));
  let nz = Math.min(axisCap, Math.max(1, Math.round(afford / nx)));
  nx = Math.max(nx, Math.ceil(spanX / TILE_MAX_EDGE));
  nz = Math.max(nz, Math.ceil(spanZ / TILE_MAX_EDGE));
  if (nx * nz < 4) return false;
  if (n / (nx * nz) < (globalRank ? GR_MIN_OCC : TILE_MIN_OCC)) return false;
  let farIndex = null;
  if (bladeLod) {
    const srcIdx = src.getIndex();
    const sub = srcIdx && (bladeCoarseIndex(srcIdx.array, src.getAttribute('position').count)
      ?? bladeLodIndex(srcIdx.array, src.getAttribute('position').count, BLADE_LOD_KEEP));
    if (sub) farIndex = new THREE.BufferAttribute(sub, 1);
  }
  const container = new THREE.Group();
  container.userData = { ...f.mesh.userData };
  const tiles = [];
  const byBucket = [];   // a bucket's tile, or nothing where no plant stood when it was made
  const lodGeos = new Map();
  const grTiles = new Map();
  const m4 = new THREE.Matrix4();
  const makeTile = (many) => {
    const tg = new THREE.BufferGeometry();
    tg.setIndex(src.getIndex());
    for (const name of ['position', 'normal', 'uv', 'aH', 'color']) {
      const a = src.getAttribute(name);
      if (a) tg.setAttribute(name, a);
    }
    // allocation crosses the uniform-buffer limit → one shared program for every tile of this material
    const alloc = Math.max(Math.ceil(many * TILE_ROOM), cross);
    for (const [name, , sz] of PLANT_ATTRS) tg.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(alloc * sz), sz));
    const tm = new THREE.InstancedMesh(tg, f.mesh.material, alloc);
    for (let k = 0; k < alloc; k++) tm.setMatrixAt(k, m4.identity());
    tm.boundingSphere = new THREE.Sphere();
    // …and on the geometry, which the render sort reads (else every tile sorts as if at the origin)
    tg.boundingSphere = tm.boundingSphere;
    tm.frustumCulled = true;
    Object.assign(tm.userData, f.mesh.userData);
    tm.userData.room = alloc;
    tm.castShadow = false;
    tm.receiveShadow = f.mesh.receiveShadow;
    // the tile's far twin shares every attribute object; layout keys never include the index object, so a swap
    // compiles nothing (see applyTiles).
    if (farIndex) {
      const fg = new THREE.BufferGeometry();
      fg.setIndex(farIndex);
      for (const name of ['position', 'normal', 'uv', 'aH', 'color', 'aPosRot', 'aScaleVar', 'aPhase']) {
        const a = tg.getAttribute(name);
        if (a) fg.setAttribute(name, a);
      }
      fg.boundingSphere = tm.boundingSphere;
      tm.userData.lodFar = false;
      lodGeos.set(tm, { near: tg, far: fg });
    }
    container.add(tm);
    tiles.push(tm);
    return tm;
  };
  const box = new THREE.Box3();
  /** Hand the plants out to the tiles. False when some found no room: more of them than a tile holds, or where none stood before. */
  const fill = (A, making = false) => {
    const { posRot, scaleVar, phase } = A, at = spread(A); let all = true;
    n = f.count = A.count;
    if (globalRank) for (let k = 0; k < n; k++) phase[k * 3] = (Math.PI * 2 * k) / n;
    const buckets = Array.from({ length: nx * nz }, () => []);
    for (let i = 0; i < n; i++) {
      const tx = Math.min(nx - 1, Math.floor((posRot[i * 4] - at.minX) / at.spanX * nx));
      const tz = Math.min(nz - 1, Math.floor((posRot[i * 4 + 2] - at.minZ) / at.spanZ * nz));
      buckets[tz * nx + tx].push(i);
    }
    src.computeBoundingBox();
    const plantH = Math.max(0.5, src.boundingBox.max.y - Math.min(0, src.boundingBox.min.y));
    const pad = plantH * at.maxScale + 0.6;
    for (const [b, idx] of buckets.entries()) {
      if (making && idx.length) byBucket[b] = makeTile(idx.length);
      const tm = byBucket[b]; if (!tm) { all &&= !idx.length; continue; }
      if (idx.length > tm.userData.room) { all = false; idx.length = tm.userData.room; }
      const attr = Object.fromEntries(PLANT_ATTRS.map(([name, k]) => [k, tm.geometry.getAttribute(name)]));
      for (const [, k, sz] of PLANT_ATTRS) {
        const to = attr[k].array, from = A[k];
        for (let i = 0; i < idx.length; i++) for (let c = 0; c < sz; c++) to[i * sz + c] = from[idx[i] * sz + c];
        attr[k].needsUpdate = true;
      }
      if (!globalRank) for (let k = 0; k < idx.length; k++) attr.phase.array[k * 3] = (Math.PI * 2 * k) / idx.length;
      box.makeEmpty(); let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const i of idx) {
        const x = posRot[i * 4], z = posRot[i * 4 + 2]; box.expandByPoint(_tv.set(x, posRot[i * 4 + 1], z));
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
      if (idx.length) box.expandByScalar(pad).getBoundingSphere(tm.boundingSphere);
      tm.count = tm.userData.fullCount = idx.length;
      if (globalRank) grTiles.set(tm, { gIdx: Int32Array.from(idx), x0, x1, z0, z1 });
    }
    return all;
  };
  fill(first, true);
  Object.defineProperty(container, 'count', {
    get: () => tiles.reduce((s, t) => s + (t.visible ? t.count : 0), 0),
  });
  const origDispose = f.dispose;
  f.mesh = container;
  f.tiled = true;
  f.tiles = tiles;
  let eff = 1;
  let grEyeX = Infinity, grEyeZ = Infinity;
  const applyTiles = () => {
    camera.getWorldPosition(_eye);
    grEyeX = _eye.x; grEyeZ = _eye.z;
    for (const t of tiles) {
      const gr = grTiles.get(t);
      if (gr) {
        const dx = Math.max(gr.x0 - _eye.x, 0, _eye.x - gr.x1), dz = Math.max(gr.z0 - _eye.z, 0, _eye.z - gr.z1);
        const dN = Math.max(0, Math.hypot(dx, dz) - GR_MARGIN);
        const fall = dN >= GRASS_FAR ? 0
          : dN <= GRASS_NEAR ? 1
            : (1 - (dN - GRASS_NEAR) / (GRASS_FAR - GRASS_NEAR)) ** GRASS_FALL_EXP;
        const scope = diagScope ? (dN < DIAG_SCOPE_EDGE ? diagScope.near : diagScope.far) : 1;
        const lim = Math.min(eff <= 0 ? 0 : densityCount(n, eff), Math.floor(fall * scope * denseAt(dN) * n) + 2);
        let lo = 0, hi = gr.gIdx.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (gr.gIdx[m] < lim) lo = m + 1; else hi = m; }
        t.count = lo;
        t.visible = lo > 0;
        continue;
      }
      const d = _tv.copy(t.boundingSphere.center).distanceTo(_eye);
      const dN = Math.max(0.01, d - t.boundingSphere.radius);
      const fall = dN >= GRASS_FAR ? 0
        : dN <= GRASS_NEAR ? 1
          : (1 - (dN - GRASS_NEAR) / (GRASS_FAR - GRASS_NEAR)) ** GRASS_FALL_EXP;
      const scope = diagScope ? (d < DIAG_SCOPE_EDGE ? diagScope.near : diagScope.far) : 1;
      t.count = t.userData.fullCount ? densityCount(t.userData.fullCount, eff * fall * scope * denseAt(dN)) : 0;
      t.visible = t.count > 0;
      const pair = lodGeos.get(t);
      if (pair) {
        const wantFar = lodForce ? lodForce === 'far'
          : (t.userData.lodFar ? d > BLADE_LOD_IN : d >= BLADE_LOD_OUT);
        if (wantFar && !t.userData.lodFar) {
          t.geometry = pair.far; t.userData.lodFar = true;
        } else if (!wantFar && t.userData.lodFar) {
          t.geometry = pair.near; t.userData.lodFar = false;
        }
      }
    }
  };
  f.setDensity = (k) => { eff = k; applyTiles(); };
  f._applyTiles = applyTiles;
  f.refill = (A) => { const all = fill(A); applyTiles(); return all; };
  let lastTick = 0;
  f._tileTick = () => {
    const now = performance.now();
    if (grTiles.size) {
      camera.getWorldPosition(_tv);
      if ((_tv.x - grEyeX) ** 2 + (_tv.z - grEyeZ) ** 2 > (GR_MARGIN / 2) ** 2) { lastTick = now; applyTiles(); return; }
    }
    if (now - lastTick < 300) return;
    lastTick = now;
    applyTiles();
  };
  applyTiles();
  f.dispose = () => {
    for (const t of tiles) {
      const pair = lodGeos.get(t);
      if (pair) (t.geometry === pair.far ? pair.near : pair.far).dispose();
      t.geometry.dispose();
    }
    origDispose?.call(f);
  };
  return true;
}

function wirePushers(field) {
  const R = 1.1;
  const list = [];
  const cand = [];
  const hook = () => {
    list.length = 0;
    if (pushersFrozen) { field.setPushers(list); return; }
    if (myState?.pos) list.push({ x: myState.pos.x, y: myState.pos.y, z: myState.pos.z, r: R });
    if (remotes?.size) {
      cand.length = 0;
      for (const [, rb] of remotes) {
        const p = rb?.avatar?.root?.position;
        if (p) cand.push(p);
      }
      if (myState?.pos && cand.length > 3) {
        cand.sort((a, b) => a.distanceToSquared(myState.pos) - b.distanceToSquared(myState.pos));
      }
      for (let i = 0; i < Math.min(3, cand.length); i++) {
        const p = cand[i];
        list.push({ x: p.x, y: p.y, z: p.z, r: R });
      }
    }
    field.setPushers(list);
  };
  pushHostHook(hook);
  return hook;
}

/** What a planting is made of beside its numbers: which strokes, of what. */
const strokeKind = (strokes) => JSON.stringify(strokes.map(({ width: _w, depth: _d, size: _s, density: _k, height, center: _c, ...rest }) => ({ ...rest, tall: height != null })));
/** Build a flora field from a `grass` verb bag. Returns a field shaped to
 *  terrain.js's setGrass contract: { mesh, material, update, autoHooks,
 *  setDensity, dispose }. The mesh is added to the scene here; setGrass owns
 *  removing and disposing it. */
export async function buildFloraField(rawArgs, { scene, heightFn }) {
  const mod = await loadFloraModule();
  const args = mapGrassArgs(rawArgs);
  const strokes = presetStrokes(args, mod.FLORA_PRESETS);
  const species = [...new Set(strokes.map((st) => st.species ?? 'grass'))];
  for (const sp of species) await ensureFloraAssets(mod, sp);
  mod.resetFloraOccupancy();
  const mask = makeClearingMask(floraArea(strokes));
  const group = new THREE.Group();
  const fields = [];
  try {
    for (const st of strokes) {
      const lodMode = CONFIG.params.get('grasslod') ?? 'full';
      const shadeMode = CONFIG.params.get('grassshade') ?? 'fast';
      const geoMode = CONFIG.params.get('grassgeo') ?? 'opaque';
      const isBladeSpecies = mod.FLORA_SPECIES?.[st.species]?.archetype === 'blades';
      const blades = isBladeSpecies && lodMode !== 'off';
      const f = await mod.createFlora({
        ...st, heightFn,
        ...(blades ? { lodGrow: { near: GRASS_NEAR, far: GRASS_FAR, cap: 1.7,
          ...(lodMode !== 'nodither' ? { exp: GRASS_FALL_EXP, vertsPerBlade: 10, bladeKeepFar: 0.4,
            ...(DENSE_BASE < 1 ? { baseKeep: DENSE_BASE,
              guardNear: DENSE_GUARD_NEAR, guardFar: DENSE_GUARD_FAR } : {}),
          } : {}),
        } } : {}),
        ...(isBladeSpecies && shadeMode === 'fast' ? { fastShade: true } : {}),
        ...(isBladeSpecies && geoMode === 'opaque' ? { opaqueBlades: true } : {}),
      });
      f.strokeLabel = `${fields.length}:${st.species ?? 'grass'}`;
      f.grassMode = !isBladeSpecies ? 'n/a'
        : f.material?.alphaTest === 0 ? 'opaque'
        : f.material?.type === 'MeshSSSNodeMaterial' ? 'cards-sss' : 'cards-fast';
      if (isBladeSpecies) console.log(`[flora] ${f.strokeLabel} blades mode: ${f.grassMode}`);
      wireDensityDial(f);
      mask.wire(f.material);
      const arch = mod.FLORA_SPECIES[st.species ?? 'grass']?.archetype;
      const grOk = GR_ON && blades && lodMode !== 'nodither';
      if (!tileField(f, arch === 'blades') && !(grOk && tileField(f, arch === 'blades', true))) {
        const settle = () => {
          wireFieldCulling(f);
          const ph = f.mesh?.geometry?.getAttribute?.('aPhase');
          if (ph && f.count) {
            for (let k = 0; k < f.count; k++) ph.array[k * 3] = (Math.PI * 2 * k) / f.count;
            ph.needsUpdate = true;
          }
        };
        settle();
        const dial = f.setDensity; let eff = 1;
        if (dial) f.setDensity = (k) => { eff = k; dial(k); };
        f.refill = (A) => {
          const geo = f.mesh.geometry, room = f.mesh.instanceMatrix.count, all = A.count <= room; f.count = Math.min(A.count, room);
          for (const g of [geo, f.stemMesh?.geometry]) if (g) for (const [name, k, sz] of PLANT_ATTRS) { const a = g.getAttribute(name); a.array.set(A[k].subarray(0, f.count * sz)); a.needsUpdate = true; }
          settle(); f.setDensity?.(eff); return all;
        };
      }
      group.add(f.mesh);
      fields.push(f);
    }
  } catch (e) {
    for (const f of fields) f.dispose?.();
    mask.dispose();
    throw e;
  }
  const field = composeField({ group, fields, mask });
  field._strokes = fields;
  const kind = strokeKind(strokes);
  /** The same planting with other numbers (denser, wider, taller) or on ground that moved, on the meshes it has, a few
   *  milliseconds a frame: resolves true when it stands just as a new field would, false when it can't (another species,
   *  or more plants than there is room for: then as many as fit are shown). */
  field.regrow = async (raw, breathe) => {
    const next = mapGrassArgs(raw), to = presetStrokes(next, mod.FLORA_PRESETS); let all = true;
    if (strokeKind(to) !== kind) return false;
    mod.resetFloraOccupancy();
    const grown = []; for (const [i, st] of to.entries()) { const A = await fields[i].replant({ ...st, heightFn }, breathe); shufflePlants(PLANT_ATTRS.map(([, k, itemSize]) => ({ array: A[k], itemSize })), A.count); grown.push(A); await breathe(); }
    mask.resize(floraArea(to));
    for (const [i, A] of grown.entries()) all = fields[i].refill(A) && all;
    return all;
  };
  field.autoHooks.push(wirePushers(field));
  for (const f of fields) {
    if (f._tileTick) { pushHostHook(f._tileTick); field.autoHooks.push(f._tileTick); }
  }
  group.userData.skyExempt = true;
  group.userData.odTag = 'grass';
  scene.add(group);
  return field;
}

// ---- the warm ---------------------------------------------------------------
// compileAsync skips invisible and out-of-frustum objects, and tiles are already culled against the boot camera, so a
// field-level compile leaves tiles cold (a synchronous codegen in the first render that sees them). So: per render
// object, culling defeated, one real frame between. One warm covers both LOD twins. docs/research/meadow-grass-rendering.md.

/** Compile every render object of a built field (tiles, untiled stroke
 *  meshes, shrub stems) off the render path, then re-settle tile counts
 *  against the live camera. Awaited by the grass build (world.js) between
 *  prepareObject and setGrass; errors are swallowed like every house warm. */
export async function warmField(field, renderer, camera, scene) {
  const root = field?.mesh;
  if (!root) return;
  const meshes = [];
  root.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const sceneParent = root.parent;
  sceneParent?.remove(root);
  try {
    for (const o of meshes) {
      const parent = o.parent;
      parent?.remove(o);
      const save = { visible: o.visible, frustumCulled: o.frustumCulled, count: o.count };
      o.visible = true;                // …compileAsync(o, …) still walks it
      o.frustumCulled = false;
      if (o.isInstancedMesh && o.count < 2) o.count = 2;  // count-0 tiles still compile
      try {
        await renderer.compileAsync(o, camera, scene).catch(() => {});
      } finally {
        o.visible = save.visible;
        o.frustumCulled = save.frustumCulled;
        if (o.isInstancedMesh) o.count = save.count;
        parent?.add(o);
      }
      // a REAL frame between objects — scheduler.yield-style continuations
      // starve rAF on Chromium; the warm must breathe with the renderer
      await new Promise((r) => requestAnimationFrame(r));
    }
  } finally {
    sceneParent?.add(root);
  }
  for (const f of field._strokes ?? []) f._applyTiles?.();
}

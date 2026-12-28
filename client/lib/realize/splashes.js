// splashes — the water answering the bodies in it: samples every drawn body once a frame (shared/splash-logic.js says what
// it does), rings the water (ripples.js) and throws drops from it: bursts emitted into three world-wide particlesim pools
// (particle-fx.js) whose drops streak along their flight, keep a share of the thrower's way, and ring the water where they
// land. From socketteer's #265. Visual only, per viewer, nothing on the wire.

import { THREE, scene, renderer, camera } from '../core.js';
import { surfaceHeightAt, waterLevel } from '../water.js';
import { hasEntityWaters, entityWaterSurfaceAt, levelAt } from './water-volumes.js';
import { remotes } from '../player/remotes.js';
import { getMe } from '../player/my-body.js';
import { state, onWorldChange } from '../state.js';
import { makeSplashTracker, SPLASH_EFFECT, splashBursts } from '../../../shared/splash-logic.js';
import { resolveParticles, effectAddress } from '../../../shared/particle-effects.js';
import { FAR } from './particle-fx.js';
import { buildEffect, updateEffect } from './emitters.js';
import { addRipple, liveRipples, ripplesMade } from './ripples.js';
import { warm, P_AMBIENT } from '../render/warm-queue.js';

const PARTS = ['hips', 'leftHand', 'rightHand', 'leftFoot', 'rightFoot'];
const LAND_RING = 0.18;   // the share of landing drops that ring the water (#265)
// the drops: shared/splash-logic.js SPLASH_EFFECT, read through the same door as any stored effect, never playing on its own
const SPLASH_ADDRESS = effectAddress(SPLASH_EFFECT);
const SPLASH = resolveParticles({ effect: SPLASH_ADDRESS, playing: false }, { entityId: 'splash', lookup: (h) => (h === SPLASH_ADDRESS ? SPLASH_EFFECT : null) });
const landed = (hit) => { if (hit.collider === 'water' && Math.random() < LAND_RING) addRipple(hit.x, hit.z, 0.12 + hit.size * 2); };

let pool = null, poolGroup = null, building = false, ready = false;   // built when the water first appears, warmed before its first burst
async function buildPool() {
  if (!SPLASH.ok) { console.warn(`[splashes] ${SPLASH.why}`); return; }
  const { group, parts } = await buildEffect(SPLASH, { name: 'splash-drops', onCollision: landed, far: null });
  for (const fx of parts) fx.mesh.renderOrder = 3;   // after the water sheet: drops are seen over it
  // the world's, not the sky's (sky.js claimSkyAdditions); no wetness or cloud shadow on a drop
  for (const o of [group, ...group.children]) Object.assign(o.userData, { skyExempt: true, noWet: true, noCloudShadow: true });
  scene.add(group);
  pool = parts; poolGroup = group;
  warm('splash drops', async () => {
    const meshes = group.children;
    for (const m of meshes) m.count = 1;
    try { await renderer.compileAsync(group, camera, scene).catch(() => {}); } finally { for (const m of meshes) m.count = 0; }
    ready = true;
  }, { p: P_AMBIENT });
}

const _at = [0, 0, 0], _vel = [0, 0, 0], _c = new THREE.Vector3(), _d = new THREE.Vector3();
/** Throw water from (x, y, z), power 0..1, (vx, vz) the thrower's way: the drops only (the tracker has rung the water). */
export function throwWater(x, y, z, power, vx = 0, vz = 0, scaleMul = 1) {
  if (!pool || !ready) return false;
  if (camera.getWorldPosition(_c).distanceToSquared(_d.set(x, y, z)) > FAR * FAR) return true;   // too far to see
  _at[0] = x; _at[1] = y + 0.02; _at[2] = z; _vel[0] = vx; _vel[2] = vz;
  for (const [i, n, scale] of splashBursts(Math.max(0, Math.min(1, power)))) pool[i].sim.emit(n, { at: _at, scale: scale * scaleMul, emitterVelocity: _vel, space: 'world' });
  return true;
}

function waterInfoAt(x, z) {
  const ent = entityWaterSurfaceAt(x, z);
  if (ent) return ent;
  const lvl = surfaceHeightAt(x, z);
  if (lvl == null) return null;
  if (levelAt([x, lvl, z], waterLevel()) == null) return null;
  const w = state.st?.water;
  return { y: lvl, splashes: w?.splashes, ripples: w?.ripples, id: '@world' };
}
let _infoX = NaN, _infoZ = NaN, _infoVal = null;
function cachedWaterInfoAt(x, z) {
  if (x === _infoX && z === _infoZ) return _infoVal;
  _infoX = x; _infoZ = z;
  _infoVal = waterInfoAt(x, z);
  return _infoVal;
}
const anySurfaceAt = (x, z) => cachedWaterInfoAt(x, z)?.y ?? null;

const recent = [];   // the last few splashes and why (probes)
const tracker = makeSplashTracker(anySurfaceAt, {
  ripple: (x, z, s) => {
    const rp = cachedWaterInfoAt(x, z)?.ripples;
    if (rp === false) return;
    const mul = rp && typeof rp === 'object' && Number.isFinite(rp.intensity) ? Math.max(0, Math.min(4, rp.intensity)) : 1;
    if (mul > 0) addRipple(x, z, Math.min(1, s * mul));
  },
  splash: (x, y, z, p, vx, vz, why) => {
    const sp = cachedWaterInfoAt(x, z)?.splashes;
    if (sp === false) return;
    const scaleMul = sp && typeof sp === 'object' && Number.isFinite(sp.scale) ? Math.max(0, Math.min(4, sp.scale)) : 1;
    if (scaleMul <= 0) return;
    recent.push({ at: Math.round(performance.now()), part: why?.part, down: +(why?.down ?? 0).toFixed(2), power: +p.toFixed(2) });
    if (recent.length > 8) recent.shift();
    throwWater(x, y, z, p, vx, vz, scaleMul);
  },
});
const _w = new THREE.Vector3(), _box = new THREE.Box3();
const samples = new WeakMap();   // avatar -> its reusable sample
function sample(av) {
  let s = samples.get(av);
  if (!s) { s = { key: av, root: [0, 0, 0], height: 1.7, parts: {}, swimming: false }; samples.set(av, s); }
  av.root.getWorldPosition(_w); s.root[0] = _w.x; s.root[1] = _w.y; s.root[2] = _w.z;
  s.height = av.bodyHeight?.() ?? 1.7;
  s.swimming = av.postureSlot === 'swim' || av.postureSlot === 'tread';
  const h = av.vrm?.humanoid;
  let found = 0;
  for (const name of PARTS) {
    const node = h?.getRawBoneNode?.(name);
    if (!node) { delete s.parts[name]; continue; }
    node.getWorldPosition(_w);
    const p = (s.parts[name] ??= [0, 0, 0]);
    p[0] = _w.x; p[1] = _w.y; p[2] = _w.z;
    found++;
  }
  if (found === 0) {
    // Non-humanoid body (0-joint cloud, creature, primitive): fall back to AABB/root center so plunges splash & ripple
    const p = (s.parts.body ??= [0, 0, 0]);
    if (av.root.isObject3D && !_box.setFromObject(av.root).isEmpty()) {
      _box.getCenter(_w); p[0] = _w.x; p[1] = _w.y; p[2] = _w.z;
    } else {
      p[0] = s.root[0]; p[1] = s.root[1] + s.height * 0.5; p[2] = s.root[2];
    }
  } else {
    delete s.parts.body;
  }
  return s;
}

/** Once a frame, after every body has moved (main.js registers it after 'remotes'). */
export function updateSplashes(dt) {
  _infoX = NaN; _infoZ = NaN; _infoVal = null;
  if (waterLevel() == null && !hasEntityWaters()) tracker.update([], dt);   // no water: forget every body, so a pose from before never reads against one after
  else {
    if (!pool && !building) { building = true; void buildPool(); }
    const bodies = [];
    const me = getMe();
    if (me?.root) bodies.push(sample(me));
    for (const r of remotes.values()) if (r.avatar?.root) bodies.push(sample(r.avatar));
    tracker.update(bodies, dt);
  }
  if (pool) updateEffect(poolGroup, pool, performance.now());   // an idle pool only moves its clock
}

/** Probes / the console: drops in the air (and how many a full pool refused), rings on the water. */
export const splashDebug = () => ({
  drops: pool ? pool.reduce((a, fx) => a + fx.mesh.count, 0) : 0, dropped: pool ? pool.reduce((a, fx) => a + fx.sim.dropped, 0) : 0,
  ready, ripples: liveRipples(), made: ripplesMade(), bodies: tracker.size, recent: recent.slice(),
});

// a world change takes the drops with it, and the bodies' last poses: a body arriving near where it was is not a fall from there
onWorldChange((ev) => {
  if (ev.type !== 'reset') return;
  if (pool) for (const fx of pool) fx.sim.clear();
  tracker.update([], 0);
});

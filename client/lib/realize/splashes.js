// splashes — the water answering the bodies in it: samples every drawn body once a frame (shared/splashlogic.js says what
// it does), rings the water (ripples.js) and throws drops from it: bursts emitted into three world-wide particlesim pools
// (particlefx.js) whose drops streak along their flight, keep a share of the thrower's way, and ring the water where they
// land. From socketteer's #265. Visual only, per viewer, nothing on the wire.

import { THREE, scene, renderer, camera } from '../core.js';
import { surfaceHeightAt, waterLevel } from '../water.js';
import { heightAt } from '../terrain.js';
import { remotes } from '../player/remotes.js';
import { getMe } from '../player/mybody.js';
import { onWorldChange } from '../state.js';
import { makeSplashTracker } from '../../../shared/splashlogic.js';
import { resolveEmitter } from '../../../shared/particle_effects.js';
import { buildEmitter, FAR } from './particlefx.js';
import { emitterBudget } from './emitters.js';
import { addRipple, liveRipples, ripplesMade } from './ripples.js';
import { warm, P_AMBIENT } from '../render/warmqueue.js';

const PARTS = ['hips', 'leftHand', 'rightHand', 'leftFoot', 'rightFoot'];
// a drop streaks along its flight (#265: up to 3.5× long) and is gone where it meets the water or the ground
const DROP = { color: { base: 0xe6f2f8, alpha: 0.85 }, forces: { gravity: [0, -9.8, 0] }, collision: { mode: 'hide' },
  render: { mode: 'stretched', stretch: { length: 1, velocity: 0.35, max: 3.5 } } };
// the crown: drops thrown up and out from a ring, a quarter of the thrower's way kept (#265's tuning at full power; a
// weaker splash is a smaller, slower one with fewer drops)
const CROWN = resolveEmitter({ ...DROP, spawn: { amount: 480, lifetime: 1.4 },
  shape: { type: 'ring', radius: 0.33, inner: 0.08, height: 0, axis: [0, 1, 0] },
  velocity: { direction: [0, 1, 0], spread: 0.6, speed: [1.2, 6.2], inherit: 0.25 }, size: { base: 0.07, random: [0.5, 1.4] } });
// the column a body's plunge throws straight back up (power past 0.45); each of its drops kicks up spray where it lands
const COLUMN = resolveEmitter({ ...DROP, spawn: { amount: 120, lifetime: 1.6 }, sub: { on: 'collision', amount: 2 },
  shape: { type: 'sphere', extents: [0.08, 0.01, 0.08] },
  velocity: { direction: [0, 1, 0], spread: 0.1, speed: [4.5, 6.5] }, size: { base: 0.08, random: [0.6, 1.2] } });
const SPRAY = resolveEmitter({ ...DROP, spawn: { amount: 160, lifetime: 0.6 },
  shape: { type: 'sphere', extents: [0.03, 0.01, 0.03] },
  velocity: { direction: [0, 1, 0], spread: 0.5, speed: [0.8, 1.8] }, size: { base: 0.035, random: [0.6, 1.2] } });
// a pool holds a full fall's five parts at full power (5 × 86 crown, 5 × 20 column); past that a burst is cut short
const LAND_RING = 0.18;   // the share of landing drops that ring the water (#265)

const COLLIDERS = [{ name: 'water', heightAt: surfaceHeightAt }, { name: 'ground', heightAt }];
const landed = (hit) => { if (hit.collider === 'water' && Math.random() < LAND_RING) addRipple(hit.x, hit.z, 0.12 + hit.size * 2); };

let pool = null, ready = false;   // built when the water first appears, warmed before its first burst
function buildPool() {
  const group = new THREE.Group();
  group.name = 'splash-drops';
  const fx = {};
  for (const [kind, em] of [['crown', CROWN], ['column', COLUMN], ['spray', SPRAY]]) {
    fx[kind] = buildEmitter(em, { name: `splash-${kind}`, budget: emitterBudget, colliders: COLLIDERS, onCollision: landed, far: null });
    fx[kind].sim.setEmitting(false);   // driven: only throwWater (or a column drop's landing) makes drops
    fx[kind].mesh.renderOrder = 3;   // after the water sheet: drops are seen over it
    group.add(fx[kind].mesh);
  }
  fx.column.sim.setSubEmitter(fx.spray.sim);
  // the world's, not the sky's (sky.js claimSkyAdditions); no wetness or cloud shadow on a drop
  for (const o of [group, ...group.children]) Object.assign(o.userData, { skyExempt: true, noWet: true, noCloudShadow: true });
  scene.add(group);
  warm('splash drops', async () => {
    const meshes = group.children;
    for (const m of meshes) m.count = 1;
    try { await renderer.compileAsync(group, camera, scene).catch(() => {}); } finally { for (const m of meshes) m.count = 0; }
    ready = true;
  }, { p: P_AMBIENT });
  return fx;
}

const _at = [0, 0, 0], _vel = [0, 0, 0], _c = new THREE.Vector3(), _d = new THREE.Vector3();
function burst(kind, n, scale, vx, vz) {
  const fx = pool[kind];
  _vel[0] = vx; _vel[2] = vz;
  fx.sim.emit(n, { at: _at, scale, velocity: _vel });
}

/** Throw water from (x, y, z), power 0..1, (vx, vz) the thrower's way: the drops only (the tracker has rung the water). */
export function throwWater(x, y, z, power, vx = 0, vz = 0) {
  if (!pool || !ready) return false;
  if (camera.getWorldPosition(_c).distanceToSquared(_d.set(x, y, z)) > FAR * FAR) return true;   // too far to see
  const p = Math.max(0, Math.min(1, power));
  _at[0] = x; _at[1] = y + 0.02; _at[2] = z;
  burst('crown', 6 + 70 * p * p + 10 * p, 0.35 + 0.65 * p, vx, vz);
  if (p > 0.45) burst('column', 6 + 14 * p, 0.6 + 0.4 * p, vx, vz);
  return true;
}

const recent = [];   // the last few splashes and why (probes)
const tracker = makeSplashTracker(surfaceHeightAt, {
  ripple: (x, z, s) => addRipple(x, z, s),
  splash: (x, y, z, p, vx, vz, why) => {
    recent.push({ at: Math.round(performance.now()), part: why?.part, down: +(why?.down ?? 0).toFixed(2), power: +p.toFixed(2) });
    if (recent.length > 8) recent.shift();
    throwWater(x, y, z, p, vx, vz);
  },
});
const _w = new THREE.Vector3();
const samples = new WeakMap();   // avatar -> its reusable sample
function sample(av) {
  let s = samples.get(av);
  if (!s) { s = { key: av, root: [0, 0, 0], height: 1.7, parts: {}, swimming: false }; samples.set(av, s); }
  av.root.getWorldPosition(_w); s.root[0] = _w.x; s.root[1] = _w.y; s.root[2] = _w.z;
  s.height = av.bodyHeight?.() ?? 1.7;
  s.swimming = av.postureSlot === 'swim' || av.postureSlot === 'tread';
  const h = av.vrm?.humanoid;
  for (const name of PARTS) {
    const node = h?.getRawBoneNode?.(name);
    if (!node) { delete s.parts[name]; continue; }
    node.getWorldPosition(_w);
    const p = (s.parts[name] ??= [0, 0, 0]);
    p[0] = _w.x; p[1] = _w.y; p[2] = _w.z;
  }
  return s;
}

/** Once a frame, after every body has moved (main.js registers it after 'remotes'). */
export function updateSplashes(dt) {
  if (waterLevel() == null) tracker.update([], dt);   // no water: forget every body, so a pose from before never reads against one after
  else {
    pool ??= buildPool();
    const bodies = [];
    const me = getMe();
    if (me?.root) bodies.push(sample(me));
    for (const r of remotes.values()) if (r.avatar?.root) bodies.push(sample(r.avatar));
    tracker.update(bodies, dt);
  }
  if (pool) { const now = performance.now(); for (const k in pool) pool[k].update(now); }   // an idle pool only moves its clock
}

/** Probes / the console: drops in the air (and how many a full pool refused), rings on the water. */
export const splashDebug = () => ({
  drops: pool ? Object.values(pool).reduce((a, fx) => a + fx.mesh.count, 0) : 0, dropped: pool ? Object.values(pool).reduce((a, fx) => a + fx.sim.dropped, 0) : 0,
  ready, ripples: liveRipples(), made: ripplesMade(), bodies: tracker.size, recent: recent.slice(),
});

// a world change takes the drops with it, and the bodies' last poses: a body arriving near where it was is not a fall from there
onWorldChange((ev) => {
  if (ev.type !== 'reset') return;
  if (pool) for (const k in pool) pool[k].sim.clear();
  tracker.update([], 0);
});

// splashes — the water answering the bodies in it: samples every drawn body once a frame (shared/splashlogic.js says what
// it does), rings the water (ripples.js) and throws drops as one-shot bursts on pooled particlesim emitters (particlefx.js).
// From socketteer's #265. Visual only, per viewer, nothing on the wire.

import { THREE, scene, renderer, camera } from '../core.js';
import { surfaceHeightAt, waterLevel } from '../water.js';
import { remotes } from '../player/remotes.js';
import { getMe } from '../player/mybody.js';
import { onWorldChange } from '../state.js';
import { makeSplashTracker } from '../../../shared/splashlogic.js';
import { resolveEmitter } from '../../../shared/particle_effects.js';
import { buildEmitter } from './particlefx.js';
import { emitterBudget } from './emitters.js';
import { addRipple, liveRipples, ripplesMade } from './ripples.js';
import { warm, P_AMBIENT } from '../render/warmqueue.js';

const PARTS = ['hips', 'leftHand', 'rightHand', 'leftFoot', 'rightFoot'];
const DROP = { color: { base: 0xe6f2f8, alpha: 0.85 }, forces: { gravity: [0, -9.8, 0] } };
// the crown: drops thrown up and out from a ring (#265's tuning at full power; a weaker splash is a smaller copy with fewer drops)
const CROWN = resolveEmitter({ ...DROP, spawn: { amount: 86, lifetime: 1.4, explosiveness: 1, oneShot: true },
  shape: { type: 'ring', radius: 0.33, inner: 0.08, height: 0, axis: [0, 1, 0] },
  velocity: { direction: [0, 1, 0], spread: 0.6, speed: [1.2, 6.2] }, size: { base: 0.07, random: [0.5, 1.4] } });
// the column a body's plunge throws straight back up (power past 0.45)
const COLUMN = resolveEmitter({ ...DROP, spawn: { amount: 20, lifetime: 1.6, explosiveness: 1, oneShot: true },
  shape: { type: 'sphere', extents: [0.08, 0.01, 0.08] },
  velocity: { direction: [0, 1, 0], spread: 0.1, speed: [4.5, 6.5] }, size: { base: 0.08, random: [0.6, 1.2] } });
const POOL = { crown: 8, column: 3 };

let pool = null, ready = false;   // built when the water first appears, warmed before its first burst
function buildPool() {
  const group = new THREE.Group();
  group.name = 'splash-drops';
  const slots = { crown: [], column: [] };
  for (const [kind, em] of [['crown', CROWN], ['column', COLUMN]]) for (let i = 0; i < POOL[kind]; i++) {
    const slot = { share: 1, born: -1 };
    slot.fx = buildEmitter(em, { name: `splash-${kind}-${i}`, floorY: 0, budget: () => emitterBudget() * slot.share });
    slot.fx.sim.setEmitting(false);
    slot.fx.mesh.renderOrder = 3;   // after the water sheet: drops are seen over it
    slots[kind].push(slot); group.add(slot.fx.mesh);
  }
  // the world's, not the sky's (sky.js claimSkyAdditions); no wetness or cloud shadow on a drop
  for (const o of [group, ...group.children]) Object.assign(o.userData, { skyExempt: true, noWet: true, noCloudShadow: true });
  scene.add(group);
  warm('splash drops', async () => {
    const meshes = group.children;
    for (const m of meshes) m.count = 1;
    try { await renderer.compileAsync(group, camera, scene).catch(() => {}); } finally { for (const m of meshes) m.count = 0; }
    ready = true;
  }, { p: P_AMBIENT });
  return slots;
}

function fire(kind, x, y, z, scale, share) {
  const list = pool[kind];
  let slot = list[0];
  for (const s of list) if (s.born < slot.born) slot = s;   // the oldest burst gives up its emitter
  const now = performance.now();
  slot.fx.update(now);   // its clock from now, so the first step isn't the idle since its last burst
  slot.born = now; slot.share = share;
  const m = slot.fx.mesh;
  m.position.set(x, y + 0.02, z); m.scale.setScalar(scale); m.updateMatrixWorld();
  slot.fx.sim.restart((Math.random() * 2 ** 32) >>> 0);
}

/** Throw water from (x, y, z), power 0..1: the drops only (the tracker has rung the water). */
export function throwWater(x, y, z, power) {
  if (!pool || !ready) return false;
  const p = Math.max(0, Math.min(1, power));
  fire('crown', x, y, z, 0.35 + 0.65 * p, (6 + 70 * p * p + 10 * p) / 86);
  if (p > 0.45) fire('column', x, y, z, 0.6 + 0.4 * p, (6 + 14 * p) / 20);
  return true;
}

const recent = [];   // the last few splashes and why (probes)
const tracker = makeSplashTracker(surfaceHeightAt, {
  ripple: (x, z, s) => addRipple(x, z, s),
  splash: (x, y, z, p, _vx, _vz, why) => {
    recent.push({ at: Math.round(performance.now()), part: why?.part, down: +(why?.down ?? 0).toFixed(2), power: +p.toFixed(2) });
    if (recent.length > 8) recent.shift();
    throwWater(x, y, z, p);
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
  if (pool) { const now = performance.now(); for (const k in pool) for (const s of pool[k]) if (now - s.born < 2000) s.fx.update(now); }
}

/** Probes / the console: bursts in the air, rings on the water. */
export const splashDebug = () => ({
  bursts: pool ? Object.values(pool).flat().filter((s) => s.fx.mesh.count > 0).length : 0, ready,
  ripples: liveRipples(), made: ripplesMade(), bodies: tracker.size, recent: recent.slice(),
});

// a world change takes the drops with it, and the bodies' last poses: a body arriving near where it was is not a fall from there
onWorldChange((ev) => {
  if (ev.type !== 'reset') return;
  if (pool) for (const k in pool) for (const s of pool[k]) { s.born = -1; s.fx.sim.setEmitting(false); s.fx.mesh.count = 0; }
  tracker.update([], 0);
});

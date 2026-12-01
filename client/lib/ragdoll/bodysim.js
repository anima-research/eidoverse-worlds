import { Ragdoll } from './ragdoll.js';
import { report } from '../base.js';

const KEY = 'ew-bodysim';

const ENGINES = new Map([
  ['verlet', { load: null, cls: Ragdoll, failed: false }],
  ['ammo', {
    load: async () => {
      const [mod, load] = await Promise.all([import('./ammodoll.js'), import('./ammo-load.js')]);
      return (await load.ensureAmmo()) ? mod.AmmoRagdoll : null;
    }, cls: null, failed: false,
  }],
]);

const stored = localStorage.getItem(KEY);
let engine = ENGINES.has(stored) ? stored : 'ammo';

async function loadEngine(name) {
  const e = ENGINES.get(name);
  if (!e) return false;
  if (e.cls) return true;
  e.failed = false;
  try {
    const cls = await e.load();
    if (cls) { e.cls = cls; return true; }
  } catch (err) { report(`${name} load`, err); }
  e.failed = true;
  return false;
}
if (engine !== 'verlet') loadEngine(engine);

/** Status string, not a bare id: while a wasm engine loads (or after it fails)
 *  the string says which engine answers the next fall (a loaded engine whose constructor throws still falls back to
 *  verlet in makeRagdoll, and this still names it). */
export const bodyEngine = () => {
  if (engine === 'verlet') return 'verlet';
  const e = ENGINES.get(engine);
  if (e?.cls) return engine;
  return e?.failed ? `${engine} FAILED TO LOAD — running verlet`
                   : `${engine} (loading — verlet meanwhile)`;
};

/** The selected engine's bare id (the status string above is for humans). */
export const currentBodyEngine = () => engine;

/** Registered engine ids, in panel-cycle order. */
export const listBodyEngines = () => [...ENGINES.keys()];

export function setBodyEngine(name) {
  engine = ENGINES.has(name) ? name : 'verlet';
  localStorage.setItem(KEY, engine);
  const e = ENGINES.get(engine);
  if (e?.load && !e.cls) loadEngine(engine);
}

/** The one door every browser fall goes through (an agent's body picks its class in mcpl/physics.ts). Same signature
 *  as `new Ragdoll`.
 *  seedVel is LOAD-BEARING: localbody.js passes the drag-release handover as the 4th argument (`msg?.sim ?? dragVel`);
 *  drop it and every release restarts the body at zero velocity. The parity suites construct engines directly and
 *  would not notice. */
export function makeRagdoll(avatar, lean = null, rest = null, seedVel = null) {
  if (avatar.bakeHipsIntoRoot?.() && rest) rest = avatar.restBonePositions();
  const e = ENGINES.get(engine);
  if (e?.cls && e.cls !== Ragdoll) {
    try { return new e.cls(avatar, lean, rest, seedVel); }
    catch (err) { report(`${engine} construct — verlet fallback`, err); }
  }
  return new Ragdoll(avatar, lean, rest, seedVel);
}

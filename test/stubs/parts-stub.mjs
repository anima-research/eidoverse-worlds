// Test stand-in for client/lib/world.js AND client/lib/colliders.js — see
// test/client/parts-test.ts. Both resolve here so the test never drags in the
// renderer cone.
export const entities = new Map();
export const comps = new Map();
export const entityMeta = new Map();
export const componentMapOf = (id) => comps.get(id) ?? null;
export function* bags() { yield* comps; }
export const metaOf = (id) => entityMeta.get(id) ?? null;
export const reindexCollider = () => {};

// motion.js itself needs only the four names above. resolveColliders is for a
// cone that reaches ragdoll.js, which imports it from the same stubbed
// './colliders.js' (parts-test stubs remotes.js, so its own cone doesn't today;
// a stub missing it would fail that graph with "Export named 'resolveColliders'
// not found"). Nothing under test here collides; return the bare terrain height, which is what an empty world
// of colliders would report.
export const resolveColliders = (pos, terrainAt) => terrainAt(pos.x, pos.z);

// remotes.js (same cone, via motion.js) reads the mount table. Nothing under
// test mounts anything, so an empty table and a "not riding" answer are the
// honest stubs — mountTransform returns null for an occupant with no mount.
export const avatarMounts = new Map();
export const mountTransform = () => null;
export const seatSocket = () => null;

// same contract as world.js findPart: name → node, misses retry after 1s
const _partCache = new WeakMap();
export function findPart(root, name) {
  let map = _partCache.get(root);
  if (!map) { map = new Map(); _partCache.set(root, map); }
  const hit = map.get(name);
  if (hit && (hit.obj || Date.now() - hit.at < 1000)) return hit.obj;
  let found = null;
  root.traverse((c) => { if (!found && c !== root && c.name === name) found = c; });
  map.set(name, { obj: found, at: Date.now() });
  return found;
}

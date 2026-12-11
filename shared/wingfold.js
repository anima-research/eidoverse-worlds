// Per-avatar folded-wing pose: optional data a rig carries on its own wing nodes, read by client/lib/avatar/wings.js.
//
// Why: the shared WING_FOLDED table in wings.js was authored on one rig (mythos-wings), as quaternions local to THAT
// rig's bone frames. On another body the same numbers rotate different axes, and they mostly swing the chain roots, so a
// larger articulated wing cannot compact under them. A rig that wants its own fold says so here; every rig that says
// nothing keeps the shared table, unchanged.
//
// Where: each wing node's glTF `extras` (Blender custom properties export there; three's GLTFLoader copies extras onto
// `object.userData`, as the eyelid pose in face.js already relies on). The server's VRM KTX2 rewrite asserts `nodes`
// unchanged, so the data survives upload.
//
// Shape (schema version 1), one entry per wing node:
//   "extras": { "eidoverse_wing_fold": { "version": 1, "space": "bone-local-delta", "q": [x, y, z, w] } }
// `q` is the folded rotation RELATIVE TO THE NODE'S REST, in the node's local frame, three.js [x,y,z,w] order: the same
// convention as WING_FOLDED, composed the same way (target = rest * q). Unknown keys inside the entry are ignored.
//
// Rules (fail safe, never partial): only nodes whose NAME matches WING_RE are ever read, so this cannot address
// humanoid, face or any other bone; a body uses its own table only when EVERY wing node carries a valid entry. Absent
// on all nodes -> the shared table, silently. Present but malformed anywhere (unknown version or space, wrong length,
// non-finite, zero-length, too many wing nodes, a repeated wing-node name) or present on only some nodes -> the shared table, with a reason.
import { WING_RE } from './flightbody.js';

export const WING_FOLD_KEY = 'eidoverse_wing_fold';
export const WING_FOLD_VERSION = 1;
export const WING_FOLD_SPACE = 'bone-local-delta';
/** More wing nodes than this and the body falls back: twelve is the convention, deeper chains are allowed, a hundred is not a wing. */
export const WING_FOLD_MAX_BONES = 32;

const brief = (v) => { const s = typeof v === 'string' ? JSON.stringify(v) : typeof v === 'object' && v !== null ? (Array.isArray(v) ? 'an array' : 'an object') : String(v); return s.length > 40 ? `${s.slice(0, 39)}…` : s; };

/**
 * One node's entry.
 * @param {string} name   the node's name
 * @param {unknown} extras the node's glTF extras (object.userData, or userData.gltfExtras)
 * @returns {{ q: number[] } | { error: string } | null}  null = this node carries no entry
 */
export function readWingFoldEntry(name, extras) {
  if (typeof name !== 'string' || !WING_RE.test(name)) return { error: `${name}: not a wing node` };
  if (!extras || typeof extras !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(extras, WING_FOLD_KEY)) return null;
  const e = extras[WING_FOLD_KEY];
  if (!e || typeof e !== 'object' || Array.isArray(e)) return { error: `${name}: entry is not an object` };
  if (e.version !== WING_FOLD_VERSION) return { error: `${name}: unknown version ${brief(e.version)}` };
  if (e.space !== WING_FOLD_SPACE) return { error: `${name}: unknown space ${brief(e.space)}` };
  const q = e.q;
  if (!Array.isArray(q) || q.length !== 4) return { error: `${name}: q must be [x, y, z, w]` };
  if (!q.every((v) => typeof v === 'number' && Number.isFinite(v))) return { error: `${name}: q has a non-finite component` };
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!(len > 0.5 && len < 2)) return { error: `${name}: q is not a rotation (length ${len})` };
  return { q: q.map((v) => v / len) };
}

/**
 * A body's fold table, from its wing nodes.
 * @param {Iterable<[string, unknown]>} nodes  [name, extras] for every wing node the renderer found
 * @returns {{ source: 'custom' | 'legacy', bones: Map<string, number[]> | null, reason: string }}
 *   source 'custom': `bones` has a normalised [x,y,z,w] for every wing node. 'legacy': use the shared table; `reason`
 *   is '' when the rig simply carries no fold data, else why its data was refused.
 */
export function resolveWingFold(nodes) {
  const list = [...(nodes ?? [])];
  const carries = ([, x]) => !!x && typeof x === 'object' && Object.prototype.hasOwnProperty.call(x, WING_FOLD_KEY);
  if (!list.some(carries)) return { source: 'legacy', bones: null, reason: '' };
  if (list.length > WING_FOLD_MAX_BONES) {
    return { source: 'legacy', bones: null, reason: `${list.length} wing nodes (max ${WING_FOLD_MAX_BONES})` };
  }
  const bones = new Map();
  let absent = 0;
  for (const [name, extras] of list) {
    const r = readWingFoldEntry(name, extras);
    if (r === null) { absent++; continue; }
    if ('error' in r) return { source: 'legacy', bones: null, reason: r.error };
    if (bones.has(name)) return { source: 'legacy', bones: null, reason: `${name}: more than one wing node has this name` };
    bones.set(name, r.q);
  }
  if (bones.size === 0) return { source: 'legacy', bones: null, reason: '' };
  if (absent) return { source: 'legacy', bones: null, reason: `fold data on ${bones.size} of ${list.length} wing nodes` };
  return { source: 'custom', bones, reason: '' };
}

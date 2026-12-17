import { POSE_NAME_RE } from './wingpresence.js';

/** Maximum distinct named poses kept per loaded avatar (bounds hostile files with thousands of animations). */
export const MAX_RIG_POSES = 64;
/** Maximum total bone rotation keys kept across all named poses on one avatar (bounds hostile channel floods). */
export const MAX_RIG_POSE_KEYS = 4096;

/** A rig's own named poses: extract every valid-named glTF animation clip once at load into plain `[x, y, z, w]`
 *  first-key bone rotations so GLTFLoader clips and large bufferViews can be GC'd after parse. Handles glTF
 *  CUBICSPLINE's [inTangent, value, outTangent] layout. Duplicate clip names, duplicate bone rotation tracks, or
 *  exceeding MAX_RIG_POSE_KEYS record `{ error }` so consumers refuse cleanly and fall back. */
export function rigPosesOf(clips) {
  const out = Object.create(null);
  let count = 0;
  let totalKeys = 0;
  for (const c of clips ?? []) {
    const name = c?.name;
    if (typeof name !== 'string' || !POSE_NAME_RE.test(name)) continue;
    if (name in out) { out[name] = { error: 'more than one clip of this name' }; continue; }
    if (count >= MAX_RIG_POSES) continue;
    count++;
    const bones = Object.create(null);
    let error = null;
    for (const t of c.tracks ?? []) {
      const dot = typeof t?.name === 'string' ? t.name.lastIndexOf('.') : -1;
      if (dot < 0 || t.name.slice(dot + 1) !== 'quaternion') continue;
      const bone = t.name.slice(0, dot);
      if (bone in bones) { error = `${bone}: more than one rotation track`; break; }
      if (totalKeys >= MAX_RIG_POSE_KEYS) { error = 'too many pose keys'; break; }
      totalKeys++;
      const v = t.values;
      const nTimes = t.times?.length ?? 0;
      const off = v && nTimes > 0 && v.length === 12 * nTimes ? 4 : 0;   // CUBICSPLINE: [in, value, out]
      bones[bone] = v && v.length >= off + 4 ? [v[off], v[off + 1], v[off + 2], v[off + 3]] : [];
    }
    out[name] = error ? { error } : { bones };
  }
  return out;
}

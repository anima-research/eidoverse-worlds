export const WINGS_FOLDED = 'wings-folded';
export const WING_RE = /^([LR])_Wing_(Upper|Lower)(?:_(\d+))?$/;

/** Read the first rotation key from a track, handling glTF CUBICSPLINE's [inTangent, value, outTangent] layout. */
export function firstQuatOfTrack(t) {
  const v = t?.values;
  if (!v) return null;
  const nTimes = t?.times?.length ?? 0;
  const off = nTimes > 0 && v.length === 12 * nTimes ? 4 : 0;
  if (v.length < off + 4) return null;
  return [v[off], v[off + 1], v[off + 2], v[off + 3]];
}

/** Keep only WINGS_FOLDED clip(s), stripping non-wing tracks and extra keyframes so unrelated actions and large
 *  bufferViews can be GC'd after VRM parse. Copies each wing track's first rotation key into a fresh 4-float buffer
 *  while preserving invalid keys and duplicate clips/tracks so resolveWingFold still refuses them cleanly. */
export function retainWingFoldClips(clips, THREE) {
  const out = [];
  for (const c of clips ?? []) {
    if (c?.name !== WINGS_FOLDED) continue;
    const tracks = [];
    for (const t of c.tracks ?? []) {
      const dot = typeof t?.name === 'string' ? t.name.lastIndexOf('.') : -1;
      if (dot < 0 || t.name.slice(dot + 1) !== 'quaternion') continue;
      if (!WING_RE.test(t.name.slice(0, dot))) continue;
      const q = firstQuatOfTrack(t);
      const times = new Float32Array([0]);
      const vals = q ? new Float32Array(q) : new Float32Array(0);
      tracks.push(THREE ? new THREE.QuaternionKeyframeTrack(t.name, times, vals) : { name: t.name, times, values: vals });
    }
    out.push(THREE ? new THREE.AnimationClip(WINGS_FOLDED, 0, tracks) : { name: WINGS_FOLDED, duration: 0, tracks });
  }
  return out;
}
/** A pose name on the wire: the animation library's and the rigs' grammar (shared/grab.js ANIM_RE). */
export const POSE_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;
export const MAX_NAMED_POSES = 16;

/** The field every body owner emits; always present so an unfold can't be mistaken for omission. */
export function wingFoldPresence(folded) {
  return { poses: folded === true ? [WINGS_FOLDED] : [] };
}

/** Does this sample say the wings are folded? true / false, or null when it says nothing (an older or partial sample
 * abstains rather than inventing a posture). Reads `poses` and, from an older sample, `wingsFolded`. */
export function foldedIn(sample) {
  if (!sample || typeof sample !== 'object') return null;
  if (Array.isArray(sample.poses)) return sample.poses.includes(WINGS_FOLDED);
  return typeof sample.wingsFolded === 'boolean' ? sample.wingsFolded : null;
}

/** Apply a received fold to one rendered body. Unknown samples abstain. */
export function applyWingFoldPresence(avatar, sample) {
  const f = foldedIn(sample);
  if (!avatar || f === null) return false;
  avatar.wingsFolded = f;
  return true;
}

/** The owner's half: one call sets the local flag the wire reads from and the one the rig renders. */
export function applyOwnedWingFold(state, avatar, folded) {
  const value = folded === true;
  if (state) state.wingsFolded = value;
  if (avatar) avatar.wingsFolded = value;
  return value;
}

/** A received `poses` list, cleaned (the server's fence and every receiver): names only, at most MAX_NAMED_POSES,
 * each once; anything else is no list (the field is dropped, never the whole packet). */
export function cleanPoses(v) {
  if (!Array.isArray(v) || v.length > MAX_NAMED_POSES || !v.every((x) => typeof x === 'string' && POSE_NAME_RE.test(x))) return undefined;
  return [...new Set(v)];
}

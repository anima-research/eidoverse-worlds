// The browser console's posing verbs (EW.pose, EW.clearPose, EW.animate in
// client/main.js), the same verbs an agent's tools have. Kept apart from
// main.js so a test can drive them without a browser: they take what they
// act through as arguments.
//
//   EW.pose({ leftUpperArm: [...] })          only these bones, over what you hold; null releases one
//   EW.pose({ ... }, { replace: true })       the WHOLE pose: every bone not named goes back to normal
//   EW.pose({ ... }, { target: 'mythos' })    ask someone else (their consent decides)
//   EW.pose({ ... }, 'mythos')                a name alone is the target too
//   EW.pose(null)  /  EW.clearPose()          release the whole pose; with a target, theirs
//   EW.pose({}, { replace: true })            a whole pose of no bones, a release too, as is the same with the
//                                             bones left out; with a target, theirs
//   EW.pose()                                 what you hold now, unchanged (with a target, or bones {}
//                                             merged over theirs, nothing is sent)
//   EW.clearPose('mythos')
//   EW.animate(anim, { replace, target })     one-off animation; merge plays over your pose and any
//                                             other animation, replace ends them first
//
// A value per bone is [x,y,z,w] or {q, t, s} (shared/humanoid.js poseChannels).
// Each verb throws a TypeError naming what it wants rather than guess at a call it can't read — above all one
// meant for someone else that would otherwise land on the caller.
import { mergePose, puppetPose, validatePose } from '../../../shared/humanoid.js';

const name = (t) => typeof t === 'string' && t.length > 0;

/** The options of a verb that can act on someone else: { replace, target }, or a name alone as the target.
 *  Takes the arguments after the verb's first, so an explicit undefined/null or an extra argument throws. */
function consoleOptions(verb, rest) {
  const keys = ['replace', 'target'];
  const want = `the second argument is { replace, target }, or a target's name; leave it out to act on yourself`;
  if (!rest.length) return {};
  if (rest.length > 1) throw new TypeError(`${verb}: ${rest.length + 1} arguments; ${want}`);
  const opts = rest[0];
  if (typeof opts === 'string') {
    if (!name(opts)) throw new TypeError(`${verb}: an empty target; ${want}`);
    return { target: opts };
  }
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError(`${verb}: ${want}`);
  const odd = Object.keys(opts).filter((k) => !keys.includes(k));
  if (odd.length) throw new TypeError(`${verb}: no option ${odd.map((k) => `"${k}"`).join(', ')}; ${want}`);
  if ('target' in opts && !name(opts.target)) throw new TypeError(`${verb}: target is ${opts.target === '' ? 'empty' : opts.target === null ? 'null' : typeof opts.target}, not a name; ${want}`);
  if (opts.replace !== undefined && typeof opts.replace !== 'boolean') throw new TypeError(`${verb}: replace is true or false`);
  return opts;
}

/** The verbs, acting through `state.pose` (the caller's held pose), `sendPuppet(target, request)` (net.js) and
 *  `play(anim)` (an animation on the caller's own body, played and sent). */
export function poseCommands({ state, sendPuppet, play }) {
  const warned = new Set();   // each distinct report once: a script posing every frame must not flood the console
  return {
    pose: (bones, ...rest) => {
      const { replace = false, target = null } = consoleOptions('EW.pose', rest);
      if (bones !== undefined && bones !== null && (typeof bones !== 'object' || Array.isArray(bones))) {
        throw new TypeError("EW.pose: the first argument is a map of bone name to value, or null to release; a target's name goes second");
      }
      if (bones && ('target' in bones || 'replace' in bones)) throw new TypeError("EW.pose: target and replace go in the second argument, not among the bones");
      // nothing named changes nothing, unless it replaces (a whole pose of no bones is a release)
      if (bones === undefined && !replace) return target ? undefined : state.pose;
      if (target) {
        // No bones merged over theirs is no request: the pose tool sends none either.
        if (bones && !replace && !Object.keys(bones).length) return undefined;
        return sendPuppet(target, puppetPose(bones, replace));
      }
      // held as written: the console has no rig, so validatePose can only check humanoid names, and a short custom bone
      // (Tail, Ear_L) reads as a near-typo there. So it is said, not acted on, and in words for what was done (G2-019).
      // Each name is checked on its own, as it is held (the avatar never folds an alias onto its VRM bone), and
      // undefined is a release, as mergePose reads it
      const v = bones ? Object.entries(bones).map(([k, x]) => validatePose({ [k]: x === undefined ? null : x })) : [];
      const bits = v.flatMap((one) => [
        ...one.rejected.map((r) => `${r.name}: ${r.why}${r.suggest ? ` (did you mean ${r.suggest}?)` : ''}`),
        ...one.renamed.map((r) => `${r.from} (did you mean ${r.to}? that is the VRM name)`),
      ]);
      const note = bits.length ? `held as written; names checked as VRM humanoid ones (no rig here, so your avatar's own bone names are fine): ${bits.join('; ')}` : '';
      if (note && !warned.has(note)) { if (warned.size >= 256) warned.clear(); warned.add(note); console.warn(`EW.pose: ${note}`); }
      state.pose = bones === null ? null : mergePose(replace ? null : state.pose, bones);
      return state.pose;
    },
    clearPose: (...rest) => {
      if (rest.length > 1 || (rest.length && !name(rest[0]))) throw new TypeError("EW.clearPose: a target's name, or no argument for your own pose");
      if (rest.length) sendPuppet(rest[0], puppetPose(null)); else state.pose = null;
    },
    animate: (data, ...rest) => {
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError("EW.animate: the first argument is the animation, { dur, tracks }; a target's name goes second");
      if ('target' in data) throw new TypeError("EW.animate: target goes in the second argument, not in the animation");
      if (data.replace !== undefined && typeof data.replace !== 'boolean') throw new TypeError("EW.animate: replace is true or false");
      const { replace = data.replace === true, target = null } = consoleOptions('EW.animate', rest);   // replace may ride in the data too
      const a = { ...data, replace: !!replace };
      if (target) return sendPuppet(target, { anim: a });
      if (replace) state.pose = null;
      play(a);
    },
  };
}

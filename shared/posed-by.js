// Who set which bone of the pose a body holds, so that saying no to a person lets go of theirs and leaves the rest. Kept
// by the body itself, browser or agent: the authority never holds a pose, and most poses reach a body past it (`puppet`).
// A bone is someone's only while it still holds the very value they set: one set again since (by you, by the ragdoll, by
// walking off) is no longer theirs, with nothing to tell this about it.
import { mergePose } from './humanoid.js';
import { decide } from './protocol/consent.js';

const ids = (list) => Object.fromEntries((list ?? []).map((id) => [id, true]));
/** From the authority's answer to a `consent` request, who may not pose me now. A script goes by the answer's own `ended`
 *  list, since only the authority knows its sponsor. */
export function mayNotPose({ table: t, ended = [] }, worldDefault) {
  const P = { consent: { me: { touch: t.touch ?? undefined, allow: ids(t.allow), block: ids(t.block) } } };
  return (who) => who.startsWith('script:') ? ended.some((e) => e.class === 'pose' && e.actor === who)
    : decide(P, who, 'me', 'pose', worldDefault).mode === 'deny';
}

/** @param kept what `save` was last given (to carry it over a reload) */
export function makePosedBy(kept = null, save = () => {}) {
  const set = new Map(Array.isArray(kept) ? kept : []);   // bone → [who, value as JSON]
  const theirs = (held, bone) => set.has(bone) && held?.[bone] != null && JSON.stringify(held[bone]) === set.get(bone)[1];
  return {
    /** `who` set these bones (null: you did); `held` is the pose held now. */
    note(who, bones, held) {
      for (const [bone, v] of Object.entries(bones ?? {})) if (who && v != null) set.set(bone, [who, JSON.stringify(v)]); else set.delete(bone);
      for (const bone of set.keys()) if (!theirs(held, bone)) set.delete(bone);
      save([...set]);
    },
    /** `held` without the bones set by anyone `denied(who)` says yes to → { pose (null: nothing left), from: [who, …] } */
    letGo(held, denied) {
      const off = [...set].filter(([bone, [who]]) => theirs(held, bone) && denied(who));
      if (!off.length) return { pose: held, from: [] };
      for (const [bone] of off) set.delete(bone);
      save([...set]);
      return { pose: mergePose(held, Object.fromEntries(off.map(([bone]) => [bone, null]))), from: [...new Set(off.map(([, [who]]) => who))] };
    },
  };
}

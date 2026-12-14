import { refusalFix } from '../../../shared/protocol/consent.js';
/** My reach the relay refused (`{type: "reach-refused", to, class, why, fix, code}`, once per pair per REACH_NOTE_MS) as one
 *  sentence: the uniform words, then the rule with my own lantern key (`chord`), never the target's state. */
export function reachRefusedWords(m, nameOf, chord) {
  const who = nameOf(m.to) ?? m.to ?? 'someone', why = String(m.why ?? '').split(String(m.to)).join(who);
  return `your hand toward ${who} wasn't shown to anyone: ${why}. ${m.code === 'consent' ? refusalFix(m.class, chord) : m.fix ?? ''}`.trim();
}
/** An act the authority let reach my body (`{type: "body", kind, spec}`: the body verb, which my lists and gates
 *  allowed) as the puppet message localbody.js already applies, or null when there is nothing to apply here.
 *  spec is what the act carries (verbspec `body`): a pose is its bones (or {pose, merge}), an anim its tracks, a shove an
 *  optional {lean}. drag, occupy and carry are streamed live by the actor, not carried in one message. */
export function bodyActAsPuppet(m) {
  if (!m || m.type !== 'body') return null;
  const spec = m.spec && typeof m.spec === 'object' && !Array.isArray(m.spec) ? m.spec : null;
  const obj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (m.kind === 'pose') {
    if (!spec) return null;
    return obj(spec.pose) ? { pose: spec.pose, merge: spec.merge === true } : { pose: spec, merge: false };
  }
  if (m.kind === 'anim') return spec && obj(spec.tracks) ? { anim: spec } : null;
  if (m.kind === 'shove') {
    const l = spec?.lean;
    return { ragdoll: Array.isArray(l) && l.length === 3 && l.every(Number.isFinite) ? { lean: l.slice() } : true };
  }
  return null;
}

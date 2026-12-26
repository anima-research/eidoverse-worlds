import { refusalFix, refusalWords } from '../../../shared/protocol/consent.js';
import { letGoWords } from '../../../shared/reach-meet.js';
/** My reach the relay doesn't show, or no longer (`had`), as one sentence. A consent no is the uniform words, then the rule
 *  with my own lantern key (`chord`), built here, never from the server's text (no raw ids). Any other says the relay's `why`. */
export function reachRefusedWords(m, nameOf, chord, had = false) {
  const to = m.to ?? m.by, who = nameOf(to) ?? 'someone';
  const lead = `your hand${to ? ` toward ${who}` : ''} ${had ? "isn't shown any more" : "wasn't shown to anyone"}`;
  if (m.type === 'reach-revoked') return `${lead}: ${letGoWords(m, who)}`;
  return m.class ? `${lead}: ${refusalWords(who, m.class)}. ${refusalFix(m.class, chord)}` : `${lead}: ${m.why}`;
}
/** An act the authority let reach my body (`{type: "body", kind, spec}`: the body verb, which my lists and gates
 *  allowed) as the puppet message local-body.js already applies, or null when there is nothing to apply here.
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

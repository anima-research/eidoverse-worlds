// Pure decision policy for VR microphone prompts (effects live in vr-mic.js).
// Browsers may not show permission prompts during an immersive session, so we prompt on the 2D page beforehand
// once per browser when the Permissions API state is unknown/prompt (and not already live via micOn).

export const MIC_CHOICE_KEY = 'ew-vr-mic-choice';
export const MIC_PENDING_KEY = 'ew-vr-mic-pending';

/** The Enter VR press. → { step: 'ask' | 'straight', hint: null | 'denied' }
 *  A browser-level answer (granted / denied) always wins; 'unknown' is treated like 'prompt'. */
export function preVrStep({ state, remembered = null, pending = false, micOn = false }) {
  if (state === 'granted') return { step: 'straight', hint: null };
  if (state === 'denied') return { step: 'straight', hint: 'denied' };
  if (micOn) return { step: 'straight', hint: null };
  if (pending) return { step: 'ask', hint: null };
  if (remembered === 'allow' || remembered === 'later') return { step: 'straight', hint: null };
  return { step: 'ask', hint: null };
}

/** The ring's mic press while presenting. → 'proceed' | 'blocked' | 'try'
 *  Turning the mic OFF, or pressing it outside a session, is never this module's business. */
export function inVrMicPlan({ turningOn, presenting, state }) {
  if (!turningOn || !presenting) return 'proceed';
  if (state === 'granted') return 'proceed';
  if (state === 'denied') return 'blocked';
  return 'try';
}

/** After the one bounded attempt in VR. → 'ok' | 'blocked' | 'later'
 *  'ok' also covers a granted permission whose mic is not live yet (no relay, gate refusal): not a permission problem. */
export function inVrAfterTry({ micOn, state }) {
  if (micOn) return 'ok';
  if (state === 'granted') return 'ok';
  if (state === 'denied') return 'blocked';
  return 'later';
}

/** The first flat-page moment after leaving VR with a promise outstanding. → 'ask' | 'clear' | 'clear-denied' | 'none' */
export function afterExitStep({ pending, state }) {
  if (!pending) return 'none';
  if (state === 'granted') return 'clear';
  if (state === 'denied') return 'clear-denied';
  return 'ask';
}

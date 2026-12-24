import { currentIncarnation } from "./transport.ts";

export type VoiceState = "live" | "degraded";

let state: VoiceState = "live";
let reason = "";
let notify: ((s: VoiceState, incarnation: string, reason: string) => void) | null = null;

export function onVoiceServiceChange(fn: typeof notify) { notify = fn; }

/** Called by anything that finds the SFU can't do its job; repeated faults update the reason (the latest is the useful one). */
export function markVoiceDegraded(why: string) {
  const wasDegraded = state === "degraded";
  state = "degraded"; reason = why;
  if (!wasDegraded) {
    console.error(`[sfu] voice DEGRADED: ${why}`);
    try { notify?.(state, currentIncarnation(), reason); } catch { }
  }
}

/** Recovery on a positive receipt only: a completed negotiation (offer → answer → setRemoteDescription OK) proves the SFU
 *  usable. Clients rejoin under the current incarnation, so no stale leg is resurrected. */
export function markVoiceLive(why = "") {
  if (state === "live") return;
  state = "live"; reason = why;
  console.log(`[sfu] voice LIVE again${why ? `: ${why}` : ""}`);
  try { notify?.(state, currentIncarnation(), reason); } catch { }
}

export const voiceServiceState = () => ({ state, reason, incarnation: currentIncarnation() });

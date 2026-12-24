import { standingLoop } from '../../../shared/anim-modes.js';

export const AIRBORNE_GRACE = 0.04;
export const RUN_SPEED = 2.6;
const MOVE_EPS = 0.05;
export const FADE_PRESS = 0.1;
export const FADE_WALKOFF = 0.5;

export function selectClip({ mantle = false, jumped = false, airborneFor = 0, wantMove = false, speed = 0, posture = null, seat = null, scale = 1 } = {}) {
  speed /= scale > 0 ? scale : 1;
  const seatedClip = seat?.chair ? 'sitchair' : 'sit';
  const clip = mantle ? 'climb'
    : (jumped || airborneFor > AIRBORNE_GRACE) ? 'jump'
      : (wantMove && speed >= MOVE_EPS) ? (speed < RUN_SPEED ? 'walk' : 'run')
        : posture === 'sit' ? seatedClip
          : posture === 'lie' || standingLoop(posture) ? posture
            : 'idle';
  const opts = clip === 'jump' ? (jumped ? { fade: FADE_PRESS } : { fade: FADE_WALKOFF, ease: true }) : undefined;
  return { clip, opts };
}

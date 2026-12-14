export const SWIM_CLIPS = ['swim', 'tread'];

/** True when a water-volume locomotion overlays procedural swimPose() instead of a swim clip or override. */
export function usesSwimPose(locomotion, clip, { limp = false, override = false, onceAnim = false } = {}) {
  return locomotion?.medium === 'water' && locomotion?.body !== 'submarine'
    && !SWIM_CLIPS.includes(clip) && !limp && !override && !onceAnim;
}

/** [bone, x, y, z] Euler radians (order 'YZX') for each bone the stroke moves, at stroke mix `m` (0 tread,
 *  1 swim — the browser eases between them) and time `t` seconds. Never the head: the camera pitch owns it. */
export function swimTargets(m, t) {
  const ph = t * 2 * Math.PI * (0.6 + 0.25 * m);
  const S = 0.5 + 0.5 * Math.sin(ph), K = 0.5 + 0.5 * Math.sin(ph + Math.PI);
  const L = (a, b) => a + (b - a) * m;
  const mixv = (a, b, k) => a + (b - a) * k;
  return [
    ['hips', L(0.08, 0.55), 0, 0],
    ['spine', L(0, 0.1), 0, 0],
    ['neck', L(0, -0.45), 0, 0],
    ['leftUpperArm', 0, L(0.35 * Math.sin(ph), mixv(-0.2, -1.45, S)), L(-0.55, mixv(-0.6, -0.15, S))],
    ['rightUpperArm', 0, L(-0.35 * Math.sin(ph), mixv(0.2, 1.45, S)), L(0.55, mixv(0.6, 0.15, S))],
    ['leftLowerArm', 0, L(-0.5, mixv(-1.2, -0.1, S)), 0],
    ['rightLowerArm', 0, L(0.5, mixv(1.2, 0.1, S)), 0],
    ['leftUpperLeg', L(-0.45 - 0.25 * Math.sin(ph), -0.5 * K), 0, L(0, 0.25 * K)],
    ['rightUpperLeg', L(-0.45 + 0.25 * Math.sin(ph), -0.5 * K), 0, L(0, -0.25 * K)],
    ['leftLowerLeg', L(0.9 + 0.3 * Math.sin(ph), 1.4 * K), 0, 0],
    ['rightLowerLeg', L(0.9 - 0.3 * Math.sin(ph), 1.4 * K), 0, 0],
  ];
}

export function swimPose(time, surface=false){
 const stroke=.5+.5*Math.sin(time*2.5),kick=Math.sin(time*4);
 const pose={};
 for(const [side,sign] of [['left',1],['right',-1]]){
  pose[side+'Shoulder']=[0,0,0];
  pose[side+'UpperArm']=[0,-sign*(.25+.2*stroke),sign*(surface?-.55-.15*stroke:.25+.65*stroke)];
  pose[side+'LowerArm']=[0,-sign*.25,sign*(.25+.55*(1-stroke))];
  pose[side+'Hand']=[0,0,0];
  pose[side+'UpperLeg']=[sign*.18*kick,0,0];
  pose[side+'LowerLeg']=[Math.max(0,-sign*kick)*.2,0,0];
 }
 return pose;
}

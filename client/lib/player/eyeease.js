// eyeease — the point the follow camera looks at, with the pops taken out. A step, a kerb, sitting down, standing up: the body is
// there within one frame, and the camera turned at once but travelled after it, so the view swung (R 12-23: "a huge *bonk*").
// Motion passes through untouched, with no lag. What a frame adds that the motion doesn't explain is taken off the view and given
// back over a quarter second, by a critically damped spring from rest, so it never overshoots (inertialization, Bollo, GDC 2018).
const RATE = 14;          // 1/s: 90% there in 0.28 s
const SLACK = 0.02;       // m a frame may add unexplained
export const FAR = 4;     // m: further is a teleport, and the view goes with it

/** The state of one eye. */
export const makeEyeEase = () => ({ last: null, vel: [0, 0, 0], raw: [0, 0, 0], off: [0, 0, 0], rate: [0, 0, 0] });
/** `p` [x, y, z], where the eye is to be this frame, moved by what is still to be given back. `speed`, `vy`: what the body says it
 *  does, m/s; a slope up to 45° may take the eye up or down as fast as it walks. */
export function easeEye(s, p, dt, { speed = 0, vy = 0 } = {}) {
  if (!s.last || !(dt > 0) || Math.hypot(p[0] - s.last[0], p[1] - s.last[1], p[2] - s.last[2]) > FAR) { Object.assign(s, makeEyeEase(), { last: [...p] }); return p; }
  const d = [0, 1, 2].map((i) => p[i] - s.last[i]);
  const flat = Math.abs(speed) * dt + SLACK, up = (Math.abs(speed) + Math.abs(vy)) * dt + SLACK;
  for (const [axes, may] of [[[0, 2], flat], [[1], up]]) {
    // what of this frame's move is past the nearest it could have gone on by itself: anything from stopping to its own speed
    const past = (v) => { const step = axes.map((i) => v[i] * dt), n = step.reduce((a, x) => a + x * x, 0), k = n ? Math.min(1, Math.max(0, axes.reduce((a, i, q) => a + d[i] * step[q], 0) / n)) : 0; return axes.map((i, q) => d[i] - k * step[q]); };
    const more = past(s.vel), goes = Math.hypot(...more) <= may || Math.hypot(...past(s.raw)) <= may;   // `raw`: or as the last frame went, so a lift that starts at full speed is followed from its second
    axes.forEach((i, q) => { if (!goes) s.off[i] -= more[q]; s.raw[i] = d[i] / dt; s.vel[i] = goes ? s.raw[i] : 0; });
  }
  const e = Math.exp(-RATE * dt);
  for (let i = 0; i < 3; i++) { const j = s.rate[i] + RATE * s.off[i]; s.off[i] = (s.off[i] + j * dt) * e; s.rate[i] = (s.rate[i] - RATE * j * dt) * e; }
  s.last = [...p];
  return p.map((x, i) => x + s.off[i]);
}

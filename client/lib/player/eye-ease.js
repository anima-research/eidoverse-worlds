// eyeease — the point the follow camera looks at, with the pops taken out. A step, a kerb, sitting down, standing up: the body is
// there within one frame, and the camera turned at once but travelled after it, so the view swung.
// Motion passes through untouched, with no lag. What a frame adds that the motion doesn't explain is taken off the view and given
// back over a quarter second, by a critically damped spring from rest, so it never overshoots (inertialization, Bollo, GDC 2018).
const RATE = 14;          // 1/s: 90% there in 0.28 s
const SLACK = 0.02;       // m a frame may add unexplained
export const FAR = 4;     // m: further is a teleport, and the view goes with it

/** The state of one eye. */
export const makeEyeEase = () => ({ last: null, vel: [0, 0, 0], raw: [0, 0, 0], off: [0, 0, 0], rate: [0, 0, 0] });
/** The body was put somewhere (a respawn, /unstuck, a headset taken off): the view goes with it, through no wall. */
export const resetEye = (s) => Object.assign(s, makeEyeEase());
/** `p` [x, y, z], where the eye is to be this frame, moved by what is still to be given back. `speed`, `vy`: what the body says it
 *  does, m/s; a slope up to 45° may take the eye up or down as fast as it walks. `carried`: something else moves it (a ride already
 *  sat in, a flight, a climb onto a ledge, a limp body dragged), however unevenly: nothing of that is a pop. */
export function easeEye(s, p, dt, { speed = 0, vy = 0, carried = false } = {}) {
  if (!p.every(Number.isFinite)) return p;   // a frame's bad number isn't kept
  if (!s.last || Math.hypot(p[0] - s.last[0], p[1] - s.last[1], p[2] - s.last[2]) > FAR) { resetEye(s).last = [...p]; return p; }
  if (!(dt > 0)) return p.map((x, i) => x + s.off[i]);
  const d = [0, 1, 2].map((i) => p[i] - s.last[i]);
  const flat = Math.abs(speed) * dt + SLACK, up = (Math.abs(speed) + Math.abs(vy)) * dt + SLACK;
  for (const [axes, may] of [[[0, 2], flat], [[1], up]]) {
    // what of this frame's move is past the nearest it could have gone on by itself: anything from stopping to its own speed
    const step = axes.map((i) => s.vel[i] * dt), n = step.reduce((a, x) => a + x * x, 0), k = n ? Math.min(1, Math.max(0, axes.reduce((a, i, q) => a + d[i] * step[q], 0) / n)) : 0;
    const more = axes.map((i, q) => d[i] - k * step[q]);
    const goes = carried || Math.hypot(...more) <= may || Math.hypot(...axes.map((i) => d[i] - s.raw[i] * dt)) <= may;   // or just as the last frame went: a lift that starts at full speed is followed from its second
    axes.forEach((i, q) => { if (!goes) s.off[i] -= more[q]; s.raw[i] = d[i] / dt; s.vel[i] = goes ? s.raw[i] : 0; });
  }
  const e = Math.exp(-RATE * dt);
  for (let i = 0; i < 3; i++) { const j = s.rate[i] + RATE * s.off[i]; s.off[i] = (s.off[i] + j * dt) * e; s.rate[i] = (s.rate[i] - RATE * j * dt) * e; }
  s.last = [...p];
  return p.map((x, i) => x + s.off[i]);
}

const REST_S = 1, REST_RATE = 8;   // how long the eye takes to come to rest once the body settles into a pose, and how fast it closes in

/** Where the eye rests while you sit, lie or hold a pose: near the head, and still. An animation keeps the head swaying, and in
 *  first person that is your whole view. */
export const makeEyeRest = () => ({ key: null, at: null, left: 0 });
/** The held spot this frame, in the body's own frame (so a swing or a car still carries you). `key`: what the body is doing, an array
 *  compared item by item; when it changes the eye eases to `live()`, where the head is now, and then holds. `moving`: the head is
 *  really going somewhere (getting on a seat, getting up, falling limp), so the eye goes with it. */
export function restEye(s, key, live, dt, moving = false) {
  if (!s.key || s.key.length !== key.length || key.some((k, i) => k !== s.key[i])) { s.key = key; s.left = REST_S; }
  if (moving) s.left = REST_S;
  if (s.left <= 0) return s.at;
  const p = live();
  if (!p) return (s.at = null);   // no head to look from: the caller's standing eye, never the last body's
  if (!p.every(Number.isFinite)) return s.at;   // a frame's bad number
  const k = moving || !s.at ? 1 : 1 - Math.exp(-REST_RATE * dt);
  s.at = p.map((x, i) => (s.at ? s.at[i] + (x - s.at[i]) * k : x));
  s.left -= dt;
  return s.at;
}

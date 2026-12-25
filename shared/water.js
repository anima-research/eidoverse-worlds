import { MOVER, stepSwim } from './mover.js';
export const MAX_WATER = 4, MAX_AIR = 16, MAX_WAVES = 8;
const finite = (x, d) => Number.isFinite(x) ? x : d;
export function vector(v, fallback = [0, 0, 0]) {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? [...v] : [...fallback];
}
export function waterParams(data = {}) {
  const size = vector(data.size, [200, 200, 200]).map(x => Math.max(.01, Math.min(100000, Math.abs(x))));
  return { center: vector(data.center), size,
    absorption: vector(data.absorption, [.16, .055, .025]).map(x => Math.max(0, x)),
    scatter: vector(data.scatter, [.015, .12, .18]).map(x => Math.max(0, x)),
    speed: Math.max(.1, Math.min(20, finite(data.speed, 2.4))),
    waves: (Array.isArray(data.waves) ? data.waves : []).slice(0, MAX_WAVES).map(w => {
      const dir = vector([w?.direction?.[0], 0, w?.direction?.[1]], [1, 0, 0]);
      const len = Math.hypot(dir[0], dir[2]) || 1;
      return { amplitude: Math.max(0, Math.min(5, finite(w?.amplitude, 0))),
        wavelength: Math.max(.1, finite(w?.wavelength, 10)),
        direction: [dir[0] / len, dir[2] / len], phase: finite(w?.phase, 0) };
    }) };
}
export function waveHeight(water, x, z, time) {
  let height = water.top;
  for (const w of water.waves) {
    const k = Math.PI * 2 / w.wavelength;
    height += w.amplitude * Math.sin(k * (w.direction[0] * x + w.direction[1] * z) - Math.sqrt(9.81 * k) * time + w.phase);
  }
  return height;
}
export function inBox(p, box) {
  const q = box.toLocal ? box.toLocal(p) : p.map((v, i) => v - box.center[i]);
  return q.every((v, i) => Math.abs(v) <= box.size[i] / 2);
}
export const excludes = (b, w) => (!Array.isArray(b.bodies) || b.bodies.includes(w.id)) && !(w.priority > b.priority);
export function mediumAt(p, waters, airs, time = 0) {
  const dry = airs.filter(b => inBox(p, b));
  for (let i = waters.length - 1; i >= 0; --i) {
    const w = waters[i];
    const l = w.toLocal ? w.toLocal(p) : p.map((v, i) => v - w.center[i]);
    if (Math.abs(l[0]) <= w.size[0] / 2 && Math.abs(l[2]) <= w.size[2] / 2 &&
        p[1] >= w.bottom && p[1] <= waveHeight(w, p[0], p[2], time) && !dry.some(b => excludes(b, w))) return w;
  }
  return null;
}
export function swimStep(pos, velocity, input, water, dt, time) {
  const stature = Number.isFinite(input.stature) && input.stature > 0 ? input.stature : 1;
  return stepSwim(vector(pos), vector(velocity), { ...input, direction: vector(input.direction), height: MOVER.body.height * stature },
    { speed: water.speed, factor: input.factor, surfaceAt: (x, z) => waveHeight(water, x, z, time) }, dt);
}

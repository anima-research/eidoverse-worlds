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
export function inZoneShape(p, z) {
  if (!z || !p) return false;
  if (z.global === true) return true;
  const q = z.toLocal ? z.toLocal(p) : p.map((v, i) => v - z.center[i]);
  const shape = z.shape ?? 'box';
  if (shape === 'box') return q.every((v, i) => Math.abs(v) <= z.size[i] / 2);
  if (shape === 'sphere') {
    const r = Number.isFinite(z.radius) ? z.radius : z.size[0] / 2;
    return q[0] * q[0] + q[1] * q[1] + q[2] * q[2] <= r * r;
  }
  if (shape === 'cylinder') {
    const r = Number.isFinite(z.radius) ? z.radius : z.size[0] / 2;
    const h = Number.isFinite(z.height) ? z.height : z.size[1];
    return Math.abs(q[1]) <= h / 2 && q[0] * q[0] + q[2] * q[2] <= r * r;
  }
  if (shape === 'capsule') {
    const r = Number.isFinite(z.radius) ? z.radius : z.size[0] / 2;
    const h = Number.isFinite(z.height) ? z.height : z.size[1];
    const halfSeg = Math.max(0, h / 2 - r);
    const cy = Math.max(-halfSeg, Math.min(halfSeg, q[1]));
    const dy = q[1] - cy;
    return q[0] * q[0] + dy * dy + q[2] * q[2] <= r * r;
  }
  return false;
}
export const excludes = (b, w) => (!Array.isArray(b.bodies) || b.bodies.includes(w.id)) && !(w.priority > b.priority);
export function mediumAt(p, waters, airs, time = 0) {
  const dry = airs.filter(b => inZoneShape(p, b));
  for (let i = waters.length - 1; i >= 0; --i) {
    const w = waters[i];
    if (p[1] < w.bottom || p[1] > waveHeight(w, p[0], p[2], time)) continue;
    const shape = w.shape ?? 'box';
    let inside;
    if (shape === 'box') {
      const l = w.toLocal ? w.toLocal(p) : p.map((v, i) => v - w.center[i]);
      inside = Math.abs(l[0]) <= w.size[0] / 2 && Math.abs(l[2]) <= w.size[2] / 2;
    } else if (shape === 'cylinder') {
      const l = w.zoneToLocal ? w.zoneToLocal(p) : (w.toLocal ? w.toLocal(p) : p.map((v, i) => v - w.center[i]));
      const r = Number.isFinite(w.radius) ? w.radius : w.size[0] / 2;
      inside = l[0] * l[0] + l[2] * l[2] <= r * r;
    } else if (shape === 'sphere') {
      const l = w.zoneToLocal ? w.zoneToLocal(p) : (w.toLocal ? w.toLocal(p) : p.map((v, i) => v - w.center[i]));
      const r = Number.isFinite(w.radius) ? w.radius : w.size[0] / 2;
      inside = l[0] * l[0] + l[1] * l[1] + l[2] * l[2] <= r * r;
    } else if (shape === 'capsule') {
      const l = w.zoneToLocal ? w.zoneToLocal(p) : (w.toLocal ? w.toLocal(p) : p.map((v, i) => v - w.center[i]));
      const r = Number.isFinite(w.radius) ? w.radius : w.size[0] / 2;
      const h = Number.isFinite(w.height) ? w.height : w.size[1];
      const halfSeg = Math.max(0, h / 2 - r);
      const cy = Math.max(-halfSeg, Math.min(halfSeg, l[1]));
      const dy = l[1] - cy;
      inside = l[0] * l[0] + dy * dy + l[2] * l[2] <= r * r;
    } else {
      inside = false;
    }
    if (inside && !dry.some(b => excludes(b, w))) return w;
  }
  return null;
}
export function swimStep(pos, velocity, input, water, dt, time) {
  const stature = Number.isFinite(input.stature) && input.stature > 0 ? input.stature : 1;
  return stepSwim(vector(pos), vector(velocity), { ...input, direction: vector(input.direction), height: MOVER.body.height * stature },
    { speed: water.speed, factor: input.factor, surfaceAt: (x, z) => waveHeight(water, x, z, time) }, dt);
}

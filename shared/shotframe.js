export const SHOT_DIST = [0.5, 30];
export const SHOT_HEIGHT = [0, 30];
export const SHOT_PITCH = [-85, 85];

const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));
const num = (v) => {
  if (typeof v !== 'number' && typeof v !== 'string') return undefined;
  if (typeof v === 'string' && v.trim() === '') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** @returns {{dist?: number, height?: number, pitch?: number}} only the fields
 *  that were given as finite numbers, each clamped to its range. */
export function normalizeShotFrame(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const d = num(raw.dist), h = num(raw.height), p = num(raw.pitch);
  if (d !== undefined) out.dist = clamp(d, SHOT_DIST);
  if (h !== undefined) out.height = clamp(h, SHOT_HEIGHT);
  if (p !== undefined) out.pitch = clamp(p, SHOT_PITCH);
  return out;
}

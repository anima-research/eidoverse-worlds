export const SNAP_DIST = [0.5, 30];
export const SNAP_HEIGHT = [0, 30];
export const SNAP_PITCH = [-85, 85];

const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));
const num = (v) => {
  if (typeof v !== 'number' && typeof v !== 'string') return undefined;
  if (typeof v === 'string' && v.trim() === '') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** @returns {{dist?: number, height?: number, pitch?: number}} only the fields
 *  that were given as finite numbers, each clamped to its range. */
export function normalizeSnapFrame(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const d = num(raw.dist), h = num(raw.height), p = num(raw.pitch);
  if (d !== undefined) out.dist = clamp(d, SNAP_DIST);
  if (h !== undefined) out.height = clamp(h, SNAP_HEIGHT);
  if (p !== undefined) out.pitch = clamp(p, SNAP_PITCH);
  return out;
}

/** A screenshot's quality tier (settings.js TIERS): the renderer draws that tier's post effects, anti-aliasing, shadows and GI
 *  for the one picture and puts its own back after (Unreal's Movie Render Queue game overrides, per render). Else undefined. */
export const SNAP_QUALITY = ['low', 'medium', 'high', 'ultra'];
export const normalizeSnapQuality = (v) => (typeof v === 'string' && SNAP_QUALITY.includes(v) ? v : undefined);

const pct = (v) => (typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v)}%` : '?');
const AA = { off: 'none', smaa: 'SMAA', taa: 'TAA' };
/** The reply's line saying how a browser renderer drew the picture, from its capture's `render` ({quality, own, asked,
 *  backend, glow, ao, ssil, autoExposure, aa, msaa, shadows, gi, world: {glow, ao, ssil, autoExposure, giVolumes}}); '' for none. */
export function snapRenderLine(r) {
  if (!r || typeof r !== 'object') return '';
  const w = r.world && typeof r.world === 'object' ? r.world : {};
  const tier = r.asked ? `Drawn at quality ${r.quality}, which you asked for (this renderer's own is ${r.own}), on ${r.backend === 'webgpu' ? 'WebGPU' : 'WebGL'}.`
    : `Drawn at quality ${r.quality}, this renderer's own, on ${r.backend === 'webgpu' ? 'WebGPU' : 'WebGL'} (ask for another with quality).`;
  const effects = [`Glow ${pct(r.glow)}`, `ambient occlusion ${pct(r.ao)}`, `bounce light (SSIL) ${pct(r.ssil)}`, `auto exposure ${r.autoExposure ? 'on' : 'off'}`,
    `anti-aliasing ${AA[r.aa] ?? r.aa}${r.msaa ? ' with MSAA' : ''}`, `shadows ${r.shadows ? 'on' : 'off'}`, `GI ${r.gi ?? '?'}`];
  const asks = [w.glow && 'glow', w.ao && 'ambient occlusion', w.ssil && 'bounce light', w.autoExposure && 'auto exposure', w.giVolumes > 0 && `GI (${w.giVolumes} volume${w.giVolumes === 1 ? '' : 's'})`].filter(Boolean);
  const unseen = [w.ao && !(r.ao > 0) && 'ambient occlusion', w.ssil && !(r.ssil > 0) && 'bounce light', w.autoExposure && !r.autoExposure && 'auto exposure', w.giVolumes > 0 && r.gi === 'off' && 'GI'].filter(Boolean);
  const and = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
  return `${tier} ${effects.join(', ')}. `
    + (asks.length ? `This world asks for ${and(asks)}.` : 'This world asks for no post effects.')
    + (unseen.length ? ` This quality leaves out ${and(unseen)}.` : '') + (unseen.includes('GI') ? ' GI is off at every quality for now.' : '');
}

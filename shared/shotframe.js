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

/** A screenshot's quality tier (settings.js TIERS): the renderer draws that tier's post effects, anti-aliasing, shadows and GI
 *  for the one picture and puts its own back after (Unreal's Movie Render Queue game overrides, per render). Else undefined. */
export const SHOT_QUALITY = ['low', 'medium', 'high', 'ultra'];
export const normalizeShotQuality = (v) => (typeof v === 'string' && SHOT_QUALITY.includes(v) ? v : undefined);

const PASSES = { ao: 'ambient occlusion', ssil: 'bounce light (SSIL)', ssr: 'screen reflections (SSR)', taa: 'TAA', glow: 'glow', ae: 'auto exposure', smaa: 'SMAA' };
const GI = { none: 'none (no GI volume here)', off: 'off', unsupported: 'not supported here', drawn: 'drawn', unbaked: 'on, but no baked light is shown (none stored near the view, or still loading)' };
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
/** A renderer's note on how it drew a picture (client render/shotlook.js lookInfo), kept to what each field may be: any client may
 *  be a renderer, so nothing it sends reaches an agent's reply unless it is one of the known values. null for no usable note. */
export function cleanRender(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const q = normalizeShotQuality(r.quality), own = normalizeShotQuality(r.own);
  if (!q || !own || !['webgl', 'webgpu'].includes(r.backend) || !Array.isArray(r.passes) || !(typeof r.gi === 'string' && Object.hasOwn(GI, r.gi))) return null;
  const w = r.world && typeof r.world === 'object' ? r.world : {};
  return { quality: q, own, asked: r.asked === true, backend: r.backend,
    passes: [...new Set(r.passes.filter((p) => typeof p === 'string' && Object.hasOwn(PASSES, p)))], postFailed: r.postFailed === true,
    msaa: bool(r.msaa) ?? false, shadows: bool(r.shadows) ?? false, gi: r.gi,
    world: { glow: w.glow === true, ao: w.ao === true, ssil: w.ssil === true, ssr: w.ssr === true, autoExposure: w.autoExposure === true,
      giVolumes: Number.isInteger(w.giVolumes) && w.giVolumes >= 0 && w.giVolumes <= 100000 ? w.giVolumes : 0 } };
}
const and = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
/** The reply's line saying how a browser renderer drew the picture (its note, cleaned); '' for none. */
export function shotRenderLine(raw) {
  const r = cleanRender(raw); if (!r) return '';
  const on = r.backend === 'webgpu' ? 'WebGPU' : 'WebGL', w = r.world;
  const tier = r.asked ? `Drawn at quality ${r.quality}, which you asked for (this renderer's own is ${r.own}), on ${on}.`
    : r.quality !== r.own ? `Drawn at quality ${r.quality}, held for another screenshot at the time (this renderer's own is ${r.own}), on ${on}.`
    : `Drawn at quality ${r.quality}, this renderer's own, on ${on} (ask for another with quality).`;
  const post = r.postFailed ? 'The post effects failed to build, so none were drawn.' : r.passes.length ? `Post effects drawn: ${and(r.passes.map((p) => PASSES[p]))}.` : 'No post effects were drawn.';
  const rest = `MSAA ${r.msaa ? 'on' : 'off'}, shadows ${r.shadows ? 'on' : 'off'}, GI ${GI[r.gi]}.`;
  const asks = [w.glow && 'glow', w.ao && 'ambient occlusion', w.ssil && 'bounce light', w.ssr && 'screen reflections', w.autoExposure && 'auto exposure', w.giVolumes > 0 && `GI (${w.giVolumes} volume${w.giVolumes === 1 ? '' : 's'})`].filter(Boolean);
  const unseen = [w.glow && !r.passes.includes('glow') && 'glow', w.ao && !r.passes.includes('ao') && 'ambient occlusion', w.ssil && !r.passes.includes('ssil') && 'bounce light', w.ssr && !r.passes.includes('ssr') && 'screen reflections',
    w.autoExposure && !r.passes.includes('ae') && 'auto exposure', w.giVolumes > 0 && r.gi !== 'drawn' && 'GI'].filter(Boolean);
  return `${tier} ${post} ${rest} `
    + (asks.length ? `This world asks for ${and(asks)}.` : 'This world asks for no post effects.')
    + (unseen.length ? ` Not in this picture: ${and(unseen)}.` : '') + (unseen.includes('GI') && r.gi === 'off' ? ' GI is off at every quality for now.' : '');
}

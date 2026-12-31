import { negotiate, withLod } from '../../../shared/ktx2.js';

export { LOD_FRACTION, LOD_HYST } from '../../../shared/lod-distance.js';
import { LOD_FRACTION, LOD_HYST } from '../../../shared/lod-distance.js';
/** Under pressure — and on 'eco', where the governor's shed also lands — the edge halves: reduced
 *  tiers come in much closer, but never to arm's length. */
export const PRESSURE_EDGE = 0.5;
/** GPU memory / proto budget at which the policy calls it pressure. */
export const PRESSURE_AT = 0.8;
/** Metres from a placement's ORIGIN inside which it is full detail, on every dial and at every scale: a lod-tier placement
 *  owns no collider, no support surface (models.js), and what is in reach must have them. A long model's far end can still
 *  be in reach while its origin is past this (chooseTier's dist is to the origin). The unscaled radius never came this
 *  close (R ≥ 80m → an eco upgrade edge of 13.5m); a scaled-down placement would — a 0.1× rack at 4m. */
export const LOD_NEAR_MIN = 10;

/** Choose 'full' or 'lod' for a placement given viewer distance, residency radius, quality ('eco'|'balanced'|'full'),
 *  published recipe, GPU pressure, current tier (hysteresis), and uniform scale.
 *  Switch distance scales proportionally with `scale` (clamped at LOD_NEAR_MIN) so screen-space error stays constant. */
export function chooseTier({ dist, radius, quality = 'balanced', recipe = null, pressure = 0, current = null, scale = 1 }) {
  if (!recipe || quality === 'full') return 'full';
  const squeezed = quality === 'eco' || pressure >= PRESSURE_AT;
  const n = Number(scale), s = Number.isFinite(n) && n > 0 ? n : 1;
  const edge = Math.max((radius > 0 ? radius : 80) * LOD_FRACTION * (squeezed ? PRESSURE_EDGE : 1) * s,
    LOD_NEAR_MIN / (1 - LOD_HYST));
  if (current === 'lod') return dist < edge * (1 - LOD_HYST) ? 'full' : 'lod';
  if (current === 'full') return dist > edge * (1 + LOD_HYST) ? 'lod' : 'full';
  return dist > edge ? 'lod' : 'full';
}

/** Read the actual tier of a parsed GLB from the reducer's `asset.extras.{lodOf, recipe}` stamp.
 *  Requires both `lodOf` and an exact match on the running `recipe` so authored models with unrelated `recipe` extras stay 'full'. */
export function tierOf(gltfJson, recipe) {
  const x = gltfJson?.asset?.extras;
  if (!recipe || !x || typeof x !== 'object') return 'full';
  return typeof x.lodOf === 'string' && x.lodOf.length > 0 && x.recipe === recipe ? 'lod' : 'full';
}

/** Resolve the wire URL and effective tier for a load (LOD rides KTX2 negotiation, so incapable clients or missing
 *  key/recipe/non-.glb fall back to 'full' without `lod=`). The realizer keys hysteresis and reporting on this result. */
export function askFor({ libPath, key = null, capable = false, recipe = null, tier = 'full' }) {
  const glb = typeof libPath === 'string' && libPath.endsWith('.glb');
  const k = glb && capable && key ? key : null;
  const url = negotiate(libPath, k);
  if (tier === 'lod' && k && recipe) return { url: withLod(url, recipe), tier: 'lod' };
  return { url, tier: 'full' };
}

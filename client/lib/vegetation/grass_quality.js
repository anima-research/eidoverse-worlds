export const QUALITY_DENSITY = { full: 1, medium: 0.6, low: 0.35, off: 0 };

/** The grass budget: `readQuality()` is the viewer's cap (settings.js grass.density); the governor's session dial
 *  is held here, and the field draws the lower of the two. */
export function makeGrassQuality(readQuality) {
  let shed = 1;
  return {
    /** the resident's chosen level ('full' | 'medium' | 'low' | 'off') */
    get quality() { return readQuality(); },
    /** the governor's session dial, before the cap is applied */
    get shed() { return shed; },
    /** the resident's cap as a density factor */
    get cap() { return QUALITY_DENSITY[readQuality()]; },
    effective() { return Math.min(QUALITY_DENSITY[readQuality()], shed); },
    /** the governor's handle — clamped to [0, 1] */
    shedTo(f) {
      shed = Math.min(1, Math.max(0, Number.isFinite(f) ? f : 1));
      return shed;
    },
  };
}

/** How many of a stroke's `n` instances a density factor keeps. Off (≤0) is
 *  genuinely zero — an InstancedMesh with count 0 draws nothing — while any
 *  positive factor keeps at least one plant so a thinned field never reads
 *  as mowed. */
export function densityCount(n, f) {
  if (f <= 0) return 0;
  return Math.max(1, Math.round(n * Math.min(1, Math.max(0.05, f))));
}

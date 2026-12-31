// Workaround for Chrome on Windows: it exposes createProjectionLayer without granting 'layers', yielding no viewer pose.
// Desktop browsers are forced to classic XRWebGLLayer while standalone headsets keep three's choice.
// Sets three r186's private xr._supportsLayers (no public switch); throws if a three bump renames it.

const original = new WeakMap();   // renderer.xr → the value three computed (does this browser have createProjectionLayer?)

/** A standalone headset's browser, by name: Quest Browser's default UA is desktop mode (X11; Linux x86_64). */
export const standaloneUA = (ua = '') =>
  /OculusBrowser|Quest|Pico|Wolvic/i.test(ua) || (/Android/i.test(ua) && !/Windows|Macintosh|Linux x86/i.test(ua));

/** @param xr renderer.xr; @param webgl the WebGL backend (WebGPU sessions are
 *  projection-only, and left alone); @param standalone a standalone headset (standaloneUA); @param override
 *  ?xrlayer=base|projection, or null.  @returns { layer: 'projection'|'base'|'untouched', why } */
export function chooseXRLayer(xr, { webgl, standalone = false, override = null }) {
  if (!webgl) return { layer: 'untouched', why: 'WebGPU session (projection only)' };
  if (typeof xr?._supportsLayers !== 'boolean') {
    throw new Error(`three's XRManager has no boolean _supportsLayers (got ${typeof xr?._supportsLayers}): the layer can no longer be chosen (xr-layer-choice.js)`);
  }
  if (!original.has(xr)) original.set(xr, xr._supportsLayers);
  const can = original.get(xr);
  let proj, why;
  if (override === 'base') { proj = false; why = '?xrlayer=base'; }
  else if (override === 'projection') { proj = can; why = can ? '?xrlayer=projection' : '?xrlayer=projection, but this browser has no createProjectionLayer'; }
  else {
    proj = can && standalone;
    why = !can ? 'no createProjectionLayer' : standalone ? 'standalone headset' : 'desktop browser';
  }
  xr._supportsLayers = proj;
  return { layer: proj ? 'projection' : 'base', why };
}

/** ?xrlayer= as given, or null for anything else. */
export const layerOverride = (v) => (v === 'base' || v === 'projection' ? v : null);

// Which layer three draws the headset through. A workaround for a Chrome bug: on Windows it exposes createProjectionLayer,
// never grants 'layers', and a projection layer there gets no viewer pose (the spec says one must work without the grant).
// So a desktop browser gets the classic XRWebGLLayer unless 'layers' was granted; a standalone headset keeps three's choice.
// test/client/xr-headset-entry-test.mjs drives every branch.
//
// three r186 has no public switch: it reads the private `_supportsLayers` (XRManager.js) at setSession and per frame,
// so it is set per session here. If a three bump renames it, chooseXRLayer throws rather than quietly doing nothing.

const original = new WeakMap();   // renderer.xr → the value three computed (does this browser have createProjectionLayer?)

/** A standalone headset's browser, by name: Quest Browser's default UA is desktop mode (X11; Linux x86_64). */
export const standaloneUA = (ua = '') =>
  /OculusBrowser|Quest|Pico|Wolvic/i.test(ua) || (/Android/i.test(ua) && !/Windows|Macintosh|Linux x86/i.test(ua));

/** @param xr renderer.xr; @param session the granted XRSession; @param webgl the WebGL backend (WebGPU sessions are
 *  projection-only, and left alone); @param standalone a standalone headset (standaloneUA); @param override
 *  ?xrlayer=base|projection, or null.  @returns { layer: 'projection'|'base'|'untouched', why } */
export function chooseXRLayer(xr, { session, webgl, standalone = false, override = null }) {
  if (!webgl) return { layer: 'untouched', why: 'WebGPU session (projection only)' };
  if (typeof xr?._supportsLayers !== 'boolean') {
    throw new Error(`three's XRManager has no boolean _supportsLayers (got ${typeof xr?._supportsLayers}): the layer can no longer be chosen from the grant (xr-layer-choice.js)`);
  }
  if (!original.has(xr)) original.set(xr, xr._supportsLayers);
  const can = original.get(xr);
  const granted = !!session?.enabledFeatures?.includes?.('layers');
  let proj, why;
  if (override === 'base') { proj = false; why = '?xrlayer=base'; }
  else if (override === 'projection') { proj = can; why = can ? '?xrlayer=projection' : '?xrlayer=projection, but this browser has no createProjectionLayer'; }
  else {
    proj = can && (granted || standalone);
    why = !can ? 'no createProjectionLayer' : granted ? "'layers' granted" : standalone ? 'standalone headset' : "desktop, 'layers' not granted";
  }
  xr._supportsLayers = proj;
  return { layer: proj ? 'projection' : 'base', why };
}

/** ?xrlayer= as given, or null for anything else. */
export const layerOverride = (v) => (v === 'base' || v === 'projection' ? v : null);

// Which layer three draws the headset through: its projection layer only when the session was granted 'layers',
// else the classic XRWebGLLayer. Chrome on Windows exposes createProjectionLayer but never grants 'layers', and a
// projection layer there gets no viewer pose. test/client/xr-headset-entry-test.mjs drives every branch.
//
// three r186 has no public switch: it reads the private `_supportsLayers` (XRManager.js) at setSession and per frame,
// so it is set per session here. If a three bump renames it, chooseXRLayer throws rather than quietly doing nothing.

const original = new WeakMap();   // renderer.xr → the value three computed (does this browser have createProjectionLayer?)

/** @param xr renderer.xr; @param session the granted XRSession; @param webgl the WebGL backend (WebGPU sessions are
 *  projection-only, and left alone); @param override ?xrlayer=base|projection, or null.
 *  @returns { layer: 'projection'|'base'|'untouched', why } */
export function chooseXRLayer(xr, { session, webgl, override = null }) {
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
  else { proj = can && granted; why = granted ? (can ? "'layers' granted" : "'layers' granted, but no createProjectionLayer") : "'layers' not granted"; }
  xr._supportsLayers = proj;
  return { layer: proj ? 'projection' : 'base', why };
}

/** ?xrlayer= as given, or null for anything else. */
export const layerOverride = (v) => (v === 'base' || v === 'projection' ? v : null);

export function decideBackend({ params, backendPref, headsetSeen, webgpuXR }) {
  const xrBoot = params.get('xr') === '1';
  const pref = params.get('webgl') === '1' ? 'webgl' : params.get('webgpu') === '1' ? 'webgpu' : (backendPref || 'auto');
  const xrOnWebGPU = pref !== 'webgl' && !!webgpuXR;
  const forceWebGL = pref === 'webgl'
    || (pref === 'auto' && !!headsetSeen && !webgpuXR)
    || (xrBoot && !xrOnWebGPU);
  return { xrBoot, backendPref: pref, xrOnWebGPU, forceWebGL, installTolerance: xrBoot };
}

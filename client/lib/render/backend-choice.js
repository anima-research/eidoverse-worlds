export function decideBackend({ params, backendPref, headsetSeen, webgpuXR }) {
  const xrBoot = params.get('xr') === '1';
  const pref = params.get('webgl') === '1' ? 'webgl' : params.get('webgpu') === '1' ? 'webgpu' : (backendPref || 'auto');
  // a browser that offers WebGPU in VR (Quest since 156) isn't enough: that path is untested, and three r186 ignores our VR
  // resolution there. Only the address asks for it, not the stored setting, which is about the flat page
  const xrOnWebGPU = pref === 'webgpu' && params.get('webgpu') === '1' && !!webgpuXR;
  const forceWebGL = pref === 'webgl'
    || (pref === 'auto' && !!headsetSeen)
    || (xrBoot && !xrOnWebGPU);
  return { xrBoot, backendPref: pref, xrOnWebGPU, forceWebGL, installTolerance: xrBoot };
}

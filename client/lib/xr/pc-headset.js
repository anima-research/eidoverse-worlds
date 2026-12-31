// Detect whether a VR session runs on a PC GPU (enabling post-processing) vs a standalone headset chip.
// WebXR doesn't expose this, and Quest/Android XR UAs spoof "X11; Linux x86_64", so we check WebGL's
// UNMASKED_RENDERER and default to non-PC when unknown or hidden.
import { standaloneUA } from './xr-layer-choice.js';

const PC_GPU = /nvidia|geforce|quadro|radeon|\bamd\b|\barc\b/i;
const NOT_PC = /tegra|xclipse|adreno|mali|powervr|swiftshader|llvmpipe|basic render/i;   // Xclipse is AMD's design in a phone, Tegra NVIDIA's

/** @returns {{ pc: boolean, why: string }} */
export function pcHeadset({ ua = '', gpu = null } = {}) {
  if (standaloneUA(ua)) return { pc: false, why: 'a standalone headset\'s browser' };
  if (!gpu) return { pc: false, why: 'this browser does not name its graphics card' };
  if (NOT_PC.test(gpu) || !PC_GPU.test(gpu)) return { pc: false, why: `not known as a PC's graphics card: ${String(gpu).slice(0, 80)}` };
  return { pc: true, why: String(gpu).slice(0, 80) };
}
/** The graphics card's name as the browser gives it (Firefox: "…, or similar"), or null. */
export function gpuName(gl) {
  try { const x = gl?.getExtension('WEBGL_debug_renderer_info'); return (gl.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || null); } catch { return null; }
}

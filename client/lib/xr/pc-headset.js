// Is this VR session drawn by a PC's graphics card, or by a headset's own chip? A PC headset gets a world's glow and a
// standalone one stays plain (render/vr-glow.js), as VRChat's Android clients draw no post-processing.
//
// WebXR does not say. Neither does the user agent: Quest Browser asks for sites as "X11; Linux x86_64", and so do Chrome and
// Samsung Internet on Android XR, which are told from a Linux desktop only by a client hint (formFactors "XR") that Firefox
// and Safari lack. What does the drawing is what the question is about, so this asks for it by name (WebGL's
// UNMASKED_RENDERER): the answer is yes only for the makes of card a PC has. A browser that hides or shares a name with none
// of them is not a PC here: the plain picture, never a guess that costs frames in a headset. A Quest plugged into a PC
// (Link, Virtual Desktop, Steam Link) runs the PC's browser on the PC's card, and counts as a PC, which it is.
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

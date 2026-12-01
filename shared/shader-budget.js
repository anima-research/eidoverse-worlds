// shared/shader-budget.js — the per-shader budget's number and the rule for which number is in force. Pure; imports nothing.
//
// On the WebGL backend a shader whose generated source is longer than the budget is never handed to the GL
// (client/lib/render/syncgate.js): on Windows its link runs through FXC, a giant one takes minutes, and a page torn down
// mid-link stalls every tab in the browser until the GPU watchdog kills the GPU process
// (notes: RESEARCH-shader-compile-hang, DESIGN-shader-budget, 2026-11-30).
//
// The budget is KB of generated source per shader stage (vertex and fragment each; 1 KB = 1000 characters). A world's
// owner sets it as @world.capacity.shaderKB, with no ceiling (Rab, 2026-11-30: "it doesn't threaten the server");
// absent, it is SHADER_KB. 256 sits between our largest ordinary lit material (205 KB, measured over every client log
// 11-30) and the smallest sky program that hurt (448 KB).

export const SHADER_KB = 256;

const kbOf = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return Number.isInteger(n) && n >= 1 ? n : null; };

/** The budget in force, in KB, and where it came from.
 *  param: the page's ?shaderkb= (a lab knob; wins); world: @world.capacity.shaderKB; safe: this boot follows a graphics
 *  reset that hit while an over-default shader was compiling, so a raised world number is not used for this visit. */
export function effectiveShaderKB({ param = null, world = null, safe = false } = {}) {
  const p = kbOf(param); if (p != null) return { kb: p, source: 'param' };
  const w = kbOf(world);
  if (w != null && safe && w > SHADER_KB) return { kb: SHADER_KB, source: 'safe', world: w };
  if (w != null) return { kb: w, source: 'world' };
  return { kb: SHADER_KB, source: 'default' };
}

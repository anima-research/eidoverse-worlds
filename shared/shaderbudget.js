// On ANGLE over D3D11 (Chrome on Windows) a shader links through FXC, whose time grows with the inlined, unrolled code:
// a 1.7 MB stage took minutes, and a page torn down mid-link stalls Chrome's shared GPU process.

/** KB of generated source per shader stage (1 KB = 1000 characters) when the world sets none. */
export const SHADER_KB = 256;

const kbOf = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return Number.isInteger(n) && n >= 1 ? n : null; };

/** The budget in force, in KB, and its source: 'param' (the page's ?shaderkb, which wins), 'world'
 *  (@world.capacity.shaderKB), 'safe' (a world number above the default, set aside after a marked graphics reset) or
 *  'default'. */
export function effectiveShaderKB({ param = null, world = null, safe = false } = {}) {
  const p = kbOf(param); if (p != null) return { kb: p, source: 'param' };
  const w = kbOf(world);
  if (w != null && safe && w > SHADER_KB) return { kb: SHADER_KB, source: 'safe', world: w };
  if (w != null) return { kb: w, source: 'world' };
  return { kb: SHADER_KB, source: 'default' };
}

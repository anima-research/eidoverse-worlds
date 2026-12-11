// WebGL 2 sets a sampler's anisotropy when the texture uploads; WebGPU builds its sampler later, at first bind. A level
// written after the load is lost on one backend and wins on the other, so every caller sets it before the upload.
const KEY = 'ew-anisotropy';
export const ANISO_LEVELS = [1, 2, 4, 8, 16];
export const ANISO_DEFAULT = 4;
/** The level saved in this browser: what the Settings dial shows. */
export function storedAnisotropy() {
  let v = NaN;
  try { v = +localStorage.getItem(KEY); } catch { /* site data blocked */ }   // absent and '' read as 0: not a level
  return ANISO_LEVELS.includes(v) ? v : ANISO_DEFAULT;
}
// Read once, when the page boots: a change applies on reload, so the image cache, the model cache and the VRM pool only
// ever hold textures at one level.
let booted = storedAnisotropy();
/** The level this page's textures upload at. */
export const anisotropy = () => booted;
/** Saves a level for the next load; anything that is not a level is ignored. */
export function setAnisotropy(n) {
  if (!ANISO_LEVELS.includes(+n)) return;
  try { localStorage.setItem(KEY, String(+n)); } catch { /* private mode */ }
}
export function __resetForTest() { booted = storedAnisotropy(); }
/** The most a texture may state: "as high as the viewer's dial goes". */
export const ANISO_MAX = ANISO_LEVELS[ANISO_LEVELS.length - 1];
/** A caller's own level, when it stated one: a finite number of at least 1, rounded down (WebGPU's maxAnisotropy is an
 *  integer). Anything else (absent, 0, NaN, a string) is not a statement. */
export const statedAnisotropy = (level) => (Number.isFinite(level) && level >= 1 ? Math.floor(level) : null);
/** The viewer's level, capped by the caller's own and by the renderer's maximum (three's getMaxAnisotropy; 0 without
 *  the extension), and at least 1. The dial is a ceiling, as Godot's anisotropic_filtering_level and Unity's
 *  QualitySettings.anisotropicFiltering are: a caller's level can lower it, never raise it. */
export const textureAnisotropy = (renderer, cap) =>
  Math.max(1, Math.min(anisotropy(), statedAnisotropy(cap) ?? Infinity, renderer?.getMaxAnisotropy?.() ?? ANISO_MAX));

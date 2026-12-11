// WebGL 2 sets a sampler's anisotropy when the texture uploads; WebGPU builds its sampler later, at first bind. A level
// written after the load is lost on one backend and wins on the other, so every caller sets it before the upload.
import { settings, SETTINGS } from '../settings.js';
// The viewer's level is the settings table's textures.anisotropy row (settings.js: a reload row; an old ew-anisotropy is
// read into it once, as every row's old key is)
const ROW = 'textures.anisotropy';
export const ANISO_LEVELS = SETTINGS[ROW].values;
export const ANISO_DEFAULT = SETTINGS[ROW].default;
/** The level saved in this browser: what the Settings dial shows. */
export const storedAnisotropy = () => settings.get(ROW);
// Read once, when the page boots: a change applies on reload, so the image cache, the model cache and the VRM pool only
// ever hold textures at one level.
let booted = storedAnisotropy();
/** The level this page's textures upload at. */
export const anisotropy = () => booted;
/** Saves a level for the next load; anything that is not a level is ignored. */
export function setAnisotropy(n) {
  if (!ANISO_LEVELS.includes(+n)) return;
  settings.set(ROW, +n);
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

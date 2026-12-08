// tonemap: the world's tone curve (environment.tonemapMode, Godot's Environment.tonemap_mode), the owner's look and never
// the viewer's (R 11-02: "the world owner should control *what* lighting, and the user should only control perf/quality").
// Re-homed from the render lab's sky.tonemap (hep/sky-tonemap-v2) into `environment`, beside its exposure. Absent = aces,
// the curve core.js gives every renderer and every world had before the field. sky.js applyWorldEnvironment sets it where
// it sets the exposure, so it follows an edit, a preview, a world change and the construct exactly as exposure does.
// uTonemap tells the in-world quads' inverse (xr/quadcolour.js) which curve to undo, per frame, so panels keep their colour.
// Each name is three's curve (ToneMappingFunctions.js), not Godot's number for number: the registry's docs say how they
// differ. linear is three's LinearToneMapping (exposure, then a clamp), not NoToneMapping: the output pass keeps its
// shape (a framebuffer target, MSAA inside it; core.js), only its curve changes.
import * as THREE from 'three';
import { uniform } from 'three/tsl';
import { COMPONENTS } from '../../../shared/protocol/componentspec.js';

export const TONEMAPS = COMPONENTS.environment.enums.tonemapMode;   // uTonemap's values, in this order
export const TONEMAP_ABSENT = 'aces';
const CURVE = { linear: THREE.LinearToneMapping, reinhard: THREE.ReinhardToneMapping, aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping };
export const uTonemap = uniform(TONEMAPS.indexOf(TONEMAP_ABSENT));

/** Set the renderer's curve from the world's word; absent or unknown draws the absent curve (as an unknown clouds value
 *  draws cumulus: the door refuses one, so only a hand-edited or newer log carries it). Returns the name applied. A change
 *  recompiles three's output pass once (its cache key holds the curve); an unchanged one costs nothing. */
export function setTonemap(renderer, name) {
  const k = TONEMAPS.includes(name) ? name : TONEMAP_ABSENT;
  if (renderer.toneMapping !== CURVE[k]) renderer.toneMapping = CURVE[k];
  uTonemap.value = TONEMAPS.indexOf(k);
  return k;
}

// Godot's white for each curve (environment_storage.cpp environment_get_white, at tonemap_white's default 1), which Screen
// glow normalises by (render/post.js): linear, reinhard and aces 1; agx 16.29, Godot's tonemap_agx_white and exactly three's
// AgX ceiling (2^AgxMaxEv, 2^4.026069, ToneMappingFunctions.js); neutral (not Godot's) 1, where its shoulder ends
const WHITE = { [THREE.AgXToneMapping]: 2 ** 4.026069 };
/** The white Screen glow normalises by under the renderer's curve. */
export const screenWhite = (toneMapping) => WHITE[toneMapping] ?? 1;

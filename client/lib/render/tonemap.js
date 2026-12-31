// World tone-mapping curve (environment.tonemapMode, default 'aces'); world-space UI bypasses it (ui-tonemap-bypass.js).
// Uses Three's LinearToneMapping (not NoToneMapping) for 'linear' so the output pass keeps its framebuffer/MSAA shape.
import * as THREE from 'three';
import { COMPONENTS } from '../../../shared/protocol/component-spec.js';

const TONEMAPS = COMPONENTS.environment.enums.tonemapMode;
const CURVE = { linear: THREE.LinearToneMapping, reinhard: THREE.ReinhardToneMapping, aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping };

/** Set the renderer's curve from the world's word; absent or unknown draws the absent curve (as an unknown clouds value
 *  draws cumulus: the door refuses one, so only a hand-edited or newer log carries it). Returns the name applied. A change
 *  recompiles three's output pass once (its cache key holds the curve); an unchanged one costs nothing. */
export function setTonemap(renderer, name) {
  const k = TONEMAPS.includes(name) ? name : 'aces';
  if (renderer.toneMapping !== CURVE[k]) renderer.toneMapping = CURVE[k];
  return k;
}

// Godot's white for each curve (environment_storage.cpp environment_get_white, at tonemap_white's default 1), which Screen
// glow normalises by (render/post.js): linear, reinhard and aces 1; agx 16.29, Godot's tonemap_agx_white and exactly three's
// AgX ceiling (2^AgxMaxEv, 2^4.026069, ToneMappingFunctions.js); neutral (not Godot's) 1, where its shoulder ends
const WHITE = { [THREE.AgXToneMapping]: 2 ** 4.026069 };
/** The white Screen glow normalises by under the renderer's curve. */
export const screenWhite = (toneMapping) => WHITE[toneMapping] ?? 1;

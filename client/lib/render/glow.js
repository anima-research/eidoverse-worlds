// Godot 4 glow mapped onto three's BloomNode: level k sits at 1/2^(k+1) of screen (BloomNode mips 0..4 = 1/2..1/32),
// weighted by glow_levels[k] * strength^k; three thresholds the half-res copy before blurring (Godot blurs first),
// uses 6..22-tap gaussians (Godot uses 9-tap), and omits Karis firefly weighting.
import { settings } from '../settings.js';
import { COMPONENTS } from '../../../shared/protocol/component-spec.js';
import { Fn, smoothstep, max, min, vec3, vec4, uniform, clamp, mix } from 'three/tsl';

// absent = Godot latest's default for each field (the registry's absentMeans say the same)
export const GLOW_ABSENT = Object.freeze({ enabled: false, intensity: 0.3, strength: 1, bloom: 0, blendMode: 'screen', hdrThreshold: 1, hdrScale: 2, hdrLuminanceCap: 12 });
export const GLOW_LEVELS = Object.freeze([0, 0.8, 0.4, 0.1, 0]);   // Godot latest's glow_levels/1..5 (reserved: fixed)
const BLOOM_FACTORS = [1, 0.8, 0.6, 0.4, 0.2];                       // BloomNode's own per-mip factors at radius 0
const FIELD = { intensity: 'glowIntensity', strength: 'glowStrength', bloom: 'glowBloom', hdrThreshold: 'glowHdrThreshold', hdrScale: 'glowHdrScale', hdrLuminanceCap: 'glowHdrLuminanceCap' };
const RANGES = COMPONENTS.environment.ranges, MODES = COMPONENTS.environment.enums.glowBlendMode;
/** The numbers of an environment that `field` names (ours -> the registry's), each held to its registry range; absent, `absent`'s. */
export const held = (e, field, absent) => Object.fromEntries(Object.entries(field).map(([k, name]) => { const v = e?.[name], r = RANGES[name];
  return [k, typeof v === 'number' && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : absent[k]]; }));
/** The viewer's share of a world's glow, 0..1. */
export const viewerGlow = () => (settings.effective('post.enabled') ? settings.effective('post.glow') / 100 : 0);

/** The world's glow from its environment (null = none). Fields out of the registry's ranges are held to them; an unknown
 *  blend mode draws Screen (the door refuses both: a stale log). */
export const glowOf = (e) => ({ enabled: e?.glowEnabled === true, blendMode: MODES.includes(e?.glowBlendMode) ? e.glowBlendMode : GLOW_ABSENT.blendMode, ...held(e, FIELD, GLOW_ABSENT) });

export const glowUniforms = () => ({ exp: uniform(1), strength: uniform(1), bloom: uniform(0), cap: uniform(12), screen: uniform(1), white: uniform(1) });
/** Godot's numbers into a BloomNode and the uniforms above; `share` is the viewer's part of the world's intensity, 0..1. */
export function tuneGlow(node, u, G, share) {
  node.strength.value = G.intensity * share;
  node.threshold.value = G.hdrThreshold; node.smoothWidth.value = G.hdrScale;
  u.strength.value = G.strength; u.bloom.value = G.bloom; u.cap.value = G.hdrLuminanceCap; u.screen.value = G.blendMode === 'screen' ? 1 : 0;
  node.bloomTintColors.forEach((t, k) => t.setScalar(GLOW_LEVELS[k] * G.strength ** k / BLOOM_FACTORS[k]));
}
/** Godot's first pass (copy.glsl FLAG_GLOW_FIRST_PASS) in place of three's luminance high pass; read at the node's first
 *  frame. `seen(input)` is the scene colour out of the texture it reads. */
export const glowHighPass = (u, seen) => Fn(({ input, threshold, smoothWidth }) => {
  const c = seen(input).mul(u.strength);
  const feedback = max(smoothstep(threshold, threshold.add(smoothWidth), max(c.r, max(c.g, c.b))), u.bloom);
  return vec4(min(c.mul(feedback), vec3(u.cap)), 1);
});
/** The composite, back in scene-linear units (÷ exposure): additive c + g/e; Screen (Godot's, exposed) c + gc/e − c·gc/white,
 *  never below c. WE DIFFER FROM GODOT HERE: its formula assumes the colour is at most white, so a colour above it is pulled
 *  DOWN toward white (an emitter's white-hot core under a full glow went lavender-grey); Screen should only brighten. */
export function glowOver(c, g, u) {
  const gc = clamp(g, 0, u.white);
  return mix(c.add(g.div(u.exp)), max(c, c.add(gc.div(u.exp)).sub(c.mul(gc).div(u.white))), u.screen);
}

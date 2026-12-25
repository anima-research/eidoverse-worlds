// softshadow — shadows by the size of the light (Godot's light_size and light_angular_distance, its PCSS): a shadow is sharp where
// it touches what throws it and wider the further it falls. Percentage-closer soft shadows (Fernando, NVIDIA 2005; Godot's
// scene_forward_lights_inc.glsl): look round the receiver for what is nearer the light, take the penumbra its distance gives,
// and average the shadow map over a disk that wide.
//
// A lamp of radius s, a blocker at depth b and a receiver at depth r: seen from the lamp the penumbra is s (1/b − 1/r) wide each
// way, in tangent units. The sun's: tan(half its angular size) × (r − b), in metres. Never narrower than the fixed filter's
// disk (shadow-filter.js), so a contact is as sharp as any other shadow's and never sharper than the map can hold.
//
// No noise. Godot turns its disk by a random angle at each pixel, which looks like frosted glass here,
// and a pattern fixed to the screen crawls when things move. The disk is a fixed Vogel spiral instead, whose taps fall at even
// steps along any straight edge, each a bilinear compare: TAPS steps from light to dark.
//
// The receiver is taken as a plane through its normal, so a disk on a slope compares each tap with the depth the surface has
// there and needs no bias that grows with the disk.
//
// WebGPU only, as Godot leaves this out of its Compatibility renderer: the search reads the shadow map's depths beside its
// compares, and WebGL 2 reads one texture as one or the other.
import { Fn, If, Loop, abs, float, ivec2, normalWorld, reference, renderGroup, select, sqrt, texture, textureLoad, uniform, vec2, vec3 } from 'three/tsl';
import { renderer } from '../core.js';
import { settings } from '../settings.js';
import { wantLightFeature, holds } from './light-features.js';
import { REACH_TEXELS } from './shadow-filter.js';

export const TAPS = 64, SEARCH = 32, SUN_SEARCH = 20;
/** The search looks as far as a blocker a quarter of the way from the lamp would throw: (1/b − 1/r) r = 3. */
export const NEAREST = 3;
const WIDEST = 0.5;              // and never past this, in tangent units: 27° round the receiver as the lamp sees it
const SUN_REACH = 40, SUN_TILE = 0.12;   // the sun's search: a blocker 40 m up, and at most this share of a cascade's half-width
const GOLDEN = Math.PI * (3 - Math.sqrt(5)), C = Math.cos(GOLDEN), S = Math.sin(GOLDEN);

/** The disk's radius at a receiver, in the lamp's tangent units (the maths of the shader below; render-shadow-test). */
export const penumbra = (size, blocker, receiver) => (blocker >= receiver ? 0 : size * (1 / blocker - 1 / receiver));

// ---- who is soft ----
const asked = new Set();
const sync = () => { for (const k of ['lamp', 'sun']) wantLightFeature(`soft-${k}`, asked.has(k) && settings.get('shadows.soft') && renderer.backend?.isWebGLBackend !== true); };
settings.subscribe('shadows.soft', sync);
/** A light with a size is casting: 'lamp' or 'sun'. The first of a kind puts the soft filter in every lit program. */
export function askSoft(kind) { if (!asked.has(kind)) { asked.add(kind); sync(); } }
/** The sun's angular size, radians (render/active-sun.js). */
export function softenSun(light, angle) { light.shadow.softSize = angle > 0 ? Math.tan(angle / 2) : 0; if (angle > 0) askSoft('sun'); }

const softly = (builder, kind) => builder.renderer.backend?.isWebGPUBackend === true && builder.renderer.reversedDepthBuffer !== true && holds(builder, `soft-${kind}`);
const ref = (k, t, o) => reference(k, t, o).setGroup(renderGroup);

/** body(offset in the unit disk) at each of n points of a Vogel spiral, spread evenly; `dense`: crowded toward the middle, where the
 *  search must not miss a blocker (one it misses inside the penumbra is a hole in the shadow) */
const disk = (n, body, dense = false) => {
  const d = vec2(1, 0).toVar();
  Loop(n, ({ i }) => { const r = float(i).add(0.5).div(n); body(d.mul(dense ? r : sqrt(r))); d.assign(vec2(d.x.mul(C).sub(d.y.mul(S)), d.x.mul(S).add(d.y.mul(C)))); });
};
/** `sharp` for a light with no size, `soft` for one with */
const either = (size, sharp, soft) => { const out = float(1).toVar(); If(size.greaterThan(0), () => { out.assign(soft(size)); }).Else(() => { out.assign(sharp()); }); return out; };

/** The receiver's plane: how much further along a tap's ray than the receiver itself the surface is (k0, k: the two rays on the
 *  normal). A ray that never meets it counts as four times as far. */
const along = (k0, k) => { const c = k0.min(-0.02); return c.div(k.min(c.mul(0.25))); };

/** A lamp's shadow by its size, or null where the program holds no soft shadows. `ray`: lamp to receiver, in the world's axes;
 *  `texel`: one of its map's, in tangent units; `project(ray)` where a ray lands in its map ({z: its depth, …}), `compare(there, z)` and
 *  `inverse(there)`, 1 / the depth stored there (lamp-shadows.js, for a spot and a point lamp alike). `sharp`: the filter with no size. */
export function softLamp(builder, { ray, size, texel, project, compare, inverse }, sharp) {
  if (!softly(builder, 'lamp')) return null;
  return either(size, sharp, () => {
    const zr = ray.length().toVar(), dir = ray.div(zr).toVar(), k0 = dir.dot(normalWorld).toVar();
    const T = select(abs(dir.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0)).cross(dir).normalize().toVar(), B = dir.cross(T).toVar();
    // one texel of slack on the plane: a compare reads the four texels round its tap
    const slack = float(1).sub(texel.mul(sqrt(k0.mul(k0).oneMinus().max(0)).div(k0.negate().max(0.1)).add(1)).min(0.2)).toVar();
    // the point where a tap's ray meets the surface
    const at = (o) => { const w = dir.add(T.mul(o.x)).add(B.mul(o.y)).toVar(); return project(w.mul(zr.mul(along(k0, w.dot(normalWorld))).mul(slack))); };
    const widest = size.mul(NEAREST).div(zr).min(WIDEST).max(texel.mul(REACH_TEXELS)).toVar();
    // the disk's middle, compared before anything is read: three gives a depth texture the sampler its first use asks for
    const c = at(vec2(0, 0)), mid = compare(c, c.z).toVar(), sum = float(0).toVar(), found = float(0).toVar();
    disk(SEARCH, (o) => { const t = at(o.mul(widest)), u = t.z.mul(inverse(t)).sub(1).toVar(); If(u.greaterThan(0), () => { sum.addAssign(u); found.addAssign(1); }); }, true);   // u: receiver / blocker − 1
    const lit = float(1).toVar();
    If(found.greaterThanEqual(SEARCH), () => { lit.assign(0); })   // blocked wherever it looked: full shadow
    .ElseIf(found.greaterThan(0).or(mid.lessThan(1)), () => {   // a blocker thinner than the search's steps is still seen under the middle
      const r = size.mul(sum.div(found.max(1))).div(zr).clamp(texel.mul(REACH_TEXELS), widest).toVar(), s = mid.toVar();
      disk(TAPS, (o) => { const t = at(o.mul(r)); s.addAssign(compare(t, t.z)); });
      lit.assign(s.div(TAPS + 1));
    });
    return lit;
  });
}

/** Does the program being built hold the sun's soft filter? */
export const softSunIn = (builder) => softly(builder, 'sun');
/** One cascade of the sun's atlas (sun-atlas.js): `node` the cascades, `i` which. */
export const softSun = (node, i, sharp) => Fn(({ depthTexture, shadowCoord, shadow, depthLayer }, builder) => {
  const plain = () => sharp({ depthTexture, shadowCoord, shadow, depthLayer });
  if (!softly(builder, 'sun')) return plain();
  const sh = node.shadow, U = (t, f) => uniform(t).setGroup(renderGroup).onRenderUpdate(f);
  return either(ref('softSize', 'float', sh), plain, (size) => {
    // the tile in the atlas's uv (x0, y0, x1, y1, y down); the cascade's width and depth span, m; the light's axes
    const box = U('vec4', () => node.softBox[i]), span = U('vec2', () => node.softSpan[i]);
    const X = U('vec3', () => node.axes[0]), Y = U('vec3', () => node.axes[1]), Z = U('vec3', () => node.axes[2]);
    const N = vec3(normalWorld.dot(X), normalWorld.dot(Y), normalWorld.dot(Z)).toVar(), perM = box.zw.sub(box.xy).div(span.x), px = ref('mapSize', 'vec2', shadow);
    const texel = float(1).div(perM.x.mul(px.x)), slope = N.xy.div(N.z.max(0.1)).toVar(), slack = texel.mul(slope.length().add(1)), zr = shadowCoord.z.mul(span.y);
    const at = (o) => ({ uv: shadowCoord.xy.add(vec2(o.x, o.y.negate()).mul(perM)).clamp(box.xy, box.zw), z: zr.add(o.dot(slope)).sub(slack) });
    const least = texel.mul(REACH_TEXELS), widest = size.mul(SUN_REACH).min(span.x.mul(SUN_TILE / 2)).max(least).toVar();
    const mid = texture(depthTexture, shadowCoord.xy).compare(zr.sub(slack).div(span.y)).toVar();   // first, as a spot's
    const sum = float(0).toVar(), found = float(0).toVar();
    disk(SUN_SEARCH, (o) => { const t = at(o.mul(widest)), gap = t.z.sub(textureLoad(depthTexture, ivec2(t.uv.mul(px)).min(ivec2(px).sub(1))).mul(span.y)).toVar(); If(gap.greaterThan(0), () => { sum.addAssign(gap); found.addAssign(1); }); }, true);
    const lit = float(1).toVar();
    If(found.greaterThanEqual(SUN_SEARCH), () => { lit.assign(0); })   // blocked wherever it looked: full shadow
    .ElseIf(found.greaterThan(0).or(mid.lessThan(1)), () => {   // a blocker thinner than the search's steps is still seen under the middle
      const r = size.mul(sum.div(found.max(1))).clamp(least, widest).toVar(), s = mid.toVar();
      disk(TAPS, (o) => { const t = at(o.mul(r)); s.addAssign(texture(depthTexture, t.uv).compare(t.z.div(span.y))); });
      lit.assign(s.div(TAPS + 1));
    });
    return lit;
  });
});

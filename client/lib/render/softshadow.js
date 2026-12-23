// softshadow — shadows by the size of the light (Godot's light_size and light_angular_distance, its PCSS): a shadow is sharp where
// it touches what throws it and wider the further it falls. Percentage-closer soft shadows (Fernando, NVIDIA 2005; Godot's
// scene_forward_lights_inc.glsl): look round the receiver for what is nearer the light, take the penumbra its distance gives,
// and average the shadow map over a disk that wide.
//
// A lamp of radius s, a blocker at depth b and a receiver at depth r: seen from the lamp the penumbra is s (1/b − 1/r) wide each
// way, in tangent units. The sun's: tan(half its angular size) × (r − b), in metres. Never narrower than the fixed filter's
// disk (shadowfilter.js), so a contact is as sharp as any other shadow's and never sharper than the map can hold.
//
// No noise. Godot turns its disk by a random angle at each pixel; R turned that look down here (12-09, "hashmark/frosted"),
// and a pattern fixed to the screen crawls when things move. The disk is a fixed Vogel spiral instead, whose taps fall at even
// steps along any straight edge, each a bilinear compare: TAPS steps from light to dark.
//
// The receiver is taken as a plane through its normal, so a disk on a slope compares each tap with the depth the surface has
// there and needs no bias that grows with the disk.
//
// WebGPU only, as Godot leaves this out of its Compatibility renderer: the search reads the shadow map's depths beside its
// compares, which on WebGL 2 takes a second texture unit a lamp, and there are 16. A point lamp's cube cannot be read that way
// on WebGPU either (WGSL has no textureLoad for a cube), so its search finds each depth by halving with compares.
import { Fn, If, Loop, abs, cubeTexture, float, int, ivec2, max, normalWorld, reference, renderGroup, select, shadowPositionWorld, sqrt, texture, textureLoad, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { renderer } from '../core.js';
import { settings } from '../settings.js';
import { wantLightFeature, holds } from './lightfeatures.js';
import { REACH_TEXELS } from './shadowfilter.js';

export const TAPS = 64, SEARCH = 32, CUBE_SEARCH = 16, SUN_SEARCH = 20, HALVINGS = 5;
/** The search looks as far as a blocker a quarter of the way from the lamp would throw: (1/b − 1/r) r = 3. */
export const NEAREST = 3;
const WIDEST = 0.5;              // and never past this, in tangent units: 27° round the receiver as the lamp sees it
const SUN_REACH = 40, SUN_TILE = 0.12;   // the sun's search: a blocker 40 m up, and at most this share of a cascade's half-width
const GOLDEN = Math.PI * (3 - Math.sqrt(5)), C = Math.cos(GOLDEN), S = Math.sin(GOLDEN);

/** The disk's radius at a receiver, in the lamp's tangent units (the maths of the shader below; render-shadow-test). */
export const penumbra = (size, blocker, receiver) => (blocker >= receiver ? 0 : size * (1 / blocker - 1 / receiver));

// ---- who is soft ----
const asked = new Set();
const sync = () => { for (const k of ['point', 'spot', 'sun']) wantLightFeature(`soft-${k}`, asked.has(k) && settings.get('shadows.soft') && renderer.backend?.isWebGLBackend !== true); };
settings.subscribe('shadows.soft', sync);
/** A light with a size is casting: 'point', 'spot' or 'sun'. The first of a kind puts the soft filter in every lit program. */
export function askSoft(kind) { if (!asked.has(kind)) { asked.add(kind); sync(); } }
/** The size a casting lamp's slot draws with this frame: its holder's (a body's own lamp has none). */
export const softenSlot = (light, r) => { light.shadow.softSize = r && r.shadows && r.size > 0 ? r.size : 0; };
/** The sun's angular size, radians (render/worldlook.js). */
export function softenSun(light, angle) { light.shadow.softSize = angle > 0 ? Math.tan(angle / 2) : 0; if (angle > 0) askSoft('sun'); }

const softly = (builder, kind) => builder.renderer.backend?.isWebGPUBackend === true && builder.renderer.reversedDepthBuffer !== true && holds(builder, `soft-${kind}`);
/** The filter a soft one is with no size (three's Fn is a proxy that keeps no property of ours). */
export const sharpOf = new WeakMap();
const wraps = (sharp, f) => { sharpOf.set(f, sharp); return f; };
const ref = (k, t, o) => reference(k, t, o).setGroup(renderGroup);

/** body(offset in the unit disk) at each of n points of a Vogel spiral, spread evenly; `dense`: crowded toward the middle, where the
 *  search must not miss a blocker (one it misses inside the penumbra is a hole in the shadow) */
const disk = (n, body, dense = false) => {
  const d = vec2(1, 0).toVar();
  Loop(n, ({ i }) => { const r = float(i).add(0.5).div(n); body(d.mul(dense ? r : sqrt(r))); d.assign(vec2(d.x.mul(C).sub(d.y.mul(S)), d.x.mul(S).add(d.y.mul(C)))); });
};
/** `sharp` for a light with no size, `soft` for one with */
const either = (shadow, sharp, soft) => { const out = float(1).toVar(), size = ref('softSize', 'float', shadow); If(size.greaterThan(0), () => { out.assign(soft(size)); }).Else(() => { out.assign(sharp()); }); return out; };

/** A perspective map's compare depth for a view depth, and 1 / view depth for a stored one. */
const depths = (cam) => { const near = ref('near', 'float', cam), far = ref('far', 'float', cam), a = float(1).div(near), b = float(1).div(far);
  return { toMap: (z) => a.sub(float(1).div(z)).div(a.sub(b)), inverse: (d) => a.sub(d.mul(a.sub(b))) }; };
/** The receiver's plane: how much further along a tap's ray than the receiver itself the surface is (k0, k: the two rays on the
 *  normal). A ray that never meets it counts as four times as far. */
const along = (k0, k) => { const c = k0.min(-0.02); return c.div(k.min(c.mul(0.25))); };

/** A spot's map. `sharp`: the filter it has with no size. */
export const softSpot = (sharp) => wraps(sharp, Fn(({ depthTexture, shadowCoord, shadow, depthLayer }, builder) => {
  const plain = () => sharp({ depthTexture, shadowCoord, shadow, depthLayer }), cam = shadow.camera;
  if (!softly(builder, 'spot')) return plain();
  return either(shadow, plain, (size) => {
    const view = ref('matrixWorldInverse', 'mat4', cam), n = ref('mapSize', 'vec2', shadow).x, half = ref('fov', 'float', cam).mul(Math.PI / 360).tan();
    const D = depths(cam), texel = half.mul(2).div(n);
    const v = view.mul(vec4(shadowPositionWorld.add(normalWorld.mul(ref('normalBias', 'float', shadow))), 1)).xyz.toVar(), N = view.mul(vec4(normalWorld, 0)).xyz.toVar();
    const zr = v.z.negate().max(1e-3).toVar(), ray = v.div(zr).toVar(), k0 = ray.dot(N).toVar(), uv0 = shadowCoord.xy;
    // one texel of slack on the plane: a compare reads the four texels round its tap
    const slack = float(1).sub(texel.mul(N.xy.length().div(k0.negate().max(0.1)).add(1)).min(0.2)).toVar();
    const at = (o) => ({ uv: uv0.add(vec2(o.x, o.y.negate()).div(half.mul(2))).clamp(0, 1), z: zr.mul(along(k0, k0.add(o.dot(N.xy)))).mul(slack) });
    const widest = size.mul(NEAREST).div(zr).min(WIDEST).max(texel.mul(REACH_TEXELS)).toVar();
    // the disk's middle, compared before anything is read: three gives a depth texture the sampler its first use asks for
    const mid = texture(depthTexture, uv0).compare(D.toMap(zr.mul(slack))).toVar();
    const sum = float(0).toVar(), found = float(0).toVar();
    disk(SEARCH, (o) => {
      const t = at(o.mul(widest)), inv = D.inverse(textureLoad(depthTexture, ivec2(t.uv.mul(n)).min(int(n).sub(1)))).toVar(), own = float(1).div(t.z).toVar();
      If(inv.greaterThan(own), () => { sum.addAssign(inv.sub(own)); found.addAssign(1); });
    }, true);
    const lit = float(1).toVar();
    If(found.greaterThanEqual(SEARCH), () => { lit.assign(0); })   // blocked wherever it looked: full shadow
    .ElseIf(found.greaterThan(0).or(mid.lessThan(1)), () => {   // a blocker thinner than the search's steps is still seen under the middle
      const r = size.mul(sum.div(found.max(1))).clamp(texel.mul(REACH_TEXELS), widest).toVar(), s = mid.toVar();
      disk(TAPS, (o) => { const t = at(o.mul(r)); s.addAssign(texture(depthTexture, t.uv).compare(D.toMap(t.z))); });
      lit.assign(s.div(TAPS + 1));
    });
    return lit;
  });
}));

/** A point lamp's cube (pointshadow.js passes `ray`, lamp to receiver, in the world's axes). */
export const softPoint = (sharp) => wraps(sharp, Fn(({ depthTexture, bd3D, dp, shadow, ray }, builder) => {
  const plain = () => sharp({ depthTexture, bd3D, dp, shadow });
  if (!softly(builder, 'point')) return plain();
  return either(shadow, plain, (size) => {
    const D = depths(shadow.camera), n = ref('mapSize', 'vec2', shadow).x, texel = float(2).div(n);
    const zr = ray.length().toVar(), dir = ray.div(zr).toVar(), k0 = dir.dot(normalWorld).toVar();
    const T = select(abs(dir.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0)).cross(dir).normalize().toVar(), B = dir.cross(T).toVar();
    const slack = float(1).sub(texel.mul(sqrt(k0.mul(k0).oneMinus().max(0)).div(k0.negate().max(0.1)).add(1)).min(0.2)).toVar();
    // the point where a tap's ray meets the surface: its largest coordinate is the depth its cube face stores
    const at = (o) => { const w = dir.add(T.mul(o.x)).add(B.mul(o.y)).toVar(), p = w.mul(zr.mul(along(k0, w.dot(normalWorld))).mul(slack)), a = abs(p); return { w, z: max(a.x, max(a.y, a.z)).toVar() }; };
    const read = (w, z) => cubeTexture(depthTexture, w).compare(D.toMap(z));
    const widest = size.mul(NEAREST).div(zr).min(WIDEST).max(texel.mul(REACH_TEXELS)).toVar();
    const mid = read(dir, at(vec2(0, 0)).z).toVar(), sum = float(0).toVar(), found = float(0).toVar();
    disk(CUBE_SEARCH, (o) => {
      const t = at(o.mul(widest));
      If(read(t.w, t.z).lessThan(0.5), () => {
        // the blocker is at depth z / (1 + u), u = NEAREST q²: halve q, finer near the receiver where a step shows
        const lo = float(0).toVar(), hi = float(1).toVar();
        Loop(HALVINGS, () => { const q = lo.add(hi).mul(0.5).toVar(); If(read(t.w, t.z.div(q.mul(q).mul(NEAREST).add(1))).lessThan(0.5), () => { lo.assign(q); }).Else(() => { hi.assign(q); }); });
        const q = lo.add(hi).mul(0.5); sum.addAssign(q.mul(q).mul(NEAREST)); found.addAssign(1);
      });
    }, true);
    const lit = float(1).toVar();
    If(found.greaterThanEqual(CUBE_SEARCH), () => { lit.assign(0); })   // blocked wherever it looked: full shadow
    .ElseIf(found.greaterThan(0).or(mid.lessThan(1)), () => {   // a blocker thinner than the search's steps is still seen under the middle
      const r = size.mul(sum.div(found.max(1))).div(zr).clamp(texel.mul(REACH_TEXELS), widest).toVar(), s = mid.toVar();
      disk(TAPS, (o) => { const t = at(o.mul(r)); s.addAssign(read(t.w, t.z)); });
      lit.assign(s.div(TAPS + 1));
    });
    return lit;
  });
}));

/** One cascade of the sun's atlas (sunatlas.js): `node` the cascades, `i` which. */
export const softSun = (node, i, sharp) => Fn(({ depthTexture, shadowCoord, shadow, depthLayer }, builder) => {
  const plain = () => sharp({ depthTexture, shadowCoord, shadow, depthLayer });
  if (!softly(builder, 'sun')) return plain();
  const sh = node.shadow, U = (t, f) => uniform(t).setGroup(renderGroup).onRenderUpdate(f);
  return either(sh, plain, (size) => {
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

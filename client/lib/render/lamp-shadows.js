// lampshadows — the maps of every shadowed lamp, in ONE depth texture, read by the lamps' loop (cluster-lights.js).
//
// A material may read 16 textures, so a texture for each lamp would let two cast at once on most cards, and one more or fewer
// would make every program again. Here a lamp's shadow is a few numbers in the lamps' table: which square of the texture, and how the map was drawn. How many
// cast changes no program and no texture count.
//
// The shape is Godot's (one positional shadow atlas for omni and spot lights, read inside its clustered loop) and Unity URP's (the
// additional lights' atlas, a point light six squares of it). What differs is that the squares are layers of a depth array, one a
// lamp, so a lamp's map is cleared by its own render pass while the still ones beside it stay as they are (shadow-cache.js); in one
// flat texture a pass clears all of it or nothing. three r186 renders into a layer (setRenderTarget) and samples one (.depth);
// its own TileShadowNode is a sun's, and draws every layer every time.
//
// A spot is one square; a point lamp's cube is six of a third each way. Every face is drawn a little wider than it is read (GUARD
// texels a side), so the filter never needs a neighbour's.
import { Mesh, NodeMaterial, OrthographicCamera, PerspectiveCamera, PlaneGeometry, Quaternion, RenderTarget, DepthTexture, RedFormat, LinearFilter, NearestFilter, LessEqualCompare, AlwaysDepth, NoBlending, Compatibility, Scene, Matrix4, Vector3, Frustum, Sphere } from 'three/webgpu';
import { Fn, If, abs, cross, float, int, ivec2, max, mix, normalWorld, positionGeometry, positionWorld, screenCoordinate, select, texture, textureLoad, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { taps5, slopeTo, REACH_TEXELS, FOOTPRINT_TEXELS } from './shadow-filter.js';
import { softLamp } from './soft-shadow.js';
import { castsInto, sunShows } from './layers.js';
import { layersOf } from './shadow-places.js';

export const NEAR = 0.03, GUARD = FOOTPRINT_TEXELS;
/** How many texels across one drawn face of a place is: a spot's whole square, or a third of it. */
export const faceTexels = (size, place, spot) => Math.floor(size * place.side / (spot ? 1 : 3));
/** What a drawn face spans, as the tangent of half its angle: the lamp's own, and the guard round it. */
export const faceTan = (angle, n) => (angle > 0 ? Math.tan(Math.min(angle, 1.5)) : 1) * n / (n - 2 * GUARD);

// the cube's faces: which way each looks, and its up; right is forward × up (project() below is their inverse)
const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map((f) => { const F = new Vector3(...f), up = f[1] ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0), right = new Vector3().crossVectors(F, up);
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(right, up, F.clone().negate())); });

export function makeLampShadows() {
  const depth = new DepthTexture(1, 1, undefined, undefined, undefined, undefined, LinearFilter, LinearFilter, undefined, undefined, 2);
  depth.name = 'LampShadowDepth'; depth.compareFunction = LessEqualCompare; depth.isArrayTexture = true;
  const target = new RenderTarget(1, 1, { depth: 2, format: RedFormat, useArrayDepthTexture: true, minFilter: NearestFilter, magFilter: NearestFilter });   // three wants a colour beside a depth: the smallest there is
  target.texture.name = 'LampShadow'; target.depthTexture = depth;
  const S = { size: 1, layers: 2, drawn: 0, staticFaces: 0, dynamicFaces: 0, copies: 0, made: 0 };
  // Cached static depth array (Unity HDRP "mixed cached shadows" shape): allocated lazily on the first lamp that
  // separates static and dynamic casters, and resized/shrunk alongside `target`.
  let staticDepth = null, staticTarget = null, staticSize = 0, staticLayers = 0;
  let copyScene = null, copyLayer = null;
  // Whoever has bound the texture must bind it again once it has been made again. three looks at every texture of an object only when it
  // sees something about the object change, so its watchers are told to look at each object as if for the first time
  const watchers = new Set(), seen = new WeakSet();
  const watch = (o) => { if (o && !seen.has(o)) { seen.add(o); watchers.add(new WeakRef(o)); } };
  let ready = false;
  /** Before a program that reads the texture is built: it exists, and it is an array. */
  function prepare(renderer) { if (ready) return; ready = true; if (!renderer.hasCompatibility?.(Compatibility.TEXTURE_COMPARE)) depth.minFilter = depth.magFilter = NearestFilter; renderer._textures.updateRenderTarget(target); }
  function ensureStatic(renderer) {
    if (!staticTarget) {
      staticDepth = new DepthTexture(S.size, S.size, undefined, undefined, undefined, undefined, NearestFilter, NearestFilter, undefined, undefined, S.layers);
      staticDepth.name = 'LampShadowStaticDepth'; staticDepth.isArrayTexture = true;
      staticTarget = new RenderTarget(S.size, S.size, { depth: S.layers, format: RedFormat, useArrayDepthTexture: true, minFilter: NearestFilter, magFilter: NearestFilter });
      staticTarget.texture.name = 'LampShadowStatic'; staticTarget.depthTexture = staticDepth;
      staticSize = S.size; staticLayers = S.layers;
      renderer._textures?.updateRenderTarget?.(staticTarget);
      return;
    }
    if (staticSize !== S.size || staticLayers !== S.layers) {
      staticSize = S.size; staticLayers = S.layers;
      staticTarget.setSize(S.size, S.size, S.layers);
      renderer._textures?.updateRenderTarget?.(staticTarget);
    }
  }
  /** Make the texture for these places (shadow-places.js placesFor) at `size` texels a layer. Every map in it is gone. */
  function resize(renderer, size, room) {
    const layers = room.near ? layersOf(room) : 2, px = room.near ? size : 1; if (px === S.size && layers === S.layers) return false;
    S.size = px; S.layers = layers; S.made++;
    target.setSize(px, px, layers); ready = true; renderer._textures.updateRenderTarget(target);
    if (staticTarget) ensureStatic(renderer);
    for (const w of watchers) { const o = w.deref(); if (o) o.renderObjects = new WeakMap(); else watchers.delete(w); }
    return true;
  }

  // ---- drawing ----
  const cam = new PerspectiveCamera(), wipe = new Scene(), flat = new OrthographicCamera();
  const _faceF = new Frustum(), _faceM = new Matrix4(), _faceS = new Sphere();
  let material = null, mask = 0xFFFFFFFF, filterMode = 0, filterDyn = null, shows = sunShows;   // filterMode: 0 all, 1 all but filterDyn, 2 filterDyn only; shows: how much of a thing this lamp's map has
  function build() {   // as three's own shadow material (ShadowBaseNode): warm-queue.js warms programs for this very state
    material = new NodeMaterial(); material.name = 'ShadowMaterial'; material.colorNode = vec4(0, 0, 0, 1); material.isShadowPassMaterial = true; material.blending = NoBlending; material.fog = false;
    // a smaller square of a layer cannot be cleared by its pass: it is wiped to the far plane by a sheet across it
    const m = new NodeMaterial(); m.name = 'shadow wipe'; m.vertexNode = vec4(positionGeometry.xy.mul(2), 1, 1); m.colorNode = vec4(0, 0, 0, 1); m.depthFunc = AlwaysDepth; m.blending = NoBlending; m.fog = false; m.lights = false;
    const sheet = new Mesh(new PlaneGeometry(1, 1), m); sheet.frustumCulled = false; wipe.add(sheet);
  }
  function buildCopy() {
    copyScene = new Scene(); copyLayer = uniform(0);
    // Copies cached static depth texels from staticDepth[layer] into the active viewport of target[layer].
    // Works identically on WebGPU and WebGL2 (TextureNode.setupUV flips Y for textureLoad to match screenCoordinate)
    // and supports both full near layers and far sub-squares without clobbering sibling far lamps.
    const cm = new NodeMaterial(); cm.name = 'shadow static copy';
    cm.vertexNode = vec4(positionGeometry.xy.mul(2), 1, 1);
    cm.colorNode = vec4(0, 0, 0, 1);
    cm.depthNode = Fn((_i, builder) => { watch(builder.observer); return textureLoad(staticDepth, ivec2(screenCoordinate.xy)).depth(int(copyLayer)); })();
    cm.depthFunc = AlwaysDepth; cm.depthWrite = true; cm.blending = NoBlending; cm.fog = false; cm.lights = false;
    const sheet = new Mesh(new PlaneGeometry(1, 1), cm); sheet.frustumCulled = false; copyScene.userData.layer = copyLayer; copyScene.add(sheet);
  }
  function drawObject(renderer, object, scene, camera, geometry, mat, group, lightsNode, clip, pass) {
    if (filterMode === 1 && filterDyn.has(object)) return;
    if (filterMode === 2 && !filterDyn.has(object)) return;
    const as = shows(object); if (!(as > 0) || !castsInto(object, mask)) return;
    const u = object.userData, own = u.shadowFade; if (as !== (own ?? 1)) u.shadowFade = as;   // the shader reads it there (materials.js)
    object.onBeforeShadow(renderer, object, camera, camera, geometry, scene.overrideMaterial, group);
    renderer.renderObject(object, scene, camera, geometry, mat, group, lightsNode, clip, pass);
    object.onAfterShadow(renderer, object, camera, camera, geometry, scene.overrideMaterial, group);
    if (u.shadowFade !== own) u.shadowFade = own;
  }
  function faceSeesAny(c, bounds) {
    if (!bounds || !bounds.length) return false;
    c.matrixWorldInverse.copy(c.matrixWorld).invert();
    _faceF.setFromProjectionMatrix(_faceM.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse), c.coordinateSystem, c.reversedDepth);
    for (let i = 0; i < bounds.length; i += 4) {
      const r = bounds[i + 3];
      if (!Number.isFinite(r)) return true;
      _faceS.center.set(bounds[i], bounds[i + 1], bounds[i + 2]); _faceS.radius = r;
      if (_faceF.intersectsSphere(_faceS)) return true;
    }
    return false;
  }
  function renderQuad(renderer, rt, quadScene, x0, y0, side) {
    rt.viewport.set(x0, y0, S.size * side, S.size * side); renderer.autoClear = false;
    const f = renderer.getRenderObjectFunction(); renderer.setRenderObjectFunction(null);
    renderer.render(quadScene, flat);
    renderer.setRenderObjectFunction(f);
  }
  function renderFaces(renderer, scene, rt, p, w, spot, n, x0, y0, clear, bounds, isDyn) {
    renderer.setRenderTarget(rt, p.layer);
    if (clear && p.side < 1) renderQuad(renderer, rt, wipe, x0, y0, p.side);
    for (let f = 0; f < (spot ? 1 : 6); f++) {
      cam.quaternion.copy(spot ? w.q : FACES[f]); cam.updateMatrixWorld(true);
      if (bounds && !spot && !faceSeesAny(cam, bounds)) continue;
      rt.viewport.set(x0 + (f % 3) * n, y0 + Math.floor(f / 3) * n, n, n);
      renderer.autoClear = clear && p.side === 1 && f === 0;   // the first face's pass clears the layer
      renderer.render(scene, cam); S.drawn++;
      if (isDyn) S.dynamicFaces++; else S.staticFaces++;
    }
  }
  /** Draw the maps of `places`, each as its `want` says ({pos, q, angle: 0 for a point lamp, far, mask, bias, normalBias}), and note on it how it was drawn. `view` lends its layers, as in three. */
  function draw(renderer, scene, view, places) {
    if (!places.length) return;
    if (!material) build();
    const was = { target: renderer.getRenderTarget(), face: renderer.getActiveCubeFace(), mip: renderer.getActiveMipmapLevel(), fn: renderer.getRenderObjectFunction(), mrt: renderer.getMRT(), clear: renderer.autoClear, xr: renderer.xr.enabled,
      bg: scene.background, bgNode: scene.backgroundNode, over: scene.overrideMaterial, name: scene.name, auto: scene.matrixWorldAutoUpdate };
    renderer.setMRT(null); renderer.xr.enabled = false;   // the lamp's view, not the head's (xr/xr-shadow.js)
    scene.background = scene.backgroundNode = null; scene.overrideMaterial = material; scene.name = 'Lamp shadows'; scene.matrixWorldAutoUpdate = false;   // the frame has just updated them
    renderer.setRenderObjectFunction((...a) => drawObject(renderer, ...a)); cam.layers.mask = view.layers.mask;
    try {
      for (const p of places) {
        const w = p.want, spot = w.angle > 0, n = faceTexels(S.size, p, spot), tan = faceTan(w.angle, n), x0 = Math.round(p.at[0] * S.size), y0 = Math.round(p.at[1] * S.size);
        const mode = p.cache?.mode ?? 'full';
        mask = w.mask; filterDyn = p.cache?.dynSet ?? null; shows = p.cache?.shows ?? sunShows;
        cam.fov = Math.atan(tan) * 360 / Math.PI; cam.aspect = 1; cam.near = NEAR; cam.far = w.far; cam.position.copy(w.pos); cam.updateProjectionMatrix();
        if (mode === 'full') {
          filterMode = 0;
          renderFaces(renderer, scene, target, p, w, spot, n, x0, y0, true, null, false);
        } else if (mode === 'add' && !p.cache.staticCached) {   // nothing moves in it: what is kept is the map itself
          filterMode = 2; filterDyn = p.cache.todo;
          renderFaces(renderer, scene, target, p, w, spot, n, x0, y0, false, p.cache.todoBounds, false);
        } else {
          ensureStatic(renderer);
          if (!copyScene) buildCopy();
          if (mode === 'static+dynamic') {
            filterMode = 1;
            renderFaces(renderer, scene, staticTarget, p, w, spot, n, x0, y0, true, null, false);
          } else if (mode === 'add') {
            filterMode = 2; filterDyn = p.cache.todo;
            renderFaces(renderer, scene, staticTarget, p, w, spot, n, x0, y0, false, p.cache.todoBounds, false);
            filterDyn = p.cache.dynSet;
          }
          // Restore static depth into live target (1 quad covers the whole near layer or far sub-square)
          renderer.setRenderTarget(target, p.layer);
          copyLayer.value = p.layer;
          renderQuad(renderer, target, copyScene, x0, y0, p.side); S.copies++;
          if (filterDyn && filterDyn.size > 0) {
            filterMode = 2;
            renderFaces(renderer, scene, target, p, w, spot, n, x0, y0, false, p.cache.dynBounds, true);
          }
        }
        const d = p.drawn ??= { pos: new Vector3(), q: new Quaternion() };
        d.pos.copy(w.pos); if (spot) d.q.copy(w.q); else d.q.identity(); d.spot = spot; d.far = w.far; d.tan = tan; d.n = n; d.x = x0; d.y = y0; d.layer = p.layer; d.bias = w.bias; d.normalBias = w.normalBias; d.px = S.size;
      }
    } finally {
      filterMode = 0; filterDyn = null; shows = sunShows;
      target.viewport.set(0, 0, S.size, S.size);
      if (staticTarget) staticTarget.viewport.set(0, 0, S.size, S.size);
      scene.background = was.bg; scene.backgroundNode = was.bgNode; scene.overrideMaterial = was.over; scene.name = was.name; scene.matrixWorldAutoUpdate = was.auto;
      renderer.setRenderTarget(was.target, was.face, was.mip); renderer.setRenderObjectFunction(was.fn); renderer.setMRT(was.mrt); renderer.autoClear = was.clear; renderer.xr.enabled = was.xr;
    }
  }

  // ---- reading: five rows of the lamps' table from ROW on, a column a lamp ----
  /** Fill a lamp's column: `put(row, channel, value)`. `d`: how its map was drawn, or null for a lamp that throws no shadow. */
  function write(put, d, strength, size) {
    if (!d || !(strength > 0)) { put(0, 0, 0); return; }
    put(0, 0, d.layer + 1); put(0, 1, strength); put(0, 2, d.bias); put(0, 3, d.normalBias);
    put(1, 0, d.x); put(1, 1, d.y); put(1, 2, d.n); put(1, 3, d.px);
    put(2, 0, d.far); put(2, 1, d.tan); put(2, 2, size); put(2, 3, d.spot ? 1 : 0);
    put(3, 0, d.q.x); put(3, 1, d.q.y); put(3, 2, d.q.z); put(3, 3, d.q.w);
    put(4, 0, d.pos.x); put(4, 1, d.pos.y); put(4, 2, d.pos.z);
  }
  /** Where a ray from the lamp lands: its depth, and its texel in the layer (y down). `q`: a spot's turn; `sq`: the corner of the lamp's square and a face's
   *  texels; `tan`: half a face's width, a metre off. One function of the shader, called at every tap: written out at each, it was most of the lit
   *  shader of a world with soft lamps (the Wake: 480 ms to write one, 190 without). */
  const landsAt = Fn(([v, q, spot, sq, tan]) => {
    const l = v.toVar(), z = float(0).toVar(), xy = vec2(0, 0).toVar(), corner = sq.xy.toVar(), n = sq.z;
    If(spot.greaterThan(0.5), () => { l.assign(v.add(cross(q.xyz, cross(q.xyz, v).sub(v.mul(q.w))).mul(2))); z.assign(l.z.negate()); xy.assign(l.xy); })
    .Else(() => {
      const m = abs(l).toVar(), face = float(0).toVar(), s = float(1).toVar();
      If(m.x.greaterThanEqual(m.y).and(m.x.greaterThanEqual(m.z)), () => { s.assign(select(l.x.lessThan(0), -1, 1)); z.assign(m.x); xy.assign(vec2(l.z.mul(s), l.y)); })
      .ElseIf(m.y.greaterThanEqual(m.z), () => { s.assign(select(l.y.lessThan(0), -1, 1)); z.assign(m.y); xy.assign(vec2(l.x.mul(s), l.z)); face.assign(2); })
      .Else(() => { s.assign(select(l.z.lessThan(0), -1, 1)); z.assign(m.z); xy.assign(vec2(l.x.mul(s).negate(), l.y)); face.assign(4); });
      face.addAssign(select(s.lessThan(0), 1, 0)); corner.addAssign(vec2(face.mod(3), face.div(3).floor()).mul(n));
    });
    z.assign(max(z, NEAR));   // a ray past a spot's square (a soft shadow's disk, a cone over 86°) reads the square's own edge, never the next lamp's
    return vec3(z, corner.add(vec2(xy.x, xy.y.negate()).div(z.mul(tan)).mul(0.5).add(0.5).mul(n).clamp(GUARD, n.sub(GUARD))));
  }, { name: 'ewLampTexel', type: 'vec3', inputs: [{ name: 'v', type: 'vec3' }, { name: 'q', type: 'vec4' }, { name: 'spot', type: 'float' }, { name: 'sq', type: 'vec3' }, { name: 'tan', type: 'float' }] });
  /** How much of its light the lamp of column `col` gives the surface being lit: 1 unshadowed. */
  const shade = (tex, col, row) => Fn((_i, builder) => {
    const at = (r) => textureLoad(tex, ivec2(col, row + r)), a = at(0).toVar(), out = float(1).toVar();
    If(a.x.greaterThan(0.5), () => {
      const sq = at(1).toVar(), c = at(2).toVar(), q = at(3).toVar(), layer = int(a.x.sub(0.5)), n = sq.z, tan = c.y, spot = c.w.greaterThan(0.5);
      const here = builder.material.receivedShadowPositionNode ?? builder.context.shadowPositionWorld ?? positionWorld;
      const ray = here.add(normalWorld.mul(a.w)).sub(at(4).xyz).toVar();
      const toMap = (z) => float(1 / NEAR).sub(float(1).div(z)).div(float(1 / NEAR).sub(float(1).div(c.x))), inverse = (d) => float(1 / NEAR).sub(d.mul(float(1 / NEAR).sub(float(1).div(c.x))));
      const project = (v) => { const r = landsAt(v, q, spot.select(1, 0), sq.xyz, tan).toVar(); return { z: r.x, at: r.yz }; };
      const compare = (t, d) => texture(depth, t.div(sq.w)).depth(layer).compare(d);
      const plain = () => {
        const p = project(ray), slope = slopeTo(ray.normalize().negate());
        const d = toMap(p.z.mul(float(1).sub(slope.mul(2 * REACH_TEXELS).mul(tan).div(n)))).add(a.z).min(1).toVar();   // pulled toward the lamp by the filter's reach on the slope: a texel spans 2 z tan / n
        let sum = float(0); for (const [w, x, y] of taps5(p.at, float)) sum = sum.add(w.mul(compare(vec2(x, y), d)));
        return sum.div(144);
      };
      const soft = softLamp(builder, { ray, size: c.z, texel: tan.mul(2).div(n), project, compare: (p, z) => compare(p.at, toMap(z).min(1)),
        inverse: (p) => inverse(textureLoad(depth, ivec2(p.at)).depth(layer)) }, plain);
      out.assign(mix(1, soft ?? plain(), a.y));
    });
    return out;
  })();
  return { prepare, resize, draw, write, shade, watch, rows: 5, target, depth,
    state: () => ({ px: S.size, layers: S.layers, mb: +(S.size * S.size * S.layers * 5 / 2 ** 20).toFixed(1),
      staticMb: staticTarget ? +(staticSize * staticSize * staticLayers * 5 / 2 ** 20).toFixed(1) : 0,
      faces: S.drawn, staticFaces: S.staticFaces, dynamicFaces: S.dynamicFaces, copies: S.copies, made: S.made }) };
}

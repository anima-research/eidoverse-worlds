// The sun's cascades in ONE atlas, as Godot draws them (light_storage.cpp: a directional light's splits are tiles of the
// directional shadow atlas): one sampler for every cascade, where three r186's CSMShadowNode spends one per cascade.
// Shaped on three r186's own SunShadowNode (examples/jsm/lights), which does the same for its fixed 2-cascade SunLight;
// this one is a ShadowNode on a DirectionalLight's own shadow, with Godot's splits, blends and biases:
//   splits  PSSM, split k ends at near + split_k × (max − near) (renderer_scene_cull.cpp), max 100 m
//   fit     each cascade a bounding sphere of its slice of the view frustum (rotation-invariant), its centre snapped to its
//           texel grid in light space (Valient, "Stable Cascaded Shadow Maps", ShaderX6): a still world stays still
//           while the view strafes or turns
//   blend   DirectionalLight3D.directional_shadow_blend_splits: the last 10% of each split's distance mixes into the
//           next (scene_forward_clustered.glsl pssm_blend), and the far end fades out from fade_start 0.8 of the max
//           (the same shader's fade_from / fade_to): no hard line where a cascade or the shadow ends
//   kernel  with blend_splits Godot keeps the PCF kernel at its full texel count in every split (blur_factor term 1,
//           scene_forward_clustered.glsl:2570): shadow-filter.js's 5×5 in texels of the atlas, the same in every tile
//   bias    normal bias in each cascade's own texels (light_storage.cpp normal_bias × shadow_texel_size), depth bias
//           shadow_bias / 100 × (diameter + pancake) × the disk, over the tile's depth span
// shadow.mapSize is the atlas (shadows.sunResolution); a cascade's tile is half of it each way, as Godot's quadrants.
import { Compatibility, DepthTexture, GreaterEqualCompare, LessEqualCompare, LinearFilter, NearestFilter,
  RedFormat, ShadowNode, OrthographicCamera, Matrix4, Vector2, Vector3, Vector4, WebGPUCoordinateSystem } from 'three/webgpu';
import { FOOTPRINT_TEXELS } from './shadow-filter.js';
import { softSun, softSunIn } from './soft-shadow.js';
import { Fn, If, Loop, abs, all, float, mix, normalWorld, positionView, reference, renderGroup, select, shadowPositionWorld, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl';

const SPLITS = [0.1, 0.2, 0.5];          // Light3D directional_shadow_split_1..3
export const BLEND = 0.1;                         // pssm_blend: smoothstep(split − 0.1 split, split)
const FADE_START = 0.8;                    // DirectionalLight3D directional_shadow_fade_start
const DEPTH_BIAS = 0.1, PANCAKE = 20;             // shadow_bias, directional_shadow_pancake_size defaults
const DISK = 2;                                   // Godot's soft shadow filter at its default, Soft Low: a disk of 2 texels

const _m = new Matrix4(), _dir = new Vector3(), _up = new Vector3(), _c = new Vector3(), _p = new Vector3(), _a = new Vector3();
const _corner = Array.from({ length: 8 }, () => new Vector3());
const _pm = new Matrix4(), _pmi = new Matrix4(), _inv = new Matrix4();

/** Where each cascade ends (view depth, m) for `n` cascades between near and max. */
const splitEnds = (n, near, max) => [...SPLITS.slice(0, n - 1).map((k) => near + k * (max - near)), max];

export class CascadedSunShadowNode extends ShadowNode {
  static get type() { return 'CascadedSunShadowNode'; }
  /** @param {{cascades:number, maxFar:number, margin:number, normalBiasTexels:number}} o */
  constructor(light, o) {
    super(light);
    this.cascades = o.cascades;
    this.maxFar = o.maxFar;
    this.margin = o.margin;                // how far toward the sun past a cascade's sphere casters are drawn from
    this.normalBiasTexels = o.normalBiasTexels;
    this.fitCamera = null;                 // the view the cascades are fitted to (the main camera; a probe may swap it)
    this.cols = 2; this.rows = Math.ceil(o.cascades / 2);
    this._atlas = new Vector2();
    this._filterShadow = { mapSize: this._atlas };   // the filter reads texels of the atlas
    this.cams = []; this.matrices = []; this.viewports = [];
    // per cascade: (begin, end, blend start, normal bias) and its depth bias, read by the shader each render (not where one begins: fit's own)
    this.data = []; this.bias = []; this.texel = [];
    // for a sun with a size (soft-shadow.js): each tile's rectangle in the atlas (y down), its width and depth span in metres, the light's axes
    this.softBox = []; this.softSpan = []; this.axes = [new Vector3(), new Vector3(), new Vector3()];
    for (let i = 0; i < o.cascades; i++) {
      this.cams.push(new OrthographicCamera()); this.matrices.push(new Matrix4()); this.viewports.push(new Vector4());
      this.data.push(new Vector4()); this.bias.push(0); this.texel.push(0); this.softBox.push(new Vector4()); this.softSpan.push(new Vector2());
    }
  }
  /** Cascade i's tile: its column and its row, from the bottom. */
  at(i) { return [i % this.cols, Math.floor(i / this.cols)]; }
  tile() { return Math.max(16, Math.round(this.shadow.mapSize.x / 2)); }
  setupRenderTarget(shadow, builder) {
    const t = this.tile(), w = t * this.cols, h = t * this.rows;
    const depthTexture = new DepthTexture(w, h);
    depthTexture.name = 'SunAtlasDepth';
    depthTexture.compareFunction = builder.renderer.reversedDepthBuffer ? GreaterEqualCompare : LessEqualCompare;
    const shadowMap = builder.createRenderTarget(w, h, { format: RedFormat });   // three wants a colour beside the depth, which nothing reads: the smallest
    shadowMap.texture.name = 'SunAtlas';
    shadowMap.texture.type = shadow.mapType;
    shadowMap.depthTexture = depthTexture;
    return { shadowMap, depthTexture };
  }
  /** Fit every cascade to the view (Godot's splits, bounding sphere, texel snap) and write the shader's per-cascade terms. */
  fit(view) {
    const n = this.cascades, t = this.tile(), sh = this.shadow;
    const inset = Math.min(0.25, FOOTPRINT_TEXELS / t);              // a tile's border the kernel could read across
    const res = t * (1 - 2 * inset);
    const near = view.near, max = Math.max(near + 1e-3, Math.min(this.maxFar, view.far));
    const ends = splitEnds(n, near, max);
    const L = this.light;
    L.getWorldPosition(_dir).sub(L.target.getWorldPosition(_a)).normalize();   // toward the sun
    _up.set(0, 1, 0); if (Math.abs(_up.dot(_dir)) > 0.99) _up.set(0, 0, 1);
    _m.lookAt(_c.set(0, 0, 0), _a.copy(_dir).negate(), _up);           // light space: +z toward the sun, a pure rotation
    _m.extractBasis(...this.axes);
    const toLight = _m.clone().transpose();
    // fitted without TAA's jitter, and the camera's (jittered) matrices put back (render/taa.js)
    _pm.copy(view.projectionMatrix); _pmi.copy(view.projectionMatrixInverse);
    view.updateMatrixWorld(); view.updateProjectionMatrix();
    const inv = _inv.copy(view.projectionMatrixInverse);
    view.projectionMatrix.copy(_pm); view.projectionMatrixInverse.copy(_pmi);
    const zN = view.reversedDepth ? 1 : (view.coordinateSystem === WebGPUCoordinateSystem ? 0 : -1);
    for (let i = 0; i < n; i++) {
      const end = ends[i], begin = i === 0 ? near : this.data[i - 1].z;   // a cascade covers the blend band before it
      const blendFrom = i === n - 1 ? FADE_START * max : end - BLEND * end;
      this.data[i].set(i === 0 ? -1e10 : begin, end, blendFrom, 0);
      // the slice's 8 corners, in view space, then light space
      _c.set(0, 0, 0);
      for (let j = 0; j < 4; j++) {
        _p.set(j === 0 || j === 1 ? 1 : -1, j === 0 || j === 3 ? 1 : -1, zN).applyMatrix4(inv);   // a near-plane corner, view space
        const at = (v, d) => (view.isPerspectiveCamera ? v.copy(_p).multiplyScalar(d / -_p.z) : v.set(_p.x, _p.y, -d));
        at(_corner[2 * j], begin); at(_corner[2 * j + 1], end);
      }
      for (const v of _corner) { v.applyMatrix4(view.matrixWorld).applyMatrix4(toLight); _c.add(v); }
      _c.multiplyScalar(1 / 8);
      let r = 0, top = -Infinity;
      for (const v of _corner) { r = Math.max(r, v.distanceTo(_c)); top = Math.max(top, v.z); }
      r = Math.ceil(r * 16) / 16 / (1 - 1 / res);                         // a size that does not breathe with float noise
      const texel = (2 * r) / res;
      _c.x = Math.round(_c.x / texel) * texel;
      _c.y = Math.round(_c.y / texel) * texel;
      _c.z = top + this.margin;                                          // the caster ceiling, toward the sun
      const cam = this.cams[i];
      cam.position.copy(_c).applyMatrix4(_m);
      cam.quaternion.setFromRotationMatrix(_m);
      cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r;
      cam.near = 0; cam.far = top - Math.min(..._corner.map((v) => v.z)) + this.margin + r;
      cam.coordinateSystem = sh.camera.coordinateSystem; cam._reversedDepth = sh.camera.reversedDepth;
      cam.updateProjectionMatrix(); cam.updateMatrixWorld(true);
      const [col, row] = this.at(i);
      this.viewports[i].set(col + inset, row + inset, 1 - 2 * inset, 1 - 2 * inset);
      this._matrix(cam, this.matrices[i], this.viewports[i]);
      { const v = this.viewports[i], x = v.x / this.cols, y = 1 - (v.y + v.w) / this.rows; this.softBox[i].set(x, y, x + v.z / this.cols, y + v.w / this.rows); this.softSpan[i].set(2 * r, cam.far - cam.near); }
      this.texel[i] = texel;
      this.data[i].w = this.normalBiasTexels * texel;
      this.bias[i] = -(DEPTH_BIAS / 100) * (2 * r + PANCAKE) * DISK / (cam.far - cam.near);
    }
  }
  _matrix(cam, out, vp) {
    const sx = vp.z / this.cols, sy = vp.w / this.rows, ox = vp.x / this.cols, oy = vp.y / this.rows;
    const zz = cam.coordinateSystem === WebGPUCoordinateSystem || cam.reversedDepth;
    out.set(0.5 * sx, 0, 0, 0.5 * sx + ox, 0, 0.5 * sy, 0, 0.5 * sy + oy, 0, 0, zz ? 1 : 0.5, zz ? 0 : 0.5, 0, 0, 0, 1);
    out.multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
  }
  /** What a program reads of cascade i each render. Made here and not in the shader's own function: what is made there keeps that
   *  function's builder, 10 to 20 MB, for as long as the program is kept (12-24: all of a small world's, and with them everything they had read). */
  terms(i) {
    const read = (type, f) => uniform(type).setGroup(renderGroup).onRenderUpdate(f);
    return [read('mat4', () => this.matrices[i]), read('vec4', () => this.data[i]), read('float', () => this.bias[i])];
  }
  setupShadow(builder) {
    const { renderer } = builder;
    const { depthTexture, shadowMap } = this.setupRenderTarget(this.shadow, builder);
    const linear = renderer.hasCompatibility(Compatibility.TEXTURE_COMPARE);
    depthTexture.minFilter = depthTexture.magFilter = linear ? LinearFilter : NearestFilter;
    this.shadowMap = shadowMap; this.shadow.map = shadowMap;
    this._atlas.set(shadowMap.width, shadowMap.height);
    this.shadow.camera.coordinateSystem = builder.camera.coordinateSystem;
    this.shadow.camera._reversedDepth = renderer.reversedDepthBuffer;
    builder.observer.hasNode = true;   // a resized atlas re-binds for still objects too (as three's SunShadowNode)
    const reversed = renderer.reversedDepthBuffer;
    return Fn((b) => {
      const intensity = reference('intensity', 'float', this.shadow).setGroup(renderGroup);
      const world = shadowPositionWorld.toVar(), nrm = normalWorld.toVar();
      const depth = positionView.z.negate().toVar();
      const value = float(1).toVar('sunShadow'), left = float(1).toVar();   // left: the share no cascade has taken yet
      // near to far, each blend band leaving the rest to the cascade behind it (the last one's to no shadow). The tiles are fitted
      // to one view and read by others too (a mirror, the desktop view of a headset): a point that is not in a cascade's own tile
      // goes to the next that has it (reading the neighbour's tile, a mirror showed no shadows 9 to 18 m behind you)
      const cascade = ([M, D, B], at, filterFn) => If(left.greaterThan(0).and(depth.lessThan(D.y)), () => {
        const p = M.mul(vec4(world.add(nrm.mul(D.w)), 1));
        const q = p.xyz.div(p.w).toVar();
        If(all(abs(vec3(q.xy.mul(vec2(this.cols, this.rows)).sub(at), q.z).sub(0.5)).lessThanEqual(vec3(0.5))), () => {
          const coord = vec3(q.x, q.y.oneMinus(), reversed ? q.z.sub(B) : q.z.add(B));
          const s = this.setupShadowFilter(b, { filterFn, shadowTexture: shadowMap.texture, depthTexture, shadowCoord: coord, shadow: this._filterShadow, depthLayer: this.depthLayer });
          const rest = left.mul(smoothstep(D.z, D.y, depth)).toVar();
          value.subAssign(left.sub(rest).mul(s.oneMinus())); left.assign(rest);
        });
      });
      const terms = this.cams.map((_, i) => this.terms(i));
      // a sun with a size reads terms of its own for each; any other's are written once and gone round, or they are a third of every lit shader's writing
      if (softSunIn(b)) terms.forEach((t, i) => cascade(t, vec2(...this.at(i)), softSun(this, i, this.shadow.filterNode)));
      else Loop(this.cascades, ({ i }) => {
        const of = (k) => terms.slice(1).reduce((v, t, n) => select(i.equal(n + 1), t[k], v), terms[0][k]).toVar();
        cascade([of(0), of(1), of(2)], vec2(i.mod(this.cols), i.div(this.cols)), this.shadow.filterNode);
      });
      return mix(1, value, intensity);
    })().toVar();
  }
  renderShadow(frame) {
    const { shadowMap, shadow } = this, { renderer, scene } = frame;
    this.fit(this.fitCamera ?? frame.camera);
    const t = this.tile(), w = t * this.cols, h = t * this.rows;
    shadowMap.setSize(w, h); this._atlas.set(w, h);
    const name = scene.name; scene.name = 'Shadow Map [ sun atlas ]';
    renderer.autoClear = false; renderer.clear();
    for (let i = 0; i < this.cascades; i++) {
      const vp = this.viewports[i];
      // viewports count rows from the top; the matrices bake their offsets bottom-up (as three's SunShadowNode)
      shadowMap.viewport.set(t * vp.x, h - t * (vp.y + vp.w), t * vp.z, t * vp.w);
      this.cams[i].layers.mask = shadow.camera.layers.mask;   // updateShadow gave the shadow camera the view's layers
      renderer.render(scene, this.cams[i]);
    }
    scene.name = name;
  }
}

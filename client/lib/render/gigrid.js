// gigrid — a gi-volume's light on the graphics card: three r186's LightProbeGrid standing in the frame of the thing that holds
// it, and a stored bake (shared/gibake.js) in and out of three's texture. three bakes and reads a grid along the world's axes; a
// room that is turned, moved or copied keeps its light only if both are done along its own. So the bake sees the room through
// the volume's inverse (gi.js roomCopy), and a fragment asks with its position and normal put through the same.
import { THREE, TSL, renderer } from '../core.js';
import { COEFFICIENTS } from '../../../shared/gibake.js';

const PAD = 1;   // three's ATLAS_PADDING: a copy of the end slice each side of every seventh of the texture, for the filter
// three r186's LightProbeGridNode keeps the grid's box, resolution, intensity and falloff as plain uniform()s, which land in
// the per-OBJECT uniform group, and three refreshes that group for a material with no nodes of its own (every glTF model's
// plain MeshStandardMaterial) only when the object, its material or its geometry changes (NodeMaterialObserver.needsRefresh).
// updateGi dims the grid by day every frame: a model first drawn by day kept the day's 0.0012 at night, one first drawn at
// night kept 1 by day (render-lab 11-23: 23 of 25 model meshes; night frame luma 40.86 after a day preview, 45.55 without).
// The render group is where three keeps a light's own values (AnalyticLightNode's colour): refreshed every render.
// These are three's PRIVATE field names (LightProbeGridNode.js, r186); gi-test W2 reads three's file for them, and ready() asks
// gridNodeProblem before it registers the node: a three upgrade that renames one turns GI off, saying which.
export const GRID_UNIFORMS = Object.freeze(['_min', '_max', '_resolution', '_intensity', '_falloff']);
/** three's light node (Base, its uniforms put in `group`) reading the grid in its own frame: light.userData.toLocal, the
 *  world → volume turn and shift. */
export function localGridNode(Base, group) {
  const { uniform, positionWorld, normalWorld, texture3D, vec3, vec4, array, getShIrradianceAt } = TSL;
  return class extends Base {
    constructor(light) { super(light); for (const k of GRID_UNIFORMS) if (typeof this[k]?.setGroup === 'function') this[k] = this[k].setGroup(group); if (uniform) this._toLocal = uniform(new THREE.Matrix4()).setGroup(group); }
    update(frame) { super.update(frame); const m = this.light.userData?.toLocal; if (m) this._toLocal.value.copy(m); else this._toLocal.value.identity(); }
    // LightProbeGridNode.setup and its evaluateGridIrradiance (not exported), with `p` and `n` for the world's position and normal
    setup(builder) {
      const light = this.light; if (light.texture === null) return;
      if (builder.material?.userData?.giLightmap) return;   // a mesh that holds a lightmap has the room's light in its texels (gilightmap.js)
      const p = this._toLocal.mul(vec4(positionWorld, 1)).xyz.toVar(), n = this._toLocal.mul(vec4(normalWorld, 0)).xyz.normalize().toVar();
      const min = this._min, max = this._max, res = this._resolution, range = max.sub(min), last = res.sub(1);
      const uvw = p.add(n.mul(range.div(last)).mul(0.5)).sub(min).div(range).clamp(0, 1).mul(last).div(res).add(vec3(0.5).div(res)).toVar();
      const atlas = texture3D(light.texture), slices = res.z.add(2 * PAD), z = uvw.z.mul(res.z).add(PAD);
      const [a, b, c, d, e, f, g] = [0, 1, 2, 3, 4, 5, 6].map((t) => atlas.sample(vec3(uvw.xy, z.add(slices.mul(t)).div(slices.mul(7)))).toVar());
      const sh = array([a.xyz, vec3(a.w, b.xy), vec3(b.zw, c.x), c.yzw, d.xyz, vec3(d.w, e.xy), vec3(e.zw, f.x), f.yzw, g.xyz]);
      let lit = getShIrradianceAt(n, sh).max(vec3(0)).mul(this._intensity);
      if (light.falloff > 0) lit = lit.mul(min.sub(p).max(0).add(p.sub(max).max(0)).length().smoothstep(0, this._falloff).oneMinus());
      builder.context.irradiance.addAssign(lit);
    }
  };
}

/** Stored coefficients (probes × 27 half floats, x fastest, then y, then z) as three's texture: seven slabs of four numbers each. */
export function atlasOf({ counts: [nx, ny, nz], sh }) {
  const deep = nz + 2 * PAD, data = new Uint16Array(nx * ny * deep * 7 * 4);
  for (let t = 0; t < 7; t++) for (let s = 0; s < deep; s++) { const z = Math.min(nz - 1, Math.max(0, s - PAD));
    for (let i = 0; i < nx * ny; i++) for (let k = 0; k < 4 && t * 4 + k < COEFFICIENTS; k++) data[((t * deep + s) * nx * ny + i) * 4 + k] = sh[(z * nx * ny + i) * COEFFICIENTS + t * 4 + k]; }
  const tex = new THREE.Data3DTexture(data, nx, ny, deep * 7); tex.type = THREE.HalfFloatType; tex.format = THREE.RGBAFormat; tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.needsUpdate = true; tex.name = 'stored bounce light';
  return tex;
}
/** A baked grid's coefficients, read back from the card: Uint16Array, probes × 27. Laid flat first (a 3D target can't be read on
 *  every backend). The number three leaves unused marks each row, since the two backends hand rows back in opposite orders. */
export async function coefficientsOf(grid) {
  const { x: nx, y: ny, z: nz } = grid.resolution, { Fn, int, ivec3, vec4, select, screenCoordinate, texture3D } = TSL, w = nx * 7, h = ny * nz;
  const mat = new THREE.NodeMaterial(); mat.depthTest = mat.depthWrite = false; mat.name = 'read bounce light';
  mat.outputNode = Fn(() => {
    const x = int(screenCoordinate.x), y = int(screenCoordinate.y), t = x.div(nx), z = y.div(ny);
    const v = texture3D(grid.texture).load(ivec3(x.sub(t.mul(nx)), y.sub(z.mul(ny)), t.mul(nz + 2 * PAD).add(PAD).add(z)));
    return vec4(v.xyz, select(t.equal(6), y.toFloat().add(1), v.w));
  })();
  const rt = new THREE.RenderTarget(w, h, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }), quad = new THREE.QuadMesh(mat);
  const was = renderer.getRenderTarget(), xr = renderer.xr.enabled;
  try {
    renderer.xr.enabled = false; renderer.setRenderTarget(rt); quad.render(renderer); renderer.setRenderTarget(was); renderer.xr.enabled = xr;
    // WebGPU pads every row but the last
    const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h), stride = h > 1 ? (px.length - 4 * w) / (h - 1) : 4 * w, out = new Uint16Array(nx * ny * nz * COEFFICIENTS);
    for (let r = 0; r < h; r++) {
      const y = Math.round(THREE.DataUtils.fromHalfFloat(px[r * stride + (6 * nx) * 4 + 3])) - 1; if (!(y >= 0 && y < h)) throw new Error('the baked light could not be read back');
      for (let x = 0; x < w; x++) { const t = Math.floor(x / nx), i = y * nx + (x - t * nx); for (let k = 0; k < 4 && t * 4 + k < COEFFICIENTS; k++) out[i * COEFFICIENTS + t * 4 + k] = px[r * stride + x * 4 + k]; }
    }
    return out;
  } finally { renderer.setRenderTarget(was); renderer.xr.enabled = xr; rt.dispose(); mat.dispose(); }
}

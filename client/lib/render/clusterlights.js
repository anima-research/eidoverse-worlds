// clusterlights — the lamps past the light rig's pool, lit where they reach (clustered forward lighting; the grid's
// arithmetic is render/clusterbin.js), and every lamp that throws shadows (lampshadows.js), wherever it stands. The rig
// (lightrig.js) gives its pool to the shadowless lamps that matter most to the view; the rest are written here, a point
// light or a spot, with three's own falloff and cone, so a lamp looks the same whichever path lights it
// (render-clusters-check CL1). A shadow is read only where its lamp reaches: a pool light's was read by every lit pixel.
//
// One lights node for the world's scene, three's LightsNode with a loop added after the scene's own lights: a pixel finds
// its cell from its world position and the drawing camera's matrices (never from screen pixels, so a capture, a mirror or
// a target of another size reads its own grid), and loops that cell's lamps. The grid is rebuilt when
// the camera that draws (updateBefore) or a lamp has changed; a world with nothing past the pool skips the loop on one uniform.
//
// Why not three r186's ClusteredLighting (measured on the RTX 4080, 12-22, scratch/render-lights/bench): on WebGL 2 it lit
// nothing and said nothing; a view drawn into a render target (another camera, another size) came out in wrong blocks;
// point lights only; and a full cell drops by depth order, where this one drops by the rig's rank (important first).
// three r187 reworks it (its PR 34978: spots, WebGL 2, nested renders): look again at that bump.
import { GRID, gridLength, binLights, slicing } from './clusterbin.js';
import { poolCookie, loopCookie, loopFrame, footprint } from './cookies.js';
import { loopOval } from './ovalspot.js';

// One float texture, 256 wide, holds both (one sampler: a lit material on a 16-unit device has none to spare, render-clusters-check SA1).
// Rows 0..4, a column per lamp: [x y z range] [r g b decay] [toward-light axis, cos(cone)] [cos(inner cone), its cookie's layer + 1, cos and sin of its turn (cookies.js)]
// [its oval's shares x, y (ovalspot.js)]. Rows 5..9: its shadow (lampshadows.js write). From row 10 the
// grid, its texels in order (clusterbin.js).
const TEX_W = 256, SHADOW_ROW = 5, LIGHT_ROWS = 10, GRID_AT = TEX_W * LIGHT_ROWS * 4;

export function makeClusterLights(THREE, TSL, mainScene, { features = null, shadows = null, g = GRID } = {}) {
  const rows = LIGHT_ROWS + Math.ceil(gridLength(g) / 4 / TEX_W);
  const data = new Float32Array(TEX_W * rows * 4), count = new Uint8Array(g.nx * g.ny * g.nz);
  const lamps = data.subarray(0, TEX_W * 4);   // row 0: what binLights reads
  const tex = new THREE.DataTexture(data, TEX_W, rows, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
  // The render group: three r186 refreshes a plain material's own uniforms and textures only when its observer sees the
  // material or the object change (NodeMaterialObserver.needsRefresh), and the shared groups at every render. So these
  // four are shared, and the texture is uploaded by hand (upload), or a still object would keep the first grid.
  const shared = (u) => u.setGroup(TSL.renderGroup);
  const uCount = shared(TSL.uniform(0, 'int')), uVP = shared(TSL.uniform(new THREE.Matrix4()));
  const uDepth = shared(TSL.uniform(new THREE.Vector4())), uSlice = shared(TSL.uniform(new THREE.Vector2(0.15, 1)));
  const shadowed = [];   // the lamps written last, for writeShadows
  let warned = false;
  const upload = (renderer, t) => { t.needsUpdate = true; if (renderer._textures?.updateTexture) renderer._textures.updateTexture(t);
    else if (!warned) { warned = true; console.warn('[clusterlights] this three has no renderer._textures.updateTexture: lamps past the pool may not follow the view'); } };
  const S = { n: 0, stale: false, builds: 0, dropped: 0, ms: 0 };   // stale: the lamps changed since the grid was built
  // the camera the grid was built for: the next one that draws with the same matrices and lamps uses it as it is
  const seen = new Float64Array(33).fill(NaN);
  const sameView = ({ matrixWorldInverse: { elements: v }, projectionMatrix: { elements: p }, near }) => {
    for (let i = 0; i < 16; i++) if (seen[i] !== v[i] || seen[16 + i] !== p[i]) return false; return seen[32] === near; };
  const keepView = (c) => { seen.set(c.matrixWorldInverse.elements); seen.set(c.projectionMatrix.elements, 16); seen[32] = c.near; };

  // no node library (a headless test's three): the data side alone, so the rig's choice of lamps still runs
  const Lights = THREE.LightsNode ?? class {}, Base = THREE.Lighting ?? class {};
  class ClusterLightsNode extends Lights {
    static get type() { return 'EwClusterLightsNode'; }
    constructor(features) { super(); this.updateBeforeType = THREE.NodeUpdateType?.RENDER; this.features = features; }
    // what the lit programs hold beyond plain lamps is part of their name; with nothing it is three's own key
    customCacheKey() { let k = super.customCacheKey(); for (const f of [...(this.features ?? [])].sort()) for (const c of f + ' ') k = (k * 31 + c.charCodeAt(0)) % 2 ** 47; return k; }
    updateBefore({ camera, renderer }) {
      uCount.value = S.n;
      if (S.n === 0 || (sameView(camera) && !S.stale)) return;   // no lamp: the shader reads no grid
      const t = performance.now(), view = camera.matrixWorldInverse.elements, { near, k } = slicing(camera.near, g);
      S.dropped = binLights(data, count, view, camera.projectionMatrix.elements, camera.near, lamps, S.n, g, GRID_AT);
      upload(renderer, tex); keepView(camera); S.stale = false; S.builds++;
      uVP.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      uDepth.value.set(-view[2], -view[6], -view[10], -view[14]); uSlice.value.set(near, k);
      S.ms = performance.now() - t;
    }
    /** A pool spot's light, through its picture where the programs hold cookies. */
    setupDirectLight(builder, lightNode, data) {
      if (lightNode.light?.isSpotLight && this.features?.has('cookies')) data = { ...data, lightColor: data.lightColor.mul(poolCookie(lightNode.light, footprint())) };
      super.setupDirectLight(builder, lightNode, data);
    }
    setupLights(builder, lightNodes) {
      const { Fn, If, Loop, Break, int, ivec2, vec2, vec4, textureLoad, positionWorld, cameraViewMatrix } = TSL;
      const lit = builder.context.reflectedLight;
      lit.directDiffuse.toStack(); lit.directSpecular.toStack();   // declared out here, so the loop below adds to them (as three's ClusteredLightsNode)
      super.setupLights(builder, lightNodes);
      const casts = shadows && builder.object?.receiveShadow === true && builder.renderer.shadowMap.enabled;   // as three's own lights
      if (casts) { shadows.prepare(builder.renderer); shadows.watch(builder.observer); }
      const per4 = g.per >> 2, cookies = this.features?.has('cookies'), ovals = this.features?.has('oval');
      Fn(() => { const foot = cookies ? footprint() : null; If(uCount.greaterThan(0), () => {
        const p = vec4(positionWorld, 1), clip = uVP.mul(p), ndc = clip.xy.div(clip.w);
        const tile = ndc.mul(0.5).add(0.5).mul(vec2(g.nx, g.ny)).floor().clamp(vec2(0, 0), vec2(g.nx - 1, g.ny - 1));
        const slice = TSL.log(TSL.max(uDepth.dot(p), 1e-4).div(uSlice.x)).mul(uSlice.y).floor().clamp(0, g.nz - 1);
        const first = int(slice).mul(g.nx * g.ny).add(int(tile.y).mul(g.nx)).add(int(tile.x)).mul(per4).toVar();   // the cell's first texel, counted from the grid's start
        Loop(g.per, ({ i }) => {
          const k = int(i), t = first.add(k.div(4)), idx = int(textureLoad(tex, ivec2(t.mod(TEX_W), t.div(TEX_W).add(LIGHT_ROWS))).element(k.mod(4)).add(0.5)).toVar();
          If(idx.equal(0), () => { Break(); });
          const col = idx.sub(1), a = textureLoad(tex, ivec2(col, 0)), toLamp = a.xyz.sub(positionWorld).toVar(), range = a.w;
          If(range.equal(0).or(toLamp.dot(toLamp).lessThanEqual(range.mul(range))), () => {
            const b = textureLoad(tex, ivec2(col, 1)), c = textureLoad(tex, ivec2(col, 2)), d = textureLoad(tex, ivec2(col, 3));
            const dist = toLamp.length(), dirW = toLamp.div(dist);
            const share = ovals ? textureLoad(tex, ivec2(col, 4)).xy.toVar() : null, cos = dirW.dot(c.xyz).toVar();
            if (ovals) If(share.x.notEqual(share.y), () => { cos.assign(loopOval(...loopFrame(c.xyz, d), c.xyz, share, toLamp.negate())); });
            const cone = TSL.smoothstep(c.w, d.x, cos);                                          // three's SpotLightNode.getSpotAttenuation; 1 for a point lamp
            const fall = TSL.getDistanceAttenuation({ lightDistance: dist, cutoffDistance: range, decayExponent: b.w });
            let light = b.rgb.mul(cone).mul(fall); if (cookies) light = light.mul(loopCookie(c.xyz, c.w, d, toLamp.negate(), foot, share)); if (casts) light = light.mul(shadows.shade(tex, col, SHADOW_ROW));
            builder.lightsNode.setupDirectLight(builder, { light: {}, shadowNode: null }, { lightDirection: cameraViewMatrix.mul(vec4(dirW, 0)).xyz.normalize(), lightColor: light });
          });
        });
      }); }, 'void')();
    }
  }
  const node = new ClusterLightsNode(features);
  // a twin of the world's scene (twin-warm.js: programs made ahead of a change) is lit as the world is, by a node of its own:
  // three names a program by its lights, not by which lights node they are in, so the world would be given the twin's
  const twins = new WeakMap();
  class ClusterLighting extends Base { getNode(scene) { if (scene === mainScene) return node; if (!scene.userData?.worldTwin) return super.getNode(scene);
    if (!twins.has(scene)) twins.set(scene, new ClusterLightsNode(scene.userData.lightFeatures ?? features)); return twins.get(scene); } }

  const _fwd = new THREE.Vector3(), put = (i, v) => { v = Math.fround(v); if (data[i] !== v) { data[i] = v; S.stale = true; } };
  return {
    lighting: THREE.LightsNode && THREE.Lighting ? new ClusterLighting() : null, max: g.max, node,
    /** This frame's lamps past the pool, best first. Each: {pos: Vector3, color: Color, intensity, range, decay, spot?: {dir: Vector3 (the way it shines), angle, penumbra, turn?: [cookie's layer + 1, cos, sin of its turn], oval?: [x, y]}}. */
    write(list) {
      const n = Math.min(list.length, g.max); shadowed.length = 0;
      if (n !== S.n) { S.n = n; S.stale = true; }
      for (let i = 0; i < n; i++) { const L = list[i]; shadowed.push(L); const o = i * 4, b = TEX_W * 4 + o, c = TEX_W * 8 + o, d = TEX_W * 12 + o, s = L.intensity;
        put(o, L.pos.x); put(o + 1, L.pos.y); put(o + 2, L.pos.z); put(o + 3, L.range || 0);
        put(b, L.color.r * s); put(b + 1, L.color.g * s); put(b + 2, L.color.b * s); put(b + 3, L.decay);
        if (L.spot) { _fwd.copy(L.spot.dir).normalize(); put(c, -_fwd.x); put(c + 1, -_fwd.y); put(c + 2, -_fwd.z);
          put(c + 3, Math.cos(L.spot.angle)); put(d, Math.cos(L.spot.angle * (1 - L.spot.penumbra)));
          const k = L.spot.turn, v = L.spot.oval, u = TEX_W * 16 + o; put(d + 1, k ? k[0] : 0); put(d + 2, k ? k[1] : 1); put(d + 3, k ? k[2] : 0); put(u, v ? v[0] : 1); put(u + 1, v ? v[1] : 1); }
        else { put(c, 0); put(c + 1, 1); put(c + 2, 0); put(c + 3, -2); put(d, -1.5); }   // every direction is inside this cone
      }
    },
    /** The lamps' shadows, once this frame's maps are drawn: each lamp's `sh` ({place: {drawn}, shade}) and `size`, as lightrig.js keeps them. */
    writeShadows() { shadowed.forEach((L, i) => shadows?.write((row, ch, v) => put(((SHADOW_ROW + row) * TEX_W + i) * 4 + ch, v), L.sh?.place?.drawn, L.sh?.shade, L.size ?? 0)); },
    /** What the last draw built: lamps written, grid builds so far, (lamp, cell) entries a full cell turned away, the build's ms. */
    state: () => ({ lamps: S.n, builds: S.builds, dropped: S.dropped, ms: +S.ms.toFixed(3), grid: [g.nx, g.ny, g.nz], per: g.per }),
  };
}

// clusterlights — the lamps past the light rig's pool, lit where they reach (clustered forward lighting; the grid's
// arithmetic is render/clusterbin.js). The rig (lightrig.js) still gives its pool to the lamps that matter most to the
// view, and every shadow is a pool light's; a lamp the pool has no place for used to light nothing, and is written here
// instead: unshadowed, a point light or a spot, with three's own falloff and cone, so a lamp looks the same whichever
// path lights it (render-clusters-check CL1).
//
// One lights node for the world's scene, three's LightsNode with a loop added after the scene's own lights: a pixel finds
// its cell from its world position and the drawing camera's matrices (never from screen pixels, so a capture, a mirror or
// a target of another size reads its own grid), and loops that cell's lamps. The grid is rebuilt for each camera that
// draws the lit scene (updateBefore); a world with nothing past the pool skips the loop on one uniform.
//
// Why not three r186's ClusteredLighting (measured on the RTX 4080, 12-22, scratch/render-lights/bench): on WebGL 2 it lit
// nothing and said nothing; a view drawn into a render target (another camera, another size) came out in wrong blocks;
// point lights only; and a full cell drops by depth order, where this one drops by the rig's rank (important first).
// three r187 reworks it (its PR 34978: spots, WebGL 2, nested renders): look again at that bump.
import { GRID, gridLength, binLights, slicing } from './clusterbin.js';

// One float texture, 256 wide, holds both (one sampler: a lit material on a 16-unit device has none to spare, render-clusters-check SA1).
// Rows 0..3, a column per lamp: [x y z range] [r g b decay] [toward-light axis, cos(cone)] [cos(inner cone)]. From row 4 the
// grid, its texels in order (clusterbin.js).
const TEX_W = 256, LIGHT_ROWS = 4, GRID_AT = TEX_W * LIGHT_ROWS * 4;

export function makeClusterLights(THREE, TSL, mainScene, g = GRID) {
  const rows = LIGHT_ROWS + Math.ceil(gridLength(g) / 4 / TEX_W);
  const data = new Float32Array(TEX_W * rows * 4), count = new Uint8Array(g.nx * g.ny * g.nz), lamps = new Float32Array(256 * 4);
  const tex = new THREE.DataTexture(data, TEX_W, rows, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
  // The render group: three r186 refreshes a plain material's own uniforms and textures only when its observer sees the
  // material or the object change (NodeMaterialObserver.needsRefresh), and the shared groups at every render. So these
  // four are shared, and the texture is uploaded by hand (upload), or a still object would keep the first grid.
  const shared = (u) => u.setGroup(TSL.renderGroup);
  const uCount = shared(TSL.uniform(0, 'int')), uVP = shared(TSL.uniform(new THREE.Matrix4()));
  const uDepth = shared(TSL.uniform(new THREE.Vector4())), uSlice = shared(TSL.uniform(new THREE.Vector2(0.15, 1)));
  let warned = false;
  const upload = (renderer, t) => { t.needsUpdate = true; if (renderer._textures?.updateTexture) renderer._textures.updateTexture(t);
    else if (!warned) { warned = true; console.warn('[clusterlights] this three has no renderer._textures.updateTexture: lamps past the pool may not follow the view'); } };
  const S = { n: 0, cleared: true, builds: 0, dropped: 0, ms: 0 };

  // no node library (a headless test's three): the data side alone, so the rig's choice of lamps still runs
  const Lights = THREE.LightsNode ?? class {}, Base = THREE.Lighting ?? class {};
  class ClusterLightsNode extends Lights {
    static get type() { return 'EwClusterLightsNode'; }
    constructor() { super(); this.updateBeforeType = THREE.NodeUpdateType?.RENDER; }
    updateBefore({ camera, renderer }) {
      uCount.value = S.n;
      if (S.n === 0 && S.cleared) return;
      const t = performance.now(), view = camera.matrixWorldInverse.elements, { near, k } = slicing(camera.near, g);
      S.dropped = binLights(data, count, view, camera.projectionMatrix.elements, camera.near, lamps, S.n, g, GRID_AT);
      upload(renderer, tex); S.cleared = S.n === 0; S.builds++;
      uVP.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      uDepth.value.set(-view[2], -view[6], -view[10], -view[14]); uSlice.value.set(near, k);
      S.ms = performance.now() - t;
    }
    setupLights(builder, lightNodes) {
      const { Fn, If, Loop, Break, int, ivec2, vec2, vec4, textureLoad, positionWorld, cameraViewMatrix } = TSL;
      const lit = builder.context.reflectedLight;
      lit.directDiffuse.toStack(); lit.directSpecular.toStack();   // declared out here, so the loop below adds to them (as three's ClusteredLightsNode)
      super.setupLights(builder, lightNodes);
      const per4 = g.per >> 2;
      Fn(() => { If(uCount.greaterThan(0), () => {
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
            const cone = TSL.smoothstep(c.w, d.x, dirW.dot(c.xyz));                                          // three's SpotLightNode.getSpotAttenuation; 1 for a point lamp
            const fall = TSL.getDistanceAttenuation({ lightDistance: dist, cutoffDistance: range, decayExponent: b.w });
            builder.lightsNode.setupDirectLight(builder, { light: {}, shadowNode: null },
              { lightDirection: cameraViewMatrix.mul(vec4(dirW, 0)).xyz.normalize(), lightColor: b.rgb.mul(cone).mul(fall) });
          });
        });
      }); }, 'void')();
    }
  }
  const node = new ClusterLightsNode();
  // a twin of the world's scene (twin-warm.js: programs made ahead of a change) is lit as the world is, by a node of its own:
  // three names a program by its lights, not by which lights node they are in, so the world would be given the twin's
  const twins = new WeakMap();
  class ClusterLighting extends Base { getNode(scene) { if (scene === mainScene) return node; if (!scene.userData?.worldTwin) return super.getNode(scene);
    if (!twins.has(scene)) twins.set(scene, new ClusterLightsNode()); return twins.get(scene); } }

  const _fwd = new THREE.Vector3();
  return {
    lighting: THREE.LightsNode && THREE.Lighting ? new ClusterLighting() : null, max: g.max, node,
    /** This frame's lamps past the pool, best first. Each: {pos: Vector3, color: Color, intensity, range, decay, spot?: {dir: Vector3 (the way it shines), angle, penumbra}}. */
    write(list) {
      const n = S.n = Math.min(list.length, g.max);
      for (let i = 0; i < n; i++) { const L = list[i], o = i * 4;
        lamps[o] = data[o] = L.pos.x; lamps[o + 1] = data[o + 1] = L.pos.y; lamps[o + 2] = data[o + 2] = L.pos.z; lamps[o + 3] = data[o + 3] = L.range || 0;
        const b = TEX_W * 4 + o, c = TEX_W * 8 + o, d = TEX_W * 12 + o, s = L.intensity;
        data[b] = L.color.r * s; data[b + 1] = L.color.g * s; data[b + 2] = L.color.b * s; data[b + 3] = L.decay;
        if (L.spot) { _fwd.copy(L.spot.dir).normalize(); data[c] = -_fwd.x; data[c + 1] = -_fwd.y; data[c + 2] = -_fwd.z;
          data[c + 3] = Math.cos(L.spot.angle); data[d] = Math.cos(L.spot.angle * (1 - L.spot.penumbra)); }
        else { data[c] = 0; data[c + 1] = 1; data[c + 2] = 0; data[c + 3] = -2; data[d] = -1.5; }   // every direction is inside this cone
      }
    },
    /** What the last draw built: lamps written, grid builds so far, (lamp, cell) entries a full cell turned away, the build's ms. */
    state: () => ({ lamps: S.n, builds: S.builds, dropped: S.dropped, ms: +S.ms.toFixed(3), grid: [g.nx, g.ny, g.nz], per: g.per }),
  };
}

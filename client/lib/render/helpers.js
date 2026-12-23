// helpers — what only a builder sees: an empty's marker, a light's shape, the grid, the move handles. Under TAA they are drawn
// after the resolve, as Unity's gizmos can be (GizmoSubset.PostImageEffects), with multisampling of their own, as Unreal's: a
// one-pixel line that turns with the camera is somewhere else each frame, and the resolve faded it to a few dashes (12-23). So the
// scene pass leaves them out and lists the ones it would have drawn; they are drawn unjittered into a multisampled target of their own, against the scene's depth, and laid over the
// lit picture before its tone curve, so their colours are the plain path's. Without TAA, and in a headset, nothing here runs.
import { THREE } from '../core.js';
import { Fn, If, float, vec2, vec4, uniform, texture, positionGeometry, screenUV, screenSize, perspectiveDepthToViewZ, cameraNear, cameraFar } from 'three/tsl';
import { drawnLast } from './layers.js';

const SAME_SURFACE = 0.03;   // within 3% of the distance
const IDLE_FRAMES = 120;   // this long with none to draw, and the target's memory is given back

/** One view's helper pass on `scenePass` (post.js, with TAA). */
export function makeHelperPass(renderer, scene, camera, scenePass) {
  const rt = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }); rt.texture.name = 'helpers'; rt.isWorldPass = true;   // syncgate: a WebGL link met here defers a frame
  renderer.initRenderTarget(rt);
  const on = uniform(0), aside = uniform(new THREE.Vector2()), picture = texture(rt.texture), depth = scenePass.getTextureNode('depth');
  // the scene's depth, first in the pass, so every depth test after it is the one the material asked for. The scene was drawn a
  // fraction of a pixel aside (`aside`, the jitter), so a line lying along a wall or in a room's corner would pass and fail by
  // turns. So each pixel takes the farthest depth of its 3 × 3 that is still the same surface (a line that touches a wall is in
  // front of it), brought back by the jitter along the surface's slope (the smaller step of two: the other may be an edge's drop)
  const fill = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicNodeMaterial({ colorWrite: false, depthFunc: THREE.AlwaysDepth, fog: false }));
  fill.material.name = 'helpers: scene depth'; fill.material.vertexNode = vec4(positionGeometry.xy, 0, 1);
  fill.material.depthNode = Fn(() => {
    const far = (z) => perspectiveDepthToViewZ(z, cameraNear, cameraFar).negate(), taps = {};
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) taps[`${x},${y}`] = depth.sample(screenUV.add(vec2(x, y).div(screenSize))).r.toConst();
    const here = taps['0,0'], limit = far(here).mul(1 + SAME_SURFACE).toConst(), d = here.toVar();
    for (const n of Object.values(taps)) if (n !== here) d.assign(far(n).lessThan(limit).select(n.max(d), d));
    const slope = (a, b) => { const from = here.sub(a).toConst(), to = b.sub(here).toConst(); return from.abs().lessThan(to.abs()).select(from, to); };
    const across = slope(taps['-1,0'], taps['1,0']).toConst(), down = slope(taps['0,-1'], taps['0,1']).toConst();
    return d.add(across.mul(aside.x)).add(down.mul(aside.y)).add(across.abs()).add(down.abs()).clamp(0, 1);   // and a pixel's slope further: a corner lies between the pixels
  })();
  fill.frustumCulled = false; fill.renderOrder = -Infinity;
  const over = new THREE.Scene(); over.matrixWorldAutoUpdate = false;
  const found = new Set(), size = new THREE.Vector2(), jittered = new THREE.Vector2(); let idle = 0, state;
  const under = (o) => { for (let up = o.parent; up; up = up.parent) if (found.has(up)) return true; return false; };

  return {
    rt, found,
    /** `draw` the world with its helpers left out, and listed. */
    without(r, draw) {
      const prev = r.getRenderObjectFunction(); found.clear();
      r.setRenderObjectFunction(function (object, sc, cam, geometry, material, ...rest) {
        if (sc === scene && cam === camera && drawnLast(object, material)) { found.add(object); return; }
        return prev ? prev.call(r, object, sc, cam, geometry, material, ...rest) : r.renderObject(object, sc, cam, geometry, material, ...rest);
      });
      try { return draw(); } finally { jittered.fromArray(camera.projectionMatrix.elements, 8); r.setRenderObjectFunction(prev); }
    },
    /** Draw the listed ones, through the camera unjittered. */
    render(r) {
      on.value = found.size ? 1 : 0;
      if (!found.size) { if (++idle === IDLE_FRAMES && rt.width > 1) rt.setSize(1, 1); return; }
      idle = 0; r.getDrawingBufferSize(size); if (rt.width !== size.x || rt.height !== size.y) rt.setSize(size.x, size.y);
      aside.value.fromArray(camera.projectionMatrix.elements, 8).sub(jittered).multiply(size).multiplyScalar(0.5); aside.value.y *= -1;   // pixels, down the screen
      over.fog = scene.fog; over.fogNode = scene.fogNode;
      over.children = [fill, ...[...found].filter((o) => !under(o))];   // drawn where they stand: their parents stay their own
      state = THREE.RendererUtils.resetRendererState(r, state);
      r.setClearColor(0, 0);
      try { r.setRenderTarget(rt); r.render(over, camera); } finally { over.children = []; THREE.RendererUtils.restoreRendererState(r, state); }
    },
    /** `color` (linear, before the tone curve) with the helpers over it. */
    over: Fn(([color]) => { const c = color.toVar(); If(on.greaterThan(0), () => { const h = picture.sample(screenUV); c.assign(c.mul(float(1).sub(h.a)).add(h.rgb)); }); return c; }),
    dispose() { rt.dispose(); fill.geometry.dispose(); fill.material.dispose(); found.clear(); },
  };
}

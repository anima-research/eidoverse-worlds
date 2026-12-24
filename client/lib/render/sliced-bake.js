// slicedbake — bake a full-screen material into a texture in strips, one a frame: a picture that takes the GPU too long in
// one draw can trip the system's watchdog, and in a headset any long frame is felt. The owner says where the strips are cut
// (equal cost, not equal height: sky/sky-bands.js) and keeps the target; docs/design/SKY-SERVICES.md.
import { THREE } from '../core.js';
import { tee } from '../base.js';
import { spent, turn } from './frame-budget.js';

/** `material` over the whole screen, cut at `cuts` (edges in v, 0..1). Every strip carries the whole picture's uv, so
 *  together they are the one quad. `meshes[i]` is strip i; dispose() frees the geometry, never the material. */
export function cutStrips(material, cuts) {
  const scene = new THREE.Scene(), meshes = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const lo = cuts[i], hi = cuts[i + 1];
    if (hi - lo < 1e-6) continue;
    const g = new THREE.PlaneGeometry(2, (hi - lo) * 2);
    g.translate(0, -1 + (lo + hi), 0);
    const uv = g.attributes.uv;
    for (let j = 0; j < uv.count; j++) uv.setY(j, lo + uv.getY(j) * (hi - lo));
    const m = new THREE.Mesh(g, material);
    m.visible = false; m.frustumCulled = false;
    scene.add(m); meshes.push(m);
  }
  return { scene, meshes, dispose() { for (const m of meshes) m.geometry.dispose(); } };
}

/** Draw strip `i` alone into `target`, over what is there. */
export function drawStrip(r, strips, i, target, camera) {
  for (let j = 0; j < strips.meshes.length; j++) strips.meshes[j].visible = j === i;
  const prev = r.getRenderTarget(), autoClear = r.autoClear;
  r.autoClear = false;
  r.setRenderTarget(target);
  try { r.render(strips.scene, camera); } finally { r.setRenderTarget(prev ?? null); r.autoClear = autoClear; }
}

/** Run `draw` as the plain renderer between two headset frames. A secondary render() inside an XR frame corrupts the per-eye
 *  render list (the world strobes), and between frames three still points at the last frame's context, whose framebuffer
 *  is gone: so XR off, and both pointers null (not put back: null is the truth between frames). Three's internals: check
 *  again at every three bump. Call it from a timer, never from the frame. */
export function outsideXRFrame(r, draw) {
  const was = r.xr.enabled;
  r.xr.enabled = false;
  if (r.backend) r.backend._currentContext = null;
  r._currentRenderContext = null;
  try { return draw(); } finally { r.xr.enabled = was; }
}

const animationFrame = () => new Promise((res) => requestAnimationFrame(res));
/** Bake `material` into `target`, a strip a frame. The pipeline is compiled off the render path first. `lane`: the frame
 *  budget's lane it asks for its turns (null: no budget). `alive`: false stops it, throwing `gone`. `around(draw)`: what must
 *  hold while a strip draws (the sky: the sun and clouds of the moment the bake began); it is made once, after the compile,
 *  by `pin()`. `name` starts its log lines. Returns the number of strips. */
export async function slicedBake(r, { material, camera, target, cuts, nextFrame = animationFrame, lane = null, alive = () => true, pin = () => (draw) => draw(), name = 'bake', gone = `${name} cancelled` }) {
  const strips = cutStrips(material, cuts), { scene, meshes } = strips;
  for (const m of meshes) m.visible = true;   // compileAsync skips what is not visible
  try {
    { const prev = r.getRenderTarget(), t0 = performance.now(); r.setRenderTarget(target);
      // the target is read when compileAsync is called: unbind it before the (long) await
      let compiling;
      try { compiling = r.compileAsync(scene, camera); } finally { r.setRenderTarget(prev ?? null); }
      await compiling.catch((e) => tee(`${name}: compileAsync rejected: ${e?.message ?? e}`));
      const linking = performance.now();
      await globalThis.__syncGate?.whenGiantLinked?.();
      if (globalThis.__syncGate?.isRefused?.(material)) throw Object.assign(new Error('the bake shader is over the shader budget (not drawn)'), { shaderRefused: true });
      const waited = performance.now() - linking;
      tee(`${name}: compiled in ${(performance.now() - t0).toFixed(0)} ms${waited > 50 ? ` (waited ${waited.toFixed(0)} ms for a deferred link)` : ''}, ${meshes.length} bands to draw`); }
    const around = pin();
    for (let i = 0; i < meshes.length; i++) {
      const g = lane ? await turn(lane, { gpu: true }) : null;
      const draw = () => {
        if (!alive()) throw new Error(gone);
        const t0 = performance.now();
        around(() => drawStrip(r, strips, i, target, camera));
        if (g) spent(lane, performance.now() - t0, null, g);
      };
      if (!alive()) throw new Error(gone);
      if (r.xr?.isPresenting) { await new Promise((res) => setTimeout(res, 0)); outsideXRFrame(r, draw); } else draw();   // a bake may run into a headset session
      if (i === 0 || i % 40 === 39) tee(`${name}: band ${i + 1}/${meshes.length} drawn`);
      if (i < meshes.length - 1) await nextFrame();
    }
  } finally { strips.dispose(); }
  return meshes.length;
}

// The asset library's sky engine (eidoverse/sky_system.js makeSkySystem; sky_worlds.js makeSky's api), cut down to the part
// the client's sky code leans on: the env target, the one bake graph, the bake's draw, the reflection fallback, dispose.
// It is the only copy the sky suites use. sky-engine-contract-test runs it beside the real library and checks the same
// behaviour on both, so a change on either side turns that suite red.
import * as THREE from 'three/webgpu';

// The engine's object. A suite adds its own domes, uniforms and state, and wraps bakeEnv or dispose to watch them.
// onFreeGraph(key) and onFreeTarget(target) see the real frees.
export function fakeSkyEngine({ preset = 'cumulus', onFreeGraph = () => {}, onFreeTarget = () => {} } = {}) {
  const graph = (key) => {
    const mat = new THREE.MeshBasicMaterial(), geo = new THREE.PlaneGeometry(2, 2), scene = new THREE.Scene();
    scene.add(new THREE.Mesh(geo, mat));
    return { key, scene, camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), dispose() { mat.dispose(); geo.dispose(); onFreeGraph(key); } };
  };
  const sys = {
    state: { preset },
    _envTarget: null, _envFbNode: null, _envBake: null,
    setClouds(p) { sys.state.preset = p; },
    _ensureEnvTarget(W = 512, H = 256) {
      if (sys._envTarget) return sys._envTarget;
      const t = new THREE.RenderTarget(W, H, { depthBuffer: false });
      t.addEventListener('dispose', () => onFreeTarget(t));
      return (sys._envTarget = t);
    },
    // as the engine does on every call, after a bake too: a fresh fallback node on a 1x1 placeholder (the next bake
    // points it at the target)
    enableReflections() { sys._envFbNode = { value: new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1) }; },
    async bakeEnv(renderer, bopts = {}) {
      const W = bopts.width ?? 512, H = bopts.height ?? 256;
      let target = sys._envTarget;
      if (!target) target = sys._ensureEnvTarget(W, H);
      else if (target.width !== W || target.height !== H) target.setSize(W, H);
      const cloudsOn = bopts.includeClouds !== false && sys.state.preset !== 'clear';
      const key = `${W}x${H}|p${bopts.cloudPasses ?? 'd'}|c${cloudsOn ? 1 : 0}`;
      let bake = sys._envBake;
      if (!bake || bake.key !== key) { bake?.dispose(); bake = graph(key); sys._envBake = bake; }
      const prev = renderer.getRenderTarget?.();
      try {
        renderer.setRenderTarget(target);
        if (renderer.renderAsync) await renderer.renderAsync(bake.scene, bake.camera);
        else renderer.render(bake.scene, bake.camera);
      } finally { renderer.setRenderTarget(prev ?? null); }
      if (sys._envFbNode) sys._envFbNode.value = target.texture;
    },
    dispose() { sys._envTarget?.dispose?.(); sys._envTarget = null; sys._envBake?.dispose(); sys._envBake = null; },
  };
  return sys;
}

// makeSky's api, as far as the bake goes: bakeEnv looks up the engine's bakeEnv on every call (so a wrapper installed
// after the build, such as the bake lock, is the one called), and passes a copy of every option, Symbol keys included.
export const fakeSkyApi = (sys, renderer) => ({
  _internals: { sky: sys },
  async bakeEnv(extra = {}) { await sys.bakeEnv(renderer, { ...extra }); },
  enableReflections(o) { sys.enableReflections?.(null, o); },
});

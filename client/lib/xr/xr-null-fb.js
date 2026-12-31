// Workaround for WebGL emulators (IWER) returning null for XRWebGLLayer.framebuffer: three r186's
// WebGLState.drawBuffers keys a WeakMap on it and throws. Wraps drawBuffers at sessionstart only when
// framebuffer is actually null, mapping it to default framebuffer state ([BACK]). Revisit on three bumps.
export function tolerateNullXRFramebuffer(renderer) {
  const state = renderer?.backend?.isWebGLBackend ? renderer.backend.state : null;
  const xr = renderer?.xr;
  if (!state || !xr || typeof state.drawBuffers !== 'function') return null;
  const handle = { armed: true, installed: false, disarm() { handle.armed = false; } };
  xr.addEventListener('sessionstart', () => {
    if (!handle.armed || handle.installed || xr._glBaseLayer?.framebuffer !== null) return;
    const drawBuffers = state.drawBuffers;
    state.drawBuffers = function (renderContext, framebuffer) {
      if (framebuffer === null && renderContext?.textures != null) return drawBuffers.call(this, { textures: null, renderTarget: renderContext.renderTarget }, null);
      return drawBuffers.call(this, renderContext, framebuffer);
    };
    handle.installed = true;
  });
  return handle;
}

import * as core from '../core.js';

// a sky vertex on the far plane, so anything nearer covers the dome whatever its radius (three's Background.js; Godot, HDRP)
export const atFarPlane = core.TSL?.Fn ? core.TSL.Fn((builder) => {
  const p = core.TSL.modelViewProjection;
  return core.TSL.vec4(p.xy, builder.renderer?.reversedDepthBuffer ? 0 : p.w, p.w);
})() : null;

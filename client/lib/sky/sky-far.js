import { TSL } from '../core.js';

// a sky vertex on the far plane, so anything nearer covers the dome whatever its radius (three's Background.js; Godot, HDRP)
export const atFarPlane = TSL.Fn((builder) => {
  const p = TSL.modelViewProjection;
  return TSL.vec4(p.xy, builder.renderer?.reversedDepthBuffer ? 0 : p.w, p.w);
})();

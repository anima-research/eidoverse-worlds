// core.js's scene at rest, in a module with no imports so a test's mock of core.js can carry the real numbers.
// The scene at rest: what stands before any sky is drawn, and again when a world's sky is taken away (the construct):
// the page's own dark behind everything (sky/construct.js draws the stars and the horizon's glow over it); the fog a
// haze with a little of the HUD's seafoam in it (--brand #8fe8c8, far down), which is also the glow's colour and what
// the default ground fades into; a dim environment in the same colours; and two plain lights.
export const REST = Object.freeze({ dark: 0x0b0f12, haze: 0x101d1a, fog: 0.018,
  // what ambient light and reflections come from with no sky (sky_baked.js paintEnvironment): linear [r, g, b], dim, in the haze's and the ground's colours
  env: Object.freeze({ top: Object.freeze([0.052, 0.073, 0.073]), horizon: Object.freeze([0.114, 0.187, 0.172]), bottom: Object.freeze([0.021, 0.029, 0.029]) }), hemi: Object.freeze([0xbfd4ff, 0x283024, 0.75]), sun: Object.freeze([0xfff2e0, 2.2]), sunAt: Object.freeze([14, 22, 10]) });

// core.js's scene at rest, in a module with no imports so a test's mock of core.js can carry the real numbers.
// The scene at rest: what stands before any sky is drawn, and again when a world's sky is taken away (the construct):
// the page's own dark behind everything (sky/construct.js draws the stars and the horizon's glow over it); the fog a
// desaturated blue-grey haze (R 12-09: least saturated, a smidge bluer, so the seafoam HUD pops without clashing), which is also the glow's colour and what
// the default ground fades into; a dim environment in the same colours; and two plain lights.
export const REST = Object.freeze({ dark: 0x0b0f12, haze: 0x0f141a, fog: 0.018,
  // what ambient light and reflections come from with no sky (sky_baked.js paintEnvironment): linear [r, g, b], dim, in the haze's and the ground's colours
  env: Object.freeze({ top: Object.freeze([0.056, 0.066, 0.080]), horizon: Object.freeze([0.130, 0.160, 0.200]), bottom: Object.freeze([0.022, 0.026, 0.032]) }), hemi: Object.freeze([0xbfd4ff, 0x283024, 0.75]), sun: Object.freeze([0xfff2e0, 2.2]), sunAt: Object.freeze([14, 22, 10]) });

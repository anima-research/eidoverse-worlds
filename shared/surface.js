// @world.surface:<k> definitions, 10 built-in surface presets, restitution combine, and fair-die spin helper.
// Pure deterministic JS (no Math.random, no DOM/Node APIs).

export const SURFACE_SLUG = /^[a-z][a-z0-9-]{0,31}$/;
export const MAX_WORLD_SURFACES = 64;

export const SURFACE_DEFAULTS = Object.freeze({
  friction: 0.6,
  bounce: 0.2,
  density: 600,
  sound: "wood",
});

export const BUILTIN_SURFACES = Object.freeze({
  wood:   Object.freeze({ friction: 0.6,  bounce: 0.2,  density: 600,  sound: "wood" }),
  stone:  Object.freeze({ friction: 0.7,  bounce: 0.15, density: 2400, sound: "stone" }),
  metal:  Object.freeze({ friction: 0.45, bounce: 0.25, density: 7800, sound: "metal" }),
  ice:    Object.freeze({ friction: 0.05, bounce: 0.1,  density: 917,  sound: "ice" }),
  rubber: Object.freeze({ friction: 1.2,  bounce: 0.75, density: 1100, sound: "rubber" }),
  grass:  Object.freeze({ friction: 0.75, bounce: 0.1,  density: 400,  sound: "grass" }),
  sand:   Object.freeze({ friction: 0.85, bounce: 0.05, density: 1600, sound: "sand" }),
  mud:    Object.freeze({ friction: 1.1,  bounce: 0.02, density: 1800, sound: "mud" }),
  glass:  Object.freeze({ friction: 0.3,  bounce: 0.2,  density: 2500, sound: "glass" }),
  bounce: Object.freeze({ friction: 0.8,  bounce: 0.92, density: 1100, sound: "rubber" }),
});

export const BUILTIN_SURFACE_NAMES = Object.freeze(Object.keys(BUILTIN_SURFACES));

const fin = (x) => typeof x === "number" && Number.isFinite(x);

/** Validate a @world.surface:<k> value. Returns null when valid, else { code, reason, fix }. */
export function checkSurfaceDef(st, id, comp, v, { carry = false } = {}) {
  const key = comp.includes(":") ? comp.slice(comp.indexOf(":") + 1) : "";
  if (!SURFACE_SLUG.test(key)) {
    return {
      code: "shape",
      reason: `${id}.${comp}: surface key '${key}' must match ${SURFACE_SLUG}`,
      fix: "use a lowercase slug like surface:oak or surface:ice-rink (1–32 chars: a-z, 0-9, '-')",
    };
  }
  if (!carry) {
    const wc = st?.entities?.["@world"]?.c ?? {};
    const keys = Object.keys(wc).filter((k) => k.startsWith("surface:"));
    if (keys.length > MAX_WORLD_SURFACES) {
      return {
        code: "full",
        reason: `@world holds ${keys.length} custom surfaces (max ${MAX_WORLD_SURFACES})`,
        fix: `delete an unused @world.surface:<k> first (at most ${MAX_WORLD_SURFACES})`,
      };
    }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return {
      code: "shape",
      reason: `${id}.${comp} must be an object {friction?, bounce?, density?, sound?}`,
      fix: "e.g. {friction: 0.6, bounce: 0.2, density: 600, sound: 'wood'}",
    };
  }
  if (v.friction !== undefined && !(fin(v.friction) && v.friction >= 0 && v.friction <= 2)) {
    return { code: "bounds", reason: `${id}.${comp}.friction must be 0..2`, fix: "set friction between 0 and 2 (default 0.6)" };
  }
  if (v.bounce !== undefined && !(fin(v.bounce) && v.bounce >= 0 && v.bounce <= 1)) {
    return { code: "bounds", reason: `${id}.${comp}.bounce must be 0..1`, fix: "set bounce between 0 and 1 (default 0.2)" };
  }
  if (v.density !== undefined && !(fin(v.density) && v.density >= 10 && v.density <= 20000)) {
    return { code: "bounds", reason: `${id}.${comp}.density must be 10..20000 kg/m³`, fix: "set density between 10 and 20000 (default 600)" };
  }
  if (v.sound !== undefined) {
    const s = v.sound;
    const strOk = (x) => typeof x === "string" && x.length >= 1 && x.length <= 80;
    const objOk = s && typeof s === "object" && !Array.isArray(s)
      && Object.keys(s).every((k) => k === "step" || k === "land")
      && Array.isArray(s.step) && s.step.length >= 1 && s.step.length <= 16 && s.step.every(strOk)
      && (s.land === undefined || strOk(s.land));
    if (!strOk(s) && !objOk) {
      return {
        code: "shape",
        reason: `${id}.${comp}.sound must be a non-empty string (≤ 80) or {step: [1–16 strings], land?: string}`,
        fix: "e.g. sound: 'wood' or sound: {step: ['step-1', 'step-2'], land: 'thud'}",
      };
    }
  }
  return null;
}

/** Resolve a surface name against @world.surface:<name> first, then BUILTIN_SURFACES. Returns null if unknown. */
export function resolveSurface(st, name) {
  if (typeof name !== "string" || !name) return null;
  const custom = st?.entities?.["@world"]?.c?.[`surface:${name}`];
  const base = Object.hasOwn(BUILTIN_SURFACES, name) ? BUILTIN_SURFACES[name] : null;
  if (custom && typeof custom === "object" && !Array.isArray(custom)) {
    return {
      name,
      friction: fin(custom.friction) ? custom.friction : (base?.friction ?? SURFACE_DEFAULTS.friction),
      bounce: fin(custom.bounce) ? custom.bounce : (base?.bounce ?? SURFACE_DEFAULTS.bounce),
      density: fin(custom.density) ? custom.density : (base?.density ?? SURFACE_DEFAULTS.density),
      sound: custom.sound !== undefined ? custom.sound : (base?.sound ?? SURFACE_DEFAULTS.sound),
      custom: true,
    };
  }
  if (base) return { name, ...base, custom: false };
  return null;
}

/** Resolve the effective surface for entity `id` (checks physics.surface then collider.surface). Returns null if none named/found. */
export function surfaceOf(st, id) {
  const c = st?.entities?.[id]?.c;
  if (!c) return null;
  const name = typeof c.physics?.surface === "string"
    ? c.physics.surface
    : typeof c.collider?.surface === "string"
      ? c.collider.surface
      : null;
  if (!name) return null;
  const s = resolveSurface(st, name);
  if (!s) return null;
  return {
    ...s,
    density: fin(c.physics?.density) ? c.physics.density : s.density,
  };
}

const COMBINE_RANK = { average: 0, min: 1, multiply: 2, max: 3 };
/** Combine two restitution/bounce coefficients according to PhysX/eidosim priority (average < min < multiply < max). */
export function combineRestitution(a, b, modeA = "max", modeB = "max") {
  const ra = COMBINE_RANK[modeA] ?? 3, rb = COMBINE_RANK[modeB] ?? 3;
  const mode = ra >= rb ? modeA : modeB;
  const x = fin(a) ? Math.max(0, Math.min(1, a)) : 0;
  const y = fin(b) ? Math.max(0, Math.min(1, b)) : 0;
  if (mode === "min") return Math.min(x, y);
  if (mode === "multiply") return x * y;
  if (mode === "average") return (x + y) * 0.5;
  return Math.max(x, y);
}

/** Deterministic fair-die angular velocity [wx, wy, wz] in rad/s seeded from a string (for physics.random: true). */
export function fairDieSpin(seed) {
  const s = String(seed ?? "");
  const h = (salt) => {
    let x = 2166136261 ^ salt;
    for (let i = 0; i < s.length; i++) {
      x ^= s.charCodeAt(i);
      x = Math.imul(x, 16777619);
    }
    x ^= x >>> 16;
    x = Math.imul(x, 0x85ebca6b);
    x ^= x >>> 13;
    return ((x >>> 0) / 4294967295) * 2 - 1; // [-1, 1]
  };
  // Each axis gets a non-trivial spin in [-9, -3] U [3, 9] rad/s so a tossed die tumbles fairly across faces.
  const axis = (salt) => {
    const u = h(salt);
    const sgn = u < 0 ? -1 : 1;
    return +(sgn * (3 + Math.abs(u) * 6)).toFixed(3);
  };
  return [axis(0x9e3779b1), axis(0x85ebca77), axis(0xc2b2ae3d)];
}

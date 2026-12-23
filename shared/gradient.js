// gradient: a colour field that takes a flat colour or a gradient written in place (@world.sky.color).
//   0xRRGGBB   or   { stops: [{at: 0..1, color: 0xRRGGBB}, …], blend: linear | smooth | step, space: oklab | srgb | linear }
// Godot's Gradient (offsets, colors, interpolation_mode, interpolation_color_space) with each offset kept beside its colour.
// Two stops at one place keep their written order and make a hard edge; outside the ends the end colours hold.
export const MAX_STOPS = 32;
export const BLENDS = Object.freeze(["linear", "smooth", "step"]), SPACES = Object.freeze(["oklab", "srgb", "linear"]);
export const GRADIENT_DEFAULTS = Object.freeze({ blend: "linear", space: "oklab" });

const bag = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isColor = (c) => Number.isInteger(c) && c >= 0 && c <= 0xffffff;
export const isGradient = (v) => bag(v) && Array.isArray(v.stops);

/** Why a value is no colour or gradient, in words after its address, or null. */
export function colorProblem(v) {
  if (typeof v === "number") return isColor(v) ? null : "is a colour 0xRRGGBB (0 to 16777215)";
  if (!bag(v)) return "is a colour 0xRRGGBB, or a gradient {stops: [{at, color}, …], blend, space}";
  const odd = Object.keys(v).find((k) => !["stops", "blend", "space"].includes(k));
  if (odd !== undefined) return `takes stops, blend and space, not '${odd}'`;
  if (!Array.isArray(v.stops) || v.stops.length < 1 || v.stops.length > MAX_STOPS) return `.stops is 1 to ${MAX_STOPS} stops {at, color}`;
  for (const [i, s] of v.stops.entries()) {
    if (bag(s) && "alpha" in s) return `.stops[${i}].alpha isn't taken: there is nothing behind the sky to see through to`;
    if (!bag(s) || Object.keys(s).some((k) => k !== "at" && k !== "color") || !Number.isFinite(s.at) || s.at < 0 || s.at > 1 || !isColor(s.color)) return `.stops[${i}] is {at: 0..1, color: 0xRRGGBB}`;
  }
  if (v.blend !== undefined && !BLENDS.includes(v.blend)) return `.blend is one of ${BLENDS.join(", ")}`;
  if (v.space !== undefined && !SPACES.includes(v.space)) return `.space is one of ${SPACES.join(", ")}`;
  return null;
}
/** A gradient with its blend and space written in: both are always stored, so a default that changes never recolours a world. */
export const withGradientDefaults = (v) => (isGradient(v) ? { ...GRADIENT_DEFAULTS, ...v } : v);

const toLin = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const toSrgb = (x) => (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);
const clamp1 = (x) => Math.min(1, Math.max(0, x));
/** 0xRRGGBB → linear [r, g, b], and back. */
export const linearOf = (c) => [16, 8, 0].map((k) => toLin(((c >> k) & 255) / 255));
export const hexOf = (lin) => lin.reduce((n, x) => n * 256 + Math.round(clamp1(toSrgb(clamp1(x))) * 255), 0);

const toOklab = ([r, g, b]) => { const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]; };
const fromOklab = ([L, a, b]) => { const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]; };
const INTO = { oklab: toOklab, srgb: (c) => c.map(toSrgb), linear: (c) => c }, OUT = { oklab: fromOklab, srgb: (c) => c.map((x) => toLin(clamp1(x))), linear: (c) => c };

/** A reader of a colour or gradient: at 0..1 → linear [r, g, b]. */
export function gradientReader(v) {
  const g = withGradientDefaults(isGradient(v) ? v : { stops: [{ at: 0, color: v }] });
  const stops = g.stops.map((s, i) => ({ at: s.at, i, lin: linearOf(s.color) })).sort((a, b) => a.at - b.at || a.i - b.i);
  for (const s of stops) s.c = INTO[g.space](s.lin);
  return (at) => {
    let hi = stops.findIndex((s) => s.at > at);
    if (hi === 0) return [...stops[0].lin];
    if (hi < 0) return [...stops.at(-1).lin];
    const a = stops[hi - 1], b = stops[hi]; if (g.blend === "step") return [...a.lin];
    let k = (at - a.at) / (b.at - a.at); if (g.blend === "smooth") k = k * k * (3 - 2 * k);
    return OUT[g.space](a.c.map((x, i) => x + (b.c[i] - x) * k)).map(clamp1);
  };
}
/** A colour or gradient as n linear colours from 0 to 1, both ends included: a Float32Array of n × 4 (the fourth is 1). */
export function gradientRamp(v, n = 256) {
  const read = gradientReader(v), out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) out.set([...read(i / (n - 1)), 1], i * 4);
  return out;
}

const rgb = (c) => Array.isArray(c) && c.length === 3 && c.every((x) => Number.isFinite(x) && x >= 0 && x <= 1);
/** A stored sky as it is read: the retired sky.gradient {top, horizon, bottom?} (linear [r, g, b]) is a two-stop `color`, mixed
 *  in linear light as the painted dome mixed it; `bottom` is dropped. A sky that holds both keeps its `color`. */
export function skyWithColor(sky) {
  if (!bag(sky) || !("gradient" in sky)) return sky;
  const { gradient: g, ...rest } = sky;
  if (rest.color === undefined && bag(g) && rgb(g.top) && rgb(g.horizon)) rest.color = { stops: [{ at: 0, color: hexOf(g.horizon) }, { at: 1, color: hexOf(g.top) }], blend: "linear", space: "linear" };
  return rest;
}

/** How bright a coloured sky is with its sun `elev` degrees above the horizon: as picked from 10° up, a little under half at
 *  sunset, a twentieth from 8° under it and all night. One rule for every sky the engine draws. */
export const NIGHT_SKY = 0.05;
export function skyBrightness(elev) { const k = clamp1((elev + 8) / 18); return NIGHT_SKY + (1 - NIGHT_SKY) * k * k * (3 - 2 * k); }

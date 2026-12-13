export const PLATE_W = 0.9;
export const PLATE_CAP_H = 30 * PLATE_W / 512;
export const TEXT_DEG = 0.6;
export const MAX_GROW = 3;
const PLATE_D0 = PLATE_CAP_H / Math.tan(TEXT_DEG * Math.PI / 180);
const FADE_FULL = 20, FADE_GONE = 30;

const REVEAL_FULL = 50, REVEAL_GONE = 60;
export const REVEAL_EASE_MS = 120;

const fade = (d, full, gone) => Math.min(1, Math.max(0, 1 - (d - full) / (gone - full)));

/** d = world distance eye→body (m); k = reveal level 0..1 (0 = normal). → { s: size factor, lw: sprite width (m),
 *  vis: opacity 0..1 } */
export function plateSize(d, k = 0) {
  const held = Math.max(1, d / PLATE_D0);
  const s0 = Math.min(MAX_GROW, held);
  const s = s0 + (held - s0) * k;
  const vis = fade(d, FADE_FULL, FADE_GONE) + (fade(d, REVEAL_FULL, REVEAL_GONE) - fade(d, FADE_FULL, FADE_GONE)) * k;
  return { s, lw: PLATE_W * s, vis };
}

export const CLEAR_BAND = 0.5, CLEAR_MARGIN = 0.12, CLEAR_MIN = 0.35, CLEAR_MAX = 1.2;
/** reach = the farthest (m) any counted own-body point lies from the plate's anchor → the clearance to write. */
export const ownClearance = (reach) => Math.min(CLEAR_MAX, Math.max(CLEAR_MIN, (Number.isFinite(reach) ? reach : 0) + CLEAR_MARGIN));
/** Farthest counted point from the anchor, over a flat [x,y,z,…] list in the body's own frame (anchor at [0,ay,0]).
 *  Points under ay − CLEAR_BAND are skipped. */
export function reachAbove(xyz, ay) {
  let best = 0;
  for (let i = 0; i + 2 < xyz.length; i += 3) {
    const y = xyz[i + 1];
    if (y < ay - CLEAR_BAND) continue;
    const r = Math.hypot(xyz[i], y - ay, xyz[i + 2]);
    if (r > best) best = r;
  }
  return best;
}
/** The depth pull (m) a plate's sprite writes: its body's clearance, plus — while revealing — enough to pass the eye
 *  (the shader clamps to the near plane), so held plates draw through everything. At k ≥ 0.5 it is past the eye.
 *  `d` is the body ROOT's distance (nameplate.js), so a plate well above a near root (an eye at its feet) can fall short. */
export const plateClear = (own, d, k = 0) => own + 2 * Math.max(0, d) * k;

/** Linear ramp toward held (1) or released (0), from level k0 at time t0 (ms), at REVEAL_EASE_MS per full swing. */
export const revealRamp = (held, t0, k0, now) => Math.min(1, Math.max(0, k0 + (held ? 1 : -1) * (now - t0) / REVEAL_EASE_MS));
/** The eased level the plates use (smoothstep of the ramp): no velocity jump at either end. */
export const revealEase = (r) => r * r * (3 - 2 * r);


export const PLATE_TEX_W = 512, PLATE_PAD_Y = 12, PLATE_PAD_X = 24, PLATE_MARGIN = 6;
/** ink = the name's {asc, desc, width}; ref = the reference glyphs' {asc, desc} (px, at the bake font) →
 *  { w, h: the canvas; pillW, pillH; top: the pill's top; baseline: where the name is drawn } (integer px) */
export function plateBox(ink, ref) {
  const asc = Math.ceil(Math.max(ink.asc || 0, ref.asc || 0)), desc = Math.ceil(Math.max(ink.desc || 0, ref.desc || 0));
  const pillH = asc + desc + 2 * PLATE_PAD_Y;
  const pillW = Math.min(PLATE_TEX_W - 2 * PLATE_MARGIN, Math.ceil(ink.width || 0) + 2 * PLATE_PAD_X);
  return { w: PLATE_TEX_W, h: pillH + 2 * PLATE_MARGIN, pillW, pillH, top: PLATE_MARGIN, baseline: PLATE_MARGIN + PLATE_PAD_Y + asc };
}

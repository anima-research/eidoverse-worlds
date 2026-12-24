// gridnode — the anti-aliased ground lines two materials share: the default ground's own tiles (core.js) and the
// builder's grid overlay (edit/edit-grid.js). Takes the TSL namespace as an argument, so it imports nothing.

/** How strongly a line is drawn at `coord` (a node, in cells: a line stands at every whole number), 0..1. `px` is the
 *  line's width in screen pixels. Where cells shrink towards a pixel the lines fade out, not alias into moiré. */
export function gridLine(T, coord, px = 1) {
  const perPixel = T.fwidth(coord);                                    // cells one pixel covers, per axis
  const toLine = T.abs(T.fract(coord.sub(0.5)).sub(0.5));              // distance to the nearest line, in cells
  const line = T.float(1).sub(T.smoothstep(perPixel.mul(px * 0.5), perPixel.mul(px * 0.5 + 1), toLine));
  const sparse = T.float(1).sub(T.smoothstep(0.12, 0.45, T.max(perPixel.x, perPixel.y)));
  return T.max(line.x, line.y).mul(sparse);
}

/** One line along an axis: how strongly it is drawn where `across` (a node: the distance from the line, in metres) is
 *  near zero. It never fades with distance: an axis is a landmark. */
export function axisLine(T, across, px = 2) {
  const perPixel = T.fwidth(across);
  return T.float(1).sub(T.smoothstep(perPixel.mul(px * 0.5), perPixel.mul(px * 0.5 + 1), T.abs(across)));
}

/** A line's strength by the angle it is seen at: `up` is the vertical part of the unit direction from the surface to the
 *  eye (1 looking straight down, 0 along the ground). Lines seen edge-on crowd into a shimmer, so they are let go. */
export const grazeFade = (T, up) => T.smoothstep(0.03, 0.2, T.abs(up));

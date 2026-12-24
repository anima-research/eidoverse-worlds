const OPEN_SEC = 1.4, TURN_SEC = 0.9, HURRY_SEC = 0.5;
const ease = (t) => t * t * (3 - 2 * t);

/** Lays a book as its state says, with no motion: a late arrival sees it as it is, not how it got there. */
export function layBook(h) {
  const { rig, target, vis } = h;
  Object.assign(vis, { open: target.open ? 1 : 0, side: target.side, spread: Math.min(target.spread, rig.maxPage), flight: null });
  rig.setPage(vis.spread); rig.setOpen(vis.open, vis.side);
}
/** Whether it lies shut, with nothing left to do. (Shut from its back it lies elsewhere for every opening.) */
export const atRest = ({ vis, target }) => !target.open && vis.open === 0 && !vis.flight && vis.side === target.side && (vis.side === 'front' || vis.spread === target.spread);
/** Whether it lies as its state says, shut or open. */
export const arrived = (h) => atRest(h) || (h.target.open && h.vis.open === 1 && !h.vis.flight && h.vis.spread === Math.min(h.rig.maxPage, h.target.spread));

/** Moves a book toward its state (`target`: {open, spread, side: the cover it is shut with}) by `dt` seconds, through `rig`. `vis` is what is
 *  drawn: {open: 0..1, side, spread, flight}. What is in the air lands before a cover moves, and doesn't turn round in the air.
 *  `cues`: open and close (h, the seconds the cover will travel), page (h, how many sheets go over). */
export function advanceBook(h, dt, cues = {}) {
  const { rig, target, vis } = h, step = Math.max(0, Math.min(0.1, dt || 0)), goal = Math.max(0, Math.min(rig.maxPage, target.spread));
  if (vis.flight) {
    const f = vis.flight; f.t = Math.min(1, f.t + step / f.sec);
    if (f.t < 1) { rig.poseTurn(f.back ? 1 - f.t : f.t, f.sheets); return; }
    vis.spread = f.to; vis.flight = null; rig.setPage(vis.spread); rig.prepare(Math.min(rig.maxPage, vis.spread + 1));
    return;
  }
  // one that lay shut elsewhere than it will is opened all the way first: half open it is on its way between the two places
  const want = target.open || (vis.toward === 1 && vis.open > 0 && vis.open < 1 && (vis.away || vis.side !== target.side)) ? 1 : 0;
  if (vis.open !== want) {
    if (vis.open === 0 && vis.spread !== goal) { vis.spread = goal; rig.setPage(goal, true); vis.away = vis.side === 'back'; }   // shut, nobody sees it leaf
    if (vis.open === 1) { vis.side = target.side; vis.away = false; }
    if (vis.toward !== want) { vis.toward = want; (want ? cues.open : cues.close)?.(h, Math.abs(want - vis.open) * OPEN_SEC); }
    vis.open = want ? Math.min(1, vis.open + step / OPEN_SEC) : Math.max(0, vis.open - step / OPEN_SEC);
    rig.setOpen(ease(vis.open), vis.side);
    return;
  }
  vis.toward = want;
  if (!want) { if (vis.spread !== goal || vis.side !== target.side) layBook(h); return; }
  const far = Math.abs(goal - vis.spread); if (!far) return;
  const sheets = far > 3 ? far : 1, back = goal < vis.spread, to = vis.spread + (back ? -sheets : sheets);
  vis.flight = { sheets, back, to, t: 0, sec: far === 1 ? TURN_SEC : sheets === 1 ? HURRY_SEC : 1 + 0.5 * Math.min(1, far / 60) };
  rig.prepare(to, vis.spread); if (back) rig.setPage(to);      // (what one was reading is seen until it is covered)
  rig.poseTurn(back ? 1 : 0, sheets); cues.page?.(h, sheets);
}

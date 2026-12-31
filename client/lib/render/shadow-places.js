// Pure shadow-atlas slot allocator for lamp-shadows.js: full-layer near places plus a 4x4 subdivided far layer.
// Ranks by distance to viewer only (never view direction, preventing shadow pop on camera turn) with STAY_M hysteresis
// and one reserved empty far slot so lamps can swap tiers without losing their current map mid-transition.
const FAR_SIDE = 4;
export const FAR_PLACES = FAR_SIDE * FAR_SIDE, STAY_M = 2;

/** How much of the texture `asking` lamps need where a viewer allows `most` near places: near places (doubling, so that adding lamps one by
 *  one seldom makes the texture again), and the far layer when they do not all fit. */
export function placesFor(asking, most) {
  if (!(asking > 0) || !(most > 0)) return { near: 0, far: 0 };
  let near = 1; while (near < Math.min(asking, most)) near *= 2;
  return { near: Math.min(near, most), far: asking > most ? FAR_PLACES : 0 };
}
/** The layers a texture of that many places has: two at least, as three makes a depth texture an array only from two. */
export const layersOf = ({ near, far }) => Math.max(2, near + (far ? 1 : 0));
/** The places themselves: the layer, and where the square is in it (`at` its corner from the top left, `side` its width, both of the layer's width). */
export function makePlaces({ near, far }) {
  const out = [];
  for (let i = 0; i < near; i++) out.push({ near: true, layer: i, at: [0, 0], side: 1, lamp: null, drawn: null });
  for (let i = 0; i < far; i++) out.push({ near: false, layer: near, at: [(i % FAR_SIDE) / FAR_SIDE, Math.floor(i / FAR_SIDE) / FAR_SIDE], side: 1 / FAR_SIDE, lamp: null, drawn: null });
  return out;
}

const free = (places, near) => places.find((p) => p.near === near && p.lamp === null) ?? null;
const take = (s, p) => { p.lamp = s; p.drawn = p.cache = null; s.next = p; };   // cache: what its map showed (shadow-cache.js)
/** Give up what a lamp holds. */
export function letGo(s) { for (const p of [s.place, s.next]) if (p?.lamp === s) { p.lamp = null; p.drawn = null; } s.place = s.next = null; }
/** The map a lamp was waiting for is drawn: it reads that one from now on. */
export function arrive(s) { const old = s.place; s.place = s.next; s.next = null; if (old) { old.lamp = null; old.drawn = null; } }

/** Seat the lamps that ask. Each: {s: {place, next, leaving}, tier, gap, key}: `gap` the metres from the viewer to where its light ends
 *  (below 0: they stand in it), `tier` 0 first. `s.next` is a place to draw, `s.place` the one it reads; `s.leaving` is set on a
 *  lamp there is no room for, whose place is its own until its light has faded (light-rig.js). */
export function seatLamps(asking, places) {
  const by = (bonus) => (a, b) => a.tier - b.tier || (a.gap - bonus(a)) - (b.gap - bonus(b)) || (a.key < b.key ? -1 : 1);
  const ranked = [...asking].sort(by((x) => (x.s.place || x.s.next ? STAY_M : 0))), room = places.length - (places.at(-1)?.near === false ? 1 : 0), kept = ranked.slice(0, room);
  for (const x of ranked) x.s.leaving = false;
  for (const x of ranked.slice(room)) { if (x.s.next) { x.s.next.lamp = null; x.s.next = null; } x.s.leaving = true; }
  const isNear = (s) => (s.next ?? s.place)?.near === true, nNear = places.reduce((n, p) => n + (p.near ? 1 : 0), 0);
  const near = new Set([...kept].sort(by((x) => (isNear(x.s) ? STAY_M : 0))).slice(0, nNear));
  for (const x of kept) if (!x.s.place && !x.s.next) { const p = (near.has(x) && free(places, true)) || free(places, false) || free(places, true); if (p) take(x.s, p); }
  for (const x of kept) {
    if (!near.has(x) || x.s.next || x.s.place?.near !== false) continue;
    const p = free(places, true); if (p) { take(x.s, p); continue; }
    const back = free(places, false), gone = back && kept.find((y) => !near.has(y) && !y.s.next && y.s.place?.near === true);
    if (gone) take(gone.s, back);   // it moves out first; its place is free once its smaller map is drawn
  }
}

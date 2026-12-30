// footing: what holds a tracked body up, as far as the authority can know it, worked out from the moves it accepts and never
// from what a client says. Only a body with nothing under it needs remembering: `air` on its record, {y: how high it last had
// something, t: when that was}. A wrong refusal costs an honest person their reach and a missed one costs little, so whatever
// the authority can't be sure of counts as something.
import { MOVER, bodyScale } from "../../mover.js";
import { routeOf, toWorld } from "../../climb.js";
import { zonesOf, zonesAt, waterVolumes, worldLevelAt, mediumOf } from "../../zone.js";
import { livePoses, worldPose } from "../sim-layer.js";
import { CTX } from "./ctx.js";
import { geomE } from "./catalogue.js";
import { ancestors } from "./math.js";
import { may } from "./rights.js";
import { VOLATILE } from "./storage.js";
import { groundOf, groundReady, hitsIx, near, spatial, supportBelow } from "./spatial.js";

/** A body with nothing under it may be `rise` m over where it last had something for `free` s (a jump is 1 m and 0.7 s; the
 *  hardest blast throws 3.3 m), and after that the most it may be comes down by `sink` m/s: slower than any fall, a page
 *  drawing one frame a second included. */
export const AIR = Object.freeze({ rise: 4, free: 2, sink: 1 });
const EDGE = 0.5, AROUND = 40;

/** The water's level at a point (its volumes and zones over the world's `lv`), or null. */
const ZONES = new WeakMap();
function levelAt(st, lv, p, now = null, local = false) {
  if (lv == null && !local) return null;
  let z = ZONES.get(st.entities); if (!z) { const zs = zonesOf(st); ZONES.set(st.entities, (z = { zs, volumes: waterVolumes(zs) })); }
  const zs = z.zs.hasMoving && now != null ? zonesAt(st, z.zs, now) : z.zs;
  const volumes = zs === z.zs ? z.volumes : waterVolumes(zs);
  if (local) {
    const m = mediumOf(p, zs, { volumes });
    if (m.medium === "water") return m.level;
    if (volumes.waters.length) { const below = mediumOf([p[0], p[1] - 1, p[2]], zs, { volumes }); if (below.medium === "water" && below.body !== "@world" && below.level <= p[1]) return below.level; }
  }
  return lv == null ? null : worldLevelAt(p, zs, lv, { volumes });
}

const LOOSE = new WeakMap();
/** What in this world may be somewhere, or some shape, the record doesn't say: a thing that moves by itself or opens, one
 *  whose model isn't measured here, a climb route. [{pos, route?}], read once per world state and catalogue. */
function looseThings(st) {
  const had = LOOSE.get(st.entities), ver = CTX.cat.version ?? 0; if (had && had.cat === CTX.cat && had.ver === ver) return had.out;
  const out = [], moves = (c) => c && (c.openable || Object.keys(c).some((k) => k === "motion" || k.startsWith("motion:")));
  for (const [id, e] of Object.entries(st.entities)) { if (id === "@world") continue;
    const route = routeOf(e.c.climb), unread = e.c.model !== undefined && !geomE(e);
    const moving = moves(e.c) || ancestors(st, id).some((k) => moves(st.entities[k]?.c));
    if (route || unread || moving) { const p = worldPose(st, id); if (p) out.push({ pos: p.pos, unsure: !route || unread || moving, route: route && route.points.map((q) => toWorld(p, q)), reach: route?.reach }); } }
  if (!VOLATILE.has(st.entities)) LOOSE.set(st.entities, { cat: CTX.cat, ver, out }); return out;
}
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** Does anything hold a body up at `p`, or can the authority not tell? */
function held(w, st, p, s, now = null) {
  if (!groundReady(st)) return true;
  const low = p[1] - MOVER.body.clear * s;
  if (supportBelow(st, p[0], p[2], p[1]).y >= low - 0.02) return true;
  const level = levelAt(st, groundOf(st).level, p, now, true);
  if (level != null && p[1] <= level + 1) return true;
  const feet = { min: [p[0] - EDGE, low, p[2] - EDGE], max: [p[0] + EDGE, p[1] + 0.1, p[2] + EDGE] };
  // a model is measured as boxes: anywhere in its own is close enough to a floor of it
  for (const id of near(st, feet.min, feet.max)) if (st.entities[id].c.model !== undefined || spatial(st).rec.get(id)?.surfs.length === 0 || hitsIx(st, feet, id, 0)) return true;
  if (Object.keys(w.presence.drives ?? {}).length) return true;
  for (const t of looseThings(st)) { if (t.unsure && flat(t.pos, p) < AROUND) return true;
    if (t.route) for (let i = 1; i < t.route.length; i++) { const a = t.route[i - 1], d = t.route[i].map((v, k) => v - a[k]), n = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
      const k = n > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / n)) : 0;
      if (Math.hypot(...a.map((v, q) => v + d[q] * k - p[q])) <= t.reach + 1) return true; } }
  return Object.values(livePoses(w.sim())).some((b) => flat(b.pos, p) < 6);
}

/** Where a body stands to go on from `from` (its record) to `to`: {air} for its record (undefined: something holds it), or
 *  {fell: [x, y, z]}: it has hung there too long, and this is the ground under where it was. */
export function footing(w, st, actor, me, to, size, now) {
  if (may(st, actor, "fly") || w.present?.().some((p) => p.id === actor && p.fly) || held(w, st, to, bodyScale(size?.scale), w.now())) return {};
  const air = me.air ?? { y: me.at[1], t: now }, over = Math.max(0, (now - air.t) / 1000 - AIR.free);
  if (to[1] <= air.y + AIR.rise - AIR.sink * over + 1e-6) return { air };
  return { fell: [me.at[0], supportBelow(st, me.at[0], me.at[2], me.at[1]).y, me.at[2]] };
}
/** The body (and what it holds) is at `at` from now on, to the authority: the ground it fell to. Its time in the air goes on
 *  counting until a move of its own has something under it, so hanging on up there is refused at once. */
export function letFall(w, actor, me, at, now) {
  w.presence.bodies[actor] = { ...me, at, ts: now, air: { y: at[1], t: me.air?.t ?? now } };
  for (const h of Object.values(w.presence.holds)) if (h.by === actor) h.pose.pos = h.pose.pos.map((n, i) => n + at[i] - me.at[i]);
  w.presenceDirty = true;
  return w.presence.bodies[actor];
}
export { levelAt };

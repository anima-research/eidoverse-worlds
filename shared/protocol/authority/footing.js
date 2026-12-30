// footing: where a tracked body's hands reach from, worked out by the authority from what holds it up (never from what a
// client claims in its pose). `move` is never refused for being in the air and the body record is never mutated; only when an
// actor without `fly` uses their hands while nothing supports them is their reach projected to the ground below for that
// action. A wrong projection costs an honest person their reach and a missed one costs little, so whatever the authority
// can't be sure of counts as support.
import { MOVER, bodyScale } from "../../mover.js";
import { routeOf, toWorld } from "../../climb.js";
import { zonesOf, zonesAt, waterVolumes, worldLevelAt, mediumOf, worldPoseAt } from "../../zone.js";
import { livePoses, worldPose } from "../sim-layer.js";
import { CTX } from "./ctx.js";
import { geomE } from "./catalogue.js";
import { ancestors } from "./math.js";
import { may } from "./rights.js";
import { VOLATILE } from "./storage.js";
import { groundOf, groundReady, hitsIx, near, spatial, supportBelow } from "./spatial.js";

const EDGE = 0.5, AROUND = 40;
const JUMP_HEIGHT = (MOVER.jump.speed ** 2) / (2 * MOVER.fall.gravity);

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
 *  whose model isn't measured here, a climb route. Cached once per world state and catalogue. */
function looseThings(st) {
  const had = LOOSE.get(st.entities), ver = CTX.cat.version ?? 0; if (had && had.cat === CTX.cat && had.ver === ver) return had.out;
  const out = [], moves = (c) => c && (c.openable || Object.keys(c).some((k) => k === "motion" || k.startsWith("motion:")));
  for (const [id, e] of Object.entries(st.entities)) { if (id === "@world") continue;
    const route = routeOf(e.c.climb), unread = e.c.model !== undefined && !geomE(e);
    const moving = moves(e.c) || ancestors(st, id).some((k) => moves(st.entities[k]?.c));
    if (route || unread || moving) { const p = worldPose(st, id); if (p) out.push({ id, pos: p.pos, moving, unsure: unread || moving, route: route && route.points.map((q) => toWorld(p, q)), reach: route?.reach }); } }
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
  for (const t of looseThings(st)) {
    if (t.unsure) { const pos = t.moving ? (worldPoseAt(st, t.id, now)?.pos ?? t.pos) : t.pos; if (flat(pos, p) < AROUND) return true; }
    if (t.route) for (let i = 1; i < t.route.length; i++) { const a = t.route[i - 1], d = t.route[i].map((v, k) => v - a[k]), n = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
      const k = n > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / n)) : 0;
      if (Math.hypot(...a.map((v, q) => v + d[q] * k - p[q])) <= t.reach + 1) return true; } }
  return Object.values(livePoses(w.sim())).some((b) => flat(b.pos, p) < 6);
}

/** Pure reach projection for body record `b`: returns `b` as-is when the actor may fly, is actively carried (`present().carried`),
 *  or has support under `b.at`; otherwise clamps `at[1]` to at most one jump (`JUMP_HEIGHT`) above the ground below (`supportBelow`). */
export function footing(w, st, actor, b) {
  if (!b || !Array.isArray(b.at)) return b;
  if (may(st, actor, "fly") || w.present?.().some((p) => p.id === actor && (p.fly || p.carried)) || held(w, st, b.at, bodyScale(b.size?.scale), w.now())) return b;
  const cap = supportBelow(st, b.at[0], b.at[2], b.at[1]).y + JUMP_HEIGHT;
  return b.at[1] <= cap ? b : { ...b, at: [b.at[0], cap, b.at[2]] };
}
export { levelAt };

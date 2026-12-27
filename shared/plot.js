// Guest `plot` sandbox helpers (spec §5.8):
// - Containment, priority/tie-break selection, world-to-plot local transform
// - Component allowlist ("looks", "props", "interactive", explicit names) + forbidden fields
// - Geometry/collider AABB fit inside plot.zone (NEVER refuses light/sound/particle range/radius)
// - Reach clamping (clampPlotReach) for lights/audio/particles
// - clearEmptyAfter sweeper (sweepEmptyPlotCreators)

import { worldPose, offChain } from "./protocol/sim-layer.js";
import { qRotate, qConj } from "./rot.js";
import { baseOf, COMPONENTS } from "./protocol/component-spec.js";
import { isValidTagPattern } from "./tags.js";
import { ancestors, descendants, ownAabb, worldT } from "./protocol/authority/math.js";
import { creatorOf } from "./protocol/authority/rights.js";
import { delOp } from "./protocol/authority/storage.js";
import { UP } from "./protocol/authority/ctx.js";

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const v3 = (x) => Array.isArray(x) && x.length === 3 && x.every(fin);

export const PLOT_DEFAULTS = Object.freeze({
  who: "basic",
  allow: Object.freeze(["looks", "props"]),
  maxThings: 32,
  maxPerPerson: 8,
  reach: 8,
  clearEmptyAfter: 0,
});

export const PLOT_CATEGORIES = Object.freeze({
  looks: new Set([
    "transform", "parent", "object-root", "label", "description", "model", "mesh",
    "material", "picture", "decal", "text", "story", "light", "sound", "particles",
    "mirror", "pivot", "hidden", "clickthrough", "tags", "render", "shader",
  ]),
  props: new Set([
    "collider", "physics", "grabbable", "home", "openable", "motion", "socket",
    "station", "places", "climb", "water", "wind", "stops", "timeline", "bind",
    "look-at", "constraint", "instrument",
  ]),
  interactive: new Set([
    "reactions", "events", "trigger", "var", "rule", "timer", "state-machine",
    "params", "teleporter", "link", "license", "lever",
  ]),
});

export const PLOT_ALWAYS_FORBIDDEN = new Set([
  "plot", "spawn-point", "script", "live-pose", "lock", "voice-relay",
]);

export const PLOT_CHAT_MUTED_COMPS = new Set([
  "text", "label", "description", "story",
]);

/** Validate a `plot` component value. Returns null when valid, else { code, reason, fix }. */
export function checkPlotDef(st, id, comp, v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return {
      code: "shape",
      reason: `${id}.${comp} must be an object {who?, allow?, maxThings?, maxPerPerson?, reach?, clearEmptyAfter?}`,
      fix: "e.g. {who: 'basic', allow: ['looks', 'props'], maxThings: 32, maxPerPerson: 8, reach: 8}",
    };
  }
  if (v.allow !== undefined) {
    if (!Array.isArray(v.allow) || v.allow.length === 0 || v.allow.length > 64) {
      return { code: "shape", reason: `${id}.${comp}.allow must be a non-empty array (1–64 entries)`, fix: "e.g. allow: ['looks', 'props']" };
    }
    for (const item of v.allow) {
      if (typeof item !== "string") {
        return { code: "shape", reason: `${id}.${comp}.allow entries must be strings`, fix: "use 'looks', 'props', 'interactive', or a component name" };
      }
      if (!Object.hasOwn(PLOT_CATEGORIES, item) && !Object.hasOwn(COMPONENTS, item)) {
        return { code: "shape", reason: `${id}.${comp}.allow: unknown entry '${item}'`, fix: "use 'looks', 'props', 'interactive', or a registered component name" };
      }
    }
  }
  if (v.maxThings !== undefined && !(Number.isInteger(v.maxThings) && v.maxThings >= 1 && v.maxThings <= 500)) {
    return { code: "bounds", reason: `${id}.${comp}.maxThings must be an integer 1..500`, fix: "set maxThings between 1 and 500 (default 32)" };
  }
  if (v.maxPerPerson !== undefined && !(Number.isInteger(v.maxPerPerson) && v.maxPerPerson >= 1 && v.maxPerPerson <= 500)) {
    return { code: "bounds", reason: `${id}.${comp}.maxPerPerson must be an integer 1..500`, fix: "set maxPerPerson between 1 and 500 (default 8)" };
  }
  if (v.reach !== undefined && !(fin(v.reach) && v.reach >= 0 && v.reach <= 50)) {
    return { code: "bounds", reason: `${id}.${comp}.reach must be 0..50 m`, fix: "set reach between 0 and 50 (default 8)" };
  }
  if (v.clearEmptyAfter !== undefined && !(fin(v.clearEmptyAfter) && v.clearEmptyAfter >= 0 && v.clearEmptyAfter <= 604800)) {
    return { code: "bounds", reason: `${id}.${comp}.clearEmptyAfter must be 0..604800 s`, fix: "set clearEmptyAfter between 0 and 604800 (default 0 = never)" };
  }
  if (v.who !== undefined && typeof v.who === "string" && v.who.startsWith("tag:")) {
    if (!isValidTagPattern(v.who.slice(4))) {
      return { code: "shape", reason: `${id}.${comp}.who: invalid tag pattern ${JSON.stringify(v.who)}`, fix: "e.g. 'tag:team:red'" };
    }
  }
  return null;
}

/** Normalized plot config with defaults applied. */
export function plotConfig(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  return {
    who: p.who !== undefined ? p.who : PLOT_DEFAULTS.who,
    allow: Array.isArray(p.allow) ? p.allow : PLOT_DEFAULTS.allow,
    maxThings: Number.isInteger(p.maxThings) ? p.maxThings : PLOT_DEFAULTS.maxThings,
    maxPerPerson: Number.isInteger(p.maxPerPerson) ? p.maxPerPerson : PLOT_DEFAULTS.maxPerPerson,
    reach: fin(p.reach) ? p.reach : PLOT_DEFAULTS.reach,
    clearEmptyAfter: fin(p.clearEmptyAfter) ? p.clearEmptyAfter : PLOT_DEFAULTS.clearEmptyAfter,
  };
}

/** Convert world point `worldPos` into `plotId`'s local frame (accounting for plot pose & scale). */
export function toPlotLocal(st, plotId, worldPos, { poseOf = (id) => worldPose(st, id) } = {}) {
  const pose = poseOf(plotId);
  if (!pose) return null;
  const q = Array.isArray(pose.q) && pose.q.length === 4 ? pose.q : [0, 0, 0, 1];
  const sc = v3(pose.scale) ? pose.scale : [1, 1, 1];
  const d = qRotate(qConj(q), [worldPos[0] - pose.pos[0], worldPos[1] - pose.pos[1], worldPos[2] - pose.pos[2]]);
  return [d[0] / (sc[0] || 1), d[1] / (sc[1] || 1), d[2] / (sc[2] || 1)];
}

/** All active (non-disabled) box-zone plots, sorted winning-first: highest `zone.priority`, then lexicographic `id` ascending. */
export function plotsOf(st, { poseOf = (id) => worldPose(st, id) } = {}) {
  const out = [];
  for (const id of Object.keys(st?.entities ?? {})) {
    if (id === "@world") continue;
    const c = st.entities[id]?.c ?? {};
    const p = c.plot, z = c.zone;
    if (!p || typeof p !== "object" || z?.shape !== "box" || z.global === true || !v3(z.size) || offChain(st, id)) continue;
    const pose = poseOf(id);
    if (!pose) continue;
    const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1];
    const q = Array.isArray(pose.q) && pose.q.length === 4 ? [...pose.q] : [0, 0, 0, 1];
    const priority = Number.isInteger(z.priority) ? z.priority : 0;
    const size = z.size.map((x, i) => Math.abs(x) * scale[i]);
    const localSize = z.size.map(Math.abs);
    const toLocalScaled = (pt) => qRotate(qConj(q), [pt[0] - pose.pos[0], pt[1] - pose.pos[1], pt[2] - pose.pos[2]]);
    out.push({ id, priority, plot: plotConfig(p), zone: z, center: [...pose.pos], q, scale, size, localSize, toLocalScaled });
  }
  return out.sort((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Does `worldPos` lie inside plot entry `p` (with tiny epsilon slack)? */
export function inPlotEntry(p, worldPos, eps = 1e-4) {
  if (!p || !v3(worldPos)) return false;
  const l = p.toLocalScaled(worldPos);
  return Math.abs(l[0]) <= p.size[0] / 2 + eps
    && Math.abs(l[1]) <= p.size[1] / 2 + eps
    && Math.abs(l[2]) <= p.size[2] / 2 + eps;
}

/** Winning plot containing `worldPos` (highest zone.priority, tie-break lexicographic id), or null. */
export function plotContainingPoint(st, worldPos, { poseOf = (id) => worldPose(st, id) } = {}) {
  for (const p of plotsOf(st, { poseOf })) {
    if (inPlotEntry(p, worldPos)) return p;
  }
  return null;
}

/** Nearest ancestor `plotId` of entity `id` (excluding `id` itself), or null if `id` is not inside a plot. */
export function plotOfEntity(st, id) {
  if (!st?.entities?.[id] || id === "@world") return null;
  for (const anc of ancestors(st, id)) {
    if (st.entities[anc]?.c?.plot && typeof st.entities[anc].c.plot === "object") return anc;
  }
  return null;
}

/** Does `plot` allow writing component `comp` with `value`? Returns null if allowed, else { code: "plot-restricted", reason, fix }. */
export function plotAllowsComponent(rawPlot, comp, value) {
  const base = baseOf(comp);
  if (PLOT_ALWAYS_FORBIDDEN.has(base)) {
    return {
      code: "plot-restricted",
      reason: `'${comp}' is not allowed inside a plot`,
      fix: "remove this component or build outside a guest plot",
    };
  }
  const cfg = plotConfig(rawPlot);
  const allowed = new Set();
  // Core structural components always allowed for entities inside a plot
  allowed.add("transform");
  allowed.add("parent");
  allowed.add("object-root");
  for (const entry of cfg.allow) {
    if (Object.hasOwn(PLOT_CATEGORIES, entry)) {
      for (const c of PLOT_CATEGORIES[entry]) allowed.add(c);
    } else {
      allowed.add(entry);
    }
  }
  if (!allowed.has(base)) {
    return {
      code: "plot-restricted",
      reason: `this plot does not allow '${comp}' (plot.allow: ${cfg.allow.join(", ")})`,
      fix: `use a component permitted by this plot (${cfg.allow.join(", ")}), or ask the world owner to widen plot.allow`,
    };
  }
  // Specific forbidden fields inside plots (spec §5.8 §3)
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if (base === "render" && (value.mask !== undefined || value.window !== undefined || value.onlyThrough !== undefined)) {
      return { code: "plot-restricted", reason: "render.{mask, window, onlyThrough} are not allowed inside a plot", fix: "remove mask/window/onlyThrough from render" };
    }
    if (base === "shader" && value.last !== undefined) {
      return { code: "plot-restricted", reason: "shader.last is not allowed inside a plot", fix: "remove shader.last" };
    }
    if (base === "station" && value.leaveBy === "script") {
      return { code: "plot-restricted", reason: "station.leaveBy: 'script' is not allowed inside a plot", fix: "use leaveBy: 'jump' or 'menu'" };
    }
    if (value.space === "hud") {
      return { code: "plot-restricted", reason: "space: 'hud' is not allowed inside a plot", fix: "use world-space placement inside the plot" };
    }
    if (["var", "timer", "timeline", "state-machine"].includes(base) && value.keep !== undefined && value.keep !== "live") {
      return { code: "plot-restricted", reason: `${comp}.keep must be 'live' inside a plot (got '${value.keep}')`, fix: "use keep: 'live' or omit keep" };
    }
    if (base === "trigger" && value.follow !== undefined && value.follow !== null) {
      return { code: "plot-restricted", reason: "trigger.follow is not allowed inside a plot", fix: "remove trigger.follow" };
    }
    if (base === "rule" && Array.isArray(value.do)) {
      const badAct = value.do.find((a) => a && typeof a === "object" && (a.do === "tag" || a.do === "submit-score" || a.do === "spawn" || String(a.do ?? "").startsWith("tag")));
      if (badAct) {
        return { code: "plot-restricted", reason: `rule action '${badAct.do}' is not allowed inside a plot`, fix: "remove restricted actions (tag, submit-score, spawn) from in-plot rules" };
      }
    }
  }
  return null;
}

/** Check whether entity `entityId`'s origin and physical geometry/collider AABB fit inside `plotId`'s box zone.
 *  CRITICAL (spec §5.8): NEVER refuses a guest's light, sound, or particle for its `range`/`radius`!
 *  Returns `{ ok: true }` or `{ ok: false, reason }`. */
export function entityFitsPlot(st, plotId, entityId, { poseOf = (id) => worldPose(st, id) } = {}) {
  const plotEnt = st?.entities?.[plotId];
  const z = plotEnt?.c?.zone;
  if (!plotEnt || z?.shape !== "box" || !v3(z.size)) return { ok: false, reason: `plot '${plotId}' has no box zone` };
  const pose = poseOf(plotId);
  if (!pose) return { ok: false, reason: `plot '${plotId}' has no pose` };
  const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1];
  const q = Array.isArray(pose.q) && pose.q.length === 4 ? pose.q : [0, 0, 0, 1];
  const size = z.size.map((x, i) => Math.abs(x) * scale[i]);
  const toLocalScaled = (pt) => qRotate(qConj(q), [pt[0] - pose.pos[0], pt[1] - pose.pos[1], pt[2] - pose.pos[2]]);
  const pEntry = { size, toLocalScaled };

  const wt = worldT(st, entityId);
  if (!wt) return { ok: true };
  if (!inPlotEntry(pEntry, wt.pos)) {
    return { ok: false, reason: `${entityId} at [${wt.pos.map((n) => +n.toFixed(3)).join(", ")}] lies outside plot '${plotId}'` };
  }

  // Only check physical geometry/collider AABB (mesh / model); never light/sound/particles range/radius!
  const aabb = ownAabb(st, entityId);
  if (aabb) {
    for (const x of [aabb.min[0], aabb.max[0]]) {
      for (const y of [aabb.min[1], aabb.max[1]]) {
        for (const zc of [aabb.min[2], aabb.max[2]]) {
          if (!inPlotEntry(pEntry, [x, y, zc], 1e-3)) {
            return { ok: false, reason: `${entityId}'s geometry/collider extends outside plot '${plotId}'` };
          }
        }
      }
    }
  }
  return { ok: true };
}

/** Clamp an in-plot light/sound/particle `range` or `radius` to `plot.zone` half-extent + `plot.reach`.
 *  Accepts either a plot config `{ reach, zone? }` or an entity's components `{ plot, zone }`. */
export function clampPlotReach(plotOrZone, range) {
  if (!fin(range) || range < 0) return 0;
  const rawPlot = plotOrZone?.plot ?? plotOrZone;
  const reach = fin(rawPlot?.reach) ? Math.max(0, Math.min(50, rawPlot.reach)) : PLOT_DEFAULTS.reach;
  const z = plotOrZone?.zone;
  let zoneExtent = 0;
  if (z && v3(z.size)) {
    zoneExtent = Math.max(Math.abs(z.size[0]), Math.abs(z.size[1]), Math.abs(z.size[2])) / 2;
  } else if (v3(plotOrZone?.size)) {
    zoneExtent = Math.max(Math.abs(plotOrZone.size[0]), Math.abs(plotOrZone.size[1]), Math.abs(plotOrZone.size[2])) / 2;
  }
  return Math.min(range, zoneExtent + reach);
}

/** Sweep disconnected creators' entities inside `plotId` once they have been offline >= `plot.clearEmptyAfter` seconds.
 *  Keeps online creators' things intact. Tracks disconnect times in `w.__plotDisconnected` (or reads `disconnectedAt`).
 *  Returns `{ swept: string[], kept: string[] }`. */
export function sweepEmptyPlotCreators(w, plotId, now = w.now(), onlineActors = new Set(), { disconnectedAt = null } = {}) {
  const st = w.state();
  const plotEnt = st?.entities?.[plotId];
  const rawPlot = plotEnt?.c?.plot;
  if (!rawPlot || typeof rawPlot !== "object") return { swept: [], kept: [] };
  const cfg = plotConfig(rawPlot);
  if (!(cfg.clearEmptyAfter > 0)) return { swept: [], kept: [] };

  const online = onlineActors instanceof Set ? onlineActors : new Set(onlineActors ?? []);
  const kids = descendants(st, plotId);
  if (!kids.length) return { swept: [], kept: [] };

  const byPlot = (w.__plotDisconnected ??= new Map());
  let discMap = byPlot.get(plotId);
  if (!discMap) byPlot.set(plotId, (discMap = new Map()));

  // Clear disconnect timer for anyone currently online
  for (const actor of online) discMap.delete(actor);

  const graceMs = cfg.clearEmptyAfter * 1000;
  const toSweep = [];
  const kept = [];

  for (const id of kids) {
    const creator = creatorOf(w, id)?.rights ?? creatorOf(w, id)?.by ?? null;
    if (!creator || online.has(creator)) {
      kept.push(id);
      continue;
    }
    let since;
    if (disconnectedAt instanceof Map && disconnectedAt.has(creator)) {
      since = disconnectedAt.get(creator);
    } else if (disconnectedAt && typeof disconnectedAt === "object" && Object.hasOwn(disconnectedAt, creator)) {
      since = disconnectedAt[creator];
    } else if (discMap.has(creator)) {
      since = discMap.get(creator);
    } else {
      discMap.set(creator, now);
      since = now;
    }
    if (now - since >= graceMs) toSweep.push(id);
    else kept.push(id);
  }

  if (!toSweep.length) return { swept: [], kept };

  // Delete children before parents (sort by ancestor depth descending)
  const depthOf = (id) => ancestors(st, id).length;
  toSweep.sort((a, b) => depthOf(b) - depthOf(a));

  const ops = toSweep.map((id) => delOp(id));
  const plan = UP.admit(w, st, { actor: "system", cap: { kind: "system", ids: toSweep, comps: [undefined] } }, ops);
  const act = w.append(UP.requestEntry(w, "system", "plot-sweep", { plot: plotId, swept: toSweep }));
  UP.changeEntry(w, plan, act);
  return { swept: toSweep, kept };
}

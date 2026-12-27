// shared/teleporter.js — intra-world teleporter (1/s anti-ping-pong latch),
// spawn-point checkpoints (@person:<actor>/checkpoint.id in w.play), and link Door-Card.
import { worldPose, offChain } from "./protocol/sim-layer.js";
import { r3 } from "./protocol/round.js";
import { qHeading } from "./rot.js";
import { MOVER } from "./mover.js";
import { spawnsOf, fallBackOf } from "./spawn.js";
import { pointInZone, triggerZoneOf } from "./trigger.js";
import { getPersonTags, matchesWho } from "./tags.js";
import { admits, roleOf } from "./protocol/authority/rights.js";

export const TELEPORTER_LATCH_MS = 1000;
const DEFAULT_ENTER_RADIUS = 1.5;

/** True iff `s` is a well-formed `https://` URL string. */
export function isHttpsUrl(s) {
  if (typeof s !== "string" || !s.startsWith("https://")) return false;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && u.hostname.length > 0;
  } catch {
    return false;
  }
}

/** Validate `link` component definition: refuses non-https `server`/`url` or `url` paired with `on: "enter"`. */
export function checkLinkDef(_s, id, comp, v) {
  const at = `${id}.${comp}`;
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. {world: 'hub', title: 'Hub'} or {url: 'https://example.org', title: 'Docs'}" };
  }
  if (v.server !== undefined && !isHttpsUrl(v.server)) {
    return { code: "shape", reason: `${at}.server must be an https:// URL`, fix: "use an https:// server URL (e.g. 'https://worlds.example.org')" };
  }
  if (v.url !== undefined && !isHttpsUrl(v.url)) {
    return { code: "shape", reason: `${at}.url must be an https:// URL`, fix: "use an https:// URL (e.g. 'https://example.org')" };
  }
  if (v.url !== undefined && v.on === "enter") {
    return { code: "shape", reason: `${at}: external url requires on: 'use' (never auto-opens on enter)`, fix: "omit on or set on: 'use'" };
  }
  return null;
}

/** Validate `license` component definition: refuses non-https `url`. */
export function checkLicenseDef(_s, id, comp, v) {
  const at = `${id}.${comp}`;
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. {copy: 'yes', train: 'no', credit: 'Author'}" };
  }
  if (v.url !== undefined && !isHttpsUrl(v.url)) {
    return { code: "shape", reason: `${at}.url must be an https:// URL`, fix: "use an https:// license URL" };
  }
  return null;
}

/** Check whether `actor` satisfies a `who` roleOrTag filter. */
export function actorMeetsWho(st, play, actor, who) {
  if (who === undefined || who === null) return true;
  if (typeof who === "string" && who.startsWith("tag:")) {
    return matchesWho(who, roleOf(st, actor), getPersonTags(play, actor));
  }
  return admits(st, actor, who);
}

/** Build the Door-Card payload for a `link` entity. Always sets `confirmRequired: true`. */
export function buildDoorCard(st, id) {
  const e = st?.entities?.[id];
  const link = e?.c?.link;
  if (!link || typeof link !== "object") return null;
  const title = typeof link.title === "string" && link.title.trim()
    ? link.title.trim()
    : (typeof e.c.label === "string" && e.c.label.trim() ? e.c.label.trim() : (link.world ?? link.url ?? id));
  return {
    ...(link.world !== undefined ? { world: link.world } : {}),
    ...(link.server !== undefined ? { server: link.server } : {}),
    ...(link.spawn !== undefined ? { spawn: link.spawn } : {}),
    ...(link.url !== undefined ? { url: link.url } : {}),
    title,
    confirmRequired: true,
  };
}

/** Resolve a teleporter's destination `{ pos, yaw, targetId }` from `to` or `place`. */
export function resolveTeleporterTarget(st, teleporterId) {
  const e = st?.entities?.[teleporterId];
  const tp = e?.c?.teleporter;
  if (!tp || typeof tp !== "object") return null;
  if (typeof tp.to === "string" && st.entities[tp.to] && !offChain(st, tp.to)) {
    const pose = worldPose(st, tp.to);
    if (pose && Array.isArray(pose.pos)) {
      return {
        pos: [r3(pose.pos[0]), r3(pose.pos[1]), r3(pose.pos[2])],
        yaw: r3(qHeading(pose.q ?? [0, 0, 0, 1])),
        targetId: tp.to,
      };
    }
  }
  if (typeof tp.place === "string" && tp.place.length > 0) {
    const spawns = spawnsOf(st);
    const hit = spawns.find((s) => s.id === tp.place || s.title === tp.place || s.group === tp.place || s.team === tp.place);
    if (hit) {
      return {
        pos: [r3(hit.pos[0]), r3(hit.pos[1]), r3(hit.pos[2])],
        yaw: r3(hit.yaw ?? 0),
        targetId: hit.id,
      };
    }
    const worldPlace = st.entities["@world"]?.c?.places?.[tp.place];
    if (worldPlace && Array.isArray(worldPlace.pos) && worldPlace.pos.length === 3) {
      return {
        pos: [r3(worldPlace.pos[0]), r3(worldPlace.pos[1]), r3(worldPlace.pos[2])],
        yaw: r3(Number.isFinite(worldPlace.yaw) ? worldPlace.yaw : 0),
        targetId: null,
      };
    }
  }
  return null;
}

function latchMap(w) {
  if (!w.__teleporterLatch) w.__teleporterLatch = new Map();
  return w.__teleporterLatch;
}

/** True iff `(actorId, teleporterId)` is not currently in its 1/s anti-ping-pong latch window. */
export function canFireTeleporter(w, actorId, teleporterId, now = w.now()) {
  const map = latchMap(w);
  const last = map.get(`${actorId}\0${teleporterId}`);
  return last === undefined || (now - last) >= TELEPORTER_LATCH_MS;
}

/** Record a 1/s latch timestamp for `(actorId, teleporterId)`. */
export function recordTeleporterLatch(w, actorId, teleporterId, now = w.now()) {
  const map = latchMap(w);
  if (map.size > 4096) {
    for (const [k, ts] of map) {
      if (now - ts >= TELEPORTER_LATCH_MS * 10) map.delete(k);
    }
  }
  map.set(`${actorId}\0${teleporterId}`, now);
}

/** Fire a teleporter for `actorId`, enforcing `who` and the 1/s latch on both source and paired destination. */
export function fireTeleporter(w, actorId, teleporterId, { now = w.now(), checkWho = true, dry = false } = {}) {
  const st = w.state();
  const e = st?.entities?.[teleporterId];
  const tp = e?.c?.teleporter;
  if (!tp || typeof tp !== "object") {
    return { ok: false, code: "not-found", reason: `${teleporterId} has no teleporter component` };
  }
  if (offChain(st, teleporterId)) {
    return { ok: false, code: "disabled", reason: `${teleporterId} is disabled` };
  }
  if (checkWho && tp.who !== undefined && !actorMeetsWho(st, w.play, actorId, tp.who)) {
    return { ok: false, code: "rights", reason: `you are not permitted to use teleporter ${teleporterId}` };
  }
  if (!dry && !canFireTeleporter(w, actorId, teleporterId, now)) {
    return { ok: false, latched: true, reason: "teleporter cooling down (1/s latch)" };
  }
  const dest = resolveTeleporterTarget(st, teleporterId);
  if (!dest) {
    return { ok: false, code: "no-target", reason: `teleporter ${teleporterId} has no valid destination (to or place)` };
  }
  if (!dry) {
    recordTeleporterLatch(w, actorId, teleporterId, now);
    // Also latch a paired teleporter at the destination so two paired teleporters never ping-pong.
    if (dest.targetId && st.entities[dest.targetId]?.c?.teleporter) {
      recordTeleporterLatch(w, actorId, dest.targetId, now);
    }
  }
  const teleport = {
    pos: dest.pos,
    ...(tp.keepFacing === true ? {} : { yaw: dest.yaw }),
    transition: tp.transition === "instant" ? "instant" : "blink",
  };
  return { ok: true, teleport, targetId: dest.targetId };
}

/** Play-overlay address for a visitor's active checkpoint spawn-point ID. */
export const checkpointAddress = (actorId) => `@person:${actorId}/checkpoint.id`;

/** Read `actorId`'s active checkpoint spawn `{ id, pos, yaw, radius }`, or `null` if unset/deleted/disabled. */
export function getCheckpointSpawn(st, play, actorId) {
  if (!play || !actorId) return null;
  const entry = play.get?.(checkpointAddress(actorId), actorId);
  const cpId = entry?.value;
  if (typeof cpId !== "string" || !st?.entities?.[cpId]) return null;
  const sp = st.entities[cpId].c?.["spawn-point"];
  if (!sp || typeof sp !== "object" || offChain(st, cpId)) return null;
  const pose = worldPose(st, cpId);
  if (!pose || !Array.isArray(pose.pos)) return null;
  return {
    id: cpId,
    pos: [...pose.pos],
    yaw: qHeading(pose.q ?? [0, 0, 0, 1]),
    radius: Number.isFinite(sp.radius) ? sp.radius : MOVER.track.spawnR,
  };
}

/** Respawn / KillZ target for `actorId`: active checkpoint if valid, otherwise `fallBackOf(st)`. */
export function respawnFor(st, play, actorId) {
  return getCheckpointSpawn(st, play, actorId) ?? fallBackOf(st);
}

/** Sweep all bodies against `spawn-point.checkpoint` radii and `teleporter` (`on: "enter"`) volumes.
 *  Updates `@person:<actor>/checkpoint.id` (keep: "live") in `w.play` and fires latched teleporters. */
export function sweepCheckpointsAndTeleporters(w, now, bodies = []) {
  const st = w.state();
  const checkpoints = [];
  const teleports = [];
  if (!st?.entities || !bodies.length) return { checkpoints, teleports };

  const cpList = [];
  const tpList = [];
  for (const id of Object.keys(st.entities).sort()) {
    if (id === "@world" || offChain(st, id)) continue;
    const c = st.entities[id].c;
    const sp = c?.["spawn-point"];
    if (sp && typeof sp === "object" && sp.checkpoint === true) {
      const pose = worldPose(st, id);
      if (pose && Array.isArray(pose.pos)) {
        cpList.push({
          id,
          pos: pose.pos,
          radius: Number.isFinite(sp.radius) ? sp.radius : MOVER.track.spawnR,
          priority: Number.isInteger(sp.priority) ? sp.priority : 0,
          who: sp.who,
        });
      }
    }
    const tp = c?.teleporter;
    if (tp && typeof tp === "object" && tp.on === "enter") {
      const zone = triggerZoneOf(st, id);
      const pose = worldPose(st, id);
      if (zone || (pose && Array.isArray(pose.pos))) {
        tpList.push({ id, zone, pos: pose?.pos ?? null, who: tp.who });
      }
    }
  }

  for (const b of bodies) {
    if (!b?.id || !Array.isArray(b.at) || b.at.length !== 3) continue;
    const [bx, by, bz] = b.at;

    // 1. Checkpoints (highest priority, tie-break by id asc)
    let bestCp = null;
    for (const cp of cpList) {
      if (cp.who !== undefined && !actorMeetsWho(st, w.play, b.id, cp.who)) continue;
      const dist = Math.hypot(bx - cp.pos[0], by - cp.pos[1], bz - cp.pos[2]);
      if (dist > cp.radius) continue;
      if (!bestCp || cp.priority > bestCp.priority || (cp.priority === bestCp.priority && cp.id < bestCp.id)) {
        bestCp = cp;
      }
    }
    if (bestCp && w.play) {
      const addr = checkpointAddress(b.id);
      const res = w.play.set(addr, bestCp.id, {
        actor: b.id,
        keep: "live",
        seenBy: "self",
        by: b.id,
        ts: Math.floor(now),
      });
      if (res?.changed) {
        checkpoints.push({ actorId: b.id, checkpointId: bestCp.id, address: addr });
      }
    }

    // 2. Teleporters with on: "enter"
    for (const tp of tpList) {
      const inside = tp.zone
        ? pointInZone(b.at, tp.zone)
        : (tp.pos ? Math.hypot(bx - tp.pos[0], by - tp.pos[1], bz - tp.pos[2]) <= DEFAULT_ENTER_RADIUS : false);
      if (!inside) continue;
      const res = fireTeleporter(w, b.id, tp.id, { now, checkWho: true });
      if (res.ok) {
        teleports.push({ actorId: b.id, teleporterId: tp.id, teleport: res.teleport });
        break; // at most one teleport per body per sweep tick
      }
    }
  }

  return { checkpoints, teleports };
}

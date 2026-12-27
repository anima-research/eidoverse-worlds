// shared/wear.js — ephemeral `wear` resolver & state manager (`body-tags -> humanBones -> nodeName -> root`,
// <= 8 worn per person, `exclusive` slot swap, returns worn world props `home` on `wear: false` or `leave`).
// Pure JS: zero Node/DOM dependencies.

import { homeOf } from "./grab.js";
import { SLUG_KEY_RE } from "./rules.js";

export const MAX_WORN_PER_PERSON = 8;

const isFin = (n) => typeof n === "number" && Number.isFinite(n);
const isVec3 = (a, lim = 10) => Array.isArray(a) && a.length === 3 && a.every((x) => isFin(x) && Math.abs(x) <= lim);
const isUnitQ = (q) => Array.isArray(q) && q.length === 4 && q.every(isFin) && Math.abs(Math.hypot(...q) - 1) < 1e-2;

/** Validate `grabbable.wear` object `{ bone: string, exclusive?: SLUG_KEY, offset?: { pos?, q? } }`. */
export function checkWearDef(wear, at = "grabbable.wear") {
  if (!wear || typeof wear !== "object" || Array.isArray(wear)) {
    return { code: "shape", reason: `${at} must be {bone, exclusive?, offset?}`, fix: "e.g. {bone: 'head', exclusive: 'hat'}" };
  }
  for (const k of Object.keys(wear)) {
    if (k !== "bone" && k !== "exclusive" && k !== "offset") {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: bone, exclusive, offset" };
    }
  }
  if (typeof wear.bone !== "string" || !wear.bone.trim() || wear.bone.length > 64) {
    return { code: "shape", reason: `${at}.bone must be a non-empty bone or body-tag name (<= 64 chars)`, fix: "e.g. bone: 'head'" };
  }
  if (wear.exclusive !== undefined && !(typeof wear.exclusive === "string" && SLUG_KEY_RE.test(wear.exclusive))) {
    return { code: "shape", reason: `${at}.exclusive must be a slug key (${SLUG_KEY_RE.source})`, fix: "e.g. exclusive: 'hat'" };
  }
  if (wear.offset !== undefined) {
    if (!wear.offset || typeof wear.offset !== "object" || Array.isArray(wear.offset)) {
      return { code: "shape", reason: `${at}.offset must be {pos?, q?}`, fix: "e.g. {pos: [0, 0.1, 0], q: [0, 0, 0, 1]}" };
    }
    for (const k of Object.keys(wear.offset)) {
      if (k !== "pos" && k !== "q") {
        return { code: "schema", reason: `${at}.offset: unknown key '${k}'`, fix: "allowed keys: pos, q" };
      }
    }
    if (wear.offset.pos !== undefined && !isVec3(wear.offset.pos)) {
      return { code: "shape", reason: `${at}.offset.pos must be [x, y, z] within 10 m`, fix: "e.g. [0, 0.1, 0]" };
    }
    if (wear.offset.q !== undefined && !isUnitQ(wear.offset.q)) {
      return { code: "shape", reason: `${at}.offset.q must be a unit quaternion [x, y, z, w]`, fix: "e.g. [0, 0, 0, 1]" };
    }
  }
  return null;
}

/** Pure bone resolver following the exact fallback order:
 *    1. `body-tags` (`rigInfo.tags[bone]`, or `rigInfo.chains[name]` for `reach:<name>`, or `rigInfo.feet[name]` for `foot:<name>`)
 *    2. `humanBones` (`rigInfo.humanBones[bone]`)
 *    3. `nodeName` (`rigInfo.nodeNames` includes `bone`)
 *    4. `root` (`rigInfo.tags?.root?.node ?? rigInfo.rootNode ?? "root"`)
 *  So 0-joint clouds/crows wear hats/glasses cleanly on `root`! */
export function resolveWearBone(boneName, rigInfo = null) {
  const req = typeof boneName === "string" ? boneName.trim() : "";
  const rig = rigInfo && typeof rigInfo === "object" ? rigInfo : {};

  // 1. body-tags
  if (req && rig.tags && typeof rig.tags === "object" && Object.hasOwn(rig.tags, req)) {
    const entry = rig.tags[req];
    const node = typeof entry === "string" ? entry : entry?.node;
    if (typeof node === "string" && node) {
      return { node, resolvedBy: "body-tags", fallback: false };
    }
  }
  if (req.startsWith("reach:") && rig.chains && typeof rig.chains === "object") {
    const name = req.slice(6);
    const ch = Object.hasOwn(rig.chains, name) ? rig.chains[name] : null;
    const tip = ch?.nodes?.[ch.nodes.length - 1];
    if (typeof tip === "string" && tip) {
      return { node: tip, resolvedBy: "body-tags", fallback: false };
    }
  }
  if (req.startsWith("foot:") && rig.feet && typeof rig.feet === "object") {
    const name = req.slice(5);
    const ft = Object.hasOwn(rig.feet, name) ? rig.feet[name] : null;
    const node = typeof ft === "string" ? ft : ft?.node;
    if (typeof node === "string" && node) {
      return { node, resolvedBy: "body-tags", fallback: false };
    }
  }

  // 2. humanBones
  if (req && rig.humanBones && typeof rig.humanBones === "object" && Object.hasOwn(rig.humanBones, req)) {
    const hb = rig.humanBones[req];
    const node = typeof hb === "string" ? hb : hb?.node;
    if (typeof node === "string" && node) {
      return { node, resolvedBy: "humanBones", fallback: false };
    }
  }

  // 3. nodeName
  if (req && Array.isArray(rig.nodeNames) && rig.nodeNames.includes(req)) {
    return { node: req, resolvedBy: "nodeName", fallback: false };
  }

  // 4. root fallback
  const rootEntry = rig.tags?.root;
  const rootNode = (typeof rootEntry === "string" ? rootEntry : rootEntry?.node)
    ?? (typeof rig.rootNode === "string" && rig.rootNode ? rig.rootNode : "root");
  return { node: rootNode, resolvedBy: "root", fallback: true };
}

function wornMapOf(w) {
  if (!w.presence) w.presence = { bodies: {}, holds: {} };
  if (!w.presence.worn || typeof w.presence.worn !== "object") w.presence.worn = {};
  return w.presence.worn;
}

/** Return the list of items currently worn by `actorId`. */
export function wornByActor(w, actorId) {
  const byActor = w?.presence?.worn?.[actorId];
  return byActor && typeof byActor === "object" ? Object.values(byActor) : [];
}

/** Wear a world prop `thingId` on `actorId` (ephemeral: 0 world.jsonl log lines).
 *  Handles `exclusive` slot swaps (returning the swapped prop home) and enforces `<= 8` worn per person. */
export function wearThing(w, actorId, thingId, { rigInfo = null, now = w?.now?.() ?? Date.now() } = {}) {
  const st = w?.state?.();
  const ent = st?.entities?.[thingId];
  if (!ent) return { ok: false, code: "not-found", reason: `no thing called '${thingId}'` };
  const wearDef = ent.c?.grabbable?.wear;
  if (!wearDef || typeof wearDef !== "object") {
    return { ok: false, code: "doesnt-apply", reason: `${thingId} is not wearable (missing grabbable.wear)` };
  }
  const worn = wornMapOf(w);
  const mine = (worn[actorId] ??= {});

  // If exclusive slot is set, unwear any existing item in the same exclusive slot first
  const swapped = [];
  if (typeof wearDef.exclusive === "string" && wearDef.exclusive) {
    for (const [otherId, rec] of Object.entries(mine)) {
      if (otherId !== thingId && rec.exclusive === wearDef.exclusive) {
        const res = unwearThing(w, actorId, otherId, { reason: "exclusive-swap", now });
        swapped.push({ id: otherId, returnedHome: res.returnedHome, home: res.home ?? null });
      }
    }
  }

  // Enforce <= 8 worn per person
  if (!Object.hasOwn(mine, thingId) && Object.keys(mine).length >= MAX_WORN_PER_PERSON) {
    return {
      ok: false,
      code: "bounds",
      reason: `${actorId} is already wearing ${MAX_WORN_PER_PERSON} items (the maximum)`,
      fix: "unwear an item before wearing another",
    };
  }

  // Capture home pose before wearing if entity has no explicit home component
  const explicitHome = homeOf(ent.c.home);
  const authoredTransform = ent.c.transform
    ? {
        pos: (ent.c.transform.pos ?? [0, 0, 0]).slice(),
        q: (ent.c.transform.q ?? [0, 0, 0, 1]).slice(),
        scale: (ent.c.transform.scale ?? [1, 1, 1]).slice(),
        ...(ent.c.parent?.to ? { parent: { to: ent.c.parent.to } } : {}),
      }
    : null;

  const resolved = resolveWearBone(wearDef.bone, rigInfo);
  const entry = {
    id: thingId,
    by: actorId,
    bone: wearDef.bone,
    resolved,
    exclusive: wearDef.exclusive ?? null,
    offset: {
      pos: Array.isArray(wearDef.offset?.pos) ? wearDef.offset.pos.slice() : [0, 0, 0],
      q: Array.isArray(wearDef.offset?.q) ? wearDef.offset.q.slice() : [0, 0, 0, 1],
    },
    home: explicitHome ?? authoredTransform,
    wornAt: Math.floor(now),
  };

  mine[thingId] = entry;
  w.play?.set(`${thingId}/grabbable.worn`, {
    by: actorId,
    bone: resolved.node,
    resolvedBy: resolved.resolvedBy,
    offset: entry.offset,
  }, {
    actor: null,
    keep: "live",
    seenBy: "everyone",
    by: actorId,
    ts: Math.floor(now),
  });
  w.savePresence?.();
  return { ok: true, id: thingId, bone: resolved, swapped };
}

/** Unwear `thingId` from `actorId` and return the worn world prop `home`. */
export function unwearThing(w, actorId, thingId, { reason = "unwear", now = w?.now?.() ?? Date.now() } = {}) {
  const worn = w?.presence?.worn;
  const mine = worn?.[actorId];
  const rec = mine?.[thingId];
  if (!rec) return { ok: false, id: thingId, returnedHome: false, home: null };

  delete mine[thingId];
  if (Object.keys(mine).length === 0) delete worn[actorId];

  const st = w?.state?.();
  const ent = st?.entities?.[thingId];
  const home = (ent ? homeOf(ent.c.home) : null) ?? rec.home ?? null;

  // Clear ephemeral worn overlay and return world prop home via play pose overlay (0 log lines)
  w.play?.clearAddr?.(`${thingId}/grabbable.worn`);
  let returnedHome = false;
  if (ent && home) {
    w.play?.set(`${thingId}/grabbable.pose`, {
      pos: home.pos.slice(),
      q: (home.q ?? [0, 0, 0, 1]).slice(),
      ...(home.scale ? { scale: Array.isArray(home.scale) ? home.scale.slice() : [home.scale, home.scale, home.scale] } : {}),
      ...(home.parent ? { parent: { to: home.parent.to } } : {}),
      returnedHome: true,
      reason,
    }, {
      actor: null,
      keep: ent.c?.grabbable?.keep === "world" ? "world" : "live",
      seenBy: "everyone",
      by: actorId,
      ts: Math.floor(now),
    });
    returnedHome = true;
  }
  w.savePresence?.();
  return { ok: true, id: thingId, returnedHome, home, reason };
}

/** Unwear all items worn by `actorId` (called on `leave` / disconnect) and return all worn world props `home`. */
export function unwearAllForActor(w, actorId, { reason = "leave", now = w?.now?.() ?? Date.now() } = {}) {
  const mine = w?.presence?.worn?.[actorId];
  if (!mine || typeof mine !== "object") return [];
  const ids = Object.keys(mine);
  return ids.map((id) => unwearThing(w, actorId, id, { reason, now }));
}

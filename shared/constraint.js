// shared/constraint.js — `constraint:<k>` validation, TargetSpec helpers, solid-field / cycle / depth checks,
// pure `evalConstraints(st, entityId, resolver)`, and `computeConstraintSwitchOffset`.
// Pure JS: zero Node/DOM dependencies.

import { isEntityId, isIdentity } from "./protocol/fold.js";
import { qmul, qrot } from "./look-at.js";
import { isSolidEntity } from "./bindings.js";
import { SLUG_KEY_RE } from "./rules.js";

export const MAX_CONSTRAINTS_PER_ENTITY = 4;
export const MAX_CONSTRAINT_FOLLOWS = 4;
export const MAX_CONSTRAINT_DEPTH = 8;
export const CONSTRAINT_TYPES = Object.freeze(["follow", "limit", "stretch", "path", "roll"]);
export const CONSTRAINT_CHANNELS = Object.freeze(["pos", "rot"]);
export const CONSTRAINT_VOLUMES = Object.freeze(["none", "xz"]);
export const CONSTRAINT_AXES = Object.freeze(["x", "y", "z"]);

const ALLOWED_CONSTRAINT_KEYS = new Set([
  "type", "order", "follow", "channels", "damping", "weight",
  "pos", "swing", "twist", "distance",
  "target", "rest", "volume", "min", "max",
  "source", "axis",
  "spline", "at", "face",
]);
const ALLOWED_FOLLOW_KEYS = new Set(["to", "part", "weight", "offset"]);
const ALLOWED_OFFSET_KEYS = new Set(["pos", "q"]);

const isFin = (n) => typeof n === "number" && Number.isFinite(n);
const isVec3 = (a, lim = 1e5) => Array.isArray(a) && a.length === 3 && a.every((x) => isFin(x) && Math.abs(x) <= lim);
const isUnitQ = (q) => Array.isArray(q) && q.length === 4 && q.every(isFin) && Math.abs(Math.hypot(...q) - 1) < 1e-2;
const qinv = (q) => [-q[0], -q[1], -q[2], q[3]];
const qnorm = (q) => {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return n > 1e-12 ? [q[0] / n, q[1] / n, q[2] / n, q[3] / n] : [0, 0, 0, 1];
};
function slerpQ(a, b, t) {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  if (dot < 0) { dot = -dot; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  if (dot > 0.9995) {
    return qnorm([
      a[0] + (bx - a[0]) * t,
      a[1] + (by - a[1]) * t,
      a[2] + (bz - a[2]) * t,
      a[3] + (bw - a[3]) * t,
    ]);
  }
  const th = Math.acos(Math.min(1, Math.max(-1, dot)));
  const s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s;
  const wb = Math.sin(t * th) / s;
  return qnorm([a[0] * wa + bx * wb, a[1] * wa + by * wb, a[2] * wa + bz * wb, a[3] * wa + bw * wb]);
}

/** Whether `x` is a valid TargetSpec object (`{ person, bone? }`). */
export function isTargetSpecObj(x) {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const keys = Object.keys(x);
  if (keys.some((k) => k !== "person" && k !== "bone")) return false;
  if (typeof x.person !== "string" || !isIdentity(x.person)) return false;
  if (x.bone !== undefined && (typeof x.bone !== "string" || !x.bone || x.bone.length > 64)) return false;
  return true;
}

/** Whether `x` is a valid TargetSpec (thing id, @word, person id, or `{ person, bone? }`). */
export function isTargetSpec(x) {
  if (typeof x === "string") {
    return isEntityId(x) || isIdentity(x) || /^@[a-z][a-z0-9-]*$/.test(x);
  }
  return isTargetSpecObj(x);
}

/** Whether `x` targets a person (`@viewer`, `@nearest`, a `u-...` identity, or `{ person, bone? }`). */
export function isPersonTarget(x) {
  if (isTargetSpecObj(x)) return true;
  if (typeof x === "string") {
    return x === "@viewer" || x === "@nearest" || /^u-/.test(x);
  }
  return false;
}

/** Collect `id` and all its descendant entity ids in `st`. */
export function subtreeIds(st, rootId) {
  const out = [rootId];
  const entities = st?.entities ?? {};
  const byParent = new Map();
  for (const [k, e] of Object.entries(entities)) {
    const p = e?.c?.parent?.to;
    if (!p) continue;
    let list = byParent.get(p);
    if (!list) byParent.set(p, (list = []));
    list.push(k);
  }
  const seen = new Set(out);
  for (let i = 0; i < out.length; i++) {
    for (const kid of byParent.get(out[i]) ?? []) {
      if (!seen.has(kid)) { seen.add(kid); out.push(kid); }
    }
  }
  return out;
}

/** Whether any entity in `st` has an `on: "use"` rule targeting `targetId`. */
function hasUseRuleFor(st, targetId) {
  for (const [eid, ent] of Object.entries(st?.entities ?? {})) {
    for (const [comp, raw] of Object.entries(ent?.c ?? {})) {
      if (!comp.startsWith("rule:") || !raw || typeof raw !== "object") continue;
      const clauses = Array.isArray(raw.when) ? raw.when : (raw.when && typeof raw.when === "object" ? [raw.when] : []);
      for (const cl of clauses) {
        if (!cl || typeof cl !== "object" || cl.on !== "use") continue;
        const from = cl.from === undefined || cl.from === "self" || cl.from === "@self" ? eid : cl.from;
        if (from === targetId) return true;
      }
    }
  }
  return false;
}

/** Whether `id` or any descendant in its subtree is solid or usable/interactive (`solid-field` gate). */
export function isSolidSubtree(st, id) {
  if (!id || id === "@world" || !st?.entities?.[id]) return false;
  for (const k of subtreeIds(st, id)) {
    if (isSolidEntity(st, k)) return true;
    if (hasUseRuleFor(st, k)) return true;
  }
  return false;
}

/** Extract all entity id dependencies referenced by a single `constraint:<k>` value. */
export function constraintTargetIds(v) {
  const out = [];
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  const pushIfEnt = (x) => {
    if (typeof x === "string" && isEntityId(x) && !x.startsWith("@") && !/^u-/.test(x)) out.push(x);
  };
  if (Array.isArray(v.follow)) {
    for (const f of v.follow) if (f && typeof f === "object") pushIfEnt(f.to);
  }
  if (v.distance && typeof v.distance === "object") pushIfEnt(v.distance.to);
  pushIfEnt(v.target);
  pushIfEnt(v.source);
  pushIfEnt(v.spline);
  return out;
}

/** Check for cycles (`loop`) or dependency chain depth > `MAX_CONSTRAINT_DEPTH` (`depth`) starting from `startId`. */
function checkConstraintGraph(st, startId, overrideComp = null, overrideVal = null) {
  const depsOf = (eid) => {
    const out = [];
    const c = st?.entities?.[eid]?.c;
    if (!c) return out;
    if (c.parent?.to && st.entities[c.parent.to]) out.push(c.parent.to);
    for (const [k, raw] of Object.entries(c)) {
      if (!k.startsWith("constraint:")) continue;
      const val = eid === startId && k === overrideComp ? overrideVal : raw;
      for (const tid of constraintTargetIds(val)) {
        if (st.entities[tid]) out.push(tid);
      }
    }
    if (eid === startId && overrideComp && overrideVal && !(overrideComp in c)) {
      for (const tid of constraintTargetIds(overrideVal)) {
        if (st.entities[tid]) out.push(tid);
      }
    }
    return out;
  };

  const stack = new Set([startId]);
  function dfs(eid, depth) {
    if (depth > MAX_CONSTRAINT_DEPTH) {
      return { code: "depth", reason: `${startId}: constraint chain exceeds maximum depth ${MAX_CONSTRAINT_DEPTH}`, fix: "flatten the constraint chain to depth <= 8" };
    }
    for (const next of depsOf(eid)) {
      if (stack.has(next)) {
        return { code: "loop", reason: `${startId}: constraint dependency forms a cycle through '${next}'`, fix: "break the circular constraint/parent reference" };
      }
      stack.add(next);
      const err = dfs(next, depth + 1);
      stack.delete(next);
      if (err) return err;
    }
    return null;
  }
  return dfs(startId, 0);
}

/** Validate `constraint:<k>` at write time. Returns null when valid, or `{ code, reason, fix }`. */
export function checkConstraintDef(st, id, comp, v, { carry = false } = {}) {
  const at = `${id}.${comp}`;
  const key = comp.slice("constraint:".length);
  if (!SLUG_KEY_RE.test(key)) {
    return { code: "shape", reason: `${at}: constraint key '${key}' must match ${SLUG_KEY_RE.source}`, fix: "e.g. constraint:hat-follow" };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. {type: 'follow', follow: [{to: 'target-1'}]}" };
  }
  for (const k of Object.keys(v)) {
    if (!ALLOWED_CONSTRAINT_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "see schema {component: 'constraint'}" };
    }
  }
  if (!carry) {
    const count = Object.keys(st.entities?.[id]?.c ?? {}).filter((k) => k.startsWith("constraint:")).length;
    if (count > MAX_CONSTRAINTS_PER_ENTITY) {
      return { code: "bounds", reason: `${id} holds more than ${MAX_CONSTRAINTS_PER_ENTITY} constraints`, fix: `keep at most ${MAX_CONSTRAINTS_PER_ENTITY} constraint:<k> components` };
    }
  }
  const type = v.type ?? "follow";
  if (!CONSTRAINT_TYPES.includes(type)) {
    return { code: "shape", reason: `${at}.type must be one of ${CONSTRAINT_TYPES.join(" | ")}`, fix: "use follow, limit, stretch, path, or roll" };
  }
  if (v.order !== undefined && !Number.isInteger(v.order)) {
    return { code: "shape", reason: `${at}.order must be an integer`, fix: "e.g. order: 0" };
  }
  if (v.weight !== undefined && !(isFin(v.weight) && v.weight >= 0 && v.weight <= 1)) {
    return { code: "bounds", reason: `${at}.weight must be 0..1`, fix: "e.g. weight: 1" };
  }
  if (v.damping !== undefined && !(isFin(v.damping) && v.damping >= 0 && v.damping <= 5)) {
    return { code: "bounds", reason: `${at}.damping must be 0..5 s`, fix: "e.g. damping: 0.1" };
  }
  if (v.channels !== undefined) {
    if (!Array.isArray(v.channels) || v.channels.length < 1 || v.channels.length > 2 || new Set(v.channels).size !== v.channels.length || v.channels.some((c) => !CONSTRAINT_CHANNELS.includes(c))) {
      return { code: "shape", reason: `${at}.channels must be a non-empty subset of ['pos', 'rot']`, fix: "e.g. ['pos', 'rot']" };
    }
  }

  if (type === "follow") {
    if (!Array.isArray(v.follow) || v.follow.length < 1 || v.follow.length > MAX_CONSTRAINT_FOLLOWS) {
      return { code: "shape", reason: `${at}.follow must be an array of 1..${MAX_CONSTRAINT_FOLLOWS} target entries`, fix: "e.g. follow: [{to: 'target-1', weight: 1}]" };
    }
    for (let i = 0; i < v.follow.length; i++) {
      const f = v.follow[i];
      const fat = `${at}.follow[${i}]`;
      if (!f || typeof f !== "object" || Array.isArray(f)) {
        return { code: "shape", reason: `${fat} must be {to, part?, weight?, offset?}`, fix: "e.g. {to: 'target-1'}" };
      }
      for (const fk of Object.keys(f)) {
        if (!ALLOWED_FOLLOW_KEYS.has(fk)) {
          return { code: "schema", reason: `${fat}: unknown key '${fk}'`, fix: "allowed keys: to, part, weight, offset" };
        }
      }
      if (!isTargetSpec(f.to)) {
        return { code: "shape", reason: `${fat}.to must be a TargetSpec (thing id, @word, person id, or {person, bone?})`, fix: "e.g. 'target-1' or {person: 'u-...', bone: 'head'}" };
      }
      if (f.part !== undefined && (typeof f.part !== "string" || !f.part || f.part.length > 128)) {
        return { code: "shape", reason: `${fat}.part must be a non-empty string`, fix: "name a model node" };
      }
      if (f.weight !== undefined && !(isFin(f.weight) && f.weight >= 0 && f.weight <= 1)) {
        return { code: "bounds", reason: `${fat}.weight must be 0..1`, fix: "e.g. weight: 1" };
      }
      if (f.offset !== undefined) {
        if (!f.offset || typeof f.offset !== "object" || Array.isArray(f.offset)) {
          return { code: "shape", reason: `${fat}.offset must be {pos?, q?}`, fix: "e.g. {pos: [0, 0.2, 0], q: [0, 0, 0, 1]}" };
        }
        for (const ok of Object.keys(f.offset)) {
          if (!ALLOWED_OFFSET_KEYS.has(ok)) {
            return { code: "schema", reason: `${fat}.offset: unknown key '${ok}'`, fix: "allowed keys: pos, q" };
          }
        }
        if (f.offset.pos !== undefined && !isVec3(f.offset.pos)) {
          return { code: "shape", reason: `${fat}.offset.pos must be [x, y, z]`, fix: "e.g. [0, 0.2, 0]" };
        }
        if (f.offset.q !== undefined && !isUnitQ(f.offset.q)) {
          return { code: "shape", reason: `${fat}.offset.q must be a unit quaternion [x, y, z, w]`, fix: "e.g. [0, 0, 0, 1]" };
        }
      }
    }
  } else if (type === "stretch") {
    if (!isTargetSpec(v.target)) return { code: "shape", reason: `${at}.target must be a TargetSpec`, fix: "name the target entity or person" };
    if (!(isFin(v.rest) && v.rest > 0)) return { code: "bounds", reason: `${at}.rest must be > 0 m`, fix: "e.g. rest: 1" };
    if (v.volume !== undefined && !CONSTRAINT_VOLUMES.includes(v.volume)) return { code: "shape", reason: `${at}.volume must be 'none' or 'xz'`, fix: "use 'xz' or 'none'" };
  } else if (type === "roll") {
    if (!isTargetSpec(v.source)) return { code: "shape", reason: `${at}.source must be a TargetSpec`, fix: "name the source entity or person" };
    if (!CONSTRAINT_AXES.includes(v.axis)) return { code: "shape", reason: `${at}.axis must be 'x', 'y', or 'z'`, fix: "use 'x', 'y', or 'z'" };
  } else if (type === "path") {
    if (!isEntityId(v.spline)) return { code: "shape", reason: `${at}.spline must be an entity id`, fix: "reference a spline entity" };
    if (!(isFin(v.at) && v.at >= 0 && v.at <= 1)) return { code: "bounds", reason: `${at}.at must be 0..1`, fix: "e.g. at: 0.5" };
  }

  if (!carry) {
    if (isSolidSubtree(st, id)) {
      return {
        code: "solid-field",
        reason: `${at}: constraint cannot drive a solid or interactive/usable entity or subtree`,
        fix: "set collider: {enabled: false} and remove interactive components (use rules, reactions, socket, trigger, grabbable, openable) from the constrained subtree",
      };
    }
    const graphErr = checkConstraintGraph(st, id, comp, v);
    if (graphErr) return graphErr;
  }

  return null;
}

/** Compute target-frame `offset: { pos, q }` such that `T_target * T_offset == T_entity` (zero jump on switch). */
export function computeConstraintSwitchOffset(entityWorldPose, targetWorldPose) {
  const ep = entityWorldPose?.pos ?? [0, 0, 0];
  const eq = qnorm(entityWorldPose?.q ?? [0, 0, 0, 1]);
  const tp = targetWorldPose?.pos ?? [0, 0, 0];
  const tq = qnorm(targetWorldPose?.q ?? [0, 0, 0, 1]);
  const invTq = qinv(tq);
  const diff = [ep[0] - tp[0], ep[1] - tp[1], ep[2] - tp[2]];
  const pos = qrot(invTq, diff);
  const q = qnorm(qmul(invTq, eq));
  return { pos, q };
}

/** Pure evaluator for all `constraint:<k>` components on `entityId` in `st`.
 *  Evaluates top-to-bottom in ascending `order` (tie-break by key `k`).
 *  - `resolver(targetSpec, part, ctx)` returns `{ pos: [x,y,z], q: [x,y,z,w] }` or `null`
 *    (when offline, blocked, or lacking `"follow"` consent).
 *  - Rests cleanly at authored `transform` whenever all `follow` targets resolve to `null`.
 *  Returns `{ pos, q, scale, rested }`. */
export function evalConstraints(st, entityId, resolver) {
  const ent = st?.entities?.[entityId];
  const tr = ent?.c?.transform ?? {};
  let pos = Array.isArray(tr.pos) && tr.pos.length === 3 ? [tr.pos[0], tr.pos[1], tr.pos[2]] : [0, 0, 0];
  let q = Array.isArray(tr.q) && tr.q.length === 4 ? qnorm(tr.q) : [0, 0, 0, 1];
  let scale = Array.isArray(tr.scale) && tr.scale.length === 3 ? [tr.scale[0], tr.scale[1], tr.scale[2]] : [1, 1, 1];
  if (!ent?.c) return { pos, q, scale, rested: true };

  const entries = Object.entries(ent.c)
    .filter(([k, v]) => k.startsWith("constraint:") && v && typeof v === "object")
    .map(([comp, def]) => ({ comp, key: comp.slice("constraint:".length), def }))
    .sort((a, b) => ((a.def.order ?? 0) - (b.def.order ?? 0)) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  let rested = true;

  for (const { key, def } of entries) {
    const cWeight = isFin(def.weight) ? Math.max(0, Math.min(1, def.weight)) : 1;
    if (cWeight <= 0) continue;
    const type = def.type ?? "follow";
    const channels = Array.isArray(def.channels) ? def.channels : ["pos", "rot"];
    const doPos = channels.includes("pos");
    const doRot = channels.includes("rot");

    if (type === "follow") {
      const follows = Array.isArray(def.follow) ? def.follow : [];
      const resolved = [];
      let totalW = 0;
      for (const item of follows) {
        const w = isFin(item.weight) ? Math.max(0, Math.min(1, item.weight)) : 1;
        if (w <= 0) continue;
        const targetPose = typeof resolver === "function" ? resolver(item.to, item.part ?? null, { entityId, key }) : null;
        if (!targetPose || !Array.isArray(targetPose.pos)) continue;
        const tq = Array.isArray(targetPose.q) && targetPose.q.length === 4 ? qnorm(targetPose.q) : [0, 0, 0, 1];
        const offPos = Array.isArray(item.offset?.pos) && item.offset.pos.length === 3 ? item.offset.pos : [0, 0, 0];
        const offQ = Array.isArray(item.offset?.q) && item.offset.q.length === 4 ? qnorm(item.offset.q) : [0, 0, 0, 1];
        // T_target * T_offset:
        const rotOff = qrot(tq, offPos);
        const worldPos = [
          targetPose.pos[0] + rotOff[0],
          targetPose.pos[1] + rotOff[1],
          targetPose.pos[2] + rotOff[2],
        ];
        const worldQ = qnorm(qmul(tq, offQ));
        resolved.push({ pos: worldPos, q: worldQ, w });
        totalW += w;
      }

      if (totalW <= 0) {
        // All follow targets resolved to null (offline, blocked, or no follow consent) -> rest at authored transform
        continue;
      }

      rested = false;
      let goalPos = [0, 0, 0];
      let goalQ = resolved[0].q;
      let accW = 0;
      for (let i = 0; i < resolved.length; i++) {
        const r = resolved[i];
        const nw = r.w / totalW;
        goalPos[0] += r.pos[0] * nw;
        goalPos[1] += r.pos[1] * nw;
        goalPos[2] += r.pos[2] * nw;
        if (i === 0) {
          accW = nw;
          goalQ = r.q;
        } else {
          accW += nw;
          goalQ = slerpQ(goalQ, r.q, nw / accW);
        }
      }

      if (doPos) {
        pos = [
          pos[0] + (goalPos[0] - pos[0]) * cWeight,
          pos[1] + (goalPos[1] - pos[1]) * cWeight,
          pos[2] + (goalPos[2] - pos[2]) * cWeight,
        ];
      }
      if (doRot) {
        q = cWeight >= 1 ? goalQ : slerpQ(q, goalQ, cWeight);
      }
    } else if (type === "limit") {
      if (def.pos && typeof def.pos === "object") {
        const axes = ["x", "y", "z"];
        for (let i = 0; i < 3; i++) {
          const lim = def.pos[axes[i]];
          if (Array.isArray(lim) && lim.length === 2 && isFin(lim[0]) && isFin(lim[1])) {
            const clamped = Math.min(lim[1], Math.max(lim[0], pos[i]));
            pos[i] = pos[i] + (clamped - pos[i]) * cWeight;
            rested = false;
          }
        }
      }
      if (def.distance && typeof def.distance === "object" && isFin(def.distance.max) && def.distance.max >= 0) {
        const tp = typeof resolver === "function" ? resolver(def.distance.to, null, { entityId, key }) : null;
        if (tp && Array.isArray(tp.pos)) {
          const dx = pos[0] - tp.pos[0], dy = pos[1] - tp.pos[1], dz = pos[2] - tp.pos[2];
          const d = Math.hypot(dx, dy, dz);
          if (d > def.distance.max && d > 1e-9) {
            const k = def.distance.max / d;
            const goal = [tp.pos[0] + dx * k, tp.pos[1] + dy * k, tp.pos[2] + dz * k];
            pos = [
              pos[0] + (goal[0] - pos[0]) * cWeight,
              pos[1] + (goal[1] - pos[1]) * cWeight,
              pos[2] + (goal[2] - pos[2]) * cWeight,
            ];
            rested = false;
          }
        }
      }
    } else if (type === "stretch") {
      const tp = typeof resolver === "function" ? resolver(def.target, null, { entityId, key }) : null;
      if (tp && Array.isArray(tp.pos) && isFin(def.rest) && def.rest > 0) {
        const d = Math.hypot(tp.pos[0] - pos[0], tp.pos[1] - pos[1], tp.pos[2] - pos[2]);
        let ratio = d / def.rest;
        if (isFin(def.min)) ratio = Math.max(def.min, ratio);
        if (isFin(def.max)) ratio = Math.min(def.max, ratio);
        const sy = scale[1] * (1 + (ratio - 1) * cWeight);
        const inv = def.volume === "none" ? 1 : (sy > 1e-6 ? 1 / Math.sqrt(sy / scale[1]) : 1);
        scale = [scale[0] * inv, sy, scale[2] * inv];
        rested = false;
      }
    }
  }

  return { pos, q, scale, rested };
}

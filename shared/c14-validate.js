// shared/c14-validate.js — C-14 avatar, locomotion, face, control, spring-bone, ragdoll, morphs,
// rope, line, trail, cloth, and camera validation + pure runtime helpers.
// Pure JS: zero Node/DOM dependencies.

import { validateExpr } from "./expr.js";

const SLUG_KEY_RE = /^[a-z][a-z0-9-]{0,31}$/;
const PAINT_PIN_RE = /^paint:[a-z][a-z0-9-]{0,31}$/;

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const isPlainObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const isNonEmptyStr = (x) => typeof x === "string" && x.length > 0;
const isVec3 = (x) => Array.isArray(x) && x.length === 3 && x.every(fin);

export const LOCOMOTION_SLOTS = Object.freeze([
  "idle", "walk", "run", "sprint", "jump", "fall", "swim", "fly", "sit", "climb",
]);
export const GROUND_SHADOW_MODES = Object.freeze(["blob", "real", "none"]);
export const CONTROL_KINDS = Object.freeze(["button", "toggle", "slider", "pad"]);
export const CLOTH_PINNED_PRESETS = Object.freeze(["top", "corners", "left"]);
export const CAMERA_PROJECTIONS = Object.freeze(["perspective", "orthographic"]);
export const CAMERA_VR_MODES = Object.freeze(["screen", "head"]);
export const CAMERA_RIG_MODES = Object.freeze(["fixed", "orbit", "follow", "spring-arm"]);
export const MAX_CAMERA_FEEDS_PER_FRAME = 2;

const LOCOMOTION_KEYS = new Set([...LOCOMOTION_SLOTS, "walkToRunSpeed", "groundShadow"]);
const FACE_KEYS = new Set(["gaze", "blink", "mouth", "input", "talk", "talkThreshold"]);
const CONTROL_KEYS = new Set([
  "kind", "label", "show", "hide", "morphs", "var", "varY", "min", "max", "group", "saved",
]);
const SPRING_BONE_KEYS = new Set([
  "v", "joints", "center", "colliders", "stiffness", "gravityPower", "gravityDir", "dragForce", "hitRadius",
]);
const RAGDOLL_KEYS = new Set(["enabled", "stiffness", "damping"]);
const ROPE_KEYS = new Set([
  "from", "to", "points", "length", "radius", "segments", "stiffness", "damping", "slack", "sag", "color", "material", "gravity", "lit", "soft",
]);
const LINE_KEYS = new Set([
  "points", "from", "to", "width", "radius", "color", "opacity", "closed", "dashed", "dashSize", "gapSize", "space", "lit",
]);
const TRAIL_KEYS = new Set([
  "lifetime", "trailSeconds", "width", "radius", "minStep", "maxPoints", "color", "endColor", "opacity", "taper", "emitting", "localOffset", "lit",
]);
const CLOTH_KEYS = new Set([
  "pinned", "stiffness", "stretch", "bendStiffness", "bend", "damping", "wind", "gravity", "mass", "substeps", "colliders", "size", "mesh", "soft",
]);
export function parseColorInt(x) {
  if (Number.isInteger(x) && x >= 0 && x <= 0xffffff) return x;
  if (typeof x !== "string") return null;
  const s = x.trim();
  const m6 = /^(?:#|0x)([0-9a-fA-F]{6})$/.exec(s);
  if (m6) return parseInt(m6[1], 16);
  const m3 = /^#([0-9a-fA-F]{3})$/.exec(s);
  if (m3) return parseInt(m3[1].split("").map((c) => c + c).join(""), 16);
  return null;
}
const isColorVal = (x) => parseColorInt(x) !== null;
const isLitVal = (x) => typeof x === "boolean" || x === "scene" || x === "self";
const normLit = (x) => (x === true ? "scene" : x === false ? "self" : x);

/** Normalize C-14 soft-body writes to ONE canonical stored shape (colors as 24-bit ints, canonical field names). */
export function normalizeSoftWrite(comp, v) {
  if (!isPlainObj(v)) return v;
  const out = { ...v };
  if (out.color !== undefined) {
    const ci = parseColorInt(out.color);
    if (ci !== null) out.color = ci;
  }
  if (out.endColor !== undefined) {
    const ci = parseColorInt(out.endColor);
    if (ci !== null) out.endColor = ci;
  }
  if (out.lit !== undefined) out.lit = normLit(out.lit);
  if (comp === "rope" && out.sag !== undefined) {
    if (out.slack === undefined) out.slack = out.sag;
    delete out.sag;
  }
  if ((comp === "line" || comp === "trail") && out.radius !== undefined) {
    if (out.width === undefined && fin(out.radius)) out.width = out.radius * 2;
    delete out.radius;
  }
  if (comp === "trail" && out.trailSeconds !== undefined) {
    if (out.lifetime === undefined) out.lifetime = out.trailSeconds;
    delete out.trailSeconds;
  }
  if (comp === "cloth") {
    if (out.stretch !== undefined) {
      if (out.stiffness === undefined) out.stiffness = out.stretch;
      delete out.stretch;
    }
    if (out.bend !== undefined) {
      if (out.bendStiffness === undefined) out.bendStiffness = out.bend;
      delete out.bend;
    }
  }
  return out;
}
const CAMERA_KEYS = new Set([
  "projection", "fov", "orthoHeight", "near", "far", "layers", "lens", "view", "rig",
]);
const CAMERA_VIEW_KEYS = new Set(["activeWhen", "priority", "blend", "vrMode"]);
const CAMERA_RIG_KEYS = new Set(["mode", "subject", "distance", "height", "damping", "collideWalls"]);

// ── avatar ───────────────────────────────────────────────────────────────────

/** Validate `avatar` component: empty object `{}` only (marks that a body can bind; never stores height/body-plan). */
export function checkAvatarDef(at, v) {
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an empty object {}`, fix: "set avatar to {}" };
  }
  const keys = Object.keys(v);
  if (keys.length > 0) {
    return {
      code: "schema",
      reason: `${at} must be an empty object {} (unexpected keys: ${keys.join(", ")})`,
      fix: "avatar only marks that a body can bind; pass {}",
    };
  }
  return null;
}

// ── locomotion ───────────────────────────────────────────────────────────────

/** Validate `locomotion` component. Requires `avatar` on the entity. */
export function checkLocomotionDef(at, v, { hasAvatar = true } = {}) {
  if (!hasAvatar) {
    return { code: "needs", reason: `${at} requires an 'avatar' component on the same entity`, fix: "add avatar: {} first" };
  }
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { idle: 'idle', walk: 'walk', run: 'run' }" };
  }
  for (const k of Object.keys(v)) {
    if (!LOCOMOTION_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: `allowed keys: ${[...LOCOMOTION_KEYS].join(", ")}` };
    }
  }
  for (const slot of LOCOMOTION_SLOTS) {
    if (v[slot] !== undefined && (!isNonEmptyStr(v[slot]) || v[slot].length > 128)) {
      return { code: "shape", reason: `${at}.${slot} must be a non-empty clip name string`, fix: `set ${slot} to a clip name` };
    }
  }
  if (v.walkToRunSpeed !== undefined && (!fin(v.walkToRunSpeed) || v.walkToRunSpeed < 0.5 || v.walkToRunSpeed > 10)) {
    return { code: "bounds", reason: `${at}.walkToRunSpeed must be in 0.5..10`, fix: "set walkToRunSpeed between 0.5 and 10 m/s" };
  }
  if (v.groundShadow !== undefined && !GROUND_SHADOW_MODES.includes(v.groundShadow)) {
    return { code: "shape", reason: `${at}.groundShadow must be one of ${GROUND_SHADOW_MODES.join(" | ")}`, fix: "use 'blob', 'real', or 'none'" };
  }
  return null;
}

// ── face ─────────────────────────────────────────────────────────────────────

/** Validate `face` component. Requires `avatar` on the entity. */
export function checkFaceDef(at, v, { hasAvatar = true } = {}) {
  if (!hasAvatar) {
    return { code: "needs", reason: `${at} requires an 'avatar' component on the same entity`, fix: "add avatar: {} first" };
  }
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { gaze: true, blink: ['blink'], talkThreshold: 0.1 }" };
  }
  for (const k of Object.keys(v)) {
    if (!FACE_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: `allowed keys: ${[...FACE_KEYS].join(", ")}` };
    }
  }
  if (v.gaze !== undefined && typeof v.gaze !== "boolean" && !isNonEmptyStr(v.gaze) && !isPlainObj(v.gaze)) {
    return { code: "shape", reason: `${at}.gaze must be a boolean, string, or object`, fix: "pass true/false, a target/mode string, or a gaze config object" };
  }
  if (v.blink !== undefined) {
    if (typeof v.blink === "boolean" || isNonEmptyStr(v.blink)) {
      // valid
    } else if (Array.isArray(v.blink)) {
      if (v.blink.length > 8) {
        return { code: "bounds", reason: `${at}.blink has ${v.blink.length} entries (max 8)`, fix: "keep at most 8 blink morph names" };
      }
      for (let i = 0; i < v.blink.length; i++) {
        if (!isNonEmptyStr(v.blink[i])) {
          return { code: "shape", reason: `${at}.blink[${i}] must be a non-empty string`, fix: "pass morph name strings" };
        }
      }
    } else {
      return { code: "shape", reason: `${at}.blink must be a boolean, string, or array of <= 8 morph strings`, fix: "e.g. ['blinkLeft', 'blinkRight']" };
    }
  }
  if (v.mouth !== undefined) {
    if (!isNonEmptyStr(v.mouth) && !isPlainObj(v.mouth)) {
      return { code: "shape", reason: `${at}.mouth must be a string or viseme map object`, fix: "e.g. { aa: 'viseme_aa', oh: 'viseme_oh' }" };
    }
    if (isPlainObj(v.mouth)) {
      for (const [mk, mv] of Object.entries(v.mouth)) {
        if (!isNonEmptyStr(mk) || !isNonEmptyStr(mv)) {
          return { code: "shape", reason: `${at}.mouth.${mk} must map to a non-empty morph name string`, fix: "map each viseme to a morph name" };
        }
      }
    }
  }
  if (v.input !== undefined && !isNonEmptyStr(v.input) && !isPlainObj(v.input)) {
    return { code: "shape", reason: `${at}.input must be a non-empty string or object`, fix: "e.g. 'mic' or 'auto'" };
  }
  if (v.talk !== undefined) {
    const okTalk = typeof v.talk === "boolean"
      || isNonEmptyStr(v.talk)
      || (Array.isArray(v.talk) && v.talk.length <= 16 && v.talk.every(isNonEmptyStr));
    if (!okTalk) {
      return { code: "shape", reason: `${at}.talk must be a boolean, morph string, or array of <= 16 morph strings`, fix: "pass a morph name or list of morph names" };
    }
  }
  if (v.talkThreshold !== undefined && (!fin(v.talkThreshold) || v.talkThreshold < 0 || v.talkThreshold > 1)) {
    return { code: "bounds", reason: `${at}.talkThreshold must be in 0..1`, fix: "set talkThreshold between 0 and 1" };
  }
  return null;
}

// ── morphs ───────────────────────────────────────────────────────────────────

/** Validate `morphs` component: `Record<string, -1..2>` with `<= 64` entries. */
export function checkMorphsDef(at, v) {
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object mapping morph names to numbers (-1..2)`, fix: "e.g. { smile: 0.5 }" };
  }
  const entries = Object.entries(v);
  if (entries.length > 64) {
    return { code: "bounds", reason: `${at} has ${entries.length} morphs (max 64)`, fix: "keep at most 64 morph weights" };
  }
  for (const [k, w] of entries) {
    if (!isNonEmptyStr(k) || k.length > 64) {
      return { code: "shape", reason: `${at} has invalid morph name '${k}'`, fix: "use non-empty morph names <= 64 chars" };
    }
    if (!fin(w) || w < -1 || w > 2) {
      return { code: "bounds", reason: `${at}.${k} must be a finite number in -1..2`, fix: "set morph weight between -1 and 2" };
    }
  }
  return null;
}

// ── control ──────────────────────────────────────────────────────────────────

/** Validate `control:<k>` component. Requires `avatar` on the entity. */
export function checkControlDef(at, v, { hasAvatar = true } = {}) {
  if (!hasAvatar) {
    return { code: "needs", reason: `${at} requires an 'avatar' component on the same entity`, fix: "add avatar: {} first" };
  }
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { label: 'Jacket', show: ['jacket'] }" };
  }
  for (const k of Object.keys(v)) {
    if (!CONTROL_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: `allowed keys: ${[...CONTROL_KEYS].join(", ")}` };
    }
  }
  if (v.kind !== undefined && !CONTROL_KINDS.includes(v.kind)) {
    return { code: "shape", reason: `${at}.kind must be one of ${CONTROL_KINDS.join(" | ")}`, fix: "use 'button', 'toggle', 'slider', or 'pad'" };
  }
  if (typeof v.label !== "string" || v.label.length < 1 || v.label.length > 40) {
    return { code: "shape", reason: `${at}.label must be a string of 1..40 chars`, fix: "provide a short label like 'Jacket'" };
  }
  for (const listKey of ["show", "hide"]) {
    if (v[listKey] !== undefined) {
      if (!Array.isArray(v[listKey]) || v[listKey].length > 64 || !v[listKey].every(isNonEmptyStr)) {
        return { code: "shape", reason: `${at}.${listKey} must be an array of <= 64 non-empty strings`, fix: `pass e.g. ${listKey}: ['jacket']` };
      }
    }
  }
  if (v.morphs !== undefined) {
    const me = checkMorphsDef(`${at}.morphs`, v.morphs);
    if (me) return me;
  }
  if (v.var !== undefined && (typeof v.var !== "string" || !SLUG_KEY_RE.test(v.var))) {
    return { code: "shape", reason: `${at}.var '${v.var}' must match SLUG_KEY`, fix: "use a lowercase slug like 'hat-style'" };
  }
  if (v.varY !== undefined && (typeof v.varY !== "string" || !SLUG_KEY_RE.test(v.varY))) {
    return { code: "shape", reason: `${at}.varY '${v.varY}' must match SLUG_KEY`, fix: "use a lowercase slug like 'mood-y'" };
  }
  if (v.min !== undefined && !fin(v.min)) {
    return { code: "shape", reason: `${at}.min must be a finite number`, fix: "pass a finite number" };
  }
  if (v.max !== undefined && !fin(v.max)) {
    return { code: "shape", reason: `${at}.max must be a finite number`, fix: "pass a finite number" };
  }
  if (v.min !== undefined && v.max !== undefined && v.max <= v.min) {
    return { code: "bounds", reason: `${at}.max (${v.max}) must be greater than min (${v.min})`, fix: "set max > min" };
  }
  if (v.group !== undefined && (!isNonEmptyStr(v.group) || v.group.length > 40)) {
    return { code: "shape", reason: `${at}.group must be a non-empty string <= 40 chars`, fix: "use a short group name like 'outfit'" };
  }
  if (v.saved !== undefined && typeof v.saved !== "boolean") {
    return { code: "shape", reason: `${at}.saved must be a boolean`, fix: "set saved to true or false" };
  }
  return null;
}

/** Toggle `clickedKey` in `activeMap`; if `controls[clickedKey].group` is set and toggled ON,
 *  turns off all other keys sharing that `group`. Pure: returns a new activeMap. */
export function applyControlGroup(controls, activeMap, clickedKey) {
  const next = { ...(activeMap || {}) };
  if (!controls || !Object.prototype.hasOwnProperty.call(controls, clickedKey)) {
    return next;
  }
  const nextVal = !next[clickedKey];
  next[clickedKey] = nextVal;
  const grp = controls[clickedKey]?.group;
  if (nextVal && isNonEmptyStr(grp)) {
    for (const [k, def] of Object.entries(controls)) {
      if (k !== clickedKey && def?.group === grp) {
        next[k] = false;
      }
    }
  }
  return next;
}

// ── spring-bone ──────────────────────────────────────────────────────────────

/** Validate `spring-bone[:<k>]` component. */
export function checkSpringBoneDef(at, v) {
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { v: 1, joints: ['hair_01', 'hair_02'] }" };
  }
  for (const k of Object.keys(v)) {
    if (!SPRING_BONE_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: `allowed keys: ${[...SPRING_BONE_KEYS].join(", ")}` };
    }
  }
  if (v.v !== 1) {
    return { code: "shape", reason: `${at}.v must be 1`, fix: "set v: 1" };
  }
  if (!Array.isArray(v.joints) || v.joints.length < 1 || v.joints.length > 32 || !v.joints.every(isNonEmptyStr)) {
    return { code: "bounds", reason: `${at}.joints must be an array of 1..32 non-empty joint refs`, fix: "pass 1..32 joint ref strings" };
  }
  if (v.center !== undefined && v.center !== null && !isNonEmptyStr(v.center)) {
    return { code: "shape", reason: `${at}.center must be a non-empty ref string or null`, fix: "pass a joint/entity ref or omit center" };
  }
  if (v.colliders !== undefined) {
    if (!Array.isArray(v.colliders) || v.colliders.length > 16 || !v.colliders.every((c) => isNonEmptyStr(c) || isPlainObj(c))) {
      return { code: "bounds", reason: `${at}.colliders must be an array of <= 16 collider refs`, fix: "keep at most 16 colliders" };
    }
  }
  if (v.stiffness !== undefined && (!fin(v.stiffness) || v.stiffness < 0 || v.stiffness > 4)) {
    return { code: "bounds", reason: `${at}.stiffness must be in 0..4`, fix: "set stiffness between 0 and 4" };
  }
  if (v.gravityPower !== undefined && (!fin(v.gravityPower) || v.gravityPower < 0 || v.gravityPower > 2)) {
    return { code: "bounds", reason: `${at}.gravityPower must be in 0..2`, fix: "set gravityPower between 0 and 2" };
  }
  if (v.gravityDir !== undefined && !isVec3(v.gravityDir)) {
    return { code: "shape", reason: `${at}.gravityDir must be a [x, y, z] finite vector`, fix: "e.g. [0, -1, 0]" };
  }
  if (v.dragForce !== undefined && (!fin(v.dragForce) || v.dragForce < 0 || v.dragForce > 1)) {
    return { code: "bounds", reason: `${at}.dragForce must be in 0..1`, fix: "set dragForce between 0 and 1" };
  }
  if (v.hitRadius !== undefined && (!fin(v.hitRadius) || v.hitRadius < 0 || v.hitRadius > 0.5)) {
    return { code: "bounds", reason: `${at}.hitRadius must be in 0..0.5`, fix: "set hitRadius between 0 and 0.5" };
  }
  return null;
}

// ── ragdoll ──────────────────────────────────────────────────────────────────

/** Validate `ragdoll` component. Requires `avatar` on the entity. */
export function checkRagdollDef(at, v, { hasAvatar = true } = {}) {
  if (!hasAvatar) {
    return { code: "needs", reason: `${at} requires an 'avatar' component on the same entity`, fix: "add avatar: {} first" };
  }
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { enabled: false, stiffness: 0.5, damping: 0.3 }" };
  }
  for (const k of Object.keys(v)) {
    if (!RAGDOLL_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: enabled, stiffness, damping" };
    }
  }
  if (v.enabled !== undefined && typeof v.enabled !== "boolean") {
    return { code: "shape", reason: `${at}.enabled must be a boolean`, fix: "set enabled to true or false" };
  }
  if (v.stiffness !== undefined && (!fin(v.stiffness) || v.stiffness < 0 || v.stiffness > 2)) {
    return { code: "bounds", reason: `${at}.stiffness must be in 0..2`, fix: "set stiffness between 0 and 2" };
  }
  if (v.damping !== undefined && (!fin(v.damping) || v.damping < 0 || v.damping > 2)) {
    return { code: "bounds", reason: `${at}.damping must be in 0..2`, fix: "set damping between 0 and 2" };
  }
  return null;
}

// ── rope / line / trail / cloth ──────────────────────────────────────────────

const isEndpoint = (x) => isNonEmptyStr(x) || isVec3(x);

/** Validate `rope` component. */
export function checkRopeDef(at, v) {
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { from: [0,2,0], to: [2,2,0], length: 2.5 }" };
  }
  for (const k of Object.keys(v)) {
    if (!ROPE_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: `allowed keys: ${[...ROPE_KEYS].join(", ")}` };
    }
  }
  if (v.from !== undefined && !isEndpoint(v.from)) {
    return { code: "shape", reason: `${at}.from must be an entity ref or [x, y, z]`, fix: "pass a ref string or [x, y, z]" };
  }
  if (v.to !== undefined && !isEndpoint(v.to)) {
    return { code: "shape", reason: `${at}.to must be an entity ref or [x, y, z]`, fix: "pass a ref string or [x, y, z]" };
  }
  if (v.points !== undefined) {
    if (!Array.isArray(v.points) || v.points.length < 2 || v.points.length > 64 || !v.points.every(isEndpoint)) {
      return { code: "bounds", reason: `${at}.points must be 2..64 endpoints (ref or [x, y, z])`, fix: "pass 2..64 points" };
    }
  }
  if (v.length !== undefined && (!fin(v.length) || v.length < 0.05 || v.length > 200)) {
    return { code: "bounds", reason: `${at}.length must be in 0.05..200`, fix: "set length between 0.05 and 200 m" };
  }
  if (v.radius !== undefined && (!fin(v.radius) || v.radius < 0.001 || v.radius > 2)) {
    return { code: "bounds", reason: `${at}.radius must be in 0.001..2`, fix: "set radius between 0.001 and 2 m" };
  }
  if (v.segments !== undefined && (!Number.isInteger(v.segments) || v.segments < 2 || v.segments > 64)) {
    return { code: "bounds", reason: `${at}.segments must be an integer in 2..64`, fix: "set segments between 2 and 64" };
  }
  if (v.stiffness !== undefined && (!fin(v.stiffness) || v.stiffness < 0 || v.stiffness > 1)) {
    return { code: "bounds", reason: `${at}.stiffness must be in 0..1`, fix: "set stiffness between 0 and 1" };
  }
  if (v.damping !== undefined && (!fin(v.damping) || v.damping < 0 || v.damping > 1)) {
    return { code: "bounds", reason: `${at}.damping must be in 0..1`, fix: "set damping between 0 and 1" };
  }
  if (v.slack !== undefined && (!fin(v.slack) || v.slack < 0 || v.slack > 10)) {
    return { code: "bounds", reason: `${at}.slack must be in 0..10`, fix: "set slack between 0 and 10" };
  }
  if (v.sag !== undefined && (!fin(v.sag) || v.sag < 0 || v.sag > 10)) {
    return { code: "bounds", reason: `${at}.sag must be in 0..10`, fix: "set sag between 0 and 10" };
  }
  if (v.color !== undefined && !isColorVal(v.color)) {
    return { code: "shape", reason: `${at}.color must be a 0xRRGGBB integer or non-empty color string`, fix: "e.g. 0x8b5a2b or '#8b5a2b'" };
  }
  if (v.lit !== undefined && !isLitVal(v.lit)) {
    return { code: "shape", reason: `${at}.lit must be 'scene', 'self', or a boolean`, fix: "set lit to 'scene', 'self', true, or false" };
  }
  if (v.soft !== undefined && typeof v.soft !== "boolean") {
    return { code: "shape", reason: `${at}.soft must be a boolean`, fix: "set soft to true or false" };
  }
  if (v.material !== undefined && !isNonEmptyStr(v.material)) {
    return { code: "shape", reason: `${at}.material must be a non-empty string`, fix: "pass a material preset or ref" };
  }
  if (v.gravity !== undefined && !((fin(v.gravity) && v.gravity >= -50 && v.gravity <= 50) || isVec3(v.gravity))) {
    return { code: "bounds", reason: `${at}.gravity must be in -50..50 or [x, y, z]`, fix: "set gravity between -50 and 50" };
  }
  return null;
}

/** Validate `line` component. */
export function checkLineDef(at, v) {
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { points: [[0,0,0], [1,1,0]], width: 0.02 }" };
  }
  for (const k of Object.keys(v)) {
    if (!LINE_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: `allowed keys: ${[...LINE_KEYS].join(", ")}` };
    }
  }
  const hasPoints = v.points !== undefined;
  const hasEndpoints = v.from !== undefined && v.to !== undefined;
  if (!hasPoints && !hasEndpoints) {
    return { code: "shape", reason: `${at} requires 'points' (2..256 vec3s) or both 'from' and 'to'`, fix: "pass points: [[0,0,0], [1,0,0]]" };
  }
  if (hasPoints) {
    if (!Array.isArray(v.points) || v.points.length < 2 || v.points.length > 256 || !v.points.every(isVec3)) {
      return { code: "bounds", reason: `${at}.points must be an array of 2..256 [x, y, z] points`, fix: "pass 2..256 finite [x, y, z] points" };
    }
  }
  if (v.from !== undefined && !isEndpoint(v.from)) {
    return { code: "shape", reason: `${at}.from must be an entity ref or [x, y, z]`, fix: "pass a ref or [x, y, z]" };
  }
  if (v.to !== undefined && !isEndpoint(v.to)) {
    return { code: "shape", reason: `${at}.to must be an entity ref or [x, y, z]`, fix: "pass a ref or [x, y, z]" };
  }
  if (v.width !== undefined && (!fin(v.width) || v.width < 0.001 || v.width > 2)) {
    return { code: "bounds", reason: `${at}.width must be in 0.001..2`, fix: "set width between 0.001 and 2 m" };
  }
  if (v.radius !== undefined && (!fin(v.radius) || v.radius < 0.001 || v.radius > 2)) {
    return { code: "bounds", reason: `${at}.radius must be in 0.001..2`, fix: "set radius between 0.001 and 2 m" };
  }
  if (v.color !== undefined && !isColorVal(v.color)) {
    return { code: "shape", reason: `${at}.color must be a 0xRRGGBB integer or non-empty color string`, fix: "e.g. 0xffffff or '#ffffff'" };
  }
  if (v.lit !== undefined && !isLitVal(v.lit)) {
    return { code: "shape", reason: `${at}.lit must be 'scene', 'self', or a boolean`, fix: "set lit to 'scene', 'self', true, or false" };
  }
  if (v.opacity !== undefined && (!fin(v.opacity) || v.opacity < 0 || v.opacity > 1)) {
    return { code: "bounds", reason: `${at}.opacity must be in 0..1`, fix: "set opacity between 0 and 1" };
  }
  if (v.closed !== undefined && typeof v.closed !== "boolean") {
    return { code: "shape", reason: `${at}.closed must be a boolean`, fix: "set closed to true or false" };
  }
  if (v.dashed !== undefined && typeof v.dashed !== "boolean") {
    return { code: "shape", reason: `${at}.dashed must be a boolean`, fix: "set dashed to true or false" };
  }
  if (v.dashSize !== undefined && (!fin(v.dashSize) || v.dashSize < 0.001 || v.dashSize > 10)) {
    return { code: "bounds", reason: `${at}.dashSize must be in 0.001..10`, fix: "set dashSize between 0.001 and 10" };
  }
  if (v.gapSize !== undefined && (!fin(v.gapSize) || v.gapSize < 0.001 || v.gapSize > 10)) {
    return { code: "bounds", reason: `${at}.gapSize must be in 0.001..10`, fix: "set gapSize between 0.001 and 10" };
  }
  if (v.space !== undefined && v.space !== "local" && v.space !== "world") {
    return { code: "shape", reason: `${at}.space must be 'local' or 'world'`, fix: "use 'local' or 'world'" };
  }
  return null;
}

/** Validate `trail` component. */
export function checkTrailDef(at, v) {
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { lifetime: 1.0, width: 0.05 }" };
  }
  for (const k of Object.keys(v)) {
    if (!TRAIL_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: `allowed keys: ${[...TRAIL_KEYS].join(", ")}` };
    }
  }
  if (v.lifetime !== undefined && (!fin(v.lifetime) || v.lifetime < 0.05 || v.lifetime > 30)) {
    return { code: "bounds", reason: `${at}.lifetime must be in 0.05..30`, fix: "set lifetime between 0.05 and 30 seconds" };
  }
  if (v.trailSeconds !== undefined && (!fin(v.trailSeconds) || v.trailSeconds < 0.05 || v.trailSeconds > 30)) {
    return { code: "bounds", reason: `${at}.trailSeconds must be in 0.05..30`, fix: "set trailSeconds between 0.05 and 30 seconds" };
  }
  if (v.width !== undefined && (!fin(v.width) || v.width < 0.001 || v.width > 5)) {
    return { code: "bounds", reason: `${at}.width must be in 0.001..5`, fix: "set width between 0.001 and 5 m" };
  }
  if (v.radius !== undefined && (!fin(v.radius) || v.radius < 0.001 || v.radius > 5)) {
    return { code: "bounds", reason: `${at}.radius must be in 0.001..5`, fix: "set radius between 0.001 and 5 m" };
  }
  if (v.minStep !== undefined && (!fin(v.minStep) || v.minStep < 0.001 || v.minStep > 5)) {
    return { code: "bounds", reason: `${at}.minStep must be in 0.001..5`, fix: "set minStep between 0.001 and 5 m" };
  }
  if (v.maxPoints !== undefined && (!Number.isInteger(v.maxPoints) || v.maxPoints < 2 || v.maxPoints > 256)) {
    return { code: "bounds", reason: `${at}.maxPoints must be an integer in 2..256`, fix: "set maxPoints between 2 and 256" };
  }
  if (v.color !== undefined && !isColorVal(v.color)) {
    return { code: "shape", reason: `${at}.color must be a 0xRRGGBB integer or non-empty color string`, fix: "e.g. 0xffcc00 or '#ffcc00'" };
  }
  if (v.endColor !== undefined && !isColorVal(v.endColor)) {
    return { code: "shape", reason: `${at}.endColor must be a 0xRRGGBB integer or non-empty color string`, fix: "e.g. 0xff0000 or '#ff0000'" };
  }
  if (v.lit !== undefined && !isLitVal(v.lit)) {
    return { code: "shape", reason: `${at}.lit must be 'scene', 'self', or a boolean`, fix: "set lit to 'scene', 'self', true, or false" };
  }
  if (v.opacity !== undefined && (!fin(v.opacity) || v.opacity < 0 || v.opacity > 1)) {
    return { code: "bounds", reason: `${at}.opacity must be in 0..1`, fix: "set opacity between 0 and 1" };
  }
  if (v.taper !== undefined && typeof v.taper !== "boolean" && (!fin(v.taper) || v.taper < 0 || v.taper > 1)) {
    return { code: "shape", reason: `${at}.taper must be a boolean or number in 0..1`, fix: "set taper to true/false or 0..1" };
  }
  if (v.emitting !== undefined && typeof v.emitting !== "boolean") {
    return { code: "shape", reason: `${at}.emitting must be a boolean`, fix: "set emitting to true or false" };
  }
  if (v.localOffset !== undefined && !isVec3(v.localOffset)) {
    return { code: "shape", reason: `${at}.localOffset must be [x, y, z]`, fix: "pass 3 finite numbers" };
  }
  return null;
}

/** Validate `cloth` component (including `pinned?: "top"|"corners"|"left"|"paint:<k>"`). */
export function checkClothDef(at, v) {
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { pinned: 'top', stiffness: 0.8 }" };
  }
  for (const k of Object.keys(v)) {
    if (!CLOTH_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: `allowed keys: ${[...CLOTH_KEYS].join(", ")}` };
    }
  }
  if (v.pinned !== undefined) {
    const okPin = typeof v.pinned === "string"
      && (CLOTH_PINNED_PRESETS.includes(v.pinned) || PAINT_PIN_RE.test(v.pinned));
    if (!okPin) {
      return {
        code: "shape",
        reason: `${at}.pinned '${v.pinned}' must be 'top', 'corners', 'left', or 'paint:<slug>'`,
        fix: "use 'top', 'corners', 'left', or 'paint:<k>' (e.g. 'paint:hem')",
      };
    }
  }
  if (v.stiffness !== undefined && (!fin(v.stiffness) || v.stiffness < 0 || v.stiffness > 1)) {
    return { code: "bounds", reason: `${at}.stiffness must be in 0..1`, fix: "set stiffness between 0 and 1" };
  }
  if (v.stretch !== undefined && (!fin(v.stretch) || v.stretch < 0 || v.stretch > 1)) {
    return { code: "bounds", reason: `${at}.stretch must be in 0..1`, fix: "set stretch between 0 and 1" };
  }
  if (v.bendStiffness !== undefined && (!fin(v.bendStiffness) || v.bendStiffness < 0 || v.bendStiffness > 1)) {
    return { code: "bounds", reason: `${at}.bendStiffness must be in 0..1`, fix: "set bendStiffness between 0 and 1" };
  }
  if (v.bend !== undefined && (!fin(v.bend) || v.bend < 0 || v.bend > 1)) {
    return { code: "bounds", reason: `${at}.bend must be in 0..1`, fix: "set bend between 0 and 1" };
  }
  if (v.soft !== undefined && typeof v.soft !== "boolean") {
    return { code: "shape", reason: `${at}.soft must be a boolean`, fix: "set soft to true or false" };
  }
  if (v.damping !== undefined && (!fin(v.damping) || v.damping < 0 || v.damping > 1)) {
    return { code: "bounds", reason: `${at}.damping must be in 0..1`, fix: "set damping between 0 and 1" };
  }
  if (v.wind !== undefined && typeof v.wind !== "boolean" && (!fin(v.wind) || v.wind < 0 || v.wind > 5)) {
    return { code: "bounds", reason: `${at}.wind must be a boolean or number in 0..5`, fix: "set wind to true/false or 0..5" };
  }
  if (v.gravity !== undefined && !((fin(v.gravity) && v.gravity >= -50 && v.gravity <= 50) || isVec3(v.gravity))) {
    return { code: "bounds", reason: `${at}.gravity must be in -50..50 or [x, y, z]`, fix: "set gravity between -50 and 50" };
  }
  if (v.mass !== undefined && (!fin(v.mass) || v.mass < 0.01 || v.mass > 100)) {
    return { code: "bounds", reason: `${at}.mass must be in 0.01..100`, fix: "set mass between 0.01 and 100" };
  }
  if (v.substeps !== undefined && (!Number.isInteger(v.substeps) || v.substeps < 1 || v.substeps > 16)) {
    return { code: "bounds", reason: `${at}.substeps must be an integer in 1..16`, fix: "set substeps between 1 and 16" };
  }
  if (v.colliders !== undefined) {
    if (!Array.isArray(v.colliders) || v.colliders.length > 16 || !v.colliders.every((c) => isNonEmptyStr(c) || isPlainObj(c))) {
      return { code: "bounds", reason: `${at}.colliders must be an array of <= 16 collider refs`, fix: "keep at most 16 colliders" };
    }
  }
  if (v.size !== undefined) {
    if (!Array.isArray(v.size) || v.size.length !== 2 || !v.size.every((n) => fin(n) && n > 0 && n <= 100)) {
      return { code: "bounds", reason: `${at}.size must be [width, height] with values in (0, 100]`, fix: "e.g. [1.5, 2.0]" };
    }
  }
  if (v.mesh !== undefined && !isNonEmptyStr(v.mesh)) {
    return { code: "shape", reason: `${at}.mesh must be a non-empty string`, fix: "pass a mesh name or ref" };
  }
  return null;
}

// ── camera ───────────────────────────────────────────────────────────────────

/** Validate `camera` component. */
export function checkCameraDef(at, v) {
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { projection: 'perspective', fov: 1.05, near: 0.1, far: 500 }" };
  }
  for (const k of Object.keys(v)) {
    if (!CAMERA_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: `allowed keys: ${[...CAMERA_KEYS].join(", ")}` };
    }
  }
  if (v.projection !== undefined && !CAMERA_PROJECTIONS.includes(v.projection)) {
    return { code: "shape", reason: `${at}.projection must be 'perspective' or 'orthographic'`, fix: "use 'perspective' or 'orthographic'" };
  }
  if (v.fov !== undefined && (!fin(v.fov) || v.fov < 0.05 || v.fov > 2.0944)) {
    return { code: "bounds", reason: `${at}.fov must be in 0.05..2.0944 radians`, fix: "set fov between 0.05 and 2.0944 rad" };
  }
  if (v.orthoHeight !== undefined && (!fin(v.orthoHeight) || v.orthoHeight < 0.1 || v.orthoHeight > 500)) {
    return { code: "bounds", reason: `${at}.orthoHeight must be in 0.1..500`, fix: "set orthoHeight between 0.1 and 500" };
  }
  if (v.near !== undefined && (!fin(v.near) || v.near < 0.02 || v.near > 10)) {
    return { code: "bounds", reason: `${at}.near must be in 0.02..10`, fix: "set near between 0.02 and 10" };
  }
  if (v.far !== undefined && (!fin(v.far) || v.far < 5 || v.far > 10000)) {
    return { code: "bounds", reason: `${at}.far must be in 5..10000`, fix: "set far between 5 and 10000" };
  }
  const effNear = v.near ?? 0.1;
  const effFar = v.far ?? 1000;
  if (effFar <= effNear) {
    return { code: "bounds", reason: `${at}.far (${effFar}) must be greater than near (${effNear})`, fix: "set far > near" };
  }
  if (v.layers !== undefined) {
    const okLayers = (Array.isArray(v.layers) && v.layers.length <= 32 && v.layers.every(isNonEmptyStr)) || isPlainObj(v.layers);
    if (!okLayers) {
      return { code: "shape", reason: `${at}.layers must be an array of <= 32 layer names or an object`, fix: "pass e.g. ['default', 'fx']" };
    }
  }
  if (v.lens !== undefined && !isPlainObj(v.lens)) {
    return { code: "shape", reason: `${at}.lens must be an object`, fix: "e.g. { exposure: 1.0 }" };
  }
  if (v.view !== undefined) {
    if (!isPlainObj(v.view)) {
      return { code: "shape", reason: `${at}.view must be an object`, fix: "e.g. { activeWhen: '@self.in_seat', priority: 10 }" };
    }
    for (const k of Object.keys(v.view)) {
      if (!CAMERA_VIEW_KEYS.has(k)) {
        return { code: "schema", reason: `${at}.view: unknown key '${k}'`, fix: `allowed view keys: ${[...CAMERA_VIEW_KEYS].join(", ")}` };
      }
    }
    if (v.view.activeWhen !== undefined) {
      if (!isNonEmptyStr(v.view.activeWhen)) {
        return { code: "shape", reason: `${at}.view.activeWhen must be a viewer expression string`, fix: "e.g. '@viewer.seated'" };
      }
      const res = validateExpr(v.view.activeWhen, { mode: "viewer" });
      if (!res.ok) {
        return { code: res.code || "syntax", reason: `${at}.view.activeWhen: ${res.reason}`, fix: res.fix };
      }
    }
    if (v.view.priority !== undefined && (!fin(v.view.priority) || v.view.priority < -100 || v.view.priority > 100)) {
      return { code: "bounds", reason: `${at}.view.priority must be in -100..100`, fix: "set priority between -100 and 100" };
    }
    if (v.view.blend !== undefined && (!fin(v.view.blend) || v.view.blend < 0 || v.view.blend > 5)) {
      return { code: "bounds", reason: `${at}.view.blend must be in 0..5`, fix: "set blend between 0 and 5 seconds" };
    }
    if (v.view.vrMode !== undefined && !CAMERA_VR_MODES.includes(v.view.vrMode)) {
      return { code: "shape", reason: `${at}.view.vrMode must be 'screen' or 'head'`, fix: "use 'screen' or 'head'" };
    }
  }
  if (v.rig !== undefined) {
    if (!isPlainObj(v.rig)) {
      return { code: "shape", reason: `${at}.rig must be an object`, fix: "e.g. { mode: 'orbit', distance: 4 }" };
    }
    for (const k of Object.keys(v.rig)) {
      if (!CAMERA_RIG_KEYS.has(k)) {
        return { code: "schema", reason: `${at}.rig: unknown key '${k}'`, fix: `allowed rig keys: ${[...CAMERA_RIG_KEYS].join(", ")}` };
      }
    }
    if (!CAMERA_RIG_MODES.includes(v.rig.mode)) {
      return { code: "shape", reason: `${at}.rig.mode must be one of ${CAMERA_RIG_MODES.join(" | ")}`, fix: "use 'fixed', 'orbit', 'follow', or 'spring-arm'" };
    }
    if (v.rig.subject !== undefined && !isNonEmptyStr(v.rig.subject)) {
      return { code: "shape", reason: `${at}.rig.subject must be a non-empty ref string`, fix: "pass an entity id or '@viewer'" };
    }
    if (v.rig.distance !== undefined && (!fin(v.rig.distance) || v.rig.distance < 0.3 || v.rig.distance > 100)) {
      return { code: "bounds", reason: `${at}.rig.distance must be in 0.3..100`, fix: "set distance between 0.3 and 100 m" };
    }
    if (v.rig.height !== undefined && (!fin(v.rig.height) || v.rig.height < -20 || v.rig.height > 50)) {
      return { code: "bounds", reason: `${at}.rig.height must be in -20..50`, fix: "set height between -20 and 50 m" };
    }
    if (v.rig.damping !== undefined && (!fin(v.rig.damping) || v.rig.damping < 0 || v.rig.damping > 5)) {
      return { code: "bounds", reason: `${at}.rig.damping must be in 0..5`, fix: "set damping between 0 and 5" };
    }
    if (v.rig.collideWalls !== undefined && typeof v.rig.collideWalls !== "boolean") {
      return { code: "shape", reason: `${at}.rig.collideWalls must be a boolean`, fix: "set collideWalls to true or false" };
    }
  }
  return null;
}

/** Pure camera feed budget cap: keeps at most `maxPerFrame` (default 2) unique mono feeds per frame. */
export function capCameraFeeds(feedIds, maxPerFrame = MAX_CAMERA_FEEDS_PER_FRAME) {
  const cap = Number.isInteger(maxPerFrame) && maxPerFrame >= 0 ? maxPerFrame : MAX_CAMERA_FEEDS_PER_FRAME;
  if (!Array.isArray(feedIds) || cap === 0) return [];
  const out = [];
  const seen = new Set();
  for (const id of feedIds) {
    if (!isNonEmptyStr(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= cap) break;
  }
  return out;
}

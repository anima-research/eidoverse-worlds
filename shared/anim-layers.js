// shared/anim-layers.js — C-14 clip-def:<k>, anim-layer:<k> validation and pure sequential layer evaluation.
// Pure JS: zero Node/DOM dependencies.

import { validateExpr } from "./expr.js";
import { qNorm, qMul, qConj } from "./rot.js";

const SLUG_KEY_RE = /^[a-z][a-z0-9-]{0,31}$/;
const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const AXIS_CHANNEL_RE = /^(?:pos|euler|scale)\.[xyz]$/;

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const isPlainObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const isNonEmptyStr = (x) => typeof x === "string" && x.length > 0;
const clamp01 = (x) => Math.max(0, Math.min(1, x));

export const CLIP_LOOP_MODES = Object.freeze(["once", "loop", "pingpong", "hold"]);
export const CLIP_CHANNELS = Object.freeze(["pos", "q", "euler", "scale", "weight"]);
export const EULER_ORDERS = Object.freeze(["XYZ", "XZY", "YXZ", "YZX", "ZXY", "ZYX"]);
export const ANIM_LAYER_KINDS = Object.freeze(["clip", "states", "blend", "pose"]);
export const ANIM_LAYER_MIXES = Object.freeze(["override", "additive"]);
export const ANIM_LAYER_FROM = Object.freeze(["first", "rest"]);

export const MAX_CLIP_TRACKS = 256;
export const MAX_CLIP_KEYS = 4096;
export const MAX_LAYER_BONES = 128;
export const MAX_LAYER_STATES = 64;
export const MAX_BLEND_POINTS = 32;

const CLIP_KEYS = new Set(["duration", "fps", "loop", "tracks", "blob"]);
const TRACK_KEYS = new Set(["bone", "morph", "channel", "order", "keys"]);
const KEY_KEYS = new Set(["t", "v", "ease", "interp", "inTangent", "outTangent"]);

const LAYER_COMMON_KEYS = new Set([
  "kind", "order", "mix", "from", "weight", "bones", "fadeIn", "fadeOut", "speed", "enabled",
]);
const LAYER_KIND_KEYS = Object.freeze({
  clip: new Set([...LAYER_COMMON_KEYS, "clip", "loop"]),
  states: new Set([...LAYER_COMMON_KEYS, "states", "start", "initial", "go"]),
  blend: new Set([...LAYER_COMMON_KEYS, "by", "byY", "blend", "clips"]),
  pose: new Set([...LAYER_COMMON_KEYS, "pose"]),
});
const STATE_KEYS = new Set(["clip", "pose", "speed", "loop", "go"]);
const TRANSITION_KEYS = new Set(["from", "to", "if", "when", "fade"]);
const BLEND_POINT_KEYS = new Set(["at", "clip", "speed"]);

function isValidChannel(ch) {
  return typeof ch === "string" && (CLIP_CHANNELS.includes(ch) || AXIS_CHANNEL_RE.test(ch));
}

function expectedKeyArity(channel, isMorph) {
  if (!channel) return isMorph ? 1 : null;
  if (channel === "weight" || AXIS_CHANNEL_RE.test(channel)) return 1;
  if (channel === "pos" || channel === "euler" || channel === "scale") return 3;
  if (channel === "q") return 4;
  return null;
}

function checkKeyValue(val, arity, loc) {
  if (arity === 1) {
    if (!fin(val)) return { code: "shape", reason: `${loc}.v must be a finite number`, fix: "pass a finite number" };
    return null;
  }
  if (arity === 3 || arity === 4) {
    if (!Array.isArray(val) || val.length !== arity || !val.every(fin)) {
      return { code: "shape", reason: `${loc}.v must be an array of ${arity} finite numbers`, fix: `pass [${Array(arity).fill(0).join(", ")}]` };
    }
    return null;
  }
  // Unspecified channel on bone: allow finite number or finite number array of length 3 or 4
  if (fin(val)) return null;
  if (Array.isArray(val) && (val.length === 3 || val.length === 4) && val.every(fin)) return null;
  return { code: "shape", reason: `${loc}.v must be a finite number or a 3/4-number vector`, fix: "pass a finite number or [x,y,z] / [x,y,z,w]" };
}

/** Normalize `clip-def:<k>` writes so the log stores ONE canonical key shape (`{ t, v, ease? }`). */
export function normalizeClipDefWrite(v) {
  if (!isPlainObj(v) || !Array.isArray(v.tracks)) return v;
  let changed = false;
  const tracks = v.tracks.map((tr) => {
    if (!isPlainObj(tr) || !Array.isArray(tr.keys)) return tr;
    let tChanged = false;
    const keys = tr.keys.map((k) => {
      if (Array.isArray(k) && k.length >= 2 && k.length <= 3) {
        tChanged = true;
        return { t: k[0], v: k[1], ...(k[2] !== undefined ? { ease: k[2] } : {}) };
      }
      return k;
    });
    if (tChanged) { changed = true; return { ...tr, keys }; }
    return tr;
  });
  return changed ? { ...v, tracks } : v;
}

/** Normalize `anim-layer:<k>` writes so the log stores ONE canonical shape (`blend`, `if`). */
export function normalizeAnimLayerWrite(v) {
  if (!isPlainObj(v)) return v;
  let out = v;
  if (out.kind === "blend" && out.clips !== undefined) {
    out = { ...out };
    if (out.blend === undefined) out.blend = out.clips;
    delete out.clips;
  }
  const normGo = (arr) => {
    if (!Array.isArray(arr)) return arr;
    let c = false;
    const next = arr.map((tr) => {
      if (isPlainObj(tr) && tr.when !== undefined) {
        c = true;
        const copy = { ...tr };
        if (copy.if === undefined) copy.if = copy.when;
        delete copy.when;
        return copy;
      }
      return tr;
    });
    return c ? next : arr;
  };
  if (out.kind === "states") {
    if (isPlainObj(out.states)) {
      let sChanged = false;
      const nextStates = {};
      for (const [k, sDef] of Object.entries(out.states)) {
        if (isPlainObj(sDef) && Array.isArray(sDef.go)) {
          const ng = normGo(sDef.go);
          if (ng !== sDef.go) { sChanged = true; nextStates[k] = { ...sDef, go: ng }; continue; }
        }
        nextStates[k] = sDef;
      }
      if (sChanged) out = { ...out, states: nextStates };
    }
    if (Array.isArray(out.go)) {
      const ng = normGo(out.go);
      if (ng !== out.go) out = { ...out, go: ng };
    }
  }
  return out;
}

/** Validate `clip-def:<k>` component value. Returns null or `{ code, reason, fix }`. */
export function checkClipDef(at, v, comp) {
  if (typeof comp === "string") {
    const slug = comp.startsWith("clip-def:") ? comp.slice(9) : comp;
    if (!SLUG_KEY_RE.test(slug)) {
      return { code: "schema", reason: `${at}: clip-def key '${slug}' must match SLUG_KEY`, fix: "use a lowercase slug like 'scuttle'" };
    }
  }
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { duration: 1.0, tracks: [...] }" };
  }
  for (const k of Object.keys(v)) {
    if (!CLIP_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: duration, fps, loop, tracks, blob" };
    }
  }
  if (!fin(v.duration) || v.duration < 0.05 || v.duration > 300) {
    return { code: "bounds", reason: `${at}.duration must be a finite number in 0.05..300`, fix: "set duration between 0.05 and 300 seconds" };
  }
  if (v.fps !== undefined && (!fin(v.fps) || v.fps < 1 || v.fps > 240)) {
    return { code: "bounds", reason: `${at}.fps must be a finite number in 1..240`, fix: "set fps between 1 and 240 (default 24)" };
  }
  if (v.loop !== undefined && !CLIP_LOOP_MODES.includes(v.loop)) {
    return { code: "shape", reason: `${at}.loop must be one of ${CLIP_LOOP_MODES.join(" | ")}`, fix: "use 'once', 'loop', 'pingpong', or 'hold'" };
  }
  if (v.blob !== undefined && (typeof v.blob !== "string" || !SHA256_RE.test(v.blob))) {
    return { code: "shape", reason: `${at}.blob must be 'sha256:<64 hex>'`, fix: "pass a content hash like 'sha256:...'" };
  }
  if (v.tracks === undefined && v.blob === undefined) {
    return { code: "shape", reason: `${at} must provide tracks or blob`, fix: "add at least one track in tracks or a blob sha256 ref" };
  }
  if (v.tracks !== undefined) {
    if (!Array.isArray(v.tracks) || v.tracks.length < 1 || v.tracks.length > MAX_CLIP_TRACKS) {
      return { code: "bounds", reason: `${at}.tracks must be an array of 1..${MAX_CLIP_TRACKS} tracks`, fix: `provide 1..${MAX_CLIP_TRACKS} tracks` };
    }
    for (let i = 0; i < v.tracks.length; i++) {
      const tr = v.tracks[i];
      const tloc = `${at}.tracks[${i}]`;
      if (!isPlainObj(tr)) {
        return { code: "shape", reason: `${tloc} must be an object`, fix: "each track is { bone|morph, channel?, order?, keys }" };
      }
      for (const k of Object.keys(tr)) {
        if (!TRACK_KEYS.has(k)) {
          return { code: "schema", reason: `${tloc}: unknown key '${k}'`, fix: "allowed track keys: bone, morph, channel, order, keys" };
        }
      }
      const hasBone = tr.bone !== undefined;
      const hasMorph = tr.morph !== undefined;
      if (hasBone === hasMorph) {
        return { code: "shape", reason: `${tloc} must specify exactly one of 'bone' or 'morph'`, fix: "set either bone or morph" };
      }
      if (hasBone && (!isNonEmptyStr(tr.bone) || tr.bone.length > 64)) {
        return { code: "shape", reason: `${tloc}.bone must be a non-empty string <= 64 chars`, fix: "use a valid bone name" };
      }
      if (hasMorph && (!isNonEmptyStr(tr.morph) || tr.morph.length > 64)) {
        return { code: "shape", reason: `${tloc}.morph must be a non-empty string <= 64 chars`, fix: "use a valid morph name" };
      }
      if (tr.channel !== undefined && !isValidChannel(tr.channel)) {
        return { code: "shape", reason: `${tloc}.channel '${tr.channel}' is invalid`, fix: "use pos, q, euler, scale, weight, or <pos|euler|scale>.<x|y|z>" };
      }
      if (tr.order !== undefined && !EULER_ORDERS.includes(tr.order)) {
        return { code: "shape", reason: `${tloc}.order must be one of ${EULER_ORDERS.join(", ")}`, fix: "use e.g. 'XYZ' or 'YXZ'" };
      }
      if (!Array.isArray(tr.keys) || tr.keys.length < 1 || tr.keys.length > MAX_CLIP_KEYS) {
        return { code: "bounds", reason: `${tloc}.keys must be an array of 1..${MAX_CLIP_KEYS} keys`, fix: "add at least one keyframe { t, v }" };
      }
      const arity = expectedKeyArity(tr.channel, hasMorph);
      let prevT = -Infinity;
      for (let j = 0; j < tr.keys.length; j++) {
        const rawKey = tr.keys[j];
        const kloc = `${tloc}.keys[${j}]`;
        let key;
        if (Array.isArray(rawKey)) {
          if (rawKey.length < 2 || rawKey.length > 3) {
            return { code: "shape", reason: `${kloc} tuple must be [t, v] or [t, v, ease]`, fix: "use [0, value] or { t: 0, v: value }" };
          }
          key = { t: rawKey[0], v: rawKey[1], ...(rawKey[2] !== undefined ? { ease: rawKey[2] } : {}) };
        } else if (isPlainObj(rawKey)) {
          key = rawKey;
          for (const k of Object.keys(key)) {
            if (!KEY_KEYS.has(k)) {
              return { code: "schema", reason: `${kloc}: unknown key '${k}'`, fix: "allowed key fields: t, v, ease, interp, inTangent, outTangent" };
            }
          }
        } else {
          return { code: "shape", reason: `${kloc} must be { t, v } or [t, v, ease?]`, fix: "use { t: 0, v: ... } or [0, ...]" };
        }
        if (!fin(key.t) || key.t < 0 || key.t > v.duration) {
          return { code: "bounds", reason: `${kloc}.t must be in 0..${v.duration}`, fix: "keep keyframe times within 0..duration" };
        }
        if (key.t < prevT) {
          return { code: "shape", reason: `${kloc}.t (${key.t}) must be non-decreasing`, fix: "sort keyframes by ascending t" };
        }
        prevT = key.t;
        const valErr = checkKeyValue(key.v, arity, kloc);
        if (valErr) return valErr;
        if (key.ease !== undefined && !isNonEmptyStr(key.ease)) {
          return { code: "shape", reason: `${kloc}.ease must be a non-empty string`, fix: "e.g. 'linear' or 'ease-in-out'" };
        }
        if (key.interp !== undefined && !isNonEmptyStr(key.interp)) {
          return { code: "shape", reason: `${kloc}.interp must be a non-empty string`, fix: "e.g. 'linear' or 'step'" };
        }
      }
    }
  }
  return null;
}

function checkPoseMap(pose, loc) {
  if (!isPlainObj(pose)) {
    return { code: "shape", reason: `${loc} must be an object mapping bone/morph names to values`, fix: "e.g. { head: { q: [0,0,0,1] } }" };
  }
  const entries = Object.entries(pose);
  if (entries.length > MAX_LAYER_BONES) {
    return { code: "bounds", reason: `${loc} has ${entries.length} entries (max ${MAX_LAYER_BONES})`, fix: `keep at most ${MAX_LAYER_BONES} pose entries` };
  }
  for (const [k, pv] of entries) {
    if (!isNonEmptyStr(k) || k.length > 64) {
      return { code: "shape", reason: `${loc} has invalid target key '${k}'`, fix: "use non-empty bone/morph names <= 64 chars" };
    }
    if (fin(pv)) continue;
    if (!isPlainObj(pv)) {
      return { code: "shape", reason: `${loc}.${k} must be a number or pose object { pos?, q?, euler?, scale? }`, fix: "pass { pos?, q?, euler?, scale? } or a number" };
    }
    for (const pk of Object.keys(pv)) {
      if (pk === "pos" || pk === "euler" || pk === "scale") {
        if (!Array.isArray(pv[pk]) || pv[pk].length !== 3 || !pv[pk].every(fin)) {
          return { code: "shape", reason: `${loc}.${k}.${pk} must be [x, y, z] finite numbers`, fix: "pass 3 finite numbers" };
        }
      } else if (pk === "q") {
        if (!Array.isArray(pv.q) || pv.q.length !== 4 || !pv.q.every(fin)) {
          return { code: "shape", reason: `${loc}.${k}.q must be [x, y, z, w] finite numbers`, fix: "pass 4 finite numbers" };
        }
      } else {
        return { code: "schema", reason: `${loc}.${k}: unknown pose key '${pk}'`, fix: "allowed pose keys: pos, q, euler, scale" };
      }
    }
  }
  return null;
}

/** Validate `anim-layer:<k>` component value. Returns null or `{ code, reason, fix }`. */
export function checkAnimLayerDef(at, v, comp) {
  if (typeof comp === "string") {
    const slug = comp.startsWith("anim-layer:") ? comp.slice(11) : comp;
    if (!SLUG_KEY_RE.test(slug)) {
      return { code: "schema", reason: `${at}: anim-layer key '${slug}' must match SLUG_KEY`, fix: "use a lowercase slug like 'loco' or 'wave'" };
    }
  }
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { kind: 'clip', clip: 'walk' }" };
  }
  if (!ANIM_LAYER_KINDS.includes(v.kind)) {
    return { code: "shape", reason: `${at}.kind must be one of ${ANIM_LAYER_KINDS.join(" | ")}`, fix: "set kind to 'clip', 'states', 'blend', or 'pose'" };
  }
  const allowed = LAYER_KIND_KEYS[v.kind];
  for (const k of Object.keys(v)) {
    if (!allowed.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}' for kind '${v.kind}'`, fix: `allowed keys: ${[...allowed].join(", ")}` };
    }
  }
  if (v.order !== undefined && (!fin(v.order) || v.order < -1000 || v.order > 1000)) {
    return { code: "bounds", reason: `${at}.order must be in -1000..1000`, fix: "set order between -1000 and 1000" };
  }
  if (v.mix !== undefined && !ANIM_LAYER_MIXES.includes(v.mix)) {
    return { code: "shape", reason: `${at}.mix must be 'override' or 'additive'`, fix: "set mix to 'override' or 'additive'" };
  }
  if (v.from !== undefined && !ANIM_LAYER_FROM.includes(v.from)) {
    return { code: "shape", reason: `${at}.from must be 'first' or 'rest'`, fix: "set from to 'first' or 'rest'" };
  }
  if (v.weight !== undefined && (!fin(v.weight) || v.weight < 0 || v.weight > 1)) {
    return { code: "bounds", reason: `${at}.weight must be in 0..1`, fix: "set weight between 0 and 1" };
  }
  if (v.fadeIn !== undefined && (!fin(v.fadeIn) || v.fadeIn < 0 || v.fadeIn > 5)) {
    return { code: "bounds", reason: `${at}.fadeIn must be in 0..5`, fix: "set fadeIn between 0 and 5 seconds" };
  }
  if (v.fadeOut !== undefined && (!fin(v.fadeOut) || v.fadeOut < 0 || v.fadeOut > 5)) {
    return { code: "bounds", reason: `${at}.fadeOut must be in 0..5`, fix: "set fadeOut between 0 and 5 seconds" };
  }
  if (v.speed !== undefined && (!fin(v.speed) || v.speed < 0.05 || v.speed > 10)) {
    return { code: "bounds", reason: `${at}.speed must be in 0.05..10`, fix: "set speed between 0.05 and 10" };
  }
  if (v.enabled !== undefined && typeof v.enabled !== "boolean") {
    return { code: "shape", reason: `${at}.enabled must be a boolean`, fix: "set enabled to true or false" };
  }
  if (v.bones !== undefined) {
    if (!isPlainObj(v.bones)) {
      return { code: "shape", reason: `${at}.bones must be a Record<string, 0..1>`, fix: "e.g. { chest: 1, rightUpperArm: 1 }" };
    }
    const entries = Object.entries(v.bones);
    if (entries.length > MAX_LAYER_BONES) {
      return { code: "bounds", reason: `${at}.bones has ${entries.length} entries (max ${MAX_LAYER_BONES})`, fix: `keep at most ${MAX_LAYER_BONES} bone weights` };
    }
    for (const [b, bw] of entries) {
      if (!isNonEmptyStr(b) || b.length > 64) {
        return { code: "shape", reason: `${at}.bones has invalid bone name '${b}'`, fix: "use non-empty bone names <= 64 chars" };
      }
      if (!fin(bw) || bw < 0 || bw > 1) {
        return { code: "bounds", reason: `${at}.bones.${b} must be in 0..1`, fix: "set bone weight between 0 and 1" };
      }
    }
  }

  // Kind-specific validation
  if (v.kind === "clip") {
    if (!isNonEmptyStr(v.clip) || v.clip.length > 128) {
      return { code: "shape", reason: `${at}.clip must be a non-empty string`, fix: "name a clip-def slug or clip ref" };
    }
    if (v.loop !== undefined && !CLIP_LOOP_MODES.includes(v.loop)) {
      return { code: "shape", reason: `${at}.loop must be one of ${CLIP_LOOP_MODES.join(" | ")}`, fix: "use 'once', 'loop', 'pingpong', or 'hold'" };
    }
  } else if (v.kind === "states") {
    if (!isPlainObj(v.states)) {
      return { code: "shape", reason: `${at}.states must be an object mapping state names to state definitions`, fix: "e.g. { idle: { clip: 'idle', go: [...] } }" };
    }
    const stateNames = Object.keys(v.states);
    if (stateNames.length < 1 || stateNames.length > MAX_LAYER_STATES) {
      return { code: "bounds", reason: `${at}.states must have 1..${MAX_LAYER_STATES} states`, fix: `define 1..${MAX_LAYER_STATES} states` };
    }
    const stateSet = new Set(stateNames);
    if (v.start !== undefined && (!isNonEmptyStr(v.start) || !stateSet.has(v.start))) {
      return { code: "shape", reason: `${at}.start '${v.start}' is not in states`, fix: "set start to one of the defined state names" };
    }
    if (v.initial !== undefined && (!isNonEmptyStr(v.initial) || !stateSet.has(v.initial))) {
      return { code: "shape", reason: `${at}.initial '${v.initial}' is not in states`, fix: "set initial to one of the defined state names" };
    }
    for (const sName of stateNames) {
      const sDef = v.states[sName];
      const sloc = `${at}.states.${sName}`;
      if (!isPlainObj(sDef)) {
        return { code: "shape", reason: `${sloc} must be an object`, fix: "e.g. { clip: 'scuttle', go: [...] }" };
      }
      for (const k of Object.keys(sDef)) {
        if (!STATE_KEYS.has(k)) {
          return { code: "schema", reason: `${sloc}: unknown key '${k}'`, fix: "allowed state keys: clip, pose, speed, loop, go" };
        }
      }
      if (sDef.clip !== undefined && (!isNonEmptyStr(sDef.clip) || sDef.clip.length > 128)) {
        return { code: "shape", reason: `${sloc}.clip must be a non-empty string`, fix: "name a clip-def slug or clip ref" };
      }
      if (sDef.pose !== undefined) {
        const pe = checkPoseMap(sDef.pose, `${sloc}.pose`);
        if (pe) return pe;
      }
      if (sDef.clip === undefined && sDef.pose === undefined) {
        return { code: "shape", reason: `${sloc} must specify 'clip' or 'pose'`, fix: "add clip or pose to state" };
      }
      if (sDef.speed !== undefined && (!fin(sDef.speed) || sDef.speed < 0.05 || sDef.speed > 10)) {
        return { code: "bounds", reason: `${sloc}.speed must be in 0.05..10`, fix: "set speed between 0.05 and 10" };
      }
      if (sDef.loop !== undefined && !CLIP_LOOP_MODES.includes(sDef.loop)) {
        return { code: "shape", reason: `${sloc}.loop must be one of ${CLIP_LOOP_MODES.join(" | ")}`, fix: "use 'once', 'loop', 'pingpong', or 'hold'" };
      }
      if (sDef.go !== undefined) {
        if (!Array.isArray(sDef.go)) {
          return { code: "shape", reason: `${sloc}.go must be an array of transitions`, fix: "e.g. [{ to: 'run', if: '@self.speed > 0.2' }]" };
        }
        for (let i = 0; i < sDef.go.length; i++) {
          const tr = sDef.go[i];
          const gloc = `${sloc}.go[${i}]`;
          if (!isPlainObj(tr)) {
            return { code: "shape", reason: `${gloc} must be an object { to, if|when, fade? }`, fix: "e.g. { to: 'run', if: '@self.speed > 0.2' }" };
          }
          for (const k of Object.keys(tr)) {
            if (!TRANSITION_KEYS.has(k)) {
              return { code: "schema", reason: `${gloc}: unknown key '${k}'`, fix: "allowed transition keys: from, to, if, when, fade" };
            }
          }
          if (!isNonEmptyStr(tr.to) || !stateSet.has(tr.to)) {
            return { code: "shape", reason: `${gloc}.to '${tr.to}' is not a defined state`, fix: "set 'to' to a key in states" };
          }
          const cond = tr.if ?? tr.when;
          if (!isNonEmptyStr(cond)) {
            return { code: "shape", reason: `${gloc}.if must be a viewer expression string`, fix: "e.g. '@self.speed > 0.2'" };
          }
          const exprRes = validateExpr(cond, { mode: "viewer" });
          if (!exprRes.ok) {
            return { code: exprRes.code || "syntax", reason: `${gloc}.if: ${exprRes.reason}`, fix: exprRes.fix };
          }
          if (tr.fade !== undefined && (!fin(tr.fade) || tr.fade < 0 || tr.fade > 5)) {
            return { code: "bounds", reason: `${gloc}.fade must be in 0..5`, fix: "set fade between 0 and 5 seconds" };
          }
        }
      }
    }
    if (v.go !== undefined) {
      if (!Array.isArray(v.go)) {
        return { code: "shape", reason: `${at}.go must be an array of transitions`, fix: "e.g. [{ from: 'idle', to: 'run', if: '@self.speed > 0.2' }]" };
      }
      for (let i = 0; i < v.go.length; i++) {
        const tr = v.go[i];
        const gloc = `${at}.go[${i}]`;
        if (!isPlainObj(tr)) {
          return { code: "shape", reason: `${gloc} must be an object { from?, to, if|when, fade? }`, fix: "e.g. { from: 'idle', to: 'run', if: '@self.speed > 0.2' }" };
        }
        for (const k of Object.keys(tr)) {
          if (!TRANSITION_KEYS.has(k)) {
            return { code: "schema", reason: `${gloc}: unknown key '${k}'`, fix: "allowed transition keys: from, to, if, when, fade" };
          }
        }
        if (tr.from !== undefined && tr.from !== "*" && (!isNonEmptyStr(tr.from) || !stateSet.has(tr.from))) {
          return { code: "shape", reason: `${gloc}.from '${tr.from}' is not a defined state or '*'`, fix: "set 'from' to a state name or '*'" };
        }
        if (!isNonEmptyStr(tr.to) || !stateSet.has(tr.to)) {
          return { code: "shape", reason: `${gloc}.to '${tr.to}' is not a defined state`, fix: "set 'to' to a key in states" };
        }
        const cond = tr.if ?? tr.when;
        if (!isNonEmptyStr(cond)) {
          return { code: "shape", reason: `${gloc}.if must be a viewer expression string`, fix: "e.g. '@self.speed > 0.2'" };
        }
        const exprRes = validateExpr(cond, { mode: "viewer" });
        if (!exprRes.ok) {
          return { code: exprRes.code || "syntax", reason: `${gloc}.if: ${exprRes.reason}`, fix: exprRes.fix };
        }
        if (tr.fade !== undefined && (!fin(tr.fade) || tr.fade < 0 || tr.fade > 5)) {
          return { code: "bounds", reason: `${gloc}.fade must be in 0..5`, fix: "set fade between 0 and 5 seconds" };
        }
      }
    }
  } else if (v.kind === "blend") {
    if (!isNonEmptyStr(v.by)) {
      return { code: "shape", reason: `${at}.by must be a viewer expression string`, fix: "e.g. '@self.speed'" };
    }
    const byRes = validateExpr(v.by, { mode: "viewer" });
    if (!byRes.ok) {
      return { code: byRes.code || "syntax", reason: `${at}.by: ${byRes.reason}`, fix: byRes.fix };
    }
    if (v.byY !== undefined) {
      if (!isNonEmptyStr(v.byY)) {
        return { code: "shape", reason: `${at}.byY must be a viewer expression string`, fix: "pass a viewer expression string" };
      }
      const byYRes = validateExpr(v.byY, { mode: "viewer" });
      if (!byYRes.ok) {
        return { code: byYRes.code || "syntax", reason: `${at}.byY: ${byYRes.reason}`, fix: byYRes.fix };
      }
    }
    const blendPts = v.blend ?? v.clips;
    if (!Array.isArray(blendPts) || blendPts.length < 1 || blendPts.length > MAX_BLEND_POINTS) {
      return { code: "bounds", reason: `${at}.blend (or .clips) must be an array of 1..${MAX_BLEND_POINTS} blend points`, fix: "e.g. [{ at: 0, clip: 'idle' }, { at: 1, clip: 'walk' }]" };
    }
    for (let i = 0; i < blendPts.length; i++) {
      const bp = blendPts[i];
      const bloc = `${at}.blend[${i}]`;
      if (!isPlainObj(bp)) {
        return { code: "shape", reason: `${bloc} must be an object { at, clip, speed? }`, fix: "e.g. { at: 0, clip: 'idle' }" };
      }
      for (const k of Object.keys(bp)) {
        if (!BLEND_POINT_KEYS.has(k)) {
          return { code: "schema", reason: `${bloc}: unknown key '${k}'`, fix: "allowed blend point keys: at, clip, speed" };
        }
      }
      const validAt = fin(bp.at) || (Array.isArray(bp.at) && bp.at.length === 2 && bp.at.every(fin));
      if (!validAt) {
        return { code: "shape", reason: `${bloc}.at must be a finite number or [x, y] pair`, fix: "set at to a finite number or [x, y]" };
      }
      if (!isNonEmptyStr(bp.clip) || bp.clip.length > 128) {
        return { code: "shape", reason: `${bloc}.clip must be a non-empty string`, fix: "name a clip-def slug or clip ref" };
      }
      if (bp.speed !== undefined && (!fin(bp.speed) || bp.speed < 0.05 || bp.speed > 10)) {
        return { code: "bounds", reason: `${bloc}.speed must be in 0.05..10`, fix: "set speed between 0.05 and 10" };
      }
    }
  } else if (v.kind === "pose") {
    const pe = checkPoseMap(v.pose, `${at}.pose`);
    if (pe) return pe;
  }

  return null;
}

// ── Pure sequential layer stack evaluator ────────────────────────────────────

function lerp3(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function qSlerp(qa, qb, t) {
  const a = qNorm(qa) ?? [0, 0, 0, 1];
  const b0 = qNorm(qb) ?? [0, 0, 0, 1];
  if (t <= 0) return [a[0], a[1], a[2], a[3]];
  if (t >= 1) return [b0[0], b0[1], b0[2], b0[3]];
  let dot = a[0] * b0[0] + a[1] * b0[1] + a[2] * b0[2] + a[3] * b0[3];
  const b = dot < 0 ? [-b0[0], -b0[1], -b0[2], -b0[3]] : b0;
  if (dot < 0) dot = -dot;
  if (dot > 0.9995) {
    return qNorm([
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
      a[3] + (b[3] - a[3]) * t,
    ]) ?? [0, 0, 0, 1];
  }
  const theta = Math.acos(Math.min(1, dot));
  const sinT = Math.sin(theta);
  const w0 = Math.sin((1 - t) * theta) / sinT;
  const w1 = Math.sin(t * theta) / sinT;
  return qNorm([
    a[0] * w0 + b[0] * w1,
    a[1] * w0 + b[1] * w1,
    a[2] * w0 + b[2] * w1,
    a[3] * w0 + b[3] * w1,
  ]) ?? [0, 0, 0, 1];
}

function cloneBonePose(p) {
  if (fin(p)) return p;
  if (!isPlainObj(p)) return { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] };
  const out = {};
  if (Array.isArray(p.pos)) out.pos = [p.pos[0], p.pos[1], p.pos[2]];
  if (Array.isArray(p.q)) out.q = [p.q[0], p.q[1], p.q[2], p.q[3]];
  if (Array.isArray(p.scale)) out.scale = [p.scale[0], p.scale[1], p.scale[2]];
  return out;
}

function blendPoseOverride(base, sample, eff) {
  if (fin(sample)) {
    const b = fin(base) ? base : 0;
    return b + (sample - b) * eff;
  }
  const out = cloneBonePose(base);
  if (Array.isArray(sample.pos)) {
    const bp = Array.isArray(out.pos) ? out.pos : [0, 0, 0];
    out.pos = eff >= 1 ? [sample.pos[0], sample.pos[1], sample.pos[2]] : lerp3(bp, sample.pos, eff);
  }
  if (Array.isArray(sample.q)) {
    const bq = Array.isArray(out.q) ? out.q : [0, 0, 0, 1];
    out.q = qSlerp(bq, sample.q, eff);
  }
  if (Array.isArray(sample.scale)) {
    const bs = Array.isArray(out.scale) ? out.scale : [1, 1, 1];
    out.scale = eff >= 1 ? [sample.scale[0], sample.scale[1], sample.scale[2]] : lerp3(bs, sample.scale, eff);
  }
  return out;
}

function blendPoseAdditive(base, sample, ref, eff) {
  if (fin(sample)) {
    const b = fin(base) ? base : 0;
    const r = fin(ref) ? ref : 0;
    return b + (sample - r) * eff;
  }
  const out = cloneBonePose(base);
  if (Array.isArray(sample.pos)) {
    const bp = Array.isArray(out.pos) ? out.pos : [0, 0, 0];
    const rp = Array.isArray(ref?.pos) ? ref.pos : [0, 0, 0];
    out.pos = [
      bp[0] + (sample.pos[0] - rp[0]) * eff,
      bp[1] + (sample.pos[1] - rp[1]) * eff,
      bp[2] + (sample.pos[2] - rp[2]) * eff,
    ];
  }
  if (Array.isArray(sample.q)) {
    const bq = qNorm(out.q) ?? [0, 0, 0, 1];
    const sq = qNorm(sample.q) ?? [0, 0, 0, 1];
    const rq = qNorm(ref?.q) ?? [0, 0, 0, 1];
    const deltaQ = qMul(sq, qConj(rq));
    const scaledDelta = qSlerp([0, 0, 0, 1], deltaQ, eff);
    out.q = qNorm(qMul(scaledDelta, bq)) ?? [0, 0, 0, 1];
  }
  if (Array.isArray(sample.scale)) {
    const bs = Array.isArray(out.scale) ? out.scale : [1, 1, 1];
    const rs = Array.isArray(ref?.scale) ? ref.scale : [1, 1, 1];
    out.scale = [
      bs[0] + (sample.scale[0] - rs[0]) * eff,
      bs[1] + (sample.scale[1] - rs[1]) * eff,
      bs[2] + (sample.scale[2] - rs[2]) * eff,
    ];
  }
  return out;
}

/**
 * Pure sequential animation layer stack evaluator.
 * - Sorts layers by `(order ?? 0, key ?? "")`.
 * - Initializes every bone at `restPose[bone]` (an untouched bone is always at rest).
 * - Blends each layer over the accumulated pose below it by `eff = weight * boneWeight * fade`.
 *   Two full-strength (`weight: 1`, `override`) layers on the same bone produce the upper layer, NEVER the average.
 * - Supports `mix: "override" | "additive"` and `from: "first" | "rest"`.
 *
 * @param {Array<object> | Record<string, object>} layers
 * @param {Record<string, object|number>} restPose
 * @param {Record<string, Record<string, object|number>> | ((layer: object, bone: string) => object|number|undefined)} boneSamples
 * @returns {Record<string, object|number>}
 */
export function evalAnimLayerStack(layers, restPose = {}, boneSamples = {}) {
  const result = {};
  for (const [bone, pose] of Object.entries(restPose || {})) {
    result[bone] = cloneBonePose(pose);
  }

  const list = Array.isArray(layers)
    ? layers.map((l, idx) => ({ ...(l || {}), key: l?.key ?? String(idx) }))
    : isPlainObj(layers)
      ? Object.entries(layers).map(([key, l]) => ({ ...(l || {}), key }))
      : [];

  list.sort((a, b) => {
    const oa = fin(a.order) ? a.order : 0;
    const ob = fin(b.order) ? b.order : 0;
    if (oa !== ob) return oa - ob;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  for (const layer of list) {
    if (layer.enabled === false) continue;
    const w = fin(layer.weight) ? clamp01(layer.weight) : 1;
    const fade = fin(layer.fade) ? clamp01(layer.fade) : 1;
    if (w * fade <= 0) continue;

    const mix = layer.mix === "additive" ? "additive" : "override";
    const from = layer.from === "rest" ? "rest" : "first";
    const mask = isPlainObj(layer.bones) ? layer.bones : null;

    const layerSampleMap = typeof boneSamples === "function"
      ? null
      : (boneSamples?.[layer.key] ?? null);
    if (!layerSampleMap && typeof boneSamples !== "function") continue;

    const bones = layerSampleMap
      ? Object.keys(layerSampleMap).filter((b) => b !== "__first")
      : (mask ? Object.keys(mask) : Object.keys(result));

    for (const bone of bones) {
      const boneWeight = mask ? (fin(mask[bone]) ? clamp01(mask[bone]) : 0) : 1;
      const eff = clamp01(w * boneWeight * fade);
      if (eff <= 0) continue;

      const rawSample = typeof boneSamples === "function"
        ? boneSamples(layer, bone)
        : layerSampleMap[bone];
      if (rawSample === undefined || rawSample === null) continue;

      const isWrapped = isPlainObj(rawSample) && Object.prototype.hasOwnProperty.call(rawSample, "sample");
      const sample = isWrapped ? rawSample.sample : rawSample;
      if (sample === undefined || sample === null) continue;

      const base = result[bone] !== undefined
        ? result[bone]
        : (restPose?.[bone] !== undefined ? cloneBonePose(restPose[bone]) : (fin(sample) ? 0 : { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }));

      if (mix === "additive") {
        const firstRef = isWrapped
          ? rawSample.first
          : (layer.firstPose?.[bone] ?? layerSampleMap?.__first?.[bone]);
        const ref = from === "rest"
          ? restPose?.[bone]
          : (firstRef !== undefined ? firstRef : restPose?.[bone]);
        result[bone] = blendPoseAdditive(base, sample, ref, eff);
      } else {
        result[bone] = blendPoseOverride(base, sample, eff);
      }
    }
  }

  return result;
}

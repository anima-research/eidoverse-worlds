import { isComponent, isEntityId, isIdentity, REDACTED } from "../fold.js";
import { COMPONENTS, defOf, baseOf, YAW_LIMIT } from "../component-spec.js";
import { motionNode, partSlot } from "../names.js";
import * as R from "../roles.js";
import { canonRoles } from "../old-roles.js";
import { isAdmittedSource, admittedSources } from "../../video.js";
import { instanceProblem, ESSENTIAL_NAMES, LEGACY_FIELDS, unchangedStoredAt } from "../../particle-effects.js";
import { LAYER_DEFAULT, scans, worldPose } from "../sim-layer.js";
import { trustRefusal } from "../../drafts.js";
import { VOLUME_MODES, VOLUME_AFFECTS, LAUNCH_MAX_SPEED } from "../../zone.js";
import { checkWindDef } from "../../wind.js";
import { checkSurfaceDef, SURFACE_SLUG } from "../../surface.js";
import { checkPlotDef } from "../../plot.js";
import { checkLeverDef } from "../../lever.js";
import { checkSoundExtras, checkAudioVolumeExtras, checkVoiceRelayDef, checkAudioEffects } from "../../audio-fx.js";
import { checkInstrumentDef } from "../../instrument.js";
import { checkGradientDef, checkCurveDef, checkMaterialDef } from "../../presets.js";
import { checkLayerDef, checkRenderLayersDef } from "../../layers.js";
import { checkMaterialPbrFields } from "../../material.js";
import { detectCanvasCycle } from "../../texture-source.js";
import { checkLeaderboardDef } from "../../leaderboard.js";
import { checkUiCanvasDef } from "../../ui-canvas.js";
import { checkLodGroupDef } from "../../lod-group.js";
import { checkShaderDef, checkInstancesDef } from "../../c10-validate.js";
import { checkPortalDef, checkFogVolumeDef, checkPictureSheetDef, checkParticleEffectKey, checkRenderExtras } from "../../c11-validate.js";
import { checkClipDef, checkAnimLayerDef } from "../../anim-layers.js";
import { checkAvatarDef, checkLocomotionDef, checkFaceDef, checkControlDef, checkSpringBoneDef, checkRagdollDef, checkMorphsDef, checkRopeDef, checkLineDef, checkTrailDef, checkClothDef, checkCameraDef } from "../../c14-validate.js";
import { colorProblem } from "../../gradient.js";
import { guessKey, mediaValueCheck, nearMiss, schemaCheck, schemaRefusal, unknownKeys } from "../schema-check.js";
import { CTX, UP } from "./ctx.js";
import { Refusal, refuse } from "./refuse.js";
import { modelOf } from "./catalogue.js";
import { ancestors } from "./math.js";
import { toggleOf } from "./use.js";
import { scriptCeiling } from "./scripts.js";
import { CAPACITY_CEILING } from "./capacity.js";
import { isNum } from "../is.js";
import { featureOf, shapeable, tileIndex, tileOf, MAX_NAMED, MAX_TILES, SCULPT } from "../../terrain-shape.js";
import { checkVarDef } from "../../vars.js";
import { checkRuleDef, checkTimerDef, SLUG_KEY_RE } from "../../rules.js";
import { checkStateMachineDef } from "../../state-machine.js";
import { checkBindDef } from "../../bindings.js";
import { checkTimelineDef } from "../../timeline.js";
import { checkStopsDef } from "../../stops.js";
import { checkConstraintDef, isPersonTarget, isSolidSubtree, isTargetSpecObj } from "../../constraint.js";
import { checkLicenseDef, checkLinkDef } from "../../teleporter.js";
import { isValidTag, isValidTagPattern, MAX_TAGS, MAX_TRIGGER_TAGS } from "../../tags.js";
const guess = (...a) => UP.guess(...a);
const guessEntity = (...a) => UP.guessEntity(...a);

function valueCheck(s, { id, comp, value: v }, { carry = false, now = null, prev } = {}) {
  const prevVal = prev === undefined ? s.entities[id]?.c?.[comp] : prev;
  const at = `${id}.${comp}`; const obj = v && typeof v === "object" && !Array.isArray(v);
  const on = defOf(comp)?.on;
  if (on === "world" && id !== "@world") refuse("world-only", `${comp.split(":")[0]} is a world setting: it goes on @world, not on ${id}`, `set {id: '@world', component: '${comp}', value: …}`);
  if (on === "thing" && id === "@world") refuse("thing-only", `${comp} belongs to a thing; @world is the world itself`, "make a thing (create) and put it there");
  if (comp === "parent" && v?.to === "@world") refuse("thing-only", `@world isn't a thing to be inside: a thing with no parent already sits in the world`, `delete {id: '${id}', component: 'parent'}`);
  if (id === "@world" && comp.startsWith("roles:") && (!isIdentity(comp.slice(6)) || !CTX.knownId(comp.slice(6))))
    refuse("shape", !isIdentity(comp.slice(6)) ? `roles:${comp.slice(6)} names no one: a role is given to an identity (u-…), not a typed name` : `roles:${comp.slice(6)} is an identity this server doesn't know`,
      !isIdentity(comp.slice(6)) ? "whois {name} finds a person's identity; then set roles:<identity>" : "whois {name} finds the identity behind a person's name; a person whose identity this server doesn't know has to join or sign in on this server first, and until then this set is refused again", { didYouMean: guess(comp.slice(6), Object.keys(s.entities["@world"]?.c ?? {}).filter((k) => k.startsWith("roles:")).map((k) => k.slice(6))) });
  const nums = (a, n, lim = 1e5) => Array.isArray(a) && a.length === n && a.every((x) => typeof x === "number" && Math.abs(x) <= lim);
  const wcS = s.entities["@world"]?.c ?? {}; const roleIds = () => R.rolesOf(wcS).map((r) => r.id);
  if (id === "@world" && comp === "default-role" && (R.isOwner(v) || !R.roleDef(wcS, v?.role)))
    refuse("shape", `${at}.role must be a role here other than owner (${roleIds().filter((x) => x !== "owner").join(", ")}; got ${JSON.stringify(v?.role)})${R.renamedRole(wcS, v?.role)}`, "an owner is named by identity: set {id: '@world', component: 'roles:<them>', value: {role: 'owner'}}");
  if (id === "@world" && comp === "default-role" && v?.guests !== undefined && (v.guests === "owner" || !R.roleDef(wcS, v.guests) || R.rankOfRole(wcS, v.guests) > R.rankOfRole(wcS, v.role)))
    refuse("shape", `${at}.guests must be a role here at or below role (guests never get more than everyone else; got ${JSON.stringify(v.guests)} with role ${JSON.stringify(v.role)})${R.renamedRole(wcS, v.guests)}`, "to let people without an account build here: {role: 'builder', guests: 'builder'}");
  if (id === "@world" && comp.startsWith("roles:") && (!obj || !R.roleDef(wcS, v.role)))
    refuse("shape", `${at}.role must be a role here (${roleIds().join(", ")}; got ${JSON.stringify(v?.role)})${R.renamedRole(wcS, v?.role)}`, "role-defs (the owner) defines custom roles", { didYouMean: guess(String(v?.role), roleIds()) });
  if (id === "@world" && comp.startsWith("roles:") && obj) {
    for (const k of Object.keys(v)) if (!["role", "can", "note", "until"].includes(k)) refuse("schema", `${at}: unknown key '${k}'`, "roles:<id> is {role, can?, note?, until?}", { didYouMean: guessKey(k, ["role", "can", "note", "until"]) });
    if (v.until !== undefined) {
      if (R.isOwner(v)) refuse("shape", `${at}: ownership never expires`, "give a timed grant a role below owner, or leave until out");
      if (!Number.isSafeInteger(v.until)) refuse("shape", `${at}.until is a time in epoch milliseconds`, now != null ? `until: ${now + 7200000} ends it two hours from now (it is ${now} here now)` : "until is the time it ends, in epoch milliseconds");
      if (!carry && now != null && (v.until <= now || v.until > now + 366 * 86400000)) refuse("bounds", `${at}.until must be in the future and at most a year away (it is ${v.until <= now ? "already past" : "more than a year out"})`, `it is ${now} here now: until is that plus the grant's length in ms; to end a grant now, delete roles:<id>`);
    }
    if (v.note !== undefined && !(typeof v.note === "string" && v.note.length <= 80)) refuse("shape", `${at}.note is up to 80 characters`, "");
    if (v.can !== undefined) { const bad = R.checkCan(v.can, at); if (bad) refuse(bad.code, bad.reason, bad.fix, bad.didYouMean ? { didYouMean: bad.didYouMean } : undefined);
      if (!R.isOwner(v)) { const br = R.brokenNeed({ ...R.roleDef(wcS, v.role).can, ...v.can });
        if (br) refuse("needs", `${at}: ${br[0]} needs ${br[1]}, which would be off`, `give ${br[1]} too (can: {${br[1]}: true}), or leave ${br[0]} off`); } } }
  if (id === "@world" && comp === "default-role" && obj && v.can !== undefined) { const bad = R.checkCan(v.can, at); if (bad) refuse(bad.code, bad.reason, bad.fix, bad.didYouMean ? { didYouMean: bad.didYouMean } : undefined);
    if (R.roleDef(wcS, v.role)) { const br = R.brokenNeed({ ...R.roleDef(wcS, v.role).can, ...v.can }); if (br) refuse("needs", `${at}: ${br[0]} needs ${br[1]}, which would be off`, `give ${br[1]} too (can: {${br[1]}: true}), or leave ${br[0]} off`); } }
  if (id === "@world" && comp === "trusted-components") { const bad = trustRefusal(v); if (bad) refuse("shape", `${at}: ${bad}`, "set {id: '@world', component: 'trusted-components', value: {components: ['<handle>/<name>', …]}} (the drafts this world trusts; delete the component to trust none)"); }
  if (id === "@world" && obj && !carry && (comp === "capacity" || comp === "script-settings")) { const top = comp === "capacity" ? CAPACITY_CEILING : scriptCeiling();
    for (const [k, n] of Object.entries(top)) if (Number.isFinite(v[k]) && v[k] > n) refuse("bounds", `${at}.${k} is ${v[k]}; this server allows at most ${n}`, `set it at ${n} or below (schema reports this server's defaults and ceilings)`, { ceiling: n }); }
  if (id === "@world" && comp === "access" && obj && v.soft !== undefined && v.max !== undefined && v.soft > v.max) refuse("bounds", `${at}.soft (${v.soft}) can't be above max (${v.max})`, "soft is the recommended capacity; max is the hard one");
  if ((id === "@world" && comp === "speech" || comp === "audio-volume") && obj && isNum(v.near) && isNum(v.radius) && v.near > v.radius)
    refuse("bounds", `${at}.near (${v.near}) can't be above radius (${v.radius})`, "near is full-volume distance; radius is where speech reaches silence");
  const whoOk = (x, where) => { if (carry || x === undefined) return;
    const fix = "who may: a role name (that rank or above), {permission: '<name>'} (anyone holding it), or {roles: ['<id>', …]} (exactly those)";
    if (typeof x === "string") { if (!R.roleDef(wcS, x)) refuse("shape", `${where}.who must be a role here (${roleIds().join(", ")}; got ${JSON.stringify(x)})${R.renamedRole(wcS, x)}`, fix, { didYouMean: guess(String(x), roleIds()) }); return; }
    if (!R.isWhoValue(x)) refuse("shape", `${where}.who must be a role name, {permission: one of ${R.PERMISSION_NAMES.join(", ")}}, or {roles: 1–16 role ids} (got ${JSON.stringify(x)})`, fix);
    for (const r of x.roles ?? []) if (!R.roleDef(wcS, r)) refuse("shape", `${where}.who names ${JSON.stringify(r)}, which isn't a role here (${roleIds().join(", ")})${R.renamedRole(wcS, r)}`, fix, { didYouMean: guess(String(r), roleIds()) }); };
  if (comp === "physics" && obj) whoOk(v.who, at);
  if (comp === "grabbable" && obj) whoOk(v.who, at);
  if (comp === "reactions" && obj) for (const [act, h] of Object.entries(v)) if (h && typeof h === "object") whoOk(h.who, `${at}.${act}`);
  if (comp === "station" && obj) whoOk(v.who, at);
  if (comp === "transform") { if (!obj || !nums(v.pos, 3) || !nums(v.q, 4, 1.0001) || !nums(v.scale, 3, 1e3) || Object.keys(v).some((k) => !["pos", "q", "scale"].includes(k)))
    refuse("shape", `${at} must be {pos: [x,y,z], q: [x,y,z,w], scale: [x,y,z]}, finite and within bounds`, "pos within ±100 km, q a rotation, scale within ±1000");
    if (Math.hypot(...v.q) < 1e-6) refuse("shape", `${at}.q is all zeros, which isn't a rotation`, "no rotation is [0, 0, 0, 1]");
    if (v.scale.some((x) => Math.abs(x) < 1e-4)) refuse("shape", `${at}.scale has a 0 in it; a thing can't be flat to nothing`, "to hide something, delete it or give it a tiny scale like 0.01"); }
  if (comp === "bounds") { if (!obj || !nums(v.min, 3) || !nums(v.max, 3) || Object.keys(v).some((k) => !["min", "max"].includes(k)) || v.min.some((x, i) => x >= v.max[i]))
    refuse("shape", `${at} must be {min: [x,y,z], max: [x,y,z]} with min < max on every axis (a box with room inside)`, "e.g. {min: [-20, 0, -20], max: [20, 12, 20]}"); }
  if (comp === "parent") { if (!obj || typeof v.to !== "string") refuse("shape", `${at} must be {to: <id>}`, "");
    if (v.socket !== undefined) refuse("legacy", `${at}.socket is the old spelling: a socket is a child entity now`, `parent {to: <the socket's id>} (inspect {id: '${v.to}'} lists its sockets)`);
    if (!s.entities[v.to]) refuse("not-found", `no thing called '${v.to}'`, "", { didYouMean: guessEntity(v.to, s) });
    if (v.to === id || ancestors(s, v.to).includes(id)) refuse("loop", `${id} can't be inside ${v.to}: that makes a loop`, "");
    if (ancestors(s, id).length >= 32) refuse("deep", `${id} is already 32 deep; a parent chain stops there`, "attach it higher up, or flatten part of the chain", { depth: ancestors(s, id).length }); }
  if (comp === "model" && !modelOf(v)) refuse("shape", `no model called '${v}'`, "find {kind: 'model', query} lists models", { didYouMean: guess(String(v), CTX.cat.list(String(v).split("/").pop().replace(/\.[a-z0-9]+$/i, "").slice(0, 12)).map(([k]) => k).slice(0, 200)) });
  if (comp === "pivot" && (!obj || !nums(v.pos, 3, 1e4) || Object.keys(v).some((k) => k !== "pos"))) refuse("shape", `${at} must be {pos: [x,y,z]} in its own frame (metres, before scale)`, "e.g. {pos: [0, 0.5, 0]}; delete it to turn about the origin again");
  if (comp === "lock" && v !== true)
    refuse("shape", `${at} is true; to unlock, delete it${obj && v.rank !== undefined ? " (a lock has no level any more: its strength is your rank)" : ""}`, `set {id: '${id}', component: 'lock', value: true} or delete {id: '${id}', component: 'lock'}`);
  if (comp === "openable" && obj) {
    if (v.angle !== undefined && v.slide !== undefined) refuse("shape", `${at} turns (angle) or slides (slide), not both`, "give one: angle (rad) to swing about its pivot, or slide [x, y, z] (m) to slide");
    if (v.slide !== undefined && !nums(v.slide, 3, 10)) refuse("bounds", `${at}.slide is [x, y, z] in metres, each within 10`, "e.g. [0.9, 0, 0]: a sliding door moves its own width sideways"); }
  if ((comp === "motion" || comp.startsWith("motion:")) && obj) {
    if ("rpm" in v) refuse("schema", `${at}.rpm: a spin's rate is degPerSec here (degrees a second; rpm × 6)`, `e.g. {type: 'spin', degPerSec: ${Number.isFinite(v.rpm) ? +(v.rpm * 6).toFixed(4) : 36}}, or period (seconds a turn)`, { didYouMean: ["degPerSec"] });
    if ((v.type === "spin" || v.type === "orbit") && v.degPerSec !== undefined && v.period !== undefined) refuse("shape", `${at} gives its speed twice (degPerSec and period)`, "give one: degPerSec (degrees a second) or period (seconds a turn)");
    if (v.type === "path" && v.speed !== undefined && v.duration !== undefined) refuse("shape", `${at} gives its speed twice (speed and duration)`, "give one: speed (m/s) or duration (s from the first point to the last)");
    if (v.type === "path" && !(Array.isArray(v.points) && v.points.length >= 2 && v.points.length <= 64 && v.points.every((p) => nums(p, 3, 1e4))))
      refuse("shape", `${at}.points must be 2 to 64 points [x, y, z] (metres, in its parent's frame)`, "e.g. {type: 'path', points: [[0, 0, 0], [0, 0, 4]], speed: 1}"); }
  if (comp === "motion" && obj && "node" in v && !carry) refuse("shape", `${at}.node: a whole thing's motion moves the whole thing; a node of its model moves as its own component`, `set {id: '${id}', component: 'motion:${partSlot(typeof v.node === "string" && v.node ? v.node : "part")}', value: {node: ${JSON.stringify(typeof v.node === "string" ? v.node : "<node>")}, type, …}}`);
  if (comp.startsWith("motion:") && obj && "node" in v && !(typeof v.node === "string" && v.node.length >= 1 && v.node.length <= 256)) refuse("shape", `${at}.node is the name of a node in its model, as the file spells it (1–256 characters)`, "The agent's measure tool lists the named parts of its model, and the route for that list is GET /geom?world=<world>&id=<id>. The measure verb gives the size of the thing and not its parts.");
  if (comp === "motion" && obj && "pivot" in v && !carry) refuse("derived", `${at}.pivot: a whole thing's motion turns about its pivot component, not a field of the motion`, `set {id: '${id}', component: 'pivot', value: {pos: [x, y, z]}} (its own frame); a part's motion (motion:<part>) takes pivot`);
  if (comp === "home") { const okQ = (q) => nums(q, 4, 2) && Math.abs(Math.hypot(...q) - 1) < 1e-3;
    if (obj && v.parent && typeof v.parent === "object" && v.parent.socket !== undefined) refuse("legacy", `${at}.parent.socket is the old spelling: a socket is a child entity now`, `home {parent: {to: <the socket's id>}} (inspect {id: '${v.parent.to}'} lists its sockets)`);
    const okScale = (sc) => (nums(sc, 3) && sc.every((x) => x > 0)) || (carry && typeof sc === "number" && sc > 0);
    if (!obj || !nums(v.pos, 3) || (v.q !== undefined && !okQ(v.q)) || (v.scale !== undefined && !okScale(v.scale)) || Object.keys(v).some((k) => !["pos", "q", "scale", "parent"].includes(k)) || (v.parent !== undefined && !(v.parent && typeof v.parent === "object" && typeof v.parent.to === "string" && Object.keys(v.parent).every((k) => k === "to"))))
      refuse("shape", `${at} is {pos: [x, y, z], q?: [x, y, z, w], scale?: [x, y, z], parent?: {to}}`, "e.g. {pos: [0, 0, 2]}"); }
  if (comp === "reactions") { if (!obj) refuse("shape", `${at} must be {<action>: handler}`, "");
    const kinds = Object.keys(COMPONENTS.reactions.handlers), held = COMPONENTS.reactions.reservedKinds;
    for (const [act, h] of Object.entries(v)) { if (!carry && Object.hasOwn(held, h?.kind)) refuse("reserved", `reactions.${act}: the handler kind '${h.kind}' is reserved: ${held[h.kind]}`, `handler kinds: ${kinds.join(", ")}; a script handler computes anything else`, { status: "reserved" });
      if (!kinds.includes(h?.kind) && !(carry && Object.hasOwn(held, h?.kind))) refuse("shape", `reactions.${act}: no handler kind '${h?.kind}'`, `handler kinds: ${kinds.join(", ")}`, { didYouMean: guess(String(h?.kind), kinds) });
      if (h.component !== undefined && !isComponent(h.component)) refuse("shape", `reactions.${act}.component '${h.component}' isn't a component name`, "§3.1");
      if (h.kind === "set" && !isComponent(h.component)) refuse("shape", `reactions.${act} (set) needs a component`, "e.g. {kind: 'set', component: 'openable', field: 'locked', value: true}");
      for (const f of ["field", "unless"]) if (h[f] !== undefined && typeof h[f] !== "string") refuse("shape", `reactions.${act}.${f} is a field name (a string)`, "");
      if (h.kind === "reset" && !(Array.isArray(h.targets) && h.targets.length >= 1 && h.targets.length <= 64 && h.targets.every((t) => typeof t === "string")))
        refuse("shape", `reactions.${act} (reset) names what it sends home: targets [1 to 64 ids]`, "e.g. {reset: {kind: 'reset', targets: ['ball-0', 'ball-1']}}");
      if (h.kind === "reset") { const gone = h.targets.filter((t) => !s.entities[t]); if (gone.length) refuse("not-found", `reactions.${act} (reset) names ${gone.join(", ")}, which ${gone.length > 1 ? "aren't" : "isn't"} here`, "", { didYouMean: guessEntity(gone[0], s) }); }
      if (h.kind === "impulse") for (const f of ["strength", "angular"]) if (h[f] !== undefined && !(typeof h[f] === "number" && Number.isFinite(h[f]))) refuse("shape", `reactions.${act}.${f} is a number`, "e.g. {push: {kind: 'impulse', strength: 0.5}}");
      if (h.kind === "script" && !(typeof h.script === "string" && isComponent(`script:${h.script}`))) refuse("shape", `reactions.${act} (script) names the script: {kind: 'script', script: '<name>'} for the script:<name> on this thing`, "e.g. {ring: {kind: 'script', script: 'bell'}}");
      handlerCheck(at, act, h); effectCheck(s, id, act, h); } }
  mediaCheck(s, id, comp, v, at, obj, carry);
  if (comp === "terrain" && obj && v.kind === "flat") { const extra = Object.keys(v).filter((k) => k !== "kind" && k !== "height" && v[k] != null);
    if (extra.length) refuse("shape", `${at} is flat: {kind: 'flat', height} takes no ${extra.join(", ")}`, "terrain {kind: 'flat', height: <m>}; shaped ground is kind noise (features, heightmap)"); }
  if (comp === "terrain" && obj && !carry && Object.hasOwn(COMPONENTS.terrain.reservedKinds, v.kind)) refuse("reserved", `${at}.kind '${v.kind}' is reserved: ${COMPONENTS.terrain.reservedKinds[v.kind]}`, "terrain {kind: 'noise', seed, size, amplitude, …}; an image as the base is heightmap {grid, min, max}", { status: "reserved" });
  const keepParticlesAt = baseOf(comp) === "particles" && unchangedStoredAt(v, prevVal);
  if (baseOf(comp) === "particles" && obj && !carry && (LEGACY_FIELDS.some((k) => k in v) || ("at" in v && !keepParticlesAt))) refuse("shape", `${at}: ${instanceProblem(v, null)}`, `PROTOCOL §4 / §9.2: {effect: '${ESSENTIAL_NAMES[0]}'} or an uploaded effect's address; place an offset emitter on a child entity (parent {to}, transform {pos})`);
  if (comp === "water" && obj && id === "@world" && v.level === undefined) refuse("schema", `${at} needs level`, COMPONENTS.water.help);
  if (comp === "water" && obj && v.flow !== undefined && !(Array.isArray(v.flow) && (v.flow.length === 2 || (v.flow.length === 3 && id !== "@world")) && v.flow.every(isNum) && v.flow.every((x) => Math.abs(x) <= 100)))
    refuse("shape", id === "@world" ? `${at}.flow is a current [x, z] in metres a second, each within ±100` : `${at}.flow is a current [x, z] or [x, y, z] in metres a second (its own frame), each within ±100`, COMPONENTS.water.help);
  if (comp === "water" && obj && Array.isArray(v.waves)) v.waves.forEach((w, i) => { const ok = w && typeof w === "object" && !Array.isArray(w) && Object.keys(w).every((k) => ["amplitude", "wavelength", "direction", "phase"].includes(k))
      && isNum(w.amplitude) && w.amplitude >= 0 && w.amplitude <= 5 && isNum(w.wavelength) && w.wavelength >= 0.1 && w.wavelength <= 1e4
      && Array.isArray(w.direction) && w.direction.length === 2 && w.direction.every(isNum) && Math.hypot(...w.direction) > 0 && (w.phase === undefined || isNum(w.phase));
    if (!ok) refuse("shape", `${at}.waves[${i}] is {amplitude (m, 0..5), wavelength (m, 0.1..10000), direction [x, z] (not zero), phase? (rad)}`, "e.g. waves: [{amplitude: 0.3, wavelength: 12, direction: [1, 0]}]"); });
  if (comp === "climb" && obj && v.points !== undefined && !(Array.isArray(v.points) && v.points.length >= 2 && v.points.length <= 16 && v.points.every((p) => Array.isArray(p) && p.length === 3 && p.every((x) => isNum(x) && Math.abs(x) <= 1e4))))
    refuse("shape", `${at}.points is 2–16 points [x, y, z] in the thing's own frame (metres, each within ±10000)`, "e.g. climb {points: [[0, 0, 0.3], [0, 3, 0.3]]}");
  if (comp === "climb" && obj && Array.isArray(v.face) && !(Math.hypot(v.face[0], v.face[2]) > 1e-6)) refuse("shape", `${at}.face is a direction with a part in the ground plane (x or z not 0)`, "e.g. face: [0, 0, 1]: the climber faces the thing's +z");
  if (comp === "sky" && obj && v.color !== undefined) { const bad = colorProblem(v.color);
    if (bad) refuse("shape", `${at}.color${bad.startsWith(".") ? "" : " "}${bad}`, "e.g. color: 0xff7ab8, or color: {stops: [{at: 0, color: 0xff7ab8}, {at: 1, color: 0x4a2a8a}], blend: 'linear', space: 'oklab'} (0 is the horizon, 1 straight up)"); }
  if (comp === "zone" && obj && typeof v.shape === "string") { const need = { box: ["size"], sphere: ["radius"], capsule: ["radius", "height"], cylinder: ["radius", "height"] }[v.shape];
    const geo = ["size", "radius", "height"], fix = "e.g. zone {shape: 'box', size: [4, 2, 4]}, {shape: 'sphere', radius: 3} or {shape: 'cylinder', radius: 2, height: 5}";
    for (const k of geo) if (need && v[k] !== undefined && !need.includes(k)) refuse("shape", `${at}: a ${v.shape} takes ${need.join(" and ")}, not ${k}`, fix);
    if (need && v.global !== true) for (const k of need) if (v[k] === undefined) refuse("schema", `${at}: a ${v.shape} needs ${k}`, fix); }
  for (const [f, allowed] of Object.entries(COMPONENTS[comp.split(":")[0]]?.enums ?? {})) if (obj && v[f] !== undefined && !allowed.includes(v[f])) refuse("shape", `${comp}.${f} must be one of ${allowed.join(" | ")}, got ${JSON.stringify(v[f])}`, `schema {component: '${comp}'}`);
  if (obj && (comp === "sound" || comp === "audio-volume" || comp === "voice-relay" || comp === "instrument") && v.effects !== undefined) {
    const bad = checkAudioEffects(v.effects, `${at}.effects`);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  schemaCheck(at, comp, v, { carry, guess, allowKeys: keepParticlesAt ? ["at"] : [] });
  if (!carry && (comp.startsWith("terrain-feature:") || comp.startsWith("terrain-tile:"))) groundPieceCheck(s, at, comp, v);
  if (baseOf(comp) === "var") {
    const bad = checkVarDef(s, id, comp, v, { carry });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (baseOf(comp) === "rule") {
    const bad = checkRuleDef(s, id, comp, v, { carry });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (baseOf(comp) === "timer") {
    const bad = checkTimerDef(s, id, comp, v, { carry });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (baseOf(comp) === "state-machine") {
    const bad = checkStateMachineDef(s, id, comp, v, { carry });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (baseOf(comp) === "bind") {
    const bad = checkBindDef(s, id, comp, v, { carry });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (baseOf(comp) === "timeline") {
    const bad = checkTimelineDef(s, id, comp, v, { carry });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "stops") {
    const bad = checkStopsDef(s, id, comp, v, { carry });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (baseOf(comp) === "constraint") {
    const bad = checkConstraintDef(s, id, comp, v, { carry });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "link") {
    const bad = checkLinkDef(s, id, comp, v, { carry });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "license") {
    const bad = checkLicenseDef(s, id, comp, v, { carry });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (baseOf(comp) === "surface") {
    const bad = checkSurfaceDef(s, id, comp, v, { carry });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "wind") {
    const bad = checkWindDef(s, id, comp, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "plot") {
    const bad = checkPlotDef(s, id, comp, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
    if (obj && v.who !== undefined && !(typeof v.who === "string" && v.who.startsWith("tag:"))) whoOk(v.who, at);
  }
  if (comp === "lever") {
    const bad = checkLeverDef(s, id, comp, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
    if (obj && v.who !== undefined && !(typeof v.who === "string" && v.who.startsWith("tag:"))) whoOk(v.who, at);
  }
  if (comp === "sound" && obj) {
    const bad = checkSoundExtras(s, id, comp, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "audio-volume" && obj) {
    const bad = checkAudioVolumeExtras(s, id, comp, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
    if (v.who !== undefined && !(typeof v.who === "string" && v.who.startsWith("tag:"))) whoOk(v.who, at);
  }
  if (comp === "voice-relay") {
    const bad = checkVoiceRelayDef(s, id, comp, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "instrument") {
    const bad = checkInstrumentDef(s, id, comp, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
    if (obj && v.who !== undefined && !(typeof v.who === "string" && v.who.startsWith("tag:"))) whoOk(v.who, at);
  }
  if (comp.startsWith("leaderboard:")) {
    const bad = checkLeaderboardDef(at, v, comp);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "ui-canvas" || comp.startsWith("ui-canvas:")) {
    const inPlot = id !== "@world" && !!s?.entities?.[id]?.c?.plot;
    const bad = checkUiCanvasDef(at, v, { entityId: id, comp, inPlot });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
    if (obj && v.who !== undefined && !(typeof v.who === "string" && v.who.startsWith("tag:"))) whoOk(v.who, at);
  }
  if (id === "@world" && comp === "about" && obj && typeof v.image === "string" && v.image.startsWith("camera:")) {
    refuse("shape", `${at}.image must be a static stored image, never a live camera feed`, "use a stored sha256:<64> image ref");
  }
  // C-10: shader, instances, lod-group
  if (comp === "shader" || comp.startsWith("shader:")) {
    const inPlot = id !== "@world" && !!s?.entities?.[id]?.c?.plot;
    const hasBodyOwner = id !== "@world" && !!s?.entities?.[id]?.c?.["body-owner"];
    const bad = checkShaderDef(at, v, { inPlot, hasBodyOwner });
    if (bad) refuse(bad.code, bad.reason ?? bad.why, bad.fix);
  }
  if (comp === "instances") {
    const bad = checkInstancesDef(at, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "lod-group") {
    const bad = checkLodGroupDef(at, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  // C-11: portal, fog-volume, picture.sheet, particle-effect:<k>, render
  if (comp === "portal") {
    const bad = checkPortalDef(at, v, { entityId: id });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
    if (!carry && typeof v.to === "string" && !v.to.startsWith("@") && (!s.entities?.[v.to] || v.to === "@world")) {
      refuse("not-found", `${at}.to: no thing called '${v.to}'`, "look lists what's here", { didYouMean: guessEntity(v.to, s, false) });
    }
  }
  if (comp === "fog-volume") {
    const hasZone = !!s?.entities?.[id]?.c?.zone;
    const bad = checkFogVolumeDef(at, v, { hasZone });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "picture" && obj && v.sheet !== undefined) {
    const bad = checkPictureSheetDef(`${at}.sheet`, v.sheet);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp.startsWith("particle-effect:")) {
    const bad = checkParticleEffectKey(at, comp.slice("particle-effect:".length));
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "render") {
    const inPlot = id !== "@world" && !!s?.entities?.[id]?.c?.plot;
    const bad = checkRenderExtras(at, v, { inPlot });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  // C-14: clip-def, anim-layer, morphs, avatar, locomotion, face, control, spring-bone, ragdoll, rope/line/trail/cloth, camera
  if (comp.startsWith("clip-def:")) {
    const bad = checkClipDef(at, v, comp);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp.startsWith("anim-layer:")) {
    const bad = checkAnimLayerDef(at, v, comp);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "morphs") { const bad = checkMorphsDef(at, v); if (bad) refuse(bad.code, bad.reason, bad.fix); }
  if (comp === "avatar") { const bad = checkAvatarDef(at, v); if (bad) refuse(bad.code, bad.reason, bad.fix); }
  if (comp === "locomotion") { const bad = checkLocomotionDef(at, v, { hasAvatar: !!s?.entities?.[id]?.c?.avatar }); if (bad) refuse(bad.code, bad.reason, bad.fix); }
  if (comp.startsWith("face:")) { const bad = checkFaceDef(at, v, { hasAvatar: !!s?.entities?.[id]?.c?.avatar }); if (bad) refuse(bad.code, bad.reason, bad.fix); }
  if (comp.startsWith("control:")) { const bad = checkControlDef(at, v, { hasAvatar: !!s?.entities?.[id]?.c?.avatar }); if (bad) refuse(bad.code, bad.reason, bad.fix); }
  if (comp.startsWith("spring-bone:")) { const bad = checkSpringBoneDef(at, v); if (bad) refuse(bad.code, bad.reason, bad.fix); }
  if (comp === "ragdoll") { const bad = checkRagdollDef(at, v, { hasAvatar: !!s?.entities?.[id]?.c?.avatar }); if (bad) refuse(bad.code, bad.reason, bad.fix); }
  if (comp === "rope") {
    const bad = checkRopeDef(at, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
    if (!carry && obj) {
      for (const end of ["from", "to"]) {
        if (typeof v[end] === "string" && !v[end].startsWith("@") && (!s.entities?.[v[end]] || v[end] === "@world")) {
          refuse("not-found", `${at}.${end}: no thing called '${v[end]}'`, "look lists what's here", { didYouMean: guessEntity(v[end], s, false) });
        }
      }
    }
  }
  if (comp === "line") {
    const bad = checkLineDef(at, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
    if (!carry && obj) {
      for (const end of ["from", "to"]) {
        if (typeof v[end] === "string" && !v[end].startsWith("@") && (!s.entities?.[v[end]] || v[end] === "@world")) {
          refuse("not-found", `${at}.${end}: no thing called '${v[end]}'`, "look lists what's here", { didYouMean: guessEntity(v[end], s, false) });
        }
      }
    }
  }
  if (comp === "trail") { const bad = checkTrailDef(at, v); if (bad) refuse(bad.code, bad.reason, bad.fix); }
  if (comp === "cloth") { const bad = checkClothDef(at, v); if (bad) refuse(bad.code, bad.reason, bad.fix); }
  if (comp === "camera") { const bad = checkCameraDef(at, v); if (bad) refuse(bad.code, bad.reason, bad.fix); }
  if (baseOf(comp) === "gradient") {
    const bad = checkGradientDef(s, id, comp, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (baseOf(comp) === "curve") {
    const bad = checkCurveDef(s, id, comp, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (baseOf(comp) === "material-def") {
    const bad = checkMaterialDef(s, id, comp, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (baseOf(comp) === "material" && obj) {
    const bad = checkMaterialPbrFields(s, id, comp, v, { isDef: false });
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "decal" && obj && typeof v.texture === "string") {
    const bad = detectCanvasCycle(s, id, v.texture);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "layer") {
    const bad = checkLayerDef(s, id, comp, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "render-layers") {
    const bad = checkRenderLayersDef(s, id, comp, v);
    if (bad) refuse(bad.code, bad.reason, bad.fix);
  }
  if (comp === "ground" && obj && v.material !== undefined) {
    if (typeof v.material !== "string" || !SLUG_KEY_RE.test(v.material)) {
      refuse("shape", `${at}.material must be a material-def slug (a-z, 0-9, '-')`, "e.g. material: 'grass-mat'");
    }
  }
  if ((comp === "physics" || comp === "collider") && obj && v.surface !== undefined) {
    if (typeof v.surface !== "string" || !SURFACE_SLUG.test(v.surface)) {
      refuse("shape", `${at}.surface must be a surface slug (e.g. 'wood', 'rubber', or a @world.surface:<slug>)`, "use one of the 10 built-in presets or a custom @world.surface:<slug>");
    }
  }
  if (comp === "physics-volume" && obj) {
    if (v.affects !== undefined) {
      if (!Array.isArray(v.affects) || v.affects.length === 0 || new Set(v.affects).size !== v.affects.length || v.affects.some((x) => !VOLUME_AFFECTS.includes(x))) {
        refuse("shape", `${at}.affects must be a non-empty list of unique channels (${VOLUME_AFFECTS.join(" | ")})`, "e.g. ['bodies'], ['things'], or ['bodies', 'things']");
      }
    }
    if (v.gravityDir !== undefined) {
      if (!nums(v.gravityDir, 3, 1e4) || Math.hypot(...v.gravityDir) < 1e-6) {
        refuse("shape", `${at}.gravityDir must be a non-zero [x, y, z] vector`, "e.g. [0, -1, 0]");
      }
    }
    if (v.launch !== undefined) {
      if (!nums(v.launch, 3, LAUNCH_MAX_SPEED)) {
        refuse("bounds", `${at}.launch must be [x, y, z] m/s with ||v|| <= ${LAUNCH_MAX_SPEED}`, `keep launch speed at or below ${LAUNCH_MAX_SPEED} m/s`);
      }
      if (Math.hypot(...v.launch) > LAUNCH_MAX_SPEED + 1e-9) {
        refuse("bounds", `${at}.launch speed ${Math.hypot(...v.launch).toFixed(2)} m/s exceeds max ${LAUNCH_MAX_SPEED} m/s`, `keep ||launch|| <= ${LAUNCH_MAX_SPEED} m/s`);
      }
    }
  }
  if ((comp === "teleporter" || comp === "spawn-point") && obj && v.who !== undefined) {
    if (typeof v.who === "string" && v.who.startsWith("tag:")) {
      if (!isValidTagPattern(v.who.slice(4))) refuse("shape", `${at}.who: invalid tag pattern ${JSON.stringify(v.who)}`, "e.g. 'tag:team:red' or 'tag:team:*'");
    } else {
      whoOk(v.who, at);
    }
  }
  if (!carry && ["var", "timer", "timeline", "state-machine"].includes(baseOf(comp))) {
    const b = baseOf(comp), k = comp.slice(b.length + 1);
    for (const otherBase of ["var", "timer", "timeline", "state-machine"]) {
      if (otherBase !== b && Object.hasOwn(s.entities?.[id]?.c ?? {}, `${otherBase}:${k}`)) {
        refuse("conflict", `${at}: key '${k}' collides with sibling ${id}.${otherBase}:${k}`, `choose a distinct key for ${comp}`);
      }
    }
  }
  if (comp === "tags") {
    if (!Array.isArray(v)) refuse("shape", `${at} must be an array of up to ${MAX_TAGS} tag strings`, "e.g. ['ball', 'team:red']");
    if (v.length > MAX_TAGS) refuse("bounds", `${at} holds ${v.length} tags (max ${MAX_TAGS})`, `keep tags to at most ${MAX_TAGS}`);
    const seen = new Set();
    for (const t of v) {
      if (!isValidTag(t)) refuse("shape", `${at}: invalid tag ${JSON.stringify(t)} (lowercase a-z, 0-9, ':', '-', 1–32 chars)`, "e.g. 'ball' or 'team:red'");
      if (seen.has(t)) refuse("shape", `${at}: duplicate tag '${t}'`, "list each tag once");
      seen.add(t);
    }
  }
  if (comp === "trigger" && obj) {
    if (v.who !== undefined) {
      if (typeof v.who === "string" && v.who.startsWith("tag:")) {
        if (!isValidTagPattern(v.who.slice(4))) refuse("shape", `${at}.who: invalid tag pattern ${JSON.stringify(v.who)}`, "e.g. 'tag:team:red' or 'tag:team:*'");
      } else {
        whoOk(v.who, at);
      }
    }
    if (v.detect !== undefined) {
      if (!Array.isArray(v.detect) || v.detect.length === 0 || new Set(v.detect).size !== v.detect.length) {
        refuse("shape", `${at}.detect must be a non-empty list of unique kinds ('bodies', 'things')`, "e.g. ['bodies'] or ['things']");
      }
    }
    if (v.tags !== undefined) {
      if (!Array.isArray(v.tags) || v.tags.length > MAX_TRIGGER_TAGS) refuse("bounds", `${at}.tags allows at most ${MAX_TRIGGER_TAGS} patterns`, `use at most ${MAX_TRIGGER_TAGS} tag patterns`);
      for (const pat of v.tags) {
        if (!isValidTagPattern(pat)) refuse("shape", `${at}.tags: invalid tag pattern ${JSON.stringify(pat)}`, "use an exact tag or 'prefix:*' (e.g. 'team:*')");
      }
    }
    if (v.follow !== undefined && v.follow !== null) {
      const f = v.follow;
      const okStr = typeof f === "string" && (isEntityId(f) || isIdentity(f) || /^@[a-z][a-z0-9-]*$/.test(f));
      const okObj = f && typeof f === "object" && !Array.isArray(f) && isIdentity(f.person) && (f.bone === undefined || typeof f.bone === "string");
      if (!okStr && !okObj) refuse("shape", `${at}.follow must be a thing id, person id, @word, or {person, bone?}`, "e.g. 'ball-1', 'u-…', or {person: 'u-…', bone: 'head'}");
    }
  }
  if (comp === "events" && obj) {
    if (v.who !== undefined) {
      if (typeof v.who === "string" && v.who.startsWith("tag:")) {
        if (!isValidTagPattern(v.who.slice(4))) refuse("shape", `${at}.who: invalid tag pattern ${JSON.stringify(v.who)}`, "e.g. 'tag:team:red' or 'tag:team:*'");
      } else {
        whoOk(v.who, at);
      }
    }
    for (const field of ["on", "emit"]) {
      if (v[field] !== undefined) {
        if (!Array.isArray(v[field]) || v[field].some((x) => typeof x !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(x))) {
          refuse("shape", `${at}.${field} must be an array of event names (a-z, 0-9, '-', 1–32 chars)`, "e.g. ['use', 'enter']");
        }
      }
    }
  }
}
const LOOK_WORDS = ["@viewer", "@nearest"];
const ROTATING = new Set(["pendulum", "spin"]);
const isLookAt = (k) => k === "look-at" || k.startsWith("look-at:");
const nodeOf = (k, v) => (k === "motion" || k.startsWith("motion:") ? motionNode(k, v) : k.includes(":") ? k.slice(k.indexOf(":") + 1) : null);
function mediaCheck(s, id, comp, v, at, obj, carry = false) {
  mediaValueCheck(comp, v, at, obj);
  if (comp === "video" && obj && v.source !== undefined) {
    if (!carry && !isAdmittedSource(v.source)) { const ids = admittedSources();
      refuse("not-found", `${at}.source '${v.source}' isn't a stream this server's operator admitted`, ids.length ? `admitted here: ${ids.join(", ")}` : "this server admits no video sources yet: its operator lists them in the source registry", { didYouMean: guess(v.source, ids) }); } }
  if (comp === "story" && obj && Array.isArray(v.marks)) { const seen = new Set();
    for (const m of v.marks) { if (typeof m !== "string") refuse("shape", `${at}.marks holds thing ids (strings)`, "");
      if (m === id) refuse("loop", `${id}'s story can't mark ${id} itself`, "marks names other things: what this one commemorates");
      if (seen.has(m)) refuse("shape", `${at}.marks names ${m} twice`, ""); seen.add(m);
      if (!s.entities[m] || m === "@world") refuse("not-found", `${at}.marks: no thing called '${m}'`, "look lists what's here", { didYouMean: guessEntity(m, s, false) }); } }
  if (comp === "text" && obj && typeof v.text === "string" && v.text.split("\n").length > 16) refuse("bounds", `${at}.text is ${v.text.split("\n").length} lines; a sign holds at most 16`, "a longer text is a story (Inspect reads it), or several signs");
  if (isLookAt(comp) && obj) {
    const T = v.target;
    if (isTargetSpecObj(T)) { }
    else if (typeof T === "string" && T.startsWith("@") && !LOOK_WORDS.includes(T)) refuse("shape", `${at}.target '${T}' isn't one of ${LOOK_WORDS.join(", ")}`, "@viewer: each viewer's own eyes; @nearest: whoever is nearest; or a thing's id, or a person's identity (u-…)", { didYouMean: guess(T, LOOK_WORDS) });
    else if (typeof T === "string" && T.startsWith("@")) { }
    else if (typeof T === "string" && /^u-/.test(T)) { if (!isIdentity(T)) refuse("shape", `${at}.target '${T}' isn't an identity`, "whois {name} finds a person's identity"); }
    else if (typeof T === "string") { if (!s.entities[T] || T === "@world") refuse("not-found", `${at}.target: no thing called '${T}'`, "look lists what's here", { didYouMean: guessEntity(T, s, false) });
      if (T === id || ancestors(s, T).includes(id)) refuse("loop", `${id} can't turn to face ${T === id ? "itself" : `${T}, which rides it`}`, "pick a thing outside it"); }
    if (!carry && isTargetSpecObj(T) && isPersonTarget(T) && isSolidSubtree(s, id)) {
      refuse("solid-field", `${at}: person-targeting look-at cannot drive a solid or interactive subtree`, "set collider: {enabled: false} or move look-at to a non-solid visual child");
    }
    for (const f of ["yaw", "pitch"]) if (v[f] !== undefined) { const lim = f === "yaw" ? Math.PI : Math.PI / 2;
      if (!(Array.isArray(v[f]) && v[f].length === 2 && v[f].every((x) => isNum(x) && Math.abs(x) <= lim + 1e-12) && v[f][0] <= v[f][1])) refuse("bounds", `${at}.${f} is [min, max] radians from rest, each within ±${f === "yaw" ? "π" : "π/2"}, min ≤ max`, `e.g. ${f}: [-0.785, 0.785] (±45°)`); }
    for (const f of ["forward", "up"]) if (typeof v[f] === "string" && !["x", "y", "z"].includes(v[f])) refuse("shape", `${at}.${f} is an axis: x|y|z or [x, y, z] (a negative one is a vector: [0, 0, -1])`, ""); }
  if ((isLookAt(comp) || comp === "motion" || comp.startsWith("motion:")) && obj) {
    const e = s.entities[id]; const node = nodeOf(comp, v);
    if (isLookAt(comp) && e?.c.physics?.kind === "dynamic") refuse("conflict", `${id} is dynamic: physics turns it, so it can't also turn to face something`, "make it static or kinematic (physics {kind: 'static'} or {kind: 'kinematic'}): only a dynamic body is turned by physics");
    const mine = isLookAt(comp) ? (k, x) => (k === "motion" || k.startsWith("motion:")) && ROTATING.has(x?.type) : (k) => isLookAt(k);
    if (carry || (!isLookAt(comp) && !ROTATING.has(v.type))) return;
    for (const [k, x] of Object.entries(e?.c ?? {})) if (k !== comp && mine(k, x) && nodeOf(k, x) === node)
      refuse("conflict", `${node ? `${id}'s ${node}` : id} already turns by ${isLookAt(k) ? k : `${x.type} (${k})`}; one thing turns a node at a time`, `remove ${k} first, or put ${comp.split(":")[0]} on another part`); }
}
const LEVEL_FIX = "give the world a ground that isn't level first: set {id: '@world', component: 'terrain', value: {kind: 'noise', amplitude: 0}} is flat ground you can shape (amplitude rolls hills)";
function groundPieceCheck(s, at, comp, v) {
  const worldComp = s.entities["@world"]?.c ?? {}, feature = comp.startsWith("terrain-feature:"), def = COMPONENTS[feature ? "terrain-feature" : "terrain-tile"];
  if (!shapeable(worldComp.terrain)) refuse("level-ground", `${at}: this world's ground is the level floor (${worldComp.terrain ? "its terrain is kind flat" : "it has no terrain"}), which nothing shapes`, LEVEL_FIX);
  if (feature) {
    const pts = v.type === "ridge" ? ["x1", "z1", "x2", "z2"] : ["x", "z"], other = v.type === "ridge" ? ["x", "z"] : ["x1", "z1", "x2", "z2"];
    for (const k of pts) if (v[k] === undefined) refuse("schema", `${at}: a ${v.type} needs ${pts.join(", ")}`, def.help);
    const stray = [...other, ...(v.type === "flatten" ? [] : ["edge"])].find((k) => v[k] !== undefined);
    if (stray) refuse("shape", `${at}: a ${v.type} takes ${pts.join(", ")}${v.type === "flatten" ? ", edge" : ""}, not ${stray}`, def.help);
    if (!featureOf(v)) refuse("shape", `${at} isn't a shape the ground reads`, def.help);
    const n = Object.keys(worldComp).filter((k) => k.startsWith("terrain-feature:")).length;
    if (n > MAX_NAMED) refuse("full", `this world holds ${MAX_NAMED} named terrain features, the most a ground carries`, "delete one first (delete {id: '@world', component: 'terrain-feature:<name>'}); finer work is sculpt's");
    return; }
  const ij = tileIndex(comp.slice(13));
  if (!ij) refuse("shape", `${comp} names no tile of the ground: a key is <i>-<j>, each 0–${SCULPT.span - 1} with no leading zero`, def.help);
  if (!tileOf(v)) refuse("shape", `${at}.mm must be ${SCULPT.tile ** 2} whole numbers (millimetres), each within ±${SCULPT.limit}`, def.help);
  const n = Object.keys(worldComp).filter((k) => k.startsWith("terrain-tile:")).length;
  if (n > MAX_TILES) refuse("full", `this world's ground holds ${MAX_TILES} sculpted tiles, the most it carries`, "level a tile you don't need (delete {id: '@world', component: 'terrain-tile:<i>-<j>'}); a change that wide is the terrain's own (its heightmap, or a feature)");
}
/** A written value as the fold will read it (member is basic in a role position); a role-defs naming both is refused, never
 *  halved. The one write-time reading: the gate, a merge patch (writes.js) and a reaction's would-be value all go through it. */
function writtenRoles(id, comp, v) {
  if (id === "@world" && comp === "role-defs" && v && typeof v === "object" && !Array.isArray(v) && Object.hasOwn(v, "member") && Object.hasOwn(v, "basic"))
    refuse("shape", "@world.role-defs names both member and basic: member is the basic role's earlier id, so the two are one role", "send basic alone");
  return canonRoles(id, comp, v);
}
const checkingEffects = new Set();
function effectCheck(s, id, act, h) {
  if (h.kind !== "set" && h.kind !== "toggle") return;
  if (checkingEffects.has(h)) return;
  const { comp, field } = h.kind === "toggle" ? toggleOf(h) : { comp: h.component, field: h.field };
  const c = s.entities[id]?.c ?? {}; const isObj = (x) => x && typeof x === "object" && !Array.isArray(x) && x !== REDACTED;
  const where = `reactions.${act}`;
  const would = (comp, value) => { checkingEffects.add(h); try { valueCheck(s, { id, comp, value: writtenRoles(id, comp, value) }); }   // as the gate will write it
    catch (e) { if (!(e instanceof Refusal)) throw e; refuse(e.code, `${where} would set ${id}.${comp} to something the authority refuses: ${e.reason}`, e.fix, e.didYouMean ? { didYouMean: e.didYouMean } : undefined); }
    finally { checkingEffects.delete(h); } };
  if (field !== undefined && !isObj(c[comp])) refuse("no-target", `${where} changes ${comp}.${field}, and ${id} has no ${comp}`,
    comp === "openable" && h.component === undefined ? "make it openable first (openable {open: false}), or name the component and field to flip" : `give it ${comp} first (in the same batch is fine)`);
  const ftype = COMPONENTS[comp.split(":")[0]]?.fields?.[field];
  if (h.kind === "toggle" && field !== undefined && ftype && ftype !== "bool" && ftype !== "any") refuse("shape", `${where} flips ${comp}.${field}, which is a ${ftype}; a toggle flips true/false`, "use a set handler to give it a value");
  if (h.kind === "toggle") { if (field === undefined) would(comp, !c[comp]); else { would(comp, { ...c[comp], [field]: true }); would(comp, { ...c[comp], [field]: false }); } }
  else would(comp, field === undefined ? h.value : { ...c[comp], [field]: h.value });
}
function handlerCheck(at, act, h) {
  const R = COMPONENTS.reactions; if (!R.handlers[h.kind]) return;
  const allowed = [...Object.keys(R.common), ...Object.keys(R.handlers[h.kind]?.args ?? {})];
  unknownKeys(`${at}.${act}`, h, [...new Set(allowed)], `a '${h.kind}' handler`);
  if (h.hint !== undefined && typeof h.hint !== "boolean") refuse("shape", `${at}.${act}.hint is true or false`, "hint: false keeps the action off the list for people who can't inspect");
}
function restCheck(w, cap, after) {
  const sf = w.sim();
  for (const id of cap.ids) { const b = sf.sim?.bodies[id];
    const lost = sf.rested.some((r) => r.id === id && r.seq === cap.launch && r.lost);
    if (!lost && (!b || !b.resting || sf.launched[id]?.seq !== cap.launch)) refuse("not-at-rest", `the engine doesn't have ${id} at rest from launch ${cap.launch}`, "");
    if (JSON.stringify(worldPose(after, id).pos) !== JSON.stringify(b.p)) refuse("not-the-engine's", `${id} would rest at ${JSON.stringify(worldPose(after, id).pos)}; the engine has it at ${JSON.stringify(b.p)}`, "");
    if (b.q && JSON.stringify(worldPose(after, id).q) !== JSON.stringify(b.q)) refuse("not-the-engine's", `${id} would rest turned ${JSON.stringify(worldPose(after, id).q)}; the engine has it at ${JSON.stringify(b.q)}`, ""); }
}
const ZONED = ["water", "water-exclusion"];
const globalWater = (id, c) => c.water !== undefined && c.zone?.global === true
  && { code: "shape", reason: `${id} has water on a global zone: world-wide water goes on @world`, fix: "world-wide water goes on @world: set {id:'@world', component:'water', value: {level, …}}" };
const zoneFix = (id, what) => `${what} on a thing needs a sibling zone {shape, size}, a box: a create carries it beside (components: {…, zone: {shape: 'box', size: [x, y, z]}}); on a thing that exists, set {id: '${id}', component: 'zone', value: {shape: 'box', size: [x, y, z]}}`;
export function zoneRules(s, ids) {
  for (const id of ids) { const c = s.entities[id]?.c; if (!c || id === "@world") continue;
    { const pa = c["physics-volume"];
      if (pa?.modes !== undefined && !(Array.isArray(pa.modes) && pa.modes.length && pa.modes.every((m) => VOLUME_MODES.includes(m)))) {
        const off = Array.isArray(pa.modes) ? pa.modes.filter((m) => !VOLUME_MODES.includes(m)) : [];
        return { code: "shape", reason: `${id}.physics-volume.modes is ${JSON.stringify(off.length ? off : pa.modes)}${off.length ? ", not a mode" : ""}: a non-empty list of ${VOLUME_MODES.join(" | ")}`,
          fix: `modes: any of ${VOLUME_MODES.join(", ")}, or leave it out for every mode` }; } }
    if (c["physics-volume"] !== undefined && !(c.zone?.global === true || ["box", "sphere", "capsule", "cylinder"].includes(c.zone?.shape))) return { code: c.zone === undefined ? "needs" : "shape", reason: `${id}.physics-volume: ${c.zone === undefined ? "a physics-volume on a thing needs a sibling zone {shape, ...} (its extent)" : `it reads a box, sphere, capsule, cylinder or global zone (shape '${c.zone.shape}' isn't read)`}`, fix: zoneFix(id, "a physics-volume") };
    if (c.wind !== undefined && !(c.zone?.global === true || ["box", "sphere", "capsule", "cylinder"].includes(c.zone?.shape))) return { code: c.zone === undefined ? "needs" : "shape", reason: `${id}.wind: ${c.zone === undefined ? "wind on a thing needs a sibling zone {shape, ...} (or put world wind on @world)" : `it reads a box, sphere, capsule, cylinder or global zone (shape '${c.zone.shape}' isn't read)`}`, fix: zoneFix(id, "wind") };
    if (c.plot !== undefined && !(c.zone?.shape === "box" && c.zone.global !== true)) return { code: c.zone === undefined ? "needs" : "shape", reason: `${id}.plot: ${c.zone === undefined ? "a plot on a thing needs a sibling box zone {shape: 'box', size}" : c.zone.global === true ? "a plot cannot use a global zone" : `a plot requires a box zone (got '${c.zone.shape}')`}`, fix: zoneFix(id, "a plot") };
    // gi-volume and reflection-probe read a box zone, never a global one: a grid, and a room's picture, need an extent (client/lib/render/gi.js, shared/zone.js reflectionProbesOf)
    for (const k of ["gi-volume", "reflection-probe"])
      if (c[k] !== undefined && !(c.zone?.shape === "box" && c.zone.global !== true)) return { code: c.zone === undefined ? "needs" : "shape", reason: `${id}.${k}: ${c.zone === undefined ? `a ${k} on a thing needs a sibling zone {shape: 'box', size} (its extent)` : c.zone.global === true ? "it reads its zone's box, and a global zone has none" : `it reads a box zone (shape '${c.zone.shape}' isn't read)`}`, fix: zoneFix(id, `a ${k}`) };
    if (c.mirror !== undefined && c.mesh?.shape !== "plane") return { code: c.mesh === undefined ? "needs" : "shape", reason: `${id}.mirror: ${c.mesh === undefined ? "a mirror needs a flat thing: a sibling mesh {shape: 'plane', size}" : `a mirror is flat, and the mesh here is a ${c.mesh?.shape}`}`,
      fix: `a create carries the plane beside it (components: {mesh: {shape: 'plane', size: [1, 0.05, 2]}, mirror: {}}); on a thing that exists, set {id: '${id}', component: 'mesh', value: {shape: 'plane', size: [x, 0.05, z]}} first, or take the mirror off before changing the shape` };
    if (c["audio-volume"] !== undefined) {
      if (!c.zone) return { code: "needs", reason: `${id}.audio-volume: an audio-volume on a thing needs a sibling zone {shape, ...} (its extent)`, fix: zoneFix(id, "an audio-volume") };
      if (c.zone.global === true) return { code: "shape", reason: `${id}.audio-volume cannot use a global zone: world-wide speech range goes on @world.speech`, fix: "use a bounded zone (box, sphere, capsule or cylinder), or set @world.speech for world-wide range" };
    }
    if (c["voice-relay"] !== undefined) {
      const fromId = c["voice-relay"]?.from;
      const fromEnt = typeof fromId === "string" ? s.entities[fromId] : null;
      const fromZone = fromEnt?.c?.zone;
      if (!fromEnt || !fromZone || fromZone.global === true) {
        return { code: "needs", reason: `${id}.voice-relay.from ('${fromId}') needs a non-global zone`, fix: "point voice-relay.from at a thing with a bounded zone {shape, ...}" };
      }
      const fromAv = fromEnt.c?.["audio-volume"];
      if (fromAv && typeof fromAv === "object" && isNum(fromAv.inOut) && fromAv.inOut < 1) {
        return { code: "conflict", reason: `${id}.voice-relay.from ('${fromId}') has audio-volume.inOut (${fromAv.inOut}) < 1: a voice-relay cannot tap a private or attenuated room`, fix: "set audio-volume.inOut to 1 (or remove audio-volume) on the source stage, or pick another from entity" };
      }
    }
    const has = ZONED.filter((k) => c[k] !== undefined); if (!has.length) continue;
    if (has.length > 1) return { code: "shape", reason: `${id} has both water and water-exclusion: a thing is a water body or a dry pocket, not both`, fix: "put the dry pocket on a child thing with its own zone" };
    if (c.zone === undefined) return { code: "needs", reason: `${id}.${has[0]}: ${has[0]} on a thing needs a sibling zone {shape, size} (its extent)`, fix: zoneFix(id, has[0]) };
    const g = globalWater(id, c); if (g) return g;
    if (c.zone.shape !== "box" && c.zone.global !== true) return { code: "shape", reason: `${id}.${has[0]} reads a box zone (shape '${c.zone.shape}' isn't read by water yet)`, fix: zoneFix(id, has[0]) }; }
  // Also enforce voice-relay invariants when any referenced `from` entity's zone or audio-volume is mutated
  if (s.hasVoiceRelay) {
    const touchedSet = new Set(ids);
    for (const [rid, rent] of Object.entries(s.entities)) {
      if (rid === "@world" || !rent?.c?.["voice-relay"]) continue;
      const fromId = rent.c["voice-relay"].from;
      if (!touchedSet.has(fromId)) continue;
      const fromEnt = s.entities[fromId];
      const fromZone = fromEnt?.c?.zone;
      if (!fromEnt || !fromZone || fromZone.global === true) {
        return { code: "needs", reason: `${rid}.voice-relay.from ('${fromId}') requires a non-global zone`, fix: `keep a bounded zone on '${fromId}' or remove ${rid}.voice-relay first` };
      }
      const fromAv = fromEnt.c?.["audio-volume"];
      if (fromAv && typeof fromAv === "object" && isNum(fromAv.inOut) && fromAv.inOut < 1) {
        return { code: "conflict", reason: `${rid}.voice-relay.from ('${fromId}') cannot have audio-volume.inOut (${fromAv.inOut}) < 1`, fix: `remove ${rid}.voice-relay before setting audio-volume.inOut < 1 on '${fromId}'` };
      }
    }
  }
  return null;
}
// a collision layer (componentspec collider.layer, Godot's 32 numbered layers plus names)
const LAYER_ITEM = (x) => (Number.isInteger(x) && x >= 1 && x <= 32) || (typeof x === "string" && /^[a-z][a-z0-9_-]{0,39}$/.test(x));
export function colliderRules(s, ids) {
  for (const id of ids) { const c = s.entities[id]?.c; if (!c || id === "@world") continue;
    if (c.physics?.kind === "dynamic" && c.grabbable && typeof c.grabbable === "object" && c.grabbable.keep !== undefined && c.grabbable.keep !== "log") {
      return { code: "conflict", reason: `${id} has grabbable.keep '${c.grabbable.keep}' and physics {kind: 'dynamic'}: off-log grabbable poses cannot be dynamic physics bodies`,
        fix: "use grabbable.keep: 'log', or set physics {kind: 'kinematic'} or {kind: 'none'}" };
    }
    if (c.physics?.kind === "dynamic" && c["live-pose"] !== undefined) {
      return { code: "conflict", reason: `${id} has live-pose and physics {kind: 'dynamic'}: off-log live poses cannot be dynamic physics bodies`,
        fix: "remove live-pose, or set physics {kind: 'kinematic'} or {kind: 'none'}" };
    }
    if (Object.keys(c).some((k) => k.startsWith("constraint:")) && isSolidSubtree(s, id)) {
      return { code: "solid-field", reason: `${id}: constraint cannot drive a solid or interactive/usable entity or subtree`,
        fix: "set collider: {enabled: false} and remove interactive components from the constrained subtree" };
    }
    if (c.collider?.enabled === false && c.physics?.kind === "dynamic") return { code: "shape", reason: `${id} has collider {enabled: false} and physics {kind: 'dynamic'}: a dynamic thing that collides with nothing would fall forever`,
      fix: `keep it solid (delete collider.enabled), or don't let the engine move it: physics {kind: 'kinematic'} (moved by its motion or edits) or {kind: 'none'}` };
    for (const f of ["layer", "mask"]) { const v = c.collider?.[f]; if (v === undefined) continue;
      const odd = v.find((x) => !LAYER_ITEM(x)); if (odd !== undefined || new Set(v).size !== v.length) return { code: "shape", reason: `${id}.collider.${f}: ${odd !== undefined ? `${JSON.stringify(odd)} isn't a layer` : "a layer is named twice"} (a layer is a number 1..32 or a name: a lowercase letter, then letters, digits, - or _, ≤ 40)`, fix: `a list of layers, each once: e.g. ${f}: [1, 'boat-band']` }; }
    if (c.physics?.kind === "dynamic" && !scans(LAYER_DEFAULT, c)) return { code: "shape", reason: `${id}'s collider.layer leaves out 1, the layer loose things scan, and it has physics {kind: 'dynamic'}: the engine would not carry it`, fix: "keep 1 in its layer, or make it kinematic or none" };
    const b = c.collider?.blocks, L = COMPONENTS.collider.itemEnums.blocks; if (b === undefined) continue;
    const odd = b.find((x) => !L.includes(x)); if (odd !== undefined || new Set(b).size !== b.length) return { code: "shape", reason: `${id}.collider.blocks: ${odd !== undefined ? `${JSON.stringify(odd)} isn't a layer` : "a layer is named twice"} (layers: ${L.join(", ")})`, fix: `a list of layers, each once: e.g. blocks: ['hulls'] for a wall only vehicles meet` };
    if (!b.includes("things") && c.physics?.kind === "dynamic") return { code: "shape", reason: `${id}'s collider.blocks leaves out things, and it has physics {kind: 'dynamic'}: the engine would not carry it`, fix: "add 'things' to blocks, or make it kinematic or none" }; }
  return null;
}
/** A bare yaw is a number of radians (PROTOCOL §9): anything else is refused, never coerced, and one past ±2π (spawn.yaw's range, YAW_LIMIT) is degrees typed as radians.
 *  Every door that takes one (set transform, create's at, a copy's at) reaches it through resolve's transform. */
function bareYaw(yaw) {
  if (!isNum(yaw)) refuse("shape", `yaw must be a number (radians about +Y): got ${JSON.stringify(yaw)}`, "e.g. yaw: 1.5708 for a quarter turn; or q [x, y, z, w]");
  if (Math.abs(yaw) <= YAW_LIMIT) return;
  const within = (r) => +Math.atan2(Math.sin(r), Math.cos(r)).toFixed(4) || 0;
  refuse("shape", `yaw ${yaw} is past ±2π: a yaw is radians about +Y, not degrees`, `as degrees, ${yaw}° is yaw ${within(yaw * Math.PI / 180)}; as radians, the same heading is yaw ${within(yaw)}`);
}
export { bareYaw, isLookAt, isNum, nearMiss, restCheck, schemaRefusal, unknownKeys, valueCheck, writtenRoles };

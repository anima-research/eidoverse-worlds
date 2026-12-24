// particle_effects — what a particle EFFECT is: the document a `particles` component names, its limits, the Essentials
// (the built-in effects, by name), its params, and how an older value reads. Pure: the authority, every client, mcpl and
// the translator import it, so they can't disagree about what an effect says or whether it's allowed.
//
// The instance: `particles {effect, part?, seed?, playing?, scale?, params?}`. `effect` names a document: an
// Essentials name ("fire") or the content address of one stored in the world ("sha256:<64 hex>" or "eido:sha256/<64 hex>",
// spec/EIDO-URIS.md). The document describes emitters as modules, in Godot's ParticleProcessMaterial vocabulary
// (shared/particle-sim.js runs it):
//
//   {kind: "particle-effect", v: 1, name?, reads?, emitters: [Emitter, …] (1–8, drawn in this order: a later one over an
//    earlier one), params?: {<name>: Param, …} (≤ 16)}
//   Emitter = {
//     space?:   local (default) | world: Unity's simulationSpace (Godot's local_coords). local rides its thing; world keeps a
//                particle where it was born (smoke trailing a carried torch), and velocity.inherit takes the emitter's motion,
//     spawn:    {amount (1–4000; 8000 across emitters), lifetime (s), lifetimeRandom? 0..1, explosiveness? 0..1, randomness? 0..1, oneShot?,
//                preprocess? (s simulated before the first frame), speedScale?, ratio? 0..1 (the share of amount drawn),
//                rate? (0..4000 a second), bursts? [{time? (s, 0..60), count (0..4000), cycles? (0: forever; default 1),
//                interval? (s, default 0.01)}, …] (1..8)}: Godot's cycle (amount every lifetime), unless rate or bursts is
//                given (Unity's Emission): then amount is the pool's cap, births take free slots, and there is no cycle
//                for explosiveness and randomness to spread or oneShot to end (they are refused beside a rate),
//     shape?:   {type: point | sphere | sphere-surface | box | ring, extents? [x, y, z] (m: a sphere's semi-axes, a box's
//                half-sizes), radius? (a round sphere), ring: radius, inner, height, cone (rad, 0..π/2), axis},
//     velocity?:{direction? [x, y, z], spread? (rad, 0..π), flatness? 0..1, speed? [min, max] (m/s)}  |  {min: [x,y,z], max: [x,y,z]},
//                either with radial? [min, max] (a launch impulse at birth, m/s out from the emitter's origin along each
//                particle's place, or an emitted burst's point; from a point, any way) and inherit? -2..2 (Godot's inherit_velocity_ratio:
//                the share of a source's velocity added at birth: a sub-emitter's parent particle, an emit()'s thrower, or
//                a world-space emitter's own motion),
//     forces?:  {gravity? [x, y, z] (m/s², WORLD frame), linear?, radial?, tangential? ([min, max] m/s²), damping? ([min, max] m/s²)},
//     rotation?:{angle? [min, max] (rad), velocity? [min, max] (rad/s)},
//     size?:    {base (m, a quad's side), random? [min, max] (×), curve? [[t, ×], …] over life},
//     color?:   {base? 0xRRGGBB, alpha? 0..1, ramp? [[t, 0xRRGGBB, alpha], …] over life, initial? (a ramp, sampled once at
//                birth), hue? [min, max] (turns)},
//     drift?: {amount (m), rate? (rad/s)}, swirl?: {radius (m), rate? (rad/s)}, converge?: {amount 0..1}, flicker?: {amount 0..1, rate? (rad/s)},
//     collision?: {mode?: rigid (default) | hide, bounce? 0..1, friction? 0..1, radius? 0..2 (× half its size: how far its
//                centre stays from a surface, 1 resting on its edge; Unity's radiusScale; default 0), mask? [ground | water, …] (the surfaces it meets;
//                Godot's collision_mask, by name; default every one)}: Godot's collision_mode, against the world's
//                collision surfaces (today its ground and water, as each viewer draws them; more may join). The ground is
//                solid (under it is inside it); water is crossed either way (rain going in, bubbles coming out). An
//                impact is an arrival: a particle at rest on a surface doesn't hit it again every frame,
//     sub?:     [{emitter (another emitter's index), on: collision | birth | death, count? 1..200 (default 1)}, …] (1..4;
//                Unity's Sub Emitters list; Godot's at_collision, at_start, at_end): each target is born only from its
//                sources and never emits on its own; on collision needs collision; death is a lifetime's end, never a
//                hide; no emitter may lead back to itself. A target collides only if it has its own collision (else it
//                falls through the world). Its inherit takes the parent particle's velocity (Unity),
//     render?:  {texture? (eidoverse/assets/particle_textures/<name>.png; none: a soft dot), blend?: add | alpha,
//                flipbook?: {h, v (frames across and down), speed? [min, max] (runs per life), offset? [min, max] 0..1, loop?},
//                mode?: billboard | stretched (drawn along its motion) | horizontal (flat on the world's floor) | vertical
//                (upright on world up, turned to the camera): Unity's names; stretch? (with stretched only):
//                {length? 0..16 (× size, default 1), velocity? 0..10 (× size per m/s seen, default 0), max? 0..16 (default 8)},
//                sort?: index (default; Godot's) | distance (farthest first, by squared world distance to the camera's
//                position, never its depth) | oldest-in-front | youngest-in-front (drawn last: Unity's names)},
//     name?:    a string (≤ 80)
//   }
//   Param = {type: number | area | vec3 | color | texture | enum | bool, default?, min?, max?, values? (enum), help?,
//            to: [{path ("emitters.*.spawn.amount"; * = every emitter), op?: set | mul, times? (× the value: a number or
//            [x, y, z]), map? {<enum value>: number}, round?}, …] (1–8)}
//
// FRAMES (PROTOCOL §9.2). The emitter's frame is its thing's own (moved to `at`, hung on `part`), scaled by the thing's
// scale × the instance's `scale`:
//   forces.gravity     the WORLD frame: down stays down on a tipped thing (the renderer turns it into the emitter's frame
//                      every step: particlesim setFrame)
//   velocity.direction the emitter's frame
//   velocity.min / max the emitter's frame (a box of launch velocities along its axes)
//   velocity.radial    out from the emitter's origin (an emitted burst's point), in the emitter's frame
//   shape.axis         the emitter's frame (a ring's axis)
//   shape.extents      the emitter's frame (half-sizes, or semi-axes, along its axes)
//   forces.linear      along each particle's own velocity, in the emitter's frame
//   forces.radial      from the emitter's origin, in the emitter's frame
//   forces.tangential  about the document's gravity axis as written, read in the emitter's frame (it does not turn with
//                      the world: a spiral stays a spiral about the thing's own up)
//   space world: each of these is the emitter's frame AT BIRTH (the launch); after that the particle is the world's, and
//   radial and tangential are about the emitter's origin where it is now (Godot's). Emitters of one document share one
//   frame, so a sub-emitter's target starts at its parent's place whatever space either one is in.
// UNITS: metres, seconds, and RADIANS for every angle (PROTOCOL §9.2): velocity.spread (0..π), shape.cone
// (0..π/2), rotation.angle, rotation.velocity (rad/s); drift/swirl/flicker rates are rad/s. color.hue is in turns of the
// colour wheel (a hue rotation, not a direction).
//
// UNKNOWN FIELDS: a reader SKIPS a field, module, param field or binding it doesn't know and draws the rest
// (readableEffect); the authority's validator (effectProblem) stays strict at upload. An enum VALUE it doesn't know drops
// what holds it, with the same note: the field (space: drawn local; render.blend, render.mode, render.sort), the module
// (shape, collision), the entry (sub), the name (collision.mask; none left: the collision). A NUMBER past this build's
// limits (a newer authority may raise them) is held to them and noted, never refused: extra emitters, subs, bursts, curve
// points, params and bindings are cut to the first ones, the total is shared out (readableEffect, effectProblem's reader
// mode). A flipbook past its frames a side can't be held (its cells would be the wrong ones): that emitter is left out.
// RESERVED names (refused at upload, so they can't come to mean anything else): RESERVED_FIELDS below,
// and the instance's `t0` (componentspec particles.reservedFields).
// TRIAL: the effect document format is trial and expected to grow: additions are additive, and a breaking change ships
// with a translator.
//
// Every number is bounded (EFFECT_LIMITS): a document runs on everyone's machine, so its cost is checked at the door.
import { sha256 } from './protocol/hash.js';
import { isNum, isObj } from './protocol/is.js';

export const EFFECT_KIND = 'particle-effect';
export const TEXTURE_DIR = 'eidoverse/assets/particle_textures/';
const TEXTURE_RE = /^eidoverse\/assets\/particle_textures\/[\w.-]+\.png$/;
export const EFFECT_ADDRESS = /^(?:sha256:|eido:sha256\/)([0-9a-f]{64})$/;
/** The blob name (sha256:<hex>) an effect address names, or null. */
export const effectBlobName = (s) => { const m = typeof s === 'string' ? EFFECT_ADDRESS.exec(s) : null; return m ? `sha256:${m[1]}` : null; };

export const EFFECT_LIMITS = Object.freeze({
  emitters: 8, amount: 4000, totalAmount: 8000, lifetime: [0.05, 30], preprocess: [0, 30], speedScale: [0.01, 10],
  extent: 64, speed: 50, accel: 100, damping: 100, angle: 20 * Math.PI, angularVelocity: 20 * Math.PI, size: [0.001, 8], random: [0, 10],
  points: 16, curveValue: [0, 16], hue: [-1, 1], params: 16, bindings: 8, frames: 16, animSpeed: 64,
  drift: 2, rate: 60, swirl: 2, bytes: 16384, text: 80, subCount: 200, subs: 4, inherit: 2, stretch: 16, stretchVelocity: 10,
  collisionRadius: 2, spawnRate: 4000, bursts: 8, burstTime: 60, cycles: 1000, burstInterval: [0.01, 60],
});
const L = EFFECT_LIMITS;

const isVec = (v) => Array.isArray(v) && v.length === 3 && v.every(isNum);
const isRange = (v) => isNum(v) || (Array.isArray(v) && v.length === 2 && v.every(isNum) && v[0] <= v[1]);
const range = (v, d) => (v === undefined ? d : isNum(v) ? [v, v] : [v[0], v[1]]);
const MODULES = ['space', 'spawn', 'shape', 'velocity', 'forces', 'rotation', 'size', 'color', 'drift', 'swirl', 'converge', 'flicker', 'collision', 'sub', 'render', 'name'];
const FIELDS = {
  spawn: ['amount', 'lifetime', 'lifetimeRandom', 'explosiveness', 'randomness', 'oneShot', 'preprocess', 'speedScale', 'ratio', 'rate', 'bursts'],
  shape: ['type', 'extents', 'radius', 'inner', 'height', 'cone', 'axis'],
  velocity: ['direction', 'spread', 'flatness', 'speed', 'min', 'max', 'inherit', 'radial'],
  forces: ['gravity', 'linear', 'radial', 'tangential', 'damping'],
  rotation: ['angle', 'velocity'], size: ['base', 'random', 'curve'], color: ['base', 'alpha', 'ramp', 'initial', 'hue'],
  drift: ['amount', 'rate'], swirl: ['radius', 'rate'], converge: ['amount'], flicker: ['amount', 'rate'],
  collision: ['mode', 'bounce', 'friction', 'radius', 'mask'],
  render: ['texture', 'blend', 'flipbook', 'mode', 'stretch', 'sort'],
};
/** Objects inside a module, read and checked like a module's own fields (a param can't bind inside one: paths are module.field). */
const NESTED = { render: { flipbook: ['h', 'v', 'speed', 'offset', 'loop'], stretch: ['length', 'velocity', 'max'] } };
/** `sub` is a LIST of these (Unity's Sub Emitters list): each names another emitter of the document and when it fires. */
const SUB_FIELDS = ['emitter', 'on', 'count'];
/** `spawn.bursts` is a LIST of these (Unity's Burst: time, count, cycles (0: forever), interval). */
const BURST_FIELDS = ['time', 'count', 'cycles', 'interval'];
export const COLLISION_MODES = ['rigid', 'hide'];
/** collision.mask's names: the world's collision surfaces today (Godot's collision_mask, by name). More may join. */
export const SURFACES = ['ground', 'water'];
/** Unity's simulationSpace (Local | World; Godot's local_coords): where an emitter's particles live once born. */
export const SPACES = ['local', 'world'];
export const SUB_ON = ['collision', 'birth', 'death'];   // Unity's Sub Emitters types (Godot: at_collision, at_start, at_end)
export const RENDER_MODES = ['billboard', 'stretched', 'horizontal', 'vertical'];   // Unity's Billboard, Stretched, Horizontal and Vertical Billboard
/** render.sort: Godot's draw_order index (its default), and Unity's By Distance, Oldest in Front, Youngest in Front. */
export const SORTS = ['index', 'distance', 'oldest-in-front', 'youngest-in-front'];
export const BLENDS = ['add', 'alpha'];
export const SHAPES = ['point', 'sphere', 'sphere-surface', 'box', 'ring'];
const DOC_FIELDS = ['kind', 'v', 'name', 'reads', 'emitters', 'params'];
const PARAM_FIELDS = ['type', 'default', 'min', 'max', 'values', 'help', 'to'];
const BINDING_FIELDS = ['path', 'op', 'times', 'map', 'round'];
const BINDING_PATH = /^emitters\.(\*|0|[1-9]\d*)\.[a-z]+\.[a-zA-Z]+$/;   // the index is checked against the effect's emitters (≤ EFFECT_LIMITS.emitters)
export const RESERVED_FIELDS = Object.freeze({
  render: Object.freeze({ trail: 'a ribbon behind each particle {lifetime, width?, curve?}' }),
});
const reservedWhy = (where, what) => `${where} is reserved: not built yet (${what}); the name is held so it can't come to mean anything else`;
export const PARAM_TYPES = ['number', 'area', 'vec3', 'color', 'texture', 'enum', 'bool'];
/** The document's angle fields (radians, PROTOCOL §9.2): an editor shows them in degrees and stores radians. */
export const ANGLE_FIELDS = Object.freeze(['velocity.spread', 'shape.cone', 'rotation.angle', 'rotation.velocity']);
/** Is this a number param whose value IS an angle (every binding lands it, unscaled, on an angle field)? Then an editor
 *  shows it in degrees. A scaled or mapped binding is the author's own unit, and isn't. */
export const angleParam = (p) => p?.type === 'number' && Array.isArray(p.to) && p.to.length > 0
  && p.to.every((b) => b.times === undefined && b.map === undefined && ANGLE_FIELDS.includes(String(b.path).split('.').slice(2).join('.')));

/**
 * Why an emitter isn't one this protocol runs, or null. `fix` is a reader's (readableEffect): a number past one of this
 * build's bounds is CLAMPED to it and noted on `fix` instead of refused, so a document a newer authority stored with
 * raised limits still draws here, held to what this build can afford. Anything else still refuses. The door (upload)
 * passes no `fix`: there, every bound is a refusal.
 */
function checkEmitter(e, at, fix = null) {
  if (!isObj(e)) return `${at} is an emitter: an object of modules (${MODULES.join(', ')})`;
  for (const k of Object.keys(e)) if (!MODULES.includes(k)) return `${at}: '${k}' isn't a module (${MODULES.join(', ')})`;
  for (const [m, fs] of Object.entries(FIELDS)) if (e[m] !== undefined) {
    if (!isObj(e[m])) return `${at}.${m} is an object {${fs.join(', ')}}`;
    for (const k of Object.keys(e[m])) if (RESERVED_FIELDS[m]?.[k]) return reservedWhy(`${at}.${m}.${k}`, RESERVED_FIELDS[m][k]);
    for (const k of Object.keys(e[m])) if (!fs.includes(k)) return `${at}.${m}: '${k}' isn't one of its fields (${fs.join(', ')})`;
    for (const [k, ns] of Object.entries(NESTED[m] ?? {})) { const o = e[m][k];
      if (o !== undefined && (!isObj(o) || Object.keys(o).some((x) => !ns.includes(x)))) return `${at}.${m}.${k} is {${ns.join(', ')}}`; }
  }
  // the bounds, each on its holder's field (o[k]), so a reader's clamp can write the held value back (never in place:
  // a reader's copy shares its arrays with the stored document)
  const held = (where, from, to) => { fix.push(`${at}.${where} (${JSON.stringify(from)} → ${JSON.stringify(to)})`); return null; };
  const clampTo = (lo, hi) => (v) => Math.min(hi, Math.max(lo, v));
  const between = (o, k, [lo, hi], where, whole = false) => { const x = o?.[k];
    const why = `${at}.${where} is ${whole ? 'a whole number' : 'a number'} ${lo}..${hi}`;
    if (x === undefined || (isNum(x) && (!whole || Number.isInteger(x)) && x >= lo && x <= hi)) return null;
    if (!fix || !isNum(x) || (whole && !Number.isInteger(x))) return why;
    o[k] = clampTo(lo, hi)(x); return held(where, x, o[k]); };
  const rangeIn = (o, k, lo, hi, where) => { const x = o?.[k];
    if (x === undefined || (isRange(x) && range(x).every((v) => v >= lo && v <= hi))) return null;
    if (!fix || !isRange(x)) return `${at}.${where} is a number or [min, max], each ${lo}..${hi}`;
    o[k] = isNum(x) ? clampTo(lo, hi)(x) : x.map(clampTo(lo, hi)); return held(where, x, o[k]); };
  const vecIn = (o, k, lim, where) => { const x = o?.[k];
    if (x === undefined || (isVec(x) && x.every((v) => Math.abs(v) <= lim))) return null;
    if (!fix || !isVec(x)) return `${at}.${where} is [x, y, z], each within ±${lim}`;
    o[k] = x.map(clampTo(-lim, lim)); return held(where, x, o[k]); };
  /** A list of at most `max`: a reader keeps the first max (a curve keeps its last point too, so it still ends where it did). */
  const listOf = (o, k, max, ends = false) => { const x = o?.[k];
    if (!fix || !Array.isArray(x) || x.length <= max) return;
    o[k] = ends ? [...x.slice(0, max - 1), x[x.length - 1]] : x.slice(0, max); held(`${k} (${x.length} entries)`, x.length, max); };
  if (e.sub !== undefined) {
    listOf(e, 'sub', L.subs);
    if (!Array.isArray(e.sub) || e.sub.length < 1 || e.sub.length > L.subs) return `${at}.sub is a list of 1..${L.subs} sub-emitters [{emitter, on, count?}]`;
    for (const [j, s] of e.sub.entries()) { const w = `${at}.sub[${j}]`;
      if (!isObj(s) || Object.keys(s).some((k) => !SUB_FIELDS.includes(k))) return `${w} is {${SUB_FIELDS.join(', ')}}`;
      if (!(Number.isInteger(s.emitter) && s.emitter >= 0 && s.emitter < L.emitters)) return `${w}.emitter is the index of another emitter of this effect (0..${L.emitters - 1})`;
      if (!SUB_ON.includes(s.on)) return `${w}.on is ${SUB_ON.join(' | ')} (when it fires: there is no default)`;
      const x = between(s, 'count', [1, L.subCount], `sub[${j}].count`, true); if (x) return x;
      if (s.on === 'collision' && !e.collision) return `${w}: on collision needs this emitter's collision (without it, it never fires)`; } }
  const S = e.spawn;
  if (!isObj(S)) return `${at}.spawn is required: {amount, lifetime, …}`;
  if (!(Number.isInteger(S.amount) && S.amount >= 1)) return `${at}.spawn.amount is a whole number 1..${L.amount}`;
  const w = between(S, 'amount', [1, L.amount], 'spawn.amount', true) ?? between(S, 'lifetime', L.lifetime, 'spawn.lifetime') ?? between(S, 'lifetimeRandom', [0, 1], 'spawn.lifetimeRandom')
    ?? between(S, 'explosiveness', [0, 1], 'spawn.explosiveness') ?? between(S, 'randomness', [0, 1], 'spawn.randomness') ?? between(S, 'preprocess', L.preprocess, 'spawn.preprocess')
    ?? between(S, 'speedScale', L.speedScale, 'spawn.speedScale') ?? between(S, 'ratio', [0, 1], 'spawn.ratio')
    ?? (S.oneShot === undefined || typeof S.oneShot === 'boolean' ? null : `${at}.spawn.oneShot is true or false`) ?? between(S, 'rate', [0, L.spawnRate], 'spawn.rate');
  if (w) return w;
  if ((S.rate !== undefined || S.bursts !== undefined) && (S.explosiveness !== undefined || S.randomness !== undefined || S.oneShot !== undefined))
    return `${at}.spawn: explosiveness, randomness and oneShot shape a cycle's births; with rate or bursts there is no cycle (leave them out)`;
  if (S.bursts !== undefined) {
    listOf(S, 'bursts', L.bursts);
    if (!Array.isArray(S.bursts) || S.bursts.length < 1 || S.bursts.length > L.bursts) return `${at}.spawn.bursts is a list of 1..${L.bursts} bursts [{time?, count, cycles?, interval?}]`;
    for (const [j, b] of S.bursts.entries()) { const where = `spawn.bursts[${j}]`;
      if (!isObj(b) || Object.keys(b).some((k) => !BURST_FIELDS.includes(k))) return `${at}.${where} is {${BURST_FIELDS.join(', ')}}`;
      if (b.count === undefined) return `${at}.${where} needs count`;
      const x = between(b, 'count', [0, L.amount], `${where}.count`, true) ?? between(b, 'time', [0, L.burstTime], `${where}.time`) ?? between(b, 'cycles', [0, L.cycles], `${where}.cycles`, true)
        ?? between(b, 'interval', L.burstInterval, `${where}.interval`); if (x) return x; } }
  if (e.shape) { const s = e.shape;
    if (s.type !== undefined && !SHAPES.includes(s.type)) return `${at}.shape.type is one of ${SHAPES.join(' | ')}`;
    if (isVec(s.extents) && s.extents.some((v) => v < 0)) return `${at}.shape.extents are ≥ 0`;
    const x = vecIn(s, 'extents', L.extent, 'shape.extents') ?? between(s, 'radius', [0, L.extent], 'shape.radius') ?? between(s, 'inner', [0, L.extent], 'shape.inner') ?? between(s, 'height', [0, L.extent], 'shape.height')
      ?? between(s, 'cone', [0, Math.PI / 2], 'shape.cone') ?? vecIn(s, 'axis', 1e3, 'shape.axis');
    if (x) return x; }
  if (e.velocity) { const v = e.velocity;
    const box = v.min !== undefined || v.max !== undefined;
    if (box && (v.direction !== undefined || v.spread !== undefined || v.flatness !== undefined || v.speed !== undefined)) return `${at}.velocity is a cone {direction, spread, flatness, speed} or a box {min, max}, not both`;
    if (box) { if (!isVec(v.min) || !isVec(v.max) || v.min.some((m, i) => m > v.max[i])) return `${at}.velocity's box needs min and max, min ≤ max on each axis`;
      const x = vecIn(v, 'min', L.speed, 'velocity.min') ?? vecIn(v, 'max', L.speed, 'velocity.max'); if (x) return x; }
    else { const x = vecIn(v, 'direction', 1e3, 'velocity.direction') ?? between(v, 'spread', [0, Math.PI], 'velocity.spread') ?? between(v, 'flatness', [0, 1], 'velocity.flatness') ?? rangeIn(v, 'speed', 0, L.speed, 'velocity.speed'); if (x) return x; }
    const x = between(v, 'inherit', [-L.inherit, L.inherit], 'velocity.inherit') ?? rangeIn(v, 'radial', -L.speed, L.speed, 'velocity.radial'); if (x) return x; }
  if (e.collision) { const c = e.collision;
    if (c.mode !== undefined && !COLLISION_MODES.includes(c.mode)) return `${at}.collision.mode is ${COLLISION_MODES.join(' | ')}`;
    const x = between(c, 'bounce', [0, 1], 'collision.bounce') ?? between(c, 'friction', [0, 1], 'collision.friction') ?? between(c, 'radius', [0, L.collisionRadius], 'collision.radius'); if (x) return x;
    if (c.mask !== undefined && !(Array.isArray(c.mask) && c.mask.length >= 1 && c.mask.length <= SURFACES.length && c.mask.every((m) => SURFACES.includes(m)) && new Set(c.mask).size === c.mask.length))
      return `${at}.collision.mask is a list of the surfaces it meets, each once (${SURFACES.join(', ')})`; }
  if (e.forces) { const f = e.forces;
    const x = vecIn(f, 'gravity', L.accel, 'forces.gravity') ?? rangeIn(f, 'linear', -L.accel, L.accel, 'forces.linear') ?? rangeIn(f, 'radial', -L.accel, L.accel, 'forces.radial')
      ?? rangeIn(f, 'tangential', -L.accel, L.accel, 'forces.tangential') ?? rangeIn(f, 'damping', 0, L.damping, 'forces.damping'); if (x) return x; }
  if (e.rotation) { const x = rangeIn(e.rotation, 'angle', -L.angle, L.angle, 'rotation.angle') ?? rangeIn(e.rotation, 'velocity', -L.angularVelocity, L.angularVelocity, 'rotation.velocity'); if (x) return x; }
  const [cLo, cHi] = L.curveValue;
  const curve = (o, k, where) => { listOf(o, k, L.points, true); const c = o?.[k]; if (c === undefined) return null;
    if (!Array.isArray(c) || c.length < 1 || c.length > L.points) return `${at}.${where} is 1..${L.points} points [[t, value], …]`;
    let last = -1; for (const p of c) { if (!Array.isArray(p) || p.length !== 2 || !isNum(p[0]) || !isNum(p[1]) || p[0] < 0 || p[0] > 1 || p[0] < last || (!fix && (p[1] < cLo || p[1] > cHi)))
      return `${at}.${where}: each point is [t (0..1, ascending), value (${cLo}..${cHi})]`; last = p[0]; }
    if (fix && c.some((p) => p[1] < cLo || p[1] > cHi)) { o[k] = c.map(([t, v]) => [t, clampTo(cLo, cHi)(v)]); held(where, 'values', `${cLo}..${cHi}`); }
    return null; };
  const ramp = (o, k, where) => { listOf(o, k, L.points, true); const g = o?.[k]; if (g === undefined) return null;
    if (!Array.isArray(g) || g.length < 1 || g.length > L.points) return `${at}.${where} is 1..${L.points} stops [[t, 0xRRGGBB, alpha], …]`;
    let last = -1; for (const p of g) { if (!Array.isArray(p) || p.length < 2 || p.length > 3 || !isNum(p[0]) || p[0] < 0 || p[0] > 1 || p[0] < last || !Number.isInteger(p[1]) || p[1] < 0 || p[1] > 0xffffff || (p[2] !== undefined && !(isNum(p[2]) && p[2] >= 0 && p[2] <= 1)))
      return `${at}.${where}: each stop is [t (0..1, ascending), 0xRRGGBB, alpha? 0..1]`; last = p[0]; }
    return null; };
  if (e.size) { const x = between(e.size, 'base', L.size, 'size.base') ?? rangeIn(e.size, 'random', L.random[0], L.random[1], 'size.random') ?? curve(e.size, 'curve', 'size.curve'); if (x) return x; }
  if (e.color) { const c = e.color;
    if (c.base !== undefined && !(Number.isInteger(c.base) && c.base >= 0 && c.base <= 0xffffff)) return `${at}.color.base is 0xRRGGBB`;
    const x = between(c, 'alpha', [0, 1], 'color.alpha') ?? ramp(c, 'ramp', 'color.ramp') ?? ramp(c, 'initial', 'color.initial') ?? rangeIn(c, 'hue', L.hue[0], L.hue[1], 'color.hue'); if (x) return x; }
  for (const [m, a, b] of [['drift', 'amount', 'rate'], ['flicker', 'amount', 'rate']]) if (e[m]) {
    const x = between(e[m], a, m === 'drift' ? [0, L.drift] : [0, 1], `${m}.${a}`) ?? between(e[m], b, [0, L.rate], `${m}.${b}`);
    if (x) return x; if (e[m][a] === undefined) return `${at}.${m} needs ${a}`; }
  if (e.swirl) { const x = between(e.swirl, 'radius', [0, L.swirl], 'swirl.radius') ?? between(e.swirl, 'rate', [-L.rate, L.rate], 'swirl.rate'); if (x) return x; if (e.swirl.radius === undefined) return `${at}.swirl needs radius`; }
  if (e.converge) { const x = between(e.converge, 'amount', [0, 1], 'converge.amount'); if (x) return x; if (e.converge.amount === undefined) return `${at}.converge needs amount`; }
  if (e.render) { const r = e.render;
    if (r.texture !== undefined && !(typeof r.texture === 'string' && TEXTURE_RE.test(r.texture))) return `${at}.render.texture is a .png in ${TEXTURE_DIR}`;
    if (r.blend !== undefined && !BLENDS.includes(r.blend)) return `${at}.render.blend is ${BLENDS.join(' | ')}`;
    if (r.flipbook !== undefined) { const f = r.flipbook;
      const frames = (x) => Number.isInteger(x) && x >= 1 && x <= L.frames;   // never held to the limit: a reader leaves such an emitter out
      if (!frames(f.h) || !frames(f.v)) return `${at}.render.flipbook.h and .v are whole numbers 1..${L.frames}`;
      const y = rangeIn(f, 'speed', -L.animSpeed, L.animSpeed, 'render.flipbook.speed') ?? rangeIn(f, 'offset', 0, 1, 'render.flipbook.offset'); if (y) return y;
      if (f.loop !== undefined && typeof f.loop !== 'boolean') return `${at}.render.flipbook.loop is true or false`; }
    if (r.mode !== undefined && !RENDER_MODES.includes(r.mode)) return `${at}.render.mode is ${RENDER_MODES.join(' | ')}`;
    if (r.sort !== undefined && !SORTS.includes(r.sort)) return `${at}.render.sort is ${SORTS.join(' | ')}`;
    if (r.stretch !== undefined) { const t = r.stretch;
      if (r.mode !== 'stretched') return `${at}.render.stretch only applies with render.mode "stretched"`;
      const x = between(t, 'length', [0, L.stretch], 'render.stretch.length') ?? between(t, 'velocity', [0, L.stretchVelocity], 'render.stretch.velocity') ?? between(t, 'max', [0, L.stretch], 'render.stretch.max'); if (x) return x; } }
  if (fix && typeof e.name === 'string' && e.name.length > L.text) e.name = e.name.slice(0, L.text);
  if (e.name !== undefined && !(typeof e.name === 'string' && e.name.length <= L.text)) return `${at}.name is a string ≤ ${L.text}`;
  if (e.space !== undefined && !SPACES.includes(e.space)) return `${at}.space is ${SPACES.join(' | ')}`;
  return null;
}

function checkParam(name, p, at) {
  if (!/^[a-z][a-zA-Z0-9_-]{0,31}$/.test(name)) return `${at}: '${name}' isn't a param name (a lowercase letter, then letters, digits, _ or -, ≤ 32)`;
  if (!isObj(p)) return `${at}.${name} is {type, default?, min?, max?, to: [{path, op?}]}`;
  for (const k of Object.keys(p)) if (!PARAM_FIELDS.includes(k)) return `${at}.${name}: '${k}' isn't a param field (type, default, min, max, values, help, to)`;
  if (!PARAM_TYPES.includes(p.type)) return `${at}.${name}.type is one of ${PARAM_TYPES.join(' | ')}`;
  if ((p.min !== undefined && !isNum(p.min)) || (p.max !== undefined && !isNum(p.max)) || (isNum(p.min) && isNum(p.max) && p.min > p.max)) return `${at}.${name}: min and max are numbers, min ≤ max`;
  if (p.type === 'enum' && !(Array.isArray(p.values) && p.values.length >= 1 && p.values.length <= 16 && p.values.every((v) => typeof v === 'string' && v.length <= 32))) return `${at}.${name}.values is 1..16 strings`;
  if (p.help !== undefined && !(typeof p.help === 'string' && p.help.length <= 200)) return `${at}.${name}.help is a string ≤ 200`;
  if (!Array.isArray(p.to) || p.to.length < 1 || p.to.length > L.bindings) return `${at}.${name}.to is 1..${L.bindings} bindings [{path, op?, times?, map?}]`;
  for (const b of p.to) {
    if (!isObj(b) || typeof b.path !== 'string' || !BINDING_PATH.test(b.path)) return `${at}.${name}.to: each binding has a path "emitters.<n|*>.<module>.<field>"`;
    const [, , mod, field] = b.path.split('.');
    if (!FIELDS[mod]?.includes(field)) return `${at}.${name}.to: ${b.path} names no module field`;
    for (const k of Object.keys(b)) if (!BINDING_FIELDS.includes(k)) return `${at}.${name}.to: '${k}' isn't a binding field (path, op, times, map, round)`;
    if (b.op !== undefined && !['set', 'mul'].includes(b.op)) return `${at}.${name}.to: op is set | mul`;
    if (b.times !== undefined && !(isNum(b.times) || isVec(b.times))) return `${at}.${name}.to: times is a number or [x, y, z]`;
    if (b.map !== undefined && !(isObj(b.map) && Object.values(b.map).every(isNum))) return `${at}.${name}.to: map is {<value>: number}`;
  }
  if (p.default !== undefined) { const bad = paramValueProblem(p, p.default); if (bad) return `${at}.${name}.default: ${bad}`; }
  return null;
}

/** Why a value doesn't fit a param's declaration, or null. */
export function paramValueProblem(p, v) {
  const inb = (x) => (p.min === undefined || x >= p.min) && (p.max === undefined || x <= p.max);
  const bounds = `${p.min ?? '−∞'}..${p.max ?? '∞'}`;
  switch (p.type) {
    case 'number': return isNum(v) && inb(v) ? null : `a number ${bounds}`;
    case 'area': return (isNum(v) && inb(v)) || (isVec(v) && v.every(inb)) ? null : `a number or [x, y, z], each ${bounds}`;
    case 'vec3': return isVec(v) && v.every(inb) ? null : `[x, y, z], each ${bounds}`;
    case 'color': return Number.isInteger(v) && v >= 0 && v <= 0xffffff ? null : 'a colour 0xRRGGBB';
    case 'texture': return typeof v === 'string' && TEXTURE_RE.test(v) ? null : `a .png in ${TEXTURE_DIR}`;
    case 'enum': return p.values.includes(v) ? null : `one of ${p.values.join(' | ')}`;
    case 'bool': return typeof v === 'boolean' ? null : 'true or false';
  }
  return 'an unknown type';
}

/** A sub-emitter names ANOTHER emitter of the document, and none feeds itself through others: a target is born only
 *  from its source (Godot), so a ring of them would never start. */
function subProblem(es) {
  const next = (i) => (Array.isArray(es[i]?.sub) ? es[i].sub.map((s) => s.emitter) : []);
  for (const [i] of es.entries()) for (const [j, t] of next(i).entries())
    if (t === i || t >= es.length) return `emitters[${i}].sub[${j}].emitter names another emitter of this effect (0..${es.length - 1}, not ${i})`;
  const seen = new Set(), on = new Set();
  const walk = (i) => { if (on.has(i)) return true; if (seen.has(i)) return false; seen.add(i); on.add(i); const r = next(i).some(walk); on.delete(i); return r; };
  for (const [i] of es.entries()) if (walk(i)) return `emitters[${i}].sub: its sub-emitters lead back to it; a target is born only from its source, so none of them would ever start`;
  return null;
}

/** Why a document isn't a particle effect this protocol runs, or null. Bounded in size, shape and cost. STRICT: this is the
 *  authority's door (upload), where an unknown field or module is refused; a reader uses readableEffect. */
export function effectProblem(doc, fix = null) {
  if (!isObj(doc)) return 'a particle effect is an object {kind: "particle-effect", v: 1, emitters: [...]}';
  let bytes = 0; try { bytes = JSON.stringify(doc).length; } catch { return 'a particle effect is plain JSON'; }
  if (bytes > L.bytes && !fix) return `a particle effect is at most ${L.bytes} bytes of JSON (this one is ${bytes})`;   // a reader holds every number to its bounds instead
  for (const k of Object.keys(doc)) if (!DOC_FIELDS.includes(k)) return `'${k}' isn't a field of a particle effect (kind, v, name, reads, emitters, params)`;
  if (doc.kind !== EFFECT_KIND) return `kind must be "${EFFECT_KIND}"`;
  if (doc.v !== 1) return 'v must be 1 (the only version of the effect document)';
  for (const k of ['name', 'reads']) { if (fix && typeof doc[k] === 'string' && doc[k].length > L.text) doc[k] = doc[k].slice(0, L.text);
    if (doc[k] !== undefined && !(typeof doc[k] === 'string' && doc[k].length <= L.text && !/[\u0000-\u001f‪-‮⁦-⁩]/.test(doc[k]))) return `${k} is one line of text ≤ ${L.text}`; }
  if (fix && Array.isArray(doc.emitters) && doc.emitters.length > L.emitters) {   // a reader draws the first ones, and their links among themselves
    fix.push(`emitters (${doc.emitters.length} → the first ${L.emitters})`); doc.emitters = doc.emitters.slice(0, L.emitters);
    for (const [i, e] of doc.emitters.entries()) if (isObj(e) && Array.isArray(e.sub)) {
      const kept = e.sub.filter((x) => !(isObj(x) && Number.isInteger(x.emitter) && x.emitter >= L.emitters));
      if (kept.length < e.sub.length) fix.push(`emitters[${i}].sub (to an emitter left out)`);
      if (kept.length) e.sub = kept; else delete e.sub; } }
  if (!Array.isArray(doc.emitters) || doc.emitters.length < 1 || doc.emitters.length > L.emitters) return `emitters is a list of 1..${L.emitters}`;
  for (const [i, e] of doc.emitters.entries()) { const bad = checkEmitter(e, `emitters[${i}]`, fix); if (bad) return bad; }
  const ring = subProblem(doc.emitters); if (ring) return ring;
  const total = doc.emitters.reduce((s, e) => s + e.spawn.amount, 0);
  if (total > L.totalAmount && fix) { const k = L.totalAmount / total;   // a reader shares this build's total out in proportion
    for (const e of doc.emitters) e.spawn.amount = Math.max(1, Math.floor(e.spawn.amount * k)); fix.push(`the emitters' amounts (${total} → at most ${L.totalAmount} in all)`); }
  else if (total > L.totalAmount) return `the emitters' amounts add to ${total}; an effect holds at most ${L.totalAmount} particles`;
  if (doc.params !== undefined) {
    if (fix && isObj(doc.params) && Object.keys(doc.params).length > L.params) { fix.push(`params (the first ${L.params})`); doc.params = Object.fromEntries(Object.entries(doc.params).slice(0, L.params)); }
    if (!isObj(doc.params) || Object.keys(doc.params).length > L.params) return `params is {<name>: param} (≤ ${L.params})`;
    for (const [n, p] of Object.entries(doc.params)) {
      const inEffect = (b) => { const [, idx] = String(b?.path).split('.'); return idx === '*' || +idx < doc.emitters.length; };
      if (fix && isObj(p) && Array.isArray(p.to)) {   // a reader keeps a param's bindings to the emitters it draws; a param it can't read is left out
        const to = p.to.slice(0, L.bindings).filter(inEffect); if (to.length < p.to.length) fix.push(`params.${n}.to (bindings past this client's)`); p.to = to; }
      const bad = checkParam(n, p, 'params') ?? (p.to.every(inEffect) ? null : `params.${n}.to: ${p.to.find((b) => !inEffect(b)).path} names an emitter the effect doesn't have`);
      if (bad && fix) { fix.push(`params.${n} (${bad})`); delete doc.params[n]; continue; }
      if (bad) return bad; }
  }
  return null;
}

/**
 * An enum value this build doesn't know (a newer authority's) drops what holds it, noted on `skipped`, and the rest draws
 * (glTF's rule for what a reader doesn't understand): the module for shape and collision, the field for render's
 * blend and mode (render also holds the texture), the entry for a sub-emitter. A sub-emitter's TARGET stays driven:
 * resolveParticles reads that from the document as written, so a trigger from later leaves its target silent.
 */
function dropUnknownValues(o, at, skipped) {
  const drop = (what, v) => skipped.push(`${at}.${what} (${JSON.stringify(v)})`);
  if (o.space !== undefined && !SPACES.includes(o.space)) { drop('space', o.space); delete o.space; }   // drawn local: it rides its thing
  if (isObj(o.shape) && o.shape.type !== undefined && !SHAPES.includes(o.shape.type)) { drop('shape', o.shape.type); delete o.shape; }
  if (isObj(o.collision) && o.collision.mode !== undefined && !COLLISION_MODES.includes(o.collision.mode)) { drop('collision', o.collision.mode); delete o.collision; }
  if (isObj(o.collision) && Array.isArray(o.collision.mask) && o.collision.mask.some((m) => !SURFACES.includes(m))) {   // a surface from later: it meets the rest
    const known = o.collision.mask.filter((m) => SURFACES.includes(m)); drop('collision.mask', o.collision.mask.filter((m) => !SURFACES.includes(m)));
    if (known.length) o.collision = { ...o.collision, mask: known }; else delete o.collision; }   // none it knows: it meets nothing here
  if (isObj(o.render) && o.render.blend !== undefined && !BLENDS.includes(o.render.blend)) { drop('render.blend', o.render.blend); delete o.render.blend; }
  if (isObj(o.render) && o.render.sort !== undefined && !SORTS.includes(o.render.sort)) { drop('render.sort', o.render.sort); delete o.render.sort; }
  if (isObj(o.render) && o.render.mode !== undefined && !RENDER_MODES.includes(o.render.mode)) { drop('render.mode', o.render.mode); delete o.render.mode; delete o.render.stretch; }
  if (Array.isArray(o.sub)) {
    o.sub = o.sub.filter((x, j) => { const on = isObj(x) ? x.on : null;   // no on (none was ever stored): an entry it can't place
      const keep = on !== null && SUB_ON.includes(on) && (on !== 'collision' || o.collision);
      if (!keep) drop(`sub[${j}]`, on ?? 'no on'); return keep; });
    if (!o.sub.length) delete o.sub; }
  return o;
}
const pick = (o, keys, at, skipped) => { const out = {}; for (const [k, x] of Object.entries(o)) { if (keys.includes(k)) out[k] = x; else skipped.push(`${at}${k}`); } return out; };
/**
 * The document with every field, module, param field and binding this build doesn't know left out (their paths pushed
 * onto `skipped`), if what remains is an effect this protocol runs; else null. So a document a newer authority stored
 * still draws its known parts here. An enum VALUE it doesn't know drops what holds it (dropUnknownValues), the same way.
 * A number past this build's limits (a newer authority may have raised them) is held to them, noted on `clamped`
 * (effectProblem's reader mode): it draws as much of itself as this build affords, never nothing.
 */
export function readableEffect(doc, skipped = [], clamped = [], kept = []) {
  if (!isObj(doc)) return null;
  const out = pick(doc, DOC_FIELDS, '', skipped);
  if (Array.isArray(out.emitters)) out.emitters = out.emitters.map((e, i) => { if (!isObj(e)) return e;
    const o = pick(e, MODULES, `emitters[${i}].`, skipped);
    for (const [m, fs] of Object.entries(FIELDS)) if (isObj(o[m])) { o[m] = pick(o[m], fs, `emitters[${i}].${m}.`, skipped);
      for (const [k, ns] of Object.entries(NESTED[m] ?? {})) if (isObj(o[m][k])) o[m][k] = pick(o[m][k], ns, `emitters[${i}].${m}.${k}.`, skipped); }
    if (Array.isArray(o.sub)) o.sub = o.sub.map((x, j) => (isObj(x) ? pick(x, SUB_FIELDS, `emitters[${i}].sub[${j}].`, skipped) : x));
    if (isObj(o.spawn) && Array.isArray(o.spawn.bursts)) o.spawn.bursts = o.spawn.bursts.map((x, j) => (isObj(x) ? pick(x, BURST_FIELDS, `emitters[${i}].spawn.bursts[${j}].`, skipped) : x));
    return dropUnknownValues(o, `emitters[${i}]`, skipped); });
  if (isObj(out.params)) { const ps = {};
    for (const [n, p] of Object.entries(out.params)) { if (!isObj(p)) { ps[n] = p; continue; }
      const q = pick(p, PARAM_FIELDS, `params.${n}.`, skipped);
      if (Array.isArray(q.to)) { q.to = q.to.filter((b) => { const known = isObj(b) && typeof b.path === 'string' && BINDING_PATH.test(b.path) && FIELDS[b.path.split('.')[2]]?.includes(b.path.split('.')[3]);
        if (!known) skipped.push(`params.${n}.to: ${isObj(b) ? b.path : '?'}`); return known; }).map((b) => pick(b, BINDING_FIELDS, `params.${n}.to.`, skipped));
        if (!q.to.length) { skipped.push(`params.${n}`); continue; } }
      ps[n] = q; }
    out.params = ps; }
  dropUnheld(out, skipped, kept);
  if (effectProblem(out, clamped)) return null;
  kept.length = Math.min(kept.length, out.emitters.length);   // past this build's emitters: cut to the first ones
  return out;
}
/** An emitter whose flipbook is past this build's frames a side can't be held to them (a 32×32 sheet read as 16×16 draws
 *  the wrong cells): it is left out, noted on `skipped`, and the subs and bindings to the rest renumbered. kept: the
 *  written indices that remain, in order (resolveParticles reads which are targets as written). */
function dropUnheld(out, skipped, kept) {
  if (!Array.isArray(out.emitters)) return;
  const fb = (e) => (isObj(e) && isObj(e.render) && isObj(e.render.flipbook) ? e.render.flipbook : null);
  const gone = new Set(), idx = [];
  for (const [i, e] of out.emitters.entries()) { const f = fb(e);
    if (f && [f.h, f.v].some((x) => Number.isInteger(x) && x > L.frames)) { gone.add(i); skipped.push(`emitters[${i}] (render.flipbook ${f.h}×${f.v}: past ${L.frames} a side here)`); }
    else { idx[i] = kept.length; kept.push(i); } }
  if (!gone.size) return;
  out.emitters = out.emitters.filter((_, i) => !gone.has(i));
  for (const [i, e] of out.emitters.entries()) if (isObj(e) && Array.isArray(e.sub)) {
    const to = e.sub.filter((x) => !(isObj(x) && gone.has(x.emitter))); if (to.length < e.sub.length) skipped.push(`emitters[${kept[i]}].sub (to an emitter left out)`);
    e.sub = to.map((x) => (isObj(x) && idx[x.emitter] !== undefined ? { ...x, emitter: idx[x.emitter] } : x)); if (!e.sub.length) delete e.sub; }
  if (isObj(out.params)) for (const [n, p] of Object.entries(out.params)) if (isObj(p) && Array.isArray(p.to)) {
    p.to = p.to.filter((b) => !gone.has(+String(b?.path).split('.')[1])).map((b) => { const [, k, ...rest] = String(b.path).split('.');
      return k === '*' || idx[+k] === undefined ? b : { ...b, path: ['emitters', idx[+k], ...rest].join('.') }; });
    if (!p.to.length) { skipped.push(`params.${n}`); delete out.params[n]; } }
}

const clone = (x) => JSON.parse(JSON.stringify(x));
/** A copy of the document with these params applied (values already checked against their declarations) and its `params` removed. */
export function applyParams(doc, params = {}) {
  const out = clone(doc); const decl = doc.params ?? {};
  for (const [name, p] of Object.entries(decl)) {
    const v = Object.hasOwn(params, name) ? params[name] : p.default; if (v === undefined) continue;
    for (const b of p.to) {
      const [, idx, mod, field] = b.path.split('.');
      const ems = idx === '*' ? out.emitters : [out.emitters[+idx]];
      for (const e of ems) { if (!e) continue;
        let x = b.map ? b.map[v] : v; if (x === undefined) continue;
        if (b.times !== undefined) x = isNum(x) ? (isNum(b.times) ? x * b.times : b.times.map((t) => t * x)) : isVec(x) ? x.map((c, i) => c * (isNum(b.times) ? b.times : b.times[i])) : x;
        if (b.round && isNum(x)) x = Math.round(x);
        e[mod] = e[mod] ?? {};
        if (b.op === 'mul') { const cur = e[mod][field]; e[mod][field] = isNum(cur) && isNum(x) ? cur * x : isVec(cur) && isNum(x) ? cur.map((c) => c * x) : cur; }
        else e[mod][field] = x;
      }
    }
  }
  delete out.params;
  return out;
}

/** What a param stands at when an instance doesn't set it: its default, else what the document itself says at its first
 *  binding (an Essential's count is its emitter's amount), read back through times; an enum's first value. For editors. */
export function paramShown(doc, name) {
  const p = doc?.params?.[name]; if (!p) return undefined;
  if (p.default !== undefined) return p.default;
  if (p.type === 'enum') return p.values[0];
  const b = p.to[0]; const [, idx, mod, field] = b.path.split('.'); const e = doc.emitters[idx === '*' ? 0 : +idx];
  let v = e?.[mod]?.[field];
  if (v === undefined) v = resolveEmitter(e ?? { spawn: { amount: 1 } })[mod]?.[field];
  if (b.times !== undefined && isNum(v)) v = isNum(b.times) ? v / b.times : v;
  if (b.times !== undefined && isVec(v)) { const t = isNum(b.times) ? [b.times, b.times, b.times] : b.times; v = v.map((c, i) => (t[i] ? c / t[i] : c)); if (v.every((c) => c === v[0])) v = v[0]; }
  if (Array.isArray(v) && v.length === 2 && v[0] === v[1]) v = v[0];
  if (p.type === 'texture' && v == null) return '';
  return v;
}

/** Godot's defaults where Godot has one (gravity −9.8 m/s², spread π/4 (Godot's 45°), lifetime 1 s), ours where the meaning is ours. */
export function resolveEmitter(e) {
  const S = e.spawn ?? {}, sh = e.shape ?? {}, v = e.velocity ?? {}, f = e.forces ?? {}, r = e.rotation ?? {}, z = e.size ?? {}, c = e.color ?? {}, rd = e.render ?? {}, fb = rd.flipbook ?? {};
  const type = sh.type ?? (sh.extents || sh.radius !== undefined ? 'sphere' : 'point');
  const extents = sh.extents ?? (sh.radius !== undefined ? [sh.radius, sh.radius, sh.radius] : [1, 1, 1]);
  const box = v.min !== undefined;
  const rgbOf = (x) => [((x >> 16) & 255) / 255, ((x >> 8) & 255) / 255, (x & 255) / 255];
  return {
    space: e.space ?? 'local',   // Unity's default (Godot 4's is world: local_coords off); a stored document's meaning stays put
    spawn: { amount: S.amount, lifetime: S.lifetime ?? 1, lifetimeRandom: S.lifetimeRandom ?? 0, explosiveness: S.explosiveness ?? 0, randomness: S.randomness ?? 0,
      oneShot: S.oneShot === true, preprocess: S.preprocess ?? 0, speedScale: S.speedScale ?? 1, ratio: S.ratio ?? 1,
      // rate mode (Unity's Emission): null is Godot's cycle; a burst's interval defaults to Unity's 0.01 s, its cycles to 1
      rate: S.rate ?? (S.bursts ? 0 : null), bursts: (S.bursts ?? []).map((b) => ({ time: b.time ?? 0, count: b.count, cycles: b.cycles ?? 1, interval: b.interval ?? 0.01 })) },
    shape: { type, extents, radius: sh.radius ?? 1, inner: sh.inner ?? 0, height: sh.height ?? 0, cone: sh.cone ?? Math.PI / 2, axis: sh.axis ?? [0, 0, 1] },
    velocity: { ...(box ? { mode: 'box', min: v.min, max: v.max } : { mode: 'cone', direction: v.direction ?? [0, 1, 0], spread: v.spread ?? Math.PI / 4, flatness: v.flatness ?? 0, speed: range(v.speed, [0, 0]) }), inherit: v.inherit ?? 0, radial: range(v.radial, [0, 0]) },
    forces: { gravity: f.gravity ?? [0, -9.8, 0], linear: range(f.linear, [0, 0]), radial: range(f.radial, [0, 0]), tangential: range(f.tangential, [0, 0]), damping: range(f.damping, [0, 0]) },
    rotation: { angle: range(r.angle, [0, 0]), velocity: range(r.velocity, [0, 0]) },
    size: { base: z.base ?? 0.1, random: range(z.random, [1, 1]), curve: z.curve ?? null },
    color: { rgb: rgbOf(c.base ?? 0xffffff), base: c.base ?? 0xffffff, alpha: c.alpha ?? 1, ramp: c.ramp ?? null, initialRamp: c.initial ?? null, hue: range(c.hue, [0, 0]) },
    drift: e.drift ? { amount: e.drift.amount, rate: e.drift.rate ?? 1.2 } : null,
    swirl: e.swirl ? { radius: e.swirl.radius, rate: e.swirl.rate ?? 1 } : null,
    converge: e.converge ? { amount: e.converge.amount } : null,
    flicker: e.flicker ? { amount: e.flicker.amount, rate: e.flicker.rate ?? 7 } : null,
    render: { texture: rd.texture ?? null, blend: rd.blend ?? 'alpha', flipbook: { h: fb.h ?? 1, v: fb.v ?? 1, speed: range(fb.speed, [0, 0]), offset: range(fb.offset, [0, 0]), loop: fb.loop !== false },
      mode: rd.mode ?? 'billboard', sort: rd.sort ?? 'index', stretch: { length: rd.stretch?.length ?? 1, velocity: rd.stretch?.velocity ?? 0, max: rd.stretch?.max ?? 8 } },
    // radius 0: its centre meets the surface (Godot's base size is a point too), 1: its edge; no mask: every surface
    collision: e.collision ? { mode: e.collision.mode ?? 'rigid', bounce: e.collision.bounce ?? 0, friction: e.collision.friction ?? 0, radius: e.collision.radius ?? 0, mask: e.collision.mask ?? null } : null,
    sub: (e.sub ?? []).map((x) => ({ emitter: x.emitter, on: x.on, count: x.count ?? 1 })),
    driven: false,   // another emitter's sub-emitter target (resolveParticles sets it): born only from its source
  };
}

const BUILDER = {
  sparks: { count: 220, size: 0.06, lifetime: 0.9,  gravity: [0, -4.0, 0], area: 0.15, up: 2.2, spread: 1.6, color: 0xffd27f, blend: 'add',   grow: -0.8, wobble: 0,    opacity: 1,    twinkle: 0, reads: 'sparks' },
  embers: { count: 140, size: 0.05, lifetime: 2.6,  gravity: [0, 0.5, 0],  area: 0.4,  up: 0.7, spread: 0.5, color: 0xff7a30, blend: 'add',   grow: -0.5, wobble: 0.25, opacity: 1,    twinkle: 0.4, reads: 'embers' },
  smoke:  { count: 70,  size: 0.7,  lifetime: 4.5,  gravity: [0, 0.45, 0], area: 0.3,  up: 0.5, spread: 0.3, color: 0x8a8a8a, blend: 'alpha', grow: 1.8,  wobble: 0.35, opacity: 0.35, twinkle: 0, reads: 'smoke' },
  dust:   { count: 160, size: 0.04, lifetime: 6.0,  gravity: [0, 0.02, 0], area: 3.0,  up: 0.05, spread: 0.2, color: 0xbcb2a0, blend: 'alpha', grow: 0.2,  wobble: 0.5,  opacity: 0.4,  twinkle: 0.3, reads: 'drifting dust' },
  snow:   { count: 320, size: 0.05, lifetime: 8.0,  gravity: [0, -0.7, 0], area: 6.0,  up: 0,   spread: 0.1, color: 0xffffff, blend: 'alpha', grow: 0,    wobble: 0.55, opacity: 0.9,  twinkle: 0, reads: 'falling snow' },
  magic:  { count: 180, size: 0.08, lifetime: 2.4,  gravity: [0, 0.6, 0],  area: 0.5,  up: 0.4, spread: 0.6, color: 0x9b5cff, blend: 'add',   grow: -0.3, wobble: 0.4,  opacity: 1,    twinkle: 0.7, swirl: 1.4, reads: 'motes of light' },
  stars:  { count: 420, size: 0.07, lifetime: 3.0,  gravity: [0, 0, 0],    area: 22.0, up: 0,   spread: 0,   color: 0xffffff, blend: 'add',   grow: 0,    wobble: 0,    opacity: 1,    twinkle: 1, reads: 'a field of stars' },
  muzzle: { count: 48,  size: 0.45, lifetime: 0.22, gravity: [0, 0, 0],    area: 0.05, up: 0.2, spread: 2.4, color: 0xfff0c0, blend: 'add',   grow: -1.4, wobble: 0,    opacity: 1,    twinkle: 0, reads: 'a muzzle flash' },
  fire:   { count: 150, size: 0.5,  lifetime: 0.55, gravity: [0, 0.5, 0],  area: 0.10, up: 0.55, spread: 0.18, color: 0xffffff, blend: 'add',  grow: 0,    wobble: 0.15, opacity: 1,    twinkle: 0.25, flame: true, converge: 0.85, rotate: 0.35, reads: 'fire' },
};
const r4 = (x) => Math.round(x * 1e4) / 1e4;
const TAU4 = r4(2 * Math.PI);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const FADE = (t) => Math.min(1, t / 0.12) * Math.min(1, (1 - t) / 0.35);
const STOPS = [0, 0.06, 0.12, 0.2, 0.3, 0.4, 0.5, 0.65, 0.75, 0.85, 0.93, 1];
function flameRgb(t) {
  const mix = (a, b, k) => a.map((x, i) => x + (b[i] - x) * k);
  let c = mix([1, 0.97, 0.88], [1, 0.78, 0.25], smooth(0, 0.3, t)); c = mix(c, [1, 0.42, 0.10], smooth(0.3, 0.65, t)); c = mix(c, [0.55, 0.12, 0.04], smooth(0.65, 1, t));
  return (Math.round(c[0] * 255) << 16) | (Math.round(c[1] * 255) << 8) | Math.round(c[2] * 255);
}
function builderEffect(name, P) {
  const growCurve = P.flame ? STOPS.map((t) => [t, r4(Math.sqrt(smooth(0, 0.12, t)) * (1 - t * 0.55) * Math.max(0, 1 + P.grow * t))])
    : P.grow === 0 ? null : P.grow > -1 ? [[0, 1], [1, r4(1 + P.grow)]] : [[0, 1], [r4(-1 / P.grow), 0], [1, 0]];
  const ramp = STOPS.map((t) => [t, P.flame ? flameRgb(t) : 0xffffff, r4(FADE(t))]);
  const e = {
    spawn: { amount: P.count, lifetime: P.lifetime, randomness: 1, preprocess: P.lifetime },
    shape: { type: 'sphere', extents: [P.area, r4(P.area * 0.6), P.area] },
    velocity: { min: [-P.spread, r4(P.up - 0.2 * P.spread), -P.spread], max: [P.spread, r4(P.up + 0.2 * P.spread), P.spread] },
    forces: { gravity: P.gravity },
    size: { base: P.size, random: [0.7, 1.3], ...(growCurve ? { curve: growCurve } : {}) },
    color: { base: P.color, alpha: P.opacity, ramp },
    ...(P.wobble ? { drift: { amount: P.wobble, rate: 1.2 } } : {}),
    ...(P.swirl ? { swirl: { radius: r4(P.swirl * 0.15), rate: P.swirl } } : {}),
    ...(P.converge ? { converge: { amount: P.converge } } : {}),
    ...(P.twinkle ? { flicker: { amount: P.twinkle, rate: 7 } } : {}),
    ...(P.rotate ? { rotation: { angle: [0, TAU4], velocity: [-P.rotate, P.rotate] } } : {}),   // radians (PROTOCOL §9.2)
    render: { blend: P.blend },
  };
  return { kind: EFFECT_KIND, v: 1, name, reads: P.reads, emitters: [e], params: LEGACY_PARAMS(P) };
}
function LEGACY_PARAMS() {
  return {
    count: { type: 'number', min: 1, max: 600,
      help: 'how many particles', to: [{ path: 'emitters.*.spawn.amount', round: true }] },
    size: { type: 'number', min: 0.005, max: 4, help: 'a particle\'s size (m)', to: [{ path: 'emitters.*.size.base' }] },
    opacity: { type: 'number', min: 0, max: 1, to: [{ path: 'emitters.*.color.alpha' }] },
    speed: { type: 'number', min: 0.05, max: 8, help: 'how fast it runs (× its own clock)', to: [{ path: 'emitters.*.spawn.speedScale' }] },
    lifetime: { type: 'number', min: 0.05, max: 30, help: 'how long a particle lives (s)', to: [{ path: 'emitters.*.spawn.lifetime' }, { path: 'emitters.*.spawn.preprocess' }] },
    area: { type: 'area', min: 0, max: 8, help: 'the size of the space it fills (m; or [x, y, z])', to: [{ path: 'emitters.*.shape.extents', times: [1, 0.6, 1] }] },
    texture: { type: 'texture', help: 'a sprite from the particle library', to: [{ path: 'emitters.*.render.texture' }] },
    quality: { type: 'enum', values: ['auto', 'high', 'med', 'low'], help: 'the most of it any viewer draws', to: [{ path: 'emitters.*.spawn.ratio', map: { auto: 1, high: 1, med: 0.5, low: 0.25 } }] },
  };
}
export const ESSENTIALS = Object.freeze(Object.fromEntries(Object.entries(BUILDER).map(([k, P]) => [k, Object.freeze(builderEffect(k, P))])));
/** An Essential retuned by the builder's own knobs (BUILDER's fields, its units), or null for a name that isn't one. */
export const derivedEffect = (name, over = {}) => (Object.hasOwn(BUILDER, name) ? builderEffect(name, { ...BUILDER[name], ...over }) : null);
export const ESSENTIAL_NAMES = Object.freeze(Object.keys(ESSENTIALS));
/** An Essential's content address: the same document stored in a world has this name. */
export const effectAddress = (doc) => `sha256:${sha256(jcs(doc))}`;
export const ESSENTIAL_ADDRESSES = Object.freeze({
  sparks: 'eido:sha256/2263d1577683b9ed64f47b56a0e0e6ba12881bef0012f61ce25fae0099d7fab0',
  embers: 'eido:sha256/090b6f0f78e100c34db71a35168772297daa518960b36ef0bc6726ab1ca065ec',
  smoke: 'eido:sha256/707232f77afd5996eb0cee918732a91ce7c9c1275c5f052f07b650db8379bb36',
  dust: 'eido:sha256/bb3f8dc746d7129c081feb9b0ca83322152d7227262979ca189196f0d63fcf80',
  snow: 'eido:sha256/0a8afb556320e8f6d96f8d53e662671f09908daf01beee7b5d0f04a1ad6dc755',
  magic: 'eido:sha256/0e413aa3b23d404a07d1d4736c9f23987e22cda1ab1b438df394712179dc384f',
  stars: 'eido:sha256/29d12840afa1437819259ba3026da37c083e10530e18c2d6b33708322386658f',
  muzzle: 'eido:sha256/aa2a6de4ec06157679bb1dd85219680f05bf661101297efbdf2f0a9ac5f90b84',
  fire: 'eido:sha256/f7c0ed62fd9e23b4c179dbbf3e75103d26601bce2b47277a1bd0bee0ac5b8a94',
});
export const ESSENTIAL_FORMER_ADDRESSES = Object.freeze({
  fire: 'eido:sha256/1ca045801dca39db0ff6da4b5d7270836fecbd8578a25692a3d180829013132c',
});
const ESSENTIAL_BY_HEX = new Map([...Object.entries(ESSENTIAL_FORMER_ADDRESSES), ...Object.entries(ESSENTIAL_ADDRESSES)].map(([k, a]) => [a.slice('eido:sha256/'.length), k]));
/** An Essential's pinned content address (the door stores its name, not this), or null for a name that isn't one. */
export const essentialAddress = (name) => (typeof name === 'string' && Object.hasOwn(ESSENTIAL_ADDRESSES, name) ? ESSENTIAL_ADDRESSES[name] : null);
/** The Essential a stored effect names (its name, or its address in either spelling), or null. */
export const essentialNameOf = (s) => { if (typeof s !== 'string') return null; if (Object.hasOwn(ESSENTIALS, s)) return s; const m = EFFECT_ADDRESS.exec(s); return m ? ESSENTIAL_BY_HEX.get(m[1]) ?? null : null; };
export const isEssential = (s) => essentialNameOf(s) !== null;
function jcs(v) {   // RFC 8785 for the plain JSON a document is (keys sorted, no whitespace)
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(jcs).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${jcs(v[k])}`).join(',')}}`;
}

// ---- the instance ---------------------------------------------------------------------------------------------------
// The first protocol's bag {preset, seed?, origin?, count?, size?, …} and earlier v2 `at` are still READ (PROTOCOL §4):
// preset is the effect, every other knob is the param of the same name, and an already-stored `at`/`origin` still draws.
// Neither is ever written (the authority refuses them; offset emitters sit on a child entity, PROTOCOL §9.2).
export const LEGACY_FIELDS = Object.freeze(['preset', 'origin', 'count', 'size', 'opacity', 'speed', 'lifetime', 'area', 'texture', 'quality']);
const LEGACY_PARAM_KEYS = ['count', 'size', 'opacity', 'speed', 'lifetime', 'area', 'texture', 'quality'];
export const INSTANCE_FIELDS = Object.freeze(['effect', 'part', 'seed', 'playing', 'scale', 'params']);
export const isLegacy = (v) => isObj(v) && v.effect === undefined && v.preset !== undefined;
/** Legacy offset `[x, y, z]` on an already-stored particles value (`at` or older `origin`), or null. */
export const legacyOffsetOf = (v) => (isObj(v) ? (isVec(v.at) ? v.at : isVec(v.origin) ? v.origin : null) : null);
/** True when `v.at` preserves an already-stored `prev.at` or legacy `prev.origin` unchanged (new or changed `at` is refused, PROTOCOL §9.2). */
export const unchangedStoredAt = (v, prev) => {
  if (!isObj(v) || !isVec(v.at)) return false;
  const prevAt = legacyOffsetOf(prev);
  return !!prevAt && v.at.every((n, i) => n === prevAt[i]);
};
/** Any stored particles value (or grabbable.fx.particles) → the instance it means: {effect, part, seed, playing,
 *  scale, params}. An older value's knobs become params (modernize, below, carries the rest at the top). */
export function instanceOf(v) {
  if (!isObj(v)) return null;
  if (v.effect === undefined && v.preset !== undefined) {
    const params = {}; for (const k of LEGACY_PARAM_KEYS) if (v[k] !== undefined) params[k] = v[k];
    return { effect: v.preset, ...(v.seed !== undefined ? { seed: v.seed } : {}), ...(typeof v.scale === 'number' ? { scale: v.scale } : {}), ...(Object.keys(params).length ? { params } : {}) };
  }
  const out = {}; for (const k of INSTANCE_FIELDS) if (v[k] !== undefined) out[k] = v[k];
  return out;
}
/** The translator's (and anyone's) rewrite of an older value in today's spelling; null/other values pass through. Keys
 *  neither spelling knows stay at the top for the caller to carry (imported:particles). */
export function modernize(v) {
  if (!isLegacy(v)) return v;
  const rest = {}; for (const [k, x] of Object.entries(v)) if (!LEGACY_FIELDS.includes(k) && k !== 'seed' && k !== 'scale' && k !== 'at') rest[k] = x;
  const off = legacyOffsetOf(v);
  return { ...instanceOf(v), ...(off ? { at: off.slice() } : {}), ...rest };
}
/** The effect document a name means here: an Essential, or a stored one through lookup(blobName) (null: unknown or not
 *  loaded yet). */
export function effectFor(name, lookup = () => null) {
  if (typeof name !== 'string') return null;
  const ess = essentialNameOf(name); if (ess) return ESSENTIALS[ess];
  const b = effectBlobName(name); return b ? lookup(b) : null;
}
/** Why an instance value isn't one the authority takes (the doc already found, or null when it isn't), or null. */
export function instanceProblem(v, doc, { allowAt = false } = {}) {
  if (!isObj(v)) return 'particles is {effect, part?, seed?, playing?, scale?, params?}';
  const legacy = Object.keys(v).filter((k) => LEGACY_FIELDS.includes(k));
  if (legacy.length) return `${legacy.join(', ')} ${legacy.length > 1 ? 'are' : 'is'} the first protocol's spelling (read in older values, never written): write {effect: '${typeof v.preset === 'string' ? v.preset : 'fire'}'${legacy.some((k) => LEGACY_PARAM_KEYS.includes(k)) ? `, params: {${legacy.filter((k) => LEGACY_PARAM_KEYS.includes(k)).join(', ')}}` : ''}}${legacy.includes('origin') ? ' on a child entity (parent {to}, transform {pos}) for an offset emitter' : ''}`;
  if (v.at !== undefined && !(allowAt && isVec(v.at))) return 'at is retired (a component never offsets itself, PROTOCOL §9.2): put an offset emitter on a child entity (parent {to}, transform {pos})';
  if (typeof v.effect !== 'string' || !v.effect) return 'particles needs effect: an Essentials name or a stored effect\'s address (sha256:<64 hex>)';
  if (!doc) return isEssential(v.effect) ? null : effectBlobName(v.effect) ? `no effect ${v.effect} is stored in this world` : `'${v.effect}' isn't an Essentials effect (${ESSENTIAL_NAMES.join(', ')}); a document of your own goes by its address`;
  if (v.part !== undefined && !(typeof v.part === 'string' && v.part.length >= 1 && v.part.length <= 64)) return 'part names a node of its model (≤ 64)';
  if (v.scale !== undefined && !(isNum(v.scale) && v.scale >= 0.01 && v.scale <= 100)) return 'scale is a number 0.01..100';
  if (v.playing !== undefined && typeof v.playing !== 'boolean') return 'playing is true or false';
  if (v.seed !== undefined && !(isNum(v.seed) && Math.abs(v.seed) <= 2 ** 53)) return 'seed is a number';
  if (v.params !== undefined) {
    if (!isObj(v.params)) return 'params is {<name>: value}';
    const decl = doc.params ?? {};
    for (const [k, x] of Object.entries(v.params)) {
      if (!Object.hasOwn(decl, k)) return `params.${k}: ${doc.name ?? 'this effect'} has no param '${k}' (${Object.keys(decl).join(', ') || 'it has none'})`;
      const bad = paramValueProblem(decl[k], x); if (bad) return `params.${k} is ${bad}`;
    }
    const applied = applyParams(doc, v.params); const bad = effectProblem(applied);
    if (bad) return `with these params the effect is out of bounds: ${bad}`;
  }
  return null;
}

/** QUALITY: a viewer's local budget (the governor lowers it); it composes with an effect's own ratio as a minimum. */
export const QUALITY_TIERS = Object.freeze({ auto: 1, high: 1, med: 0.5, low: 0.25 });

/**
 * Everything a renderer needs from a stored value: {ok, effect (its name or address), emitters (the document's, resolved),
 * seed, at, part, playing, scale, reads, notes} or {ok: false, why, pending?}. An out-of-range number is clamped and a param
 * that doesn't fit is left out (both named in notes): a viewer draws what it can, the authority is where a value is refused.
 */
export function resolveParticles(v, { entityId = '', lookup = () => null } = {}) {
  const inst = instanceOf(v);
  if (!inst) return { ok: false, why: 'particles data must be an object {effect, …}' };
  const raw = effectFor(inst.effect, lookup);
  if (!raw) {
    const stored = effectBlobName(inst.effect);
    return { ok: false, pending: !!stored, why: stored ? `effect ${inst.effect} isn't loaded (yet)` : `effect ${JSON.stringify(inst.effect ?? null)} isn't one this client knows (${ESSENTIAL_NAMES.join('/')}): it reads as an emitter but shows nothing` };
  }
  const readable = !isEssential(inst.effect); const skipped = [], clamped = [], kept = [];
  const doc = readable ? readableEffect(raw, skipped, clamped, kept) : raw;
  if (!doc) return { ok: false, why: `the effect: ${effectProblem(raw)}` };
  const notes = skipped.length ? [`this client skips what it doesn't know in the effect: ${skipped.slice(0, 8).join(', ')}${skipped.length > 8 ? ', …' : ''}`] : []; const params = {};
  for (const [k, x] of Object.entries(inst.params ?? {})) {
    const p = doc.params?.[k]; if (!p) { notes.push(`params.${k}: not a param of ${doc.name ?? 'this effect'}`); continue; }
    let val = x;
    if (p.type === 'number' && isNum(x)) val = Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, x));
    if (p.type === 'area' && isVec(x)) val = x.map((c) => Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, c)));
    if (p.type === 'area' && isNum(x)) val = Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, x));
    if (val !== x) notes.push(`params.${k} clamped to ${p.min}..${p.max}`);
    const bad = paramValueProblem(p, val); if (bad) { notes.push(`params.${k} must be ${bad}: using the effect's own`); continue; }
    params[k] = val;
  }
  const applied = applyParams(doc, params);
  const bad = effectProblem(applied, clamped);   // a param's value inside its own bounds may still take a field past this build's
  if (bad && !isEssential(inst.effect)) return { ok: false, why: `the effect, with its params: ${bad}` };
  if (clamped.length) { const c = [...new Set(clamped)]; notes.push(`clamped to this client's limits: ${c.slice(0, 8).join(', ')}${c.length > 8 ? ', …' : ''}`); }
  const rawAt = legacyOffsetOf(v);
  const at = rawAt ? rawAt.map((x) => Math.max(-8, Math.min(8, x))) : [0, 0, 0];
  if (rawAt && rawAt.some((x) => Math.abs(x) > 8)) notes.push('at is bounded to ±8 m — place a far emitter on its own thing');
  const seed = isNum(inst.seed) ? Math.floor(inst.seed) >>> 0 : hashSeed(`${entityId}:${essentialNameOf(inst.effect) ?? inst.effect ?? ''}`);
  // a sub-emitter's target, from the document AS WRITTEN: one whose trigger this build doesn't know stays silent, never free-runs
  const driven = new Set((Array.isArray(raw.emitters) ? raw.emitters : []).flatMap((e) => (Array.isArray(e?.sub) ? e.sub.map((x) => x?.emitter) : [])));
  const emitters = applied.emitters.map((e, i) => ({ ...resolveEmitter(e), driven: driven.has(readable ? kept[i] : i) }));
  return { ok: true, effect: inst.effect, emitters, seed, at, part: typeof inst.part === 'string' ? inst.part : null,
    playing: inst.playing !== false, scale: isNum(inst.scale) && inst.scale > 0 ? inst.scale : 1, reads: doc.reads ?? doc.name ?? null, notes };
}
/** FNV-1a over a string → a 32-bit seed (the derived seed when none is written, as before). */
export function hashSeed(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < String(str).length; i++) { h ^= String(str).charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

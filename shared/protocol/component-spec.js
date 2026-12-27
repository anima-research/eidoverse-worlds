import { RANK, BUILTIN_IDS, PERMISSION_NAMES, PERMISSIONS, BUILTIN, CUSTOM_ID, RESERVED_IDS, PARENT } from "./roles.js";
import { BODY_RANGE, bodyRangeWords } from "./phys-const.js";
import { PERSON_ID } from "./ids.js";
import { skyWithColor, withGradientDefaults } from "../gradient.js";
export const YAW_LIMIT = 2 * Math.PI + 1e-3;
export const COMPONENTS = {
  // glTF's node TRS: local = T · R · S, world = parent's world × local (PROTOCOL §9.3). A negative scale mirrors;
  // physics reads |scale| (KHR_physics_rigid_bodies' rule)
  transform: { perceived: true, sim: "shared/protocol/view.js:19 (every placement)", status: "trial", on: "thing", fields: { pos: "vec3", q: "array", scale: "vec3" }, defaults: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, units: { pos: "m", scale: "×" },
    ranges: { pos: { min: -1e5, max: 1e5 }, scale: { min: -1e3, max: 1e3 } },
    docs: { pos: "where it stands, [x, y, z] in metres, in its parent's frame (the world's when it has no parent)", q: "its orientation, a unit quaternion [x, y, z, w] (glTF order), in its parent's frame; normalized on write", scale: "its size per axis, [x, y, z] (1 = as made), each within ±1000 and never within 1e-4 of zero; a negative one mirrors (physics reads its size, |scale|)" },
    help: "where it is, glTF's node TRS: pos (m), q (unit quaternion [x, y, z, w]), scale [x, y, z], all in its parent's frame; a write may give yaw (radians about +Y) for q, and q is stored. Composed as glTF composes a node: local = T · R · S, world = parent's world × local (PROTOCOL §9.3)" },
  model:     { perceived: true, sim: "client/lib/realize/models.js:382 (a model's collider is fitted from the loaded model)", status: "trial", on: "thing", type: "string", help: "which model it shows: its library path (eidoverse/assets/models/…glb, store/<hash>.glb; a name from find {kind: 'model'} gives one), stored as written. The server stamps model-hash beside it when it knows the file's bytes. An older eido:sha256/<64 hex> address still loads where this host can find its bytes" },
  "model-hash": { on: "thing", type: "sha256", writtenBy: "server",
               help: "set by the server beside model (never by hand below owner): sha256:<64 hex> of the original bytes its library path named when it was written (the file in the library, never an optimized copy). An integrity and version fact only: readers load the path; absent, nothing is lost" },
  label:     { perceived: true, on: "thing", type: "string", maxLen: 80, help: "its display name, a short string (its name to every reader: the accessible name; description says what it is)" },
  description: { perceived: true, on: "thing", type: "string", maxLen: 500, cleanAs: "lines",
               help: "how it is described to anyone who reads rather than sees it, a sentence or two of plain text (≤ 500): what it is and what it looks like. Its name is label. What it can do and its state (it opens, it's locked, it can be picked up or sat on, it's playing…) are read out from its components, so don't restate them here; why it is here, as a titled placard, is story. A visible nameplate isn't a component: it's a child thing (parent {to: this}) with text {text, billboard: 'yaw'}" },
  collider:  { sim: "client/lib/realize/models.js:480 (applyColliderPref)", on: "thing", play: ["enabled"], fields: { shape: "string", enabled: "bool", blocks: "array", layer: "array", mask: "array", surface: "string" }, enums: { shape: ["mesh", "box", "sphere"] },
    itemEnums: { blocks: ["bodies", "hulls", "things"] }, ranges: { blocks: { maxItems: 3 }, layer: { maxItems: 32 }, mask: { maxItems: 32 }, surface: { maxLen: 32 } },
    docs: { shape: "mesh = its triangles (to walk on; physics collides a mesh as its box, PhysX's rule for a dynamic body, and eidosim carries boxes), box = its bounding box, sphere = a ball (rolls, under an engine that carries spheres); remove the component to let its size decide",
      enabled: "false: not solid. Nothing collides with it, stands on it or bumps into it (walkers, agents, the authority's track, the physics engine); it still moves as its physics.kind and motion say, and is still drawn, clicked and grabbed",
      blocks: "what it stops, a list of layers: bodies (anyone walking or swimming), hulls (driven vehicles: the authority's hull sweep), things (loose things in the physics engine). What it leaves out passes through it: [\"hulls\"] with hidden is an invisible wall only vehicles meet",
      layer: "the collision layers it is IN (Godot's collision_layer): a list of layer numbers 1..32 or names (a lowercase letter, then letters, digits, - or _; ≤ 40), each once. A mover meets it only when the mover's mask scans one of them (Godot: \"Object A can detect a contact with object B only if object B is in any of the layers that object A scans\")",
      mask: "the collision layers it SCANS when it moves (Godot's collision_mask), same items as layer: read for a hull (the authority's hull sweep meets only what is in a layer its mask scans). Anyone walking or swimming, and loose things in the physics engine, scan [1] (eidosim carries no layers between things); a still thing's mask is unread",
      surface: "a surface name (one of the 10 built-in presets or @world.surface:<name>) giving friction, bounce, density and footstep sound" },
    absentMeans: { shape: "its size decides, for each reader: physics collides it as its measured box; walking uses its triangles (mesh) when it is room-scale (footprint ≥ 16 m² and ≥ 2.2 m tall) or floor-shaped and uneven (footprint ≥ 2 m², ≤ 1.0 m tall, its box top > 0.10 m above its surface), else its box (shared/support-class.js)",
      enabled: "true: it is solid", blocks: "everything: bodies, hulls and things", layer: "[1] (Godot's default): every mover that scans the default layer (bodies and things always; a hull by its own mask)", mask: "[1] (Godot's default)", surface: "no named surface: uses the engine's default friction and bounce" },
    help: "how it collides: {shape: mesh (its triangles: walked on as they are; physics collides it as its box) | box (its bounding box) | sphere (a ball: under an engine that carries spheres it rolls; the authority fits one to its box), enabled? (false: not solid at all, a walk-through thing that still moves; absent true), blocks? [bodies|hulls|things] (what it stops; absent: everything; [\'hulls\'] = a wall only vehicles meet), layer? [1..32 | name] (the layers it is in; absent [1]), mask? (the layers it scans as a hull; absent [1]): a mover meets it when blocks names the mover's kind AND the mover's mask scans its layer (Godot's rule; bodies and things scan [1])}; absent shape, its size decides (a room-scale or uneven floor-shaped thing walks as its mesh, else its box; physics uses its box). enabled: false with physics {kind: 'dynamic'} is refused (it would fall forever). exact, the old word for mesh, is taken and stored as mesh" },
  stage:     { perceived: true, on: "thing", fields: { speaker: "string" }, ranges: { speaker: { maxLen: 80 } }, docs: { speaker: "who is speaking here, a name (≤ 80; the caption bot's mark, WebVTT's <v Name>)" },
    absentMeans: { speaker: "no stage cue: the caption bot uses its own speaker" }, help: "the caption bot's stage mark: {speaker?: who is speaking here, a name ≤ 80}" },
  lock:      { on: "thing", type: "bool", help: "true: an edit lock (PROTOCOL §7, Locks). Nobody, its locker and owners included, may change it or anything attached to it (any component set, added or removed; a move, replacement or delete) without throughLock: true; only use (its reactions' own writes) stays open. Anyone at the rank its setter holds now, or above, may lift it or act through it. Delete it to unlock" },
  hidden:    { sim: "client/lib/realize/models.js:550 (a proxy must still be told not to draw)", on: "thing", type: "bool", help: "true: not drawn by any client, and, with what hangs under it, not there for anyone who can't inspect it: look, find and the Hierarchy leave it out, and their client is sent only what their body bumps into (its collider, volume or motion), never its label, description or scripts. It still collides. Only those who may inspect it see it is there. Delete it to show the thing again; false reads the same as absent" },
  clickthrough: { perceived: true, on: "thing", type: "bool", help: "true: a pointer click passes through it to whatever is behind (it is still drawn, collides, and can be grabbed by a hand or a tool; the editor still selects it). Delete it to make it a click target again; false reads the same as absent" },
  disabled:  { on: "thing", play: true, type: "bool", help: "true: switched off. It stays in the record and the Hierarchy, but no client loads or draws it, it has no collider and no physics, and nothing may grab, punt, use or sit on it; what hangs under it is switched off with it. Delete it to switch the thing back on; false reads the same as absent" },
  pivot:     { perceived: true, sim: "client/lib/motion.js:101 (where a moving thing turns)", on: "thing", fields: { pos: "vec3" }, required: ["pos"], units: { pos: "m" }, ranges: { pos: { min: -1e4, max: 1e4 } },
    docs: { pos: "the point it turns and scales about, [x, y, z] metres in its own frame before scale" },
    absentMeans: { pos: "it turns and scales about its origin, [0, 0, 0]" },
    help: "{pos: [x,y,z]}: where it turns and scales from, in its own frame before scale ([0,0,0] = its origin). Never moves it or changes how it draws. A whole thing's motion and openable turn about it; absent, about its origin" },
  parent:    { perceived: true, sim: "shared/protocol/view.js:27 (a proxy's chain to what it rides)", status: "trial", on: "thing", fields: { to: "ref", socket: "string" }, required: ["to"], legacy: ["socket"], dropped: { order: "sibling order: read by nothing (every stored value was \"a0\")" },
    docs: { to: "the thing it rides: its transform becomes local to this parent", socket: "the old spelling of a socket attachment: parent to the socket child instead" }, help: "{to: id}; its transform becomes local to the parent. To attach at a socket, parent to the socket (a child entity of its host). socket: the old spelling, read in old logs and lifted at the door" },
  "object-root": { perceived: true, sim: "client/lib/realize/models.js:386 (an object's collider spans its parts)", on: "thing", fields: {},
    help: "{}: It marks the top of an object. The things under it are its parts. A thing with its own object-root is a new object, with parts of its own. A thing with no root above it is an object by itself. A click, use or grab on a part acts on the whole object. The object's size and collider include all of its parts" },
  // the punctual light every engine shares (glTF KHR_lights_punctual): a spot's cone is HALF-angles in radians, shining
  // along the thing's local -Z. decay is part of the value (2 = inverse square, so intensity is candela); a light stored
  // before decay existed fell off as 1.7, which a translation writes on it (tools/import-v1) so it keeps its look.
  // intensity 25.93 = the old rig's 16 cd at decay 1.7, matched at 5 m: 16 × 5^0.3 (tools/import-v1/translate-v1.js parityIntensity)
  light:     { perceived: true, on: "thing", looks: ["color", "intensity", "range", "angle", "inner"], play: ["intensity", "color", "on"], fields: { kind: "string", color: "int", intensity: "number", range: "number", angle: "number", inner: "number", cookie: "string", decay: "number", important: "bool", daytime: "string", shadows: "bool", size: "number", width: "number", height: "number", volumetric: "bool", on: "bool", bakeMode: "string", skyMode: "string", atmosphere: "bool", angularDistance: "number" },
    defaults: { kind: "point", color: 0xffd9a0 }, enums: { kind: ["point", "spot", "directional", "rect"], daytime: ["dim", "full"], bakeMode: ["dynamic", "disabled", "static"], skyMode: ["light-and-sky", "light-only", "sky-only"] },
    dropped: { day: "renamed daytime: 'dim' (true) | 'full' (false)", projector: "renamed cookie" },
    // by kind (LIGHT_READS): a lamp's 25.93 cd and its reach; a sun's 2.6, the sky's own noon sun on the same scale (sky.js renderSkyMesh 0.4 + 2.2), and nothing it doesn't read
    when: [{ if: { kind: "point" }, set: { intensity: 25.93, range: 10, decay: 2, important: false, daytime: "dim" } },
      { if: { kind: "spot" }, set: { intensity: 25.93, range: 10, decay: 2, important: false, daytime: "dim", angle: Math.PI / 4, inner: 0 } }, { if: { kind: "directional" }, set: { intensity: 2.6 } }],
    ranges: { color: { min: 0, max: 0xffffff }, intensity: { min: 0 }, range: { gt: 0 }, angle: { gt: 0, max: Math.PI / 2 }, inner: { min: 0, max: Math.PI / 2 }, decay: { min: 0, max: 4 }, size: { min: 0, max: 10 }, width: { gt: 0, max: 50 }, height: { gt: 0, max: 50 }, angularDistance: { min: 0, max: Math.PI / 2 }, cookie: { maxLen: 2048 } },
    units: { range: "m", angle: "rad", inner: "rad", size: "m", width: "m", height: "m", angularDistance: "rad" },
    absentMeans: { decay: "1.7: the falloff exponent the light rig used before it was written (three.js decay); an older light is written 1.7 when its world is translated",
      intensity: "the default; on a light with no decay (stored before 10-16) 16, the old rig's, written by the same repair",
      daytime: "dim: it follows the day cycle (an older value's day: false meant full)",
      cookie: "none: it shines through nothing (what every light did before this field)",
      size: "0: a point, whose shadows have the same edge everywhere (what every lamp did before this field; Godot's default)",
      width: "1 m: default area width for kind: 'rect' (unread on point/spot/directional)",
      height: "1 m: default area height for kind: 'rect' (unread on point/spot/directional)",
      volumetric: "false: no volumetric light shaft scattering in fog volumes (what every light did before this field)",
      on: "true: the light is switched on (what every light did before this field)",
      angularDistance: "0: the same, for a directional light",
      atmosphere: "false: the light is the colour that was picked, wherever it stands in the sky (what every sun did before this field)",
      bakeMode: "dynamic: a bake takes its bounce light (what every light did before this field)",
      // NOT Godot's default (light-and-sky), on purpose: every directional light stored before this field lit the world and left the sky on its clock, and a saved world's sky must not start following a lamp
      skyMode: "light-only: it lights the world and the sky keeps its own clock sun (what every directional light did before this field)", shadows: "no shadows: it lights through things (a directional light is the world's sun, which always casts: this field is not read on one)" },
    docs: { kind: "point (shines every way), spot (a cone along its -Z) or directional (a sun: parallel light along its -Z everywhere, KHR_lights_punctual's; range, decay and daytime unread; one of them is the renderer's sun (skyMode says which), in place of the sky's, and casts; its intensity is on the sky's scale, noon about 2.6)", color: "its colour, 0xRRGGBB, sRGB", intensity: "how bright it is: candela at decay 2 (KHR_lights_punctual); three.js units under this light's decay otherwise; a directional light's is on the sky's scale. Default by kind: 25.93 for a point or a spot (main's default light's brightness at 5 m), 2.6 for a directional light (the sky's noon sun)", range: "a hard cutoff, metres: nothing beyond it is lit", angle: "a spot's cone half-angle, radians. A spot on a thing with no model or mesh of its own shines an oval when the thing's own scale is uneven in X and Y: this is then the wider side's, and the other narrows in proportion (tan × the ratio)",
      inner: "where a spot's edge starts to soften, radians", decay: "how it falls off with distance, an exponent: 2 = inverse square (physical, glTF), 0 = not at all", skyMode: "a directional light's part in the sky (Godot's DirectionalLight3D.sky_mode): light-only (it lights; the sky keeps its clock sun) | light-and-sky (it lights, and the sky draws its sun where this light is) | sky-only (the sky's sun is here; it lights nothing). One light is the lit sun: the first by id that is light-and-sky, or with none the first that is light-only. The sky's sun is at the first by id that is light-and-sky or sky-only; a light switched off is passed over, and with none the sky follows its clock", important: "first claim on a light slot (more important lights than slots: the nearest cast)", daytime: "dim (it dims by day, follows the day cycle) | full (it burns at noon too)", shadows: "it casts shadows (Godot's shadow_enabled): the owner says which lights cast; each viewer's shadowed-lamps dial caps how many lights (point or spot) cast at once, those whose light reaches the view first",
      cookie: "a picture a spotlight shines through, like leaf shadows or a window frame (Unity's and Resonite's cookie; Godot's Light3D.light_projector): store/images/…, eidoverse/assets/…, or an https link, as a picture's src. It fills the square round the cone, upright with the light's +Y, stretched to it. White lets the light through, black or transparent stops it, a colour tints it. The light needs no shadows for it. A viewer keeps 16 different pictures",
      size: "how big the lamp is: its radius, metres, 0..10 (Godot's Light3D.light_size). A lamp with a size that casts shadows throws them sharp where they touch and softer further away, more so the bigger it is and the nearer it stands. Only the shadows change: its brightness, falloff and highlights stay a point's. Each viewer's Soft shadows setting, a low Quality or a WebGL 2 renderer draws them with the same edge as every other shadow, as Godot's Compatibility renderer does",
      width: "area width in metres (0..50) for kind: 'rect'",
      height: "area height in metres (0..50) for kind: 'rect'",
      volumetric: "true enables light shaft scattering in fog volumes (default false)",
      on: "switch the light on or off (play-overlaid; default true)",
      angularDistance: "how wide the sun looks, its angular diameter, radians (Godot's Light3D.light_angular_distance, there in degrees): its shadows soften with distance by it. The real sun's is 0.0093 (0.53°). Drawn soft where size is",
      atmosphere: "a directional light's, read when the sky draws its sun there (skyMode light-and-sky): true, and the air colours the light on its way down, as Unreal's Atmosphere Sun Light and Unity HDRP's physically based sky do. The colour and brightness stored are then the sunlight's with the sun straight up; lower, it turns orange and dims, and under the horizon it is gone",
      bakeMode: "what a gi-volume's bake does with a point or spot light (Godot's Light3D.light_bake_mode): dynamic (its bounce light is baked; its direct light and shadows stay live) | disabled (the bake leaves it out: for a light that flickers or changes) | static (its direct light and its shadows are baked too: where a viewer is shown that bake the light costs them nothing, people and things are lit by the bake's light probes, and still flat surfaces by its lightmap; where they are not shown it, the light is drawn live as a dynamic one. A baked light gives no highlights). A light that moves is left out either way" },
    help: "a light on this thing: {kind: point|spot|directional, color (0xRRGGBB, sRGB), intensity (candela at decay 2), range (m, a hard cutoff), decay (falloff exponent, default 2 = inverse square), important, daytime: dim|full, shadows (bool: it casts shadows), size (m, 0..10, point and spot; absent 0: the lamp's radius, which softens its shadows with distance), bakeMode: dynamic|disabled|static (point and spot; absent dynamic: a gi-volume's bake takes its bounce light, or leaves it out, or takes all of its light so it need not be drawn live), skyMode: light-only|light-and-sky|sky-only (directional; absent light-only), atmosphere (bool, directional: a low sun's light turns orange by itself), angularDistance (rad, directional; absent 0: how wide the sun looks, which softens its shadows with distance)}; a spot shines along the thing's -Z with angle (its cone's half-angle, rad, default π/4) and inner (where the edge starts to soften, rad, default 0), and may have cookie (a picture it shines through: store/images/…, eidoverse/assets/… or an https link); a directional light is a sun: it shines along the thing's -Z axis and lights everything. Only one lights the world, in place of the sky's sun, and casts its shadows: the first by id with skyMode light-and-sky (the sky draws its sun where this light is), or with none the first that is light-only (the sky keeps its clock's sun). A sky-only light moves the sky's sun and lights nothing. Its intensity uses the sky's scale, where the noon sun is about 2.6, and its default is 2.6. A sun keeps only its colour, intensity, skyMode, atmosphere and angularDistance. Other fields sent with it are dropped" },
  mesh:      { perceived: true, sim: "client/lib/realize/models.js:368 (a procedural mesh's collider)", on: "thing", fields: { shape: "string", size: "vec3", recipe: "int" }, defaults: { shape: "box", size: [1, 1, 1] }, enums: { shape: ["box", "sphere", "cylinder", "plane", "capsule"] },
    ranges: { size: { min: 0.001, max: 200 }, recipe: { min: 1, max: 1 } },
    absentMeans: { origin: "the centre of its base: it stands on its own origin (every referent centres primitives; ours stands, as a model does)", ignored: "a sphere ignores size[1] and size[2], a cylinder and a capsule size[2], a plane size[1]", recipe: "1: frozen initial geometry" },
    units: { size: "m" }, docs: { shape: "box, sphere, cylinder, plane (flat on the ground, drawn on both sides) or capsule; it stands on its own origin", size: "its size [x, y, z] in metres; a sphere reads x as its diameter, a cylinder or capsule x as diameter and y as height, a plane x × z", recipe: "geometry recipe version (1; absent = 1, frozen for good)" },
    help: "a parametric body: {shape: box|sphere|cylinder|plane|capsule, size: [x, y, z] (m, each 0.001..200), recipe? (int >= 1; absent 1)}. Its origin is the centre of its base (it stands on its own pos, as a model does). A sphere reads size[0] as its diameter; a cylinder and a capsule read size[0] as diameter and size[1] as height (a capsule is at least its diameter tall); a plane is size[0] × size[2] on the ground plane, 0.05 thick (it collides as a thin slab; things rest on it at 0.05), drawn on both sides. It may share a thing with a model, a light or a socket (components compose: each is drawn). Its one material slot is 'surface' (hesperus/material:surface)" },
  motion:    { perceived: true, sim: "shared/motion-eval.js:133 (a lift or platform the body rides)", frame: { part: "a part of its model moves" }, on: "thing", keyed: "optional", when: [
                 { if: { type: "pendulum" }, set: { axis: [1, 0, 0], period: 2.4, damp: 0.08, maxAmp: 0.9, phase: 0 } }, { if: { type: "pendulum" }, absent: ["amp"], set: { amp: 0 } },
                 { if: { type: "spin" }, set: { axis: [0, 1, 0], phase: 0 } }, { if: { type: "spin" }, absent: ["degPerSec", "period", "rpm"], set: { degPerSec: 36 } },
                 { if: { type: "orbit" }, set: { radius: 3, phase: 0, face: true } }, { if: { type: "orbit" }, absent: ["degPerSec", "period", "rpm"], set: { degPerSec: 12 } },
                 { if: { type: "oscillate" }, set: { axis: [0, 1, 0], period: 4, phase: 0 } }, { if: { type: "oscillate" }, absent: ["amp"], set: { amp: 0.3 } },
                 { if: { type: "path" }, set: { loop: "loop", face: true } }, { if: { type: "path" }, absent: ["speed", "duration"], set: { speed: 1 } }],
               fields: { type: "string", axis: "axis", amp: "number", period: "number", damp: "number", maxAmp: "number", phase: "number", t0: "number", radius: "number", degPerSec: "number", pivot: "vec3",
                 center: "vec3", face: "bool", points: "array", speed: "number", duration: "number", loop: "string", node: "string", spline: "ref", speedProfile: "string" }, required: ["type"], enums: { type: ["pendulum", "spin", "orbit", "oscillate", "path"], loop: ["loop", "pingpong", "once"] },
               dropped: { amplitude: "the first protocol's spelling of amp (repaired to amp)", part: "a node's motion is motion:<slot> {node: <its name>} (repaired to that: the slot is shared/protocol/names.js partSlot of the name)" },
               ranges: { node: { maxLen: 256 }, period: { gt: 0, max: 3600 }, degPerSec: { min: -36000, max: 36000 }, radius: { min: 0, max: 10000 }, speed: { min: 0, max: 1000 }, duration: { gt: 0, max: 36000 } },
               units: { amp: { pendulum: "rad", oscillate: "m" }, period: "s", degPerSec: "°/s", radius: "m", speed: "m/s", duration: "s", pivot: "m", center: "m", phase: "rad", maxAmp: "rad", damp: "1/s", t0: "ms" },
               docs: { type: "pendulum | spin | orbit | oscillate | path (oscillate: back and forth along its axis, a sine)", axis: "the axis it moves about or along, a direction [x, y, z] in its own frame (x, y, z, -x, -y or -z is taken and stored as one)", amp: "how far it swings (a pendulum: radians) or travels each way from where it stands (an oscillate: metres)", period: "seconds for one swing, one turn or one lap",
                 damp: "how fast a swing dies down, 1/s; 0 swings forever", maxAmp: "the most a push may swing it, radians", phase: "where in its cycle it starts, radians", t0: "when it started, epoch ms on the authority's clock (the authority stamps it)",
                 radius: "the circle's radius, metres", degPerSec: "degrees a second (a lap of 30 s is 12°/s)", pivot: "a part's motion only: the point the part turns about, metres in the part's own frame (a whole thing turns about its pivot component)", center: "what it circles, in its parent's frame (absent: where it stands)",
                 node: "a keyed motion only (motion:<slot>): the node of its model it moves, its name exactly as the model file spells it (any characters: data, never part of the key; the key's <slot> is a short tag of your choosing, the editors' is partSlot of the name)", face: "turns to face along the way it moves", points: "the path's control points, 2–64, in its parent's frame", speed: "metres a second along the path", duration: "seconds for the whole path (instead of speed)", loop: "loop | pingpong | once", spline: "optional spline entity ref for path mode", speedProfile: "speed profile along path: 'constant' | 'gravity' | '<curveKey>'" },
               absentMeans: { period: "pendulum: 3.5 s (an old value's reading; a swing written today carries the default, 2.4 s); spin and orbit: their degPerSec; oscillate: 4 s", damp: "0: it swings forever (an old value's reading; the default is 0.08)", amp: "pendulum 0 (still); oscillate 0.3 m", axis: "pendulum [1, 0, 0]; spin and oscillate [0, 1, 0]",
                 pivot: "a part turns about its own origin; a whole thing (which never holds one) about its pivot component, else its origin [0, 0, 0]", phase: "0", maxAmp: "1.1 rad (an old value's reading, the first protocol's push cap; the default is 0.9 rad)", degPerSec: "spin 36°/s, orbit 12°/s (when no period either)", radius: "3 m",
                 center: "where it stands", face: "true", speed: "1 m/s (when no duration either)", duration: "speed decides", loop: "loop", t0: "the reader's own first look (a value from before t0 was stamped)", node: "a keyed motion: the node its key's tag names (the reading before 10-16, when the key was the node's name); the door writes that down. A whole motion never has one", points: "fewer than 2 points: it stands still", spline: "no spline: follows points linearly", speedProfile: "'constant': uniform speed along the path" },
               help: "{type, …} (the authority stamps t0, epoch ms): pendulum {axis [x,y,z] (own frame), amp (rad), period (s), damp (1/s), maxAmp, phase} swings about its pivot component (absent: its origin); spin {axis, degPerSec (degrees a second) or period (s a turn), phase} turns steadily about its pivot; orbit {radius (m), center? [x,y,z] (in its parent's frame; default where it stands), period (s a lap) or degPerSec, face? (false: keeps its own heading), phase} circles in its parent's XZ plane about +Y; oscillate {axis, amp (m), period (s), phase} moves back and forth along its axis (a sine: amp each way, one period a cycle; the default axis is up, a float); path {points [[x,y,z], …] (2–64, in its parent's frame), speed (m/s) or duration (s), loop?: loop|pingpong|once, face?} follows its points. A node of its model moves instead as motion:<slot> {node: <the node's name, as the file spells it>, …}, whose pivot? [x,y,z] (the part's own frame) is its hinge; <slot> is any short tag [a-z0-9-] (the editors write the name itself when it is one, else a sanitized form with a hash: tripo_part_3 → tripo-part-3-c9dc783a)" },
  socket:    { perceived: true, hostFrame: { part: "a socket rides a part of its model" }, on: "thing", play: ["locked"], fields: { name: "string", part: "string", accepts: "array", radius: "number", locked: "bool", ghost: "bool" }, required: ["name"],
               ranges: { accepts: { maxItems: 8 }, radius: { min: 0.02, max: 1 } }, units: { radius: "m" },
               absentMeans: { part: "it rides its host's root, not a moving node of the host's model", accepts: "nothing snaps in by fits", radius: "0.15 m (read only with accepts)", locked: "false: visitors may grab from or put into this socket", ghost: "true when accepts is non-empty, false otherwise" },
               docs: { name: "letters, digits, - and _ (≤ 32), unique among its host's sockets: what use {args: {socket}} names", part: "a node of its host's model it rides", accepts: "keywords (≤ 8): a released thing whose grabbable.fits shares one snaps in",
                 radius: "how near a released thing must be to snap in, metres", locked: "true refuses user grab/put on this socket (socket-locked)", ghost: "shows a placement ghost when a fitting thing is carried near it (default accepts.length > 0)", occupancy: "it holds one thing or one body at a time", attach: "who may attach: a thing, whoever may edit that thing's parent, or whoever releases a fitting grabbable within radius; a person, by using its station (station.who)" },
               help: "an attachment point on its parent (its host): {name (letters, digits, - and _, unique among the host's sockets; what use {args: {socket}} names), part? (a node of the host's model it rides), accepts? [keywords, ≤ 8] + radius? (m; absent, 0.15): a thing released within radius whose grabbable.fits shares a keyword snaps in}. Its pose is its transform (local to the host; scale 1). It holds one thing or one body at a time. A person attaches by using it when the same entity has a station. It carries nothing else but station, label, description, disabled, lock and motion. Things attach with parent {to: <its id>}" },
  station:   { perceived: true, on: "thing", fields: { action: "string", anim: "any", anchor: "string", exit: "array", leaveBy: "string", who: "any", input: "object" },
               hostFrame: { exit: "point" }, defaults: { action: "sit", anchor: "root" },
               when: [{ if: { action: "sit" }, set: { anim: "sitchair" } }, { if: { action: "ride" }, set: { anim: "sitchair" } }, { if: { action: "drive" }, set: { anim: "sitchair" } },
                 { if: { action: "lie" }, set: { anim: "lie" } }, { if: { action: "kneel" }, set: { anim: "sit" } }, { if: { action: "stand" }, set: { anim: "idle" } }, { absent: ["anim"], set: { anim: "sitchair" } }],
               enums: { anchor: ["hips", "feet", "head", "root", "surface"], leaveBy: ["jump", "menu", "script"] }, units: { exit: "m" },
               absentMeans: { exit: "0.7 m forward along the seat's yaw, or at the seat if blocked", input: "the occupant drives nothing: movement keys leave the seat", leaveBy: "moving, jumping or getting up all leave", who: "anyone who may use the host", anim: "the action's default, materialized at write (sit/ride/drive sitchair, lie lie, kneel sit, stand idle); a value stored before 10-17 says pose, renamed anim at load" },
               dropped: { pose: "the field is now named anim. The authority refuses a write of pose, so write anim instead. A stored pose is still read as anim, and an imported world is written with anim" },
               docs: { action: "the verb use calls it (sit, lie, ride, stand…): a label; at write it picks the default anim", anim: "what the body holds: a pose or clip by name (an open name: one the body doesn't know is its default); {clip, time?: loop|phase, offset?}; or a blend {by: <signal>, clips: [[key, clip], …], time?, offset?}",
                 anchor: "the body point that lands on the socket: root (where every seat put a body), hips, feet, head, or surface (the body's measured seat contact)", exit: "where they're set down, [x, y, z] or [x, y, z, yaw] in its host's frame (yaw in radians about its +y, 0 facing its +z)", leaveBy: "jump | menu | script: how the occupant may leave (script: only when the world lets go; the occupant's escape, a held get-up or a second one, always works)", who: "who may take it: a role id (this rank or above)",
                 input: "{move: 'drive'}: this seat's occupant drives its host (the host's drive); only on a drive station, one per host" },
               reservedFields: ["poses", "sync", "approach", "enter", "leave", "reach", "look", "fromSeat"],
               help: "what a person's body does at this socket (only on a socket entity): {action (default sit: what use calls it), anim (a pose or clip by name, open: one the body doesn't know is its default; {clip, time?, offset?}; or a blend {by, clips}; absent, picked from the action at write: sit/ride/drive sitchair, lie lie, kneel sit, stand idle, else sitchair), anchor (root, the default | hips | feet | head | surface), exit? [x, y, z(, yaw)] (its host's frame; yaw in radians), leaveBy? (jump | menu | script; absent, any way; script makes leaving deliberate, never impossible: holding X ~1.5 s, a second get-up, or an agent's vacate {escape: true} always gets the occupant up), who? (a role id: this rank or above)}. input? {move: 'drive'} (this seat drives its host's drive: the helm). Reserved for later (refused now): poses, sync, approach, enter, leave, reach, look, fromSeat" },
  home:      { frame: { "": "it has a home position" }, on: "thing", refPaths: { "parent.to": "ref" }, fields: { pos: "vec3", q: "array", scale: "vec3", parent: "object" }, required: ["pos"],
               absentMeans: { scale: "its size in the world is kept as it is when it goes home", q: "no turn: [0, 0, 0, 1]", parent: "goes home under no parent (the world root)" }, units: { pos: "m" },
               docs: { pos: "where it goes back to, [x, y, z] in its home parent's frame", q: "which way it faces at home, [x, y, z, w]", scale: "its size at home, [x, y, z] (1 is the model as made); a number is taken and stored as one", parent: "what it hangs under at home: {to}" }, help: "where it goes back to when a reset sends it home, or a grabbable returns: {pos: [x,y,z], q?: [x,y,z,w], scale? [x,y,z] (else its size in the world is kept), parent?: {to}} (its home parent's frame). Stamped where it stands when a reset handler naming it, or a returning grabbable, is written without one" },
  places:    { perceived: true, frame: { "*.at": "point", "*.min": "point", "*.max": "point" }, map: "any", keyPattern: "^[A-Za-z0-9_][A-Za-z0-9_ .:'-]{0,47}$", units: { at: "m", min: "m", max: "m" },
               docs: { at: "a spot to stand, [x, y, z] in the thing's own frame (its y the floor there)", min: "a room's low corner (its y the floor)", max: "a room's high corner", label: "how it reads, ≤ 80 characters" },
               help: "{<name>: {at: [x, y, z]} | {min: [x, y, z], max: [x, y, z]} | null}, each with label? (how it reads, ≤ 80); nothing else: named places to walk to (move {to: '<thing>/<name>'}, or the name alone), in the thing's own frame so they move with it (on @world: world coordinates, places that belong to no thing). at is a spot to stand (its y the floor there); min/max a room (its min y its floor; look says which room you're in); null hides a place the model's own file declares (its glTF extras `building`). name_place {name} names the spot where you stand" },
  params:    { perceived: true, on: "thing", map: "number", keyPattern: "^[a-z][a-zA-Z0-9_-]{0,31}$", maxKeys: 64, help: "{<name>: number}: up to 64 named numbers this thing exposes (a name: a lowercase letter, then letters, digits, _ or -, up to 32). A socket's pose blends by one as the signal param.<name>; a script writes one with world.param(id, name, number)" },
  reactions: { perceived: true, refPaths: { "*.targets": "refs" }, help: "{<action>: handler}: what happens when someone uses it. Each handler may add who: a role id (who may use it: that rank or above) and fix: text (shown on refusal). The kinds are fixed: toggle, set, script, play, reset, impulse (a push that swings a pendulum; anything else is a script). An action never shares its name with a station action of the thing's own sockets.",
    handlers: {
      toggle: { args: { component: "the component to flip (default 'openable')", field: "the true/false field inside it to flip (default 'open' for openable; leave both out for an openable). A named component with no field flips its whole value. The component must be on the thing when the handler is written", unless: "a field of the same component that, when true, bars it (e.g. 'locked')" }, example: { open: { kind: "toggle", component: "openable", field: "open", unless: "locked" } } },
      set: { args: { component: "which component", field: "optional: the field inside it to set (the component must then be on the thing)", value: "the value it gets (checked when the handler is written, as the authority would check that write)" }, example: { bolt: { kind: "set", component: "openable", field: "locked", value: true, who: "builder" } } },
      script: { args: { script: "the name of a script on this same thing (its component is script:<name>)" }, example: { ring: { kind: "script", script: "bell" } } },
      play: { args: {}, example: { ring: { kind: "play" } } },
      impulse: { args: { strength: "m/s at its centre along its front (default 0.5)", angular: "or the push as rad/s of swing (main's {impulse: n})" }, example: { push: { kind: "impulse", strength: 0.5 } } },
      reset: { args: { targets: "the ids it sends home: 1 to 64 things. Each needs a home (stamped where it stands when the handler is written, if it has none)" }, example: { reset: { kind: "reset", targets: ["ball-0", "ball-1"] } } },
    },
    reservedKinds: {},
    common: { kind: "the handler kind", who: "who may use it: a role id (builtin or this world's own), that rank or above; absent, anyone who may use the thing", fix: "text shown on refusal", hint: "false: the action isn't listed to people who can't inspect (a puzzle's secret word); they can still use it if they know it. Absent or true: it is listed, like a door's open" } },
  openable:  { perceived: true, frame: { part: "a part of its model moves" }, on: "thing", play: ["open", "locked"], fields: { open: "bool", locked: "bool", angle: "number", axis: "axis", slide: "vec3", time: "number", part: "string" },
               defaults: { open: false, locked: false, time: 1 }, when: [{ absent: ["slide"], set: { angle: Math.PI / 2, axis: [0, 1, 0] } }],
               ranges: { angle: { min: -Math.PI, max: Math.PI }, time: { min: 0, max: 10 }, slide: { min: -10, max: 10 } },
               units: { angle: "rad", slide: "m", time: "s" },
               docs: { open: "its state now; anyone using it flips this (its reactions); false reads the same as absent", locked: "bars opening while on (an open handler with unless: 'locked'): the door's own lock for the people using it; pinning it in place is the Lock component's; false reads the same as absent",
                 angle: "how far it turns when open, radians; negative turns the other way", axis: "the hinge axis in its own frame: y an upright hinge (a door), x a lid or a hatch", slide: "how far it moves when open, [x, y, z] metres in its own frame (instead of turning)",
                 time: "seconds to open or close", part: "a node of its model that moves instead of the whole thing" },
               help: "it opens and closes when someone uses it: a door, a gate, a lid, a hatch. {open: true/false (its state), locked? (true bars an open handler with unless: 'locked'; the edit lock is the separate `lock`), angle? (rad it turns when open, default π/2; negative turns the other way), axis? (its own frame, default [0,1,0]: an upright hinge), slide? [x,y,z] (m it moves in its own frame when open, instead of turning), time? (s to open or close, 0–10, default 1), part? (a node of its model that moves instead of the whole thing)}. It turns about its pivot (pivot {pos}: put it on the hinge edge). Usable with reactions {open: {kind: 'toggle', unless: 'locked'}} (toggle's default flips openable.open)" },
  physics:   { perceived: true, sim: "client/lib/hand-actions.js:471 (what is dynamic)", on: "thing", fields: { kind: "string", who: "any", shape: "any", mass: "number", density: "number", surface: "string", random: "bool" }, required: ["kind"],
    grammar: { shape: "shape" },
    enums: { kind: ["dynamic", "static", "none", "kinematic"] },
    when: [{ if: { kind: "dynamic" }, set: { who: "basic" } }],
    reservedFields: ["friction", "restitution", "frictionCombine", "restitutionCombine", "linearDamping", "angularDamping", "centerOfMass"],
    dropped: { layers: "32-bit collision layers: cut (filters return as named groups)", mask: "the layers it collides with: cut", ccd: "swept collision: cut (eidosim sweeps every body)", material: "renamed surface (it names a surface:<name>)" },
    ranges: { mass: { gt: 0, max: 1e6 }, density: { gt: 0, max: 1e5 }, surface: { maxLen: 32 } }, units: { mass: "kg", density: "kg/m³" },
    docs: { kind: "dynamic (falls, tumbles, can be pushed) | static (never moves) | kinematic (moves only by its motion, an edit or a script, pushes others; what the authority stamps on a thing with motion or openable) | none (not simulated: the engine never moves it). Whether it is solid is collider.enabled's, never the kind's", who: "who may punt it (and pick it up when it has no grabbable): a role id, this rank or above",
      shape: "its collision shape, measured from its model by the authority (you never send it)",
      mass: "how heavy it is, kg (a body's shove reads it; eidosim's flight doesn't yet); blank: its density × its size", density: "kg/m³; blank: water's (1000)",
      surface: "a surface name (one of the 10 built-in presets or @world.surface:<name>) giving friction, bounce, density and sound",
      random: "true: fair-die tumble — adds a small deterministic seeded random spin on launch" },
    absentMeans: {
      shape: "no measured shape: the thing is no body to the engine (it neither flies nor collides)",
      mass: "kg; absent, density × the volume of its stamped shape at its scale (shapes.js shapeVolume; shared/shove.js massOf). Today that shape is its measured bounding box, so a chair weighs as a solid box of its density; eidosim's flight computes the same (shared/sim.js: 1000 kg/m³ × its box) and reads no mass yet. Never a constant",
      density: "kg/m³; absent, its surface's density, else 1000 kg/m³ (water: eidosim's, shared/sim.js DENSITY)",
      surface: "a surface:<name> on @world or built-in preset; absent (or naming no surface), friction and restitution use the engine's own law",
      random: "false: launches with exact sent spin (no random die tumble)",
      friction: "≥ 0, one coefficient (static = dynamic); absent, its surface's, else the engine's own law (eidosim: its fixed constants)",
      restitution: "0..1; absent, its surface's, else the engine's own law (eidosim: its fixed bounce)",
      frictionCombine: "average|min|multiply|max, how its friction meets another's (the later in that list wins, PhysX's priority); absent, its surface's, else average",
      restitutionCombine: "average|min|multiply|max, as frictionCombine; absent, its surface's, else max",
      linearDamping: "1/s; absent, the engine's own law (eidosim: none)",
      angularDamping: "1/s; absent, the engine's own law (eidosim: none; it doesn't spin)",
      centerOfMass: "[x, y, z] m in its own frame before scale; absent, the centroid of its stamped shape" },
    help: "how it takes part in physics: {kind (required): dynamic (it flies when thrown, dropped or punted; with no grabbable it can also be picked up) | static (a collider; what anything with a model becomes when the world runs physics) | kinematic (a collider moved only by edits and motion, never by the engine; it is never launched; what a thing with motion or openable is stamped) | none (not simulated: the engine never moves it; still solid: collision off is collider {enabled: false}), who: who may punt it (and pick it up, when it has no grabbable; default basic), shape: stamped by the authority (its measured box; you never send it)}. mass (kg; absent: density × its box's volume) and density (kg/m³; absent 1000), which a body's shove reads. Reserved until an engine reads them (refused now): surface (a surface:<name> on @world), friction, restitution (0..1), frictionCombine, restitutionCombine (average|min|multiply|max), linearDamping, angularDamping (1/s), centerOfMass [x,y,z]. Grabbable makes a thing carryable; physics makes it fall. With eidosim (gravity [0, −9.81, 0] m/s²): a thrown thing flies, tumbles, rolls if it's a sphere, and comes to rest; it knocks over dynamic things it hits unless a lock holds them (their own, or one on what they're under or what they hold)" },
  grabbable: { perceived: true, frame: { "grips.*.pos": "point", "grips.*.part": "a grip is held on a part of its model" }, on: "thing", play: ["enabled"], fields: { enabled: "bool", who: "any", steal: "bool", range: "number", priority: "int", hold: "string", anim: "string", grips: "object", twoHanded: "bool", carries: "bool",
                 throw: "number", release: "string", returnAfter: "number", fits: "array", use: "any", prompt: "string", wear: "object", slot: "int", keep: "string" },
    enums: { hold: ["auto", "press", "toggle"], release: ["drop", "stay", "return"], keep: ["log", "world", "live"] },
    dropped: { pose: "the field is now named anim. The authority refuses a write of pose, so write anim instead. For a two-hand pose, write twoHanded: true. A stored pose is still read as anim, and an imported world is written with anim" },
    reservedFields: ["fx"],
    absentMeans: { enabled: "true: it can be picked up", who: "basic", steal: "true", range: "1.5 m", priority: "0", hold: "auto", twoHanded: "false", throw: "1 (×)", release: "drop", returnAfter: "0 s: never",
      anim: "by size: one hand under 0.5 m, both arms at or above; both hands if twoHanded", grips: "held where it was grabbed", carries: "false: what rests on it falls off when it is picked up",
      fits: "it snaps into no socket", use: "the use button does nothing while it is held", prompt: "Pick up <its label>",
      wear: "not wearable: held in hand only", slot: "no hotbar slot", keep: "'log': pose changes are written to the world log" },
    defaults: { enabled: true, who: "basic", steal: true, range: 1.5, priority: 0, hold: "auto", twoHanded: false, throw: 1, release: "drop", returnAfter: 0 },
    ranges: { range: { min: 0.1, max: 10 }, priority: { min: -10, max: 10 }, throw: { min: 0, max: 3 }, returnAfter: { min: 0, max: 3600 }, fits: { maxItems: 8 }, prompt: { maxLen: 40 }, slot: { min: 1, max: 6 } }, units: { range: "m", throw: "×", returnAfter: "s", slot: "slot" },
    docs: { anim: "how a body without tracked hands holds it: a pose or clip by name (hand, carry, torch, pistol, shoulder built in); one the body doesn't know is held by size", grips: "named places the palm goes, in its own frame: {pos, q?, hand?, role?, grasp?, part?}", carries: "true: what rests on it rides with it when it is picked up", fits: "keywords: it snaps into a socket whose accepts shares one", use: "what the use button fires while it is held: a reactions action, or {down, up}", prompt: "the hover text (≤ 40)", wear: "ephemeral wear spec {bone, exclusive?, offset?: {pos?, q?}}", slot: "optional hotbar slot 1..6", keep: "pose persistence: log (world.jsonl) | world (play.json) | live (in memory)", enabled: "off: nobody can pick it up for now (a loose ball can still be punted)", who: "who may pick it up: a role id (this rank or above): basic (anyone), builder, owner or this world's own", steal: "on: someone else can take it out of a hand; off: it stays with its holder (owners may still take it)",
      range: "how far from the hand it can be picked up, metres; past arm's reach (1.5) it flies to the hand", priority: "when several things are in reach the highest wins: the key, not the table it sits on", hold: "auto (grip in VR, sticky on desktop) | press (only while gripping) | toggle (sticky everywhere: a tool)",
      twoHanded: "on: both hands may hold it at once (a rifle, a broom): the first carries, the second aims", throw: "how hard it flies when thrown: 1 is normal, 2 twice as fast, 0 can only be dropped", release: "drop (it falls or is set down) | stay (where you let go) | return (it goes home)",
      returnAfter: "left unheld this many seconds it goes home; 0 never" },
    help: "it can be picked up and carried (grab, put, drop, throw; a VR hand's grip; desktop T): {who?: a role id (default basic), enabled? (false: not now), steal? (false: nobody takes it from a hand; owners may), range? (m from the hand, 0.1..10, default 1.5; past 1.5 it flies to you), priority? (-10..10: wins when several are in reach), hold?: auto|press|toggle, anim? (how a body without tracked hands holds it: a pose or clip by name; built in: hand, carry, torch, pistol, shoulder; one the body doesn't know, or none, is held by size), grips? {<name>: {pos, q?, hand?: left|right|either, role?: primary|secondary, grasp?: fist|pinch|point|flat|open|trigger, part?}} (where the palm goes, in its own frame; none: held where grabbed), twoHanded?, throw? (0..3, ×the release velocity; 0: drop only), release?: drop|stay|return, returnAfter? (s unheld, then it goes home), fits? [keywords] (snaps into a socket whose accepts shares one), use? (a reactions action, or {down, up}: what the use button fires while held), prompt? (hover text, ≤ 40)}; where it goes home to is its home component (stamped when a returning grabbable has none); fx is reserved. Grabbable makes it carryable; physics {kind: 'dynamic'} makes it fall. A dynamic thing with no grabbable is carryable by physics.who (the rule: absent grabbable, a dynamic thing reads as {who: physics.who})" },
  // the floor of a world with no terrain of its own. Its own component, so that no change to `environment` (a curve picked or
  // cleared, the whole of it replaced) can swap the floor: founding stamps it, and a world from before the tiles has none.
  ground:     { perceived: true, on: "world", fields: { style: "string", material: "string" }, required: ["style"], enums: { style: ["plain", "tiles"] },
    ranges: { material: { maxLen: 32 } },
    absentMeans: { material: "no custom material preset: uses ground.style's built-in surface" },
    docs: { style: "plain (blue-grey with a 2 m grid, the ground every world had before the tiles) | tiles (dark, in faint metre tiles)",
      material: "optional @world.material-def:<slug> preset applied to the default ground" },
    help: "on @world: how the default ground looks where the world has no terrain: {style: plain | tiles, material?: <material-def slug>}. A new world stores tiles when it is founded; with none stored, a world with a sky stands on the plain ground. With no sky at all it is always tiles. It changes the look only, never where anything stands" },
  "body-default": { perceived: true, on: "world", fields: { move: "bool", touch: "bool", range: "number" }, ranges: { range: { min: 0.5, max: 10000 } }, units: { range: "m" },
    absentMeans: { move: "true: an untouched body may be moved (shoved, dragged, carried, seated)", touch: "false: an untouched body may not be touched or posed", range: `no limit: the server forwards a puppet or a grab ${bodyRangeWords(BODY_RANGE)}` },
    docs: { move: "the move gate an untouched body has here: being shoved (a /boom's force too), dragged, carried, seated or occupied", touch: "the touch gate an untouched body has here: being touched (intimate points too) and posed", range: "how near (m, between the two bodies) someone must be for the server to forward their knock-over, pose or grab of another body; consent still decides" },
    help: "the two consent gates a body that never chose has in this world: {move?, touch?, range?}, gates true or false (absent: move on, touch off); range (m) limits how far away a knock-over, pose or grab of another body may come from (absent: no limit). A person's own gates, and their allow and block lists, always win (PROTOCOL §5, Body consent)" },
  speech: { perceived: true, on: "world", fields: { proximity: "bool", near: "number", radius: "number" },
    defaults: { proximity: false, near: 3, radius: 20 },
    ranges: { near: { gt: 0, max: 200 }, radius: { min: 1, max: 200 } }, units: { near: "m", radius: "m" },
    absentMeans: { proximity: "false: open-air text reaches the whole world (newly founded worlds set proximity: true); audio-volume zones still apply", near: "3 m: full voice volume within this distance", radius: "20 m: silence edge for voice (shared/sound.js gainAt) and proximity text cutoff (1.10× exit hysteresis)" },
    docs: { proximity: "true: open-air text and captions use the same distance cutoff as voice (gain > 0); false: open-air text is world-global", near: "full voice volume within this many metres (clamped to 95% of radius; the outer 5% fades smoothly to silence)", radius: "silent at and beyond this many metres for voice, and cutoff for proximity text (1..200 m)" },
    help: "on @world (owner): voice-first speech range {proximity? (bool; absent false on older worlds, true on new worlds), near? m (default 3, clamped to 95% of radius), radius? m (1..200, default 20)}. Voice uses shared/sound.js gainAt(d, near, radius); text is binary and delivered whenever gain > 0. Listeners may narrow their own hearing with maxHearingRadius (alias earmuffs) but never widen past the world or volume" },
  "keep-owner": { on: "world", type: "bool", help: "absent or true: the authority refuses a change that would leave this world with no owner ('last-owner'). false: an owner may leave it ownerless on purpose (the host operator can still mend it). Starter config, switched on" },
  "physics-engine": { perceived: true, on: "world", fields: { engine: "string", tickMs: "int" }, required: ["engine"], defaults: { tickMs: 33 },
    ranges: { tickMs: { min: 16, max: 1000 } }, units: { tickMs: "ms" },
    docs: { engine: "the engine and its version, name@semver (eidosim@1.0.0); a request may name the engine alone (eidosim), and the authority stamps the version it carries. A version is what its conformance digests say it computes (spec/conformance/physics/)", tickMs: "milliseconds a step (33 = 30 steps a second)" },
    absentMeans: { gravity: "not a field: the engine's own (eidosim: [0, −9.81, 0] m/s², world frame)" },
    help: "on @world only (owner): the physics engine this world runs: {engine: 'eidosim' or 'eidosim@1.0.0', tickMs? (ms a step, default 33)}. Name no version and the authority stamps the one it carries. Gravity is the engine's own (eidosim: [0, −9.81, 0] m/s²). Delete it to turn physics off (refused while things are in flight)" },
  surface:   { perceived: true, on: "world", keyed: true, key: "instance", maxKeys: 64,
               fields: { friction: "number", bounce: "number", density: "number", sound: "any" },
               ranges: { friction: { min: 0, max: 2 }, bounce: { min: 0, max: 1 }, density: { min: 10, max: 20000 } },
               units: { density: "kg/m³" },
               absentMeans: { friction: "0.6: wood-like friction", bounce: "0.2: moderate restitution", density: "600 kg/m³: wood density", sound: "'wood': default surface audio preset" },
               docs: { friction: "surface friction coefficient (0..2, default 0.6)", bounce: "restitution / bounciness (0..1, default 0.2)", density: "material density in kg/m³ (10..20000, default 600)", sound: "footstep/impact sound preset name (≤ 80) or {step: [1–16 names], land?: name}" },
               help: "on @world, keyed surface:<slug> (at most 64): custom physical surface {friction?: 0..2, bounce?: 0..1, density?: 10..20000, sound?}. Ten built-in presets (wood, stone, metal, ice, rubber, grass, sand, mud, glass, bounce) are always available to physics.surface and collider.surface" },
  "physics-joint": { status: "reserved", instead: "parent {to} attaches rigidly; openable animates a door, lid or gate; motion swings a pendulum (PHYSICS §3.3)", on: "thing", keyed: true, key: "instance",
               help: "reserved (refused until this world's engine carries joints): keyed by name, a physical constraint between this thing and another (OMI_physics_joint: two frames, one on each body, with limits and drives; PHYSICS §3.3 sketches the shape)" },
  joint:     { status: "reserved", instead: "nothing yet: a skeleton's nodes come with avatar entity trees", on: "thing",
               help: "reserved: a skeleton node (Maya's joint, glTF's skin joint, a VRM humanoid bone): an entity that is one bone of an articulated body, for avatar entity trees. Not the physics constraint (that is physics-joint)" },
  "copy-of": { on: "thing", fields: { from: "string", key: "string" }, required: ["from", "key"], grammar: { from: "sha256" }, writtenBy: "server",
               docs: { from: "the blueprint record it was copied from, sha256:<64 hex>", key: "which part of that record it is" }, help: "set by the server on copies (never by hand below owner): {from: the record's hash sha256:<64 hex>, key: its part key in that record}" },
  sound:      { perceived: true, on: "thing", looks: ["volume", "pitch"], play: ["playing", "src", "clock"], refPaths: { src: "prefixed" }, fields: { src: "string", playing: "bool", loop: "bool", volume: "number", pitch: "number", near: "number", radius: "number", spatial: "bool", t0: "number", description: "string", label: "string", group: "string", sync: "string", duck: "object", polyphony: "int", occlude: "bool", offset: "number", effects: "array", clock: "any" },
                defaults: { playing: true, loop: true, volume: 0.8, pitch: 1, near: 1.5, radius: 12, spatial: true }, required: ["src"],
                enums: { group: ["music", "effects", "ambience"], sync: ["local", "clock"] },
                ranges: { volume: { min: 0, max: 1 }, pitch: { min: 0.5, max: 2 }, near: { gt: 0, max: 200 }, radius: { min: 1, max: 200 }, src: { maxLen: 2048 }, description: { maxLen: 200 }, label: { maxLen: 40 }, polyphony: { min: 1, max: 16 }, offset: { min: 0, max: 86400 }, effects: { maxItems: 4 } }, clean: { description: "line", label: "line" },
                units: { near: "m", radius: "m", t0: "ms", offset: "s", polyphony: "voices" },
                absentMeans: { description: "no description: a reader gets the file name", law: "gain = min(1, near / distance) (inverse distance, full volume inside near clamped to 95% of radius), then a (1−t)² taper over the last 5% of radius to exactly 0 at radius: shared/sound.js gainAt",
                  label: "no short caption: falls back to description then nothing", group: "'effects': routed to the effects listener bus", sync: "'local': independent client playhead ('clock' syncs on One Clock via <id>/sound.clock)", duck: "no ducking of other buses", polyphony: "1: single active voice", occlude: "false: no geometry occlusion", offset: "0 s: starts at the beginning of the clip", effects: "no audio effects chain", clock: "no clock-sync playhead state in play overlay (<id>/sound.clock)" },
                docs: { src: "the sound file: store/audio/…, eidoverse/assets/…, or an https link", playing: "it plays now (false: paused)", loop: "plays again when it ends", volume: "linear amplitude gain (not dB): 0 silent to 1 full", pitch: "playback rate: 2 = an octave up and twice as fast",
                  near: "full volume within this many metres (clamped to 95% of radius; the outer 5% fades smoothly to silence)", radius: "silent at and beyond this many metres: nobody further hears it at all", spatial: "positional; off: heard evenly everywhere inside its radius (room tone, music in a hall)", t0: "when it started, epoch ms (the authority stamps it)",
                  description: "what is playing, in words: for people who can't hear it and for agents",
                  label: "short caption (<= 40 chars, e.g. 'fire crackling'); absent falls back to description then nothing",
                  group: "listener bus: music | effects | ambience (default effects)",
                  sync: "playhead sync: local | clock (clock syncs via <id>/sound.clock)",
                  duck: "ducking config {by: 1..24 dB, release?: 0.1..3 s}",
                  polyphony: "maximum simultaneous overlapping voices (1..16, default 1)",
                  occlude: "true enables geometry occlusion attenuation (default false)",
                  offset: "start offset in seconds (0..86400, default 0)",
                  effects: "up to 4 AudioEffect entries (filter, delay, distortion, chorus, compressor)",
                  clock: "live One Clock playback state in play overlay (<id>/sound.clock)" },
                help: "a sound this thing plays: {src (store/audio/…, eidoverse/assets/…, or an https link: an allowlisted host's plays for everyone, any other only for viewers who allow untrusted links), playing? (default true), loop?, volume? 0..1, pitch? 0.5..2 (playback rate), near? m (full volume inside it, clamped to 95% of radius), radius? m (≤ 200: silent at and beyond it; inverse distance from near, a (1−t)² taper over the last 5% to 0 at radius), spatial? (false: heard evenly inside radius, no panning), t0? (stamped by the authority when it starts), description? (what is playing, in words: what anyone who can't hear it reads), label? (<= 40), group?: music|effects|ambience, sync?: local|clock, duck?: {by, release?}, polyphony?: 1..16, occlude?, offset?: 0..86400, effects?: AudioEffect[]}. A reaction {kind: 'play'} plays it again from the top" },
  picture:    { perceived: true, on: "thing", looks: ["width"], play: ["src"], refPaths: { src: "prefixed" }, fields: { src: "string", width: "number", description: "string", lit: "string", sheet: "object" },
                defaults: { lit: "scene", width: 1 }, required: ["src"], enums: { lit: ["scene", "self"] },
                dropped: { part: "an image on a node of a model is the material component's (a picture is a quad of its own)", flip: "a node's image is the material component's, with its node" },
                ranges: { width: { gt: 0, max: 20 }, src: { maxLen: 2048 }, description: { maxLen: 200 } }, clean: { description: "line" },
                units: { width: "m" }, absentMeans: { description: "no description: a reader gets the file name", sheet: "no sprite sheet: the full image is drawn as a single frame (what every picture did before this field)" },
                docs: { src: "the image: store/images/…, eidoverse/assets/…, or an https link", width: "the quad's width, metres; its height follows the image", description: "what it shows, in words: for people who can't see it and for agents",
                  lit: "scene (takes the scene's light) | self (a screen, unlit)",
                  sheet: "optional C-11 sprite sheet grid {cols: 1..64, rows: 1..64, directions?: 1|4|8, clips: {<slug>: {from, count, fps?, loop?}}}" },
                help: "an image on this thing: {src (store/images/…, eidoverse/assets/…, or an https link: see sound), width? m (the quad's, facing +Z on its origin; its height follows the image), description? (what it shows, in words: for people who can't see it and for agents), lit?: scene|self (self = a screen, unlit), sheet?: {cols, rows, directions?, clips}}. To put an image on a node of its model: the material component" },
  material:   { perceived: true, on: "thing", keyed: "optional", play: ["use", "texture"],
                refPaths: { texture: "prefixed", normalTexture: "prefixed", ormTexture: "prefixed", emissiveTexture: "prefixed" },
                fields: {
                  node: "string", texture: "string", description: "string", lit: "string",
                  use: "string", slot: "string", baseColor: "int", metallic: "number", roughness: "number",
                  normalTexture: "string", normalScale: "number", ormTexture: "string",
                  emissive: "int", emissiveTexture: "string", emissiveStrength: "number",
                  opacity: "number", alphaMode: "string", alphaCutoff: "number", doubleSided: "bool",
                  diffuseTransmission: "number", diffuseTransmissionColor: "int",
                  transmission: "number", ior: "number", thickness: "number", attenuationColor: "int", attenuationDistance: "number",
                  clearcoat: "number", clearcoatRoughness: "number",
                  sheen: "number", sheenColor: "int", sheenRoughness: "number",
                  uvScale: "array", uvOffset: "array", triplanar: "bool", shading: "string",
                },
                defaults: { lit: "scene" },
                enums: { lit: ["scene", "self"], alphaMode: ["opaque", "cutout", "blend"], shading: ["pbr", "toon"] },
                ranges: {
                  node: { maxLen: 64 }, texture: { maxLen: 2048 }, description: { maxLen: 200 },
                  use: { maxLen: 32 }, slot: { maxLen: 128 },
                  baseColor: { min: 0, max: 0xffffff }, metallic: { min: 0, max: 1 }, roughness: { min: 0, max: 1 },
                  normalTexture: { maxLen: 2048 }, normalScale: { min: 0, max: 4 }, ormTexture: { maxLen: 2048 },
                  emissive: { min: 0, max: 0xffffff }, emissiveTexture: { maxLen: 2048 }, emissiveStrength: { min: 0, max: 20 },
                  opacity: { min: 0, max: 1 }, alphaCutoff: { min: 0, max: 1 },
                  diffuseTransmission: { min: 0, max: 1 }, diffuseTransmissionColor: { min: 0, max: 0xffffff },
                  transmission: { min: 0, max: 1 }, ior: { min: 1, max: 2.4 }, thickness: { min: 0, max: 10 },
                  attenuationColor: { min: 0, max: 0xffffff }, attenuationDistance: { min: 0.01, max: 1000 },
                  clearcoat: { min: 0, max: 1 }, clearcoatRoughness: { min: 0, max: 1 },
                  sheen: { min: 0, max: 1 }, sheenColor: { min: 0, max: 0xffffff }, sheenRoughness: { min: 0, max: 1 },
                  uvScale: { maxItems: 2 }, uvOffset: { maxItems: 2 },
                },
                units: {
                  baseColor: "rgb24", metallic: "ratio", roughness: "ratio", normalScale: "×",
                  emissive: "rgb24", emissiveStrength: "×", opacity: "ratio", alphaCutoff: "ratio",
                  diffuseTransmission: "ratio", diffuseTransmissionColor: "rgb24",
                  transmission: "ratio", ior: "ratio", thickness: "m", attenuationColor: "rgb24", attenuationDistance: "m",
                  clearcoat: "ratio", clearcoatRoughness: "ratio", sheen: "ratio", sheenColor: "rgb24", sheenRoughness: "ratio",
                },
                clean: { description: "line" },
                absentMeans: {
                  description: "no description: a reader gets the file name",
                  use: "no material-def preset referenced",
                  slot: "applies to the whole thing or the slot named by the component key",
                  baseColor: "keeps the underlying model's base colour (or white)",
                  metallic: "keeps the underlying model's metallic factor (or 0)",
                  roughness: "keeps the underlying model's roughness factor (or 1)",
                  normalTexture: "no normal map override",
                  normalScale: "1",
                  ormTexture: "no ORM (R=AO, G=roughness, B=metallic) map override",
                  emissive: "0x000000: no emissive tint",
                  emissiveTexture: "no emissive texture",
                  emissiveStrength: "1",
                  opacity: "1: fully opaque",
                  alphaMode: "'opaque' when opacity is 1, else 'blend'",
                  alphaCutoff: "0.5",
                  doubleSided: "false: back-face culled",
                  diffuseTransmission: "0: no backlit diffuse transmission",
                  diffuseTransmissionColor: "uses baseColor",
                  transmission: "0: no refractive glass transmission",
                  ior: "1.5: glass index of refraction",
                  thickness: "0 m",
                  attenuationColor: "0xffffff",
                  attenuationDistance: "Infinity: no distance attenuation",
                  clearcoat: "0: no clearcoat layer",
                  clearcoatRoughness: "0.03",
                  sheen: "0: no fabric sheen",
                  sheenColor: "0xffffff",
                  sheenRoughness: "0.5",
                  uvScale: "[1, 1]",
                  uvOffset: "[0, 0]",
                  triplanar: "false: standard mesh UVs",
                  shading: "'pbr': standard PBR shading",
                },
                docs: {
                  node: "the node of its model the image goes on, its name as the file spells it (measure lists them)",
                  texture: "the image: store/images/…, eidoverse/assets/…, or an https link (as a picture's src)",
                  description: "what it shows, in words: for people who can't see it and for agents",
                  lit: "scene (takes the scene's light) | self (a screen, unlit)",
                  use: "lexical material-def:<slug> preset name whose PBR fields this material inherits",
                  slot: "optional explicit model material slot name (1–128 chars)",
                  baseColor: "albedo tint 0xRRGGBB (legacy alias: color)",
                  metallic: "metallic factor 0..1 (legacy alias: metalness)",
                  roughness: "roughness factor 0..1",
                  normalTexture: "tangent-space +Y MikkTSpace normal map TextureSource",
                  normalScale: "normal map strength 0..4 (default 1)",
                  ormTexture: "packed ORM TextureSource (R=AO, G=roughness, B=metallic)",
                  emissive: "emissive color 0xRRGGBB",
                  emissiveTexture: "emissive map TextureSource",
                  emissiveStrength: "emissive multiplier 0..20 (default 1)",
                  opacity: "opacity 0..1 (default 1)",
                  alphaMode: "opaque | cutout | blend",
                  alphaCutoff: "alpha cutout threshold 0..1 (default 0.5)",
                  doubleSided: "render both front and back faces",
                  diffuseTransmission: "backlit diffuse transmission 0..1 (default 0)",
                  diffuseTransmissionColor: "diffuse transmission tint 0xRRGGBB",
                  transmission: "scalar glTF refractive glass transmission 0..1 (default 0)",
                  ior: "index of refraction 1..2.4 (default 1.5)",
                  thickness: "refractive volume thickness 0..10 m (default 0)",
                  attenuationColor: "volume absorption tint 0xRRGGBB (default 0xffffff)",
                  attenuationDistance: "volume absorption distance 0.01..1000 m (absent = Infinity)",
                  clearcoat: "scalar glTF clearcoat layer 0..1 (default 0)",
                  clearcoatRoughness: "clearcoat roughness 0..1 (default 0.03)",
                  sheen: "scalar glTF fabric sheen 0..1 (default 0)",
                  sheenColor: "sheen tint 0xRRGGBB (default 0xffffff)",
                  sheenRoughness: "sheen roughness 0..1 (default 0.5)",
                  uvScale: "UV tiling scale [u, v] (default [1, 1])",
                  uvOffset: "UV offset [u, v] (default [0, 0])",
                  triplanar: "world-space triplanar UV projection (default false)",
                  shading: "pbr | toon (default pbr)",
                },
                help: "PBR material override or image on a thing or slot (material[:<slot>]): supports use (lexical material-def:<slug>), PBR fields (baseColor, metallic, roughness, normalTexture, ormTexture, emissive, opacity, alphaMode, transmission, clearcoat, sheen, uvScale, uvOffset, triplanar, shading), and node/texture/lit/description" },
  // Godot's Decal, its names (texture_albedo as texture: the one picture there is). Its fades, masks and other maps have no field until something draws them
  decal:      { perceived: true, on: "thing", looks: ["opacity"], refPaths: { texture: "prefixed" }, fields: { texture: "string", size: "vec3", modulate: "int", opacity: "number", description: "string" },
                defaults: { size: [2, 2, 2] }, required: ["texture"],
                ranges: { texture: { maxLen: 2048 }, size: { min: 0.01, max: 100 }, modulate: { min: 0, max: 0xffffff }, opacity: { min: 0, max: 1 }, description: { maxLen: 200 } }, clean: { description: "line" },
                units: { size: "m" }, absentMeans: { modulate: "0xffffff: the picture's own colours", opacity: "1: as solid as the picture", description: "no description: a reader gets the file name" },
                docs: { texture: "the picture: store/images/…, eidoverse/assets/…, or an https link (as a picture's src). Its transparent parts leave the surface as it is", size: "the box it is projected in, [x, y, z] metres about the thing's origin, turned and scaled with the thing (Godot's Decal.size): the picture is stretched to x by z, and y is how deep it reaches, half of it each way",
                  modulate: "a tint, 0xRRGGBB: the picture's colours are multiplied by it (Godot's Decal.modulate)", opacity: "how solid it is, 0..1 (Godot keeps it in modulate's alpha)", description: "what it shows, in words: for people who can't see it and for agents" },
                help: "a picture laid on the solid things inside a box, like a rug stain, a poster on a curved wall or a painted arrow on the ground (Godot's Decal): {texture (store/images/…, eidoverse/assets/…, or an https link: see picture), size? [x, y, z] m (default [2, 2, 2]), modulate? (a tint, 0xRRGGBB), opacity? 0..1, description? (what it shows, in words)}. It is projected along the thing's -Y, onto what faces +Y: unturned, that is the ground below, with the picture's top toward -Z. For a wall whose front faces +Z turn the thing by q [0.7071, 0, 0, 0.7071] (its +Y then points out of the wall, and the picture stands upright). Stand its origin on the surface. It fades toward the top and bottom of the box. People, water and see-through things take none. It isn't solid" },
  video:      { perceived: true, on: "thing", looks: ["volume"], play: ["source", "volume"], fields: { source: "string", volume: "number", near: "number", radius: "number", spatial: "bool", width: "number", lit: "string", description: "string" },
                defaults: { volume: 0.8, near: 1.5, radius: 12, spatial: true, width: 4, lit: "self" }, required: ["source"], enums: { lit: ["self", "scene"] },
                grammar: { source: "source-id" },
                ranges: { volume: { min: 0, max: 1 }, near: { gt: 0, max: 100 }, radius: { min: 1, max: 100 }, width: { gt: 0, max: 20 }, description: { maxLen: 200 } }, clean: { description: "line" },
                units: { near: "m", radius: "m", width: "m" },
                absentMeans: { law: "the sound component's distance law, unchanged: gain = min(1, near / distance) (full volume inside near clamped to 95% of radius), then a (1−t)² taper over the last 5% of radius to exactly 0 at radius (shared/sound.js gainAt)",
                  playback: "a live source: every viewer plays its live edge, with no shared playhead (a recorded source's playing and t0, when they exist, are absent = this)",
                  listener: "what a viewer hears is volume × their own media gain, which is theirs and never written" },
                docs: { source: "the stream: an id this server's operator admitted (1–40 lowercase letters, digits and hyphens), never a URL", volume: "authored linear gain, 0 silent to 1 full; each viewer's own volume multiplies it and is never written",
                  near: "full volume within this many metres (clamped to 95% of radius; the outer 5% fades smoothly to silence)", radius: "silent at and beyond this many metres", spatial: "positional; off: heard evenly everywhere inside its radius",
                  width: "the screen's width, metres; its height follows the stream", lit: "self (a screen, unlit; the default) | scene (takes the scene's light)",
                  description: "what the screen is for, in words (\"the solstice stage\"): for people who can't see it and for agents; never a claim about the current frame" },
                help: "a live video this thing plays: {source (an id this server's operator admitted, like 'solstice'; never a URL), volume? 0..1, near? m (clamped to 95% of radius), radius? m (≤ 100; sound's distance law), spatial?, width? m (the quad's, facing +Z on its origin; height follows the stream), lit?: self|scene, description? (what the screen is for, in words)}. look says what the appliance last observed of the source (offline, live, ended or unknown, and how fresh); each viewer's own screen says its own playback state. A screen is a thing with video, and captions with its captioners. The server operator admits sources; who may place a screen follows the ordinary component rights (build on your own thing, editOthers on another's)" },
  story:      { perceived: true, on: "thing", fields: { title: "string", text: "string", marks: "refs" }, required: ["title", "text"],
                ranges: { title: { maxLen: 80 }, text: { maxLen: 1000 }, marks: { maxItems: 8 } }, clean: { title: "line", text: "lines" },
                docs: { title: "its headline, ≤ 80 characters", text: "why it is here, ≤ 1000 characters of plain text, a blank line between paragraphs", marks: "what it marks or commemorates: up to 8 things' ids" },
                help: "why this thing is here, a museum label: {title (≤ 80), text (≤ 1000; plain text, a blank line between paragraphs), marks? [ids] (≤ 8: what it marks or commemorates)}. Shown on Inspect and in look" },
  text:       { perceived: true, on: "thing", looks: ["text", "color", "outlineColor", "background", "size"], play: ["text"], fields: { text: "string", size: "number", width: "number", align: "string", color: "int", outline: "bool", outlineColor: "int", background: "int", billboard: "string", lit: "string" },
                absentMeans: { outlineColor: "the edge takes the colour that contrasts with the text colour: black behind light text, white behind dark",
                  anchor: "the block is centred on its origin in its local X–Y plane, facing +Z (horizontally by align's box of width, vertically on the middle of its lines): pinned (shape audit 10-16)" },
                defaults: { size: 0.15, width: 2, align: "center", color: 0xffffff, outline: true, billboard: "off", lit: "self" }, required: ["text"],
                enums: { align: ["left", "center", "right"], billboard: ["off", "yaw", "full"], lit: ["self", "scene"] },
                ranges: { text: { maxLen: 400 }, size: { min: 0.02, max: 2 }, width: { min: 0.1, max: 10 }, color: { min: 0, max: 0xffffff }, background: { min: 0, max: 0xffffff }, outlineColor: { min: 0, max: 0xffffff } }, clean: { text: "lines" },
                units: { size: "m", width: "m" },
                docs: { text: "what it says, ≤ 400 characters and ≤ 16 lines", size: "the height of a line, metres", width: "where lines wrap, metres", align: "left | center | right", color: "the letters' colour, 0xRRGGBB", outline: "an edge around the letters, so they read on any background",
                  outlineColor: "the edge's colour, 0xRRGGBB; left alone, the one that contrasts with the text colour", background: "a plate behind the words, 0xRRGGBB; absent: none", billboard: "off (flat, readable from both sides) | yaw (turns to face each viewer) | full (always faces each viewer)", lit: "self (glows, unlit) | scene (takes the scene's light)" },
                help: "a sign: {text (≤ 400 characters, ≤ 16 lines), size? (line height, m; 0.02..2), width? (wrap width, m; 0.1..10), align?: left|center|right, color? 0xRRGGBB, outline? (a contrasting edge), background? 0xRRGGBB (a plate behind it; absent = none), billboard?: off (flat, facing +Z, readable from both sides) | yaw (turns about up toward each viewer) | full (faces each viewer, kept upright), lit?: self|scene}" },
  "look-at":  { perceived: true, on: "thing", keyed: "optional", fields: { target: "target", mode: "string", forward: "axis", up: "axis", upTarget: "ref", yaw: "array", pitch: "array", speed: "number", range: "number" },
                defaults: { mode: "yaw", forward: [0, 0, 1], up: [0, 1, 0], speed: 240 * Math.PI / 180, range: 12 }, required: ["target"], enums: { mode: ["yaw", "aim"] },
                ranges: { speed: { min: 0, max: 20 * Math.PI }, range: { gt: 0, max: 100 }, yaw: { min: -Math.PI, max: Math.PI }, pitch: { min: -Math.PI / 2, max: Math.PI / 2 } },
                units: { speed: "rad/s", range: "m", yaw: "rad", pitch: "rad" },
                absentMeans: { upTarget: "uses the fixed up axis" },
                docs: { target: "what it turns to face: a thing's id, @viewer (each viewer's own eyes), @nearest (whoever is nearest within range), or a person's identity", mode: "yaw (turns about its up only, stays upright) | aim (tilts too)", forward: "which of its own axes points at the target, [x, y, z] (a letter x, y or z is taken and stored as its vector); [0, 0, 1] is its front",
                  up: "its up axis, [x, y, z]", upTarget: "optional thing ref whose position defines up", yaw: "[min, max] radians it may turn from rest, within ±π", pitch: "[min, max] radians it may tilt from rest, within ±π/2", speed: "radians a second; 0 = turns at once", range: "a person further than this many metres: it turns back to rest" },
                help: "it turns to face something: {target (a thing's id, @viewer: each viewer's own eyes, @nearest: whoever is nearest within range, or a person's identity u-…), mode?: yaw (turns about up only, stays upright) | aim (tilts too), forward? ([x, y, z] in its own frame, default [0, 0, 1], its front; a letter x|y|z is taken and stored as its vector; a negative one is a vector, [0, 0, -1]), up? (default [0, 1, 0]), yaw? [min, max] and pitch? [min, max] (radians from rest), speed? rad/s (default 240°/s; 0 = at once), range? m (a person beyond it: back to rest)}. look-at:<part> turns one model part" },
  captions:   { perceived: true, on: "thing", fields: { session: "string", n: "int", gen: "number", title: "string", line: "object" }, required: ["session", "n", "line"],
                ranges: { title: { maxLen: 120 } }, units: { gen: "the leg's generation" },
               absentMeans: { line: "an older value's window [{t0, t1, text, speaker?}]: its last entry is the line on screen" },
                docs: { session: "the captioning session's id", n: "the line's number in its session", gen: "the generation of the feed", title: "what is playing", line: "the line on screen now: {t0, t1 (seconds of media time), text (≤ 240), speaker? (≤ 48)}" },
                help: "a screen's captions, written by the caption request only: {session, n, gen, title?, line: {t0, t1, text, speaker?}} (the current line; earlier ones are the earlier captions changes)" },
  captioners: { on: "thing", fields: { ids: "people" }, docs: { ids: "the identities who may caption this screen, beside anyone who may edit it" }, help: "who may caption this screen with the caption request: {ids: [<identity u-…>]}; anyone who may edit the screen may caption it too" },
  sky:       { perceived: true, on: "world", looks: ["hours", "azimuth", "ambient", "sun", "fill", "weatherIntensity", "colors.*"], play: ["hours", "weather", "weatherIntensity"], fields: { hours: "number", rate: "number", ts: "number", tz: "string", clouds: "string", weather: "string", weatherIntensity: "number", transition: "number", azimuth: "number", ambient: "number", sun: "number", fill: "number", forecast: "object", override: "object", color: "any", system: "string", colors: "object", audio: "bool" },
               defaults: { hours: 12, rate: 0, clouds: "cumulus", azimuth: Math.PI, ambient: 1 },
               enums: { clouds: ["clear", "cumulus", "stratus", "cirrus"], weather: ["clear", "fair", "sunshower", "overcast", "rain", "storm", "cyclone", "darkstorm"], system: ["eidoverse", "skymesh"] },
               stamped: ["ts", "override", "forecast.epoch"],
               dropped: { clock: "a tz present means the wall clock governs: {tz: 'Europe/Paris'}", dormantRated: "fold bookkeeping: hours and rate stay put as the fallback clock", world: "a one-member enum (earth), never stored", weatherSeconds: "renamed transition (seconds)", weatherK: "renamed weatherIntensity",
                 exposure: "moved to environment.tonemapExposure (the world's look is its own component)", fog: "moved to environment.fogDensity, a density per metre (the old × 1 is 0.018)",
                 gradient: "a gradient is written in sky.color now: {top, horizon} is color {stops: [{at: 0, color: <horizon>}, {at: 1, color: <top>}]}, each colour 0xRRGGBB. One stored before is read that way" },
               renamed: { weatherK: "weatherIntensity", weatherSeconds: "transition" },
               ranges: { hours: { min: 0, max: 24 }, rate: { min: -1000, max: 1000 }, azimuth: { min: -2 * Math.PI, max: 2 * Math.PI }, ambient: { min: 0 }, sun: { min: 0 }, fill: { min: 0 }, transition: { gt: 0, max: 600 }, weatherIntensity: { min: 0, max: 2 }, tz: { maxLen: 64 } },
               units: { hours: "h", rate: "world hours per real hour", ts: "ms", azimuth: "rad", transition: "s" },
               absentMeans: { tz: "no wall clock: hours, rate and ts govern the day", weather: "no authored weather (a forecast may still say one)", weatherIntensity: "1: full intensity", transition: "the renderer's own ease (30 s in a forecast)",
                 forecast: "no forecast: the authored weather holds", override: "no manual weather inside the current forecast segment", color: "the sky's own colours, which follow the hour", system: "skymesh (the engine's built-in SkyMesh default; upgrades to eidoverse when optional -extras sky modules are installed)", colors: "the sky's own colours", audio: "off: no weather sounds (main's default)", sun: "1: the sun at its own strength (a multiplier, as main's sun slider)", fill: "1: the bounce light opposite the sun at its own strength (main's fill slider)", law: "forecast@1: per (seed, segment), drawn in the order dwell, then state, then intensity; spec/conformance/laws.json pins its segments" },
               docs: { sun: "how strong the sun is, a multiplier on the renderer's own sun (main's sun slider)", fill: "how strong the bounce light opposite the sun is, a multiplier (main's fill slider)", hours: "the hour of day at ts, 0 ≤ h ≤ 24", rate: "world hours a real hour (0: the sun stands still)", ts: "the instant hours held, epoch ms (stamped by the authority)", tz: "an IANA time zone: present, the world's hour is that zone's wall clock", clouds: "clear | cumulus | stratus | cirrus", weather: "clear | fair | sunshower | overcast | rain | storm | cyclone | darkstorm",
                 weatherIntensity: "the weather's intensity, 0..2", transition: "how long a change of weather eases in, seconds", azimuth: "where the sun stands round the horizon, radians (π: the default)", ambient: "× this renderer's ambient curve: the sky's own hemisphere light (environment.ambientLightSkyContribution then takes its share)",
                 forecast: "a weather policy {seed, states: [name | {state, weight}], dwell: [min, max] s, k: [min, max], transition: s, epoch (stamped)}", override: "a weather act inside a forecast segment {state, k?, ts} (stamped)",
                 color: "the colour behind the clouds, sun and stars: 0xRRGGBB, or a gradient {stops: [{at, color}, …] (1 to 32), blend: linear | smooth | step, space: oklab | srgb | linear}. at 0 is the horizon, 1 straight up, 0.5 halfway (45°); under the horizon the horizon's colour holds, and outside the ends the end colours do; two stops at one place make a hard edge. blend and space are always stored (linear, oklab when left out). Fog takes the horizon's colour unless environment.fogLightColor is set, and the sky's soft light and reflections follow. Drawn as picked while the sun is 10° up or more, fading through sunset to a twentieth at night; the detailed sky's storms grey and darken it too. clouds: clear leaves it bare",
                 system: "skymesh (the engine's built-in SkyMesh default) | eidoverse (detailed volumetric sky from optional -extras)", colors: "tints {star? (or sun), cloud?, sky?, fog?, shield?}, each [r, g, b] 0..1 (SWEEP-3 S1, main's)",
                 audio: "plays the asset library's weather sounds (rain, thunder) when this server has them; silent otherwise (main's sky.audio; read when the sky is built)" },
               help: "on @world: the sky and its clock {hours, rate, tz? (present: the wall clock of that zone governs), clouds, weather, weatherIntensity, transition (s), azimuth (rad), ambient, sun, fill (× this renderer's own sky lights), forecast?, color? (0xRRGGBB, or a gradient from the horizon at 0 to straight up at 1: {stops: [{at: 0, color: 0xff7ab8}, {at: 1, color: 0x4a2a8a}], blend: 'linear', space: 'oklab'}; clouds, sun and stars are drawn on it, and night darkens it), system? (skymesh: built-in SkyMesh | eidoverse: optional -extras detailed sky), colors? {star, cloud, sky, fog, shield} ([r, g, b] tints), audio? (plays the asset library's weather sounds when this server has them, silent otherwise; absent: off)}. rate: 0 pins the rated clock (a tz overrides it: remove tz to pin). ts, override and forecast.epoch are stamped by the sky and weather acts; the sky act also takes clock: 'real' (stored as tz) and weatherSeconds (stored as transition). Exposure and fog are environment's" },
  // Godot's Environment (scene/resources/environment.h) without its Background and Sky: what is done to light, whatever lit
  // it (tone curve and exposure, light that is not the sky's, fog, and the screen passes). The sky's
  // own clock, weather, dome and lights stay `sky`. Field names are Godot's properties, camelCased, flat so each is
  // range-checked. Absent = as before, so the same component can later sit on a zone thing as a local override (as
  // `water` does), with no blending yet. Not three.js's `scene.environment`: that is the sky's image-based light, baked
  // by the sky (sky.js bakeEnv) and still the sky's. Not the first protocol's `environment` bag either (floor, spawn,
  // bounds, sky, particles: tools/import-v1 takes it apart). The renderer applies these after the sky's own per-frame
  // update, which rewrites the hemisphere light (client/lib/sky/sky.js updateSky). Viewer settings stay a cost dial.
  // With no sky (the construct) it tunes the scene at rest (sky.js applyWorldEnvironment; Godot reads it whatever the background).
  environment: { perceived: true, on: "world", looks: ["ambientLightColor", "ambientLightEnergy", "fogLightColor", "fogDensity", "glowIntensity", "tonemapExposure"], fields: { tonemapMode: "string", tonemapExposure: "number", fogDensity: "number", fogLightColor: "int", fogHeight: "number", fogHeightDensity: "number", ambientLightColor: "int", ambientLightEnergy: "number", ambientLightSkyContribution: "number",
                 glowEnabled: "bool", glowIntensity: "number", glowStrength: "number", glowBloom: "number", glowBlendMode: "string", glowHdrThreshold: "number", glowHdrScale: "number", glowHdrLuminanceCap: "number",
                 autoExposureEnabled: "bool", autoExposureScale: "number", autoExposureSpeed: "number", autoExposureMinLuma: "number", autoExposureMaxLuma: "number",
                 ssaoEnabled: "bool", ssaoRadius: "number", ssaoIntensity: "number", ssaoPower: "number",
                 ssilEnabled: "bool", ssilRadius: "number", ssilIntensity: "number", ssilNormalRejection: "number",
                 adjustmentEnabled: "bool", adjustmentBrightness: "number", adjustmentContrast: "number", adjustmentSaturation: "number" },
               enums: { tonemapMode: ["linear", "reinhard", "aces", "agx", "neutral"], glowBlendMode: ["additive", "screen"] },
               reservedFields: ["tonemapWhite", "glowLevels", "glowMix", "glowMap", "glowMapStrength", "glowNormalized", "ssaoDetail", "ssaoHorizon", "ssaoSharpness", "ssaoLightAffect", "ssaoAoChannelAffect", "ssilSharpness", "fogMode", "ssrEnabled", "ssrMaxSteps", "ssrFadeIn", "ssrFadeOut", "ssrDepthTolerance",
                 "adjustmentColorCorrection"],
               ranges: { tonemapExposure: { min: 0, max: 16 }, fogDensity: { min: 0, max: 1 }, fogLightColor: { min: 0, max: 0xffffff }, fogHeight: { min: -10000, max: 10000 }, fogHeightDensity: { min: -16, max: 16 }, ambientLightColor: { min: 0, max: 0xffffff }, ambientLightEnergy: { min: 0, max: 16 }, ambientLightSkyContribution: { min: 0, max: 1 },
                 glowIntensity: { min: 0, max: 8 }, glowStrength: { min: 0, max: 2 }, glowBloom: { min: 0, max: 1 }, glowHdrThreshold: { min: 0, max: 4 }, glowHdrScale: { min: 0, max: 4 }, glowHdrLuminanceCap: { min: 0, max: 256 },
                 autoExposureScale: { min: 0.01, max: 64 }, autoExposureSpeed: { min: 0.01, max: 64 }, autoExposureMinLuma: { min: 0, max: 16 }, autoExposureMaxLuma: { min: 0, max: 16 },
                 ssaoRadius: { min: 0.01, max: 16 }, ssaoIntensity: { min: 0, max: 16 }, ssaoPower: { min: 0.01, max: 16 },
                 ssilRadius: { min: 0.01, max: 16 }, ssilIntensity: { min: 0, max: 16 }, ssilNormalRejection: { min: 0, max: 1 },
                 adjustmentBrightness: { min: 0, max: 4 }, adjustmentContrast: { min: 0, max: 4 }, adjustmentSaturation: { min: 0, max: 4 } },
               units: { tonemapExposure: "×", adjustmentBrightness: "×", adjustmentContrast: "×", adjustmentSaturation: "×", fogDensity: "1/m", fogHeight: "m", fogHeightDensity: "1/m", ssaoRadius: "m", ssilRadius: "m" },
               absentMeans: { tonemapMode: "aces: three's ACES Filmic, the curve every world had before the field (Godot's own default is linear). A new world stores neutral when it is founded; a fork keeps what its parent stores", tonemapExposure: "1: the picture as the sky lights it", fogDensity: "0.018: the fog every world had before the field",
                 fogLightColor: "the sky's own fog colour, which follows its hour and weather, as every world had (Godot's default is a fixed grey-blue)", fogHeight: "0 (Godot's default)", fogHeightDensity: "0: no layer (Godot's default)",
                 ambientLightColor: "under a sky, black (Godot's default). With no sky, the scene's own plain sun and sky light light the world, the look every world had", ambientLightEnergy: "1 (Godot's default)",
                 ambientLightSkyContribution: "1: all the ambient light is the sky's, the look every world had",
                 glowEnabled: "false: no glow, the look every world had (Godot's default)", glowIntensity: "0.3 (Godot's latest default; 4.4 had 0.8)", glowStrength: "1 (Godot's default)", glowBloom: "0: only what is above the threshold glows (Godot's default)",
                 glowBlendMode: "screen (Godot's latest default; 4.4 had softlight)", glowHdrThreshold: "1 (Godot's default)", glowHdrScale: "2 (Godot's default)", glowHdrLuminanceCap: "12 (Godot's default)",
                 autoExposureEnabled: "false: the exposure is fixed at tonemapExposure × the sky's, the look every world had (Godot's default)", autoExposureScale: "0.4 (Godot 3's default)", autoExposureSpeed: "0.5 (Godot 3's default)",
                 autoExposureMinLuma: "0.16, so a dark view is brightened at most 2.5 times. Godot 3 uses 0.05, which brightens up to 8 times. A world may lower the value to allow more", autoExposureMaxLuma: "8 (Godot 3's default)",
                 ssaoEnabled: "false: no ambient occlusion, the look every world had (Godot's default)", ssaoRadius: "1 m (Godot's default)", ssaoIntensity: "2 (Godot's default)", ssaoPower: "1.5 (Godot's default)",
                 ssilEnabled: "false: no screen-space bounce light, the look every world had (Godot's default)", ssilRadius: "5 m (Godot's default)", ssilIntensity: "1 (Godot's default)", ssilNormalRejection: "1 (Godot's default)",
                 adjustmentEnabled: "false: the picture as the tone curve leaves it, the look every world had (Godot's default)", adjustmentBrightness: "1: no change (Godot's default)", adjustmentContrast: "1: no change (Godot's default)", adjustmentSaturation: "1: no change (Godot's default)" },
               docs: { tonemapMode: "the tone curve, how the lit picture is brought into what a screen shows (Godot tonemap_mode, three's renderer.toneMapping): linear (exposure, then a clamp: bright colours clip) | reinhard (three's, color / (1 + color): Godot's Reinhard with an infinite white) | aces (three's ACES Filmic fit; Godot's ACES scales its input by 1.8 and divides by the curve at white, three's by 1 / 0.6, so the same scene is darker here) | agx (three's AgX, which keeps hue as colours brighten) | neutral (Khronos PBR Neutral: authored colours kept until highlights; not one of Godot's, Filament's PBRNeutral). Each is three's curve, not Godot's number for number. Godot's filmic (Hable) is not offered: three has none",
                 tonemapExposure: "× the picture's brightness before the tone curve (tonemapMode: three's curves, which are not Godot's, so the same number need not give Godot's picture): 2 is one stop brighter, 0.5 one darker (Godot tonemap_exposure)",
                 fogDensity: "how thick the fog is, per metre: at depth d from the camera the share of the view lost to fog is 1 − exp(−(fogDensity × d)²) (three's FogExp2; Godot's exponential fog has no square). 0: no fog (Godot fog_density)",
                 fogLightColor: "the fog's colour, 0xRRGGBB (sRGB, as every colour here; Godot fog_light_color): of the distance fog and of the layer. It is drawn as set at every hour, as Godot's is, so with a turning day choose one that suits the night too. Set null (with merge: true) to follow the sky again",
                 fogHeight: "the height of the top of the fog layer, metres (Godot fog_height). It does nothing until fogHeightDensity is set",
                 fogHeightDensity: "how thick the layer is, per metre, −16..16 (Godot fog_height_density): even fog below fogHeight, or above it when negative. The share of the view lost is 1 − exp(−density × the metres of the view that lie in the layer), so looking straight down on it is Godot's number, and standing in it what is near stays clear (Godot reads only the height of the thing seen, which fogs your own hands as much as the far bank). The layer also covers the sky towards the horizon; fogDensity never touches the sky. 0.02 a light mist, 0.1 thick, 0.5 a solid floor of cloud",
                 ambientLightColor: "the colour of the light that is not the sky's, 0xRRGGBB (sRGB, as every colour here; Godot ambient_light_color). With no sky, a stored colour gives all the ambient, whatever the sky's share (Godot's AMBIENT_SOURCE_COLOR), and the scene's own plain sun and sky light are off. Set 0x000000, or energy 0, for dark; unset it (null, with merge: true) and a world with no sky is back to the plain lights",
                 ambientLightEnergy: "how bright that colour is, 0..16; not a physical unit; the same brightness as Godot's for the same number (Godot ambient_light_energy)",
                 ambientLightSkyContribution: "the sky's share of the ambient light, 0..1: the ambient is mix(ambientLightColor × ambientLightEnergy, the sky's ambient, this), Godot's maths. The sky's ambient is its hemisphere light and the diffuse part of its image light (three's scene.environment), as Godot's mix takes the sky's radiance map at full roughness; its reflections are not ambient and are not scaled, nor are its sun and bounce. 1: all the sky's (the colour adds nothing); 0: the colour alone (an interior). With no sky it is read only while no colour is stored, as the share kept of the scene's plain sky light (Godot ambient_light_sky_contribution)",
                 glowEnabled: "whether what is brighter than white glows round its edges (Godot glow_enabled). Each viewer may turn glow down or off for themselves; a headset draws none yet",
                 glowIntensity: "how bright the glow is, 0..8 (Godot glow_intensity, latest default 0.3). The levels it gathers are Godot latest's fixed weights (levels 2, 3, 4 at 0.8, 0.4, 0.1)",
                 glowStrength: "0..2, multiplied in at every level of the blur (Godot glow_strength): above 1 the wider levels count for more, so the glow reaches further",
                 glowBloom: "0..1: a share of everything, however dark, that glows as well (Godot glow_bloom)",
                 glowBlendMode: "how the glow is laid over the picture, before the tone curve (Godot glow_blend_mode): additive (added) | screen (brightens, never past the curve's white: Godot's latest default; unlike Godot's, it never darkens a colour already brighter than white)",
                 glowHdrThreshold: "the brightness, after exposure, where glow starts, 0..4 (Godot glow_hdr_threshold): the brightest channel is compared, not luminance",
                 glowHdrScale: "how far above the threshold glow reaches full strength, 0..4 (Godot glow_hdr_scale): feedback = smoothstep(threshold, threshold + scale, brightest channel)",
                 glowHdrLuminanceCap: "the most any channel can feed the glow, after exposure, 0..256 (Godot glow_hdr_luminance_cap): one tiny very bright highlight cannot light a halo many times its size. Godot's glow on three's BloomNode: the levels, threshold, scale, cap, bloom and blend are Godot's maths; the blur kernels are three's (wider gaussians per level than Godot's 9 taps), and Godot's firefly weighting is not done",
                 autoExposureEnabled: "whether the exposure adapts to what the viewer looks at, as an eye does (Godot 3 auto_exposure_enabled): exposure × autoExposureScale / the average brightness of the view, eased at autoExposureSpeed. The average is a log average (exp2 of the mean of log2), each pixel held to autoExposureMinLuma..autoExposureMaxLuma first, where Godot takes a plain mean: a bright sky would otherwise turn the ground under it black. It multiplies with tonemapExposure × the sky's, and glow's threshold is on the result, so it moves what glows. Each viewer's own: one value per viewer's head, both eyes alike; a mirror or a screen keeps its own; never stored or sent. A still or a view's first frame takes the settled value at once. A viewer may turn it off, and a client may skip it (a headset and the low quality tier do), so a world must look right without it, at tonemapExposure × the sky's",
                 autoExposureScale: "the brightness the view is brought to, 0.01..64 (Godot 3 auto_exposure_scale): the exposure is this / the view's average brightness, so 0.4 brings an average view to 0.4 before the tone curve; higher is brighter overall",
                 autoExposureSpeed: "how fast the exposure follows a change, 0.01..64 (Godot 3 auto_exposure_speed): each second the measured brightness closes 1 − exp(−speed) of the way, in brightness, not stops (0.5: about 40% a second). Godot steps speed × seconds; the same for small steps, but this never overshoots",
                 autoExposureMinLuma: "the darkest average the exposure adapts to, 0..16 (Godot 3 auto_exposure_min_luma): a view darker than this is not brightened further, so the most it is brightened is autoExposureScale / this. Brightness is the brightest channel of the scene's colour before exposure, log-averaged over the whole view, each pixel held to this and autoExposureMaxLuma first (Godot takes a plain mean; Unreal and Unity a log average)",
                 ssaoEnabled: "screen-space ambient occlusion: the soft darkening where surfaces meet, in corners and creases and under things (Godot ssao_enabled). Only the ambient light is occluded (the sky's light from all round, its image light, the environment's ambientLight*), never the sun's or a lamp's direct light or their shadows: Godot's ssao_light_affect 0, its default. Surfaces that draw unlit and see-through ones are left alone; an alpha-tested cutout (leaves, lace) occludes nothing. Drawn as three's GTAO, its obscurance halved, then Godot's mapping (below): the halving is a calibration inferred from Godot's ASSAO (which counts about half of a true visibility loss) so Godot's numbers give about Godot's look; it has not been checked against a Godot render. A viewer may turn it down or off and a client may skip it (a headset and the low quality tier do), so a world must look right without it",
                 ssaoRadius: "how far apart surfaces can be and still occlude each other, in metres, 0.01..16 (Godot ssao_radius): larger reaches further and costs no more here, but softens contact",
                 ssaoIntensity: "how dark the occlusion is, 0..16 (Godot ssao_intensity): Godot's visibility = pow(clamp(1 − min(intensity × obscurance, 0.98), 0, 1), power), obscurance half the share of the sky a point cannot see (the calibration above). 0 draws none",
                 ssaoPower: "how the darkening falls off, 0.01..16 (Godot ssao_power): the exponent above; higher darkens deep creases more than shallow ones",
                 ssilEnabled: "screen-space indirect light: one bounce of the light already on screen, so a sunlit floor tints the wall beside it and a lamp's pool lights what is near it (Godot ssil_enabled). Only what the view holds can bounce (light from off screen or from behind something does not), and only within ssilRadius; it adds to the ambient light of lit surfaces (occluded by the SSAO when that is on), never to unlit ones. Drawn as three's SSGI from this frame (Godot reads the last one), denoised in space, not in time. A viewer may turn it down or off and a client may skip it (a headset and the lower quality tiers do), so a world must look right without it",
                 ssilRadius: "how far light bounces, in metres, 0.01..16 (Godot ssil_radius): further reaches more and costs no more here, but grows noisier",
                 ssilIntensity: "how bright the bounce is, 0..16 (Godot ssil_intensity): 1 is a white surface's one bounce, physically; more is a stylised boost. 0 draws none",
                 ssilNormalRejection: "how much a surface facing away from a point lights it, 0..1 (Godot ssil_normal_rejection): 1 none (no light leaking from a lit face's back), 0 as much as a facing one (an emissive panel turned away still lights the room)",
                 adjustmentEnabled: "whether the three below are applied, to the finished picture after the tone curve (Godot adjustment_enabled); with it false they are kept and change nothing. Seen in a headset too. A viewer who turns post effects off sees the picture without them, so nothing should be readable only with them",
                 adjustmentBrightness: "× the finished picture's light, 0..4 (Godot adjustment_brightness): below 1 for a dimmed look. To make a scene brighter tonemapExposure is better: it comes before the curve, so bright colours keep their shape",
                 adjustmentContrast: "how far apart dark and bright are, 0..4 (Godot adjustment_contrast): each colour's distance from middle grey × this; small steps, 1.1 already shows. 0 is flat grey",
                 adjustmentSaturation: "how strong the colours are, 0..4 (Godot adjustment_saturation): 0 is black and white, 2 garish",
                 autoExposureMaxLuma: "the brightest average the exposure adapts to, 0..16 (Godot 3 auto_exposure_max_luma): a view brighter than this is not darkened further, so the most it is darkened is autoExposureScale / this. A pixel brighter than this counts as this in the average. If it is below autoExposureMinLuma the two are taken in order" },
               help: "on @world: the world's look, whatever lights it, the construct (no sky) included (Godot's Environment) {tonemapMode? (linear | reinhard | aces | agx | neutral: the tone curve, three's; absent aces), tonemapExposure? (× before the tone curve; absent 1), glowEnabled? (absent false) with glowIntensity?, glowStrength?, glowBloom?, glowBlendMode? (additive | screen), glowHdrThreshold?, glowHdrScale?, glowHdrLuminanceCap? (Godot's glow, latest defaults), autoExposureEnabled? (absent false) with autoExposureScale?, autoExposureSpeed?, autoExposureMinLuma?, autoExposureMaxLuma? (Godot 3's auto exposure: × scale / the view's log-average brightness, not Godot's plain mean, so a bright sky doesn't black out the ground; clamped to [min, max] luma and eased at speed; each viewer's own, never stored; a viewer or a client may skip it, so worlds must look right without it), ssaoEnabled? (absent false) with ssaoRadius? (m; absent 1), ssaoIntensity? (absent 2), ssaoPower? (absent 1.5) (Godot's SSAO: only the ambient light is occluded; a viewer or a client may skip it), ssilEnabled? (absent false) with ssilRadius? (m; absent 5), ssilIntensity? (absent 1), ssilNormalRejection? (absent 1) (Godot's SSIL: one bounce of what is on screen; a viewer or a client may skip it), adjustmentEnabled? (absent false) with adjustmentBrightness?, adjustmentContrast?, adjustmentSaturation? (× , each absent 1; Godot's, on the finished picture), fogDensity? (1/m; absent 0.018), fogLightColor? (0xRRGGBB; absent: the sky's own, which follows the hour), fogHeightDensity? (1/m; absent 0) with fogHeight? (m; absent 0) (a layer of fog below that height), ambientLightColor? (0xRRGGBB; absent black; with no sky a stored colour is all the ambient and puts out the scene's own plain lights), ambientLightEnergy? (0..16; absent 1), ambientLightSkyContribution? (0..1, the sky's share of the ambient; absent 1: all the sky's, so under a sky a colour does nothing until this is below 1)}. The sky's own sun, fill and ambient strengths are sky's. Reserved for the tone curve's white, glow's levels, mix and map, Godot's other SSAO and SSIL dials, its screen-space reflections, its other fog law and adjustments: tonemapWhite, glowLevels, glowMix, glowMap, glowMapStrength, glowNormalized, ssaoDetail, ssaoHorizon, ssaoSharpness, ssaoLightAffect, ssaoAoChannelAffect, ssilSharpness, fogMode, ssrEnabled, adjustmentBrightness, adjustmentContrast, adjustmentSaturation" },
  grass:     { perceived: true, on: "world", fields: { species: "string", width: "number", depth: "number", size: "number", center: "array", height: "number", density: "number", wind: "number", color: "any", seed: "int", preset: "string", rows: "object", corn: "object", heading: "number", strokes: "array", recipe: "int" },
               dropped: { bladeHeight: "the flora spelling is height (a write of the old knobs is taken and mapped)", spacing: "the flora spelling is density", perCell: "the flora spelling is density", colorTip: "the flora spelling is color (a multiplier)" },
               ranges: { width: { gt: 0, max: 1000 }, depth: { gt: 0, max: 1000 }, size: { gt: 0, max: 1000 }, height: { gt: 0, max: 10 }, density: { min: 0, max: 4 }, wind: { min: 0, max: 10 }, strokes: { maxItems: 16 }, recipe: { min: 1, max: 1 } },
               units: { width: "m", depth: "m", size: "m", height: "m", heading: "rad" },
               absentMeans: { size: "24 m when width and depth aren't given either (a preset's: 80 m wide and 70 m deep)", species: "grass", width: "size, else 24 m (a preset's: 80 m)", depth: "size, else 24 m (a preset's: 70 m)", center: "[0, 0]", height: "the species' own", density: "1", wind: "1", color: "the species' own", seed: "7",
                 strokes: "one stroke: the value itself (a species' own composition, corn's and sunflower's rows, still applies)", preset: "no preset: the value's own strokes, else one stroke", heading: "-0.6 rad for sunflowers (they face one way together)", recipe: "1: frozen initial geometry" },
               docs: { species: "what grows (a flora def: grass, corn, sunflower, galleta_dry…)", width: "the field's width, metres", depth: "the field's depth, metres", size: "width and depth when they aren't given, metres", center: "[x, z] of the field's middle, metres", height: "plant height, metres", density: "how thickly it grows (0..4)", wind: "how much it sways (×)", color: "a palette name (defs/flora/_colors.json) or a multiplier [r, g, b]", seed: "the planting's random seed",
                 rows: "a crop's rows {spacing, plant, stride?, phase?}", corn: "corn's own knobs {peel?, peelChance?}", heading: "the way sunflowers face, radians", preset: "a named planting (defs/flora/_presets.json: mojave, …), stored by its name and composed into strokes by the reader; an unknown name is refused", strokes: "the plantings this field is made of: [{species, width, depth, center, seed, density, variant?, footprint?}] (they win over a preset)", recipe: "geometry recipe version (1; absent = 1, frozen for good)" },
               help: "a grass or crop field {species, width, depth (or size), center, height, density, wind, color, seed} or {width, depth, seed, strokes: […]}; a preset ({preset: 'mojave'}) is stored by its name and composed by the reader, and the first protocol's knobs (bladeHeight, spacing, perCell, colorTip) are taken and stored in this spelling" },
  structure: { perceived: true, sim: "client/lib/realize/structure.js:251 (walls and floors collide: fitStructureBoxes)", frame: { "": "it is a building" }, on: "thing", fields: { tile: "number", wallH: "number", wallT: "number", slabT: "number", labels: "object", levels: "array", recipe: "int" },
    defaults: { tile: 1, wallH: 2.8, wallT: 0.15 }, units: { tile: "m", wallH: "m", wallT: "m", slabT: "m" },
    ranges: { tile: { gt: 0, max: 100 }, wallH: { gt: 0, max: 100 }, wallT: { gt: 0, max: 10 }, slabT: { gt: 0, max: 10 }, recipe: { min: 1, max: 1 } },
    absentMeans: { slabT: "0.10 m (structure.js GRID_DEFAULTS; never written by the editor)", recipe: "1: frozen initial geometry" },
    nested: { levels: "[{y (m), tiles: [[x int, z int, mat?, half?: A|B]], walls: [[axis 0..3, x int, z int, mat?]], apertures: [[axis 0..3, x int, z int, kind]]}]", labels: "{<cellKey>: string}" },
    nestedEnums: { "levels[].apertures[][3]": ["door", "window", "arch"], "levels[].walls[][0]": [0, 1, 2, 3], "levels[].apertures[][0]": [0, 1, 2, 3], "levels[].tiles[][3]": ["A", "B"] },
    docs: { tile: "metres a cell", wallH: "wall height, floor to floor, metres", wallT: "wall thickness, metres", slabT: "floor slab thickness, metres (it sits on the level's y; the walk surface is its top)", labels: "room names by cell", levels: "the storeys: tiles, walls on cell edges, apertures (door, window, arch) in walls", recipe: "geometry recipe version (1; absent = 1, frozen for good)" },
    help: "a built structure's plan (The Sims' grid: walls on cell edges) {tile (m, default 1), wallH (m, default 2.8), wallT (m, default 0.15), slabT? (m; absent 0.10), levels: [{y, tiles: [[x, z, mat?, half?]], walls: [[axis 0..3, x, z, mat?]], apertures: [[axis, x, z, door|window|arch]]}], labels: {<cell>: name}}" },
  particles: { perceived: true, on: "thing", looks: ["playing", "scale", "params.*"], play: ["playing", "scale"], fields: { effect: "string", part: "string", seed: "number", playing: "bool", scale: "number", t0: "number", params: "object" },
               defaults: { playing: true, scale: 1 }, required: ["effect"],
               dropped: { at: "a component never offsets itself (PROTOCOL §9.2): put an offset emitter on a child entity (parent {to}, transform {pos}). The authority refuses writes of at; an already-stored at is still drawn, and the translator lifts offset emitters to child entities" },
               ranges: { scale: { min: 0.01, max: 100 }, part: { maxLen: 64 }, effect: { maxLen: 80 } },
               units: { scale: "×", t0: "ms" },
               docs: { effect: "an Essentials name (fire, sparks, embers, smoke, dust, snow, magic, stars, muzzle), stored as written, or the content address sha256:<64 hex> of a document uploaded here (an Essential's eido:sha256/… address stored before 10-17 still reads as that Essential)", part: "a node of its model it emits from", seed: "the random seed; absent: derived from its id",
                 playing: "off: no new particles; the living finish", scale: "every length in the effect (positions, sizes, speeds, accelerations) × this, on top of the thing's own transform scale; 0.01..100", t0: "synced start instant (epoch ms on the authority's clock) so every viewer fires a burst together", params: "the effect's own knobs {<name>: value}" },
               absentMeans: {
                 part: "it emits from the thing itself, not one node of its model",
                 seed: "derived from its id and its effect's name (hashSeed(`${id}:${name}`))",
                 playing: "playing: it emits (the component's presence was its state)",
                 scale: "1: the effect at its own size",
                 t0: "no synced burst start instant: plays continuously from viewer join (what every emitter did before this field)",
                 params: "none: the effect's own defaults" },
               help: "it emits particles at its entity's transform (place an offset emitter on a child entity): {effect (an Essentials name, fire, sparks, embers, smoke, dust, snow, magic, stars, muzzle, or a document of your own by its address: upload {effect: {…}} stores one, sha256:<64 hex>), part? (a node of its model it emits from), seed? (absent: derived from its id), playing? (false: no new particles; the living finish), scale? (0.01..100: every length in the effect × this, on top of the thing's own scale), params? {<name>: value} (the effect's own knobs, schema {component: 'particles'} and the inspector list them; every Essential takes count, size, opacity, speed, lifetime, area, texture, quality)}. An effect document is emitters of modules: spawn, shape, velocity, forces, rotation, size, color, collision (meets the world's surfaces), sub (a list: another emitter starts where it hits), render (spec in shared/particle-effects.js: angles in radians, gravity world-down, every other vector in the emitter's frame; a trial format, expected to grow)" },
  "imported-behavior": { on: "world", keyed: true, key: "instance", fields: { src: "string", attach: "ref", caps: "object", knobs: "object", author: "string", ts: "number", state: "object" }, docs: { src: "the old script's source, as the translation carried it", attach: "the thing it was bound to", caps: "the capabilities it was granted", knobs: "its settings", author: "who wrote it, as the old world recorded", ts: "when it was bound (epoch ms)", state: "its saved state" }, help: "keyed by name: an imported world's old runtime-script binding, carried from translation (scripts are script:<name>)" },
  assets:    { on: "world", keyed: true, key: "instance", fields: { name: "string", path: "string" }, docs: { name: "the asset's display name", path: "its library path" }, help: "on @world, keyed: one of the world's assets (a model added here)" },
  imported:  { keyed: true, key: "instance", help: "keyed: a field an imported world's translation had no mapping for, carried as it was" },
  "imported-roles": { on: "world", keyed: true, key: "instance", help: "on @world, keyed by identity: an imported grant this protocol has no rung for (spectator or none: nothing below the basic role), carried as it was; the person holds the world's newcomer role" },
  "imported-bans": { on: "world", keyed: true, key: "instance", help: "on @world, keyed by identity: a ban an imported world carried, as it was (live bans are the moderator log's)" },
  roles:     { perceived: true, status: "trial-kernel", on: "world", keyed: true, key: "instance", fields: { role: "string", can: "object", note: "string", until: "int" },
    vocab: { rank: { ...RANK }, builtin: [...BUILTIN_IDS], permissions: [...PERMISSION_NAMES], customId: CUSTOM_ID.source, reserved: [...RESERVED_IDS].sort() },
    absentMeans: { until: "the grant has no end: it stands until someone with the right changes or removes it (every role written before 10-17)" }, docs: { role: "the role this person holds: a built-in (basic, builder, moderator, owner) or one the world defines", can: "{<permission>: true|false}: exceptions on top of the role, for this person", note: "a note on the grant (≤ 80)", until: "when the grant ends, epoch ms; never on owner" }, help: "on @world, keyed by identity: {role: basic|builder|moderator|owner|<a custom role>, can?: {<permission>: true|false} (exceptions on top of the role), note? (≤ 80), until? (epoch ms: when the grant ends; the authority ends it then, warning the holder 5 min before; never on owner)}. A grantRoles holder may give roles ranked below their own, with only permissions they hold" },
  "default-role": { perceived: true, on: "world", fields: { role: "string", can: "object", guests: "string" }, docs: { role: "the newcomer role: what anyone without their own grant holds; never owner", can: "{<permission>: true|false} on top of that role, for everyone holding it this way (not guests)", guests: "the role people without an account start as; never above role" }, help: "on @world (owner): the NEWCOMER role: what anyone without roles:<id> holds (absent = basic; a newly founded world starts with builder): any role but owner; can? {<permission>: true|false} on top of that role for everyone who holds it this way (not guests); guests (people without an account) get guests (default basic), never above role" },
  "role-defs": { perceived: true, on: "world",
    // what an absent permission reads as, frozen (PROTOCOL §7 "Permissions"); owner holds every permission, so isn't listed
    vocab: { sets: Object.fromEntries(BUILTIN_IDS.filter((id) => id !== "owner").map((id) => [id, PERMISSION_NAMES.filter((k) => BUILTIN[id].can[k])])), needs: Object.fromEntries(PERMISSION_NAMES.map((k) => [k, [...PERMISSIONS[k].needs]])), parents: { ...PARENT } },
    help: `on @world (owner): {<role id>: {name, rank (custom: 1–254, unique), can: {<permission>: true|false}, note?}}. Built-ins basic, builder, moderator may be renamed and their permissions edited (rank fixed). A permission their can leaves out keeps the built-in value, which never changes. Owner holds every permission and isn't listed. Permissions: ${PERMISSION_NAMES.join(", ")}` },
  access:    { perceived: true, status: "trial-kernel", on: "world", fields: { join: "string", watch: "string", max: "int", soft: "int", minAccountDays: "int" }, enums: { join: ["anyone", "signed-in", "listed"], watch: ["anyone"] },
    absentMeans: { watch: "watching follows join: whoever join turns away can't watch either, and a world that admits only people listed is invisible to everyone else (what every access before 10-17 meant)" }, ranges: { max: { min: 1, max: 200 }, soft: { min: 1, max: 200 }, minAccountDays: { min: 0, max: 365 } }, docs: { join: "who may come in: anyone, signed-in, or listed (people the world has granted a role, unexpired)", watch: "anyone: whoever join turns away may still watch, with no body", max: "most bodies at once (1–200)", soft: "the recommended capacity (≤ max)", minAccountDays: "an account must be at least this many days old to come in (0–365; 0 is off)" }, help: "on @world (owner): who may come in {join: anyone|signed-in|listed (only people the world has granted a role, unexpired), watch? (anyone: whoever join turns away may still watch, with no body), max? (1–200 at once), soft? (≤ max: the recommended capacity), minAccountDays? (0–365: a person's account must be at least this many days old; a guest is then refused, an enrolled agent is exempt; 0 or absent = off)}. If a world turns you away, you can't see it. You can only watch it if its watch setting allows that. For example, guests can't see a world that is only for people who are signed in. A person is listed when the world holds a roles:<id> entry for that person. Listed owners and listed holders of a moderation power pass the join rule, the account age rule and the capacity limit. A ban still stops them" },
  about:     { perceived: true, on: "world", fields: { name: "string", text: "string" }, ranges: { name: { maxLen: 80 }, text: { maxLen: 2000 } }, docs: { name: "the world's name, ≤ 80 characters", text: "its blurb, ≤ 2000 characters" }, help: "on @world: the world's name (≤ 80) and blurb (≤ 2000)" },
  "trusted-components": { on: "world", fields: { components: "array" }, ranges: { components: { maxItems: 64 } }, docs: { components: "the namespaced draft component names trusted in this world (≤ 64, each once)" }, help: "on @world (owner): {components: [<namespaced draft names>]} — the draft COMPONENTS used and trusted in this world (never a list of people; was `trusted` before release) (a blue chip in the Inspector, offered in the main Add Component list); never a bare name (that is the engine's or nothing); ≤ 64, each once. Trust ≠ engine understanding: the authority doesn't read them" },
  // Where a world's settings live, and which wins: Manage world, then the World entity, then zone things.
  //   Manage world holds what a world shouldn't lose by mistake (bounds, spawn, roles, access, capacity). It has no delete.
  //   The World entity holds the defaults, which can be edited and removed (sky, environment, terrain, sound, gravity).
  //   A zone thing overrides, inside its zone, only the fields it sets.
  // To place a new component, ask whether a world breaks without it.
  bounds:    { perceived: true, on: "world", fields: { min: "vec3", max: "vec3" }, required: ["min", "max"], units: { min: "m", max: "m" }, docs: { min: "the box's low corner [x, y, z], world metres", max: "its high corner [x, y, z], world metres" },
               help: "on @world: the box the world lives in, {min: [x, y, z], max: [x, y, z]} in world metres, min < max on every axis. Absent (no bounds component), anywhere is in the world" },
  spawn:     { perceived: true, on: "world", fields: { pos: "vec3", radius: "number", yaw: "number" }, required: ["pos"], units: { pos: "m", radius: "m", yaw: "rad" }, ranges: { radius: { min: 0, max: 100 }, yaw: { min: -YAW_LIMIT, max: YAW_LIMIT } },
               absentMeans: { radius: "2 m", yaw: "0: facing the world's +z" }, docs: { pos: "where participants arrive, [x, y, z] world metres", radius: "an arrival must lie within this many metres of pos (the client chooses where inside)", yaw: "which way an arrival faces, radians about +y (0: the world's +z)" },
               help: "on @world: where participants arrive {pos: [x, y, z], radius? (m, 0..100; absent, 2 m): an arrival must lie within radius of pos, yaw? (rad: which way they face; absent 0, the world's +z)}. More arrival places are things with spawn-point" },
  "spawn-point": { perceived: true, on: "thing", fields: { title: "string", team: "string", group: "string", radius: "number", priority: "int", who: "any", checkpoint: "bool" },
               ranges: { title: { maxLen: 80 }, team: { maxLen: 80 }, group: { maxLen: 80 }, radius: { min: 0, max: 100 }, priority: { min: -100, max: 100 } },
               units: { radius: "m", priority: "rank" },
               absentMeans: { title: "untitled", team: "any team's", group: "no group", radius: "2 m (MOVER.track.spawnR)", priority: "0", who: "'basic': anyone with basic rank or above", checkpoint: "false: not a checkpoint" },
               docs: { title: "its name, as a menu lists it (≤ 80)", team: "the team that arrives here (≤ 80; OMI_spawn_point team)", group: "a group of spawn points chosen among together (≤ 80; OMI_spawn_point group)", radius: "arrival / checkpoint radius in metres (0..100; absent 2 m)", priority: "selection priority (-100..100, higher wins; absent 0)", who: "who may use this spawn/checkpoint: a role id, {permission}, {roles}, or 'tag:<pattern>' (absent 'basic')", checkpoint: "true: entering radius updates the visitor's live checkpoint target (@person:<id>/checkpoint.id)" },
               help: "a place participants may arrive, on a thing: {title?, team?, group?, radius? m (0..100), priority? (-100..100), who?, checkpoint?: bool} (OMI_spawn_point). They arrive at its origin (within radius, absent 2 m), facing its rotation. With checkpoint: true, entering radius updates the visitor's live respawn/KillZ target" },
  climb:     { perceived: true, sim: "client/lib/player/climb.js:21 (a route the body climbs)", frame: { points: "points" }, on: "thing", fields: { points: "array", reach: "number", speed: "number", face: "vec3", ends: "string" }, required: ["points"],
               enums: { ends: ["both", "start", "end"] },
               ranges: { points: { maxItems: 16 }, reach: { min: 0.3, max: 3 }, speed: { min: 0.3, max: 4 }, face: { min: -1e4, max: 1e4 } },
               units: { points: "m", reach: "m", speed: "m/s" },
               absentMeans: { reach: "1.4 m", speed: "1.3 m/s", face: "along the route's run in the ground plane, from its first point to its last; a route with no run (straight up) faces the thing's own +z", ends: "both: it may be boarded at either end" },
               docs: { points: "2–16 points [x, y, z] in the thing's own frame (metres before its scale), climbed in straight lines between them", reach: "how near an end a body must stand to board it, metres", speed: "how fast a climber moves along it, metres a second in its own frame",
                 face: "which way a climber faces, a direction [x, y, z] in the thing's frame (its ground-plane part is used)", ends: "which ends it may be boarded at: both, start (the first point) or end (the last)" },
               help: "a climb route on a thing (one per thing; a ladder, a rope, a hatch): {points: [[x, y, z], …] (2–16, its own frame), reach? m (0.3..3, absent 1.4: how near an end to board), speed? m/s (0.3..4, absent 1.3), face? [x, y, z] (which way the climber faces; absent, along the route's run, or the thing's +z when it runs straight up), ends?: both|start|end}. Its name is the thing's label. A climber rides it as {host, progress}: a moving host carries them" },
  drive:     { perceived: true, on: "thing", fields: { maxSpeed: "number", turnRate: "number", climbRate: "number", response: "number", throttle: "bool" }, required: ["maxSpeed", "turnRate"],
               ranges: { maxSpeed: { min: 0.1, max: 50 }, turnRate: { min: 0.1, max: 4 }, climbRate: { min: 0, max: 50 }, response: { min: 0.05, max: 10 } },
               units: { maxSpeed: "m/s", turnRate: "rad/s", climbRate: "m/s", response: "s" },
               absentMeans: { climbRate: "0: it holds its height", response: "1/1.5 s (upstream's ease)", throttle: "false: thrust is held, never set" },
               docs: { maxSpeed: "its top speed in the ground plane, m/s (OMI_vehicle_body maxSpeed)", turnRate: "how fast it turns about its up axis, rad/s (ours; Roblox VehicleSeat TurnSpeed)", climbRate: "how fast it rises or sinks, m/s (ours)",
                 response: "how fast its velocity eases to the driver's ask: the time constant, s (ours)", throttle: "true: thrust is a level the driver sets and leaves (OMI_vehicle_body useThrottle)" },
               help: "a hull driven from its helm (a socket child with station {action: 'drive', input: {move: 'drive'}}): {maxSpeed m/s (0.1..50), turnRate rad/s (0.1..4), climbRate? m/s (0..50; absent 0, it holds its height), response? s (0.05..10; absent 1/1.5), throttle?: bool}. Forward is its +Z. The driver's client moves it; the authority checks each step and commits the last accepted pose" },
  terrain:   { perceived: true, on: "world", fields: { kind: "string", seed: "int", size: "number", amplitude: "number", octaves: "int", frequency: "number", flatRadius: "number", flatHeight: "number",
                         segments: "int", layers: "array", features: "array", heightmap: "object", height: "number" },
               defaults: { kind: "noise" },
               when: [{ if: { kind: "noise" }, set: { seed: 1, size: 80, amplitude: 3, octaves: 4, frequency: 2.5, flatRadius: 0, flatHeight: 0 } }, { if: { kind: "flat" }, set: { height: 0 } }],
               enums: { kind: ["noise", "flat"] },
               reservedKinds: { raster: "an imported height raster {blob, w, h, spacing, origin, format: 'i32-mm-le'}: no reader draws or walks it yet" },
               dropped: { water: "water is its own component on @world: set {id: '@world', component: 'water', value: {level, color?, opacity?, kind?, flow?}}" },
               ranges: { size: { gt: 0, max: 4096 }, segments: { min: 2, max: 512 }, octaves: { min: 1, max: 8 }, frequency: { gt: 0, max: 64 },
                         amplitude: { min: -500, max: 500 }, flatRadius: { min: 0, max: 4096 }, features: { maxItems: 64 }, layers: { maxItems: 8 }, height: { min: -10000, max: 10000 } },
               nullable: ["features", "heightmap"],
               absentMeans: { height: "on a flat ground 0 m (written at write); a noise ground has none", features: "no placed shapes: the base alone is the ground", heightmap: "no image: the noise is the base", segments: "the renderer's own mesh resolution (a drawing choice, not part of the height law)", layers: "one plain layer, 0x4a5d33 repeated 16 times across its size",
                 law: "the ground's height over these numbers, then features and heightmap; spec/conformance/laws.json pins heights bit for bit" },
               units: { size: "m", amplitude: "m", flatRadius: "m", flatHeight: "m", height: "m" },
               docs: { kind: "the base's kind: noise, or flat (level ground at height; a raster kind is reserved)", height: "a flat ground's height, metres (kind flat only)", seed: "the noise seed", size: "the ground's size, metres", amplitude: "its relief: how high the ground rises, metres", segments: "samples per side (the drawn mesh's resolution)", flatRadius: "flat within this many metres of the centre", flatHeight: "the height of that flat centre, metres", octaves: "noise octaves (1–8)", frequency: "noise frequency", layers: "its colour layers, at most 8: [{color: 0xRRGGBB (sRGB), repeat: tiles across its size}]", features: "placed shapes over the base, in order (at most 64): {type: hill|ridge|flatten, …} (shared/terrain-shape.js)", heightmap: "an uploaded grayscale grid as the base: {grid: 'store/heightmaps/<hash>.json', min, max} (m)" },
               help: "the ground's base: {kind: 'flat', height (m)} (level everywhere; nothing else), or {kind: 'noise', seed, size, amplitude, octaves, frequency, flatRadius, flatHeight, segments, layers? [{color: 0xRRGGBB, repeat}], features?, heightmap?} (absent numbers are the sim's: seed 1, size 80 m, amplitude 3 m, octaves 4, frequency 2.5, flat radius 0); a raster kind is reserved; water is its own component" },
  water:     { perceived: true, sim: "shared/zone.js:18 (swimming)", looks: ["color", "opacity"], play: ["level"], fields: { level: "number", color: "int", opacity: "number", kind: "string", flow: "array", waves: "array", attenuationColor: "vec3", attenuationDistance: "number", scatterColor: "vec3", density: "number" },
               enums: { kind: ["still", "river", "ocean", "lake", "pool"] },
               ranges: { level: { min: -500, max: 500 }, color: { min: 0, max: 0xffffff }, opacity: { min: 0.1, max: 1 }, waves: { maxItems: 8 }, attenuationColor: { min: 0, max: 1 }, attenuationDistance: { gt: 0, max: 1e4 },
                 scatterColor: { min: 0, max: 1 }, density: { gt: 0, max: 2e4 } },
               units: { level: "m", flow: "m/s", attenuationDistance: "m", density: "kg/m³" },
               absentMeans: { color: "0x1d5a6e", opacity: "0.82", kind: "decided from the ground it fills (shared/water-kind.js)", flow: "still: no current",
                 level: "on @world never (it is required there); on a thing, its zone's top", waves: "a flat surface",
                 attenuationColor: "the reader's own look for its kind (a level by kind; a body σ [0.16, 0.055, 0.025] per metre: shared/water.js waterParams)", attenuationDistance: "the reader's own look for its kind, as attenuationColor",
                 scatterColor: "the reader's own look (a level by kind and daylight; a body [0.015, 0.12, 0.18]: shared/water.js waterParams)", density: "1000 kg/m³ (fresh water)" },
               docs: { level: "its surface height, metres, in its entity's frame (the world's on @world; on a thing, absent: its zone's top)", color: "its colour, 0xRRGGBB (sRGB)", opacity: "0.1..1", kind: "still | river | ocean | lake | pool",
                 flow: "a current, metres a second: [x, z] on @world; on a thing [x, z] or [x, y, z], in its own frame",
                 waves: "up to 8 waves summed on the surface, each {amplitude (m, 0..5), wavelength (m, ≥ 0.1), direction [x, z], phase? (rad)}",
                 attenuationColor: "the colour white light becomes after attenuationDistance of water, linear [r, g, b] 0..1 (KHR_materials_volume; absorption σ = −ln(c) / d per metre)",
                 attenuationDistance: "the distance, metres, at which light has become attenuationColor (KHR_materials_volume)", scatterColor: "the colour the water scatters back, linear [r, g, b] 0..1 (Unity HDRP scatteringColor)",
                 density: "how dense the water is, kg/m³; reserved: nothing reads it yet (swimming and floating don't)" },
               help: "the world's water on @world {level (m), color? 0xRRGGBB, opacity? 0.1..1, kind?: still|river|ocean|lake|pool, flow? [x, z] m/s}, delete it to drain; or a water body on a thing, which needs a sibling zone {shape, size} (a box for now): the same fields, level in the thing's frame (absent: the zone's top), flow [x, y, z] allowed. Both take waves?, attenuationColor? + attenuationDistance?, scatterColor?, density? (kg/m³; reserved: nothing reads it yet); a body inherits nothing from @world's. How fast a body moves in it is a sibling physics-volume {kind: speed, factor}. Where zones overlap the highest priority decides, @world's lowest of all; world-wide water goes on @world" },
  zone:      { sim: "shared/zone.js:19 and :44 (a water body's or a volume's extent)", frame: { "": "its zone is centred on its origin" }, on: "thing", fields: { shape: "string", size: "vec3", radius: "number", height: "number", priority: "int", blend: "number", weight: "number", global: "bool" }, required: ["shape"],
               enums: { shape: ["box", "sphere", "capsule", "cylinder"] },
               ranges: { size: { gt: 0, max: 1e4 }, radius: { gt: 0, max: 1e4 }, height: { gt: 0, max: 1e4 }, priority: { min: -1e6, max: 1e6 }, blend: { min: 0, max: 1e3 }, weight: { min: 0, max: 1 } },
               units: { size: "m", radius: "m", height: "m", blend: "m" },
               absentMeans: { shape: "never absent: a zone names its shape", size: "not a box (a box needs its size)", radius: "not a sphere, capsule or cylinder (each needs a radius)", height: "not a capsule or cylinder (each needs a height)",
                 priority: "0", blend: "0: a hard edge", weight: "1: full strength", global: "false: the zone is its shape" },
               docs: { shape: "box, sphere, capsule or cylinder (OMI_physics_shape's), centred on the thing's origin in its own frame; a capsule or cylinder stands along its y",
                 size: "a box's full size [x, y, z], metres, before the thing's scale", radius: "a sphere's, capsule's or cylinder's radius, metres", height: "a capsule's or cylinder's full height along its y, metres (a capsule's includes its caps)",
                 priority: "which of two overlapping zones' effects wins: the higher (Godot Area3D); a tie goes to the later id", blend: "how far outside its shape a look effect fades out, metres (Unity Volume blend distance); look only, never the medium",
                 weight: "how strongly a look effect applies, 0..1 (Unity Volume weight); look only, never the medium", global: "true: everywhere in the world, its shape unused (Unity Volume global, Unreal unbound)" },
               help: "a volume that effects (water, water-exclusion, physics-volume, gi-volume, reflection-probe, audio-volume) ride on as siblings on the same thing: {shape: box|sphere|capsule|cylinder, size? [x, y, z] m (a box), radius? m (sphere, capsule, cylinder), height? m (capsule, cylinder), priority? int (higher wins; absent 0), blend? m (absent 0), weight? 0..1 (absent 1), global? (true: everywhere)}, centred on the thing's origin" },
  "water-exclusion": { sim: "shared/zone.js:18 (air pockets inside water)", on: "thing", fields: { bodies: "refs" }, ranges: { bodies: { maxItems: 16 } },
               absentMeans: { bodies: "every water body its zone overlaps, @world's level included" },
               docs: { bodies: "the water bodies (things with water, or @world) it keeps out: only those named (name @world to keep the level out), and of them only those at or below its zone's priority (@world's level is lowest of all)" },
               help: "a dry pocket on a thing with a zone {shape: 'box', size}: inside it there is no water from the bodies it names (bodies? [ids]; absent: every body it overlaps) whose zone's priority is at or below its own" },
  "physics-volume": { sim: "shared/zone.js:43 (gravity and speed inside a volume)", on: "thing",
               fields: { kind: "string", factor: "number", modes: "array", affects: "array", speed: "number", jump: "number", gravity: "number", gravityMode: "string", gravityDir: "vec3", alignUp: "bool", launch: "vec3", fly: "bool" },
               enums: { kind: ["speed"], gravityMode: ["down", "dir", "point", "axis"] },
               itemEnums: { affects: ["bodies", "things"] },
               ranges: { factor: { min: 0.05, max: 10 }, speed: { min: 0.05, max: 4 }, jump: { min: 0, max: 4 }, gravity: { min: -4, max: 4 }, affects: { maxItems: 2 } },
               units: { factor: "×", speed: "×", jump: "×", gravity: "×", launch: "m/s" },
               absentMeans: { kind: "optional: widened physics-volume fields (gravity, speed, jump, launch, fly) work without kind", factor: "1: no change (legacy spelling of speed)", speed: "1: no change", jump: "1: normal jump height", modes: "every mode", affects: "['bodies', 'things']: affects both bodies and loose things", gravity: "1: normal gravity", gravityMode: "'down': standard -Y gravity", gravityDir: "[0, -1, 0]: downward direction", alignUp: "false: body stays world-upright", launch: "no launch pad impulse", fly: "unchanged: does not grant or revoke flight" },
               docs: { kind: "legacy field ('speed'): optional when using widened fields",
                 factor: "legacy speed multiplier (0.05..10; translated as speed when speed is absent)",
                 affects: "which channels this volume affects: ['bodies'], ['things'], or ['bodies', 'things'] (default both)",
                 speed: "× a body's own speed inside (0.05..4; absent 1)",
                 jump: "× jump height inside (0..4; 0 disables jumping; absent 1)",
                 modes: "a list of the movement modes that this volume touches: walk, swim, fly and climb, for example ['swim']. These modes are Unreal's per-mode settings. Without a list, the volume touches every mode. For now, only walk and swim change a body's speed. fly and climb are accepted, and nothing slows or boosts them. Main's slow water translates to ['swim']",
                 gravity: "gravity scale (-4..4 × g; 0 = 0-G; > 0 pulls inward on point/axis)",
                 gravityMode: "down (-Y) | dir (along gravityDir) | point (toward volume center) | axis (toward line through center along gravityDir)",
                 gravityDir: "direction/axis vector [x, y, z] in the volume's frame (default [0, -1, 0])",
                 alignUp: "true: aligns body up-axis opposite to local gravity",
                 launch: "launch pad velocity vector [x, y, z] m/s in volume's frame (||v|| <= 60)",
                 fly: "true grants flight inside the volume; false disables flight inside" },
               help: "on a thing with a 4-shape or global zone: {affects?: ['bodies'|'things'], speed?: 0.05..4, jump?: 0..4, modes? (a list of walk | swim | fly | climb, e.g. ['swim']; For now, only walk and swim change a body's speed. fly and climb are accepted; nothing slows or boosts them), gravity?: -4..4, gravityMode?: down|dir|point|axis, gravityDir?: vec3, alignUp?: bool, launch?: vec3 (||v||<=60), fly?: bool}. Legacy {kind: 'speed', factor} still works" },
  // a zone effect: the world's baked diffuse bounce inside it, an irradiance probe volume (three's LightProbeGrid; Godot LightmapGI's
  // probes, Bevy's irradiance volumes, Unity's probe volume); look only
  "gi-volume": { perceived: true, on: "thing", fields: { energy: "number", spacing: "number", bounces: "int", bake: "string" }, grammar: { bake: "sha256" },
               ranges: { energy: { min: 0, max: 16 }, spacing: { min: 0.25, max: 8 }, bounces: { min: 0, max: 2 } }, units: { spacing: "m", energy: "×" },
               absentMeans: { energy: "1: the bounce as baked", spacing: "1.5 m between probes", bounces: "1: light off one surface, then another", bake: "none stored: the room is lit as if it had no volume" },
               docs: { energy: "× the baked bounce light, 0..16 (Godot's word: VoxelGIData.energy and LightmapGI's energy scale their bake)", spacing: "metres between light probes, 0.25..8 (Unity probe spacing): past 1,000 probes they stand wider apart",
                 bounces: "how many times light bounces after the first hit, 0..2 (0: lamp light off the first surface only)",
                 bake: "a stored bake, sha256:<64 hex> of its file (shared/gi-bake.js): made in a browser by whoever may edit the volume, with the Bake GI volume button on its card. Where the room has static lamps (light.bakeMode) it also holds their own light, and names a lightmap for the room's still, flat-faced meshes. When something in the room changes it is out of date, and is shown until somebody bakes again. If the box is resized it is not shown" },
               help: "global illumination for a static room, on a thing with a zone {shape: 'box', size} (not global; the grid stands in the box as its host is turned): {energy? ×, spacing? m, bounces? 0..2, bake? (a stored bake: made by the button on its card)}. The room's lamps (but those whose bakeMode is disabled) and opaque things are baked into a grid of light probes when a builder presses the button, not before; viewers whose Global illumination setting is on see it, one volume at a time, the nearest" },
  // a zone effect, look only: what metal and glass inside it reflect (Godot's, Unity's and Resonite's ReflectionProbe)
  "reflection-probe": { perceived: true, on: "thing", fields: {},
               // Godot's names for what may come: today each viewer's page decides when to look again and always corrects for the box
               reservedFields: ["intensity", "interior", "boxProjection", "updateMode"],
               help: "{}: on a thing with a zone {shape: 'box', size} (not global) fitted to a room: inside it, metal, glass and polished things reflect the room instead of the sky. Each viewer's page takes the picture itself, from the middle of the box: what stands still there under the room's lamps, the sky in its windows, taken again when they change (so leave the middle of the box clear; what moves, and people, are not in it). Reflections only: how brightly a matte wall is lit does not change. Where boxes overlap the higher zone priority wins, then the smaller box, then the later id; the zone's blend (m) fades it outside the box and its weight scales it. A viewer sees the 3 nearest them" },
  // look only: a flat mirror (VRChat's VRC_MirrorReflection, Resonite's CameraPortal in Mirror mode; Godot has no node for it)
  mirror:    { perceived: true, on: "thing", fields: { mix: "number", tint: "int", box: "vec3" },
               ranges: { mix: { min: 0, max: 1 }, tint: { min: 0, max: 0xffffff } },
               absentMeans: { mix: "1: pure mirror reflection (what every mirror did before this field)", tint: "0xffffff: untinted white reflection (what every mirror did before this field)", box: "none: planar mirror without parallax correction box (what every mirror did before this field)" },
               docs: { mix: "reflection blend 0..1 (default 1 = pure mirror)", tint: "reflection tint 0xRRGGBB (default 0xffffff)", box: "optional parallax correction box [w, h, d] in metres" },
               help: "{mix?, tint?, box?}: on a thing with a mesh of shape 'plane': its upper face (+Y, before the thing is turned) is a mirror, its underside stays the plane's own surface. Stand it up with a quarter turn about x (q [0.7071, 0, 0, 0.7071] faces +Z) with its middle at half its height. People see themselves in it, in first person too; name labels, panels and builder's outlines are not in it. A mirror seen in a mirror is plain polished metal, so two that face each other don't repeat. Each viewer chooses for themselves how it is drawn (everything, only people, or as polished metal), and draws at most the 2 nearest within 15 m, so nothing should depend on it" },
  "audio-volume": { sim: "shared/zone.js:145 and client/lib/audio/voice-sfu-bridge.js:101 (what you hear inside a booth)", on: "thing", fields: { label: "string", inOut: "number", outIn: "number", near: "number", radius: "number", reverb: "string", reverbMix: "number", portals: "refs", effects: "array", who: "any" },
               defaults: { inOut: 1, outIn: 1 }, clean: { label: "line" },
               enums: { reverb: ["none", "room", "hall", "cathedral", "cave", "booth", "forest"] },
               ranges: { label: { maxLen: 80 }, inOut: { min: 0, max: 1 }, outIn: { min: 0, max: 1 }, near: { gt: 0, max: 200 }, radius: { min: 1, max: 200 }, reverbMix: { min: 0, max: 1 }, portals: { maxItems: 8 }, effects: { maxItems: 4 } },
               units: { near: "m", radius: "m", reverbMix: "ratio" },
               absentMeans: { label: "the thing's name, or its id", inOut: "1: speech inside carries outside normally", outIn: "1: speech outside carries inside normally", near: "the world's @world.speech.near", radius: "the world's @world.speech.radius",
                 reverb: "'none': no acoustic room reverb preset", reverbMix: "0.3: default wet reverb mix when reverb is active", portals: "no door portals: inOut/outIn stay constant", effects: "no room audio effects chain", who: "everyone: no speaker role/tag filter for stage carry" },
               docs: { label: "human-readable room or zone name shown on entry and in look()",
                 inOut: "gain multiplier 0..1 for speech inside heard outside (0 = private booth: voice and text stay inside, honest entry notice tells occupants that owners can still read the log)",
                 outIn: "gain multiplier 0..1 for speech outside heard inside (0 = soundproof inward; 1 = one-way room that hears outside)",
                 near: "full voice volume distance (m) for speakers inside this volume (clamped to 95% of radius; the outer 5% fades smoothly to silence)",
                 radius: "silence edge and text cutoff (m, 1..200) for speakers inside this volume (may widen a stage or narrow a nook)",
                 reverb: "acoustic character preset: none | room | hall | cathedral | cave | booth | forest (character name, never a file path)",
                 reverbMix: "wet reverb mix 0..1 (default 0.3)",
                 portals: "up to 8 openable door entity refs: opening a portal linearly blends effective inOut/outIn toward 1.0 and clears private-booth status",
                 effects: "up to 4 AudioEffect entries applied to the room",
                 who: "optional role or tag filter for stage carry" },
               help: "on a thing with a non-global zone (box, sphere, capsule or cylinder): {label?, inOut? (0..1; 0 = private booth keeping voice and text inside with an honest entry notice), outIn? (0..1; 0 = soundproof inward), near? m (clamped to 95% of radius), radius? m, reverb?: none|room|hall|cathedral|cave|booth|forest, reverbMix?: 0..1, portals?: refs (<= 8), effects?: AudioEffect[], who?}. Respects sibling disabled so a door can open or close the volume; overlapping zones resolve by highest zone.priority then id" },
  "terrain-feature": { perceived: true, on: "world", keyed: true, key: "partition", fields: { type: "string", x: "number", z: "number", x1: "number", z1: "number", x2: "number", z2: "number", radius: "number", height: "number", edge: "number", order: "number" },
               enums: { type: ["hill", "ridge", "flatten"] }, required: ["type", "radius", "height"],
               ranges: { radius: { gt: 0.05, max: 2000 }, height: { min: -500, max: 500 }, edge: { min: 0.01, max: 2000 }, order: { min: -1000000, max: 1000000 },
                         x: { min: -100000, max: 100000 }, z: { min: -100000, max: 100000 }, x1: { min: -100000, max: 100000 }, z1: { min: -100000, max: 100000 }, x2: { min: -100000, max: 100000 }, z2: { min: -100000, max: 100000 } },
               units: { x: "m", z: "m", x1: "m", z1: "m", x2: "m", z2: "m", radius: "m", height: "m", edge: "m" },
               absentMeans: { edge: "half the radius (a flatten's soft rim)", order: "0: among named shapes, by order and then by name" },
               docs: { type: "hill (a round bump; a negative height is a pit) | ridge (a raised line; negative, a valley) | flatten (levels a circle to an absolute height)", x: "its centre (hill, flatten)", z: "its centre (hill, flatten)", x1: "a ridge's first end", z1: "a ridge's first end", x2: "a ridge's other end", z2: "a ridge's other end",
                       radius: "how far it reaches", height: "how high it rises (hill, ridge), or the height it levels to (flatten)", edge: "a flatten's soft rim, beyond its radius", order: "where it applies among the named shapes: lower first (a flatten levels whatever came before it)" },
               help: "on @world, keyed by a name of your choosing: one placed shape of the ground, changed or removed on its own (set and delete; the terrain bag's features list is replaced whole). {type: 'hill', x, z, radius, height} | {type: 'ridge', x1, z1, x2, z2, radius, height} | {type: 'flatten', x, z, radius, height, edge?}, + order?. Named shapes apply after the bag's list, by order then name; at most 64. The ground must be a terrain that isn't level (kind noise, or a heightmap)" },
  "terrain-tile": { perceived: true, on: "world", keyed: true, key: "partition", fields: { mm: "array" }, required: ["mm"], units: { mm: "mm" },
               absentMeans: { mm: "never absent: a tile is its samples (a tile that isn't there at all is level)" },
               docs: { mm: "the tile's 1024 samples, whole millimetres over the terrain and its features, row-major: 32 rows along z, each 32 samples along x" },
               help: "on @world, keyed <i>-<j>: one tile of the ground's sculpted layer, {mm: [1024 whole millimetres, row-major]}, added over the terrain and its features. sculpt {brush, path, radius, strength?} writes these, a stroke at a time; a set writes a tile whole and a delete levels it. The lattice is fixed in the world (shared/terrain-shape.js SCULPT): a sample every 0.5 m, 32 × 32 to a tile, tile <i>-<j> from x = -2048 + 16 i and z = -2048 + 16 j (i and j 0–255), each sample within ±500 m; at most 1024 tiles" },
  "terrain-grid": { status: "reserved", on: "world", help: "reserved: a sculpt lattice of a world's own choosing (spacing, origin); today the lattice is the law's (terrain-tile says it), and no shape is pinned until a world needs another (a sketch: docs/reference/RESERVED-SHAPES.md)" },
  script:    { keyed: true, key: "instance", fields: { src: "string", scope: "object", on: "array", every: "number", always: "bool", knobs: "object", paused: "bool" },
               required: ["src", "scope"], grammar: { src: "sha256" }, units: { every: "s" }, ranges: { every: { min: 5 } },
               itemEnums: { on: ["use", "say", "enter", "leave", "grab", "release", "changed:*"], "scope.bodies": ["shove", "pose"] },
               scopeFields: { ids: "scope", comps: "array", create: "bool", say: "bool", bodies: "array" },
               docs: { src: "the source blob's name", scope: "what it may touch: {ids, comps, create?, say?, bodies?}", on: "the events that wake it (use, say, enter, leave, grab, release, changed:<comp>)", every: "seconds between ticks (≥ 5)", always: "true: it runs with nobody present (owner)", knobs: "its settings (≤ 4 KiB)", paused: "true: it doesn't run" }, help: "keyed <name>: a script (JavaScript; docs/guide/SCRIPTS.md). {src: the source blob's name (upload {text} gives it), scope: {ids: 'self'|'subtree'|[ids], comps: [names, 'name:*'], create?, say?, bodies?: ['shove'|'pose']}, on: ['use', 'say', 'enter', 'leave', 'grab', 'release', 'changed:<comp>'], every?: s (>= 5; it gets tick, and wake after sleeping), always?: bool (run with nobody present; owner), knobs?: {…} (<= 4 KiB), paused?}. It acts with its sponsor's rights now, never beyond its scope; a `use` reaches it through a reactions handler {kind: 'script', script: <name>}" },
  schemas:   { status: "reserved", instead: "nothing yet: the pinned registry (spec/registry-pin.json) carries a name's meaning; schemas:<name> waits for a definition document format", on: "world", keyed: true, key: "instance", help: "reserved: on @world, keyed by component name, for the content hash of that name's written definition once a format for one exists. Not written yet (PROTOCOL §4)" },
  blueprints: { on: "world", keyed: true, key: "instance", help: "on @world, keyed by a blueprint's hash: {name, …} (publish writes it)" },
  "terrain-paint": { status: "reserved", on: "world", keyed: true, key: "partition", help: "keyed <i>-<j>: paint channels for one tile (research 40 §3; not built in the lab)" },
  capacity:  { perceived: true, on: "world",
               fields: { entities: "int", guestEntities: "int", avatar: "int", shaderKB: "int" },
               ranges: { entities: { min: 1 }, guestEntities: { min: 0 }, avatar: { min: 1 }, shaderKB: { min: 1 } },
               units: { entities: "entities", guestEntities: "entities", avatar: "entities", shaderKB: "KB of generated shader source, per stage" },
               absentMeans: { entities: "this server's current default (schema reports it); it may change",
                              guestEntities: "this server's current default (schema reports it); it may change",
                              avatar: "this server's current default (schema reports it); it may change. Not enforced yet",
                              shaderKB: "the engine's default (schema reports it); it may change" },
               docs: { entities: "the whole world's entities: every one but @world, sockets included (absent: this server's default; at most the server's ceiling)",
                       guestEntities: "all account-less people's entities together: what people without an account made that still stands here, sockets included (absent: this server's default)",
                       avatar: "one worn avatar's entity tree, at most: the largest one avatar may be, checked when it's worn and not counted in entities (absent: this server's default); not enforced yet: no avatar trees exist",
                       shaderKB: "The most generated source one shader stage may have, in KB. On WebGL, a client draws anything with a longer shader using a plain material, so a shader over the limit can't freeze their browser. Absent, the engine's default applies. There is no ceiling, and WebGPU isn't checked." },
               help: "on @world (owner): how much this world holds: {entities (the whole world's entities, every one but @world, sockets included), guestEntities (all account-less people's entities together), avatar (one worn avatar's entity tree at most, checked when worn, not counted in entities; not enforced yet), shaderKB (one shader stage's generated source at most, in KB: a WebGL client draws a longer one plain)}. Each is optional: absent, it is this server's current default, and no field but shaderKB may go above the server's ceiling (schema reports both). One thing holds at most 64 sockets. A gate against a world nobody can load, not a target: a create past entities or guestEntities is refused (full)" },
  "script-settings": { on: "world", fields: { run: "bool", max: "int", budget: "int", cpu: "int" },
               ranges: { max: { min: 0 }, budget: { min: 0 }, cpu: { min: 0 } },
               units: { budget: "script entries per hour", cpu: "ms of authority time per sponsor per minute" },
               absentMeans: { run: "true: scripts run", max: "this server's current default (schema reports it)",
                              budget: "this server's current default (schema reports it)", cpu: "this server's current default (schema reports it)" },
               docs: { run: "false stops every script here", max: "how many scripts this world may hold", budget: "script entries per hour, each sponsor a fair share", cpu: "ms of the authority's time each sponsor's scripts may use a minute (the world 3×)" },
               help: "on @world (owner): {run? (false stops every script), max? (how many scripts), budget? (script entries per hour; each sponsor gets a fair share), cpu? (ms of the authority's time per sponsor per minute; the world 3×)}. Each absent field is this server's current default, and none may go above the server's ceiling (schema reports both). Who may install a script is the role's scripts permission (role-defs)" },
  var:       { unpinned: true, keyed: true, key: "instance",
               fields: { type: "string", of: "string", keep: "string", per: "string", seenBy: "string", changedBy: "string", start: "any", min: "number", max: "number", options: "array", maxLen: "int" },
               required: ["type"],
               enums: { type: ["number", "int", "bool", "text", "choice", "person", "ref", "list"], of: ["number", "int", "bool", "text", "choice", "person", "ref"], keep: ["live", "world"], per: ["world", "person"] },
               ranges: { min: { min: -1e9, max: 1e9 }, max: { min: -1e9, max: 1e9 }, maxLen: { min: 1, max: 1024 } },
               units: { min: "value", max: "value", maxLen: "bytes" },
               absentMeans: { of: "not a list (required when type is 'list')", keep: "'live': held in memory and cleared on restart ('world' persists on disk)", per: "'world': one shared value ('person' gives each person their own)", seenBy: "'everyone': all visitors see the value ('self', 'nobody', or a role id)", changedBy: "'rules': only whoever may edit the thing (or future rules) may set it (or a role id)", start: "the type's zero value (0, false, '', first option, null, or [])", min: "no lower bound beyond ±1e9", max: "no upper bound beyond ±1e9", options: "not a choice (required when type or of is 'choice')", maxLen: "1024 UTF-8 bytes for text, or 64 items for list" },
               docs: { type: "value type: number | int | bool | text | choice | person | ref | list", of: "item type when type is 'list': number | int | bool | text | choice | person | ref", keep: "persistence: live (in memory) | world (persisted on disk)", per: "scope: world (one shared value) | person (one value per person)", seenBy: "who may read the value: everyone | self | nobody | a role id", changedBy: "who may write the value: rules (editors of the thing) | a role id", start: "initial value before any write (must fit type, min, max, maxLen and options; refused with seenBy: 'nobody')", min: "minimum value for number/int (or list of those)", max: "maximum value for number/int (or list of those)", options: "allowed string choices when type or of is 'choice' (1–64 unique strings)", maxLen: "maximum UTF-8 byte length for text (1–1024) or maximum items for list (1–64)" },
               help: "keyed var:<name> (draft, unpinned): a typed variable stored in the play overlay. {type: number|int|bool|text|choice|person|ref|list, of?, keep?: live|world, per?: world|person, seenBy?: everyone|self|nobody|<role>, changedBy?: rules|<role>, start?, min?, max?, options?, maxLen?}. Defaults are computed on read and never written into the definition" },
  tags:      { on: "thing", type: "array",
               help: "labels a thing carries for search, triggers, and rules: up to 16 unique lowercase tags matching ^[a-z0-9][a-z0-9:-]{0,31}$ (e.g. ['ball', 'team:red'])" },
  trigger:   { unpinned: true, on: "thing", play: ["count"],
               fields: { detect: "array", who: "any", tags: "array", follow: "any", cooldown: "number", haptic: "number", count: "int" },
               itemEnums: { detect: ["bodies", "things"] },
               ranges: { detect: { maxItems: 2 }, tags: { maxItems: 8 }, cooldown: { min: 0, max: 3600 }, haptic: { min: 0, max: 1 }, count: { min: 0 } },
               units: { cooldown: "s", haptic: "intensity", count: "entrants" },
               absentMeans: { detect: "['bodies']: detects people's bodies", who: "'basic': anyone with basic rank or above", tags: "no tag filter (matches all)", follow: "stays at this thing's own transform", cooldown: "0.15 s per (trigger, entrant) pair", haptic: "0: no haptic pulse", count: "0: live occupant count written into play overlay at <id>/trigger.count" },
               docs: { detect: "what enters this zone: ['bodies'], ['things'], or ['bodies', 'things']", who: "who may fire it: a role id, {permission}, {roles}, or 'tag:<pattern>' (e.g. 'tag:team:red')", tags: "up to 8 tag patterns (exact or 'prefix:*', e.g. 'team:*') required on entrants", follow: "optional target to follow (thing id, @word, person id, or {person, bone?}); literal person requires 'follow' consent", cooldown: "minimum seconds between enter events per (trigger, entrant) pair (0..3600)", haptic: "optional haptic pulse strength 0..1 on enter", count: "live occupant count (play overlay only: <id>/trigger.count)" },
               help: "draft (unpinned): a swept 10 Hz trigger volume (requires a bounded zone component on the same thing). {detect?: ['bodies'|'things'], who?, tags?: [pattern], follow?, cooldown?: 0..3600, haptic?: 0..1}" },
  events:    { unpinned: true, on: "thing",
               fields: { on: "array", emit: "array", who: "any" },
               ranges: { on: { maxItems: 16 }, emit: { maxItems: 16 } },
               absentMeans: { on: "listens to no custom events", emit: "emits no custom events", who: "'basic': anyone with basic rank or above" },
               docs: { on: "event names this thing listens to (up to 16)", emit: "custom event names this thing may emit (up to 16)", who: "who may trigger events on this thing: a role id, {permission}, {roles}, or 'tag:<pattern>'" },
               help: "draft (unpinned): declares wired event hooks on a thing ({on?: [names], emit?: [names], who?})" },
  rule:      { unpinned: true, keyed: true, key: "instance", perceived: true,
               fields: { order: "int", when: "any", inputs: "object", if: "string", do: "array", else: "array", enabled: "bool" },
               required: ["when", "do"],
               ranges: { order: { min: -100, max: 100 }, do: { maxItems: 16 }, else: { maxItems: 16 } },
               units: { order: "rank" },
               absentMeans: { order: "0: default rule ordering", inputs: "no named input bindings", if: "'true': always runs when triggered", else: "nothing runs when 'if' is false", enabled: "true: rule is active" },
               docs: { order: "execution order (-100..100, ascending; ties break by entity born, id, then rule key)", when: "event trigger clause or array of 1–8 clauses ({on, from?, action?, who?, hint?, key?, var?}); built-in events: use, enter, leave, first-enter, last-leave, done, changed, sit, stand, grab, drop, punt, throw, join, gone, wake, state, left, arrived, after", inputs: "optional map of up to 8 named refs ({of: '<entityId>'|'@self'|'@world', field?}); copied automatically on duplicate", if: "optional strict expression guard (default 'true'); my-var is written my_var", do: "1–16 sequential actions: {do:'set', var, to|toExpr, id?, for?|forExpr?} | {do:'set', field, to|toExpr, id?} | {do:'add', var, by?|byExpr?, id?, for?} | {do:'toggle', var|field, id?, for?} | {do:'emit', event, id?, data?|dataExpr?} | {do:'start'|'stop'|'restart', timer, id?} | {do:'play'|'pause'|'stop'|'seek', timeline, id?, at?|atExpr?} | {do:'play', id?, note?|noteExpr?, velocity?|velocityExpr?} | {do:'go', to|toExpr, id?} | {do:'tag'|'untag', tag|tagExpr, for?|forExpr?} | {do:'clear-tags', for?|forExpr?} | {do:'tell', text|textExpr, for?|forExpr?}", else: "optional 1–16 actions to run when 'if' evaluates to false", enabled: "false pauses this rule without deleting it" },
               help: "keyed rule:<slug> (draft, unpinned): server-authoritative declarative rule. Example: {when:{on:'use'}, if:'coins >= 3', do:[{do:'add',var:'coins',by:-3},{do:'tell',text:'Sold!'}], else:[{do:'tell',text:'Need 3 coins'}]}" },
  timer:     { unpinned: true, keyed: true, key: "instance", perceived: true, play: ["clock"],
               fields: { seconds: "number", repeat: "bool", auto: "bool", clock: "any" },
               required: ["seconds"],
               ranges: { seconds: { min: 0.1, max: 86400 } },
               units: { seconds: "s" },
               absentMeans: { repeat: "false: one-shot timer", auto: "false: starts stopped until a rule starts it", clock: "stopped clock state in play overlay at <id>/timer:<slug>.clock" },
               docs: { seconds: "timer duration in seconds (0.1..86400; at least 0.5 when repeat is true)", repeat: "true restarts automatically on each period with 0 ms cumulative drift", auto: "true starts automatically when the world wakes or timer is created", clock: "live timer clock state (play overlay only: <id>/timer:<slug>.clock)" },
               help: "keyed timer:<slug> (draft, unpinned): One-Clock-backed timer firing done {key: '<slug>'} at 0. Example: {seconds: 10, repeat: false, auto: false}" },
  "state-machine": { unpinned: true, keyed: true, key: "instance", maxKeys: 16, perceived: true, play: ["state"],
               fields: { start: "string", states: "object", inputs: "object", keep: "string", state: "any" },
               required: ["start", "states"],
               enums: { keep: ["live", "world"] },
               absentMeans: { inputs: "no named input bindings", keep: "'live': cleared on restart ('world' persists without re-firing enter)", state: "live active state {state, since} in play overlay at <id>/state-machine:<slug>.state" },
               docs: { start: "initial state slug (must exist in states)", states: "2–32 named states ({go?, after?, enter?, leave?})", inputs: "optional map of up to 8 named input expressions or refs", keep: "persistence: live (in memory) | world (persisted on disk without re-firing enter)", state: "live active state {state, since} (play overlay only: <id>/state-machine:<slug>.state)" },
               help: "keyed state-machine:<slug> (draft, unpinned): single active state machine ({start, states, inputs?, keep?: live|world})" },
  bind:      { unpinned: true, keyed: true, key: "instance", maxKeys: 32, perceived: true,
               fields: { field: "string", inputs: "object", value: "string" },
               required: ["field", "value"],
               absentMeans: { inputs: "no named input bindings" },
               docs: { field: "target looks field path '<comp[:slot]>.<looksPath>' (split at first '.')", inputs: "optional map of up to 16 named inputs ({of: ref|'@world'|'@viewer', field})", value: "pure viewer expression (no random()) driving the target looks field" },
               help: "keyed bind:<slug> (draft, unpinned): client-evaluated looks binding ({field, inputs?, value})" },
  timeline:  { unpinned: true, keyed: true, key: "instance", maxKeys: 16, perceived: true, play: ["clock"],
               fields: { duration: "number", fps: "number", loop: "string", auto: "bool", keep: "string", tracks: "any", trackRefs: "refs", clock: "any" },
               required: ["duration", "tracks"],
               enums: { loop: ["once", "loop", "pingpong", "hold"], keep: ["live", "world"] },
               ranges: { duration: { min: 0.1, max: 86400 }, fps: { min: 1, max: 240 } },
               units: { duration: "s", fps: "fps" },
               absentMeans: { fps: "24: editor snap hint only (stored times are seconds)", loop: "'once': plays once and stops at duration", auto: "false: starts stopped until played", keep: "'live': cleared on restart ('world' persists without re-firing past cues)", trackRefs: "no external target refs mirrored for CAS tracks", clock: "live timeline clock state in play overlay at <id>/timeline:<slug>.clock" },
               docs: { duration: "timeline duration in seconds (0.1..86400)", fps: "editor snap hint in frames per second (1..240, default 24; stored times are seconds)", loop: "playback loop mode: once | loop | pingpong | hold", auto: "true starts automatically on world wake", keep: "persistence: live (in memory) | world (persisted on disk)", tracks: "1–64 value/emit/play tracks or 'sha256:...' CAS ref", trackRefs: "mirrored external target entity refs when tracks overflow to CAS", clock: "live timeline clock state (play overlay only: <id>/timeline:<slug>.clock)" },
               help: "keyed timeline:<slug> (draft, unpinned): One-Clock-backed keyframe & cue timeline ({duration, fps?, loop?, auto?, keep?, tracks, trackRefs?})" },
  stops:     { unpinned: true, perceived: true, on: "thing", play: ["stop"],
               fields: { stops: "object", start: "string", speed: "number", degPerSec: "number", ease: "string", offset: "number", stop: "any" },
               required: ["stops"],
               enums: { ease: ["smooth", "linear"] },
               ranges: { speed: { min: 0.05, max: 1000 }, degPerSec: { min: 1, max: 36000 }, offset: { min: 0, max: 3600 } },
               units: { speed: "m/s", degPerSec: "°/s", offset: "s" },
               absentMeans: { start: "the first stop key in stops", speed: "1.5 m/s", degPerSec: "90 °/s", ease: "'smooth': cubic smoothstep", offset: "0 s", stop: "live transit state in play overlay at <id>/stops.stop" },
               docs: { stops: "2–32 named parent-frame stops {<slug>: {pos?: vec3, q?: quat}}", start: "initial stop slug", speed: "linear speed in m/s (0.05..1000, default 1.5)", degPerSec: "angular speed in deg/s (1..36000, default 90)", ease: "interpolation curve: smooth | linear (default smooth)", offset: "optional time offset in seconds (0..3600)", stop: "live stop transit record in play overlay (<id>/stops.stop)" },
               help: "draft (unpinned): named parent-frame stops driven by rule action do: 'go' (<id>/stops.stop in w.play, emits left & arrived {stop})" },
  constraint: { unpinned: true, keyed: true, key: "instance", maxKeys: 4, perceived: true, on: "thing", looks: ["at", "weight"],
               fields: { type: "string", order: "int", follow: "array", channels: "array", damping: "number", weight: "number",
                 pos: "object", swing: "number", twist: "array", distance: "object",
                 target: "any", rest: "number", volume: "string", min: "number", max: "number",
                 source: "any", axis: "string", spline: "ref", at: "number", face: "bool" },
               enums: { type: ["follow", "limit", "stretch", "path", "roll"], volume: ["none", "xz"], axis: ["x", "y", "z"] },
               itemEnums: { channels: ["pos", "rot"] },
               ranges: { damping: { min: 0, max: 5 }, weight: { min: 0, max: 1 }, at: { min: 0, max: 1 }, follow: { maxItems: 4 }, channels: { maxItems: 2 } },
               units: { order: "rank", damping: "s", weight: "ratio", swing: "rad", rest: "m", min: "×", max: "×", at: "ratio" },
               absentMeans: { type: "'follow'", order: "0", channels: "['pos', 'rot']", damping: "0 s", weight: "1", volume: "'xz'", face: "true" },
               docs: { type: "follow | limit | stretch | path | roll (default follow)", order: "evaluation order (ascending; tie-break by key)", follow: "1–4 follow entries [{to: TargetSpec, part?, weight?: 0..1, offset?: {pos?, q?}}]", channels: "['pos', 'rot'] subset", damping: "damping time constant 0..5 s", weight: "constraint blend weight 0..1", pos: "limit: axis min/max bounds {x?, y?, z?}", swing: "limit: swing angle rad", twist: "limit: twist [min, max] rad", distance: "limit: {to: TargetSpec, max: m}", target: "stretch: TargetSpec", rest: "stretch: rest length m", volume: "stretch: none | xz", min: "stretch: min scale", max: "stretch: max scale", source: "roll: TargetSpec", axis: "roll: x | y | z", spline: "path: spline entity ref", at: "path: normalized position 0..1", face: "path: face along tangent" },
               help: "keyed constraint:<slug> (draft, unpinned): viewer-evaluated transform constraint (refuses solid/usable subtrees with solid-field)" },
  "live-pose": { unpinned: true, perceived: false, on: "thing", play: true,
               fields: { by: "string", rate: "number", maxSpeed: "number" },
               enums: { by: ["script", "holder"] },
               ranges: { rate: { min: 1, max: 20 }, maxSpeed: { min: 0.1, max: 100 } },
               units: { rate: "Hz", maxSpeed: "m/s" },
               absentMeans: { by: "'script'", rate: "10 Hz", maxSpeed: "25 m/s" },
               docs: { by: "who streams live poses: script | holder (default script)", rate: "update rate in Hz (1..20, default 10)", maxSpeed: "maximum linear speed in m/s (0.1..100, default 25)" },
               help: "draft (unpinned): off-log live pose streaming (refuses physics.kind: 'dynamic' with conflict)" },
  license:   { unpinned: true, perceived: true, on: "thing",
               fields: { copy: "string", train: "string", credit: "string", url: "string" },
               enums: { copy: ["yes", "no"], train: ["yes", "no", "ask"] },
               ranges: { credit: { maxLen: 120 }, url: { maxLen: 512 } },
               absentMeans: { copy: "'no': non-owners may not copy or export this thing", train: "'no': AI training is not permitted unless maker says otherwise", credit: "no attribution text", url: "no external license link" },
               docs: { copy: "whether non-owners may copy or export this thing: yes | no (default no)", train: "AI training permission: yes | no | ask (default no)", credit: "optional attribution credit line (≤ 120)", url: "optional https:// license URL (≤ 512)" },
               help: "draft (unpinned): reuse and attribution license on a thing ({copy?: yes|no, train?: yes|no|ask, credit?, url? (https)})" },
  teleporter: { unpinned: true, perceived: true, on: "thing",
               fields: { to: "ref", place: "string", on: "string", who: "any", keepFacing: "bool", transition: "string" },
               enums: { on: ["use", "enter"], transition: ["blink", "instant"] },
               ranges: { place: { maxLen: 80 } },
               absentMeans: { to: "no entity destination (uses place)", place: "no named place destination (uses to)", on: "'use': activated on explicit use", who: "'basic': anyone with basic rank or above", keepFacing: "false: adopts destination facing", transition: "'blink': 120 ms VR comfort blink" },
               docs: { to: "destination entity ref (rebound on copy/item-save)", place: "destination spawn-point title/group/id or @world.places key (≤ 80)", on: "trigger mode: use | enter (default use)", who: "who may use this teleporter: a role id, {permission}, {roles}, or 'tag:<pattern>' (default 'basic')", keepFacing: "true: preserve visitor's current facing instead of destination yaw", transition: "visual transition: blink | instant (default blink)" },
               help: "draft (unpinned): intra-world teleporter with 1/s anti-ping-pong latch ({to?: ref, place?, on?: use|enter, who?, keepFacing?: bool, transition?: blink|instant})" },
  link:      { perceived: true, on: "thing",
               fields: { world: "string", server: "string", spawn: "string", url: "string", title: "string", on: "string" },
               enums: { on: ["use", "enter"] },
               ranges: { world: { maxLen: 80 }, server: { maxLen: 512 }, spawn: { maxLen: 80 }, url: { maxLen: 512 }, title: { maxLen: 80 } },
               absentMeans: { world: "no target world", server: "this server", spawn: "default arrival", url: "no external web page", title: "the thing's label or destination", on: "'use': activated on explicit use" },
               docs: { world: "target world name (≤ 80)", server: "target server https:// URL (≤ 512)", spawn: "optional target spawn-point name (≤ 80)", url: "external https:// web URL (≤ 512; requires on: 'use')", title: "Door-Card display title (≤ 80)", on: "trigger mode: use | enter (default use; external url requires use)" },
               help: "a Door-Card portal or external link on a thing ({world?, server? (https), spawn?, url? (https, requires on: 'use'), title?, on?: use|enter}). Always discloses a Door-Card with confirmRequired: true and never auto-navigates without confirmation" },
  wind:      { unpinned: true, perceived: true, on: "both",
               fields: { direction: "vec3", speed: "number", gust: "number", add: "bool", pushes: "bool" },
               ranges: { speed: { min: 0, max: 40 }, gust: { min: 0, max: 1 } },
               units: { speed: "m/s", gust: "ratio" },
               absentMeans: { direction: "[1, 0, 0]: blows along +X", speed: "0 m/s: calm", gust: "0.3: moderate deterministic gusts", add: "false: replaces outer wind inside a local zone", pushes: "false: visual/cloth/foliage wind only (never wakes resting crates)" },
               docs: { direction: "wind direction vector [x, y, z] (normalized on eval; local frame on a zone)", speed: "wind speed in m/s (0..40, default 0)", gust: "gust variation amplitude (0..1, default 0.3)", add: "true: adds to @world/outer wind inside this zone instead of replacing it", pushes: "true: pushes awake flying bodies/particles (never wakes resting dynamic crates)" },
               help: "draft (unpinned): global (@world) or local zone wind ({direction?: vec3, speed?: 0..40, gust?: 0..1, add?: bool, pushes?: bool}). Never wakes resting dynamic crates" },
  plot:      { unpinned: true, perceived: true, on: "thing",
               fields: { who: "any", allow: "array", maxThings: "int", maxPerPerson: "int", reach: "number", clearEmptyAfter: "number" },
               ranges: { allow: { maxItems: 64 }, maxThings: { min: 1, max: 500 }, maxPerPerson: { min: 1, max: 500 }, reach: { min: 0, max: 50 }, clearEmptyAfter: { min: 0, max: 604800 } },
               units: { maxThings: "entities", maxPerPerson: "entities", reach: "m", clearEmptyAfter: "s" },
               absentMeans: { who: "'basic': anyone with basic rank or above may build in this plot", allow: "['looks', 'props']: allows looks and props components", maxThings: "32: maximum total entities in this plot", maxPerPerson: "8: maximum entities per creator in this plot", reach: "8 m: clamps in-plot light/sound/particle reach outside plot.zone", clearEmptyAfter: "0 s: never auto-clears disconnected creators' things" },
               docs: { who: "who may build inside this plot: a role id, {permission}, {roles}, or 'tag:<pattern>' (default 'basic')", allow: "allowed categories ('looks', 'props', 'interactive') and/or component names", maxThings: "maximum total entities inside this plot (1..500, default 32)", maxPerPerson: "maximum entities per person inside this plot (1..500, default 8)", reach: "extra reach (0..50 m, default 8) beyond plot.zone for in-plot lights, audio, and particles", clearEmptyAfter: "seconds after a creator disconnects before their items in this plot are swept (0..604800, 0 = never)" },
               help: "draft (unpinned): owner-managed guest sandbox on a thing with a box zone ({who?, allow?, maxThings?, maxPerPerson?, reach?, clearEmptyAfter?}). Non-builders matching who auto-parent creates inside plot.zone" },
  lever:     { unpinned: true, on: "thing", perceived: true, play: ["value"], plot: "interactive",
               fields: { type: "string", axis: "vec3", min: "number", max: "number", start: "number", steps: "int", release: "string", grip: "object", who: "any", steal: "bool", range: "number", value: "number" },
               enums: { type: ["turn", "slide"], release: ["stay", "return"] },
               ranges: { start: { min: 0, max: 1 }, steps: { min: 0, max: 64 }, range: { min: 0.1, max: 5 }, value: { min: 0, max: 1 } },
               units: { min: { turn: "rad", slide: "m" }, max: { turn: "rad", slide: "m" }, steps: "steps", range: "m", start: "ratio", value: "ratio" },
               absentMeans: { type: "'turn': rotates about axis", axis: "[1, 0, 0]: local +X axis", min: "-0.8 rad (or m for slide)", max: "0.8 rad (or m for slide)", start: "clamp(-min / (max - min), 0, 1) when min < 0 < max, else 0", steps: "0: continuous (2 = switch, up to 64 discrete stops)", release: "'stay': holds its value on release ('return' snaps back to start)", grip: "no custom grip offset or grasp pose", who: "'basic': anyone with basic rank or above", steal: "true: a newer hand takes control", range: "1.5 m reach", value: "live lever value 0..1 in play overlay at <id>/lever.value" },
               docs: { type: "turn (rotates about axis) | slide (translates along axis)", axis: "local axis vector [x, y, z] (default [1, 0, 0])", min: "minimum angle (rad) or travel (m) at value 0 (default -0.8)", max: "maximum angle (rad) or travel (m) at value 1 (default 0.8)", start: "initial normalized value 0..1 (default clamp(-min / (max - min), 0, 1) when min < 0 < max, else 0)", steps: "discrete steps 0..64 (0 = continuous, 2 = switch)", release: "on release: stay (keeps value) | return (snaps back to start)", grip: "optional grip spec {pos?: vec3, q?: quat, grasp?: string}", who: "who may pull this lever: a role id, {permission}, {roles}, or 'tag:<pattern>' (default 'basic')", steal: "true: another person can take control; false: refuses busy while held", range: "maximum pull distance in metres (0.1..5, default 1.5)", value: "live normalized value 0..1 (play overlay only: <id>/lever.value)" },
               help: "draft (unpinned): interactive 1-axis lever, dial, slider, drawer, or wheel ({type?: turn|slide, axis?, min?, max?, start?, steps?, release?: stay|return, grip?, who?, steal?, range?}). Live value lives in w.play at <id>/lever.value" },
  gradient:  { unpinned: true, on: "both", keyed: true, key: "partition", maxKeys: 256, perceived: true,
               fields: { stops: "array", space: "string", blend: "string" },
               required: ["stops"],
               enums: { space: ["oklab", "srgb", "linear"], blend: ["linear", "step", "smooth"] },
               ranges: { stops: { maxItems: 32 } },
               absentMeans: { space: "'oklab': perceptually uniform interpolation", blend: "'linear': linear blend between stops" },
               docs: { stops: "2–32 stops [{at: 0..1, color: 0xRRGGBB, alpha?: 0..1}]", space: "color interpolation space: oklab | srgb | linear (default oklab)", blend: "interpolation curve: linear | step | smooth (default linear)" },
               help: "keyed gradient:<slug> (draft, unpinned): lexical color gradient preset resolved entity -> object-root -> @world" },
  curve:     { unpinned: true, on: "both", keyed: true, key: "partition", maxKeys: 256, perceived: true,
               fields: { keys: "array" },
               required: ["keys"],
               ranges: { keys: { maxItems: 64 } },
               docs: { keys: "2–64 Unified Keys [t: 0..1, val: -1e4..1e4, ease?, in?, out?, inW?, outW?] or object form" },
               help: "keyed curve:<slug> (draft, unpinned): lexical scalar curve preset (refuses reserved slugs 'constant' and 'gravity' with conflict)" },
  "material-def": { unpinned: true, on: "both", keyed: true, key: "partition", maxKeys: 256, perceived: true,
               refPaths: { texture: "prefixed", normalTexture: "prefixed", ormTexture: "prefixed", emissiveTexture: "prefixed" },
               fields: {
                 baseColor: "int", texture: "string", metallic: "number", roughness: "number",
                 normalTexture: "string", normalScale: "number", ormTexture: "string",
                 emissive: "int", emissiveTexture: "string", emissiveStrength: "number",
                 opacity: "number", alphaMode: "string", alphaCutoff: "number", doubleSided: "bool",
                 diffuseTransmission: "number", diffuseTransmissionColor: "int",
                 transmission: "number", ior: "number", thickness: "number", attenuationColor: "int", attenuationDistance: "number",
                 clearcoat: "number", clearcoatRoughness: "number",
                 sheen: "number", sheenColor: "int", sheenRoughness: "number",
                 uvScale: "array", uvOffset: "array", triplanar: "bool", lit: "string", shading: "string", description: "string",
               },
               enums: { lit: ["scene", "self"], alphaMode: ["opaque", "cutout", "blend"], shading: ["pbr", "toon"] },
               units: {
                 baseColor: "rgb24", metallic: "ratio", roughness: "ratio", normalScale: "×",
                 emissive: "rgb24", emissiveStrength: "×", opacity: "ratio", alphaCutoff: "ratio",
                 diffuseTransmission: "ratio", diffuseTransmissionColor: "rgb24",
                 transmission: "ratio", ior: "ratio", thickness: "m", attenuationColor: "rgb24", attenuationDistance: "m",
                 clearcoat: "ratio", clearcoatRoughness: "ratio", sheen: "ratio", sheenColor: "rgb24", sheenRoughness: "ratio",
               },
               help: "keyed material-def:<slug> (draft, unpinned): lexical PBR material preset with Copy-Inline-on-Delete" },
  layer:     { unpinned: true, on: "thing", perceived: true, type: "any",
               help: "draft (unpinned): unsigned 32-bit render layer assignment (1..4 entries of 0..31 or built-in/@world.render-layers names)" },
  "render-layers": { unpinned: true, on: "world", perceived: true, type: "array",
               help: "on @world (draft, unpinned): up to 24 custom render layer slugs mapped to unsigned bits 7..30" },
  "voice-relay": { unpinned: true, on: "thing", perceived: true, play: ["on"], plot: false,
               fields: { from: "ref", on: "bool", volume: "number", near: "number", radius: "number", spatial: "bool", effects: "array", label: "string" },
               required: ["from"],
               ranges: { volume: { min: 0, max: 1 }, near: { min: 0.1, max: 200 }, radius: { min: 1, max: 200 }, effects: { maxItems: 4 }, label: { maxLen: 40 } },
               units: { near: "m", radius: "m", volume: "ratio" }, clean: { label: "line" },
               absentMeans: { on: "true: relay is live", volume: "0.8: linear relay output gain", near: "3 m: full volume distance", radius: "40 m: silence edge", spatial: "true: positional relay output", effects: "no audio effects", label: "no short caption" },
               docs: { from: "source stage entity ref (must have a non-global zone and no audio-volume.inOut < 1)", on: "whether the relay is live (play overlay: <id>/voice-relay.on, default true)", volume: "linear output gain 0..1 (default 0.8)", near: "full volume distance 0.1..200 m (default 3)", radius: "silence edge 1..200 m (default 40)", spatial: "positional output (default true)", effects: "up to 4 AudioEffect entries", label: "short caption (<= 40 chars)" },
               help: "draft (unpinned, plot: false): relays opted-in speakers from a zoned stage entity to this speaker thing ({from, on?, volume?, near?, radius?, spatial?, effects?, label?}). Refuses from without non-global zone (needs) or with audio-volume.inOut < 1 (conflict)" },
  instrument: { unpinned: true, on: "thing", perceived: true, plot: "props",
               fields: { label: "string", interactive: "bool", patch: "string", synth: "object", polyphony: "int", scale: "string", rootNote: "int", keys: "array", maxRange: "number", volume: "number", near: "number", radius: "number", effects: "array", who: "any" },
               enums: { patch: ["piano", "organ", "strings", "pluck", "marimba", "bass", "bell", "drums", "pad", "custom"], scale: ["chromatic", "major", "minor", "pentatonic"] },
               ranges: { label: { maxLen: 40 }, polyphony: { min: 1, max: 16 }, rootNote: { min: 0, max: 11 }, keys: { maxItems: 2 }, maxRange: { min: 0.5, max: 50 }, volume: { min: 0, max: 1 }, near: { min: 0.1, max: 200 }, radius: { min: 1, max: 200 }, effects: { maxItems: 4 } },
               units: { maxRange: "m", near: "m", radius: "m", polyphony: "voices", rootNote: "semitone", volume: "ratio" }, clean: { label: "line" },
               absentMeans: { label: "no short caption", interactive: "true: use opens interactive keybed (false suppresses keybed while allowing do: 'play')", patch: "'piano': built-in synth patch", synth: "uses patch preset synth parameters", polyphony: "8: simultaneous voices with oldest-voice stealing", scale: "'chromatic': no scale snapping", rootNote: "0 (C): scale root pitch class", keys: "[36, 84]: default C2..C6 keybed range", maxRange: "6 m: maximum reach for note phase: 'on'", volume: "0.8: linear output gain", near: "1.5 m: full volume distance", radius: "16 m: silence edge", effects: "no audio effects", who: "'basic': anyone with basic rank or above" },
               docs: { label: "short caption (<= 40 chars)", interactive: "true opens interactive keybed on use; false suppresses keybed for procedural SFX", patch: "synth patch preset: piano | organ | strings | pluck | marimba | bass | bell | drums | pad | custom", synth: "inline synth definition {oscillators?, samples?, attack?, decay?, sustain?, release?, filterFreq?, filterQ?}", polyphony: "simultaneous voice limit 1..16 (oldest-voice stealing, default 8)", scale: "MIDI note snap scale: chromatic | major | minor | pentatonic (default chromatic)", rootNote: "scale root pitch class 0..11 (default 0 = C)", keys: "keybed MIDI range [lo, hi] in 12..108 (default [36, 84])", maxRange: "maximum reach in metres for note phase: 'on' (0.5..50, default 6)", volume: "linear output gain 0..1 (default 0.8)", near: "full volume distance 0.1..200 m (default 1.5)", radius: "silence edge 1..200 m (default 16)", effects: "up to 4 AudioEffect entries", who: "who may play this instrument: role id, {permission}, {roles}, or 'tag:<pattern>' (default 'basic')" },
               help: "draft (unpinned, plot: 'props'): inline-synth musical instrument driven by the ephemeral note verb and rule do: 'play' ({label?, interactive?, patch?, synth?, polyphony?, scale?, rootNote?, keys?, maxRange?, volume?, near?, radius?, effects?, who?})" },
  leaderboard: { unpinned: true, on: "world", keyed: true, key: "instance", maxKeys: 16, perceived: true,
               fields: { title: "string", order: "string", update: "string", unit: "string", decimals: "int", maxEntries: "int" },
               enums: { order: ["desc", "asc"], update: ["best", "latest", "increment"] },
               ranges: { title: { maxLen: 80 }, unit: { maxLen: 16 }, decimals: { min: 0, max: 3 }, maxEntries: { min: 1, max: 100 } },
               units: { decimals: "digits", maxEntries: "entries" },
               absentMeans: { order: "'desc': higher score ranks first", update: "'best': keep personal best only", unit: "no unit suffix", decimals: "0: integer display", maxEntries: "25: top 25 entries" },
               docs: { title: "board heading (<= 80 chars)", order: "'desc' (high score) or 'asc' (golf/speedrun)", update: "'best', 'latest', or 'increment'", unit: "short unit suffix (<= 16 chars)", decimals: "decimal places 0..3 (default 0)", maxEntries: "max stored entries 1..100 (default 25)" },
               help: "draft (unpinned, @world only): persistent ranked scoreboard updated by rule do: 'score' and purged by forgetActor" },
  "ui-canvas": { unpinned: true, on: "both", keyed: "optional", key: "instance", maxKeys: 4, perceived: true, plot: "props",
               fields: { space: "string", lang: "string", direction: "string", pointsPerMetre: "number", doc: "any", markdown: "string", theme: "string", who: "any", size: "array", shape: "string", arcDeg: "number", lit: "string", maxRange: "number", anchor: "string", vrPlacement: "string", activeWhen: "string" },
               enums: { space: ["world", "hud"], direction: ["auto", "ltr", "rtl"], theme: ["system-dark", "system-light", "parchment", "arcade-neon", "glass"], shape: ["flat", "cylinder", "billboard"], lit: ["self", "scene"], anchor: ["center", "top", "bottom", "left", "right", "top-left", "top-right", "bottom-left", "bottom-right"], vrPlacement: ["wrist", "torso-arc", "head-locked"] },
               ranges: { pointsPerMetre: { min: 50, max: 2000 }, arcDeg: { min: 15, max: 180 }, maxRange: { min: 0.5, max: 50 }, size: { maxItems: 2 } },
               units: { pointsPerMetre: "pt/m", arcDeg: "deg", maxRange: "m" },
               absentMeans: { space: "'world' on things, 'hud' on @world", direction: "'auto'", pointsPerMetre: "400", theme: "'system-dark'", who: "'basic'", size: "[1.6, 1]", shape: "'flat'", arcDeg: "60", lit: "'self'", maxRange: "4", anchor: "'bottom-right'", vrPlacement: "'wrist'" },
               docs: { space: "'world' (diegetic panel) or 'hud' (refused inside guest plots)", doc: "UiDoc tree (<= 16 KiB, <= 256 UiNodes) or 'sha256:<64>'", markdown: "CommonMark text (<= 64 KiB, no raw HTML)", activeWhen: "viewer-mode expression toggling visibility", maxRange: "maximum interaction range for ui-act (0.5..50 m, default 4)" },
               help: "draft (unpinned): interactive UI panel / HUD / live leaderboard display driven by viewer-mode expressions and ephemeral ui-act. Note: bare var names resolve on this entity or its enclosing object-root (make a child panel with part: true or put object-root: {} on the parent, or reference '<id>/var:<k>' explicitly)" },
  // ---- C-10: shader, instances, lod-group (unpinned drafts) ----
  shader:      { unpinned: true, on: "thing", keyed: "optional", key: "instance", maxKeys: 8, perceived: true, plot: "looks",
               help: "draft (unpinned, C-10): custom TSL/Shadertoy shader ({code, lang?, slot?, lit?, params?, textures?, last?, feedbackSize?, boundsPad?, fallback?, description?}); validated by shared/c10-validate.js" },
  instances:   { unpinned: true, on: "thing", perceived: true, plot: "props",
               help: "draft (unpinned, C-10): instanced copies ({at?, scatter?, ground?, original?, collide?, colorJitter?, hidden?, each?}); collide:true capped at 256 copies" },
  "lod-group": { unpinned: true, on: "thing", perceived: true, plot: "looks",
               help: "draft (unpinned, C-10): screen-size LOD transitions ({levels: [{model, size}], cullBelow?, bias?, crossfade?}); Level 0 is primary geometry" },
  // ---- C-11: portal, fog-volume, particle-effect, render (unpinned drafts) ----
  portal:      { unpinned: true, on: "thing", perceived: true, plot: "looks", refPaths: { to: "ref" },
               help: "draft (unpinned, C-11): live 180-deg Y-flipped portal to another entity ({to, reach?, tint?, layers?, important?, priority?}); refuses self-loop and unknown targets" },
  "fog-volume": { unpinned: true, on: "thing", perceived: true, plot: "looks",
               help: "draft (unpinned, C-11): analytic depth-clipped fog hull paired with sibling zone ({density?, color?, emissive?, emissiveStrength?, edgeFade?, heightFalloff?})" },
  "particle-effect": { unpinned: true, on: "world", keyed: true, key: "instance", maxKeys: 64, perceived: true,
               help: "draft (unpinned, C-11): named custom particle effect definition on @world (refuses reserved weather keys 'inherit' and 'clear')" },
  render:      { unpinned: true, on: "thing", perceived: true, plot: "looks",
               help: "draft (unpinned, C-11): per-entity render extensions ({castShadow?, receiveShadow?, view?, mask?, maxDistance?, standIn?, sortBias?}); mask:'hide-behind' refused inside plots" },
  // ---- C-14: animation, character parts, soft bodies, camera (unpinned drafts) ----
  "clip-def":  { unpinned: true, on: "both", keyed: true, key: "instance", maxKeys: 128, perceived: true, plot: "looks",
               help: "draft (unpinned, C-14): lexical animation clip definition ({duration, fps?, loop?, tracks?, blob?}); track keys accept {t, v, ease?} or [t, v, ease?]" },
  "anim-layer": { unpinned: true, on: "thing", keyed: true, key: "instance", maxKeys: 32, perceived: true, plot: "looks",
               help: "draft (unpinned, C-14): sequential animation layer ({kind: clip|states|blend|pose, order?, mix?, from?, weight?, bones?, fadeIn?, fadeOut?, speed?, ...}); blend accepts blend or clips; states accepts per-state or top-level go with if or when" },
  morphs:      { unpinned: true, on: "thing", perceived: true, plot: "looks",
               help: "draft (unpinned, C-14): blendshape / morph target weights (Record<string, -1..2>, <= 64)" },
  avatar:      { unpinned: true, on: "thing", perceived: true, plot: "looks",
               help: "draft (unpinned, C-14): empty marker ({}) meaning a body can bind to this object-root; locomotion/face/control/ragdoll are separate optional components" },
  locomotion:  { unpinned: true, on: "thing", perceived: true, plot: "looks",
               help: "draft (unpinned, C-14): optional locomotion clip map on an avatar ({idle?, walk?, run?, sprint?, jump?, fall?, swim?, fly?, sit?, climb?, walkToRunSpeed?, groundShadow?})" },
  face:        { unpinned: true, on: "thing", keyed: true, key: "instance", maxKeys: 8, perceived: true, plot: "looks",
               help: "draft (unpinned, C-14): optional per-head face/gaze/blink/viseme map on an avatar ({gaze?, blink?, mouth?, input?, talk?, talkThreshold?})" },
  control:     { unpinned: true, on: "thing", keyed: true, key: "instance", maxKeys: 64, perceived: true, plot: "looks",
               help: "draft (unpinned, C-14): wearer menu control on an avatar ({kind?, label, show?, hide?, morphs?, var?, varY?, min?, max?, group?, saved?})" },
  "spring-bone": { unpinned: true, on: "thing", keyed: true, key: "instance", maxKeys: 32, perceived: true, plot: "looks",
               help: "draft (unpinned, C-14): VRM-compatible spring bone chain ({v: 1, joints, center?, colliders?, stiffness?, gravityPower?, gravityDir?, dragForce?, hitRadius?})" },
  ragdoll:     { unpinned: true, on: "thing", perceived: true, plot: "looks",
               help: "draft (unpinned, C-14): optional ragdoll physics parameters on an avatar ({enabled?, stiffness?, damping?})" },
  rope:        { unpinned: true, on: "thing", perceived: true, plot: "props", refPaths: { from: "ref", to: "ref" },
               help: "draft (unpinned, C-14): catenary rope ({from?, to?, points?, length?, radius?, segments?, stiffness?, damping?, slack?, sag?, color? (0xRRGGBB; #hex normalized on write), material?, gravity?, lit?, soft?})" },
  line:        { unpinned: true, on: "thing", perceived: true, plot: "looks", refPaths: { from: "ref", to: "ref" },
               help: "draft (unpinned, C-14): polyline ribbon ({points | (from & to), width?, color? (0xRRGGBB; #hex normalized on write), opacity?, closed?, dashed?, dashSize?, gapSize?, space?, lit?})" },
  trail:       { unpinned: true, on: "thing", perceived: true, plot: "looks",
               help: "draft (unpinned, C-14): motion trail ribbon ({lifetime?, width?, minStep?, maxPoints?, color?, endColor?, opacity?, taper?, emitting?, localOffset?, lit?})" },
  cloth:       { unpinned: true, on: "thing", perceived: true, plot: "looks",
               help: "draft (unpinned, C-14): soft cloth simulation ({pinned?: top|corners|left|paint:<k>, stiffness?, bendStiffness?, damping?, wind?, gravity?, mass?, substeps?, colliders?, size?, mesh?, soft?})" },
  camera:      { unpinned: true, on: "thing", perceived: true, plot: "looks", refPaths: { "rig.subject": "ref" },
               help: "draft (unpinned, C-14): placed camera ({projection?, fov?, orthoHeight?, near?, far?, layers?, lens?, view?, rig?})" },
};

for (const [name, what] of Object.entries({
  "anim-pose": "a pose: one frame, only the bones it names (a station's or a grabbable's anim may name one)",
  "anim-clip": "an animation clip (more than one key) and its playhead; when it has a shape, its own mode (once | loop | hold) and the bodyMode it asks for are fields of it (the agent's anim reads both)",
  "anim-states": "an animation state machine (states, transitions, params driving clips)",
  "spring-joint": "a spring between two bodies",
})) COMPONENTS[name] = { status: "reserved", instead: "nothing yet: the name is held for a shape that isn't settled. A namespaced name of your own (such as example.org/<name>) is kept and shown, though nothing here acts on it", help: `reserved: ${what}. Not written yet` };
COMPONENTS["body-owner"] = { status: "reserved", on: "thing", instead: "nothing yet: avatar entity trees aren't built",
  help: "reserved: on a body root, the identity that owns the body (its wearer, or the world for a lent body), stamped by the authority at wear and never set by a request; every entity under the root is that person's (PROTOCOL §7a)" };
COMPONENTS["edit-grant"] = { status: "reserved", on: "thing", keyed: true, key: "instance", instead: "nothing yet: avatar entity trees aren't built",
  help: "reserved: keyed by an identity, on a body root, in the WEARER's log: {until?, scope?: 'subtree' | [ids]} lets that person edit the body without build; revoking (deleting it) stops future edits, never past ones; a co-editor gets attribution, not rights (PROTOCOL §7a)" };
COMPONENTS["avatar-deny"] = { status: "reserved", on: "world", instead: "nothing yet: avatar entity trees aren't built",
  help: "reserved: on @world, {ids?, hashes?}: avatars this world refuses at arrive (the world may refuse a body, never edit one; PROTOCOL §7a)" };

export const STATUSES = {
  trial: "admitted, but its shape may still change during the alpha (about a year); stored values are translated or repaired where they can be",
  "trial-kernel": "the kernel (the log envelope and kinds, the fold's operations, the identity grammar, the version, and the two components every reader rests on: roles and access, each as its field shape only): it may still change during the alpha, but never by a re-pin with an acknowledgement alone: the same change must carry a translator, a changelog line and vectors an old reader refuses and a new one folds (shared/protocol/kernel-spec.js; test/protocol/kernel-check.ts)",
  reserved: "the name is held for a shape that isn't settled: every write of it is refused",
  stable: "promised: its meaning never changes; it only grows by additions",
};
for (const d of Object.values(COMPONENTS)) d.status ??= "trial";
/** A name's status (trial | trial-kernel | reserved | stable), or null for a name the registry doesn't know. */
export const statusOf = (comp) => { const d = defOf(comp); return d ? d.status ?? "trial" : null; };

export const baseOf = (comp) => { const i = String(comp).indexOf(":"); return i < 0 ? String(comp) : String(comp).slice(0, i); };
export const isNamespaced = (comp) => baseOf(comp).includes("/");
/** The registered name a base answers to (itself, or the name that lists it as an alias), or null. */
export function registered(base) {
  if (Object.hasOwn(COMPONENTS, base)) return base;
  if (!base.includes("/")) return null;
  for (const [k, d] of Object.entries(COMPONENTS)) if (d.aliases?.includes(base)) return k;
  return null;
}
/** The definition a component name is checked against (an alias reaches its registered name's), or undefined. */
export const defOf = (comp) => { const r = registered(baseOf(comp)); return r ? COMPONENTS[r] : undefined; };
/** One spelling per meaning: an alias read as its registered name (its key kept). Renderers that read by name use this. */
export const canonicalName = (comp) => { const b = baseOf(comp), r = registered(b); return r && r !== b ? r + String(comp).slice(b.length) : String(comp); };
/** What a versioned name replaces (light@2 → light), from its definition; null if it says nothing. */
export const supersedes = (comp) => defOf(comp)?.supersedes ?? null;
/** The ONE reader of a versioned name (§4). For a base name on a record's components `c`:
 *  the newest registered `<name>@<n>` that is WRITTEN on c wins; else a written `<name>` keeps its own meaning; else the
 *  newest registered definition's defaults. Returns {name, value, def}: `value` is what's written (or null), `def` the
 *  definition whose defaults fill the gaps. Readers never hand-code `c["x@2"] ?? c.x`: a second @n would copy the chain.
 *  No @n is registered yet; the first one also implements carry-forward on write (spec/PROTOCOL.md §4, R 11-12). */
export function resolveVersioned(c, base) {
  const versions = Object.keys(COMPONENTS).filter((k) => k === base || k.startsWith(base + "@"))
    .sort((a, b) => (Number(a.split("@")[1] ?? 0)) - (Number(b.split("@")[1] ?? 0)));
  for (let i = versions.length - 1; i >= 0; i--) { const k = versions[i]; if (c && c[k] != null) return { name: k, value: c[k], def: COMPONENTS[k] }; }
  const newest = versions[versions.length - 1]; return { name: newest, value: null, def: COMPONENTS[newest] };
}

export const REF_TYPES = new Set(["ref", "refs", "person", "people", "target", "scope", "prefixed"]);
const REF_PREFIX = /^(camera|video|canvas|ink|audio|mic|inside):(.+)$/;
/** [{path: ["field", …], type}] for every reference-bearing field of a name (its scope's ids included). */
export function refFields(comp) {
  const d = defOf(comp); if (!d) return [];
  const out = Object.entries(d.fields ?? {}).filter(([, t]) => REF_TYPES.has(t)).map(([f, t]) => ({ path: [f], type: t }));
  for (const [f, t] of Object.entries(d.scopeFields ?? {})) if (REF_TYPES.has(t)) out.push({ path: ["scope", f], type: t });
  for (const [p, t] of Object.entries(d.refPaths ?? {})) out.push({ path: p.split("."), type: t });
  return out;
}
const isBareThingRef = (x) => typeof x === "string" && x !== "" && !x.startsWith("@") && !PERSON_ID.test(x);
/** A script's scope says "self" for the thing it is on, whatever that thing is called. */
const itself = (type, x) => type === "scope" && x === "self";
/** Parse a thing-reference string into `{ id, wrap }` where `wrap(newId)` restores any prefix (`camera:`, `mic:`,
 *  `inside:`, …) or `<id>/<place>` suffix (only on `"prefixed"` / `"target"` fields, never plain `"ref"` fields like
 *  `home.parent.to`), or `null` for non-thing values (`{ person, bone }`, `@words`, `u-…` person IDs). */
function parseThingRef(x, mode = "bare") {
  if (typeof x !== "string" || x === "") return null;
  if (mode === "prefixed" || mode === "target") {
    const pm = REF_PREFIX.exec(x);
    if (pm) {
      const [, prefix, rest] = pm;
      if (!isBareThingRef(rest)) return null;
      return { id: rest, wrap: (y) => `${prefix}:${y}` };
    }
    if (mode === "prefixed") return null;
  }
  if (x.startsWith("@") || PERSON_ID.test(x)) return null;
  if (mode === "target") {
    const slash = x.indexOf("/");
    if (slash > 0 && slash < x.length - 1 && !x.includes("://")) {
      const bare = x.slice(0, slash), suffix = x.slice(slash);
      if (!isBareThingRef(bare)) return null;
      return { id: bare, wrap: (y) => `${y}${suffix}` };
    }
  }
  return { id: x, wrap: (y) => y };
}
const getAt = (v, path) => path.reduce((o, k) => (o && typeof o === "object" && !Array.isArray(o) ? o[k] : undefined), v);
function expandPath(v, path, from = 0) {
  const i = path.indexOf("*", from); if (i < 0) return [path];
  const o = getAt(v, path.slice(0, i)); if (!o || typeof o !== "object" || Array.isArray(o)) return [];
  return Object.keys(o).flatMap((k) => expandPath(v, [...path.slice(0, i), k, ...path.slice(i + 1)], i + 1));
}
const concrete = (comp, v) => refFields(comp).flatMap(({ path, type }) => expandPath(v, path).map((p) => ({ path: p, type })));
/** Every THING an entity's component value refers to: [{path: "story.marks[1]", id}]. People and @words aren't things. */
export function refsOf(comp, v) {
  const out = []; const name = baseOf(comp);
  if (name === "var" && v && typeof v === "object" && !Array.isArray(v) && v.start !== undefined) {
    if (v.type === "ref") { const p = parseThingRef(v.start, "bare"); if (p) out.push({ path: `${name}.start`, id: p.id }); }
    else if (v.type === "list" && v.of === "ref" && Array.isArray(v.start)) {
      v.start.forEach((y, i) => { const p = parseThingRef(y, "bare"); if (p) out.push({ path: `${name}.start[${i}]`, id: p.id }); });
    }
    return out;
  }
  if (name === "rule" && v && typeof v === "object" && !Array.isArray(v)) {
    const clauses = Array.isArray(v.when) ? v.when : (v.when && typeof v.when === "object" ? [v.when] : []);
    clauses.forEach((cl, i) => {
      if (!cl || typeof cl !== "object") return;
      const p = parseThingRef(cl.from, "bare");
      if (p) out.push({ path: Array.isArray(v.when) ? `${name}.when[${i}].from` : `${name}.when.from`, id: p.id });
    });
    if (v.inputs && typeof v.inputs === "object" && !Array.isArray(v.inputs)) {
      for (const [ik, iv] of Object.entries(v.inputs)) {
        if (!iv || typeof iv !== "object") continue;
        const p = parseThingRef(iv.of, "bare");
        if (p) out.push({ path: `${name}.inputs.${ik}.of`, id: p.id });
      }
    }
    const walkAct = (list, keyName) => {
      if (!Array.isArray(list)) return;
      list.forEach((act, i) => {
        if (!act || typeof act !== "object") return;
        if (typeof act.id === "string") {
          const p = parseThingRef(act.id, "target");
          if (p) out.push({ path: `${name}.${keyName}[${i}].id`, id: p.id });
        }
      });
    };
    walkAct(v.do, "do");
    walkAct(v.else, "else");
    return out;
  }
  if (name === "state-machine" && v && typeof v === "object" && !Array.isArray(v)) {
    const walkDo = (list, basePath) => {
      if (!Array.isArray(list)) return;
      list.forEach((act, i) => {
        if (!act || typeof act !== "object") return;
        for (const f of ["target", "id", "to", "from", "at"]) {
          if (f === "to" && (act.do === "set" || act.do === "draw" || act.do === "go")) continue;
          if (f === "from" && act.do === "draw") continue;
          const x = act[f];
          if (typeof x !== "string" || x === "self") continue;
          const p = parseThingRef(x, "target");
          if (p) out.push({ path: `${basePath}[${i}].${f}`, id: p.id });
        }
        if (Array.isArray(act.ids)) {
          act.ids.forEach((x, j) => {
            if (typeof x !== "string" || x === "self") return;
            const p = parseThingRef(x, "bare");
            if (p) out.push({ path: `${basePath}[${i}].ids[${j}]`, id: p.id });
          });
        }
      });
    };
    if (v.states && typeof v.states === "object" && !Array.isArray(v.states)) {
      for (const [sName, sDef] of Object.entries(v.states)) {
        if (!sDef || typeof sDef !== "object") continue;
        if (Array.isArray(sDef.go)) {
          sDef.go.forEach((g, gi) => {
            const clauses = Array.isArray(g?.when) ? g.when : (g?.when && typeof g.when === "object" ? [g.when] : []);
            clauses.forEach((cl, ci) => {
              if (!cl || typeof cl !== "object" || cl.from === "self") return;
              const p = parseThingRef(cl.from, "bare");
              if (p) out.push({ path: `${name}.states.${sName}.go[${gi}].when[${ci}].from`, id: p.id });
            });
          });
        }
        walkDo(sDef.enter, `${name}.states.${sName}.enter`);
        walkDo(sDef.leave, `${name}.states.${sName}.leave`);
      }
    }
    return out;
  }
  if (name === "bind" && v && typeof v === "object" && !Array.isArray(v)) {
    if (v.inputs && typeof v.inputs === "object" && !Array.isArray(v.inputs)) {
      for (const [ik, iv] of Object.entries(v.inputs)) {
        if (!iv || typeof iv !== "object" || iv.of === "self") continue;
        const p = parseThingRef(iv.of, "bare");
        if (p) out.push({ path: `${name}.inputs.${ik}.of`, id: p.id });
      }
    }
    return out;
  }
  if (name === "timeline" && v && typeof v === "object" && !Array.isArray(v)) {
    if (Array.isArray(v.tracks)) {
      v.tracks.forEach((tr, i) => {
        if (!tr || typeof tr !== "object" || tr.id === "self") return;
        const p = parseThingRef(tr.id, "bare");
        if (p) out.push({ path: `${name}.tracks[${i}].id`, id: p.id });
      });
    }
    if (Array.isArray(v.trackRefs)) {
      v.trackRefs.forEach((x, i) => {
        if (typeof x !== "string" || x === "self") return;
        const p = parseThingRef(x, "bare");
        if (p) out.push({ path: `${name}.trackRefs[${i}]`, id: p.id });
      });
    }
    return out;
  }
  if (name === "constraint" && v && typeof v === "object" && !Array.isArray(v)) {
    if (Array.isArray(v.follow)) {
      v.follow.forEach((f, i) => {
        if (!f || typeof f !== "object" || typeof f.to !== "string") return;
        const p = parseThingRef(f.to, "target");
        if (p) out.push({ path: `${name}.follow[${i}].to`, id: p.id });
      });
    }
    if (v.distance && typeof v.distance === "object" && typeof v.distance.to === "string") {
      const p = parseThingRef(v.distance.to, "target");
      if (p) out.push({ path: `${name}.distance.to`, id: p.id });
    }
    for (const field of ["target", "source", "spline"]) {
      if (typeof v[field] !== "string") continue;
      const p = parseThingRef(v[field], field === "spline" ? "bare" : "target");
      if (p) out.push({ path: `${name}.${field}`, id: p.id });
    }
    return out;
  }
  for (const { path, type } of concrete(comp, v)) { const x = getAt(v, path); const at = `${name}.${path.join(".")}`;
    const mode = type === "prefixed" ? "prefixed" : type === "target" ? "target" : "bare";
    if (type === "ref" || type === "target" || type === "prefixed") { const p = parseThingRef(x, mode); if (p) out.push({ path: at, id: p.id }); }
    else if ((type === "refs" || type === "scope") && Array.isArray(x)) x.forEach((y, i) => { if (itself(type, y)) return; const p = parseThingRef(y, "bare"); if (p) out.push({ path: `${at}[${i}]`, id: p.id }); }); }
  return out;
}
/** The value with each thing reference x replaced by f(x, path); f returning null drops it (a list entry is removed; a
 *  single reference's field is removed, and if that field is required the whole value goes: `value` is undefined). Returns
 *  {value, dropped: [paths]}. Never touches people, @words, or TargetSpec object forms (`{ person, bone }`). */
export function mapRefs(comp, v, f) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { value: v, dropped: [] };
  const out = copy(v), dropped = []; const d = defOf(comp); const name = baseOf(comp); let gone = false;
  if (name === "var" && out.start !== undefined) {
    if (out.type === "ref") {
      const p = parseThingRef(out.start, "bare");
      if (p) { const y = f(p.id, `${name}.start`); if (y === null) { delete out.start; dropped.push(`${name}.start`); } else out.start = p.wrap(y); }
    } else if (out.type === "list" && out.of === "ref" && Array.isArray(out.start)) {
      const kept = [];
      out.start.forEach((y, i) => {
        const p = parseThingRef(y, "bare");
        if (!p) { kept.push(y); return; }
        const z = f(p.id, `${name}.start[${i}]`);
        if (z === null) dropped.push(`${name}.start[${i}]`);
        else kept.push(p.wrap(z));
      });
      out.start = kept;
    }
    return { value: out, dropped };
  }
  if (name === "rule") {
    const clauses = Array.isArray(out.when) ? out.when : (out.when && typeof out.when === "object" ? [out.when] : []);
    clauses.forEach((cl, i) => {
      if (!cl || typeof cl !== "object") return;
      const p = parseThingRef(cl.from, "bare");
      if (!p) return;
      const at = Array.isArray(out.when) ? `${name}.when[${i}].from` : `${name}.when.from`;
      const y = f(p.id, at);
      if (y === null) { delete cl.from; dropped.push(at); }
      else cl.from = p.wrap(y);
    });
    if (out.inputs && typeof out.inputs === "object" && !Array.isArray(out.inputs)) {
      for (const [ik, iv] of Object.entries(out.inputs)) {
        if (!iv || typeof iv !== "object") continue;
        const p = parseThingRef(iv.of, "bare");
        if (!p) continue;
        const at = `${name}.inputs.${ik}.of`;
        const y = f(p.id, at);
        if (y === null) { delete out.inputs[ik]; dropped.push(at); }
        else iv.of = p.wrap(y);
      }
    }
    const mapAct = (list, keyName) => {
      if (!Array.isArray(list)) return;
      list.forEach((act, i) => {
        if (!act || typeof act !== "object") return;
        if (typeof act.id === "string") {
          const p = parseThingRef(act.id, "target");
          if (p) {
            const at = `${name}.${keyName}[${i}].id`;
            const y = f(p.id, at);
            if (y === null) { delete act.id; dropped.push(at); }
            else act.id = p.wrap(y);
          }
        }
      });
    };
    mapAct(out.do, "do");
    mapAct(out.else, "else");
    return { value: out, dropped };
  }
  if (name === "state-machine") {
    const mapDo = (list, basePath) => {
      if (!Array.isArray(list)) return;
      list.forEach((act, i) => {
        if (!act || typeof act !== "object") return;
        for (const field of ["target", "id", "to", "from", "at"]) {
          if (field === "to" && (act.do === "set" || act.do === "draw" || act.do === "go")) continue;
          if (field === "from" && act.do === "draw") continue;
          const x = act[field];
          if (typeof x !== "string" || x === "self") continue;
          const p = parseThingRef(x, "target");
          if (!p) continue;
          const at = `${basePath}[${i}].${field}`;
          const y = f(p.id, at);
          if (y === null) { delete act[field]; dropped.push(at); }
          else act[field] = p.wrap(y);
        }
        if (Array.isArray(act.ids)) {
          const kept = [];
          act.ids.forEach((x, j) => {
            if (typeof x !== "string" || x === "self") { kept.push(x); return; }
            const p = parseThingRef(x, "bare");
            if (!p) { kept.push(x); return; }
            const at = `${basePath}[${i}].ids[${j}]`;
            const z = f(p.id, at);
            if (z === null) dropped.push(at);
            else kept.push(p.wrap(z));
          });
          act.ids = kept;
        }
      });
    };
    if (out.states && typeof out.states === "object" && !Array.isArray(out.states)) {
      for (const [sName, sDef] of Object.entries(out.states)) {
        if (!sDef || typeof sDef !== "object") continue;
        if (Array.isArray(sDef.go)) {
          sDef.go.forEach((g, gi) => {
            const clauses = Array.isArray(g?.when) ? g.when : (g?.when && typeof g.when === "object" ? [g.when] : []);
            clauses.forEach((cl, ci) => {
              if (!cl || typeof cl !== "object" || cl.from === "self") return;
              const p = parseThingRef(cl.from, "bare");
              if (!p) return;
              const at = `${name}.states.${sName}.go[${gi}].when[${ci}].from`;
              const y = f(p.id, at);
              if (y === null) { delete cl.from; dropped.push(at); }
              else cl.from = p.wrap(y);
            });
          });
        }
        mapDo(sDef.enter, `${name}.states.${sName}.enter`);
        mapDo(sDef.leave, `${name}.states.${sName}.leave`);
      }
    }
    return { value: out, dropped };
  }
  if (name === "bind") {
    if (out.inputs && typeof out.inputs === "object" && !Array.isArray(out.inputs)) {
      for (const [ik, iv] of Object.entries(out.inputs)) {
        if (!iv || typeof iv !== "object" || iv.of === "self") continue;
        const p = parseThingRef(iv.of, "bare");
        if (!p) continue;
        const at = `${name}.inputs.${ik}.of`;
        const y = f(p.id, at);
        if (y === null) { delete iv.of; dropped.push(at); }
        else iv.of = p.wrap(y);
      }
    }
    return { value: out, dropped };
  }
  if (name === "timeline") {
    if (Array.isArray(out.tracks)) {
      out.tracks.forEach((tr, i) => {
        if (!tr || typeof tr !== "object" || tr.id === "self") return;
        const p = parseThingRef(tr.id, "bare");
        if (!p) return;
        const at = `${name}.tracks[${i}].id`;
        const y = f(p.id, at);
        if (y === null) { delete tr.id; dropped.push(at); }
        else tr.id = p.wrap(y);
      });
    }
    if (Array.isArray(out.trackRefs)) {
      const kept = [];
      out.trackRefs.forEach((x, i) => {
        if (typeof x !== "string" || x === "self") { kept.push(x); return; }
        const p = parseThingRef(x, "bare");
        if (!p) { kept.push(x); return; }
        const at = `${name}.trackRefs[${i}]`;
        const z = f(p.id, at);
        if (z === null) dropped.push(at);
        else kept.push(p.wrap(z));
      });
      out.trackRefs = kept;
    }
    return { value: out, dropped };
  }
  if (name === "constraint") {
    if (Array.isArray(out.follow)) {
      const kept = [];
      out.follow.forEach((item, i) => {
        if (!item || typeof item !== "object" || typeof item.to !== "string") { kept.push(item); return; }
        const p = parseThingRef(item.to, "target");
        if (!p) { kept.push(item); return; }
        const at = `${name}.follow[${i}].to`;
        const y = f(p.id, at);
        if (y === null) dropped.push(at);
        else kept.push({ ...item, to: p.wrap(y) });
      });
      out.follow = kept;
      if ((out.type ?? "follow") === "follow" && kept.length === 0) gone = true;
    }
    if (out.distance && typeof out.distance === "object" && typeof out.distance.to === "string") {
      const p = parseThingRef(out.distance.to, "target");
      if (p) {
        const y = f(p.id, `${name}.distance.to`);
        if (y === null) { delete out.distance; dropped.push(`${name}.distance.to`); }
        else out.distance.to = p.wrap(y);
      }
    }
    for (const field of ["target", "source", "spline"]) {
      if (typeof out[field] !== "string") continue;
      const p = parseThingRef(out[field], field === "spline" ? "bare" : "target");
      if (!p) continue;
      const y = f(p.id, `${name}.${field}`);
      if (y === null) { delete out[field]; dropped.push(`${name}.${field}`); }
      else out[field] = p.wrap(y);
    }
    return { value: gone ? undefined : out, dropped };
  }
  for (const { path, type } of concrete(comp, v)) {
    const parent = getAt(out, path.slice(0, -1)); const k = path.at(-1); if (!parent || typeof parent !== "object" || Array.isArray(parent)) continue;
    const x = parent[k]; const at = `${name}.${path.join(".")}`;
    const mode = type === "prefixed" ? "prefixed" : type === "target" ? "target" : "bare";
    if (type === "ref" || type === "target" || type === "prefixed") { const p = parseThingRef(x, mode); if (!p) continue; const y = f(p.id, at);
      if (y === null) { delete parent[k]; dropped.push(at); if (path.length === 1 && (d?.required ?? []).includes(k)) gone = true; if (comp === "parent" || baseOf(comp) === "parent") gone = true; }
      else parent[k] = p.wrap(y); }
    else if ((type === "refs" || type === "scope") && Array.isArray(x)) {
      const kept = []; x.forEach((y, i) => { if (itself(type, y)) { kept.push(y); return; } const p = parseThingRef(y, "bare"); if (!p) { kept.push(y); return; } const z = f(p.id, `${at}[${i}]`); if (z === null) dropped.push(`${at}[${i}]`); else kept.push(p.wrap(z)); });
      parent[k] = kept; }
  }
  return { value: gone ? undefined : out, dropped };
}

const copy = (x) => (x && typeof x === "object" ? JSON.parse(JSON.stringify(x)) : x);
export function unitTransform(v) {
  const q = v && typeof v === "object" && !Array.isArray(v) ? v.q : undefined;
  if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) return v;
  const n = Math.hypot(...q); return n >= 1e-6 && Math.abs(n - 1) > 1e-9 ? { ...v, q: q.map((x) => x / n) } : v;
}
/** A value with its definition's defaults written in: `defaults`, then each `when` rule that holds, never over a field
 *  that's there. {value, filled: [fields written]}. A non-object value, or a name with no definition, comes back as it is. */
/** Why a spot's cone is refused, or null: its inner angle must be below its cone half-angle (the edge softens from inner out
 *  to the cone; three draws an inner at or past the cone as no softening at all). A light that isn't a spot reads neither. */
/** The fields each kind of light reads (its docs: a sun has no reach, only a spot a cone). One table for the Light card's rows,
 *  the editor's refusal and the door's resolve (authority/writes.js), which drops what a kind doesn't read, as Godot's Change Type. */
export const LIGHT_READS = Object.freeze({
  point: Object.freeze(["kind", "color", "intensity", "range", "decay", "shadows", "size", "important", "daytime", "bakeMode"]),
  spot: Object.freeze(["kind", "color", "intensity", "range", "decay", "angle", "inner", "cookie", "shadows", "size", "important", "daytime", "bakeMode"]),
  directional: Object.freeze(["kind", "color", "intensity", "skyMode", "atmosphere", "angularDistance"]),
});
/** The kinds that read a light field, in words ("spot", "point or spot"). */
export const lightReaders = (k) => Object.keys(LIGHT_READS).filter((kind) => LIGHT_READS[kind].includes(k)).join(" or ");
/** A light of `kind` with every default written in (the registry's `when` rules): the one place a kind's defaults are read. */
export const lightDefault = (kind = "point") => materialize("light", { kind: Object.hasOwn(LIGHT_READS, kind) ? kind : "point" }).value;
/** Why a spot's cone can't be, or null. `was`, the light as stored: a cone this write does not change is carried as it is. */
export function spotConeRefusal(v, was = null) {
  if (!v || v.kind !== "spot" || typeof v.angle !== "number" || typeof v.inner !== "number" || v.inner < v.angle) return null;
  if (was && was.kind === v.kind && was.angle === v.angle && was.inner === v.inner) return null;
  const deg = (r) => `${+(r * 180 / Math.PI).toFixed(1)}°`;
  return `a spot's inner angle (${deg(v.inner)}) must be smaller than its cone half-angle (${deg(v.angle)}). The edge softens between the two angles. Lower the inner angle, or widen the cone`;
}
export function materialize(comp, v) {
  const def = defOf(comp);
  if (!def || !v || typeof v !== "object" || Array.isArray(v)) return { value: v, filled: [] };
  if (comp === "transform") v = unitTransform(v);
  const out = { ...v }, filled = [];
  const put = (set) => { for (const [k, x] of Object.entries(set)) if (!(k in out)) { out[k] = copy(x); filled.push(k); } };
  if (def.defaults) put(def.defaults);
  for (const r of def.when ?? []) {
    if (r.if && !Object.entries(r.if).every(([k, x]) => out[k] === x)) continue;
    if (r.absent && r.absent.some((k) => k in out)) continue;
    put(r.set);
  }
  if (comp === "sky" && out.color !== undefined) out.color = withGradientDefaults(out.color);
  return { value: out, filled };
}
/** A stored value without the fields its definition has dropped: what a merge onto it carries forward. Used for `sky`,
 *  whose old defaults wrote exposure and fog into every stored sky before they moved to `environment`; a weather change
 *  or a merge onto such a sky would otherwise carry them into a write the door refuses. Shallow; a non-object comes back
 *  as it is. */
export function withoutDropped(comp, v) {
  if (comp === "sky") v = skyWithColor(v);   // the old gradient is carried as the colour it is read as
  const d = defOf(comp), gone = Object.keys(d?.dropped ?? {}), renamed = d?.renamed ?? {};
  if (!gone.length || !v || typeof v !== "object" || Array.isArray(v) || !gone.some((k) => k in v)) return v;
  const out = { ...v };
  for (const [oldK, newK] of Object.entries(renamed)) if (oldK in out && !(newK in out)) out[newK] = out[oldK];
  for (const k of gone) delete out[k];
  return out;
}
/** Every default a name can write (its `defaults` and every `when` rule's), for tools that ask "is this one written?" */
export const defaultsOf = (name) => { const d = COMPONENTS[name]; return Object.assign({}, d?.defaults ?? {}, ...(d?.when ?? []).map((r) => r.set)); };

export function pinOf() {
  const out = {};
  for (const [name, d] of Object.entries(COMPONENTS)) {
    if (d.unpinned) continue;
    // whether every visitor is sent it (perceive.js): the most consequential fact the registry holds, so it is pinned
    const p = { status: d.status ?? "trial", perceived: d.perceived === true };
    if (d.type) p.type = d.type;
    if (d.fields) p.fields = { ...d.fields };
    if (d.defaults) p.defaults = copy(d.defaults);
    if (d.when) p.when = copy(d.when);
    if (d.enums) p.enums = copy(d.enums);
    if (d.ranges) p.ranges = copy(d.ranges);
    if (d.maxLen !== undefined) p.maxLen = d.maxLen;
    if (d.required) p.required = [...d.required];
    if (d.keyPattern) p.keyPattern = d.keyPattern;
    if (d.itemEnums) p.itemEnums = copy(d.itemEnums);
    if (d.scopeFields) p.scopeFields = { ...d.scopeFields };
    if (d.writtenBy) p.writtenBy = d.writtenBy;
    if (d.maxKeys !== undefined) p.maxKeys = d.maxKeys;
    if (d.absentMeans) p.absentMeans = { ...d.absentMeans };
    if (d.docs) p.docs = Object.fromEntries(Object.entries(d.docs).filter(([f]) => Object.hasOwn(d.fields ?? {}, f) || d.map !== undefined));
    if (d.units) p.units = copy(d.units);
    if (d.grammar) p.grammar = { ...d.grammar };
    if (d.vocab) p.vocab = copy(d.vocab);
    if (d.keyed !== undefined) p.keyed = d.keyed;
    if (d.on) p.on = d.on;
    if (d.handlers) p.handlers = Object.fromEntries(Object.entries(d.handlers).map(([k, h]) => [k, Object.keys(h.args ?? {})]));
    if (d.reservedKinds) p.reservedKinds = Object.keys(d.reservedKinds);
    if (d.reservedFields) p.reservedFields = [...d.reservedFields];
    if (d.nestedEnums) p.nestedEnums = copy(d.nestedEnums);
    if (d.looks !== undefined) p.looks = d.looks === true ? true : [...d.looks];
    if (d.play !== undefined) p.play = d.play === true ? true : [...d.play];
    out[name] = p;
  }
  return out;
}
const LOWER = (r) => (r.gt !== undefined ? [r.gt, 1] : r.min !== undefined ? [r.min, 0] : null);
function narrows(a = {}, b = {}) {
  const la = LOWER(a), lb = LOWER(b);
  if (lb && (!la || lb[0] > la[0] || (lb[0] === la[0] && lb[1] > la[1]))) return "its lower bound rose";
  for (const k of ["max", "maxLen", "maxItems"]) if (b[k] !== undefined && (a[k] === undefined || b[k] < a[k])) return `its ${k} fell`;
  return null;
}
/** Every break between a pin and now, as [{name, status, text}]: removals, changes and narrowings (additions aren't).
 *  status is the PIN's (what was promised): trial or reserved breaks may be re-pinned with an acknowledgement, stable never. */
export function pinBreakList(pin, now = pinOf()) {
  const out = [], j = (x) => JSON.stringify(x);
  for (const [name, p] of Object.entries(pin)) {
    const status = p.status ?? "trial"; const push = (text) => out.push({ name, status, text });
    const n = now[name]; if (!n) { push(`${name}: the name is gone (stored values need a repair or a translation; a stable name never goes)`); continue; }
    if (p.status !== undefined && p.status !== n.status) push(`${name}: status ${p.status} → ${n.status}`);
    // either way is a break: to perception sends every visitor what was how a thing was made; to inspection takes from
    // every visitor's client what it drew
    if (p.perceived !== undefined && p.perceived !== n.perceived) push(`${name}: ${p.perceived ? "perception → inspection (visitors are no longer sent it)" : "inspection → perception (every visitor is now sent it)"}`);
    for (const k of ["type", "keyed", "on"]) if (p[k] !== undefined && j(p[k]) !== j(n[k])) push(`${name}: ${k} ${j(p[k])} → ${j(n[k])}`);
    for (const [f, t] of Object.entries(p.fields ?? {})) if (n.fields?.[f] !== t) push(`${name}.${f}: type ${t} → ${n.fields?.[f] ?? "gone"}`);
    for (const [f, v] of Object.entries(p.defaults ?? {})) if (j(n.defaults?.[f]) !== j(v)) push(`${name}.${f}: default ${j(v)} → ${j(n.defaults?.[f]) ?? "gone"}`);
    for (const r of p.when ?? []) if (!(n.when ?? []).some((q) => j(q.if) === j(r.if) && j(q.absent) === j(r.absent) && Object.entries(r.set).every(([f, v]) => j(q.set?.[f]) === j(v)))) push(`${name}: a conditional default changed: ${j(r)}`);
    for (const [f, vals] of Object.entries(p.enums ?? {})) for (const x of vals) if (!(n.enums?.[f] ?? []).includes(x)) push(`${name}.${f}: ${j(x)} is no longer allowed`);
    if (p.status !== undefined) for (const f of new Set([...Object.keys(p.ranges ?? {}), ...Object.keys(n.ranges ?? {})])) { const why = narrows(p.ranges?.[f], n.ranges?.[f]);
      if (why && Object.hasOwn(p.fields ?? {}, f)) push(`${name}.${f}: its range narrowed (${why}): ${j(p.ranges?.[f] ?? {})} → ${j(n.ranges?.[f])}`); }
    if (p.status !== undefined && n.maxLen !== undefined && (p.maxLen === undefined || n.maxLen < p.maxLen)) push(`${name}: maxLen ${p.maxLen ?? "none"} → ${n.maxLen}`);
    for (const [f, vals] of Object.entries(p.itemEnums ?? {})) for (const x of vals) if (!(n.itemEnums?.[f] ?? []).includes(x)) push(`${name}.${f}[]: ${j(x)} is no longer allowed`);
    for (const f of p.reservedFields ?? []) if (!(n.reservedFields ?? []).includes(f) && !Object.hasOwn(n.fields ?? {}, f)) push(`${name}.${f}: a reserved field is gone (its name is no longer held)`);
    for (const [f, vals] of Object.entries(p.nestedEnums ?? {})) for (const x of vals) if (!(n.nestedEnums?.[f] ?? []).includes(x)) push(`${name}.${f}: ${j(x)} is no longer allowed`);
    for (const [f, t] of Object.entries(p.scopeFields ?? {})) if (n.scopeFields?.[f] !== t) push(`${name}.scope.${f}: type ${t} → ${n.scopeFields?.[f] ?? "gone"}`);
    if (p.status !== undefined && n.writtenBy !== undefined && n.writtenBy !== p.writtenBy) push(`${name}: now written by ${n.writtenBy} only`);
    if (p.status !== undefined && n.keyPattern !== undefined && n.keyPattern !== p.keyPattern) push(`${name}: keys ${p.keyPattern ?? "any"} → ${n.keyPattern}`);
    if (p.status !== undefined && n.maxKeys !== undefined && (p.maxKeys === undefined || n.maxKeys < p.maxKeys)) push(`${name}: maxKeys ${p.maxKeys ?? "none"} → ${n.maxKeys}`);
    if (p.status !== undefined) for (const f of n.required ?? []) if (!(p.required ?? []).includes(f) && Object.hasOwn(p.fields ?? {}, f)) push(`${name}.${f}: now required`);
    for (const [f, m] of Object.entries(p.absentMeans ?? {})) if (n.absentMeans?.[f] !== m) push(`${name}.${f}: its meaning of absence ${j(m)} → ${j(n.absentMeans?.[f]) ?? "gone"}`);
    const judged = (f) => (!p.fields && !n.fields) || Object.hasOwn(n.fields ?? {}, f);
    for (const [f, m] of Object.entries(p.docs ?? {})) if (judged(f) && n.docs?.[f] !== m) push(`${name}.${f}: its meaning ${j(m)} → ${j(n.docs?.[f]) ?? "gone"}`);
    for (const [f, u] of Object.entries(p.units ?? {})) if (judged(f) && j(n.units?.[f]) !== j(u)) push(`${name}.${f}: its unit ${j(u)} → ${j(n.units?.[f]) ?? "gone"}`);
    for (const [f, g] of Object.entries(p.grammar ?? {})) if (n.grammar?.[f] !== g) push(`${name}.${f}: grammar ${g} → ${n.grammar?.[f] ?? "gone"}`);
    for (const [f, v] of Object.entries(p.vocab ?? {})) if (j(n.vocab?.[f]) !== j(v)) push(`${name}.${f}: vocabulary ${j(v)} → ${j(n.vocab?.[f]) ?? "gone"}`);
    for (const [k, args] of Object.entries(p.handlers ?? {})) { if (!n.handlers?.[k]) { push(`${name}: handler kind ${k} is gone`); continue; }
      for (const a of args) if (!n.handlers[k].includes(a)) push(`${name}.${k}: handler arg ${a} is gone`); }
    for (const k of ["looks", "play"]) {
      if (p[k] === undefined) continue;
      if (n[k] === undefined) { push(`${name}: ${k} is gone (was ${j(p[k])})`); continue; }
      if (p[k] === true) { if (n[k] !== true) push(`${name}: ${k} narrowed from true → ${j(n[k])}`); continue; }
      if (n[k] === true) continue;
      if (Array.isArray(p[k])) for (const f of p[k]) if (!Array.isArray(n[k]) || !n[k].includes(f)) push(`${name}.${k}: ${j(f)} is no longer allowed`);
    }
    // PROTOCOL §4 (D11): a reserved name's promotion is its first registration with fields, so no older value lacks them
    if (p.status !== "reserved") for (const f of Object.keys(n.fields ?? {})) if (!Object.hasOwn(p.fields ?? {}, f) && !(typeof n.absentMeans?.[f] === "string" && n.absentMeans[f].trim()))
      push(`${name}.${f}: added after ${name} was first registered, with no meaning of absence (absentMeans.${f}: what an older value without it means)`);
  }
  return out;
}
/** What changed meaning between a pin and now, as lines. [] = nothing. */
export const pinBreaks = (pin, now = pinOf()) => pinBreakList(pin, now).map((b) => b.text);
/** May `now` be re-pinned over `pin`? {ok, why?, changelog?}: with no breaks, yes; with breaks only on trial or reserved
 *  names, only with an acknowledgement (`ack`, the why), and the changelog line to write says what and why; a stable
 *  name's break, never. `date` stamps the changelog line. */
export function pinVerdict(pin, now = pinOf(), ack = null, date = new Date().toISOString().slice(0, 10)) {
  const breaks = pinBreakList(pin, now);
  const stable = breaks.filter((b) => b.status === "stable");
  if (stable.length) return { ok: false, breaks, why: `these change a STABLE name's meaning (a changed meaning is a new versioned name; no acknowledgement re-pins it):\n  ${stable.map((b) => b.text).join("\n  ")}` };
  const why = typeof ack === "string" ? ack.trim() : "";
  if (breaks.length && !why) return { ok: false, breaks, why: `these change a trial or reserved name (allowed during the alpha, but never silently): re-pin with --ack "<why>", which writes spec/REGISTRY-CHANGELOG.md:\n  ${breaks.map((b) => b.text).join("\n  ")}` };
  return { ok: true, breaks, ...(why ? { changelog: `- ${date}: ${why}${breaks.length ? `\n${breaks.map((b) => `  - ${b.text}`).join("\n")}` : ""}\n` } : {}) };
}

/** A field's range ({min?, gt?, max?}) as the door judges a number against it, and the words it refuses with. `fmt`
 *  writes each bound (the editor's degrees); without it the bounds read as the door has always written them. */
export const outOfRange = (r, n) => (r.min !== undefined && n < r.min) || (r.gt !== undefined && n <= r.gt) || (r.max !== undefined && n > r.max);
export const rangeWords = (r, fmt) => [r.gt !== undefined ? `> ${fmt ? fmt(r.gt) : r.gt}` : r.min !== undefined ? `≥ ${fmt ? fmt(r.min) : r.min}` : "", r.max !== undefined ? `≤ ${fmt ? fmt(r.max) : +r.max.toFixed(4)}` : ""].filter(Boolean).join(" and ");

/** What moves from a thing to its body part when its origin is set elsewhere (objects.js originPlan): what is drawn or
 *  placed in the thing's own frame, so it stays where it was in the world, and physics, whose shape is a measurement of
 *  the model. A keyed part motion (motion:<slot>) goes with the model it moves. Everything else (identity, behaviour,
 *  motion) stays on the thing. What stays and is placed in its own frame says so in its def: `frame` maps a field path
 *  ("*" is each key or item; "" the whole component) to "point" or "points", which move with the origin, or to why the
 *  origin can't move while it's there; `hostFrame` does the same for a child's field placed in its parent's frame. */
export const BODY_COMPONENTS = Object.freeze(["model", "mesh", "material", "light", "sound", "text", "particles", "picture", "decal", "video", "physics"]);
export const PENDULUM = { type: "pendulum", axis: [1, 0, 0], amp: 0, period: 2.4, damp: 0.08, maxAmp: 0.9, phase: 0 };

import { COMPONENTS } from "./component-spec.js";
import { isNum } from "./is.js";
import { bodyRangeWords, BLAST } from "./phys-const.js";
const xz = { type: "xz", doc: "[x, z] in metres (ground position; y comes from what's below)" };
const ref = (doc) => ({ type: "id", doc });
const target = (doc) => ({ type: "id|xz", doc });
export const PLACE_MODES = ["on", "beside", "hang", "against", "near", "at"];
export const BATCH_OPS = ["create", "set", "delete", "place", "turn", "sky", "weather"];
export const VERBSPEC = {
  place: {
    doc: "put a thing somewhere by saying where it goes relative to other things; the authority solves the numbers",
    oneOf: PLACE_MODES,
    args: {
      id: ref("the thing to move"),
      on: { ...ref("put it on this thing's surface"), example: { id: "lamp-1", on: "table-1" } },
      beside: { ...ref("next to this thing, on the same support, backs flush"), example: { id: "book-2", beside: "book-1" } },
      hang: { ...ref("hang it below this thing (a frame, a beam)"), example: { id: "swing-1", hang: "frame-1", height: 0.45 } },
      against: { ...ref("back against this thing's face (a wall)"), example: { id: "shelf-1", against: "wall-n" } },
      near: { ...ref("on the floor near this thing"), example: { id: "chair-1", near: "table-1", facing: "table-1" } },
      at: { ...xz, example: { id: "crate-1", at: [2, -1] } },
      facing: { ...target("turn its front (+Z) toward this thing or [x, z] point"), modes: ["on", "near", "at", "hang"] },
      away: { type: "bool", doc: "with facing: turn its back to the target instead", modes: ["on", "near", "at", "hang"] },
      level: { type: "int", doc: "which surface of an `on` target (0 = lowest; default highest)", modes: ["on"] },
      offset: { ...xz, doc: "[dx, dz] from the surface's centre", modes: ["on"] },
      side: { type: "enum", values: ["left", "right", 1, -1], doc: "beside: left|right; against: 1|-1 = which face", modes: ["beside", "against"] },
      gap: { type: "number", doc: "metres of clearance", modes: ["beside", "against", "near"] },
      height: { type: "number", doc: "metres above the ground: hang (seat height), against (wall-mount height)", modes: ["hang", "against"] },
      along: { type: "number", doc: "metres along the target's width from its centre", modes: ["hang", "against"] },
      lying: { type: "bool", doc: "rest it on its largest face (a book laid flat); the authority handles the tilt", modes: ["on", "at", "near"] },
      attach: { type: "bool", doc: "ride with what it's placed on (default true for on/beside/hang/against-with-height)" },
      dry: { type: "bool", doc: "preview only" },
    },
  },
  undo: { doc: "take back an act: your latest (bare), one by its act number, or one you tagged with label. You may undo your own acts. A builder whose role may edit others' work (editOthers) may undo the acts of builders and of participants with the basic role. An owner may undo anyone's acts. No one may undo the acts of someone above them.",
    args: { act: { type: "int", doc: "the act's number (history and inspect show them); someone else's needs the rank to revert it" }, label: { type: "string", doc: "the label you gave a batch" },
      actor: { type: "string", doc: "owners: roll back everything this person did since `since` (their identity; history shows it)" }, since: { type: "any", doc: "with actor: a version {seq, head} (history gives them)" },
      confirm: { type: "bool", doc: "with actor: needed to roll back more than 20 acts" }, dry: { type: "bool" } },
    example: { act: 42 } },
  history: { doc: "what happened, newest first. With id: that one thing's acts (who, when, which components), a page at a time; the reply's next goes in before to page back. Without id: the world's latest entries (oldest first in the page), filtered by verbs, paged with before or after. inspect's touched says who last changed each component within the recent window (beyond = unchanged since before that act: page history for older)",
    args: { id: ref("one thing (omit for the whole world)"), limit: { type: "int", doc: "acts per page (with id: default 5, at most 50; without: default 12)" }, before: { type: "int", doc: "continue from here: the previous reply's next (older than this seq)" },
      after: { type: "int", doc: "without id: newer than this seq, oldest first (the reply's next continues)" }, verbs: { type: "any", doc: "without id: only entries with one of these verbs or kinds (an imported entry matches its original verb: 'comp', 'mount')" } } },
  turn: {
    doc: "rotate a thing by an angle about an axis: in its own axes (space 'object', the default), its parent's, or the world's; about its pivot when it has one (the pivot stays put), else its origin",
    args: { id: ref("the thing to turn"), axis: { type: "any", doc: "'x', 'y', 'z' or [x, y, z]" }, deg: { type: "number", doc: "degrees; positive = counter-clockwise looking down the axis" },
      space: { type: "enum", values: ["object", "parent", "world"], doc: "whose axes: its own (default), its parent's, the world's" }, about: { type: "enum", values: ["pivot", "origin"], doc: "default: pivot if it has one" }, dry: { type: "bool", doc: "preview only" } },
    required: ["id", "axis", "deg"], example: { id: "plank-1", axis: "x", deg: 30, space: "object" } },
  create: {
    doc: "make a new thing; optionally place it in the same step",
    args: { id: { type: "string", doc: "leave it out: the authority mints every id. A placeholder '$name' is accepted: refs to it in the same request (a batch) resolve, and the reply's ids map gives the id it became; any other id is refused" }, model: { type: "string", doc: "a model from find {kind: 'model'}" },
      components: { type: "object", doc: "component values; see schema" }, part: { type: "bool", doc: "With part: true, the new thing becomes a part of the object above it (it gets no object-root)" }, from: { type: "string", doc: "a blueprint hash (find {kind: 'blueprint'}), or a thing's id to duplicate it with what's attached to it" },
      at: { type: "any", doc: "where: [x, z] on the ground, [x, y, z] exactly, or {pos, yaw|q} (yaw in radians about +Y: 0 faces +Z, 1.5708 a quarter turn); with from, {pos, yaw|q} only (a duplicate's is local to the source's parent; default 0.5 m along x). Not with place" }, place: { type: "object", doc: "a place request without id", example: { model: "chair", place: { near: "table-1", facing: "table-1" } } }, dry: { type: "bool" } },
  },
  set: { doc: "replace a component's value (merge: true patches only the fields you send)", args: { id: ref("the thing"), component: { type: "string" }, value: { type: "any" }, merge: { type: "bool" }, force: { type: "bool", doc: "@world.physics-engine only: cut even with things in flight (they freeze where they are)" }, base: { type: "any", doc: "the version you read, {seq, head} (inspect → versions; never a bare seq); refused if someone changed it since, or if it isn't this world's history" }, dry: { type: "bool" } }, required: ["id", "component"],
    example: { id: "lamp-1", component: "light", value: { range: 8 }, merge: true } },
  delete: { doc: "remove a thing (with its children) or one component", args: { id: ref("the thing"), component: { type: "string" }, force: { type: "bool", doc: "@world.physics-engine only: cut even with things in flight" }, dry: { type: "bool" } }, required: ["id"] },
  move: { doc: "walk your body somewhere (presence: not recorded). Things you hold come with you. The authority tracks your body: about 6 m/s, 4 m at most in one go, not through walls. Arriving is presence (nothing is logged); teleport: true is an act on the record, and can't carry things", args: { to: { type: "any", doc: "[x, y, z] in metres (y = the floor you stand on, usually 0)" }, teleport: { type: "bool", doc: "jump there (recorded; refused while holding; a world may limit arrivals to its spawn)" }, reason: { type: "string", doc: "with teleport: 'below-bounds', a body that fell below @world.bounds.min.y sent back to an arrival place (Unreal KillZ; recorded; only when the authority last knew the body below the bounds, one step's slack; never from a seat)" }, height: { type: "number", doc: "your body's standing height in metres (0.5-4), as your own walker measures it: where water reaches on you (a short body swims sooner). Kept until you send another" }, scale: { type: "number", doc: "your body's size (0.5-2, as the size slider): its step, its haul-out and its box grow with it. Kept until you send another" } }, required: ["to"],
    example: { to: [0, 0, 1.5] } },
  drive: { doc: "steer the hull you're at the helm of (presence: not recorded): send its next pose as your client moved it. The authority checks it against the hull's drive (maxSpeed, turnRate, climbRate, with slack) and its own collider against what's solid; a refused step answers with the pose that stands (drive from there). The last accepted pose is committed as the system's act when you get up, every few seconds, and when your steps stop", args: { id: ref("the hull (a thing with drive) whose helm you occupy"), pos: { type: "any", doc: "[x, y, z]: its transform's pos (its parent's frame)" }, q: { type: "any", doc: "[x, y, z, w]: its transform's orientation (a unit quaternion)" } }, required: ["id", "pos", "q"], example: { id: "sub-1", pos: [26, -18, 61], q: [0, -0.7071, 0, 0.7071] } },
  grab: { doc: "pick something up (within its grabbable.range of your hand, default 1.5 m). Things with a grabbable component, or physics {kind: 'dynamic'} (then physics.who decides who may); inspect shows how it's held. You can catch a thing in the air. Grabbing what you already hold with your other hand takes it in both (twoHanded) or swaps hands", args: { id: ref("the thing"),
      hand: { type: "enum", values: ["left", "right"], doc: "which hand (default right, or the grip's own hand)" }, grip: { type: "string", doc: "one of its grabbable.grips by name (default: the first that suits the hand)" },
      offset: { type: "any", doc: "{pos: [x, y, z], q: [x, y, z, w]}: where it sits in your hand (the palm's frame), for a thing with no grips: a VR hand sends where it took hold" } }, required: ["id"],
    example: { id: "ball-1" } },
  put: { doc: "set down what you're holding, or put it into a socket (to, socket?). Leave pos out to set it straight down onto whatever's below your hand (or below at: [x, z]); or give pos (what a VR hand would): the authority checks it like any write (not inside things, not floating, within reach)", args: { id: ref("the thing you hold"), pos: { type: "any", doc: "[x, y, z]: where its origin goes" }, at: { type: "any", doc: "[x, z]: or just where on the floor: it is set there, on whatever is below, its bottom resting on it" }, q: { type: "any", doc: "[x, y, z, w] (optional)" }, to: ref("put it INTO a socket of this thing (or this socket itself): its accepts and the thing's grabbable.fits must share a keyword; within your reach, not the socket's radius; not with pos or at"), socket: { type: "string", doc: "with to: which socket, by name (default: the first free one that fits)" } }, required: ["id"],
    example: { id: "ball-1" } },
  throw: { doc: "let go of what you're holding with a velocity; physics (if the world runs it) decides where it lands, and the log records where it came to rest", args: { id: ref("the thing you hold"), v: { type: "any", doc: "[x, y, z] in m/s (+y is up); 20 m/s max" }, pos: { type: "any", doc: "[x, y, z]: where your hand lets go (a VR hand, or the hand you see); within reach. Default: the authority's hand" }, w: { type: "any", doc: "[x, y, z]: its spin as the hand let go, rad/s about world axes (optional; recorded, and carried in the launch; eidosim spins the body with it)" }, t: { type: "number", doc: "when the hand let go, on the authority's clock (the client's estimate, ms; optional; recorded for checks and smoothing, never a backdated sim input)" }, q: { type: "any", doc: "[x, y, z, w]: the thing's orientation as let go (a unit quaternion; optional). The launch carries it, so a client predicting its own throw folds the same inputs" } }, required: ["id", "v"],
    example: { id: "ball-1", v: [0, 3, 4] } },
  drop: { doc: "let go of what you're holding: it falls (with physics), or is set straight down (without); its grabbable may send it home, into a socket that accepts it, or leave it where you let go", args: { id: ref("the thing you hold"), pos: { type: "any", doc: "[x, y, z]: where your hand lets go; within reach" }, hand: { type: "enum", values: ["left", "right"], doc: "let go with this hand only (of a thing held in both: the other keeps it)" }, w: { type: "any", doc: "[x, y, z]: its spin as the hand let go, rad/s about world axes (optional; recorded, and carried in the launch; eidosim spins the body with it)" }, t: { type: "number", doc: "when the hand let go, on the authority's clock (the client's estimate, ms; optional; recorded for checks and smoothing, never a backdated sim input)" }, q: { type: "any", doc: "[x, y, z, w]: the thing's orientation as let go (a unit quaternion; optional). The launch carries it, so a client predicting its own throw folds the same inputs" } }, required: ["id"], example: { id: "ball-1" } },
  punt: { doc: "send a loose thing beside your body (low by it, or in the air beside you: a volley) into flight with a velocity. Only things with physics {kind: 'dynamic'}; who may is physics.who (default basic). Needs the world to run physics", args: { id: ref("the thing"), power: { type: "number", doc: "m/s along the line from where you stand through it, lifted (default 4: a hop; 10: hard)" }, v: { type: "any", doc: "or exactly [x, y, z] in m/s (20 max)" }, contact: { type: "bool", doc: "true: a moving body's contact push (what a client sends when its body moves into the thing): needs v, along the ground at most what a 70 kg body's push passes to the thing's mass (3 m/s at most), from a body against the thing, never a thing beneath the body, already moving, or one that would move someone (occupied, or sliding into them)" } }, was: { dir: "'v', [x, y, z] in m/s (main's dir gave only the way; v gives the speed too)", shove: "contact: true (a moving body's push)" }, required: ["id"],
    example: { id: "ball-1", power: 6 } },
  force: { doc: `a blast (/boom), cast from anywhere: every body the falloff still reaches with ${BLAST.min} m/s or more is knocked over through its own consent (as body {kind: 'shove'}), ${bodyRangeWords()}; and in a world that runs physics the nearest ${BLAST.things} loose things (physics {kind: 'dynamic'}) it reaches so are punted outward through punt's own gates (one that is refused gives its place to none further off); linear falloff to the rim. Builders and up. Bodies are presence: the reply counts them`, args: { at: { type: "any", doc: "[x, y, z]: the blast's centre" }, radius: { type: "number", doc: "m, 0.5–30 (default 4)" }, power: { type: "number", doc: "m/s at the centre, 0.2–12 (default 3)" } }, required: ["at"],
    example: { at: [0, 0, 0], radius: 4, power: 3 } },
  warn: { doc: "warn someone: a record in the moderator log, and a notice they must dismiss. Needs mute, kick or ban; they must rank below you", args: { who: { type: "string", doc: "their identity (u-…)" }, reason: { type: "string", doc: "why (they see it)" } }, required: ["who", "reason"], example: { who: "u-…", reason: "please keep it friendly" } },
  mute: { doc: "mute someone's voice and/or chat for everyone, for a while (at most 7 days). Needs mute; they must rank below you", args: { who: { type: "string", doc: "their identity" }, minutes: { type: "number", doc: "how long: 5, 60, 1440…" }, channels: { type: "any", doc: "['voice'], ['chat'] or both (default both)" }, reason: { type: "string" } }, required: ["who", "minutes"], example: { who: "u-…", minutes: 60, channels: ["voice"], reason: "spam" } },
  unmute: { doc: "end a mute early (its author, an owner, or someone who outranks its author)", args: { who: { type: "string" } }, required: ["who"] },
  kick: { doc: "remove someone now; they may come straight back (a ban keeps someone out). Needs kick; they must rank below you; never an owner", args: { who: { type: "string" }, minutes: { type: "number", doc: "The minutes argument is refused, because a kick has no length. To keep someone out for a time, use ban {days}." }, reason: { type: "string" } }, required: ["who"], example: { who: "u-…", reason: "harassment" } },
  ban: { doc: "keep someone out: for days, or until lifted (leave days out). Needs ban; they must rank below you; never an owner", args: { who: { type: "string" }, days: { type: "number", doc: "1, 7, 30… (leave out for until lifted)" }, reason: { type: "string" } }, required: ["who"], example: { who: "u-…", days: 7, reason: "spam" } },
  unban: { doc: "lift a ban: its author, an owner, or a ban holder who outranks its author", args: { who: { type: "string" } }, required: ["who"] },
  modlog: { doc: "the moderation log, newest first, with role changes merged in (needs a moderation power)", args: { who: { type: "string", doc: "only this person" }, before: { type: "number", doc: "older than this ts (the reply's next)" }, limit: { type: "int" } } },
  bans: { doc: "who is banned or muted now, and bans that ended (needs a moderation power)", args: {} },
  leave: { doc: "leave the world: whatever you hold is dropped (the server sends this when you disconnect)", args: {} },
  vacate: { doc: "get off the socket you occupy (presence: never logged). Pass socket (the socket id you are leaving) so a late vacate cannot take you off a newer seat", args: { socket: { type: "string", doc: "the socket id you are leaving (when named, clears occupancy only if you still occupy that socket)" } }, example: { socket: "seat-1" } },
  wait: { doc: "what physics did lately: things in flight, things that came to rest in the last minute, and any not yet on the record", args: {} },
  consent: { doc: "your body's consent (presence: never logged). Bare: read it (your two gates, your allow and block lists, this world's defaults for the gates) and the refused tries on you from the last day (attempts; blocked: those by people on your block list). move and touch each turn a gate on or off; allow, block and unlist put one person on a list or take them off. A listed person's answer is always theirs: allow is yes and block is no, whatever the gates say (block wins). clear ends active incoming reaches aimed at your body right now without changing your gates or lists (idempotent; optional limb; to keep someone off, block them). Only you change yours", args: {
      move: { type: "any", doc: "true | false: whether anyone may move your body — shove you (a /boom's force too), drag, carry, seat or occupy you (classes shove, displace)" },
      touch: { type: "any", doc: "true | false: whether anyone may touch your body (intimate points too), pose it, or reach inside your personal space (classes near, touch, intimate, pose)" },
      space: { type: "number", doc: "0..1.5 m (default 0.35 m, 0 = off): personal-space margin around your coarse body volume for coordinate reaches (class near, governed by your touch gate and allow/block lists; private to you)" },
      allow: { type: "any", doc: "an identity who always may, every class, whatever your gates say (takes them off block)" }, block: { type: "any", doc: "an identity who never may, whatever your gates say (takes them off allow)" },
      unlist: { type: "any", doc: "an identity taken off both lists: your gates answer them again" },
      clear: { type: "any", doc: "true (every active incoming reach aimed at you) or one reacher's name/identity: clears their incoming reach(es) immediately without changing your standing consent" },
      limb: { type: "string", doc: "with clear: clear only this limb (leftHand, rightHand, leftFoot, rightFoot)" },
      switch: { type: "any", doc: "This argument is retired, and move and touch replace it." }, deny: { type: "any", doc: "This argument is retired, and block replaces it." }, class: { type: "any", doc: "This argument is retired, because a list now covers every class." }, for: { type: "any", doc: "This argument is retired, because a list stands until you change it." },
      answer: { type: "any", doc: "This argument is retired, because nothing asks for an answer now." }, yes: { type: "any", doc: "retired" },
      preset: { type: "any", doc: "retired" }, set: { type: "any", doc: "retired" }, pause: { type: "any", doc: "This argument is retired. Set move and touch to false in its place." },
      friend: { type: "any", doc: "retired" }, unfriend: { type: "any", doc: "retired" }, delegate: { type: "any", doc: "retired" }, undelegate: { type: "any", doc: "retired" }, of: { type: "any", doc: "retired" } }, example: { touch: true } },
  body: { doc: "act on another body (pose, anim, shove, drag, occupy, carry): their consent decides, at once (their lists, then their move gate for shove, drag, occupy, carry and their touch gate for pose, anim)", args: {
      to: { type: "any", doc: "their identity" }, kind: { type: "any", doc: "pose | anim | shove | drag | occupy | carry" }, spec: { type: "any", doc: "what the act carries (a pose, a clip)" } },
    required: ["to", "kind"], example: { to: "u-…", kind: "pose", spec: { clip: "wave" } } },
  reach: { doc: "touch someone: a named contact point on them, or a world point at their body; judged by where the hand lands (touch or intimate, both behind their touch gate) against their consent", args: {
      who: { type: "any", doc: "their identity" }, point: { type: "any", doc: "a contact point (shoulder_l, hand_r, …)" }, at: { type: "any", doc: "[x, y, z]: a world point instead" } },
    example: { who: "u-…", point: "shoulder_l" } },
  inbox: { doc: "what reached your body since you last asked (acts done to it, revocations, your refused reaches, a seat let go), then empty", args: {} },
  "create-world": { doc: "found this world (you become its owner)", args: { title: { type: "any", doc: "its name" }, text: { type: "any", doc: "a line about it" },
      template: { type: "enum", values: ["empty", "outdoor"], doc: "starting scene: 'empty' (default: dark construct with tiled ground and key light) or 'outdoor' (flat terrain and morning sky)" },
      from: { type: "any", doc: "a fork or reset: {world: sha256:…, head, seq?, name?}" }, ownerKey: { type: "any", doc: "your own governance key, ed25519:<base64url> (PROTOCOL §13)" }, requires: { type: "any", doc: "the feature ids a reader must implement to read it (sorted namespace:name@major; PROTOCOL §13 genesis). When the list is left out, a new world has object roots (eidoverse:object-root@1). When the list is empty, it has no features" }, dry: { type: "bool" } }, example: { title: "the meadow" } },
  help: { doc: "what the authority answers: every verb, or one verb's arguments with examples", args: { verb: { type: "string", doc: "one verb" } }, example: { verb: "place" } },
  look: { doc: "what's here: the things (a tree, the first `limit`), and the bodies (your own consent table and who touches you; of others, where they are)", args: { limit: { type: "number", doc: "things shown (default 40, at most 500)" } } },
  inspect: { doc: "one thing in full: its components, versions, who touched what lately, its children, what it offers you", args: { id: ref("the thing") }, required: ["id"] },
  measure: { doc: "a thing's box, size, front and surfaces", args: { id: ref("the thing") }, required: ["id"] },
  find: { doc: "models this server has (query narrows), or this world's blueprints (kind: 'blueprint')", args: { kind: { type: "string", doc: "model (default) | blueprint" }, query: { type: "string" } }, example: { kind: "model", query: "chair" } },
  lint: { doc: "warnings about one thing, or the whole world (overlaps, floating things, references that name nothing)", args: { id: ref("one thing (omit for all)") } },
  schema: { doc: "the component registry: every component, or one, with its fields, defaults, ranges and status", args: { component: { type: "string" } }, example: { component: "light" } },
  publish: { doc: "save a thing (with what hangs on it), or several, as a blueprint of this world (@world.blueprints:<hash>)", args: { from: { type: "any", doc: "a thing's id, or a list of them" }, name: { type: "any", doc: "what it's called" },
      unwire: { type: "bool", doc: "publish even though links point outside: each is dropped and listed" }, dry: { type: "bool" } }, required: ["from"], example: { from: "lamp-1", name: "reading lamp" } },
  update: { doc: "move a blueprint copy to a newer version of its blueprint, keeping its own overrides", args: { copy: ref("the copy's root"), to: { type: "any", doc: "the newer blueprint's hash" },
      resolve: { type: "any", doc: "{\"<id>.<component>.<field>\": 'yours'|'theirs'} for parts changed on both sides ({\"<id>.<component>\": …} for a whole value)" }, dry: { type: "bool" } }, required: ["copy", "to"] },
  say: { doc: "chat: a line everyone here sees (to: addressed to one person; everyone still sees it)", args: { text: { type: "any", doc: "the words (at most 8192 characters)" }, to: { type: "any", doc: "one person's identity (addressed, still public: everyone sees it)" },
      lang: { type: "any", doc: "optional BCP 47 language tag (at most 35 ASCII characters, e.g. 'en', 'ja', 'pt-BR'); absent = unknown, never English" },
      spoken: { type: "any", doc: "true: the words were voice-performed, by anyone (a person reading through TTS or a voice leg alike: it says how the words were performed, never what a participant is; display only)" }, utt: { type: "any", doc: "with spoken: the utterance counter" }, t0: { type: "any", doc: "with spoken: when it started (ms)" } }, required: ["text"], example: { text: "hello" } },
  caption: { doc: "one line of a screen's captions (if its captioners name you), or end: true to clear it", args: { id: ref("the screen"), session: { type: "any", doc: "the UTC time the captioner attached, a hyphen, 2–16 letters or digits" },
      n: { type: "any", doc: "the line's number in the session" }, t0: { type: "any" }, t1: { type: "any" }, text: { type: "any" }, speaker: { type: "any" }, title: { type: "any" }, end: { type: "any" },
      gen: { type: "any", doc: "stamped by the server from the connection (a captioner's leg generation)" }, dry: { type: "bool" } }, required: ["id"] },
  upload: { doc: "store a script's source (text) or a particle effect (effect); the reply's src goes in script:<name>", args: { text: { type: "any", doc: "JavaScript (docs/guide/SCRIPTS.md)" }, effect: { type: "any", doc: "a particle effect document" }, dry: { type: "bool" } } },
  effect: { doc: "a particle effect by name (an Essential) or address (sha256:…)", args: { name: { type: "any" } }, required: ["name"], example: { name: "sparks" } },
  adopt: { doc: "take on a script someone else sponsors (it then runs on your rights)", args: { id: ref("the thing"), script: { type: "any", doc: "its name (script:<name>)" }, base: { type: "any", doc: "the version you read" }, dry: { type: "bool" } }, required: ["id", "script"] },
  scripts: { doc: "the scripts here and their status; with id + script + test, run one dry on a test event", args: { id: ref("one thing"), script: { type: "any" }, test: { type: "any", doc: "an event {on: 'use'|'tick'|'wake'|'say'|'enter'|'leave'|'grab'|'release'|'changed:<comp>', …}" } } },
  sky: { doc: "set the sky (the authority stamps its clock): every field of the sky component", args: skyArgs(), was: skyWas() },
  weather: { doc: "a weather change, merged onto the standing sky (keepSky: false starts fresh)", args: skyArgs(), was: skyWas() },
  sculpt: { doc: "one brush stroke on the ground (builders): raise or lower it along a path, flatten it to one height, or smooth it. The authority works the stroke out against the ground as it stands and writes the sculpted tiles it changes (@world's terrain-tile:<i>-<j>); undo takes a raise or a lower back from under later raises and lowers",
    args: { brush: { type: "enum", values: ["raise", "lower", "flatten", "smooth"], doc: "raise | lower (by strength metres) | flatten (to height) | smooth (toward the ground round each spot)" },
      path: { type: "any", doc: "where: [[x, z], …], 1–256 points in world metres (one point is a dab, more are a line the brush follows); absent: where your body stands" },
      radius: { type: "number", doc: "how far the brush reaches from the path, metres (0.25–64); it fades to nothing there" },
      strength: { type: "number", doc: "raise, lower: metres at the path (up to 100). flatten, smooth: how far to go, 0–1 (absent: all the way)" },
      height: { type: "number", doc: "flatten: the height to bring the ground to, metres (absent: the ground's own at the path's first point)" },
      label: { type: "any", doc: "a name undo {label} can find it by" }, dry: { type: "bool" } },
    required: ["brush", "radius"], example: { brush: "lower", path: [[12, -4]], radius: 3, strength: 0.4 } },
  batch: { doc: `several writes as ONE request (one undo): requests [{verb, args}…] of ${BATCH_OPS.join(", ")}`, args: { requests: { type: "any", doc: "[{verb, args}, …]" }, ops: { type: "any", doc: "retired spelling of requests (refused, with the pointer)" }, label: { type: "any", doc: "a name undo {label} can find it by" }, dry: { type: "bool" } }, required: [] },
  "fork-copy": { doc: "a fork's copy of its parent's state (the server's own, while forking; never a person's request)", args: { requests: { type: "any" } } },
  use: { doc: "do something to a thing (inspect shows what it offers you). While you hold it, use {id} with no action fires its grabbable.use (its down; args {phase: 'up'} its up)", args: { id: ref("the thing"), action: { type: "string" }, args: { type: "object" }, dry: { type: "bool", doc: "preview only: what it would write (a script runs dry); nothing is logged" } }, required: ["id"],
    example: { id: "door-1", action: "open" } },
  var: { ephemeral: true, doc: "set a variable (var:<name>) in the play overlay (not logged). Resolves on the named thing, its object-root, or @world", args: { id: ref("the thing (or '@world') to start lookup from"), name: { type: "string", doc: "the variable name (<name> in var:<name>)" }, value: { type: "any", doc: "the new value (checked against the variable's type and bounds)" }, for: { type: "string", doc: "for per: 'person' variables: whose value to set (default: you; another person needs edit rights and must be present or known to this world)" } }, required: ["id", "name", "value"],
    example: { id: "board-1", name: "score", value: 3 } },
  "constraint-switch": { doc: "switch a follow constraint:<key> to follow[to] with weight 1 (others 0) and compute its target-frame offset so the thing does not jump", args: { id: ref("the constrained thing"), key: { type: "string", doc: "the constraint key (<key> in constraint:<key>)" }, to: { type: "int", doc: "index into constraint.follow (0..3)" }, dry: { type: "bool" } }, required: ["id", "key", "to"],
    example: { id: "lantern-1", key: "carry", to: 1 } },
  "item-save": { ephemeral: true, doc: "export a thing and its subtree (<= 512 parts) into a portable content-addressed item bundle (0 actorIds, deterministic itemHash)", args: { id: ref("the root thing to save"), name: { type: "string", doc: "optional display name stored in note.json (not hashed)" } }, required: ["id"],
    example: { id: "chair-1", name: "Oak Chair" } },
  "item-place": { doc: "unpack a portable item bundle into this world with copy-of provenance, ref rebinding, and preset copy-inlining", args: { item: { type: "any", doc: "itemJson object or sha256:<64> blob hash" }, pos: { type: "any", doc: "optional [x, y, z] placement position" }, yaw: { type: "number", doc: "optional placement yaw in radians" }, parent: { type: "id", doc: "optional parent entity id" }, keepScripts: { type: "bool", doc: "keep script:* components (requires scripts permission; default false strips them)" }, keepWorldRules: { type: "bool", doc: "keep @world rules (requires editWorld permission; default false strips them)" }, dry: { type: "bool" } }, required: ["item"],
    example: { item: "sha256:...", pos: [0, 0, 0] } },
  pull: { ephemeral: true, doc: "pull or release a lever, dial, slider, drawer, or wheel (live state in w.play, not logged)", args: { id: ref("the lever thing"), to: { type: "any", doc: "target normalized value 0..1 (clamped and snapped to steps), 'next' (advance one step), or 'release' (let go; snaps to start if release: 'return')" } }, required: ["id", "to"],
    example: { id: "lever-1", to: 0.7 } },
  note: { ephemeral: true, doc: "play or release a note on an instrument (ephemeral, unlogged; phase: 'off' always succeeds to prevent stuck notes)", args: { id: ref("the instrument thing"), note: { type: "number", doc: "MIDI note number (0..127; snapped to instrument.scale on phase: 'on')" }, velocity: { type: "number", doc: "note velocity 0..1 (default 0.8)" }, phase: { type: "enum", values: ["on", "off"], doc: "'on' starts a note; 'off' releases it (always permitted)" } }, required: ["id", "note", "phase"],
    example: { id: "piano-1", note: 60, velocity: 0.8, phase: "on" } },
  "ui-act": { ephemeral: true, doc: "activate a control on a ui-canvas (ephemeral, unlogged; fires a 'ui' event)", args: { id: ref("the entity or @world hosting the ui-canvas"), canvas: { type: "string", doc: "optional keyed ui-canvas:<k> slug (omit for unkeyed ui-canvas)" }, node: { type: "string", doc: "UiNode id being activated" }, action: { type: "string", doc: "optional action name (defaults to node.action)" }, value: { type: "any", doc: "optional control value (e.g. text-input string, slider number, toggle bool)" } }, required: ["id", "node"],
    example: { id: "board-1", node: "reset-btn", action: "reset" } },
};
// Request words held for a shape that isn't built (PROTOCOL §7a: the avatar guard rails). The authority refuses each by name
// (`reserved`), never as an unknown verb, so nobody ships a client that sends one with a guessed shape.
export const RESERVED_VERBS = Object.freeze({
  arrive: { args: { wearing: { type: "any", doc: "{avatar, hash}: the body a person arrives wearing; the world records only this, never the body's parts (they live in the wearer's log)" } },
    why: "reserved (PROTOCOL §7a): avatar entity trees aren't built; arriving is a body's first move today" },
});
export const REMOVED_VERBS = Object.freeze({
  whisper: { why: "speech in a world is public and arrival-only: everyone present hears a say, the world's log keeps it, and only the world's admins read it back. Direct messages will live at the identity level (client and profile), not in world chat",
    fix: "say it to everyone here (say {text, to} addresses one person in public), or reach them outside the world" },
  ...Object.fromEntries(Object.entries({
    mount: ["riding is a socket now", "occupy {to, socket?} (the agent's tool; a human's /occupy) puts your body on a socket; a thing rides another with set {id, component: \"parent\", value: {to}}"],
    dismount: ["riding is a socket now", "vacate {} (the agent's tool; a human's /vacate) gets your body off; delete {id, component: \"parent\"} lets a riding thing go where it stands"],
    spawn: ["things are created now", "create {model, at?} (the authority mints the id; components: {label} names it)"],
    remove: ["things are deleted now", "delete {id}"],
    light: ["a light is a component now", "create {components: {light: {color, intensity, range}}} makes one; set {id, component: \"light\", value} changes one"],
    comp: ["components are set now", "set {id, component: <type>, value: <data>}; delete {id, component: <type>} for data: null"],
    motion: ["motion is a component now", "set {id, component: \"motion\", value: {type, …}}"],
    behavior: ["scripts are components now", "upload {text} stores the source; set {id, component: \"script:<name>\", value: {src, …}} binds it; delete {id, component: \"script:<name>\"} unbinds it"],
    asset: ["the world's assets are a component now", "set {id: \"@world\", component: \"assets:<name>\", value: {name, path}}"],
    terrain: ["the terrain is a component now", "set {id: \"@world\", component: \"terrain\", value: {…}} (builders); sculpt {brush, path, radius} for a stroke"],
    grass: ["grass is a component now", "set {id: \"@world\", component: \"grass\", value: {…}}; delete {id: \"@world\", component: \"grass\"} mows it"],
    epoch: ["physics is a component now", "set {id: \"@world\", component: \"physics-engine\", value: {engine, tickMs?}} (owner) enters it; delete {id: \"@world\", component: \"physics-engine\"} leaves it"],
    grant: ["roles are components now", "set {id: \"@world\", component: \"roles:<identity>\", value: {role}}; delete {id: \"@world\", component: \"roles:<identity>\"} revokes"],
  }).map(([v, [why, fix]]) => [v, { why: `the old verb set had it; ${why}`, fix }])),
});
function skyWas() { return { clock: "tz (a tz present means the wall clock governs; absent, the rated clock)", weatherSeconds: "transition (seconds)", weatherK: "weatherIntensity", dormantRated: "hours and rate", gradient: "color (stops: the horizon at 0, straight up at 1)", exposure: "environment.tonemapExposure (its own component on @world)", fog: "environment.fogDensity (its own component on @world; a density, 0.018 × the old number)" }; }
function skyArgs() {
  const u = COMPONENTS.sky.units ?? {}, f = Object.fromEntries(Object.keys(COMPONENTS.sky.fields).map((k) => [k, { type: "any", doc: `the sky's ${k}${u[k] ? ` (${u[k] === "rad" ? "radians" : u[k]})` : ""}` }]));
  return { ...f, keepSky: { type: "any", doc: "weather: false discards the standing sky" }, dry: { type: "bool" } };
}
const okType = (spec, v) => {
  switch (spec.type) {
    case "xz": return Array.isArray(v) && v.length === 2 && v.every(isNum);
    case "id": return typeof v === "string" && v.length > 0;
    case "id|xz": return (typeof v === "string" && v.length > 0) || (Array.isArray(v) && v.length === 2 && v.every(isNum));
    case "number": return isNum(v); case "int": return Number.isInteger(v); case "bool": return typeof v === "boolean";
    case "string": return typeof v === "string"; case "object": return v && typeof v === "object" && !Array.isArray(v);
    case "enum": return spec.values.includes(v); default: return true;
  }
};
/** Is k one of a verb's OWN argument names? (`k in args` finds `toString`/`constructor` too.) */
export const ownArg = (args, k) => Object.hasOwn(args, k);
export function validate(verb, a) {
  const T = Object.hasOwn(VERBSPEC, verb) ? VERBSPEC[verb] : null; if (!T) return null;
  const ex = (k) => T.args[k]?.example ?? T.example;
  for (const k of Object.keys(a)) if (!ownArg(T.args, k)) return { code: "unknown-arg", reason: `${verb} has no argument '${k}'`, fix: `${T.was?.[k] ? `'${k}' is now ${T.was[k]}. ` : ""}${verb} takes: ${Object.keys(T.args).join(", ")}`, example: ex(k) };
  for (const k of T.required ?? []) if (a[k] === undefined) return { code: "missing-arg", reason: `${verb} needs '${k}'`, fix: T.args[k]?.doc ? `${k}: ${T.args[k].doc}` : T.doc, example: T.example };
  if (T.oneOf) { const m = T.oneOf.filter((k) => a[k] !== undefined);
    if (m.length !== 1) return { code: "shape", reason: m.length ? `say one of ${m.join(" / ")}, not several` : `${verb} needs one of: ${T.oneOf.join(", ")}`, fix: T.oneOf.map((k) => `${k}: ${T.args[k].doc}`).join("; "), example: T.args[m[0] ?? "on"].example };
    for (const [k, s] of Object.entries(T.args)) if (a[k] !== undefined && s.modes && !s.modes.includes(m[0])) return { code: "doesnt-apply", reason: `'${k}' doesn't apply with '${m[0]}' (it applies with ${s.modes.join(", ")})`, fix: `remove '${k}'${k === "facing" && ["beside", "against"].includes(m[0]) ? `: ${m[0]} sets the facing itself` : ""}`, example: T.args[m[0]].example }; }
  for (const [k, s] of Object.entries(T.args)) if (a[k] !== undefined && !okType(s, a[k])) return { code: "shape", reason: `'${k}' should be ${s.type === "enum" ? `one of ${s.values.join(" | ")}` : s.doc ?? s.type}, got ${JSON.stringify(a[k])}`, fix: s.doc ?? "", example: ex(k) };
  return null;
}
export const isEphemeralVerb = (verb) => Object.hasOwn(VERBSPEC, verb) && VERBSPEC[verb].ephemeral === true;
export function verbHelp(verb) { const T = Object.hasOwn(VERBSPEC, verb) ? VERBSPEC[verb] : null; if (!T) return null;
  return { verb, doc: T.doc, ...(T.ephemeral ? { ephemeral: true } : {}), ...(T.oneOf ? { oneOf: T.oneOf } : {}), args: Object.fromEntries(Object.entries(T.args).map(([k, s]) => [k, { type: s.type === "enum" ? s.values : s.type, doc: s.doc, ...(s.modes ? { onlyWith: s.modes } : {}), ...(s.example ? { example: s.example } : {}) }])), ...(T.example ? { example: T.example } : {}) }; }

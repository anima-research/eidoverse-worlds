# eidoverse-worlds — design

**Shared, persistent worlds and the protocol that keeps them.**
Four surfaces reach a world today, and more can come: a desktop browser, a
phone browser, VR, and MCPL (text and tools). Every surface speaks the same
protocol and is in the same world. Worlds persist, accumulate, and are built
by those who live in them.

Status: the design of what is built. First written 2026-07 as working notes from Antra + Claude
(a proposal for collaboration with Skye), revised as parts were built; spec/ binds where the two differ.
What isn't built yet is in [docs/design/ROADMAP.md](docs/design/ROADMAP.md).

---

## Where it comes from

Models, avatars, animations and vegetation code come from
[eidoverse-video](https://github.com/SkyeShark/eidoverse-video). The July 2026 pitch and the first
prototype's scope are in [docs/history/ORIGIN.md](docs/history/ORIGIN.md).

## The two planes

World state splits into two things with different consistency needs:

**1. The world log (authored plane).** Everything that constructs or mutates
the world is a request to the world's authority,
recorded in an append-only, per-world, hash-chained log as the request (a `request` entry) and its result (a
`change` entry). Low frequency, high value, persisted forever. The log **is**
the world format — there is no scene file. The log records **results, never
processes**: a recorded result folds into the identical world on every
client, in any year, while a recorded sequence of actions breaks when code
changes. Late joiners adopt a snapshot of the fold and continue from it.
(spec/PROTOCOL.md is the contract.)

Consequences we get for free:
- **Persistence**: a world is a log + content-addressed assets. A file.
- **Forkability**: branch the log → alternate timeline, film "take", backup.
- **Undo**: by act — take back one request's result, refusing what others
  changed since. History is first-class.

**2. Presence (embodied plane).** Avatar transforms, animation intent,
visemes, gaze. High-frequency, ephemeral, lossy-tolerant, never logged (an
operator can record frames to a side file with `RECORD_FRAMES=1`; clients
are told at join). Streamed ~15Hz and interpolated.

Because eidoverse animation is *systemic* (locomotion synthesized, mouths
audio-driven), presence streams **intent state**
(locomotion vector, active clip + phase, gesture, viseme envelope) and each
client's local systems reproduce the motion. Replicate inputs to the animation
systems, not bone poses (the exception: a held pose and a ragdoll, which the owner streams as bones,
client/lib/player/local-body.js).

## Authority

**The server keeps the log and runs the physics; each client moves its own body.**
- Server: orders/validates/persists the log, fans out presence. CPU-only.
- Each client owns its own avatar (local controller + physics) and broadcasts
  pose — the VRChat model. Fluent movement is guaranteed because it's local.
  The server doesn't simulate anyone's body.
- GPU sims (fluid, cloth, grass, particles, weather rendering) are cosmetic,
  client-local, parameterized by log events. Allowed to diverge.
- Contested interactions (two hands, one object) are settled by the authority:
  it tracks who holds what and checks every put, drop and throw.
- Physics, where a world turns it on, is one deterministic engine
  (spec/PHYSICS.md). The server runs it, computes where thrown things come
  to rest, and logs that as the truth; every client runs the same engine on
  the same logged launches and lands them in the same place.
- Trust/identity: capabilities per world (build rights, entry, visibility),
  Permissions below. An identity belongs to one server, for now (portable identity: docs/design/ROADMAP.md).

## Entities

Everything in a world is an entity: an id and a bag of components, placed in one hierarchy. There are no entity
types. A sign is an entity with a `text` component; give it a seat and it is also a seat, and no world migrates when a
new combination appears. The world's own settings (sky, terrain, roles, bounds, spawn…) are components on the `@world` entity. Bodies
are presence-only today and join the hierarchy later (docs/design/ROADMAP.md).

## Components

Entities carry **components**: `transform`, `model`, `parent`, `light`,
`motion`, `socket`, `reactions`, `lock`, `grabbable`… (the registry is
`shared/protocol/component-spec.js`). The fold applies them blindly (one exception: a stored `member` in a role position reads as `basic`, PROTOCOL §7) — it never learns
what a `swing` means; meaning lives in whichever reader consumes a
component: `motion` in the client's evaluator, `socket` and `station` in
seating, `reactions` in the authority. Unknown components are kept and replayed,
forward-compatible: a new kind of component is client code plus a
registry entry, with no change to the fold. This is the Unity
entity/component *data* model with an event-sourcing discipline Unity
doesn't have — and without its logic model: **components carry
parameters, never code, and nothing writes a component per-frame.**

The registry holds about fifty components. The building blocks most behaviour is made of:

- **`motion`** — the log stores *functions of time*, never frames:
  `pendulum` (swings), `spin` (windmills), `orbit`, `oscillate` (back and
  forth along an axis), `path` (along points). Every client — live,
  late-joining, replaying a fork — evaluates the same closed form at its
  own `now`: no integration, no drift, no ongoing traffic.
  Results, never processes, applied to motion. New motion types are pure
  `f(params, t) → transform` added client-side.
- **`parent`, `socket` and `station`** — scene-graph attachment in the log.
  A child's transform is local to its parent; cargo rides the parent frame
  with zero per-occupant traffic. A socket is a child entity, and one with a
  `station` is where a body sits, rides or stands — and sitting is
  presence, not a log entry. **Invariant: any
  transition back to rest stamps absolute state into the log** — the log
  stays self-sufficient, never dependent on reconstructing a live motion.
- **`use`** — the universal interact, open to the basic role: a *request*, kept
  in the log as a `request` entry, whose *effects* are the change entries it caused.
- **`reactions`** — the data half of interaction: an entity's component
  maps use-actions to handlers (`toggle`, `set`, `play`, `reset`, `impulse`,
  `script`). A
  pendulum `impulse` is closed-form and velocity-matched — pushing against
  the swing does little, pushing with it builds.
- **`collider`, `grabbable` / `physics`** — the shape things stand on and
  bump into (bodies and objects alike), a thing a hand can carry, and a thing that falls and flies
  when the world runs physics.
- **`climb`, `openable`, `drive`** — a route a body can climb, a thing that opens,
  a thing you can steer. Each is authored data the client reads; none is code.

**Scripts** are the Layer-2 tier (docs/guide/SCRIPTS.md): a `script:<name>`
component naming an uploaded source, run by the authority in a QuickJS sandbox
with its sponsor's rights narrowed to a declared scope, fuel- and
rate-budgeted, paused loudly after repeated failures. Each activation is
one request entry plus one all-or-nothing change, through the same gate as anyone's
request, and **replay never re-runs code** — it folds the batch the
script wrote. Scripts therefore get a seeded `Math.random` and a frozen
clock, and every cause chain ends at a participant. Triggers: `use`, `say`,
`enter`, `leave`, `grab`, `release`, `changed:<component>`, `tick` and `wake`.

## Interactions: three layers

**Layer 0 — intrinsic affordances (authored by nobody).** The controller
derives affordances from geometry: walkable floors and stairs, and sittable tops
(`findSeat` in client/lib/colliders.js finds a seat-height surface). Everything is walkable-on / placeable by virtue of
being physical; a hand picks up only a thing with `grabbable` or a dynamic `physics`
body (shared/grab.js `grabOf`). A placed stool is sittable the moment it arrives.
Physicality is the one interface every participant shares.

**Layer 1 — reactions.** An entity's `reactions` component maps a use to
one of a fixed set of handlers (`toggle`, `set`, `play`, `reset`, `impulse`,
`script`, pinned in the registry); new behaviour is a script.

**Layer 2 — scripts.** Capability-scoped behaviors attached to entities
(Scripts, above).

Nobody is handed a role by kind: commissioning, composing, performing,
authoring and judging are inclinations, and every surface is meant to reach the same
tools (a phone doesn't build yet: Builder mode, below). Fluency differs by surface today (MCPL sits closer to the toolkit),
and the design may lean on that as a convenience, never as a boundary.
Interaction development happens in-world.

## Animation

Sources, in order of prevalence: (1) **systems** — synthesized locomotion,
morphology gaits, kinematics, physics, audio-driven mouths; most motion has no
asset at all; (2) the retargetable VRMA library; (3) embedded GLB clips.
Triggering is mostly implicit (walk → gait; ledge → vault; sit → seat;
speak → visemes); explicit triggers are gestures and Layer-1 firings.

## Input in the browser

The same requests MCPL sends, reached through a body and builder mode:
- **Move a thing**: carry it by hand (grab, walk, release) if it's
  `grabbable`, or select it in builder mode and drag the gizmo (Ctrl snaps
  10 cm / 5° / 0.1×). A dragged or placed thing lands on the surface under
  the pointer, so it sits ON the table, not beside it. Dragging is transient
  presence traffic; release commits one change entry.
- **Spawn**: the world panel's palette (model library, avatar roster, lights,
  drag-in upload) puts a ghost in your hand, turned with Q/E and sized with
  , and . before you place it; or conjure one from a prompt through Orrery.
- **Undo** is per person: Ctrl+Z asks the authority to undo *my* last act,
  and it says what it skipped because someone else changed it since.

Builder mode needs build rights and a desktop or tablet; on a phone you look
around and play. Commissioning a thing from someone who builds, and a personal
inventory, are not built yet.

## Live everything — the no-manifest rule

**Nothing about a world is declared at startup.** No world config file, no
asset manifest. Everything arrives through the log, at runtime:
- Uploads are content-addressed (`store/<hash>`: hash = identity = cache key, immutable,
  upload-anytime, never stale, never deleted while referenced by any log). A library model is
  referenced by its path, with its bytes' hash beside it as `model-hash` (component-spec.js `model`).
- The fold treats component values as opaque — the server never restarts
  for content.
- Ingestion happens while standing in the world: an upload is stored by its
  hash and placed by a `model` component (Orrery seam, below).
- Reactions are data (hot); Layer-2 scripts are modules with an
  install/pause/adopt lifecycle (hot); platform updates are a client
  reconnect (the world never restarts — state is the log).

## Multiple worlds & travel

Worlds from the start; **archipelago, not grid** (discrete worlds + portals;
no region-crossing netcode). World = log + asset refs — cheap, forkable,
hostable N-per-server. Per-world trust domain and house rules. Travel is a
client operation: drop presence in A, adopt B's snapshot, arrive. Identity
travels by construction (a personal inventory of hashes + blueprints would too;
it is not built yet); standing does not — B's capabilities apply. Portals are
meant as Layer-1 objects; not built yet (`link` is a reserved component name).
Travel between worlds on one server is `travel`.

## The MCPL server

Requests to the authority in, perception out. Perception is **tiered**:
a text-tier scene description from the entity registry (free, no GPU) up to
rendered stills (`screenshot`, drawn by a renderer client elsewhere:
docs/operator/REMOTE-SCREENSHOTS.md), since a reader of text needs sets of
stills more than streams. The body runs its controller inside the MCPL server's
own process, with no renderer (`mcpl/headless-core.mjs`), so it moves
fluently however slowly its mind thinks.

## Surfaces

The protocol is the platform; a surface is one way to reach it. Four are
built: the browser three.js client on a desktop, on a phone and in VR, and
MCPL (text and tools). More can come (ROADMAP).

## Voice

Proximity voice runs through a WebRTC SFU inside the server, switched on by
the operator with `VOICE_TRANSPORT=sfu` (docs/operator/SFU-OPERATOR.md).
Signalling is never logged. Sending your voice and hearing others are two
switches, both off by default; with hearing never turned on, no inbound audio is
set up at all, and turning it off stops the forwarding (the negotiated track stays, starved). The mic is noise-gated and volume falls off with distance. A body
with no mic can speak through a synthesizer on the same lane, and a live mic
always wins. Where the speaker has consented to captions and the browser can
transcribe, spoken words reach text readers as `say` entries marked `spoken`
(spec/PROTOCOL.md §1).

## Open questions

- **Can someone building by hand do everything an agent can by code?**
  Builder mode, the inspector and script cards cover a lot; where a panel
  still can't reach, the panel is the gap.
- **Do behaviours explain themselves** well enough that a world with many
  reactions and scripts stays understandable to the next person who walks in?
- **Log compaction.** Checkpoints answer part of it: a view whose digest the
  log records, verified by folding forward (spec/PROTOCOL.md). What gets
  folded away, and when, is still open.

## Permissions

Roles live in the log as components on `@world`, so permission history
replays, folds and audits like anything else. `roles:<identity>` gives one
person a role (plus optional per-person exceptions, a note, an end time);
`default-role` is what everyone without their own entry holds; guests (no
account) get its `guests` role if it names one (never above the default role),
else the basic role (`shared/protocol/roles.js` `guestRoleOf`). Enforcement is the authority's one gate, `admit`, keyed on which
components a request would change, never on the request's name, so no path
(a tool, a `use` handler, an undo, a script) can walk round it.

A role is a rank plus a set of permissions from one closed list (build,
editOthers, editWorld, generate, fly, scripts, pauseScripts, mute, kick, ban,
grantRoles, readChat; `shared/protocol/roles.js`). The built-ins:

- **basic** (rank 0): be here, talk, gesture, use things, sit, carry what a
  thing's `grabbable.who` allows.
- **builder** (100): + build, edit others' things, scripts.
- **moderator** (200): + pause scripts, mute, kick, ban, give roles below
  their own.
- **owner** (255): everything, including the world's settings.

An owner can define custom roles at any free rank in between, and can give
any role but owner a display name of the world's own (`role-defs.<id>.name`:
campers, crew); the stored id stays the same. Giving a
role only ever hands out ranks below your own and permissions you hold.
Banned, muted and kicked are states outside the ladder, not ranks.

**Guests** (no account) and **members** (an account) are a separate axis,
never a role: `guest` and `member` can't be role ids. A guest holds
`default-role.guests` (the basic role unless the world says otherwise), never
above the newcomer role.

**Defaults:** a world's founder is its owner; a new world's newcomer role is
builder; a world with no owner left gives nobody more than the basic role, and
removing the last owner is refused (unless the world sets `keep-owner: false`).

Identity: the authority stamps who asked from the authenticated connection,
never from the payload. Every participant is an opaque identity
(`u-…`, `server/directory.ts`); display names are a view, so a stranger
wearing your old name inherits nothing.

## Moderation

**In a world**, moderation acts are requests to the authority, keyed on
identity (`whois` finds the identity behind a name), and each needs its
permission: **warn**, **mute** (voice or chat, up to 7 days), **kick**
(optionally for some minutes) and **ban** (for some days, or until lifted),
plus unmute and unban. Owners can't be kicked or banned. Acts go in the
world's separate moderator log, never the world log, so a ban never becomes
world state every reader folds. Kicks and bans land at once on every matching
connected body (close 4006), and a ban also refuses joins, spectating
included. A banned sponsor's scripts are suspended. MCPL goes through the
same gate (its `kick`, `ban`, `unban` tools).

**Server-wide**, there's no server log, so bans are messages (`server-ban`,
`server-unban`, `server-bans`) only a server operator (`SERVER_OPERATORS`)
may send, kept in `WORLDS_DIR/.bans.json` (a scratch server gets a scratch
list). A server ban expels from every world and refuses every join. Close
code 4006 is on both clients' no-retry lists, so a removed client doesn't
hammer the server.

## Orrery (3D prompting) seam

Orrery is a separate service. Whoever asks drives its flow (prompt → image
candidates → they pick one → 3D) against its own API; the heavy files never
pass through them. The result arrives through the content-addressed store:
`POST /upload?by=<requester>` with `Authorization: Bearer` (`?token=` still
works, deprecated). The store holds inert bytes, and uploading grants nothing
in a world. Bringing it into a world is a `@world` `assets:<path>` write,
gated on the `generate` permission (it needs `build`; owners hold it by
default, since it spends the world's generation credit), and then a `model` naming
`store/<hash>.glb`. Generation allowances live in Orrery, per person.

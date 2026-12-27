# What the contract is

**Status: a draft for the maintainers and the protocol's author to kibitz over (2026-10-20).** Nothing here changes behaviour.
It says which files are the contract, and lists the choices the contract makes in one place, each with its status and its
source, so a reader can see what is settled and what only looks settled.

## The normative set

These files, at a given commit, are the eidoverse world protocol. Nothing else is.

| File | What it fixes |
|---|---|
| `spec/PROTOCOL.md` | The log, the fold, components, rights, presence, speech, actors, access control. |
| `spec/PHYSICS.md` | Bodies, motion, flight, the clock a sample carries. |
| `spec/NORMATIVE.md` | This file: the set itself, and the tables below. |
| `spec/kernel-pin.json` | The kernel, what the fold reads: the log envelope, the fold, the identity grammar, the version, and the field shapes of `roles` and `access`. Machine-checked. |
| `spec/registry-pin.json` | The registry: every bare component name and its shape. A second reader needs its types, required fields and meanings of absence; its defaults, ranges and enum members are the registry's current settings. Machine-checked. |
| `spec/refusal-codes.json` | Every code the authority refuses with: what it means and when (and the words renamed before release). Machine-checked. |
| `spec/readback.json` | Every place the authority reads an old request's body, and what an unknown (redacted) body means there. Machine-checked. |
| `spec/REGISTRY-CHANGELOG.md` | Every change to a pin, acknowledged. A pin can't move without a line here. |
| `spec/conformance/` | Logs, and `expected.json`: what each must fold to (status, digest, diagnostic codes), so any implementation checks itself against this set alone. Status and digest are normative; the diagnostic codes are informative. Where the prose and a vector disagree, **the prose wins**: the vector is fixed to match it. |
| `spec/conformance/laws.json` | The ground's height (terrain numbers, features, named features and sculpted tiles → heights) and the sky's forecast (a policy → its segments), for fixed inputs, bit for bit. Machine-checked. |
| `spec/conformance/trig.json` | The heading law's sine, cosine and atan2: inputs and exact float64 outputs every reader reproduces. Machine-checked. |
| `spec/conformance/physics/` | Throw scenarios (each a log holding a throw's inputs and no rest) and `digests.json` (rests to the millimetre) with `digests-exact.json` (rests bit for bit, with the engine's final state): what each must come to rest as, per engine version. A server carries a version when it reproduces both of that version's digests. Machine-checked. |

**Informative, never normative:** all code (including `shared/protocol/*`, the reference implementation, even where the
prose names a file as the place to look: a file named in the spec or in a pin's `when` is a pointer to the reference, never the rule), `spec/history/`, `spec/fixtures/`, `spec/EIDO-URIS.md` (informative until a world needs portable blobs: no reader fetches an `eido:` URI from elsewhere today; a host serves its own `eido:sha256/<hex>` bytes, server/lib-file.ts), and every `docs/` file. Where the
reference implementation and this set disagree, the implementation is wrong, with one exception: the pins are generated from the
reference registry, so for them a change to the code is a change to the pin, and it lands only with an acknowledged re-pin
(`spec/REGISTRY-CHANGELOG.md`).

## The control plane

One row per choice. **Status:** *decided* (who and when), *trial* (in force, expected to change in the trial year), or
*open* (in force only because something had to be; nobody has decided it). **Source** is who made the call: the
protocol's author, the maintainers, or the lead implementer (Hesperus) acting on delegated backend calls. A lead's call
is a proposal the other two can overturn; it is marked so it doesn't read as consensus.

### The protocol's posture and the kernel

| Choice | Value | Status · source |
|---|---|---|
| D1: alpha posture | about a year from v1; nothing `stable`; translators are the migration path; the kernel is pinned and never promoted by an acknowledgement alone (`spec/PROTOCOL.md`'s preamble) | decided · ratified tel0s 11-06 (delegated) |
| D1: the trial's exit criterion | not set now: decided at the first production translation, and recorded in this row with its date and author | **open** · tel0s 11-06 (delegated): decided at the first production translation |
| D2: another world's id | an entry whose `world` isn't this world's id is malformed: it shapes nothing and doesn't move the clock, like a decreasing `ts` (§2) | decided · ratified tel0s 11-06 (delegated) |

### Body consent (who may do what to your body)

The bone (normative): **every act on someone else's body goes through one request path to the authority, which applies the body owner's answer — for every kind of body** (a browser, an agent, a server-hosted body). No client decides a second time.

| What | Rule | Status |
|---|---|---|
| The gates | Two per body, each on or off: `move` (shove — a `/boom`'s force too — and displace: dragged, carried, seated, occupied) and `touch` (near, touch, pose; intimate too, but on opens it to nobody: it takes the allow list) | trial |
| The lists | `allow` (always yes, every class, whatever the gates say) and `block` (always no, whatever the gates say), per person, standing until changed | trial |
| Order | `block` > `allow` > (intimate: no) > my gate for the class > the world's `body-default` for that gate > the default | trial |
| Default | `move` on, `touch` off; a world sets its own with `@world.body-default {move?, touch?}` | default |
| A no | Reads the same to the requester whatever caused it (a gate, a block). The owner's own record keeps the real cause. A world's range (`@world.body-default.range`) is a separate, distance-only no, said before consent is asked at every act on another body (presence acts, the body verbs, a blast's bodies, a script's), so it reads the same whatever the gates and lists. The one exception: a drag under way was admitted in range and keeps answering to consent out to its break distance (1.5 × the range), so its dragger learns the target's gates there | **guarantee** |
| Who sets it | Only the body's owner | **guarantee** |
| A refused act | Leaves no record in the world log: the asker gets the uniform refusal, and the body owner's own record keeps the cause | **guarantee** · ratified tel0s 11-06 (delegated) (D6) |

The earlier designs — eight classes × two tiers × allow/ask/deny, presets, pause, delegates (to 10-20), then one switch `accept`|`ask`|`refuse` with live asks (to 10-28) — are kept as a record in `docs/decisions/CONSENT-TABLE-RECORD.md`, not as a direction.

### World roles (who may do what in a world)

Roles are components on `@world` and are logged. They govern **things and the world**, never a body (body consent above
does, and no role overrides it).

| Choice | Value | Status · source |
|---|---|---|
| The ladder | `basic` 0 · `builder` 100 · `moderator` 200 · `owner` 255; custom roles at any free rank between. Rungs are named for what they let you do; a world may give any role but owner a display name of its own (`role-defs.<id>.name`), and the stored id stays. | trial · ratified tel0s 11-06 (delegated) |
| States off the ladder | `banned` (not in the world); never a rank. (A neutral spectator role is wishlisted.) | trial · ratified tel0s 11-06 (delegated) |
| Newcomers | `@world.default-role` is the newcomer role: what anyone without a grant holds. Absent: `basic` (every world founded before 10-21 keeps that); a world founded since starts with `builder` (starter config). A grant, `basic` included, beats it: an owner demotes one participant by hand | default · ratified tel0s 11-06 (delegated) |
| Guests and members | account words, defined in `AGENTS.md` (Words): never rungs, orthogonal to role, and reserved (neither can be a role id). A guest starts with the basic role even where newcomers build, unless the world raises `default-role.guests`; an owner may give one guest any role, builder included, which lasts as long as that connection (there's no identity to keep it on) | trial · ratified tel0s 11-06 (delegated) |
| The basic role's id | `basic`, renamed from `member` so `member` can mean an account. A stored `member` in a role position folds as `basic` (PROTOCOL §3, §7); a write naming it there stores `basic` | decided · R (the fork's maintainer), 2026-12-06 10:25: "I'd just rebuild the 448 PR to touch protocol, explain that we were missing an 'account' word and 'member' was the most intuitive, we're changing the bottom rung role to 'basic'" |
| No rung below the floor | `none` is gone: a grant of it is refused; a stored one (old logs) reads as no grant; a ban or a mute does what it did | trial · ratified tel0s 11-06 (delegated) |
| Access modes | client presets that write `access` and the newcomer role: `open` (newcomers build) · `public` (newcomers play) · `invite-only` · `watch` | trial · ratified tel0s 11-06 (delegated); renamed from "Doors" 2026-12-23 |
| Permissions | `build`, `inspect`, `editOthers`, `editWorld`, `generate`, `fly`, `scripts`, `pauseScripts`, `mute`, `kick`, `ban`, `grantRoles`, `readChat` | trial · ratified tel0s 11-06 (delegated); `inspect` trial since 2026-12-15 (Rab), not yet ratified |
| Built-in roles | basic: none · builder: build, editOthers, scripts · moderator: those + pauseScripts, mute, kick, ban, grantRoles · owner: all. `inspect` is in no set: split out of `build`, it reads as build wherever a `can` stores none, so builder and moderator hold it and basic doesn't. PROTOCOL §7 "Permissions" freezes this table. It is pinned in `spec/registry-pin.json` (`role-defs.vocab`), with each permission's `needs` and `parents` | trial · ratified tel0s 11-06 (delegated) |
| Granting | only roles ranked below yours, with only permissions you hold | trial · ratified tel0s 11-06 (delegated) |
| What a thing admits (`who`) | on grabbable, physics, station and each reaction handler: a role id (that rank or above), `{permission}` (anyone holding it, whatever the role is called) or `{roles: [...]}` (exactly those; an owner always). Absent: anyone who may use the thing | trial · ratified tel0s 11-06 (delegated) |
| Last owner | `@world.keep-owner` absent or true: a change leaving no owner is refused (`last-owner`); false: a world may be ownerless on purpose (the host operator can mend it); a world with no owner gives nobody more than the basic role (a translation always ends with an owner) | default · ratified tel0s 11-06 (delegated) |
| Timed roles | `until` up to a year; never on owner; ended by the authority's logged request | trial · ratified tel0s 11-06 (delegated) |
| Locks | `lock: true`; its strength is its setter's rank now (read from the log), basic in a world with no owner; that rank or above may act through it (`throughLock`) or lift it; lower is refused; no levels | default · ratified tel0s 11-06 (delegated) |
| Caps | mute ≤ 7 days · a kick has no length (out now, back at once: R 10-28; a timed exclusion is a ban) · reason ≤ 500 characters | trial · ratified tel0s 11-06 (delegated) |
| Q1: caption | a property of the screen it captions (its `captioners`), not a role permission | decided · ratified tel0s 11-06 (delegated); its switch removed, ruled 2026-12-16 by the project lead |
| Q2: owners fly | yes: `fly` is a permission like any other, and the owner holds every permission (v1 had flight off even for owners) | decided · ratified tel0s 11-06 (delegated); its switch removed, ruled 2026-12-16 by the project lead |
| Q3: guests | can't be set above the world's default role | decided · ratified tel0s 11-06 (delegated); its switch removed, ruled 2026-12-16 by the project lead |
| Q4: `editWorld` | a permission, off in every built-in set but owner's (sky, weather, grass, water, the card, spawn, bounds; the ground left it 11-20: the row below) | decided · ratified tel0s 11-06 (delegated); its switch removed, ruled 2026-12-16 by the project lead |
| The ground | the terrain, its named features (`terrain-feature:<name>`) and its sculpted tiles (`terrain-tile:<i>-<j>`, written by `sculpt`) take `build`, not `editWorld`: shaping the ground is building. The pieces are partition keys (one shared ground), so whoever may shape it may change any of them | decided · antra 2026-11-20: "builders should be able to change the terrain in general" |
| Q5: bans below owner | any length, or until lifted, the same as an owner's (the ban power is the trust) | decided · R (the fork's maintainer), 2026-11-03 22:24: "I would give moderators permanent ban powers too" |

### Known gap

A 10-17 audit found the line between the two tables isn't yet drawn for **avatars**: once an avatar's parts are entities,
they fall under the *thing* rules (roles, log history, and an owner who can do anything), not under body consent. The
spec's "Body ownership (avatars)" section keeps the one rule (every write to a body goes through the one request path,
and the body's owner decides); how it is built is direction in `docs/design/AVATAR-DIRECTION.md` until avatars are shared. Five
write paths (the hand and physics path, copying, and others in the audit) don't yet check it. **Open** · needs all three.

### Not yet listed

Speech (decided · maintainers 10-18), translation and owner binding (decided · maintainers 10-18, lead's design),
the registry's component shapes (trial, pinned), the kernel (trial, pinned), physics, access control. To follow in the same
shape once consent and roles have been kibitzed.

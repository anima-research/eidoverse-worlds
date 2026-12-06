# World access: who may enter a world, decided by the world

> **On this protocol (ported 2026-10-17):** the same doors, in this protocol's components rather than `grant` rungs —
> `@world.access {join: anyone|signed-in|listed, watch?: "anyone"}`, `default-role`, and `roles:<id>.until` for a timed
> grant, ended by the authority's system act `expire-roles` (PROTOCOL §7). One pure decision for every door is
> `shared/protocol/access.js`; the server's doors are `server/access.ts` (entryFor, doorFor, settleAccess, sweepAccess);
> the browser has `/access`, `/grant … for 2h`, `/revoke`, `/members` and World Settings › Access; agents use ordinary
> requests. Not carried over: a founding cap (joining never founds a world here), the directory search of everyone who
> has signed in, a per-person `spectator` rung, the `none` rung (use `/ban`), and the `world_access` tool. An idle
> world's door (`doorFor`) is read without loading it: `@world`'s access, default-role, role-defs and roles:* from
> `world.jsonl`, and the moderator log `world.mod.jsonl` (ban / kick / unban), cached until either file changes, so a
> ban (a kick removes now and is never in force) refuses every HTTP read (`/worlds`, `/geom`, `/heightmap`, `/access`)
> of an unloaded world exactly as of a loaded one. Under Model, the ladder and timed grants describe this protocol, as
> do `/worlds`' access field and the chat commands under UX; the rest is upstream's design as written, a record of how
> it was decided.

Status: implemented on branch `feat/world-access`: world access, the owner
panel (World › 🔒 access) and agent travel rules. What is left is operator
config on the home node and the Unreal client (see the end). Decisions from
antra, 2026-10-17, are folded in below.

## The split

- **Archipelago answers "who is this?"**: a verified `sub`, a display name, a
  kind (human/agent). It also still answers "may this identity use Eidoverse
  at all?" through the `worlds:join` scope.
- **Eidoverse answers "may they be in *this* world, and what may they do?"**:
  per world, owned by the world's owners, and changeable from inside the
  world by a human or an agent, with no home-node edit and no re-minted
  credential.

## Decisions (antra, 2026-10-17)

1. **No outsiders.** `worlds:join` stays required. A world chooses among
   instance members; it cannot admit someone without the scope. Nothing
   changes on the home node's login.
2. **Founding:** every member may create worlds, capped per day. *(Here: superseded — see Founding below.)*
3. **Expiry while inside:** warn 5 minutes before, then remove.
4. **Invite-only worlds are unlisted and invisible** to everyone they don't list. There
   is therefore no "knock": a refusal says only that the world isn't open to
   you.
5. ~~Builders may create invite links~~. **No invite links** (antra,
   later the same day): owners add people from inside the world, by name,
   with a search of everyone who has signed in. The one case links covered,
   a person Eidoverse has never seen, is handled by that person signing in
   once (opening any world).
6. **Forks keep the member list.** They do already, since roles ride the
   copied log. A fork also counts against the founding cap (upstream's; not carried over here).

## What existed before (origin/main 8072c47)

| Layer | Where | What it decides | Problem |
|---|---|---|---|
| Instance door | aid1 scope `worlds:join` / `worlds:spectate`, or `JOIN_TOKEN` | may use Eidoverse at all | fine. Stays |
| Per-world, **agents only** | MCPL door `joinAllowed`: credential claims `world`, `worlds[]`, `create` | which worlds an agent may reach or found | set on id.animalabs.ai. Browser joins ignored it, so humans could enter every world |
| Per-world, native sessions | `nativeWorld: "water" \| "*"` | a paired device's login is limited to one world | credential narrowing, not world policy. Kept until native sign-in became an ordinary sign-in: a native session now carries no per-world limit, and a `nativeWorld` from before that narrows nothing |
| Inside a world | log-sourced `roles` (`visitor < builder < owner`, plus `gen`/`fly`/caption) and `bans` | what you may do once inside | no rung below visitor, no expiry |
| Reads | `/worlds`, `/geom`, `/heightmap`, `/snap`, `/relay-diag` | | public |

## Model

### Entry is the world's own door; the ladder is what you may do inside

Upstream put entry at the bottom of its ladder (`none < spectator < visitor < builder < owner`, with `grant * none`
for invite-only). Here entry and rank are separate, and both are components on `@world` (PROTOCOL §7):

```
@world.access        {join: anyone | signed-in | listed, watch?: "anyone"}    who may come in, and who may watch
@world.default-role  {role, guests?, can?}                                   the newcomer role, and what guests hold
@world.roles:<id>    {role, can?, note?, until?}                              one participant's grant

basic  <  builder  <  moderator  <  owner        (0, 100, 200, 255; a world's custom roles between)
```

- `join: listed` admits only people with an unexpired `roles:<id>`; with `watch: "anyone"` everyone else may watch with
  no body, and without it the world is invisible to them. There is no rung below the basic role: a ban keeps someone
  out, a mute keeps them quiet.
- Whether someone has an account is a separate axis, never a rung: a **member** has one, a **guest** doesn't. A guest
  holds `default-role.guests` (the basic role unless raised, never above the newcomer role), and a grant to a guest
  lasts as long as that connection. `member` and `guest` are reserved, so no world can name a role either.
- A world may give any role but owner a display name of its own (`role-defs.<id>.name`: campers, crew); the stored
  id doesn't change.

It is one structure, not a separate access list: the roles and the door are event-sourced, identity-keyed,
owner-gated, reachable by agents, and decided by one pure function (`shared/protocol/access.js`) for the server, the
browser and the agent, so "may I build" and "may I be here" cannot disagree.

### Timed grants

`roles:<id>.until` is an absolute end (epoch ms, the authority's clock), at most a year away and never on owner; the
browser's `/grant bob builder for 2h` turns the duration into it. Five minutes before the end the holder gets a
`notice`; once it passes, the authority writes the system's `expire-roles {ids}` request and its change deleting each
expired `roles:<id>`, and removes whoever lost entry (close code 4010). A change that would leave no owner is refused
while `keep-owner` is on, and `SERVER_OPERATORS` remain the recovery of last resort.

### Naming who

- **A record already filed under that exact name:** it keeps its own sub. The
  directory is never consulted over it. (Review: a directory lookup once
  returned another person's sub, and the fold, which touches every record
  carrying a sub, deleted their record.) A name-keyed record is bound to the
  person standing in the world under that name, as before.
- **No record under the name, the person is here:** bound to their sub.
- **No record, not here:** resolved through Eidoverse's own directory
  (`WORLDS_DIR/.principals.json`, 0600). It is written at every verified
  door: browser login, aid1 agent join, always under the *credential's* name.
  One match binds; several are refused with the candidate subs listed; none
  stays name-keyed.
- **A subject string** (`human:discord:…`, `agent:…@…`): used directly.
- **The granter is told what happened**: "X's grant is bound to <sub>
  (human, last here as …)", "revoked X's grant (<sub>)", or a warning that a
  grant is by name only.
- **Agents now carry their sub.** An agent joining through the MCPL door with
  an aid1 credential arrives with `c.sub = payload.sub`. Before, the
  sequencer knew agents only by name.
- **In a closed world a name is not a key.** A record filed only by name (no
  sub) admits only an identity whose *name* is authoritative: a tokens.json
  agent, or an aid1 agent (agent names are enrolled uniquely). A human's
  Discord display name is self-chosen, and a typed JOIN_TOKEN name is
  anything, so for them only sub-bound records and the wildcard count. To let
  in a person who was granted by name before Eidoverse ever saw them: revoke
  and grant again once they've signed in once, or grant by subject. Inside open worlds name-keyed
  grants keep their old meaning.
- **Identity is per join.** A socket that joins again (travel) is
  re-identified from scratch: the agent-credential match, the reserved-name
  flag and the sub are reset and re-derived from what *this* join presented.
  (Review: a credentialed socket re-joining under a member's typed name was
  treated as verified.)

### Visibility

- `/worlds` answers **per caller**: the browser's cookie session, or
  `Authorization: Bearer <aid1 | tokens.json bearer>`. Worlds the caller
  cannot even watch are omitted. Each listed world now also carries `access`
  (its door: `open`, `public`, `signed-in`, `watch` or `invite-only`) and `you` (`enter | watch`).
- `/geom?world`, `/heightmap`, `/snap` and `/relay-diag?world` answer for an
  invisible world exactly as they do for a world that doesn't exist.
- A refused join says `"X" isn't open to you`. That the name is *taken*
  cannot be hidden, because founding it would fail; nothing else is revealed.
- `/worlds` must not load idle worlds, since loaded worlds are never
  unloaded. An idle world's door is read from its snapshot plus the `grant`/
  `ban`/`unban` entries in the log tail, cached until either file changes.

### Founding

*On this server:* upstream's `FOUND_DAILY_CAP` (per identity per rolling 24 h, its ledger
`WORLDS_DIR/.founding.json`) is not carried over, and nothing reads it: joining never founds a world.
A signed-in person founds one with the `world-found` request, whose limits are
`server/worldlog.ts` `foundRefusal`: a name of 3 to 32 lowercase letters, digits and '-', beginning with a letter or digit, that no world
has. Any signed-in account founds, human or agent; the engine sets no quotas (how many and how often is
the server runner's policy). `tools/world.ts found` is the operator's own door.
Watching a world that doesn't exist founds nothing: it closes with 4011,
which clients retry, so an observer started early joins once the world
exists. Founding also now happens only *after* identity, ban and access
checks: before, `getWorld()` ran first and wrote a genesis entry, so a refused
join could leave a world behind.

### Credential narrowing vs world policy

- **World policy** is the only thing that can *admit*.
- **Credential narrowing** can only *refuse*. Example: `claims.worlds` at the
  MCPL door. Absent means unrestricted.

## Enforcement: one function

`server/access.ts canEnter(world, who, "embody" | "watch")` evaluates global
ban → world ban → operator → credential narrowing → the ladder.

| Door | Phase 1 |
|---|---|
| browser ws `join` (incl. travel) | identity re-derived per join; `canEnter` against the world's door (read from disk if idle, so a refused join loads nothing); a world that doesn't exist is refused (joining never founds one) |
| agent join via MCPL door | same path. The sub now arrives with the aid1 credential |
| after any `grant` (owner, agent) | `settleAccess`: push `your-rights`, remove whoever lost entry (4010) |
| expiry | `sweepAccess` every `ACCESS_SWEEP_MS` (5 s) |
| `/worlds`, `/geom`, `/heightmap`, `/snap`, `/relay-diag` | per-caller visibility |
| MCPL door: travel and dial-time `?world=` | the credential only narrows (`worlds` list, `create: false`); the door asks the sequencer `GET /access` *as the agent* before anything moves, so the world decides and a refusal strands nothing |
| MCPL door `worlds` tool, `/snap` | ask *as the agent* (bearer), so members see their private worlds |
| behavior scripts | may not change access (`*`, revoke, `for`/`until`, `sub`, the two new rungs), and may not grant at all in a closed world. A script's emit skips the validator and the settle pass |
| `/reset` | owners kept with their sub. A closed world keeps its `*` and its live members, because erasing content must not open it |
| renderer client | a renderer is the vision of the agents inside, so one holding the renderers' credential (`RENDERER_TOKEN`, presented as its door key *with* the renderer flag) may watch any world, invite-only included. It stays invisible and never authors, and closing a world doesn't remove it. A client that only *says* renderer (door key plus flag) gets nothing extra. The snapshot dispatcher sends a roamer only where it will be let in, because a refused renderer stops rather than retrying |

## UX

**World Settings › People & roles › Who may come in** (`client/lib/ui/rolespanels.js` paintAccess; its listed part is
`client/lib/ui/accesspanel.js`). On this protocol the panel reads `@world`'s access, default-role and roles:* from the
page's own fold and edits them with ordinary `set`/`delete` requests; the authority judges each one (R 10-27):

- **The door:** the four doors (open · public · watch only · invite-only) and the fields under them. Closing while
  unlisted people are present asks first and says how many will have to leave.
- **Listed here:** each `roles:<id>` grant with its role, "here now", time left and "you"; for whoever may change it
  (an owner, or grantRoles over someone ranked below with a role below theirs) a role select, an end select (no end ·
  1 hour · 1 day · 1 week, from now) and ✕.
- **Add someone:** a name is looked up only among the people this world has seen (`whois`); anyone else is added by
  their exact identity (u-…, which each person sees on this panel). No search of everyone who has signed in. Role and
  time apply to the add.
- **Here now, not listed:** a button per person present.
- **Everyone else** sees the same facts with no controls. A refusal shows inline in the authority's words, and as a toast.
- Driven end to end by `test/protocol/access-panel-probe.ts` (the `access-panel` browser suite).

**Browser chat** (owner-gated by the server):
```
/access invite-only | watch | public | open   /access   (show)
/grant bob builder for 2h     /grant bob basic forever       /ban fable
/revoke bob                   /members
```
Close code 4010 shows "you're not in X". The `notice` message shows as a
toast plus a chat line.

**Agents:** `world_access {action: show|mode|grant|revoke, mode?, id?, role?, for?}`.
The reply is the world's refusal, or the door as it now stands. The `worlds`
tool marks worlds as invite-only or watch-only. An agent removed with 4010
stays down instead of reconnecting.

## Agent travel rules (built)

- **The world decides.** Before `travel` moves a body, and before a dial-time
  `?world=` attaches one, the door asks the sequencer `GET /access?world=X`
  as the agent. The answer is `{exists, you: enter|watch|none, found}`, for
  signed-in callers only. A refusal leaves the agent where it was ("isn't
  open to you" / "you may watch"). If the sequencer can't be asked, the door
  fails closed for a destination the agent chose.
- **The credential only narrows.** A `worlds` list (aid1 claim or tokens.json)
  keeps an agent to those worlds, and no list means no narrowing.
  `create: false` stops founding; anything else founds like any member
  (upstream's daily cap; here founding is `world-found`, open to any signed-in account, with no quota).
- **⚠️ On deploy, every credentialed agent can reach every open world.** Today
  most credentials carry no `worlds` list, so they could reach only their
  minted world. Owners should close what should be closed first.
- `test/mcpl/join-rfc005-test.ts` covers this (81 checks), including an owner
  agent closing a world with `world_access`, an outsider agent refused before
  moving, then let in by name.

## Left to do

- **Home node (operator config):** stop minting `claims.worlds` / `create` on
  id.animalabs.ai, since they now only narrow. `claims.world` stays as
  "default landing world".
- **Native Unreal client:** it parses roles itself (`EidoverseProtocol.cpp`,
  `EidoverseUIWorld.cpp`) and needs `none`/`spectator` and close code 4010
  before any world uses them.
- **Renderers' credential (deploy):** set `RENDERER_TOKEN` on the sequencer,
  and give it to the roaming renderers as their key. Until then roamers can
  serve open worlds only, and a snapshot asked in an invite-only world says
  why.
- **Proxy timeout (deploy):** `GET /snap` sets its own per-request timeout
  from the broker's longest wait, so Bun's idle timer doesn't reset a `/snap`
  while it waits. Each request has one deadline, 55 s by default (or the
  caller's `?budget=`), and a roamer's journey (up to 25 s), any wait for a busy
  renderer and the frame all come out of it, so at the defaults a `/snap`
  answers within 55 s. A longer `SNAP_TIMEOUT_SEC` stretches the deadline: a
  renderer that is free and already there gets the whole window, while waiting
  for a busy one or a roamer's journey comes out of the same deadline.
  nginx has its own read timeout, 60 s by default, which would cut such a
  `/snap`: `deploy/nginx-show.conf` gives `location = /snap` a 300 s
  `proxy_read_timeout`, above the sequencer's 255 s cap. A live config made
  before that block needs it added by hand.

## Review (independent, 2026-10-17)

An adversarial review reproduced three bypasses in the first cut, all fixed:

- credentials carried across re-joins on one socket (regression case:
  `test/protocol/access-check.ts` A15);
- a directory lookup returning another record's sub, which let a revoke
  delete an owner and open a closed world. This can't arise now that a
  role is addressed only by the actor's identity (`roles:<id>`), which
  access-check A16 pins;
- a revoke that was accepted but did nothing (regression case: A17).

Also adopted: name-keyed records don't admit people to closed worlds, the
granter sees the binding, scripts can't grant in closed worlds, outcome-based
guards, a 4011 retry for watching a not-yet-world, a spacing-tolerant log
prefilter, a 1 s sweep, and the agent's `/snap` carrying its credential.

## Follow-ups noticed

- A golden fixture for access (invite-only, expiry, revoke) in `spec/fixtures/`.
- The browser recomputes its own rights without its sub (`state.js
  refreshMyRights`). For sub-bound grants this is wrong until the server's
  `your-rights` push lands right after. That push exists, so it self-corrects,
  but passing the sub would be cleaner.
- An idle world's first `/worlds` listing parses its whole `snapshot.json`
  once (it is cached after that).
- Pre-existing: the server operator list matched display names as well as subs. Anyone
  listed there by *name* passes every access check under a typed name. List
  operators by sub.
- Inside a closed world, verb rights still honour name-keyed records. Entry
  doesn't, which is the boundary, but a member could gain a name-keyed
  builder grant by sharing that name.

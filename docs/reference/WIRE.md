# The eidoverse live-wire protocol — as built, for the current log dialect

Status: **as-built inventory**, first frozen 2026-08-22 (branch
`overhaul/rimward`), revised for the protocol. This is the surface a new
client builds against. It documents what the wire IS today, quirks included
— it does not yet rule on what it SHOULD be. Companion to `spec/PROTOCOL.md`,
which owns the *log* (entry shape, the fold, the authority and its gate); this
file owns the *transport*: the WebSocket session and the HTTP routes around
it. Promotion into `spec/` (and its CC0 grant) is a maintainer decision, not
taken here.

Source of truth: `server/server.ts` (WS switch + stage tick),
`server/request-wire.ts` + `server/world-log.ts` + `shared/protocol/authority.js` (the
authored plane), `server/messages.ts` (presence lanes), `server/routes.ts`
(HTTP). Where this doc and the code disagree, the code is right and this doc
has a bug — fix the doc, or flag the code change as a **wire change** in
review. The page and the server ship together (the server serves its own
client); a page from another build isn't a supported pair.

## 1. Transport and session model

- WebSocket at **`/ws`**. An `archipelago-home` auth cookie presented at
  upgrade binds a verified session (`c.auth`/`c.sub`) to the socket; without
  one the socket is anonymous until `join` (which may require `JOIN_TOKEN`).
- All messages both directions are single JSON objects with a string `type`.
- A session is one **leg** of an identity: `(id, surface)`. `surface:
  "world"` (default) is the embodied primary; anything else (`voice`,
  `vr-hands`, …) is an **aux leg** — invisible, poseless, log-mute,
  reaped when its primary leaves. One live leg per (id,
  surface): a fresh join **takes over** the stale one (close 4002); plain
  spectators never duel. Every accepted leg gets a server-issued
  monotonic **generation** (`gen`) — sfu-*/attest are stamped and gated by it.
- Flags on join: `spectate` (see everything, appear as nothing, cannot
  author), `declares` (a status the participant declares, one short
  lowercase word of its own choosing such as `"ai"`, which older software sends as `"agent"`: PROTOCOL §6a; optional,
  relayed as sent, never set from the credential or the client, never
  logged; absent is undeclared, and no word is assumed), `renderer` (invisible
  volunteer that answers `capture` requests), `clock` (send the server's time
  just before the snapshot; see `clock` in §4). Aux surfaces imply spectator.
- Rate caps: a token bucket per connection, **60 msgs/s** sustained with
  two seconds' burst (`MSG_RATE`; `server/msg-rate.ts`): once it is empty, a
  `request` is answered refused `rate` (never run) and anything else is
  dropped; past `MSG_RATE` over-limit messages in a second, requests are
  dropped too. The authority's
  own rate per identity over everything it makes the log hold (requests and says: entries and bytes per window; a
  refused write counts as one, though nothing is appended for it: server policy,
  `server/config.ts` ACT_RATE, SAY_RATE, RATE_WINDOW_SEC, RATE_KIB, ANON_RATE_KIB; defaults 600, 20, 10 s, 2048, 32), refused with code `rate`.
- No message may kill the process: handler errors answer
  `{type:"error", error:"that request failed server-side — it has been logged"}`.

### Close codes

| code | meaning |
|---|---|
| 4002 | session takeover — same (id, surface) rejoined elsewhere |
| 4003 | bad/missing join token, or login lacks scope |
| 4004 | who you are was refused; final, do not retry. A name is refused with a `code` in the `error` just before the close: `name-unusable` (world/system/sim/script:*, markup), or `name-taken` (an enrolled agent's name without its bearer). The browser then asks for another name. A bad agent credential and a second identity on one connection carry no code |
| 4005 | a refused join, its words in the `error` sent just before the close: a malformed world name, an unusable surface name, no such world, an old-format world, a client that doesn't fold the log — final, do not retry. An old-format world and an interrupted conversion are said only to the server's operator and (an old world) its recognised owner; to anyone else they are `world-unavailable`, as a missing world (server/access.ts worldStatusFor; §F F-3). An old-format world's `error` also carries `refused {code: "old-format", reason, doc: "docs/operator/TRANSLATING-OLD-WORLDS.md", upgrade: "operator-or-owner" (or "operator-cli": re-translated on the command line), operator: <this caller is a server operator>, may: <this caller may upgrade>, owner?: "bound" \| "name" (how the caller was recognised as its owner)}` (server/upgrade.ts). The one temporary 4005 is reason `full` (the world holds as many as `@world`'s `access {max}` admits): someone leaving makes room, so the browser shows the words and redials with backoff (`shared/redial.js`: a random wait between a floor and a doubling window — at least 5 s for a full world, at most 60 s, reset only by a join the server accepts). A `WorldAgent` (mcpl/agent.ts) kept open does the same: its `connect()` rejects with the words and it dials again on that schedule. Its two ways in do not keep it open: the stdio MCP server (mcpl/server.ts) exits, and the MCPL server (mcpl/net-server.ts) ends the session, on a first join or a `travel`, so their host connects again later |
| 4006 | banned (per-world or global) |
| 4008 | aux leg without a living primary, or aux cap (4 distinct surfaces) |
| 4009 | aux leg presented no binding to the primary's identity authority |
| 4010 | this world isn't open to you (`@world.access`, `server/access.ts` ACCESS_CLOSE): refused by access control (close reason `no access`; the `error` sent just before says why: not admitted, or an account younger than the world admits), or removed later because your access ended or changed (close reason `access ended`; a timed grant warns five minutes before). Final: not redialled |
| 1012 | the world's state was replaced under you (its fold cache's re-derive disagreed, server/live-host.ts): redial; the rejoin's snapshot is the corrected state |
| 1013 | try again later (IANA WebSocket close code): sent by the MCPL server (`mcpl/net-server.ts`) on a transient refusal — dialing `?world=` while that world is upgrading or the world server is unreachable (with JSON-RPC `-32024` and `retryAfter`), or when a held home-world session reaches its hold cap (`MCPL_WAIT_MAX_MS`, default 30 min) without the world opening. While a home world is upgrading or unreachable, the MCPL server holds the MCPL session open, polls on jittered `shared/redial.js` backoff, and attaches automatically once it opens. When a non-home world closes on an attached agent, the MCPL server closes the host socket with the world's close code |
| 4011 | world-unavailable to a spectator or renderer (no such world, or not one it may discover: the same bytes). Redialled on the usual schedule, so an observer started early joins once the world exists |

Any other drop (an outage, a server restart) is redialled on the same `shared/redial.js` schedule by the browser and by a `WorldAgent`: the first wait is at most 1.2 s, and each failed dial doubles the window up to 60 s, until a join is accepted. So after a long outage an agent may wait up to a minute to reconnect once the server is back. It is the browser's schedule, and it spares a recovering server every client dialling at once.

## 2. The two planes (normative doctrine, PROTOCOL.md §5)

Every message belongs to exactly one plane:

- **Authored** — becomes a log entry, folds, replays, is public forever:
  only the `request` message (one request to the world's authority) writes here, counting the two server-side wrappers that become one (`voice-moderate` → mute/unmute, `operator-repair`); the authority also appends on its own (its settle/drive tick, scripts answering an enter or leave), broadcast the same way. The requester gets
  `reply`; every client gets the raw entries the authority appended as
  `{type:"log", from, entries, names?, after?, speech?}` and folds them itself with
  `shared/protocol/fold.js`. When a world with proximity speech or `audio-volume`
  zones withholds a `say` from a connection, zero bytes are sent live; the next
  deliverable batch carries `after` (the last seq previously delivered to this
  connection) so `replica.js` advances intentionally withheld gaps without losing
  dropped-packet detection, and audible says carry `speech: {[seq]: {loudness, distance}}`.
  The stream is authoritative; clients must not
  self-apply optimistically without reconciling against it. A request is
  the connection's, as it is when it arrives: one that left the world, closed
  or was taken over (4002) while its request waited (a model warm-up) is
  answered refused `superseded`, and nothing is written — the recheck sits
  immediately before the authority's synchronous call.
- **Presence** — relayed or batched, never in the log, gone when it's gone (one exception: a signed-in body's settled last
  pose is kept by identity in the world's `poses.json` for `restore`; server.ts `settledPose`):
  `pose`/`frame`, `typing`, `caption`, `drag`, `anim`, `puppet`,
  `bodydrag`, `holds` (who holds what), `attest`/`performed`. (`whisper`
  was here until it was removed, 2026-10-18: spec/PROTOCOL.md §5 "Speech".)
  Presence crosses into the log only through checked requests
  (arriving, put, throw, drop).
  A person's consent gates and lists are kept by the host across a restart
  (spec/PROTOCOL.md §5 "Body consent"), never logged.

## 3. Client → server messages

| type | plane | who may send | shape (essentials) | notes |
|---|---|---|---|---|
| `join` | — | anyone admitted | `{world, id?, token?, avatar?, surface?, spectate?, declares?, renderer?, roam?, agentToken?, replica, session?, clock?, hello}` | travel = leave A, join B on the same socket. Verified sessions: `id` ignored, login name wins. A `world` surface join, a spectator's too, must say `replica: true` — it folds the log itself — or it is refused. `session`: the page's own id (8–64 of `A-Za-z0-9_-`), relayed as its presence `session` (§4). `clock: true`: the server's time comes just before the snapshot (`clock {t}`, §4). `roam` (with `renderer`): a roaming renderer the screenshot broker may send to any world (`renderer-travel`); `token` = `RENDERER_TOKEN` with `renderer` is required to serve screenshots, claim `capture`, roam, or watch closed worlds (fail closed when `RENDERER_TOKEN` is unset — uncredentialed `renderer` / `capture` claims are never served). `hello {dialect, v, features}` (exactly those keys) (shared/protocol/hello.js) is checked before any world lookup (`{type: "refused", code: "update-required", need}`), and the world's `requires` against `features` only after access (`unsupported-feature`); it is required: a join without one is refused `update-required`, and every in-repo client sends `helloOf()`. A world that doesn't exist and one the joiner may not discover answer alike: `{type: "error", code: "world-unavailable", error: "No accessible world named X."}`, close 4005 (4011 to a watcher). Join refusals: 4005 (a bad link, world-unavailable, a conversion interrupted mid-swap, a client that doesn't fold the log; 4005 "full" is transient), 4006 (moderation), 4010 (this world isn't open to you, `@world.access`), 4011 (nothing to watch yet: redial). Answers `snapshot` (§4). |
| `leave` | — | any joined leg | `{}` | deliberate departure without closing the socket (#58): runs the exact same world cleanup as disconnect, broadcasts `{type: "leave", id, reason: "left"}` if embodied, and answers `{type: "left", world}`. Idempotent when not in a world (`world: null`). |
| `history` | read | anyone incl. spectators | `{before?, after?, limit?≤300, verbs?, reqId?}` | pages the chat newest-first; answers `history` with `{entries, oldestSeq, hasMore, floored}`. An entry's `actor` is the speaker's name now and its `by` their identity (absent where the asker may not know it). `floored` is true when a floor is in effect for the asker (`floor !== null`), so speech from before their arrival isn't readable. It is the same on every page of a walk, including pages with `hasMore: true`, so it doesn't mean the walk has ended. Arrival-only: only lines said since the earliest arrival among this identity's connections here now (server/world.ts sayFloor), unless the asker holds read-back by effective permission (the owner, or anyone currently holding `readChat` — a server operator only by a role here — granted to a whole role by the owner's Roles toggle, or to one person by a `grantRoles` holder in People, below their own role and only with permissions they hold): they page the master log. |
| `debug` | read | anyone incl. spectators | `{limit?, kinds?}` or `{script}` or `{scripts:true}` | the flight recorder (every refusal) + script status; answers `debug`. |
| `pose` | presence | embodied | `{pose}` | latest-wins into the world's dirty map; fanned out in stage `frame`s at ~15Hz. Bag fields incl. the C18 `xr` tracked-body contract: **docs/reference/POSE-WIRE.md**. At the source (`server/pose-check.ts`, 09-06) a non-finite / malformed core field drops the sample; a bad optional field is deleted and the rest kept (POSE-WIRE.md). |
| `clock` | presence | any | `{t0}` | answered `{type: "clock", t0, t}`: `t` on the world's authority clock (spec/PHYSICS.md §5.1). Never logged. |
| `pong` | presence | any | `{}` | answer to a server liveness `{type: "ping"}` probe (#530); refreshes connection liveness without passing through `dropsMutedCaption()`. Never logged. |
| `state` | presence | embodied | `{s: [sample, …]}` | **reserved** (spec/PHYSICS.md §4.3): each sample `{id, by, aseq, oseq, t, p, q, v, w, sleep}`, absolute and latest-wins. Checked (`shared/presence-wire.js stateSampleError`) and refused until live simulation authority exists. |
| `typing` | presence | embodied, or bound voice leg | `{to?, state?}` | state ∈ ear/think/tool/mic/off (whitelist); `off` takes the sender's cue down at once. |
| `caption` | presence | embodied, or bound voice leg | `{text≤500, utt?, state?}` | live speech pacing & in-flight agent bubbles (`state` ∈ `streaming`/`aborted`, allowlisted; default omitted for plain voice captions; `state: "streaming"` is unsettled — the next frame replaces it wholesale, keeping the door open for paced voice captions and speech-to-text revisions; the server forces `aborted` `text` empty so each listener marks only what it already saw with a trailing `"—"` and latecomers receive nothing). Gated by the same proximity and `audio-volume` law as `say`, muted-checked (`dropsMutedCaption()`), and rate-capped per speaker (`actorId ?? id` on the world, shared across voice legs and signed-in reconnects: `CAPTION_RATE` 10/s, burst `CAPTION_BURST` 4, with one terminal-seam grace token so immediate `aborted` after a burst lands); never logged and never sent to ordinary agent inboxes. The MCPL server owns stream lifecycle and mid-stream silence timeout (`15 s`), and client bubbles expire on their own TTL (`18 s` streaming, `5 s` aborted). The finished utterance lands as an ordinary durable `say` (no stream `utt` in the world log), replacing the live bubble. |
| `max-hearing-radius` (alias `earmuffs`) | presence | embodied | `{radius: number \| null}` | listener-side narrow-only hearing cap (metres, clamped 0.5..200; `null` off). Never widens past world or `audio-volume` rules; never logged. |
| `report`, `reports`, `close-report`, `report-form` | request verbs | embodied | `report {who, reason, words?, chat?, dry?}` · `reports {from?, outside?, id?}` · `close-report {id, answer?}` · `report-form {on}` | answered by the server, not the world's authority: nothing of them enters a world's log or its flight recorder. `reason` ∈ harassment/impersonation/illegal/other; `chat` is `true` (the last 20 says the sender could read) or up to 20 seqs: the server attaches its own copy, and only of says the sender could read. `dry` answers with exactly what would be kept, and `to: {moderators, operator}`. Read and closed by someone here with mute, kick or ban who outranks the reported person, and by the operator when it is about someone with those, or `illegal`, or nobody here could read it; never by the reported person. At most 10 a day per account; for guests 3 per address and 20 per world. `reports {from?}` answers `reports`, 100 at a time, and `more`, how many follow. For the operator, `outside: {open, first: [{id, kind, hoursLeft}], read}` lists the open notices from outside (`POST /report`), at most 20, without their words; `reports {outside: true, from?}` answers those whole as `notices`, 20 at a time, and `reports {id}` one of either as `report`. A notice carries `outside: {number, kind, where, contact?, goodFaith?, due}` (`goodFaith: true`: they ticked `GOOD_FAITH_WORDS`, shared/reports.js) and, while open, `hoursLeft` (whole hours, negative when late), and has an empty `world`, `by.id` and `who.id`. Every answer of `reports` and `report-picture` starts with a `note`: somebody else typed what is in it, and whoever sent it may read an answer. What is shown is without control characters, Unicode tags and direction overrides. `close-report {id, answer?}`: `answer` is for one of those. `report-form {on: false}`, for the operator, turns the sending part of `/report` off for 24 hours, or until `{on: true}` or a restart; refused `unavailable` without `REPORT_EMAIL`. Its answer, and `reports` for the operator, carry `form: {on, until?, email?}`. |
| `unheard` | presence | embodied | `{hidden: [identity, …], muted: [identity, …]}` | who this participant hid and muted (the last lists sent stand; at most 1024 each). The voice of either isn't sent to them, on any of their connections, and what a hidden person tries on their body is refused as someone on their block list is. Nobody is told. In memory for the connection; never logged or stored. |
| `drag` | presence | builder+ | `{id, pos, yaw, q?, scale?, end?}` or `{ops: [{id, comp, value}], end?}` | live build feedback, relayed with `by` (the sender's name): a pose dragged in the view (`pos`, `q`, `scale` in the thing's parent's frame), or values dragged in the inspector, each the whole component as the release would leave it. Nothing in it is written: a client draws it over its fold and never plans an edit from it. At most one sample per 66 ms, and one again every 500 ms while held still. A sample goes on only if the write its release would make would be taken (the sender's rights, locks, key ownership and every value rule: shared/protocol/authority.js `wouldTake`; a pose is asked as the `transform` it stands for, never of `@world`), it is at most 16 KB, and each value differs from the log in numbers alone, with no word or switch left out (shared/live-edit.js `showable`: no words, no pictures, no `parent`, `model` or `script:*`; of `@world`, `sky`, `environment`, `terrain` and `grass`); a connection without inspect is told what it would be told of the write. `end: true` is the last sample: with a pose or `ops`, the value let go of, which stays drawn until the log says what it came to or 1 s passes; with `ops: []`, cancelled, so the log's values are drawn again at once. The release is one request, beside the last sample. **A live drag is a claim** (locking design 10-11): while samples flow, `by` is editing `id`; clients show it (a tint, `editing: <name>` in the Hierarchy) and may warn before editing it; it lapses on `end` or 1.5 s of silence, and what it drew goes back to the log's. Presence: never logged, never a lease. |
| `anim` | presence | embodied | `{dur, tracks≤64KB, loop?}` | one-shot custom clip, relayed once. |
| `puppet` | presence | embodied | `{target, pose?, anim?, ragdoll?}` | ROUTED to target, who decides; ragdoll = `true` or `{lean:[x,y,z]}`. |
| `bodydrag` | presence | embodied | `{target, grab?/end?/pose?/p?/yaw?/sim?/pinAt?/unpin?/pins?}` | ragdoll takeover stream, routed to the body's owner; `sim` = ≤24 joints × {j,p,v}. Where the world sets a range, a drag under way that passes 1.5 × it is ended by the server: each side gets `bodydrag {by: <the other>, end: true, reason: "out-of-reach"}` (spec/PROTOCOL.md §5 "Body consent"). |
| `whisper` | removed | — | — | removed 2026-10-18: answered `error {about: "whisper", refused: {code: "removed", reason, fix}}`; the text goes nowhere (not delivered, held or logged). |
| `rtc` | removed | — | — | removed 2026-10 with voice.js (§4 "retired"): the SFU signaling verbs replaced it. |
| `attest` | presence | bound voice leg only | `{seq, digest, gen}` | per-utterance performance receipt; verified against `recentSays` (≤300s, sha256 of text, current gen) then broadcast as `performed`. |
| `bc` | dev | anyone | `{tag}` | crash breadcrumbs, printed on disconnect. |
| `video-offer` / `video-close` | presence | embodied | `{id, sdp, req?}` / `{session}` | a WHEP offer for the screen on thing `id` (server/video-sources.ts), at most one per 2 s; answered `video-answer {id, session, sdp}` or `video-error {id, why, code}`. |
| `capture-result` | service | renderer legs | `{id, dataUrl?/error?}` | answers a server `capture` request (backs HTTP `/screenshot`). |
| `shader-refused` | service | any joined leg | `{id?, what, vs, fs, budget}` | this WebGL client refused a shader over the world's budget (`@world.capacity.shaderKB`, client/lib/render/sync-gate.js): one `shader` line in the flight recorder, read by `debug` and `world_debug`. The client's claim: numbers and a sanitized name, at most 32 per connection and 10 per 10 s (server/messages.ts). Never logged. |
| `capture-capabilities` | service | embodied legs | `{capture: {version: 1, engine: "unreal", scene}}` | an opt-in native donor says it can capture (server/screenshots.ts captureCapability); anything else clears it. |
| `world-fork` | admin | owner | `{to}` | a new world (its own genesis) whose founding request names this one, holding a copy of its current state; answers `world-forked`. The copy isn't charged to the owner's rate; a world over `FORK_MAX_MB` (default 32) is refused, and an owner makes one copy at a time. |
| `operator-repair` | admin | server operator (`SERVER_OPERATORS`) | `{id, verb, args}` | a server operator's recorded repair of the world it is in (PROTOCOL §7a): `set`/`delete` of @world `roles:<id>`, `access`, `default-role`, `role-defs`, `unban`; answers `reply` with `operator: true`; the request's body carries `operator: true`. |
| `world-reset` | admin | the most senior owner (its founder, unless they left ownership; `seniorOwner`) | `{name}` (must equal the world's) | archives the log beside it and re-founds the world for the same owners. |
| `world-bans` | read | the owner, or anyone holding a moderation power here (`mute`, `kick`, `ban`, `pauseScripts`) | `{}` | answers a `mod` text summary. |
| `world-upgrade-review` / `world-upgrade` | — | a server operator (`SERVER_OPERATORS`) or the world's owner (the first-protocol server's records bind the owner to this account, or name them with no account: server/owner-recognise.ts `recogniseOwner`), by a session or an agent credential (no join needed) | `{id, world}` / `{id, world, approved: <report hash>}` | an old-format world's upgrade (docs/operator/TRANSLATING-OLD-WORLDS.md): the CLI's dry-run report `{ok, world, report, hash, owner?, warning?}`, then the backup and the CLI's translation bound to that hash `{ok, world, backup, report, rollback, people, owner?, claimed?, owned?, warning?}`. `owner {recognised: "bound" \| "name", name}`: how an owner was recognised; `claimed: true` + `owned`: an ownerless world's upgrader is now its owner; `warning`: no owner is bound to an account; `people`: everyone who holds a role, with the account bound to them (if any). Refused `{ok: false, refused: {code, reason, fix?}}`: not-old, rights (ask the server's operator or the world's owner), cli, shape (approved isn't a hash), busy, rate, stale (another hash), refused, failed (server/upgrade.ts). |
| `server-ban` / `server-unban` / `server-bans` | admin | server operator (`SERVER_OPERATORS`) | `{id, days?, reason?}` | server-wide, persisted in `.bans.json`, not requests (there is no server-wide log). |

## 4. Server → client messages

- `snapshot` — the join answer, flat: `{type: "snapshot", dialect, v, requires,
  world: <world id>, name: <directory name>, you, actor, gen, seq, state,
  physics, names, holds, mine, verbs, voice, chat: {recentChat, chatTotal, floored}, yourSurfaces,
  recording, avatars (roster), yourRights, restore, present[{id, avatar, pose,
  declares?, surfaces, session}], briefing}`. `world` is the world id, as in the log; the
  directory name is `name`; `you` is this connection's id and `actor` the id
  the log knows you by. `state` is the fold at `seq` (each component
  wrapped `{v}` or `{redacted: true}`, as in the digest); `physics` is the
  sim layer's snapshot (what flies, from which launch); `chat` is always
  `recentChat: []`, since speech is arrival-only, `chatTotal` the master
  log's line count for an admin, else the says this reader can page back to (those since
  their arrival), and `floored` whether an arrival floor is in effect (as on `history`). `voice` is
  whether this server carries voice (`VOICE_TRANSPORT`); when false, `relay-cred` is refused. `briefing` is `{motd, consent, docs: [{title,
  url, version}]}` (`consent`: the one-sentence join line on body consent): each `url` is absolute at the server's public origin when
  `IDENTITY_NATIVE_ORIGIN` (legacy fallback: `HN_NATIVE_ORIGIN`) is set to an http(s) one, and otherwise relative to the
  world server's HTTP base (resolve it against that base with a trailing `/`), and
  `version` is `sha256:` and the hex digest of the bytes `GET /agents.md`
  serves at the join, the route's ETag quoted; when the guide can't be read,
  `docs` is empty and the motd says so.
  A joiner adopts the snapshot and
  folds on from `seq + 1`; one that doesn't know `{dialect, v}` refuses
  it whole with `unknown-version` (shared/protocol/replica.js `adopt`), never
  a half-view. Cost scales with the world, not its history. (`cut` was the
  old nested payload: docs/decisions/LOG-VOCABULARY.md §1.8.)
  For a connection whose identity doesn't inspect (PROTOCOL §7, Perception and inspection), `state` and `physics` hold
  only what it may perceive, and the proxies its body's simulation meets (each carries `hidden` or hangs under a thing
  that does: never drawn, listed or named); `holds` names only those things, and what the connection holds itself. The
  `holds`, `drag` and `drive` frames, and the join's `geom` follow-up, follow the same rule. `body-inbox` is the
  `inbox` reply's projection, and `debug` tells such a connection no scripts and only its own lines.
- `view` — `{type: "view", dialect, v, world, seq, state, physics, names, holds, mine, actor}`: a fresh cut of
  the world for this connection alone (server/sight.ts), when something became hidden or shown or its rights changed
  what it may inspect: at most one per connection per presence frame (66 ms), however many flips land. The client
  adopts it as it adopts a snapshot's fold (replica.js `adopt`) and folds on from `seq + 1`; nothing else about the join
  changes.
- `geom` — async join follow-up: `{geom: {lib: {bbox}}}` placeholders. Sent once per join after the snapshot, even
  empty (`{}`: a world without models, or none the server could size): every size this join will get has come, and
  the arrival hold stops waiting on unsized models (client/lib/realize/models.js geomLanded).
- `log` — `{world, from, entries, names?}`: the raw entries the authority just
  appended, starting at seq `from`, fanned to everyone (to a connection that doesn't inspect, filtered: ops on what it
  isn't sent dropped, a perceived value projected, someone else's request body as `{commitment}`; `after` marks a
  skip); `names` maps new
  identities to display names. The authored plane's only carrier. A gap, a
  redaction, a governance entry or a genesis means the client can't continue
  its snapshot and asks for a fresh one (`resync`).
- `reply` — `{id, verb, ok, reply}`: the authority's own answer to your
  request, whole under `reply` (`{ok: false, refused: {code, reason,
  fix}}` when refused). A request whose creates named placeholders (`$name`:
  a writer never chooses an id, PROTOCOL §7 "Ids are the authority's") gets
  `reply.ids`: `{"$name": "<the id it was minted>"}`. A write that lets someone go from a
  socket they occupy says so in its notes (`{who, vacated: true, socket, why}`), and the one let go finds
  `vacated {socket, host?, by, why, at?}` in their body inbox (the `inbox` request; PROTOCOL §5): presence, never logged.
- `holds` — `{world, holds: {id: {by, hand, grip?|offset?, second?}}}`:
  who holds what (presence), sent whenever it changes and in every snapshot.
- `moderated` — `{verb, by, text}`: bystanders' line when the authority removed
  someone. A guest's mute is also filed against their address and re-issued
  at their next join, as one record per moderator: all the channels that
  moderator muted, to the latest end; their unmute lifts it.
- `frame` — `{seq, t, poses{id: pose}}`: the ~15Hz stage tick, latest-wins,
  dropped for clients with >32KB backlog (skip-to-current, never queue). `t` is
  the world's AUTHORITY clock (the one that stamps entries' `ts`; never behind
  the log), not raw wall time (spec/PHYSICS.md §5.1). A pose MAY carry `q` (a
  normalized `[x,y,z,w]`: the full body's orientation, e.g. a swimmer's tilt) and
  `locomotion` (`{mode?, medium?, body?}`, strings ≤ 32: descriptive, never
  authority; docs/reference/UNDERWATER-PRESENCE.md); both ride `frame`, `present[].pose`
  and `restore`. To a connection without inspect, a pose's `seat`, `use` and `climb`, in `frame` and
  `present[].pose`, go only when the thing they name is one it gets on the log (server/sight.ts posesSeen).
- `clock` — `{t0, t}`: the answer to a client's `clock {t0}` (`t0` echoed, `t`
  the authority clock): a round-trip clock sample (`client/lib/server-clock.js`).
  `{t}` alone (no `t0`): the authority clock sent just before each `snapshot`
  to a join that asks (`clock: true`), a join's or a travel's, so the client
  has a one-way sample of the server's clock before anything needs it, in an
  idle world too and before its first round trip. A client that asks finds the
  snapshot by its type, not by its place among a join's messages. A join that
  doesn't ask gets no `clock`, and its messages are as they were.
- `arrive` / `leave` — embodied presence transitions. `arrive` carries `{id, avatar, declares?, session, actorId?, guest?}`:
  `declares` only when the participant declared one (§6a). `session` (also on
  each `present` record) is opaque presence metadata: the joining page's own
  id, else a token for the leg. A reconnect of the same page keeps it, so
  clients can scope a sender's utterance counter by it. It grants nothing.
  `leave` carries `{id, reason}` where `reason` is `"left"` (deliberate `leave`,
  travel, or clean close 1000/1001/1005), `"timed-out"` (abnormal drop / idle
  timeout 1006, or MCPL host loss 4001), `"replaced"` (session takeover), or
  `"kicked"` (moderation or access removal) — identical for humans and agents
  (`shared/presence-wire.js`).
- `ping` — `{}`: server-initiated connection liveness probe sent after half of
  `PRESENCE_STALL_MS` (default 30 s) of silence from an embodied participant
  (#530); clients answer `{type: "pong"}` so healthy background tabs wake on
  `ws.onmessage` even under browser timer throttling.
- `presence` — `{id, stalled}`: server-derived liveness transition (#530),
  broadcast when an embodied participant stays silent past `PRESENCE_STALL_MS`
  (`stalled: true`) and cleared (`stalled: false`) on the next valid JSON
  inbound frame (excluding `leave`); also carried on `snapshot.present[]` as
  `stalled: true` while stalled. Never accepted from client-authored `pose`
  frames (`server/pose-check.ts` strips `stalled`). Clients render stalled
  participants with the `away` mark and `"connection stalled"` label without
  overwriting their voluntary `presence` choice. On the MCPL server↔host leg,
  `mcpl/net-server.ts` separately reuses its transport-level WS pinger
  (`MCPL_PING_SEC`, `MCPL_STALL_MISSES`, default 1 missed ping) to send
  self-only `{type: "host-stalled", stalled: boolean}` to the world server
  while the attached host stops answering WS pongs (and clears it on the next
  pong or message); the server ORs `hostStalled` with wire `stalled` to emit
  the same `{type: "presence", id, stalled}` and `snapshot.present[].stalled`
  without touching voluntary `pose.presence`, so healthy mid-turn thinks stay
  `"present"`.
  `left` — `{world}`: confirms a client's explicit `{type: "leave"}` request.
  `surface-transition` — `{id, surface, gen, retired}`: aux-leg
  join/takeover visibility (sfu-* re-keying, TTS hold capability).
- `error` — `{error, refused?}`: every refusal, human-readable; `refused`
  (`{code, reason, fix?, class?}`), where present, is the same cause for a program. `mod` — `{text}`:
  moderation query/act summaries.
- `history`, `debug` — request answers (echo `reqId`).
- `reports-open` — `{n}`: how many open reports this connection may read, when that changes; `null` once it may read none. Sent only to someone who may read reports, or could until now.
- `anim`, `puppet`,
  `bodydrag`, `caption`, `typing`, `drag`, `performed` — presence
  relays, shapes as sent (see §3) plus attribution stamps.
- `capture` — `{id, follow?, view?, at?, width?, height?, frame?}`: server asks a renderer leg (or an opt-in native donor, `capture-capabilities`) for a PNG; answered by `capture-result {id, dataUrl? | error?}` (server/screenshots.ts, the broker: roaming renderers, PNG validation, generations). `at` frames a placed thing instead of a body. `width` and `height` are the image size (960 × 540). `frame` is the optional framing, `{dist?, height?, pitch?}`, normalised by `shared/shot-frame.js` on both ends and sent only when a field is given; absent = the fixed default framing. It is nested so that no field of the message itself, such as the image's `height`, is read as framing. Its fields:
  - `dist`: `third`/`selfie` only. Flat distance from the body in metres, clamped to [0.5, 30]. The camera sits behind the body for `third` and in front for `selfie`. Defaults: 3.4 for `third`, 2.6 for `selfie`.
  - `height`: `third`/`selfie` only. Camera height above the body's feet in metres, clamped to [0, 30]. Defaults: 2.1 for `third`, 1.6 for `selfie`.
  - `pitch`: `first` only. Gaze tilt in degrees, clamped to [-85, 85]; positive looks up, negative looks down. Omitted keeps the existing gaze of about −4.3° (dropped 0.6 m over 8 m).
- `renderer-travel` — `{world}`: the broker sends an idle roaming renderer to a world no renderer serves; it re-joins there on the same socket.
- `notice` — `{text}`: something the person should know now that isn't chat (a timed grant ending in five minutes). Shown as a toast and a chat line.
- `speech-state` — `{proximity, near, radius, effectiveRadius, maxHearingRadius, earmuffs, inRange, zone}`: debounced per-listener speech status (who can hear you now, effective radius, and active `audio-volume` zone; `zone.notice` is server-authored and present strictly when `inOut === 0`, disclosing which roles hold `readChat` access here). To a listener without inspect, a zone on a thing they don't perceive is labelled "this space" (`zone.label` and the notice). Never logged.
- `video-answer`, `video-error`, `video-closed` — about one screen, to the connection that offered. To a connection
  without inspect, a screen it doesn't perceive answers `video-error` with code `no-video`, exactly as an id with no
  video does, and an open session closes (`changed`) once its screen is hidden, as one whose video came down.
  `video-state` — `{states, admitted}`: each admitted source's last state, to everyone; it names sources, not things.
- `world-forked`, `world-reset` — admin outcomes.
- `avatar-updated` / `avatar-profile-updated` — library changes (VRM upload,
  profile edit), broadcast to every world.

## 5. Who may write what

The wire carries requests; rights are the authority's, keyed on the components a
request would change, never on the request's name (PROTOCOL.md §7). In
short: any component on an entity needs **builder**; anything on `@world`
needs **owner** (or the `editWorld` permission for sky, grass, water and weather, `grantRoles` for a `roles:<id>` below your rank), except `blueprints:*` (publishing a blueprint, builder), the ground (`terrain`, `terrain-feature:*`, `terrain-tile:*`: builder) and `assets:*` (generate);
`use`, `say`, sitting and carrying what a thing's `grabbable.who` allows are
open to the **basic role**. Roles live on `@world` as `roles:<identity>`.
`snapshot.yourRights` (and a fresh one whenever roles change) is the
client's view of the same answer; the authority re-checks everything anyway.

Requests are open: anyone may add a verb, a `use` action or a script
command, and none of them grants a right. State words are closed: a new
feature is a new component.

## 6. HTTP surface (routes.ts, one line each)

`/ws` (upgrade) · `/auth` GET/POST + `/authcfg` + `/whoami` + `/logout`
(archipelago-home) · `/version` + `/client-version` (build identity) ·
`/library/*` + `/library-list` + `/library-models` (asset library:
upstream-patched > store > eidoverse-video precedence) · `/upload` POST ·
`/avatars` + `/animations` (rosters) · `/geom` (bbox summaries) · `/screenshot`
(render-for-me via a renderer leg; its old name `/snap` answers too until 2027-03-01, shared/shims.js) · `/thumb`, `/thumb/*` (thumbnails) ·
`/perflog` POST (client perf beacons) · `/agents.md` (the agent guide, its ETag
the guide's current version, quoted, 304 to an `If-None-Match` naming it, 503
when it can't be read) · `/shared/*`, `/node_modules/*`, `/` (client serving).

The voice merge adopted upstream's #104 relay-floor wire wholesale:
the `rtc` message is RETIRED (the mesh's SDP lane, deleted with voice.js);
seven SFU-signaling messages arrive (`sfu-answer`, `sfu-ice`, `sfu-pos`,
`sfu-want-negotiate`, `relay-cred`, `voice-moderate`, `voice-consent` —
credentialed, gen-bound, inline in server.ts's switch beside join), plus
server→client `voice-service` (incarnation-stamped state) and the attest
`performed` receipt gaining `rung: "authorized-claim"` + `incarnation`.
Cryptographically bound `surface: "voice"` auxiliary legs (`auxBound: true`,
attached to a live embodied primary of the same account) may signal on the SFU
(`relay-cred`, `sfu-answer`, `sfu-ice`, `sfu-want-negotiate`, `voice-consent`)
and `attest` alongside embodied primaries (`sfu-pos` remains primary-only since
`SpeechGate` reads the primary body's authoritative pose); see `services/agent-audio/README.md`.
Reach travels inside presence pose bags (`pose.reach`; the server drops a limb
whose target isn't here, is out of the world's range or hasn't consented, tells the
reacher what became of each limb, `server/reach-gate.ts` gateReach, and
relays the rest — see the amended spec/PROTOCOL.md §5).

Wire additions since the v0 freeze (each flagged in its commit):
physics (spec/PHYSICS.md): `snapshot.physics` (the sim layer's snapshot: what flies,
from which launch, adopted by joiners) ·
`/defs` (the def registry, charter §3 — instance content as data, slice 2) ·
`/tick` (heartbeat gauges, charter §4 — per-system runs/worst-ms/errors,
slice 3) · server→client `defs-updated` `{}` (def hot-reload push, slice 6 —
a def file changed on disk; clients re-fetch /defs and regrow what the
changed content shapes; presence-plane, never logged).

## 7. Quirks recorded, not yet ruled on

Underwater/native-client extension (2026-09-10): optional `pose.q` normalized
body quaternion and `pose.locomotion` descriptive metadata are validated and
relayed on the existing presence lane. See `UNDERWATER-PRESENCE.md`. No new
verb, permission, server physics or log dialect is introduced.

Flagged for the phase-1 protocol review — each is as-built behavior a new
client must currently reproduce, and a candidate for a deliberate ruling:

1. `world-fork`/`world-reset`/`world-bans` and the `server-ban`/`server-unban`/`server-bans` family are
   messages, not requests — world lifecycle lives outside the authority.
2. Objects settle through requests (put, drop, throw: checked requests),
   while `bodydrag` settles through the dragged body's OWNER, on the
   presence plane. Two motion idioms, one seam.
3. `snapshot.yourRights` is advisory — clients re-derive rights from
   `@world.roles:*` in their own fold; the authority re-checks everything
   anyway.
4. There is no private channel on this wire (whisper was removed 2026-10-18).
   Direct messages are planned at the identity level, above any one world;
   whatever carries them must not touch a world's log.
5. `bc` and `capture-result` are service lanes (forensics, render volunteering)
   riding the same socket as gameplay.

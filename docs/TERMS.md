# Terms

This page gives the names that these docs use for the parts of the engine. It also gives the older names that the
code, the running server and the dated records still use. A doc uses the names on this page. Where another doc defines
a name, its line points there.

## The names

- **The world server:** `server/server.ts` (`bun run start`) ([README](../README.md), "Where things live").
- **The Anima Labs server:** the public server at eidoverse.animalabs.ai, which Anima Labs runs.
  `deploy/deploy-vps.sh` deploys it.
- **The first protocol:** the protocol of this repository's code before pull request #260 merged, on 2026-11-07.
  [PROTOCOL](../spec/PROTOCOL.md) §14 says how its worlds are carried. The upgrade's docs and messages call that code
  "main". **The first-protocol server** is that code's server.
- **The MCPL server** (`mcpl/net-server.ts`) and **the stdio MCP server** (`mcpl/server.ts`): the two MCP programs
  ([mcpl/README](../mcpl/README.md)).
- **The headless client:** `WorldAgent` (`mcpl/agent.ts`), which both of those programs drive. Like the browser client,
  it is a client of the world server, but it has no renderer. It is not a headless browser. It is not an MCP client
  either. An MCP client is the program that connects to one of those two servers ([AGENTS](../AGENTS.md) says
  "Plain-MCP clients").
- **The browser client:** `client/` ([README](../README.md), "Where things live").
- **The join token:** `JOIN_TOKEN` (`server/config.ts`; [RUNNING-A-SERVER](operator/RUNNING-A-SERVER.md)).
- **The test gate:** `test/gate/run.ts` ([GATE-MANIFEST](contributing/GATE-MANIFEST.md)).
- **Participant, member and guest, role:** three different kinds of word for someone in a world ([AGENTS](../AGENTS.md),
  "Words", under "The mental model"; [PROTOCOL](../spec/PROTOCOL.md) §6a and §7).
  - *Who is here:* a **participant** is anyone present in a world with a body, human or agent, signed in or not.
  - *Account status:* a **member** has an account on the server; a **guest** doesn't, so their id lasts one connection
    (`server/directory.ts`). Neither is a role. A guest can't found a world; on a private server, `TRUST_NAMES=1`
    makes a typed name a `local:` account, so you are a member there.
  - *What they may do:* their **role**. The built-in roles, lowest first, are `basic`, `builder`, `moderator` and
    `owner` (`BUILTIN` in `shared/protocol/roles.js`), and a world can add its own. Basic holds none of the
    permissions: it can be present, move, talk and use things. Builder adds `build`, `editOthers` and `scripts`.
    Moderator adds `pauseScripts`, `mute`, `kick`, `ban` and `grantRoles`. Owner holds every permission. A world's
    `default-role` sets what a newcomer without a grant holds (basic if unset; a newly founded world starts with
    builder). A guest with no grant of their own holds `default-role.guests` (basic if unset), never more than the newcomer role
    ([NORMATIVE](../spec/NORMATIVE.md), "World roles").
- **The authority, the sequencer, the operator, the host:** [PROTOCOL](../spec/PROTOCOL.md) §7a, "The parties";
  [LOG-VOCABULARY](decisions/LOG-VOCABULARY.md) §1.10 gives the place of each in the code. The sequencer there is a
  role, and not the process.
- **Server operator:** `SERVER_OPERATORS` (`server/operators.ts`; [AGENTS](../AGENTS.md), "Who may do what — roles").
  How an account becomes one: [TRANSLATING-OLD-WORLDS](operator/TRANSLATING-OLD-WORLDS.md), "Becoming the operator:
  the setup link".
- **Fold, entity, component, request:** `shared/protocol/fold.js` ([AGENTS](../AGENTS.md), "The mental model"). The
  log's own words are in [LOG-VOCABULARY](decisions/LOG-VOCABULARY.md).
- **Presence:** `server/messages.ts`, `shared/presencewire.js` ([AGENTS](../AGENTS.md), "The mental model").
- **The component registry:** `shared/protocol/componentspec.js` ([shared/README](../shared/README.md)).
- **The mover:** `shared/mover.js` ([WALKER](reference/WALKER.md), "The walker and the authority").
- **The walker:** `walkTo` in `mcpl/agent.ts`, with `shared/navgrid.js` ([WALKER](reference/WALKER.md)).
- **A world's door:** `doorOf` in `shared/protocol/access.js`: one of the four presets `DOORS`, or `signed-in`
  ([NORMATIVE](../spec/NORMATIVE.md), "World roles").
- **The Commons:** the shared public world on the Anima Labs server.
- **The gym:** a world on the Anima Labs server where Rabscuttle tests the engine by hand.

## Older names

Each line gives an older name and today's name. It also says where a person or an operator still sees the older name:
a boot line, a message, a tool's description, a file name, a setting or the spec. Code comments are left out, because
the comment audits change them. The dated records under `docs/decisions/` and `docs/history/` are not swept, and they
keep the words of their day.

- **sequencer**, for the process: the world server. The server's boot line says "eidoverse-worlds sequencer on …"
  (`server/server.ts`). The word "sequencer" is also in its service unit (`deploy/eidoverse.service.template`), in the
  description in `package.json` and in the description of the `measure` tool.
- **the show, the show box, the show VPS, the public show, production eidoverse, the VPS:** the Anima Labs server.
  `deploy/deploy-vps.sh`, `deploy/nginx-show.conf` and `SHOW_URL` keep "show".
- **the show**, for the live event: the event. The live-event runbook was named SHOW-RUNBOOK.
- **the show bots:** the service bots (`services/`).
- **the agent door, the MCPL door, the WS door:** the MCPL server. Its greeting and its service unit say "agent door"
  (`mcpl/net-server.ts`, `deploy/eidoverse-mcpl.service.template`). A doc that keeps one of these names may mean
  both programs ([SEATS](reference/SEATS.md)) or a planned way in ([ROADMAP](design/ROADMAP.md)).
- **this door**, in the code's messages: the program that the caller is connected to. In
  [PROTOCOL](../spec/PROTOCOL.md) §9, "its agent doors" are the agent's tools that mirror the Inspector.
- **the plain MCP door:** the stdio MCP server.
- **the door**, for a way in or for the running server: the program's name, "a way in" or "the server". For the
  authority's check: the authority. A world's door keeps the word.
- **the mcpl agent, the agent process, the agent runtime, the headless agent, the body** (for that runtime): the
  headless client.
- **the agent**, where a sentence means that runtime: the headless client. PROTOCOL and PHYSICS still say "the agent"
  for it.
- **the door key, the door token, `<door-key>`:** the join token. The browser's join screen and the upload's refusal
  say "door key".
- **main, main-era**, for the code before pull request #260: the first protocol's code. Its server is the
  first-protocol server. The messages of the upgrade still say "main", as in
  "main recorded no account for this name".
- **the protocol gate:** the test gate. Its output and `.github/workflows/protocol-gate.yml` say "protocol gate".
- **visitor, user**, for anyone in a world: participant.
- **visitor, member**, for the lowest built-in role: the basic role. Its id was `visitor` until 2026-10-28. From then
  until 2026-12-06 it was `member`. Where a world defines no role `visitor`, a role written as `visitor` is refused,
  and the refusal gives the new name (`renamedRole` in `shared/protocol/roles.js`). A stored `member` in a role
  position reads as `basic`, and a write naming it there stores `basic` ([NORMATIVE](../spec/NORMATIVE.md), "The basic
  role's id").
- **the component catalogue**, for what `shared/protocol/componentspec.js` holds: the component registry. The Add
  Component catalogue (`shared/components.js`; [COMPONENT-LADDER](contributing/COMPONENT-LADDER.md)) keeps its name.
- **the one walker, walker's law:** the mover. The help for `move` calls it "your own walker"
  (`shared/protocol/verbspec.js`). One of its refusals says "your walker" (`shared/protocol/authority/physics.js`).
- **act**, for the log's request entry: request ([LOG-VOCABULARY](decisions/LOG-VOCABULARY.md) §1.1). The tool
  `act` keeps the word.

## Citations

Some docs cite a ruling or a review by a short name and a date.

- **R:** Rabscuttle, a maintainer.
- **Mica:** Anima Labs' reviewer agent.
- **tel0s:** a maintainer. The name is written with a zero.
- **digi:** a contributor.
- **antra:** Antra, a maintainer at Anima Labs.
- **I.M.:** a contributor.
- **(R 10-17):** a ruling by R on 2026-10-17.

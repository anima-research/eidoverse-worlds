# Translating a first-protocol world — the operator's procedure

If you run this server, open the setup link printed in its console (or add your account to `SERVER_OPERATORS`).
Otherwise ask whoever runs it.

## Quick start: do this, in order

This checklist is for an operator on the host, who can be a human or an agent. It handles one world at a time. Run from
the engine checkout, with the settings that the server itself runs with: `TRUST_NAMES`, `BACKUPS_DIR`, `EIDOVERSE_DIR`,
`OPT_DIR` and `PATCH_DIR`. In each command, `<dir>` is the server's `WORLDS_DIR`, and `<world>` is the world's folder
name. The splash's **Upgrade world…** button runs steps 2 and 3 for you: see *Upgrading from the browser*, below.

**This checklist is procedure, not authorization.** Obtain world-specific operator authority and give the world's
owners and participants the agreed notice before translating it. Deploying a new protocol version does not by itself
authorize translating any world.

1. **Back up** `<dir>/<world>/` somewhere off the host. The tool makes a verified backup in `BACKUPS_DIR`, and it keeps
   the old log. Both are on this host, so a copy that you hold elsewhere is the real undo. No old-protocol server may
   still be serving the world, because the translation refuses a log that changed since its dry run. A server on this
   protocol may run meanwhile. It doesn't serve the world until the world is translated.

   When rehearsing on a copy, take the copy from a cleanly stopped old server: a live copy's `snapshot.json` lags behind
   `log.jsonl`, so the snapshot oracle skips the comparison (`WARNING: snapshot.json NOT compared`) and can hide
   disagreements until the real cutover.
2. **Dry run** the translation with the command below. The dry run writes no world.

       WORLDS_DIR=<dir> bun tools/world.ts translate <world> --dry-run --no-founder-key

   The dry run may refuse because the world has no owner. Then run it again with `--claim` added, and put
   `EIDO_UPGRADER_ACCOUNT=<your account> EIDO_UPGRADER_NAME=<your name>` in front. Every translation ends with an
   owner: see *An ownerless world is claimed*, below. The hash of the report covers the claim, but not the account that
   makes the claim. So the account in `EIDO_UPGRADER_ACCOUNT` becomes the owner of the world.

   Now read the report that the dry run printed. If its `refused` isn't `null`, stop and read it. It names what this
   protocol can't carry, and it names what can be done on the old server first. It may name a person who can only
   watch in the old world. For such a person, the owner chooses one of three outcomes on the old server. That choice
   is the owner's to make. Have the owner make it, and then run the dry run again, or ask the maintainers.

   The last lines of the report are `report-hash <hash>` and the arguments for step 3. Use the `report-hash`, not the
   `sha256` inside the report, because that `sha256` is the old log's. The report states a trial period, and your
   approval of the report accepts that period.
3. **Translate in place** with the command below. If step 2 needed `--claim`, this command needs it too, because the
   approved hash includes the claim. Put the same `EIDO_UPGRADER_ACCOUNT` and `EIDO_UPGRADER_NAME` in front of it as
   well.

       WORLDS_DIR=<dir> bun tools/world.ts translate <world> --no-founder-key --approved <report-hash> --operator-only-no-owner

   The command backs the world up to `BACKUPS_DIR`, and it builds and verifies the new world beside the old one. It
   swaps the new world in under the same name only if every check passes. The old log stays as `log.original.jsonl`,
   and the output names the backup. On a failure the original is untouched, and the command says why. In a rare case,
   the swap can't put files back. The command then exits 2 and lists what to move by hand. Each try makes a backup, so
   delete the ones you don't need.
4. **Check it** with `WORLDS_DIR=<dir> bun tools/world.ts info <world>`. Then start the server if it isn't running,
   join, and look around. The report listed the people who have no account yet, and the bans that have none. Ask for
   the account of each one, and start with the owners. Then bind each account with the `operator-repair.ts bind`
   command from the report. Put `WORLDS_DIR=<dir>` in front of that command. Bind the account before the person joins
   if you can: see *Binding an imported owner*, below. For a person who already signed in, see
   *If they already signed in*.
5. **If anything is wrong,** stop the server first, because a server that still serves the world would write the
   translated files back. Then `WORLDS_DIR=<dir> bun tools/world.ts rollback <world>` puts the old files back. A join
   or a bind writes to the translated world. After any write, rollback refuses until you add `--discard-changes`. With
   that flag, rollback drops the history that was written, but it keeps any bind made since.

**Always deploy and translate in the same sitting.** A server on this protocol doesn't serve an untranslated world: its
operator and owner see the upgrade splash, and everyone else is told the world is unavailable. So a world is closed
from the moment the new server runs until the world is translated.

The rest of this page explains what each step checks and why.

Informative (recut C19, 2026-10-21): how an operator translates a world, moved out of spec/PROTOCOL.md §14, which keeps
only what a translated log must be. Where this and §14 disagree, §14 wins.

The first protocol (an untyped verb log) is retired. An old world's log can
be translated once, one way, into a world of this protocol, in two steps.
`bun tools/world.ts translate <world> --dry-run --no-founder-key`
writes no world (only this host's custody key, the first time one is needed; a
translation an earlier run left half done is reported, not finished) and prints the **dry-run report** — the old log's size and
sha256, the translator and fold build, `founderKey: null`, the counts
(entries, changes, guards that become locks, models without bytes here),
`guards.ids` (below),
`output` (the digest of the state the translation writes, so new code or new
model bytes between the review and the apply refuse it), the
translator's DROPPED table (what every translation drops or renames by
design), and `deferred`: every use of a feature this protocol does not carry
yet — and the report's sha256. The translation itself takes `--approved <that
hash>`: the report is recomputed from the old log as it stands and must hash
to it (else refused, both hashes named: the log or the tool changed since it
was read).

`guards.ids` lists the things still guarded when the old log ends, sorted by
their id in the new world. Things that end with both a guard and a lock are
left off the list. An escaped id reads `x--…`. The review screen and the
owners' note show the old name beside it, in quotes. A long name becomes an
`h--…` id instead, and that id shows no name. After translation, a former
guard is stored as an ordinary lock. This list tells the owners which locks
were guards. The report leaves out an empty list, so its hash stays the same
for a world with no guard left. An in-place translation also keeps the list as
`guards` in `translation.json`. The note to the owners names the first five.

**A translation names no founder and carries no owner's signature.** First-
protocol logs record accounts, never keys, so nothing can yet bind a key to
the old world's owner; a key handed to the tool would be the operator's
choice, recorded as the owner's approval and installed as tier 0. So
`--founder-key` and `--approve-sig` are refused before anything is written,
the new world's tier 0 is empty (§13), and the approval is the **operator's**
countersignature alone: an ed25519 signature by the host's custody operator
key (never its sequencer key; whoever runs the tool on the host is the
operator, and the tool signs) over `eidoverse-approve-translation:<world>:<hash>`,
given only when the operator says `--operator-only-no-owner`, knowingly. The
writer checks it itself (`approvalProblem`) before the log is written: a
countersignature missing, not verifying, or over another hash or world, an
approval carrying an owner's signature, or a founder key is refused by name.
The approval rides in the new log as the system's `translation-approved` request
right after `translated` (`body {report, approval: {over, owner: null,
operator: {key, sig}, noOwner}}`, `noOwner` saying in words that no owner was
attested): provenance a reader checks against `log.original.jsonl`. The fold
never reads it (§1).

In this guide and in the upgrade's messages, "main" is this repository's code before pull request #260 merged, which spoke the first protocol. It is not today's `main` branch. Main's #248/#254 components (`water`/`air`/`traversal`/`vehicle`/`collision`/
`environment` on an entity) are carried, each to its home (spec/PROTOCOL.md
§14); the translator's DEFERRED table is empty. A world that uses a
**deferred feature** — a water volume or an air box on `@world`, which has
no frame to hold one (`water` on `@world` without one is the world's water
level and is carried) — is **refused**, naming each use (component, entity, actor, seq); an approval
cannot override the refusal. Nothing of a world is ever dropped quietly.

**What a translation keeps of main's meaning** (translate-v1@31, R 10-28; the
report lists each one):

- *Rights.* Main gave everyone without a grant its `'*'` rule, builder when
  none was written, guests included; a world with no owner let everyone build
  and generate. The translation writes that out: `default-role` with
  `guests` the same role. An ownerless world is builder for everyone else,
  rank and all, once its upgrader claims it (every translation ends with an
  owner: translate-v1@31): `default-role` builder for newcomers and guests,
  every grant below builder written builder (main read none), and builder's
  `role-defs` carrying generate; its `'*'` is unread, as main's was. So a
  `who: builder` gate admits everyone, and anyone who may build lifts a
  builder-strength lock, as in main. In an owned world, main's `visitor` is written `basic`, this
  protocol's lowest rung (translate-v1@52; @51 wrote `member`, so a report
  approved under it must be made and approved again). The
  report's `rights` says which, and its notes what can't be said (generate
  for guests in an owned world). Worlds founded new keep this
  protocol's defaults.
- *Particles.* A preset retuned with main's knobs (wobble, up, spread, gravity,
  grow, swirl, twinkle, converge, rotate, color, blending) becomes a derived
  effect document: the Essential with those knobs read as the builder read
  them, stored in the world's `blobs/` by its content address and named by the
  `particles` component. A knob with no faithful reading stays in
  `imported:particles` and is listed with why.
- *Lights* fall off at decay 2 (inverse square, as every new light), each
  brightened once so it matches main's at half its own range: intensity ×
  (range/2)^0.3 (main's rig fell off as d^-1.7).
- *Ranges.* A value outside the component registry's ranges is brought inside
  them and listed (`adjusted`), so the world's next edit isn't refused.
- *Vehicle bands and swim speed* (translate-v1@29, R 10-28 item 50): a
  vehicle's `minY`/`maxY` are two hidden walls only that vehicle meets (`collider
  {blocks: ['hulls'], layer: [its own band layer]}` and its thing's `collider {mask: [1, that layer]}`,
  Godot's collision layers, translate-v1@32; at [0, y, 0], 200 km square: every legal x/z), set off by the hull's box as
  this host measures it, so the hull's origin keeps main's band exactly (a hull
  the host can't measure: at `minY`/`maxY` themselves, the whole hull in the
  band). Another vehicle passes through the band (@29-@31 stopped every one). Each wall is locked
  (builder strength, as every translated lock: a builder may lift it knowingly). Water `speed` is
  `physics-volume {kind: 'speed', factor: speed / 2.4, modes: ['swim']}` (main slowed only the swim) on the water's zone
  (translate-v1@35, named physics-volume since @51; 2.4 m/s is the stroke a volume swims at here), so a
  swimmer there strokes at main's pace; walking and wading on that floor are
  not slowed (translate-v1@37), as in main. A speed within 5% of 2.4 m/s
  writes no volume of its own, and the report says which; but where another
  water's speed is written, every water without its own gets
  `physics-volume {kind: 'speed', factor: 1, modes: ['swim']}`, so where they
  overlap each keeps its own stroke (translate-v1@42).
- *The stage edge* (translate-v1@31): where main had neither bounds nor a
  terrain it kept walkers and swimmers within 78 m of the origin and fliers
  under 60 m. Here `@world.bounds` is the only edge, so such a world gets the
  box x/z ±78 m, y −2..60 m, grown 2 m past anything placed, any water volume
  and any vehicle band outside it (the report's `stage`). Every other world
  walks and flies as far as its own bounds allow; with none, anywhere.
- *Inferred lamps* (translate-v1@31): main lit a glowing model (an emissive
  surface) with up to two lamps of its own. This protocol infers none (an
  emissive material glows; a light is a light component, as in Godot, Unity
  and Unreal), so each lamp main drew is a `light` child at its spot, measured
  from the model on this host: main's colour, range 12 m, and its brightness
  at 6 m under decay 2 (the report's `lamp`).
- *Carried, with their fate said:* vehicle `probes` (retired: the authority's
  hull sweep).
- *Sky audio* (the weather's own sounds) is `@world.sky.audio`, as main's.
- *A person's own `none` or `spectator`* (translate-v1@36): in an owned
  world, `none` becomes a ban in `world.mod.jsonl` with the grant's end, so
  they stay out; a live `spectator` (unless `*` is spectator) refuses the
  translation by name, since there is no watch-only grant for one person.
- *Duplicate old role keys for one identity* (#469): when two old role keys
  fold to the same account with different grants (role, flags, expiry, or
  caption deed — for example `Linn` as `owner` and `linn` as `builder`), the
  translator refuses by name rather than letting the later key overwrite the
  earlier one; revoke or align the duplicate grant on the old server and
  translate again. Two keys that fold to the same identity with the same
  translated grant pass cleanly.

A report reviewed under an earlier translator is never approvable: each
version translates differently, so its hash differs, and the refusal says so.

**Server bans from before accounts.** A main-era `.bans.json` entry that names
only a name is bound at boot to the one account main recorded for it
(`.principals.json`, or a pair another world's log stamped). One main's records
bind to no one account, or to several, is kept on disk, never enforced (it would
hit namesakes), said in the boot log and listed in the operators' `/gbans` as
"pre-account ban: bind to a person or lift": `server-ban <the name>` binds it to
whoever wears that name here, `server-unban <the name>` lifts it.

It is translated in place: the world keeps its name, and the old log stays
beside the new one as `log.original.jsonl`, renamed, never written (the swap
refuses unless the old log still holds exactly the bytes that were
translated: nothing an old server wrote meanwhile is dropped); a directory
whose `world.jsonl` is a world of this protocol is served as one whatever
else it holds. (`translate <old> <new>` translates into a new name instead, leaving the old directory as it was.)
The swap also writes `translation.json`: every file it renamed, every file
it made (`world.jsonl`, `poses.json`, `world.mod.jsonl` for imported bans,
`blobs/` for derived particle effects)
with its sha256, the identities it minted, the report hash and the approval.
`bun tools/world.ts rollback <world>` undoes the whole swap from
it: the made files removed, the originals renamed back (the same files: bytes,
inode, mtime), the minted identities forgotten (those nobody has bound or
renamed since), the manifest removed — the world directory byte-identical to
before, and the shared directory rewritten without those identities (a
directory file the translation itself created stays, holding none of them). A made file the server has written to
since refuses the rollback unless `--discard-changes`, so no history is lost
unknowingly. Each old entry appears in the new log as a `request` with verb
`imported` (`body {verb, args, from}`) or as a `say`, followed by the change it
produced; fields with no component in this protocol ride along as `imported:<name>`. A
translated world is an ordinary world from then on.

Links to a translated world keep working, and its `snapshot.json` stays beside it as
`snapshot.original.json`. A world is translated into a
temporary directory and checked first (0 divergences, the result opened as the
server opens it, and agreement with the old server's own `snapshot.json` where
there is one); on any failure nothing is moved and it says why. Re-running it
on a translated world refuses. Old runtime scripts are kept
as a record on `@world` and never run: `scripts` lists them as
`needs-reinstall` (docs/guide/SCRIPTS.md says how to port one).

This protocol's own pre-release worlds were never deployed, so none is migrated: a log this server's reader
doesn't fold is refused, loudly. The worlds dir's key files are renamed to `.custody.json` /
`.directory.json` on the next boot, so everyone in it keeps their identity.

## Upgrading from the browser

Opening an old-format world as its server's operator or its owner (below)
shows a splash: "This world was saved by an older Eidoverse. It needs a
one-time upgrade before anyone can enter.", the server's own sentence, and a
link to this page. Anyone else is told what a missing world tells them
(`world-unavailable`: a world never says it exists to someone it isn't open to). The join is still refused
(close 4005); its `error` carries `refused {code: "old-format", doc,
upgrade: "operator-or-owner", operator, may, owner?}`, so agents read the same thing in words.

A server **operator** or the world's **owner** may upgrade it (R 10-28),
signed in (a session, or an agent's credential; never a typed name):

- an operator: an account listed in `SERVER_OPERATORS`, or the one that opened the setup link (below);
- an owner **bound** by main's own records: the old log's grant carried the
  account, or main's `.principals.json` or another world's log on this server
  pairs the owner's name with exactly this one account (as below, step 2);
- an owner main recorded **no** account for, whose name the signed-in
  account's name is (any case), when main's records never bound that name to
  another account and only one account on this server holds the name.
  Name-matched ownership is provisional, an alpha risk the owner accepted,
  until durable accounts; the pre-upgrade backup stays the undo.

An owner main recorded several accounts for is not guessed, and no sign-in
proves nothing: everyone else is told an operator or the world's (verified)
owner can upgrade it, and sees no report (it names people). The review's and
the upgrade's replies (`owner {recognised: "bound" | "name", name}`) and the
server's log say how the owner was recognised. **The owner who upgrades stays
the owner:** the translation binds that owner (and no one else) to the
upgrader's account, and the report says so (`claim {by, how: "bound" | "name"}`,
in the approved hash); a rollback forgets that binding.

**An ownerless world is claimed.** A world with no owner at all becomes the
upgrader's (`world.ts translate … --claim`, the account from
`EIDO_UPGRADER_ACCOUNT`): the report says so (`claim`, in the approved hash),
the upgrader's identity is set owner as their own recorded operator repair,
and the builder role gains generate, so everyone else keeps what main gave
them there (build and generate). The result and the success page say "You're
now this world's owner". The boot notice's commands carry `--claim` with
`EIDO_UPGRADER_ACCOUNT=<your-account>` (yours, as `SERVER_OPERATORS` lists
it), so the command line claims as the browser does. Without `--claim` the
dry run and the translation refuse, naming the fix: every translation ends
with an owner. Existing owners always stay owners.

The splash of anyone who may upgrade has a **Upgrade world…** button. It shows the dry-run
report (what carries, what is mapped, what has no home and is kept as
`imported:<name>`, what is dropped by design, what is refused) and its
hash. **Back up and upgrade** is the only action: the server runs this
page's CLI itself (`world.ts translate <world> --no-founder-key --approved
<that hash> --operator-only-no-owner --claim`), so the browser path and the command
line are one path. A report that changed since it was reviewed is refused.
The result screen says where the backup is and how to roll back. The world
opens on the next join; nobody needs to restart the server.

The server reads the CLI's answer only when it is complete (server/one-shot.ts):
the CLI frames it, says it holds nothing open, and leaves no process behind.
If the CLI has answered but doesn't finish exiting (Bun 1.3.14 on Windows
sometimes doesn't), the server ends it after 5 s, takes the answer, and logs
`[oneshot] upgrade apply <world>: semantic result complete / forced process cleanup {…}`.
An answer it can't trust (no frame, something left open or running) is
reported `interrupted`: the upgrade may or may not have happened; check the
world before upgrading again.

## Becoming the operator: the setup link

A server with no operator (`SERVER_OPERATORS` empty, and nobody claimed it yet)
prints one line at boot (R 10-28):

    No operator yet. Open http://localhost:8940/setup#token=… in a signed-in browser (an agent: POST {token} to /setup with Authorization: Bearer) to become this server's operator.

Open it in a browser where you are signed in to this server (behind a proxy,
the same `/setup#…` on its public address). The page says "You're this server's
operator." An agent claims it with `POST /setup`, body `{"token": "…"}`, and
`Authorization: Bearer <its credential>`. The link works once: the account is stored in
`<worlds dir>/.operators.json` (0600; read at every boot and merged with
`SERVER_OPERATORS`), the token is gone, no link is printed again, and `/setup`
is a missing page. Being the operator takes effect at once, no restart.
To revoke it, remove the account from `.operators.json` (or delete the file)
and restart the server; operators named in `SERVER_OPERATORS` are removed there.

The link is a credential, printed by design on the boot console and nowhere
else (Jupyter's and Plex's first-run links work the same way; the token rides
the `#` fragment, so no request line or access log carries it). If the console
is shipped somewhere shared, claim the link first. A `SERVER_OPERATORS` entry
that isn't an account is refused at boot; with none left, the link is printed.

An agent claims it with its own credential, in the header, never the URL:

    curl -X POST http://localhost:8940/setup -H "Authorization: Bearer <agent credential>" -H "content-type: application/json" -d '{"token":"…"}'

It becomes the operator as the same account its join proves (`agent:token:<id>`
or `aid1:<iss>:<sub>`). A Bearer sent beside a session cookie is the claimant, and an
invalid one is refused, never falling back to the cookie. A guest (no sign-in) is refused, as is a wrong or used
token, another site's page, and more than a few tries a minute. The token lives
only in the server's memory: a restart before it is used prints a new one.

## Upgrading a main-era server

A server from the main era (the time of the first protocol, before pull request #260 merged) named its operators in `WORLD_ADMIN`, often by
display name, and its worlds record their owners by display name. Three
things change, and nobody is locked out.

**1. Name yourself by account.** With no operator listed at all, the setup
link (above) is the quickest way. Otherwise: the variable is now `SERVER_OPERATORS`, and
it lists accounts, never names. Rewrite

    WORLD_ADMIN=Name

as

    SERVER_OPERATORS=human:discord:123456789012345678

(several are comma-separated). To find your account id, sign in to the
server in a browser and open `https://<your server>/whoami`: the `"sub"` it
shows is the id to write. An enrolled agent's account is
`agent:token:<its id in tokens.json, lowercased>`. For one release the server
still reads `WORLD_ADMIN` too (merged with `SERVER_OPERATORS`) and logs one
line at boot asking you to rename it. An entry without a `:` in either is
refused loudly in the boot log and operates nothing; the server still boots
with the good entries (and, with none left, prints a setup link).

**2. Upgrade the world; its owners come with their accounts where main
knew them.** A main-era world mostly records its owners by display name.
The upgrade binds each name to the account main itself recorded for it, when
there is exactly one: the server's `.principals.json` (every account a
verified door saw, under its name), or a pair main stamped into another world
on the same server (a grant's or ban's `sub`, a placer's). The world's own
record wins over both. That is the rule main's own grant used to resolve a
name, so whoever signs in with that account is the owner, as before.

A name main recorded no account for, or several, comes over as an
*imported* person: it holds its role, and no account can be it yet. The dry
run lists every role holder, bound or not (`people` in the report), and says
for each unbound one why and how to bind it:

    owner fable has no account yet (main recorded no account for this name): bind with WORLDS_DIR=/srv/eido/worlds bun tools/operator/operator-repair.ts bind commons u-dk5m2x7qz3hwbna4rvpc <their account>

Bans come over the same way: a banned name is bound to main's one account for
it, so that account stays banned, and the report lists every ban (`bans`,
in the approved hash) with the account it holds against or why none. A ban
bound by name alone says "check it": a guest who wore the name was someone else.

If no owner is bound to any account, the dry run, the report
(`ownerWarning`), the browser's review and result, and the server's log all
say so, naming them. The upgrade still runs: refusing it would leave the
world refusing everyone, its owners included, while once it is upgraded a
server operator enters it and can bind them (below).

**Binding an imported owner.** Ask the owner for their account (the `"sub"`
`https://<your server>/whoami` shows them when they're signed in), then, on
the host:

    WORLDS_DIR=<dir> bun tools/operator/operator-repair.ts bind <world> <their old name, or its u- id> <their account>

From then on, signing in with that account *is* that identity, with its roles,
in every world. The bind is recorded in the world's `world.mod.jsonl` as an
operator repair (`verb: "bind"`, `operator: true`); the account itself is kept
only in the server's directory. The identity must have a record of its own in
that world: an entry it wrote, a role it holds, or a ban or mute on it. Being
named in someone else's entry (the recipient of their old speech) isn't one. It
refuses an identity that isn't imported (one already bound, or a guest), an account that isn't one
(`human:<provider>:<id>`, `agent:token:<id>`, `aid1:<iss>:<sub>`,
`local:<name>`), a name two imported people share (name the `u-` id instead),
and an account that already wears another identity here. The server may keep
running: it picks the bind up at that account's next sign-in.

**If they already signed in.** An owner who signed in to this server before
being bound already has an identity of their own, so their account can't
also wear the imported one. Give them the world from the inside instead. Ask
them to open the world (they arrive as a newcomer), and, while they're there,
look them up and give them the world with operator-repair. Put your browser's
`ew_sess` cookie for the server in place of `<cookie>` (or set
`EIDO_AGENT_TOKEN` to an operator agent's token instead, plus
`EIDO_KEY=<join-token>` when the server sets `JOIN_TOKEN`), your server's
address for `https://your.server`, and the world's name for `<world>`:

    EIDO_SESSION=<cookie> bun tools/operator/operator-repair.ts https://your.server <world> whois '{"name":"Ann"}'
    EIDO_SESSION=<cookie> bun tools/operator/operator-repair.ts https://your.server <world> whois '{"name":"Ann-tann"}'

The first looks up the old owner's name: the entry marked `"imported": true`
is the old record. The second looks up the name on the real owner's
nameplate, which may carry a suffix (here `Ann-tann`) because the imported
record holds the plain name: the entry marked `"here": true` is the person in
front of you. Give them the world, and clear the old record's role:

    EIDO_SESSION=<cookie> bun tools/operator/operator-repair.ts https://your.server <world> set '{"id":"@world","component":"roles:u-THEIR-ID","value":{"role":"owner"}}'
    EIDO_SESSION=<cookie> bun tools/operator/operator-repair.ts https://your.server <world> delete '{"id":"@world","component":"roles:u-IMPORTED-ID"}'

(`u-THEIR-ID` and `u-IMPORTED-ID` are the two `id`s whois printed.) The
owner's rights change at once; each repair is the operator's own recorded
act, marked `operator: true`.

**3. Nobody is locked out.** A server operator enters every world and can
always run operator-repair there: to set or clear anyone's role, the world's
`access` and `default-role`, or lift a ban. If an owner is lost, banned, or
was never bound, `operator-repair bind` or operator-repair set is the way back in.

## Backups

Every in-place translation, from the CLI or the browser, first copies the
whole old world directory to `BACKUPS_DIR/<world>-<UTC yyyymmddThhmmssZ>/`
with a `SHA256SUMS` file, then re-reads every copy and checks its hash
against the original. Any copy error or mismatch refuses the translation
before anything moves. `BACKUPS_DIR` defaults to `backups/` beside the
worlds directory; it may never be inside it (every directory there is
served as a world). The translation's output and `translation.json` name
the backup. Nothing writes to a backup afterwards, and `rollback` never
touches it. A translation that fails after its backup was made keeps that
backup (the refusal names it): each try makes another, so delete the ones
you don't need.

To restore one by hand (stop the server first): check it with
`(cd <backup> && sha256sum -c SHA256SUMS)`, move the world's directory
aside, then copy the backup back under the world's name without its
`SHA256SUMS` and `CUSTODY.json`:

    mv worlds/<world> worlds-aside-<world>
    cp -a backups/<world>-<stamp> worlds/<world> && rm worlds/<world>/SHA256SUMS worlds/<world>/CUSTODY.json

`rollback <world>` is still the first way back (it undoes the swap byte for
byte); the backup is for when that can't run.

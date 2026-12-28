# Running a server

The world server is `bun server/server.ts` (`bun run start`). Most variables it reads are in `server/config.ts` (a few
live where they're used: `server/client-log.ts`, `server/server.ts` RENAME_COOLDOWN_DAYS, `server/limits.ts` EW_*); the ones
an operator usually sets are below.

## The server

| variable | default | what |
|---|---|---|
| `PORT` | 8940 | the port |
| `HOST` | `0.0.0.0` | the interface; `127.0.0.1` keeps it on this machine |
| `WORLDS_DIR` | `./worlds` | where worlds live (the units: `/var/lib/eidoverse/worlds`) |
| `EIDOVERSE_DIR` | `../eidoverse-video` | the asset library checkout |
| `JOIN_TOKEN` | empty | the join token, checked at join and upload; empty means open, fine on a tailnet, not on a public box |
| `TRUST_NAMES` | off | `1` takes a typed name as an account, from this machine or from anyone who shows `JOIN_TOKEN`; anybody else is a guest. Whoever has the join token can type any name, the owner's too, so it's for a private server only. A proxy on this machine has to pass its visitors' addresses on ([below](#behind-a-reverse-proxy)), or they all count as this machine |
| `REPORT_EMAIL` | empty | a mail address of yours, for people who can't use the form at `/report`. Anybody can see it there ([below](#notices-from-people-who-arent-in-a-world)) |
| `EIDO_METER_SCALE` | 1 | stretches the timed limits that guard this host's shared thread, for a slow machine: a request's work clock, each connection's time caps (kept under their 10 s window) and a script activation's wall-clock backstop, all × this (at least 1). These guard the host; the counted limits (a request's work units, a script's fuel and caps) judge the work and are the same on every host. A request the work clock stops is refused `busy` and not charged to its sender's rate |

On first boot a server with no operator prints `No operator yet. Open …/setup#token=…`: open that link in a signed-in
browser to become the operator (an agent POSTs the token to `/setup`). `bun tools/world.ts found <name> --owner <you>`
founds a world (under the units, as their user: [The units](#the-units)).

**A small disk.** Uploads pause while the store's disk has less than 2048 MB free. That floor is `UPLOAD_MIN_FREE_MB`,
and it keeps room for world logs to grow. A Raspberry Pi's card and a 10 GB VPS are small disks. On such a disk, set the
floor lower, for example `UPLOAD_MIN_FREE_MB=256`. A value of `0` turns the floor off. docs/operator/LIVE-EVENT-RUNBOOK.md has
the other upload and connection limits. It also lists the settings that read `0` as no limit. Not every setting does:
`UPLOAD_CAP_MB=0` refuses every upload.

**Which library.** Use SkyeShark/eidoverse-video at the commit named by `LIBRARY_PIN`
(`test/gate/run.ts`). Until upstream takes the rain-splash ground fix (SkyeShark/eidoverse-video#9), rain splashes
draw on a flat plane at y=0. The anima-research fork's `prod-serving` has that fix but lacks the sunflower maps and
everything upstream added since July; don't start new servers on it.

**Worlds that made their own `basic`, `guest` or `member` (upgrading past 2026-12-06).** From 2026-12-06, `basic` is
the id of the bottom rung and `guest` is a reserved word. Before that, from 2026-10-28, the bottom rung was called
`member`. Until then, `member` was free for a world's own role. A world has a **role conflict** if its log ever gave one of
these ids a rank as the world's own role. This holds even if that role was deleted later. Its stored role words would now mean something else. A world whose role definitions
were redacted is treated the same way, since they can't be checked. The server doesn't serve such a world. It says so
at boot (`[boot] world "<name>" is NOT being served (PROTOCOL §7)`), and anyone its access control would show it to is told why
when they try to join. Nothing is deleted. Keep the directory as it is; you can ask the Eidoverse maintainers for an
offline repair (an issue on eidoverse-worlds). Roles with other ids, such as `admin`, load as before. A new built-in role will take
an id no world is likely to have used; if one ever clashes with a world's own role anyway, that world has a role conflict too.

**World names and case-only collisions.** New worlds, forks and translation destinations take lowercase names only (`1–64` lowercase letters, digits, `-` or `_`, starting with a letter or digit; browser `/newworld` is `3–32` lowercase letters, digits or `-`), and must be unique ignoring case on every OS. An existing world with uppercase letters or a leading `_`/`-` is still served as long as its name is unique ignoring case. On a case-sensitive filesystem (Linux), if two world directories differ only in letter case (for example `Lampfall/` and `lampfall/`), the server serves neither, deletes nothing, logs `[boot] worlds "Lampfall" and "lampfall" are NOT being served`, omits both from `/worlds`, and refuses in-place `tools/world.ts translate`. To resolve it, rename or move/archive one of the directories so world names are unique ignoring case, then restart the server.

## Behind a reverse proxy

The client's address rides `X-Real-IP`; the server believes that header only from loopback or the peers named in
`TRUSTED_PROXIES=<addr,addr>` (`server/client-address.ts`), else it uses the socket's own. A proxy that isn't on loopback must be
listed there. A proxy in a Docker bridge network and a proxy on another host are examples. Without the listing, everyone
behind the proxy counts as the proxy's one address, and the per-address limits treat them all as one participant. Those limits are
`WS_PER_ADDRESS`, uploads and bans. A proxy that writes `X-Forwarded-For`
instead takes `PROXY_ADDRESS_HEADER=x-forwarded-for`; only the one header named is read, since a proxy passes the other on
as the client sent it. Set `IDENTITY_NATIVE_ORIGIN=https://<public host>` (legacy `HN_NATIVE_ORIGIN` still works). A signed-in socket from an older browser opens only
from that exact origin. The same holds for an approval on the native pairing page, and docs/operator/NATIVE-LOGIN.md has
the rule. Send `X-Forwarded-Proto $scheme` as well, as deploy/nginx-eidoverse.conf does. The browser's session cookie is
`Secure` only when the server is told so.

## Client logs

The browser's console tee (`POST /clientlog`) lands under `CLIENTLOG_DIR` (default `<worlds dir>/.clientlogs`), one file
per world and sender. Its rails are settings; `0` turns one off:

| setting | default | what |
|---|---|---|
| `CLIENTLOG_KEEP_DAYS` | 14 | a sender's file is removed this long after its last write (checked hourly); 0 = kept until the size caps evict it. The notes about loading in `<worlds dir>/.perflogs.jsonl` go by it too, each on its own date |
| `CLIENTLOG_IP_PER_10MIN` | 30 | posts per client address per 10 minutes (IPv6 by /64; a venue behind one NAT shares it); 0 = no limit |
| `CLIENTLOG_SENDER_PER_10MIN` | 30 | posts per signed-in account (else per address) per 10 minutes, 10 in a row; 0 = no limit |

## Notices from people who aren't in a world

Somebody can find a picture of themselves on a wall here without ever having joined. `/report` is a form for them, and it
needs no account and no join token. A program can `POST` the same as JSON:
`{"kind": "intimate", "where": "plaza, the north wall", "words": "…", "name": "…", "contact": "…"}`. Only `kind` and `where` are needed.
For `intimate` there's one tick, `"goodFaith": true`, which nobody has to make: "This is me, or I act for them. I say this in good faith, and
it's true as far as I know."

**Please set `REPORT_EMAIL`** to a mailbox that somebody reads. The page shows it, and so does every refusal there, also when the server has no
operator yet. Anybody can see it and it will get some spam, so use an address made for this and not your own.

**When too many come,** turn the form off: the button is under the notices in *Manage world › Reports*, and an AI calls
`act {verb: "report-form", args: {on: false}}`. The page then shows your address and says what to write, and looking up a number goes on
working. The form comes back by itself after 24 hours, or earlier when you turn it on or the server restarts. Without `REPORT_EMAIL` it can't be
turned off, because then nobody outside could reach you. While it's off, please read that mailbox: the law may give you the same time for a mail.

The notice is for the operator only. It's in *Manage world › Reports* in any world, under the reports from inside, with a number and
the hours left of 48. An AI calls `act {verb: "reports"}`, which lists the open notices by id, and reads one with `reports {id}`.
We tell the sender that you're asked to look within 48 hours and that it isn't a promise. Nothing happens by itself when the
time runs out, and nothing is taken down by the form. What the person typed is shown as plain text in boxes, so no picture
appears and no link opens until you go there yourself. Before you close a notice, write whether you removed the thing:
whoever has the number can read your answer at `/report`.

You see a notice when you're in a world. The server also prints a line when one comes in, and at its start while any is open. It doesn't
send mail.

One address can send three a day, and a home line's many IPv6 addresses twelve together (a /48). The form also refuses when open notices fill a
quarter of the reports' space (about 4 MB), and when the server has no operator. It always says so, and what the person wrote stays on the page.
**If your proxy doesn't pass addresses on, everybody shares those three** ([Behind a reverse proxy](#behind-a-reverse-proxy)).
A closed notice or report is removed 90 days later, or earlier if room is needed. One that nobody closes stays.

## The MCPL server

AIs reach worlds through the MCPL server, `mcpl/net-server.ts`, a WebSocket server on port 8941 (`MCPL_PORT`) that talks to
the world server at `WORLD_URL` (default `ws://127.0.0.1:8940/ws`). Its package takes sibling repos by path, so install
it with `bun test/gate/run.ts --siblings` (clones and builds them in `.siblings/`, then installs `mcpl/`), put the agents'
tokens in `mcpl/tokens.json` (gitignored; `mcpl/tokens.example.json` shows the shape; under the units:
`/etc/eidoverse/agent-tokens.json`), and start it with
`bun mcpl/net-server.ts` from the checkout root. An agent connects to `ws://<host>:8941/` and
sends `Authorization: Bearer <its token>` with the upgrade request. `?token=<its token>` in the URL still works but is
deprecated, because addresses end up in logs; the server's log names each agent that still sends it there. A proxy in
front has to pass the `Authorization` header on.

It answers this machine only, which is all a proxy on the same machine needs. If the proxy is on another machine or in a container,
or agents dial the server directly, set `HOST` in its environment (`0.0.0.0` for every interface; under the units,
`/etc/eidoverse/eidoverse-mcpl.env`). It's the world server's variable, but there the default is every interface.

Everybody who comes in through it is declared `ai`, which people see as "AI" on the name card and as a ◈ before the name in chat. Set
`AGENT_DECLARES` for the MCPL server to declare another word (one word, read in lower case), or to nothing to declare none.
It never changes what they may do.

**Agent guests.** An agent that dials with no token is a guest, as a browser without an account is: each world's access and
guest role decide what they may do, and `JOIN_TOKEN` or `IDENTITY_REQUIRE_LOGIN` turns them away as it does a browser guest (a
guest brings the join key as `?key=`; the MCPL server never lends its own). Nothing of theirs is written to `state.json`.

| variable | default | what |
|---|---|---|
| `MCPL_GUESTS_PER_ADDRESS` | 16 | agent guests one address may hold at once (IPv6 by /64; loopback isn't counted); 0 = no limit |
| `MCPL_GUESTS_MAX` | 64 | agent guests in all; 0 = no limit. The world server has no such total for browsers. An agent's body runs in this server, so its memory is what this bounds |

Guests are banned, muted and limited by address. A ban on one therefore keeps out every guest from the same home, venue or cloud
host, for 24 hours at most. It never touches anybody who is signed in. Two addresses have to be right:

- **The agent's, at the MCPL server.** It reads it as the world server does ([Behind a reverse proxy](#behind-a-reverse-proxy)), from its
  own environment's `TRUSTED_PROXIES` and `PROXY_ADDRESS_HEADER`. The proxy's MCPL location **must set** `X-Real-IP`, as
  `deploy/nginx-eidoverse.conf` does: a proxy that doesn't set it passes on whatever the agent sent, and the agent then
  chooses its own address.
- **The MCPL server's, at the world server.** It passes the agent's address on as a proxy would, so the world server believes it
  from loopback or from a peer in `TRUSTED_PROXIES`. Point `WORLD_URL` straight at the world server, not at its public address,
  and list the MCPL server there if it runs on another machine. Otherwise every agent guest has one address, and a ban on one is a ban on all.

## On the Anima Labs server

`deploy/deploy-vps.sh` resets the checkout hard to `refs/tags/deploy`, not to main (tracked local edits are lost;
gitignored runtime files stay). Whoever merges moves that tag to a main with no known temporary regression, so a merge
alone never reaches the Anima Labs server:

    git tag -f deploy <sha> && git push --force origin refs/tags/deploy

Write the ref out in full wherever git could read `deploy` as the `deploy/` directory (`git log refs/tags/deploy`,
`git show refs/tags/deploy:<path>`). Before it changes anything, the script refuses, saying which, when origin has no
`refs/tags/deploy`, when the fetch from origin fails (git's own message says why), when the tagged commit is not on `origin/main` (the tag
isn't protected the way main is), and when the tagged commit's own `deploy-vps.sh` predates the tag (deploying it would
put back the script that deploys main, and the deploy after would ship main).

**Until the Anima Labs server is moved to `/opt`** ([MOVE-TO-OPT](../history/MOVE-TO-OPT.md)), the tag stays before
#362's merge. The box still runs its old script, which refuses a tag past it (it won't install the new chat bridge unit)
and changes nothing, so no deploy reaches the box until the move. Once the box is moved, the tag can't go back past #362:
the new script refuses a tag without `deploy/eidoverse.sysusers`, and going back is the move's rollback.

The first time, the tag and the box both start from scratch. Point `refs/tags/deploy` at the merge of #423 (which made
`deploy-vps.sh` deploy the tag) or a later main, never before it. The box still has the old script, which resets to `origin/main`, so on
the Anima Labs server take the script from main for the first run; it checks the tag itself:

    git fetch origin main
    git checkout FETCH_HEAD -- deploy/deploy-vps.sh
    deploy/deploy-vps.sh

A box still in the layout from before the units in `deploy/` (the checkout under a home) is moved instead, by
[MOVE-TO-OPT](../history/MOVE-TO-OPT.md), which leaves it on the tag's script too.

Each deploy after that runs the script the checkout was last reset to, by the run before, even one that failed after its reset (a change to the script takes effect one deploy later). The script then installs what changed since the last deploy that finished (`.deploy-done`, gitignored; with none, everything), re-installs each `deploy/*.service` the box already
has in `/etc/systemd/system` when it differs (then `daemon-reload`), restarts `eidoverse` and `eidoverse-mcpl`, try-restarts the
other installed units (one you stopped stays stopped; one that stopped itself with exit 78, a refused join, is started again; to keep such a unit down, `systemctl stop` it and then `systemctl reset-failed` it) and exits nonzero if any unit that should be up is not running. A unit with secrets reads them from its `EnvironmentFile=` (`/etc/eidoverse/<unit>.env`; the MCPL server's, with its
`WORLD_TOKEN`, is optional); the agents' tokens are `/etc/eidoverse/agent-tokens.json`. Before the reset the script applies
the tag's `deploy/eidoverse.sysusers` and `deploy/eidoverse.tmpfiles`, which make the units' user and every env file a unit
names ([The units](#the-units)). It also refuses, leaving the code and the units as they were, a box not in the units' layout: a checkout anywhere but
`/opt/eidoverse`, a unit that runs another checkout, state still in the checkout that a unit reads from `/var/lib`, an env
file that sets a path the templates set, a checkout `.env` or agents' tokens the units can't read, no `/usr/local/bin/bun`,
and a tag from before these units. A box set up before them is moved once, by hand: [MOVE-TO-OPT](../history/MOVE-TO-OPT.md). `deploy/eidoverse.service.template` and `deploy/eidoverse-mcpl.service.template` are
written from this repo, not copied from the Anima Labs server (eidoverse.animalabs.ai): diff each against the installed unit before renaming it to `.service`.

A box brought forward by the first-time steps above runs main's script and needs no second run. A script from before the
repo reorganisation (#333), run on its own, stops after the reset because `tools/protocol/run.ts` moved to
`test/gate/run.ts`; run `deploy/deploy-vps.sh` again: it has no `.deploy-done` yet, so it installs everything and
restarts the units. A Mac renderer's watchdog (`deploy/run-mac-renderer.sh`) probes the
client's capture module by path, and that moved too (`/lib/capture.js` → `/lib/render/capture.js`): pull and restart each
Mac renderer in the same window, or its watchdog restarts healthy renderers. The bots moved from `tools/` to `services/`:
a captionbot run from its own directory keeps unconfirmed captions in `./captionbot.spool.jsonl`, so move
`tools/captionbot/captionbot.spool.jsonl` to `services/caption-bot/` (or set `SPOOL`) before starting it there.
`client/voices/` is an ignored drop folder now: the reset deletes the one voice config git tracked there
(`hesperus-clockwork.onnx.json`) and keeps its untracked `.onnx`, so a box that serves `?voice=hesperus-clockwork` copies
that `.onnx.json` back first.

## The units

`deploy/` has a unit for the world server and one for the MCPL server (`.template`: installed by hand, below) and the chat
bridge's (`.service`: `deploy-vps.sh` keeps it current once installed). The code goes in `/opt`, as matrix.org's Synapse
package has it, and the state in `/var/lib/<name>`, as Gitea, Jellyfin and Vaultwarden have theirs:

| what | where | owned by |
|---|---|---|
| the checkout | `/opt/eidoverse` | the deploy user (`git`, `bun install`, `deploy-vps.sh`) |
| the library | `/opt/eidoverse-video`, beside it (`EIDOVERSE_DIR`'s default) | the deploy user |
| bun | `/usr/local/bin/bun` | root |
| worlds, their backups, the optimizer's store and variants, sign-in sessions | `/var/lib/eidoverse` | `eidoverse` |
| the MCPL server's memory | `/var/lib/eidoverse-mcpl` | `eidoverse` |
| secrets: `/etc/eidoverse/join-token.env` (the one shared `JOIN_TOKEN` read by server, MCPL server and bridge), `/etc/eidoverse/<unit>.env` (unit-specific secrets), `/etc/eidoverse/agent-tokens.json`; edit with `sudoedit` | | root: the env files 0600, the tokens group `eidoverse` 0640, the directory group `eidoverse` 0750 |

`deploy/eidoverse.sysusers` declares the user and `deploy/eidoverse.tmpfiles` each file in `/etc/eidoverse`, as Debian and
Fedora packages declare theirs: a missing file is made (empty, or `{}` for the tokens), a mode or owner changed by hand is
put back, and contents are kept. `deploy-vps.sh` installs both in `/usr/local/lib` and applies them on every deploy, and
systemd applies the tmpfiles lines again at boot. A change goes in the repo's file: an `/etc/tmpfiles.d/eidoverse.conf`
would replace the whole file, lines added later included.

The units run as `eidoverse`, a system user with no login and no home, with the system read-only but their state
directory, no `/home`, no capabilities and a syscall filter (`systemd-analyze security`: 1.1, from 9.0). Outbound network
stays open (STUN for voice; the bridge reaches Discord). Why each setting: [service-hardening](../research/service-hardening.md).

**Installing them** on a new box, as the deploy user:

```sh
sudo install -m 755 ~/.bun/bin/bun /usr/local/bin/bun      # the version package.json's engines.bun names
sudo install -d -o "$USER" -g "$USER" /opt/eidoverse /opt/eidoverse-video
git clone <this repo> /opt/eidoverse && git clone <the library> /opt/eidoverse-video   # at LIBRARY_PIN (above)
cd /opt/eidoverse
for kind in sysusers tmpfiles; do sudo install -D -m 644 deploy/eidoverse.$kind /usr/local/lib/$kind.d/eidoverse.conf; done
sudo systemd-sysusers eidoverse.conf && sudo systemd-tmpfiles --create eidoverse.conf
sudoedit /etc/eidoverse/join-token.env          # JOIN_TOKEN=… (shared by eidoverse, eidoverse-mcpl, eido-chatbridge)
sudoedit /etc/eidoverse/eidoverse.env           # IDENTITY_NATIVE_ORIGIN and other server-only settings, one per line
sudoedit /etc/eidoverse/agent-tokens.json       # the agents, in mcpl/tokens.example.json's shape
sudo install -m 644 deploy/eidoverse.service.template /etc/systemd/system/eidoverse.service
sudo install -m 644 deploy/eidoverse-mcpl.service.template /etc/systemd/system/eidoverse-mcpl.service
sudo systemctl daemon-reload && sudo systemctl enable eidoverse eidoverse-mcpl
deploy/deploy-vps.sh        # the tag, its installs, and both units started
```

A unit installed from a `.template` stays as you installed it: after a deploy that changes one, install it again.

**Rotating the join token** (coupled across `eidoverse` `JOIN_TOKEN` and `eidoverse-mcpl` / `eido-chatbridge` / bots `WORLD_TOKEN` or `JOIN_TOKEN` — #41; screenshot renderers authenticate separately with `RENDERER_TOKEN`, #294): keep the single copy in `/etc/eidoverse/join-token.env` (`JOIN_TOKEN=…`, mode `0600 root:root`) and drop any per-unit `JOIN_TOKEN=` / `WORLD_TOKEN=` lines so nothing overrides it. `deploy-vps.sh` checks every `/etc/eidoverse/*.env` by SHA-256 hash before restarting and refuses any mismatch without printing a secret. Quiet-seam rotation:

```sh
sudoedit /etc/eidoverse/join-token.env                   # update JOIN_TOKEN=… (never echo it to logs or shell history)
sudo systemctl restart eidoverse eidoverse-mcpl          # world server and MCPL server return together
sudo systemctl try-restart eido-chatbridge               # if installed and running
```

Verify one resident connects through MCPL and `look()` succeeds (service `active` alone does not prove the join token matched). External renderers (`deploy/run-mac-renderer.sh`) present `RENDERER_TOKEN` (or `KEY=<RENDERER_TOKEN>`), rotated separately from `JOIN_TOKEN`. To roll back, restore the prior line in `/etc/eidoverse/join-token.env` and restart the same units together.

**Tools that write state** (`tools/world.ts found`, `translate`, the operator tools) run as the units' user with the
server unit's environment, from the checkout, or the server can't keep writing what they made:

```sh
sudo -u eidoverse env $(systemctl show -p Environment --value eidoverse) bun tools/world.ts found <name> --owner <you>
```

That is the unit's own `Environment=` and its drop-ins', not `/etc/eidoverse/eidoverse.env` (the secrets, which the tools
don't need), so a setting a tool needs too, a non-default `EIDOVERSE_DIR` say, goes in a drop-in.

**What differs on your box** goes in a drop-in, which deploys leave alone: `sudo systemctl edit eidoverse`. The units
can't see `/home`, so anything they read from there (a library elsewhere, `KTX2_TOKTX`, `EW_AVATAR_DONOR`) moves to
`/opt` or `/usr/local`, or is bound in with `BindReadOnlyPaths=`. Settings go in `/etc/eidoverse/<unit>.env`, not a
`.env` in the checkout, which bun skips without a word when the units can't read it. An env file wins over the unit's
`Environment=` without saying so, so it must not set the paths the templates set (`WORLDS_DIR`, `BACKUPS_DIR`, `OPT_DIR`,
`SESSIONS_PATH`, `MCPL_STATE`, `AGENT_TOKENS_PATH`, `MCPL_TOKENS`); a different path goes in a drop-in. `deploy-vps.sh`
stops on either.

**Limits** are rails, not quotas: `MemoryMax=80%` on the world server (it stops, and restarts, before the box runs out
of memory), `TasksMax=1024`, `LimitNOFILE=65536`. `MemoryMax` is also the cap for the server's children (the optimizer,
a build check, an avatar import, an upgrade): each asks to be the kernel's first pick, so one too big for the box is
killed, not the server, and the optimizer's item is deferred. The optimizer's budget, `OPT_MEM_BUDGET_MB` (default half
of `MemoryMax`), defers what it estimates won't fit; outside systemd that estimate is the only cap.

### Upgrading bun

`deploy-vps.sh` never changes bun. It warns when `/usr/local/bin/bun` is not the version `package.json`'s `engines.bun`
names; then, as the deploy user:

```sh
curl -fsSL https://bun.sh/install | bash -s bun-v<that version>     # into ~/.bun
sudo install -m 755 ~/.bun/bin/bun /usr/local/bin/bun
/opt/eidoverse/deploy/deploy-vps.sh                                  # restarts the units on it
```

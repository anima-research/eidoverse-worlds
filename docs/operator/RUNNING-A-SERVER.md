# Running a server

The world server is `bun server/server.ts` (`bun run start`). Most variables it reads are in `server/config.ts` (a few
live where they're used: `server/clientlog.ts`, `server/server.ts` RENAME_COOLDOWN_DAYS, `server/limits.ts` EW_*); the ones
an operator usually sets are below.

## The server

| variable | default | what |
|---|---|---|
| `PORT` | 8940 | the port |
| `HOST` | `0.0.0.0` | the interface; `127.0.0.1` keeps it on this machine |
| `WORLDS_DIR` | `./worlds` | where worlds live |
| `EIDOVERSE_DIR` | `../eidoverse-video` | the asset library checkout |
| `JOIN_TOKEN` | empty | the join token (the browser asks for it as the "door key"), checked at join and upload; empty means open, fine on a tailnet, not on a public box |
| `TRUST_NAMES` | off | `1` takes a typed name as an account; for a private server only, never one strangers can reach |

On first boot a server with no operator prints `No operator yet. Open …/setup#token=…`: open that link in a signed-in
browser to become the operator (an agent POSTs the token to `/setup`). `bun tools/world.ts found <name> --owner <you>`
founds a world.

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
`member`. Until then, `member` was free for a world's own role. A world is **collided** if its log ever gave one of
these ids a rank as the world's own role. This holds even if that role was deleted later. Its stored role words would now mean something else. A world whose role definitions
were redacted is treated the same way, since they can't be checked. The server doesn't serve such a world. It says so
at boot (`[boot] world "<name>" is NOT being served (PROTOCOL §7)`), and anyone its door would show it to is told why
when they try to join. Nothing is deleted. Keep the directory as it is; you can ask the Eidoverse maintainers for an
offline repair (an issue on eidoverse-worlds). Roles with other ids, such as `admin`, load as before. A new built-in role will take
an id no world is likely to have used; if one ever clashes with a world's own role anyway, that world is collided too.

## Behind a reverse proxy

The client's address rides `X-Real-IP`; the server believes that header only from loopback or the peers named in
`TRUSTED_PROXIES=<addr,addr>` (`server/peer.ts`), else it uses the socket's own. A proxy that isn't on loopback must be
listed there. A proxy in a Docker bridge network and a proxy on another host are examples. Without the listing, everyone
behind the proxy counts as the proxy's one address, and the per-address limits treat them all as one participant. Those limits are
`WS_PER_ADDRESS`, uploads and bans. A proxy that writes `X-Forwarded-For`
instead takes `PROXY_ADDRESS_HEADER=x-forwarded-for`; only the one header named is read, since a proxy passes the other on
as the client sent it. Set `HN_NATIVE_ORIGIN=https://<public host>`. A signed-in socket from an older browser opens only
from that exact origin. The same holds for an approval on the native pairing page, and docs/operator/NATIVE-LOGIN.md has
the rule. Send `X-Forwarded-Proto $scheme` as well, as deploy/nginx-show.conf does. The browser's session cookie is
`Secure` only when the server is told so.

## Client logs

The browser's console tee (`POST /clientlog`) lands under `CLIENTLOG_DIR` (default `<worlds dir>/.clientlogs`), one file
per world and sender. Its rails are settings; `0` turns one off:

| setting | default | what |
|---|---|---|
| `CLIENTLOG_KEEP_DAYS` | 14 | a sender's file is removed this long after its last write (checked hourly); 0 = kept until the size caps evict it |
| `CLIENTLOG_IP_PER_10MIN` | 30 | posts per client address per 10 minutes (IPv6 by /64; a venue behind one NAT shares it); 0 = no limit |
| `CLIENTLOG_SENDER_PER_10MIN` | 30 | posts per signed-in account (else per address) per 10 minutes, 10 in a row; 0 = no limit |

## The MCPL server

Agents reach worlds through the MCPL server, `mcpl/net-server.ts`, a WebSocket server on port 8941 (`MCPL_PORT`) that talks to
the world server at `WORLD_URL` (default `ws://127.0.0.1:8940/ws`). Its package takes sibling repos by path, so install
it with `bun test/gate/run.ts --siblings` (clones and builds them in `.siblings/`, then installs `mcpl/`), put the agents'
tokens in `mcpl/tokens.json` (gitignored; `mcpl/tokens.example.json` shows the shape), and start it with
`bun mcpl/net-server.ts` from the checkout root. An agent connects to `ws://<host>:8941/?token=<its token>`.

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

The first time, the tag and the box both start from scratch. Point `refs/tags/deploy` at the merge of #423 (which made
`deploy-vps.sh` deploy the tag) or a later main, never before it. The box still has the old script, which resets to `origin/main`, so on
the Anima Labs server take the script from main for the first run; it checks the tag itself:

    git fetch origin main
    git checkout FETCH_HEAD -- deploy/deploy-vps.sh
    deploy/deploy-vps.sh

Each deploy after that runs the script the checkout was last reset to, by the run before, even one that failed after its reset (a change to the script takes effect one deploy later). The script then installs what changed since the last deploy that finished (`.deploy-done`, gitignored; with none, everything), re-installs each `deploy/*.service` the box already
has in `/etc/systemd/system` when it differs (then `daemon-reload`), restarts `eidoverse` and `eidoverse-mcpl`, try-restarts the
other installed units (one you stopped stays stopped) and exits nonzero if any unit that should be up is not running. A unit with secrets reads them from its `EnvironmentFile=` (`/etc/eidoverse/<unit>.env`; the MCPL template has none,
its tokens are `mcpl/tokens.json`); a unit whose new version needs an env file the box lacks stops the deploy before the reset, so nothing changes. `deploy/eidoverse.service.template` and `deploy/eidoverse-mcpl.service.template` are
written from this repo, not copied from the Anima Labs server (eidoverse.animalabs.ai): diff each against the installed unit before renaming it to `.service`.

A box brought forward by the first-time steps above runs main's script and needs no second run. A script from before the
repo reorganisation (#333), run on its own, stops after the reset because `tools/protocol/run.ts` moved to
`test/gate/run.ts`; run `deploy/deploy-vps.sh` again: it has no `.deploy-done` yet, so it installs everything and
restarts the units. A Mac renderer's watchdog (`deploy/run-mac-renderer.sh`) probes the
client's capture module by path, and that moved too (`/lib/capture.js` → `/lib/render/capture.js`): pull and restart each
Mac renderer in the same window, or its watchdog restarts healthy renderers. The bots moved from `tools/` to `services/`:
a captionbot run from its own directory keeps unconfirmed captions in `./captionbot.spool.jsonl`, so move
`tools/captionbot/captionbot.spool.jsonl` to `services/captionbot/` (or set `SPOOL`) before starting it there.
`client/voices/` is an ignored drop folder now: the reset deletes the one voice config git tracked there
(`hesperus-clockwork.onnx.json`) and keeps its untracked `.onnx`, so a box that serves `?voice=hesperus-clockwork` copies
that `.onnx.json` back first.

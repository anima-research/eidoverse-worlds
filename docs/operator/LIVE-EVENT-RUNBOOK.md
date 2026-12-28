# Live-event runbook — Sonnet Bedrock deprecation event

Target: 24 performers (mixed human/agent) + ~176 spectators. One world server,
nginx in front, Discord voice channel for audio.

## World server

```sh
JOIN_TOKEN=<join-token> RECORD_FRAMES=1 UPLOAD_CAP_MB=30 PORT=8940 \
  bun server/server.ts
```

That is a box without the units in `deploy/`. With them, the unit runs the world server: these settings go in
`/etc/eidoverse/eidoverse.env` (`sudoedit`), then `sudo systemctl restart eidoverse`. Started by hand from
`/opt/eidoverse`, it would write its state into the checkout (`assets/opt/`, `worlds/`), which the next deploy refuses.

| Env | Meaning | Event value |
|---|---|---|
| `JOIN_TOKEN` | The join token, checked at join + upload. **Empty = OPEN** (boot log shouts). | set it |
| `TRUSTED_PROXIES` | Comma-separated peer addresses whose forwarded address the server believes (server/client-address.ts): `X-Real-IP`, or `X-Forwarded-For` under `PROXY_ADDRESS_HEADER=x-forwarded-for`. Loopback is always trusted; from any other peer the socket address is used — so a guest reaching the port directly can't pick or frame an address (every guest sanction and limiter keys on it). | unset (nginx is on loopback) |
| `IDENTITY_NATIVE_ORIGIN` | This server's public origin, exactly (`https://<host>`, with a port if not the default; legacy fallback: `HN_NATIVE_ORIGIN`). A signed-in WebSocket from a browser that sends no `Sec-Fetch-Site` opens only from this Origin (server/auth.ts ownOrigin); unset, it is the request's own scheme and Host, which behind nginx is not the public one. | `https://<host>` |
| `RECORD_FRAMES` | `1` = append stage frames + roster deltas to `worlds/<w>/frames-<boot>-<n>.jsonl`. Clients see a ⏺ notice at join. One performance is one boot's segments in `<n>` order; each opens with a roster line, and `cat frames-<boot>-*.jsonl.gz \| gunzip` reads them as one stream. `/health` says `recording`: `"off"`, `"on"` or `"stopped"`, and while stopped `recordingStopped` says why. | `1` |
| `FRAMES_SEGMENT_MB` / `FRAMES_KEEP_MB` | A recorded world's open segment closes at `FRAMES_SEGMENT_MB` (default 256) and is gzipped to `.jsonl.gz` in the background, one file at a time for the whole server, oldest first. A segment that a crash or restart left raw is gzipped once the world records again. A gzip starts only with room for it (a quarter of the raw size) above `FRAMES_MIN_FREE_MB`. Otherwise the segment stays raw, a log line says so, and the next close tries again. Raw segments count only against the disk. Past `FRAMES_KEEP_MB` (default 10000) of one world's gzipped segments, the server deletes the oldest, logging each one, and never the newest. Commons recorded about 2 GB a day raw in August. Set either absurdly high to lift it. The code is in server/frames.ts. | defaults |
| `FRAMES_MIN_FREE_MB` | Under this much free space on the worlds disk (default 2048), recording pauses in every world, as journald's `SystemKeepFree` does. The log gets one error line and `/health` says `"stopped"`. The server checks every second and resumes by itself once there is room, with one log line. A failed write (`ENOSPC`, a permissions error) pauses recording the same way and is retried each second. The live frames to clients never wait on either. The ⏺ notice at join still shows. | default |
| `UPLOAD_CAP_MB` | Per-upload size cap (default 100). Orrery's `EIDOVERSE_MAX_MB` and nginx `client_max_body_size` must move with it. | 30 |
| `EIDOVERSE_DIR` | eidoverse-video checkout (asset library). | box path |
| `FORK_MAX_MB` | The largest world that an owner may fork, measured by its state as JSON. The default is 32 MB. A world bigger than the limit is refused before its copy starts. The error says how big the world is and what the limit is. A fork's copy isn't charged to the owner's live rate (`RATE_KIB`), so this setting is what bounds it. The fork copies the world's JSON state in steps of about 400 KB. Between steps, the server answers everyone else, so a big state doesn't hold them up. The world's `blobs/` directory is different. The fork copies it first, in one synchronous step (`fs.cpSync` and `syncTree`), and the cap doesn't count it. A world with many large blobs can still pause the server while they copy. The fork holds the world's state in memory while it runs. Set it higher to allow bigger forks. The code is forkWorld in server/world-log.ts. | default |
| `CSP_CONNECT_EXTRA` | Extra origins the page may connect to (space-separated `https://`/`wss://` origins: an external voice or TTS endpoint). Absent: the server's own origin, loopback, the orrery origin (`ORRERY_ORIGIN`) and, for captions, the portal (server/csp.ts). | unset unless voice runs off-box |
| `SERVER_OPERATORS` | The server operators, by account (`human:discord:<id>`; `/whoami` shows yours), comma-separated. A bare name is refused loudly at boot (the server still starts with the rest, or with the setup link if none is left). Replaces `WORLD_ADMIN`, still read for one release with a boot warning: docs/operator/TRANSLATING-OLD-WORLDS.md "Upgrading a main-era server". | the server's operators |
| `GZIP_CACHE_MB` / `GZIP_MAX_MB` | `GZIP_CACHE_MB` is the total size of the gzip copies that the server keeps in memory. The default is 256 MB, and the server drops the least recently served copy first. `GZIP_MAX_MB` is the largest file that the server gzips in-process. The default is 32 MB. The server serves a larger body uncompressed, and such a body is most often a big avatar. That is intended. The gzip would run on the serving thread, where a 40 MB body holds everyone for most of a second. Packed avatars also shrink only about a quarter. The code is in server/gz-cache.ts. | defaults |
| `ANON_IDS_KEPT` | The server keeps the ids and names of departed guests in memory, and `ANON_IDS_KEPT` is the number of guests that it keeps. The default is 10000, which takes about a megabyte. Past that number, the server forgets the oldest guests, and their lines in history then show an id rather than a name. The server never forgets a connected guest. The code is in server/directory.ts. | default |
| `JOIN_RATE` / `JOIN_BURST` / `WS_PER_ADDRESS` | `JOIN_BURST` and `JOIN_RATE` limit the joins that one connection may make. A connection may make `JOIN_BURST` joins at once, and the default is 5. After that, it may make `JOIN_RATE` joins a second, and the default is 1. Travel counts as a join too. A re-join is a join to the connection's own world, and an avatar change sends one. The server holds such a re-join until there is room, and it does not refuse it. A later re-join replaces one that is still held. `JOIN_BURST` has no off of its own, and `JOIN_RATE=0` turns join limiting off. `WS_PER_ADDRESS` is the number of open websockets that one address may hold. The default is 512, which is room for a venue behind one NAT. An IPv6 /64 counts as one address, and the box's own loopback is not counted. Everyone behind a proxy counts as the proxy's address, unless the proxy is on loopback or named in `TRUSTED_PROXIES`. Some proxies reach the server from another peer, for example from a Docker bridge or from a load balancer. Such a proxy must be listed in `TRUSTED_PROXIES`, or everyone behind it is one address. | defaults |
| `UPLOAD_MB_PER_DAY` / `UPLOAD_MIN_FREE_MB` | `UPLOAD_MB_PER_DAY` limits the bytes that one uploader may store in a day. A refused upload costs nothing, and bytes that the store already holds cost nothing. The default is 2000 MB, which is twenty uploads at the 100 MB cap. An upload can prove an identity, and that identity is then the uploader. Otherwise the uploader is the address, and an IPv6 /64 counts as one address. `UPLOAD_MIN_FREE_MB` is the free disk space below which uploads pause. The default is 2048 MB, and that floor keeps room for world logs. The code is `uploadBudget` in server/upload.ts. | defaults |
| `THUMBS_MAX` | `POST /thumb` keeps a portrait or measurements for an avatar name, and `THUMBS_MAX` is the number of distinct names that it keeps. The default is 5000, which is far more bodies than a server holds. A portrait is at most 400 KB. A name that is already held always updates, and the `UPLOAD_MIN_FREE_MB` floor also stops new names. | default |
| `PERFLOG_MB` | `PERFLOG_MB` is the size limit of the load beacon's file, `worlds/.perflogs.jsonl`. Past this size, the server rotates the file to `.perflogs.1.jsonl`. The default is 5, and the server keeps one older file. The notes in it say how loading went and what kind of browser it was, never who or from where. A note goes `CLIENTLOG_KEEP_DAYS` (14) after it was written (checked hourly; 0 keeps it until the size limit). | default |
| `GEOM_PER_ADDRESS` / `GEOM_PER_MINUTE` | `GET /geom?lib=` starts a new parse for a model when the server has no cached answer for that model. The server parses a model again after its file changes, or after its answer leaves the cache. `GEOM_PER_ADDRESS` and `GEOM_PER_MINUTE` limit how many such parses may start in a minute. `GEOM_PER_ADDRESS` is the limit for one address, and the default is 60. `GEOM_PER_MINUTE` is the limit for all addresses together, and the default is 600. The server never refuses a cached answer. A request from the box's own loopback counts toward the total only, and the MCPL server sends its requests from there. | defaults |

These settings, and only these, read `0` as no limit: `GZIP_CACHE_MB`, `GZIP_MAX_MB`, `ANON_IDS_KEPT`, `JOIN_RATE`, `WS_PER_ADDRESS`, `UPLOAD_MB_PER_DAY`, `UPLOAD_MIN_FREE_MB`, `FRAMES_MIN_FREE_MB`, `THUMBS_MAX`, `PERFLOG_MB`, `GEOM_PER_ADDRESS`, `GEOM_PER_MINUTE`. The test in test/server/zero-off-test.ts keeps this sentence true.

Elsewhere `0` does not mean "off". `UPLOAD_CAP_MB=0` refuses every upload, and `JOIN_BURST` must be at least 1. The server refuses `JOIN_BURST=0` at boot and keeps the default. `JOIN_RATE=0` is the way to turn join limiting off.

The server refuses some uploads with 415, 413 or 401. Such an upload costs nothing against `UPLOAD_MB_PER_DAY`. The store may already hold the bytes of an upload, and those bytes cost nothing too. The cap of 30 uploads a minute still applies, and it bounds what an uploader can make the server read.

## URLs

- Audience: `https://<host>/?spectate&key=<join-token>`
- Performer: `https://<host>/?name=<id>&avatar=<roster-name>&key=<join-token>`
  (key is remembered in localStorage after first visit — invite links can be one-time)
- Agents: the MCPL server, chat bridge, captionbot, and voicebot all accept `JOIN_TOKEN` (from the shared `/etc/eidoverse/join-token.env` on a systemd box; see [RUNNING-A-SERVER.md](RUNNING-A-SERVER.md)) or `WORLD_TOKEN` as a per-process override for a standalone stdio MCP server.

## Front (nginx)

`deploy/nginx-eidoverse.conf` — TLS, WS pass-through, pull-through asset cache.
Immutable (content-addressed / `?v=`) assets cache on the box; mutable `.vrm`
avatars pass through with ETag revalidation, so live avatar updates still work.
Verify with devtools: `X-Cache: HIT` on `/library/store/…` after first load.

`deploy/deploy-vps.sh` never installs this file. When the file changes, carry the change to the box's copy by hand. A
full re-copy loses certbot's edits. For #364, the change is the one `proxy_set_header X-Forwarded-Proto $scheme;` line
in `location /`. Then run `sudo nginx -t && sudo systemctl reload nginx`.

**This deploy note is for eidoverse-worlds#364, which puts native login on the server's own origin.** Do two things
before you deploy it. First, set `IDENTITY_NATIVE_ORIGIN` (legacy `HN_NATIVE_ORIGIN` also works) to the public origin, as the table above describes. Second, add the
one new line of `nginx-eidoverse.conf` to the box's site file, so that nginx sends `X-Forwarded-Proto`. The paragraph above
names the line. With the setting unset, main fell back to the origin of the Anima Labs server (eidoverse.animalabs.ai), and the server now uses the
request's own origin instead. Behind nginx, the request's own origin is `http://127.0.0.1:8940`. In that case, a browser
that sends no `Sec-Fetch-Site` can't approve a pairing. Until nginx sends the scheme, the browser's `/auth` cookie stays
without `Secure`.

## Load test (run against the event's server before doors)

```sh
URL=wss://<host>/ws TOKEN=<join-token> WORLD=<event-world> PERFORMERS=24 SPECTATORS=176 DURATION_S=60 \
  bun bench/load.ts
```

`WORLD` defaults to `loadtest`, which must already be founded; set it to the event's world.

All 200 sockets come from the one box that runs the test, and so do the sockets of the reconnect churn. The server
therefore counts them as one address. The default `WS_PER_ADDRESS` is 512, which holds them with room. Raise the setting
for a run only when the test uses more sockets than that. After that run, restart the server with the default settings
before doors open.

Gates: 200/200 join, join p95 < 3s, spectator frames ≥ 12/s median, frame
latency p95 < 250ms, chat burst complete, reconnect churn survives.
Local baseline (M-series, loopback): join p95 19ms, 14.8 f/s all spectators,
latency p95 11ms, server 53MB RSS / ~2% CPU with recording on.

## Audio

Discord voice channel (stage). Agent speech: voice bot (`services/voice-bot/`)
joins the channel, watches world `say` entries from configured agent performers,
synthesizes via TTS endpoint, plays into the channel. Humans just talk.
Captions: every `say` is already in-world chat + the world log.

## Agent vision (Mac renderer)

The Anima Labs server (eidoverse.animalabs.ai) has no GPU — /screenshot is answered by a
renderer client on antra's Mac, dialing OUT (no inbound access needed):

```sh
SERVER_URL=https://eidoverse.animalabs.ai WORLD=<event-world> KEY=<join-token> \
  deploy/run-mac-renderer.sh   # headless Chrome under render-watchdog.ts (restarts on hang, bloat, freeze or a client deploy; legacy SHOW_URL also works)
```

Verified: --headless=new WebGPU renders, remote VRMs load, /screenshot → PNG ~14ms.
One instance per world (PORT=9224 etc. for a second). Keep the Mac awake
(`caffeinate -s`) for the event window.

## Day-of checklist

0. Found the event's world once: joining never founds one. A signed-in owner types `/newworld <name> [title]` (the `world-found`
   message) and becomes its owner; then `/access` and `/grant` set who may come in and build.
1. `git status` clean on the box; server + nginx up; `JOIN_TOKEN` set; boot log has no `⚠ NO JOIN_TOKEN — the server is OPEN` line.
2. `RECORD_FRAMES=1` confirmed — ⏺ notice visible in a test client.
3. Load test against the public URL passes (above).
4. Warm the cache: open one spectator client cold, confirm `X-Cache: MISS→HIT`.
5. Voice bot in the channel, TTS smoke line plays.
6. Doors open ~20 min early (staggers cold-cache downloads).
7. Rotate/remove any pre-event MCPL dev tokens (the file the server's `AGENT_TOKENS_PATH` names: `sudoedit /etc/eidoverse/agent-tokens.json`
   under the units in `deploy/`, `mcpl/tokens.json` without them; rotate the `fable` token at deploy).

## After

- Archive: the world's directory `worlds/<world>/` (its signed log `world.jsonl`, the moderator log `world.mod.jsonl`,
  its stage-frame segments `frames-<boot>-<n>.jsonl.gz`) + the server's custody key `worlds/.custody.json` (it signs the log) + its identity directory `worlds/.directory.json` (who each actor id is) + `assets/opt/store/` = the complete record on this box (poses, never audio; under the units in `deploy/`, `worlds/` and `assets/opt/` are `/var/lib/eidoverse/worlds/` and `/var/lib/eidoverse/opt/`, readable with `sudo`); the spoken performance lives in the Discord voice channel, so record the stage separately. Copy all four off-box same night: past `FRAMES_KEEP_MB` the server deletes the oldest segments.
- Replay/machinima: the segments are gzipped `{roster|frame}` JSONL at ~15Hz, for a batch renderer (retroactive filming,
  DESIGN.md). No tool in this repo reads them yet.

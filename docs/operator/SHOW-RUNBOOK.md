# Live-event runbook — Sonnet Bedrock deprecation event

Target: 24 performers (mixed human/agent) + ~176 spectators. One world server,
nginx in front, Discord voice channel for audio.

## World server

```sh
JOIN_TOKEN=<join-token> RECORD_FRAMES=1 UPLOAD_CAP_MB=30 PORT=8940 \
  bun server/server.ts
```

| Env | Meaning | Event value |
|---|---|---|
| `JOIN_TOKEN` | The join token (the browser asks for it as the "door key"), checked at join + upload. **Empty = OPEN** (boot log shouts). | set it |
| `TRUSTED_PROXIES` | Comma-separated peer addresses whose forwarded address the server believes (server/peer.ts): `X-Real-IP`, or `X-Forwarded-For` under `PROXY_ADDRESS_HEADER=x-forwarded-for`. Loopback is always trusted; from any other peer the socket address is used — so a guest reaching the port directly can't pick or frame an address (every guest sanction and limiter keys on it). | unset (nginx is on loopback) |
| `HN_NATIVE_ORIGIN` | This server's public origin, exactly (`https://<host>`, with a port if not the default). A signed-in WebSocket from a browser that sends no `Sec-Fetch-Site` opens only from this Origin (server/auth.ts ownOrigin); unset, it is the request's own scheme and Host, which behind nginx is not the public one. | `https://<host>` |
| `RECORD_FRAMES` | `1` = append stage frames + roster deltas to `worlds/<w>/frames-<ts>.jsonl`. Clients see a ⏺ notice at join. | `1` |
| `UPLOAD_CAP_MB` | Per-upload size cap (default 100). Orrery's `EIDOVERSE_MAX_MB` and nginx `client_max_body_size` must move with it. | 30 |
| `EIDOVERSE_DIR` | eidoverse-video checkout (asset library). | box path |
| `CSP_CONNECT_EXTRA` | Extra origins the page may connect to (space-separated `https://`/`wss://` origins: an external voice or TTS endpoint). Absent: the server's own origin, loopback, the orrery origin (`ORRERY_ORIGIN`) and, for captions, the portal (server/csp.ts). | unset unless voice runs off-box |
| `SERVER_OPERATORS` | The server operators, by account (`human:discord:<id>`; `/whoami` shows yours), comma-separated. A bare name is refused loudly at boot (the server still starts with the rest, or with the setup link if none is left). Replaces `WORLD_ADMIN`, still read for one release with a boot warning: docs/operator/TRANSLATING-OLD-WORLDS.md "Upgrading a main-era server". | the server's operators |

## URLs

- Audience: `https://<host>/?spectate&key=<join-token>`
- Performer: `https://<host>/?name=<id>&avatar=<roster-name>&key=<join-token>`
  (key is remembered in localStorage after first visit — invite links can be one-time)
- Agents (MCPL): `WORLD_TOKEN=<join-token>` in the agent environment.

## Front (nginx)

`deploy/nginx-show.conf` — TLS, WS pass-through, pull-through asset cache.
Immutable (content-addressed / `?v=`) assets cache on the box; mutable `.vrm`
avatars pass through with ETag revalidation, so live avatar updates still work.
Verify with devtools: `X-Cache: HIT` on `/library/store/…` after first load.

`deploy/deploy-vps.sh` never installs this file. When the file changes, carry the change to the box's copy by hand. A
full re-copy loses certbot's edits. For #364, the change is the one `proxy_set_header X-Forwarded-Proto $scheme;` line
in `location /`. Then run `sudo nginx -t && sudo systemctl reload nginx`.

**This deploy note is for eidoverse-worlds#364, which puts native login on the server's own origin.** Do two things
before you deploy it. First, set `HN_NATIVE_ORIGIN` to the public origin, as the table above describes. Second, add the
one new line of `nginx-show.conf` to the box's site file, so that nginx sends `X-Forwarded-Proto`. The paragraph above
names the line. With the setting unset, main fell back to the origin of the Anima Labs server (eidoverse.animalabs.ai), and the server now uses the
request's own origin instead. Behind nginx, the request's own origin is `http://127.0.0.1:8940`. In that case, a browser
that sends no `Sec-Fetch-Site` can't approve a pairing. Until nginx sends the scheme, the browser's `/auth` cookie stays
without `Secure`.

## Load test (run against the event's server before doors)

```sh
URL=wss://<host>/ws TOKEN=<join-token> WORLD=<event-world> PERFORMERS=24 SPECTATORS=176 DURATION_S=60 \
  bun bench/loadtest.ts
```

`WORLD` defaults to `loadtest`, which must already be founded; set it to the event's world.

Gates: 200/200 join, join p95 < 3s, spectator frames ≥ 12/s median, frame
latency p95 < 250ms, chat burst complete, reconnect churn survives.
Local baseline (M-series, loopback): join p95 19ms, 14.8 f/s all spectators,
latency p95 11ms, server 53MB RSS / ~2% CPU with recording on.

## Audio

Discord voice channel (stage). Agent speech: voice bot (`services/voicebot/`)
joins the channel, watches world `say` entries from configured agent performers,
synthesizes via TTS endpoint, plays into the channel. Humans just talk.
Captions: every `say` is already in-world chat + the world log.

## Agent vision (Mac renderer)

The Anima Labs server (eidoverse.animalabs.ai) has no GPU — /snap is answered by a
renderer client on antra's Mac, dialing OUT (no inbound access needed):

```sh
SHOW_URL=https://eidoverse.animalabs.ai WORLD=<event-world> KEY=<join-token> \
  deploy/run-mac-renderer.sh   # headless Chrome under render-watchdog.ts (restarts on hang, bloat, freeze or a client deploy)
```

Verified: --headless=new WebGPU renders, remote VRMs load, /snap → PNG ~14ms.
One instance per world (PORT=9224 etc. for a second). Keep the Mac awake
(`caffeinate -s`) for the event window.

## Day-of checklist

0. Found the event's world once: joining never founds one. A signed-in owner types `/newworld <name> [title]` (the `world-found`
   message) and becomes its owner; then `/access` and `/grant` set who may come in and build.
1. `git status` clean on the box; server + nginx up; `JOIN_TOKEN` set; boot log shows NO open-door warning.
2. `RECORD_FRAMES=1` confirmed — ⏺ notice visible in a test client.
3. Load test against the public URL passes (above).
4. Warm the cache: open one spectator client cold, confirm `X-Cache: MISS→HIT`.
5. Voice bot in the channel, TTS smoke line plays.
6. Doors open ~20 min early (staggers cold-cache downloads).
7. Rotate/remove any pre-event MCPL dev tokens (`mcpl/tokens.json` — untracked now, rotate the `fable` token at deploy).

## After

- Archive: the world's directory `worlds/<world>/` (its signed log `world.jsonl`, the moderator log `world.mod.jsonl`,
  `frames-<ts>.jsonl`) + the server's custody key `worlds/.custody.json` (it signs the log) + its identity directory `worlds/.directory.json` (who each actor id is) + `assets/opt/store/` = the complete record on this box (poses, never audio); the spoken performance lives in the Discord voice channel, so record the stage separately. Copy all four off-box same night.
- Replay/machinima: frames file is `{roster|frame}` JSONL at ~15Hz — feed to
  the eidoverse batch renderer (retroactive filming, DESIGN.md).

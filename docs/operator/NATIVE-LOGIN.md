# Browser-approved Unreal login

Deployed to production on 2026-09-10 as targeted commit `097ab71`, based on the
previous production release `78d79b9`. Deployment/restart is an operator decision. No home-node
or Discord OAuth configuration changes, world verbs, or fold changes are needed.

1. Unreal posts `{}` to `/native/start`; receives a 256-bit `device_code`, a
   display `user_code`, five-minute expiry and two-second polling interval.
2. It opens `/native#code=ABCDE-12345`. Only the display code is in the fragment;
   the secret device code stays in native memory and POST bodies.
3. The approval page uses ordinary Discord login. It retains the display code
   in same-tab sessionStorage; `/auth` returns to `/native` after its existing
   token/cookie exchange instead of entering the browser world.
4. The user verifies the matching code and explicitly approves. A same-origin JSON
   POST plus the HttpOnly browser session is required: `Sec-Fetch-Site: same-origin`,
   or, from a browser that sends no `Sec-Fetch-Site`, an Origin equal to this server's
   (below). Cross-site approvals, approvals with neither, spectators without join scope,
   and native-session re-delegation fail.
5. `/native/poll` returns 202 pending, 429 slow down, 403 denied/revoked or 410
   expired/used. A successful single-use redemption returns a separate `ew_sess`
   cookie plus name and remaining lifetime. Native cookies carry only join/spectate
   scopes, for every world the account may join (as the browser's session does), and
   `native: true`, which stops them approving another pairing. Sessions issued before
   this flow was deployed carry `nativeWorld` instead and are treated the same; the poll
   still answers `world_scope: "*"` for clients of that time.
6. The approval page has one **Approve** button: there is no per-world choice. Pairing
   itself never joins; the client joins a world as the signed-in person afterwards.
   Native logout revokes only the independent native session.

Pending grants are process-local (restart cancels them), capped at 256 and five
minutes, with 30 starts/minute and 1200 route requests/minute globally. Deployment
behind multiple workers would need sticky routing or a shared atomic grant store.
The current single sequencer needs no additional storage. Native sessions use the
existing private session persistence. Re-login is required after native expiry.

The pairing page's origin is `ownOrigin` (server/auth.ts), as for the socket guard below: `HN_NATIVE_ORIGIN` (empty is
unset) when set, else the request's own scheme and `Host`. A self-hosted server with none configured pairs on its own
origin, never another site's. `GET /native` serves the login page with no Origin check. A native-login POST follows the
socket guard's rule: `Sec-Fetch-Site` decides when sent (only `same-origin` passes, so a browser behind a TLS proxy
passes as the browser says); without it, an Origin must equal `ownOrigin` exactly. No forwarded header takes part in the
origin check. Approve and deny need one of the two (a browser on this server's page). A POST with neither (a native
client) is not checked. If `ownOrigin` isn't an `http(s)://` origin (an `HN_NATIVE_ORIGIN` or a `Host` that isn't a URL,
or one without a scheme such as `localhost:8940`), no Origin matches it: `Sec-Fetch-Site` still decides, and a native
client's start and poll are unaffected.

The native session cookie is `Secure` on an https origin, or behind a proxy that says `X-Forwarded-Proto: https`
(deploy/nginx-show.conf sends it; that conf overwrites a client's, an older one passes it on). With `HN_NATIVE_ORIGIN`
unset, as on main's https default, a proxy that sends no `X-Forwarded-Proto` but does send `X-Real-IP` or
`X-Forwarded-For` counts as https: that is the shipped TLS front as installed before it sent the scheme, and
deploy/deploy-vps.sh never reinstalls nginx. A readable `HN_NATIVE_ORIGIN` is believed over that guess, so a plain-http front
sets `HN_NATIVE_ORIGIN=http://…` or sends `X-Forwarded-Proto $scheme`. Native login reads these headers only for this
flag; a client that sends them itself changes only its own cookie. Behind a proxy, set `HN_NATIVE_ORIGIN` to the public
origin anyway: a browser that sends no `Sec-Fetch-Site` is refused without it when the proxy changes `Host` (nginx's
default). Behind a TLS front that is only an older browser. On a plain-http address other than localhost or a loopback IP it
is every browser: by the Fetch Metadata spec, browsers send `Sec-Fetch-Site` only to a potentially trustworthy URL (https,
localhost and *.localhost, 127.0.0.0/8, ::1). A plain-http server reached directly is unaffected: its own origin is the browser's Origin.

The signed-in WebSocket guard (server/auth.ts `crossSiteUpgrade`):
- `Sec-Fetch-Site` sent: it decides, and only `same-origin` passes.
- not sent, and no Origin: a native client, allowed.
- not sent, with an Origin: it must equal `ownOrigin`, which is `HN_NATIVE_ORIGIN`
  when set (scheme, host, port, exactly), else the request's own scheme and its
  `Host` header (the URL's host without one). Behind a proxy that is not the public origin, so
  set `HN_NATIVE_ORIGIN` there (README, docs/operator/SHOW-RUNBOOK.md).

The existing `HN_ISSUER_KEY` enables the feature and
`HN_LOGIN_URL` supplies the browser login destination. `HN_SESSIONS_FILE` optionally
isolates session persistence for tests; the production default is unchanged.

No request bodies, cookie headers, or device secrets should be captured by proxy
logging. Serve these paths over HTTPS, without caching or CORS. Pairing pages have
no-referrer, anti-framing and nonce-based script policies. Users must never approve
a code received from someone else (standard device-pairing phishing risk).

## Verification

- `bun test/server/native-login-test.ts`: isolated handler safety/expiry/replay/rate tests, then (the former
  wire test, merged in) a scratch issuer with real HTTP and WS on
  a free loopback port (test/harness/harness.ts freePort) and scratch worlds/session/optimizer/relay state. Verifies independent
  sessions, verified joins in three worlds, a session paired before this flow joining
  another world and answered there over HTTP as the browser's session is, no
  re-delegation, replay and browser/native logout isolation.
- `bun test/fixtures/native-login-fixture.ts`: loopback :18996, memory-only fake identity.
  In Unreal PIE use `Eidoverse.TestDiscordPairing` (development builds only).
  `POST /fixture/approve` or `/fixture/deny` simulates browser consent. The actual
  native start/poll/cancel/logout requests run; this fixture can never join production.
  `/fixture/report` exposes counters only. Stop the fixture after QA.

Production HTTPS smoke checks passed for the page/security headers, start,
pending, authentication/Origin guards, cancellation and replay refusal. Actual
Discord OAuth and approved native login still need the user's human sign-in test.

Deployment record, 2026-09-10 (historical; the patch has since merged): the production checkout was on
`deploy/native-login-20260910`, with a clean worktree. Only the world server was restarted; the MCPL service was not
restarted. Rollback source was retained on the VPS at
`/home/ubuntu/eidoverse-native-deploy.9EXgyp/source-before.tgz` and Git branch
`backup/pre-native-login-20260910`. Any rollback after native sessions have been
issued must revoke those native sessions first. Preserve ordinary browser sessions and
world data. (Before this flow was deployed, a native session was limited to the water
world unless its approval chose all accessible worlds.)

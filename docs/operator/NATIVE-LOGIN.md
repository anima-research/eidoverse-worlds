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
4. The person verifies the matching code and explicitly approves. The approval needs a
   same-origin JSON POST and the HttpOnly browser session. The server accepts the POST
   as same-origin when it carries `Sec-Fetch-Site: same-origin`. Some browsers send no
   `Sec-Fetch-Site`. For those browsers, the Origin of the POST must equal this server's
   own origin. A later paragraph defines that origin. These approvals fail: a cross-site
   approval, an approval with neither header, a spectator without join scope, and a
   re-delegation from a native session.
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
The current single world server needs no additional storage. Native sessions use the
existing private session persistence. Re-login is required after native expiry.

The pairing page's origin is `ownOrigin` in server/auth.ts, and the socket guard below uses the same origin. `ownOrigin`
is `IDENTITY_NATIVE_ORIGIN` (legacy fallback: `HN_NATIVE_ORIGIN`) when that setting is set, and an empty value counts as unset. Otherwise `ownOrigin` is the
request's own scheme and `Host`. A self-hosted server with no origin configured pairs on its own origin. It never pairs
on another site's origin. `GET /native` serves the login page with no Origin check.

A native-login POST follows the socket guard's rule. `Sec-Fetch-Site` decides when the browser sends it, and only the
value `same-origin` passes. A browser behind a TLS proxy therefore passes as the browser says. Without `Sec-Fetch-Site`,
an Origin must equal `ownOrigin` exactly. No forwarded header takes part in the origin check. Approve and deny need
`Sec-Fetch-Site: same-origin` or a matching Origin, so they need a browser on this server's page. A POST with neither
header comes from a native client and is not checked.

`IDENTITY_NATIVE_ORIGIN` or `Host` can hold a value that isn't a URL, or a value without a scheme, such as `localhost:8940`.
`ownOrigin` is then not an `http(s)://` origin, and no Origin matches it. `Sec-Fetch-Site` still decides, and a native
client's start and poll are unaffected.

The native session cookie is `Secure` on an https origin. The cookie is also `Secure` behind a proxy that says
`X-Forwarded-Proto: https`. deploy/nginx-eidoverse.conf sends that header and overwrites one that a client sent. An older
copy of the conf passes a client's header on.

With `IDENTITY_NATIVE_ORIGIN` unset, main defaulted to https. In that same case, some proxies send `X-Real-IP` or
`X-Forwarded-For` and no `X-Forwarded-Proto`. Such a proxy counts as https. An earlier version of the shipped TLS front
is such a proxy, because it did not send the scheme. deploy/deploy-vps.sh never reinstalls nginx.

A readable `IDENTITY_NATIVE_ORIGIN` overrides that guess. So a plain-http front sets `IDENTITY_NATIVE_ORIGIN=http://…` or sends
`X-Forwarded-Proto $scheme`. Native login reads these headers only to set this flag. A client can send the headers
itself, and then it changes only its own cookie.

Behind a proxy, set `IDENTITY_NATIVE_ORIGIN` to the public origin anyway. Without the setting, the server compares a browser's Origin
with the origin of the request that the proxy made. Behind a TLS front, the scheme of that request is http, so the two origins
differ. The host differs too when the proxy changes `Host`, as nginx does by default. The server then refuses a browser
that sends no `Sec-Fetch-Site`.

Behind a TLS front, only an older browser omits `Sec-Fetch-Site`. No browser sends it to a plain-http address, unless
the address is localhost or a loopback IP. The Fetch Metadata spec says that browsers send `Sec-Fetch-Site` only to a
potentially trustworthy URL: https, localhost and *.localhost, 127.0.0.0/8, and ::1. A plain-http server is unaffected
when browsers reach it directly, because its own origin is then the browser's Origin.

The signed-in WebSocket guard (server/auth.ts `crossSiteUpgrade`):
- `Sec-Fetch-Site` sent: it decides, and only `same-origin` passes.
- not sent, and no Origin: a native client, allowed.
- not sent, with an Origin: it must equal `ownOrigin`, which is `IDENTITY_NATIVE_ORIGIN`
  when set (scheme, host, port, exactly), else the request's own scheme and its
  `Host` header (the URL's host without one). Behind a proxy that is not the public origin, so
  set `IDENTITY_NATIVE_ORIGIN` there (README, docs/operator/LIVE-EVENT-RUNBOOK.md).

The existing `IDENTITY_ISSUER_KEY` enables the feature and
`IDENTITY_LOGIN_URL` supplies the browser login destination. `IDENTITY_SESSIONS_FILE` optionally
isolates session persistence for tests; the production default is unchanged. (Legacy `HN_*` env vars remain accepted as fallbacks.)

No request bodies, cookie headers, or device secrets should be captured by proxy
logging. Serve these paths over HTTPS, without caching or CORS. Pairing pages have
no-referrer, anti-framing and nonce-based script policies. People must never approve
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

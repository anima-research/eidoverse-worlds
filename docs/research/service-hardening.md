# Hardening the systemd units (deploy/*.service, *.service.template)

What the units in `deploy/` set, why, and what was measured. Operator steps: [RUNNING-A-SERVER](../operator/RUNNING-A-SERVER.md),
"The units". Measured 2026-11-24 on systemd 255, bun 1.4.4, Ubuntu 24.04 (WSL2), on a throwaway box moved from the old
layout (checkout, state, library and bun under a `0750` home, units running as its owner) to this one.

## The shape others use

Read 2026-11-24 from each project's own file:

| project | code | state | the parts this copies |
|---|---|---|---|
| Synapse, matrix.org's Debian package (`debian/matrix-synapse.service`) | `/opt/venvs/matrix-synapse` | `/var/lib/matrix-synapse` | code in `/opt` (FHS: add-on software), state in `/var/lib` |
| Synapse, `contrib/systemd/override-hardened.conf` | | `StateDirectory=matrix-synapse` | the directive block nearly line for line: `ProtectSystem=strict`, empty capabilities, `@system-service` then `~@privileged @resources @obsolete`, `PrivateUsers=true`, no `MemoryDenyWriteExecute` (a JIT) |
| Vaultwarden, Arch's package | `/usr/bin` | `/var/lib/vaultwarden` | the same block, `ProtectHome=yes`, `@system-service` then `~@privileged @resources` |
| Gitea (`contrib/systemd/gitea.service`, release/v1.22), Jellyfin (`jellyfin-packaging`) | `/usr/local/bin`, `/usr/bin` | `/var/lib/gitea`, `/var/lib/jellyfin` | a dedicated user, state in `/var/lib/<name>`; no hardening |
| Mastodon (`dist/mastodon-web.service`) | `/home/mastodon/live`, the service user's | the same | `ProtectSystem=strict`, `PrivateUsers=true`; its syscall filter is a deny list, not `@system-service` |

The one difference: the checkout belongs to the deploy user, not the service user (`deploy-vps.sh` runs `git` and
`bun install` as it), so the server cannot change its own code. `systemd-analyze security <unit>` checks the result.

## What the server needs at runtime (read from server/, mcpl/, services/chat-bridge/)

- **Writes:** `WORLDS_DIR` (worlds, `.directory.json`, `.custody.json`, `.clientlogs/`, `.perflogs.jsonl`), `BACKUPS_DIR`,
  `OPT_DIR` (store, store-min, variants, seats, thumbs, checks, the relay incarnation), `SESSIONS_PATH` (written by
  rename), and `os.tmpdir()` for the KTX2 encoder's scratch (`PrivateTmp=` serves it). The door writes `MCPL_STATE` by
  rename too. All are env settings already; the units point them into `/var/lib/eidoverse` and `/var/lib/eidoverse-mcpl`.
  The chat bridge writes nothing.
- **Reads:** the checkout, bun, the library (`../eidoverse-video`, so `/opt/eidoverse-video`), the agents' tokens
  (`/etc/eidoverse/agent-tokens.json`, root's, group `eidoverse`), the env files. Not a checkout `.env` it can't read:
  bun skips that silently, so `deploy-vps.sh` refuses one.
- **Children:** the optimizer (`bun run server/optimize.ts`), buildcheck, the avatar importer and one-shots, each under
  `/bin/sh`, which raises its `oom_score_adj` first (`server/oom-killable.ts`); an encoder
  it kills for memory ends the optimizer with exit 137, so the item is deferred. `toktx`/`ktx` when installed, and `git` (world
  provenance, `/version`), which refuses a checkout another user owns unless it is named in `safe.directory` by its
  physical path (measured: "dubious ownership" without, and with `/opt/eidoverse` when `/opt` is a symlink): the server
  names its own checkout (`server/provenance.ts`, `gitAt`), so the unit sets nothing.
- **Network:** listens on `PORT`; outbound STUN (`stun.l.google.com`, UDP) for the voice SFU; netlink for the interfaces
  werift offers. The bridge reaches Discord over HTTPS/WSS. So no `PrivateNetwork=` or `IPAddressDeny=`.

## The optimizer's memory cap

The optimize child used to run under `ulimit -d <budget>`. `RLIMIT_DATA` charges every private writable mapping
(`is_data_mapping()` in Linux `mm/vma.h`; `MAP_NORESERVE` does not matter), so bun's startup reservations count: a
1 GiB mimalloc arena, a 1 GiB JIT pool, then the Structure heap. bun 1.4.4 and 1.4.5 abort at start when less than
128 MiB is left for the last (up to 260, 1029 to 1156 and 2053 to 2180 MB), and run silently without the JIT when the
pool doesn't fit (below about 2300 MB, every default budget on a box under ~4.6 GB). Upstream knows the abort windows
(oven-sh/bun#39967, oven-sh/WebKit#760).

No referent caps a child with an rlimit. The systemd-native cap is the cgroup, which charges touched memory: the world
server's `MemoryMax=` with `OOMPolicy=continue`, and the child at `oom_score_adj` 1000 so the kernel picks it. Outside
systemd only the estimate gate (`OPT_MEM_BUDGET_MB`) applies.

## Measured

| check | result |
|---|---|
| `systemd-analyze security`, before | 9.0 UNSAFE, all three |
| after (offline and live) | 1.1 OK, all three (1.3 before `PrivateUsers=yes`) |
| `MemoryDenyWriteExecute=yes` | bun runs, with the JIT off: a hot loop 857 ms → 2760 ms. Left off |
| `PrivateUsers=yes` | git provenance (`/version`, a founded world), the tokens read through group `eidoverse`, the optimizer, the door and the bridge all unchanged; the child's `oom_score_adj` raise still works (uid 997 inside) |
| the chat bridge under its unit, `DRY_RUN=1` | joins the world and mirrors its says; Discord itself was not reached (no bot token) |
| `ProcSubset=pid` | `os.totalmem()`, `os.cpus()`, `os.networkInterfaces()` unchanged under it |
| optimizer budget with `MemoryMax=2G` | before `cgroupMemoryMax()` 29483 MB (half of physical: the root cgroup reads `max`); after, 1073 MB |
| the child's `oom_score_adj`, in the unit (`ProtectProc=invisible`, `ProcSubset=pid`) | 1000, data limit `unlimited` |
| `MemoryMax=700M`, an `OPT_CMD` that allocates until killed | the kernel killed the child 51 times (22 again under `PrivateUsers=yes`) (`oom_score_adj:1000` in each kill line); the server kept its PID, `NRestarts=0`, every item deferred `child died (SIGKILL)` |
| a hot loop under `ulimit -d` (bun 1.4.4) | 1086 ms uncapped, 3042 ms at 1000 MB, 2827 ms at 2000 MB, 923 ms at 2400 MB |

## The user and /etc/eidoverse, declared

At first, the user and each file in `/etc/eidoverse` came from steps run by hand (`useradd`, `install -m 600`). The
steps were written out four times: in the fresh install, in the move to `/opt`, in the bridge's header and in
`deploy-vps.sh`. The move to `/opt` left one file out: the server's env file (review #362 r1). The new unit can't start
without it, so a box with no settings of its own failed to start. When the old unit held a join token, the operator
copied it into the file with `sudoedit`. Then `sudoedit` made the file, and any user on the box could read it.

Guides for a box set up by hand (Gitea, Synapse's contrib, Mastodon) run `useradd`. Packages declare the user and the
files instead: see Debian's
[dh_installsysusers](https://manpages.debian.org/unstable/debhelper/dh_installsysusers.1.en.html) and
[dh_installtmpfiles](https://manpages.debian.org/unstable/debhelper/dh_installtmpfiles.1.en.html), Fedora's
[Users and Groups](https://docs.fedoraproject.org/en-US/packaging-guidelines/UsersAndGroups/) and
[tmpfiles.d](https://docs.fedoraproject.org/en-US/packaging-guidelines/Tmpfiles.d/) guidelines, and Arch's Vaultwarden.
`deploy/eidoverse.sysusers` and `deploy/eidoverse.tmpfiles` do the same.

`systemd-tmpfiles` makes a file that is missing, sets its mode back, and keeps what it holds. A test with systemd 255 showed
this. An env file at 0644 came back at 0600 with its token kept, and the tokens file kept its enrolments. `deploy-vps.sh` copies both files to `/usr/local/lib`. Both tools read their files from there
([tmpfiles.d(5)](https://www.freedesktop.org/software/systemd/man/latest/tmpfiles.d.html)). The script applies them on
every deploy, as a package's postinst does. A test, `test/server/config-env-test.ts`, holds the two in step: every file a unit
reads from `/etc/eidoverse` needs a tmpfiles line, at the right mode.

`LoadCredential=` would let systemd hand the units their secrets, so `/etc/eidoverse` could be closed to them. It is not
used, for two reasons. The server reads the agents' tokens again whenever the file changes, so enrolling an agent needs
no restart; a credential is a copy made at start. And systemd already reads the env files, as root. To use credentials
for them, the code would have to read `JOIN_TOKEN` from `$CREDENTIALS_DIRECTORY`, not from the environment.

## Left out, and why

- `DynamicUser=`: operators' tools write the same state as the units (`sudo -u eidoverse`), so the user is a real,
  stable one. `PrivateUsers=` works with it (Synapse and Mastodon set both): the checkout's files read as `nobody`'s,
  their permissions unchanged, so git still needs `safe.directory`.
- `MemoryMax=`/`TasksMax=` on the door and the bridge: no referent ships one and nothing here has needed one.
- `LimitCORE=`: no referent sets one; `coredumpctl` keeps recording crashes.
- `CPUQuota=`: on a box that runs only this, a quota only slows the server. A drop-in can set one.
- `IPAddressDeny=`/`PrivateNetwork=`: outbound is needed (above).

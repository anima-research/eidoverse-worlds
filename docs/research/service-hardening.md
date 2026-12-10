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

## What the server needs at runtime (read from server/, mcpl/, services/chatbridge/)

- **Writes:** `WORLDS_DIR` (worlds, `.directory.json`, `.custody.json`, `.clientlogs/`, `.perflogs.jsonl`), `BACKUPS_DIR`,
  `OPT_DIR` (store, store-min, variants, seats, thumbs, checks, the relay incarnation), `SESSIONS_PATH` (written by
  rename), and `os.tmpdir()` for the KTX2 encoder's scratch (`PrivateTmp=` serves it). The door writes `MCPL_STATE` by
  rename too. All are env settings already; the units point them into `/var/lib/eidoverse` and `/var/lib/eidoverse-mcpl`.
  The chat bridge writes nothing.
- **Reads:** the checkout, bun, the library (`../eidoverse-video`, so `/opt/eidoverse-video`), the agents' tokens
  (`/etc/eidoverse/agent-tokens.json`, root's, group `eidoverse`), the env files. Not a checkout `.env` it can't read:
  bun skips that silently, so `deploy-vps.sh` refuses one.
- **Children:** the optimizer (`bun run server/optimize.ts`), buildcheck, the avatar importer and one-shots, each under
  `/bin/sh`, which raises its `oom_score_adj` first (`server/disposable.ts`); an encoder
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

The first version made the user and each file in `/etc/eidoverse` with hand-run steps (`useradd`, `install -m 600`),
written out again in the fresh install, the move to `/opt`, the bridge's header and `deploy-vps.sh`. One copy forgot the
server's env file (review #362 r1): a box with nothing to carry over failed to boot, and one that carried a `JOIN_TOKEN`
over with `sudoedit` got a new file, 0644, the token readable by anyone. Upstream guides for a box set up by hand
(Gitea, Synapse's contrib, Mastodon) do run `useradd`, but packages declare both instead: Debian's
[dh_installsysusers](https://manpages.debian.org/unstable/debhelper/dh_installsysusers.1.en.html) and
[dh_installtmpfiles](https://manpages.debian.org/unstable/debhelper/dh_installtmpfiles.1.en.html), Fedora's
[Users and Groups](https://docs.fedoraproject.org/en-US/packaging-guidelines/UsersAndGroups/) and
[tmpfiles.d](https://docs.fedoraproject.org/en-US/packaging-guidelines/Tmpfiles.d/) guidelines, Arch's Vaultwarden.
`deploy/eidoverse.sysusers` and `deploy/eidoverse.tmpfiles` do the same. `systemd-tmpfiles` makes a missing file, puts a
mode back, and keeps contents (checked in a scratch root with systemd 255: an existing 0644 env file came back 0600
with its token, and `agent-tokens.json` kept its enrolments). `deploy-vps.sh` installs both in `/usr/local/lib`,
which both tools search ([tmpfiles.d(5)](https://www.freedesktop.org/software/systemd/man/latest/tmpfiles.d.html)),
and applies them on every deploy, as a package's postinst does. `test/server/deploy-units-test.ts` holds each file a
unit reads from `/etc/eidoverse` to a line at its mode.

`LoadCredential=` would let systemd hand the units their secrets, with `/etc/eidoverse` root's alone. It is not used
here. The agents' tokens are re-read when the file changes (enrolling an agent needs no restart), and a credential is a
copy made at start. The env files are read by systemd already, as root, and `JOIN_TOKEN` would have to move from the
environment to `$CREDENTIALS_DIRECTORY` in the code.

## Left out, and why

- `DynamicUser=`: operators' tools write the same state as the units (`sudo -u eidoverse`), so the user is a real,
  stable one. `PrivateUsers=` works with it (Synapse and Mastodon set both): the checkout's files read as `nobody`'s,
  their permissions unchanged, so git still needs `safe.directory`.
- `MemoryMax=`/`TasksMax=` on the door and the bridge: no referent ships one and nothing here has needed one.
- `LimitCORE=`: no referent sets one; `coredumpctl` keeps recording crashes.
- `CPUQuota=`: on a box that runs only this, a quota only slows the server. A drop-in can set one.
- `IPAddressDeny=`/`PrivateNetwork=`: outbound is needed (above).

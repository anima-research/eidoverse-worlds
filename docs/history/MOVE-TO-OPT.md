# Moving a box to /opt

One time, for a box set up before the units in `deploy/` ran as their own user from `/opt` (#362). After the move the
box runs as [RUNNING-A-SERVER](../operator/RUNNING-A-SERVER.md#the-units) says.


A box set up before these units has the checkout and its state in `~/eidoverse-worlds`, the library in
`~/eidoverse-video`, bun in `~/.bun`, and runs the units as the deploy user. The new `deploy-vps.sh` refuses it and
changes nothing: the move is made by hand, once, by the box's owner. **Move the box first, then `refs/tags/deploy`.** A
deploy runs the script the checkout already has. On a box not yet moved, that old script refuses a tag past this change,
because the new chat bridge unit names its env file with systemd's optional `-`, which the old script reads as a missing
file. So deploys wait for the move, and the bridge keeps running meanwhile.

First look for what the units won't be able to read, and change nothing yet: step 1 below keeps the originals a
rollback puts back, and the changes come after it. Every `/home` path in a unit, drop-in or env file moves out or is
bound in, and an env file that sets one of the paths the templates set ([The units](../operator/RUNNING-A-SERVER.md#the-units)) loses that line: it would win over the
template. State a unit kept somewhere other than the checkout (a `WORLDS_DIR`, `BACKUPS_DIR`, `OPT_DIR`,
`SESSIONS_PATH` or the door's `MCPL_STATE` of its own) is moved from there to the template's place, and the setting
dropped: step 3 moves only the checkout's. Any other place the server writes (`CLIENTLOG_DIR`, `RELAY_STATE_DIR`) must
be under `/var/lib/eidoverse`, the only place it can write, or be dropped (their defaults are there). A checkout
`.env` leaves the checkout in step 1, and its settings go into `/etc/eidoverse/<unit>.env`. An encoder in
`~/.local/ktx` (found through `HOME`) goes to `/usr/local/ktx` and is named in a drop-in by
`KTX2_TOKTX=/usr/local/ktx/bin/toktx` (or `bin/ktx`): the unit's PATH doesn't reach it ([KTX2-ENCODER](../operator/KTX2-ENCODER.md)).
Other units that run from the checkout (a captionbot, a renderer) change their paths too.

```sh
sudo sh -c 'grep -Hn /home /etc/systemd/system/eido*.service /etc/systemd/system/eido*.service.d/*.conf /etc/eidoverse/*.env'
sudo sh -c 'grep -HnE "^[[:space:]]*(WORLDS_DIR|BACKUPS_DIR|OPT_DIR|SESSIONS_PATH|MCPL_STATE|AGENT_TOKENS_PATH|MCPL_TOKENS)=" /etc/eidoverse/*.env'
ls -la ~/eidoverse-worlds/.env* ~/eidoverse-worlds/services/chatbridge/.env* ~/.local/ktx
```

Then, as the deploy user, steps 1 to 3 as one script that stops at its first failure, so nothing runs on in the
wrong place. Each step can run again: after fixing what stopped it, run the whole block again. `MOVE_TO` is the commit
the tag will name: a main that has this change.

```sh
MOVE_TO=<commit> bash -euo pipefail <<'MOVE'
: "${MOVE_TO:?the commit the tag will name}"
# 1. stop, and keep what a rollback needs: once, so running this again keeps the first copies. The saved commit is
#    written last: a run stopped before it makes the copies again. (A box without the bridge has no unit to stop.)
sudo systemctl stop eido-chatbridge eidoverse-mcpl eidoverse || true
if [ ! -s ~/before-opt/commit ]; then
  install -d -m 700 ~/before-opt                                   # the old units' copies may hold a JOIN_TOKEN
  for u in eidoverse eidoverse-mcpl eido-chatbridge; do sudo cp -a /etc/systemd/system/$u.service* ~/before-opt/ 2>/dev/null || true; done
  [ ! -d /etc/eidoverse ] || sudo cp -aT /etc/eidoverse ~/before-opt/etc-eidoverse
  [ ! -e /usr/local/bin/bun ] || sudo cp -a /usr/local/bin/bun ~/before-opt/usr-local-bun
  git -C ~/eidoverse-worlds rev-parse HEAD > ~/before-opt/commit.new   # its own line: set -e skips a failure left of &&
  mv ~/before-opt/commit.new ~/before-opt/commit
fi
test -s ~/before-opt/commit                                         # no saved commit, no move
echo "keeping $(cat ~/before-opt/commit) for a rollback"
# a checkout .env leaves the checkout, kept for a rollback (what it sets goes to /etc/eidoverse/<unit>.env, below)
[ ! -d ~/eidoverse-worlds ] || (cd ~/eidoverse-worlds && for f in .env .env.* services/chatbridge/.env services/chatbridge/.env.*; do
  [ ! -e "$f" ] || { mkdir -p ~/before-opt/dotenv/"$(dirname "$f")" && mv "$f" ~/before-opt/dotenv/"$f"; }; done)
# 2. code to /opt, bun to /usr/local, and the new code (a reset keeps the untracked state the next step moves)
[ ! -e ~/eidoverse-worlds ] || sudo mv -T ~/eidoverse-worlds /opt/eidoverse
[ ! -e ~/eidoverse-video ] || sudo mv -T ~/eidoverse-video /opt/eidoverse-video
[ ! -e ~/.bun/bin/bun ] || sudo install -m 755 ~/.bun/bin/bun /usr/local/bin/bun
cd /opt/eidoverse
git fetch origin main
git reset --hard "$MOVE_TO"
# 3. the units' user and /etc/eidoverse (a missing env file is made empty, and every one is root's, 0600: what the old
#    units set inline goes there, below), then state to /var/lib and the agents' tokens to /etc, for the units' user
for kind in sysusers tmpfiles; do sudo install -D -m 644 deploy/eidoverse.$kind /usr/local/lib/$kind.d/eidoverse.conf; done
sudo systemd-sysusers eidoverse.conf
sudo systemd-tmpfiles --create eidoverse.conf
sudo install -d -o eidoverse -g eidoverse -m 700 /var/lib/eidoverse /var/lib/eidoverse-mcpl
for d in worlds backups; do [ ! -e $d ] || sudo mv -T $d /var/lib/eidoverse/$d; done
[ ! -e assets/opt ] || sudo mv -T assets/opt /var/lib/eidoverse/opt
[ ! -e .sessions.json ] || sudo mv .sessions.json /var/lib/eidoverse/sessions.json
[ ! -e mcpl/state.json ] || sudo mv mcpl/state.json /var/lib/eidoverse-mcpl/state.json
sudo chown -R eidoverse:eidoverse /var/lib/eidoverse /var/lib/eidoverse-mcpl
[ ! -e mcpl/tokens.json ] || { sudo install -o root -g eidoverse -m 640 mcpl/tokens.json /etc/eidoverse/agent-tokens.json && rm mcpl/tokens.json; }
MOVE
```

**4.** What the box's units set that the templates don't:

```sh
cd /opt/eidoverse
sudo diff ~/before-opt/eidoverse.service deploy/eidoverse.service.template
sudo diff ~/before-opt/eidoverse-mcpl.service deploy/eidoverse-mcpl.service.template
```

The next block replaces the box's `eidoverse.service` and `eidoverse-mcpl.service` with the templates, so first carry
over every setting the old units set inline that the templates lack: each `Environment=` (a `JOIN_TOKEN` there, left
behind, brings the box up open; the door's `WORLD_TOKEN`; a port) goes into `/etc/eidoverse/eidoverse.env` or
`/etc/eidoverse/eidoverse-mcpl.env` (`sudoedit`, one per line; step 3 made both, root's, 0600), anything else into a
drop-in. The settings of a checkout `.env` (now in `~/before-opt/dotenv/`) go the same way. A `/home` path is rewritten to its new place, not
copied (`EIDOVERSE_DIR=/home/…/eidoverse-video` is `/opt/eidoverse-video`, which is the default anyway), and none of
the paths the templates set (the list in [The units](../operator/RUNNING-A-SERVER.md#the-units)) is carried: env files override the units. A setting
the templates set with a value of the box's own, a `PORT=9000` say, is carried like the rest; in the env file it wins
over the template's. Drop-ins stay as they are, and the changes the first look found are made now.
`grep -h '^Environment' ~/before-opt/*.service` lists the inline settings alone. The old unit showed its `JOIN_TOKEN`
to every user on the box (`systemctl show`). So give it a new value now. The door and the chat bridge each have a `WORLD_TOKEN`: give both the new value.

**5.** Point the tag at `MOVE_TO` (as [RUNNING-A-SERVER](../operator/RUNNING-A-SERVER.md#on-the-anima-labs-server)
shows), then on the box:

```sh
# the new units, then the usual deploy, and the bridge it leaves stopped (the chown again: state moved by hand)
cd /opt/eidoverse && sudo chown -R eidoverse:eidoverse /var/lib/eidoverse /var/lib/eidoverse-mcpl
sudo install -m 644 deploy/eidoverse.service.template /etc/systemd/system/eidoverse.service
sudo install -m 644 deploy/eidoverse-mcpl.service.template /etc/systemd/system/eidoverse-mcpl.service
[ ! -f /etc/systemd/system/eido-chatbridge.service ] || sudo install -m 644 deploy/eido-chatbridge.service /etc/systemd/system/
sudo systemctl daemon-reload && deploy/deploy-vps.sh
[ ! -f /etc/systemd/system/eido-chatbridge.service ] || sudo systemctl start eido-chatbridge   # a box with the bridge
# what the running server was given, not what a file says (JOIN_TOKEN="" in an env file is empty, so open)
sudo cat /proc/$(systemctl show -p MainPID --value eidoverse)/environ | tr '\0' '\n' | grep -q '^JOIN_TOKEN=.' && echo gated || echo 'OPEN: no JOIN_TOKEN (fine on a tailnet, not on a public box)'
```

**Rolling back** puts everything where it was, with what the server wrote since. Move the tag back first, to a commit
before this change: the rolled-back box runs its old script again, which refuses every tag past the change.

```sh
sudo systemctl stop eido-chatbridge eidoverse-mcpl eidoverse
cd /opt/eidoverse
for d in worlds backups; do ! sudo test -e /var/lib/eidoverse/$d || sudo mv -T /var/lib/eidoverse/$d $d; done
! sudo test -e /var/lib/eidoverse/opt || { mkdir -p assets && sudo mv -T /var/lib/eidoverse/opt assets/opt; }   # assets/ isn't in git
! sudo test -e /var/lib/eidoverse/sessions.json || sudo mv /var/lib/eidoverse/sessions.json .sessions.json
! sudo test -e /var/lib/eidoverse-mcpl/state.json || sudo mv /var/lib/eidoverse-mcpl/state.json mcpl/state.json
! sudo test -e /etc/eidoverse/agent-tokens.json || sudo mv /etc/eidoverse/agent-tokens.json mcpl/tokens.json
sudo chown -R "$USER:$USER" worlds backups assets .sessions.json mcpl/state.json mcpl/tokens.json 2>/dev/null
[ ! -d ~/before-opt/dotenv ] || cp -a ~/before-opt/dotenv/. .                                   # the checkout .env
sudo test ! -d ~/before-opt/etc-eidoverse || sudo cp -a ~/before-opt/etc-eidoverse/. /etc/eidoverse/   # the env files as they were
sudo test ! -e ~/before-opt/usr-local-bun || sudo cp -a ~/before-opt/usr-local-bun /usr/local/bin/bun # a bun that was there
git reset --hard "$(cat ~/before-opt/commit)"
cd ~ && sudo mv -T /opt/eidoverse ~/eidoverse-worlds && sudo mv -T /opt/eidoverse-video ~/eidoverse-video
for u in eidoverse eidoverse-mcpl eido-chatbridge; do sudo rm -rf /etc/systemd/system/$u.service.d; done   # the drop-ins come back as they were
sudo cp -a ~/before-opt/*.service* /etc/systemd/system/ && sudo systemctl daemon-reload
sudo systemctl start eidoverse eidoverse-mcpl                     # the units the box ran, and its bridge if it has one
[ ! -f /etc/systemd/system/eido-chatbridge.service ] || sudo systemctl start eido-chatbridge
mv ~/before-opt ~/before-opt.rolled-back-$(date +%s)              # last, and only once the units run again (a later move makes its own copies)
```

Some of what the move added stays, though the old units don't use it:

- the `eidoverse` user (no login) and its empty `/var/lib` directories;
- `/usr/local/bin/bun`, if there was none;
- `/usr/local/lib/sysusers.d/eidoverse.conf` and `/usr/local/lib/tmpfiles.d/eidoverse.conf`. Because of them,
  `/etc/eidoverse` stays group `eidoverse` at 0750, and its files are made again at boot.

The old units read their env files through systemd and their tokens from the checkout, so none of this changes what
they do. The copies the move
kept are in `~/before-opt.rolled-back-*`, for `sudo rm -rf` once the box runs as it did. If a line of the rollback failed, fix it and run the rest from there; if the last line ran anyway, move
`~/before-opt.rolled-back-*` back to `~/before-opt` first.

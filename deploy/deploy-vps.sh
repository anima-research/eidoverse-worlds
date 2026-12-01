#!/usr/bin/env bash
# Deploy eidoverse-worlds on the show VPS (eidoverse.animalabs.ai).
# Run ON the VPS:   ~/eidoverse-worlds/deploy/deploy-vps.sh
# Or from anywhere: ssh ubuntu@eidoverse.animalabs.ai eidoverse-worlds/deploy/deploy-vps.sh
#
# Code comes from git: the tag `deploy` (docs/operator/RUNNING-A-SERVER.md). Everything the working tree accumulates
# at runtime — worlds/, mcpl/tokens.json, mcpl/state.json, assets/ — is
# gitignored and survives untouched. Assets travel by rsync, not git.
set -euo pipefail
cd "$(dirname "$0")/.."

BUN="$HOME/.bun/bin/bun"

before=$(git rev-parse --short HEAD)
# Installs are keyed to the last deploy that finished (.deploy-done, gitignored), not to the pre-reset HEAD,
# so a retry after a failed install, or after an older script stopped partway, redoes them.
done_at=$(cat .deploy-done 2>/dev/null || true)
refuse() { echo "deploy: $*; nothing deployed (docs/operator/RUNNING-A-SERVER.md)" >&2; exit 1; }
# ls-remote --exit-code exits 2 when origin answers without the ref; anything else nonzero is git failing to ask
tag=0; git ls-remote --exit-code origin refs/tags/deploy >/dev/null || tag=$?
[ "$tag" = 2 ] && refuse "origin has no refs/tags/deploy"
[ "$tag" = 0 ] || refuse "could not read refs/tags/deploy from origin (git exit $tag: network or auth)"
git fetch origin main || refuse "could not fetch main from origin"
git fetch --force origin refs/tags/deploy:refs/tags/deploy || refuse "could not fetch refs/tags/deploy from origin"
deploying=$(git rev-parse --short "refs/tags/deploy^{commit}")
git merge-base --is-ancestor refs/tags/deploy origin/main || refuse "refs/tags/deploy ($deploying) is not on origin/main"
case "$(git show refs/tags/deploy:deploy/deploy-vps.sh)" in
  *refs/tags/deploy*) ;;
  *) refuse "refs/tags/deploy ($deploying) predates the tag deploy: its deploy-vps.sh would deploy main next time" ;;
esac
# An installed unit whose new version needs an EnvironmentFile the box lacks stops the deploy
# here, before the reset, so the old unit still finds the code it points at.
for unit in $(git ls-tree --name-only refs/tags/deploy deploy/ | grep '\.service$'); do
  name=$(basename "$unit" .service); dest=/etc/systemd/system/$name.service
  [ -f "$dest" ] || continue
  git show "refs/tags/deploy:$unit" | cmp -s - "$dest" && continue
  # plain EnvironmentFile=<path> lines only: a "-" prefix, quotes or several paths on one line are not parsed
  for env in $(git show "refs/tags/deploy:$unit" | sed -n 's/^EnvironmentFile=//p'); do
    sudo test -f "$env" || { echo "unit: $name.service needs $env (its header says what goes in it); nothing deployed" >&2; exit 1; }
  done
done
git reset --hard refs/tags/deploy
after=$(git rev-parse --short HEAD)
echo "code: $before -> $after (tag deploy)"
# true when these paths moved since the last finished deploy, or there is none to compare with
changed() { [ -n "$done_at" ] && git diff --quiet "$done_at" "$after" -- "$@" 2>/dev/null && return 1; return 0; }

# deps only when the manifests/lockfiles moved (bun.lock: a lockfile change that goes unwatched
# ships a client importing a module the VPS never installed, and boot hangs)
if changed client/package.json client/bun.lock; then
  (cd client && "$BUN" install)
fi
# mcpl/'s siblings (mcpl-core-ts, which the door imports, and agent-framework) and services/captionbot's: run.ts pins them,
# checks them out in .siblings/ (gitignored, so the reset keeps them), builds them, and installs mcpl/ and
# services/captionbot/ with --frozen-lockfile; at the pin it only re-checks. Every deploy, since a pin can move in run.ts alone. A
# plain `bun install` in mcpl/ dropped a missing optional sibling without a word and the door stopped on restart; this
# fails here instead, under set -e, before the restarts.
"$BUN" test/gate/run.ts --siblings
# root deps: server/optimize.ts (the store's GLB diet) and what the sequencer imports (werift,
# pngjs, quickjs-emscripten, three). Under set -e a failed install stops this
# script here, before the chat bridge's install and the restarts.
if changed package.json bun.lock; then
  "$BUN" install
fi
# chat bridge (services/chatbridge) — optional service; deps on manifest change,
# restarted below only where its unit is installed
if changed services/chatbridge/package.json services/chatbridge/bun.lock; then
  (cd services/chatbridge && "$BUN" install)
fi

# Each deploy/*.service the box has installed is re-installed when it differs (docs/operator/RUNNING-A-SERVER.md);
# its env files were checked before the reset. Those optional units are only try-restarted: one the operator stopped stays stopped.
units=(eidoverse eidoverse-mcpl); optional=(); reload=0
for unit in deploy/*.service; do
  name=$(basename "$unit" .service); dest=/etc/systemd/system/$name.service
  [ -f "$dest" ] || continue
  [[ " ${units[*]} " == *" $name "* ]] || { systemctl is-active --quiet "$name" && units+=("$name"); optional+=("$name"); }
  [ "$(systemctl show -p NeedDaemonReload --value "$name")" = yes ] && reload=1   # an install a failed run left unloaded
  cmp -s "$unit" "$dest" && continue
  sudo install -m 644 "$unit" "$dest"; reload=1; echo "unit: re-installed $name.service"
done
[ "$reload" = 0 ] || sudo systemctl daemon-reload

# An in-place install keeps ndarray-pixels' own copy of sharp after the
# lockfile stops listing it, and optimize.ts loads that copy whenever it
# exists (getSharp), so the server would keep an old sharp. Whatever deploy
# left one, it goes here, while eidoverse is stopped: a running optimize pass
# already holds ndarray-pixels' copy, and resolving sharp after the removal
# would load a second libvips.
if [ -d node_modules/ndarray-pixels/node_modules/sharp ] \
  && ! grep -q '"ndarray-pixels/sharp"' bun.lock; then
  sudo systemctl stop eidoverse
  rm -rf node_modules/ndarray-pixels/node_modules/sharp
fi
sudo systemctl restart eidoverse eidoverse-mcpl
[ "${#optional[@]}" = 0 ] || sudo systemctl try-restart "${optional[@]}"
sleep 2
# one unit at a time: `is-active a b` exits 0 when any one of them is up
for name in "${units[@]}"; do systemctl is-active --quiet "$name" || { echo "deploy: $name is not running after the restart (journalctl -u $name)" >&2; exit 1; }; done
git rev-parse --short HEAD > .deploy-done
echo "deployed $after (tag deploy): $(git log -1 --format=%s HEAD)"

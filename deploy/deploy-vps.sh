#!/usr/bin/env bash
# Deploy eidoverse-worlds on the show VPS (eidoverse.animalabs.ai).
# Run ON the VPS:   /opt/eidoverse/deploy/deploy-vps.sh
# Or from anywhere: ssh ubuntu@eidoverse.animalabs.ai /opt/eidoverse/deploy/deploy-vps.sh
#
# Code comes from git: the tag `deploy`; the units' state is in /var/lib and /etc/eidoverse
# (docs/operator/RUNNING-A-SERVER.md). Assets travel by rsync, not git.
set -euo pipefail
cd "$(dirname "$0")/.."

BUN=/usr/local/bin/bun
refuse() { echo "deploy: $*; the code and the units are as they were (docs/operator/RUNNING-A-SERVER.md)" >&2; exit 1; }
here=$(pwd -P)
[ "$here" = "$(realpath -m /opt/eidoverse)" ] || refuse "this checkout is $here, not /opt/eidoverse"
for unit in deploy/*.service deploy/*.service.template; do
  name=$(basename "${unit%.template}" .service)
  [ -f "/etc/systemd/system/$name.service" ] || continue
  wd=$(systemctl show -p WorkingDirectory --value "$name")
  [ -z "$wd" ] || [[ "$(realpath -m "$wd")/" == "$here"/* ]] || refuse "$name.service runs $wd, not this checkout ($here)"
done
for pair in eidoverse:WORLDS_DIR:worlds eidoverse:BACKUPS_DIR:backups eidoverse:OPT_DIR:assets/opt \
    eidoverse:SESSIONS_PATH:.sessions.json eidoverse-mcpl:MCPL_STATE:mcpl/state.json \
    eidoverse:AGENT_TOKENS_PATH:mcpl/tokens.json eidoverse-mcpl:MCPL_TOKENS:mcpl/tokens.json; do
  IFS=: read -r name var path <<<"$pair"
  [ -n "$(ls -A "$path" 2>/dev/null)" ] || continue
  [[ " $(systemctl show -p Environment --value "$name") " != *" $var="* ]] || refuse "$path is still here, but $name.service reads $var: move it (docs/history/MOVE-TO-OPT.md, step 3)"
done
# an env file wins over the unit's Environment= without a word, so a path the templates set goes in a drop-in instead
over=$(sudo sh -c 'grep -lE "^[[:space:]]*(WORLDS_DIR|BACKUPS_DIR|OPT_DIR|SESSIONS_PATH|MCPL_STATE|AGENT_TOKENS_PATH|MCPL_TOKENS)=" /etc/eidoverse/*.env' 2>/dev/null || true)
[ -z "$over" ] || refuse "$(echo $over) sets a path the units' templates set: move it to a drop-in"
# #41: one join token across units (/etc/eidoverse/join-token.env). Every JOIN_TOKEN or WORLD_TOKEN set in any
# /etc/eidoverse/*.env must agree by SHA-256 hash (catching stale or empty per-unit overrides of join-token.env);
# never print any token value.
check_join_tokens() {
  local dir=$1 f line k val hash first_hash="" first_src="" shared_file="$1/join-token.env"
  local -a files=()
  [ -f "$shared_file" ] && files+=("$shared_file")
  for f in "$dir"/*.env; do
    [ -f "$f" ] || continue
    [ "$f" = "$shared_file" ] && continue
    files+=("$f")
  done
  [ "${#files[@]}" -gt 0 ] || return 0
  _cjt_one() {
    local src=$1 v=$2 h
    case "$v" in
      \"*\") v="${v#\"}"; v="${v%\"}" ;;
      \'*\') v="${v#\'}"; v="${v%\'}" ;;
    esac
    if [ -z "$v" ]; then h="empty"
    elif command -v sha256sum >/dev/null 2>&1; then h=$(printf '%s' "$v" | sha256sum | cut -c1-12)
    else h=$(printf '%s' "$v" | shasum -a 256 | cut -c1-12); fi
    if [ -z "$first_hash" ]; then
      first_hash="$h"; first_src="$src"
    elif [ "$h" != "$first_hash" ]; then
      echo "join token mismatch: $first_src (sha256:$first_hash) != $src (sha256:$h) — keep one JOIN_TOKEN in /etc/eidoverse/join-token.env and drop per-unit copies" >&2
      return 1
    fi
  }
  for f in "${files[@]}"; do
    local j_seen=0 j_val="" w_seen=0 w_val="" base
    base=$(basename "$f")
    while IFS= read -r line || [ -n "$line" ]; do
      line="${line#"${line%%[![:space:]]*}"}"
      case "$line" in ''|'#'*|';'*) continue ;; esac
      case "$line" in
        *=*)
          k="${line%%=*}"; k="${k%"${k##*[![:space:]]}"}"
          val="${line#*=}"; val="${val#"${val%%[![:space:]]*}"}"; val="${val%$'\r'}"
          case "$k" in
            JOIN_TOKEN)  j_seen=1; j_val="$val" ;;
            WORLD_TOKEN) w_seen=1; w_val="$val" ;;
          esac ;;
      esac
    done < "$f"
    [ "$j_seen" = 1 ] && { _cjt_one "$base:JOIN_TOKEN" "$j_val" || return 1; }
    [ "$w_seen" = 1 ] && { _cjt_one "$base:WORLD_TOKEN" "$w_val" || return 1; }
  done
  return 0
}
token_err=$(sudo bash -c "$(declare -f check_join_tokens); check_join_tokens /etc/eidoverse" 2>&1) || refuse "$token_err"
[ -x "$BUN" ] || refuse "no bun at $BUN"

before=$(git rev-parse --short HEAD)
# Installs are keyed to the last deploy that finished (.deploy-done, gitignored), not to the pre-reset HEAD,
# so a retry after a failed install, or after an older script stopped partway, redoes them.
done_at=$(cat .deploy-done 2>/dev/null || true)
git fetch --force origin main:refs/remotes/origin/main refs/tags/deploy:refs/tags/deploy || { fetched=$?
  # ls-remote --exit-code exits 2 when origin answers without the ref
  tag=0; git ls-remote --exit-code origin refs/tags/deploy >/dev/null || tag=$?
  [ "$tag" = 2 ] && refuse "origin has no refs/tags/deploy"
  refuse "git fetch of main and refs/tags/deploy from origin failed (exit $fetched; git's message is above)"; }
deploying=$(git rev-parse --short "refs/tags/deploy^{commit}")
git merge-base --is-ancestor refs/tags/deploy origin/main || refuse "refs/tags/deploy ($deploying) is not on origin/main"
case "$(git show refs/tags/deploy:deploy/deploy-vps.sh)" in
  *refs/tags/deploy*) ;;
  *) refuse "refs/tags/deploy ($deploying) predates the tag deploy: its deploy-vps.sh would deploy main next time" ;;
esac
for kind in sysusers tmpfiles; do
  conf=$(git show "refs/tags/deploy:deploy/eidoverse.$kind") || refuse "refs/tags/deploy ($deploying) predates the units in /opt"
  printf '%s\n' "$conf" | sudo install -D -m 644 /dev/stdin "/usr/local/lib/$kind.d/eidoverse.conf"
done
sudo systemd-sysusers eidoverse.conf
sudo systemd-tmpfiles --create eidoverse.conf
# bun skips a .env it can't read without a word: a JOIN_TOKEN there would leave the door open
for f in .env .env.* services/chat-bridge/.env services/chat-bridge/.env.*; do
  [ ! -e "$f" ] || sudo -u eidoverse test -r "$f" || refuse "$f is not readable by the units' user, eidoverse: move what it sets to /etc/eidoverse/<unit>.env"
done
reachable() { if sudo test -e "$1"; then sudo -u eidoverse test -r "$1"; else sudo -u eidoverse test -x "$(dirname "$1")"; fi; }
for pair in eidoverse:AGENT_TOKENS_PATH eidoverse-mcpl:MCPL_TOKENS; do
  IFS=: read -r name var <<<"$pair"
  tok=$(systemctl show -p Environment --value "$name" | tr ' ' '\n' | sed -n "s/^$var=//p")
  [ -z "$tok" ] || reachable "$tok" || refuse "$name.service reads $tok, which eidoverse can't reach: root:eidoverse 0640, in a directory eidoverse can search"
done
git reset --hard refs/tags/deploy
after=$(git rev-parse --short HEAD)
echo "code: $before -> $after (tag deploy)"
want=$("$BUN" -e 'console.log(require("./package.json").engines?.bun ?? "")' 2>/dev/null || true)
[ -z "$want" ] || [ "$("$BUN" --version)" = "$want" ] || echo "bun: $BUN is $("$BUN" --version), package.json wants $want (docs/operator/RUNNING-A-SERVER.md, \"Upgrading bun\")" >&2
# true when these paths moved since the last finished deploy, or there is none to compare with
changed() { [ -n "$done_at" ] && git diff --quiet "$done_at" "$after" -- "$@" 2>/dev/null && return 1; return 0; }

# deps only when the manifests/lockfiles moved (bun.lock: a lockfile change that goes unwatched
# ships a client importing a module the VPS never installed, and boot hangs)
if changed client/package.json client/bun.lock; then
  (cd client && "$BUN" install)
fi
# mcpl/'s siblings (mcpl-core-ts, which the door imports, and agent-framework) and services/caption-bot's: run.ts pins them,
# checks them out in .siblings/ (gitignored, so the reset keeps them), builds them, and installs mcpl/ and
# services/caption-bot/ with --frozen-lockfile; at the pin it only re-checks. Every deploy, since a pin can move in run.ts alone. A
# plain `bun install` in mcpl/ dropped a missing optional sibling without a word and the door stopped on restart; this
# fails here instead, under set -e, before the restarts.
"$BUN" test/gate/run.ts --siblings
# root deps: server/optimize.ts (the store's GLB diet) and what the sequencer imports (werift,
# pngjs, quickjs-emscripten, three). Under set -e a failed install stops this
# script here, before the chat bridge's install and the restarts.
if changed package.json bun.lock; then
  "$BUN" install
fi
# chat bridge (services/chat-bridge) — optional service; deps on manifest change,
# restarted below only where its unit is installed
if changed services/chat-bridge/package.json services/chat-bridge/bun.lock || [ ! -d services/chat-bridge/node_modules ]; then
  (cd services/chat-bridge && "$BUN" install)
fi

# Each deploy/*.service the box has installed is re-installed when it differs (docs/operator/RUNNING-A-SERVER.md).
# Those optional units are only try-restarted (or started again after a refused join's 78, below): one the operator stopped stays stopped.
# A unit that exited 78 stays "failed" even after `systemctl stop`: to keep one down, also `systemctl reset-failed` it.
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
# an optional bot that exited 78 (EX_CONFIG: the server refused its join; its unit doesn't restart on 78) is failed, which
# try-restart skips: this build may be the fix, so it starts again and is checked below. A unit the operator stopped
# (inactive), or one that failed another way, stays as it is.
for name in "${optional[@]}"; do
  [ "$(systemctl is-failed "$name" 2>/dev/null)" = failed ] && [ "$(systemctl show -p ExecMainStatus --value "$name")" = 78 ] || continue
  sudo systemctl reset-failed "$name"; sudo systemctl start "$name"; echo "unit: $name had stopped on a refused join (78); started again"
  [[ " ${units[*]} " == *" $name "* ]] || units+=("$name")
done
sleep 2
# one unit at a time: `is-active a b` exits 0 when any one of them is up
for name in "${units[@]}"; do systemctl is-active --quiet "$name" || { echo "deploy: $name is not running after the restart (journalctl -u $name)" >&2; exit 1; }; done
git rev-parse --short HEAD > .deploy-done
echo "deployed $after (tag deploy): $(git log -1 --format=%s HEAD)"

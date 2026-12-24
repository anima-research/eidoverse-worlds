#!/bin/bash
# Mac-side /screenshot renderer for the GPU-less show box: a thin wrapper around
# render-watchdog.ts, which keeps the renderer not just RUNNING but HEALTHY —
# restarting it on hang, memory bloat, freeze, or a client deploy.
#
#   SERVER_URL=https://eidoverse.animalabs.ai WORLD=commons RENDERER_TOKEN=rendererkey \
#     deploy/run-mac-renderer.sh
#
# Extra knobs (optional): MEM_CAP_GB, MAX_UPTIME_MIN, CHECK_SEC, PORT, CHROME.
set -u
SERVER_URL="${SERVER_URL:-${SHOW_URL:-}}"
: "${SERVER_URL:?set SERVER_URL (e.g. https://eidoverse.animalabs.ai)}"
export SERVER_URL
DIR="$(cd "$(dirname "$0")/.." && pwd)"
exec bun "$DIR/deploy/render-watchdog.ts"

/**
 * Supervised draw-on-demand renderer watchdog & uptime tracker
 * (docs/design/LOCAL-INFERENCE-STACK.md §4 — Uptime Policy & Unreal Coexistence).
 *
 * Monitors standing renderer coverage for configured watched worlds (default `["commons"]`),
 * invokes a rate-limited supervised restart callback when a world has no healthy trusted
 * renderer, and raises an operator alert once downtime crosses `alertAfterMs` (default 60 s).
 */

export interface WatchdogWorldState {
  world: string;
  healthy: boolean;
  renderers: number;
  downSince: number | null;
  downMs: number;
  alert: boolean;
  restarts: number;
  lastRestartAt: number | null;
}

export interface WatchdogOptions {
  watchedWorlds?: string[];
  alertAfterMs?: number;
  restartCooldownMs?: number;
  now?: () => number;
  spawnRenderer?: (world: string) => void | Promise<void>;
  log?: (line: string) => void;
}

export function createRendererWatchdog(opts: WatchdogOptions = {}) {
  const watched = [...new Set(opts.watchedWorlds ?? ["commons"])];
  const alertAfterMs = opts.alertAfterMs ?? 60_000;
  const restartCooldownMs = opts.restartCooldownMs ?? 15_000;
  const now = opts.now ?? (() => Date.now());
  const log = opts.log ?? ((line: string) => console.warn(line));
  const spawnRenderer = opts.spawnRenderer;

  const states = new Map<string, {
    downSince: number | null;
    alertLogged: boolean;
    restarts: number;
    lastRestartAt: number | null;
    renderers: number;
  }>();
  for (const w of watched) {
    states.set(w, { downSince: null, alertLogged: false, restarts: 0, lastRestartAt: null, renderers: 0 });
  }

  /**
   * Evaluate current connected trusted renderers by world name (`Map<worldName, count>`).
   * Safe to call on every sweep interval; never throws.
   */
  function tick(renderersByWorld: Map<string, number> | Record<string, number>) {
    const t = now();
    const countOf = (w: string) => (renderersByWorld instanceof Map
      ? (renderersByWorld.get(w) ?? 0)
      : (renderersByWorld[w] ?? 0));

    for (const [w, s] of states) {
      const n = Math.max(0, countOf(w));
      s.renderers = n;
      if (n > 0) {
        if (s.downSince !== null) {
          log(`[renderer-watchdog] world "${w}" recovered (${n} renderer(s), down ${Math.round((t - s.downSince) / 1000)}s)`);
        }
        s.downSince = null;
        s.alertLogged = false;
        continue;
      }
      if (s.downSince === null) s.downSince = t;
      const downMs = t - s.downSince;
      if (spawnRenderer && (s.lastRestartAt === null || t - s.lastRestartAt >= restartCooldownMs)) {
        s.lastRestartAt = t;
        s.restarts++;
        try {
          void Promise.resolve(spawnRenderer(w)).catch((e) => {
            log(`[renderer-watchdog] restart spawn failed for "${w}": ${(e as Error)?.message ?? e}`);
          });
        } catch (e) {
          log(`[renderer-watchdog] restart spawn threw for "${w}": ${(e as Error)?.message ?? e}`);
        }
      }
      if (downMs >= alertAfterMs && !s.alertLogged) {
        s.alertLogged = true;
        log(`[renderer-watchdog] ALERT: world "${w}" has had no healthy renderer for ${Math.round(downMs / 1000)}s (restarts=${s.restarts})`);
      }
    }
  }

  function status() {
    const t = now();
    const worlds: Record<string, WatchdogWorldState> = {};
    const alerts: string[] = [];
    let totalRestarts = 0;
    for (const [w, s] of states) {
      const healthy = s.renderers > 0;
      const downMs = healthy || s.downSince === null ? 0 : Math.max(0, t - s.downSince);
      const alert = !healthy && downMs >= alertAfterMs;
      if (alert) alerts.push(w);
      totalRestarts += s.restarts;
      worlds[w] = {
        world: w,
        healthy,
        renderers: s.renderers,
        downSince: s.downSince,
        downMs,
        alert,
        restarts: s.restarts,
        lastRestartAt: s.lastRestartAt,
      };
    }
    return {
      ok: alerts.length === 0,
      watchedWorlds: watched,
      alerts,
      restarts: totalRestarts,
      worlds,
    };
  }

  return { tick, status };
}

export type RendererWatchdog = ReturnType<typeof createRendererWatchdog>;
export const rendererWatchdog = createRendererWatchdog({
  watchedWorlds: (process.env.RENDERER_WATCH_WORLDS ?? "commons").split(",").map((s) => s.trim()).filter(Boolean),
});

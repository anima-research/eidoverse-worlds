/**
 * Draw-on-demand renderer coverage watchdog & uptime tracker
 * (docs/design/LOCAL-INFERENCE-STACK.md §4 — Uptime Policy & Unreal Coexistence).
 *
 * Monitors standing renderer coverage for configured watched worlds (`RENDERER_WATCH_WORLDS`,
 * empty by default so servers without a standing renderer stay healthy) and raises an operator
 * alert once downtime crosses `alertAfterMs` (default 60 s).
 */

export interface WatchdogWorldState {
  world: string;
  healthy: boolean;
  renderers: number;
  downSince: number | null;
  downMs: number;
  alert: boolean;
}

export interface WatchdogOptions {
  watchedWorlds?: string[];
  alertAfterMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

export function createRendererWatchdog(opts: WatchdogOptions = {}) {
  const watched = [...new Set(opts.watchedWorlds ?? [])];
  const alertAfterMs = opts.alertAfterMs ?? 60_000;
  const now = opts.now ?? (() => Date.now());
  const log = opts.log ?? ((line: string) => console.warn(line));

  const states = new Map<string, { downSince: number | null; alertLogged: boolean; renderers: number }>();
  for (const w of watched) {
    states.set(w, { downSince: null, alertLogged: false, renderers: 0 });
  }

  /** Evaluate current connected trusted renderers by world name (`Map<worldName, count>`). Never throws. */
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
      if (downMs >= alertAfterMs && !s.alertLogged) {
        s.alertLogged = true;
        log(`[renderer-watchdog] ALERT: world "${w}" has had no healthy renderer for ${Math.round(downMs / 1000)}s`);
      }
    }
  }

  function status() {
    const t = now();
    const worlds: Record<string, WatchdogWorldState> = {};
    const alerts: string[] = [];
    for (const [w, s] of states) {
      const healthy = s.renderers > 0;
      const downMs = healthy || s.downSince === null ? 0 : Math.max(0, t - s.downSince);
      const alert = !healthy && downMs >= alertAfterMs;
      if (alert) alerts.push(w);
      worlds[w] = { world: w, healthy, renderers: s.renderers, downSince: s.downSince, downMs, alert };
    }
    return { ok: alerts.length === 0, watchedWorlds: watched, alerts, worlds };
  }

  return { tick, status };
}

export type RendererWatchdog = ReturnType<typeof createRendererWatchdog>;
export const rendererWatchdog = createRendererWatchdog({
  watchedWorlds: (process.env.RENDERER_WATCH_WORLDS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
});

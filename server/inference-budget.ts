/**
 * Local inference host budget ledger for vision capture modes (on-demand, per-wake, stream)
 * (docs/design/LOCAL-INFERENCE-STACK.md §2.3).
 *
 * Enforces hardware-vs-software stream admission, active stream caps, pixel-scaled frame-ms
 * accounting, server-floored per-wake coalescing, and per-stream FPS ceilings.
 */
import { clampVisionToBudget, DEFAULT_HOST_VISION_BUDGET } from "../shared/vision.js";

export type InferenceConsumer = "vision" | "voice" | "animation";

export interface HostBudgetConfig {
  /** True when GPU acceleration is available for vision/inference workers. */
  gpu: boolean;
  /** Operator opt-in allowing capped software-only streaming (false by default). */
  allowSoftwareStream: boolean;
  /** Aggregate render/inference wall-time budget normalized to ms/s over the rolling smoothing window. */
  frameBudgetMsPerSec: number;
  /** Hard per-frame dimension ceilings. */
  maxWidth: number;
  maxHeight: number;
  /** Hard per-stream fps ceiling. */
  maxStreamFps: number;
  /** Server-side minimum per-wake coalescing interval (ms); callers cannot request below this floor. */
  minPerWakeCoalesceMs: number;
  /** Maximum simultaneous active vision streams across all agents. */
  maxActiveStreams: number;
  /** Estimated render cost (ms) per 640x360 stream frame (scaled by pixel count for admission accounting). */
  estStreamFrameMs: number;
  /** Lease idle TTL (ms): unrefreshed stream leases auto-expire if a client vanishes. */
  streamLeaseTtlMs: number;
}

export interface StreamLease {
  key: string;
  agentId: string;
  world: string;
  width: number;
  height: number;
  fps: number;
  format: string;
  estMsPerSec: number;
  startedAt: number;
  lastSeenAt: number;
  lastFrameAt: number | null;
}

const MAX_TRACKED_AGENTS = 1024;
const MAX_WORK_SAMPLES = 4096;
const BASE_STREAM_PIXELS = 640 * 360;

const DEFAULT_CONFIG: HostBudgetConfig = {
  gpu: true,
  allowSoftwareStream: false,
  frameBudgetMsPerSec: 600,
  maxWidth: DEFAULT_HOST_VISION_BUDGET.maxWidth,
  maxHeight: DEFAULT_HOST_VISION_BUDGET.maxHeight,
  maxStreamFps: DEFAULT_HOST_VISION_BUDGET.maxStreamFps,
  minPerWakeCoalesceMs: 500,
  maxActiveStreams: 4,
  estStreamFrameMs: 40,
  streamLeaseTtlMs: 30_000,
};

export const streamLeaseKey = (world: string, agentId: string) => `${world}\0${agentId}`;

function capMapSize<K, V>(m: Map<K, V>, max: number) {
  while (m.size > max) {
    const first = m.keys().next().value;
    if (first === undefined) break;
    m.delete(first);
  }
}

export function createInferenceBudget(
  initial: Partial<HostBudgetConfig> = {},
  { now = () => performance.now(), workWindowMs = 5000 }: { now?: () => number; workWindowMs?: number } = {},
) {
  let cfg: HostBudgetConfig = { ...DEFAULT_CONFIG, ...initial };
  const streams = new Map<string, StreamLease>();
  const lastWakeByAgent = new Map<string, { at: number; until: number }>();
  const workSamples: { at: number; ms: number; consumer: InferenceConsumer }[] = [];

  const windowMs = Number.isFinite(workWindowMs) && workWindowMs >= 1000 ? workWindowMs : 5000;
  function pruneWork(t: number) {
    const cutoff = t - windowMs;
    while (workSamples.length && workSamples[0]!.at <= cutoff) workSamples.shift();
  }

  function pruneExpiredStreams(t = now()): StreamLease[] {
    const expired: StreamLease[] = [];
    for (const [k, s] of streams) {
      if (t - s.lastSeenAt > cfg.streamLeaseTtlMs) {
        streams.delete(k);
        expired.push(s);
      }
    }
    return expired;
  }

  /** Sum of sample overlaps with [t - windowMs, t], normalized to ms/s. */
  function frameMsUsedPerSec(t = now()): number {
    pruneWork(t);
    const cutoff = t - windowMs;
    let total = 0;
    for (const s of workSamples) {
      const start = Math.max(cutoff, s.at - s.ms);
      const end = Math.min(t, s.at);
      if (end > start) total += end - start;
    }
    return Math.round((total / (windowMs / 1000)) * 10) / 10;
  }

  function recordWorkMs(ms: number, consumer: InferenceConsumer = "vision"): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    const t = now();
    pruneWork(t);
    workSamples.push({ at: t, ms, consumer });
    if (workSamples.length > MAX_WORK_SAMPLES) {
      workSamples.splice(0, workSamples.length - MAX_WORK_SAMPLES);
    }
  }

  function reservedStreamMsPerSec(t = now()): number {
    pruneExpiredStreams(t);
    let total = 0;
    for (const s of streams.values()) total += s.estMsPerSec;
    return Math.round(total * 10) / 10;
  }

  function configure(patch: Partial<HostBudgetConfig>): HostBudgetConfig {
    cfg = { ...cfg, ...patch };
    return { ...cfg };
  }

  /** Effective vision ceilings combining host config with an optional specific renderer worker's caps. */
  function visionBudgetFor(workerCap?: { gpu?: boolean; maxWidth?: number; maxHeight?: number; maxFps?: number }) {
    const gpu = workerCap?.gpu !== undefined ? (cfg.gpu && workerCap.gpu) : cfg.gpu;
    const maxWidth = workerCap?.maxWidth ? Math.min(cfg.maxWidth, workerCap.maxWidth) : cfg.maxWidth;
    const maxHeight = workerCap?.maxHeight ? Math.min(cfg.maxHeight, workerCap.maxHeight) : cfg.maxHeight;
    const maxStreamFps = workerCap?.maxFps ? Math.min(cfg.maxStreamFps, workerCap.maxFps) : cfg.maxStreamFps;
    return {
      ...DEFAULT_HOST_VISION_BUDGET,
      gpu,
      allowSoftwareStream: cfg.allowSoftwareStream,
      maxWidth,
      maxHeight,
      maxStreamFps,
    };
  }

  /** Clamp a vision request against the shared host budget (and optional renderer capability). */
  function clampVision(
    req: { width: number; height: number; format: string; fps?: number; coalesceMs?: number },
    opts: { mode?: "on-demand" | "per-wake" | "stream"; workerCap?: { gpu?: boolean; maxWidth?: number; maxHeight?: number; maxFps?: number } } = {},
  ) {
    return clampVisionToBudget(req, visionBudgetFor(opts.workerCap), { mode: opts.mode ?? "on-demand" });
  }

  /** Admission control for `per-wake` mode (server-floored coalescing window + frame-ms headroom; §2.3). */
  function admitPerWake(
    agentKey: string,
    req: { width: number; height: number; format: string; coalesceMs?: number },
    workerCap?: { gpu?: boolean; maxWidth?: number; maxHeight?: number; maxFps?: number },
    opts: { minFloorMs?: number } = {},
  ): { ok: true; clamp: ReturnType<typeof clampVisionToBudget> } | { ok: false; code: "coalesced" | "busy"; reason: string } {
    const t = now();
    const cfgFloor = Math.max(0, Number.isFinite(cfg.minPerWakeCoalesceMs) ? cfg.minPerWakeCoalesceMs : 500);
    const callFloor = typeof opts.minFloorMs === "number" && Number.isFinite(opts.minFloorMs) && opts.minFloorMs > 0 ? opts.minFloorMs : 0;
    const minFloor = Math.max(cfgFloor, callFloor);
    const reqCoalesce = typeof req.coalesceMs === "number" && Number.isFinite(req.coalesceMs) && req.coalesceMs >= 0 ? req.coalesceMs : 2000;
    const coalesceMs = Math.max(minFloor, reqCoalesce);
    const prev = lastWakeByAgent.get(agentKey);
    if (prev && (t < prev.until || (coalesceMs > 0 && t - prev.at < coalesceMs))) {
      return { ok: false, code: "coalesced", reason: `per-wake frame coalesced within ${coalesceMs} ms window` };
    }
    const used = frameMsUsedPerSec(t) + reservedStreamMsPerSec(t);
    if (used >= cfg.frameBudgetMsPerSec) {
      return { ok: false, code: "busy", reason: `host GPU frame budget saturated (${used}/${cfg.frameBudgetMsPerSec} ms/s); falling back to on-demand` };
    }
    const clamp = clampVision(req, { mode: "per-wake", workerCap });
    if (!clamp.ok) return { ok: false, code: "busy", reason: clamp.reason };
    lastWakeByAgent.delete(agentKey);
    lastWakeByAgent.set(agentKey, { at: t, until: t + coalesceMs });
    capMapSize(lastWakeByAgent, MAX_TRACKED_AGENTS);
    return { ok: true, clamp };
  }

  /** Admission control for `stream` mode (GPU/software policy + active-stream cap + pixel-scaled frame-ms headroom). */
  function admitStream(
    agentId: string,
    world: string,
    req: { width: number; height: number; format: string; fps: number },
    workerCap?: { gpu?: boolean; maxWidth?: number; maxHeight?: number; maxFps?: number },
  ): { ok: true; lease: StreamLease; clamp: ReturnType<typeof clampVisionToBudget> } | { ok: false; reason: string } {
    const t = now();
    pruneExpiredStreams(t);
    const effBudget = visionBudgetFor(workerCap);
    const clamp = clampVisionToBudget(req, effBudget, { mode: "stream" });
    if (!clamp.ok || !clamp.delivered) {
      return { ok: false, reason: clamp.reason ?? "stream mode refused by host GPU budget" };
    }
    const key = streamLeaseKey(world, agentId);
    const existing = streams.get(key);
    const maxStreams = effBudget.gpu ? cfg.maxActiveStreams : (cfg.allowSoftwareStream ? Math.min(cfg.maxActiveStreams, 1) : 0);
    if (!existing && streams.size >= maxStreams) {
      return { ok: false, reason: `active stream limit reached (${streams.size}/${maxStreams})` };
    }
    const pixelRatio = Math.max(0.25, (clamp.delivered.width * clamp.delivered.height) / BASE_STREAM_PIXELS);
    const estMsPerSec = Math.round(clamp.delivered.fps * cfg.estStreamFrameMs * pixelRatio * 10) / 10;
    const projectedMs = reservedStreamMsPerSec(t) - (existing?.estMsPerSec ?? 0) + estMsPerSec;
    if (projectedMs > cfg.frameBudgetMsPerSec) {
      return { ok: false, reason: `stream would exceed host GPU frame budget (${projectedMs} > ${cfg.frameBudgetMsPerSec} ms/s)` };
    }
    const lease: StreamLease = {
      key,
      agentId,
      world,
      width: clamp.delivered.width,
      height: clamp.delivered.height,
      fps: clamp.delivered.fps,
      format: clamp.delivered.format,
      estMsPerSec,
      startedAt: existing?.startedAt ?? t,
      lastSeenAt: t,
      lastFrameAt: existing?.lastFrameAt ?? null,
    };
    streams.set(key, lease);
    return { ok: true, lease: { ...lease }, clamp };
  }

  /** Admit one stream frame against the active lease's FPS ceiling and host GPU budget. */
  function admitStreamFrame(
    world: string,
    agentId: string,
  ): { ok: true; lease: StreamLease } | { ok: false; code: "no-lease" | "rate" | "busy"; reason: string } {
    const t = now();
    pruneExpiredStreams(t);
    const s = streams.get(streamLeaseKey(world, agentId));
    if (!s) return { ok: false, code: "no-lease", reason: "stream mode requires an active stream lease via POST /inference/stream/start" };
    s.lastSeenAt = t;
    const minIntervalMs = Math.max(50, Math.floor((1000 / Math.max(0.1, s.fps)) * 0.85));
    if (s.lastFrameAt !== null && t - s.lastFrameAt < minIntervalMs) {
      return { ok: false, code: "rate", reason: `stream frame rate exceeds leased ${s.fps} fps ceiling` };
    }
    const used = frameMsUsedPerSec(t);
    if (used >= cfg.frameBudgetMsPerSec) {
      return { ok: false, code: "busy", reason: `host GPU frame budget saturated (${used}/${cfg.frameBudgetMsPerSec} ms/s); retry later` };
    }
    s.lastFrameAt = t;
    return { ok: true, lease: { ...s } };
  }

  function releaseStream(world: string, agentId: string): boolean {
    return streams.delete(streamLeaseKey(world, agentId));
  }

  function activeStreams(): StreamLease[] {
    pruneExpiredStreams();
    return [...streams.values()].map((s) => ({ ...s }));
  }

  function snapshot() {
    const t = now();
    pruneExpiredStreams(t);
    return {
      gpu: cfg.gpu,
      allowSoftwareStream: cfg.allowSoftwareStream,
      frameMsUsedPerSec: frameMsUsedPerSec(t),
      reservedStreamMsPerSec: reservedStreamMsPerSec(t),
      frameBudgetMsPerSec: cfg.frameBudgetMsPerSec,
      activeStreams: streams.size,
      maxActiveStreams: cfg.gpu ? cfg.maxActiveStreams : (cfg.allowSoftwareStream ? Math.min(cfg.maxActiveStreams, 1) : 0),
      maxWidth: cfg.maxWidth,
      maxHeight: cfg.maxHeight,
      maxStreamFps: cfg.maxStreamFps,
      minPerWakeCoalesceMs: cfg.minPerWakeCoalesceMs,
    };
  }

  return {
    configure,
    get config() { return { ...cfg }; },
    visionBudgetFor,
    clampVision,
    admitPerWake,
    admitStream,
    admitStreamFrame,
    releaseStream,
    pruneExpiredStreams,
    activeStreams,
    recordWorkMs,
    frameMsUsedPerSec,
    snapshot,
  };
}

export type InferenceBudget = ReturnType<typeof createInferenceBudget>;
export const inferenceBudget = createInferenceBudget();

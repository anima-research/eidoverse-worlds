/**
 * Shared 3-consumer local inference GPU budget ledger & priority scheduler
 * (docs/design/LOCAL-INFERENCE-STACK.md §2.3).
 *
 * Serves vision, voice (Slice 2), and animation (Slice 1c / Slice 3) through ONE shared
 * budget and priority queue with per-agent round-robin fairness so busy rooms cannot
 * stampede a shared renderer or starve interactive calls.
 */
import { clampVisionToBudget, DEFAULT_HOST_VISION_BUDGET } from "../shared/vision.js";

export type InferenceConsumer = "vision" | "voice" | "animation";
export type InferenceTier = "voice" | "vision:on-demand" | "vision:per-wake" | "vision:stream" | "animation";

/** Explicit priority order (lower number = higher priority; §2.3). */
export const TIER_PRIORITY: Record<InferenceTier, number> = {
  "voice": 1,
  "vision:on-demand": 2,
  "vision:per-wake": 3,
  "vision:stream": 4,
  "animation": 5,
};

export interface WorkerRegistration {
  id: string;
  kind: InferenceConsumer;
  engine: string;
  scene?: string;
  gpu: boolean;
  vramMb: number;
  maxWidth?: number;
  maxHeight?: number;
  maxFps?: number;
  drawOnDemand?: boolean;
  registeredAt: number;
}

export interface HostBudgetConfig {
  /** Shared fleet vs. resident's own desktop (§2.3). */
  deployment: "shared-fleet" | "resident-desktop";
  /** True when GPU acceleration is available for vision/inference workers. */
  gpu: boolean;
  /** Operator opt-in allowing capped software-only streaming (false by default). */
  allowSoftwareStream: boolean;
  /** Total VRAM budget reserved across loaded workers (MB). */
  vramMb: number;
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
  /** Max concurrent executing jobs on the scheduler (default 1 for single-GPU serialization). */
  maxConcurrentJobs: number;
  /** Maximum queued jobs before rejecting with saturated. */
  maxQueuedJobs: number;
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

export interface ScheduledJob<T> {
  consumer: InferenceConsumer;
  tier: InferenceTier;
  agentId: string;
  deadlineMs?: number;
  signal?: AbortSignal;
  run: () => Promise<T>;
}

const MAX_TRACKED_AGENTS = 1024;
const MAX_WORK_SAMPLES = 4096;
const BASE_STREAM_PIXELS = 640 * 360;

const DEFAULT_CONFIG: HostBudgetConfig = {
  deployment: "shared-fleet",
  gpu: true,
  allowSoftwareStream: false,
  vramMb: 4096,
  frameBudgetMsPerSec: 600,
  maxWidth: DEFAULT_HOST_VISION_BUDGET.maxWidth,
  maxHeight: DEFAULT_HOST_VISION_BUDGET.maxHeight,
  maxStreamFps: DEFAULT_HOST_VISION_BUDGET.maxStreamFps,
  minPerWakeCoalesceMs: 500,
  maxActiveStreams: 4,
  estStreamFrameMs: 40,
  streamLeaseTtlMs: 30_000,
  maxConcurrentJobs: 1,
  maxQueuedJobs: 64,
};

interface QueuedTask {
  consumer: InferenceConsumer;
  tier: InferenceTier;
  priority: number;
  agentId: string;
  enqueuedAt: number;
  deadlineAt: number;
  seq: number;
  signal?: AbortSignal;
  abortListener?: () => void;
  run: () => Promise<unknown>;
  resolve: (v: any) => void;
  reject: (e: unknown) => void;
}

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
  const workers = new Map<string, WorkerRegistration>();
  const streams = new Map<string, StreamLease>();
  const lastWakeByAgent = new Map<string, { at: number; until: number }>();
  const workSamples: { at: number; ms: number; consumer: InferenceConsumer }[] = [];

  // Priority scheduler state with per-agent round-robin fairness within each tier
  const queue: QueuedTask[] = [];
  const lastServedByTier = new Map<InferenceTier, Map<string, number>>();
  let running = 0;
  let nextSeq = 0;
  let serveClock = 0;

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

  /** Sum of sample overlaps with [t - windowMs, t], normalized to ms/s (intentional sum for shared GPU contention). */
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

  function reservedVramMb(): number {
    let total = 0;
    for (const w of workers.values()) total += w.vramMb;
    return total;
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

  /** Register a vision, voice, or animation worker against the shared VRAM budget. */
  function registerWorker(
    w: Omit<WorkerRegistration, "registeredAt">,
  ): { ok: true; worker: WorkerRegistration } | { ok: false; reason: string } {
    if (!Number.isFinite(w.vramMb) || w.vramMb < 0) {
      return { ok: false, reason: "worker vramMb must be a non-negative finite number" };
    }
    const existing = workers.get(w.id);
    const needed = reservedVramMb() - (existing?.vramMb ?? 0) + w.vramMb;
    if (needed > cfg.vramMb) {
      return { ok: false, reason: `VRAM budget exceeded (${needed} MB > ${cfg.vramMb} MB cap)` };
    }
    const rec: WorkerRegistration = { ...w, vramMb: w.vramMb, registeredAt: now() };
    workers.set(w.id, rec);
    return { ok: true, worker: rec };
  }

  function unregisterWorker(id: string): boolean {
    return workers.delete(id);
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
  ): { ok: true; clamp: ReturnType<typeof clampVisionToBudget> } | { ok: false; code: "coalesced" | "busy"; reason: string } {
    const t = now();
    const minFloor = Math.max(0, Number.isFinite(cfg.minPerWakeCoalesceMs) ? cfg.minPerWakeCoalesceMs : 500);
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

  function getStreamLease(world: string, agentId: string): StreamLease | null {
    const t = now();
    pruneExpiredStreams(t);
    const s = streams.get(streamLeaseKey(world, agentId));
    return s ? { ...s } : null;
  }

  function touchStreamLease(world: string, agentId: string): StreamLease | null {
    const t = now();
    pruneExpiredStreams(t);
    const s = streams.get(streamLeaseKey(world, agentId));
    if (!s) return null;
    s.lastSeenAt = t;
    return { ...s };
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

  function evictStaleQueued(t: number) {
    for (let i = queue.length - 1; i >= 0; i--) {
      const item = queue[i]!;
      if (item.signal?.aborted) {
        queue.splice(i, 1);
        cleanupAbort(item);
        item.reject(new Error("aborted"));
      } else if (t >= item.deadlineAt) {
        queue.splice(i, 1);
        cleanupAbort(item);
        item.reject(new Error("scheduler deadline exceeded"));
      }
    }
  }

  /** Pick the next queued job: strict priority tier first, then per-agent round-robin fairness within the tier. */
  function pickNextTask(): QueuedTask | null {
    const t = now();
    evictStaleQueued(t);
    if (!queue.length) return null;
    let bestIdx = 0;
    let best = queue[0]!;
    for (let i = 1; i < queue.length; i++) {
      const cand = queue[i]!;
      if (cand.priority < best.priority) {
        best = cand; bestIdx = i; continue;
      }
      if (cand.priority === best.priority) {
        const tierServed = lastServedByTier.get(cand.tier);
        const candLast = tierServed?.get(cand.agentId) ?? -1;
        const bestLast = tierServed?.get(best.agentId) ?? -1;
        if (candLast < bestLast || (candLast === bestLast && cand.seq < best.seq)) {
          best = cand; bestIdx = i;
        }
      }
    }
    queue.splice(bestIdx, 1);
    cleanupAbort(best);
    let tierMap = lastServedByTier.get(best.tier);
    if (!tierMap) { tierMap = new Map(); lastServedByTier.set(best.tier, tierMap); }
    tierMap.delete(best.agentId);
    tierMap.set(best.agentId, ++serveClock);
    capMapSize(tierMap, MAX_TRACKED_AGENTS);
    return best;
  }

  function cleanupAbort(task: QueuedTask) {
    if (task.signal && task.abortListener) {
      task.signal.removeEventListener("abort", task.abortListener);
    }
  }

  function pump() {
    while (running < cfg.maxConcurrentJobs) {
      const next = pickNextTask();
      if (!next) break;
      running++;
      const t0 = now();
      Promise.resolve()
        .then(() => next.run())
        .then(
          (val) => {
            recordWorkMs(now() - t0, next.consumer);
            running--;
            next.resolve(val);
            pump();
          },
          (err) => {
            recordWorkMs(now() - t0, next.consumer);
            running--;
            next.reject(err);
            pump();
          },
        );
    }
  }

  /** Submit work to the shared 3-consumer priority scheduler. */
  function schedule<T>(job: ScheduledJob<T>): Promise<T> {
    if (job.signal?.aborted) return Promise.reject(new Error("aborted"));
    const t = now();
    evictStaleQueued(t);
    if (queue.length >= cfg.maxQueuedJobs) return Promise.reject(new Error("inference scheduler queue full"));
    return new Promise<T>((resolve, reject) => {
      const task: QueuedTask = {
        consumer: job.consumer,
        tier: job.tier,
        priority: TIER_PRIORITY[job.tier],
        agentId: job.agentId,
        enqueuedAt: t,
        deadlineAt: job.deadlineMs != null ? t + Math.max(1, job.deadlineMs) : Infinity,
        seq: ++nextSeq,
        signal: job.signal,
        run: job.run,
        resolve,
        reject,
      };
      if (job.signal) {
        task.abortListener = () => {
          const idx = queue.indexOf(task);
          if (idx >= 0) {
            queue.splice(idx, 1);
            cleanupAbort(task);
            reject(new Error("aborted"));
          }
        };
        job.signal.addEventListener("abort", task.abortListener, { once: true });
      }
      queue.push(task);
      pump();
    });
  }

  function snapshot() {
    const t = now();
    pruneExpiredStreams(t);
    return {
      deployment: cfg.deployment,
      gpu: cfg.gpu,
      allowSoftwareStream: cfg.allowSoftwareStream,
      vramUsedMb: reservedVramMb(),
      vramMb: cfg.vramMb,
      frameMsUsedPerSec: frameMsUsedPerSec(t),
      reservedStreamMsPerSec: reservedStreamMsPerSec(t),
      frameBudgetMsPerSec: cfg.frameBudgetMsPerSec,
      activeStreams: streams.size,
      maxActiveStreams: cfg.gpu ? cfg.maxActiveStreams : (cfg.allowSoftwareStream ? Math.min(cfg.maxActiveStreams, 1) : 0),
      maxWidth: cfg.maxWidth,
      maxHeight: cfg.maxHeight,
      maxStreamFps: cfg.maxStreamFps,
      queuedJobs: queue.length,
      runningJobs: running,
      workers: [...workers.values()],
    };
  }

  return {
    configure,
    get config() { return { ...cfg }; },
    registerWorker,
    unregisterWorker,
    visionBudgetFor,
    clampVision,
    admitPerWake,
    admitStream,
    admitStreamFrame,
    getStreamLease,
    touchStreamLease,
    releaseStream,
    pruneExpiredStreams,
    activeStreams,
    recordWorkMs,
    frameMsUsedPerSec,
    schedule,
    snapshot,
  };
}

export type InferenceBudget = ReturnType<typeof createInferenceBudget>;
export const inferenceBudget = createInferenceBudget();

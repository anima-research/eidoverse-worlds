/**
 * MCPL door vision stream controller (docs/design/LOCAL-INFERENCE-STACK.md §2.1, §3.1, §3.4, §5 Slice 1c).
 *
 * Manages discrete low-rate MCPL frame streaming (0.1–15 fps JPEG/WebP) behind ONE session contract:
 *  - Calls `POST /inference/stream/start` on the world server to validate world-owner consent and
 *    GPU budget admission.
 *  - Pulls bounded non-overlapping frames at the admitted `fps` and delivers them via `onFrame`.
 *  - Automatically stops & calls `POST /inference/stream/stop` (releasing the GPU budget lease)
 *    on disconnect, leave, travel, idle, or mode change.
 */

export interface StreamStartConfig {
  httpBase: string;
  readHeaders: Record<string, string>;
  world: string;
  follow: string;
  width: number;
  height: number;
  format: "png" | "jpeg" | "webp";
  fps: number;
}

export interface StreamFrame {
  seq: number;
  data: string;
  mimeType: string;
  width: number;
  height: number;
  fps: number;
  clamped: boolean;
  clampReason: string | null;
}

export interface StreamLeaseInfo {
  world: string;
  width: number;
  height: number;
  format: string;
  fps: number;
  clamped?: boolean;
  clampReason?: string | null;
}

export class VisionStreamController {
  private active = false;
  private gen = 0;
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lease: StreamLeaseInfo | null = null;
  private cfg: StreamStartConfig | null = null;

  constructor(
    private readonly onFrame: (frame: StreamFrame) => void,
    private readonly onRefused?: (reason: string) => void,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get isStreaming(): boolean {
    return this.active;
  }

  async start(cfg: StreamStartConfig): Promise<{ ok: true; lease: StreamLeaseInfo } | { ok: false; reason: string }> {
    await this.stop();
    const myGen = ++this.gen;
    this.cfg = cfg;
    try {
      const r = await this.fetchImpl(`${cfg.httpBase}/inference/stream/start`, {
        method: "POST",
        headers: { ...cfg.readHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          world: cfg.world,
          follow: cfg.follow,
          width: cfg.width,
          height: cfg.height,
          format: cfg.format,
          fps: cfg.fps,
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (myGen !== this.gen) {
        // Superseded while /start was in flight: release the server lease so it doesn't leak.
        if (r.ok) {
          void this.fetchImpl(`${cfg.httpBase}/inference/stream/stop`, {
            method: "POST",
            headers: { ...cfg.readHeaders, "content-type": "application/json" },
            body: JSON.stringify({ world: cfg.world, follow: cfg.follow }),
            signal: AbortSignal.timeout(2500),
          }).catch(() => {});
        }
        return { ok: false, reason: "stream superseded" };
      }
      if (!r.ok) {
        const txt = (await r.text()).slice(0, 240).trim() || `HTTP ${r.status}`;
        this.onRefused?.(txt);
        return { ok: false, reason: txt };
      }
      const j = await r.json() as any;
      const leaseReasons = Array.isArray(j.clamp?.reasons) ? j.clamp.reasons.filter((s: unknown) => typeof s === "string" && s.trim()) : [];
      const lease: StreamLeaseInfo = {
        world: cfg.world,
        width: Number(j.lease?.width ?? cfg.width),
        height: Number(j.lease?.height ?? cfg.height),
        format: String(j.lease?.format ?? cfg.format),
        fps: Number(j.lease?.fps ?? cfg.fps),
        clamped: Boolean(j.clamp?.clamped),
        clampReason: leaseReasons.length ? leaseReasons.join(", ") : null,
      };
      this.lease = lease;
      this.active = true;
      this.seq = 0;
      this.scheduleNext(myGen, 0);
      return { ok: true, lease };
    } catch (e) {
      const reason = `stream start failed: ${(e as Error)?.message ?? e}`;
      this.onRefused?.(reason);
      return { ok: false, reason };
    }
  }

  private scheduleNext(myGen: number, delayMs: number) {
    if (!this.active || myGen !== this.gen) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.tick(myGen); }, Math.max(0, delayMs));
    this.timer.unref?.();
  }

  private async tick(myGen: number) {
    if (!this.active || myGen !== this.gen || !this.cfg || !this.lease) return;
    const t0 = Date.now();
    const { httpBase, readHeaders, world, follow } = this.cfg;
    const { width, height, format, fps } = this.lease;
    const intervalMs = Math.max(66, Math.round(1000 / Math.max(0.1, fps)));
    try {
      const reqBudget = Math.min(6000, Math.max(3500, intervalMs * 2));
      const qs = new URLSearchParams({
        world,
        follow,
        view: "first",
        renderer: "auto",
        width: String(width),
        height_px: String(height),
        format,
        mode: "stream",
        budget: String(reqBudget),
      });
      const r = await this.fetchImpl(`${httpBase}/screenshot?${qs.toString()}`, {
        headers: readHeaders,
        signal: AbortSignal.timeout(reqBudget + 500),
      });
      if (!this.active || myGen !== this.gen) return;
      if (r.status === 401 || r.status === 403 || r.status === 404) {
        // Permanent refusal (revoked auth, world owner disabled stream, or departed) -> stop immediately and notify
        const why = (await r.text()).slice(0, 200).trim() || `stream stopped (HTTP ${r.status})`;
        await this.stop();
        this.onRefused?.(why);
        return;
      }
      if (r.status === 503) {
        const why = (await r.text()).slice(0, 200).trim();
        if (/software-only|disabled|budget/i.test(why)) {
          await this.stop();
          this.onRefused?.(why || "stream refused by host budget");
          return;
        }
      }
      if (r.ok) {
        const data = Buffer.from(await r.arrayBuffer()).toString("base64");
        const ct = (r.headers.get("content-type") ?? `image/${format}`).split(";")[0]!.trim().toLowerCase();
        const mimeType = ct === "image/png" || ct === "image/webp" ? ct : "image/jpeg";
        const w = Number(r.headers.get("x-eidoverse-width") ?? width);
        const h = Number(r.headers.get("x-eidoverse-height") ?? height);
        const frameClamped = r.headers.get("x-eidoverse-clamped") === "1";
        const frameReason = r.headers.get("x-eidoverse-clamp-reason");
        const clamped = frameClamped || Boolean(this.lease.clamped);
        const clampReason = [this.lease.clampReason, frameReason].filter(Boolean).join("; ") || null;
        this.onFrame({
          seq: ++this.seq,
          data,
          mimeType,
          width: Number.isFinite(w) && w > 0 ? w : width,
          height: Number.isFinite(h) && h > 0 ? h : height,
          fps,
          clamped,
          clampReason,
        });
      }
    } catch {
      // Transient frame miss; keep lease alive until stopped or explicitly refused 403
    }
    if (!this.active || myGen !== this.gen) return;
    const elapsed = Date.now() - t0;
    this.scheduleNext(myGen, Math.max(0, intervalMs - elapsed));
  }

  async stop(): Promise<void> {
    this.gen++;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const wasActive = this.active;
    const prevCfg = this.cfg;
    this.active = false;
    this.lease = null;
    this.cfg = null;
    if (wasActive && prevCfg) {
      try {
        await this.fetchImpl(`${prevCfg.httpBase}/inference/stream/stop`, {
          method: "POST",
          headers: { ...prevCfg.readHeaders, "content-type": "application/json" },
          body: JSON.stringify({ world: prevCfg.world, follow: prevCfg.follow }),
          signal: AbortSignal.timeout(2500),
        });
      } catch {
        // Best-effort cleanup; world server also releases stream lease on disconnect
      }
    }
  }
}

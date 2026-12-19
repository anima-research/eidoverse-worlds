/**
 * Pluggable real-time animation worker interface (`targets + audio in → 15 Hz pose.xr out`)
 * and minimal Slice 1c IK + easing backend (docs/design/LOCAL-INFERENCE-STACK.md §5).
 *
 * Emits existing `pose.xr` wire packets (`{ h: [4], l: [7], r: [7], c: [4] }`, validated by
 * `server/posecheck.ts` and smoothed client-side by `blendXR` in `client/lib/player/remotes.js`)
 * with zero new wire schema. A future Slice 3 local neural co-speech gesture / motion backend
 * plugs behind the exact same `AnimationWorker` interface.
 *
 * Parity rule (§5): continuous drawn `pose.xr` hands behave identically to human VR headset hands;
 * semantic touch/contact still goes through consent-gated `pose.reach`.
 */
import { qFromYaw, qConj, qMul, qNorm, qRotate } from "../shared/rot.js";

export type PoseXr = {
  h: [number, number, number, number];
  l: [number, number, number, number, number, number, number];
  r: [number, number, number, number, number, number, number];
  c: [number, number, number, number];
};

export type DirectorTarget =
  | { kind: "look_at"; worldPos: readonly [number, number, number] }
  | { kind: "reach"; hand: "left" | "right"; worldPos: readonly [number, number, number]; curl?: readonly [number, number] }
  | { kind: "gesture"; name: "wave" | "point" | "open_hands" | "nod" | "rest"; hand?: "left" | "right"; durMs?: number }
  | { kind: "clear" };

export interface BodyFrame {
  pos: readonly [number, number, number];
  yaw: number;
  scale?: number;
}

/** Pluggable animation worker interface shared by Slice 1c (IK + easing) and Slice 3 (neural). */
export interface AnimationWorker {
  readonly backend: string;
  setDirectorTarget(target: DirectorTarget): void;
  feedAudioRms(rms: number): void;
  step(body: BodyFrame, dtSec: number): PoseXr;
  reset(): void;
}

const MAX_HEAD_YAW = (65 * Math.PI) / 180;
const MAX_HEAD_PITCH = (35 * Math.PI) / 180;
const MAX_ARM_REACH_M = 0.78;
const SHOULDER_Y = 1.38;
const SHOULDER_HALF_X = 0.19;
const HEAD_Y = 1.58;
const REST_LEFT: [number, number, number] = [0.24, 0.94, 0.14];
const REST_RIGHT: [number, number, number] = [-0.24, 0.94, 0.14];
const ID_Q: [number, number, number, number] = [0, 0, 0, 1];

const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo);
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const fin3 = (p: unknown): p is readonly [number, number, number] =>
  Array.isArray(p) && p.length === 3 && p.every((n) => typeof n === "number" && Number.isFinite(n));

function qFromPitchYaw(pitch: number, yaw: number): [number, number, number, number] {
  const hy = yaw / 2, hp = pitch / 2;
  const qYaw: [number, number, number, number] = [0, Math.sin(hy), 0, Math.cos(hy)];
  const qPitch: [number, number, number, number] = [Math.sin(hp), 0, 0, Math.cos(hp)];
  return (qNorm(qMul(qYaw, qPitch)) ?? ID_Q) as [number, number, number, number];
}

function slerpApprox(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
  k: number,
): [number, number, number, number] {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const sign = dot < 0 ? -1 : 1;
  const out: [number, number, number, number] = [
    lerp(a[0], b[0] * sign, k),
    lerp(a[1], b[1] * sign, k),
    lerp(a[2], b[2] * sign, k),
    lerp(a[3], b[3] * sign, k),
  ];
  return (qNorm(out) ?? ID_Q) as [number, number, number, number];
}

function worldToRootLocal(body: BodyFrame, worldPos: readonly [number, number, number]): [number, number, number] | null {
  if (!fin3(body?.pos) || !fin3(worldPos)) return null;
  const dx = worldPos[0] - body.pos[0];
  const dy = worldPos[1] - body.pos[1];
  const dz = worldPos[2] - body.pos[2];
  const invFacing = qConj(qFromYaw(Number.isFinite(body.yaw) ? body.yaw : 0));
  const loc = qRotate(invFacing, [dx, dy, dz]);
  const s = Number.isFinite(body.scale) && (body.scale as number) > 0.1 ? (body.scale as number) : 1;
  return [loc[0] / s, loc[1] / s, loc[2] / s];
}

function clampHandEnvelope(side: "left" | "right", p: readonly [number, number, number] | null): [number, number, number] {
  const fallback = side === "left" ? REST_LEFT : REST_RIGHT;
  if (!fin3(p)) return [...fallback];
  const sx = side === "left" ? SHOULDER_HALF_X : -SHOULDER_HALF_X;
  const dx = p[0] - sx, dy = p[1] - SHOULDER_Y, dz = p[2];
  const len = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(len)) return [...fallback];
  if (len <= MAX_ARM_REACH_M || !(len > 1e-6)) return [p[0], p[1], p[2]];
  const k = MAX_ARM_REACH_M / len;
  return [sx + dx * k, SHOULDER_Y + dy * k, dz * k];
}

/** Minimal Slice 1c animation worker: damped IK + easing + audio-rhythm hand beat → 15 Hz `pose.xr`. */
export class IkEasingAnimWorker implements AnimationWorker {
  readonly backend = "ik-easing";
  private lookTarget: [number, number, number] | null = null;
  private leftTarget: [number, number, number] | null = null;
  private rightTarget: [number, number, number] | null = null;
  private leftCurl: [number, number] = [0.15, 0.15];
  private rightCurl: [number, number] = [0.15, 0.15];
  private gesture: { name: "wave" | "point" | "open_hands" | "nod"; hand: "left" | "right"; t: number; dur: number } | null = null;
  private audioRms = 0;
  private clockSec = 0;

  private curH: [number, number, number, number] = [...ID_Q];
  private curL: [number, number, number] = [...REST_LEFT];
  private curR: [number, number, number] = [...REST_RIGHT];
  private curC: [number, number, number, number] = [0.15, 0.15, 0.15, 0.15];

  setDirectorTarget(target: DirectorTarget): void {
    if (target.kind === "clear") {
      this.lookTarget = null;
      this.leftTarget = null;
      this.rightTarget = null;
      this.gesture = null;
      this.leftCurl = [0.15, 0.15];
      this.rightCurl = [0.15, 0.15];
      return;
    }
    if (target.kind === "look_at") {
      if (fin3(target.worldPos)) {
        this.lookTarget = [target.worldPos[0], target.worldPos[1], target.worldPos[2]];
      }
      return;
    }
    if (target.kind === "reach") {
      if (!fin3(target.worldPos)) return;
      const p: [number, number, number] = [target.worldPos[0], target.worldPos[1], target.worldPos[2]];
      const curl: [number, number] = Array.isArray(target.curl) && target.curl.length === 2
        && Number.isFinite(target.curl[0]) && Number.isFinite(target.curl[1])
        ? [clamp(target.curl[0], 0, 1), clamp(target.curl[1], 0, 1)]
        : [0.1, 0.15];
      if (target.hand === "left") { this.leftTarget = p; this.leftCurl = curl; }
      else { this.rightTarget = p; this.rightCurl = curl; }
      return;
    }
    if (target.kind === "gesture") {
      if (target.name === "rest") {
        this.gesture = null;
        this.leftTarget = null;
        this.rightTarget = null;
        return;
      }
      this.gesture = {
        name: target.name,
        hand: target.hand ?? "right",
        t: 0,
        dur: clamp((target.durMs ?? 1600) / 1000, 0.3, 6.0),
      };
    }
  }

  feedAudioRms(rms: number): void {
    if (!Number.isFinite(rms)) return;
    this.audioRms = clamp(rms, 0, 1);
  }

  step(body: BodyFrame, dtSec: number): PoseXr {
    const dt = clamp(Number.isFinite(dtSec) ? dtSec : 1 / 15, 0.001, 0.25);
    this.clockSec += dt;
    const ease = 1 - Math.exp(-10 * dt);

    // 1) Head orientation (look_at + subtle audio nod + nod gesture)
    let yaw = 0, pitch = 0;
    if (this.lookTarget) {
      const loc = worldToRootLocal(body, this.lookTarget);
      if (loc) {
        const dy = loc[1] - HEAD_Y;
        const horiz = Math.hypot(loc[0], loc[2]);
        yaw = clamp(Math.atan2(loc[0], Math.max(0.05, loc[2])), -MAX_HEAD_YAW, MAX_HEAD_YAW);
        pitch = clamp(-Math.atan2(dy, Math.max(0.1, horiz)), -MAX_HEAD_PITCH, MAX_HEAD_PITCH);
      }
    }
    if (this.gesture?.name === "nod") {
      pitch = clamp(pitch + Math.sin(this.gesture.t * Math.PI * 3.5) * 0.22, -MAX_HEAD_PITCH, MAX_HEAD_PITCH);
    } else if (this.audioRms > 0.05) {
      pitch = clamp(pitch + Math.sin(this.clockSec * 5.2) * 0.05 * this.audioRms, -MAX_HEAD_PITCH, MAX_HEAD_PITCH);
    }
    const desiredH = qFromPitchYaw(pitch, yaw);
    this.curH = slerpApprox(this.curH, desiredH, ease);

    // 2) Hands: rest + audio beat -> explicit reach -> active gesture overlay
    const beat = this.audioRms > 0.05 ? Math.sin(this.clockSec * 6.0) * 0.06 * this.audioRms : 0;
    let desL: [number, number, number] = [REST_LEFT[0], REST_LEFT[1] + beat, REST_LEFT[2] + Math.abs(beat) * 0.8];
    let desR: [number, number, number] = [REST_RIGHT[0], REST_RIGHT[1] - beat, REST_RIGHT[2] + Math.abs(beat) * 0.8];
    let desC: [number, number, number, number] = [this.leftCurl[0], this.leftCurl[1], this.rightCurl[0], this.rightCurl[1]];

    if (this.leftTarget) desL = clampHandEnvelope("left", worldToRootLocal(body, this.leftTarget));
    if (this.rightTarget) desR = clampHandEnvelope("right", worldToRootLocal(body, this.rightTarget));

    if (this.gesture) {
      this.gesture.t += dt;
      const g = this.gesture;
      const env = Math.sin(Math.min(1, g.t / g.dur) * Math.PI);
      if (g.name === "wave") {
        const osc = Math.sin(g.t * 10) * 0.12 * env;
        const p: [number, number, number] = [g.hand === "left" ? 0.34 + osc : -0.34 + osc, 1.62, 0.32];
        if (g.hand === "left") { desL = clampHandEnvelope("left", p); desC[0] = 0; desC[1] = 0; }
        else { desR = clampHandEnvelope("right", p); desC[2] = 0; desC[3] = 0; }
      } else if (g.name === "point") {
        const p: [number, number, number] = [g.hand === "left" ? 0.22 : -0.22, 1.38, 0.62];
        if (g.hand === "left") { desL = clampHandEnvelope("left", p); desC[0] = 0; desC[1] = 0.9; }
        else { desR = clampHandEnvelope("right", p); desC[2] = 0; desC[3] = 0.9; }
      } else if (g.name === "open_hands") {
        desL = clampHandEnvelope("left", [0.36, 1.16 + 0.05 * env, 0.38]);
        desR = clampHandEnvelope("right", [-0.36, 1.16 + 0.05 * env, 0.38]);
        desC = [0.05, 0.05, 0.05, 0.05];
      }
      if (g.t >= g.dur) this.gesture = null;
    }

    for (let i = 0; i < 3; i++) {
      this.curL[i] = lerp(this.curL[i]!, desL[i]!, ease);
      this.curR[i] = lerp(this.curR[i]!, desR[i]!, ease);
    }
    for (let i = 0; i < 4; i++) {
      this.curC[i] = clamp(lerp(this.curC[i]!, desC[i]!, ease), 0, 1);
    }

    const r4 = (n: number) => Math.round(n * 10000) / 10000;
    return {
      h: [r4(this.curH[0]), r4(this.curH[1]), r4(this.curH[2]), r4(this.curH[3])],
      l: [r4(this.curL[0]), r4(this.curL[1]), r4(this.curL[2]), 0, 0, 0, 1],
      r: [r4(this.curR[0]), r4(this.curR[1]), r4(this.curR[2]), 0, 0, 0, 1],
      c: [r4(this.curC[0]), r4(this.curC[1]), r4(this.curC[2]), r4(this.curC[3])],
    };
  }

  reset(): void {
    this.setDirectorTarget({ kind: "clear" });
    this.audioRms = 0;
    this.clockSec = 0;
    this.curH = [...ID_Q];
    this.curL = [...REST_LEFT];
    this.curR = [...REST_RIGHT];
    this.curC = [0.15, 0.15, 0.15, 0.15];
  }
}

/** Run an AnimationWorker at `hz` (default 15 Hz), optionally scheduling each tick in Tier 5 of `InferenceBudget`. */
export function createAnimLoop(
  worker: AnimationWorker,
  opts: {
    hz?: number;
    agentId: string;
    getBody: () => BodyFrame;
    onPoseXr: (xr: PoseXr) => void;
    schedule?: <T>(job: { consumer: "animation"; tier: "animation"; agentId: string; run: () => Promise<T> }) => Promise<T>;
  },
) {
  const hz = clamp(opts.hz ?? 15, 1, 30);
  const intervalMs = Math.round(1000 / hz);
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  let inFlight = false;
  let lastAt = performance.now();

  const tick = () => {
    if (!running || inFlight) return;
    inFlight = true;
    const now = performance.now();
    const dt = Math.max(0.001, (now - lastAt) / 1000);
    lastAt = now;
    const run = async () => {
      const xr = worker.step(opts.getBody(), dt);
      opts.onPoseXr(xr);
    };
    const p = opts.schedule
      ? opts.schedule({ consumer: "animation", tier: "animation", agentId: opts.agentId, run })
      : run();
    void p.catch(() => {}).finally(() => { inFlight = false; });
  };

  return {
    start() {
      if (running) return;
      running = true;
      lastAt = performance.now();
      timer = setInterval(tick, intervalMs);
      timer.unref?.();
    },
    stop() {
      running = false;
      if (timer) { clearInterval(timer); timer = null; }
    },
    get isRunning() { return running; },
  };
}

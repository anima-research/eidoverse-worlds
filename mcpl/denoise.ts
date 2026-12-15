export type GateEvent = { kind: "arrive" | "leave" | "act"; who: string; text?: string; reason?: string; ts: number };

const env = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) ? v : d;
};

export const GATE_DEFAULTS = {
  /** an arrive is held this long — a leave inside the window collapses both (brief visit / smoke test) */
  arriveHoldMs: env("EW_ARRIVE_HOLD_SEC", 12) * 1000,
  /** a leave is held this long — an arrive inside the window collapses both (reconnect flap) */
  leaveHoldMs: env("EW_LEAVE_HOLD_SEC", 45) * 1000,
  /** per-identity presence charge decays with this time constant */
  presenceTauMs: env("EW_PRESENCE_TAU_SEC", 600) * 1000,
  /** decayed charge at/above this → further arrive/leave narration from that identity drops */
  presenceLimit: 1.5,
  /** the same act by the same identity repeats silently within this window */
  actRefractoryMs: env("EW_ACT_REFRACT_SEC", 180) * 1000,
};

/** A non-locomotion stint shorter than this (a jump, a stumble) does not earn
 *  a "gets up" — the start already told the story. Read by agent-senses.ts. */
export const SHORT_STINT_MS = env("EW_STINT_MIN_SEC", 5) * 1000;

/** Approach refractory per identity. agent-senses.ts also requires re-arming: the
 *  person must go beyond REARM_RADIUS before another crossing counts. */
export const APPROACH_REFRACT_MS = env("EW_APPROACH_REFRACT_SEC", 600) * 1000;
export const APPROACH_RADIUS = 2.5;
export const REARM_RADIUS = 6;

/** DWELL: an approach means "came within arm's reach and lingered", so a
 *  straight pass-through never counts. The inward crossing only opens a pending
 *  approach; it is delivered once the person has been still (under
 *  APPROACH_STILL_MPS, so a slow drift counts) inside the radius this long, or
 *  inside it at all for APPROACH_MAX_WAIT_MS (pacing included), and cancelled
 *  if they leave the radius first. */
export const APPROACH_DWELL_MS = env("EW_APPROACH_DWELL_SEC", 2.5) * 1000;
/** Below this observed ground speed (m/s) a body counts as STILL. Measured
 *  from observed positions, never the sender-controlled pose `speed` field.
 *  Walking is ~1.4 m/s. */
export const APPROACH_STILL_MPS = (() => {
  const v = env("EW_APPROACH_STILL_MPS", 0.35);
  if (v > 0) return v;
  console.warn(`[denoise] EW_APPROACH_STILL_MPS=${v} rejected (must be > 0); using 0.35`);
  return 0.35;
})();
export const APPROACH_SAFE_WAIT_MS = Math.ceil(((2 * APPROACH_RADIUS) / APPROACH_STILL_MPS) * 1000);
export const APPROACH_MAX_WAIT_MS = (() => {
  const v = env("EW_APPROACH_MAX_WAIT_SEC", 20) * 1000;
  if (v >= APPROACH_SAFE_WAIT_MS) return v;
  console.warn(`[denoise] EW_APPROACH_MAX_WAIT_SEC=${v / 1000}s would let a straight pass-through be announced as an approach; clamped to ${APPROACH_SAFE_WAIT_MS / 1000}s (2·APPROACH_RADIUS / APPROACH_STILL_MPS)`);
  return APPROACH_SAFE_WAIT_MS;
})();

/** ACTIVITY PULSE defaults: a digest of what happened within the radius,
 *  emitted at most once per window and only when something happened (for
 *  "activity"-tag wake gates). Per-agent tuning: WorldAgent.setActivity. */
export const ACTIVITY_RADIUS_M = env("EW_ACTIVITY_RADIUS_M", 30);
export const ACTIVITY_PULSE_MS = env("EW_ACTIVITY_PULSE_SEC", 30) * 1000;
/** An unchanged ambient digest repeats no more often than this. Discrete
 *  events (speech, arrivals, builds) always pulse. */
export const ACTIVITY_REFRESH_MS = env("EW_ACTIVITY_REFRESH_SEC", 600) * 1000;
/** Metres of accumulated travel inside a window before someone counts as
 *  "moving about" — displacement, not a speed flag, so idle jitter and a
 *  body parked mid-walk-cycle never qualify. */
export const MOVER_MIN_M = env("EW_MOVER_MIN_M", 1.0);

type IdState = {
  pending: { kind: "arrive" | "leave"; ts: number; reason?: string; timer: ReturnType<typeof setTimeout> } | null;
  charge: number;
  chargedAt: number;
  lastAct: Map<string, number>;
};

export class NoiseGate {
  private ids = new Map<string, IdState>();
  private opts: typeof GATE_DEFAULTS;
  stats = { flapsCollapsed: 0, presenceDropped: 0, actsDropped: 0 };

  constructor(
    private emit: (ev: GateEvent) => void,
    opts: Partial<typeof GATE_DEFAULTS> = {},
  ) {
    this.opts = { ...GATE_DEFAULTS, ...opts };
  }

  private state(id: string): IdState {
    let s = this.ids.get(id);
    if (!s) { s = { pending: null, charge: 0, chargedAt: 0, lastAct: new Map() }; this.ids.set(id, s); }
    return s;
  }

  private decayed(s: IdState, now: number): number {
    if (s.charge > 0 && s.chargedAt > 0) {
      s.charge *= Math.exp(-(now - s.chargedAt) / this.opts.presenceTauMs);
    }
    s.chargedAt = now;
    return s.charge;
  }

  /** An arrive or leave for an identity. Held; the opposite event inside the
   *  hold window annihilates the pair. */
  presence(id: string, kind: "arrive" | "leave", ts = Date.now(), reason?: string) {
    const s = this.state(id);
    if (s.pending) {
      if (s.pending.kind !== kind) {
        clearTimeout(s.pending.timer);
        s.pending = null;
        this.stats.flapsCollapsed++;
        this.decayed(s, ts);
        s.charge += 0.1;
        return;
      }
      return;
    }
    const hold = kind === "arrive" ? this.opts.arriveHoldMs : this.opts.leaveHoldMs;
    const timer = setTimeout(() => {
      s.pending = null;
      const charge = this.decayed(s, Date.now());
      if (charge >= this.opts.presenceLimit) {
        this.stats.presenceDropped++;
        s.charge += 0.4;
        return;
      }
      s.charge += 1;
      this.emit({ kind, who: id, ts, ...(reason ? { reason } : {}) });
    }, hold);
    s.pending = { kind, ts, ...(reason ? { reason } : {}), timer };
  }

  /** An embodied act (gesture, posture start, pose strike…). `key` names the
   *  act class for the refractory — same key from the same identity repeats
   *  silently within the window. */
  act(id: string, key: string, text: string, ts = Date.now()) {
    const s = this.state(id);
    const last = s.lastAct.get(key) ?? 0;
    if (ts - last < this.opts.actRefractoryMs) {
      this.stats.actsDropped++;
      return;
    }
    s.lastAct.set(key, ts);
    this.emit({ kind: "act", who: id, text, ts });
  }

  /** Cancel all held narration (session ending). */
  dispose() {
    for (const s of this.ids.values()) {
      if (s.pending) { clearTimeout(s.pending.timer); s.pending = null; }
    }
  }
}

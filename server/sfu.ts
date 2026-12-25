import { RTCPeerConnection, MediaStreamTrack, MediaStream, RTCRtpCodecParameters, useAudioLevelIndication, RTP_EXTENSION_URI } from "werift";
import type { RtpPacket } from "werift";
import { SFU_MAX_AUDIBLE } from "./config.ts";
import { transportErrorsSwallowed } from "./sfu-guard.ts";

const AUDIO_CODEC = new RTCRtpCodecParameters({
  mimeType: "audio/opus", clockRate: 48000, channels: 2, payloadType: 111,
});
const AUDIO_LEVEL_URI = RTP_EXTENSION_URI.audioLevelIndication;

/** Per-listener ranking for a speaker (higher gain, then larger effectiveRadius, then smaller distSq). */
export interface VoiceRank {
  audible?: boolean;
  gain: number;
  effectiveRadius: number;
  distSq: number | null;
}

export interface SfuLeg {
  /** (id, surface, gen): a leg belongs to ONE generation; a takeover retires it rather than mutating it. */
  id: string;
  gen: number;
  pc: RTCPeerConnection;
  /** this leg's inbound mic, once the browser publishes it */
  ingress: MediaStreamTrack | null;
  /** Serializes renegotiation: two concurrent createOffer/setLocalDescription on one pc is SDP glare, and a lost offer
   *  can leave a route live in our map and invisible to the browser (silent). A queue removes the class. */
  negotiating: Promise<void>;
  /** speakerId → the route THIS leg hears that speaker on. `negotiated` is separate from existence: until its offer
   *  succeeds the browser has no receiver for the track (conflated, a silent route reads healthy in `diag`). */
  outbound: Map<string, { track: MediaStreamTrack; negotiated: boolean }>;
  /** packets received from this leg's mic (diagnostics + the fail-closed proof) */
  rxPackets: number;
  closed: boolean;
}

export class Sfu {
  private legs = new Map<string, SfuLeg>();
  private consent = new Map<string, Map<string, boolean>>();
  private muted = new Set<string>();
  private deafened = new Set<string>();
  private forwarded = 0;

  /** Legs with tracks added but not yet offered. COALESCED: werift adds a transceiver per exchange, so one exchange per
   *  route inflates the SDP and double-delivers; three routes need ONE exchange. */
  private dirty = new Set<string>();

  constructor(private opts: {
    onNegotiationNeeded?: (legId: string) => void;
    onCapChange?: (legId: string, extra: number, cap: number) => void;
  } = {}) {}

  private pos = new Map<string, { x: number; y: number; z: number; at: number }>();
  /** Packets suppressed because nobody could have heard them. Diagnostic only. */
  gated = 0;
  /** Packets suppressed by the per-listener speaker cap. Diagnostic only. */
  capped = 0;
  private slots = new Map<string, Map<string, number>>();
  private cappedSpeakers = new Map<string, Map<string, number>>();
  private rejectedUntil = new Map<string, Map<string, number>>();
  private lastExtra = new Map<string, number>();
  private capTimer: ReturnType<typeof setInterval> | null = null;
  private speechGate: ((listenerId: string, speakerId: string) => boolean) | null = null;
  private voiceRank: ((listenerId: string, speakerId: string, updateHysteresis?: boolean) => VoiceRank | null) | null = null;

  /** Attach the world's authoritative speech gate (#67). When set, replaces the standalone client-reported position gate. */
  setSpeechGate(
    gate: ((listenerId: string, speakerId: string) => boolean) | null,
    rankOf: ((listenerId: string, speakerId: string, updateHysteresis?: boolean) => VoiceRank | null) | null = null,
  ) {
    this.speechGate = gate;
    this.voiceRank = rankOf;
  }

  private static readonly ENTER_M = 20;
  private static readonly HYSTERESIS = 1.10;
  private static readonly POS_STALE_MS = 5000;
  private static readonly CAP_TTL_MS = 1500;
  private static readonly REJECT_COOLDOWN_MS = 200;
  /** RFC 6464 audio level is -dBov (0 = loudest, 127 = digital silence); <= 55 (-55 dBov) counts as active speech. */
  private static readonly SILENCE_DBOV = 55;
  private static readonly GAIN_EPS = 1e-4;

  /** Cap on simultaneous speakers per listener (Basis's BasisAudioCapJob): forty people in one plaza all pass the
   *  distance gate, so without it the worst case is N². Not hard: a speaker with no position can't be ranked and is
   *  admitted past it (withinCap). Defaults to SFU_MAX_AUDIBLE (10); 0 disables it. */
  maxAudiblePerListener = SFU_MAX_AUDIBLE;
  private static readonly STICKINESS = 0.8;
  private inRange = new Map<string, Map<string, boolean>>();

  /** Tell the SFU where a participant is. OPTIONAL: a world that never calls this never gates. */
  setPosition(legId: string, x: number, y: number, z: number, now = Date.now()) {
    this.pos.set(legId, { x, y, z, at: now });
    this.rejectedUntil.delete(legId);
    for (const row of this.rejectedUntil.values()) row.delete(legId);
  }

  private inEarshot(listenerId: string, speakerId: string, now = Date.now()): boolean {
    if (this.speechGate) return this.speechGate(listenerId, speakerId);
    const a = this.pos.get(listenerId), b = this.pos.get(speakerId);
    if (!a || !b) return true;
    if (now - a.at > Sfu.POS_STALE_MS || now - b.at > Sfu.POS_STALE_MS) return true;
    const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    const enter = Sfu.ENTER_M * Sfu.ENTER_M;
    const exit = enter * Sfu.HYSTERESIS * Sfu.HYSTERESIS;
    let row = this.inRange.get(listenerId);
    const was = row?.get(speakerId) === true;
    const nowIn = was ? d2 < exit : d2 < enter;
    if (nowIn !== was) {
      if (!row) { row = new Map(); this.inRange.set(listenerId, row); }
      row.set(speakerId, nowIn);
    }
    return nowIn;
  }

  /** Number of active audible speakers currently trimmed by the per-listener cap ("+N nearby"). */
  extraNearby(listenerId: string, now = Date.now()): number {
    if (this.maxAudiblePerListener <= 0) return 0;
    const row = this.cappedSpeakers.get(listenerId);
    if (!row || !row.size) return 0;
    for (const [id, at] of row) if (now - at > Sfu.CAP_TTL_MS) row.delete(id);
    return row.size;
  }

  private notifyCap(listenerId: string, now = Date.now()) {
    const extra = this.extraNearby(listenerId, now);
    const prev = this.lastExtra.get(listenerId) ?? 0;
    if (extra === prev) return;
    if (extra > 0) this.lastExtra.set(listenerId, extra);
    else this.lastExtra.delete(listenerId);
    if (this.lastExtra.size > 0 && !this.capTimer) {
      this.capTimer = setInterval(() => {
        const t = Date.now();
        for (const id of [...this.lastExtra.keys()]) this.notifyCap(id, t);
      }, 1000);
      this.capTimer.unref?.();
    } else if (this.lastExtra.size === 0 && this.capTimer) {
      clearInterval(this.capTimer);
      this.capTimer = null;
    }
    try { this.opts.onCapChange?.(listenerId, extra, this.maxAudiblePerListener); } catch {}
  }

  private markCapped(listenerId: string, speakerId: string, at: number, now: number) {
    let row = this.cappedSpeakers.get(listenerId);
    if (!row) { row = new Map(); this.cappedSpeakers.set(listenerId, row); }
    row.set(speakerId, at);
    this.notifyCap(listenerId, now);
  }

  private clearCapped(listenerId: string, speakerId: string, now = Date.now()) {
    const row = this.cappedSpeakers.get(listenerId);
    if (row?.delete(speakerId)) this.notifyCap(listenerId, now);
  }

  /** True when the RTP packet carries speech; absent RFC 6464 header fails open (counts as speech). */
  private static isSpeechPacket(extensions?: Record<string, unknown>): boolean {
    const ext = extensions?.[AUDIO_LEVEL_URI] as { level?: unknown } | undefined;
    if (!ext || typeof ext.level !== "number") return true;
    return ext.level <= Sfu.SILENCE_DBOV;
  }

  private static isWorseRank(candidate: VoiceRank, currentWorst: VoiceRank): boolean {
    if (Math.abs(candidate.gain - currentWorst.gain) >= Sfu.GAIN_EPS) {
      return candidate.gain < currentWorst.gain;
    }
    if (candidate.effectiveRadius !== currentWorst.effectiveRadius) {
      return candidate.effectiveRadius < currentWorst.effectiveRadius;
    }
    return (candidate.distSq ?? Infinity) > (currentWorst.distSq ?? Infinity);
  }

  private static beatsIncumbent(challenger: VoiceRank, incumbent: VoiceRank): boolean {
    const dg = challenger.gain - incumbent.gain;
    if (Math.abs(dg) >= Sfu.GAIN_EPS) {
      return challenger.gain * Sfu.STICKINESS > incumbent.gain
        || (challenger.gain >= 1 - Sfu.GAIN_EPS && incumbent.gain < 1 - Sfu.GAIN_EPS && dg > 0.05);
    }
    if (challenger.effectiveRadius !== incumbent.effectiveRadius) {
      return challenger.effectiveRadius > incumbent.effectiveRadius;
    }
    if (challenger.distSq === null || incumbent.distSq === null) return false;
    return challenger.distSq < incumbent.distSq * Sfu.STICKINESS;
  }

  private rankFor(listenerId: string, speakerId: string, now: number): VoiceRank | null {
    if (this.voiceRank) return this.voiceRank(listenerId, speakerId, false);
    const d = this.d2(listenerId, speakerId, now);
    if (d === null) return null;
    return { gain: 1, effectiveRadius: Sfu.ENTER_M, distSq: d };
  }

  private withinCap(listenerId: string, speakerId: string, now = Date.now(), preRank?: VoiceRank | null): boolean {
    const cap = this.maxAudiblePerListener;
    if (cap <= 0) return true;
    let held = this.slots.get(listenerId);
    if (!held) { held = new Map(); this.slots.set(listenerId, held); }
    if (held.has(speakerId)) {
      held.set(speakerId, now);
      this.rejectedUntil.get(listenerId)?.delete(speakerId);
      this.clearCapped(listenerId, speakerId, now);
      return true;
    }
    if (held.size >= cap) {
      for (const [h, at] of held) if (now - at > Sfu.CAP_TTL_MS) held.delete(h);
    }
    if (held.size < cap) {
      held.set(speakerId, now);
      this.rejectedUntil.get(listenerId)?.delete(speakerId);
      this.clearCapped(listenerId, speakerId, now);
      return true;
    }

    const until = this.rejectedUntil.get(listenerId)?.get(speakerId);
    if (until !== undefined && now < until) {
      this.markCapped(listenerId, speakerId, now, now);
      return false;
    }

    const me = preRank !== undefined ? preRank : this.rankFor(listenerId, speakerId, now);
    if (me === null) return true;
    let worstId: string | null = null;
    let worstRank: VoiceRank | null = null;
    for (const h of held.keys()) {
      const r = this.rankFor(listenerId, h, now);
      if (r === null) continue;
      if (worstRank === null || Sfu.isWorseRank(r, worstRank)) { worstRank = r; worstId = h; }
    }
    if (worstId !== null && worstRank !== null && Sfu.beatsIncumbent(me, worstRank)) {
      const worstAt = held.get(worstId) ?? now;
      held.delete(worstId); held.set(speakerId, now);
      this.inRange.get(listenerId)?.delete(worstId);
      this.rejectedUntil.get(listenerId)?.delete(speakerId);
      this.markCapped(listenerId, worstId, worstAt, now);
      this.clearCapped(listenerId, speakerId, now);
      return true;
    }
    let cd = this.rejectedUntil.get(listenerId);
    if (!cd) { cd = new Map(); this.rejectedUntil.set(listenerId, cd); }
    cd.set(speakerId, now + Sfu.REJECT_COOLDOWN_MS);
    this.markCapped(listenerId, speakerId, now, now);
    return false;
  }

  private d2(a: string, b: string, now = Date.now()): number | null {
    const p = this.pos.get(a), q = this.pos.get(b);
    if (!p || !q) return null;
    if (now - p.at > Sfu.POS_STALE_MS || now - q.at > Sfu.POS_STALE_MS) return null;
    const dx = p.x - q.x, dy = p.y - q.y, dz = p.z - q.z;
    return dx * dx + dy * dy + dz * dz;
  }

  private allows(listener: string, speaker: string): boolean {
    if (this.deafened.has(listener)) return false;
    return this.consent.get(listener)?.get(speaker) === true;
  }

  /** Create a leg for an already-authenticated participant: the websocket proved identity, so the leg IS the
   *  authorization (revoking is a local pc.close()). */
  createLeg(id: string, gen: number): SfuLeg {
    this.closeLeg(id);
    const pc = new RTCPeerConnection({
      codecs: { audio: [AUDIO_CODEC] },
      headerExtensions: { audio: [useAudioLevelIndication()] },
      bundlePolicy: "max-bundle",
      iceUseIpv6: false,
    });
    const leg: SfuLeg = { id, gen, pc, ingress: null, negotiating: Promise.resolve(),
                          outbound: new Map(), rxPackets: 0, closed: false };


    pc.ontrack = (e) => {
      // subscribe once: ontrack fires per transceiver and after each renegotiation; re-subscribing forwards every packet N times
      if (leg.ingress) return;
      leg.ingress = e.track;
      e.track.onReceiveRtp.subscribe((rtp, extensions) => this.fanout(leg, rtp, extensions));
    };
    this.legs.set(id, leg);
    return leg;
  }

  private fanout(from: SfuLeg, rtp: RtpPacket, extensions?: Record<string, unknown>, now = Date.now()) {
    // the closed check comes first: werift's subscription outlives the leg, so packets still arrive after closeLeg
    if (from.closed || this.muted.has(from.id)) return;
    from.rxPackets++;
    const speaking = Sfu.isSpeechPacket(extensions);
    const cap = this.maxAudiblePerListener;
    for (const [listenerId, listener] of this.legs) {
      if (listenerId === from.id || listener.closed) continue;
      if (!this.allows(listenerId, from.id)) continue;
      const rank = this.voiceRank ? this.voiceRank(listenerId, from.id, true) : undefined;
      const audible = rank !== undefined ? (rank !== null && rank.audible !== false) : this.inEarshot(listenerId, from.id, now);
      if (!audible) { this.gated++; this.clearCapped(listenerId, from.id, now); continue; }
      if (cap > 0) {
        if (!speaking) {
          const held = this.slots.get(listenerId);
          if (held) {
            for (const [h, at] of held) if (now - at > Sfu.CAP_TTL_MS) held.delete(h);
          }
          const at = held?.get(from.id);
          if (at === undefined && (held?.size ?? 0) >= cap) {
            this.clearCapped(listenerId, from.id, now);
            continue;
          }
        } else if (!this.withinCap(listenerId, from.id, now, rank)) {
          this.capped++;
          continue;
        }
      }
      const route = listener.outbound.get(from.id);
      if (!route) continue;
      route.track.writeRtp(rtp);
      this.forwarded++;
    }
  }

  /** Speaker ids this leg has routes for, in insertion order (a Map's): the order werift added the transceivers, hence
   *  the order the browser's ontrack fires (client/lib/audio/voice-sfu.js pairs by msid first, this order as the fallback). */
  routesFor(legId: string): string[] {
    return [...(this.legs.get(legId)?.outbound.keys() ?? [])];
  }

  /** Trickle ICE from the browser. An unknown leg or malformed candidate is dropped, never thrown (normal churn). */
  addIceCandidate(legId: string, candidate: unknown) {
    const leg = this.legs.get(legId);
    if (!leg || leg.closed || !candidate) return;
    try { leg.pc.addIceCandidate(candidate as RTCIceCandidate).catch(() => {}); } catch {}
  }

  /** Give `listener` a track to hear `speaker` on. Separate from consent on purpose: a negotiated track can be starved,
   *  so flipping consent is a memory write, not an SDP round trip. */
  ensureRoute(listenerId: string, speakerId: string): boolean {
    const listener = this.legs.get(listenerId);
    if (!listener || listener.closed || listenerId === speakerId) return false;
    const existing = listener.outbound.get(speakerId);
    if (existing) {
      if (!existing.negotiated) this.askToNegotiate(listenerId);
      return false;
    }
    const track = new MediaStreamTrack({ kind: "audio" });
    // identity rides with the track: the speaker id is the msid (e.streams[0].id in the browser), not arrival order (the
    // browser's sfu-route queue is only the fallback for a missing or 'default' msid, i.e. an older server). werift derives msid from the sender's `streams`, not from fields on MediaStreamTrack.
    const stream = new MediaStream({ id: speakerId, tracks: [track] });
    listener.outbound.set(speakerId, { track, negotiated: false });
    listener.pc.addTransceiver(track, { direction: "sendonly", streams: [stream] } as any);
    // the server must offer, not answer: a browser's mic offer is `sendonly`, and an answer can't add a receive direction
    this.askToNegotiate(listenerId);
    return true;
  }

  /** Coalesced "this leg needs an offer": one ask per leg per microtask however many routes were added (werift adds a
   *  transceiver per exchange, so N asks inflate the SDP and double-deliver). */
  private askToNegotiate(legId: string) {
    if (this.dirty.has(legId)) return;
    const leg = this.legs.get(legId);
    if (!leg || leg.closed) return;
    this.dirty.add(legId);
    queueMicrotask(() => {
      if (!this.dirty.delete(legId)) return;
      if (this.legs.get(legId) !== leg || leg.closed) return;
      try {
        this.opts.onNegotiationNeeded?.(legId);
      } catch (e) {
        // the hook is the caller's code: a throw escaping queueMicrotask would kill the world server
        console.error(`[sfu:${legId}] onNegotiationNeeded threw`, e);
      }
    });
  }

  /** Run an SDP exchange for this leg, SERIALIZED against every other one for it. The caller supplies the signaling;
   *  we own only the ordering. Chained onto the previous promise, so one that throws doesn't wedge the next. */
  negotiate(legId: string, exchange: (pc: RTCPeerConnection) => Promise<void>): Promise<void> {
    const leg = this.legs.get(legId);
    if (!leg || leg.closed) return Promise.reject(new Error(`no leg ${legId}`));
    const run = leg.negotiating.then(async () => {
      if (leg.closed) return;
      const covered = [...leg.outbound.keys()];
      await exchange(leg.pc);
      let stillPending = false;
      for (const [speakerId, r] of leg.outbound) {
        if (covered.includes(speakerId)) r.negotiated = true;
        else stillPending = true;
      }
      if (stillPending) this.askToNegotiate(legId);
    });
    leg.negotiating = run.catch(() => {});
    return run;
  }

  /** Listener consent, server-enforced. Not a sender-declared recipient list: that is the weaker guarantee. */
  setConsent(listenerId: string, speakerId: string, allowed: boolean) {
    let row = this.consent.get(listenerId);
    if (!row) { row = new Map(); this.consent.set(listenerId, row); }
    row.set(speakerId, allowed);
    if (allowed) this.ensureRoute(listenerId, speakerId);
    else {
      this.slots.get(listenerId)?.delete(speakerId);
      this.rejectedUntil.get(listenerId)?.delete(speakerId);
      this.clearCapped(listenerId, speakerId);
    }
  }

  setMuted(speakerId: string, muted: boolean) {
    if (muted) this.muted.add(speakerId); else this.muted.delete(speakerId);
  }

  setDeafened(listenerId: string, deaf: boolean) {
    if (deaf) {
      this.deafened.add(listenerId);
      this.slots.delete(listenerId);
      this.rejectedUntil.delete(listenerId);
      this.cappedSpeakers.delete(listenerId);
      this.notifyCap(listenerId);
    } else this.deafened.delete(listenerId);
  }

  /** Revocation. Local and immediate — no webhook, no credential TTL, no
   *  replay window: the packets stop because the socket is gone. */
  closeLeg(id: string) {
    const leg = this.legs.get(id);
    if (!leg) return;
    leg.closed = true;
    // routes survive the speaker: werift keeps a transceiver forever, and routes are keyed and msid'd by speaker id, so a
    // same-id successor reuses the track. No audio leaks: consent for the retired id is wiped below, and an unconsented route is starved.
    try { leg.pc.close(); } catch { }
    this.legs.delete(id);
    this.pos.delete(id);
    this.slots.delete(id);
    for (const held of this.slots.values()) held.delete(id);
    this.rejectedUntil.delete(id);
    for (const row of this.rejectedUntil.values()) row.delete(id);
    this.cappedSpeakers.delete(id);
    this.lastExtra.delete(id);
    for (const [lis, row] of this.cappedSpeakers) {
      if (row.delete(id)) this.notifyCap(lis);
    }
    if (this.lastExtra.size === 0 && this.capTimer) {
      clearInterval(this.capTimer);
      this.capTimer = null;
    }
    this.inRange.delete(id);
    for (const row of this.inRange.values()) row.delete(id);
    this.consent.delete(id);
    for (const row of this.consent.values()) row.delete(id);
  }

  getLeg(id: string) { return this.legs.get(id); }

  diag() {
    return {
      legs: [...this.legs.values()].map((l) => ({
        id: l.id, gen: l.gen, rxPackets: l.rxPackets,
        hears: [...l.outbound.entries()].filter(([, r]) => r.negotiated).map(([id]) => id),
        pendingRoutes: [...l.outbound.entries()].filter(([, r]) => !r.negotiated).map(([id]) => id),
        publishing: !!l.ingress,
        state: l.pc.connectionState,
      })),
      forwarded: this.forwarded,
      suppressed: { gated: this.gated, capped: this.capped },
      maxAudiblePerListener: this.maxAudiblePerListener,
      muted: [...this.muted],
      deafened: [...this.deafened],
      transportErrorsSwallowed: transportErrorsSwallowed(),
    };
  }

  closeAll() {
    for (const id of [...this.legs.keys()]) this.closeLeg(id);
    if (this.capTimer) { clearInterval(this.capTimer); this.capTimer = null; }
    this.lastExtra.clear();
  }
}

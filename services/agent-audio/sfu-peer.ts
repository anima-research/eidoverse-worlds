/**
 * First-class headless WebRTC SFU peer for agents (werift, zero Chromium).
 *
 * Speaks the exact same SFU signaling protocol as browser clients
 * (`client/lib/audio/voicesfu.js` + `server/sfuadapter.ts`):
 *   relay-cred -> sfu-want-negotiate -> sfu-offer -> sfu-answer + sfu-ice
 *   + sfu-route + voice-consent (fail-closed by default)
 *
 * Rides the exact same spatial/proximity/earmuff/consent/moderation SFU lane
 * as human microphones.
 */
import {
  RTCPeerConnection,
  RTCRtpCodecParameters,
  MediaStreamTrack,
  MediaStream,
  type RtpPacket,
} from "werift";
import { installSfuTransportGuard } from "../../server/sfuguard.ts";

const AUDIO_CODEC = new RTCRtpCodecParameters({
  mimeType: "audio/opus",
  clockRate: 48000,
  channels: 2,
  payloadType: 111,
});

export interface SfuCredential {
  world: string;
  id: string;
  primaryGen: number;
  mediaGen: number;
  gen?: number;
  incarnation: string;
  nonce: string;
  iceServers?: { urls: string; username?: string; credential?: string }[];
}

export interface SfuPeerCallbacks {
  send: (frame: Record<string, unknown>) => void;
  onRemoteRtp?: (speakerId: string, rtp: RtpPacket) => void;
  onStateChange?: (state: { iceState: string; connectionState: string }) => void;
  onIceStall?: (detail: string) => void;
  log?: (msg: string) => void;
}

/** Parse per-m-line directions (`recvonly` | `sendonly` | `sendrecv` | `inactive`) from an SDP offer in order. */
function offerAudioDirections(sdp: string): Array<{ mid: string | null; dir: string }> {
  const sections = sdp.split(/\r?\nm=/).slice(1);
  const out: Array<{ mid: string | null; dir: string }> = [];
  for (const sec of sections) {
    if (!sec.startsWith("audio ")) continue;
    const mid = /\r?\na=mid:([^\r\n]+)/.exec(sec)?.[1]?.trim() ?? null;
    const dir = /\r?\na=(sendrecv|sendonly|recvonly|inactive)\b/.exec(sec)?.[1] ?? "sendrecv";
    out.push({ mid, dir });
  }
  return out;
}

let guardInstalled = false;

export class SfuPeer {
  private pc: RTCPeerConnection | null = null;
  private outboundTrack: MediaStreamTrack | null = null;
  private outboundStream: MediaStream | null = null;
  private cred: SfuCredential | null = null;
  private credSent = false;
  private routeQueue: string[] = [];
  private pendingIce: unknown[] = [];
  private boundTracks = new WeakSet<MediaStreamTrack>();
  private negotiating: Promise<void> = Promise.resolve();
  private iceStallTimer: ReturnType<typeof setTimeout> | null = null;
  private sawNonHostCandidate = false;
  private rxPackets = 0;
  private txPackets = 0;
  private iceState = "new";
  private connState = "new";
  private activeSpeakers = new Set<string>();
  private connectWaiters = new Set<() => void>();
  private closed = false;
  private readonly log: (msg: string) => void;

  constructor(private cb: SfuPeerCallbacks) {
    this.log = cb.log ?? ((m) => console.log(`[sfu-peer] ${m}`));
    if (!guardInstalled) {
      guardInstalled = true;
      installSfuTransportGuard((err, kind) => this.log(`fatal unhandled error (${kind}): ${err}`));
    }
  }

  /** Push a remote speaker id from `sfu-route` (fallback when msid is absent/'default'). */
  noteRoute(speakerId: string): void {
    if (speakerId) this.routeQueue.push(speakerId);
  }

  /** Start/replace the WebRTC peer connection from a fresh `relay-cred` frame. */
  connect(cred: SfuCredential): void {
    this.teardownPc();
    this.cred = cred;
    this.credSent = false;
    this.routeQueue.length = 0;
    this.pendingIce.length = 0;
    this.sawNonHostCandidate = false;
    this.activeSpeakers.clear();
    this.iceState = "new";
    this.connState = "new";

    const pc = new RTCPeerConnection({
      codecs: { audio: [AUDIO_CODEC] },
      bundlePolicy: "max-bundle",
      iceUseIpv6: false,
      iceServers: cred.iceServers ?? [],
    });
    this.pc = pc;
    this.outboundTrack = new MediaStreamTrack({ kind: "audio" });
    this.outboundStream = new MediaStream({ id: cred.id || "agent", tracks: [this.outboundTrack] });

    pc.onIceCandidate.subscribe((c) => {
      if (this.pc !== pc || !c) return;
      const cand = c.toJSON();
      if (cand.candidate && !/\btyp host\b/.test(cand.candidate)) this.sawNonHostCandidate = true;
      this.cb.send({ type: "sfu-ice", candidate: cand, gen: this.mediaGen() });
    });

    pc.iceConnectionStateChange.subscribe((st) => {
      if (this.pc !== pc) return;
      this.iceState = st;
      this.cb.onStateChange?.({ iceState: this.iceState, connectionState: this.connState });
      if (st === "checking") {
        this.clearStallTimer();
        this.iceStallTimer = setTimeout(() => {
          if (this.pc !== pc) return;
          if (!this.isConnected() && (this.iceState === "checking" || this.iceState === "new")) {
            const hostOnly = !this.sawNonHostCandidate;
            const detail =
              `ICE STALLED after 8s (iceState=${this.iceState}, ` +
              `iceServers=${cred.iceServers?.length ?? 0}` +
              (hostOnly ? ", host-only candidates gathered — remote peer needs STUN/TURN" : "") + ")";
            this.log(detail);
            this.cb.onIceStall?.(detail);
          }
        }, 8000);
      } else if (st === "failed") {
        this.clearStallTimer();
        this.cb.onIceStall?.("ICE FAILED — no media path to the world SFU");
      } else if (st === "closed") {
        this.clearStallTimer();
      }
      this.notifyWaiters();
    });

    pc.connectionStateChange.subscribe((st) => {
      if (this.pc !== pc) return;
      this.connState = st;
      if (st === "connected" || st === "failed" || st === "closed") this.clearStallTimer();
      this.cb.onStateChange?.({ iceState: this.iceState, connectionState: this.connState });
      this.notifyWaiters();
    });

    pc.ontrack = (e) => {
      if (this.pc !== pc) return;
      const track = e.track;
      if (this.boundTracks.has(track)) return;
      this.boundTracks.add(track);
      const viaMsid = e.streams?.[0]?.id;
      const viaQueue = this.routeQueue.shift();
      const speakerId = (viaMsid && viaMsid !== "default") ? viaMsid : (viaQueue ?? "unknown");
      this.activeSpeakers.add(speakerId);
      track.onReceiveRtp.subscribe((rtp) => {
        if (this.pc !== pc || this.closed) return;
        this.rxPackets++;
        this.cb.onRemoteRtp?.(speakerId, rtp);
      });
    };

    // Ask the server for the initial offer (server owns every offer to avoid SDP glare).
    this.cb.send({ type: "sfu-want-negotiate" });
  }

  /** Serialized SDP offer handler: attaches our outbound track to the server's recvonly m-line and answers. */
  onOffer(sdp: string): Promise<void> {
    const myPc = this.pc;
    if (!myPc) return Promise.resolve();
    const run = this.negotiating.then(async () => {
      if (this.pc !== myPc || this.closed) return;
      await myPc.setRemoteDescription({ type: "offer", sdp });
      if (this.pc !== myPc || this.closed) return;

      // Bind our outbound audio track to the server's recvonly floor m-line (the publish slot).
      const offerDirs = offerAudioDirections(sdp);
      const transceivers = myPc.getTransceivers();
      let attached = false;
      for (let i = 0; i < transceivers.length; i++) {
        const trx = transceivers[i];
        const remoteDir = offerDirs.find((o) => o.mid && o.mid === trx.mid)?.dir ?? offerDirs[i]?.dir;
        if (!attached && (remoteDir === "recvonly" || remoteDir === "sendrecv")) {
          if (this.outboundTrack && trx.sender.track !== this.outboundTrack) {
            await trx.sender.replaceTrack(this.outboundTrack);
          }
          if (this.outboundStream && (!trx.sender.streams || trx.sender.streams.length === 0)) {
            (trx.sender as unknown as { streams: MediaStream[] }).streams = [this.outboundStream];
          }
          trx.direction = "sendonly";
          attached = true;
        } else if (remoteDir === "sendonly") {
          trx.direction = "recvonly";
        }
      }

      while (this.pendingIce.length) {
        if (this.pc !== myPc || this.closed) return;
        const c = this.pendingIce.shift();
        try { await myPc.addIceCandidate(c as never); } catch {}
      }

      const answer = await myPc.createAnswer();
      if (this.pc !== myPc || this.closed) return;
      await myPc.setLocalDescription(answer);
      if (this.pc !== myPc || this.closed) return;

      const credPayload = !this.credSent && this.cred ? {
        world: this.cred.world,
        id: this.cred.id,
        primaryGen: this.cred.primaryGen,
        mediaGen: this.mediaGen(),
        incarnation: this.cred.incarnation,
        nonce: this.cred.nonce,
      } : undefined;
      this.credSent = true;
      this.cb.send({
        type: "sfu-answer",
        sdp: myPc.localDescription!.sdp,
        gen: this.mediaGen(),
        ...(credPayload ? { cred: credPayload } : {}),
      });
    });
    this.negotiating = run.catch((e) => this.log(`offer/answer error: ${(e as Error).message}`));
    return this.negotiating;
  }

  onIce(candidate: unknown): void {
    if (!this.pc || !candidate) return;
    if (!this.pc.remoteDescription) {
      this.pendingIce.push(candidate);
      return;
    }
    try { void this.pc.addIceCandidate(candidate as never).catch(() => {}); } catch {}
  }

  /** Write one encoded Opus RTP packet onto our outbound SFU track. Returns false if not connected yet. */
  writeRtp(rtp: RtpPacket): boolean {
    if (this.closed || !this.outboundTrack || !this.isConnected()) return false;
    try {
      this.outboundTrack.writeRtp(rtp);
      this.txPackets++;
      return true;
    } catch {
      return false;
    }
  }

  /** Wait until ICE + DTLS reach connected state (used by preflight & tests). */
  waitConnected(timeoutMs = 8000): Promise<void> {
    if (this.isConnected()) return Promise.resolve();
    if (this.closed) return Promise.reject(new Error("sfu peer closed"));
    return new Promise<void>((resolve, reject) => {
      const check = () => {
        if (this.closed || this.connState === "closed" || this.iceState === "closed") {
          done(new Error("sfu peer closed"));
        } else if (this.isConnected()) {
          done();
        } else if (this.iceState === "failed" || this.connState === "failed") {
          done(new Error(`SFU connection failed (ice=${this.iceState}, conn=${this.connState})`));
        }
      };
      const timer = setTimeout(() => {
        done(new Error(`SFU connection timed out after ${timeoutMs} ms (ice=${this.iceState}, conn=${this.connState})`));
      }, timeoutMs);
      const done = (err?: Error) => {
        clearTimeout(timer);
        this.connectWaiters.delete(check);
        if (err) reject(err); else resolve();
      };
      this.connectWaiters.add(check);
      check();
    });
  }

  /** True only when both ICE and DTLS have reached connected state (matches client voicesfu.js). */
  isConnected(): boolean {
    return !!this.pc && this.connState === "connected";
  }

  mediaGen(): number | null {
    return this.cred ? (this.cred.mediaGen ?? this.cred.gen ?? null) : null;
  }

  diag() {
    return {
      connected: this.isConnected(),
      iceState: this.iceState,
      connectionState: this.connState,
      mediaGen: this.mediaGen(),
      txPackets: this.txPackets,
      rxPackets: this.rxPackets,
      speakers: [...this.activeSpeakers],
    };
  }

  close(): void {
    this.closed = true;
    this.teardownPc();
    this.notifyWaiters();
  }

  private notifyWaiters(): void {
    for (const fn of [...this.connectWaiters]) fn();
  }

  private clearStallTimer(): void {
    if (this.iceStallTimer) { clearTimeout(this.iceStallTimer); this.iceStallTimer = null; }
  }

  private teardownPc(): void {
    this.clearStallTimer();
    this.activeSpeakers.clear();
    const old = this.pc;
    this.pc = null;
    this.outboundTrack = null;
    this.outboundStream = null;
    if (old) {
      try { old.ontrack = null as never; } catch {}
      try { void old.close(); } catch {}
    }
  }
}

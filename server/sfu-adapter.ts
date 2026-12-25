import { currentIncarnation } from "./transport.ts";
import { voiceServiceState, markVoiceLive } from "./sfu-supervisor.ts";
import { Sfu, type VoiceRank } from "./sfu.ts";
import { admitParticipant, applyConsentUpdate, nextIncarnation, relayIdentity,
  type RelayClaims, type LiveLegState } from "./relay-decision.ts";

export type SfuWorldState = {
  sfu: Sfu;
  incarnation: string;
  legs: Map<string, { id: string; gen: number; primaryGen: number; nonce: string }>;
  consent: Map<string, { gen: number; consent: boolean }>;
  usedNonces: Set<string>;
  /** listener → last answer, applied to later speakers; room-level on purpose ("receive voice" = hear the room).
   *  INVARIANT: it dies with the leg (revokeSfuLeg), so a reconnect starts fail-closed. */
  standingConsent: Map<string, boolean>;
  /** Legs that have proven their credential; dies with the world. */
  admitted: Set<string>;
};

const worlds = new Map<string, SfuWorldState>();

export function sfuState(world: string): SfuWorldState {
  let s = worlds.get(world);
  if (!s) {
    s = {
      incarnation: currentIncarnation(),
      sfu: new Sfu({
        onNegotiationNeeded: (legId) => {
          const send = senders.get(wkey(world, legId));
          if (send) void sfuNegotiate(world, legId, send);
        },
        onCapChange: (legId, extra, cap) => {
          senders.get(wkey(world, legId))?.({ type: "sfu-cap", extra, cap });
        },
      }),
      legs: new Map(), consent: new Map(), usedNonces: new Set(),
      standingConsent: new Map(), admitted: new Set(),
    };
    const gate = speechGates.get(world);
    if (gate) s.sfu.setSpeechGate(gate.gate, gate.rankOf);
    worlds.set(world, s);
  }
  return s;
}

const wkey = (world: string, legId: string) => `${world}\u0000${legId}`;

const senders = new Map<string, (payload: unknown) => void>();
export function registerSfuSender(world: string, legId: string, send: (payload: unknown) => void) {
  senders.set(wkey(world, legId), send);
}

/** The credential a client presents back through admitSfuLeg: its claims plus a one-shot nonce; no JWT. */
export function mintSfuCredential(world: string, id: string, primaryGen: number, mediaGen: number) {
  const s0 = worlds.get(world);
  const hadLeg = !!s0?.legs.has(id);
  const preConsent = hadLeg ? undefined : s0?.standingConsent.get(id);
  const preWatermark = hadLeg ? undefined : s0?.consent.get(id);
  revokeSfuLeg(world, id);
  const s = sfuState(world);
  if (preConsent !== undefined) s.standingConsent.set(id, preConsent);
  if (preWatermark !== undefined) s.consent.set(id, preWatermark);
  const nonce = crypto.randomUUID();
  s.legs.set(id, { id, gen: mediaGen, primaryGen, nonce });
  s.sfu.createLeg(id, mediaGen);
  applyStandingConsent(s, id);
  return { nonce, incarnation: s.incarnation, identity: relayIdentity(id, mediaGen),
           world, id, primaryGen, mediaGen,
           transport: "sfu" as const, iceServers: iceServers() };
}

/** STUN even in phase 1: a client behind NAT must learn its public address or it can't be heard; TURN deferred.
 *  SFU_ICE_SERVERS = JSON array; `[]` forces host-only (tests: a loopback pair must not wait on public STUN). */
function iceServers(): { urls: string; username?: string; credential?: string }[] {
  const raw = process.env.SFU_ICE_SERVERS;
  if (raw !== undefined) {
    try { return JSON.parse(raw); }
    catch (e) {
      console.error(`[sfu] SFU_ICE_SERVERS is not valid JSON — refusing to guess:`,
        (e as Error).message);
      return [];
    }
  }
  return [{ urls: "stun:stun.l.google.com:19302" }];
}

/** Adds `useinbandfec=1`, DTX stays off (silence-suppressed and dead look the same to a listener). Idempotent. */
export function withOpusFec(sdp: string): string {
  const pt = /a=rtpmap:(\d+)\s+opus\/48000/i.exec(sdp)?.[1];
  if (!pt) return sdp;
  const fmtp = new RegExp(`a=fmtp:${pt} ([^\r\n]*)`);
  const m = fmtp.exec(sdp);
  if (!m) return sdp.replace(new RegExp(`(a=rtpmap:${pt}\\s+opus/48000[^\r\n]*)`),
                             `$1\r\na=fmtp:${pt} useinbandfec=1`);
  if (/useinbandfec=1/.test(m[1])) return sdp;
  return sdp.replace(fmtp, `a=fmtp:${pt} ${m[1]};useinbandfec=1`);
}

export function liveLegState(world: string, id: string, primaryGen?: number): LiveLegState {
  const s = sfuState(world);
  const leg = s.legs.get(id);
  return { world, incarnation: s.incarnation, primaryGen,
           mediaGen: leg?.gen, usedNonces: s.usedNonces };
}

/** A leg is admitted ONCE; later answers are renegotiation. Cleared by revokeSfuLeg, so a fresh leg proves itself again. */
export const sfuLegAdmitted = (world: string, id: string) => !!worlds.get(world)?.admitted.has(id);
export const markSfuLegAdmitted = (world: string, id: string) => { sfuState(world).admitted.add(id); };
export const sfuLegGen = (world: string, id: string): number | null => worlds.get(world)?.legs.get(id)?.gen ?? null;

export function admitSfuLeg(world: string, claims: RelayClaims, live: LiveLegState) {
  const s = sfuState(world);
  const verdict = admitParticipant(claims, { ...live, usedNonces: s.usedNonces });
  if (verdict.admit) {
    s.usedNonces.add(claims.nonce);
    if (s.usedNonces.size > 4096) {
      const oldest = s.usedNonces.values().next().value;
      if (oldest !== undefined) s.usedNonces.delete(oldest);
    }
  }
  return verdict;
}

export function setSfuConsent(world: string, listenerId: string, listenerGen: number, recv: boolean) {
  const s = sfuState(world);
  const r = applyConsentUpdate(s.consent, listenerId, listenerGen, recv);
  if (!r.changed) {
    if (!recv) {
      for (const speakerId of s.legs.keys()) s.sfu.setConsent(listenerId, speakerId, false);
      s.standingConsent.set(listenerId, false);
    }
    return r;
  }
  s.standingConsent.set(listenerId, recv);
  for (const speakerId of s.legs.keys()) {
    if (speakerId === listenerId) continue;
    s.sfu.setConsent(listenerId, speakerId, recv);
  }
  return r;
}

function applyStandingConsent(s: SfuWorldState, newLegId: string) {
  for (const [listenerId, recv] of s.standingConsent) {
    if (listenerId !== newLegId) s.sfu.setConsent(listenerId, newLegId, recv);
  }
  const mine = s.standingConsent.get(newLegId);
  if (mine !== undefined) {
    for (const otherId of s.legs.keys()) if (otherId !== newLegId) s.sfu.setConsent(newLegId, otherId, mine);
  }
}

/** Moderator mute: not consent; enforced at the source, so one call silences a speaker for everyone. */
export function setSfuModeratorMute(world: string, speakerId: string, mutedFlag: boolean) {
  sfuState(world).sfu.setMuted(speakerId, mutedFlag);
}

/** Server-held deafness, overriding the listener's consent. No caller now; kept for sfu-test and a spectator role. */
export function setSfuDeafened(world: string, listenerId: string, deaf: boolean) {
  sfuState(world).sfu.setDeafened(listenerId, deaf);
}

export function revokeSfuLeg(world: string, id: string) {
  senders.delete(wkey(world, id));
  waiting.delete(wkey(world, id));
  const s = worlds.get(world);
  if (!s) return null;
  const leg = s.legs.get(id) ?? null;
  s.legs.delete(id); s.consent.delete(id);
  s.standingConsent.delete(id);
  s.admitted.delete(id);
  s.sfu.setMuted(id, false);
  s.sfu.closeLeg(id);
  return leg;
}

export function sfuDiag(world: string) {
  const s = worlds.get(world);
  if (!s) return { transport: "sfu", active: false };
  const d = s.sfu.diag();
  return {
    ...d,
    transport: "sfu", active: true, incarnation: s.incarnation,
    service: voiceServiceState(),
    moderatorMuted: d.muted,
    deafened: d.deafened,
  };
}

const waiting = new Map<string, (sdp: string) => void>();

/** The browser answers via the `sfu-answer` verb, which resolves the promise this awaits. */
export async function sfuNegotiate(world: string, legId: string,
  send: (payload: unknown) => void) {
  const s = worlds.get(world);
  if (!s) return;
  // a recvonly audio floor: without a receiving transceiver, alone there are zero m-lines and ICE never starts; with
  // others ontrack never fires
  const leg = s.sfu.getLeg(legId);
  if (leg && !leg.pc.getTransceivers().some((t: { direction?: string }) =>
        t.direction === "recvonly" || t.direction === "sendrecv")) {
    leg.pc.addTransceiver("audio", { direction: "recvonly" });
  }
  await s.sfu.negotiate(legId, async (pc) => {
    for (const speakerId of s.sfu.routesFor(legId)) send({ type: "sfu-route", speaker: speakerId });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (s.sfu.getLeg(legId)?.pc !== pc) throw new Error(`leg ${legId} retired mid-negotiation`);
    send({ type: "sfu-offer", sdp: withOpusFec(pc.localDescription!.sdp) });
    const sdp = await new Promise<string>((resolve, reject) => {
      const k = wkey(world, legId);
      waiting.set(k, resolve);
      setTimeout(() => {
        if (waiting.get(k) === resolve) { waiting.delete(k); reject(new Error("answer timeout")); }
      }, 15000);
    });
    await pc.setRemoteDescription({ type: "answer", sdp });
    markVoiceLive(`negotiation completed for ${legId}`);
  }).catch((e) => console.error(`[sfu] negotiate ${legId}:`, (e as Error).message));
}

export function sfuAcceptAnswer(world: string, legId: string, sdp: string, claimedGen?: number) {
  if (claimedGen == null) {
    console.warn(`[sfu] answer for ${legId} names no generation — dropped`);
    return;
  }
  {
    const leg = worlds.get(world)?.legs.get(legId);
    if (!leg || leg.gen !== claimedGen) {
      console.warn(`[sfu] answer for ${legId} claims gen ${claimedGen}, live gen is ${leg?.gen ?? "none"} — dropped`);
      return;
    }
  }
  const resolve = waiting.get(wkey(world, legId));
  if (!resolve) return;
  waiting.delete(wkey(world, legId));
  resolve(sdp);
}

export function sfuAcceptIce(world: string, legId: string, candidate: unknown, claimedGen?: number) {
  if (claimedGen == null) return;
  const leg = worlds.get(world)?.legs.get(legId);
  if (!leg || leg.gen !== claimedGen) return;
  worlds.get(world)?.sfu.addIceCandidate(legId, candidate);
}

/** Feeds the proximity gate. Optional: see `sfu-pos` in server.ts. */
export function sfuSetPosition(world: string, legId: string, x: number, y: number, z: number) {
  worlds.get(world)?.sfu.setPosition(legId, x, y, z);
}

/** Attach the world's authoritative SpeechGate (#67) to this world's SFU (lazily applied if SFU opens later). */
const speechGates = new Map<string, {
  gate: (listenerId: string, speakerId: string) => boolean;
  rankOf: ((listenerId: string, speakerId: string, updateHysteresis?: boolean) => VoiceRank | null) | null;
}>();
export function setSfuSpeechGate(
  world: string,
  gate: ((listenerId: string, speakerId: string) => boolean) | null,
  rankOf: ((listenerId: string, speakerId: string, updateHysteresis?: boolean) => VoiceRank | null) | null = null,
) {
  if (gate) speechGates.set(world, { gate, rankOf }); else speechGates.delete(world);
  worlds.get(world)?.sfu.setSpeechGate(gate, rankOf);
}

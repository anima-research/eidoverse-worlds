/**
 * Avatar-swap / same-socket rejoin voice recovery test:
 * Spawns a real world server (VOICE_TRANSPORT=sfu), connects real client/lib/net.js +
 * client/lib/audio/voice-sfu-bridge.js + client/lib/audio/voice-sfu.js backed by a real
 * werift RTCPeerConnection, enables the mic + voice consent, swaps avatar via sendJoin()
 * on the live socket (the my-body.js path), and verifies on the real server (via both
 * observer surface-transition broadcasts AND /relay-diag) that the old leg is retired,
 * the new leg passes sfu-answer/admitSfuLeg with publishing: true, voice-consent re-applies,
 * and no false connection-failed chat error is logged.
 *
 * Run: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/voice-sfu-rejoin-test.ts
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { RTCPeerConnection as WeriftPC, MediaStreamTrack as WeriftTrack, RTCRtpCodecParameters } from "werift";
import { installSfuTransportGuard } from "../../server/sfu-guard.ts";
import { createTestWorlds, scratchState, startServer } from "../harness/harness.ts";
import { removeScratch } from "../gate/suites.ts";
import { suite } from "../gate/suite.ts";
import { tryUntil } from "../gate/wait.ts";
import { helloOf } from "../../shared/protocol/hello.js";

const S = suite("voicesfu-rejoin");
installSfuTransportGuard();
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const WORLD = `vswap-${Math.random().toString(36).slice(2, 8)}`;
const runDir = mkdtempSync(join(process.env.PROTOCOL_SCRATCH || tmpdir(), "ew-vswap-"));
const worldsDir = join(runDir, "worlds");
const optDir = join(runDir, "opt");
createTestWorlds(worldsDir, [WORLD], "owner", optDir);

const srv = await startServer(
  {
    ...process.env,
    WORLDS_DIR: worldsDir,
    ...scratchState(optDir),
    JOIN_TOKEN: "",
    SKIP_OPT_SWEEP: "1",
    VOICE_TRANSPORT: "sfu",
    SFU_ICE_SERVERS: "[]",
  },
  runDir,
  { from: 21000, probe: "/version", ms: 20_000, tag: "vswap-srv" },
);

let obsWs: WebSocket | null = null;
try {
  if (srv.dead) throw new Error(`server failed to start (exit ${srv.proc.exitCode})`);
  const WPORT = srv.port;
  const diag = async () => (await fetch(`http://127.0.0.1:${WPORT}/relay-diag?world=${encodeURIComponent(WORLD)}`)).json() as Promise<any>;

  // Real observer on the world server watching surface-transition broadcasts for Swapper's voice-relay leg.
  const transitions: any[] = [];
  obsWs = new WebSocket(`ws://127.0.0.1:${WPORT}/ws`);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    obsWs!.onopen = () => obsWs!.send(JSON.stringify({
      type: "join", world: WORLD, id: "Observer", replica: true, hello: helloOf(),
    }));
    obsWs!.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.type === "surface-transition") transitions.push(m);
      if (m.type === "snapshot" && !settled) { settled = true; resolve(); }
    };
    obsWs!.onerror = () => { if (!settled) { settled = true; reject(new Error("observer ws failed")); } };
    obsWs!.onclose = (ev) => { if (!settled) { settled = true; reject(new Error(`observer ws closed before snapshot (${ev.code} ${ev.reason})`)); } };
  });

  // Register browser globals pointed at the real world server so net.js:connect() dials it directly.
  GlobalRegistrator.register({ url: `http://127.0.0.1:${WPORT}/?world=${WORLD}&name=Swapper` });

  const M = (p: string) => fileURLToPath(new URL(`../../client/lib/${p}`, import.meta.url));
  const stubs = await import("../stubs/remotes-stubs.mjs");
  const chats: string[] = [];
  for (const m of ["core", "assets", "world", "avatar/fp-view", "boot", "ui/ui", "avatar/avatar", "xr/xr-body"]) {
    mock.module(M(`${m}.js`), () => stubs);
  }
  mock.module(M("ui/chat.js"), () => ({ ...stubs, logChat: (_who: string, text: string) => { chats.push(text); } }));
  mock.module(M("audio/audio-unlock.js"), () => ({ playWhenAllowed: () => {} }));
  mock.module(M("player/remotes.js"), () => ({ remotes: new Map() }));
  mock.module(M("player/controller.js"), () => ({ myState: { pos: { x: 0, y: 0, z: 0 }, speed: 0 } }));
  const node = () => ({ connect() {}, disconnect() {} });
  function fakeStream(label: string) {
    const track: any = new WeriftTrack({ kind: "audio" });
    track.label = label;
    track.enabled = true;
    track.readyState = "live";
    const origStop = track.stop?.bind(track);
    track.stop = () => { track.readyState = "ended"; try { origStop?.(); } catch { } };
    return { getTracks: () => [track], getAudioTracks: () => [track] };
  }
  mock.module(M("audio/audio-ctx.js"), () => ({
    audioContext: () => ({
      currentTime: 0, sampleRate: 48000, state: "running", destination: node(),
      createAnalyser: () => ({ ...node(), fftSize: 0, getFloatTimeDomainData() {} }),
      createMediaStreamSource: () => node(),
      createGain: () => ({ ...node(), gain: { value: 0, setTargetAtTime(v: number) { this.value = v; } } }),
      createDelay: () => ({ ...node(), delayTime: { value: 0, setTargetAtTime() {} } }),
      createMediaStreamDestination: () => ({ ...node(), stream: fakeStream("gated") }),
    }),
  }));
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => fakeStream("device") },
  });

  // Thin browser-shaped adapter over real werift RTCPeerConnection so sfu-answer/ICE/DTLS run for real against the server SFU.
  const AUDIO_CODEC = new RTCRtpCodecParameters({ mimeType: "audio/opus", clockRate: 48000, channels: 2, payloadType: 111 });
  const pcs: any[] = [];
  const pcChatIdx: number[] = [];
  (globalThis as any).RTCPeerConnection = class {
    _pc: WeriftPC;
    closed = false;
    added: any[] = [];
    onicecandidate: any = null;
    ontrack: any = null;
    oniceconnectionstatechange: any = null;
    onconnectionstatechange: any = null;
    constructor(_config: any) {
      this._pc = new WeriftPC({ iceServers: [], bundlePolicy: "max-bundle", iceUseIpv6: false, codecs: { audio: [AUDIO_CODEC] } });
      this._pc.onIceCandidate.subscribe((c: any) => {
        if (!c || !this.onicecandidate) return;
        this.onicecandidate({ candidate: c.toJSON?.() ?? { candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex } });
      });
      this._pc.iceConnectionStateChange.subscribe(() => { this.oniceconnectionstatechange?.(); });
      this._pc.connectionStateChange.subscribe(() => { this.onconnectionstatechange?.(); });
      pcs.push(this);
      pcChatIdx.push(chats.length);
    }
    get connectionState() { return this._pc.connectionState; }
    get iceConnectionState() { return this._pc.iceConnectionState; }
    get localDescription() { return this._pc.localDescription; }
    get remoteDescription() { return this._pc.remoteDescription; }
    getTransceivers() { return this._pc.getTransceivers(); }
    addTrack(track: any) { this.added.push(track); return this._pc.addTrack(track); }
    async setRemoteDescription(desc: any) { await this._pc.setRemoteDescription(desc); }
    async createAnswer() { return this._pc.createAnswer(); }
    async setLocalDescription(desc: any) { await this._pc.setLocalDescription(desc); }
    async addIceCandidate(c: any) { if (c) await this._pc.addIceCandidate(c); }
    close() { this.closed = true; void this._pc.close(); }
  };

  const { CONFIG, bus } = await import("../../client/lib/base.js");
  CONFIG.world = WORLD;
  CONFIG.name = "Swapper";
  const netMod = await import("../../client/lib/net.js");
  const { setReceiveVoice } = await import("../../client/lib/audio/voice-consent.js");
  const { initVoiceSfu } = await import("../../client/lib/audio/voice-sfu-bridge.js");
  const { sfuMic, sfuClose } = await import("../../client/lib/audio/voice-sfu.js");

  let avatarPath = "assets/vrms/avatar-a.vrm";
  const errors: string[] = [];
  const creds: any[] = [];
  const consentAcks: any[] = [];
  bus.on("relay-cred", (c: any) => creds.push(c));
  bus.on("voice-consent-ack", (a: any) => consentAcks.push(a));
  netMod.wireNet({
    myAvatarPath: () => avatarPath,
    toast: (m: string) => { errors.push(m); },
  });

  setReceiveVoice(true);
  initVoiceSfu("Swapper");
  netMod.connect();

  const leg1 = await tryUntil("initial voice-relay leg granted on real server", () =>
    transitions.find((m) => m.id === "Swapper" && m.surface === "voice-relay" && typeof m.gen === "number") ?? null,
    { ms: 8000, step: 40 });
  await sfuMic(true);
  const diag1 = await tryUntil("initial leg admitted on server SFU with mic publishing", async () => {
    const d = await diag();
    const l = d.legs?.find((x: any) => x.id === "Swapper" && x.gen === leg1?.gen);
    return l?.publishing ? d : null;
  }, { ms: 8000, step: 50 });
  check("initial join admits a live server SFU leg with mic publishing and voice consent applied",
    !!leg1 && !!diag1 && creds.length === 1 && !diag1.deafened?.includes("Swapper")
      && consentAcks.some((a) => a.applied === true),
    JSON.stringify({ leg1, diag1, creds: creds.length, consentAcks }));

  // Swap avatar on the live socket (the exact my-body.js:127 path) — net.joined never goes false.
  const tBeforeSwap = transitions.length;
  const credsBeforeSwap = creds.length;
  const acksBeforeSwap = consentAcks.length;
  const chatsBeforeSwap = chats.length;
  avatarPath = "assets/vrms/avatar-b.vrm";
  netMod.sendJoin();
  const disarmedOnSend = pcs[0]?.closed === true && pcs[0]?.onconnectionstatechange === null && pcs[0]?.oniceconnectionstatechange === null;

  const retired1 = await tryUntil("server retires old voice-relay leg on avatar-swap join", () =>
    transitions.slice(tBeforeSwap).find((m) => m.id === "Swapper" && m.surface === "voice-relay" && m.gen === null && m.retired === leg1?.gen) ?? null,
    { ms: 5000, step: 30 });
  const leg2 = await tryUntil("server grants a fresh voice-relay leg after avatar swap without reload", () =>
    transitions.slice(tBeforeSwap).find((m) => m.id === "Swapper" && m.surface === "voice-relay" && typeof m.gen === "number" && m.gen !== leg1?.gen) ?? null,
    { ms: 5000, step: 30 });
  const diag2 = await tryUntil("post-swap leg admitted on server SFU with mic publishing and consent applied", async () => {
    const d = await diag();
    const l = d.legs?.find((x: any) => x.id === "Swapper" && x.gen === leg2?.gen);
    return l?.publishing && !d.deafened?.includes("Swapper") ? d : null;
  }, { ms: 8000, step: 50 });
  const ack2 = await tryUntil("voice-consent-ack applied on post-swap leg", () =>
    consentAcks.slice(acksBeforeSwap).find((a) => a.applied === true) ?? null,
    { ms: 5000, step: 30 });

  // No false connection-failed chat from the condemned pc1 between sendJoin() and pc2 creation.
  const chatsDuringSwap = chats.slice(chatsBeforeSwap, pcChatIdx[1] ?? chats.length);
  check("avatar swap disarms old pc immediately, retires old leg, and admits new SFU leg with mic publishing + consent",
    disarmedOnSend && !!retired1 && !!leg2 && !!diag2 && !!ack2
      && pcs.length >= 2 && pcs[0].closed
      && creds.length > credsBeforeSwap
      && creds.at(-1).primaryGen !== creds[0].primaryGen
      && !errors.some((e) => /voice leg refused/i.test(e))
      && !chatsDuringSwap.some((c) => /connection failed|no media path/i.test(c)),
    JSON.stringify({ disarmedOnSend, retired1, leg2, diag2, ack2, creds: creds.map((c) => ({ p: c.primaryGen, m: c.mediaGen })), pcs: pcs.length, closed0: pcs[0]?.closed, errors, chatsDuringSwap }));

  sfuClose();
  try { netMod.net.ws?.close(); } catch { }
} finally {
  try { obsWs?.close(); } catch { }
  await srv.close();
  removeScratch(runDir);
}
S.done();

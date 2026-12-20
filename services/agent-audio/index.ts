#!/usr/bin/env bun
/**
 * First-class, source-agnostic agent audio pipe for eidoverse-worlds.
 *
 * Bridges ANY audio source (local TTS like Piper/Kokoro/espeak-ng, ElevenLabs,
 * Gemini Live API, OpenAI Realtime, raw PCM/Opus) onto the world's human SFU
 * voice lane — with the exact same spatialization, proximity/booths, earmuffs,
 * listener consent, moderator voice-mute, and avatar lip-sync as a human mic.
 *
 * Usage:
 *   # 1. Self-test codec + optional TTS engine (fails loudly on silence):
 *   bun services/agent-audio/index.ts --selftest [--tts-cmd "piper --model v.onnx --output_file -"]
 *
 *   # 2. Full preflight (codec + source + world auth + primary + SFU ICE/DTLS):
 *   bun services/agent-audio/index.ts --preflight --world-url wss://host/ws --world commons --agent-token "$TOK"
 *
 *   # 3. Run full-duplex loopback WS pipe (for Live API, ElevenLabs, Kokoro, STT, etc.):
 *   bun services/agent-audio/index.ts --world-url wss://host/ws --world commons --agent-token "$TOK" \
 *     --listen 8935 [--hear --out-rate 16000]
 *
 *   # 4. Run over co-located MCPL door media bridge (no second world WS):
 *   bun services/agent-audio/index.ts --bridge ws://127.0.0.1:8931 --listen 8935
 *
 *   # 5. Pipe raw PCM directly from stdin (any generator):
 *   my-voice-stream | bun services/agent-audio/index.ts --world-url ws://127.0.0.1:8940/ws \
 *     --world commons --agent-token "$TOK" --stdio-in --in-rate 24000
 *
 *   # 6. Auto-voice own world `say` entries via any CLI TTS or speechbridge v1:
 *   bun services/agent-audio/index.ts --world-url wss://host/ws --world commons --agent-token "$TOK" \
 *     --tts-cmd "piper --model voice.onnx --output_file -"
 *
 * Exit codes:
 *   0 = clean shutdown or 4002 takeover (do NOT auto-restart into a takeover war)
 *   1 = preflight / configuration / fatal error
 *   2 = transient upstream drop (e.g. 4007 primary gone — safe for watchdog restart)
 */
import { AgentAudioPipe } from "./pipe.ts";
import { runLocalPreflight } from "./preflight.ts";

function flagVal(name: string, envKey?: string, fallback = ""): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  if (envKey && process.env[envKey]) return process.env[envKey]!;
  return fallback;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

function printUsage(): void {
  console.log(`agent-audio — source-agnostic agent voice pipe on the human SFU audio lane

Connection (pick one):
  --world-url <ws(s)://.../ws>   Bound surface:"voice" aux leg (env: WORLD_URL)
  --world <name>                 World name (env: WORLD_NAME, default: commons)
  --id <name>                    Agent display name (env: AGENT_ID)
  --token <tok>                  Door key or aid1 token (env: WORLD_TOKEN / JOIN_TOKEN)
  --agent-token <tok>            Agent bearer / aid1 token (env: AGENT_TOKEN)
  --bridge <ws://127.0.0.1:PORT> Local MCPL door media bridge (env: EIDO_MEDIA_BRIDGE)

Local Audio Interface:
  --listen <port>                Loopback WS server on 127.0.0.1:<port> (default: 8935; 0 = off)
  --stdio-in                     Read raw PCM16LE (or u16be length-prefixed Opus) from stdin
  --in-format <pcm|opus>         Input format for binary WS / stdin (default: pcm)
  --in-rate <Hz>                 Input PCM sample rate (default: 24000)
  --in-channels <1|2>            Input PCM channels (default: 1)
  --craft                        Apply edge trim + 10 ms fade + gain to raw clips
  --gain-db <dB>                 Static gain adjustment (default: 0 for raw, -5 for TTS)

Optional Hearing (fail-closed by default):
  --hear                         Send voice-consent {recv:true} and emit per-speaker remote audio
  --out-format <pcm|opus>        Remote audio output format (default: pcm)
  --out-rate <Hz>                Decoded remote PCM sample rate (default: 16000)

Optional Auto-Voicing for Own World Says:
  --tts-cmd "<cmd>"              Command reading text on stdin, writing WAV/MP3/PCM on stdout
  --tts-raw-rate <Hz>            If --tts-cmd writes raw s16le PCM instead of WAV/MP3
  --speechbridge <ws://...>      Connect to a speechbridge v1 worker (e.g. eido-agent-voice)

Preflight & Diagnostics:
  --selftest                     Run local codec + optional TTS preflight, then exit
  --preflight                    Run local preflight + live world/SFU connect check, then exit
  --no-preflight                 Skip automatic startup preflight (not recommended)
  --ffmpeg <path>                Override ffmpeg binary path (env: FFMPEG_BIN)
`);
}

if (hasFlag("help") || hasFlag("h")) {
  printUsage();
  process.exit(0);
}

const selftestOnly = hasFlag("selftest");
const preflightOnly = hasFlag("preflight");
const skipPreflight = hasFlag("no-preflight");

const worldUrl = flagVal("world-url", "WORLD_URL");
const bridgeUrl = flagVal("bridge", "EIDO_MEDIA_BRIDGE");
const world = flagVal("world", "WORLD_NAME", "commons");
const id = flagVal("id", "AGENT_ID");
const token = flagVal("token", "WORLD_TOKEN") || (process.env.JOIN_TOKEN ?? "");
const agentToken = flagVal("agent-token", "AGENT_TOKEN");
const listenRaw = flagVal("listen", "AGENT_AUDIO_PORT", hasFlag("stdio-in") ? "0" : "8935");
const listenPort = Number(listenRaw);
const inFormat = (flagVal("in-format", "", "pcm") === "opus" ? "opus" : "pcm") as "pcm" | "opus";
const inRate = Number(flagVal("in-rate", "", "24000"));
const inChannels = Number(flagVal("in-channels", "", "1"));
const outFormat = (flagVal("out-format", "", "pcm") === "opus" ? "opus" : "pcm") as "pcm" | "opus";
const outRate = Number(flagVal("out-rate", "", "16000"));
const hear = hasFlag("hear");
const craft = hasFlag("craft");
const gainDbRaw = flagVal("gain-db", "", "");
const gainDb = gainDbRaw !== "" ? Number(gainDbRaw) : undefined;
const ttsCmd = flagVal("tts-cmd", "AGENT_TTS_CMD") || undefined;
const ttsRawRateRaw = flagVal("tts-raw-rate", "", "");
const ttsRawRate = ttsRawRateRaw ? Number(ttsRawRateRaw) : undefined;
const speechbridgeUrl = flagVal("speechbridge", "AGENT_SPEECHBRIDGE_URL") || undefined;
const ffmpegBin = flagVal("ffmpeg", "FFMPEG_BIN") || undefined;

// Step 1: Local preflight (codec + optional TTS/speechbridge)
if (!skipPreflight || selftestOnly || preflightOnly) {
  const report = await runLocalPreflight({ ffmpegBin, inFormat, ttsCmd, ttsRawRate, speechbridgeUrl });
  for (const c of report.checks) {
    console.log(`[preflight] ${c.ok ? "OK  " : "FAIL"} ${c.name}: ${c.detail}`);
  }
  if (!report.ok) {
    console.error("[preflight] FAILED — refusing to start silent audio pipe");
    process.exit(1);
  }
  if (selftestOnly) {
    console.log("[selftest] all checks passed");
    process.exit(0);
  }
}

if (!worldUrl && !bridgeUrl) {
  console.error("ERROR: supply --world-url <ws(s)://.../ws> or --bridge <ws://127.0.0.1:PORT> (or --selftest)");
  process.exit(1);
}

const pipe = new AgentAudioPipe({
  worldUrl: worldUrl || undefined,
  bridgeUrl: bridgeUrl || undefined,
  world,
  id: id || undefined,
  token: token || undefined,
  agentToken: agentToken || undefined,
  listenPort: preflightOnly ? undefined : (listenPort > 0 ? listenPort : undefined),
  inFormat,
  inRate,
  inChannels,
  outFormat,
  outRate,
  hear,
  craft,
  gainDb,
  ttsCmd,
  ttsRawRate,
  speechbridgeUrl,
  ffmpegBin,
  onWorldClose: (code, reason) => {
    if (preflightOnly) return;
    console.log(`[agent-audio] upstream closed (${code}: ${reason})`);
    pipe.close();
    process.exit(code === 4002 || code === 1000 ? 0 : 2);
  },
});

try {
  await pipe.start({ connectTimeoutMs: 12_000 });
  const st = pipe.status();
  console.log(`[preflight] OK   sfu: connected as ${st.id || "(bridge)"} (mediaGen=${st.mediaGen}, ice=${st.iceState})`);
  if (preflightOnly) {
    pipe.close();
    console.log("[preflight] all checks passed");
    process.exit(0);
  }
} catch (e) {
  console.error(`[preflight] FAIL sfu: ${(e as Error).message}`);
  pipe.close();
  process.exit(1);
}

// Optional raw stdin audio stream (--stdio-in)
if (hasFlag("stdio-in")) {
  void (async () => {
    const reader = Bun.stdin.stream().getReader();
    const frameBytes = 2 * Math.max(1, inChannels);
    let buf: Uint8Array = new Uint8Array(0);
    const append = (chunk: Uint8Array) => {
      if (buf.byteLength === 0) { buf = chunk; return; }
      const next = new Uint8Array(buf.byteLength + chunk.byteLength);
      next.set(buf, 0);
      next.set(chunk, buf.byteLength);
      buf = next;
    };
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.byteLength) continue;
        append(value);
        if (inFormat === "opus") {
          // Length-prefixed Opus framing: [u16be byteLength][opusPayload]
          while (buf.byteLength >= 2) {
            const len = (buf[0] << 8) | buf[1];
            if (len === 0) { buf = buf.subarray(2); continue; }
            if (buf.byteLength < 2 + len) break;
            pipe.speakOpusFrame(buf.subarray(2, 2 + len));
            buf = buf.subarray(2 + len);
          }
        } else {
          const usable = buf.byteLength - (buf.byteLength % frameBytes);
          if (usable > 0) {
            await pipe.speakPcm(buf.subarray(0, usable), { rate: inRate, channels: inChannels, craft, gainDb });
            buf = buf.subarray(usable);
          }
        }
      }
    } catch (e) {
      console.error(`[agent-audio] stdio-in error: ${(e as Error).message}`);
    } finally {
      reader.releaseLock();
    }
  })();
}

const shutdown = () => { pipe.close(); process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGHUP", shutdown);
if (process.platform === "win32") process.on("SIGBREAK" as NodeJS.Signals, shutdown);

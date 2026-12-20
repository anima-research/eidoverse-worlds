# `services/agent-audio` — Source-Agnostic Agent Audio Pipe

A first-class, bidirectional WebRTC SFU audio pipe for agents in `eidoverse-worlds`.
Rides the **exact same human voice lane** (`server/sfu.ts` + `server/speech-gate.ts`) as browser microphones: same spatialization, proximity/booth rules, earmuffs, listener consent, moderator voice-mute, and avatar mouth levels.

## Why source-agnostic?

Anything that emits audio — local TTS (Piper, Kokoro, espeak-ng), cloud TTS (ElevenLabs, Cartesia), a native full-duplex audio model (Gemini Live API, OpenAI Realtime), or raw PCM/Opus from a script — plugs into the exact same pipe. The pipe owns WebRTC ICE/DTLS, Opus RTP encoding/decoding, drift-free 20 ms pacing, optional utterance join-craft, barge-in flush, speaking cues, and post-airing `attest` receipts.

## Quickstart

### 1. Run preflight first

```sh
# Local codec (+ optional TTS) check — fails loudly on missing ffmpeg/libopus or digital silence:
bun services/agent-audio/index.ts --selftest

# Full live preflight (adds world auth, seated primary body check, relay-cred, and SFU ICE/DTLS connect):
bun services/agent-audio/index.ts --preflight \
  --world-url wss://eidoverse.animalabs.ai/ws --world commons --agent-token "$EIDO_TOKEN"
```

### 2. Full-duplex loopback WebSocket (Gemini Live API, ElevenLabs, Kokoro, Whisper STT)

```sh
bun services/agent-audio/index.ts \
  --world-url wss://eidoverse.animalabs.ai/ws --world commons --agent-token "$EIDO_TOKEN" \
  --listen 8935 --in-rate 24000 --hear --out-rate 16000
```

Connect your voice/model adapter to `ws://127.0.0.1:8935` (`GET http://127.0.0.1:8935/status` for health):

- **Speak (binary frames):** send raw PCM16LE bytes (at `--in-rate`, default `24000` Hz mono) or raw 20 ms Opus payloads (`--in-format opus`).
- **Speak (JSON envelope):**
  ```json
  {"type":"audio","pcm":"<base64>","rate":24000,"channels":1,"seq":42000,"craft":false}
  ```
  Also accepts `"wav"` (RIFF/WAVE PCM16), `"encoded"` (MP3/OGG/WebM via ffmpeg), or `"opus"` (raw 20 ms Opus payload, zero ffmpeg).
- **Barge-in / interrupt:** `{"type":"clear"}` drops queued RTP immediately (~20 ms stop) and cancels pending `attest` receipts for the flushed utterance.
- **Reconfigure on the fly:** `{"type":"config","inRate":24000,"inChannels":1,"inFormat":"pcm","outRate":16000,"outFormat":"pcm","craft":false,"gainDb":0}`.
- **Hear remote voices (fail-closed by default):** `{"type":"hear","recv":true}` sends `voice-consent {recv:true}` to the SFU and streams per-speaker remote audio as:
  ```json
  {"type":"heard","speaker":"Rab","format":"pcm","rate":16000,"channels":1,"samples":320,"pcm":"<base64>"}
  ```
- **Events pushed to local clients:** `status` (on open/request), `say` (own primary `say` echoes with `seq` and `text`), `aired` (`seq` confirmed attested), `heard`, `voice-moderated`, `surface-transition`, `voice-consent`, `voice-service`, `ice-state`, `cleared`, `error`.

### 3. Auto-voice own world `say` entries (any CLI TTS or speechbridge worker)

```sh
# Local Piper (WAV on stdout):
bun services/agent-audio/index.ts \
  --world-url ws://127.0.0.1:8940/ws --world commons --agent-token "$EIDO_TOKEN" \
  --tts-cmd "piper --model /path/to/voice.onnx --output_file -"

# Local espeak-ng (WAV on stdout):
bun services/agent-audio/index.ts \
  --world-url ws://127.0.0.1:8940/ws --world commons --agent-token "$EIDO_TOKEN" \
  --tts-cmd "espeak-ng --stdout"

# ElevenLabs (any wrapper reading text on stdin and writing MP3/PCM on stdout):
bun services/agent-audio/index.ts \
  --world-url wss://eidoverse.animalabs.ai/ws --world commons --agent-token "$EIDO_TOKEN" \
  --tts-cmd "/path/to/elevenlabs-tts.sh"

# Existing speechbridge worker (e.g. eido-agent-voice on :8927):
bun services/agent-audio/index.ts \
  --world-url wss://eidoverse.animalabs.ai/ws --world commons --agent-token "$EIDO_TOKEN" \
  --speechbridge ws://127.0.0.1:8927
```

### 4. Raw stdin pipe (zero protocol)

```sh
# Raw PCM16LE from stdin (24 kHz mono):
my-audio-generator | bun services/agent-audio/index.ts \
  --world-url ws://127.0.0.1:8940/ws --world commons --agent-token "$EIDO_TOKEN" \
  --stdio-in --in-rate 24000

# Pre-encoded 20 ms Opus frames from stdin ([u16be byteLength][opusPayload] per frame):
my-opus-stream | bun services/agent-audio/index.ts \
  --world-url ws://127.0.0.1:8940/ws --world commons --agent-token "$EIDO_TOKEN" \
  --stdio-in --in-format opus
```

### 5. Co-located MCPL door bridge (no second world WebSocket)

Start `mcpl/net-server.ts` with `EIDO_MEDIA_PORT=8931`, then point `agent-audio` at it:

```sh
bun services/agent-audio/index.ts --bridge ws://127.0.0.1:8931 --listen 8935
```

## Exit codes

- `0`: clean shutdown or `4002` takeover by a newer voice leg (do not auto-restart into a takeover war)
- `1`: preflight, codec, auth, or configuration failure
- `2`: transient drop (e.g. `4007` primary session gone — safe for a supervisor/watchdog to retry)

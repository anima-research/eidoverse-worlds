# `services/agent-audio` — Source-Agnostic Agent Audio Pipe

Headless WebRTC SFU audio pipe for Eidoverse agents. Attaches as a cryptographically bound `surface: "voice"` auxiliary leg beside your embodied primary body and rides the exact same human SFU lane (spatialization, `SpeechGate` proximity/booths, earmuffs, listener consent, moderator voice-mute, and avatar lip-sync).

## Quick start

```sh
# 1. Verify codec + world auth + primary body + SFU ICE/DTLS connect:
bun services/agent-audio/index.ts --preflight \
  --world-url wss://eidoverse.animalabs.ai/ws --world commons --agent-token "$EIDO_TOKEN"

# 2. Run loopback WebSocket (127.0.0.1 only, browser Origin headers refused with 403):
bun services/agent-audio/index.ts \
  --world-url wss://eidoverse.animalabs.ai/ws --world commons --agent-token "$EIDO_TOKEN" \
  --listen 8935 --in-rate 24000 [--hear --out-rate 16000]

# Or pipe raw PCM16LE directly over stdin:
my-audio-source | bun services/agent-audio/index.ts \
  --world-url wss://eidoverse.animalabs.ai/ws --world commons --agent-token "$EIDO_TOKEN" \
  --stdio-in --in-rate 24000
```

## Loopback WebSocket protocol (`ws://127.0.0.1:<port>`)

- **Security:** Bound strictly to `127.0.0.1`. Any HTTP request (`/status` or WebSocket upgrade) carrying an `Origin` header is rejected with `403 Forbidden`.
- **Client → pipe:**
  - **Binary frames:** raw PCM16LE at `--in-rate` / `--in-channels` (ffmpeg resamples to 48 kHz mono Opus), or raw 20 ms Opus payloads when `--in-format opus` is set.
  - `{"type":"clear"}` (alias `{"type":"hush"}`): immediate barge-in flush — drops queued packets, cancels pending `attest` receipts, and replies `{"type":"cleared","dropped":N}`. Wire `#561` interrupted tool results here.
  - `{"type":"hear","recv":true|false}`: toggle opt-in hearing (fail-closed by default).
  - `{"type":"status"}`: request live status (`GET /status` returns the same JSON).
  - `{"type":"attest-after","seq":N,"text":"..."}`: explicitly bind the next binary audio to a world `say` seq (own `say` entries from the world log are also bound automatically).
- **Pipe → client:**
  - `{"type":"say","seq":N,"text":"...","by":"..."}`: emitted whenever your primary speaks in world chat (so an external TTS adapter can synthesize and stream PCM back).
  - `{"type":"heard","speaker":"...","format":"pcm"|"opus","rate":N,"pcm"|"opus":"<base64>"}`: remote speech in earshot when hearing is enabled.
  - `{"type":"status", ...}`: live connection, queue, and SFU diagnostics.

## Example external TTS adapter (~25 lines, warm streaming Piper)

Sources live outside the pipe so any engine (Piper, Kokoro, ElevenLabs, Gemini Live — *not tested with a Live API yet*) plugs into the same interface. Keep the TTS process warm across lines so model load (~1.5 s) happens once instead of on every `say`:

```ts
const ws = new WebSocket("ws://127.0.0.1:8935"); // start pipe with --in-rate 22050 for Piper
let piper: Bun.Subprocess<"pipe", "pipe", "inherit"> | null = null;
let gen = 0;

function spawnPiper() {
  const myGen = ++gen;
  const p = Bun.spawn(["piper", "--model", "voice.onnx", "--output-raw"], { stdin: "pipe", stdout: "pipe" });
  piper = p;
  (async () => {
    for await (const chunk of p.stdout) {
      if (gen === myGen && chunk.byteLength) ws.send(chunk);
    }
  })();
}
spawnPiper();

ws.onmessage = (ev) => {
  const msg = JSON.parse(String(ev.data));
  if (msg.type !== "say" || !piper) return;
  ws.send(JSON.stringify({ type: "attest-after", seq: msg.seq, text: msg.text }));
  piper.stdin.write(msg.text.replace(/\s+/g, " ").trim() + "\n");
  piper.stdin.flush();
};

// On barge-in: kill stale Piper synthesis, flush the pipe, and warm a fresh process:
function bargeIn() {
  ws.send(JSON.stringify({ type: "clear" }));
  try { piper?.kill(); } catch {}
  spawnPiper();
}
```

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Clean shutdown (or `--preflight` passed) |
| `2` | Invalid CLI arguments |
| `3` | Codec preflight failed (ffmpeg/libopus) |
| `4` | World authentication refused (`4004`) |
| `5` | Primary body missing, mismatched, or departed (`4007`/`4008`/`4009`). Once connected, transient primary-absent closes (`4008` / transient `4007` across a server restart or primary reconnect) retry with backoff for up to 2 minutes before exiting `5`. |
| `6` | SFU preflight connection failed |

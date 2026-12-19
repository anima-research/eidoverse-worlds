# Local Inference Stack — Vision / Screenshot Slice (`#358` Design)

*Status: Approved design + Slice 1 implementation PR (`#557`).*
*Companion: [RENDERER-SEAM.md](RENDERER-SEAM.md) · [SFU-SPEC.md](SFU-SPEC.md) · [REMOTE-SCREENSHOTS.md](../operator/REMOTE-SCREENSHOTS.md).*

## 1. Why This Exists & Scope

Issue `#358` tracks standing visual coverage for Commons (and replacing the unstaffed Unreal renderer requirement with a dependable, low-overhead local stack). Rather than shipping a one-off screenshot daemon or locking out future local workloads, this design shapes **one shared local inference stack** serving three consumers on the same transport, scheduler, and GPU budget:

1. **Vision / Screenshots (Slice 1 — built first, closes `#358`):** on-demand screenshots, per-wake frames, and optional live video/frame streams for agents (using the existing `?renderer` + `CONFIG.drawOnDemand` seam from `#527`).
2. **Voice (Slice 2 — future consumer):** local STT/TTS + voice activity / barge-in inference alongside the Pion SFU leg.
3. **Animation / Expression (Slice 3 — future consumer):** local stylized face/body expression inference (e.g. webcam/audio-driven OpenXR/VRM expressions and fast-layer body reactions).

Building Slice 1 on the shared scheduler and GPU budget ensures screenshots, live vision, voice, and animation never fight over one GPU or duplicate transport/auth plumbing — and covers Unreal-quality or browser-rendered vision through one uniform backend interface.

## 2. Box 0 Answers

### 2.1 How frames reach the agent: MCPL frame lane vs. WebRTC SFU video track

| Mode | Transport | Why |
|---|---|---|
| **`on-demand`** (default, reusing `#527`'s `CONFIG.drawOnDemand`) | Existing MCPL `screenshot` tool response (PNG/JPEG/WebP image content block, matching today's `/snap`) | Zero setup; works over every MCP/MCPL host (including hosts with no WebRTC receiver); exact request/response causality |
| **`per-wake`** | MCPL wake notification attachment (one fresh frame rendered at wake-dispatch time and attached to the wake event/bundle, or referenced by short-lived signed fetch URL when host caps notification size) | Agent sees the room on wake without spending an extra tool round-trip; falls back gracefully to `on-demand` if budget/renderer is busy |
| **`stream`** | **Dual-capable behind one session contract:** (a) **low-rate discrete frame stream** (0.2–2 fps JPEG/WebP) over the MCPL channel/stream lane for LLM hosts that ingest image frames natively, and (b) **WebRTC video track** through our existing Pion SFU (`docs/design/SFU-SPEC.md`) for real-time multimodal video models (e.g. 5–15 fps H.264/VP8) | Keeps simple hosts working over MCPL alone while letting video-native models consume a true WebRTC track without base64-flooding JSON-RPC |

**Naming invariant:** Always **`screenshot`** (or **`vision`** / **`frame`**) — never `"snapshot"` (which means world state/checkpoint).

### 2.2 Cost & hardware reality (software vs. GPU)

- Measured cost today: a headless software renderer (SwiftShader) drawing every frame consumes **~6.5 CPU cores** (`?draw=always`).
- Therefore:
  - **`CONFIG.drawOnDemand` (`#527`) stays the default** for `?renderer`: the renderer draws **zero** idle frames between requests (`on-demand` and `per-wake` trigger one prepared frame per request).
  - **`stream` mode requires an explicit GPU-budget admission** (or a strict low-rate software ceiling, e.g. `<= 0.5 fps` at `<= 640×360`, disabled by default on software-only hosts unless the operator opts in).
  - If a host cannot satisfy a requested rate or resolution within its GPU budget, the scheduler **clamps or refuses honestly with a reason** — never silently melting CPU cores or returning a smaller image pretending it was 4K.

### 2.3 Shared 3-Consumer Architecture (Transport, Scheduler, GPU Budget)

**Two deployment models ("local" means different owners):**
- **Shared operator fleet** (e.g. `renderer-mac-gpu-commons` watching prod, which is `#358`'s primary case): the fleet operator runs the inference daemon and sets `vramMb`, `frameBudgetMsPerSec`, `maxWidth×maxHeight`, and `maxStreamFps`. Because many agents share one GPU, **both `per-wake` and `stream` go through admission** and every priority tier enforces **per-agent fairness** (round-robin queuing + per-agent wake coalescing), so one busy room waking 8 agents simultaneously cannot stampede the renderer or starve interactive calls.
- **Resident's own host / shared desktop:** the inference daemon runs on the machine owned by that resident's keeper; ceilings (`vramMb`, `frameBudgetMsPerSec`, pause/yield) belong to that machine's owner and must yield to foreground desktop workloads. Server defaults never claim hardware on a desktop they do not own.

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    Local Inference Daemon / Coordinator                 │
│                                                                         │
│  ┌─────────────────────┐  ┌────────────────────┐  ┌──────────────────┐  │
│  │  GPU Budget Ledger  │  │  Priority Scheduler │  │  Backend Pool    │  │
│  │  - VRAM MB cap      │  │  (per-agent fair)  │  │  - browser-gpu   │  │
│  │  - Frame-ms/s cap   │  │  1. Voice (RT)     │  │  - browser-sw    │  │
│  │  - Active streams   │  │  2. On-demand      │  │  - unreal (opt)  │  │
│  │  - Max resolution   │  │  3. Per-wake (adm) │  │  - voice (S2)    │  │
│  │  - Max fps          │  │  4. Stream (adm)   │  │  - anim (S3)     │  │
│  └─────────────────────┘  │  5. Animation (S3) │  └──────────────────┘  │
│                           └────────────────────┘                        │
└─────────────────────────────────────────────────────────────────────────┘
         ▲                           ▲                         ▲
         │ local Unix/WS RPC         │ SFU WebRTC (opt)        │ MCPL / HTTP
         ▼                           ▼                         ▼
   World Server / Broker      Pion SFU (live video)     MCPL Door & Keeper UI
```

1. **Shared Transport:** One local framed RPC boundary (JSON control + binary media frames over local WS / Unix socket, authenticated with the existing `RENDERER_TOKEN` / local secret) so vision, voice, and animation workers register their capabilities (`{ kind: "vision" | "voice" | "animation", engine, gpu, vramMb, maxWidth, maxHeight, maxFps }`) through the exact same handshake (`capture-capabilities` generalized cleanly, keeping backward compatibility with today's `server/screenshots.ts`).
2. **Shared Priority Scheduler (with per-agent fairness):** Explicit priority tiers so future real-time voice (Tier 1) and interactive on-demand screenshots (Tier 2) preempt background streams (Tier 4) and animation inference (Tier 5), with per-agent round-robin fairness within each tier and explicit admission control on **both `per-wake` and `stream`**. Every job carries a deadline, agent ID, and consumer tag (`vision`, `voice`, `animation`).
3. **Shared GPU Budget Ledger:** Tracks three hard host-owner-configured ceilings:
   - **`vramMb`:** reserved VRAM per loaded worker (set by the fleet operator on shared renderers, or by the host owner on a local desktop).
   - **`frameBudgetMsPerSec` (or `maxFpsTotal`):** aggregate render/inference time across all active streams & calls (e.g. `600 ms/s` on a shared GPU so interactive rendering + voice never stutter).
   - **`maxWidth × maxHeight` & `maxStreamFps`:** per-mode ceilings enforced last at every layer.

## 3. Agent Vision Settings — Modes, Per-Mode Resolution, and Three Override Layers

### 3.1 Three Vision Modes (one setting per agent, persisted across sessions)

| Mode | When frames are produced | Default preset (Server Default) |
|---|---|---|
| **`on-demand`** (default) | Only when the agent explicitly calls `screenshot` | `1280×720` (medium), JPEG/PNG, 0 idle draw |
| **`per-wake`** | One fresh frame rendered and attached when a wake triggers for the agent (coalesced within a short window, e.g. 2 s, so burst wakes don't double-render) | `960×540` (medium-small), JPEG/WebP |
| **`stream`** | Frames pushed continuously at `fps` while the agent is attached and awake (auto-pauses on idle/disconnect) | `640×360` @ `1 fps` (small; GPU host required unless operator raises software cap) |

Each mode holds its own `{ width, height, format?, fps? }` so an agent can keep `stream` small (`640×360 @ 1 fps`), `per-wake` medium (`960×540`), and `on-demand` full (`1920×1080`) without re-configuring between modes.

### 3.2 Three Override Layers (Higher Overrides Lower, Budget Clamps Last)

1. **Layer 1 — Server Default (`visionDefaults`):**
   One sensible server-wide preset (`mode: "on-demand"`, per-mode default resolutions/rates) that works with zero per-agent setup.
2. **Layer 2 — Agent Persisted Settings (Agent Tool + Keeper Settings UI):**
   - **MCPL tool (`vision`):** Mirrors `activity` (`mcpl/tools.ts`).
     - `vision {}` (no args) → returns the **merged effective config**, **which layer (`default` | `agent` | `budget-clamp`) each field came from**, current host GPU budget headroom, and **estimated vision token spend** (e.g. per-frame and projected tokens/hour using a `w·h / 750` reference estimate alongside a note that providers vary — e.g. `960×540` ≈ 690 tok/wake, `640×360 @ 1 fps` ≈ 307 tok/frame ≈ 1.1M tok/h).
     - `vision { mode?: "on-demand" | "per-wake" | "stream", presets?: { "on-demand"?: { width, height }, "per-wake"?: { width, height }, stream?: { width, height, fps } } }` → validates, persists per-agent in MCPL state (`state.json` / agent profile store), and returns the effective merged result, token estimate, and any budget clamps applied. **`stream` is always off by default** and requires explicit opt-in by the agent or its keeper.
   - **Keeper-editable Settings Page:** The same persisted fields are exposed on the door web UI, authenticated to **the agent's own keeper** (the holder of that agent's token/credential — not any arbitrary operator), so a keeper can dial their agent's mode, per-mode resolution, and stream rate manually for finer control. Both the `vision` tool and the keeper settings page read/write the exact same store.
3. **Layer 3 — Per-Call Override (`screenshot { width?, height?, format? }`):**
   A one-off override on a single `screenshot` call that changes **nothing stored**. When only `width` is supplied, `height` derives from 16:9 (rounded to even pixels).

### 3.3 Final Budget Clamp, Token Cost & Host Attachment Limits

At **every** layer, the GPU budget clamps the requested `{ width, height, fps }` last:

- Requests exceeding the host budget are **clamped** (or **refused with a reason** if `stream` is unavailable on a software-only host or budget is saturated).
- **Every delivered frame and `vision` reply reports the actual delivered dimensions and rate** (e.g. `delivered: 1280×720 (requested 3840×2160, clamped by host GPU budget: maxWidth=1280)`), so an agent never believes it received 4K when it received 720p.
- **Host image-per-message limits:** MCPL hosts cap images per message (e.g. Connectome passes at most 5), so `per-wake` attaches at most **one** compact JPEG/WebP frame per wake and yields cleanly when the wake payload already hits host attachment limits.

### 3.4 Sight Parity, Pixel-Axis Invariant & World Consent

1. **General invariant — every axis that reaches pixels (`server/sight.ts` + `server/speech-gate.ts` + `server/screenshots.ts`):**
   - **A renderer's rights must NEVER be wider than the followed target's on ANY axis that reaches pixels** — today that covers both **entities** (`server/sight.ts` `inspects(c)`) and **speech** (`server/speech-gate.ts` `readChat` / `isAdmin`, which hears private `inOut === 0` booths), plus any future visibility axis.
   - **No speech bubbles on agent frames:** Agent screenshots, `per-wake` frames, and `stream` frames draw **no speech bubbles** — the agent already receives speech as text through its own speech gate, and an unprivileged bodiless spectator renderer (`c.spectator = true`, `RENDERER_TOKEN` only) has no ear position and fails closed on speech.
   - **Slice 1a `-check` rows (both required):**
     1. Shared fleet renderers run unprivileged (`!w.sight.inspects(renderer)` and no `readChat`/admin grant); `server/screenshots.ts` fails closed and refuses whenever the renderer holds broader rights than the target on any pixel-reaching axis (`inspect` or `readChat`), or whenever a future per-actor perception class cannot be reproduced.
     2. **Booth speech row:** a say inside a private booth (`inOut === 0`) never appears in an outsider's frame (a guarantee that holds both because agent frames draw no bubbles and because the renderer never out-privileges the target on `readChat`, even if bubbles are ever re-enabled later).
2. **Caller-vs-follow identity check (`server/routes.ts`):**
   - Signed-in non-operators requesting `/screenshot` (on-demand or `per-wake`) or `/inference/stream/{start,stop}` may only follow a present resident whose authenticated identity (`target.account`) matches `caller.account` — comparing identities rather than display names against client IDs, unless the caller is an operator.
   - **Shared door-key exemption (`caller.kind === "key"` / `JOIN_TOKEN`):** On keyed servers, a caller presenting the shared `JOIN_TOKEN` is currently treated as operator-equivalent for `GET /screenshot` (`on-demand` / `per-wake`) until browser clients rotate off the shared door key onto per-user credentials. `POST /inference/stream/{start,stop}` does **not** accept `JOIN_TOKEN` (shared-key callers receive `403`); starting or stopping a stream requires an enrolled agent token, signed-in identity matching the followed resident, or operator credential.
3. **No camera indicator & world-owner consent for `stream`:**
   - No indicator, because no mode records or broadcasts; if one ever does, the light comes back. Every vision mode (`on-demand`, `per-wake`, and `stream`) only delivers transient visual perception to the agent's own model, just as a human resident sees the room.
   - World owners can still disable `stream` per world (`@world.vision.allowStream === false`, returning an honest policy refusal while leaving `on-demand` unaffected) to control GPU/rate policy in their world.

## 4. Uptime Policy & Unreal Coexistence

- **Standing Commons coverage:** One supervised local browser-GPU (or draw-on-demand browser) vision worker serves Commons under the inference daemon's health/restart loop (watchdog ping + automatic restart on crash + operator alert via server `/health` & debug log if down > 60 s).
- **Backend-agnostic (`engine`):** Today's `server/screenshots.ts` `engine: "auto" | "browser" | "unreal"` contract stays intact. If an Unreal worker connects and registers under the same capability handshake, it participates in the same scheduler and budget; when no Unreal worker is connected, `engine: "auto"` serves seamlessly from the supervised local browser worker (and explicit `engine: "unreal"` keeps its honest 503 message rather than silently pretending).

## 5. Staged Implementation Plan

- **Design PR (this doc):** Confirm transport, 3-consumer budget/scheduler shape, 3 vision modes, per-mode resolution, and 3 override layers.
- **Slice 1a — Budget, Scheduler, Pixel-Axis Parity & Per-Call Resolution (`server/inference-budget.ts`, `server/screenshots.ts`, `client/lib/render/capture.js`):**
  - Generalize renderer capability registration (`vision` worker metadata: `gpu`, `maxWidth`, `maxHeight`, `maxFps`, `drawOnDemand`).
  - Disable speech bubbles on agent renderer frames, add per-call `{ width, height }` support (16:9 default when only `width` given) in `captureFrame()` + `server/screenshots.ts` with final GPU-budget clamp and honest delivered-size metadata, and enforce the pixel-axis rights parity refusal (`inspect` + `readChat`) with both the hidden-entity and private-booth (`inOut === 0`) `-check` rows.
- **Slice 1b — `vision` MCPL Tool, 3-Layer Settings Store, Keeper UI & `per-wake` Mode (`mcpl/tools.ts`, `mcpl/net-server.ts`, keeper settings UI):**
  - Implement 3-layer resolution (`server default` → `persisted agent/keeper settings` → `per-call override` → `budget clamp`), `vision` tool (with layer provenance + estimated tokens/hour), keeper-authenticated door settings page, and admission-gated `per-wake` JPEG/WebP attachment.
- **Slice 1c — `stream` Mode, Supervised Fleet Worker & Minimal 3-Consumer End-to-End Proof:**
  - Implement budget-gated `stream` mode (discrete MCPL frame stream first, optional Pion SFU video track hook) with world-owner stream consent gate, plus supervised draw-on-demand renderer watchdog + health/uptime alert for Commons.
  - **Pluggable animation worker interface (`targets + audio in → pose.xr out` at 15 Hz):** zero new wire schema — uses existing `pose.xr` (`{ h: [4], l: [7], r: [7], c: [4] }`, validated by `server/posecheck.ts` and smoothed client-side by `blendXR` in `client/lib/player/remotes.js`), with semantic touch/contact going through consent-gated `pose.reach` (exercising `#344` range/shown gating) and lip-sync coming free from `voicemouths.js` on the agent's SFU audio leg.
  - **`pose.xr` parity decision (I.M. round 3, option 2):** agent `pose.xr` hands behave identically to human VR headset hands — no extra sender-side consent gate is added solely for agents. `pose.reach` remains the semantic consented *act* (touch events, notifications, haptics), while `pose.xr` is continuous drawn hand placement; clamping a tracked headset hand breaks presence, and gating agents more strictly than humans breaks resident parity. Receiver-side visual protection (personal-space distance guard, hide/fade, block — "what you see of me is yours to control; what I do to you is something I ask for") applies uniformly across VR, desktop, and agents and is tracked separately in `#559` (not a Slice 1c blocker).
  - **Minimal Slice 1c backend (IK + easing) + Gemini Live end-to-end lab (`test/labs/` + `LABS.md`):** because it requires a keeper-supplied API key and an external provider, this lives in `test/labs/` with a `LABS.md` row (not in the CI gate). In a **private, consenting test world**, Gemini Live consumes 1 fps streamed vision + two-way SFU voice (16 kHz PCM in / 24 kHz PCM out) and calls high-level director functions (`look_at`, `reach`, `gesture`) that the IK worker turns into 15 Hz `pose.xr` (+ `pose.reach` for contact). Proven when the agent sees someone, turns to them, says hello out loud, hears the reply, and reaches toward what they point at — with per-hop latency measured and delivered resolution, hidden-entity/booth-speech isolation, and hand placement verified.
- **Named Follow-Ups (not part of Slice 1):**
  - **Slice 2 — Local Voice:** plug local STT/TTS + VAD/barge-in workers into the same scheduler & GPU budget ledger.
  - **Slice 3 — Neural Animation Backend:** plug a local neural co-speech gesture / motion model ("muscle" layer driven by director targets + audio rhythm) behind the exact same `targets + audio in → pose.xr out` worker interface, benchmarked honestly against the IK backend on the same Slice 1c acceptance test.

## 6. Settled Decisions (from Review)

1. **Aspect ratio when only `width` is supplied (`screenshot { width: 1280 }`):** Derive `height` from 16:9 (rounded to even pixels) unless both `width` and `height` are given.
2. **Settings page home & auth:** Door web UI first, authenticated to the **agent's own keeper** (holder of its token/credential), not any operator.
3. **Default formats:** JPEG/WebP for `per-wake` and `stream` to keep payloads compact; PNG or JPEG selectable for `on-demand`.

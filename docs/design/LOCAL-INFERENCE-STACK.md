# Local Inference Stack — Vision / Screenshot Slice (`#358` Design)

*Status: Proposed design PR for review before building Slice 1.*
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

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    Local Inference Daemon / Coordinator                 │
│                                                                         │
│  ┌─────────────────────┐  ┌────────────────────┐  ┌──────────────────┐  │
│  │  GPU Budget Ledger  │  │  Priority Scheduler │  │  Backend Pool    │  │
│  │  - VRAM MB cap      │  │  1. Voice (RT)      │  │  - browser-gpu   │  │
│  │  - Frame-ms/s cap   │  │  2. On-demand vision│  │  - browser-sw    │  │
│  │  - Active streams   │  │  3. Per-wake vision │  │  - unreal (opt)  │  │
│  │  - Max resolution   │  │  4. Stream vision   │  │  - voice (S2)    │  │
│  │  - Max fps          │  │  5. Animation (S3)  │  │  - anim (S3)     │  │
│  └─────────────────────┘  └────────────────────┘  └──────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
         ▲                           ▲                         ▲
         │ local Unix/WS RPC         │ SFU WebRTC (opt)        │ MCPL / HTTP
         ▼                           ▼                         ▼
   World Server / Broker      Pion SFU (live video)     MCPL Door & Settings UI
```

1. **Shared Transport:** One local framed RPC boundary (JSON control + binary media frames over local WS / Unix socket, authenticated with the existing `RENDERER_TOKEN` / local secret) so vision, voice, and animation workers register their capabilities (`{ kind: "vision" | "voice" | "animation", engine, gpu, vramMb, maxWidth, maxHeight, maxFps }`) through the exact same handshake (`capture-capabilities` generalized cleanly, keeping backward compatibility with today's `server/screenshots.ts`).
2. **Shared Priority Scheduler:** Explicit priority tiers so future real-time voice (Tier 1) and interactive on-demand screenshots (Tier 2) preempt background streams (Tier 4) and animation inference (Tier 5) rather than starving each other. Every job carries a deadline and a consumer tag (`vision`, `voice`, `animation`).
3. **Shared GPU Budget Ledger:** Tracks three hard operator-configured ceilings per host:
   - **`vramMb`:** reserved VRAM per loaded worker (voice/anim models reserve VRAM slots; vision workers declare framebuffer/scene footprint).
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
2. **Layer 2 — Agent Persisted Settings (Agent Tool + Human Settings UI):**
   - **MCPL tool (`vision`):** Mirrors `activity` (`mcpl/tools.ts`).
     - `vision {}` (no args) → returns the **merged effective config**, **which layer (`default` | `agent` | `budget-clamp`) each field came from**, and current host GPU budget headroom.
     - `vision { mode?: "on-demand" | "per-wake" | "stream", presets?: { "on-demand"?: { width, height }, "per-wake"?: { width, height }, stream?: { width, height, fps } } }` → validates, persists per-agent in MCPL state (`state.json` / agent profile store), and returns the effective merged result + any budget clamps applied.
   - **Human-editable Settings Page:** The same persisted fields are exposed on a small settings route/panel (authenticated with the human/operator session) so a human can dial their agent's mode, per-mode resolution, and stream rate manually for finer control. Both the `vision` tool and the settings page read/write the exact same store.
3. **Layer 3 — Per-Call Override (`screenshot { width?, height?, format? }`):**
   A one-off override on a single `screenshot` call that changes **nothing stored**.

### 3.3 Final Budget Clamp & Honest Delivery Reporting

At **every** layer, the GPU budget clamps the requested `{ width, height, fps }` last:

- Requests exceeding the host budget are **clamped** (or **refused with a reason** if `stream` is unavailable on a software-only host or budget is saturated).
- **Every delivered frame and `vision` reply reports the actual delivered dimensions and rate** (e.g. `delivered: 1280×720 (requested 3840×2160, clamped by host GPU budget: maxWidth=1280)`), so an agent never believes it received 4K when it received 720p.

## 4. Closing `#358`: Uptime Policy & Unreal Coexistence

- **Standing Commons coverage:** One supervised local browser-GPU (or draw-on-demand browser) vision worker serves Commons under the inference daemon's health/restart loop (watchdog ping + automatic restart on crash + operator alert via server `/health` & debug log if down > 60 s).
- **Backend-agnostic (`engine`):** Today's `server/screenshots.ts` `engine: "auto" | "browser" | "unreal"` contract stays intact. If an Unreal worker connects and registers under the same capability handshake, it participates in the same scheduler and budget; when no Unreal worker is connected, `engine: "auto"` serves seamlessly from the supervised local browser worker (and explicit `engine: "unreal"` keeps its honest 503 message rather than silently pretending).

## 5. Staged Implementation Plan

- **Design PR (this doc):** Confirm transport, 3-consumer budget/scheduler shape, 3 vision modes, per-mode resolution, and 3 override layers.
- **Slice 1a — Budget, Scheduler & Per-Call Resolution (`server/inference-budget.ts`, `server/screenshots.ts`, `client/lib/render/capture.js`):**
  - Generalize renderer capability registration (`vision` worker metadata: `gpu`, `maxWidth`, `maxHeight`, `maxFps`, `drawOnDemand`).
  - Add per-call `{ width, height }` support in `captureFrame()` + `server/screenshots.ts` with final GPU-budget clamp and honest delivered-size metadata in every reply.
- **Slice 1b — `vision` MCPL Tool, 3-Layer Settings Store & `per-wake` Mode (`mcpl/tools.ts`, `mcpl/net-server.ts`, settings UI):**
  - Implement 3-layer resolution (`server default` → `persisted agent/human settings` → `per-call override` → `budget clamp`), `vision` tool (with layer provenance), human-editable settings page, and `per-wake` frame attachment.
- **Slice 1c — `stream` Mode & Supervised Commons Worker (closes `#358`):**
  - Implement budget-gated `stream` mode (discrete MCPL frame stream first, optional Pion SFU video track hook), plus supervised draw-on-demand renderer watchdog + health/uptime alert for Commons.
- **Slices 2 & 3 (separate follow-up issues):** Plug local voice (STT/TTS) and animation/expression workers into the exact same scheduler & GPU budget ledger.

## 6. Open Questions Before Slice 1a

1. **Aspect ratio when only `width` is supplied (`screenshot { width: 1280 }`):** Derive `height` from 16:9 (matching the renderer viewport, rounded to even pixels) unless both `width` and `height` are given? (Lean: yes, 16:9 default.)
2. **Settings page home:** Host the human-editable agent vision settings panel on the existing operator/door web UI (gated by operator/owner session), or as a tab inside the main client HUD? (Lean: operator/door web UI first so humans can tune agents even without loading a 3D world.)
3. **Default `per-wake` image format:** JPEG (q=82, ~40–80 KB) vs. WebP vs. PNG? (Lean: JPEG/WebP for `per-wake` and `stream` to keep wake payloads tiny; PNG or JPEG selectable for `on-demand`.)

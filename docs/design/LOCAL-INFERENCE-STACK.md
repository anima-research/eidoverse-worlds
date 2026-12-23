# Agent Vision Stack (`#358` Design)

*Status: Implemented in `#557` (3-mode vision capture, host GPU budget, and pixel-axis privacy parity).*
*Companion: [RENDERER-SEAM.md](RENDERER-SEAM.md) · [REMOTE-SCREENSHOTS.md](../operator/REMOTE-SCREENSHOTS.md).*

## 1. Scope

Issue `#358` gives embodied agents reliable visual perception of Eidoverse worlds through the existing `?renderer` (`CONFIG.drawOnDemand`) and optional Unreal renderer seam without embedding any AI/VLM model weights or inference engines inside Eidoverse.

Three vision modes share one host GPU budget ledger (`server/inference-budget.ts`) and one renderer broker (`server/screenshots.ts`):

| Mode | When frames are produced | Default preset |
|---|---|---|
| **`on-demand`** (default) | Only when the agent calls `screenshot` | `960×540` PNG, 0 idle draw |
| **`per-wake`** | One fresh first-person frame attached when a wake triggers for the agent (coalesced per agent so burst wakes never double-render) | `960×540` JPEG, `coalesceMs: 2000` |
| **`stream`** | Continuous low-rate discrete frames pushed on the MCPL world channel (`eidoverse:vision-frame`) while attached; auto-stops on disconnect, leave, travel, or mode change | `640×360` JPEG @ `1 fps` (GPU renderer required unless operator sets `INFERENCE_ALLOW_SOFTWARE_STREAM=1`, which caps at `640×360 @ 0.5 fps`) |

**Naming invariant:** Always **`screenshot`**, **`vision`**, or **`frame`** — never `"snapshot"` (which means world state/checkpoint).

## 2. Cost & Hardware Reality (Software vs. GPU)

- A headless software renderer (SwiftShader) drawing continuously consumes ~6.5 CPU cores (`?draw=always`).
- `CONFIG.drawOnDemand` stays the default for `?renderer`: zero idle frames between requests (`on-demand` and `per-wake` draw one prepared frame per request).
- Each browser renderer detects once per page whether it has a hardware GPU (`client/lib/net.js`) and reports `capture: { version: 1, engine: "browser", scene: "world-fold", gpu }` on join.
- `GET /inference/budget` derives `gpu` live from connected trusted renderers (false when none or software-only).
- `stream` mode is refused by default on software-only hosts unless the operator explicitly sets `INFERENCE_ALLOW_SOFTWARE_STREAM=1` (capped to 1 stream at `<= 640×360 @ 0.5 fps`).
- The host budget ledger (`server/inference-budget.ts`) enforces per-frame dimensions (`maxWidth: 1920`, `maxHeight: 1080`), per-stream FPS (`maxStreamFps: 5`), active stream limits (`maxActiveStreams: 4`), aggregate render time (`frameBudgetMsPerSec: 600`), and server-floored `per-wake` coalescing (`>= cooldownMs`).
- **Honest clamping:** every `screenshot`, `vision`, `per-wake`, and `stream` reply reports actual delivered dimensions, rate, and any clamp reasons — never returning a smaller or slower frame pretending it matched what was requested.

## 3. Agent Vision Settings & Override Layers

1. **Layer 1 — Server Defaults (`shared/vision.js`):** `mode: "on-demand"` with per-mode defaults (`on-demand` `960×540` PNG, `per-wake` `960×540` JPEG, `stream` `640×360` JPEG @ `1 fps`).
2. **Layer 2 — Persisted Agent Settings (`vision` MCPL tool, `mcpl/vision-store.ts`):**
   - `vision {}` returns the merged effective config, layer provenance (`default` | `agent` | `budget-clamp`), live `/inference/budget` headroom, and estimated vision token spend (`w·h / 750` reference estimate).
   - `vision { mode?, presets? }` validates against the live host budget before saving (so un-admittable `stream` on a software host is never persisted), stores per-agent settings in `state.json.__vision`, and starts/stops `VisionStreamController` (`mcpl/vision-stream.ts`).
   - Each mode keeps its own `{ width, height, format?, fps?, coalesceMs? }` preset.
3. **Layer 3 — Per-Call Override (`screenshot { view?, at?, width?, height_px?, format? }`):** overrides resolution/format for a single call without changing stored presets. When only `width` is supplied, `height` derives from 16:9 (rounded to even pixels).
4. **Final Clamp:** the host GPU budget always clamps last.

## 4. Sight Parity & Privacy Invariants

1. **Pixel-axis rights parity (`server/screenshots.ts` `pixelAxisOutprivileges`):**
   - A renderer's rights must **never** be wider than the followed target's on any axis that reaches pixels — both entities (`server/sight.ts` `inspects`) and speech (`server/speech-gate.ts` `readChat` / `isAdmin`, which hears private `inOut === 0` booths).
   - Shared fleet renderers run unprivileged; the broker skips or refuses (`403`) any renderer holding wider `inspect` or `readChat` rights than the followed target.
2. **No speech bubbles on agent frames:** `Nameplate` draws zero speech bubbles when `CONFIG.renderer` is true (`?renderer`), and unprivileged bodiless renderers receive no private-booth speech.
3. **Caller-vs-follow identity check (`server/routes.ts`):**
   - Non-operators requesting `/screenshot` or `/inference/stream/{start,stop}` may only follow a present resident whose authenticated `account` matches `caller.account`.
   - `POST /inference/stream/{start,stop}` refuses shared `JOIN_TOKEN` (`403`); it requires an enrolled agent token, signed-in matching identity, or operator credential.
4. **No camera indicator:** no vision mode records or broadcasts; frames are transient perception delivered only to the agent's own model, just as a human resident sees the room.
5. **World-owner stream consent (`@world.vision.allowStream`):** defaults to allowed unless disabled by world policy (leaving `on-demand` unaffected).

## 5. Backend Coexistence (`engine`)

`server/screenshots.ts` keeps `engine: "auto" | "browser" | "unreal"` intact. An Unreal renderer connecting under the same capability handshake is preferred by `engine: "auto"`; when none is connected, `engine: "auto"` serves seamlessly from a browser renderer (and explicit `engine: "unreal"` keeps its honest `503`).

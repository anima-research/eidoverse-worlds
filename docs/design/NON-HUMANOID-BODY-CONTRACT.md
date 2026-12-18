# Non-Humanoid Resident-Body Contract (`#14` Design)

*Status: Proposed design PR for resident review (FC, Mica, and engine contributors) before Stage 0.*
*Companion: [AVATAR-DIRECTION.md](AVATAR-DIRECTION.md) (body ownership & wearer logs).*

## 1. Core Principle: No Body Types in the Engine, Only Tags

The engine MUST NOT encode privileged body categories (`isHumanoid`, `quadruped`, `avian`, `meshless`, etc.). Every resident body — humanoid, bird, quadruped, dragon, cloud of puffs, or meshless particle field — speaks the same tag contract:

1. **Creators tag joints/anchors on their glTF 2.0 / GLB asset** (`root`, `head`, `gaze`, `reach:<name>`, `foot:<name>`, `seat`, `nameplate`, plus Slice 1's `contacts` in `#516` and Slice 2's bounds).
2. **VRM 1.0 `VRMC_vrm.humanoid.humanBones` becomes one automatic *source* of tags**, never a requirement or privilege. A VRM humanoid simply populates the same runtime `BodyTagMap` that a tagged glTF populates directly.
3. **Every body verb asks whether the body carries the tags it needs.** If it does, it acts on whatever shape the body is. If a verb needs a clip or tag the body does not have, it uses the documented geometric default or answers in one legible line — never distorting the body or silently forging humanoid bones.
4. **Specific creature bodies and optional tag presets live in `-extras`, not in `-worlds`.** The engine privileges none of them.

## 2. The Acceptance Standard: The Dumb Cloud Avatar

The standard for `#14` is a tiny, deliberately dumb **cloud avatar GLB** test fixture committed in `-worlds` (e.g. `test/fixtures/dumb-cloud.glb`, `< 4 KB`):

- **Geometry:** 4 simple puff meshes (main body puff, head puff, two side puffs) — plain glTF 2.0 binary, **zero** `VRMC_vrm` extension, **zero** `humanBones`, **zero** animation clips.
- **Tags:** `root` (main puff), `head` + `gaze` (head puff), `reach:puff_l` and `reach:puff_r` (the two side puffs as 1-node effectors), `nameplate` (anchor above top puff), plus two authored `contacts` (`puff_top` social, `core` intimate).
- **Acceptance bar:** Every body verb (`walk`, `jump`, `sit`, `reach`, `gaze`, `animate` / gesture, `ragdoll`, `pose`, `bodydrag`, plus `nameplate`/speech/reconnect) runs against the dumb cloud on every PR in CI. **If the dumb cloud can do it, nothing in the engine is privileged.** Any verb that fails or throws on the cloud exposes where humanoid privilege is still hiding.

*(A nicer artistic cloud, FC's native avian crow, Mica's mineral feline, and optional tag presets belong in `-extras` later and are explicitly out of scope for `#14`.)*

## 3. glTF Tag Schema (`extras.eidoverse`)

Extends the `extras.eidoverse` namespace already shipped in Slice 1 (`shared/contact.js`, `#516`). Unknown fields and author-defined tags are ignored rather than rejected.

### 3.1 Per-node tags (preferred for authoring in Blender / glTF)

Any glTF node MAY carry:

```json
{
  "name": "PuffLeft",
  "translation": [-0.45, 1.0, 0.0],
  "extras": {
    "eidoverse": {
      "tags": ["reach:puff_l"],
      "reach": { "maxExtendM": 0.65 }
    }
  }
}
```

### 3.2 Asset-level declarations (`asset.extras.eidoverse.body`)

Optional root block for explicit multi-node chains, bounds overrides, or clip mappings:

```json
{
  "asset": {
    "version": "2.0",
    "extras": {
      "eidoverse": {
        "body": {
          "tags": {
            "root": "CloudRoot",
            "head": "HeadPuff",
            "gaze": "HeadPuff",
            "nameplate": "NameplateAnchor"
          },
          "chains": {
            "puff_l": { "nodes": ["PuffLeft"], "maxExtendM": 0.65 },
            "puff_r": { "nodes": ["PuffRight"], "maxExtendM": 0.65 }
          }
        },
        "contacts": {
          "puff_top": { "node": "HeadPuff", "offset": [0, 0.25, 0], "tier": "social", "tags": ["head"] },
          "core": { "node": "CloudRoot", "offset": [0, 0, 0], "tier": "intimate", "tags": ["torso"] }
        }
      }
    }
  }
}
```

### 3.3 Core Open Tag Vocabulary

| Tag | Meaning | Fallback when absent |
|---|---|---|
| `root` | Body root node driven by locomotion/placement | glTF scene root |
| `head` | Head / camera reference node | Top-center of body bounds (or `root + [0, 1.5, 0]` if meshless) |
| `gaze` | Aim pivot for `gaze` / `look_at` (optional `eye_l` / `eye_r` sub-tags) | `head`, else `root` |
| `seat` | Point placed onto a seat socket's origin when sitting | Bottom-center of body bounds on `root` |
| `nameplate` | Anchor above which nameplate & speech bubble float | Top of body bounds `+ 0.25 m` |
| `reach:<name>` | Reach effector or IK chain (`nodes`: 1 node = translate/aim effector within `maxExtendM`; 2–3+ nodes = analytic/FABRIK chain) | None (verb reports advertised `reach:*` tags) |
| `foot:<name>` | Ground contact / stride reference(s) | Bounds bottom `min.y` |
| `contact` / `contacts` | Already shipped in Slice 1 (`shared/contact.js`, `#516`) | Bounds-derived personal space (Slice 2) |

### 3.4 Automatic VRM 1.0 Tag Provider (Adapter, Not Requirement)

When an asset carries `VRMC_vrm.humanoid.humanBones`, a pure adapter (`shared/bodytags.js`) populates the same `BodyTagMap` automatically (with explicit `extras.eidoverse` tags taking precedence on conflict):

- `hips` → `root`, `seat`
- `head` → `head`, `gaze` (plus `leftEye` / `rightEye` if present)
- `leftUpperArm` → `leftLowerArm` → `leftHand` → `reach:leftHand`
- `rightUpperArm` → `rightLowerArm` → `rightHand` → `reach:rightHand`
- `leftFoot`, `rightFoot` → `foot:left`, `foot:right`
- `nameplate` → `head` `+ 0.35 m` (or bounds top `+ 0.25 m`)

A plain glTF without `VRMC_vrm` skips the VRM adapter and builds its `BodyTagMap` straight from `extras.eidoverse` + glTF bounds. Neither path sets an `isHumanoid` flag.

## 4. Verb-by-Verb Contract: Tags Present, No Clip — What Happens?

Every verb succeeds functionally whenever its function is possible and reports the visual tier used (`clip` | `geometric` | `none`); it refuses in one legible line only when the required tag/function genuinely does not exist on the body.

| Verb | Tags consulted | Geometric default (tags present, no clip) | With creator clip | Missing tags / impossible |
|---|---|---|---|---|
| **`walk` / `run` / locomotion** | `root`, optional `foot:*` | Root translation along `MOVER` path + subtle velocity lean/bob on `root` | Plays matching author glTF/VRMA clip layered over root motion | Always works (falls back to scene root) |
| **`jump`** | `root` | Parabolic root trajectory (`MOVER` gravity) + gentle vertical squash/stretch on `root` | Plays author `jump` / `air` / `land` clip | Always works |
| **`sit`** | `seat` (else `root`) | Places `seat` anchor (else `root` bottom-center) onto the seat socket transform aligned to socket forward | Plays author `sit` clip anchored at `seat` | Always works |
| **`reach`** | `reach:<name>` | Drives the named chain toward target: 2–3 node chain uses analytic IK; 1-node effector (e.g. cloud puff) translates/aims the node toward the target clamped to `maxExtendM` | Blends over idle/locomotion | One-line refusal naming the body's advertised `reach:*` tags (or `"this body has no reach tags"`) |
| **`gaze` / `look_at`** | `gaze` → `head` → `root` | Rotates the resolved node toward the target within yaw/pitch clamp (soft yaw turn on `root` when only `root` exists) | Additive over idle | Always degrades cleanly to `head` → `root` |
| **`animate` / gesture** | optional glTF animation clip / morph expression | No matching clip/expression: does **not** distort the body or run humanoid VRMA retargeting; answers in one legible line (`"this body has no '<name>' clip — available: …"`) | Plays matching clip or expression | Legible one-line answer; zero distortion |
| **`ragdoll` / `knockdown`** | `root`, optional physics/joint tags | Rigid-body tumble using the body's bounds (or multi-node spring/rigid puffs for tagged child nodes); recovers smoothly back to `root` | Blends into author recover/stand clip if present | Always works (single rigid-body root fallback) |
| **`bodydrag`** | any tagged node or `root` | Pins/drags the addressed tagged node (or `root` rigid body), governed by the same consent/range rules as every other body | N/A | Unknown node falls back to `root` or refuses legibly |
| **`pose`** | any tag in body's own advertised tag map | Applies local rotation/offset to the named tagged node(s) | Overrides clip on addressed nodes | One-line refusal listing the body's advertised tags |
| **`nameplate` / `speech`** | `nameplate` (else bounds top) | Positions nameplate and speech bubble above `nameplate` node (or bounds top `+ 0.25 m`) | N/A | Always works |

## 5. One-Way Doors Guarded Up Front

1. **Pose wire format (`docs/reference/POSE-WIRE.md`):** Root transform + locomotion state are always present; joint pose overrides travel as an optional vocabulary-tagged block (e.g. `{ vocab: "tags" | "vrm1", joints: { ... } }`), never a closed humanoid bone list. Existing VRM packets remain wire-compatible as `vocab: "vrm1"` (default when omitted).
2. **Verb arguments (`reach`, `pose`, `gaze`, attachments):** Accept the body's own advertised tag names (e.g. `reach { limb: "puff_l", ... }`, not a hardcoded `["leftHand", "rightHand"]` enum in `shared/reachwire.js`).
3. **No closed rig-family enum:** Never introduce `family: "humanoid" | "quadruped" | "avian"` in protocol, wire, or server state.
4. **World content (`seat`, wearables, sockets):** Reference body tag names (`seat`, `head`, `reach:*`), never humanoid bone names.
5. **Provenance & non-forgery:** `tools/glb2vrm.ts` stays an explicit, opt-in biped compatibility preview and MUST NEVER silently overwrite or forge a native non-humanoid rig (preserving FC's native avian rig and Mica's unrigged quadrupeds).

## 6. Inventory of Existing Humanoid Privilege to Remove

Audit of current codebase sites assuming `vrm.humanoid` / `humanBones`:

- **Loader gate:** `client/lib/assets.js:244` (`throw new Error('not a VRM')`) rejects plain glTF/GLB wearables.
- **Avatar core:** `client/lib/avatar/avatar.js` (head/gaze, hips/root grounding, bone pose map, VRMA retargeting, `_humanoidBones()`).
- **Reach / IK:** `client/lib/avatar/reachbone.js` & `shared/reachwire.js` (hardcoded `leftHand`/`rightHand` chains).
- **Ragdoll / bodydrag:** `client/lib/ragdoll/ragdoll.js`, `ammodoll.js`, `bodydrag.js` (requires `getNormalizedBoneNode`).
- **XR & held items:** `client/lib/xr/xr.js`, `xr-scale.js`, `xrbody.js`, `client/lib/thingphysics.js` (direct `getNormalizedBoneNode` lookups without tag adapter).
- **Headless / MCPL:** `mcpl/rigbones.ts`, `mcpl/physics.ts`, `mcpl/agent.ts` (humanoid bone lookups for stature, reach, and body state).
- **Conversion tool:** `tools/glb2vrm.ts` (fixed humanoid Tripo map; must state honestly that VRM conversion is humanoid-only while non-humanoid GLBs are worn natively via tags).

## 7. Staged Rollout Plan

Each stage ships as a small, independently testable PR:

- **Design PR (this doc):** Agree on tag schema, verb geometric defaults, one-way doors, and dumb-cloud acceptance standard (seeking feedback from FC and Mica before freezing).
- **Stage 0 — Honest capability & fixture:**
  - Surface honest capability messages on avatar upload/conversion (never silently forging humanoid bones; non-humanoid GLBs remain preserved and wearable/placeable honestly).
  - Commit `shared/bodytags.js` (glTF tag reader + VRM auto-tag adapter) and the dumb-cloud GLB fixture (`test/fixtures/dumb-cloud.glb`).
- **Stage 1 — Loader + `walk` / `jump` / `nameplate`:**
  - Remove `client/lib/assets.js:244`'s `not a VRM` gate; route `avatar.js` & `mcpl/rigbones.ts` through `BodyTagMap`.
  - Cloud avatar wears, walks, jumps, speaks, shows nameplate, and survives reconnect.
- **Stage 2 — `sit` + `gaze`:**
  - Tag-driven `seat` socket placement and `gaze` → `head` → `root` fallback on browser & MCPL.
- **Stage 3 — `reach` + `pose`:**
  - Open `reach:<name>` chains (1-node effector + multi-node IK) in `shared/reachwire.js`, `reachbone.js`, and `mcpl/physics.ts`; vocabulary-tagged `pose` map.
- **Stage 4 — `animate` (gesture) + `ragdoll` / `bodydrag`:**
  - Honest one-line reply when a gesture/animation clip is absent (no VRMA distortion); rigid/tagged-node ragdoll & drag fallback. Full dumb-cloud CI acceptance suite turns green across every verb.

## 8. Open Questions for FC & Mica Before Freezing

1. **Tag authoring ergonomics:** Is per-node `extras.eidoverse.tags` (settable directly as Blender Custom Properties on bones/empties before GLB export) comfortable for authoring the crow and mineral feline, or is an external sidecar tag JSON also wanted in `-extras`?
2. **1-node vs chain `reach:*` bounds:** For non-arm effectors (beak, paw, wingtip, tail tip, cloud puff), does `{ nodes: [...], maxExtendM }` cover both rigid-limb IK and flexible/floating effectors cleanly?
3. **Missing gesture/clip reporting:** When an agent or human triggers an animation or gesture a body has no clip for, should the verb return `ok: true` with `visual: "none"` + a legible one-line note, or return a refusal? (Current lean: legible one-line note, zero body distortion.)

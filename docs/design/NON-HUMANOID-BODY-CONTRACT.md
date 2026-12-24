# Non-Humanoid Resident-Body Contract (`#14` Design)

*Status: Design + implementation PR (`#555`) closing `#14` — R7 folds in the `aim` (FK multi-aim) vs `ik` (position IK) split, creator-declared `stretch` (`1.0 | <factor> | "free"` with hard cap), and Rab's floating-mitten + FK-antenna dumb cloud fixture.*
*Companion: [AVATAR-DIRECTION.md](AVATAR-DIRECTION.md) (body ownership & wearer logs).*

## 1. Core Principle: No Body Types in the Engine, Only Tags

The engine MUST NOT encode privileged body categories (`isHumanoid`, `quadruped`, `avian`, `meshless`, etc.). Every resident body — humanoid, bird, quadruped, dragon, cloud of puffs, or meshless particle field — speaks the same tag contract:

1. **Creators tag joints/anchors on their glTF 2.0 / GLB asset** (`root`, `head`, `gaze`, `seat`, `pelvis`, `nameplate`, `reach:<name>`, `foot:<name>`, plus Slice 1's `contacts` in `#516` and Slice 2's bounds).
2. **VRM 1.0 `VRMC_vrm.humanoid.humanBones` becomes one automatic *source* of tags**, never a requirement or privilege. A VRM humanoid simply populates the same runtime `BodyTagMap` that a tagged glTF populates directly.
3. **Tags compose freely on a single node** (e.g., a feline paw may carry both `foot:front_l` and `reach:paw_l`).
4. **No engine-invented animation — creator clips only.** When a body defines its own glTF animation clips for a verb (`walk`, `hop`, `flap`, `peck`, `sit`, `lie`, …), those clips dispatch directly on its own skeleton. There are **no** engine-synthesized geometric animation defaults (no fake lean/bob/squash/stretch): if a verb asks for a clip the body does not have, it returns structured `applied: false` with the clips the body does have and leaves the body unchanged.
5. **No false success.** If a verb requires a tag or creator clip the body does not have, it returns a structured unsupported/refusal result (naming what the body *does* advertise) and leaves the body unchanged — never distorting the body, silently substituting `root`, or claiming success.
6. **Specific creature bodies and optional tag presets live in `-extras`, not in `-worlds`.** The engine privileges none of them.

## 2. Acceptance Standard: The Dumb Cloud Floor + Later Articulated Fixture

### 2.1 The Dumb Cloud Floor (runs on every PR in CI)

The baseline floor for `#14` is a tiny, deliberately dumb **cloud avatar GLB** test fixture committed in `-worlds` (`test/fixtures/dumb-cloud.glb`, ~34 KB; plus single-effector variant `test/fixtures/dumb-cloud-single.glb`, ~24 KB):

- **Geometry:** Faceted low-poly white puff cloud with dark gem eyes, rosy cheeks, smile, **two floating knit-colored mittens** (no drawn arms — unskinned invisible chains), and a **3-joint top antenna** — plain glTF 2.0 binary, **zero** `VRMC_vrm` extension, **zero** `humanBones`, **zero** animation clips.
- **Tags:** `root` (locomotion root node), `head` + `gaze` (cloud face/eyes), two floating-mitten IK chains `reach:mitten_l` and `reach:mitten_r` (`mode: "ik"`, `stretch: "free"`, capped `maxExtendM: 2.0`, authored contact frames), a 3-joint FK aim chain `reach:antenna` (`mode: "aim"`, weighted falloff toward the tip, per-joint bend clamps), `nameplate` (anchor above antenna), plus authored `contacts` (`cloud_top` social, `core` intimate). A second minimal variant (`test/fixtures/dumb-cloud-single.glb`) with a **single** `reach:antenna` proves pairing is never assumed (covering single-point effectors like `reach:beak`).
- **Closing acceptance (`#14`):** Three dumb clouds (Rab, Tycho, Hesperus) load into a world and run move, missing-clip honesty, and reach tests — including IK floating-mitten and FK antenna reaches *toward each other*, proving non-humanoid touch and personal space flow through consent — paired with a short **conformant-avatar doc** (tags, cardinality, clip names, and contact frames). The cloud fixture stays in CI on every PR as the permanent floor catching minimal non-humanoid privilege, so no PR can accidentally re-introduce a VRM or humanoid-hand assumption.

### 2.2 Articulated Non-Humanoid Fixture (later slice gate)

Because a rigid puff cloud cannot prove skinned long N-node chains, creator clip dispatch, multi-foot gaits, flexible tails, or articulated ragdoll, follow-up slices exercising those seams add at least one **tagged articulated non-humanoid test fixture** (e.g. a tiny pinned quadruped/avian test rig; exact form is operator/lead call once a slice needs it).

*(Artistic avatars — a nicer cloud, FC's native avian crow, Mica's mineral feline — and optional tag presets live in `-extras` later and are out of scope for `#14`.)*

## 3. glTF Tag Schema (`extras.eidoverse`)

Extends the `extras.eidoverse` namespace already shipped in Slice 1 (`shared/contact.js`, `#516`).

### 3.1 Per-node tags (canonical authoring form in Blender / glTF)

Any glTF node MAY carry `extras.eidoverse.tags` (an array of composed tag strings) plus optional effector/chain metadata:

```json
{
  "name": "PuffLeft",
  "translation": [-0.45, 1.0, 0.0],
  "extras": {
    "eidoverse": {
      "tags": ["reach:puff_l"],
      "reach": {
        "floating": true,
        "maxExtendM": 0.65,
        "contact": { "normal": [-1, 0, 0], "forward": [0, 0, 1], "standoffM": 0.08 }
      }
    }
  }
}
```

### 3.2 Asset-level declarations (`asset.extras.eidoverse.body`)

Optional root block for explicit N-node chains, contact frames, bounds overrides, and the **body-local clip map** (`clips`, mapping canonical/author verb names to glTF animation names):

```json
{
  "asset": {
    "version": "2.0",
    "extras": {
      "eidoverse": {
        "body": {
          "tags": {
            "root": "FelineRoot",
            "pelvis": "Pelvis",
            "seat": "Pelvis",
            "head": "Head",
            "gaze": "Head",
            "nameplate": "NameplateAnchor"
          },
          "chains": {
            "paw_l": {
              "nodes": ["Shoulder_L", "UpperArm_L", "Forearm_L", "Paw_L"],
              "restLengths": [0.18, 0.24, 0.22],
              "limits": { "maxBendDeg": [70, 120, 90] },
              "maxExtendM": 0.62,
              "contact": { "normal": [0, -1, 0], "forward": [0, 0, 1], "standoffM": 0.03 }
            },
            "tail_tip": {
              "nodes": ["Tail_1", "Tail_2", "Tail_3", "Tail_4", "Tail_Tip"],
              "maxExtendM": 0.85,
              "contact": { "normal": [0, 0, -1], "forward": [0, 1, 0], "standoffM": 0.02 }
            }
          },
          "clips": {
            "idle": "Feline_Idle",
            "walk": "Feline_Walk",
            "run": "Feline_Run",
            "sit": "Feline_Sit",
            "lie": "Feline_Lie",
            "jump": "Feline_Jump"
          }
        },
        "contacts": {
          "head": { "node": "Head", "offset": [0, 0.08, 0], "tier": "social", "tags": ["head"] },
          "back": { "node": "Spine_2", "offset": [0, 0.12, 0], "tier": "social", "tags": ["back"] },
          "chest": { "node": "Chest", "offset": [0, 0, 0.12], "tier": "intimate", "tags": ["torso"] },
          "paw_l": { "node": "Paw_L", "offset": [0, 0, 0], "tier": "social", "tags": ["paw"] }
        }
      }
    }
  }
}
```

### 3.3 Core Tag Vocabulary, Cardinality & Upload Admission

| Tag | Cardinality | Meaning | Duplicate / Admission Rule | Fallback when absent |
|---|---|---|---|---|
| `root` | Singular (0–1) | Avatar/scene locomotion root driven by placement & movement (**never** VRM `hips`) | Duplicate refuses at upload naming both nodes | glTF scene root |
| `head` | Singular (0–1) | Primary head / camera reference node (used by gaze & nameplate; extra anatomical heads remain ordinary untagged joints) | Duplicate refuses at upload naming both nodes | Top-center of body bounds (or `root + [0, 1.5, 0]` if meshless) |
| `gaze` | Singular (0–1) | Aim pivot for `gaze` / `look_at` (optional `eye_l` / `eye_r` sub-tags) | Duplicate refuses at upload naming both nodes | `head`, else `root` |
| `seat` | Singular (0–1) | Anchor placed onto a seat socket's origin when sitting | Duplicate refuses at upload naming both nodes | `pelvis`, else bottom-center of body bounds on `root` |
| `pelvis` | Singular (0–1) | Body core / hip pivot (supplied by VRM `hips` or quadruped pelvis; distinct from locomotion `root`) | Duplicate refuses at upload naming both nodes | `root` |
| `nameplate` | Singular (0–1) | Anchor above which nameplate & speech bubble float | Duplicate refuses at upload naming both nodes | Top of body bounds `+ 0.25 m` |
| `reach:<name>` | Repeatable (0..N) | Reach effector or articulated N-node chain; every `reach:*` is a first-class contact effector with the same consent and touch events as a hand, and **pairing is never assumed** (single-point `reach:beak` or `reach:puff` works identically to paired hands/wings) | Unique `<name>` per body; duplicate `reach:<name>` refuses naming both nodes. Composes with `foot:*` on the same node. | None (verb refuses naming advertised `reach:*` tags) |
| `foot:<name>` | Repeatable (0..N) | Ground contact / stride reference(s) (e.g. `foot:front_l`, `foot:back_r`) | Unique `<name>` per body; composes with `reach:*` on the same node | Bounds bottom `min.y` |
| `contact` / `contacts` | Repeatable (0..N) | Already shipped in Slice 1 (`shared/contact.js`, `#516`) | Per Slice 1 rules | Bounds-derived personal space (Slice 2) |

**Unknown tags & typo admission:** Unknown author-defined tags (outside the reserved prefixes) survive untouched in `BodyTagMap`, while **near-misses/typos on reserved core tags** (edit distance 1–2 against `root`, `head`, `gaze`, `seat`, `pelvis`, `nameplate`, `reach:*`, `foot:*`, e.g. `hed`, `raech:paw_l`, `namplate`) emit a loud upload warning naming the node and closest reserved tag so typos never silently vanish.

**Reach effectors & chains (`reach:*`) — Aim Chain (FK) vs. Position IK + Creator-Declared Stretch:**
- **Two reach primitives (`mode: "ik" | "aim"`):**
  - **`mode: "ik"` (Position IK, default for articulated limb chains):** Solves end-effector position (2-bone analytic for standard 2-segment limbs, CCD/FABRIK for arbitrary N-node chains) so hands, paws, tentacles, or floating mittens land on a target point.
  - **`mode: "aim"` (Multi-Aim FK chain):** Rotates each joint in the chain to point its tip toward the target with weighted falloff (`weights`, e.g. neck base a little, head/tip the most) clamped per joint (`limits.maxBendDeg`). Covers heads, beaks, antennas, tails, ears, and eyes — and unifies `gaze` as the shortest aim chain. Never stretches a neck or spine; if the tip still falls short of contact, the reply reports honestly how far short it came.
- **Creator-declared stretch (`stretch: 1.0 | <maxFactor> | "free"`):**
  - Default **`1.0`** (no stretch — skinned limbs never turn to taffy; the engine NEVER falls back to stretch on its own).
  - Numeric factor **`> 1.0`** (e.g. `1.25`) allows bounded stretchy IK along the chain, and **`"free"`** allows unskinned/floating chains (such as floating mittens) to translate/extend freely toward targets.
  - **Hard cap & consent:** Even `"free"` is strictly capped by `maxExtendM` (default hard ceiling `3.0 m`), and flows through the exact same range checks and consent gates as any hand — nobody can boop across the map.
- **Authored contact frame:** Every `reach:*` declares an optional contact frame `{ normal, forward, standoffM }` (defaulting to effector local `+Z` forward, `+Y` up, `0` standoff) so paw pads, mittens, beaks, antennas, wing tips, and tail tips orient cleanly against a target surface.
- **Free-floating vs. articulated:** 1-node translation is permitted **only** when the node is explicitly marked `floating: true` or `stretch: "free"`. Skinned/attached 1-node effectors default to `mode: "aim"` (rotate/aim in place) and NEVER detach from their parent mesh.
- **Arbitrary N-node chains:** Articulated chains support arbitrary length `N >= 1` (`nodes: [...]`) with optional `mode`, `weights`, `restLengths`, joint `limits`, `stretch`, and `maxExtendM` (no 2–3 node conceptual ceiling).

### 3.4 Automatic VRM 1.0 Tag Provider (Adapter, Not Requirement)

When an asset carries `VRMC_vrm.humanoid.humanBones`, a pure adapter (`shared/body-tags.js`) populates the same `BodyTagMap` automatically (explicit `extras.eidoverse` tags take precedence):

- **glTF scene root** → `root` (locomotion root — **never** `hips`, preventing double transforms and matching native glTF semantics)
- `hips` → `pelvis`, `seat`
- `head` → `head`, `gaze` (plus `leftEye` / `rightEye` if present)
- `leftUpperArm` → `leftLowerArm` → `leftHand` → `reach:leftHand`
- `rightUpperArm` → `rightLowerArm` → `rightHand` → `reach:rightHand`
- `leftFoot`, `rightFoot` → `foot:left`, `foot:right`
- `nameplate` → `head` `+ 0.35 m` (or bounds top `+ 0.25 m`)

A plain glTF without `VRMC_vrm` skips the VRM adapter and builds its `BodyTagMap` straight from `extras.eidoverse` + glTF bounds. Neither path sets an `isHumanoid` flag.

### 3.5 Optional Asset-Digest-Bound Sidecar Adapter (for `-extras` / existing meshes)

For existing or generated GLB bodies that cannot yet be safely re-exported in Blender, an optional **sidecar JSON** (e.g. `<asset>.tags.json` in `-extras`) MAY supply the exact same `extras.eidoverse` tag/chain/clip payload under strict cryptographic binding:

- The sidecar MUST declare `"sha256": "<exact lowercase hex SHA-256 of the GLB bytes>"`.
- The loader MUST verify the digest before applying any sidecar tags and **refuse loudly on mismatch** (never falling back to path- or filename-only matching).
- **Embedded-vs-sidecar conflict refusal (tags, chains, and clips):** Embedded `extras.eidoverse` inside the GLB is canonical. A verified sidecar MAY fill missing declarations, but any differing node, chain, cardinality, or clip value for the same semantic name MUST **refuse loudly and name both sources** — a digest match proves asset identity, not authority to silently rewrite embedded anatomy.
- The sidecar is an optional adapter and is not required to ship Commit 2 (timing is operator/lead call).

### 3.6 Worked Articulated Example — Mica's Mineral Feline

Demonstrates how a non-humanoid quadruped with zero humanoid bones expresses its full body cleanly under this contract:

- **Singular:** `root` (scene locomotion root), `pelvis` + `seat` (pelvis bone), `head` + `gaze` (head bone), `nameplate` (above ears).
- **Composed feet + reaches:** `foot:front_l` + `reach:paw_l` on `Paw_L`, `foot:front_r` + `reach:paw_r` on `Paw_R`, `foot:back_l` on `BackPaw_L`, `foot:back_r` on `BackPaw_R`.
- **Single-point & multi-node reaches:** `reach:nose` (neck→head→nose chain, contact normal forward), `reach:tail_tip` (5-node tail chain with rest lengths and bend limits).
- **Contacts:** `head`, `back`, `chest` (`intimate`), and `paw_l`/`paw_r`.
- **Clips:** `clips: { idle, walk, run, sit, lie, jump }` — creator clips dispatch first; calling an unauthored humanoid gesture like `wave` returns `applied: false` with the available clips list and leaves the body untouched.

*(Similarly, FC's native crow declares `root`, `head`, `gaze`, `seat`, `nameplate`, single-point `reach:beak`, paired `reach:wing_tip_l` / `reach:wing_tip_r`, and `clips: { idle, hop, flap, peck }` — with wing-tip and beak touches flowing through the exact same consent and touch events as any hand.)*

## 4. Verb-by-Verb Contract: Creator Clips, Structural Tag Actions, and Honest Refusals

**Clip-override rules (Second Life / VRChat lessons — no geometric animation defaults):**
1. **Fixed state slots, never whole-controller replacement:** The engine owns a fixed list of state slots (body modes plus `idle`, `walk`, `run`, `jump`, `fall`, `land`, `sit`, `lie`). A body's `clips` map fills slots one at a time — creators never replace the locomotion state machine (avoiding VRChat's GoGoLoco whole-layer shadowing scar).
2. **One clip per slot, owned by the body asset:** No second source can silently overwrite a slot; if a digest-bound sidecar declares a different clip, tag, or chain for an already-embedded semantic name, the conflict is refused naming both sources (§3.5).
3. **Explicit animation-layer priority stack (no Write Defaults flag):** Evaluation runs in deterministic order, with the higher layer winning per joint:
   `rest → current body-state clip → one active gesture overlay → explicit pose / reach / gaze IK → springs`
   - **Base state clip:** Joints not animated by the current body-state clip hold their rest pose (zero per-clip Write Defaults toggle to mix up).
   - **Gesture overlay:** Joints not animated by the active gesture overlay pass through the underlying walk/sit/idle state clip rather than snapping to rest. When the gesture stops, those joints return to the underlying state clip at its current time (no restart).
4. **Implicit per-joint mask:** Every clip owns *only* the joints it animates, so gesture overlays and `pose`/`reach`/`gaze` IK layer cleanly on top of locomotion without clobbering un-targeted bones.
5. **Locomotion vs. gestures on missing clips:** A missing clip is **never** a failure for locomotion (`walk`/`run`/`jump`/`sit` still move/place `root` and report `clip: "none"`). Only gesture verbs (`animate`) refuse with structured `{ ok: false, applied: false, code: "unsupported", available: [...] }` and leave the body unchanged. *(Optional later: variant lists per slot and speed-scaled walk playback.)*

| Verb | Tags / clips consulted | Behavior | Missing tags / clip (no false success) |
|---|---|---|---|
| **`walk` / `run` / `jump`** | `root`, optional `clips.walk`/`run`/`jump`, optional `foot:*` | Moves `root` along `MOVER` trajectory; plays matching creator clip when present (no engine-synthesized bob/lean/squash) | Always moves `root` (falls back to scene root) |
| **`sit`** | `seat` → `pelvis` → `root`, optional `clips.sit` | Places `seat` anchor (else `pelvis`, else bounds bottom-center on `root`) onto the seat socket transform; plays creator `sit` clip when present | Always places `root` at seat |
| **`reach`** | `reach:<name>` (`mode: "ik" \| "aim"`, optional `stretch`) | Dispatches by creator-declared `mode`: **`ik`** runs position IK (2-bone / CCD-FABRIK, honoring optional creator-declared `stretch: 1.0 \| <factor> \| "free"` capped by `maxExtendM`); **`aim`** runs weighted multi-aim FK with per-joint bend clamps (beaks, antennas, tails, heads — never stretching). Honors `contact` frame (`normal`, `forward`, `standoffM`). Every `reach:*` triggers identical consent & touch events. | Structured refusal (`ok: false`) naming the body's advertised `reach:*` tags (or `"this body has no reach tags"`) |
| **`gaze` / `look_at`** | `gaze` → `head` → `root` | Aims the resolved `gaze` node toward the target within a turn clamp | Degrades to `head` → `root` |
| **`animate` / gesture** | body-local `clips` map / glTF clips / morph expressions | Plays the matching creator clip (e.g. `hop`, `flap`, `peck`, `lie`) directly on the body's own skeleton (never runs humanoid VRMA retargeting) | Structured `{ ok: false, applied: false, code: "unsupported", available: [...] }` naming available creator clips; body unchanged |
| **`ragdoll` / `knockdown`** | `root`, `pelvis`, tagged bones | Per-tagged-bone colliders sized from the mesh; recovers cleanly to `root` (blends into creator recover clip if present) | Single rigid-body collider from bounds on `root` |
| **`bodydrag`** | explicitly named tagged node or `root` | Pins/drags the addressed tagged node (or `root` when omitted / `"root"`), governed by the same consent/range rules | Unknown target node name **refuses** (`ok: false`, listing advertised targets) — never silently drags `root` on a typo |
| **`pose`** | any tag in body's own advertised `BodyTagMap` | Applies local rotation/offset to the named tagged node(s) | Structured refusal (`ok: false`) listing the body's advertised tags |
| **`nameplate` / `speech`** | `nameplate` (else bounds top) | Positions nameplate and speech bubble on the `nameplate` tag (or bounds top `+ 0.25 m`) | Always works |

## 5. One-Way Doors Guarded Up Front

1. **Pose wire format (`docs/reference/POSE-WIRE.md`):** Root transform + locomotion state are always present; joint pose overrides travel as an optional vocabulary-tagged block (e.g. `{ vocab: "tags" | "vrm1", joints: { ... } }`), never a closed humanoid bone list. Existing VRM packets remain wire-compatible as `vocab: "vrm1"` (default when omitted).
2. **Verb arguments (`reach`, `pose`, `gaze`, attachments):** Accept the body's own advertised tag names (e.g. `reach { limb: "beak", ... }` or `reach { limb: "paw_l", ... }`, never a hardcoded `["leftHand", "rightHand"]` enum in `shared/reach-wire.js`).
3. **No closed rig-family enum:** Never introduce `family: "humanoid" | "quadruped" | "avian"` in protocol, wire, or server state.
4. **World content (`seat`, wearables, sockets):** Reference body tag names (`seat`, `head`, `reach:*`), never humanoid bone names.
5. **Provenance & non-forgery:** `tools/glb2vrm.ts` stays an explicit, opt-in biped compatibility preview and MUST NEVER silently overwrite or forge a native non-humanoid rig (preserving FC's native avian rig and Mica's mineral feline).

## 6. Inventory of Existing Humanoid Privilege to Remove

Audit of current codebase sites assuming `vrm.humanoid` / `humanBones` (~30 non-test files):

- **Loader gate:** `client/lib/assets.js:244` (`throw new Error('not a VRM')`) rejects plain glTF/GLB wearables.
- **Avatar core:** `client/lib/avatar/avatar.js` (head/gaze, hips/root grounding, bone pose map, VRMA retargeting, `_humanoidBones()`).
- **Reach / IK:** `client/lib/avatar/reach-bone.js` & `shared/reach-wire.js` (hardcoded `leftHand`/`rightHand` chains).
- **Ragdoll / bodydrag:** `client/lib/ragdoll/ragdoll.js`, `ammo-ragdoll.js`, `body-drag.js` (requires `getNormalizedBoneNode`).
- **XR & held items:** `client/lib/xr/xr.js`, `xr-scale.js`, `xr-body.js`, `client/lib/hand-actions.js` (direct `getNormalizedBoneNode` lookups without tag adapter).
- **Headless / MCPL:** `mcpl/rig-bones.ts`, `mcpl/physics.ts`, `mcpl/agent.ts` (humanoid bone lookups for stature, reach, and body state).
- **Conversion tool:** `tools/glb2vrm.ts` (fixed humanoid Tripo map; must state honestly that VRM conversion is humanoid-only while non-humanoid GLBs are worn natively via tags).

## 7. Single-PR Commit Plan (`#555` Closes `#14`)

Per Rab's ruling, both the design doc and implementation ship together in **`#555`** as five focused, bisectable commits:

1. **Commit 1 — Design contract (this doc, R6):** Freeze tag schema, `root` ≠ `hips`, cardinality/admission rules, contact frames & N-node chains, SL-style per-slot clip overrides + explicit layer stack (`rest → body-state → gesture → pose/IK → springs`), embedded-vs-sidecar conflict refusal across tags/chains/clips, honest refusals, and three-cloud acceptance.
2. **Commit 2 — Loader, clip map & placement:** `shared/body-tags.js` (glTF tag reader + VRM auto-tag adapter with scene root → `root` and `hips` → `pelvis`/`seat`, duplicate singular refusal naming both nodes, reserved-tag typo warnings), dumb-cloud GLB fixtures (paired + single-puff), remove `client/lib/assets.js:244`'s `not a VRM` gate, route `avatar.js` & `mcpl/rig-bones.ts` through `BodyTagMap`, per-slot `clips` map (`clip: "none"` on missing locomotion, structured `applied: false` on missing gesture), root placement to spawn/seat, and nameplate on its `nameplate` tag.
3. **Commit 3 — Aim Chain (FK), Stretchy Position IK & gaze:** Unified solver (`shared/body-reach.js`) implementing weighted multi-aim FK (`mode: "aim"`, per-joint clamps) and position IK (`mode: "ik"`, 2-bone + CCD/FABRIK with creator-declared `stretch: 1.0 | <factor> | "free"` capped by `maxExtendM`) over any tagged `reach:*` chain honoring authored contact frames across `shared/reach-wire.js`, `reach-bone.js`, and `mcpl/physics.ts`; single-point (`antenna`/`beak`) and floating-mitten consent/touch parity rows; clamped `gaze` via the same aim primitive; vocabulary-tagged `pose`.
4. **Commit 4 — Ragdoll & `bodydrag`:** Per-tagged-bone colliders sized from the mesh for ragdoll (single root bounds fallback when untagged) and strict `bodydrag` target validation (refusing unknown targets).
5. **Commit 5 — Three-cloud acceptance test & conformance doc:** Three dumb clouds (Rab, Tycho, Hesperus) running move and mutual-reach consent tests in CI, plus the short conformant-avatar guide (tags, cardinality, clip names, contact frames). Closes `#14`.

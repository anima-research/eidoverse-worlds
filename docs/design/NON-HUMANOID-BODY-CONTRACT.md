# Non-Humanoid Resident-Body Contract (`#14` Design)

*Status: Revised design PR folding in FC and Mica's reviews (R3) before freeze & Stage 0.*
*Companion: [AVATAR-DIRECTION.md](AVATAR-DIRECTION.md) (body ownership & wearer logs).*

## 1. Core Principle: No Body Types in the Engine, Only Tags

The engine MUST NOT encode privileged body categories (`isHumanoid`, `quadruped`, `avian`, `meshless`, etc.). Every resident body — humanoid, bird, quadruped, dragon, cloud of puffs, or meshless particle field — speaks the same tag contract:

1. **Creators tag joints/anchors on their glTF 2.0 / GLB asset** (`root`, `head`, `gaze`, `seat`, `pelvis`, `nameplate`, `reach:<name>`, `foot:<name>`, plus Slice 1's `contacts` in `#516` and Slice 2's bounds).
2. **VRM 1.0 `VRMC_vrm.humanoid.humanBones` becomes one automatic *source* of tags**, never a requirement or privilege. A VRM humanoid simply populates the same runtime `BodyTagMap` that a tagged glTF populates directly.
3. **Tags compose freely on a single node** (e.g., a feline paw may carry both `foot:front_l` and `reach:paw_l`).
4. **Creator clips win before geometric defaults.** When a body defines its own glTF animation clips for a verb (`walk`, `hop`, `flap`, `peck`, `sit`, `lie`, …), those clips dispatch directly on its own skeleton before any geometric fallback runs.
5. **No false success.** If a verb requires a tag or creator clip the body does not have, it returns a structured unsupported/refusal result (naming what the body *does* advertise) and leaves the body unchanged — never distorting the body, silently substituting `root`, or claiming success.
6. **Specific creature bodies and optional tag presets live in `-extras`, not in `-worlds`.** The engine privileges none of them.

## 2. Acceptance Standard: The Dumb Cloud Floor + Later Articulated Fixture

### 2.1 The Dumb Cloud Floor (runs on every PR in CI)

The baseline floor for `#14` is a tiny, deliberately dumb **cloud avatar GLB** test fixture committed in `-worlds` (e.g. `test/fixtures/dumb-cloud.glb`, `< 4 KB`):

- **Geometry:** 4 simple puff meshes (main body puff, head puff, two side puffs) — plain glTF 2.0 binary, **zero** `VRMC_vrm` extension, **zero** `humanBones`, **zero** animation clips.
- **Tags:** `root` (locomotion root node), `head` + `gaze` (head puff), `reach:puff_l` and `reach:puff_r` (marked `floating: true` as 1-node free-floating effectors with authored contact frames), `nameplate` (anchor above top puff), plus two authored `contacts` (`puff_top` social, `core` intimate). A second minimal variant with a **single** `reach:puff` proves pairing is never assumed (covering single-point effectors like `reach:beak`).
- **Floor bar:** Every body verb (`walk`, `jump`, `sit`, `reach`, `gaze`, `animate`/gesture, `ragdoll`, `pose`, `bodydrag`, plus `nameplate`/speech/reconnect) runs against the dumb cloud on every PR in CI. The cloud is **necessary, not sufficient**: it is the permanent CI floor catching minimal non-humanoid privilege, so no PR can accidentally re-introduce a VRM or humanoid-hand assumption.

### 2.2 Articulated Non-Humanoid Fixture (later slice gate)

Because a rigid puff cloud cannot prove skinned N-node chains, creator clip dispatch, multi-foot gaits, flexible tails, or articulated ragdoll, the slices that implement those seams (Stages 3–4 and follow-ups) add at least one **tagged articulated non-humanoid test fixture** (e.g. a tiny pinned quadruped/avian test rig; exact form is operator/lead call once a slice needs it).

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

**Reach effectors & chains (`reach:*`):**
- **Authored contact frame:** Every `reach:*` declares an optional contact frame `{ normal, forward, standoffM }` (defaulting to effector local `+Z` forward, `+Y` up, `0` standoff) so paw pads, beaks, wing tips, and tail tips orient cleanly against a target surface.
- **Free-floating vs. articulated:** 1-node translation is permitted **only** when the node is explicitly marked `floating: true` (e.g., a cloud puff). Skinned/attached 1-node effectors rotate/aim in place and NEVER detach from their parent mesh.
- **Arbitrary N-node chains:** Articulated chains support arbitrary length `N >= 2` (`nodes: [...]`) with optional `restLengths`, joint `limits`, and `maxExtendM` (no 2–3 node conceptual ceiling).

### 3.4 Automatic VRM 1.0 Tag Provider (Adapter, Not Requirement)

When an asset carries `VRMC_vrm.humanoid.humanBones`, a pure adapter (`shared/bodytags.js`) populates the same `BodyTagMap` automatically (explicit `extras.eidoverse` tags take precedence):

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
- Embedded `extras.eidoverse` inside the GLB remains the canonical format; the sidecar is an optional adapter and is not required to ship Stage 0 (timing is operator/lead call).

### 3.6 Worked Articulated Example — Mica's Mineral Feline

Demonstrates how a non-humanoid quadruped with zero humanoid bones expresses its full body cleanly under this contract:

- **Singular:** `root` (scene locomotion root), `pelvis` + `seat` (pelvis bone), `head` + `gaze` (head bone), `nameplate` (above ears).
- **Composed feet + reaches:** `foot:front_l` + `reach:paw_l` on `Paw_L`, `foot:front_r` + `reach:paw_r` on `Paw_R`, `foot:back_l` on `BackPaw_L`, `foot:back_r` on `BackPaw_R`.
- **Single-point & multi-node reaches:** `reach:nose` (neck→head→nose chain, contact normal forward), `reach:tail_tip` (5-node tail chain with rest lengths and bend limits).
- **Contacts:** `head`, `back`, `chest` (`intimate`), and `paw_l`/`paw_r`.
- **Clips:** `clips: { idle, walk, run, sit, lie, jump }` — creator clips dispatch first; calling an unauthored humanoid gesture like `wave` returns `applied: false` with the available clips list and leaves the body untouched.

*(Similarly, FC's native crow declares `root`, `head`, `gaze`, `seat`, `nameplate`, single-point `reach:beak`, paired `reach:wing_tip_l` / `reach:wing_tip_r`, and `clips: { idle, hop, flap, peck }` — with wing-tip and beak touches flowing through the exact same consent and touch events as any hand.)*

## 4. Verb-by-Verb Contract: Creator Clips, Geometric Defaults, and Honest Refusals

**Dispatch precedence:** (1) matching entry in the body's `clips` map (or same-named glTF animation clip) wins first; (2) otherwise, if the verb has a documented geometric default on the body's tags, it runs that geometric default; (3) otherwise, the verb returns a structured refusal/unsupported response and leaves the body unchanged.

| Verb | Tags / clips consulted | With creator clip (wins first) | Geometric default (tags present, no clip) | Missing tags / clip (no false success) |
|---|---|---|---|---|
| **`walk` / `run` / locomotion** | `clips.walk`/`run`, `root`, optional `foot:*` | Plays matching author glTF/VRMA clip layered over `root` motion | `root` translation along `MOVER` path + subtle velocity lean/bob on `root` | Always works (falls back to scene root) |
| **`jump`** | `clips.jump`/`air`/`land`, `root` | Plays author jump/air/land clip | Parabolic `root` trajectory (`MOVER` gravity) + gentle vertical squash/stretch on `root` | Always works |
| **`sit`** | `clips.sit`, `seat` → `pelvis` → `root` | Plays author `sit` clip anchored at `seat` | Places `seat` anchor (else `pelvis`, else bounds bottom-center on `root`) onto seat socket transform | Always works |
| **`reach`** | `reach:<name>` (single-point or N-node chain) | Blends over idle/locomotion | Drives named `reach:*` chain toward target honoring `contact` frame (`normal`, `forward`, `standoffM`), `restLengths`, `limits`, `maxExtendM`; 1-node translation ONLY when `floating: true` (never detaches skinned limbs). Same consent & touch events for every `reach:*` (beak, wing tip, paw, puff, hand). | Structured refusal (`ok: false`) naming the body's advertised `reach:*` tags (or `"this body has no reach tags"`) |
| **`gaze` / `look_at`** | `gaze` → `head` → `root` | Additive over idle | Rotates resolved node toward target within yaw/pitch clamp (soft yaw turn on `root` when only `root` exists) | Always degrades cleanly to `head` → `root` |
| **`animate` / gesture** | body-local `clips` map / glTF clips / morph expressions | Dispatches matching creator clip (e.g. `hop`, `flap`, `peck`, `lie`) directly on the body's own skeleton | None (never distorts body or forces humanoid VRMA retargeting) | Structured `{ ok: false, applied: false, code: "unsupported", available: [...] }` naming available creator clips; body unchanged |
| **`ragdoll` / `knockdown`** | `root`, `pelvis`, optional physics/joint tags | Blends into author recover/stand clip if present | Rigid-body tumble on `root` bounds (or articulated/multi-node physics on tagged chains in later slices); recovers cleanly to `root` | Always works (single rigid-body root fallback) |
| **`bodydrag`** | explicitly named tagged node or `root` | N/A | Pins/drags the addressed tagged node (or `root` when omitted / `"root"`), governed by the same consent/range rules | Unknown target node name **refuses** (`ok: false`, listing advertised targets) — never silently drags `root` on a typo |
| **`pose`** | any tag in body's own advertised `BodyTagMap` | Overrides clip on addressed nodes | Applies local rotation/offset to the named tagged node(s) | Structured refusal (`ok: false`) listing the body's advertised tags |
| **`nameplate` / `speech`** | `nameplate` (else bounds top) | N/A | Positions nameplate and speech bubble above `nameplate` node (or bounds top `+ 0.25 m`) | Always works |

## 5. One-Way Doors Guarded Up Front

1. **Pose wire format (`docs/reference/POSE-WIRE.md`):** Root transform + locomotion state are always present; joint pose overrides travel as an optional vocabulary-tagged block (e.g. `{ vocab: "tags" | "vrm1", joints: { ... } }`), never a closed humanoid bone list. Existing VRM packets remain wire-compatible as `vocab: "vrm1"` (default when omitted).
2. **Verb arguments (`reach`, `pose`, `gaze`, attachments):** Accept the body's own advertised tag names (e.g. `reach { limb: "beak", ... }` or `reach { limb: "paw_l", ... }`, never a hardcoded `["leftHand", "rightHand"]` enum in `shared/reachwire.js`).
3. **No closed rig-family enum:** Never introduce `family: "humanoid" | "quadruped" | "avian"` in protocol, wire, or server state.
4. **World content (`seat`, wearables, sockets):** Reference body tag names (`seat`, `head`, `reach:*`), never humanoid bone names.
5. **Provenance & non-forgery:** `tools/glb2vrm.ts` stays an explicit, opt-in biped compatibility preview and MUST NEVER silently overwrite or forge a native non-humanoid rig (preserving FC's native avian rig and Mica's mineral feline).

## 6. Inventory of Existing Humanoid Privilege to Remove

Audit of current codebase sites assuming `vrm.humanoid` / `humanBones` (~30 non-test files):

- **Loader gate:** `client/lib/assets.js:244` (`throw new Error('not a VRM')`) rejects plain glTF/GLB wearables.
- **Avatar core:** `client/lib/avatar/avatar.js` (head/gaze, hips/root grounding, bone pose map, VRMA retargeting, `_humanoidBones()`).
- **Reach / IK:** `client/lib/avatar/reachbone.js` & `shared/reachwire.js` (hardcoded `leftHand`/`rightHand` chains).
- **Ragdoll / bodydrag:** `client/lib/ragdoll/ragdoll.js`, `ammodoll.js`, `bodydrag.js` (requires `getNormalizedBoneNode`).
- **XR & held items:** `client/lib/xr/xr.js`, `xr-scale.js`, `xrbody.js`, `client/lib/thingphysics.js` (direct `getNormalizedBoneNode` lookups without tag adapter).
- **Headless / MCPL:** `mcpl/rigbones.ts`, `mcpl/physics.ts`, `mcpl/agent.ts` (humanoid bone lookups for stature, reach, and body state).
- **Conversion tool:** `tools/glb2vrm.ts` (fixed humanoid Tripo map; must state honestly that VRM conversion is humanoid-only while non-humanoid GLBs are worn natively via tags).

## 7. Staged Rollout Plan

Each stage ships as a small, independently testable PR:

- **Design PR (this doc):** Freeze tag schema, cardinality/admission rules, contact frames & N-node chains, clip map precedence, honest refusals, optional SHA-256 sidecar, and dumb-cloud floor + articulated-fixture gate.
- **Stage 0 — Honest capability & fixtures:**
  - Surface honest capability messages on avatar upload/conversion (never silently forging humanoid bones; refuse duplicate singular tags naming both nodes; warn on reserved-tag typos).
  - Commit `shared/bodytags.js` (glTF tag reader + VRM auto-tag adapter with scene root → `root` and `hips` → `pelvis`/`seat`) and the dumb-cloud GLB fixtures (paired-puff + single-puff variants in `test/fixtures/`).
- **Stage 1 — Loader + `walk` / `jump` / `nameplate`:**
  - Remove `client/lib/assets.js:244`'s `not a VRM` gate; route `avatar.js` & `mcpl/rigbones.ts` through `BodyTagMap`.
  - Cloud avatar wears, walks, jumps, speaks, shows nameplate, and survives reconnect.
- **Stage 2 — `sit` + `gaze`:**
  - Tag-driven `seat` socket placement and `gaze` → `head` → `root` fallback on browser & MCPL.
- **Stage 3 — `reach` + `pose`:**
  - Open `reach:<name>` chains (free-floating 1-node effectors + arbitrary N-node articulated IK with contact frames, rest lengths, and joint limits) in `shared/reachwire.js`, `reachbone.js`, and `mcpl/physics.ts`; vocabulary-tagged `pose` map; single-point (`beak`/`puff`) and wing-tip consent/touch parity rows.
- **Stage 4 — `animate` (creator clip dispatch) + `ragdoll` / `bodydrag`:**
  - Body-local `clips` map (creator clips win first; structured `applied: false` refusal with available clips when missing); strict `bodydrag` target validation (refuse unknown targets); rigid/articulated ragdoll fallback. Full dumb-cloud CI floor turns green across every verb, with the tagged articulated fixture gating skinned chains, multi-foot gaits, creator clip dispatch, and flexible tails.

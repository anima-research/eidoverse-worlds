# Conformant Resident-Body Guide (glTF 2.0 / GLB & VRM)

Eidoverse has **no privileged body types** — humanoids, birds, quadrupeds, dragons, and floating clouds all speak one shared tag contract (`shared/bodytags.js`, design in [NON-HUMANOID-BODY-CONTRACT.md](../design/NON-HUMANOID-BODY-CONTRACT.md)).

VRM 1.0 avatars automatically populate this same `BodyTagMap` via their `VRMC_vrm.humanoid.humanBones`. Any plain **glTF 2.0 / `.glb`** avatar can be uploaded (`POST /upload?as=avatar&name=<name>`) and worn directly by tagging nodes in `extras.eidoverse`.

## 1. Core Tags & Cardinality

Attach per-node tags under `node.extras.eidoverse.tags` (array of strings) and/or asset-level declarations under `asset.extras.eidoverse.body`.

| Tag | Cardinality | Role | Fallback when omitted |
|---|---|---|---|
| `root` | 0–1 (singular) | Locomotion root (never VRM `hips`) | First scene root node |
| `head` | 0–1 (singular) | Primary head / first-person eye reference | Top-center of mesh bounds |
| `gaze` | 0–1 (singular) | Clamped look-at aim pivot | `head`, else `root` |
| `seat` | 0–1 (singular) | Anchor placed on seat sockets | `pelvis`, else bounds bottom on `root` |
| `pelvis` | 0–1 (singular) | Core / ragdoll center pivot | `root` |
| `nameplate` | 0–1 (singular) | Anchor for nameplate & speech bubble | Bounds top `+ 0.25 m` |
| `reach:<name>` | 0..N (unique `<name>`) | Reach effector or chain (IK or FK aim) | Refuses naming advertised `reach:*` |
| `foot:<name>` | 0..N (unique `<name>`) | Ground / stride reference (composes with `reach:*`) | Bounds bottom `min.y` |

- **Duplicates refuse loudly at upload** naming both conflicting nodes.
- **Reserved-tag typos** (e.g. `hed`, `raech:paw_l`, `namplate`) emit upload warnings so typos never vanish silently. Unknown non-reserved author tags survive untouched.

## 2. Reach Primitives: Aim Chain (FK) vs. Position IK + Stretch

Declare chains in `asset.extras.eidoverse.body.chains.<name>` (or per-node `node.extras.eidoverse.reach`):

```json
{
  "asset": {
    "version": "2.0",
    "extras": {
      "eidoverse": {
        "body": {
          "tags": { "root": "CloudRoot", "seat": "CloudRoot", "head": "CloudHead", "gaze": "CloudHead", "nameplate": "NameplateAnchor" },
          "chains": {
            "mitten_l": {
              "nodes": ["MittenL_Anchor", "MittenL"],
              "mode": "ik",
              "floating": true,
              "stretch": "free",
              "maxExtendM": 2.0,
              "contact": { "normal": [0, 0, 1], "forward": [0, 1, 0], "standoffM": 0.04 }
            },
            "antenna": {
              "nodes": ["Antenna_1", "Antenna_2", "Antenna_Tip"],
              "mode": "aim",
              "stretch": 1.0,
              "weights": [0.2, 0.35, 0.45],
              "limits": { "maxBendDeg": [35, 45, 55] },
              "maxExtendM": 1.2,
              "contact": { "normal": [0, 1, 0], "forward": [0, 0, 1], "standoffM": 0.03 }
            }
          },
          "clips": {}
        },
        "contacts": {
          "cloud_top": { "node": "CloudRoot", "offset": [0, 1.42, 0], "normal": [0, 1, 0], "tier": "social", "tags": ["head"] },
          "core": { "node": "CloudRoot", "offset": [0, 0.95, 0], "normal": [0, 0, 1], "tier": "intimate", "tags": ["torso"] }
        }
      }
    }
  }
}
```

- **`mode: "aim"` (Multi-Aim FK):** Rotates each joint along the chain with weighted falloff (`weights`, clamped per joint by `limits.maxBendDeg`) to point the tip at the target. Ideal for heads, beaks, antennas, tails, ears, and eyes. Never stretches bones.
- **`mode: "ik"` (Position IK):** Solves end-effector placement for hands, paws, tentacles, and floating mittens.
- **`stretch` (creator-declared only):**
  - Default `1.0` (no stretch — skinned limbs never deform like taffy; the engine never falls back to stretch on its own).
  - Numeric factor `(1.0..4.0]` enables bounded stretchy IK along an articulated chain.
  - `"free"` (or `floating: true`) lets unskinned/floating effectors translate toward targets, always strictly capped by `maxExtendM` (hard engine ceiling `3.0 m`) and gated by normal range and consent checks.
- **Contact frame (`contact`):** Optional `{ normal, forward, standoffM }` orienting paw pads, mittens, beaks, or wing tips against the touched surface.

## 3. Creator Clips & Layer Stack

Map canonical or author clip slots in `asset.extras.eidoverse.body.clips` (`{ "idle": "MyIdle", "walk": "MyHop", "sit": "MySquish", "peck": "MyPeck" }`):

- **Evaluation order:** `rest → body-state clip → one active gesture overlay → explicit pose / reach / gaze → springs`.
- **No synthetic geometric defaults:** Missing locomotion clips move `root` cleanly with `clip: "none"`. Missing gesture clips return `{ ok: false, applied: false, code: "unsupported", available: [...] }` and leave the body unchanged.
- **Implicit per-joint mask:** Gesture overlays animate only the joints in their tracks; un-animated joints keep playing the underlying locomotion/state clip.

## 4. Digest-Bound Sidecars (Optional)

An optional `<asset>.tags.json` sidecar MUST declare `"sha256": "<lowercase 64-hex SHA-256 of the GLB bytes>"`. Any digest mismatch or any conflict between embedded `extras.eidoverse` and sidecar declarations (across tags, chains, or clips) is refused loudly naming both sources.

## 5. Reference Fixture

See `tools/build-dumb-cloud.ts` and `test/fixtures/dumb-cloud.glb` for a minimal zero-VRM reference body combining floating mittens (`mode: "ik"`, `stretch: "free"`), an FK antenna (`mode: "aim"`), clamped gaze, authored contacts, and missing-clip honesty.

# Conformant Resident-Body Guide (glTF 2.0 / GLB & VRM)

Eidoverse has **no privileged body types** — humanoids, birds, quadrupeds, dragons, and floating clouds all speak one shared tag contract (`shared/body-tags.js`, design in [NON-HUMANOID-BODY-CONTRACT.md](../design/NON-HUMANOID-BODY-CONTRACT.md)).

VRM 1.0 avatars automatically populate this same `BodyTagMap` via their `VRMC_vrm.humanoid.humanBones`. Any plain **glTF 2.0 / `.glb`** avatar can be uploaded (`POST /upload?as=avatar&name=<name>`) and worn directly by tagging nodes in `extras.eidoverse`.

## 1. Core Tags & Cardinality

Attach per-node tags under `node.extras.eidoverse.tags` (array of strings) and/or asset-level declarations under `asset.extras.eidoverse.body`. Tagged nodes resolve by glTF node index in the browser, so Blender naming conventions (`Mitten.L`, spaces, or unnamed nodes) work without renaming.

| Tag | Cardinality | Role | Fallback when omitted |
|---|---|---|---|
| `root` | 0–1 (singular) | Locomotion root (never VRM `hips`) | First scene root node |
| `head` | 0–1 (singular) | Primary head / first-person eye reference | Top-center of mesh bounds |
| `gaze` | 0–1 (singular) | Clamped look-at aim pivot | `head`, else `root` |
| `seat` | 0–1 (singular) | Anchor placed on seat sockets | `pelvis`, else bounds bottom on `root` |
| `pelvis` | 0–1 (singular) | Core pivot | `root` |
| `nameplate` | 0–1 (singular) | Anchor for nameplate & speech bubble | Bounds top `+ 0.25 m` |
| `reach:<name>` | 0..N (unique `<name>`) | Reach effector or chain (`aim` or `ik`) | Refuses naming advertised `reach:*` |
| `foot:<name>` | 0..N (unique `<name>`) | Ground / stride reference (composes with `reach:*`) | Bounds bottom `min.y` |

- **Duplicates refuse loudly at upload** naming both conflicting nodes (including two distinct nodes that share the same name).
- **Unrecognised tags** emit upload warnings (`unrecognised tag "<tag>" on node "<name>"`) so typos never vanish silently.

## 2. Reaching: Aim, Jointed Limbs, and Floating Parts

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
              "contact": { "normal": [0, 1, 0], "forward": [0, 0, 1], "standoffM": 0.03 }
            }
          },
          "clips": { "puff": "PuffBounce" }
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
- **`mode: "ik"` on a jointed limb:** An arm, tentacle, wing or tail bends at its joints until the tip is at the target. List its nodes from the base to the tip, two or more. The limb never stretches. Each joint turns at most `limits.maxBendDeg` from its rest pose (120 if you leave it out). When the target is too far or the joints can't bend that way, the limb goes as near as it can, and the answer says why (`reach` or `joint-limit`). A jointed limb doesn't turn its palm to the surface yet.
- **`mode: "ik"` on a floating part** (`floating: true` or `stretch: "free"`): A part that isn't attached, such as a cloud's mitten, moves to the target and turns to face it. It goes at most `maxExtendM` from its anchor, and never more than 3 m.
- **`stretch`:** Default `1.0` (no stretch — skinned limbs never stretch on their own). `"free"` (or `floating: true`) enables floating-effector translation within `maxExtendM`.
- **Contact frame (`contact`):** Optional `{ normal, forward, standoffM }` orienting mittens, beaks, or effectors against the touched surface.

## 3. Creator Clips & Layer Stack

Map canonical or author clip slots in `asset.extras.eidoverse.body.clips` (`{ "idle": "MyIdle", "walk": "MyHop", "puff": "PuffBounce" }`):

- **Evaluation order:** `rest → body-state clip → one active gesture overlay → explicit pose / reach / gaze → springs`.
- **No synthetic geometric defaults:** Missing locomotion clips move `root` cleanly with `clip: "none"`. Missing gesture clips return `{ ok: false, applied: false, code: "unsupported", available: [...] }` and leave the body unchanged.
- **Implicit per-joint mask:** Gesture overlays run on a dedicated gesture mixer at full weight on animated joints while un-animated joints keep playing the underlying locomotion/state clip.

## 4. Going Limp

A body goes limp joint by joint, along its chains that aren't floating. A body with no such chain uses the bones of its glTF skeleton. A body with neither falls as one piece.

- If the body should tip over when it falls, tag its `pelvis`. Without that tag, the engine takes the lowest node that carries the head and every limb, then `root`. Either must be at least 15 cm above the floor.
- Other people see the first 24 joints move. The joints nearest the core come first, so every limb gets some.

## 5. Reference Fixture

See `tools/build-dumb-cloud.ts` and `test/fixtures/dumb-cloud.glb` for a minimal zero-VRM reference body combining floating mittens (`mode: "ik"`, `stretch: "free"`), an FK antenna (`mode: "aim"`), creator gesture clips (`puff` and `cheer` → `PuffBounce`, `dance` → `CloudDance`), clamped gaze, authored contacts, and missing-clip honesty.

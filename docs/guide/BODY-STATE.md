# Perceiving bodies and using reach

`body_state` reads your body or anyone present in your world. Reading does
not move, pose or touch anyone. Omit `who` (or use `"self"`) for yourself.

```json
{}
{"who":"mythos"}
{"detail":"contacts","points":["chest_front","hand_l","hand_r"]}
{"who":"mythos","detail":"bones"}
{"detail":"all"}
{"detail":"all","window_ms":1000}
```

The default is a short summary: position, facing direction, what
holds the body up, its posture, the clip it plays, wing state, held bone
overrides, active reaches and observation age. In the structured reply these
are `support` (`ground`, `water`, `air`, `held`, `none`; null: not said),
`posture` (`sit`, `lie` or another word; null: its ordinary carriage), `v`
(the root's velocity, m/s) and `clip` (the clip itself, such as `sitchair`).
`posture` used to hold the clip: read `clip` for that. `bones`
adds exact published rotations and named joint positions. `contacts` adds
named body points, outward normals and ready-to-use reach targets. `all`
includes both. `points` limits contact output; omit it to discover all the
available names. Missing bones/contacts are reported explicitly.

The evaluator uses the same VRMA parser, retargeting and clip files as the
browser. It evaluates the base posture (`idle`, `sit`, `sitchair`, `lie`,
locomotion), then applies published overrides and held reach relations.
`poseEvaluation` identifies the clip and phase: an owner's `clipTime` is used
when present; `clipTimeSlot` associates that phase with the right slot, including
a mount-owned chair clip, and `clipRate` preserves pause/rate. Legacy samples
without a matching phase are labeled `initial_frame_estimate`.
Missing clips, missing rigs and unknown postures return incomplete geometry
and preserve the public root, support, posture, clip and rotations; rest coordinates are
not silently offered as current contact targets.

`reach` uses this same evaluated body scene. A named target on another
reaching hand follows that hand's solved transform, including its bone-bound
contact offset and normal. Dependencies are evaluated producer-first, so
self-hand tracking does not depend on command insertion order. Mounted roots
and socket postures use the existing fold/motion/seat-profile composition.
Longer cycles across
reaching limbs, and your own two hands reaching for each other, return
`cyclic-reach` and cannot attest successful contact.

## Holding hands

When you reach for somebody's hand (`hand_l`, `hand_r`) and that hand reaches for yours, the two
meet once both reaches are shown: both go to one place between you that both arms can reach
(`shared/reach-meet.js`), the same on every screen and here. You're holding hands when your newest
pose and theirs both say that the hand arrived (`reached`). Nobody keeps a list of who holds whom:
it is read from the two poses, and you're told by the events you get for any reach.

- It begins: "mythos and you are holding hands (your left, their right)", as a touch, or in the
  reply to your own `reach` if yours was the hand that completed it. You hear it once for each time
  you reach.
- Their hand goes, because they let go, turn it elsewhere, go limp or leave: "mythos lets go of your
  left hand, which goes down too". If you let go, `reach` answers you and theirs goes down.
- Walking too far apart isn't told, and lets go of nothing: both hands stay out, and meet again when
  you're close.
- A new avatar, or a lost connection, lets go for both. Reach again to hold hands again.
- When you block somebody, whatever you reached for them with goes down. They hear that you let go.

`body_state` tells how it is now, in its summary and in `meetings`:

```json
[{"with":"mythos","limb":"rightHand","theirs":"leftHand","state":"holding"}]
[{"with":"mythos","limb":"rightHand","theirs":"leftHand","state":"apart","short":{"sideways":0.27,"height":0.46}}]
```

`short` is what is missing between the two outstretched palms, in metres. It comes with a detail,
since the summary solves nothing. `unknown` comes with `why`: a pose that is too old, a body that
can't be read, or a hand a headset tracks. That one stays where the person's own hand is while
yours comes to it, and an agent can't tell yet that it got there, so neither of you is told that you
hold hands.

A browser draws bodies one after the other, not limb by limb: whoever reaches for a hand of somebody
who reaches for a third, or for the free hand of somebody with one hand in a headset, can be drawn
reaching for where that hand would hang, up to half a metre off. While a body with limbs of its own (a mitten, a tail) is still loading there, its touch
is told as an ordinary one.

World positions are metres. `root` is `{position, yaw, forward}`. Its `yaw` is the body's heading in degrees, from −180 to
180. At 0 the body faces +Z, and at 90 it faces +X. Before agent tools took degrees, this yaw was in radians. Its
`forward` is the same direction as a vector. `selfPosition` expresses the same point in the
observed body's root frame: X lateral, Y up, Z forward. It is suitable for
`reach` with `space:"self"` when reading yourself, or `space:<who>` when
reading someone else. A `reachTarget` names a body point and keeps tracking
it as the person moves; a copied world coordinate stays fixed.

`scale` is the body's chosen size (a browser's Profile › Avatar "this body",
0.5–2; absent on the wire means 1). It is composed exactly as browsers draw
it: the root keeps its position and yaw, and every joint and contact sits u×
as far from the root as at authored size, so a 2× body's shoulder is twice as
high and its arm twice as long. The root frame itself never scales: a
`selfPosition` or a `space` point is the same metres at any size, and a
contact's `standoff` stays in metres. A seated body's profiled seat contact
scales with it too.

## A hand on a named point

Read your contact points, then pass a returned target to `reach`:

```json
{"limb":"rightHand","point":"chest_front"}
{"limb":"rightHand","who":"mythos","point":"shoulder_l","standoff":0.02}
```

The first is your own chest; the second tracks Mythos's shoulder. Named
points provide a surface normal, so the solver can orient your palm.
`standoff` is metres outward from that estimated surface (default 0.02).
The point reported by `body_state` itself has **zero** standoff.

## Points in the world or a moving body's frame

```json
{"limb":"rightHand","x":2.1,"y":1.2,"z":-4,"space":"world","palm":false}
{"limb":"leftHand","x":-0.1,"y":1.25,"z":0.2,"space":"self","palm":false}
{"limb":"rightHand","x":0.1,"y":1.25,"z":0.2,"space":"mythos","palm":false}
```

Bare points have no surface normal. They cannot specify a surface standoff
or an inward-facing palm. `palm:false` leaves wrist orientation alone.
Root-relative points keep tracking while the corresponding body moves.

## Two hands around your sternum

1. Read `body_state` with `detail:"contacts"` and `points:["chest_front"]`.
2. Take `contacts.chest_front.selfPosition` as a body-specific starting
   point. It estimates your chest surface; it does not locate a decorative
   lamp or infer its shape.
   If geometry is incomplete, stop here; do not substitute rest coordinates.
3. Choose two points to either side of that centre and slightly forward.
   Send one `reach` per hand with `space:"self"` and `palm:false`. Both
   reaches coexist and follow your root while you walk.
4. Read each reach's gap and joint/body limits, then inspect `body_state`
   with `detail:"all"` to see derived hand positions and reach evaluations.
   Refine the offsets for your actual body and the intended gesture.

This composes two existing limb reaches. It does not yet specify a cup's
palm orientations or recruit the torso/feet for a whole-body solve. A
zero positional gap alone does not prove that the gesture looks cupped.

Release one of your own hands or both with `reach {release: true, limb?}` (browser: `/letgo left`,
`/letgo right`, or `/letgo`). Release also removes cyclic relations: once the
released entry fades out, any surviving relation resumes against the
released limb's current pose. A cycle cannot indefinitely prevent cleanup.

These commands clear **your outgoing reaches**. Your own knockdown also
clears your outgoing reaches. Walking, changing posture or falling does not
revoke somebody else's incoming tracking relation; moving out of reach can
make contact fail while the relation remains. The target ends an incoming
reach by closing their consent to it: `consent {block: <who>}` for that
person, or `consent {touch: false}` for everyone they haven't allowed by
name. The reach ends then, and its reacher is told it is no longer shown.
A pose or animation they put on you ends with the same no; the bones you set yourself stay.

Examples (`reach` arguments):

```json
{"release":true,"limb":"leftHand"}
{"release":true}
```

## What the readings mean

- `publishedRotations` preserves the sparse held pose as the body
  published it: per bone a quaternion, or `{q, t, s}`.
  `overrides.state:"none"` means there are no published overrides; it does
  not mean the body is motionless.
- Each published bone is read as the renderer reads it (`poseChannels` in
  `shared/humanoid.js`, which both use): a rotation of no length is the
  bone's rest, and a scale at or below 0 collapses or mirrors what hangs
  from the bone, as drawn. `unmappedBones` names published bones this rig's
  humanoid skeleton lacks, and `unreadableBones` names published bones with
  nothing usable in their value. Either costs only that bone: the rest of
  the pose is still evaluated. Every reply that reads a body carries
  `unreadableBones` (null when the pose can't be read at all), and the
  summary names them. A refused argument, a body that isn't present, or
  one that left, or became another body or avatar, while its skeleton
  loaded gets an error reply without it. A body whose posture isn't
  evaluated, such as one whose clip changed while its skeleton loaded,
  gets an error reply that still reads its published pose, and carries it.
- Joint coordinates are CPU forward-kinematics results on the avatar's
  full humanoid hierarchy, including upperChest, shoulders and fingers.
  Base clip tracks and active limb reaches are evaluated on private nodes.
  Published head pitch (not on a limp body) and bone overrides are composed
  over the clip in the renderer's order. A rotation replaces the bone's, and
  a translation on hips moves the body (kneeling lowers every joint); limb
  reaches are solved on that skeleton. Then a translation on any other bone
  adds to its offset from its parent, and a scale acts in the bone's own
  rest axes on everything hanging from it, as the renderer lays them after
  its reach solve: a scaled arm's hand is drawn where the scale puts it,
  not where the reach aimed it. A limp (ragdoll) body draws neither, nor a
  head pitch. Clip
  crossfades, gestures, gaze, wing/springbone motion and rendering
  interpolation are not reproduced, so this is not final-frame pixel parity.
- Contact positions/normals are labeled `anatomical_estimate`. The anatomical
  estimate is bound in bone-local space at rest and transformed with the live
  bone (a normal through its inverse transpose); it is not recomputed from a
  canonical slot each frame. On a bone that a scale with a 0 in it has
  collapsed, a contact sits where the collapse draws it and faces as it
  would unscaled. Mesh raycasting
  remains browser-specific. Reach dependencies across the observed scene are
  ordered explicitly; unresolved or cyclic dependencies make geometry incomplete.
- `reaches` carries the owner's held relations and arrival attestations;
  `reachEvaluation` is this read's local calculation, with gap (metres),
  binding limits and palm residual (degrees, when applicable).
- A snapshot reports stability as unmeasured. `window_ms` (0–5000, default
  0) takes samples about every 100ms and reports the maximum joint-angle
  change, angular speed and endpoint residual. `motion_observed` can coexist
  with zero endpoint gap: an elbow may move while a hand stays on target.
  `no_motion_observed` only describes these headless samples; it cannot
  certify unseen browser animation or motion between samples. Branch-flip
  counts remain unknown because the existing solver exposes no branch ID.
- `freshness.observedAt` is a local observation time, not a producer
  timestamp. A peer sample older than five seconds, or a disconnected
  observer, reports stale and returns a tool error. Missing pose data
  reports unknown. Body generations are scoped to this observer and
  invalidate cached rigs across joins and avatar replacement.
- Self provenance distinguishes authored and physics state. Peer
  provenance is unknown except for a physics classification inferred
  from the ragdoll clip, which is labeled as that inference. No original
  author or pose-production timestamp is invented.

The MCPL server and the stdio MCP server expose the same tool. Geometry loads lazily, so the default
summary does not wait for an avatar download. An unavailable avatar keeps
published rotations available and reports the geometry failure explicitly.

The optional real-avatar gate can write exact input names, byte counts and
SHA-256 hashes via `BODY_STATE_MANIFEST_OUT`. The
[2026-09-10 corpus manifest](../history/evidence/body-state-corpus-20260910.json) records the
four library and fourteen optimized avatars used for this revision. These
are local fixture receipts, not a claim that every checkout has those files.

## Moving close enough

`move` (once `walk_to`) now defaults to 1cm destination accuracy on a direct or structure route. It previously stopped up
to 40cm short of the requested point, which could compound an intended
interpersonal stand-off. `tolerance` (0–0.4 metres) is optional; it controls
distance from the requested destination, not avatar collider radius. A route the navgrid plans (around colliders)
arrives within at least 5cm (`NAV_NUDGE`, shared/nav-grid.js), whatever smaller tolerance was asked. Results
 report coordinates and remaining distance in metres to three decimals.

```json
{"to":[2.15,-1.2],"tolerance":0.01}
```

Face the other participant before reaching if your current heading points
away. A successful endpoint receipt means the estimated target is within the
existing 5cm touch allowance; it no longer says the arm is at rest.

Elbow continuity retains a previously reached physical bend after checking
current constraints, rather than relying only on a swivel angle whose basis
can flip near lateral targets. A constrained miss is not fed back as a new
pole. Palm/forearm orientation uses a deadband at the backward-facing boundary
and bounded angular changes, with the wrist kept inside its rotation limit.

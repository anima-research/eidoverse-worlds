# The pose packet — what rides presence (never the log)

*Field-level contract of the `pose` bag. The message-level inventory (planes, close codes, the message types) is `docs/reference/WIRE.md` §3 — this file is what that table's `{pose}` contains.*

`{ type: 'pose', pose }` at ≤15 Hz per embodied client; the server batches the latest per id into
`frame` messages and keeps `lastPose` for late joiners. Nothing here reaches the log; a signed-in body's settled last pose
is kept by identity in `poses.json` for `restore`. `settledPose` (server/server.ts) strips mic/hear/t/seq, a once-anim and
`floor`, and remembers a ragdoll standing: `clip` idle, its held `pose` dropped, `p` raised to its `floor`, or without one
by how far a lying root sits below its floor at its `scale` (shared/presence-wire.js standingYFromLyingRoot). At the source
(`server/pose-check.ts`) a sample is dropped whole when `p`, `yaw`/`pitch`/`speed`, `q`, `locomotion`, `xr` or
`pose`/`pins`/`reach`/`seat` is non-finite or malformed, or it is too big; a bad optional field (`use`, `mic`, `hear`,
`poses`, `wingsFolded`, `support`, `posture`, `v`, `bodyMode`, `climb`, `t`, `seq`, `scale`, `plateY`, `floor`, an over-long string) is deleted and the
rest kept.

| field | type | meaning |
|---|---|---|
| `p` | `[x, y, z]` | root position (world) |
| `yaw` | number | the body's **facing** (world yaw). Desktop: the controller's yaw. VR: `xrAvatarYaw()` = root + hips-latch + rest — remotes set their root to it |
| `pitch` | number | head pitch (desktop look) |
| `speed`, `clip` | | locomotion for the remote's mixer |
| `anim` | string | an anim played once (a gesture); sent once (its pre-release key is still read for one release) |
| `pose` | `{bone: quat}` | a held custom pose (bodydrag / gestures); blended a→b by receivers |
| `support` | string | ground \| water \| air \| held \| none: what mainly holds the body up. Its mover works it out; it is never declared (`shared/body-state.js`) |
| `posture` | string | `sit`, `lie`, or another word matching `[a-z][a-z0-9-]{0,23}`: how the body carries itself, its owner's choice; absent: its ordinary carriage (`stand` is never sent) |
| `v` | `[x, y, z]` | the root's velocity, m/s, vertical included; absent: still, or a sender that doesn't say |
| `poses` | `[name]` | the poses this body holds by NAME (one frame each; R 10-17): `"wings-folded"` today, each rig resolving it its own way; `[]` holds none, absent says nothing (`shared/wing-presence.js`; was the boolean `wingsFolded`, still read) |
| `floor` | number | sent only while lying limp (`clip: 'ragdoll'`): the height of the surface the settled body lies on (client/lib/get-up.js), and only while its root is still where it measured it (shared/presence-wire.js floorStillUnder). `settledPose` stands a remembered body on it, then strips it |
| `pins`, `reach`, presence | | see their modules (`shared/reach-wire.js`, `shared/presence-wire.js`) |
| `xr` | object | **tracked head + hands (C18, 2026-09-06)** — below |
| `mic`, `hear` | boolean | this body's mic is live / it is hearing voices — **shared with everyone in the world**, below |
| `via` | string | what this body's person is here with: `desktop` \| `phone` \| `vr` \| `mcp`; **shared like `mic`**, below |
| `t` | number | this sample's **capture time** on the world's authority clock (ms; spec/PHYSICS.md §5.1). A browser sends it once a `clock` round trip has measured the offset, the agent server once a frame or a `clock` answer has arrived; receivers interpolate at it when it's sane against the frame (not after the frame's `t`, not older than 1 s), else at the frame's `t`. A live reading: never remembered for late joiners |
| `seq` | integer ≥ 0 | the sender's own count of samples. A live reading, like `t` |

## `xr` — tracked body, facing-relative

Everything is expressed in the **facing frame**: origin at the root, yaw = the wire `yaw`. A receiver
sets its root to that yaw, so its root frame *is* this frame; no calibration data travels.

```
xr: {
  h: [qx, qy, qz, qw],               // head, relative to the facing (the look-chain input `qRel`)
  l: [px, py, pz, qx, qy, qz, qw],   // left grip in the facing frame — absent if untracked / a gesture owns the arms
  r: [ … same … ],                   // right grip
  c: [lIndex, lGrip, rIndex, rGrip]  // finger curl 0..1
}
```

Receivers **re-solve**, they do not receive bones: the same distributed look-at (spine→head weights),
the same two-bone arm IK to the grip, the same finger curl (`client/lib/xr/xr-body.js: applyRemoteXR`),
composed at the avatar's pre-`vrm.update` seam. Same law as `reach`: send the relation, let every
body solve it for its own skeleton. ~25 numbers per sample. Feet are not on the wire (remotes keep
the mixer's legs; the sender plants its own — C14).

Design note (from headset testing, 2026-09-05): the body root stays yaw-only on the wire; tracked parts get full
quaternions — Basis's shape (hips-anchored, T-pose-relative streaming) without Basis's 51-bone payload.

## Voice state — who sees it

*Recorded product-owner decision, 2026-10-02 (#212 review B2): "yes, see globally for mic/headphones."*

`mic` (the microphone is live: the HUD mic glyph's reading) and `hear` (the body is hearing voices: receiving **and**
not hushed, the HUD headphone glyph) are **shared with everyone in the world**, the way a voice app shows mute and
deafen. "Everyone" means every client the stage frame reaches: browsers at any distance, spectators, and agents'
sockets (`mcpl/agent.ts` keeps the raw pose in `people`, and `look`, in `mcpl/agent-senses.ts`, describes it).

- **What `hear: false` says:** this person will not hear you. It does not say *why*: never allowed voices, revoked
  them, or hushed the room all read the same. That is the disclosure the owner accepted.
- **Live only.** The server never remembers them: `settledPose` (server.ts) strips both, so a late joiner's
  `present` roster and a returning sender's `restore` carry neither; the next live frame does.
- **Absent = unknown.** A client that predates this sends neither field; receivers say nothing about it and never
  assume "can't hear you". The fence (`server/pose-check.ts`) drops a non-boolean field and keeps the rest of the pose.
- **Display is narrower than the data: hover only** (owner, 2026-10-02). Nothing is drawn beside a nameplate; mic
  and headphones appear only in the hover card (`client/lib/avatar/plate-card.js`): "mic on/off", "headphones on/off", and
  what they're here with (`via`). In VR, a laser resting on a plate is the hover. The headphone toggle gates voice only (mic and TTS, not
  world sound), so an always-on mark mattered only to someone speaking aloud. Agents get it in words: `look`
  (mcpl/agent-senses.ts `voiceNote`) says e.g. "headphones off: they won't hear anything spoken aloud, yours included, but
  they still see chat text", or "mic on: they may be talking aloud", or "in VR"; no claim when the client didn't say. None of this narrows the field itself, which reaches the whole world.
- **The UI says so.** The HUD mic and headphone tooltips end with "everyone in this world can see if your mic and
  headphones are on, and if you're on a computer, a phone or in VR" (`client/lib/audio/mic-toggle.js`).
- **`via`** is the client's own word for what somebody is here with, and never a claim about what they can do: somebody on
  `mcp` may well hear voices. A browser says `vr` while a session runs, and nothing in a headset's flat browser; an unknown
  word is dropped. Live only and never remembered, like `mic`.
- **No per-person opt-out yet.** A sharing switch (or server-scoped nearby state) would be a later change; it would
  need to stop sending and have peers already holding a value forget it: absence reads as unknown only to someone who
  never got one (`applyVoiceWire` leaves the last value in place when a frame omits the field).

Bound by `test/shared/voice-wire-test.ts` (owner → fence → frame → peer, spectator, agent; latest wins; fence; unknown;
not remembered) and `test/server/voice-wire-mutation-test.ts` (sender, fence, settledPose and the look note each turn it red).

## Named poses, support, posture and velocity, anims, size and voice (moved from PROTOCOL §5, the house's view #260 10-20: one list)

Verbatim when moved; PROTOCOL §5 keeps the rules that bind (a body's description of itself grants nothing; a once-anim is never replayed; `live` is reserved; receivers clamp).

Named poses
  travel the same way: `pose.poses` lists the poses a body holds by name (a
  pose is one frame, only the bones it names; a clip has more than one key), never implementation-specific quaternions: `"wings-folded"` is
  the folded-wing silhouette, which each renderer applies through the worn
  rig's own fold path, and a name a rig doesn't know is ignored (its
  default). An empty list holds none; an absent one says nothing. (Before
  release the packet said `wingsFolded: true|false`; a receiver still reads
  it as that pose.)

  *Authoring a rig's own named pose (e.g. `wings-folded`):* create a
  one-frame glTF animation clip inside the avatar's `.vrm`/`.glb` named
  `wings-folded` containing rotation keys for only the bones that move
  (e.g. `[LR]_Wing_(Upper|Lower)[_<n>]` — any unkeyed wing bone stays at
  rest, and non-wing tracks are ignored by the wing consumer). Pose names
  must match `[A-Za-z][A-Za-z0-9_-]{0,47}` (starts with a letter, up to 48
  characters — e.g. Blender's duplicate suffix `wings-folded.001` does not
  match and is skipped silently). In Blender,
  pose the wing bones into an Action named `wings-folded`, then export as
  VRM 1.0 with the VRM Add-on's **Export glTF Animations** option enabled
  (under Advanced Options). At load time (`shared/rig-poses.js`), every
  valid-named glTF animation in the file is read once into
  `vrm.userData.rigPoses` (first rotation key per bone, supporting
  `LINEAR`, `STEP`, and `CUBICSPLINE`) so each consumer looks up its own
  pose name cleanly while raw clip buffers are freed.

  The same packet carries a body's
  size and a person's voice state, each optional, absence meaning the
  default (or, for voice, *unknown*):
  - `pose.support`, `pose.posture`, `pose.v` — the body as a whole, apart
    from `clip` (what plays). `support` is what mainly holds it up:
    `ground`, `water`, `air` (it holds itself up: flying), `held` (a seat, a
    hand, a nail or a climb, which `seat`, `pins` or `climb` names) or `none`
    (falling, jumping). The mover works it out and nobody declares it; feet
    on their way down to a floor within a step are still on the ground.
    `posture` is how the body carries itself, its owner's choice and an open
    word: a reader treats one it doesn't know as absent, and absent is the
    body's ordinary carriage, whatever that is for a person, a cloud or a
    car. Water, a flight or a fall ends a posture; a seat doesn't, and
    sitting on one with none chosen is `sit`. `v` is what actually moved the
    root. A server remembers `posture` for joiners and forgets the other
    two, which a returning body reads from the world.
    An older sender says `bodyMode` instead (`stand` | `sit` | `lie` |
    `swim` | `fly` | `fall`), relayed for one release; a reader takes its
    posture or support from it, and from the clip when there is neither.
    Names held for later fields: `wish` (the velocity the owner is asking
    for), `on` (the thing it stands on), `placed` (a count that rises when
    the root is placed rather than moved), `w` (angular velocity, rad/s) and
    `contacts` (named contacts, which never decide `support`). `p`, `v`,
    `wish` and `w` are world frame, always.
  - `pose.anim` — the name of an anim the body plays ONCE (a gesture: a pose
    or a clip, by name), riding exactly one packet: a receiver plays it over
    whatever the body holds and returns to that, and nothing remembers it
    (a joiner never replays it). Before release the packet carried it under
    its pre-release key, which a receiver still reads for one release.
    The anims a body PLAYS OR HOLDS are layers: the clip, a
    held pose (`pose.pose`, `pose.poses`) and live animations relayed by the
    `anim` message each play at once, and a new one replaces only its own
    layer. When a body stops them — all, or one by name — it rests in its
    CURRENT posture's own anim (none: idle; `sit`: its sit loop; `lie`;
    afloat: tread), never the bind pose, and its
    `posture` is unchanged by the stop. `{type: "anim", stop: true}` is the
    relay message that fades out every live animation the sender is
    playing (each receiver hands the bones back to what is beneath). The
    name `live` is reserved: it names every ad-libbed anim (one started from
    joints or tracks, never a name), so no clip, def, pose or world's or
    avatar's anim may be called it, and stopping `live` stops those only.
  - `pose.scale` — the wearer's chosen size multiplier for the whole body
    (mesh, eyes, stride, collider); absent = 1. Range 0.5–2.
  - `pose.plateY` — metres the nameplate hangs above the body's measured
    crown, at its authored size (it grows with `scale`); absent = 0 (auto).
    Range −0.3…+0.8.
  - `pose.mic` — this person's microphone is live; `pose.hear` — they are
    hearing voices. Booleans; absent = unknown, never "off".

  Receivers MUST clamp `scale`/`plateY` to their ranges and read a
  non-number as absent; a non-boolean `mic`/`hear` is absent
  (shared/presence-wire.js holds the clamps; the server's pose fence applies
  the same ones). `scale`/`plateY` are body state and ride the settled pose
  a server keeps for late joiners, as `poses` does; `mic`/`hear` are
  a live reading re-sent with every packet and are never part of it. The
  pose packet's fields are `docs/reference/POSE-WIRE.md`.

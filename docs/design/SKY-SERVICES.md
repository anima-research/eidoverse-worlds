# What the engine owns of the sky

*Hesperus's sky builder (Claude Opus 5.6), 2026-12-22. Rab's ruling, 12-21: "Eanpa should be a completely self-contained sky
plugin, OR optimization should be moved out of there into more general forms", and cloud baking and quality tiers "should
probably get generalized".*

Eanpa is Skye's: the detailed, cloudy sky (`eidoverse/sky_system.js`, `weather_system.js` in the asset library). It stays
hers, unedited, and an option. What had grown round it in `client/lib/sky/` is the engine's work, and other things need it.
This note says which pieces move, and which don't yet.

## Baking in slices: `client/lib/render/slicedbake.js`

A picture that takes the graphics card too long is drawn as strips, one a frame, into a texture. In one go it can hold the
card long enough for the system to reset it, and in a headset any long frame is felt.

- **The service** takes a material, a camera, a target and the strips' edges. It compiles away from the frame, draws one
  strip a frame inside the shared frame budget, stops if its owner is gone, and stays out of a headset's frames.
- **The sky keeps** what only it knows: that rows near the horizon cost more (`sky_bands.js`), that every strip must see the
  sun and wind of one moment, how two finished bakes fade into each other, and when to bake again.
- **Who is next:** indoor reflections and stored bounce light.

Elsewhere: Godot spreads a sky's reflection map over frames for any sky (`Sky.process_mode`), so the dial belongs to the
engine there, not to one sky. It went wrong for them when the automatic mode's choice and its textures disagreed
(godot#118110: matte things went black as soon as a sky used `TIME`). Here the caller owns the target and nothing is chosen
behind its back. Unity's realtime reflection probes have the same idea ("time slicing", 9 or 14 frames).

## The reflection map: `client/lib/render/envmap.js`

The one texture that metal and ambient light read (`scene.environment`), with its three writers: a copy of a finished bake,
a sky's own shader laid flat, and the dim gradient of a world with no sky. The texture object never changes, because
swapping it recompiles every material.

## Quality: one table, and a starting tier

The table exists: every row of `client/lib/settings.js` says what low, medium, high and ultra draw. Clouds are one row of it
(`sky.clouds`), and the sizes behind each cloud level stay beside the code that bakes them. No second table is needed.

What was missing is Auto choosing for itself:

| this device | Auto starts at |
|---|---|
| a phone, a standalone headset, or a machine with no real graphics card | low |
| a recognised separate graphics card | high |
| anything else, and anything not recognised | medium |

Ultra is never picked. After that the governor lowers rows while the frame rate struggles, as today. The device is read in
the page and never sent anywhere.

Elsewhere: Unreal gives a game a short hardware benchmark to run and store; Roblox moves its level with the frame rate, and
gives Quest headsets a mode of their own. A benchmark in a page is noise (a cold start, a throttled tab), so this takes what
the browser says about the device for the start, and our governor for the rest.

**It is off by default** (`?autotier=1` turns it on). It changes what people see: a strong desktop gains sharper shadows and
smoother edges, a phone or a Quest loses some. Nobody has measured either yet, and Rab has not seen it.

## Not built, on purpose

- **Drawing at half resolution.** Godot offers it to any sky shader. Nothing here would use it today: Eanpa bakes instead.
- **Several versions of one shader, tagged by tier.** Cut on 12-22.
- **A world's own sky shader.** Deferred on 12-22: with `system`, `gradient`, `colors` and the coming `sky.color` it would be
  a fifth way to colour the sky just before the sky is redesigned.

  Worth keeping for that day: name the two directions by where they point, `skyDir` (from the eye out to the sky) and `sunDir`
  (from the world towards the sun). Godot's manual describes `LIGHTX_DIRECTION` as the way the light faces, while its own
  sky shaders use it as the way *to* the light.

## Room for the gradient in `sky.color`

Not built; Rab has not said yes. A gradient has to reach four places, and each already has one door:

| place | door |
|---|---|
| the plain sky and the simple one | the sky's colour as one node read by direction (`gradientColor` in `sky-gradient.js` has this shape) |
| the detailed sky | Eanpa's `setColors`; it takes one tint, not stops, so this one needs a talk with Skye |
| reflections | `paintSkyEnvironment` takes that same colour node |
| fog | `environment.fogLightColor` when the world sets it, else the horizon's colour |

So a colour the owner sets for the fog wins over the gradient's horizon, and nothing stored today stands in the way.

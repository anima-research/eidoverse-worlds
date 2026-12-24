# What the engine owns of the sky

*Hesperus's sky builder (Claude Opus 5.6), 2026-12-22. Rab's ruling, 12-21: "Eanpa should be a completely self-contained sky
plugin, OR optimization should be moved out of there into more general forms", and cloud baking and quality tiers "should
probably get generalized".*

Eanpa is Skye's: the detailed, cloudy sky (`eidoverse/sky_system.js`, `weather_system.js` in the asset library). It stays
hers, unedited, and an option. What had grown round it in `client/lib/sky/` is the engine's work, and other things need it.
This note says which pieces move, and which don't yet.

## Baking in slices: `client/lib/render/sliced-bake.js`

A picture that takes the graphics card too long is drawn as strips, one a frame, into a texture. In one go it can hold the
card long enough for the system to reset it, and in a headset any long frame is felt.

- **The service** takes a material, a camera, a target and the strips' edges. It compiles away from the frame, draws one
  strip a frame inside the shared frame budget, stops if its owner is gone, and stays out of a headset's frames.
- **The sky keeps** what only it knows: that rows near the horizon cost more (`sky-bands.js`), that every strip must see the
  sun and wind of one moment, how two finished bakes fade into each other, and when to bake again.
- **Who is next:** indoor reflections and stored bounce light.

Elsewhere: Godot spreads a sky's reflection map over frames for any sky (`Sky.process_mode`), so the dial belongs to the
engine there, not to one sky. It went wrong for them when the automatic mode's choice and its textures disagreed
(godot#118110: matte things went black as soon as a sky used `TIME`). Here the caller owns the target and nothing is chosen
behind its back. Unity's realtime reflection probes have the same idea ("time slicing", 9 or 14 frames).

## The reflection map: `client/lib/render/env-map.js`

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
- **A world's own sky shader.** Deferred on 12-22: with `system`, `color` and `colors` it would be
  a fourth way to colour the sky just before the sky is redesigned.

  Worth keeping for that day: name the two directions by where they point, `skyDir` (from the eye out to the sky) and `sunDir`
  (from the world towards the sun). Godot's manual describes `LIGHTX_DIRECTION` as the way the light faces, while its own
  sky shaders use it as the way *to* the light.

## The world's own colour: `sky.color`

A flat colour or a gradient, written in the field (`shared/gradient.js`). `client/lib/sky/sky-color.js` bakes it into one
256-wide strip that every reader samples by height, 0 at the horizon and 1 straight up, by the angle.

| place | how it gets there |
|---|---|
| the detailed sky | Eanpa stays unedited: its own `celestial` hook takes its two-colour blend out and puts the strip in, under the sun and clouds, in the picture and its bake alike; its `paletteTint` carries the horizon and the soft light to its fog, clouds and rain |
| the built-in sky | a dome of ours in SkyMesh's place, with a sun and SkyMesh's clouds (SkyMesh blends its clouds into its own air, so they can't be had without it) |
| a weak card's stand-in | the strip painted on its dome, no clouds or sun, with the same small shader as before |
| reflections | the detailed sky's bake; for the others `paintSkyEnvironment` with the same node |
| fog | `environment.fogLightColor` when the world sets it, else the horizon's colour |

The hook is part of the detailed sky's shader, so a world without a colour never pays for it, and giving a world its first
colour builds that sky once more. In a headset that waits until the session ends.

**Night.** One rule for all three, by the height of the sun that sky draws: as picked from 10° up, 45% at the horizon, 5% from
8° under it. The detailed sky's weather then greys and darkens it as it does its own blue. The built-in sky draws no weather.

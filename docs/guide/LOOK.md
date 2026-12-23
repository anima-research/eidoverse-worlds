# The look of a world

How bright a world is, how its colours reach the screen, its fog, its glow and its soft shadows are one component on
`@world`: `environment`. This page says what each setting does and when you would touch it. The full wording, with
ranges, is `act {verb: "schema", args: {component: "environment"}}`.

Three things decide what you see, and each has its own place:

- **`sky`**: the clock, the weather, and the light that comes from the sun and the sky.
- **`environment`**: what is done to the picture, whatever lit it. This page.
- **`light`** on a thing: lamps, spots and suns you place yourself.

Changing the look takes the `editWorld` permission. In a browser it is on the World card (select the world in the Hierarchy), under Environment, and the first few are in the
Sky panel. In words:

```
edit {id: "@world", set: {"environment.tonemapExposure": 1.3, "environment.fogDensity": 0.006}}
act {verb: "set", args: {id: "@world", component: "environment", value: {fogDensity: 0.006}, merge: true}}   # the same, as a write
```

Use `merge: true`: without it, `set` replaces the whole component and drops what you didn't name. A field you leave out
keeps its usual value, so write only what you want to change.

## One example: a warm room at night

Lamps that glow, corners that darken softly, a little warm light everywhere so nothing is pure black, and thin fog.

```
act {verb: "batch", args: {requests: [
  {verb: "sky", args: {hours: 21, rate: 0}},
  {verb: "set", args: {id: "@world", component: "environment", merge: true, value: {
    glowEnabled: true, glowIntensity: 0.5,
    ssaoEnabled: true,
    ambientLightColor: [0.30, 0.20, 0.12], ambientLightEnergy: 0.4, ambientLightSkyContribution: 0.5,
    fogDensity: 0.004}}}]}}
```

Then `screenshot {}` and adjust one number at a time. `undo` takes the last change back.

## The settings

### Brightness and colour

| setting | what it does | usual |
|---|---|---|
| `tonemapExposure` | how bright the whole picture is. 2 is twice as bright, 0.5 is half | 1 |
| `tonemapMode` | how very bright colours are fitted onto a screen. `neutral` keeps the colours you chose. `aces` looks like film: more contrast, and bright colours turn pale. `agx` is softer and keeps the hue of bright light. `reinhard` is the flattest. `linear` does nothing, so bright areas go flat white | `aces` when nothing is stored. A new world stores `neutral` when it is founded |

In a world with a sky and no terrain, storing or removing `tonemapMode` also changes the plain ground: worlds from before
the tiled floor keep their old one for as long as they store no curve.

### Light that comes from everywhere

Shadows are not black because some light arrives from all round. Normally the sky gives all of it.

| setting | what it does | usual |
|---|---|---|
| `ambientLightColor` | the colour of light that is not the sky's: red, green and blue, each 0 to 1 | black |
| `ambientLightEnergy` | how strong that colour is | 1 |
| `ambientLightSkyContribution` | the sky's share. At 1 your colour does **nothing**. At 0 only your colour is left, which suits a cave or a closed room | 1 |

### Fog

`fogDensity` is how thick the fog is; 0 is none, and 0.018 is usual. At 0.018, half the view is lost to fog about 46 m
away. At 0.005 that is about 170 m. The fog's colour follows the sky.

### Glow

`glowEnabled` puts a halo round what is brighter than white: a lamp, a fire, sun on metal.

| setting | what it does | usual |
|---|---|---|
| `glowIntensity` | how strong the halo is | 0.3 |
| `glowStrength` | above 1 the halo reaches further | 1 |
| `glowHdrThreshold` | how bright something must be before it glows. Raise it if too much glows | 1 |
| `glowBloom` | lets everything glow a little, for a dreamy look | 0 |
| `glowBlendMode` | `screen` brightens gently. `additive` adds the halo in full and can wash out | `screen` |
| `glowHdrScale`, `glowHdrLuminanceCap` | fine tuning: how gradually glow begins, and the most one bright speck may add | 2, 12 |

### Corners and bounced light

| setting | what it does | usual |
|---|---|---|
| `ssaoEnabled` | darkens softly where things meet: corners, under a table, folds. It never darkens sunlight or lamplight | off |
| `ssaoRadius` | how far that reaches, in metres | 1 |
| `ssaoIntensity`, `ssaoPower` | how dark it gets, and how sharply it falls off | 2, 1.5 |
| `ssilEnabled` | light on one surface tints the surfaces near it, as a sunlit floor warms a wall. Only what is on screen counts. This is the most costly setting here | off |
| `ssilRadius`, `ssilIntensity`, `ssilNormalRejection` | how far it reaches in metres, how strong it is, and how much surfaces facing away are left out | 5, 1, 1 |

For a room whose lamps should light it by bouncing off its walls, also from off screen, put a `gi-volume` on a thing with
a box `zone` round the room. Each viewer turns that on for themselves (Global illumination, off by default). When the room is
done, press **Bake and store** on the volume's card in the browser: everyone then downloads the light instead of baking it.
Change a lamp or move a wall and the stored light is no longer used, until you press it again.

### Auto exposure

`autoExposureEnabled` makes the brightness follow what each person looks at, as an eye does: walk from daylight into a
cellar and it slowly brightens.

| setting | what it does | usual |
|---|---|---|
| `autoExposureScale` | the brightness it aims for. Higher is brighter | 0.4 |
| `autoExposureSpeed` | how fast it follows | 0.5 |
| `autoExposureMinLuma` | how far it may brighten a dark view. Lower lets it brighten more | 0.16 |
| `autoExposureMaxLuma` | how far it may darken a bright one. Only a value under 1 changes anything | 8 |

**This differs from Godot**, whose names these are. When it works out how bright a view is, nothing counts for more than
white. In Godot the sky counts in full, and our plain sky is so much brighter than the ground that the ground turned
black.

## What other people see

- Anyone can turn glow, corner shading, bounced light and auto exposure down or off for themselves, never up, and set
  their own brightness.
- Lower quality settings skip some of these. A headset plugged into a PC draws the glow and none of the others: it comes in
  after a few smooth seconds, and goes for that visit if the headset starts dropping frames. A standalone headset draws none.
- **So make the world look right without them**, and let them add to it.

## Metal and mirrors

Metal and very smooth things reflect the sky you set. If yours look black, there is no light where they are looking: with
no sky, or at night, a mirror is dark.

Indoors they should reflect the room. Put a `reflection-probe` on a thing with a box `zone`, fitted to the walls (in the
browser: Create ▸ Light ▸ Reflection probe, then the scale tool):

```
act {verb: "create", args: {components: {label: "hall reflections", transform: {pos: [0, 1.6, 0]}, zone: {shape: "box", size: [6, 3, 6]}, "reflection-probe": {}}}}
```

- Keep the middle of the box clear: the room is seen from there.
- One box a room. Where two overlap the higher zone `priority` wins, then the smaller box.
- It changes reflections only. A plain wall is lit as before.
- What moves, and people, are not in the picture. It is taken again when the room, its lamps or the hour change.

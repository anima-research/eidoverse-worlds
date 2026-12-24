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
    ambientLightColor: 0x957c61, ambientLightEnergy: 0.4, ambientLightSkyContribution: 0.5,
    fogDensity: 0.004}}}]}}
```

Then `screenshot {}` and adjust one number at a time. `undo` takes the last change back.

## The sky's own colour

`sky.color` is the colour behind the clouds, the sun and the stars: one colour, or a gradient from the horizon (`at: 0`) to
straight up (`at: 1`; 0.5 is halfway, 45°).

```
act {verb: "set", args: {id: "@world", component: "sky", merge: true, value: {color: {
  stops: [{at: 0, color: 0xff7ab8}, {at: 0.2, color: 0xb06be0}, {at: 1, color: 0x4a2a8a}], blend: "linear", space: "oklab"}}}}
```

Looking straight ahead you see mostly the first third, so put your second colour low if you want to see it. Fog takes the
horizon's colour unless you set `fogLightColor`, and the soft light and reflections follow. The colours are as you picked them
while the sun is well up, fade through sunset, and are very dark at night. `clouds: "clear"` leaves the colour bare, and
`color: null` gives the sky its own colours back. In a browser it is the bar in the Sky panel.

## The settings

### Brightness and colour

| setting | what it does | usual |
|---|---|---|
| `tonemapExposure` | how bright the whole picture is. 2 is twice as bright, 0.5 is half | 1 |
| `tonemapMode` | how very bright colours are fitted onto a screen. `neutral` keeps the colours you chose. `aces` looks like film: more contrast, and bright colours turn pale. `agx` is softer and keeps the hue of bright light. `reinhard` is the flattest. `linear` does nothing, so bright areas go flat white | `aces` when nothing is stored. A new world stores `neutral` when it is founded |

### The default floor

Where a world has a sky and no terrain, `@world`'s `ground` says how its floor looks: `{style: "tiles"}` is dark with faint
metre tiles, and `{style: "plain"}` is the older blue-grey one with a 2 m grid. A new world stores `tiles` when it is
founded; a world with nothing stored is on the plain one. In a browser it is the World card's Ground. Nothing in `environment` changes it.

### Light that comes from everywhere

Shadows are not black because some light arrives from all round. Under a sky, the sky normally gives all of it.

| setting | what it does | usual |
|---|---|---|
| `ambientLightColor` | the colour of light that is not the sky's, as `0xRRGGBB`. With no sky it gives all of this light | black; with no sky, see below |
| `ambientLightEnergy` | how strong that colour is | 1 |
| `ambientLightSkyContribution` | the sky's share. Under a sky, at 1 your colour does **nothing**. At 0 only your colour is left, which suits a cave or a closed room | 1 |

A world with no sky and no `ambientLightColor` is lit by two plain lights of the scene's own, as worlds made before this
are. Storing a colour turns both off. For dark, store `0x000000` or an energy of 0. Unsetting the colour
(`ambientLightColor: null` with `merge: true`) brings the plain lights back.

### Fog

| setting | what it does | usual |
|---|---|---|
| `fogDensity` | how thick the fog in the distance is; 0 is none. At 0.018, half the view is lost to it about 46 m away. At 0.005 that is about 170 m | 0.018 |
| `fogLightColor` | its colour, as `0xRRGGBB` | the sky's own, which follows the hour |
| `fogHeightDensity` | a layer of fog that lies on the land, and how thick it is: 0.02 is a light mist, 0.1 is thick, 0.5 is a floor of cloud | 0, none |
| `fogHeight` | how high the top of that layer is, in metres. It does nothing until `fogHeightDensity` is set | 0 |

A colour you set is drawn as you set it at every hour. If your world's day turns, a pale fog will shine at midnight, so
pick one that suits the night too, or leave it to the sky. `fogLightColor: null` (with `merge: true`) gives it back.

Morning mist over a valley floor, 2 m deep:

```
act {verb: "set", args: {id: "@world", component: "environment", merge: true, value: {
  fogHeight: 2, fogHeightDensity: 0.06, fogLightColor: 0xced7e2}}}
```

Standing in the layer you see what is near you clearly and lose what is far. From a hill above it, it looks like a lake.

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
a box `zone` round the room. Then press **Bake GI volume** on its card in the browser. The bake takes from a few seconds to a
minute, and is stored for everyone. Nothing bakes by itself. Each viewer turns baked light on for themselves (Global
illumination in the Video settings, off by default).

The card says where the bake stands: not baked, baking, baked, or out of date and why. When you change the room, people go on
seeing the old bounce light until somebody bakes again, as in Godot and Unity. If you resize the box, the old bake is not shown.
An agent reads the same line with `inspect`, but only a person's browser can bake.

### Reflections of what is on screen

`ssrEnabled: true` makes polished surfaces (roughness under about 0.5) reflect the people and things on screen: feet on a waxed
floor, a face in a chrome ball. A `reflection-probe` cannot, since nobody is in its picture. Use both: where the screen has no
answer (off its edge, behind something) the probe's reflection stays, or the sky's. It is clean on floors and rougher on small round
chrome. For a real mirror, hang a mirror (below).

### Colour adjustments

`adjustmentEnabled: true` turns on three changes to the finished picture, in Godot's words and maths. Each is 1 for no change.

| setting | what it does |
|---|---|
| `adjustmentBrightness` | × its light. To brighten a scene use `tonemapExposure`, which keeps the shape of bright colours |
| `adjustmentContrast` | above 1, darks darker and brights brighter. Small steps: 1.1 already shows |
| `adjustmentSaturation` | 0 is black and white, 1.2 a little richer |

An old photograph:

```
act {verb: "set", args: {id: "@world", component: "environment", merge: true, value: {
  adjustmentEnabled: true, adjustmentSaturation: 0.25, adjustmentContrast: 1.1}}}
```

### Auto exposure

`autoExposureEnabled` makes the brightness follow what each person looks at, as an eye does: walk from daylight into a
cellar and it slowly brightens.

| setting | what it does | usual |
|---|---|---|
| `autoExposureScale` | the brightness it aims for. Higher is brighter | 0.4 |
| `autoExposureSpeed` | how fast it follows | 0.5 |
| `autoExposureMinLuma` | how far it may brighten a dark view. Lower lets it brighten more | 0.16 |
| `autoExposureMaxLuma` | how far it may darken a bright one. Lower darkens it less | 8 |

**This differs from Godot**, whose names these are. Godot takes a plain average of the view. This counts in stops, the way
an eye does (each doubling counts the same), and holds every point to the two limits first. Our plain sky is so much
brighter than the ground that a plain average turned the ground black.

## Lights

A light is a thing with a `light` component: `point`, `spot` or `directional`.

- **How many light at once.** A viewer draws up to 255 lamps, and up to 32 where they overlap in one part of the view; past
  that the least important go dark first. `important: true` puts a lamp ahead of the rest. A world never stores a count.
- **How many throw shadows.** Lamps with `shadows` on: 8 at full detail on High and Ultra quality, 4 on Medium, 2 on Low, and
  the next 15 with coarser shadows. The nearest have them, important ones first, and which way you look makes no difference.
  Any past those are dark until you come nearer, because without a shadow a lamp shines through its walls. A lamp that need
  not be stopped by walls costs less with `shadows` off.
- **A picture in the light.** `projector` on a spotlight is a picture it shines through, like leaves or a window frame (Godot's
  `light_projector`; Unity and Resonite call it a cookie). Upload an image and give its path. White lets the light through, black
  or transparent stops it, and a colour tints it. It is upright with the light's +Y and stretched to a square round the cone, so
  draw it square. It works with or without shadows and on every renderer. A viewer keeps 16 different pictures, and lamps that
  share one count once.
- **An oval beam.** Scale a spotlight more along X than Y, or the other way, and its beam is an oval, as Blender's is. The cone
  angle is the wider side's, and the other narrows in proportion. An even scale changes only the drawn shape, and so does Z. It works for a
  light that is a thing of its own. On a thing with a model or a shape the beam stays round, since the scale is that thing's, so
  put the light on a thing of its own under it. Stretching what a light hangs under never changes its beam.
- **A sun coloured by the sky.** `atmosphere: true` on a directional light that also puts the sun in the sky (`skyMode:
  light-and-sky`): turn it low and its light goes orange and dims by itself, and it is gone once it has set, as in Unreal and
  Unity's HDRP. The colour you store is then the light of a high sun, so leave it near white.
- **Soft shadows.** `size` on a point or spot light is the lamp's radius in metres, and `angularDistance` on a directional one
  is how wide the sun looks (the real sun: 0.0093 radians, half a degree). Both are Godot's (`light_size`,
  `light_angular_distance`). A light with one throws a shadow that is sharp where it touches and softer further away. A bulb is
  about 0.05, a paper lantern 0.25. Past 0.5 thin things leave a patchy shadow. 0, the default, gives every shadow the same edge.
  It changes shadows only, so turn `shadows` on. People see the plain edge if their Quality is Low, their Soft shadows setting is
  off, or their renderer is WebGL 2.
- **Lights in a bake.** `bakeMode` on a point or spot light says what baking a `gi-volume` does with it, in Godot's words.
  `dynamic` (the default): its bounce light is baked, and its direct light and shadows stay live. `disabled`: the bake leaves
  it out. Choose that for a light that flickers, changes or is switched on and off, since a bake keeps its bounce light
  as it was. A light that moves is always left out. `static`: all of its light is baked, direct light and shadows
  too. Where a visitor is shown that bake the lamp is not drawn live at all, so a room can hold hundreds; people and
  things are lit by the bake's light probes, and get no highlights from a baked lamp. Before it is baked, or for a visitor
  with Global illumination off, a static lamp is drawn live like any other.
- **Which light is the sun.** One directional light lights the world: the first by id that is
  `light-and-sky`, or with none the first that is `light-only`. `skyMode` on a directional light
  says what the sky does: `light-only` (the default: the sky keeps its own clock sun), `light-and-sky` (the sky draws its
  sun where the light points) or `sky-only` (the sky's sun is there and the light lights nothing). Switch the light off
  and the sky goes back to its clock. The basic sky follows a light; the detailed sky does not yet.
- **A new world's light.** A new world has no sky, and is founded with a directional light called Key light and an
  ambient colour (`environment.ambientLightColor`). Move it, recolour it or delete it like anything else. With it deleted
  and the ambient colour black, the world is dark. A world made before this stores neither and is lit as it was.

## Decals

A decal is a picture laid on whatever solid thing is there: a stain, a poster on a round pillar, an arrow on the ground.
In the browser use **Create ▸ Decal…** while looking at the spot. An agent uploads an image and creates a thing with
`decal: {texture, size, description}`. The names are Godot's.

| field | what it does | absent |
|---|---|---|
| `texture` | the picture. Its transparent parts leave the surface as it is | needed |
| `size` | the box it is projected in, in metres: the picture's width, how deep it reaches, and the picture's height | 2, 2, 2 |
| `modulate`, `opacity` | a tint, and how solid it is | white, 1 |

It is projected along the thing's -Y, so unturned it lies on the ground with the picture's top toward -Z. Put the thing on
the surface, since the picture fades toward the top and bottom of the box. For a wall whose front faces +Z, turn the thing by
`q: [0.7071, 0, 0, 0.7071]`.

A decal never lands on people, water, glass or other see-through things. If it hangs under a moving thing it moves with it.
Something with over 20,000 triangles in the box is too fine to lay a picture on, and a smaller box helps. A decal takes no
room on the graphics card from other materials, and works on every renderer.

## What other people see

- Anyone can turn glow, corner shading, bounced light, screen reflections and auto exposure down or off for themselves, never up, and set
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

To see **yourself**, hang a mirror (in the browser: Create ▸ Mirror). It is a plane mesh with `mirror: {}` on it, stood up by
a quarter turn about x. This one is on a wall, 1.2 m wide and 2 m tall, and looks towards +Z:

```
act {verb: "create", args: {components: {label: "mirror", transform: {pos: [0, 1.3, -2.9], q: [0.7071, 0, 0, 0.7071]}, mesh: {shape: "plane", size: [1.2, 0.05, 2]}, mirror: {}}}}
```

- Its upper face, before the turn, is the mirror. The other side is the plane's own material.
- Everybody sees themselves and each other, in first person and in a headset too. Name labels and builder's lines are not in it.
- A mirror draws the room a second time, so each viewer draws only the two nearest within 15 m, and only while they look at them.
  Any other is polished metal, and so is a mirror seen in a mirror. Put a `reflection-probe` in the room and the metal looks right too.
- Each viewer picks how mirrors look for them (Settings ▸ Video ▸ Mirrors): full, half as sharp, only people, or off. Never
  hang anything on what a mirror shows.

# Bounce light baked once and kept

2026-12-22, changed 12-23 (R: "Do whatever the conventional shapes are for lights and light baking"). A `gi-volume` lights a room
by what its lamps bounce off its walls. A builder bakes that with a button and it is stored; a visitor only loads it. Global
illumination stays off by default: what desktops get by default is decided after the numbers are seen.

## What others do

- **Godot** bakes in the editor, on the button, into a file the scene refers to (LightmapGI's `.lmbake`). Its web export can show a
  bake but not make one. It never says when a bake is out of date: move a lamp, and its light stays where it was.
- **Unity**, and so **VRChat**, the same: the maker bakes, visitors download. Forgetting to bake again is a known chore.
- **three.js** can bake, and keeps nothing.

Ours is the same: a button, a file, and the old bake shown until somebody bakes again. We add one thing: the card says when a
bake is out of date, and why.

The button is **Bake GI volume**. Godot's say *Bake Lightmaps* and *Bake* (VoxelGI), Unity's *Generate Lighting* and, for light
probes alone, *Bake Probe Volumes*.

## The shape

`gi-volume.bake: "sha256:<64 hex>"` names a file in the content store. The numbers are never in the world's log.

The file (`shared/gi-bake.js`, one reader and writer for server, client and tests), little-endian:

| bytes | what |
|---|---|
| 4 | `EIGI` |
| 2, 2 | version (1); how many things are listed |
| 3 × 2 | light probes along x, y, z |
| 2 | 0 |
| 8 | the volume's own settings, hashed: size, spacing, bounces |
| 8 each | the volume's box, hashed; then each thing the bake saw, hashed |
| 54 each | one light probe: nine coefficients (L2 spherical harmonics) of red, green, blue as half floats |

- **In the thing's own frame.** Probes stand along the box's own axes and the coefficients are turned with it. A room moved,
  turned or published as a blueprint keeps its light. (three's grid is baked along the world's axes. We bake the room as it
  looks from the volume, which is the same grid for a room that isn't turned, and turn the lookup when it is drawn.)
- **Not three's texture.** three pads its texture for the graphics card's filtering and may change that. We store the
  coefficients and pad on loading.
- **Size.** At most 1,000 probes, so at most 54 KB plus 8 bytes a thing. A 6 × 3 × 6 m room at the usual 1.5 m is 75 probes, 4 KB.

## Who bakes, and who may write

A person who may edit the volume, by pressing **Bake GI volume** on its card, whether or not they have Global illumination on.
Nothing else ever writes one, and no page bakes for itself. The page asks the authority first (a dry run of the same write), then
uploads the file, then sets the field, and the authority judges that `set` as it judges any edit to that thing. A forged request
without rights is refused there. The server reads at most the longest file there can be (86,792 bytes), and checks every number
in it before it keeps it.

An agent has no graphics card to bake with. It can place a volume, and a person presses the button.

## When it is out of date

The file lists what the bake saw: each still thing and each still lamp, as a hash of where it stands in the volume's frame and
what it is (its model, shape, material, light). The card and an agent's `inspect` work the same list out from the world itself,
without loading a model, so they agree. A bake is up to date while

1. the volume's box, spacing and bounces are the ones it was made with (its `energy` isn't asked: a bake is made at 1 and
   multiplied when it is drawn, so brightness can be tuned over a finished bake),
2. everything it lists is still there, unchanged, and
3. nothing is there that it doesn't list: no still thing standing in the box (or a metre round it), no lamp reaching it.

**An out of date bake is still drawn.** Until 12-23 it was refused. That cost nothing then, because each visitor's page baked
its own instead. Now a refusal would make a room's light vanish when somebody moves a chair. Two kinds are still refused:

- **The box was resized.** The file holds no box size, and its light probes are spread over whatever box they are given, so the
  old light would be stretched to the wrong places. (Changed spacing or bounces are only out of date: the file has its own
  probe counts.)
- **The file can't be used**: missing, not the one it names, or of a version this page doesn't read.

A lamp switched off keeps its bounce light in the bake, as in Godot and Unity. For a lamp that is switched, flickers or changes,
use `bakeMode: disabled`. Putting a change back makes the same bake up to date again. Ids are not in the hash, so a copy of a room
has a good bake too.

One gap: a big model whose own origin is outside the box and that is **added** later isn't noticed, since its size isn't in the
world's data. One that was there when the bake was made is on the list, so changing or removing it is noticed.

## Lamps that move, and the sun

- **What moves is never in it**, by what the components already say: a thing that can be carried, simulated or opened, or has a
  motion, and whatever hangs under it. That now counts for lamps as it did for walls. A carried lantern used to leave its light
  in the bake.
- **The sun and the sky are never in it**, so no hour is frozen into a room. A bake holds placed point and spot lamps and nothing
  else. By day their bounce is dimmed as the lamps are, when it is drawn.
- **`light.bakeMode`** is Godot's `Light3D.light_bake_mode`, for a lamp that stays put. `dynamic`, the default as there: its bounce
  light is baked, its direct light and shadows stay live. `disabled`: the bake leaves it out, and changing it never makes a bake
  out of date. (Unity calls them Mixed and Realtime.)
- **`static` is the third mode** (12-23, below): the lamp's own light and shadows are baked too, and a viewer shown the bake
  does not draw the lamp at all.

## Static lamps: baked whole (12-23)

R: "Wait, static lights would render people black? We should really fix that." So the first promise is that nobody is unlit.

**What others do.** Godot's `BAKE_STATIC`: direct and indirect light go into the lightmap, "real-time light computations are
skipped on static lightmapped meshes", and moving things take the lamp from the baked probes. Unity's *Baked* mode: the same, a
baked lamp "does not contribute to specular lighting", and dynamic objects get it only through light probes. VRChat worlds are
Unity's. Ours is the same shape with the same two losses (no highlights from a baked lamp, no shadow thrown by a moving thing
in a baked lamp's light), and one thing more: where the bake is not shown, the lamp is drawn live.

**One bake, three things.** The button on the volume's card makes all of it; nothing new is stored in the world.

1. *The probes hold the static lamps' own light.* A probe's picture of the room never contains the lamp, so the lamp is added
   by arithmetic: for each probe, each static lamp that reaches it and sees it (a ray against the still room's triangles,
   `render/gi-direct.js`, three-mesh-bvh) adds its light from its direction. A probe stands for the cell round it (the mean of
   8 points), so a narrow spot between two probes still lights a person walking through. This is what lights people, props,
   and every surface without a lightmap.
2. *A lightmap for still, flat-faced meshes* (`render/gi-lightmap.js`): a wall, a floor, a box, a column, a low-poly building:
   any plain opaque mesh of at most 64 planes and 20,000 triangles. Each plane is one chart, laid flat by projection, so
   nothing is unwrapped and no dependency was added. 20 texels a metre (our 11-28 measurement), fewer if the room would not
   fit 2048 × 2048. Each texel asks each static lamp whether it sees it (so the answer has no noise and needs no denoiser;
   four points in a texel where a shadow's edge crosses), and takes the room's bounce from the probes just baked. A face no part
   of which is in the volume's box (the outside of the room's walls) takes no texels. A curved or dense mesh gets none: the
   probes light it.
3. *The bounce of any number of lamps.* A probe's picture can be lit by 16 lights. With more in the room, each probe's picture
   is lit by the 16 strongest where it stands (until 12-23 the 16 strongest in the room, and the rest left no bounce).

**The files.** The probes' file is version 2 when it holds a static lamp (version 1 otherwise, byte for byte what it was): it
names the lamps whose light it holds (their hashes, from its own list) and its lightmap by sha256. The lightmap is a second
file in the same store (`shared/gi-lightmap.js`): `EILM`, its size, for each mesh the hash of its thing, which mesh of it, and
its triangles' corners in the atlas (stored, never re-derived by a viewer: what lays charts out may change, a file must not),
then the texels as RGB9E5, 4 bytes each. At most 2048 × 2048 and 200,000 triangles: 19.2 MB. The white test room (6 × 3 × 6 m,
8 meshes) is 512 × 208 and 417 KB; a 40 × 40 m hall with 24 pillars is 2048 × 1026 and 8.2 MB.

**Which lamps a viewer does not draw.** Only a static lamp that (a) the shown bake names and (b) hashes now as it did then.
Everything else is live: the setting off, no bake, a bake that can't be drawn, a lamp moved or edited since, a lamp made
static after the bake, a static lamp standing outside the box (it is baked as a dynamic one: the probes end at the box, and
what it lights beyond would go dark), a lamp on something that moves. So an out of date bake is still shown, as before, and a
lamp changed since comes back live beside its old baked light until somebody bakes again; the card says out of date.

**The pool shrinks with it** (`light-rig.js`). A light slot costs every lit pixel whether a lamp burns in it or not (11-28).
While a bake holds lamps, the pool is as many slots as there are live lamps; the rest are taken out of the scene after 20 s of
needing fewer, their programs made ahead (`shader-prewarm.js`): no frame over 150 ms. They are not put back while the page lives:
putting a light back froze the room 0.9 to 1.6 s each time, made ahead or not. A lamp with no slot is lit by the cluster grid,
without a shadow of its own. With no bake ever shown nothing is parked, and a reload brings every slot back.

**Switched off, or the volume gone** (the dark grid, above): the static lamps are drawn live again at once, and the lightmap
stays on its meshes at no light, since taking it off is another program for each. Switching back is free. Until the page is
reloaded the live lamps past the pool that is left are the cluster grid's, so they throw no shadows. A lightmapped copy of a
material is itself compiled before it goes on its mesh (at its first draw the copies froze the room 3 to 5 s).

**A thing changed after the bake** gets its own geometry and material back and is lit by the probes; the shadow it left in
its neighbours' texels stays until the next bake (the stale rule above). A mesh whose triangle count is not the one stored
(another level of detail) is likewise left to the probes.

**What it costs to make.** The room above: 17 s (15 s of it the probes' pictures). The 40 m hall with 400 static lamps:
168 s, of which about 120 s is 2.1 million texels on the page's one thread, a few milliseconds at a time (the page stays live).

- **`energy`** multiplies everything the bake holds, a static lamp's own light included, and **the day** dims it as it dims
  bounce light. One brightness goes over the whole bake, so a bake whose every lamp has `daytime: full` says so in its file and is
  not dimmed at all. In a room with both kinds it follows the day, and a static lamp that burns by day is baked as a dynamic one:
  drawn live, so it is lit at noon, with only its bounce dimmed. A change of `daytime` puts the bake out of date.

## What a visitor sees

| | Global illumination off (everyone, today) | on |
|---|---|---|
| a bake is stored, up to date or not | no bounce light, nothing downloaded | flat light until the file arrives, then the bounce light |
| none, or one that can't be drawn | the same | the room as it looks without a volume |

The setting is on or off. Its old *low* and *high* chose how finely a visitor's own page baked.

## Not done

- Static lamps: no ambient occlusion in the texels (the bounce comes from the probes, which are coarse, so it can leak under a
  mezzanine as probe light does); no soft shadows by lamp size and no cookies in a baked lamp (see the lamp extras); an
  instanced or batched mesh, a mesh with several materials, and terrain get no lightmap; the lightmap is not compressed; the
  texels are lit on the page's main thread, not in a worker; the sun is never baked.
- Only the nearest volume's bake is shown, so in a world of several baked rooms the lamps of the rooms you are not in are live
  (and capped as live lamps are).

- One grid is drawn at a time, the volume nearest the view, as before. Two rooms seen through a door: the farther is flat.
- An old bake's file stays in the store. The store has no cleaner for anything yet.
- Nothing is baked or loaded while a headset session presents: a stored bake is loaded on the page, before entering VR or after,
  and a grid that is there when you enter goes on lighting the room.
- A volume that is moved takes its old light with it, as Godot's VoxelGI does, until it is baked again.

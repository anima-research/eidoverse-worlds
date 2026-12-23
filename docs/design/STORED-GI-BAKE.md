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

The file (`shared/gibake.js`, one reader and writer for server, client and tests), little-endian:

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
- **`static` is the third mode, and we don't have it.** It bakes the direct light too. Our light probes hold bounce light only, so
  people and things would go dark in such a room. The world refuses the value until something draws it.

## What a visitor sees

| | Global illumination off (everyone, today) | on |
|---|---|---|
| a bake is stored, up to date or not | no bounce light, nothing downloaded | flat light until the file arrives, then the bounce light |
| none, or one that can't be drawn | the same | the room as it looks without a volume |

The setting is on or off. Its old *low* and *high* chose how finely a visitor's own page baked.

## Not done

- One grid is drawn at a time, the volume nearest the view, as before. Two rooms seen through a door: the farther is flat.
- An old bake's file stays in the store. The store has no cleaner for anything yet.
- Nothing is baked or loaded while a headset session presents: a stored bake is loaded on the page, before entering VR or after,
  and a grid that is there when you enter goes on lighting the room.
- A volume that is moved takes its old light with it, as Godot's VoxelGI does, until it is baked again.

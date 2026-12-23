# Bounce light baked once and kept

2026-12-22. A `gi-volume` lights a room by what its lamps bounce off its walls. Until now every visitor's browser baked that for
itself, and nothing was kept. This is how a bake is stored. It changes nothing for a world that stores none, and Global
illumination stays off by default: what desktops get by default is decided after the numbers are seen.

## What others do

- **Godot** bakes in the editor, on the button, into a file the scene refers to (LightmapGI's `.lmbake`). Its web export can show a
  bake but not make one. It never says when a bake is out of date: move a lamp, and its light stays where it was.
- **Unity**, and so **VRChat**, the same: the maker bakes, visitors download. Forgetting to bake again is a known chore.
- **three.js** can bake, and keeps nothing.

We take the button and the file. We differ in one thing: ours knows when it no longer fits.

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
| 8 each | one thing the bake saw, hashed |
| 54 each | one light probe: nine coefficients (L2 spherical harmonics) of red, green, blue as half floats |

- **In the thing's own frame.** Probes stand along the box's own axes and the coefficients are turned with it. A room moved,
  turned or published as a blueprint keeps its light. (three's grid is baked along the world's axes. We bake the room as it
  looks from the volume, which is the same grid for a room that isn't turned, and turn the lookup when it is drawn.)
- **Not three's texture.** three pads its texture for the graphics card's filtering and may change that. We store the
  coefficients and pad on loading.
- **Size.** At most 1,000 probes, so at most 54 KB plus 8 bytes a thing. A 6 × 3 × 6 m room at the usual 1.5 m is 75 probes, 4 KB.

## Who bakes, and who may write

A person who may edit the volume, by pressing **Bake and store** on its card. Nothing else ever writes one. Looking at a world,
with or without build rights, never does. The page asks the authority first (a dry run of the same write), then uploads the
file, then sets the field, and the authority judges that `set` as it judges any edit to that thing. A forged request without
rights is refused there. The server reads at most the longest file there can be (86,792 bytes), and checks
every number in it before it keeps it.

An agent has no graphics card to bake with. It can place a volume, and a person presses the button.

## When it is out of date

The file lists what the bake saw: each still thing and each still lamp, as a hash of where it stands in the volume's frame and
what it is (its model, shape, material, light). Every viewer works the same list out from the world itself, without loading a
model, so all of them agree. A bake is used only if

1. the volume's box, spacing and bounces are the ones it was made with (its `energy` isn't asked: a bake is made at 1 and
   multiplied when it is drawn, so brightness can be tuned over a finished bake),
2. everything it lists is still there, unchanged, and
3. nothing is there that it doesn't list: no still thing standing in the box (or a metre round it), no lamp reaching it.

So a lamp switched off by a click or a script, recoloured, moved or deleted makes the bake out of date at once, and switching it
back makes the same bake good again. Ids are not in the hash, so a copy of a room has a good bake too.

One gap: a big model whose own origin is outside the box and that is **added** later isn't noticed, since its size isn't in the
world's data. One that was there when the bake was made is on the list, so changing or removing it is noticed.

## Lamps that move, and the sun

- **What moves is never in it**, by what the components already say: a thing that can be carried, simulated or opened, or has a
  motion, and whatever hangs under it. That now counts for lamps as it did for walls. A carried lantern used to leave its light
  in the bake.
- **The sun and the sky are never in it**, so no hour is frozen into a room. A bake holds placed point and spot lamps and nothing
  else. By day their bounce is dimmed as the lamps are, when it is drawn.
- **No `light.bakeMode`.** It would be a hand-set exception to a rule that already gives the right answer, on every lamp for ever.
  The name should stay free for a day when the rule is wrong.

## What a visitor sees

| | Global illumination off (everyone, today) | on |
|---|---|---|
| a good bake is stored | no bounce light, nothing downloaded | flat light until the file arrives, then the bounce light |
| none, or out of date | the same | their own page bakes the room, as before |
| it goes out of date in front of them | the same | the old light stays for the seconds their own page takes to bake the new |

The person who can edit sees it on the card: *stored*, *stored, out of date: bake again*, or *not stored*.

## Not done

- One grid is drawn at a time, the volume nearest the view, as before. Two rooms seen through a door: the farther is flat.
- An old bake's file stays in the store. The store has no cleaner for anything yet.
- Nothing is baked or loaded while a headset session presents, as before: a stored bake is loaded on the page, before entering
  VR or after, and a grid that is there when you enter goes on lighting the room.

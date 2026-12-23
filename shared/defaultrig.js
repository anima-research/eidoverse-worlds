// defaultrig — the light a new world is founded with (authority/verbs.js create-world): one ordinary directional light
// thing, in the Hierarchy, movable and deletable, and an ambient colour in @world.environment. A new world has no sky (the
// dark construct) and stores environment.defaultLight false, so these are all that light it: delete the light and set the
// ambient to black and it is dark. Existing worlds are not touched. As Unity founds a scene with a Directional Light and
// Unreal's Basic level with its lights, and unlike Maya's default light, which is not in the scene and goes when a first
// light is added, or Godot's preview sun, which is the editor's only.
//
// Three looks while Rab chooses (12-22): the founding stamps RIG_FOUNDED; ?rig=studio|space|matte draws another over the
// founded light in this viewer alone (render/worldlook.js), for comparing. Remove the others and the switch once chosen.
export const RIG_ID = "key-light";
export const RIG_FOUNDED = "studio";
// toward: where the light stands, seen from the world's middle (unit; +x right, +y up, +z toward a visitor who spawns
// looking down -z). intensity is on the sky's scale (its noon sun is 2.6). ambient: 0xRRGGBB, × energy.
export const RIGS = Object.freeze({
  // a soft warm key from the upper front left and a cool fill from everywhere: faces read, shadows stay open
  studio: Object.freeze({ name: "Key light", color: 0xffeeda, intensity: 2.4, toward: [-0.5, 0.7, 0.51], ambient: 0x737e95, energy: 1 }),
  // between studio and matte, nearer studio (R 12-22): the key comes round towards the front, and a brighter fill opens the shadows. The fill has more red than green: a yellow has no blue to tint, so any extra green turns its shaded side olive (R's tigerbee)
  mixed: Object.freeze({ name: "Key light", color: 0xfff0de, intensity: 2.35, toward: [-0.32, 0.75, 0.55], ambient: 0x8b8495, energy: 1 }),
  // one hard near-white light and almost no fill: outer space, the dark side nearly black
  space: Object.freeze({ name: "Key light", color: 0xfff6ec, intensity: 3.0, toward: [-0.62, 0.55, 0.56], ambient: 0x272d38, energy: 1 }),
  // what a world with no sky looked like before this: the scene's plain sun where it stood, and its sky light flattened to one colour
  matte: Object.freeze({ name: "Key light", color: 0xfff2e0, intensity: 2.2, toward: [0.501, 0.787, 0.358], ambient: 0x818ea6, energy: 1 }),
});
/** The rotation that stands a light's +Z along `toward` (a light shines down its -Z), as [x, y, z, w]. */
export function towardQ(toward) {
  const n = Math.hypot(...toward), t = toward.map((v) => v / n), w = 1 + t[2];   // from [0, 0, 1] to t: axis [0,0,1] × t = [-t.y, t.x, 0]
  if (w < 1e-9) return [0, 1, 0, 0];
  const q = [-t[1], t[0], 0, w], m = Math.hypot(...q); return q.map((v) => +(v / m).toFixed(6));
}
/** What a founding writes for a rig: the light thing's components, and the fields it adds to @world.environment. */
export function rigOf(name = RIG_FOUNDED) {
  const r = RIGS[name] ?? RIGS[RIG_FOUNDED];
  return { id: RIG_ID,
    components: { label: r.name, transform: { pos: r.toward.map((v) => +(v * 8).toFixed(2)), q: towardQ(r.toward), scale: [1, 1, 1] }, light: { kind: "directional", color: r.color, intensity: r.intensity, skyMode: "light-only" } },
    environment: { defaultLight: false, ambientLightColor: r.ambient, ambientLightEnergy: r.energy } };
}

// Default lighting for a newly founded world: one movable/deletable directional light plus neutral ambient in
// `@world.environment` (neutral white/grey so shaded sides aren't tinted). Existing worlds are untouched.
const RIG_ID = "key-light";
// toward: where the light stands, seen from the world's middle (unit; +x right, +y up, +z toward a visitor who spawns
// looking down -z). intensity is on the sky's scale (its noon sun is 2.6). ambient: 0xRRGGBB, × energy.
export const RIG = Object.freeze({ name: "Key light", color: 0xffffff, intensity: 2.25, toward: [-0.32, 0.75, 0.55], ambient: 0x868686, energy: 1 });
/** The rotation that stands a light's +Z along `toward` (a light shines down its -Z), as [x, y, z, w]. */
function towardQ(toward) {
  const n = Math.hypot(...toward), t = toward.map((v) => v / n), w = 1 + t[2];   // from [0, 0, 1] to t: axis [0,0,1] × t = [-t.y, t.x, 0]
  if (w < 1e-9) return [0, 1, 0, 0];
  const q = [-t[1], t[0], 0, w], m = Math.hypot(...q); return q.map((v) => +(v / m).toFixed(6));
}
/** What a founding writes: the light thing's components, and the fields it adds to @world.environment. */
export function rigOf() {
  const r = RIG;
  return { id: RIG_ID,
    components: { label: r.name, transform: { pos: r.toward.map((v) => +(v * 8).toFixed(2)), q: towardQ(r.toward), scale: [1, 1, 1] }, light: { kind: "directional", color: r.color, intensity: r.intensity, skyMode: "light-only" } },
    environment: { ambientLightColor: r.ambient, ambientLightEnergy: r.energy } };
}

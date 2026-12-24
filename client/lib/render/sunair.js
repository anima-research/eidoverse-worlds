// sunair — what the air leaves of the sun's light on its way down, by how high the sun stands: the Preetham model's extinction, as the
// default sky draws its colours with (three's SkyMesh), for clear air. Unreal and Unity's HDRP colour a sun's light so by themselves.
const RAYLEIGH = [5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5];   // per metre, for red, green and blue
const MIE = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14].map((k) => 0.434 * 0.2 * 2 * 1e-18 * k * 0.005);   // turbidity 2
const RAYLEIGH_UP = 8400, MIE_UP = 1250;   // m of air straight up
const SET = 4;   // degrees under the horizon, and the last of it is gone

const through = (up) => { const cos = Math.max(0, up), air = 1 / (cos + 0.15 * (93.885 - Math.acos(cos) * 180 / Math.PI) ** -1.253); return RAYLEIGH.map((r, i) => Math.exp(-(r * RAYLEIGH_UP + MIE[i] * MIE_UP) * air)); };
const HIGH = through(1);
/** What to multiply the light by, `up` the height of the unit vector toward the sun: `tint` its colour (linear, its strongest channel 1) and `left`
 *  its strength, 1 with the sun straight up and 0 once it has set, when it casts no shadow and lights no water. */
export function sunAir(up) {
  const high = Math.max(-1, Math.min(1, up)), deg = Math.asin(high) * 180 / Math.PI, air = through(high).map((x, i) => x / HIGH[i]), most = Math.max(...air);
  return { tint: air.map((x) => x / most), left: most * Math.max(0, Math.min(1, 1 + deg / SET)) };
}

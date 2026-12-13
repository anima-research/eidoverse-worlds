/** Band edges in v (0..1) for re-marching a width x height equirect in strips of equal COST (rows are weighted by an
 *  inverse-elevation march-chord estimate). Shared by the cadence and the boot bake. */
export function bandCuts(width, height, cloudPasses, passTexelBudget) {
  const ROWS = Math.max(1, height | 0);
  const bands = Math.min(ROWS, Math.max(1, Math.ceil((width * height * cloudPasses) / passTexelBudget)));
  const w = [];
  let wSum = 0;
  for (let r = 0; r < ROWS; r++) {
    const v = (r + 0.5) / ROWS;
    const lat = (0.5 - v) * Math.PI;
    const chord = lat <= 0 ? 0.05 : Math.min(1 / Math.max(Math.sin(lat), 0.03), 30);
    w.push(0.05 + chord);
    wSum += 0.05 + chord;
  }
  const cuts = [0];
  let acc = 0;
  let nextCut = wSum / bands;
  for (let r = 0; r < ROWS; r++) {
    acc += w[r];
    if (acc >= nextCut - 1e-9 && r + 1 < ROWS) {
      cuts.push((r + 1) / ROWS);
      while (acc >= nextCut - 1e-9) nextCut += wSum / bands;
    }
  }
  cuts.push(1);
  return cuts;
}

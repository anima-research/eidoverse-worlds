// rain-surface-test — where the rain lands (client/lib/terrain.js rainSurfaceAt, handed to the sky's weather as its
// groundHeightAt): the terrain, or the water over it where that is higher; nothing past the terrain's edge (no splash);
// with no terrain, the floor the stage stands on. And every change of that surface says 'ground-changed', which is
// what re-bakes the splash ground (sky.js invalidateGround). The engine's half of rain-splash-probe, deleted 12-06: its GPU
// half measured the library's splash graph against this function, but the pinned library's weather_system has no
// groundHeightAt yet (only its splash branches do), so it could not pass; it is in git history for when that lands.
//   bun test/client/rain-surface-test.ts
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { suite } from '../gate/suite.ts';

const here = (p: string) => join(dirname(fileURLToPath(import.meta.url)), p);
const S = suite('rain-surface');
plugin({ name: 'rain-surface-stubs', setup(b) {
  for (const m of ['core', 'base', 'vegetation/flora_field', 'vegetation/grass_quality'])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: here('../stubs/rain-surface-stub.mjs') }));
} });
const stub: any = await import('../stubs/rain-surface-stub.mjs');
const T: any = await import('../../client/lib/terrain.js');

// a terrain 40 m square centred on (10, 0): a slope, 0 m at its west edge rising 0.1 m a metre
const slope = { heightAt: (x: number) => (x + 10) * 0.1, mesh: { geometry: { boundingBox: { min: { x: -20, z: -20 }, max: { x: 20, z: 20 } } }, position: { x: 10, z: 0 }, userData: {} } };
const told = () => stub.said.splice(0).filter((t: string) => t === 'ground-changed').length;

T.setFlatGround(1.5);
S.check('R1 with no terrain, the rain lands on the stage floor', T.rainSurfaceAt(3, 4) === 1.5, T.rainSurfaceAt(3, 4));
S.check('R2 moving the floor says ground-changed', told() === 1);
T.setTerrain(slope);
S.check('R3 a terrain is the surface (here 2 m up its slope at x 10)', Math.abs(T.rainSurfaceAt(10, 0) - 2) < 1e-9, T.rainSurfaceAt(10, 0));
S.check('R4 setting the terrain says ground-changed', told() === 1);
// (the edge is the mesh's box where the mesh stands: x from -10 to 30 here, so -15 is past it though the box alone reaches it)
S.check('R5 past the terrain\'s edge there is no surface: no splash (null), not the floor beneath', [[31, 0], [10, -21], [-15, 0]].every(([x, z]) => T.rainSurfaceAt(x, z) === null) && T.rainSurfaceAt(-9.5, 0) !== null,
  [T.rainSurfaceAt(31, 0), T.rainSurfaceAt(10, -21), T.rainSurfaceAt(-15, 0), T.rainSurfaceAt(-9.5, 0)]);
T.setWaterField({ level: 1.2 });
S.check('R6 water over the terrain is the surface where it is higher, the terrain where that is', T.rainSurfaceAt(-5, 0) === 1.2 && Math.abs(T.rainSurfaceAt(10, 0) - 2) < 1e-9,
  [T.rainSurfaceAt(-5, 0), T.rainSurfaceAt(10, 0)]);
S.check('R7 setting the water says ground-changed', told() === 1);
T.setWaterField(null);
S.check('R8 …and taking it away says so, and the terrain is the surface again', told() === 1 && Math.abs(T.rainSurfaceAt(-5, 0) - 0.5) < 1e-9, T.rainSurfaceAt(-5, 0));
T.setTerrain(null);
S.check('R9 the terrain gone: ground-changed, and the rain lands on the floor again', told() === 1 && T.rainSurfaceAt(31, 0) === 1.5, T.rainSurfaceAt(31, 0));
S.done();

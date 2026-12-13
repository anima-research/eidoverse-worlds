import { suite } from "../gate/suite.ts";
// drag-q-test — the rotate gizmo's live drag carries the full orientation:
// the REAL "drag" message handler (server/messages.ts)
// relays a usable q (normalized) alongside the yaw older peers read, and
// relays no q at all for a malformed one. The relay is gated on the door's
// `build` permission (roles S2), read by the person's directory id.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/drag-q-test.ts
// its own scratch, never an inherited WORLDS_DIR: that is the one dir it removes (G2-085)
const OWN_WORLDS = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'drag-q-'));
process.env.WORLDS_DIR = OWN_WORLDS;
process.env.JOIN_TOKEN ??= 'test-door';
const { MESSAGES } = await import('../../server/messages.ts');
const S = suite("drag-q");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const out: any[] = [];
// the gate reads the door's role for the person's directory identity (actorId), never their name
const roles: Record<string, string> = { 'u-builder': 'builder', 'u-visitor': 'basic' };
const world: any = { name: 'w', log: { rightsOf: (id: string) => ({ can: { build: (roles[id] ?? "basic") !== "basic" } }) }, broadcast: (m: any) => out.push(m) };
const ctx: any = { c: { id: 'b', actorId: 'u-builder', world, spectator: false }, ws: { send() {} }, now: Date.now(), expel() {} };
// each relay is read as the ONE new message (out grows by exactly one), never a stale `out.at(-1)` from a dropped relay
let n = out.length;
MESSAGES['drag'](ctx, { type: 'drag', id: 'crate', pos: [1, 0, 2], yaw: 0.3, q: [0, 0, 2, 2] });
const m = out.at(-1);
check('a usable q is relayed, normalized, with the yaw', out.length === n + 1 && !!m && Array.isArray(m.q) && Math.abs(m.q[2] - Math.SQRT1_2) < 1e-15 && Math.abs(m.q[3] - Math.SQRT1_2) < 1e-15 && m.yaw === 0.3, JSON.stringify(m));
for (const bad of [[0, 0, 0, 0], [1, 2, 3], 'q', [NaN, 0, 0, 1]]) {
  n = out.length;
  MESSAGES['drag'](ctx, { type: 'drag', id: 'crate', pos: [1, 0, 2], yaw: 0.3, q: bad });
  check(`a malformed q ${JSON.stringify(bad)} is not relayed (the yaw still is)`, out.length === n + 1 && !('q' in out.at(-1)) && out.at(-1).yaw === 0.3, JSON.stringify(out.at(-1)));
}
n = out.length;
MESSAGES['drag'](ctx, { type: 'drag', id: 'crate', pos: [1, 0, 2], yaw: 0.3 });
check('a yaw-only drag (an old client) relays exactly as before', out.length === n + 1 && !('q' in out.at(-1)), JSON.stringify(out.at(-1)));
// a live scale follows the transform's own rule (componentspec: within ±1000, never within 1e-4 of zero; negative mirrors)
for (const [sc, relayed] of [[[2, 1, 0.5], true], [[-1, 1, 1], true], [[-2, -0.5, 3], true], [[0, 1, 1], false], [[1e-5, 1, 1], false], [[1001, 1, 1], false], [[1, 1], false]] as const) {
  n = out.length;
  MESSAGES['drag'](ctx, { type: 'drag', id: 'crate', pos: [1, 0, 2], yaw: 0.3, scale: sc });
  check(`a live scale ${JSON.stringify(sc)} is ${relayed ? '' : 'not '}relayed`, out.length === n + 1 && (relayed ? JSON.stringify(out.at(-1).scale) === JSON.stringify(sc) : !('scale' in out.at(-1))), JSON.stringify(out.at(-1)));
}
// the live drag agrees with the release's gate: a basic-role participant (who can't commit the move) slides nothing for anyone
{ n = out.length;
  MESSAGES['drag']({ ...ctx, c: { id: 'v', actorId: 'u-visitor', world, spectator: false } }, { type: 'drag', id: 'crate', pos: [9, 0, 9], yaw: 0, q: [0, 0, 0, 1] });
  check("a basic-role participant's drag is not relayed (the door's role, by identity)", out.length === n, JSON.stringify(out.slice(n))); }
require('node:fs').rmSync(OWN_WORLDS, { recursive: true, force: true });   // before done(): its exit left a .then() unrun
S.done();

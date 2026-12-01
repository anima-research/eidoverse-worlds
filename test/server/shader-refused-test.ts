import { suite } from "../gate/suite.ts";
// shader-refused-test — the REAL "shader-refused" handler (server/messages.ts): a WebGL client that refused a shader over
// the world's budget (@world.capacity.shaderKB) puts one `shader` line in the world's flight recorder, which is what an
// agent reads with world_debug. The client's claim is cut to numbers and a sanitized, quoted name; a claim with no budget
// or not over it is dropped; the same shader is recorded once per world per 10 minutes; each connection is capped. The
// sky's line never suggests raising the limit (a raise is what brings the freeze back).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/shader-refused-test.ts
const OWN_WORLDS = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'shader-refused-'));
process.env.WORLDS_DIR = OWN_WORLDS;
process.env.JOIN_TOKEN ??= 'test-door';
const MSG: any = await import('../../server/messages.ts');
const { MESSAGES } = MSG;
const S = suite("shader-refused");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
try {
  const rec: any[] = [];
  const mkWorld = (): any => ({ name: 'w', debug: (kind: string, d: any) => rec.push({ kind, ...d }) });
  const world = mkWorld();
  const ctx = (id: string, w = world): any => ({ c: { id, world: w, spectator: false }, ws: { send() {} }, now: Date.now(), expel() {} });
  const send = (c: any, m: any) => MESSAGES['shader-refused'](c, { type: 'shader-refused', ...m });
  let fsN = 400000;   // a distinct shader each time, where a row isn't about the dedup
  const a = ctx('u-a');
  send(a, { id: 'crate-1', what: 'Mesh lamp MeshStandardNodeMaterial', vs: 5200, fs: 312345, budget: 256 });
  const l = rec.at(-1);
  check('SR1 one `shader` line: whose client, the thing (quoted), the size in KB against the budget; a smaller shader first, and a raise only with its cost',
    rec.length === 1 && l.kind === 'shader' && l.who === 'u-a' && l.id === 'crate-1' && l.fs === 312345 && l.budget === 256
      && /^u-a's WebGL client refused a shader over this world's budget\. "Mesh lamp MeshStandardNodeMaterial" \(crate-1\) is 313 KB, and the budget is 256 KB per shader, so it's drawn more simply for u-a\. A smaller shader fits\. The owner could raise @world\.capacity\.shaderKB instead, but a larger shader can freeze WebGL visitors' browsers while it compiles\.$/.test(l.line), l);
  send(a, { id: '<script>', what: 'a<b>"c"\n'.repeat(30), vs: -4, fs: 4e9, budget: 256 });
  const m = rec.at(-1);
  const said = /budget\. "([^"]*)"/.exec(m.line)?.[1] ?? null;
  check('SR2 the claim is sanitized: a bad id is dropped, the name (quoted: the client\'s words) loses markup and is cut to 80, the numbers are whole and bounded',
    rec.length === 2 && !('id' in m) && said !== null && !/[<>"\n]/.test(said) && said.length <= 80 && m.vs === 0 && m.fs === 1e9 && m.budget === 256, m);
  const k = rec.length;
  send(a, { what: 'fits', vs: 1000, fs: 200000, budget: 256 });
  send(a, { what: 'no budget', vs: 1000, fs: 300000 });
  send(a, { what: 'a word for a budget', vs: 1000, fs: 300001, budget: 'lots' });
  send(a, { id: 'w%3Ax', what: 'escaped', vs: 1000, fs: 300002, budget: 256 });
  check('SR6 a claim its own numbers don\'t support (under its budget, or no budget at all) is not recorded; an escaped id is kept', rec.length === k + 1 && rec.at(-1).id === 'w%3Ax', rec.slice(k));
  const before = rec.length;
  for (let i = 0; i < 20; i++) send(a, { what: 'x', fs: fsN++, vs: 1, budget: 256 });
  check('SR3 at most 10 lines in any 10 s per connection', rec.length - before === 7, { added: rec.length - before });
  const b = ctx('u-b');
  for (let i = 0; i < 40; i++) send(b, { what: "y", fs: fsN++, vs: 1, budget: 256 });
  check('SR4 another connection has its own allowance', rec.filter((x) => x.who === 'u-b').length === 10);
  { // SR7: 32 a connection in all, however slowly they come
    const realNow = Date.now; let t = realNow();
    Date.now = () => t;
    try { const d = ctx('u-d'); for (let i = 0; i < 50; i++) { t += 2000; send(d, { what: 'z', fs: fsN++, vs: 1, budget: 256 }); }
      check('SR7 at most 32 lines per connection, however slowly they come', rec.filter((x) => x.who === 'u-d').length === 32); }
    finally { Date.now = realNow; } }
  { // SR8–SR9: the sky, as every WebGL visitor meets it
    const w2 = mkWorld(), n0 = rec.length;
    for (let i = 0; i < 5; i++) send(ctx(`u-v${i}`, w2), { what: 'Mesh NodeMaterial', vs: 35733, fs: 1757399, budget: 256, sky: true });
    const sky = rec.slice(n0);
    check('SR8 the sky\'s line says it is the engine\'s own sky and that nothing in the world needs changing; it never suggests raising the limit',
      sky.length === 1 && sky[0].sky === true && /^u-v0's WebGL client drew the sky more simply\. The engine's own sky shader is 1758 KB, over the WebGL budget of 256 KB per shader\. It stays simple until a smaller sky ships with the engine, and nothing in this world needs to change\.$/.test(sky[0].line)
        && !/raise|shaderKB/.test(sky[0].line), sky);
    check('SR9 five visitors meeting the same refused sky are one line, not five (the recorder\'s ring is shared with the authority\'s refusals)', sky.length === 1);
    const realNow = Date.now; const t = realNow() + 601_000; Date.now = () => t;
    try { send(ctx('u-v9', w2), { what: 'Mesh NodeMaterial', vs: 35733, fs: 1757399, budget: 256, sky: true }); } finally { Date.now = realNow; }
    check('SR9b …and after 10 minutes it is recorded again', rec.length === n0 + 2 && rec.at(-1).who === 'u-v9'); }
  { // SR10: a capped connection's claim doesn't silence that shader for everyone else
    const w3 = mkWorld(), e = ctx('u-e', w3), f = ctx('u-f', w3), n0 = rec.length;
    for (let i = 0; i < 10; i++) send(e, { what: 'filler', fs: fsN++, vs: 1, budget: 256 });
    send(e, { what: 'X', fs: 333333, vs: 1, budget: 256 });   // over e's allowance: not recorded…
    send(f, { what: 'X', fs: 333333, vs: 1, budget: 256 });   // …so f's honest report of it must be
    check('SR10 a report over its connection\'s allowance doesn\'t mark the shader as seen: another visitor\'s report of it is still recorded', rec.slice(n0).some((x) => x.who === 'u-f' && x.fs === 333333)); }
  { // SR11: the seen-map stays bounded however many distinct shaders arrive inside 10 minutes
    const w4 = mkWorld();
    for (let i = 0; i < 400; i++) { const c = ctx(`u-s${i}`, w4); for (let j = 0; j < 10; j++) send(c, { what: 'q', fs: 500000 + i * 10 + j, vs: 1, budget: 256 }); }
    const size = typeof MSG.shaderSeenSize === 'function' ? MSG.shaderSeenSize(w4) : null;
    check('SR11 the seen-map holds at most 512 recent shaders per world, the oldest dropped first (4000 arrived in 10 minutes)', size !== null && size <= 512, { size }); }
  { // SR12: two things with same-sized shaders under the same names are two lines
    const w5 = mkWorld(), n0 = rec.length;
    send(ctx('u-t1', w5), { id: 'lamp-1', what: 'Mesh lamp MeshStandardNodeMaterial', fs: 300000, vs: 5000, budget: 256 });
    send(ctx('u-t2', w5), { id: 'lamp-2', what: 'Mesh lamp MeshStandardNodeMaterial', fs: 300000, vs: 5000, budget: 256 });
    check('SR12 the same names and sizes on two different things are two lines (the thing is part of the shader\'s identity)', rec.length - n0 === 2, rec.slice(n0).map((x) => x.id)); }
  { // SR13: reconnecting doesn't buy a fresh allowance
    const w6 = mkWorld(), n0 = rec.length;
    for (let k = 0; k < 5; k++) { const c = ctx('u-again', w6); for (let j = 0; j < 10; j++) send(c, { what: 'r', fs: 700000 + k * 100 + j, vs: 1, budget: 256 }); }
    check('SR13 one identity\'s reconnections share one allowance (10 in 10 s), not 10 each', rec.length - n0 === 10, { added: rec.length - n0 }); }
  { // SR14: a world whose owner set the limit below the default: the sky's line promises nothing and says why
    const w7 = mkWorld(), n0 = rec.length;
    send(ctx('u-low', w7), { what: 'Mesh NodeMaterial', vs: 35733, fs: 97000, budget: 50, sky: true });
    const l7 = rec.at(-1);
    check('SR14 under a world limit below the default, the sky\'s line names this world\'s limit and the default, and neither promises a smaller sky nor says nothing needs changing',
      rec.length === n0 + 1 && /^u-low's WebGL client drew the sky more simply\. The engine's own sky shader is 97 KB, over this world's WebGL budget of 50 KB per shader, which is below the engine's default of 256 KB\.$/.test(l7.line), l7); }
  const lost: any = { c: { id: 'u-c', world: null }, ws: { send() {} } };
  const n = rec.length; send(lost, { what: 'z', fs: 300000, budget: 256 });
  check('SR5 a connection not in a world records nothing', rec.length === n);
} finally { require('node:fs').rmSync(OWN_WORLDS, { recursive: true, force: true }); }
S.done();

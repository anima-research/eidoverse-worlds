import { suite } from "../gate/suite.ts";
// shader-refused-test — the REAL "shader-refused" handler (server/messages.ts): a WebGL client that refused a shader over
// the world's budget (@world.capacity.shaderKB) puts one `shader` line in the world's flight recorder, which is what an
// agent reads with world_debug. The client's claim is cut to numbers and a sanitized name, and capped per connection.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/shader-refused-test.ts
const OWN_WORLDS = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'shader-refused-'));
process.env.WORLDS_DIR = OWN_WORLDS;
process.env.JOIN_TOKEN ??= 'test-door';
const { MESSAGES } = await import('../../server/messages.ts');
const S = suite("shader-refused");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
try {
  const rec: any[] = [];
  const world: any = { name: 'w', debug: (kind: string, d: any) => rec.push({ kind, ...d }) };
  const ctx = (id: string): any => ({ c: { id, world, spectator: false }, ws: { send() {} }, now: Date.now(), expel() {} });
  const send = (c: any, m: any) => MESSAGES['shader-refused'](c, { type: 'shader-refused', ...m });
  const a = ctx('u-a');
  send(a, { id: 'crate-1', what: 'Mesh lamp MeshStandardNodeMaterial', vs: 5200, fs: 312345, budget: 256 });
  const l = rec.at(-1);
  check('SR1 one `shader` line: whose client, the thing, the size in KB against the budget, and what to do',
    rec.length === 1 && l.kind === 'shader' && l.who === 'u-a' && l.id === 'crate-1' && l.fs === 312345 && l.budget === 256
      && /^u-a's WebGL client refused a shader over this world's budget\. "Mesh lamp MeshStandardNodeMaterial" \(crate-1\) is 313 KB, and the budget is 256 KB per shader, so it's drawn more simply for u-a\. A smaller shader fits, or the owner can raise @world\.capacity\.shaderKB\.$/.test(l.line), l);
  send(a, { id: '<script>', what: 'a<b>"c"\n'.repeat(30), vs: -4, fs: 4e9, budget: 'lots' });
  const m = rec.at(-1);
  const said = /budget\. "([^"]*)"/.exec(m.line)?.[1] ?? null;
  check('SR2 the claim is sanitized: a bad id is dropped, the name (quoted: the client\'s words) loses markup and is cut to 80, the numbers are whole and bounded',
    rec.length === 2 && !('id' in m) && said !== null && !/[<>"\n]/.test(said) && said.length <= 80 && m.vs === 0 && m.fs === 1e9 && m.budget === 0, m);
  const k = rec.length;
  send(a, { what: 'fits', vs: 1000, fs: 200000, budget: 256 });
  send(a, { id: 'w%3Ax', what: 'escaped', vs: 1000, fs: 300000, budget: 256 });
  check('SR6 a claim its own numbers don\'t support (under its budget) is not recorded; an escaped id is kept', rec.length === k + 1 && rec.at(-1).id === 'w%3Ax', rec.slice(k));
  const before = rec.length;
  for (let i = 0; i < 20; i++) send(a, { what: 'x', fs: 300000, vs: 1, budget: 256 });
  check('SR3 at most 10 lines in any 10 s per connection', rec.length - before === 7, { added: rec.length - before });
  const b = ctx('u-b');
  for (let i = 0; i < 40; i++) send(b, { what: "y", fs: 300000, vs: 1, budget: 256 });
  check('SR4 another connection has its own allowance', rec.filter((x) => x.who === 'u-b').length === 10);
  { // SR7: 32 a connection in all, however slowly they come
    const realNow = Date.now; let t = realNow();
    Date.now = () => t;
    try { const d = ctx('u-d'); for (let i = 0; i < 50; i++) { t += 2000; send(d, { what: 'z', fs: 300000, vs: 1, budget: 256 }); }
      check('SR7 at most 32 lines per connection, however slowly they come', rec.filter((x) => x.who === 'u-d').length === 32); }
    finally { Date.now = realNow; } }
  const lost: any = { c: { id: 'u-c', world: null }, ws: { send() {} } };
  const n = rec.length; send(lost, { what: 'z', fs: 300000 });
  check('SR5 a connection not in a world records nothing', rec.length === n);
} finally { require('node:fs').rmSync(OWN_WORLDS, { recursive: true, force: true }); }
S.done();

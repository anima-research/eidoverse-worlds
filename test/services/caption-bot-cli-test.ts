// captionbot-cli-test — the shipping CLI's exit status is the spool's promise.
//
//   bun test/services/caption-bot-cli-test.ts
//
// captionbot-test proves WorldClient counts what the spool could not keep
// (`spoolLost`); this proves the PROCESS an operator or batch caller actually
// runs turns that count into its exit status. It spawns services/caption-bot/index.ts
// in FILE mode with a saved-transcript replay (no audio, no STT, no world
// reachable — the lines queue unconfirmed, which is exactly the case the spool
// exists for) and reads the exit code back:
//   A. fail-closed, spool unwritable → every line refused → exits 1;
//   B. best-effort, spool unwritable → lines queued without their row → exits 1;
//   C. spool writable → the promise is kept (unconfirmed lines are on disk) → exits 0;
//   D. a replayed row that isn't a caption line → nothing is sent → exits 1, naming its line;
//   E. the spool fails after the lines' rows, before the end's → the summary says
//      the end is not in the spool → exits 1;
//   F. no spool → the summary says the unconfirmed lines are in memory only;
//   G. lines dropped for overflow → the summary counts them → exits 1.
// Mutating the final owner back to an unconditional `process.exit(0)` turns
// A and B red (Mica, #202 round-three review).
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suite } from '../gate/suite.ts';
import { tryUntil } from '../gate/wait.ts';

const S = suite('captionbot-cli');
const check = (name: string, ok: unknown, detail = '') => S.check(name, ok, detail || undefined);

const CLI = fileURLToPath(new URL('../../services/caption-bot/index.ts', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'captionbot-cli-'));
const transcript = join(dir, 'lines.jsonl');
writeFileSync(transcript, [
  { t0: 0.5, t1: 1.2, text: 'first line', session: 'x', at: 1 },
  { t0: 1.4, t1: 2.0, text: 'second line', speaker: 'ra', session: 'x', at: 2 },
].map((r) => JSON.stringify(r)).join('\n') + '\n');

const envFor = (extra: Record<string, string>) => ({
  PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp',
  FILE: transcript, SCREEN_ID: 'cinema', WORLD_URL: 'ws://127.0.0.1:1/ws', WORLD_TOKEN: 't',
  ...extra,
});
function run(extra: Record<string, string>) {
  const r = Bun.spawnSync([process.execPath, CLI],   // this bun, not PATH's (G2-089)
    { env: envFor(extra), stdout: 'pipe', stderr: 'pipe' });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

console.log('\n— A. fail-closed: the spool cannot take a row —\n');
{
  const r = run({ SPOOL: join(dir, 'no-such-dir', 'spool.jsonl') });
  check('both lines are refused', /2 REFUSED \(spool unwritable/.test(r.out), r.out.slice(-400));
  check('the run exits non-zero', r.code === 1, `exit=${r.code}`);
}

console.log('\n— B. best-effort: the lines queue without their row —\n');
{
  const r = run({ SPOOL: join(dir, 'no-such-dir', 'spool.jsonl'), SPOOL_BEST_EFFORT: '1' });
  check('the summary says which lines are NOT in the spool, and that the end is not', /2 of this run's lines and its end are NOT in the spool/.test(r.out), r.out.slice(-400));
  check('the run exits non-zero', r.code === 1, `exit=${r.code}`);
}

console.log('\n— C. the promise kept: unconfirmed, but on disk —\n');
{
  const spool = join(dir, 'spool.jsonl');
  const r = run({ SPOOL: spool });
  const rows = readFileSync(spool, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  // two lines and the session's `end` (end rides the spool too, so a restart replays it in order)
  const cCaps = rows.filter((x) => x?.state === 'queued' && typeof x?.args?.text === 'string' && !x?.args?.end);
  check('the spool holds both lines and the end, all queued',
    rows.length === 3 && rows.every((x) => x.state === 'queued')
      && JSON.stringify(cCaps.map((x) => x.args.text)) === JSON.stringify(['first line', 'second line'])
      && rows.filter((x) => x.args?.end).length === 1,
    JSON.stringify(rows.map((x) => [x.state, x.args?.text ?? (x.args?.end ? 'end' : '?')])));
  check('the summary calls them unconfirmed, in the spool', /3 unconfirmed \(in the spool\)/.test(r.out), r.out.slice(-400));
  check('the run exits zero', r.code === 0, `exit=${r.code}`);
}

console.log('\n— D. a replayed row that is not a caption line fails the run, by its line —\n');
for (const [label, second] of [
  ['reversed times', JSON.stringify({ t0: 2, t1: 1, text: 'reversed times' })],
  ['empty text', JSON.stringify({ t0: 1, t1: 2, text: '   ' })],
  ['not JSON', '{"t0": 1,'],
] as const) {
  const name = label.replace(/ /g, '-');
  const file = join(dir, `bad-${name}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ t0: 0.5, t1: 1.2, text: 'first line' })}\n${second}\n`);
  const spool = join(dir, `spool-${name}.jsonl`);
  const r = run({ FILE: file, SPOOL: spool });
  check(`${label}: the run exits 1, naming line 2`, r.code === 1 && r.out.includes(`${file}:2: `), `exit=${r.code} ${r.out.slice(-300)}`);
  check(`${label}: nothing was queued, the valid first line included`, !existsSync(spool), existsSync(spool) ? readFileSync(spool, 'utf8') : '');
}

console.log('\n— E. the spool goes after the lines are on it, before the end —\n');
{
  const spool = join(dir, 'spool-end.jsonl');
  const parseRows = (p: string): any[] => existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }) : [];
  const isCaptionRow = (x: any) => x?.state === 'queued' && typeof x?.args?.text === 'string' && !x?.args?.end;
  const isEndRow = (x: any) => x?.state === 'queued' && !!x?.args?.end;
  const hasBothLines = (xs: any[]) => xs.length === 2 && xs.every(isCaptionRow)
    && xs[0].args.text === 'first line' && xs[1].args.text === 'second line';
  const waited = (xs: any[]) => {
    const caps = xs.filter(isCaptionRow), end = xs.find(isEndRow);
    return !!end && caps.length === 2 && typeof end.at === 'number'
      && caps.every((c) => typeof c.at === 'number')
      && end.at - Math.max(...caps.map((c) => c.at)) >= 1500;
  };
  // the CLI waits 2 s after the replay before it ends the session: once both
  // lines' rows are on disk, a directory takes the spool's place, so the
  // end's append is the first write to fail. A process stalled past those
  // 2 s misses the window (the end's row lands first), which says nothing
  // about the CLI, so that attempt is run again, up to three times. Retry
  // ONLY on mechanical evidence the product cannot produce: the test's own
  // monotonic clock saw >= 1500 ms elapse between its last < 2 poll and the
  // swap/kill (proving the test stalled rather than the CLI buffering or
  // skipping its wait), plus both expected caption lines and waited() >= 1500 ms.
  const r = await S.retry('spool-swap', 'missed 2s end-of-session window', {
    max: 3,
    inconclusive: (x) => x.missedWindow,
  }, async () => {
    rmSync(spool, { recursive: true, force: true }); rmSync(`${spool}.lines`, { force: true });
    const proc = Bun.spawn([process.execPath, CLI], { env: envFor({ SPOOL: spool }), stdout: 'pipe', stderr: 'pipe' });
    // polled every 10 ms: the window is the CLI's 2 s
    let lastShort = performance.now();
    await tryUntil('The spool holds the rows for both caption lines.', () => {
      const n = parseRows(spool).length;
      if (n < 2) lastShort = performance.now();
      return n >= 2;
    }, { ms: 30_000, step: 10 });
    const before = parseRows(spool);
    let swapped = false, renameLost = false;
    if (before.length === 2 && !before.some(isEndRow)) {
      mkdirSync(`${spool}.dir`, { recursive: true });
      renameSync(spool, `${spool}.lines`);
      try { renameSync(`${spool}.dir`, spool); swapped = true; } catch { renameLost = true; /* the end's row made a new file first: missed */ }
    } else proc.kill();
    const testStalled = performance.now() - lastShort >= 1500;
    const code = await proc.exited;
    const out = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text());
    const kept = swapped ? parseRows(`${spool}.lines`) : before;
    const endInBefore = before.length === 3 && hasBothLines(before.filter(isCaptionRow)) && before.some(isEndRow) && waited(before);
    const endInKept = swapped && kept.length === 3 && hasBothLines(kept.filter(isCaptionRow)) && kept.some(isEndRow) && waited(kept);
    const recreated = renameLost ? parseRows(spool) : [];
    const endRecreated = renameLost && hasBothLines(before) && recreated.some(isEndRow) && waited([...before, ...recreated]);
    const missedWindow = testStalled && (endInBefore || endInKept || endRecreated);
    const caught = swapped && hasBothLines(kept);
    rmSync(`${spool}.dir`, { recursive: true, force: true });
    return { rows: before.length, kept, caught, missedWindow, code, out };
  });
  check('the spool held both lines, and only them, before it went', r.caught, `rows=${r.rows} kept=${JSON.stringify(r.kept.map((x) => x && [x.state, x.args?.text ?? (x.args?.end ? 'end' : '?')]))}`);
  check('the end\'s failed write is said', /session's end queues anyway/.test(r.out), r.out.slice(-400));
  check('the summary says the end is NOT in the spool', /3 unconfirmed \(its end is NOT in the spool: /.test(r.out), r.out.slice(-400));
  check('the run exits non-zero', r.code === 1, `exit=${r.code}`);
}

console.log('\n— F. no spool: the summary says the lines are in memory only —\n');
{
  const r = run({ SPOOL: '' });
  check('the summary says the unconfirmed entries are in memory only', /3 unconfirmed \(in memory only: there is no spool\)/.test(r.out), r.out.slice(-400));
  check('the run exits zero: no spool, no promise', r.code === 0, `exit=${r.code}`);
}

console.log('\n— G. lines dropped for overflow: the summary counts them, and the run exits 1 —\n');
{
  // one line of room: the second line pushes the first out, and the end the second
  const r = run({ SPOOL: join(dir, 'spool-overflow.jsonl'), MAX_PENDING: '1' });
  check('the summary counts the lines dropped for overflow', /2 DROPPED for overflow/.test(r.out), r.out.slice(-400));
  check('the run exits non-zero', r.code === 1, `exit=${r.code}`);
}

console.log('\n— H. a server that refuses the hello: said, never redialed; with no spool the bot exits 78, with one the run goes on into it —\n');
{
  const refuser = () => { const f = { joins: 0, srv: Bun.serve({ port: 0, fetch: (req, s) => (s.upgrade(req) ? undefined : new Response('ws only', { status: 400 })),
    websocket: { message(ws, m) { if (JSON.parse(String(m))?.type !== 'join') return; f.joins++;
      ws.send(JSON.stringify({ type: 'refused', code: 'update-required', need: { dialect: 'eidoverse', v: 999 } })); ws.close(4005, 'update-required'); } } }) }; return f; };
  const runAgainst = async (spool: string) => {
    const f = refuser();
    const p = Bun.spawn([process.execPath, CLI], { env: envFor({ SPOOL: spool, WORLD_URL: `ws://127.0.0.1:${f.srv.port}/ws` }), stdout: 'pipe', stderr: 'pipe' });
    const code = await Promise.race([p.exited, new Promise((r) => setTimeout(() => r('still running'), 10000))]);
    try { p.kill(); } catch {} f.srv.stop(true);
    return { code, joins: f.joins, out: await new Response(p.stdout).text() };
  };
  const bare = await runAgainst('');
  check('G3-091 with no spool, a hello refusal stops the bot: one join, the words, how many captions are lost, exit 78 (EX_CONFIG)', bare.code === 78 && bare.joins === 1 && /requires a newer version of the engine to run\. Update eidoverse-worlds\./.test(bare.out) && /stopping reconnects/.test(bare.out) && /no spool configured; exiting with \d+ unsent captions? dropped/.test(bare.out), `exit=${bare.code}, ${bare.joins} joins: ${bare.out.slice(-300)}`);
  const spooled = join(dir, 'spool-refused.jsonl'), kept = await runAgainst(spooled);
  const queued = existsSync(spooled) ? readFileSync(spooled, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.state === 'queued').length : 0;
  check('G3-091 …with a spool, it never redials and the run goes on: one join, the overflow bound said, both lines kept in the spool, the run ends', kept.code === 0 && kept.joins === 1 && /stopping reconnects/.test(kept.out) && /in-memory queue capped at 600/.test(kept.out) && queued >= 2 && /2 lines.*unconfirmed \(in the spool\)/.test(kept.out), `exit=${kept.code}, ${kept.joins} joins, ${queued} queued: ${kept.out.slice(-300)}`);
}

rmSync(dir, { recursive: true, force: true });
S.done();

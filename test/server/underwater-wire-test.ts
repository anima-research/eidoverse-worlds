// Real WS relay/late-join/authority regression on an isolated throwaway sequencer.
// The world is founded first (joining never founds one), a join folds the log (replica: true), a say is a request, and
// the log is world.jsonl's say/request/change entries (an accepted create or set is a request, then its change).
import { foundWorlds, freePort } from '../harness/harness.ts';
import { suite } from '../gate/suite.ts';
import { until, tryUntil, pause } from '../gate/wait.ts';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { helloOf } from '../../shared/protocol/hello.js';
const S = suite('underwater-wire');
const scratch = mkdtempSync(join(tmpdir(), 'eido-underwater-'));
const port = process.env.UNDERWATER_TEST_PORT ? Number(process.env.UNDERWATER_TEST_PORT) : freePort(18993);
foundWorlds(join(scratch, 'worlds'), ['underwater-test']);
const server = Bun.spawn([process.execPath, 'server/server.ts'], { env: { ...process.env,
  HOST: '127.0.0.1', PORT: String(port), JOIN_TOKEN: 'underwater-test-door', WORLDS_DIR: join(scratch, 'worlds'),
  OPT_DIR: join(scratch, 'opt'), RELAY_STATE_DIR: join(scratch, 'opt'), SKIP_OPT_SWEEP: '1', RECORD_FRAMES: '0' }, stdout: 'ignore', stderr: 'pipe' });
const sockets: WebSocket[] = [];
async function client(id: string, spectate = false) {
  const messages: any[] = []; const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); sockets.push(ws);
  ws.onopen = () => ws.send(JSON.stringify({ type: 'join', hello: helloOf(), world: 'underwater-test', id, spectate, token: 'underwater-test-door', replica: true }));
  ws.onmessage = (e) => messages.push(JSON.parse(String(e.data)));
  await until(`${id} join`, () => messages.some((m) => m.type === 'snapshot'));
  return { ws, messages };
}
try {
  await until('scratch server ready', async () => {
    if (server.exitCode !== null) throw Error('server exited: ' + await new Response(server.stderr).text());
    return (await fetch(`http://127.0.0.1:${port}/version`)).ok;
  });
  const a = await client('diver'), b = await client('observer', true);
  const pose = { p: [12, -30, 8], yaw: .2, speed: 1.4, clip: 'walk', q: [0, 0, 0, 1], locomotion: { mode: 'swim', body: 'diver', medium: 'water' } };
  a.ws.send(JSON.stringify({ type: 'pose', pose }));
  const frame = await until('a frame carrying the diver', () => b.messages.find((m) => m.type === 'frame' && m.poses?.diver));
  S.check('W1 a 3D swim pose reaches a spectator whole (position, orientation, locomotion)', Bun.deepEquals(frame.poses.diver, pose), frame.poses.diver);
  const c = await client('late', true);
  const late = c.messages.find((m) => m.type === 'snapshot').present.find((p: any) => p.id === 'diver')?.pose;
  S.check('W2 a late joiner\'s snapshot carries the diver\'s pose', Bun.deepEquals(late, pose), late);
  const marker = b.messages.length;
  a.ws.send(JSON.stringify({ type: 'pose', pose: { ...pose, q: [0, 0, 0, 0] } }));
  b.ws.send(JSON.stringify({ type: 'pose', pose }));
  await pause('W3/W4: nothing is relayed within 200 ms of a non-unit quaternion or a spectator\'s pose', 200);
  const since = b.messages.slice(marker).filter((m) => m.type === 'frame');
  S.check('W3 a pose with a non-unit quaternion is dropped', !since.some((m) => m.poses?.diver?.q?.[3] === 0));
  S.check('W4 a spectator\'s pose is never relayed', !since.some((m) => m.poses?.observer));
  a.ws.send(JSON.stringify({ type: 'request', id: 's1', verb: 'say', args: { text: 'underwater wire check' } }));
  S.check('W5 a say reaches the spectator as a log entry', await tryUntil('public chat', () => b.messages.some((m) => m.type === 'log' && (m.entries ?? []).some((e: any) => e.kind === 'say'))));
  a.ws.close();
  S.check('W6 the diver\'s leave reaches the spectator', await tryUntil('departure', () => b.messages.some((m) => m.type === 'leave' && m.id === 'diver')));
  const log = readFileSync(join(scratch, 'worlds', 'underwater-test', 'world.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  S.check('W7 the say is in the log', log.some((e) => e.kind === 'say'));
  const authored = log.filter((e) => e.kind === 'change' && e.actor !== 'system' && !(e.op === 'batch' && log[e.cause]?.verb === 'create-world'));
  S.check('W8 movement writes nothing to the log (the only authored change is the founding batch)', authored.length === 0, authored);
} finally { for (const ws of sockets) ws.close(); server.kill(); await server.exited; }
S.done();

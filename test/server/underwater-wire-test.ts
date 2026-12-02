// Real WS relay/late-join/authority regression on an isolated throwaway sequencer.
// The world is founded first (joining never founds one), a join folds the log (replica: true), a say is a request, and
// the log is world.jsonl's say/request/change entries (an accepted create or set is a request, then its change).
import { foundWorlds, startServer } from '../harness/harness.ts';
import { suite } from '../gate/suite.ts';
import { until, tryUntil } from '../gate/wait.ts';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { helloOf } from '../../shared/protocol/hello.js';
const S = suite('underwater-wire');
const scratch = mkdtempSync(join(tmpdir(), 'eido-underwater-'));
foundWorlds(join(scratch, 'worlds'), ['underwater-test']);
mkdirSync(join(scratch, 'logs'));
const srv = await startServer({ ...process.env, HOST: '127.0.0.1', JOIN_TOKEN: 'underwater-test-door', WORLDS_DIR: join(scratch, 'worlds'),
  OPT_DIR: join(scratch, 'opt'), RELAY_STATE_DIR: join(scratch, 'opt'), SKIP_OPT_SWEEP: '1', RECORD_FRAMES: '0' },
  join(scratch, 'logs'), { from: Number(process.env.UNDERWATER_TEST_PORT) || 18993, tag: 'underwater' });
const port = srv.port, server = srv.proc;
const sockets: WebSocket[] = [];
async function client(id: string, spectate = false) {
  const messages: any[] = []; const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); sockets.push(ws);
  ws.onopen = () => ws.send(JSON.stringify({ type: 'join', hello: helloOf(), world: 'underwater-test', id, spectate, token: 'underwater-test-door', replica: true }));
  ws.onmessage = (e) => messages.push(JSON.parse(String(e.data)));
  await until(`${id} join`, () => messages.some((m) => m.type === 'snapshot'));
  return { ws, messages };
}
try {
  if (srv.dead) throw Error(`the scratch server did not come up: ${readFileSync(srv.log + '.err', 'utf8').slice(-400)}`);
  const synced = async (who: { ws: WebSocket; messages: any[] }, id: string) => {
    who.ws.send(JSON.stringify({ type: 'request', id, verb: 'help', args: {} }));
    await until('The server answers a help request, so it has handled every earlier message on that socket.', () => who.messages.some((m) => m.type === 'reply' && m.id === id));
  };
  const a = await client('diver'), b = await client('observer', true);
  const pose = { p: [12, -30, 8], yaw: .2, speed: 1.4, clip: 'walk', q: [0, 0, 0, 1], locomotion: { mode: 'swim', body: 'diver', medium: 'water' } };
  a.ws.send(JSON.stringify({ type: 'pose', pose }));
  const frame = await until('a frame carrying the diver', () => b.messages.find((m) => m.type === 'frame' && m.poses?.diver));
  S.check('W1 The server relays the diver\'s swim pose to the spectator exactly as the diver sent it.', Bun.deepEquals(frame.poses.diver, pose), frame.poses.diver);
  const c = await client('late', true);
  const late = c.messages.find((m) => m.type === 'snapshot').present.find((p: any) => p.id === 'diver')?.pose;
  S.check('W2 The snapshot for a late visitor includes the diver\'s current pose.', Bun.deepEquals(late, pose), late);
  const marker = b.messages.length;
  b.ws.send(JSON.stringify({ type: 'pose', pose }));
  await synced(b, 'observer-sync');
  a.ws.send(JSON.stringify({ type: 'pose', pose: { ...pose, q: [0, 0, 0, 0] } }));
  await synced(a, 'diver-sync');
  const d = await client('later', true);
  const held = d.messages.find((m) => m.type === 'snapshot').present.find((p: any) => p.id === 'diver')?.pose;
  S.check('W3 The server drops a pose whose quaternion is not of unit length.', Bun.deepEquals(held?.q, [0, 0, 0, 1]), held);
  const sentinel = { ...pose, p: [13, -30, 8] };
  a.ws.send(JSON.stringify({ type: 'pose', pose: sentinel }));
  await tryUntil('A frame carries the diver\'s next pose, sent after both sync replies.', () => b.messages.some((m) => m.type === 'frame' && m.poses?.diver?.p?.[0] === 13));
  const since = b.messages.slice(marker).filter((m) => m.type === 'frame');
  S.check('W4 Spectators\' poses are never passed on to other people.', since.some((m) => m.poses?.diver?.p?.[0] === 13) && !since.some((m) => m.poses?.observer), since.length);
  a.ws.send(JSON.stringify({ type: 'request', id: 's1', verb: 'say', args: { text: 'underwater wire check' } }));
  S.check('W5 The diver\'s chat line reaches the spectator as a log entry.', await tryUntil('public chat', () => b.messages.some((m) => m.type === 'log' && (m.entries ?? []).some((e: any) => e.kind === 'say'))));
  a.ws.close();
  S.check('W6 The spectator hears that the diver has left.', await tryUntil('departure', () => b.messages.some((m) => m.type === 'leave' && m.id === 'diver')));
  const log = readFileSync(join(scratch, 'worlds', 'underwater-test', 'world.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  S.check('W7 The diver\'s chat line is written to the world\'s log.', log.some((e) => e.kind === 'say'));
  const authored = log.filter((e) => e.kind === 'change' && e.actor !== 'system' && !(e.op === 'batch' && log[e.cause]?.verb === 'create-world'));
  S.check('W8 Movement writes nothing to the log, so the founding batch is the only change anyone authored.', authored.length === 0, authored);
} finally { for (const ws of sockets) ws.close(); server.kill(); await server.exited; }
S.done();

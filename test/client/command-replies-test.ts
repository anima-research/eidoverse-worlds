// command-replies-test — what a chat command says when its request got no answer, and where its hints point.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/command-replies-test.ts
// The real handlers.js and registry.js, with net.js's requestDebug stood in (grant-command-test's harness).
// #291: /debug tells an unanswered flight-recorder read from an empty recorder. #285: /rename and /name's help name what reopens the door.
import '../fixtures/reach-frame-fixture.ts';   // stands in for the renderer cone handlers.js reaches (avatar.js, reach-net.js)
import { mock } from 'bun:test';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { until } from '../gate/wait.ts';
import { suite } from '../gate/suite.ts';
const { check, done } = suite('command-replies');
const noop = () => {};
const messages: string[] = [];
let debugAnswer: () => Promise<any> = async () => ({ events: [] });
const sentReqs: any[] = [];
const exits: { unstuck: any; respawn: any; asked: number; off: string | null } = { unstuck: { spot: null, ok: false }, respawn: { ok: false, refused: null }, asked: 0, off: null };   // what controller.js unstickMe / respawnAsked / offGround answer
const mounts = new Map<string, any>();
const puts: any[][] = [];
const labels = new Map<string, string>();
const modules: any = {
  'base.js': { CONFIG: { name: 'me' }, bus: { on: noop, emit: noop }, report: noop },
  'render/capture.js': { captureFrame: noop },
  'world.js': { entities: new Map(), avatarMounts: mounts, componentMapOf: (id: string) => (labels.has(id) ? { label: labels.get(id) } : null), roleOf: noop, worldHasOwner: () => true },
  'net.js': { net: { myId: 'me' }, identityOf: () => null, replica: { st: { entities: {} }, active: true }, replicaActive: () => true,
    sendRequest: async () => ({ ok: true }), sendMod: noop, sendPuppet: noop, sendWorldFork: noop, sendWorldFound: noop, sendWorldReset: noop,
    requestDebug: () => debugAnswer(), sendAnim: noop, sendDrag: noop },
  'player/remotes.js': { remotes: new Map() },
  'player/controller.js': { myState: { pos: { x: 0, y: 0, z: 0 } }, setPosture: noop, loopAnim: () => false, standUp: noop, sitHere: noop, flightReport: () => '', flying: () => false, offGround: () => exits.off, unstickMe: async () => { exits.asked++; return exits.unstuck; }, respawnAsked: async () => { exits.asked++; return exits.respawn; } },
  'hand-actions.js': { punt: noop, grab: noop, put: (...a: any[]) => { puts.push(a); }, drop: noop, throwHeld: noop }, 'ui/chat.js': { logChat: (_w: string, t: string) => messages.push(t) },
  'ui/ui.js': { toggleHelp: noop, flashHint: noop, toast: noop }, 'scene-graph.js': { sceneAttach: noop, sceneDetach: noop },
  'player/consent.js': { setPushable: noop, pushable: () => false }, 'player/local-body.js': { trySitOn: noop, vacateSeat: noop }, 'player/my-body.js': { getMe: () => null },
  'edit/writes.js': { send: async (req: any) => { sentReqs.push(req); return { ok: true }; }, clientLevelFor: () => 'see' }, 'ui/style-panel.js': { panelAlpha: () => 1, setPanelAlpha: noop },
};
const at = (name: string) => fileURLToPath(new URL('../../client/lib/' + name, import.meta.url));
const stale = Object.keys(modules).filter((name) => !existsSync(at(name)));   // a mock on a path that moved mocks nothing
if (stale.length) { check('every stand-in names a module that exists', false, stale.join(', ')); done(); }
for (const [name, exports] of Object.entries(modules)) mock.module(at(name), () => exports as any);
await import('../../client/lib/ui/commands/handlers.js');
const { dispatch, COMMANDS } = await import('../../client/lib/ui/commands/registry.js');

const run = async (cmd: string, arg = '') => { messages.length = 0; dispatch(cmd, arg); await until(`/${cmd} says something`, () => messages.length > 0 || null, { ms: 2000 }).catch(() => null); return [...messages]; };

// /boom sends each number it was given, 0 included; the authority holds a power below 0.2 to 0.2, which moves nothing
const boomArgs = async (arg: string) => { sentReqs.length = 0; dispatch('boom', arg); await until('/boom sends', () => sentReqs.length > 0 || null, { ms: 2000 }).catch(() => null);
  const a = sentReqs[0]?.args ?? {}; return { power: a.power, radius: a.radius }; };
const boom0 = await boomArgs('0'), boomBare = await boomArgs(''), boom50 = await boomArgs('5 0');
check('/boom 0 sends power 0, not the default', boom0.power === 0 && boom0.radius === undefined, JSON.stringify(boom0));
check('/boom alone sends neither number (the authority uses its defaults)', boomBare.power === undefined && boomBare.radius === undefined, JSON.stringify(boomBare));
check('/boom 5 0 sends radius 0 too', boom50.power === 5 && boom50.radius === 0, JSON.stringify(boom50));
// E-123: non-numeric or extra tokens never silently shift into power/radius
for (const bad of ['x 5', 'foo', '1 2 3']) {
  sentReqs.length = 0;
  const out = await run('boom', bad);
  check(`/boom ${bad} refuses with usage and sends no force request (E-123)`,
    sentReqs.length === 0 && out.length === 1 && /usage: \/boom/.test(out[0]), JSON.stringify({ sent: sentReqs.length, out }));
}

// #291: requestDebug rejects when no answer came (net.js, history-request-test); /debug says so
debugAnswer = async () => { throw new Error('debug: no answer within 8 s'); };
let said = await run('debug', '5');
check("/debug with no answer says the recorder couldn't be read, not that nothing bounced",
  said.length === 1 && /couldn't be read/.test(said[0]) && /no answer within 8 s/.test(said[0]) && !/empty/.test(said[0]), JSON.stringify(said));
debugAnswer = async () => ({ events: [] });
said = await run('debug', '5');
check('(control) /debug with an empty answer says the recorder is empty', said.length === 1 && /flight recorder is empty/.test(said[0]), JSON.stringify(said));
debugAnswer = async () => ({ events: [{ ts: 0, kind: 'deny', verb: 'spawn' }] });
said = await run('debug', '5');
check('(control) /debug with one event prints it', said.length === 1 && /\[deny\] verb=spawn/.test(said[0]), JSON.stringify(said));

// #285: /rename and /name's help point to Profile for mid-visit rename (and ?join=1 for the join screen), never clearing ew-name
said = await run('rename');
check("/rename's hint points to Profile (and ?join=1), a Discord-verified name being Discord's, and never claims unsupported or to clear ew-name",
  said.length === 1 && /Profile/.test(said[0]) && /\?join/.test(said[0]) && /Discord/.test(said[0]) && !/isn't supported/.test(said[0]) && !/ew-name/.test(said[0]) && !/authority/.test(said[0]), JSON.stringify(said));
const nameHelp = COMMANDS.find((c: any) => c.name === 'name')?.help ?? '';
check("/name's help points to Profile (and ?join=1), a Discord-verified one being Discord's",
  /Profile/.test(nameHelp) && /\?join/.test(nameHelp) && !/isn't supported/.test(nameHelp) && !/authority/.test(nameHelp) && /Discord/.test(nameHelp), nameHelp);


// /unstuck and /respawn: which answer of controller.js unstickMe / respawnAsked the reply tells apart. Not stuck and nothing
// free both point to /respawn (walled in is a /respawn case, R 12-08); a refusal gives the world's reason; a timeout
// that may still land never says refused; one that didn't land says so.
{
  const REF = { code: 'holding', reason: 'you are holding cup', fix: 'put it down first' };
  for (const [cmd, answer, want, not] of [
    ['unstuck', { spot: { x: 0, y: 0, z: 0, how: 'free' }, ok: true }, /not stuck.*\/respawn/, null],
    ['unstuck', { spot: null, ok: false }, /\/respawn/, null],
    ['unstuck', { spot: { x: 0, y: 0, z: 0, how: 'on-top' }, ok: false, refused: REF }, /refused: you are holding cup \(put it down first\)/, null],
    ['respawn', { ok: false, refused: { code: 'timeout', reason: 'r', mayHaveLanded: true } }, /may still land/, /refused/],
    ['respawn', { ok: false, refused: { code: 'timeout', reason: 'r', didntLand: true, at: [1, 0, 2] } }, /1\.0, 0\.0, 2\.0.*didn't land/, /may still land/],
  ] as [string, any, RegExp, RegExp | null][]) {
    exits.unstuck = cmd === 'unstuck' ? answer : exits.unstuck; exits.respawn = cmd === 'respawn' ? answer : exits.respawn;
    const said = await run(cmd);
    check(`/${cmd} answered ${JSON.stringify(answer).slice(0, 70)} says ${want}`, said.length === 1 && want.test(said[0]) && !(not && not.test(said[0])), JSON.stringify(said));
  }
  exits.unstuck = { spot: { x: 0, y: 0, z: 0, how: 'nearby' }, ok: false, refused: { code: 'too-fast', reason: "that's 3 m", fix: 'walk there in steps, or move {to, teleport: true}' } };
  let said = await run('unstuck');
  check('/unstuck refused with a fix that says teleport: the reason, never that fix (/respawn is named instead)', said.length === 1 && /that's 3 m/.test(said[0]) && !/teleport/.test(said[0]) && /\/respawn/.test(said[0]), JSON.stringify(said));
  exits.asked = 0; mounts.set('me', { to: 'bench.hook' });   // on a socket with no station: occupiedBody() is null, the mount is real
  const seated = [await run('unstuck'), await run('respawn')];
  check('/unstuck and /respawn on a socket with no station: seated (avatarMounts, as localbody.js and the agent read it), nothing asked', exits.asked === 0 && seated.every((l) => /on a seat/.test(l[0] ?? '')), JSON.stringify(seated));
  mounts.clear(); exits.off = 'in the air'; exits.asked = 0;
  said = await run('unstuck');
  check('/unstuck mid-jump or falling: not stuck, nothing asked (not "nothing near you is free")', exits.asked === 0 && /not stuck: you're in the air/.test(said[0] ?? ''), JSON.stringify(said));
  exits.off = null;
}

// /put <held> on|in <thing> [socket] aims put at a socket (the agent's put {id, to, socket?}); without on|in it sets down as before
modules['world.js'].entities.set('lamp-1', {}).set('rack-1', {}).set('k-9', {}).set('k-8', {}); labels.set('k-9', 'red key').set('k-8', 'key rack');
for (const [arg, want] of [['lamp in rack hook', [['lamp-1', null, { to: 'rack-1', socket: 'hook' }]]], ['lamp on rack', [['lamp-1', null, { to: 'rack-1', socket: null }]]],
  ['red key into key rack hook', [['k-9', null, { to: 'k-8', socket: 'hook' }]]], ['"red key" onto "key rack"', [['k-9', null, { to: 'k-8', socket: null }]]], ['red key', [['k-9']]], ['', [[undefined]]]] as const) {
  puts.length = 0; dispatch('put', arg);
  check(`/put ${arg}`, JSON.stringify(puts) === JSON.stringify(want), JSON.stringify(puts)); }
done();

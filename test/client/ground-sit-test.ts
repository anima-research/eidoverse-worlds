// ground-sit-test — bare /sit sits right where you stand (#152): it never takes a seat in reach, and /sit ground
// (or /sit here) is the same ground sit even beside a thing called "ground". Seats are taken by name (/sit <thing>)
// or by X. Drives the REAL handlers.js, registry.js and localbody.js; every other import is a stand-in derived
// from their import lines (harness from atomantic's PR #165). controller.js sitHere (the ground sit itself, and the
// sit tile) is posture-tiles-test's.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/ground-sit-test.ts
// The product line each row guards:
//   G1 handlers.js's sit going back to trySitOn(null) for a bare /sit, or thingNamed/trySitOn for ground|here → red
//   G2 dismountMe's end posture lost on either way off (at once, or after a leave clip) → you stand up, not sit
import { mock } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import * as THREE from '../../client/node_modules/three/build/three.module.js';
import { suite } from '../gate/suite.ts';
const { check, done } = suite('ground-sit');

const base = resolve(import.meta.dir, '../../client/lib') + sep;
const requests: [string, any][] = [];
const postures: string[] = [];
const chats: string[] = [];
let groundSits = 0;
let me: any = null;
const myState: any = { pos: new THREE.Vector3(), yaw: 0, seat: null, clip: 'idle' };
const avatarMounts = new Map<string, any>();
const entities = new Map<string, any>();
const bags = new Map<string, any>();
const parents = new Map<string, string>();
const where = new Map<string, number[]>();
const seat = (host: string, label: string, at: number[], station: any = { action: 'sit' }) => {
  const sid = `${host}-seat`;
  entities.set(host, new THREE.Group());
  bags.set(host, { label });
  bags.set(sid, { socket: { name: 'seat' }, station });
  parents.set(sid, host); where.set(sid, at);
  return sid;
};

const REAL = new Set(['player/localbody.js', 'ui/commands/handlers.js', 'ui/commands/registry.js']);
const overrides: Record<string, Record<string, unknown>> = {
  'core.js': { THREE, camera: new THREE.PerspectiveCamera(60, 1, 0.05, 100) },
  'base.js': { CONFIG: { name: 'me' }, bus: { on() {}, emit() {} }, report() {} },
  'player/controller.js': { myState, keys: new Set(), xrIntent: {}, camYaw: 0, camPitch: 0, setPosture: (p: string) => { postures.push(p); }, sitHere: () => { groundSits++; } },
  'world.js': {
    avatarMounts, entities, bags: () => bags, bagOf: (id: string) => bags.get(id) ?? null,
    parentIdOf: (sid: string) => parents.get(sid) ?? null,
    socketWorldPos: (sid: string, v: any) => { const p = where.get(sid); return p ? v.set(p[0], p[1], p[2]) : null; },
    seatSocket: (sid: string) => ({ host: parents.get(sid), station: bags.get(sid)?.station }),
    socketsOn: () => [],
    setBodySeat: (name: string, to: any) => { if (to) avatarMounts.set(name, to); else avatarMounts.delete(name); },
    mountTransform: () => null,
    worldHasOwner: () => true,
  },
  'net.js': { sendRequest: async (verb: string, args: any) => { requests.push([verb, args]); return { ok: true }; }, identities: new Map() },
  'ui/chat.js': { logChat: (_w: string, t: string) => { chats.push(t); } },
  'ui/ui.js': { flashHint: () => {}, html: (s: TemplateStringsArray, ...v: unknown[]) => String.raw({ raw: s }, ...v) },
  'ui/plainwords.js': { plain: (w: string) => w, called: (id: string) => id, typeable: (w: string) => w },
  'edit/myview.js': { outOfMyView: () => false },
  'player/mybody.js': { getMe: () => me },
  'thingphysics.js': { physicsApi: { mine: () => [] } },
};
const wanted = new Map<string, Set<string>>();
for (const file of REAL) {
  const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
  const src = readFileSync(base + file, 'utf8');
  for (const m of src.matchAll(/import\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\}|\*\s+as\s+([\w$]+))?\s*from\s*'(\.\.?\/[\w./]+\.js)'/g)) {
    const abs = resolve(base, dir, m[4]);
    if (!abs.startsWith(resolve(base) + sep)) continue;   // shared/ stays real
    const target = relative(base, abs).split(sep).join('/');
    const names = wanted.get(target) ?? new Set<string>();
    for (const part of (m[2] ?? '').split(',')) { const n = part.trim().split(/\s+as\s+/)[0]; if (n) names.add(n); }
    if (m[1]) names.add('default');
    wanted.set(target, names);
  }
}
for (const [file, names] of wanted) {
  if (REAL.has(file)) continue;
  const exports: Record<string, unknown> = {};
  for (const n of names) exports[n] = () => undefined;
  Object.assign(exports, overrides[file] ?? {});
  mock.module(resolve(base, file), () => exports);
}

await import('../../client/lib/ui/commands/handlers.js');
const { dispatch } = await import('../../client/lib/ui/commands/registry.js');
const { dismountMe, updateMountedMe } = await import('../../client/lib/player/localbody.js');
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };   // sendRequest's answer, then take()
const reset = () => { requests.length = 0; postures.length = 0; chats.length = 0; groundSits = 0; myState.seat = null; avatarMounts.clear(); me = null; };

seat('chair', 'chair', [0.6, 0, 0]);               // well inside X's reach
seat('ground-bench', 'ground', [1, 0, 0]);         // its id and its label both start with "ground"
seat('swing', 'swing', [9, 0, 0], { action: 'sit', leave: 'swing_off' });   // getting off plays a clip
const sat: Record<string, unknown> = {};
for (const words of ['', 'ground', ' GROUND ', 'here']) {
  reset(); dispatch('sit', words); await settle();
  sat[`/sit ${words.trim()}`.trim()] = { asked: requests.map(([v, a]) => `${v} ${a?.id}`), groundSits, mounted: avatarMounts.get('me')?.to ?? null };
}
check('G1 bare /sit beside a chair, and /sit ground|here beside a ground-bench: the ground sit where you stand, no seat asked for',
  Object.values(sat).every((s: any) => s.asked.length === 0 && s.groundSits === 1 && s.mounted === null), JSON.stringify(sat));

// getting off to sit (controller.js sitHere's hook, as localbody.js registers it): you end sitting where getting off puts you
const off: Record<string, unknown> = {};
for (const how of ['at once', 'after a leave clip']) {
  reset(); avatarMounts.set('me', { to: how === 'at once' ? 'chair-seat' : 'swing-seat' });
  if (how !== 'at once') me = { root: new THREE.Object3D(), ensureClip: () => ({ getClip: () => ({ duration: 0.01 }) }), setSeatBlend() {}, locomotion: null };
  const left = dismountMe('menu', null, 'sit');
  if (me) { const now = performance.now; performance.now = () => now.call(performance) + 1000; try { updateMountedMe(1 / 60); } finally { performance.now = now; } }
  off[how] = { left, mounted: avatarMounts.get('me')?.to ?? null, postures: [...postures] };
}
check('G2 off a seat to sit, at once or after its leave clip: off it, and sitting (not standing) where that put you',
  Object.values(off).every((o: any) => o.left && o.mounted === null && o.postures.at(-1) === 'sit'), JSON.stringify(off));

// G3 (C-1): /sit <name> on a thing with no free seat (or an unknown/short name) tells you instead of silently sitting on the floor
entities.set('rock', new THREE.Group()); bags.set('rock', { label: 'rock' });
reset(); dispatch('sit', 'rock'); await settle();
const rockRes = { postures: [...postures], groundSits, chats: [...chats] };
reset(); dispatch('sit', 'ch'); await settle();
const shortRes = { postures: [...postures], groundSits, chats: [...chats] };
check('G3 /sit <name> with no free seat or unknown/short name logs a clear message instead of silently sitting on the floor (C-1)',
  rockRes.postures.length === 0 && rockRes.groundSits === 0 && rockRes.chats.some((c) => /rock has no free seat/.test(c))
  && shortRes.postures.length === 0 && shortRes.groundSits === 0 && shortRes.chats.some((c) => /nothing here called "ch"/.test(c)),
  JSON.stringify({ rockRes, shortRes }));

done();

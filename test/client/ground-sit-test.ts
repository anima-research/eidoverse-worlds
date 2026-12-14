// ground-sit-test.ts — /sit ground (or /sit here) sits where you stand, never on a seat.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/ground-sit-test.ts
import { strict as assert } from 'node:assert';
import { mock } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import * as THREE from '../../client/node_modules/three/build/three.module.js';

const base = resolve(import.meta.dir, '../../client/lib') + sep;
const requests: [string, any][] = [];
const postures: string[] = [];
const chat: string[] = [];
const hints: string[] = [];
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
  'player/controller.js': {
    myState, keys: new Set(), xrIntent: {}, camYaw: 0, camPitch: 0,
    setPosture: (p: string) => { postures.push(p); },
  },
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
  'ui/chat.js': { logChat: (_who: string, s: string) => { chat.push(String(s)); } },
  'ui/ui.js': {
    flashHint: (s: unknown) => { hints.push(String(s)); },
    html: (s: TemplateStringsArray, ...v: unknown[]) => String.raw({ raw: s }, ...v),
  },
  'ui/plainwords.js': { plain: (w: string) => w, called: (id: string) => id, typeable: (w: string) => w },
  'edit/myview.js': { outOfMyView: () => false },
  'player/mybody.js': { getMe: () => null },
  'thingphysics.js': { physicsApi: { mine: () => [] } },
};
const wanted = new Map<string, Set<string>>();
for (const file of REAL) {
  const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
  const src = readFileSync(base + file, 'utf8');
  for (const m of src.matchAll(/import\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\}|\*\s+as\s+([\w$]+))?\s*from\s*'(\.\.?\/[\w./]+\.js)'/g)) {
    const abs = resolve(base, dir, m[4]);
    if (!abs.startsWith(resolve(base) + sep)) continue;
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
const settle = () => Promise.resolve().then(() => undefined);
const reset = () => { requests.length = 0; postures.length = 0; chat.length = 0; hints.length = 0; myState.seat = null; avatarMounts.clear(); };

seat('ground-bench', 'ground', [1, 0, 0]);
seat('here-chair', 'here chair', [20, 0, 0]);

// G1, G2: explicit words bypass seats in any case or spacing
for (const words of ['ground', 'here', ' GROUND ', 'Here']) {
  reset();
  dispatch('sit', words);
  await settle();
  assert.deepEqual(requests, [], `/sit ${words.trim()} asks the authority for no seat`);
  assert.deepEqual(postures, ['sit'], `/sit ${words.trim()} sits on the ground`);
  assert.deepEqual(chat, [], `/sit ${words.trim()} says nothing about a seat`);
}

// G3: on a ground-level geometry seat, the ground sit clears it
reset(); myState.seat = { id: 'stool', chair: true };
dispatch('sit', 'ground');
assert.equal(myState.seat, null, 'a geometry seat is cleared');
assert.deepEqual(postures, ['sit']);

// G4: mounted on a seat that lets you go: off first, then sitting
reset(); avatarMounts.set('me', { to: 'ground-bench-seat' });
dispatch('sit', 'here');
await settle();
assert.equal(avatarMounts.has('me'), false, 'getting off the seat');
assert.deepEqual(postures, ['stand', 'sit'], 'stood up off the seat, then sat where you stand');
assert.deepEqual(requests, [], 'and no new seat asked for');

// G5: mounted on a seat that refuses dismount (leaveBy 'script'): stay seated, no ground sit
reset(); seat('throne', 'throne', [0.5, 0, 0], { action: 'sit', leaveBy: 'script' });
avatarMounts.set('me', { to: 'throne-seat' });
dispatch('sit', 'ground');
await settle();
assert.equal(avatarMounts.get('me')?.to, 'throne-seat', 'a seat that won\'t let you go keeps you');
assert.deepEqual(postures, [], 'and no ground posture is struck while seated');
assert.equal(hints.length, 1, 'its hint says how to get up');
assert.equal(myState.seat, null);
bags.delete('throne-seat');

// Plain /sit command dispatch still takes a seat in reach (neither client-check nor actionbar-test drives /sit)
reset();
dispatch('sit', '');
await settle();
assert.equal(requests[0]?.[0], 'use', 'plain /sit still takes the seat in reach');
assert.equal(requests[0]?.[1].id, 'ground-bench-seat');

console.log('ground-sit: explicit bypass, geometry seat clear, dismount, script-only refusal and plain /sit passed');
process.exit(0);

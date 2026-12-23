// ground-sit-test — bare /sit sits right where you stand (#152): it never takes a seat in reach, and /sit ground
// (or /sit here) is the same ground sit even beside a thing called "ground". Seats are taken by name (/sit <thing>)
// or by X. Drives the REAL handlers.js, registry.js and local-body.js; every other import is a stand-in derived
// from their import lines (harness from atomantic's PR #165). controller.js sitHere (the ground sit itself, and the
// sit tile) is posture-tiles-test's.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/ground-sit-test.ts
// The product line each row guards:
//   G1 handlers.js's sit going back to trySitOn(null) for a bare /sit, or entityNamed/trySitOn for ground|here → red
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
const busEvents: [string, any][] = [];
let requestHandler: ((verb: string, args: any) => any) | null = null;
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

const REAL = new Set(['player/local-body.js', 'ui/commands/handlers.js', 'ui/commands/registry.js']);
const overrides: Record<string, Record<string, unknown>> = {
  'core.js': { THREE, camera: new THREE.PerspectiveCamera(60, 1, 0.05, 100) },
  'base.js': { CONFIG: { name: 'me' }, bus: { on() {}, emit(t: string, p?: any) { busEvents.push([t, p]); } }, report() {} },
  'player/controller.js': { myState, keys: new Set(), xrIntent: {}, camYaw: 0, camPitch: 0, setPosture: (p: string) => { postures.push(p); }, sitHere: () => { groundSits++; } },
  'world.js': {
    avatarMounts, entities, bags: () => bags, componentMapOf: (id: string) => bags.get(id) ?? null,
    parentIdOf: (sid: string) => parents.get(sid) ?? null,
    socketWorldPos: (sid: string, v: any) => { const p = where.get(sid); return p ? v.set(p[0], p[1], p[2]) : null; },
    seatSocket: (sid: string) => ({ host: parents.get(sid), station: bags.get(sid)?.station }),
    socketsOn: () => [],
    setBodySeat: (name: string, to: any) => { if (to) avatarMounts.set(name, to); else avatarMounts.delete(name); },
    mountTransform: () => null,
    worldHasOwner: () => true,
  },
  'net.js': { sendRequest: async (verb: string, args: any) => { requests.push([verb, args]); return requestHandler ? requestHandler(verb, args) : { ok: true }; }, identities: new Map() },
  'ui/chat.js': { logChat: (_w: string, t: string) => { chats.push(t); } },
  'ui/ui.js': { flashHint: () => {}, html: (s: TemplateStringsArray, ...v: unknown[]) => String.raw({ raw: s }, ...v) },
  'ui/entity-names.js': { plain: (w: string) => w, called: (id: string) => id, typeable: (w: string) => w },
  'edit/my-view.js': { outOfMyView: () => false },
  'player/my-body.js': { getMe: () => me },
  'hand-actions.js': { physicsApi: { mine: () => [] } },
};
const wanted = new Map<string, Set<string>>();
for (const file of REAL) {
  const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
  const src = readFileSync(base + file, 'utf8');
  for (const m of src.matchAll(/import\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\}|\*\s+as\s+([\w$]+))?\s*from\s*'(\.\.?\/[\w./-]+\.js)'/g)) {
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
const { dismountMe, updateMountedMe } = await import('../../client/lib/player/local-body.js');
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };   // sendRequest's answer, then take()
const reset = () => { requests.length = 0; postures.length = 0; chats.length = 0; busEvents.length = 0; requestHandler = null; groundSits = 0; myState.seat = null; myState.pos.set(0, 0, 0); avatarMounts.clear(); me = null; };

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

// getting off to sit (controller.js sitHere's hook, as local-body.js registers it): you end sitting where getting off puts you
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

// G4-G6: real local-body.js trySitOn + dismountMe wired to real shared/protocol/authority.js
{
  const D = await import('../../shared/protocol/authority.js');
  const P = await import('../../shared/protocol/perceive.js');
  const { custodyAt } = await import('../../server/custody.ts');
  const { scratch } = await import('../gate/common.ts');
  const { trySitOn } = await import('../../client/lib/player/local-body.js');
  const root = scratch('ground-sit-vacate');
  P.untypedLoud(true);
  let clockMs = 1_700_000_000_000;
  let seqW = 0;
  const makeWorld = (withMug: boolean) => {
    let saves = 0;
    const w = D.worldOf({
      name: withMug ? `mug-world-${++seqW}` : `quiet-world-${++seqW}`,
      entries: [],
      now: () => (clockMs += 1000),
      writeLine: () => {},
      presence: { bodies: {}, holds: {} },
      savePresence: () => { saves++; },
      custody: custodyAt(resolve(root, `custody-${seqW}.json`)),
    });
    const req = (actor: string, verb: string, args: any = {}) => D.request(w, actor, verb, args);
    req('owner', 'create-world', { title: w.name });
    req('owner', 'set', { id: '@world', component: 'default-role', value: { role: 'basic' } });
    req('owner', 'set', { id: '@world', component: 'spawn', value: { pos: [0, 0, 0], radius: 3 } });
    const c1 = req('owner', 'create', { components: { label: 'chair1', transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } } }).refs[0].id;
    const s1 = req('owner', 'create', { components: { parent: { to: c1 }, transform: { pos: [0, 0.5, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, socket: { name: 'seat' }, station: { action: 'sit' } } }).refs[0].id;
    const c2 = req('owner', 'create', { components: { label: 'chair2', transform: { pos: [16, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } } }).refs[0].id;
    const s2 = req('owner', 'create', { components: { parent: { to: c2 }, transform: { pos: [0, 0.5, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, socket: { name: 'seat' }, station: { action: 'sit' } } }).refs[0].id;
    if (withMug) {
      req('owner', 'create', { components: { label: 'mug', transform: { pos: [1, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, grabbable: {} } });
    }
    return { w, req, c1, s1, c2, s2, getSaves: () => saves };
  };
  const registerChair = (host: string, sock: string, label: string, at: number[]) => {
    entities.set(host, new THREE.Group());
    bags.set(host, { label });
    bags.set(sock, { socket: { name: 'seat' }, station: { action: 'sit' } });
    parents.set(sock, host);
    where.set(sock, at);
  };

  // G4 (red on main): world without physics/grabbables, two seats 16 m apart (> 3.5 m).
  // Basic (non-inspect) untracked visitor sits on chair 1, gets up, walks to chair 2, sits on chair 2.
  {
    reset();
    const { w, req, c1, s1, c2, s2, getSaves } = makeWorld(false);
    registerChair(c1, s1, 'chair1', [0, 0.5, 0]);
    registerChair(c2, s2, 'chair2', [16, 0.5, 0]);
    requestHandler = (verb, args) => req('visitor', verb, args);
    const logBefore = w.entries.length;
    myState.pos.set(0, 0, 0);
    trySitOn(c1); await settle();
    const onChair1 = avatarMounts.get('me')?.to === s1 && w.presence.occupants?.visitor?.to === s1;
    const savesBeforeVacate = getSaves();
    dismountMe('menu'); await settle();
    const savesDelta = getSaves() - savesBeforeVacate;
    const emittedVacating = busEvents.some(([t, p]) => t === 'seat-vacating' && typeof p?.then === 'function');
    const afterLeave = avatarMounts.get('me') == null && !w.presence.occupants?.visitor && w.presence.bodies.visitor === undefined;
    myState.pos.set(16, 0, 0);
    trySitOn(c2); await settle();
    const onChair2 = avatarMounts.get('me')?.to === s2 && w.presence.occupants?.visitor?.to === s2;
    check('G4 non-physics world: basic untracked visitor sits chair 1, gets up (1 savePresence), walks 16 m, sits chair 2 (no body fabricated, nothing logged)',
      onChair1 && afterLeave && onChair2 && emittedVacating && savesDelta === 1 && w.presence.bodies.visitor === undefined && w.entries.length === logBefore,
      JSON.stringify({ onChair1, afterLeave, onChair2, emittedVacating, savesDelta, body: w.presence.bodies.visitor, logDelta: w.entries.length - logBefore, chats }));

    // G5: a late "vacate chair 1" arriving after sitting on chair 2 leaves chair 2 occupancy intact (as basic user under untypedLoud)
    const late = req('visitor', 'vacate', { socket: s1 });
    check('G5 late vacate naming chair 1 does not clear occupancy on chair 2',
      late?.ok === true && late.vacated === false && w.presence.occupants?.visitor?.to === s2,
      JSON.stringify({ late, occ: w.presence.occupants?.visitor }));
  }

  // G6: world with a grabbable mug (tracked basic body) — vacate runs endDrivesBy -> vacateAt -> clearOccupant in order
  {
    reset();
    const { w, req, getSaves } = makeWorld(true);
    // Boat starts at [2.5, 0, 0]; visitor arrives at [0, 0, 0], boards helm, drives boat to [6.0, 0, 0], then vacates.
    // Exact order matters: endDrivesBy commits [6.0, 0, 0] before vacateAt reads the seat's world pos -> body lands at [6.0, 0.5, 0].
    const boat = req('owner', 'create', { components: { label: 'boat', transform: { pos: [2.5, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, drive: { maxSpeed: 6, turnRate: 1.5 } } }).refs[0].id;
    const helm = req('owner', 'create', { components: { parent: { to: boat }, transform: { pos: [0, 0.5, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, socket: { name: 'helm' }, station: { action: 'drive', input: { move: 'drive' } } } }).refs[0].id;
    entities.set(boat, new THREE.Group());
    bags.set(boat, { label: 'boat' });
    bags.set(helm, { socket: { name: 'helm' }, station: { action: 'drive', input: { move: 'drive' } } });
    parents.set(helm, boat);
    where.set(helm, [2.5, 0.5, 0]);
    requestHandler = (verb, args) => req('visitor', verb, args);

    const arr = req('visitor', 'move', { to: [0, 0, 0] });
    myState.pos.set(2.5, 0, 0);
    trySitOn(boat); await settle();
    const drv = req('visitor', 'drive', { id: boat, pos: [6.0, 0, 0], q: [0, 0, 0, 1] });
    const savesBefore = getSaves();
    dismountMe('menu'); await settle();
    const savesDelta = getSaves() - savesBefore;
    const atAfter = w.presence.bodies.visitor?.at;
    const busAt = busEvents.find(([t]) => t === 'seat-vacated')?.[1];
    // Next step to [8.5, 0, 0] is 2.5 m from the committed helm [6.0, 0.5, 0] (within TRACK.cap), vs 8.5 m from pre-seat [0, 0, 0]
    const nextStep = req('visitor', 'move', { to: [8.5, 0, 0] });
    const vacateLogged = w.entries.some((e: any) => e.verb === 'vacate');
    check('G6 tracked basic body (world with grabbable mug): vacate ends drive, stamps vacateAt at driven seat pos, clears occupant (1 savePresence), logs no vacate act, and next move measures from the seat',
      arr?.ok === true && drv?.ok === true && !w.presence.occupants?.visitor
      && !w.presence.drives?.[boat] && savesDelta === 1
      && Array.isArray(atAfter) && Math.abs(atAfter[0] - 6.0) < 1e-3 && Math.abs(atAfter[1] - 0.5) < 1e-3
      && Array.isArray(busAt) && Math.abs(busAt[0] - 6.0) < 1e-3
      && nextStep?.ok === true && !vacateLogged,
      JSON.stringify({ arr: arr?.ok, drv, occ: w.presence.occupants?.visitor, drives: w.presence.drives, savesDelta, atAfter, busAt, nextStep, vacateLogged }));
  }
  P.untypedLoud(false);
}

done();

import { GATES, DEFAULT_GATES, DEFAULT_SPACE_M, MAX_SPACE_M, CONSENT_SHAPE } from '../../../shared/protocol/consent.js';
export { GATES, DEFAULT_GATES, DEFAULT_SPACE_M, MAX_SPACE_M };
export const GATE_WORDS = {
  move: { label: 'Allow being moved', tip: 'Whether other people may move your body: shove or knock you over (a /boom blast too), drag you, carry you, or sit you down on something. On by default, unless this world sets its own default.' },
  touch: { label: 'Allow being posed and touched', tip: 'Whether other people may put their hands on you (anywhere, intimate places included), reach into your personal space, or pose your body. Off by default, unless this world sets its own default.' },
};
export const SPACE_WORDS = {
  label: 'Personal space',
  tip: 'Extra space around your body where strangers may not reach when touch is off (0 m turns personal space off). People on your Always allowed list are exempt.',
};

const validSpace = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_SPACE_M ? Math.round(v * 100) / 100 : undefined);

export const KEY = 'ew-body-consent';
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
const lsDel = (k) => { try { localStorage.removeItem(k); } catch { /* private mode */ } };
const plainList = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([id, n]) => typeof id === 'string' && typeof n === 'string')) : {});
const validGateChoice = (v) => (v === 'allow' || v === 'block' ? v : undefined);
const plainPeople = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out = {};
  for (const [id, row] of Object.entries(v)) {
    if (typeof id !== 'string' || !row || typeof row !== 'object' || Array.isArray(row)) continue;
    const move = validGateChoice(row.move), touch = validGateChoice(row.touch);
    if (!move && !touch) continue;
    out[id] = { name: typeof row.name === 'string' ? row.name : id, ...(move ? { move } : {}), ...(touch ? { touch } : {}) };
  }
  return out;
};
const otherGate = (g) => (g === 'move' ? 'touch' : 'move');

export const TOUCH_NOTICE = "Your old \u201callow posing\u201d setting couldn't carry over: Allow being posed and touched now covers being touched, intimate places included, as well as being posed, so it is off. To turn it on, open Settings ▸ body and tick Allow being posed and touched.";
export const BLOCK_FOLLOW_MS = 30 * 86_400_000;
export const BLOCK_FOLLOW_WORDS = `for ${BLOCK_FOLLOW_MS / 86_400_000} days from when you set it, it follows you into the worlds you enter from the browser you set it in; where it has landed, it stays until you remove it`;
const OPS = ['allow', 'block', 'unlist'];
const follows = (q) => q.op === 'block' || (q.op === 'unlist' && q.world === null);
const liveOp = (q, now) => q && OPS.includes(q.op) && typeof q.id === 'string' && Number.isFinite(q.at) && (!follows(q) || now - q.at < BLOCK_FOLLOW_MS);
export function readStored(get = lsGet, now = Date.now()) {
  let raw = null; try { raw = JSON.parse(get(KEY) ?? 'null'); } catch { }
  const bool = (v) => (typeof v === 'boolean' ? v : undefined);
  if (raw && raw.v === CONSENT_SHAPE) {
    const allow = plainList(raw.allow), block = plainList(raw.block), people = plainPeople(raw.people);
    const queue = Array.isArray(raw.queue) ? raw.queue.filter((q) => liveOp(q, now)).map((q) => ({ op: q.op, id: q.id, name: String(q.name ?? q.id), gate: GATES.includes(q.gate) ? q.gate : null, at: q.at, world: typeof q.world === 'string' ? q.world : null, acked: Array.isArray(q.acked) ? q.acked.filter((w) => typeof w === 'string') : [] }))
      : [...Object.entries(block).map(([id, name]) => ({ op: 'block', id, name, gate: null, at: now, world: null, acked: [] })),
        ...(Array.isArray(raw.unlist) ? raw.unlist.filter((id) => typeof id === 'string') : []).map((id) => ({ op: 'unlist', id, name: id, gate: null, at: now, world: null, acked: [] }))];
    const opened = Object.fromEntries(GATES.filter((g) => typeof raw.opened?.[g] === 'string').map((g) => [g, raw.opened[g]]));
    return { move: bool(raw.move), touch: bool(raw.touch), space: validSpace(raw.space), allow, block, people, queue, notice: raw.notice === true, opened };
  }
  const sw = get('ew-body-switch'), pushable = get('ew-pushable'), posable = get('ew-posable');
  const state = { move: undefined, touch: undefined, space: undefined, allow: {}, block: {}, people: {}, queue: [], notice: false, opened: {} };
  if (sw === 'refuse' || sw === 'ask') { state.move = false; state.touch = false; return state; }
  if (sw === 'accept') { state.move = true; state.touch = false; } else { if (pushable !== null) state.move = pushable !== '0'; if (posable !== null) state.touch = false; }
  state.notice = posable === '1';
  return state;
}

let current = readStored();
const guests = new Set();
const save = () => {
  const people = Object.fromEntries(Object.entries(current.people ?? {}).filter(([id]) => !guests.has(id)));
  lsSet(KEY, JSON.stringify({ v: CONSENT_SHAPE, move: current.move, touch: current.touch, ...(typeof current.space === 'number' ? { space: current.space } : {}), ...(current.notice ? { notice: true } : {}), ...(Object.keys(current.opened ?? {}).length ? { opened: current.opened } : {}),
    allow: Object.fromEntries(Object.entries(current.allow).filter(([id]) => !guests.has(id))), block: Object.fromEntries(Object.entries(current.block).filter(([id]) => !guests.has(id))),
    ...(Object.keys(people).length ? { people } : {}),
    queue: current.queue.filter((q) => !guests.has(q.id)) }));
  for (const [g, k] of [['move', 'ew-pushable'], ['touch', 'ew-posable']]) { if (typeof current[g] === 'boolean') lsSet(k, current[g] ? '1' : '0'); else lsDel(k); } };
save();
const listeners = new Set();
const changed = () => { save(); for (const fn of listeners) fn(current); };
/** the migration's notice (TOUCH_NOTICE) the first time it's asked for, then null; taken is remembered */
export function takeNotice() { if (!current.notice) return null; current = { ...current, notice: false }; save(); return TOUCH_NOTICE; }
/** the join line the first-run door says (an agent's is the briefing's `consent`, server/briefing.ts): my two gates, that
 *  everyone's start the same, and where mine are; `chord` is the lantern's key */
export const introWords = (chord) => `Your body has two switches: ${GATE_WORDS.move.label} (on) and ${GATE_WORDS.touch.label} (off), unless a world sets its own, and everyone else's start the same. Each person opens only their own: Settings ▸ Body, or search 'touch' (${chord}).`;
let world = '';
/** the world this page syncs with (its authority's lists are the ones shown and sent to) */
export function useWorld(name) { world = String(name ?? ''); }

let heldGates = null, heldOff = {}, heldSpace = undefined, worldGatesDefault = {};
const openedHere = (g) => current.opened?.[g] === world;
/** The effective default for a gate in this world (the world's body-default if set, else built-in DEFAULT_GATES). */
export const gateDefault = (g) => (typeof worldGatesDefault[g] === 'boolean' ? worldGatesDefault[g] : DEFAULT_GATES[g]);
/** a gate as it shows, the one in force: what I chose, else what the authority last read (the table's, else the world's), else the built-in */
export const gate = (g) => (current[g] === true && heldOff[g] && !openedHere(g) ? false : (current[g] ?? heldGates?.[g] ?? DEFAULT_GATES[g]) === true);
export function setGate(g, on) { if (!GATES.includes(g) || (current[g] === !!on && gate(g) === !!on)) return false;
  const opened = { ...current.opened }; if (on) opened[g] = world; else delete opened[g];
  current = { ...current, [g]: !!on, opened }; changed(); return true; }
/** personal space in metres as it shows: what I chose, else what the authority last read, else DEFAULT_SPACE_M (0 = off) */
export const space = () => current.space ?? heldSpace ?? DEFAULT_SPACE_M;
export function setSpace(m) { const v = validSpace(m); if (v === undefined || (current.space === v && space() === v)) return false;
  current = { ...current, space: v }; changed(); return true; }
let held = null;
const heldListeners = new Set();
const nameOf = (id) => current.allow[id] ?? current.block[id] ?? current.people?.[id]?.name ?? current.queue.find((q) => q.id === id)?.name ?? id;

function normalizeHeldPeople(t) {
  const people = {};
  if (t?.people && typeof t.people === 'object') {
    for (const [id, row] of Object.entries(t.people)) {
      const move = validGateChoice(row?.move), touch = validGateChoice(row?.touch);
      if (move || touch) people[id] = { ...(move ? { move } : {}), ...(touch ? { touch } : {}) };
    }
  }
  for (const id of Array.isArray(t?.allow) ? t.allow : []) {
    if (!people[id]) people[id] = { move: 'allow', touch: 'allow' };
  }
  for (const id of Array.isArray(t?.block) ? t.block : []) {
    if (!people[id]) people[id] = { move: 'block', touch: 'block' };
  }
  return people;
}

function splitStorageFromPeople(peopleMap) {
  const allow = {}, block = {}, people = {};
  for (const [id, row] of Object.entries(peopleMap)) {
    const m = validGateChoice(row?.move), t = validGateChoice(row?.touch);
    const nm = nameOf(id);
    if (m && m === t) { (m === 'allow' ? allow : block)[id] = nm; }
    else if (m || t) { people[id] = { name: nm, ...(m ? { move: m } : {}), ...(t ? { touch: t } : {}) }; }
  }
  return { allow, block, people };
}

export function noteHeld(t, worldGates) {
  const peopleMap = normalizeHeldPeople(t);
  const next = {
    allow: Object.entries(peopleMap).filter(([, r]) => r.move === 'allow' && r.touch === 'allow').map(([id]) => id),
    block: Object.entries(peopleMap).filter(([, r]) => r.move === 'block' && r.touch === 'block').map(([id]) => id),
    people: peopleMap,
  };
  const bool = (v) => (typeof v === 'boolean' ? v : undefined);
  const wDef = Object.fromEntries(GATES.map((g) => [g, bool(worldGates?.[g])]).filter(([, v]) => v !== undefined));
  const gates = Object.fromEntries(GATES.map((g) => [g, bool(t?.[g]) ?? bool(worldGates?.[g])]).filter(([, v]) => v !== undefined));
  const off = Object.fromEntries(GATES.filter((g) => t?.[g] === false).map((g) => [g, true]));
  const nextSpace = validSpace(t?.space);
  const same = JSON.stringify(next) === JSON.stringify(held) && JSON.stringify(gates) === JSON.stringify(heldGates) && JSON.stringify(off) === JSON.stringify(heldOff) && nextSpace === heldSpace && JSON.stringify(wDef) === JSON.stringify(worldGatesDefault);
  held = next; heldGates = gates; heldOff = off; heldSpace = nextSpace; worldGatesDefault = wDef;
  const s = splitStorageFromPeople(peopleMap);
  if (JSON.stringify([s.allow, s.block, s.people]) !== JSON.stringify([current.allow, current.block, current.people ?? {}])) {
    current = { ...current, allow: s.allow, block: s.block, people: s.people }; save();
  }
  if (!same) for (const fn of heldListeners) fn();
}
export function onHeldChange(fn) { heldListeners.add(fn); return () => heldListeners.delete(fn); }

const pendingFor = (id, g = null) => {
  const hit = (q) => q.id === id && !q.acked.includes(world) && (q.op === 'block' || q.world === world || q.world === null);
  if (g) return current.queue.find((q) => hit(q) && q.gate === g) ?? current.queue.find((q) => hit(q) && (q.gate ?? null) === null);
  return current.queue.find((q) => hit(q) && (q.gate ?? null) === null);
};

function storedGate(id, g) {
  if (held) return held.people?.[id]?.[g] ?? null;
  if (id in current.block) return 'block';
  if (id in current.allow) return 'allow';
  return current.people?.[id]?.[g] ?? null;
}

/** A person's list for one gate ('move' | 'touch'), or whole-person when `gate` is omitted: 'allow' | 'block' | null. */
export function listOf(id, g = null) {
  if (g === null) {
    const m = listOf(id, 'move'), t = listOf(id, 'touch');
    return m === t ? m : null;
  }
  if (!GATES.includes(g)) return null;
  const p = pendingFor(id, g);
  if (p && !(p.op === 'unlist' && p.world === null)) return p.op === 'unlist' ? null : p.op;
  const v = storedGate(id, g);
  return v === 'block' ? 'block' : v === 'allow' && !p ? 'allow' : null;
}

/** Per-gate effective consent state for one person (`{ move: 'allow'|'block'|null, touch: 'allow'|'block'|null }`). */
export const personGates = (id) => ({ move: listOf(id, 'move'), touch: listOf(id, 'touch') });

/** Put a person on a list ('allow' | 'block') or take them off (null), for both gates (`gate: null`) or one gate
 *  (`gate: 'move' | 'touch'`). `name` is how the list shows them; a `guest`'s entry is for this visit only (never stored). */
export function setListed(id, list, name = id, { guest = false, gate: g = null } = {}) {
  if (typeof id !== 'string' || !id || !['allow', 'block', null].includes(list)) return false;
  if (g !== null && !GATES.includes(g)) return false;
  const sameName = !list || nameOf(id) === name;
  if (g === null) {
    if (listOf(id, 'move') === list && listOf(id, 'touch') === list && sameName) return false;
  } else {
    if (listOf(id, g) === list && sameName) return false;
  }
  if (guest) guests.add(id);
  const allow = { ...current.allow }, block = { ...current.block }, people = { ...(current.people ?? {}) };
  const nm = String(name);
  let queue;
  if (g === null) {
    delete allow[id]; delete block[id]; delete people[id];
    if (list) (list === 'allow' ? allow : block)[id] = nm;
    queue = [...current.queue.filter((q) => q.id !== id), { op: list ?? 'unlist', id, name: nm, gate: null, at: Date.now(), world, acked: [] }];
  } else {
    const og = otherGate(g), ov = listOf(id, og);
    const nextMove = g === 'move' ? list : ov, nextTouch = g === 'touch' ? list : ov;
    delete allow[id]; delete block[id]; delete people[id];
    if (nextMove && nextMove === nextTouch) {
      (nextMove === 'allow' ? allow : block)[id] = nm;
    } else if (nextMove || nextTouch) {
      people[id] = { name: nm, ...(nextMove ? { move: nextMove } : {}), ...(nextTouch ? { touch: nextTouch } : {}) };
    }
    const split = current.queue.flatMap((q) => {
      if (q.id !== id) return [q];
      if ((q.gate ?? null) === g) return [];
      if ((q.gate ?? null) === null) return [{ ...q, gate: og }];
      return [q];
    });
    queue = [...split, { op: list ?? 'unlist', id, name: nm, gate: g, at: Date.now(), world, acked: [] }];
  }
  current = { ...current, allow, block, people, queue }; changed(); return true;
}

function applyHeldGate(id, op, g) {
  if (!held) return;
  const people = { ...held.people };
  const cur = { ...(people[id] ?? {}) };
  const targets = g ? [g] : GATES;
  for (const k of targets) {
    if (op === 'unlist') delete cur[k];
    else cur[k] = op;
  }
  if (cur.move || cur.touch) people[id] = cur; else delete people[id];
  held = {
    allow: Object.entries(people).filter(([, r]) => r.move === 'allow' && r.touch === 'allow').map(([k]) => k),
    block: Object.entries(people).filter(([, r]) => r.move === 'block' && r.touch === 'block').map(([k]) => k),
    people,
  };
}

/** consentsync: my change for `id` (`op`, optional `gate`) holds in this world now. An allow or unlist is drained; a block,
 *  or an old unlist ('unallow': off allow only), is marked landed here and keeps following until BLOCK_FOLLOW_MS. */
export function landed(op, id, g = null) {
  if (op === 'gate') { if (openedHere(id)) { const opened = { ...current.opened }; delete opened[id]; current = { ...current, opened }; save(); } heldOff = { ...heldOff, [id]: current[id] === false }; return; }
  const now = Date.now(), un = op === 'unallow', is = (q) => (un ? q.op === 'unlist' && q.world === null : q.op === op) && (q.gate ?? null) === (g ?? null);
  const queue = current.queue.flatMap((q) => (q.id !== id || !is(q) ? [q] : follows(q) ? [{ ...q, acked: [...new Set([...q.acked, world])] }] : [])).filter((q) => liveOp(q, now));
  const allow = { ...current.allow }, block = { ...current.block }, people = { ...(current.people ?? {}) };
  if (un) {
    if (held) {
      const hp = { ...held.people }, cur = { ...(hp[id] ?? {}) };
      for (const k of GATES) if (cur[k] === 'allow') delete cur[k];
      if (cur.move || cur.touch) hp[id] = cur; else delete hp[id];
      held = { allow: Object.entries(hp).filter(([, r]) => r.move === 'allow' && r.touch === 'allow').map(([k]) => k), block: Object.entries(hp).filter(([, r]) => r.move === 'block' && r.touch === 'block').map(([k]) => k), people: hp };
    }
    delete allow[id];
    if (people[id]) {
      const row = { ...people[id] };
      for (const k of GATES) if (row[k] === 'allow') delete row[k];
      if (row.move || row.touch) people[id] = row; else delete people[id];
    }
    current = { ...current, allow, people, queue }; save(); return;
  }
  applyHeldGate(id, op, g);
  if (held) {
    const s = splitStorageFromPeople(held.people);
    current = { ...current, allow: s.allow, block: s.block, people: s.people, queue }; save(); return;
  }
  if (!g) {
    delete allow[id]; delete block[id]; delete people[id];
    if (op !== 'unlist') (op === 'allow' ? allow : block)[id] = nameOf(id);
  } else {
    const og = otherGate(g), ov = storedGate(id, og);
    const nextMove = g === 'move' ? (op === 'unlist' ? null : op) : ov;
    const nextTouch = g === 'touch' ? (op === 'unlist' ? null : op) : ov;
    delete allow[id]; delete block[id]; delete people[id];
    if (nextMove && nextMove === nextTouch) (nextMove === 'allow' ? allow : block)[id] = nameOf(id);
    else if (nextMove || nextTouch) people[id] = { name: nameOf(id), ...(nextMove ? { move: nextMove } : {}), ...(nextTouch ? { touch: nextTouch } : {}) };
  }
  current = { ...current, allow, block, people, queue }; save();
}
/** drop an identity no one wears any more (the server's "gone"), from storage too, with nothing sent */
export function forget(id) {
  if (!(id in current.allow) && !(id in current.block) && !(id in (current.people ?? {})) && !current.queue.some((q) => q.id === id)) return false;
  const allow = { ...current.allow }, block = { ...current.block }, people = { ...(current.people ?? {}) };
  delete allow[id]; delete block[id]; delete people[id];
  if (held) {
    const hp = { ...held.people }; delete hp[id];
    held = { allow: held.allow.filter((x) => x !== id), block: held.block.filter((x) => x !== id), people: hp };
  }
  current = { ...current, allow, block, people, queue: current.queue.filter((q) => q.id !== id) }; changed(); return true;
}
const allKnownIds = () => [...new Set([...Object.keys(current.allow), ...Object.keys(current.block), ...Object.keys(current.people ?? {}), ...Object.keys(held?.people ?? {}), ...(held?.allow ?? []), ...(held?.block ?? []), ...current.queue.map((q) => q.id)])];
/** a list as [{id, name}] (for `list` on both gates when `gate` is omitted, or on one gate) */
export const listed = (list, g = null) => allKnownIds()
  .filter((id) => listOf(id, g) === list).map((id) => ({ id, name: nameOf(id), ...(guests.has(id) ? { visit: true } : {}) }));
/** every person with at least one per-gate or whole-person override, for Settings ▸ Body */
export const listedPeople = () => allKnownIds()
  .map((id) => ({ id, name: nameOf(id), move: listOf(id, 'move'), touch: listOf(id, 'touch'), ...(guests.has(id) ? { visit: true } : {}) }))
  .filter((p) => p.move !== null || p.touch !== null);
export function onConsentChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/** what consentsync sends to this world: the gates I chose (undefined = never chosen) and my changes not yet landed here */
export const bodyTable = () => {
  const now = Date.now();
  const mine = (op, old = false) => current.queue.filter((q) => (q.gate ?? null) === null && q.op === op && (op !== 'unlist' || (q.world === null) === old) && liveOp(q, now) && pendingFor(q.id, null) === q).map((q) => q.id);
  const ops = current.queue.filter((q) => GATES.includes(q.gate) && liveOp(q, now) && pendingFor(q.id, q.gate) === q).map((q) => ({ op: q.op, id: q.id, gate: q.gate }));
  return { move: current.move, touch: current.touch, space: current.space, opened: GATES.filter(openedHere), allow: mine('allow'), block: mine('block'), unlist: mine('unlist'), unallow: mine('unlist', true), ...(ops.length ? { ops } : {}) };
};

export const pushable = () => gate('move');
export const posable = () => gate('touch');
export const setPushable = (b) => setGate('move', b);
export const setPosable = (b) => setGate('touch', b);

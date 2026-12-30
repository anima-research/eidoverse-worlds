// describe.js — what's around somebody, in short sentences: the one description /look speaks in the browser and the look
// tool gives an AI. Where you are, who is here, what you face, what's close, ways on, weather and sound, and how much was
// left out. Pure: the caller says where things stand and what time it is. Nothing here is stored.
import { rootOf, drawnModel, partsOf } from './protocol/objects.js';
import { perceivable, perceivedRecord } from './protocol/perceive.js';
import { socketsUnder, bodyOf, lookYaw } from './socket-body.js';
import { placesOf, inRegion, destinationOf, frameVolume, toWorld, toLocal, names as namesPlace } from './places.js';
import { isNamed, resolveEntity, searchForm, unshown } from './entity-ref.js';
import { nameShown } from './protocol/names.js';
import { qHeading } from './rot.js';
import { compass } from './water-kind.js';
import { readOut } from './a11y.js';
import { saysOf } from './says.js';
import { facingRelation, relativeBearing } from './facing.js';
import { readPosture, readSupport } from './body-state.js';
import { presenceLabel } from './presence-wire.js';
import { declaredLabel } from './declares.js';
import { effectiveSky } from './forecast.js';
import { normalizeSound, gainAt, evenGainAt } from './sound.js';
import { modelWord, modelName } from './eido.js';
import { firstSentence, nameWords, quoted } from './text.js';

/** The first answer: how many people, things and ways on it names at most, and how far off is still close (m).
 *  words: past how many in the whole answer no thing is added. The rest is counted. */
const FIRST = Object.freeze({ people: 3, things: 4, ways: 2, close: 30, words: 70 });
/** One helping of "more"; the longest list "all" reads out. */
const MORE = 6, ALL_MAX = 60;
const FACE_DEG = 20, FACE_MAX = 60, BY_M = 6, HEAR_MIN = 0.03, UP_M = 2.5, ROOM_MAX = 80, ONCE_MS = 30_000;   // ONCE_MS: a sound played once, whose length nobody stores, is over by then
const WEATHER = { sunshower: "It's raining in the sun", rain: "It's raining", storm: "There's a storm", cyclone: "There's a cyclone", darkstorm: "There's a dark storm" };
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v) && v.purged !== true;
const cap = (s) => s.replace(/^[a-z]/, (c) => c.toUpperCase());
const list = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);
const metres = (d) => { const n = d < 10 ? Math.max(1, Math.round(d)) : Math.round(d / 5) * 5; return `${n} metre${n === 1 ? '' : 's'}`; };

/**
 * @typedef {{kind: 'me' | 'person' | 'thing' | 'way' | 'sense' | 'left', text: string, ids?: string[], pos?: number[]}} Line
 *   ids: the things a line names; pos: where it stands. The browser speaks `text`; the tool prints ids and pos after it.
 * @param {{st: any, me: {pos: number[], yaw: number, seat?: string | null},
 *   people: {id: string, pose: any, stalled?: boolean, presence?: string, declares?: any, blocked?: boolean, seat?: string | null}[],
 *   poseOf: (id: string) => {pos: number[], q?: number[], yaw?: number, scale?: any} | null,
 *   sizeOf?: (model: string) => {size: number[], center?: number[]} | null, metaOf?: (model: string, id: string) => any, now: number, sky?: any}} w
 *   st: the fold, as this reader has it. me.yaw: where they look. sizeOf: a model's box, as the server sends it ("geom").
 * @param {{part?: 'first' | 'more' | 'me' | 'all', at?: string, told?: Set<string>, known?: Map<string, string>}} o
 *   told: what this reader was told since their last first answer (kept by the caller; "more" goes on from it).
 *   known: what a room said of itself when this reader last had it whole, by its key (kept by the caller while they're in
 *   this world): coming in tells it once, and again when its builder has written something else.
 * @returns {Line[]}
 */
export function describe(w, { part = 'first', at = '', told = new Set(), known = new Map() } = {}) {
  const { st, me, now } = w, E = st?.entities ?? {}, rec = (id) => E[id]?.c;
  const kidsOf = new Map(); for (const id of Object.keys(E)) { const p = E[id]?.c?.parent?.to; if (p && perceivable(st, id)) (kidsOf.get(p) ?? kidsOf.set(p, []).get(p)).push(id); }
  const kids = (id) => kidsOf.get(id) ?? [];
  /** Where a point is, or a thing's box: its nearest side, since that's what you'd walk into. */
  const height = (pos, box = null) => { const up = (box ? box.min[1] : pos[1]) - me.pos[1], down = me.pos[1] - (box ? box.max[1] : pos[1]); return up > UP_M ? `, ${metres(up)} up` : down > UP_M ? `, ${metres(down)} down` : ''; };
  const way = (pos, box = null) => { const d = Math.hypot(pos[0] - me.pos[0], pos[2] - me.pos[2]), high = height(pos, box);
    const dir = d < 1 ? null : relativeBearing(me.pos, me.yaw, pos);
    return (d < 1 ? (high ? 'right here' : 'beside you') : `${dir ? `${dir}, ` : ''}${metres(d)}`) + high; };
  const far = (pos) => Math.hypot(pos[0] - me.pos[0], pos[2] - me.pos[2]);
  /** The box a thing fills: its model's or its shape's, else its parts' together; null until its model's size is known.
   *  min, max: in the world. lo, hi: in `frame`, upright and turned as the thing is, so a fence set at an angle stays thin. */
  const shaped = (c) => { if (c?.model) return w.sizeOf?.(c.model); if (!isObj(c?.mesh)) return null; const [x, y, z] = Array.isArray(c.mesh.size) ? c.mesh.size : [1, 1, 1], k = c.mesh.shape;
    return { size: k === 'sphere' ? [x, x, x] : k === 'plane' ? [x, 0, z] : k === 'cylinder' || k === 'capsule' ? [x, y, x] : [x, y, z] }; };
  const boxOf = (id, p) => { const frame = { id, pos: p.pos, yaw: p.yaw ?? qHeading(p.q ?? [0, 0, 0, 1]) }; let min = null, max = null, lo, hi;
    for (const [k, q] of rec(id)?.model || rec(id)?.mesh ? [[id, p]] : partsOf(rec, kids, id).map((x) => [x, w.poseOf(x)])) { const g = shaped(rec(k)); if (!g?.size || !q?.pos) continue;
      const c = g.center ?? [0, g.size[1] / 2, 0];
      for (const a of [-1, 1]) for (const b of [-1, 1]) for (const e of [-1, 1]) { const v = toWorld(q, [c[0] + (a * g.size[0]) / 2, c[1] + (b * g.size[1]) / 2, c[2] + (e * g.size[2]) / 2]);
        min = min ? min.map((m, i) => Math.min(m, v[i])) : v; max = max ? max.map((m, i) => Math.max(m, v[i])) : v;
        const l = toLocal(frame, v); lo = lo ? lo.map((m, i) => Math.min(m, l[i])) : l; hi = hi ? hi.map((m, i) => Math.max(m, l[i])) : l; } }
    return min && min.every(Number.isFinite) && max.every(Number.isFinite) ? { min, max, lo, hi, frame } : null; };
  const near = (p, box) => { if (!box) return p.pos; const l = toLocal(box.frame, me.pos), [x, , z] = toWorld(box.frame, l.map((v, i) => Math.min(box.hi[i], Math.max(box.lo[i], v)))); return [x, (box.min[1] + box.max[1]) / 2, z]; };
  const drawnWords = (id) => { const m = drawnModel(id, rec, kids); return m ? modelWord(m).replace(/[^\p{L}\p{M}\p{N} .']+/gu, ' ').replace(/\s+\d+$/, '').trim().split(/\s+/).slice(0, 5).join(' ') : ''; };
  const seatsOf = (id) => socketsUnder(id, kids, rec).filter((s) => bodyOf(s.station));
  const nameOf = (id) => { const c = rec(id) ?? {}; if (typeof c.label === 'string' && c.label.trim()) return quoted(c.label, 80);
    const m = drawnWords(id); if (m && m !== 'thing') return modelName(m);
    const b = seatsOf(id).map((s) => bodyOf(s.station))[0];
    return b ? (b.action === 'sit' ? 'somewhere to sit' : `something to ${nameWords(b.action)}`) : isObj(c.text) ? 'a sign' : isObj(c.picture) ? 'a picture' : isObj(c.video) ? 'a video' : readAs(id).can.length ? 'something to use' : 'something'; };

  // ── what counts: what a thing DOES, not how deep it sits. You can use it, sit on it or read it, or somebody described it.
  // a11y.js readOut says what it can do, here and in one's own answer: a component it learns to read counts at once
  const readAs = (id, c = perceivedRecord(st, id) ?? {}) => ({ c, ...readOut(c, { sockets: seatsOf(id) }) });
  const said = (c) => typeof c.description === 'string' && !!c.description.trim();
  const things = []; let undescribed = 0, unplaced = 0;
  for (const id of Object.keys(E)) { const c = rec(id); if (id === '@world' || c?.socket || !perceivable(st, id)) continue;
    const use = readAs(id).can.length > 0, read = isObj(c.text) || isObj(c.story) || isObj(c.picture) || isObj(c.video), told1 = said(c);
    const worth = use || read || told1; if (!worth && !(at && (c.label || c.model)) && (rootOf(rec, id) !== id || !drawnModel(id, rec, kids) && !isObj(c.mesh))) continue;
    const p = w.poseOf(id); if (!p?.pos) { unplaced++; continue; }
    if (!worth) { undescribed++; if (part !== 'all' && !at) continue; }
    const box = boxOf(id, p), pos = near(p, box), d = far(pos), mid = box ? [0, 1, 2].map((i) => (box.min[i] + box.max[i]) / 2) : p.pos;
    things.push({ id, pos, mid, box, d, worth, score: (use ? 2 : 0) + (told1 ? 1 : 0) + (read ? 1 : 0) - Math.log2(1 + d) }); }

  // ── places: named rooms, doors and spots (shared/places.js)
  const places = [], here = [], quiet = [];   // quiet: a model's seats and arrival spots, told only to somebody who asks by name
  const holders = [['@world', { id: '@world', pos: [0, 0, 0], yaw: 0, scale: 1 }]];
  for (const id of Object.keys(E)) if (id !== '@world' && (rec(id)?.places || w.metaOf && rec(id)?.model) && perceivable(st, id)) { const p = w.poseOf(id); if (p?.pos) holders.push([id, { id, ...p }]); }
  for (const [id, h] of holders) for (const p of placesOf(rec(id)?.model ? w.metaOf?.(rec(id).model, id) : null, rec(id)?.places)) {
    const dest = destinationOf(h, p), name = quoted(p.label ?? p.name.replace(/_/g, ' '), 80), x = { key: `${id}/${p.name}`, id, p, name, says: p.description?.trim() ? p.description : '', pos: [dest.x, dest.y, dest.z], d: far([dest.x, 0, dest.z]) };
    if (inRegion(h, p, me.pos)) here.push({ ...x, vol: frameVolume(h) * [0, 1, 2].reduce((v, i) => v * (p.max[i] - p.min[i]), 1) }); else (p.kind === 'seat' || /^arrive_/.test(p.name) ? quiet : places).push(x); }
  here.sort((a, b) => a.vol - b.vol); places.sort((a, b) => a.d - b.d);

  // ── where I am: the room by name; else what I'm inside (its box, or the spread of what stands on it; of several, the one
  // that holds the most, as a room does and the pipes along its walls don't); else what I'm by
  const inside = (t) => { let { lo, hi } = t.box ?? {}; const own = (p) => (t.box ? toLocal(t.box.frame, p) : p);
    if (!t.box) { const ps = kids(t.id).map((k) => w.poseOf(k)?.pos).filter(Boolean); if (ps.length < 4) return null; lo = [0, 1, 2].map((i) => Math.min(...ps.map((p) => p[i]))); hi = [0, 1, 2].map((i) => Math.max(...ps.map((p) => p[i]))); }
    const [x, , z] = own(me.pos), y = me.pos[1], [low, high] = t.box ? [t.box.min[1], t.box.max[1]] : [lo[1], hi[1]]; return hi[0] - lo[0] >= 3 && hi[2] - lo[2] >= 3 && (!t.box || high > y + 1.5) && x >= lo[0] && x <= hi[0] && z >= lo[2] && z <= hi[2] && y >= low - 1 && Math.max(hi[0] - lo[0], hi[2] - lo[2]) <= ROOM_MAX ? { area: (hi[0] - lo[0]) * (hi[2] - lo[2]), holds: things.filter((o) => { const [a, , b] = own(o.mid); return o.worth && a >= lo[0] && a <= hi[0] && b >= lo[2] && b <= hi[2]; }).length } : null; };
  const around = things.map((t) => [t, inside(t)]).filter((x) => x[1]).sort((a, b) => b[1].holds - a[1].holds || a[1].area - b[1].area).map((x) => x[0]);
  const spoken = new Set();   // what the sentences about me have already named, so that no list says it again
  const where = (t) => (around.includes(t) ? 'around you' : way(t.pos, t.box)) + (isObj(rec(t.id)?.motion) && !rec(t.id).motion.part ? ', moving' : '');
  const close = things.filter((t) => t.worth && !spoken.has(t.id)).sort((a, b) => b.score - a.score);
  const sat = me.seat && E[me.seat] ? rec(me.seat)?.parent?.to ?? me.seat : null, seat = sat && perceivable(st, sat) ? sat : null;
  const mine = () => { const byThing = close.filter((t) => t.d <= BY_M && !height(t.pos, t.box) && t.id !== seat && !around.includes(t)).sort((a, b) => a.d - b.d)[0], byPlace = places.find((x) => x.d <= BY_M && !height(x.pos));
    const by = byPlace && !(byThing?.d < byPlace.d) ? byPlace.name : byThing ? nameOf(byThing.id) : null;
    const room = here[0]?.name ?? (around[0] ? nameOf(around[0].id) : null);
    const it = seat ?? (here[0] ? null : around[0]?.id ?? (by ? (by === byPlace?.name ? byPlace.key : byThing.id) : null)); if (seat && !here[0] && around[0]) spoken.add(around[0].id); if (it) spoken.add(it);
    const text = cap(seat ? `you're on ${nameOf(seat)}${room ? `, in ${room}` : ''}` : room ? `you're in ${room}` : by ? `you're by ${by}` : 'nothing with a name is near you'), ids = [...spoken].filter((k) => E[k]);
    return { text, line: { kind: 'me', text: `${text}.`, ...(ids.length ? { ids } : {}) } }; };
  const faced = () => { const out = [...close.filter((t) => t.d >= 1.5), ...places.map((x) => ({ ...x, place: x }))].filter((t) => t.d >= 1.5 && t.d <= FACE_MAX && Number.isFinite(me.yaw) && !spoken.has(t.key ?? t.id)
      && [t.pos, t.mid ?? t.pos].some((p) => ((p[0] - me.pos[0]) * Math.sin(me.yaw) + (p[2] - me.pos[2]) * Math.cos(me.yaw)) / far(p) > Math.cos((FACE_DEG * Math.PI) / 180))).sort((a, b) => a.d - b.d)[0];
    if (!out) return null; spoken.add(out.key ?? out.id); const name = out.name ?? nameOf(out.id);
    return { ...out, name, line: { kind: out.place ? 'way' : 'thing', text: `You face ${name}, ${metres(out.d)} off${height(out.pos, out.box)}.`, ...(out.place ? {} : { ids: [out.id] }), pos: out.mid ?? out.pos } }; };

  // ── the lines. Who somebody is: their name as nameShown gives it, its first letter as they wrote it
  const whoIs = (p) => (p.blocked ? 'somebody you blocked' : nameShown(p.id));
  const person = (p) => { const pos = Array.isArray(p.pose?.p) && p.pose.p.length >= 3 && p.pose.p.every(Number.isFinite) ? p.pose.p : null, who = p.blocked ? cap(whoIs(p)) : whoIs(p);
    if (!pos) return { d: Infinity, line: { kind: 'person', text: `${who}, just arrived.` } };
    if (p.blocked) return { d: far(pos), line: { kind: 'person', text: `${who}, ${way(pos)}.`, pos } };
    const posture = readPosture(p.pose), support = readSupport(p.pose), clipIs = p.pose.clip, down = clipIs === 'ragdoll' || posture === 'lie' || clipIs === 'lie', host = p.seat && E[p.seat] ? rec(p.seat).parent?.to ?? p.seat : null, on = host && perceivable(st, host) ? host : null, sq = host && w.poseOf(p.seat);
    const doing = on ? `on ${nameOf(on)}` : down ? 'lying down' : posture === 'sit' || /^sit/.test(clipIs ?? '') ? 'sitting' : support === 'water' ? 'swimming' : support === 'air' ? 'flying' : support === 'none' ? 'falling' : clipIs === 'walk' ? 'walking' : clipIs === 'run' ? 'running' : null;
    const faces = facingRelation(me.pos, pos, lookYaw(p.pose, host && { station: rec(p.seat).station, yaw: sq ? sq.yaw ?? qHeading(sq.q) : null })), pres = presenceLabel({ presence: p.presence ?? p.pose.presence, stalled: p.stalled });
    return { d: far(pos), line: { kind: 'person', text: `${[who, way(pos), doing, faces, pres === 'present' ? null : pres].filter(Boolean).join(', ')}.`, pos } }; };
  const met = (p) => `person ${p.id}`;   // as `told` keeps them, apart from ids of things
  const people = () => w.people.map((p) => ({ key: met(p), ...person(p) })).sort((a, b) => a.d - b.d);
  const meet = (x) => { told.add(x.key); return x.line; };
  const count = (n, one, many = `${one}s`) => (n ? [`${n} more ${n === 1 ? one : many}`] : []);
  /** Things of one name are one line: "3 chairs" said once, at the nearest. */
  const grouped = (ts) => { const by = new Map(); for (const t of ts) { const n = nameOf(t.id); (by.get(n) ?? by.set(n, []).get(n)).push(t); } return [...by].map(([name, all]) => ({ name, all: all.sort((a, b) => a.d - b.d) })); };
  const thingText = ({ name, all }) => `${cap(`${name}, ${all.length > 1 ? `${all.length} of them, the nearest ` : ''}${where(all[0])}`)}.`;
  const thingLine = (g) => { const { all } = g; for (const t of all) told.add(t.id);
    return { kind: 'thing', text: thingText(g), ids: all.map((t) => t.id), pos: all[0].mid }; };
  /** says: what follows of the builder's words about it: nothing, its first sentence, or all. */
  const wayLine = (x, says = '') => { told.add(x.key); return { kind: 'way', text: `${cap(x.name)}, ${way(x.pos)}.${says && ` ${says}`}`, pos: x.pos }; };
  const invites = (x) => x.says && quoted(firstSentence(x.says)), inFull = (x) => x.says && quoted(x.says, 500);
  /** What the room I'm in says of itself, unless I've had it. */
  const roomSays = (again = false) => { const x = here[0]; if (!x?.says || !again && known.get(x.key) === x.says) return []; known.set(x.key, x.says); return [{ kind: 'me', text: inFull(x) }]; };
  const leftOver = (unmet = 0) => { const more = close.filter((t) => !told.has(t.id)).length, ways = places.filter((x) => !told.has(x.key)).length;
    const bits = [...count(unmet, 'person', 'people'), ...count(more, 'thing'), ...count(ways, 'place'), undescribed ? `${undescribed} thing${undescribed === 1 ? '' : 's'} nobody has described` : '', unplaced ? `${unplaced} that can't be placed yet` : ''].filter(Boolean);
    return bits.length ? [{ kind: 'left', text: `${cap(list(bits))}.` }] : []; };

  if (at) return one(at);
  if (part === 'me') { const m = mine(), f = faced();
    return [{ ...m.line, text: `${m.text}${here.length > 1 ? `, which is in ${here.slice(1).map((x) => x.name).join(', in ')}` : ''}.` }, ...(Number.isFinite(me.yaw) ? [{ kind: 'me', text: `You face ${compass(Math.sin(me.yaw), Math.cos(me.yaw))}${f ? `, towards ${f.name}, ${metres(f.d)} off` : ''}.` }] : []),
      { kind: 'me', text: `You stand at x ${me.pos[0].toFixed(1)}, z ${me.pos[2].toFixed(1)}, height ${me.pos[1].toFixed(1)}.` }]; }
  if (part === 'more') { const unmet = people().filter((x) => !told.has(x.key)), lines = unmet.slice(0, MORE).map(meet);
    lines.push(...grouped(close.filter((t) => !told.has(t.id))).slice(0, MORE - lines.length).map(thingLine));
    for (const x of places) if (lines.length < MORE && !told.has(x.key)) lines.push(wayLine(x, invites(x)));
    if (!lines.length) lines.push({ kind: 'left', text: "That was everything here that you can use or read, or that somebody has described." });
    return [...lines, ...leftOver(Math.max(0, unmet.length - MORE))]; }
  told.clear();
  const m = mine(), f = faced(), ps = people(), nobody = ps.length ? [] : [{ kind: 'person', text: 'Nobody else is here.' }];
  for (const k of spoken) told.add(k);
  if (part === 'all') { const rows = [...ps.map(meet), ...(f ? [f.line] : []), ...grouped(things.filter((t) => !spoken.has(t.id)).sort((a, b) => a.d - b.d)).map(thingLine), ...places.filter((x) => !spoken.has(x.key)).map((x, i) => wayLine(x, i < ALL_MAX ? invites(x) : ''))], over = rows.length - ALL_MAX;
    return [m.line, ...roomSays(true), ...nobody, ...rows.slice(0, ALL_MAX), ...(over > 0 ? [{ kind: 'left', text: `And ${over} more lines, farther off.` }] : [])]; }

  const lines = [m.line, ...nobody, ...ps.slice(0, FIRST.people).map(meet)];
  if (ps.length > FIRST.people) lines.push({ kind: 'person', text: `And ${count(ps.length - FIRST.people, 'person', 'people')[0]}.` });
  if (f) lines.push(f.line);
  const ways = places.filter((x) => !spoken.has(x.key)).slice(0, FIRST.ways).map((x) => wayLine(x));
  const after = [];
  if (ways.length) after.push({ kind: 'way', text: `Ways on: ${ways.map((l) => l.text.slice(0, -1)).join('; ')}.` });
  const heard = Object.keys(E).filter((id) => isObj(rec(id)?.sound) && perceivable(st, id)).map((id) => { const s = normalizeSound(rec(id).sound).sound, p = w.poseOf(id)?.pos; if (!s || !p || !s.playing || !s.loop && !(now - s.t0 < ONCE_MS)) return null;
    const d = Math.hypot(...[0, 1, 2].map((i) => p[i] - me.pos[i])), g = (s.spatial === false ? evenGainAt(d, s.radius) : gainAt(d, s.near, s.radius)) * (s.volume ?? 1);
    return g > HEAR_MIN ? { g, id, pos: s.spatial === false ? null : p, name: s.description ? quoted(s.description.replace(/\.$/, ''), 80) : nameOf(id) } : null; }).filter(Boolean).sort((a, b) => b.g - a.g);
  const sky = w.sky ? WEATHER[effectiveSky(w.sky, now)?.weather] : null;
  const [loud, ...others] = heard;
  if (sky) after.push({ kind: 'sense', text: `${sky}.` });
  if (loud) after.push({ kind: 'sense', text: `You hear ${loud.name}${loud.pos ? `, ${way(loud.pos)}` : ''}${others.length ? `${loud.pos ? ',' : ''} and ${others.length} other sound${others.length === 1 ? '' : 's'}` : ''}.`, ids: [loud.id], ...(loud.pos ? { pos: loud.pos } : {}) });
  // things come last to the words and first out of them: past FIRST.words in all, a thing is left for "more", never a person or a way
  const size = (ls) => ls.reduce((n, l) => n + l.text.split(' ').length, 0), some = []; let n = size([...lines, ...after, ...leftOver()]);
  for (const g of grouped(close.filter((t) => !spoken.has(t.id) && !around.includes(t) && t.d <= FIRST.close)).slice(0, FIRST.things)) {
    n += size([{ text: thingText(g) }]); if (n > FIRST.words) break; some.push(g); }
  lines.push(...some.sort((a, b) => a.all[0].d - b.all[0].d).map(thingLine), ...after);
  lines.splice(1, 0, ...roomSays());   // after the counting: what a room says of itself pushes nobody and nothing out of the first answer
  return [...lines, ...leftOver()];

  // ── one thing, person or place, by name: everything a body in the room could tell about it
  function one(raw) { const q = unshown(raw), plain = (s) => searchForm(s).replace(/^(the|an?)\s+/, ''), lq = plain(q), out = [];
    const listOf = things.map((t) => ({ id: t.id, label: rec(t.id)?.label })), r = resolveEntity(raw, listOf);
    // "Moss House/hearth": a thing as anybody would call it, then a place on it, as move takes it
    const cut = String(raw).indexOf('/'), host = cut > 0 ? resolveEntity(raw.slice(0, cut), holders.map(([id]) => ({ id, label: rec(id)?.label }))) : {}, hosts = host.id ? [host.id] : (host.ambiguous ?? []).map((x) => x.id);
    const onThing = (x) => hosts.includes(x.id) && namesPlace(x.p, raw.slice(cut + 1));
    let hits = r.id ? [r.id] : r.ambiguous ? r.ambiguous.map((x) => x.id) : [];
    const persons = w.people.filter((p) => !p.blocked && isNamed(raw, p.id)), spots = [...here, ...places, ...quiet.sort((a, b) => a.d - b.d)].filter((x) => x.key.toLowerCase() === q.toLowerCase() || namesPlace(x.p, raw) || onThing(x));
    if (!hits.length) hits = things.filter((t) => plain(rec(t.id)?.label) === lq).map((t) => t.id);   // "Orb" is "the Orb"
    if (!hits.length && !persons.length && !spots.length) hits = things.filter((t) => searchForm(`${rec(t.id)?.label ?? ''} ${drawnWords(t.id)}`).includes(lq)).map((t) => t.id);
    for (const p of persons) { const l = person(p).line, word = declaredLabel(p.declares); out.push(word ? { ...l, text: `${l.text} They say they are: ${quoted(word)}.` } : l); }
    for (const x of spots.slice(0, 3)) { const says = spots.length === 1 ? inFull(x) : invites(x); if (x === here[0] && says && spots.length === 1) known.set(x.key, x.says);
      out.push(here.includes(x) ? { kind: 'way', text: `You're in ${x.name}.${says && ` ${says}`}`, pos: x.pos } : wayLine(x, says)); }
    if (spots.length > 3) out.push({ kind: 'left', text: `And ${spots.length - 3} more places of that name.` });
    const found = hits.map((id) => things.find((t) => t.id === id)).sort((a, b) => a.d - b.d);
    if (found.length === 1 || found.length && !out.length && found[0].d < 1) out.push(whole(found.shift()));
    for (const t of found.slice(0, MORE)) out.push(thingLine({ name: nameOf(t.id), all: [t] }));
    if (found.length > MORE) out.push({ kind: 'left', text: `And ${found.length - MORE} more like that.` });
    if (!out.length) out.push({ kind: 'left', text: `Nothing here is called ${quoted(q, 80)}.` });
    return out; }
  function whole(t) { const { c, ...r } = readAs(t.id), f = t.box, bits = []; told.add(t.id);
    bits.push(`${cap(nameOf(t.id))}, ${where(t)}.`);
    bits.push(r.description ? quoted(r.description, 500) : 'Nobody has described it.');
    if (f) { const s = [f.hi[0] - f.lo[0], f.max[1] - f.min[1], f.hi[2] - f.lo[2]].map((v) => +v.toFixed(v < 1 ? 1 : 0)); bits.push(`About ${s[0]} by ${s[2]} metres, ${s[1]} high.`); }
    if (r.can.length) bits.push(`It ${list(r.can)}.`);
    const on = w.people.filter((p) => p.seat && (p.seat === t.id || rec(p.seat)?.parent?.to === t.id)).map(whoIs); if (on.length) bits.push(`On it now: ${list(on)}.`);
    const { text, story, picture, video, sound } = c; for (const s of saysOf({ text, story, picture, video, sound }, { nameOf: (x) => (E[x] ? nameOf(x) : x), now })) bits.push(`${cap(s)}.`);
    const state = r.state.filter((s) => !/playing a sound|silent/.test(s)); if (state.length) bits.push(`Now: ${state.join(', ')}.`);
    const parts = partsOf(rec, kids, t.id).filter((k) => things.some((x) => x.id === k && x.worth)); if (parts.length) bits.push(`On or in it: ${list(parts.slice(0, MORE).map(nameOf))}${parts.length > MORE ? `, and ${parts.length - MORE} more` : ''}.`);
    return { kind: 'thing', text: bits.join(' '), ids: [t.id], pos: t.mid }; }
}

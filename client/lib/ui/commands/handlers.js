import { CONFIG, bus, report } from '../../base.js';
import { isNewWorldName, isFoundWorldName } from '../../../../shared/world-name.js';
import { SHOVE_REACH } from '../../../../shared/protocol/phys-const.js';
import { CUSTOM_ID, isOwner, effectiveOf, roleWords, roleName } from '../../../../shared/protocol/roles.js';
import { ACCESS_MODES, accessModeOf, accessModeWrites, durationMs, leftWords, unknownAccessMode } from '../../../../shared/protocol/access.js';
import { actorName as actorLabel } from '../../../../shared/protocol/names.js';
const worldComponents = () => replica.st?.entities?.['@world']?.c ?? {};
import { captureFrame } from '../../render/capture.js';
import { register, dispatch } from './registry.js';
import { plain } from '../entity-names.js';
import { entities, worldHasOwner, componentMapOf, avatarMounts } from '../../world.js';
import { resolveEntity, handleOf } from '../../../../shared/entity-ref.js';
function entityNamed(word) {
  if (!word) return null;
  const visibleIds = [...entities.keys()].filter((id) => clientLevelFor(id) !== 'none');
  const r = resolveEntity(word, visibleIds.map((id) => ({ id, label: componentMapOf(id)?.label })));
  if (r.id) return { id: r.id };
  if (r.ambiguous) return { err: `"${word}" names ${r.ambiguous.length} things — say which (its handle works): ${r.ambiguous.slice(0, 6).map((t) => `${typeof t.label === 'string' ? `"${t.label}" ` : ''}#${handleOf(t.id, visibleIds)}`).join(', ')}` };
  return null;
}
import {
  net, replica, identityOf, sendMod, sendPuppet, sendWorldFork, sendWorldFound, sendWorldReset, requestDebug, sendRequest,
} from '../../net.js';
import { remotes } from '../../player/remotes.js';
import { serverNow, serverUntil } from '../../server-clock.js';
import { myState, loopAnim, flightReport, standUp, sitHere, flying, offGround, unstickMe, respawnAsked } from '../../player/controller.js';
import { punt as puntThing, grab, put, drop, throwHeld } from '../../hand-actions.js';
import { logChat } from '../chat.js';
import { toggleHelp, flashHint } from '../ui.js';
import { sceneAttach, sceneDetach } from '../../scene-graph.js';
import { ANIM_ORDER, ANIM_CLIPS } from '../../avatar/avatar.js';
import { LOCOMOTION_SLOTS } from '../../../../shared/clip-defs.js';
import { setPushable, pushable } from '../../player/consent.js';
import { trySitOn, vacateSeat } from '../../player/local-body.js';
import { getMe } from '../../player/my-body.js';
import { clearMyReach, limbLabel, myReachLimbs, myDefaultReachLimb, contactSpecsOf, reachToward } from '../../player/reach-net.js';
import { SIM_ID } from '../../../../shared/sim.js';
import { keyLabel, isMac } from '../../../../shared/input.js';
import { send, clientLevelFor } from '../../edit/writes.js';
import * as OP from '../../../../shared/requests.js';
import { canonicalPoint, CONTACT_POINTS } from '../../../../shared/contact.js';
import { canonicalLimb } from '../../../../shared/reach-wire.js';
import { endedWords, heldWords } from '../../../../shared/reach-meet.js';
import { declaredLabel } from '../../../../shared/declares.js';
import { panelAlpha, setPanelAlpha } from '../style-panel.js';
import { travelTo } from '../../world-travel.js';

register('help', () => toggleHelp());
register('flight', () => { for (const line of flightReport().split('\n')) logChat('*', line); });

register('panels', (arg) => {
  const v = parseFloat(arg);
  if (!(v >= 0.3 && v <= 1)) return logChat('*', `usage: /panels <0.3–1> — desktop panel opacity (current ${panelAlpha().toFixed(2)})`);
  setPanelAlpha(v);
  logChat('*', `panels at ${Math.round(v * 100)}% opacity`);
});

// Eyelids are BONES on rigs that have them (L_/R_Eyelid_Upper); most VRMs blink with a blendshape and have none, so
// this says so plainly. Local: nothing about your eyes is on the wire yet.
register('eyes', (arg) => {
  const me = getMe();
  const want = /^(close|closed|shut)$/i.test((arg || '').trim()) ? true
    : /^(open|up)$/i.test((arg || '').trim()) ? false
      : null;
  if (!me?.setEyes) return logChat('*', 'no body to close the eyes of');
  const shut = want === null ? !me._eyesGoal : want;
  if (!me.setEyes(shut)) return logChat('*', 'this body has no eyelid bones — nothing to close');
  logChat('*', shut ? 'you close your eyes' : 'you open your eyes');
});

async function lookupPerson(name) {
  const id = identityOf(name);
  const r = await sendRequest('whois', { name: id ?? name });
  return r?.ok ? r.people ?? [] : null;
}
const extras = (has) => [['generate', '+gen'], ['fly', '+fly']].filter(([k]) => has(k)).map(([, w]) => ` ${w}`).join('');
const personLine = (p) => `${p.name}: ${p.role}${extras((k) => effectiveOf(worldComponents(), p.id, { anon: !!p.guest }).can[k])}${p.guest ? ' (a guest)' : ''}${typeof p.declares === 'string' ? ` (declares ${declaredLabel(p.declares)})` : ''}${p.here ? '' : ', not here now'}${p.banned ? ', banned' : ''}`;
async function onePerson(name, what) {
  const id = identityOf(name); if (id) return id;
  const ppl = await lookupPerson(name);
  if (ppl === null) { logChat('*', `couldn't look up ${name} just now — try again`); return null; }
  if (!ppl.length) { logChat('*', `nobody called "${name}" has been in this world — a ${what} goes to someone it knows`); return null; }
  if (ppl.length > 1) { logChat('*', `${ppl.length} people here have gone by "${name}": ${ppl.map((p) => `${p.id} (${p.role}${p.here ? ', here' : ''})`).join('; ')} — /${what} <id> picks one`); return null; }
  return ppl[0].id;
}

register('role', (arg) => {
  const who = (arg || '').trim();
  if (!who || who === CONFIG.name) {
    const r = net.myRights;
    if (!r) return logChat('*', 'not in a world yet');
    if (!worldHasOwner()) return logChat('*', `you: ${r.role}${extras((k) => !!r.permissions?.includes(k))} — this world has no owner, so everyone is capped at the basic role`);
    const hasBuild = !!r.permissions?.includes('build'), hasInspect = !!r.permissions?.includes('inspect');
    const hint = !hasBuild ? ' — you can look, talk and use things; an owner can make you a builder'
      : !hasInspect ? ' — you have build without inspect, so builder mode is unavailable (PROTOCOL §7); an owner can add inspect' : '';
    return logChat('*', `you: ${r.role}${extras((k) => !!r.permissions?.includes(k))}${hint}`);
  }
  lookupPerson(who).then((ppl) => {
    if (ppl === null) return logChat('*', `couldn't look up ${who} just now — try again`);
    if (!ppl.length) return logChat('*', `nobody called "${who}" has been in this world`);
    for (const p of ppl) logChat('*', personLine(p));
  });
});

register('grant', (arg) => {
  const parts = (arg || '').trim().split(/\s+/).filter(Boolean);
  const id = parts[0];
  const forAt = parts.findIndex((p, i) => i > 0 && p.toLowerCase() === 'for');
  const durWord = forAt > 0 ? parts.slice(forAt + 1, forAt + 3).join(' ').match(/^\d+(?:\.\d+)?\s*[a-z]+/i)?.[0] : undefined;
  const dur = durWord ? durationMs(durWord) : null;
  const forever = parts.some((p, i) => i > 0 && /^(forever|permanent|permanently)$/i.test(p));
  if (forAt > 0 && !dur) return logChat('*', 'for wants a duration: 30m, 2h, 1d or 1w (at most a year)');
  const words = new Set(['for', 'forever', 'permanent', 'permanently', ...(durWord ? durWord.toLowerCase().split(/\s+/) : [])]);
  const role = parts.slice(1).map((p) => p.toLowerCase()).find((p) => CUSTOM_ID.test(p) && !words.has(p));
  const flag = (k) => { const f = parts.find((p) => p === `+${k}` || p === `-${k}`); return f === undefined ? undefined : f[0] === '+'; };
  const gen = flag('gen'), fly = flag('fly');
  if (!id || (!role && gen === undefined && fly === undefined && !dur && !forever)) {
    return logChat('*', 'usage: /grant <name> <role> [+gen] [+fly] [for 2h|forever] — roles: basic, builder, moderator, owner, or one this world defines; /grant * <role> for everyone who signed in');
  }
  const can = gen !== undefined || fly !== undefined ? { ...(gen !== undefined ? { generate: gen } : {}), ...(fly !== undefined ? { fly } : {}) } : null;
  if (id === '*') {
    if (isOwner({ role })) return logChat('*', 'everyone can\'t be an owner — /grant * builder or /grant * basic');
    if (dur || forever) return logChat('*', 'the world\'s default role never expires — /access invite-only|watch closes a world instead');
    const dr = worldComponents()['default-role'];
    const value = { ...(role ? { role } : {}), ...(can ? { can: { ...(dr?.can && typeof dr.can === 'object' ? dr.can : {}), ...can } } : {}) };
    send({ verb: 'set', args: { id: '@world', component: 'default-role', value, merge: true } }, { what: role ? `make everyone ${role}` : `change what everyone may do (${Object.entries(can).map(([k, v]) => `${v ? '+' : '-'}${k === 'generate' ? 'gen' : k}`).join(' ')})`, record: false });
    return;
  }
  onePerson(id, 'grant').then((who) => { if (!who) return;
    const cur = worldComponents()[`roles:${who}`];
    if (!role && !cur) return logChat('*', `${id} holds no role here to ${dur || forever ? 'time' : 'add exceptions to'} — /grant ${id} <role>${dur ? ` for ${durWord}` : ''}`);
    if (isOwner(role) && dur) return logChat('*', `ownership never expires — /grant ${id} owner, without a time`);
    const { until: was, ...rest } = cur ?? {};
    const until = forever || isOwner(role) ? undefined : dur ? serverUntil(dur) : was > serverNow() ? was : undefined;
    const exceptions = can || rest.can ? { ...(rest.can ?? {}), ...(can ?? {}) } : null;
    const value = { ...rest, ...(role ? { role } : {}), ...(exceptions ? { can: exceptions } : {}), ...(until !== undefined ? { until } : {}) };
    send({ verb: 'set', args: { id: '@world', component: `roles:${who}`, value } },
      { what: `${role ? `make ${id} ${role}` : forever ? `make ${id}'s grant permanent` : dur ? `time ${id}'s grant` : `change ${id}'s exceptions`}${dur ? ` for ${durWord}` : ''}`, record: false }); });
});

register('revoke', (arg) => {
  const id = (arg || '').trim();
  if (!id) return logChat('*', 'usage: /revoke <name>');
  onePerson(id, 'revoke').then((who) => { if (!who) return;
    if (!worldComponents()[`roles:${who}`]) return logChat('*', `${id} holds no role here — nothing to take back`);
    send({ verb: 'delete', args: { id: '@world', component: `roles:${who}` } }, { what: `take back ${id}'s role`, record: false }); });
});

register('access', (arg) => {
  const a = (arg || '').trim().toLowerCase();
  if (!a) return showMembers();
  const mode = { 'invite-only': 'invite-only', invite: 'invite-only', private: 'invite-only', closed: 'invite-only', listed: 'invite-only', watch: 'watch', spectators: 'watch',
                 public: 'public', open: 'open', builders: 'open' }[a];
  if (!mode) return logChat('*', unknownAccessMode(a, worldComponents()));
  const ws = accessModeWrites(mode, worldComponents());
  const ops = ws.map((w) => ({ verb: 'set', args: { id: '@world', component: w.component, value: w.value } }));
  send(ops.length === 1 ? ops[0] : { verb: 'batch', args: { requests: ops } }, { what: `make this world ${mode === 'invite-only' ? 'invite-only' : mode === 'watch' ? 'watch only' : mode}`, record: false });
});
register('members', () => showMembers());
function showMembers() {
  const worldComp = worldComponents(), now = serverNow();
  const mode = accessModeOf(worldComp);
  const rows = Object.entries(worldComp).filter(([k, v]) => k.startsWith('roles:') && v && typeof v === 'object')
    .map(([k, v]) => `${actorLabel(k.slice(6))} — ${roleName(worldComp, v.role)}${Number.isSafeInteger(v.until) ? ` (${leftWords(v.until, now)})` : ''}`);
  logChat('*', `who can come into "${CONFIG.world}": ${mode === 'signed-in' ? 'anyone signed in' : ACCESS_MODES[mode]}${rows.length ? `\n${rows.join('\n')}` : '\nnobody is listed by name'}`);
}

function moderate(cmd, arg) {
  const [id, ...rest0] = (arg || '').trim().split(/\s+/).filter(Boolean);
  const USAGE = { kick: '<name> [reason] (they may come straight back; /ban keeps someone out)', ban: '<name> [days | forever] [reason]', mute: '<name> [minutes, default 60] [voice|chat] [reason]', warn: '<name> <reason>' };
  if (!id) return logChat('*', `usage: /${cmd} ${USAGE[cmd]}`);
  let rest = rest0.slice(); const args = {};
  const num = () => (rest.length && /^\d+(\.\d+)?$/.test(rest[0]) ? Number(rest.shift()) : undefined);
  if (cmd === 'kick') { const m = num(); if (m !== undefined) args.minutes = m; }
  if (cmd === 'ban') { if (rest[0] === 'forever') rest.shift(); else { const d = num(); if (d !== undefined) args.days = d; } }
  if (cmd === 'mute') args.minutes = num() ?? 60;
  if (cmd === 'mute' && (rest[0] === 'voice' || rest[0] === 'chat')) args.channels = [rest.shift()];
  if (rest.length) args.reason = rest.join(' ');
  if (cmd === 'warn' && !args.reason) return logChat('*', `usage: /warn ${USAGE.warn} — a warning says why`);
  const go = (who) => send({ verb: cmd, args: { who, ...args } }, { what: `${cmd} ${id}`, record: false });
  if (cmd === 'kick') { const who = identityOf(id); return who ? go(who) : logChat('*', `${id} isn't here to remove — /ban keeps someone away`); }
  onePerson(id, cmd).then((who) => { if (who) go(who); });
}
register('mute', (arg) => moderate('mute', arg));
register('warn', (arg) => moderate('warn', arg));
for (const verb of ['unmute']) register(verb, (arg) => { const id = (arg || '').trim();
  if (!id) return logChat('*', `usage: /${verb} <name>`);
  onePerson(id, verb).then((who) => { if (who) send({ verb: verb, args: { who } }, { what: `${verb} ${id}`, record: false }); }); });

register('kick', (arg) => moderate('kick', arg));
register('punt', (arg) => {
  const parts = (arg || '').trim().split(/\s+/).filter(Boolean);
  const named = parts.find((x) => !/^[\d.]+$/.test(x));
  if (named && !entities.has(named) && remotes.has(named)) {
    const pow = Math.min(4, Math.max(0.5, parseFloat(parts.find((x) => /^[\d.]+$/.test(x))) || 2.6));
    shovePerson(named, pow, 'punt');
    return;
  }
  puntThing(arg);
});
register('grab', (arg) => grab((arg || '').trim() || undefined));
register('put', (arg) => {   // /put [held] · /put <held> on|in|onto|into <thing> [socket]; a label may be several words, or quoted
  const unq = (x) => x.trim().replace(/^(["'])(.*)\1$/, '$2'), line = (arg || '').trim();
  const into = /^(.+?)\s+(?:on|in|onto|into)\s+(.+)$/i.exec(line);
  if (!into) { const w = unq(line); const t = entityNamed(w); if (t?.err) return logChat('*', t.err); return put(t?.id ?? (w || undefined)); }
  const held = entityNamed(unq(into[1])); if (held?.err) return logChat('*', held.err);
  const rest = into[2].trim(); let to = entityNamed(unq(rest)), socket = null;
  if (!to && /\s/.test(rest)) { const i = rest.lastIndexOf(' '); to = entityNamed(unq(rest.slice(0, i))); socket = rest.slice(i + 1); }
  if (to?.err) return logChat('*', to.err);
  if (!to) return logChat('*', `nothing here called "${unq(rest)}"`);
  put(held?.id ?? unq(into[1]), null, { to: to.id, socket });
});
register('drop', (arg) => drop((arg || '').trim() || undefined));
register('throw', (arg) => throwHeld(arg));
register('ban', (arg) => moderate('ban', arg));

register('epoch', (arg) => {
  const a = (arg || '').trim();
  if (/^(off|leave|exit|none)$/i.test(a)) {
    send(OP.unset('@world', 'physics-engine'), { what: 'leave the physics epoch' });
    logChat('*', 'asked the world to turn physics off — refused while anything is in flight (owners only; the world will refuse or announce)');
    return;
  }
  const tickMs = Math.round(Number(a)) || 66;
  send(OP.set('@world', 'physics-engine', { engine: SIM_ID, tickMs }), { what: 'enter the physics epoch' });
  logChat('*', `asked the world to run ${SIM_ID} at a ${tickMs}ms tick — throws and punts fly, and the log records where they rest (owners only; the world will refuse or announce)`);
});

register('unban', (arg) => {
  const id = (arg || '').trim();
  if (!id) return logChat('*', 'usage: /unban <name>');
  onePerson(id, 'unban').then((who) => { if (who) send({ verb: 'unban', args: { who } }, { what: `unban ${id}`, record: false }); });
});

register('bans', async () => {
  const r = await sendRequest('bans', {});
  if (!r?.ok) return logChat('*', r?.refused ? plain("read what's in force here", r) : "couldn't read what's in force here");
  const now = r.now ?? [];
  const until = (t) => (Number.isFinite(t) ? `until ${new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : 'until lifted');
  const why = (x) => (x?.reason ? ` — ${x.reason}` : '');
  const lines = [];
  for (const x of now) {
    const who = x.name ?? x.who;
    if (x.ban) lines.push(`banned: ${who} ${until(x.ban.until)}${why(x.ban)}`);
    if (x.mute) lines.push(`muted (${(x.mute.channels ?? ['voice', 'chat']).join(' + ')}): ${who} ${until(x.mute.until)}${why(x.mute)}`);
  }
  if (!lines.length) return logChat('*', 'nobody is banned or muted here');
  for (const l of lines) logChat('*', l);
});

function moderateServer(cmd, arg) {
  const [id, ...rest] = (arg || '').trim().split(/\s+/).filter(Boolean);
  if (!id) return logChat('*', `usage: /${cmd} <name>${cmd === 'gban' ? ' [reason] — bans from every world on this server' : ''}`);
  sendMod(cmd === 'gban' ? 'server-ban' : 'server-unban', { id, ...(rest.length ? { reason: rest.join(' ') } : {}) });
}
register('gban', (arg) => moderateServer('gban', arg));
register('gunban', (arg) => moderateServer('gunban', arg));
register('gbans', () => sendMod('server-bans'));

register('boom', async (arg) => {
  const parts = (arg || '').trim().split(/\s+/).filter(Boolean);
  const nums = parts.map(Number);
  if (parts.length > 2 || nums.some((n) => !Number.isFinite(n))) return logChat('*', 'usage: /boom [power] [radius]');
  const r = await send({ verb: 'force', args: { at: [myState.pos.x, myState.pos.y, myState.pos.z], ...(nums[0] !== undefined ? { power: nums[0] } : {}), ...(nums[1] !== undefined ? { radius: nums[1] } : {}) } }, { what: 'a blast', record: false });
  if (r?.ok) logChat('*', `boom — ${r.punted?.length ?? 0} thing${r.punted?.length === 1 ? '' : 's'} sent flying, ${r.bodies?.shoved ?? 0} ${r.bodies?.shoved === 1 ? 'body' : 'bodies'} knocked over (${r.radius} m, ${r.power} m/s)`);
});

const BRUSHES = ['raise', 'lower', 'flatten', 'smooth'];
register('sculpt', async (arg) => {
  const parts = (arg || '').trim().split(/\s+/).filter(Boolean), brush = parts[0];
  const nums = parts.slice(1).map(Number).filter(Number.isFinite);
  if (!BRUSHES.includes(brush)) return logChat('*', `/sculpt ${BRUSHES.join('|')} [radius] [strength] — for one, /sculpt lower 3 0.4 takes 0.4 m off the ground where you stand, fading to nothing 3 m away`);
  const adds = brush === 'raise' || brush === 'lower';
  const r = await send({ verb: 'sculpt', args: { brush, path: [[+myState.pos.x.toFixed(2), +myState.pos.z.toFixed(2)]], radius: nums[0] ?? 3, ...(nums[1] !== undefined ? { strength: nums[1] } : adds ? { strength: 0.25 } : {}) } }, { what: `sculpting (${brush})` });
  if (r?.ok && r.sculpted) logChat('*', `${brush}: the ground here went from ${r.sculpted.was.toFixed(2)} m to ${r.sculpted.now.toFixed(2)} m (${keyLabel('edit:undo', { mac: isMac })} takes it back)`);
});

register('push', (arg) => {
  const REACH = SHOVE_REACH;
  const parts = (arg || '').trim().split(/\s+/).filter(Boolean);
  const named = parts.find((p) => !/^[\d.]+$/.test(p));
  { const t = entityNamed(named); if (t?.err) return logChat('*', t.err); if (t) { send(OP.use(t.id, 'push'), { what: `push ${named}` }); return; } }
  const pow = Math.min(4, Math.max(0.5, parseFloat(parts.find((p) => /^[\d.]+$/.test(p))) || 2.2));
  let target = named ?? null;
  if (!target) {
    let bestD = REACH;
    for (const [id, r] of remotes) {
      if (!r.avatar) continue;
      const d = Math.hypot(r.avatar.root.position.x - myState.pos.x, r.avatar.root.position.z - myState.pos.z);
      if (d < bestD) { bestD = d; target = id; }
    }
    if (!target) return logChat('*', 'nobody within reach to push');
  }
  shovePerson(target, pow, 'push');
});

function shovePerson(target, pow, word) {
  const REACH = SHOVE_REACH;
  const r = remotes.get(target);
  if (!r?.avatar) return logChat('*', `${target} isn't here to ${word}`);
  const tp = r.avatar.root.position;
  const d = Math.hypot(tp.x - myState.pos.x, tp.z - myState.pos.z);
  if (d > REACH) return logChat('*', `${target} is too far away to ${word} (${d.toFixed(1)}m)`);
  const nx = d > 0.05 ? (tp.x - myState.pos.x) / d : Math.sin(myState.yaw);
  const nz = d > 0.05 ? (tp.z - myState.pos.z) / d : Math.cos(myState.yaw);
  sendPuppet(target, { ragdoll: { lean: [nx * pow, 0, nz * pow] } });
  logChat('*', `you ${word} ${target}`);
}

const pointOf = (words, available = CONTACT_POINTS) => {
  const joined = words.join(' ');
  if (!joined) return null;
  if (/^head$/i.test(joined)) return canonicalPoint('head_top', available) ?? canonicalPoint(joined, available);
  return canonicalPoint(joined, available);
};

register('touch', (arg) => {
  if (!getMe()) return logChat('*', 'no body yet');
  const advertised = myReachLimbs();
  const defLimb = myDefaultReachLimb();
  if (!defLimb) return logChat('*', 'this body has nothing to reach with');
  const parts = (arg || '').trim().split(/\s+/).filter(Boolean);
  let who = null, rest = parts;
  if (parts.length) {
    const first = parts[0].toLowerCase();
    if (first === 'me' || first === 'self' || first === CONFIG.name.toLowerCase()) {
      who = CONFIG.name; rest = parts.slice(1);
    } else {
      const hit = [...remotes.keys()].find((id) => id.toLowerCase() === first);
      if (hit) { who = hit; rest = parts.slice(1); }
    }
  }
  let targetWho = who;
  if (!targetWho) {
    let bestD = 6;
    for (const [id, r] of remotes) {
      if (!r.avatar) continue;
      const d = Math.hypot(r.avatar.root.position.x - myState.pos.x, r.avatar.root.position.z - myState.pos.z);
      if (d < bestD) { bestD = d; targetWho = id; }
    }
  }
  const available = (targetWho ? contactSpecsOf(targetWho) : null) ?? CONTACT_POINTS;
  const availNames = Object.keys(available);
  let limb = defLimb;
  let words = rest;
  const last = rest[rest.length - 1];
  const lastLow = last?.toLowerCase();
  if (last) {
    const before = rest.slice(0, -1);
    const canBeTail = before.length > 0 ? Boolean(pointOf(before, available)) : !pointOf(rest, available);
    if (canBeTail) {
      const resolved = canonicalLimb(last, advertised);
      if (resolved) {
        limb = resolved;
        words = before;
      } else if (lastLow === 'left' || lastLow === 'right') {
        return logChat('*', `this body has no ${lastLow} reach chain — available: ${advertised.join(', ')}`);
      }
    }
  }
  const defaultPoint = availNames.includes('shoulder_l') ? 'shoulder_l' : availNames[0];
  const point = words.length ? pointOf(words, available) : defaultPoint;
  if (!point) {
    if (!who && parts.length) {
      return logChat('*', `nobody here called "${parts[0]}" (and no contact point by that name) — /who lists people; points: ${availNames.join(', ')}`);
    }
    return logChat('*', `no contact point called "${words.join(' ')}" — try: ${availNames.join(', ')}`);
  }
  who = targetWho;
  if (!who) return logChat('*', 'nobody nearby to touch — /touch <name> works from farther away');
  if (who !== CONFIG.name && !remotes.get(who)?.avatar) return logChat('*', `${who} isn't here (or still loading)`);
  reachToward(limb, who, point, logChat);
});

register('letgo', (arg) => {
  const v = (arg || '').trim();
  if (!v) {
    clearMyReach(null);
    return logChat('*', 'you let go');
  }
  if (!getMe()) return logChat('*', 'no body yet');
  const advertised = myReachLimbs();
  if (!advertised.length) return logChat('*', 'this body has nothing to reach with');
  const limb = canonicalLimb(v, advertised);
  if (!limb) return logChat('*', `no reach chain called "${v}" — available: ${advertised.join(', ')}`);
  clearMyReach(limb);
  logChat('*', `you lower your ${limbLabel(limb)}`);
});
register('pushable', (arg) => {
  const v = (arg || '').trim().toLowerCase();
  if (v === 'on' || v === 'off') setPushable(v === 'on');
  return logChat('*', `“Allow being moved” is ${pushable() ? 'on: people CAN shove, blast, drag, carry or seat you' : 'off: people can NOT shove, blast, drag, carry or seat you (except anyone you always allow)'}${v ? '' : ' — /pushable on|off to change'}`);
});

register('fork', (arg) => {
  const to = (arg || '').trim();
  if (!to) return logChat('*', 'usage: /fork <new-name> — copies this world into a new one');
  if (!isNewWorldName(to)) return logChat('*', `"${to}" won't do as a world name — 1 to 64 lowercase letters, digits, - and _ only, starting with a letter or digit`);
  sendWorldFork(to);
});

register('newworld', (arg) => {
  const [name, ...rest] = (arg || '').trim().split(/\s+/);
  if (!name) return logChat('*', 'usage: /newworld <name> [title] — founds a new, empty world that you own');
  if (!isFoundWorldName(name)) return logChat('*', `"${name}" won't do as a world name — 3 to 32 lowercase letters, digits and -, starting with a letter or digit`);
  sendWorldFound(name, rest.join(' ') || undefined);
});

register('reset', (arg) => {
  const confirm = (arg || '').trim();
  if (confirm !== CONFIG.world) {
    return logChat('*', `this erases "${CONFIG.world}" back to zero — everything built and said here goes to the archive. `
      + `if you mean it: /reset ${CONFIG.world}`);
  }
  sendWorldReset();
});

register('debug', (arg) => {
  const n = Math.min(50, Math.max(1, parseInt(arg, 10) || 12));
  requestDebug({ limit: n }).then(({ events }) => {
    if (!events?.length) return logChat('*', 'flight recorder is empty — nothing has bounced recently');
    for (const { ts, kind, ...rest } of events) {
      const t = new Date(ts).toTimeString().slice(0, 8);
      logChat('*', `${t} [${kind}] ${Object.entries(rest).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' ')}`);
    }
  }, (e) => logChat('*', `the flight recorder couldn't be read (${e.message}) — /debug again`));
});

// Downloads, not the clipboard: Firefox and Safari refuse a clipboard write this long after the keypress (#42).
register('receipt', (arg) => {
  const secs = Math.min(20, Math.max(1, parseInt(arg, 10) || 5));
  logChat('*', `sampling frames for ${secs} s — keep this tab in front`);
  import('../../debug/perf-scope.js').then((m) => m.perfReceipt({ secs })).then((r) => {
    const a = document.createElement('a');
    // a data: URL, as saveScreenshot's: no blob URL to revoke, and nothing modhole MH1 has to vouch for
    a.href = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(r, null, 1))}`;
    a.download = `receipt-${CONFIG.world}-${r.at.replace(/[:.]/g, '-')}.json`;
    a.click();
    const f = r.frames;
    logChat('*', f.refused ? `receipt saved without frame times (${f.refused})`
      : `receipt saved: ${f.fps} fps, p95 ${f.frameTimeMs?.p95} ms on ${r.environment.backend}${f.stalled ? ' (frames stalled)' : ''}`);
  }, (e) => logChat('*', `the receipt couldn't be taken (${e.message})`));
});

register('mount', (arg) => {
  const [childW, parentW, slot] = (arg || '').trim().split(/\s+/);
  if (!childW || !parentW) return logChat('*', 'usage: /mount <thing> <onto> [slot] — parents one thing to another, keeping its pose');
  const c = entityNamed(childW), p = entityNamed(parentW); const e = c?.err ?? p?.err; if (e) return logChat('*', e);
  if (!c || !p || !entities.get(c.id) || !entities.get(p.id)) return logChat('*', 'both things must exist (and be loaded) here');
  sceneAttach(c.id, p.id, slot);
});

register('dismount', (arg) => {
  const word = (arg || '').trim();
  if (!word) return logChat('*', 'usage: /dismount <thing>');
  const t = entityNamed(word); if (t?.err) return logChat('*', t.err);
  if (!t || !entities.get(t.id)?.userData?.mountedTo) return logChat('*', `${word} isn't mounted on anything`);
  sceneDetach(t.id);
});

register('use', (arg) => {
  const [word, action] = (arg || '').trim().split(/\s+/);
  if (!word) return logChat('*', 'usage: /use <thing> [action] — e.g. /push swing1');
  const t = entityNamed(word); if (t?.err) return logChat('*', t.err);
  if (!t) return logChat('*', `nothing here called "${word}"`);
  const id = t.id;
  send(OP.use(id, action || null), { what: action ? `${action} ${id}` : `use ${id}` });
});

const UNSTUCK_SAID = {
  'on-top': 'You\'re now standing on top of what you were stuck in.',
  nearby: 'You moved to a free spot nearby.',
  free: 'You\'re not stuck: nothing holds you here, so you stay put. /respawn takes you back to the world\'s arrival place.',
};
const BACK = '/respawn takes you back to the world\'s arrival place.';
const seatedWords = (cmd) => `You're on a seat. Get off first (${keyLabel('leave')}), then use /${cmd}.`;
const seated = () => avatarMounts.has(CONFIG.name);   // mounted at all, as local-body.js and the agent's myOccupancy read it
const fixSaid = (fix) => (fix && !/teleport/.test(fix) ? ` (${fix})` : '');   // a refused walk's fix may offer a teleport: the reply names /respawn instead
const refusedWords = (r) => (r.refused?.didntLand ? `You stay where you are. The world didn't answer in time, and it still has you at ${r.refused.at.map((n) => n.toFixed(1)).join(', ')}, so the move didn't land.`
  : r.refused?.mayHaveLanded ? `You stay where you are for now. The world hasn't answered yet, so the move may still land (${r.refused.reason}).`
  : r.refused ? `You stay where you are. The world refused: ${r.refused.reason}${fixSaid(r.refused.fix)}.` : 'You stay where you are, because the world didn\'t answer.');
register('unstuck', async () => {
  if (seated()) return logChat('*', seatedWords('unstuck'));
  if (flying()) return logChat('*', `You're flying, so nothing holds you. Land first (${keyLabel('body:fly')}), then use /unstuck.`);
  const off = offGround(); if (off) return logChat('*', `You're not stuck: you're ${off}, so nothing holds you. Once you're standing, /unstuck can look again.`);
  const r = await unstickMe();
  if (!r.spot) return logChat('*', `Nothing near you is free. ${BACK}`);
  logChat('*', r.ok ? UNSTUCK_SAID[r.spot.how] : `${refusedWords(r)} ${BACK}`);
});
register('respawn', async () => {
  if (seated()) return logChat('*', seatedWords('respawn'));
  const r = await respawnAsked();
  if (r.ok) return logChat('*', 'You\'re back at the world\'s arrival place.');
  logChat('*', r.unloaded ? 'This world hasn\'t loaded yet.' : refusedWords(r));
});

register('travel', async (arg) => {
  const parts = (arg || '').trim().split(/\s+/).filter(Boolean);
  const world = parts[0] ?? '';
  const spawn = parts.slice(1).join(' ') || null;
  if (!world) return logChat('*', 'usage: /travel <world> [spawn] — switch to another world in place');
  const r = await travelTo(world, { spawn });
  if (r.ok && r.already) logChat('*', `You're already in "${world}".`);
});

register('occupy', (arg) => {   // /ride and /drive too: any station; its action only names what you do there
  const [word, slot] = (arg || '').trim().split(/\s+/);
  if (!word) return logChat('*', 'usage: /occupy <thing> [socket] — get on a seat or station (/vacate gets you off)');
  const t = entityNamed(word); if (t?.err) return logChat('*', t.err);
  if (!t) return logChat('*', `nothing here called "${word}"`);
  if (!trySitOn(t.id, slot || null)) logChat('*', `${word} has no free seat or station${slot ? ` called "${slot}"` : ''}`);
});
register('vacate', () => { vacateSeat(); });
register('stand', (arg) => { if (/^up$/i.test((arg || '').trim())) standUp(); else logChat('*', '/stand up stands you up: off a seat, or up from sitting or lying (the stand tile)'); });

register('sit', (arg) => {
  const [word, slot] = (arg || '').trim().split(/\s+/);
  if (!word || /^(ground|here)$/i.test(word)) { sitHere(); return; }   // the command is literal: seats only by name; X is the contextual one (#152)
  const t = entityNamed(word); if (t?.err) return logChat('*', t.err);
  if (!t) return logChat('*', `nothing here called "${word}"`);
  if (!trySitOn(t.id, slot || null)) logChat('*', `${word} has no free seat${slot ? ` called "${slot}"` : ''}`);
});

register('anim', (arg) => {
  const raw = (arg || '').trim();
  const me = getMe();
  const isNonHumanoid = Boolean(me?.vrm && !me.vrm.humanoid);
  const bodySlots = me?.vrm?.userData?.bodyTags?.clips ?? {};
  const bodyClips = Object.keys(bodySlots).filter((k) => !LOCOMOTION_SLOTS.has(k) && Boolean(me?.actions?.[k]));
  const allowed = isNonHumanoid
    ? bodyClips
    : [...new Set([...Object.keys(ANIM_CLIPS), ...ANIM_ORDER, ...bodyClips])];
  const called = (s) => allowed.find((k) => k.toLowerCase() === s.toLowerCase());
  const whole = called(raw);
  const name = whole ?? called(raw.replace(/\s+once$/i, '')) ?? '';
  if (!name) {
    return logChat('*', allowed.length
      ? `actions: ${allowed.join(', ')}`
      : 'this body has no gesture animations');
  }
  if (whole && loopAnim(name)) return;   // the command starts it; /stand up, a step or its button stops it
  Promise.resolve(me?.playOnce(name)).then((res) => {
    if (res && res.ok === false) {
      logChat('*', `this body doesn't have a "${name}" animation${allowed.length ? ` (available: ${allowed.join(', ')})` : ''}`);
      return;
    }
    myState.anim = name;
  });
});

const lookSaid = (ask) => import('../look-around.js').then((m) => logChat('*', ask(m), '', { answer: true }), (e) => logChat('*', `couldn't look around (${e.message})`));
register('look', (arg) => { const at = (arg || '').trim().replace(/^at\s+/i, ''), part = at.toLowerCase();
  lookSaid((m) => m.lookAround(part === 'more' || part === 'all' ? { part } : { at })); });
register('where', () => lookSaid((m) => m.lookAround({ part: 'me' })));
register('goto', (arg) => {
  const target = [...remotes.values()].find((r) =>
    r.id.toLowerCase() === (arg || '').trim().toLowerCase());
  if (!target?.avatar) return logChat('*', `no one here called "${arg}"`);
  const p = target.avatar.root.position;
  flashHint(`${target.id} is ${p.distanceTo(myState.pos).toFixed(0)}m away, bearing ${bearingTo(p)}`);
});

register('rename', () => {
  logChat('*', 'click your name in the Profile panel to change it (guests reload with the new name; or add ?join=1 to reopen the join screen; a Discord-verified name is changed on Discord)');
});

function bearingTo(p) {
  const a = Math.atan2(p.x - myState.pos.x, p.z - myState.pos.z);
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(((a + Math.PI * 2) % (Math.PI * 2)) / (Math.PI / 4)) % 8];
}

export async function saveScreenshot() {
  try {
    const url = captureFrame();
    const a = document.createElement('a');
    a.href = url;
    a.download = `eidoverse-${CONFIG.world}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    a.click();
    flashHint('saved');
  } catch (e) { report('screenshot', e); }
}

/** The bus subscriptions — called once from main's boot sequence. The
 *  register() table above filled at import; this turns it on. */
export function initCommands() {
  let saidRights = null;
  bus.on('your-rights', (r) => {
    const key = JSON.stringify([r.role, r.roleName, r.permissions ?? null, r.gen, r.fly, !!r.muted]);
    if (key === saidRights) return; saidRights = key;
    if (!r.open && !isOwner(r)) {
      const extra = Array.isArray(r.permissions) ? '' : r.gen ? ' +gen' : '';
      logChat('*', `this world has an owner — you hold ${roleWords(null, r.role, r.roleName ?? r.role)}${extra} here`);
    }
  });

  bus.on('command', ({ cmd, arg }) => dispatch(cmd, arg));

  const recentReach = new Map();
  const narrate = (type, { who, limb, point, pair }) => {
    if (pair) return logChat('*', `${who} ${type === 'touch' ? heldWords(pair) : endedWords(pair)}`);
    const lw = limbLabel(limb);
    if (type !== 'release') {
      const key = `${type}:${who}:${limb}`;
      const now = performance.now();
      if (now - (recentReach.get(key) ?? -Infinity) < 10_000) return;
      recentReach.set(key, now);
    }
    if (type === 'reach') logChat('*', `${who} reaches toward your ${point ?? 'position'} (${lw})`);
    else if (type === 'touch') logChat('*', `${who}'s ${lw} touches your ${point ?? 'position'}`);
    else logChat('*', `${who} withdraws their ${lw}`);
  };
  bus.on('reach', (e) => narrate('reach', e));
  bus.on('touch', (e) => narrate('touch', e));
  bus.on('release', (e) => narrate('release', e));
}

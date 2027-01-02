import { keyLabel, isMac } from '../../../../shared/input.js';

const k = (id) => keyLabel(id, { mac: isMac });

export const COMMANDS = [
  { name: 'w', aliases: ['whisper', 'r', 'reply'], listed: false, help: 'whisper was removed — world chat is public', retired: 'whisper was removed — world chat is public' },
  { name: 'emote', listed: false, help: '/emote is /anim now', retired: '/emote is /anim now: /anim <name> plays one of the action bar\'s anims (🎭, or number keys)' },
  { name: 'attach', listed: false, help: '/attach is gone', retired: '/attach is gone: /occupy <thing> gets you on a seat or station; /put <held> in <thing> [socket] puts what you hold into a socket' },
  { name: 'detach', listed: false, help: '/detach is gone', retired: '/detach is gone: /vacate gets you off what you occupy' },
  { name: 'ghost', aliases: ['unghost'], listed: false, help: 'ghost was removed', retired: 'ghost was removed: there is no hidden presence in a world' },
  { name: 'name', aliases: ['rename'], help: 'change your name by clicking it in the Profile panel (or reload with ?join=1 to reopen the join screen; a Discord-verified name is changed on Discord)' },
  { name: 'me', help: 'describe an action — "/me waves"' },
  { name: 'anim', help: '/anim <name> — play a gesture animation (a dance goes on until you move or /stand up; /anim dance once plays it once; from the action bar 🎭, number keys, or your body\'s own clips)' },
  { name: 'sit', help: `/sit — sit right where you stand; /sit <thing> [slot] sits on that thing (${k('body:sit')} takes a seat in reach)` },
  { name: 'occupy', aliases: ['ride', 'drive'], help: '/occupy <thing> [socket] — get on a seat or station (/ride and /drive too: any of them takes any station)' },
  { name: 'vacate', help: `/vacate — get off what you occupy (${k('leave')} does it too; /stand up also stands you up from sitting on the ground)` },
  { name: 'stand', listed: false, help: '/stand up — stand up: off a seat, or up from sitting or lying (the stand tile)' },
  { name: 'push', aliases: ['shove'], help: '/push [name] [power] — shove someone within reach (their consent decides); /push <thing> works the thing' },
  { name: 'touch', help: '/touch [name] [point] [limb] — reach out toward someone (nearest person, default contact point, default reach chain; left|right or a chain name picks which); tracks them until /letgo' },
  { name: 'letgo', aliases: ['release'], help: 'let go — lower your active reaches (or just one: /letgo left|right|<chain>)' },
  { name: 'eyes', help: '/eyes close|open — hold your eyes shut, if your rig has eyelid bones' },
  { name: 'pushable', help: '/pushable on|off — your “Allow being moved” switch: whether people may shove, blast, drag, carry or seat you (on by default unless the world sets a different default; Settings ▸ body has Allow being posed and touched and your allow/block lists)' },
  { name: 'kick', help: '/kick <name> [reason] — remove someone ranked below you from this world. Any role with kick permission can do this; by default, that is moderators and owners. To send an object flying, use /punt' },
  { name: 'punt', aliases: ['boot'], help: `/punt [thing|person] [power] — kick a thing at your feet into flight (${k('body:throw')}); a person's name is the ragdoll shove (their consent decides)` },
  { name: 'boom', aliases: ['blast'], help: '/boom [power] [radius] — set off a blast at your feet (builders and up). It knocks over everyone who allows it. Where the world has physics on, it also sends loose things flying. Power is 0.2–12 m/s (default 3), and below 0.3 nothing moves. Radius is 0.5–30 m (default 4). A number outside its range is held to the nearest end' },
  { name: 'sculpt', help: `/sculpt raise|lower|flatten|smooth [radius] [strength] — one brush stroke on the ground where you stand (requires build permission): raise and lower take strength in metres (0.25 unless you say), flatten and smooth 0–1 (all the way unless you say); radius in metres (3 unless you say). ${k('edit:undo')} takes a stroke back` },
  { name: 'grab', aliases: ['pickup', 'take'], help: `/grab [thing] — pick up the nearest thing you can carry, or the one named (${k('body:take')})` },
  { name: 'put', help: `/put — set down what you hold, straight down from your hand (${k('body:take')}); /put <held> on|in <thing> [socket] puts it into a socket that takes it` },
  { name: 'drop', help: '/drop — let go of what you hold: it falls' },
  { name: 'throw', aliases: ['toss'], help: `/throw [speed] — throw what you hold where you look (${k('body:throw')})` },
  { name: 'epoch', aliases: ['physics'], help: '/epoch [tickMs] | off — owner: run physics in this world (throws and punts fly; the log records where they rest)' },
  { name: 'who', help: 'list everyone present' },
  { name: 'panels', help: '/panels <0.3–1> — desktop panel opacity, for when glass fails over a bright scene' },
  { name: 'audio', help: '/audio [stt|say] — why voice or captions are not working; `say` posts it to the room' },
  { name: 'role', help: 'what you may do here (or /role <name>: anyone this world has seen)' },
  { name: 'grant', help: '/grant <name> <role> [+gen|-gen] [+fly|-fly] [for 2h|forever] — owner (or grantRoles, below your rank); /grant * builder|basic sets the newcomer role for everyone signed in, /grant * +gen|-gen|+fly|-fly what they may do' },
  { name: 'revoke', help: '/revoke <name> — take back a role; they hold this world\'s default again (in a world for people listed only, they must leave)' },
  { name: 'access', help: '/access invite-only|watch|public|open — who may come into this world (owner); /access alone shows it. Manage world › People & roles does this with buttons' },
  { name: 'members', help: 'who can come into this world, and until when' },
  { name: 'ban', help: '/ban <name> [days | forever] [reason] — ban someone ranked below you from this world, whether they are here or not. Any role with ban permission can do this; by default, that is moderators and owners' },
  { name: 'unban', help: '/unban <name> — lift every ban on someone here. Any role with ban permission can do this. Each ban must be one you made, or one made by someone you outrank. Owners can lift any ban' },
  { name: 'bans', help: 'who is banned or muted here right now (moderators and owners)' },
  { name: 'block', help: '/block <name> — you stop seeing, hearing and reading them, and they can\'t touch or move you. /block alone lists who you blocked' },
  { name: 'unblock', help: '/unblock <name> — stop blocking someone' },
  { name: 'mute', help: '/mute <name> [minutes, default 60] [voice|chat] [reason] — mute someone ranked below you for everyone (moderators); to mute them only for you, right-click them in People Here' },
  { name: 'unmute', help: '/unmute <name> — lift a mute for everyone' },
  { name: 'warn', help: '/warn <name> <reason> — a warning they see, kept in the moderation log' },
  { name: 'gban', help: '/gban <name> [reason] — ban from ALL worlds (server operator)' },
  { name: 'gunban', help: '/gunban <name> — lift a server ban (server operator)' },
  { name: 'gbans', help: 'list server bans (server operator)' },
  { name: 'fork', aliases: ['copy'], help: '/fork <new-name> — copy this world as it stands into a new one (its chat stays here) (owner)' },
  { name: 'newworld', aliases: ['found'], help: '/newworld <name> [title] — found a new, empty world that you own (signed in)' },
  { name: 'travel', aliases: ['world'], help: '/travel <world> [spawn] — switch to another world in place without reloading the page (VR-safe)' },
  { name: 'reset', aliases: ['erase'], help: 'erase this world back to zero, archived not destroyed (owner)' },
  { name: 'unstuck', help: 'Caught inside something? /unstuck lifts you onto its top, or moves you a few metres to a free spot nearby.' },
  { name: 'respawn', help: '/respawn takes you back to the world\'s arrival place.' },
  { name: 'look', help: '/look — hear what\'s around you in a few sentences. /look more goes on from there, and /look all tells you everything. /look bench tells you all about the bench; a person\'s name works too' },
  { name: 'where', help: '/where — hear where you are and which way you face.' },
  { name: 'goto', help: '/goto <name> — how far away someone is, and which way' },
  { name: 'clear', help: 'clear your chat log' },
  { name: 'receipt', help: '/receipt [secs] — a performance receipt for a bug report: fps and frame times, GPU, backend, quality tier; downloads a JSON file' },
  { name: 'flight', help: 'why flight is (or is not) doing that — rig, capability, phase' },
  { name: 'help', help: 'open the help sheet' },
  { name: 'use', aliases: ['pull', 'ring', 'open'], aliasAsAction: true, listed: false,
    help: '/use <thing> [action] — the universal interact' },
  { name: 'mount', listed: false, help: '/mount <thing> <onto> [slot]' },
  { name: 'dismount', listed: false, help: '/dismount <thing>' },
  { name: 'debug', listed: false, help: '/debug [n] — the world\'s flight recorder' },
];

const byWord = new Map();
for (const row of COMMANDS) {
  byWord.set(row.name, row);
  for (const a of row.aliases ?? []) byWord.set(a, row);
}
export const resolveCommand = (word) => byWord.get(word) ?? null;

const handlers = new Map();

/** Register the behavior behind a command name. Last registration wins —
 *  there is exactly one boot pass, so a collision is a bug, not a feature. */
export function register(name, fn) { handlers.set(name, fn); }

/** Run a command. Returns false for an unknown name — the caller decides
 *  whether silence or a complaint is the right answer (the bus path stays
 *  silent). */
export function dispatch(cmd, arg) {
  const fn = handlers.get(cmd);
  if (!fn) return false;
  fn(arg);
  return true;
}

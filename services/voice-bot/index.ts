// Show voice bot: gives the world's agent performers audible voices.
//
//   world WS (spectator "voice") ── `say` entries (log) by configured speakers ──▶
//   ElevenLabs streaming TTS ──▶ Discord voice channel (@discordjs/voice)
//
// Humans in the channel just talk; this bot voices the speakers SPEAKERS names (`*` = everyone who says, humans included).
// Captions need nothing extra — every say is already in-world chat + log.
//
// The world speaks the protocol: the join says `replica: true` (a client that
// doesn't is refused), and chat arrives as `say` entries in the `log`
// stream. Their actors are opaque ids; the stream's `names` (and the
// snapshot's `names`) say who they are, and SPEAKERS / voices.json name
// speakers by that display name.
//
// Env:
//   WORLD_URL      ws(s)://host/ws          (default ws://127.0.0.1:8940/ws)
//   WORLD_TOKEN    join token                (if the world server has one; JOIN_TOKEN accepted too, #41)
//   WORLD_NAME     world to watch            (default commons)
//   SPEAKERS       comma list of display names (the stream's `names`, not identity ids) to voice, or "*" for everyone who says
//   VOICES_FILE    display name→voiceId map  (default voices.json beside this file)
//   ELEVEN_KEY     ElevenLabs API key
//   ELEVEN_MODEL   default eleven_turbo_v2_5
//   DISCORD_TOKEN  bot token                 (omit with DRY_RUN=1)
//   GUILD_ID / CHANNEL_ID  the show voice channel
//   DRY_RUN=1      synthesize to /tmp/voicebot-*.mp3 instead of Discord —
//                  lets the TTS half be rehearsed before bot credentials exist
//
// Queue policy: lines play sequentially; if the backlog exceeds MAX_BACKLOG
// the oldest unplayed lines are dropped with a log. The cap is a count, not an
// age: with slow synthesis a queued line can still be minutes old. A hard per-line cap guards runaway synthesis.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { helloOf, refusalWords } from "../../shared/protocol/hello.js";

const WORLD_URL = process.env.WORLD_URL ?? "ws://127.0.0.1:8940/ws";
const WORLD_TOKEN = process.env.WORLD_TOKEN ?? process.env.JOIN_TOKEN ?? "";
const AGENT_TOKEN = process.env.AGENT_TOKEN ?? "";
const WORLD_NAME = process.env.WORLD_NAME ?? "commons";
const SPEAKERS = (process.env.SPEAKERS ?? "*").split(",").map((s) => s.trim()).filter(Boolean);
const VOICES_FILE = process.env.VOICES_FILE ?? fileURLToPath(new URL("./voices.json", import.meta.url));
const ELEVEN_KEY = process.env.ELEVEN_KEY ?? "";
const ELEVEN_MODEL = process.env.ELEVEN_MODEL ?? "eleven_turbo_v2_5";
const DRY_RUN = process.env.DRY_RUN === "1";
const MAX_BACKLOG = 6;      // lines; beyond this the oldest are dropped
const MAX_LINE_CHARS = 800; // ElevenLabs cost + pacing guard

const voices: Record<string, string> = existsSync(VOICES_FILE)
  ? JSON.parse(readFileSync(VOICES_FILE, "utf8"))
  : {};
if (!Object.keys(voices).length) console.warn(`⚠ no ${VOICES_FILE} — every speaker needs a voice id (see voices.example.json)`);
if (!ELEVEN_KEY) console.warn("⚠ no ELEVEN_KEY — synthesis will fail");

const log = (m: string) => console.log(`[voicebot ${new Date().toISOString().slice(11, 19)}] ${m}`);

// ---------------------------------------------------------------- synthesis

async function synth(actor: string, text: string): Promise<ArrayBuffer | null> {
  const voice = voices[actor] ?? voices["*"];
  if (!voice || voice.startsWith("REPLACE")) { log(`no voice for "${actor}" — skipped${DRY_RUN ? `: ${text.slice(0, 60)}` : ""}`); return null; }   // DRY_RUN names the line (voicebot-test greps it)
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": ELEVEN_KEY, "content-type": "application/json" },
    body: JSON.stringify({ text: text.slice(0, MAX_LINE_CHARS), model_id: ELEVEN_MODEL }),
  });
  if (!r.ok) { log(`TTS ${r.status} for "${actor}": ${(await r.text()).slice(0, 200)}`); return null; }
  return await r.arrayBuffer();
}

// ---------------------------------------------------------------- playback

type Line = { actor: string; text: string; at: number };
const queue: Line[] = [];
let playing = false;
let player: any = null; // AudioPlayer when Discord is up

async function playDiscord(mp3: ArrayBuffer) {
  const { createAudioResource, StreamType, AudioPlayerStatus, entersState } = await import("@discordjs/voice");
  const { Readable } = await import("node:stream");
  const resource = createAudioResource(Readable.from(Buffer.from(mp3)), { inputType: StreamType.Arbitrary });
  player.play(resource);
  await entersState(player, AudioPlayerStatus.Playing, 10_000);
  await entersState(player, AudioPlayerStatus.Idle, 120_000);
}

let dryN = 0;
async function pump() {
  if (playing) return;
  playing = true;
  while (queue.length) {
    while (queue.length > MAX_BACKLOG) {
      const dropped = queue.shift()!;
      log(`⏭ backlog — dropped "${dropped.actor}: ${dropped.text.slice(0, 40)}…"`);
    }
    const line = queue.shift()!;
    const t0 = Date.now();
    const mp3 = await synth(line.actor, line.text).catch((e) => { log(`synth error: ${e.message}`); return null; });
    if (!mp3) continue;
    log(`🗣 ${line.actor} (${((mp3.byteLength / 1024) | 0)}KB, synth ${Date.now() - t0}ms, queued ${Date.now() - line.at}ms): ${line.text.slice(0, 60)}`);
    if (DRY_RUN) {
      const p = `/tmp/voicebot-${++dryN}-${line.actor}.mp3`;
      writeFileSync(p, Buffer.from(mp3));
      log(`   dry-run → ${p}`);
    } else {
      await playDiscord(mp3).catch((e) => log(`playback error: ${e.message}`));
    }
  }
  playing = false;
}

// ---------------------------------------------------------------- discord

async function connectDiscord() {
  if (DRY_RUN) { log("DRY_RUN — skipping Discord"); return; }
  const TOKEN = process.env.DISCORD_TOKEN ?? "";
  const GUILD_ID = process.env.GUILD_ID ?? "";
  const CHANNEL_ID = process.env.CHANNEL_ID ?? "";
  if (!TOKEN || !GUILD_ID || !CHANNEL_ID) throw new Error("DISCORD_TOKEN, GUILD_ID, CHANNEL_ID required (or DRY_RUN=1)");
  const { Client, GatewayIntentBits } = await import("discord.js");
  const { joinVoiceChannel, createAudioPlayer, NoSubscriberBehavior } = await import("@discordjs/voice");
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  await client.login(TOKEN);
  await new Promise<void>((res) => client.once("ready", () => res()));
  const guild = await client.guilds.fetch(GUILD_ID);
  const conn = joinVoiceChannel({
    channelId: CHANNEL_ID, guildId: GUILD_ID,
    adapterCreator: guild.voiceAdapterCreator, selfDeaf: false,
  });
  player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
  conn.subscribe(player);
  log(`voice: joined channel ${CHANNEL_ID} in ${guild.name}`);
}

// ---------------------------------------------------------------- world

const names: Record<string, string> = {}; // identity → display name, as the world sends them
let head = -1;                             // the log's head at join: lines at or before it are history

function connectWorld() {
  const ws = new WebSocket(WORLD_URL);
  let refusedWith: string | null = null;
  ws.onopen = () => ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: WORLD_NAME, id: "voice", avatar: "", spectate: true, token: WORLD_TOKEN, ...(AGENT_TOKEN ? { agentToken: AGENT_TOKEN } : {}), replica: true }));
  ws.onclose = () => {
    if (refusedWith) { log(`join refused (${refusedWith}); stopping reconnects`); process.exit(78); }   // 78: EX_CONFIG
    log("world socket closed — reconnecting"); setTimeout(connectWorld, 1500);
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.type === "error") { log(`world says: ${msg.error}`); return; }
    if (msg.type === "refused") { refusedWith = refusalWords(msg); return; }
    if (msg.type === "snapshot") {
      Object.assign(names, msg.names ?? {});
      head = Number.isInteger(msg.seq) ? msg.seq : -1;
      log(`watching world "${WORLD_NAME}" as spectator (${msg.chat?.recentChat?.length ?? 0} recent lines skipped — live lines only)`);
      return;
    }
    if (msg.type !== "log") return;
    Object.assign(names, msg.names ?? {});
    (msg.entries ?? []).forEach((e: any, i: number) => {
      if (e?.kind !== "say" || msg.from + i <= head) return;
      head = msg.from + i;
      const actor = names[e.actor] ?? String(e.actor);
      if (!SPEAKERS.includes("*") && !SPEAKERS.includes(actor)) return;
      const text = String(e.body?.text ?? "").trim();
      if (!text) return;
      queue.push({ actor, text, at: Date.now() });
      pump().catch((err) => log(`pump error: ${err.message}`));
    });
  };
}

await connectDiscord();
connectWorld();
log(`voicing ${SPEAKERS.join(", ") || "(nobody)"} from ${WORLD_URL} — ${DRY_RUN ? "DRY RUN" : "live"}`);

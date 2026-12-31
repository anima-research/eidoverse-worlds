// Projector captioner: mediamtx RTSP (or FILE=.wav/.jsonl) -> ffmpeg -> AudioTap -> Captioner (VAD+STT) -> door `caption`.
// Bot identity must be listed in the target screen's `captioners {ids}`; fails closed on spool write errors unless SPOOL_BEST_EFFORT=1.
// Env: STREAM_URL|FILE, WORLD_URL, WORLD_TOKEN, AGENT_TOKEN, WORLD_NAME, ACTOR, SCREEN_ID (req), TITLE,
//      STT (scribe|assemblyai), ELEVEN_KEY|ASSEMBLYAI_KEY, LANGUAGE, VAD_DB, SPOOL, SPOOL_BEST_EFFORT, MAX_PENDING, DRY_RUN, TRANSCRIPT.
import { appendFileSync, readFileSync } from 'node:fs';
import { ScribeSttProvider, AssemblyAiSttProvider } from '@animalabs/voice-kit';
import { AudioTap } from './tap.ts';
import { ffmpegSource, fileSource } from './sources.ts';
import { Captioner, type Caption } from './captioner.ts';
import { WorldClient } from './world.ts';
import { normalizeCaption } from '../../shared/captions.js';

const env = (k: string, d = '') => process.env[k] ?? d;
const RATE = 16_000;
const DRY_RUN = env('DRY_RUN') === '1';
const SCREEN_ID = env('SCREEN_ID');
if (!SCREEN_ID && !DRY_RUN) { console.error('SCREEN_ID required (the entity that owns the screen)'); process.exit(2); }
const log = (m: string) => console.log(`[captionbot ${new Date().toISOString().slice(11, 19)}] ${m}`);

const provider = env('STT', 'scribe') === 'assemblyai'
  ? new AssemblyAiSttProvider(env('ASSEMBLYAI_KEY'))
  : new ScribeSttProvider(env('ELEVEN_KEY'));
if (!env('ELEVEN_KEY') && !env('ASSEMBLYAI_KEY')) log('⚠ no STT key — sessions will fail');

const spool = env('SPOOL', './captionbot.spool.jsonl'), maxPending = Number(env('MAX_PENDING', '600'));
const refused = () => {
  if (spool) { log(`continuing to spool captions to ${spool} (in-memory queue capped at ${maxPending}); restart with a compatible build to deliver`); return; }
  const n = world!.pendingCount;
  log(`no spool configured; exiting with ${n} unsent caption${n === 1 ? '' : 's'} dropped`);
  process.exit(78);   // 78: EX_CONFIG
};
const world = DRY_RUN ? null : new WorldClient({
  url: env('WORLD_URL', 'ws://127.0.0.1:8940/ws'), token: process.env.WORLD_TOKEN ?? process.env.JOIN_TOKEN ?? '', agentToken: env('AGENT_TOKEN') || undefined, world: env('WORLD_NAME', 'commons'),
  actor: env('ACTOR', 'captioner'), screenId: SCREEN_ID, title: env('TITLE') || undefined,
  spool: spool || undefined, spoolBestEffort: env('SPOOL_BEST_EFFORT') === '1',
  maxPending, log, onRefused: refused,
});
world?.connect();
if (world) log(`session ${world.session}; spool ${spool ? `${spool} (${env('SPOOL_BEST_EFFORT') === '1' ? 'best effort' : 'fail-closed'})` : '(none)'}`);

const tap = new AudioTap(RATE);
const captioner = new Captioner({
  rateHz: RATE, provider, language: env('LANGUAGE') || undefined,
  thresholdDb: Number(env('VAD_DB', '-45')), speaker: () => world?.speaker(), log,
});
let lines = 0;
// one path for every final line, wherever it came from: the live captioner,
// a rehearsed audio file, or a replayed transcript
const onLine = (c: Caption) => {
  lines++;
  log(`📝 [${c.t0.toFixed(1)}–${c.t1.toFixed(1)}] ${c.speaker ? c.speaker + ': ' : ''}${c.text}`);
  if (env('TRANSCRIPT')) appendFileSync(env('TRANSCRIPT'), JSON.stringify({ ...c, session: world?.session, at: Date.now() }) + '\n');
  if (world) world.caption(c); else log(`   would send caption n=${lines}`);
};
captioner.onCaption(onLine);
tap.attach(captioner);

const file = env('FILE');
if (file) {
  if (file.endsWith('.jsonl')) {
    // a saved TRANSCRIPT ({t0, t1, text, speaker?} per line): the lines go
    // through the same door as live ones, with no audio and no STT
    log(`replaying lines from ${file}`);
    // every row is checked before any is sent: a bad row fails the run with its line number
    const replay: Caption[] = [];
    const refuse: (n: number, why: string) => never = (n, why) => { log(`⛔ ${file}:${n}: ${why}; nothing was sent`); world?.close(); process.exit(1); };
    readFileSync(file, 'utf8').split('\n').forEach((row, i) => {
      if (!row.trim()) return;
      let parsed: unknown;
      try { parsed = JSON.parse(row); } catch (e) { refuse(i + 1, `not JSON (${(e as Error).message})`); }
      const line = normalizeCaption(parsed) as Caption | null;
      if (!line) refuse(i + 1, 'not a caption line: it needs finite times with 0 ≤ t0 ≤ t1, and non-empty text');
      replay.push(line);
    });
    for (const c of replay) onLine(c);
  } else {
    log(`rehearsing from ${file}`);
    await fileSource(file, tap);
  }
  await new Promise((r) => setTimeout(r, 2000)); // let the last final settle
  world?.end();
  await new Promise((r) => setTimeout(r, 1500)); // and the receipts land
  // where the unconfirmed entries are: the spool, memory only, or partly
  // memory only, by which entries
  const missing = world ? [world.spoolMissed ? `${world.spoolMissed} of this run's lines` : '', world.endMissed ? 'its end' : ''].filter(Boolean) : [];
  const where = !spool ? ' (in memory only: there is no spool)'
    : missing.length ? ` (${missing.join(' and ')} ${missing.length > 1 || (world?.spoolMissed ?? 0) > 1 ? 'are' : 'is'} NOT in the spool: ${world?.spoolFailed})`
    : ' (in the spool)';
  log(`done — ${lines} lines, ${captioner.lateRevisions} late revisions dropped${world ? `; ${world.acked} confirmed, ${world.pendingCount} unconfirmed${where}${world.spoolRefused ? `, ${world.spoolRefused} REFUSED (spool unwritable: ${world.spoolFailed})` : ''}${world.overflow ? `, ${world.overflow} DROPPED for overflow` : ''}` : ''}`);
  world?.close();
  // exit non-zero when the spool's promise was not kept or lines were dropped for overflow
  process.exit(world && (world.spoolLost || world.overflow) ? 1 : 0);
} else {
  const url = env('STREAM_URL', 'rtsp://127.0.0.1:8554/screen');
  log(`listening to ${url}`);
  // a reattach is a new time origin: the session rotates so no two lines
  // share a clock they do not share
  const src = ffmpegSource(url, tap, log, { onReattach: () => world?.rotateSession() });
  process.on('SIGINT', () => { src.close(); world?.end(); setTimeout(() => process.exit(0), 1500); });
}

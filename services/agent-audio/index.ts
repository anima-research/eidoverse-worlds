#!/usr/bin/env bun
/**
 * CLI entrypoint for the source-agnostic agent audio pipe (`services/agent-audio/`).
 * See `services/agent-audio/README.md` for full usage and an external TTS adapter example.
 */
import {
  AgentAudioPipe,
  EXIT_OK,
  EXIT_PREFLIGHT,
  EXIT_SFU,
  EXIT_USAGE,
  type AgentAudioConfig,
  type InFormat,
  type OutFormat,
} from "./pipe.ts";
import { runCodecPreflight } from "./preflight.ts";

export interface ParsedCli {
  config: AgentAudioConfig;
  preflightOnly: boolean;
  noPreflight: boolean;
  help: boolean;
}

export function parseCliArgs(argv: string[], env: Record<string, string | undefined> = process.env): ParsedCli {
  let worldUrl = env.EIDO_WORLD_URL ?? "";
  let world = env.EIDO_WORLD ?? "commons";
  let id = env.EIDO_AGENT_ID;
  let agentToken = env.EIDO_AGENT_TOKEN ?? env.EIDO_TOKEN;
  let token = env.EIDO_AUTH_TOKEN;
  let listenPort: number | undefined;
  let stdioIn = false;
  let inRate = 48000;
  let inChannels = 1;
  let inFormat: InFormat = "pcm";
  let hear = false;
  let outRate = 16000;
  let outFormat: OutFormat = "pcm";
  let ffmpegBin = env.FFMPEG_BIN;
  let bitrateKbps = 48;
  let preflightOnly = false;
  let noPreflight = false;
  let help = false;

  const need = (i: number, flag: string): string => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} requires a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") help = true;
    else if (a === "--world-url") worldUrl = need(i++, a);
    else if (a === "--world") world = need(i++, a);
    else if (a === "--id") id = need(i++, a);
    else if (a === "--agent-token") agentToken = need(i++, a);
    else if (a === "--token") token = need(i++, a);
    else if (a === "--listen") listenPort = Number(need(i++, a));
    else if (a === "--stdio-in") stdioIn = true;
    else if (a === "--in-rate") inRate = Number(need(i++, a));
    else if (a === "--in-channels") inChannels = Number(need(i++, a));
    else if (a === "--in-format") {
      const f = need(i++, a);
      if (f !== "pcm" && f !== "opus") throw new Error("--in-format must be pcm or opus");
      inFormat = f;
    } else if (a === "--hear") hear = true;
    else if (a === "--out-rate") outRate = Number(need(i++, a));
    else if (a === "--out-format") {
      const f = need(i++, a);
      if (f !== "pcm" && f !== "opus") throw new Error("--out-format must be pcm or opus");
      outFormat = f;
    } else if (a === "--ffmpeg") ffmpegBin = need(i++, a);
    else if (a === "--bitrate") bitrateKbps = Number(need(i++, a));
    else if (a === "--preflight") preflightOnly = true;
    else if (a === "--no-preflight") noPreflight = true;
    else throw new Error(`unknown option: ${a}`);
  }
  if (!stdioIn && listenPort == null && !preflightOnly) listenPort = 8935;
  if (listenPort != null && (!Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535)) {
    throw new Error("--listen must be a valid port (0-65535)");
  }
  return {
    config: { worldUrl, world, id, agentToken, token, listenPort, stdioIn, inRate, inChannels, inFormat, hear, outRate, outFormat, ffmpegBin, bitrateKbps },
    preflightOnly,
    noPreflight,
    help,
  };
}

function printUsage(): void {
  console.log(`Usage: bun services/agent-audio/index.ts --world-url <ws://.../ws> --world <name> (--agent-token <tok> | --token <tok>) [options]

Options:
  --listen <port>        Loopback WS port on 127.0.0.1 (default: 8935; 0 = ephemeral)
  --stdio-in             Read raw PCM16LE from stdin
  --in-rate <Hz>         Input PCM sample rate (default: 48000; ffmpeg resamples to 48k)
  --in-channels <1|2>    Input PCM channels (default: 1)
  --in-format <pcm|opus> Input binary frame format (default: pcm)
  --hear                 Opt in to receiving remote SFU speakers (fail-closed by default)
  --out-rate <Hz>        Decoded inbound PCM rate for --hear (default: 16000)
  --out-format <pcm|opus> Inbound audio format (default: pcm)
  --preflight            Verify codec + world auth + SFU ICE/DTLS connect, then exit 0
  --no-preflight         Skip startup codec check
  --ffmpeg <path>        Override ffmpeg binary path`);
}

if (import.meta.main) {
  let parsed: ParsedCli;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[agent-audio] ${(e as Error).message}`);
    printUsage();
    process.exit(EXIT_USAGE);
  }
  if (parsed.help) { printUsage(); process.exit(EXIT_OK); }

  if (!parsed.noPreflight && parsed.config.inFormat === "pcm") {
    const pre = await runCodecPreflight({ ffmpegBin: parsed.config.ffmpegBin });
    console.log(`[agent-audio] preflight: ${pre.detail}`);
    if (!pre.ok) process.exit(EXIT_PREFLIGHT);
  }
  if (!parsed.config.worldUrl) {
    if (parsed.preflightOnly) process.exit(EXIT_OK);
    console.error("[agent-audio] --world-url is required");
    printUsage();
    process.exit(EXIT_USAGE);
  }

  const pipe = new AgentAudioPipe(parsed.config);
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => { pipe.close(); process.exit(EXIT_OK); });
  }
  await pipe.start();

  if (parsed.preflightOnly) {
    try {
      await pipe.waitReady(12_000);
      console.log("[agent-audio] preflight: world auth + SFU ICE/DTLS connected OK");
      pipe.close();
      process.exit(EXIT_OK);
    } catch (e) {
      console.error(`[agent-audio] preflight failed: ${(e as Error).message}`);
      pipe.close();
      process.exit(EXIT_SFU);
    }
  }

  const res = await pipe.waitExit();
  process.exit(res.code);
}

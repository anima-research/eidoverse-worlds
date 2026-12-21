import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { totalmem } from "node:os";
import { envNumber } from "./limits.ts";
import { envName } from "../shared/shims.js";

export const PORT = envNumber("PORT", 8940, (n) => Number.isInteger(n) && n >= 0 && n <= 65535);
export const HOST = process.env.HOST ?? "0.0.0.0";
export const JOIN_TOKEN = process.env.JOIN_TOKEN ?? "";
export const RENDERER_TOKEN = process.env.RENDERER_TOKEN ?? "";
export const UPLOAD_CAP = envNumber("UPLOAD_CAP_MB", 100, (n) => n >= 0) * 1_000_000;
export const IMAGE_CAP = envNumber("IMAGE_CAP_MB", 32, (n) => n >= 0) * 1_000_000;
export const RECORD = process.env.RECORD_FRAMES === "1";
export const SKIP_OPT_SWEEP = process.env.SKIP_OPT_SWEEP === "1";
export const TRUST_NAMES = process.env.TRUST_NAMES === "1";
/** The tightest cgroup v2 memory.max over this process's own cgroup and its parents, or 0 for none. A systemd unit's
 *  MemoryMax= is its own cgroup's file, not the root's; in a container's cgroup namespace the root is the container's. */
export function cgroupMemoryMax(read: (path: string) => string = (path) => readFileSync(path, "utf8")): number {
  let own = "", tightest = 0;
  try { own = /^0::(\/.*)$/m.exec(read("/proc/self/cgroup"))?.[1] ?? ""; } catch { /* no cgroup v2 */ }
  for (let at = own; ; at = at.slice(0, at.lastIndexOf("/"))) {
    try { const m = Number(read(`/sys/fs/cgroup${at === "/" ? "" : at}/memory.max`).trim()); if (m > 0 && (!tightest || m < tightest)) tightest = m; } catch { /* none at this level */ }
    if (at === "" || at === "/") return tightest;
  }
}
function usableMemory(): number {
  const m = cgroupMemoryMax();
  return m > 0 ? Math.min(m, totalmem()) : totalmem();
}
export const OPT_MEM_BUDGET_MB = envNumber("OPT_MEM_BUDGET_MB", Math.floor(usableMemory() / 2_000_000), (n) => n >= 0);
export const OPT_COST_FACTOR = envNumber("OPT_COST_FACTOR", 48, (n) => n > 0);
/** How long the pump waits on one optimize child before killing it (0 = never); read per child. */
export const optChildTimeoutMs = () => envNumber("OPT_CHILD_TIMEOUT_MS", 1_800_000);
/** After that timeout closes a child's pipe, how long it has to end its encoder and exit before SIGKILL, in ms (0 = SIGKILL at
 *  once); read per child. */
export const optStopGraceMs = () => envNumber("OPT_STOP_GRACE_MS", 3000);
// How long the screenshot broker (screenshots.ts) waits for a renderer's frame before GET /screenshot answers 504, in s. A software
// renderer can need 10-20. At most 225 (Bun.serve's idleTimeout cap less a roamer's journey); deploy/nginx-show.conf gives /screenshot 300 s.
export const SCREENSHOT_TIMEOUT_MS = envNumber(envName("SCREENSHOT_TIMEOUT_SEC"), 12, (n) => n > 0 && n <= 225) * 1000;
export const SCREENSHOT_SWEEP_GRACE_MS = envNumber(envName("SCREENSHOT_SWEEP_GRACE_SEC"), 30, (n) => n >= 0 && n <= 600) * 1000;
export const SCREENSHOT_SWEEP_EVERY_MS = envNumber(envName("SCREENSHOT_SWEEP_EVERY_SEC"), 15, (n) => n >= 1 && n <= 3600) * 1000;
/** Env-driven host inference budget overrides (`server/inference-budget.ts`). */
export const INFERENCE_BUDGET_CONFIG = {
  gpu: process.env.INFERENCE_GPU !== "0" && process.env.INFERENCE_GPU !== "false",
  allowSoftwareStream: process.env.INFERENCE_ALLOW_SOFTWARE_STREAM === "1" || process.env.INFERENCE_ALLOW_SOFTWARE_STREAM === "true",
  frameBudgetMsPerSec: envNumber("INFERENCE_FRAME_BUDGET_MS_PER_SEC", 600, (n) => n >= 50 && n <= 10_000),
  maxWidth: envNumber("INFERENCE_MAX_WIDTH", 1920, (n) => Number.isInteger(n) && n >= 64 && n <= 3840),
  maxHeight: envNumber("INFERENCE_MAX_HEIGHT", 1080, (n) => Number.isInteger(n) && n >= 64 && n <= 3840),
  maxStreamFps: envNumber("INFERENCE_MAX_STREAM_FPS", 5, (n) => n >= 0.1 && n <= 15),
  maxActiveStreams: envNumber("INFERENCE_MAX_ACTIVE_STREAMS", 4, (n) => Number.isInteger(n) && n >= 0 && n <= 64),
  minPerWakeCoalesceMs: envNumber("INFERENCE_MIN_PER_WAKE_COALESCE_MS", 500, (n) => n >= 0 && n <= 60_000),
};
export const ROOT = resolve(import.meta.dir, "..");
export const WORLDS_DIR = resolve(process.env.WORLDS_DIR ?? join(ROOT, "worlds"));
export const BACKUPS_DIR = resolve(process.env.BACKUPS_DIR || join(WORLDS_DIR, "..", "backups"));
export const LIBRARY_DIR = resolve(process.env.EIDOVERSE_DIR ?? join(ROOT, "..", "eidoverse-video"));
export const OPT_DIR = resolve(process.env.OPT_DIR ?? join(ROOT, "assets", "opt"));
export const PATCH_DIR = resolve(process.env.PATCH_DIR ?? join(ROOT, "patched"));
export const STORE_MIN = join(OPT_DIR, "store-min");
export const LADDER = [PATCH_DIR, OPT_DIR, LIBRARY_DIR];

/** Create the server's writable directories (called at server boot, not on import, so read-only tools like `seat-accept list` never touch disk). */
export function ensureServerDirs() {
  try { mkdirSync(OPT_DIR, { recursive: true }); } catch { }
  mkdirSync(WORLDS_DIR, { recursive: true });
}

/** The fold cache (server/statecache.ts) is rewritten every this many entries; 0 = off. */
export const STATE_CACHE_EVERY = envNumber("STATE_CACHE_EVERY", 1000, (n) => n >= 0);
/** A sim checkpoint once this many entries follow the last (authority checkpointSim, which waits for the sim to rest): a boot replays about this many; 0 = only after launches (cost: simckpt-check PC9). */
export const SIM_CHECKPOINT_EVERY = envNumber("SIM_CHECKPOINT_EVERY", 1000, (n) => n >= 0);
/** One person's acts per window, logged entries (Matrix rc_message's shape; shared/protocol/authority/gate.js rateCheck). */
export const ACT_RATE = envNumber("ACT_RATE", 600, (n) => n > 0);
/** One person's says per window, counted apart from acts so chat and building can't starve each other. */
export const SAY_RATE = envNumber("SAY_RATE", 20, (n) => n > 0);
const RATE_WINDOW_SEC = envNumber("RATE_WINDOW_SEC", 10, (n) => n > 0);
const RATE_KIB = envNumber("RATE_KIB", 2048, (n) => n > 0);
const ANON_RATE_KIB = envNumber("ANON_RATE_KIB", 32, (n) => n > 0);
export const RATE_POLICY = { n: ACT_RATE, says: SAY_RATE, ms: RATE_WINDOW_SEC * 1000, bytes: RATE_KIB * 1024, anonBytes: ANON_RATE_KIB * 1024 };
/** The largest world a fork copies, by its state as JSON (server/worldlog.ts forkWorld); a bigger one is refused before
 *  anything is copied. A fork isn't charged to the forker's live rate, so this is what bounds it. */
export const FORK_MAX_BYTES = envNumber("FORK_MAX_MB", 32, (n) => n > 0) * 1_000_000;
/** All messages per client per second: 15 Hz of pose plus verbs plus slack; a token bucket with two seconds of burst (server/msgrate.ts). */
export const MSG_RATE = envNumber("MSG_RATE", 60, (n) => n >= 1);
/** Joins one connection may make: JOIN_BURST at once, then JOIN_RATE a second (travel is a join; a person changes world
 *  far less often, and each join serializes the whole world for its sender). A re-join to the world the connection is in
 *  (an avatar change, a replica's resync) is held past it, never refused (server.ts holdRejoin). JOIN_RATE=0: no limit. */
export const JOIN_RATE = envNumber("JOIN_RATE", 1, (n) => n >= 0);
export const JOIN_BURST = envNumber("JOIN_BURST", 5, (n) => Number.isInteger(n) && n >= 1);
/** Open websockets one address may hold (an IPv6 /64 is one address): 512, room for a venue or a campus behind one NAT,
 *  each person with aux legs (a socket flood from one address still stops there). The box's own loopback (its renderers,
 *  its agent door) is not counted. 0: no limit. */
export const WS_PER_ADDRESS = envNumber("WS_PER_ADDRESS", 512, (n) => Number.isInteger(n) && n >= 0);

export const FRAME_MS = 66;
// Bytes of unsent backlog before frames to a client are dropped. Keep tight: proxy and kernel buffers absorb a lot before
// Bun's bufferedAmount rises. 32 KB ≈ half a second of frames.
export const FRAME_SKIP_BUFFERED = 32_000;
/** Silence window before the authority marks a participant connection stalled (#530). At half this window the server
 *  probes with `{ type: "ping" }` so healthy background tabs (Chrome's 60 s timer throttle) wake via `ws.onmessage`
 *  and reply `{ type: "pong" }`, while frozen tabs and half-open sockets go stalled well before Bun's 120 s idle drop.
 *  0 disables stall detection. */
export const PRESENCE_STALL_MS = envNumber("PRESENCE_STALL_MS", 30_000, (n) => n >= 0);

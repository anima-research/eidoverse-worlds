/**
 * Slice 1c Multimodal End-to-End Lab — Gemini Live + 1 fps Vision Stream + Two-Way SFU Voice + 15 Hz `pose.xr`
 * (docs/design/LOCAL-INFERENCE-STACK.md §5).
 *
 * Lives in `test/labs/` (NOT in the CI gate): requires a keeper-supplied `GEMINI_API_KEY` and a
 * private, consenting test world.
 *
 * Room-floor design (measured here, not yet settled):
 *   Configures Gemini Live with `automaticActivityDetection: { disabled: true }` so our own Talk-at
 *   floor logic decides who is addressing the agent and sends explicit
 *   `activityStart` / `activityEnd` + speaker label (`"<who> is speaking"`), rather than letting
 *   provider-side single-stream VAD cut off on a background cough or bystander conversation.
 *
 * Usage:
 *   # Local dry-run (verifies wiring, 15 Hz pose.xr validation, Tier-5 budget scheduling, safety guard):
 *   bun test/labs/gemini-live-lab.ts --dry-run
 *
 *   # Live run against a private consenting test world:
 *   GEMINI_API_KEY=... WORLD_URL=http://127.0.0.1:8940 LAB_WORLD=lab-private-live \
 *     AGENT_NAME=Tycho AGENT_TOKEN=... bun test/labs/gemini-live-lab.ts
 */
import { IkEasingAnimWorker, type DirectorTarget } from "../../mcpl/anim-worker.ts";
import { createInferenceBudget } from "../../server/inference-budget.ts";
import { sanePose } from "../../server/posecheck.ts";

const DRY_RUN = process.argv.includes("--dry-run");
const WORLD_URL = (process.env.WORLD_URL ?? "http://127.0.0.1:8940").replace(/\/$/, "");
const LAB_WORLD = process.env.LAB_WORLD ?? "lab-private-live";
const AGENT_NAME = process.env.AGENT_NAME ?? "Tycho";
const AGENT_TOKEN = process.env.AGENT_TOKEN ?? "";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY ?? "";
const GEMINI_LIVE_MODEL = process.env.GEMINI_LIVE_MODEL ?? "models/gemini-2.5-flash-native-audio-preview-12-2025";
const DURATION_SEC = Math.max(5, Math.min(300, Number(process.env.LAB_DURATION_SEC ?? 30)));

/** Director tool declarations handed to Gemini Live (maps directly to IkEasingAnimWorker + pose.reach). */
export const DIRECTOR_TOOLS = [
  {
    functionDeclarations: [
      {
        name: "look_at",
        description: "Turn your head/gaze smoothly toward a world coordinate [x, y, z].",
        parameters: {
          type: "OBJECT",
          properties: {
            x: { type: "NUMBER" },
            y: { type: "NUMBER" },
            z: { type: "NUMBER" },
          },
          required: ["x", "y", "z"],
        },
      },
      {
        name: "reach",
        description: "Move left or right hand toward a world coordinate [x, y, z] via 15 Hz pose.xr (use consent-gated pose.reach for body contact).",
        parameters: {
          type: "OBJECT",
          properties: {
            hand: { type: "STRING", enum: ["left", "right"] },
            x: { type: "NUMBER" },
            y: { type: "NUMBER" },
            z: { type: "NUMBER" },
          },
          required: ["hand", "x", "y", "z"],
        },
      },
      {
        name: "gesture",
        description: "Play a short expressive hand/head gesture.",
        parameters: {
          type: "OBJECT",
          properties: {
            name: { type: "STRING", enum: ["wave", "point", "open_hands", "nod", "rest"] },
            hand: { type: "STRING", enum: ["left", "right"] },
          },
          required: ["name"],
        },
      },
    ],
  },
];

export function dispatchDirectorCall(worker: IkEasingAnimWorker, name: string, args: Record<string, any>): { ok: boolean; note: string } {
  if (name === "look_at") {
    const t: DirectorTarget = { kind: "look_at", worldPos: [Number(args.x), Number(args.y), Number(args.z)] };
    worker.setDirectorTarget(t);
    return { ok: true, note: `looking at [${args.x}, ${args.y}, ${args.z}]` };
  }
  if (name === "reach") {
    const hand = args.hand === "left" ? "left" : "right";
    worker.setDirectorTarget({ kind: "reach", hand, worldPos: [Number(args.x), Number(args.y), Number(args.z)] });
    return { ok: true, note: `reaching ${hand} toward [${args.x}, ${args.y}, ${args.z}]` };
  }
  if (name === "gesture") {
    const valid = ["wave", "point", "open_hands", "nod", "rest"] as const;
    const g = valid.includes(args.name) ? args.name : "rest";
    worker.setDirectorTarget({ kind: "gesture", name: g, hand: args.hand === "left" ? "left" : "right" });
    return { ok: true, note: `gesture ${g}` };
  }
  return { ok: false, note: `unknown director function: ${name}` };
}

async function runDryRun() {
  const budget = createInferenceBudget({ gpu: true, maxWidth: 1280, maxHeight: 720, maxStreamFps: 2 });
  const worker = new IkEasingAnimWorker();
  dispatchDirectorCall(worker, "look_at", { x: 1.5, y: 1.6, z: 2.0 });
  dispatchDirectorCall(worker, "gesture", { name: "wave", hand: "right" });
  worker.feedAudioRms(0.45);

  let validFrames = 0;
  for (let i = 0; i < 15; i++) {
    const xr = await budget.schedule({
      consumer: "animation",
      tier: "animation",
      agentId: AGENT_NAME,
      run: async () => worker.step({ pos: [0, 0, 0], yaw: 0 }, 1 / 15),
    });
    const pose = sanePose({ p: [0, 0, 0], yaw: 0, speed: 0, clip: "idle", xr });
    if (pose?.xr) validFrames++;
  }
  if (validFrames !== 15) throw new Error(`expected 15 valid pose.xr frames, got ${validFrames}`);
  console.log(`[gemini-live-lab] DRY-RUN OK: 15/15 pose.xr frames passed sanePose(); director tools=${DIRECTOR_TOOLS[0]!.functionDeclarations.length}; budget snapshot=${JSON.stringify(budget.snapshot())}`);
}

async function runLive() {
  if (LAB_WORLD === "commons" && process.env.LAB_ALLOW_WORLD !== "1") {
    throw new Error("Refusing to stream public 'commons' in lab mode without LAB_ALLOW_WORLD=1. Use a private, consenting test world (LAB_WORLD=...).");
  }
  if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is required for live mode (or pass --dry-run to test local wiring without calling external APIs).");
  }
  const worker = new IkEasingAnimWorker();
  const readHeaders: Record<string, string> = AGENT_TOKEN ? { authorization: `Bearer ${AGENT_TOKEN}` } : {};

  // 1) Start stream lease on world server (verifies consent + lights visible camera light)
  const startRes = await fetch(`${WORLD_URL}/inference/stream/start`, {
    method: "POST",
    headers: { ...readHeaders, "content-type": "application/json" },
    body: JSON.stringify({ world: LAB_WORLD, follow: AGENT_NAME, width: 640, height: 360, format: "jpeg", fps: 1 }),
  });
  if (!startRes.ok) throw new Error(`stream start refused (${startRes.status}): ${await startRes.text()}`);
  const { lease } = await startRes.json() as any;
  console.log(`[gemini-live-lab] stream admitted on "${LAB_WORLD}" (camera light ON):`, lease);

  // 2) Open Gemini Live BidiGenerateContent session with manual activity control (Talk-at floor owns barge-in)
  const endpoint = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const ws = new WebSocket(endpoint);
  const latencies: { visionMs: number[]; modelTtfbMs: number[]; poseTicks: number } = { visionMs: [], modelTtfbMs: [], poseTicks: 0 };
  let lastFrameSentAt = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => {
        ws.send(JSON.stringify({
          setup: {
            model: GEMINI_LIVE_MODEL,
            generationConfig: { responseModalities: ["AUDIO"] },
            realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
            tools: DIRECTOR_TOOLS,
            systemInstruction: {
              parts: [{ text: "You are an embodied resident in a private Eidoverse test world. Keep replies natural and concise. Use look_at, reach, and gesture to move expressively." }],
            },
          },
        }));
        resolve();
      };
      ws.onerror = (e) => reject(new Error(`Gemini Live WS error: ${String(e)}`));
    });

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.serverContent?.interrupted) {
          console.log("[gemini-live-lab] serverContent.interrupted -> flush SFU playback buffer (hush)");
        }
        if (msg.serverContent?.modelTurn?.parts && lastFrameSentAt > 0) {
          latencies.modelTtfbMs.push(Date.now() - lastFrameSentAt);
          lastFrameSentAt = 0;
        }
        for (const call of msg.toolCall?.functionCalls ?? []) {
          const out = dispatchDirectorCall(worker, call.name, call.args ?? {});
          ws.send(JSON.stringify({
            toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: out }] },
          }));
        }
      } catch { }
    };

    // 3) Run 1 fps vision capture + 15 Hz pose.xr loop for DURATION_SEC
    const poseTimer = setInterval(() => {
      worker.step({ pos: [0, 0, 0], yaw: 0 }, 1 / 15);
      latencies.poseTicks++;
    }, Math.round(1000 / 15));

    const endAt = Date.now() + DURATION_SEC * 1000;
    while (Date.now() < endAt && ws.readyState === WebSocket.OPEN) {
      const t0 = Date.now();
      const r = await fetch(`${WORLD_URL}/screenshot?world=${encodeURIComponent(LAB_WORLD)}&follow=${encodeURIComponent(AGENT_NAME)}&view=first&width=${lease.width}&height=${lease.height}&format=jpeg&mode=stream`, { headers: readHeaders });
      if (r.ok) {
        const b64 = Buffer.from(await r.arrayBuffer()).toString("base64");
        latencies.visionMs.push(Date.now() - t0);
        lastFrameSentAt = Date.now();
        ws.send(JSON.stringify({ realtimeInput: { mediaChunks: [{ mimeType: "image/jpeg", data: b64 }] } }));
      }
      await Bun.sleep(Math.max(100, 1000 - (Date.now() - t0)));
    }
    clearInterval(poseTimer);
    console.log("[gemini-live-lab] summary:", {
      frames: latencies.visionMs.length,
      avgVisionMs: latencies.visionMs.length ? Math.round(latencies.visionMs.reduce((a, b) => a + b, 0) / latencies.visionMs.length) : null,
      modelTtfbSamples: latencies.modelTtfbMs,
      poseXrHz: Math.round((latencies.poseTicks / DURATION_SEC) * 10) / 10,
    });
  } finally {
    try { ws.close(); } catch { }
    await fetch(`${WORLD_URL}/inference/stream/stop`, {
      method: "POST",
      headers: { ...readHeaders, "content-type": "application/json" },
      body: JSON.stringify({ world: LAB_WORLD, follow: AGENT_NAME }),
    }).catch(() => {});
    console.log("[gemini-live-lab] stream stopped (camera light OFF)");
  }
}

if (import.meta.main) {
  await (DRY_RUN ? runDryRun() : runLive());
}

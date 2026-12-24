import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { atomicWrite } from "./fs-util.ts";
import { nextIncarnation } from "./relay-decision.ts";

/** Which voice transport is live.
 *  - "sfu": our in-process SFU (no external service, so the flag alone enables it).
 *  - "off" (the default): NO VOICE AT ALL — text/presence/builds live, every voice control present and inert. It names
 *    no fallback: there is no P2P mesh behind it. */
export const voiceTransport = (): "sfu" | "off" =>
  process.env.VOICE_TRANSPORT === "sfu" ? "sfu" : "off";

export const relayEnabled = () => voiceTransport() !== "off";

let incarnation = nextIncarnation(null, crypto.randomUUID().slice(0, 8));

export function bootIncarnation(dir: string): string {
  const file = join(dir, "relay-incarnation");
  const prev = existsSync(file) ? readFileSync(file, "utf8").trim() : null;
  incarnation = nextIncarnation(prev, crypto.randomUUID().slice(0, 8));
  atomicWrite(file, incarnation, { durable: true });
  return incarnation;
}

export const currentIncarnation = () => incarnation;

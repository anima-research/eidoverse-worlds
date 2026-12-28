import { CHAT, EIDO, tags, senderFacet } from "./declaration.ts";
import { graphemes, words } from "../shared/text.js";
import { nameShown } from "../shared/protocol/names.js";

/** What somebody said, as an agent reads it anywhere: `Ann: «nice lamp»`. The name and whatever stands outside «…» is the
 *  server's; inside is Ann's. All of it, unless `max` (look, an overview) cuts a long one: then the line names the call that
 *  reads all of it, when its number is known. `tag` goes after the name; `indent` is where the line stands. */
export function saidLine(who: string, text: unknown, seq?: number | null, { tag = "", indent = "", max = Infinity } = {}): string {
  const s = String(text ?? ""), n = graphemes(s);
  const cut = n > max ? ` (the first ${max} of ${n} characters${typeof seq === "number" && seq >= 0 ? `; catch_up {seq: ${seq}} reads it all` : ""})` : "";
  return `${indent}${nameShown(who)}${tag}: ${words(s, { max, lines: true, indent })}${cut}`;
}

export type WirePing = {
  ts: number;
  kind: "mention" | "approach" | "depart" | "reach" | "touch";
  who: string;
  text?: string;
  /** a mention's number in the log */
  seq?: number | null;
};

/** One pending_pings line. Every kind renders as ITSELF; depart, reach and touch carry the agent's own wording
 *  (only the agent knows who moved; see stepApproach's anchor). */
export function pingLine(p: WirePing): string {
  switch (p.kind) {
    case "mention": return `@ ${saidLine(p.who, p.text, p.seq)}`;
    case "approach": return `≈ ${nameShown(p.who)} walked up to you`;
    case "depart": return `≈ ${nameShown(p.who)} ${p.text ?? "is no longer nearby"}`;
    default: return `≈ ${nameShown(p.who)} ${p.text}`;
  }
}

/** The channel frame for a ping, or null for kinds that reach the channel as events (a mention rides its say).
 *   - approach / reach / touch: directed at this body but not speech: `chat:addressed` + `mentioned`.
 *   - depart: AMBIENT, not `mentioned` (being left isn't being addressed), and `chat:system` so the agent's plain
 *     speech never follows it.
 *  `declares` (PROTOCOL §6a rule 3): the sender's declared word or null, carried as data; a declared AI also gets
 *  §16.2's sender facet (declaration.ts senderFacet). */
export function pingDelivery(p: WirePing, declares: string | null):
  { text: string; tags: string[]; mentioned?: true; declares?: string } | null {
  const d = typeof declares === "string" && declares ? { declares } : {};
  const from = senderFacet(declares);
  switch (p.kind) {
    case "approach":
      return { text: `* ${nameShown(p.who)} walked up to you`, tags: tags(CHAT.addressed, EIDO.approach, from), mentioned: true, ...d };
    case "depart":
      return { text: `* ${nameShown(p.who)} ${p.text ?? "is no longer nearby"}`, tags: tags(CHAT.ambient, CHAT.system, EIDO.depart, from), ...d };
    case "reach":
    case "touch":
      return { text: `* ${nameShown(p.who)} ${p.text}`, tags: tags(CHAT.addressed, p.kind === "touch" ? EIDO.touch : EIDO.reach, from), mentioned: true, ...d };
    default:
      return null;
  }
}

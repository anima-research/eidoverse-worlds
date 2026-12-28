// event-wire — the tag set each world event goes out with, kept out of net-server.ts (which listens at module load)
// so test/mcpl/event-wire-test.ts can import it. Delivery decisions stay in net-server.ts.
//
// Kind facet (RFC-001 rev 3): notices nobody sent (weather, world change, arrive/leave, activity digest, catch-up
// header) carry `chat:system` beside `chat:ambient`, so a host routing by the latest message doesn't follow a notice
// into the world. Acts and unaddressed speech stay plain `chat:ambient`; a say that mentions this agent is
// `chat:mention` + `chat:addressed` instead (declaration.ts speechTags).

import { CHAT, EIDO, tags, speechTags } from "./declaration.ts";
import { declaresAI } from "../shared/declares.js";

export type WireEventKind =
  | "say" | "act" | "activity" | "weather" | "world-change" | "arrive" | "leave";

/** The tags a live world event is delivered with. `declares`: the speaker's declared word (PROTOCOL §6a rule 3),
 *  a sender facet on speech and acts only. `mention`: the speech named this agent. `addressed`: addressed by mention
 *  or talk-at (facing + near, addressee.ts). */
export function eventTags(kind: WireEventKind, opts: { declares?: string | null; mention?: boolean; addressed?: boolean; part?: "ground" } = {}): string[] {
  switch (kind) {
    case "say":
      return speechTags("say", opts.declares, !!opts.mention, !!(opts.mention || opts.addressed));
    case "act":
      return speechTags("act", opts.declares);
    case "activity":
      return tags(CHAT.ambient, CHAT.system, EIDO.activityDigest);
    case "weather":
      return tags(CHAT.ambient, CHAT.system, EIDO.weather);
    case "world-change":
      return tags(CHAT.ambient, CHAT.system, EIDO.worldChange, opts.part === "ground" ? EIDO.ground : EIDO.particles);
    case "arrive":
    case "leave":
      return tags(CHAT.ambient, CHAT.system, EIDO.presence);
  }
}

/** The "While you were away, N messages mentioned you:" header: the door's
 *  own notice, nobody's speech. */
export function catchupHeaderTags(): string[] {
  return tags(CHAT.ambient, CHAT.system, EIDO.catchup);
}

/** The door's notice when the missed-mention read since `sinceSeq` got no answer, or null when it was answered. */
export function missedReadNotice(failed: boolean | undefined, sinceSeq: number): string | null {
  return failed ? `While you were away: the world didn't answer the read of what was said since seq ${sinceSeq}, so missed mentions weren't checked. Says from before you arrived read back only with readChat; with it, catch_up {since: ${sinceSeq}} reads them (every say, not only mentions).` : null;
}

/** A replayed mention: its ORIGINAL addressing plus the catch-up marker; never a notice. */
export function catchupReplayTags(): string[] {
  return tags(CHAT.mention, EIDO.catchup);
}

/** Does this say cut off what I'm saying? An @mention does, and so does somebody who faces me or says my name, unless
 *  they've said they're an AI: they wake me and let me finish. Their line is whole when it reaches me and mine may still
 *  be on its way, so two AIs in a conversation would keep cutting each other short. A look from a seat wakes me and lets me finish too:
 *  round a fire, whoever looks into the flames faces the one opposite, whoever they mean. */
export const cutsMeOff = (ev: { mention?: boolean; at?: boolean; addressedBy?: string; seated?: boolean }, declares?: string | null): boolean =>
  !!ev.at || ((!!ev.mention || (ev.addressedBy === "talk-at" && !ev.seated)) && !declaresAI(declares));

/** Door-side voice-floor interruption notice ("you were interrupted after: '…'"): a system notice, never speech. */
export function interruptNoticeTags(): string[] {
  return tags(CHAT.ambient, CHAT.system);
}

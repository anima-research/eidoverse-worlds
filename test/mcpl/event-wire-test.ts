// event-wire-test — the tag set each world event goes out with, held to the
// kind facet (MCPL RFC-001 rev 3): a notice nobody sent carries chat:system
// beside chat:ambient, so a host never puts an agent's plain speech in the
// world because a forecast line arrived there last; speech never does.
//
// Run: bun test/mcpl/event-wire-test.ts

const { eventTags, catchupHeaderTags, catchupReplayTags, missedReadNotice } = await import("../../mcpl/event-wire.ts");
const { CHAT, EIDO } = await import("../../mcpl/declaration.ts");

let pass = 0, fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
const has = (t: string[], tag: string) => t.includes(tag);
const show = (t: string[]) => JSON.stringify(t);

// ---------------------------------------------------------------- notices: nobody spoke
for (const [kind, own] of [
  ["weather", EIDO.weather],
  ["world-change", EIDO.worldChange],
  ["arrive", EIDO.presence],
  ["leave", EIDO.presence],
  ["activity", EIDO.activityDigest],
] as const) {
  const t = eventTags(kind);
  check(`${kind} is a chat:system notice`, has(t, CHAT.system), show(t));
  check(`${kind} keeps chat:ambient, so ambient wake rules still match`, has(t, CHAT.ambient), show(t));
  check(`${kind} carries its own tag`, has(t, own), show(t));
  check(`${kind} is not addressed`, !has(t, CHAT.addressed), show(t));
}
check("world-change also names the emitter", has(eventTags("world-change"), EIDO.particles));
// a notice carries no sender facet; the declaration rides as metadata (§6a rule 3)
check("an arrival is the world's notice, with no sender facet",
  !has(eventTags("arrive"), CHAT.fromAgent));

{
  const h = catchupHeaderTags();
  check("the catch-up header is a notice", has(h, CHAT.system) && has(h, CHAT.ambient) && has(h, EIDO.catchup), show(h));
  const r = catchupReplayTags();
  check("a replayed mention keeps its addressing and is NOT a notice",
    has(r, CHAT.mention) && has(r, CHAT.addressed) && has(r, EIDO.catchup) && !has(r, CHAT.system), show(r));
}

// ---------------------------------------------------------------- people: someone did something
{
  const t = eventTags("act");
  check("act is ambient", has(t, CHAT.ambient), show(t));
  check("act is not a notice: someone did it", !has(t, CHAT.system), show(t));
}
{
  const overheard = eventTags("say");
  check("overheard speech is ambient, not a notice", has(overheard, CHAT.ambient) && !has(overheard, CHAT.system), show(overheard));
  const named = eventTags("say", { declares: "agent", mention: true });
  check("speech that names you is addressed, neither ambient nor a notice",
    has(named, CHAT.mention) && has(named, CHAT.addressed) && !has(named, CHAT.ambient) && !has(named, CHAT.system), show(named));
  check("...and says an AI spoke it", has(named, CHAT.fromAgent), show(named));
  check("a declared word that isn't an AI's is no kind", !has(eventTags("say", { declares: "bot" }), CHAT.fromAgent));
}

// ---------------------------------------------------------------- the ground reshaped near a body (mcpl/ground-words.ts)
{
  const { groundChange, groundLine } = await import("../../mcpl/ground-words.ts");
  const t = eventTags("world-change", { part: "ground" });
  check("a world-change that is the ground carries eidoverse:ground beside eidoverse:world-change, and not the emitter's tag",
    has(t, EIDO.worldChange) && has(t, EIDO.ground) && !has(t, EIDO.particles) && has(t, CHAT.ambient) && has(t, CHAT.system) && !has(eventTags("world-change"), EIDO.ground), show(t));
  const level = () => new Array(1024).fill(0);
  const bag = { kind: "noise", seed: 1, amplitude: 0 }, me = { x: 0, z: 0 };
  // tile 128-128 starts at the world's centre: its sample k is at x = 0.5 (k % 32), z = 0.5 floor(k / 32)
  const up = level(); up[12 * 32 + 12] = 500; up[12 * 32 + 13] = 300;   // round (6, 6)
  const v0 = { terrain: bag, terrainFeatures: {}, terrainTiles: {} }, v1 = { ...v0, terrainTiles: { "128-128": up } };
  const c1 = groundChange(v0, v1)!;
  check("a stroke is read as where the ground moved and by how much", JSON.stringify(c1.sculpt) === JSON.stringify({ box: [6, 6, 6.5, 6], up: 500, down: 0 }) && !c1.terrain && !c1.features.length, JSON.stringify(c1));
  check("nothing changed reads as nothing", groundChange(v1, { ...v1 }) === null && groundChange(v0, { ...v0, terrainTiles: {} }) === null);
  const l1 = groundLine("Mica", c1, me, 30);
  check("a raise near a body: who, how far and which way from it, how much, how wide", l1 === "Mica raised the ground 8 m southeast of you by up to 0.50 m, across about 1 m.", String(l1));
  check("…beyond the body's radius it says nothing", groundLine("Mica", c1, me, 5) === null);
  const down = level(); down[0] = -400; down[1] = -200; down[32] = -100;
  const c2 = groundChange(v0, { ...v0, terrainTiles: { "128-128": down } })!;
  check("a lower under the body says under you, and how far its own ground moved", groundLine("Mica", c2, me, 30, -0.4) === "Mica lowered the ground under you by up to 0.40 m, across about 1 m; where you stand it is 0.40 m lower now.", String(groundLine("Mica", c2, me, 30, -0.4)));
  const both = level(); both[12 * 32 + 12] = 300; both[12 * 32 + 14] = -200;
  check("a stroke that raised and lowered is a reshape, both ways said", /^Mica reshaped the ground 8 m southeast of you \(up to 0\.30 m up and 0\.20 m down\), across about 2 m\.$/.test(groundLine("Mica", groundChange(v0, { ...v0, terrainTiles: { "128-128": both } })!, me, 30) ?? ""), String(groundLine("Mica", groundChange(v0, { ...v0, terrainTiles: { "128-128": both } })!, me, 30)));
  const hill = { type: "hill", x: -12, z: 0, radius: 6, height: 2 }, f1 = { ...v0, terrainFeatures: { cove: hill } };
  check("a named feature added: what it is, where, its name and size", groundLine("Sol", groundChange(v0, f1)!, me, 30) === 'Sol added a hill to the ground 12 m west of you: "cove", 6 m in radius, 2 m high.', String(groundLine("Sol", groundChange(v0, f1)!, me, 30)));
  check("…changed, and taken out", groundLine("Sol", groundChange(f1, { ...v0, terrainFeatures: { cove: { ...hill, height: -1 } } })!, me, 30) === 'Sol changed the pit "cove" in the ground, 12 m west of you: now 6 m in radius, 1 m deep.'
    && groundLine("Sol", groundChange(f1, v0)!, me, 30) === 'Sol took the hill "cove" out of the ground, 12 m west of you.', String(groundLine("Sol", groundChange(f1, v0)!, me, 30)));
  check("a feature whose reach ends short of the body's radius says nothing, one that reaches into it speaks", groundLine("Sol", groundChange(v0, { ...v0, terrainFeatures: { far: { ...hill, x: -60 } } })!, me, 30) === null
    && groundLine("Sol", groundChange(v0, { ...v0, terrainFeatures: { far: { ...hill, x: -35 } } })!, me, 30) !== null);
  check("the terrain itself changed, was removed, was made: said wherever the body stands", groundLine("Ann", groundChange(v0, { ...v0, terrain: { ...bag, amplitude: 4 } })!, me, 1, 1.25) === "Ann changed this world's terrain: the whole ground may have moved; where you stand it is 1.25 m higher now."
    && groundLine("Ann", groundChange(v0, { ...v0, terrain: null })!, me, 1) === "Ann removed this world's terrain: the ground is level now."
    && groundLine("Ann", groundChange({ ...v0, terrain: null }, v0)!, me, 1) === "Ann gave this world a terrain: the ground is no longer the level floor.");
  check("ground that moved under the body from a change centred out of its radius is still said", /^Sol reshaped the ground, and where you stand it is 0\.10 m higher now\.$/.test(groundLine("Sol", groundChange(v0, { ...v0, terrainFeatures: { far: { ...hill, x: -60 } } })!, me, 30, 0.1) ?? ""));
}

// ---------------------------------------------------------------- the door uses this table, not its own copy
{
  const door = await Bun.file(new URL("../../mcpl/net-server.ts", import.meta.url)).text();
  check("net-server.ts takes every event's tags from event-wire.ts", /from "\.\/event-wire\.ts"/.test(door)
    && ["eventTags(", "catchupHeaderTags(", "catchupReplayTags(", "interruptNoticeTags("].every((f) => door.includes(f)));
  check("...and builds none inline", !/\btags\(CHAT\.|speechTags\(/.test(door));
}

// ---------------------------------------------------------------- #296: a missed-mention read with no answer is said
{
  const said = missedReadNotice(true, 5000) ?? "";
  check("a missed-mention read with no answer: the door says mentions weren't checked, and how catch_up reads them",
    /didn't answer/.test(said) && /weren't checked/.test(said) && /seq 5000/.test(said) && /catch_up \{since: 5000\}/.test(said) && /readChat/.test(said), said);
  check("(control) an answered read, even an empty one, has no notice", missedReadNotice(false, 5000) === null && missedReadNotice(undefined, 5000) === null);
  const door = await Bun.file(new URL("../../mcpl/net-server.ts", import.meta.url)).text();
  // comment lines and the prelude's close check (prelude-close-test, G2-059) may sit between the read and the notice
  check("(source) ...and net-server.ts hands missedSince's failed to it and delivers what it returns",
    /const \{ said, failed \} = await this\.agent\.missedSince\(sinceSeq\);\s*\n(?:\s*\/\/.*\n|\s*if \(this\.conn\.isClosed\) (?:return;|\{ console\.log\([^\n]*\); return; \})\s*\n)*\s*const notice = missedReadNotice\(failed, sinceSeq\);\s*\n\s*if \(notice\) this\.deliver\(notice,/.test(door));
}

// ---------------------------------------------------------------- talk-at addressee + door-side barge-in stop
{
  const { judgeAddressee, isAddressableSpeech } = await import("../../mcpl/addressee.ts");
  const { StreamRelay, quoteHeard } = await import("../../mcpl/stream-relay.ts");
  const { interruptNoticeTags, cutsMeOff } = await import("../../mcpl/event-wire.ts");
  const { qFromYaw } = await import("../../shared/rot.js");

  const talkTags = eventTags("say", { addressed: true });
  check("talk-at speech is chat:addressed without falsely adding chat:mention or chat:ambient",
    has(talkTags, CHAT.addressed) && !has(talkTags, CHAT.mention) && !has(talkTags, CHAT.ambient) && !has(talkTags, CHAT.system), show(talkTags));
  const intTags = interruptNoticeTags();
  check("interruption notice carries chat:ambient + chat:system", has(intTags, CHAT.ambient) && has(intTags, CHAT.system), show(intTags));

  check("facing you or saying your bare name, somebody cuts you off unless they've said they're an AI; an @mention does whoever says it; a look from a seat never does",
    cutsMeOff({ addressedBy: "talk-at" }) && cutsMeOff({ addressedBy: "talk-at" }, "human") && cutsMeOff({ mention: true }) && cutsMeOff({ mention: true }, "human")
    && ["agent", "ai"].every((w) => !cutsMeOff({ addressedBy: "talk-at" }, w) && !cutsMeOff({ mention: true }, w) && cutsMeOff({ mention: true, at: true }, w))
    && !cutsMeOff({ addressedBy: "wake-on-say" }) && !cutsMeOff({ addressedBy: "talk-at", seated: true }) && cutsMeOff({ mention: true, seated: true }));

  const sp = (yaw: number, pos: [number, number, number] = [0, 0, 0]) => ({ id: "Rab", pos, yaw });
  const ag = (id: string, pos: [number, number, number]) => ({ id, pos, yaw: 0 });

  // 1) Facing + near wakes (yaw and q)
  const dNear = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2.5]), others: [], text: "Hey, can you hear me?" });
  const dQuat = judgeAddressee({
    speakerId: "Rab",
    speaker: { id: "Rab", pos: [0, 0, 0], q: qFromYaw(Math.PI / 2) as [number, number, number, number] },
    self: ag("Tycho", [2.5, 0, 0]),
    others: [],
    text: "Over here!",
  });
  check("talk-at: facing + near within 4 m wakes agent (both yaw and q)",
    dNear.addressed && dNear.by === "talk-at" && dQuat.addressed && dQuat.by === "talk-at",
    JSON.stringify({ dNear, dQuat }));

  // 2) Facing away, out of range, different floor, seated/lying speaker (no yaw/q), or unresolved self never wakes
  const dAway = judgeAddressee({ speakerId: "Rab", speaker: sp(Math.PI), self: ag("Tycho", [0, 0, 2.5]), others: [], text: "Hey, can you hear me?" });
  const dFar = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 5.5]), others: [], text: "Hey, can you hear me?" });
  const dFloor = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 3.5, 2.0]), others: [], text: "Upstairs!" });
  const dNoFace = judgeAddressee({ speakerId: "Rab", speaker: { id: "Rab", pos: [0, 0, 0] }, self: ag("Tycho", [0, 0, 2.0]), others: [], text: "Seated speaker" });
  const dNoSelf = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: null, others: [], text: "Unresolved seat" });
  check("talk-at: facing away, beyond 4 m, different floor, seated/lying speaker, or unresolved self never wakes",
    !dAway.addressed && !dFar.addressed && !dFloor.addressed && !dNoFace.addressed && !dNoSelf.addressed,
    JSON.stringify({ dAway, dFar, dFloor, dNoFace, dNoSelf }));

  // 3) Cone competition (other agent AND human ahead beat off-angle agent), an AI speaker counts like anyone, talkAtEnabled=false
  const tychoPos = ag("Tycho", [0.1, 0, 2.5]);
  const hespPos = ag("Hesperus", [1.0, 0, 2.0]);
  const forTycho = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: tychoPos, others: [hespPos], text: "What do you think?" });
  const forHesp = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: hespPos, others: [tychoPos], text: "What do you think?" });
  const humanAhead = { id: "Alice", pos: [0, 0, 1.0] as [number, number, number], yaw: Math.PI };
  const vsHuman = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [2.0, 0, 2.8]), others: [humanAhead], text: "Did you see that?" });
  const agentToAgent = judgeAddressee({ speakerId: "Hesperus", speaker: ag("Hesperus", [0, 0, 0]), self: ag("Tycho", [0, 0, 2.0]), others: [], text: "Nice evening for it." });
  const talkAtOff = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2.0]), others: [], text: "Hey there", talkAtEnabled: false });
  const talkAtOffMention = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2.0]), others: [], text: "👍", explicitMention: true, talkAtEnabled: false });
  check("talk-at: closest-angle winner (incl. humans competing in cone), an AI facing an AI addresses them, and talkAtEnabled=false",
    forTycho.addressed && !forHesp.addressed && !vsHuman.addressed && agentToAgent.addressed && agentToAgent.by === "talk-at"
    && !talkAtOff.addressed && talkAtOffMention.addressed && talkAtOffMention.by === "mention",
    JSON.stringify({ forTycho, forHesp, vsHuman, agentToAgent, talkAtOff, talkAtOffMention }));

  // 4) Spoken self-echo suppression (room-mic guard) preserves typed repeats, short replies, quoted replies, and explicit mentions on emoji/punctuation
  const dEcho = judgeAddressee({
    speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2]), others: [],
    text: "the clouds look great tonight", spoken: true,
    recentOwnSays: [{ text: "The clouds look great tonight!", ts: 1000 }], now: 3000,
  });
  const dTypedRepeat = judgeAddressee({
    speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2]), others: [],
    text: "Meet at the lighthouse?", spoken: false,
    recentOwnSays: [{ text: "Meet at the lighthouse?", ts: 1000 }], now: 3000,
  });
  const dQuotePlusReply = judgeAddressee({
    speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2]), others: [],
    text: "Meet at the lighthouse yes let us head up there right now", spoken: true,
    recentOwnSays: [{ text: "Meet at the lighthouse?", ts: 1000 }], now: 3000,
  });
  const dShortReply = judgeAddressee({
    speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2]), others: [],
    text: "ok", spoken: true,
    recentOwnSays: [{ text: "ok", ts: 1000 }], now: 2000,
  });
  const dPunctOnly = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2]), others: [], text: "…?!" });
  const dMentionEmoji = judgeAddressee({ speakerId: "Rab", speaker: sp(Math.PI), self: ag("Tycho", [0, 0, 2]), others: [], text: "👍", explicitMention: true });
  const dMentionQ = judgeAddressee({ speakerId: "Rab", speaker: sp(Math.PI), self: ag("Tycho", [0, 0, 2]), others: [], text: "?", explicitMention: true });
  check("spoken self-echo & punctuation-only lines never talk-at wake; typed repeats, quoted replies, and emoji mentions do",
    !dEcho.addressed && dTypedRepeat.addressed && dQuotePlusReply.addressed && dShortReply.addressed
    && !dPunctOnly.addressed && isAddressableSpeech("hello") && !isAddressableSpeech("👍")
    && dMentionEmoji.addressed && dMentionEmoji.by === "mention"
    && dMentionQ.addressed && dMentionQ.by === "mention",
    JSON.stringify({ dEcho, dTypedRepeat, dQuotePlusReply, dShortReply, dPunctOnly, dMentionEmoji, dMentionQ }));

  // 5) Grapheme-safe tail quoting + multi-say StreamRelay abort + awaiting-stream expiry watchdog
  const longEmoji = "prefix ".repeat(40) + "🕯️✨tail-end";
  const qLong = quoteHeard(longEmoji);
  const hasLoneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(qLong);
  const sCaps: any[] = [];
  const sr = new StreamRelay(120, 15_000, 500, () => 100, 30);
  const sBody = { caption: (text: string, utt: number, state?: string) => sCaps.push({ text, utt, state }) };
  sr.toolChunk({ toolCallId: "tc-await-1", name: "say", argument: "text", index: 0, delta: "First line", last: true }, sBody);
  sr.toolChunk({ toolCallId: "tc-await-2", name: "say", argument: "text", index: 0, delta: "Half-spoken thought", last: true }, sBody);
  const sCut = sr.abortActive();
  const sup1 = sr.consumeInterrupted("tc-await-1");
  const sup2 = sr.consumeInterrupted("tc-await-2");
  // Stuck awaiting stream expires after awaitOverdueMs so it never causes a stale fake interruption later
  const { until } = await import("../gate/wait.ts");
  sr.toolChunk({ toolCallId: "tc-stuck", name: "say", argument: "text", index: 0, delta: "Stale awaiting line", last: true }, sBody);
  await until("stuck awaiting stream expires", () => sCaps.some((c) => c.utt === 3 && c.state === "aborted"), { ms: 500 });
  const staleCut = sr.abortActive();
  check("quoteHeard keeps grapheme-safe tail; StreamRelay aborts multi-say turns and expires stuck awaiting entries",
    qLong.startsWith("…") && qLong.endsWith("🕯️✨tail-end") && !hasLoneSurrogate
    && !quoteHeard("a'b\nc\x00d").includes("'") && !/[\x00-\x1f]/.test(quoteHeard("a'b\nc\x00d"))
    && !!sCut && sCut.utt === 2
    && sCaps.some((c) => c.utt === 1 && c.state === "aborted" && c.text === "")
    && sCaps.some((c) => c.utt === 2 && c.state === "aborted" && c.text === "")
    && sup1 === "First line" && sup2 === "Half-spoken thought" && sr.consumeInterrupted("tc-await-2") === null
    && staleCut === null,
    JSON.stringify({ qLong, sCut, sup1, sup2, staleCut }));

  // wake_on_say: off by default; when true, wakes on any heard say (facing away, far, talk_at=false, or agent-to-agent)
  // while preserving mention/talk-at precedence and filtering spoken self-echoes.
  const farAway = { id: "rab", pos: [0, 0, 12] as const, yaw: 0 };
  const otherAgent = { id: "hesperus", pos: [0, 0, 3] as const, yaw: 0 };   // facing away
  const wOff = judgeAddressee({ speakerId: "rab", speaker: farAway, self: { id: "tycho", pos: [0, 0, 0], yaw: 0 }, others: [], text: "hello room", explicitMention: false });
  const wHuman = judgeAddressee({ speakerId: "rab", speaker: farAway, self: { id: "tycho", pos: [0, 0, 0], yaw: 0 }, others: [], text: "hello room", explicitMention: false, wakeOnSay: true, talkAtEnabled: false });
  const wAgent = judgeAddressee({ speakerId: "hesperus", speaker: otherAgent, self: { id: "tycho", pos: [0, 0, 0], yaw: 0 }, others: [], text: "hey everyone", explicitMention: false, wakeOnSay: true });
  const wFacing = judgeAddressee({ speakerId: "rab", speaker: { id: "rab", pos: [0, 0, 2], yaw: Math.PI }, self: { id: "tycho", pos: [0, 0, 0], yaw: 0 }, others: [], text: "hey you", explicitMention: false, wakeOnSay: true });
  const wEcho = judgeAddressee({ speakerId: "rab", speaker: farAway, self: { id: "tycho", pos: [0, 0, 0], yaw: 0 }, others: [], text: "hello world from my speaker", explicitMention: false, wakeOnSay: true, spoken: true, recentOwnSays: [{ text: "hello world from my speaker", ts: 10_000 }], now: 12_000 });
  check("wake_on_say wakes on overheard human and agent speech when enabled, keeps talk-at precedence, and filters spoken self-echo",
    !wOff.addressed && wOff.by === "none"
    && wHuman.addressed && wHuman.by === "wake-on-say"
    && wAgent.addressed && wAgent.by === "wake-on-say"
    && wFacing.addressed && wFacing.by === "talk-at"
    && !wEcho.addressed && wEcho.by === "none",
    JSON.stringify({ wOff, wHuman, wAgent, wFacing, wEcho }));
}

// ---------------------------------------------------------------- who somebody looks at: on a seat, in a headset, and when they stopped talking
{
  const { WorldAgent } = await import("../../mcpl/agent.ts");
  const { noWorldUrl } = await import("../harness/no-world.ts");
  const { qFromYaw } = await import("../../shared/rot.js");
  const { cutsMeOff } = await import("../../mcpl/event-wire.ts");
  // six seats round a fire, each facing it, 1.9 m out; I sit on seat 0 and Bo on seat 1 (Bo's head turned to me is `toMe` from the seat's own direction)
  const at = (i: number) => { const a = (i * Math.PI) / 3; return [1.9 * Math.sin(a), 0, 1.9 * Math.cos(a)]; };
  const facing = (i: number) => (i * Math.PI) / 3 + Math.PI, yawTo = (a: number[], b: number[]) => Math.atan2(b[0] - a[0], b[2] - a[2]);
  const wrap = (r: number) => Math.atan2(Math.sin(r), Math.cos(r)), toMe = wrap(yawTo(at(1), at(0)) - facing(1));
  const ring = (station: Record<string, unknown> = {}) => {
    const ag: any = new WorldAgent({ url: noWorldUrl(), name: "Cy" }), woke: string[] = [], cut: boolean[] = [];
    for (let i = 0; i < 6; i++) { const r = { id: `seat-${i}`, pos: at(i), yaw: facing(i), q: qFromYaw(facing(i)), scale: 1, socket: { name: "seat" }, station: { action: "sit", ...station } }; ag.entities.set(r.id, r); ag.st.entities[r.id] = r; }
    ag.mounts.set("Cy", { to: "seat-0" });
    ag.onEvent = (e: any) => { if (e.kind === "say") { woke.push(e.addressedBy); cut.push(cutsMeOff(e)); } };
    const pose = (id: string, i: number, more: any = {}) => { if (!ag.people.has(id)) ag.people.set(id, { id, avatar: "", pose: null });
      ag.senses.notePose(id, { p: at(i), yaw: 0.3, speed: 0, clip: "sitchair", ...more, seat: { to: `seat-${i}`, ...more.seat } }); };
    let seq = 0;
    return { ag, pose, cut, stand: (id: string, p: number[], more: any) => { ag.people.set(id, { id, avatar: "", pose: null }); ag.senses.notePose(id, { p, speed: 0, clip: "idle", ...more }); },
      say: (text: string, more = {}) => { ag.senses.hearSay({ seq: ++seq, ts: Date.now(), actor: "Bo", verb: "say", args: { text, ...more } }, true); return woke.at(-1); } }; };
  const seated = (aim: any, station = {}, from = 1, via = "desktop") => { const w = ring(station); w.pose("Dee", 4); w.pose("Bo", from, { via, seat: aim ? { in: aim } : {} }); return [w.say("what was that song?"), w.ag.look().split("\n").find((l: string) => l.includes("- Bo")), w.cut.at(-1)]; };
  const rows: [string, any, any, string, number?, string?][] = [
    ["turned to me: I'm spoken to", { aimYaw: toMe }, {}, "talk-at"],
    ["looking into the fire: Dee, opposite, is", { aimYaw: 0 }, {}, "none"],
    ["turned further than a neck goes: held at its limit, not me", { aimYaw: wrap(toMe + Math.PI) }, {}, "none"],
    ["their client doesn't say where the head is: nobody", null, {}, "none"],
    ["a seat that locks the view: straight ahead, whatever the client says", { aimYaw: toMe }, { input: { look: "locked" } }, "none"],
    ["…which is towards me from the seat opposite", null, { input: { look: "locked" } }, "talk-at", 3],
    ["…unless they come through an agent server: two AIs there would keep waking each other", null, { input: { look: "locked" } }, "none", 3, "mcp"]];
  for (const [what, aim, station, want, from, via] of rows) { const [got] = seated(aim, station, from, via); check(`somebody on a seat, ${what}`, got === want, show(got)); }
  { const [, line, cut] = seated({ aimYaw: toMe }); check("…and look says they're facing me, and it wakes me without cutting me off", /\(facing you\)/.test(String(line)) && cut === false, show([line, cut])); }
  { const w = ring(); w.ag.mounts.delete("Cy"); w.stand("Bo", [0, 0, 2], { yaw: 1, xr: { h: qFromYaw(Math.PI - 1) } }); const back = w.say("hello?");
    w.stand("Bo", [0, 0, 2], { yaw: Math.PI, xr: { h: qFromYaw(Math.PI / 2) } }); const aside = w.say("and this?");
    w.stand("Bo", [0, 0, 2], { yaw: 1, clip: "lie", xr: { h: qFromYaw(Math.PI - 1) } }); const lying = w.say("mm");
    check("in a headset the head decides, not the way the body stands; lying down, nobody is faced", back === "talk-at" && aside === "none" && lying === "none", show([back, aside, lying])); }
  // a voiced line's words come after the voice: Bo asks me, then turns to Dee, and only then does the text arrive
  { const w = ring(), t0 = Date.now(), cue = (state: string, ms: number) => w.ag.senses.noteTyping?.("Bo", state, t0 + ms);
    const real = Date.now; const now = (ms: number) => { Date.now = () => t0 + ms; };
    try {
      w.pose("Dee", 4); now(0); w.pose("Bo", 1, { seat: { in: { aimYaw: toMe } } }); cue("mic", 0); now(1500); cue("mic", 1500);
      now(2000); w.pose("Bo", 1, { seat: { in: { aimYaw: 0 } } }); cue("off", 2100);   // the cue goes off 300 ms after the last sound: by then Bo has turned
      now(3000); const voiced = w.say("what was that song?", { spoken: true, utt: 1 }), typed = w.say("look at that");
      cue("mic", 3200); now(4000); cue("off", 4000); now(4500); const next = w.say("I mean Dee", { spoken: true, utt: 2 });
      check("a voiced line is for whoever they faced as they stopped talking; a typed one, and the next voiced one, for whoever they face then", voiced === "talk-at" && typed === "none" && next === "none", show([voiced, typed, next]));
      // a key click opens the mic while Bo faces Dee; then he turns to me and speaks, and the words come before he's done
      const face = (ms: number, aimYaw: number) => { now(ms); w.pose("Bo", 1, { seat: { in: { aimYaw } } }); };
      cue("mic", 5000); cue("off", 5050); face(5200, toMe); cue("mic", 5400); now(9000); const during = w.say("do you know it?", { spoken: true, utt: 3 });
      cue("off", 10_000); face(10_500, 0); now(20_500); const late = w.say("no matter", { spoken: true, utt: 4 });
      check("a stop from before they began to speak says nothing of this line, nor does one more than ten seconds old", during === "talk-at" && late === "none", show([during, late]));
    } finally { Date.now = real; } }
}

// ---------------------------------------------------------------- who is talking or typing: look says it, and my voice waits
{
  const { WorldAgent } = await import("../../mcpl/agent.ts");
  const { noWorldUrl } = await import("../harness/no-world.ts");
  const ag: any = new WorldAgent({ url: noWorldUrl(), name: "Cy" }), real = Date.now, t0 = real(); let t = 0; Date.now = () => t0 + t; ag.serverNow = () => t0 + t;
  try {
    for (const [id, via] of [["Bo", "desktop"], ["Flo", "phone"], ["Ada", "mcp"]]) ag.people.set(id, { id, avatar: "", pose: { p: [2, 0, 0], yaw: 0, speed: 0, clip: "idle", via } });
    const cue = (id: string, state: string | null = null) => ag.senses.noteTyping(id, state), now = () => /Right now: (.*)\./.exec(ag.look())?.[1] ?? "";
    const say = (id: string) => ag.senses.hearSay({ seq: ++seq, ts: Date.now(), actor: id, verb: "say", args: { text: "so then", spoken: true } }, true); let seq = 0;
    cue("Bo", "mic"); cue("Flo"); cue("Ada"); const all = now();
    ag.actorIds.set("Bo", "u-bo"); ag.hidden.set("u-bo", "mute", true); const muted = now(); ag.hidden.set("u-bo", "mute", false);
    ag.actorIds.set("Flo", "u-flo"); ag.hidden.set("u-flo", "hide", true); const blocked = now(); ag.hidden.set("u-flo", "hide", false);
    say("Flo"); const said = now(); cue("Bo", "off"); const off = now(); cue("Bo", "ear"); const ear = now(); cue("Flo"); cue("Flo", "off"); const gone = now(); t = 5000; const old = now();
    ag.people.set("Gus", { id: "Gus", avatar: "", pose: null }); cue("Gus"); const came = now(); ag.senses.noteLeave("Gus"); ag.people.set("Gus", { id: "Gus", avatar: "", pose: null }); const back = now();
    check("look says who is talking, typing and thinking; a voice I muted and somebody I blocked aren't told, a line said takes the dots down, listening is neither, and a cue goes when it's called off, when nobody repeats it or when they leave",
      all === "Bo is talking; Flo is typing; Ada is thinking" && muted === "Flo is typing; Ada is thinking" && said === "Bo is talking; Ada is thinking" && off === "Ada is thinking" && old === ""
      && blocked === "Bo is talking; Ada is thinking" && ear === off && gone === off && came === "Gus is typing" && back === "", show([all, muted, blocked, said, off, ear, gone, old, came, back]));
    // a mic left open: thirty seconds of sound (the cue flickers) and no words; words start the count again
    const from = t; const run = (ms: number) => { for (const end = t + ms; t < end; t += 1500) { cue("Bo", "off"); cue("Bo", "mic"); } };
    run(28_500); const talking = now(); run(3000); const open = now(); say("Bo"); run(1500); const again = now();
    check("a mic that sends thirty seconds with no words is an open mic, not somebody talking, until words come", from === 5000 && talking === "Bo is talking" && open === "" && again === "Bo is talking", show([talking, open, again]));
    // my voice waits for the gap: past a breath, past somebody typing (ten seconds at most), never past an AI at work
    const wait = async (setup: () => void, step: (ms: number) => void) => { t += 60_000; setup(); const at = t;
      gap = await ag.senses.untilQuiet({ from: t0 + at, sleep: async (ms: number) => { t += ms; step(t - at); } }); return t - at; }; let gap: unknown;
    const breath = await wait(() => cue("Bo", "mic"), (ms) => { if (ms === 1000 || ms === 3000) cue("Bo", "off"); if (ms === 1500) cue("Bo", "mic"); });
    const dots = await wait(() => cue("Flo"), (ms) => { if (ms % 2000 === 0) cue("Flo"); });
    const mind = await wait(() => cue("Ada"), () => {}), found = gap;
    // thirty seconds for a whole queue: the line behind one that waited them all is as old as that one
    const never = await wait(() => cue("Bo", "mic"), (ms) => { if (ms % 1500 === 0) cue("Bo", "mic"); if (ms % 9000 === 0) say("Bo"); }), old2 = gap, before = t, behind = await ag.senses.untilQuiet({ from: t0 + t - 30_000, sleep: async (ms: number) => { t += ms; } });
    check("a line that finds no gap in thirty seconds isn't spoken, nor are the ones that waited behind it", found === true && never === 30_000 && old2 === false && behind === false && t === before, show([found, never, old2, behind, t - before]));
    { t += 60_000; const at = t; let hush = false; cue("Bo", "mic");
      const r = await ag.senses.untilQuiet({ dropped: () => hush, sleep: async (ms: number) => { t += ms; if ((t - at) % 1500 === 0) cue("Bo", "mic"); if (t - at === 3000) hush = true; } });
      check("a line that's dropped stops waiting there and then, though somebody still speaks", r === false && t - at === 3000, show([r, t - at])); }
    // the lines of a queue, each handed over only when the one before is over. The voice program takes `sec` seconds a line
    { const { VoiceTurn } = await import("../../mcpl/voice-turn.ts");
      const run = async (lines: string[], during: (ms: number, v: any) => void, { sec = 40, ends = true, until = 400 } = {}) => {
        t += 60_000; const at = t, log: string[] = []; let on: { seq: number; end: number } | null = null, stop = false;
        const v: any = new VoiceTurn({ now: () => t0 + t, sleep: async () => { await new Promise((r) => setImmediate(r)); if (stop) throw new Error("the run is over"); },
          untilQuiet: (w: any) => ag.senses.untilQuiet({ ...w, sleep: async () => { await new Promise((r) => setImmediate(r)); if (stop) throw new Error("the run is over"); } }),
          send: (l: any) => { log.push(`${l.text.trim()}@${Math.round((t - at) / 1000)}`); on = { seq: l.seq, end: t + sec * 1000 }; return true; }, unspoken: (l: any) => log.push(`${l.text.trim()} unspoken@${Math.round((t - at) / 1000)}`) });
        during(0, v); lines.forEach((text, i) => v.say({ seq: i + 1, text: text.padEnd(300) }));
        for (let i = 0; i < until * 10; i++) { for (let k = 0; k < 4; k++) await new Promise((r) => setImmediate(r)); t += 100; during(t - at, v); if (on && ends && t >= on.end) { v.ended(on.seq); on = null; } }
        const warn = console.warn; console.warn = () => {}; stop = true; for (let k = 0; k < 6; k++) await new Promise((r) => setImmediate(r)); console.warn = warn; return log.join(" "); };
      const bo = (from: number, to: number) => (ms: number) => { if (ms >= from && ms < to && ms % 1500 === 0) cue("Bo", "mic"); if (ms % 9000 === 0) say("Bo"); if (ms === to) cue("Bo", "off"); };
      const talksOn = bo(10_500, 45_000), over = await run(["one", "two"], talksOn, { until: 100 });
      check("the second line waits for the first to be over, and then for whoever began during it", over === "one@0 two@46", over);
      const story = await run(["a", "b", "c", "d", "e"], () => {}, { until: 210 });
      check("a long reading keeps all its lines when nobody else speaks", story === "a@0 b@40 c@80 d@120 e@160", story);
      const steady = await run(["a", "b", "c", "d", "e"], bo(0, 1e9), { until: 160 });
      check("...and when somebody never stops, the whole queue has given up after thirty seconds, not one line after another", steady === ["a", "b", "c", "d", "e"].map((x) => `${x} unspoken@30`).join(" "), steady);
      const hushed = await run(["old", "older"], (ms, v) => { bo(0, 6000)(ms); if (ms === 3000) { v.drop(); v.say({ seq: 9, text: "new" }); } }, { until: 60 });
      const midLine = await run(["old", "older"], (ms, v) => { if (ms === 3000) { v.drop(); v.say({ seq: 9, text: "new" }); } }, { until: 60 });
      check("after a hush neither the line that waited nor the one being spoken holds up the next answer", hushed === "new@7" && midLine === "old@0 new@3", show([hushed, midLine]));
      const mute = await run(["one", "two"], () => {}, { ends: false, until: 70 }), gone = await run(["one", "two"], (ms, v) => { if (ms === 5000) v.programGone(); }, { ends: false, until: 10 });
      check("a voice program that never says a line is over holds up the next one for a while, not for ever; one that goes away, not at all", mute === "one@0 two@60" && gone === "one@0 two@5", show([mute, gone])); }
    // my own words, spoken twenty seconds after I said them, come back through Bo's microphone while he faces me
    t += 60_000; const by: string[] = [], mine = "the ferry leaves when the lamp goes out"; ag.onEvent = (e: any) => { if (e.kind === "say") by.push(e.addressedBy); };
    ag.people.get("Bo").pose = { p: [2, 0, 0], yaw: -Math.PI / 2, speed: 0, clip: "idle" }; ag.senses.noteOwnSay({ verb: "say", actor: "Cy", seq: 900, ts: Date.now(), args: { text: mine } });
    const hear = (text: string) => ag.senses.hearSay({ seq: 1000 + ++seq, ts: Date.now(), actor: "Bo", verb: "say", args: { text, spoken: true } }, true);
    t += 20_000; ag.senses.noteVoiced?.(900); t += 2000; hear(mine); hear("what did you say?");
    check("the echo guard counts from when my voice went out, not from when I said the line", by.join() === "none,talk-at", by.join());
    check("my voice starts a second after the last sound, not in a breath; it waits ten seconds for somebody typing, and not for an AI's dots",
      breath >= 3900 && breath <= 4300 && dots >= 9900 && dots <= 10_300 && mind <= 100, show({ breath, dots, mind }));
  } finally { Date.now = real; }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

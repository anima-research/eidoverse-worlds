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
  check("...and says an agent spoke it", has(named, CHAT.fromAgent), show(named));
  check("a declared word other than \"agent\" is no kind", !has(eventTags("say", { declares: "bot" }), CHAT.fromAgent));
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

// ---------------------------------------------------------------- voice-floor step 1: talk-at addressee slot + door-side stop
{
  const {
    judgeAddressee, isAddressableSpeech, TALK_AT_MAX_DIST_M, TALK_AT_CONE_HALF_DEG,
  } = await import("../../mcpl/addressee.ts");
  const { VoiceFloor, quoteHeard } = await import("../../mcpl/voice-floor.ts");
  const { StreamRelay } = await import("../../mcpl/stream-relay.ts");
  const { interruptNoticeTags } = await import("../../mcpl/event-wire.ts");
  const { qFromYaw } = await import("../../shared/rot.js");

  const talkTags = eventTags("say", { addressed: true });
  check("talk-at speech is chat:addressed without falsely adding chat:mention or chat:ambient",
    has(talkTags, CHAT.addressed) && !has(talkTags, CHAT.mention) && !has(talkTags, CHAT.ambient) && !has(talkTags, CHAT.system), show(talkTags));
  const intTags = interruptNoticeTags();
  check("interruption notice carries chat:ambient + chat:system", has(intTags, CHAT.ambient) && has(intTags, CHAT.system), show(intTags));

  const sp = (yaw: number, pos: [number, number, number] = [0, 0, 0]) => ({ id: "Rab", pos, yaw, isAgent: false });
  const ag = (id: string, pos: [number, number, number]) => ({ id, pos, yaw: 0, isAgent: true });

  // 1) Facing + near wakes (yaw=0 faces +Z, agent at [0, 0, 2.5]), plus q-based facing (yaw omitted, +90° -> +X)
  const dNear = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2.5]), others: [], text: "Hey, can you hear me?" });
  const dQuat = judgeAddressee({
    speakerId: "Rab",
    speaker: { id: "Rab", pos: [0, 0, 0], q: qFromYaw(Math.PI / 2) as [number, number, number, number], isAgent: false },
    self: ag("Tycho", [2.5, 0, 0]),
    others: [],
    text: "Over here!",
  });
  check("talk-at: facing + near within 4 m wakes agent (both yaw and q)",
    dNear.addressed && dNear.by === "talk-at" && dNear.winnerId === "Tycho"
    && dQuat.addressed && dQuat.by === "talk-at"
    && TALK_AT_MAX_DIST_M === 4.0 && TALK_AT_CONE_HALF_DEG === 45,
    JSON.stringify({ dNear, dQuat }));

  // 2) Facing away, out of range, different floor (dy > 2.5 m), seated/lying speaker (no yaw/q), or unresolved self (null) do NOT wake
  const dAway = judgeAddressee({ speakerId: "Rab", speaker: sp(Math.PI), self: ag("Tycho", [0, 0, 2.5]), others: [], text: "Hey, can you hear me?" });
  const dFar = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 5.5]), others: [], text: "Hey, can you hear me?" });
  const dFloor = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 3.5, 2.0]), others: [], text: "Upstairs!" });
  const dNoFace = judgeAddressee({ speakerId: "Rab", speaker: { id: "Rab", pos: [0, 0, 0], isAgent: false }, self: ag("Tycho", [0, 0, 2.0]), others: [], text: "Seated speaker" });
  const dNoSelf = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: null, others: [], text: "Unresolved seat" });
  check("talk-at: facing away, beyond 4 m, different floor, seated/lying speaker, or unresolved self never wakes",
    !dAway.addressed && !dFar.addressed && !dFloor.addressed && !dNoFace.addressed && dNoFace.reason === "no-facing" && !dNoSelf.addressed && dNoSelf.reason === "no-pose",
    JSON.stringify({ dAway, dFar, dFloor, dNoFace, dNoSelf }));

  // 3) Two agents in cone: ONLY the one most directly in front wakes; a human directly ahead ALSO beats an off-angle agent;
  //    an agent speaker never implicitly wakes another agent; talkAtEnabled=false disables talk-at while keeping mentions.
  const tychoPos = ag("Tycho", [0.1, 0, 2.5]);     // ~2° off +Z
  const hespPos = ag("Hesperus", [1.0, 0, 2.0]);   // ~27° off +Z (actually closer in distance, wider angle)
  const forTycho = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: tychoPos, others: [hespPos], text: "What do you think?" });
  const forHesp = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: hespPos, others: [tychoPos], text: "What do you think?" });
  const humanAhead = { id: "Alice", pos: [0, 0, 1.0] as [number, number, number], yaw: Math.PI, isAgent: false };
  const agentAside = ag("Tycho", [2.0, 0, 2.8]); // ~35° off +Z, 3.4 m away
  const vsHuman = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: agentAside, others: [humanAhead], text: "Did you see that?" });
  const agentToAgent = judgeAddressee({ speakerId: "Hesperus", speaker: ag("Hesperus", [0, 0, 0]), self: ag("Tycho", [0, 0, 2.0]), others: [], text: "Nice evening for it." });
  const talkAtOff = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2.0]), others: [], text: "Hey there", talkAtEnabled: false });
  const talkAtOffMention = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2.0]), others: [], text: "👍", explicitMention: true, talkAtEnabled: false });
  check("talk-at: closest-angle winner (incl. humans competing in cone), no agent-to-agent implicit loop, and talkAtEnabled=false",
    forTycho.addressed && forTycho.winnerId === "Tycho" && !forHesp.addressed && forHesp.winnerId === "Tycho"
    && !vsHuman.addressed && vsHuman.reason === "another-person-more-in-front" && vsHuman.winnerId === "Alice"
    && !agentToAgent.addressed && agentToAgent.reason === "agent-speaker"
    && !talkAtOff.addressed && talkAtOff.reason === "talk-at-disabled"
    && talkAtOffMention.addressed && talkAtOffMention.by === "mention",
    JSON.stringify({ forTycho, forHesp, vsHuman, agentToAgent, talkAtOff, talkAtOffMention }));

  // 4) Self-echo (spoken/STT only, not typed text, and never dropping a reply that quotes + adds new text) + explicit mentions always win
  const dSelf = judgeAddressee({ speakerId: "Tycho", speaker: ag("Tycho", [0, 0, 0]), self: ag("Tycho", [0, 0, 0]), others: [], text: "Hello there" });
  const dEcho = judgeAddressee({
    speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2]), others: [],
    text: "the clouds look great tonight",
    spoken: true,
    recentOwnSays: [{ text: "The clouds look great tonight!", ts: 1000 }],
    now: 3000,
  });
  const dTypedRepeat = judgeAddressee({
    speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2]), others: [],
    text: "Meet at the lighthouse?",
    spoken: false,
    recentOwnSays: [{ text: "Meet at the lighthouse?", ts: 1000 }],
    now: 3000,
  });
  const dQuotePlusReply = judgeAddressee({
    speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2]), others: [],
    text: "Meet at the lighthouse yes let us head up there right now",
    spoken: true,
    recentOwnSays: [{ text: "Meet at the lighthouse?", ts: 1000 }],
    now: 3000,
  });
  const dShortReply = judgeAddressee({
    speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 2]), others: [],
    text: "ok",
    spoken: true,
    recentOwnSays: [{ text: "ok", ts: 1000 }],
    now: 2000,
  });
  const dMentionEmoji = judgeAddressee({
    speakerId: "Rab", speaker: sp(Math.PI), self: ag("Tycho", [0, 0, 2]), others: [],
    text: "👍",
    explicitMention: true,
  });
  const dMentionQ = judgeAddressee({
    speakerId: "Rab", speaker: sp(Math.PI), self: ag("Tycho", [0, 0, 2]), others: [],
    text: "?",
    explicitMention: true,
  });
  check("self-echo (spoken only, preserves typed repeats & quoted replies) and explicit mentions survive emoji/punctuation",
    !dSelf.addressed && dSelf.reason === "self"
    && !dEcho.addressed && dEcho.reason === "self-echo"
    && dTypedRepeat.addressed && dTypedRepeat.by === "talk-at"
    && dQuotePlusReply.addressed && dQuotePlusReply.by === "talk-at"
    && dShortReply.addressed && dShortReply.by === "talk-at"
    && dMentionEmoji.addressed && dMentionEmoji.by === "mention"
    && dMentionQ.addressed && dMentionQ.by === "mention",
    JSON.stringify({ dSelf, dEcho, dTypedRepeat, dQuotePlusReply, dShortReply, dMentionEmoji, dMentionQ }));

  // 5) Cough / non-speech NEVER wakes, and long punctuation input is O(N) (no ReDoS)
  const dCough1 = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 1.5]), others: [], text: "*cough*" });
  const dCough2 = judgeAddressee({ speakerId: "Rab", speaker: sp(0), self: ag("Tycho", [0, 0, 1.5]), others: [], text: "[blank_audio]" });
  const t0 = performance.now();
  const longDotsOk = isAddressableSpeech(".".repeat(500) + "hello");
  const longDotsMs = performance.now() - t0;
  check("cough/non-speech markers never address and 500-dot input runs in linear time",
    !dCough1.addressed && dCough1.reason === "non-speech"
    && !dCough2.addressed && dCough2.reason === "non-speech"
    && longDotsOk === true && longDotsMs < 25,
    JSON.stringify({ dCough1, dCough2, longDotsOk, longDotsMs }));

  // 6) AU1: turn already ended, audio clips still queued/playing -> hush+flush, clear queue, abort bubble, quote-safe notice, next tool result
  const mediaOut: any[] = [];
  const captionsOut: any[] = [];
  const floor = new VoiceFloor(
    (f) => mediaOut.push(f),
    () => ({ caption: (text, utt, state) => captionsOut.push({ text, utt, state }) }),
  );
  floor.enqueue({ utt: 7, seq: 101, text: "First long sentence still playing after turn ended." });
  floor.enqueue({ utt: 8, seq: 102, text: "Second queued sentence." });
  floor.noteProgress(7, "It's\nfirst\x07line");
  const cut = floor.onAddressedSpeech("Rab");
  const toolNotices = floor.takeToolNotices();
  check("AU1: addressed speech while audio plays sends hush+flush, clears queue, aborts bubble, reports flushed count, sanitizes quotes/control chars, and queues notice for next tool result",
    !!cut && cut.utt === 7 && cut.flushed === 2 && floor.active.length === 0
    && mediaOut.some((m) => m.type === "hush" && m.utt === 7 && m.flush === true)
    && captionsOut.some((c) => c.utt === 7 && c.text === "" && c.state === "aborted")
    && cut.notice === "you were interrupted after: 'It\u2019s first line' (1 more queued line not spoken)"
    && !quoteHeard("a'b\nc\x00d").includes("'") && !/[\x00-\x1f]/.test(quoteHeard("a'b\nc\x00d"))
    && toolNotices.length === 1 && toolNotices[0] === cut.notice && floor.takeToolNotices().length === 0,
    JSON.stringify({ cut, mediaOut, captionsOut, toolNotices }));

  // 6b) Notice honesty & grapheme safety: no-progress says "while saying", long lines keep TAIL, emojis never split surrogates
  floor.enqueue({ utt: 9, seq: 103, text: "Unconfirmed progress line" });
  const cutNoProg = floor.onAddressedSpeech("Rab");
  const longEmoji = "prefix ".repeat(40) + "🕯️✨tail-end";
  const qLong = quoteHeard(longEmoji);
  const hasLoneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(qLong);
  check("notice honesty & grapheme safety: no-progress says 'while saying', long lines keep tail without splitting emoji surrogates",
    !!cutNoProg && cutNoProg.notice === "you were interrupted while saying: 'Unconfirmed progress line'"
    && qLong.startsWith("…") && qLong.endsWith("🕯️✨tail-end") && !hasLoneSurrogate,
    JSON.stringify({ cutNoProg, qLong, hasLoneSurrogate }));

  // 7) Streaming-only abort (including two-say turn with multiple awaiting/streaming bubbles): aborts ALL and records every toolCallId, zero spurious hush
  const sMedia: any[] = [], sCaps: any[] = [];
  const sr = new StreamRelay(120, 15_000, 500, () => 100);
  const sBody = { caption: (text: string, utt: number, state?: string) => sCaps.push({ text, utt, state }) };
  sr.toolChunk({ toolCallId: "tc-await-1", name: "say", argument: "text", index: 0, delta: "First line", last: true }, sBody);
  sr.toolChunk({ toolCallId: "tc-await-2", name: "say", argument: "text", index: 0, delta: "Half-spoken thought", last: true }, sBody);
  const sFloor = new VoiceFloor((f) => sMedia.push(f), () => sBody, () => sr.abortActive());
  const sCut = sFloor.onAddressedSpeech("Rab");
  const sup1 = sr.consumeInterrupted("tc-await-1");
  const sup2 = sr.consumeInterrupted("tc-await-2");
  check("streaming-only two-say abort cancels BOTH toolCallIds with aborted seams + notice and zero spurious hush",
    !!sCut && sCut.utt === 2 && sMedia.length === 0
    && sCaps.some((c) => c.utt === 1 && c.state === "aborted" && c.text === "")
    && sCaps.some((c) => c.utt === 2 && c.state === "aborted" && c.text === "")
    && sCut.notice === "you were interrupted after: 'Half-spoken thought'"
    && sup1 === "First line" && sup2 === "Half-spoken thought" && sr.consumeInterrupted("tc-await-2") === null,
    JSON.stringify({ sCut, sMedia, sCaps, sup1, sup2 }));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

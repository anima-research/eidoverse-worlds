// Components C-12 tests: Acoustic rooms (`audio-volume` + `portals`), `sound` effects/groups/clock-sync,
// `voice-relay`, and inline-synth `instrument` + ephemeral `note` verb.

import { worldOf, request } from "../../shared/protocol/authority.js";
import {
  effectiveAudioVolumeGains,
  soundGainBetween,
  spatialSoundGain,
  voiceRelayReaches,
  checkAudioEffects,
} from "../../shared/audio-fx.js";
import {
  snapNoteToScale,
  VoicePool,
  heldNotesOf,
  NOTE_PLAYER_RATE,
  DEFAULT_PLAY_NOTE,
} from "../../shared/instrument.js";
import { RuleEngine } from "../../shared/rules.js";

let passed = 0, failed = 0;
async function T(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (e: any) {
    failed++;
    console.error(`FAIL ${name}: ${e?.stack ?? e}`);
  }
}
function eq(a: any, b: any, msg = "") {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(`${msg ? msg + ": " : ""}expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
  }
}
function ok(cond: any, msg = "assertion failed") {
  if (!cond) throw new Error(msg);
}
function near(a: number, b: number, eps = 1e-5, msg = "") {
  if (!(Math.abs(a - b) <= eps)) {
    throw new Error(`${msg ? msg + ": " : ""}expected ${a} ≈ ${b} (±${eps})`);
  }
}

const OWNER = "u-aaaaaaaaaaaaaaaaaaaa";
const GUEST_A = "u-cccccccccccccccccccc";
const GUEST_B = "u-dddddddddddddddddddd";

const fakeCustody = {
  operator: () => "ed25519:" + Buffer.alloc(32, 1).toString("base64url"),
  sequencer: () => "ed25519:" + Buffer.alloc(32, 2).toString("base64url"),
};

function makeWorld(clock = { t: 1_700_000_000_000 }) {
  const w = worldOf({
    name: "c12-audio-test",
    entries: [],
    now: () => clock.t,
    custody: fakeCustody,
    writeLine: () => {},
    writeMod: () => {},
  });
  const r = request(w, OWNER, "create-world", { title: "C12 Audio & Instrument Test" });
  ok(r.ok, `create-world failed: ${JSON.stringify(r)}`);
  const g0 = request(w, OWNER, "set", { id: "@world", component: "default-role", value: { role: "basic" } });
  ok(g0.ok, `set default-role basic failed: ${JSON.stringify(g0)}`);
  return { w, clock };
}

function mk(w: any, actor: string, args: any): string {
  const r = request(w, actor, "create", args);
  ok(r.ok, `create failed: ${JSON.stringify(r)}`);
  return r.refs[0].id;
}

await T("1. audio-volume portals: closed keeps inOut: 0 & boothPrivate: true; opening blends inOut toward 1.0 & clears boothPrivate; inOut/outIn apply to spatial sound", () => {
  const { w } = makeWorld();
  const doorId = mk(w, OWNER, {
    at: [2, 0, 0],
    components: {
      label: "Booth Door",
      openable: { open: false },
    },
  });
  const boothId = mk(w, OWNER, {
    at: [0, 0, 0],
    components: {
      label: "Private Booth",
      zone: { shape: "box", size: [4, 4, 4] },
      "audio-volume": {
        label: "Quiet Booth",
        inOut: 0,
        outIn: 0.2,
        reverb: "booth",
        reverbMix: 0.35,
        portals: [doorId],
      },
    },
  });
  const radioId = mk(w, OWNER, {
    at: [0, 0, 0],
    components: {
      label: "Booth Radio",
      sound: {
        src: "eidoverse/assets/demo.mp3",
        volume: 1,
        near: 2,
        radius: 20,
        label: "jazz loop",
        group: "music",
        sync: "clock",
        duck: { by: 6, release: 0.5 },
        polyphony: 2,
        occlude: true,
        offset: 1.5,
      },
    },
  });

  const st = w.state();
  // Door closed -> inOut = 0, outIn = 0.2, boothPrivate = true
  const gClosed = effectiveAudioVolumeGains(st, boothId, w.play);
  near(gClosed.inOut, 0, 1e-6, "closed inOut");
  near(gClosed.outIn, 0.2, 1e-6, "closed outIn");
  eq(gClosed.boothPrivate, true, "closed boothPrivate");

  // Sound inside booth heard outside is muted (0) when door is closed
  near(soundGainBetween(st, [0, 0, 0], [5, 0, 0], w.play), 0, 1e-6, "sound in->out closed");
  near(spatialSoundGain(st, radioId, [5, 0, 0], w.play), 0, 1e-6, "spatial sound blocked outside closed booth");
  // Sound outside booth heard inside is attenuated by outIn (0.2)
  near(soundGainBetween(st, [5, 0, 0], [0, 0, 0], w.play), 0.2, 1e-6, "sound out->in closed");
  // Sound inside booth heard inside booth is unaffected (1.0)
  near(soundGainBetween(st, [0, 0, 0], [1, 0, 0], w.play), 1, 1e-6, "sound in->in");

  // Partially open door (0.5 in play overlay) -> blends linearly toward 1.0 & clears boothPrivate immediately!
  const partialPlay = { [`${doorId}/openable.open`]: 0.5 };
  const gHalf = effectiveAudioVolumeGains(st, boothId, partialPlay);
  near(gHalf.inOut, 0.5, 1e-6, "half-open inOut");
  near(gHalf.outIn, 0.6, 1e-6, "half-open outIn");
  eq(gHalf.boothPrivate, false, "boothPrivate clears as soon as portal opens > 0");
  near(soundGainBetween(st, [0, 0, 0], [5, 0, 0], partialPlay), 0.5, 1e-6, "sound in->out half-open");
  ok(spatialSoundGain(st, radioId, [5, 0, 0], partialPlay) > 0, "spatial sound leaks out when door opens");

  // Fully open door (stored openable.open = true) -> inOut = 1.0, outIn = 1.0, boothPrivate = false
  ok(request(w, OWNER, "set", { id: doorId, component: "openable", value: { open: true }, merge: true }).ok);
  const stOpen = w.state();
  const gOpen = effectiveAudioVolumeGains(stOpen, boothId, w.play);
  near(gOpen.inOut, 1, 1e-6, "fully open inOut");
  near(gOpen.outIn, 1, 1e-6, "fully open outIn");
  eq(gOpen.boothPrivate, false, "fully open boothPrivate");
  near(soundGainBetween(stOpen, [0, 0, 0], [5, 0, 0], w.play), 1, 1e-6, "sound in->out fully open");
});

await T("2. AudioEffect validation enforces delay.feedback <= 0.85, valid filter frequency/Q, and <= 4 effects (shape)", () => {
  const { w } = makeWorld();
  const validFx = [
    { kind: "filter", mode: "low", frequency: 1200, q: 1.5 },
    { kind: "delay", time: 0.25, feedback: 0.85, mix: 0.3 },
    { kind: "distortion", drive: 0.4 },
    { kind: "compressor", threshold: -18, ratio: 4 },
  ];
  eq(checkAudioEffects(validFx), null, "4 valid effects pass");
  const okSnd = request(w, OWNER, "create", {
    at: [0, 0, 0],
    components: { sound: { src: "eidoverse/assets/demo.mp3", effects: validFx } },
  });
  ok(okSnd.ok, `valid effects should be accepted: ${JSON.stringify(okSnd)}`);

  // delay.feedback > 0.85 refused (shape)
  const badDelay = request(w, OWNER, "create", {
    at: [1, 0, 0],
    components: {
      sound: {
        src: "eidoverse/assets/demo.mp3",
        effects: [{ kind: "delay", time: 0.2, feedback: 0.9, mix: 0.5 }],
      },
    },
  });
  ok(!badDelay.ok, "delay feedback > 0.85 must fail");
  eq(badDelay.refused.code, "shape", "delay feedback > 0.85 -> shape");

  // invalid filter frequency (< 40 or > 18000) refused (shape)
  const badFreq = request(w, OWNER, "create", {
    at: [2, 0, 0],
    components: {
      sound: {
        src: "eidoverse/assets/demo.mp3",
        effects: [{ kind: "filter", mode: "band", frequency: 20, q: 1 }],
      },
    },
  });
  ok(!badFreq.ok && badFreq.refused.code === "shape", `filter freq 20 -> shape: ${JSON.stringify(badFreq)}`);

  // invalid filter Q (> 12 or < 0.1) refused (shape)
  const badQ = request(w, OWNER, "create", {
    at: [3, 0, 0],
    components: {
      sound: {
        src: "eidoverse/assets/demo.mp3",
        effects: [{ kind: "filter", mode: "high", frequency: 800, q: 15 }],
      },
    },
  });
  ok(!badQ.ok && badQ.refused.code === "shape", `filter q 15 -> shape: ${JSON.stringify(badQ)}`);

  // > 4 effects refused (shape)
  const tooMany = request(w, OWNER, "create", {
    at: [4, 0, 0],
    components: {
      sound: {
        src: "eidoverse/assets/demo.mp3",
        effects: [
          ...validFx,
          { kind: "chorus", rate: 1.5, depth: 0.5, mix: 0.3 },
        ],
      },
    },
  });
  ok(!tooMany.ok, "> 4 effects must fail");
  eq(tooMany.refused.code, "shape", "> 4 effects -> shape");
});

await T("3. voice-relay: refuses from without zone (needs), audio-volume.inOut < 1 (conflict), or inside plot (plot-restricted); gain is 0 before opt-in and active after opt-in", () => {
  const { w } = makeWorld();
  const bareThing = mk(w, OWNER, { at: [0, 0, 0], components: { label: "Bare Mic Stand" } });
  const badNoZone = request(w, OWNER, "create", {
    at: [10, 0, 0],
    components: { "voice-relay": { from: bareThing } },
  });
  ok(!badNoZone.ok, "voice-relay from entity without zone must fail");
  eq(badNoZone.refused.code, "needs", "missing zone -> needs");

  const privateBooth = mk(w, OWNER, {
    at: [0, 0, 10],
    components: {
      zone: { shape: "box", size: [4, 4, 4] },
      "audio-volume": { inOut: 0.5 },
    },
  });
  const badConflict = request(w, OWNER, "create", {
    at: [10, 0, 10],
    components: { "voice-relay": { from: privateBooth } },
  });
  ok(!badConflict.ok, "voice-relay from audio-volume.inOut < 1 must fail");
  eq(badConflict.refused.code, "conflict", "inOut < 1 -> conflict");

  // Valid open stage zone
  const stageId = mk(w, OWNER, {
    at: [0, 0, 0],
    components: {
      label: "Main Stage",
      zone: { shape: "box", size: [6, 4, 6] },
    },
  });

  // Inside a guest plot -> refused plot-restricted!
  const plotId = mk(w, OWNER, {
    at: [20, 0, 0],
    components: {
      zone: { shape: "box", size: [10, 6, 10] },
      plot: { who: "basic", allow: ["looks", "props", "interactive"] },
    },
  });
  const badInPlot = request(w, GUEST_A, "create", {
    at: [20, 0, 0],
    components: { "voice-relay": { from: stageId } },
  });
  ok(!badInPlot.ok, "voice-relay inside plot must fail");
  eq(badInPlot.refused.code, "plot-restricted", "inside plot -> plot-restricted");
  ok(plotId.length > 0);

  // Valid voice-relay outside plot
  const speakerId = mk(w, OWNER, {
    at: [30, 0, 0],
    components: {
      label: "PA Speaker",
      "voice-relay": { from: stageId, volume: 0.8, near: 5, radius: 40, spatial: true, label: "stage PA" },
    },
  });
  const st = w.state();
  // Speaker inside stage [0, 0, 0], listener near PA speaker [32, 0, 0]
  near(voiceRelayReaches(st, [0, 0, 0], [32, 0, 0], false, w.play), 0, 1e-6, "0 before speaker opt-in");
  const activeGain = voiceRelayReaches(st, [0, 0, 0], [32, 0, 0], true, w.play);
  near(activeGain, 0.8, 1e-6, "active relay gain after speaker opt-in");
  // Speaker outside stage -> 0 even if opted in
  near(voiceRelayReaches(st, [10, 0, 0], [32, 0, 0], true, w.play), 0, 1e-6, "0 when speaker outside stage zone");
  // Relay switched off in play overlay -> 0
  near(voiceRelayReaches(st, [0, 0, 0], [32, 0, 0], true, { [`${speakerId}/voice-relay.on`]: false }), 0, 1e-6, "0 when relay off");
});

await T("4. Ephemeral note verb: phase 'on' checks who, maxRange (too-far), and 24/s rate cap; phase 'off' succeeds beyond maxRange & over rate; leave releases all held notes", () => {
  const clock = { t: 1_700_000_000_000 };
  const { w } = makeWorld(clock);
  const noteLog: any[] = [];
  w.onNote = (msg: any) => noteLog.push(msg);

  const pianoId = mk(w, OWNER, {
    at: [0, 0, 0],
    components: {
      label: "Grand Piano",
      instrument: {
        patch: "piano",
        scale: "chromatic",
        maxRange: 4,
        who: "basic",
      },
    },
  });
  const vipInstId = mk(w, OWNER, {
    at: [0, 0, 0],
    components: {
      label: "Builder Organ",
      instrument: { patch: "organ", maxRange: 6, who: "builder" },
    },
  });

  // GUEST_A arrives within range
  ok(request(w, GUEST_A, "move", { to: [1, 0, 0] }).ok);

  // `who` check: GUEST_A (basic) cannot play builder-only organ
  const rWho = request(w, GUEST_A, "note", { id: vipInstId, note: 60, velocity: 0.8, phase: "on" });
  ok(!rWho.ok && rWho.refused.code === "rights", `who refusal expected: ${JSON.stringify(rWho)}`);

  // `maxRange` check: GUEST_B arrives 10 m away (> maxRange 4)
  ok(request(w, GUEST_B, "move", { to: [10, 0, 0] }).ok);
  const rFar = request(w, GUEST_B, "note", { id: pianoId, note: 60, velocity: 0.8, phase: "on" });
  ok(!rFar.ok && rFar.refused.code === "too-far", `too-far expected: ${JSON.stringify(rFar)}`);

  // Rate cap: 24 note-ons in < 1s succeed, 25th is refused with 'rate'
  for (let i = 0; i < NOTE_PLAYER_RATE; i++) {
    clock.t += 10;
    const r = request(w, GUEST_A, "note", { id: pianoId, note: 48 + i, velocity: 0.7, phase: "on" });
    ok(r.ok, `note-on #${i + 1} should succeed: ${JSON.stringify(r)}`);
  }
  const rRate = request(w, GUEST_A, "note", { id: pianoId, note: 72, velocity: 0.7, phase: "on" });
  ok(!rRate.ok && rRate.refused.code === "rate", `25th note-on in 1s must fail rate: ${JSON.stringify(rRate)}`);
  eq(heldNotesOf(w, GUEST_A).length, NOTE_PLAYER_RATE, "24 notes currently held");

  // Move GUEST_A far beyond maxRange (teleport to 25 m away) while still over rate cap:
  // phase: 'off' MUST STILL SUCCEED!
  ok(request(w, GUEST_A, "move", { to: [25, 0, 0], teleport: true }).ok);
  const rOff = request(w, GUEST_A, "note", { id: pianoId, note: 48, phase: "off" });
  ok(rOff.ok, `phase: 'off' must bypass maxRange and rate: ${JSON.stringify(rOff)}`);
  eq(heldNotesOf(w, GUEST_A).length, NOTE_PLAYER_RATE - 1, "note 48 released");

  // `leave` automatically releases all remaining held notes and emits all-notes-off!
  const beforeLeaveCount = noteLog.length;
  const rLeave = request(w, GUEST_A, "leave", {});
  ok(rLeave.ok, `leave failed: ${JSON.stringify(rLeave)}`);
  eq(heldNotesOf(w, GUEST_A).length, 0, "all held notes cleared on leave");
  const offEvents = noteLog.slice(beforeLeaveCount).filter((m) => m.phase === "off" && m.reason === "leave");
  eq(offEvents.length, NOTE_PLAYER_RATE - 1, "all-notes-off emitted for every remaining held note");
});

await T("5. instrument: pentatonic scale snapping, VoicePool oldest-voice stealing at polyphony, and RuleEngine do: 'play' defaulting note: 60", () => {
  // Pentatonic snapping (C major pentatonic: C=0, D=2, E=4, G=7, A=9)
  eq(snapNoteToScale(60, "pentatonic", 0), 60, "C4 stays C4");
  eq(snapNoteToScale(61, "pentatonic", 0), 60, "C#4 snaps down to C4");
  eq(snapNoteToScale(65, "pentatonic", 0), 64, "F4 snaps to E4");
  eq(snapNoteToScale(66, "pentatonic", 0), 67, "F#4 snaps to G4");
  eq(snapNoteToScale(70, "pentatonic", 0), 69, "A#4 snaps to A4");
  eq(snapNoteToScale(71, "pentatonic", 0), 72, "B4 snaps to C5");
  // Transposed pentatonic (rootNote = 2 -> D major pentatonic: D=2, E=4, F#=6, A=9, B=11)
  eq(snapNoteToScale(62, "pentatonic", 2), 62, "D4 stays D4");
  eq(snapNoteToScale(63, "pentatonic", 2), 62, "D#4 snaps to D4");

  // VoicePool oldest-voice stealing at polyphony = 3
  const pool = new VoicePool(3);
  const v1 = pool.noteOn({ note: 60, actor: GUEST_A, now: 100 });
  eq(v1.stolen, null);
  const v2 = pool.noteOn({ note: 64, actor: GUEST_A, now: 200 });
  eq(v2.stolen, null);
  const v3 = pool.noteOn({ note: 67, actor: GUEST_A, now: 300 });
  eq(v3.stolen, null);
  eq(pool.size, 3);
  const v4 = pool.noteOn({ note: 72, actor: GUEST_A, now: 400 });
  ok(v4.stolen !== null, "4th voice must steal oldest");
  eq(v4.stolen!.note, 60, "oldest voice (60) was stolen");
  eq(pool.size, 3);
  eq(pool.active().map((v) => v.note), [64, 67, 72], "active voices after steal");

  // RuleEngine do: "play" on instrument defaults note: 60
  const { w } = makeWorld();
  const played: any[] = [];
  const rules = new RuleEngine(w, { onNote: (ev: any) => played.push(ev) });
  w.onEvent = (ev: any) => rules.onEvent(ev);

  const bellId = mk(w, OWNER, {
    at: [0, 0, 0],
    components: {
      label: "Temple Bell",
      instrument: {
        interactive: false,
        patch: "bell",
        scale: "pentatonic",
        rootNote: 0,
        polyphony: 4,
      },
      "rule:chime": {
        when: { on: "use" },
        do: [{ do: "play" }],
      },
    },
  });

  w.emitEvent({ event: "use", from: bellId, thing: bellId, by: GUEST_A, ts: w.now() });
  eq(played.length, 1, "rule do: 'play' emitted 1 note");
  eq(played[0].id, bellId);
  eq(played[0].note, DEFAULT_PLAY_NOTE, "default note is 60");
  eq(played[0].phase, "on");
});

console.log(`\n[c12-audio-instrument-test] ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

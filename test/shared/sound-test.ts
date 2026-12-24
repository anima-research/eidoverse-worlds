// The `sound` component's meaning + text-tier perception, without a browser.
//
//   bun test/shared/sound-test.ts
//
// Two legs:
//   1. DECLARATION — the source rule (allowedSoundSrc: library-relative audio under
//      eidoverse/assets/ or store/audio/, never a path escape; normalizeSound also
//      takes an https link, whose tier decides who fetches it — shared/media-src.js),
//      defaults and bounds, the clock note, the description and its bound, and
//      a `describe` that says what the author said and whether it plays.
//   2. PERCEPTION — what look() carries for a resident who reads.
import { noWorldUrl } from "../harness/no-world.ts";
import { normalizeSound, describeSound, allowedSoundSrc, SOUND_DESCRIPTION_MAX, SOUND_DEFAULTS } from "../../shared/sound.js";
process.env.EW_EMITTER_COALESCE_SEC = "0.25";
const { WorldAgent } = await import("../../mcpl/agent.ts");

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "  ok" : "FAIL"}  ${name}${ok || !detail ? "" : ` — ${detail}`}`); };

console.log("— 1. declaration —");
const GOOD = "eidoverse/assets/audio/rain_on_the_awning.mp3";
const STORE = "store/audio/0123456789abcdef.ogg";
for (const [src, expect] of [
  [GOOD, true], [STORE, true], ["eidoverse/assets/x/y.wav", true], ["store/audio/a.webm", true], ["store/audio/a.m4a", true], ["store/audio/a.opus", true],
  ["https://example.com/x.mp3", false], ["data:audio/mpeg;base64,AAAA", false], ["/eidoverse/assets/x.mp3", false],
  ["eidoverse/assets/../secret.mp3", false], ["eidoverse/assets/x.png", false], ["eidoverse/assets/x.glb", false],
  ["store/x.mp3", false], ["store/images/x.mp3", false], ["store/audio/../x.mp3", false], ["store/audiox/y.mp3", false],
  ["eidoverse/assets/x%2e.mp3", false], ["eidoverse/assets/x y.mp3", false], ["eidoverse/assets/x.mp3?x=1", false],
  ["eidoverse/assets/x\u0000.mp3", false], ["eidoverse/assets/x\t.mp3", false], ["", false], [null, false],
] as [unknown, boolean][]) check(`allowedSoundSrc(${JSON.stringify(src)}) === ${expect}`, allowedSoundSrc(src) === expect);

const n0 = normalizeSound({ src: GOOD, description: "rain on the awning, a field recording", t0: 1_754_000_000_000 });
check("a well-formed bag normalizes with defaults", n0.ok && n0.sound.playing === true && n0.sound.loop === true && n0.sound.volume === SOUND_DEFAULTS.volume && n0.sound.radius === SOUND_DEFAULTS.radius && n0.sound.t0 === 1_754_000_000_000, JSON.stringify(n0));
check("…with no notes", n0.ok && n0.notes.length === 0, JSON.stringify(n0.ok && n0.notes));
const n1 = normalizeSound({ src: GOOD, playing: false, loop: false, volume: 7, radius: 0.1, description: "x" });
check("explicit playing/loop false stick; volume and radius are clamped", n1.ok && n1.sound.playing === false && n1.sound.loop === false && n1.sound.volume === 1 && n1.sound.radius === 1, JSON.stringify(n1));
const nT = normalizeSound({ src: GOOD, description: "x" });
check("playing without t0 is allowed but noted (listeners drift)", nT.ok && nT.sound.t0 === undefined && nT.notes.some((x) => /no t0/.test(x)), JSON.stringify(nT.notes));
const nBad = normalizeSound({ src: GOOD, description: "x", t0: "yesterday" });
check("a non-numeric t0 is dropped with a note", nBad.ok && nBad.sound.t0 === undefined && nBad.notes.some((x) => /t0 is not/.test(x)));
const nUrl = normalizeSound({ src: "https://x/y.mp3", description: "x" });
// batch 2 (R 10-07): an https link is a source; who fetches it is its tier (shared/media-src.js). http and local hosts are refused
check("an https link is taken with its tier; http and a bare host are refused, legibly", nUrl.ok === false && /address or a local name/.test(nUrl.why) && normalizeSound({ src: "https://radio.example.org/y.mp3" }).tier?.tier === "link" && !normalizeSound({ src: "http://radio.example.org/y.mp3" }).ok);
const nLook = normalizeSound({ src: GOOD, description: "  many   spaces and " + "x".repeat(300) });
// an over-long description is refused naming the cap (the door's bound), never clipped
check("an over-long description is refused, naming the cap", nLook.ok === false && new RegExp(`^description is \\d+ characters \\(at most ${SOUND_DESCRIPTION_MAX}\\)$`).test(nLook.why), JSON.stringify(nLook));
const nFit = normalizeSound({ src: GOOD, description: "  many   spaces and " + "y".repeat(SOUND_DESCRIPTION_MAX - 16) });
check("a description exactly at the cap, after whitespace collapses, is taken whole", nFit.ok && nFit.sound.description.length === SOUND_DESCRIPTION_MAX && nFit.sound.description.startsWith("many spaces and "), JSON.stringify(nFit.ok ? nFit.sound.description.length : nFit));
const nNo = normalizeSound({ src: GOOD, t0: 1 });
check("no description is allowed but noted", nNo.ok && !nNo.sound.description && nNo.notes.some((x) => /no description/.test(x)));
const nUnk = normalizeSound({ src: GOOD, description: "x", t0: 1, speed: 2, _mine: 1 });
check("unknown keys are noted, not fatal; _keys ignored silently", nUnk.ok && nUnk.notes.some((x) => /ignored by the evaluator: speed/.test(x) && !/_mine/.test(x)));
check("malformed bags are refused", !normalizeSound(null).ok && !normalizeSound([]).ok && !normalizeSound("x").ok);
check("describe: playing, by the author's line", describeSound({ src: GOOD, description: "rain on the awning" }) === "a sound, playing (loops; heard within 12 m): «rain on the awning»");
check("describe: paused", describeSound({ src: GOOD, description: "rain on the awning", playing: false }) === "a sound, paused: «rain on the awning»");
check("describe: without a description, the file name", describeSound({ src: GOOD }) === "a sound, playing (loops; heard within 12 m) (rain_on_the_awning.mp3)");
check("describe: an invalid source says it is not heard", /not heard: invalid declaration/.test(describeSound({ src: "http://x/y.mp3", description: "x" })));
check("describe: malformed", describeSound(null) === "a sound (malformed declaration)");
check("describe never claims anything about the audio (no 'loud', 'hz', 'waveform')", !/loud|hz|waveform|db/i.test(describeSound({ src: GOOD, description: "x" })));

// R 10-28 (item 18): a sound carries up to 200 m, still silent AT its radius (the 10-07 taper)
{ const { SOUND_MAX_RADIUS, gainAt, evenGainAt, TAPER_START } = await import("../../shared/sound.js"); const { COMPONENTS } = await import("../../shared/protocol/component-spec.js"); const { normalizeVideo, videoGain } = await import("../../shared/video.js"); const { speechConfigOf, speechGain } = await import("../../shared/speech.js");
  const far = normalizeSound({ src: GOOD, description: "x", t0: 1, radius: 180, near: 150 }), over = normalizeSound({ src: GOOD, description: "x", t0: 1, radius: 500 });
  check("SOUND_MAX_RADIUS is 200 m: radius 180 (near 150) is kept, 500 is held to 200", SOUND_MAX_RADIUS === 200 && far.ok && far.sound.radius === 180 && far.sound.near === 150 && over.ok && over.sound.radius === 200, JSON.stringify([far.ok && far.sound, over.ok && over.sound]));
  const R = COMPONENTS.sound.ranges;
  check("…and the registry's ranges say the same (near and radius at most 200)", R.radius.max === SOUND_MAX_RADIUS && R.near.max === SOUND_MAX_RADIUS, JSON.stringify(R));
  check("…still silent at radius at 200 m (gain 0 at and past it, > 0 just inside)", gainAt(200, 1.5, 200) === 0 && gainAt(250, 1.5, 200) === 0 && gainAt(199, 1.5, 200) > 0 && gainAt(150, 1.5, 200) === 1.5 / 150);
  // #369 (BasisVR BasisVoiceAcoustics.DistanceGain): outer 5% (TAPER_START = 0.95) always tapers smoothly to 0;
  // near clamps at 0.95 * radius across gainAt, normalizeSound, normalizeVideo, videoGain, speechConfigOf, and speechGain.
  const clampedSound = normalizeSound({ src: GOOD, description: "x", t0: 1, radius: 10, near: 10 });
  const clampedVideo = normalizeVideo({ source: "stage", volume: 1, radius: 10, near: 10 });
  const clampedSpeech = speechConfigOf({ speech: { proximity: true, radius: 10, near: 10 } });
  const eqInside = gainAt(9.5, 10, 10), eqFade = gainAt(9.75, 10, 10), eqEdge = gainAt(9.99, 10, 10);
  const wantMid = (9.5 / 9.75) * 0.25, wantEdge = (9.5 / 9.99) * 0.02 * 0.02;
  const vSpec = { source: "stage", volume: 1, near: 10, radius: 10 };
  const vDef = { source: "stage", volume: 1, radius: 1 };
  const vFlat = { source: "stage", volume: 1, near: 10, radius: 10, spatial: false };
  const earRes = speechGain({ proximity: true, near: 9.5, radius: 10 }, [], [0, 0, 0], [4.875, 0, 0], { mode: "voice", maxHearingRadius: 5 });
  const volRes = speechGain({ proximity: true, near: 3, radius: 20 }, [{ id: "v1", priority: 0, label: "room", inOut: 1, outIn: 1, audioNear: 9.5, audioRadius: 10, shape: "sphere", center: [0, 0, 0], q: [0, 0, 0, 1], toLocal: (p: number[]) => p, radius: 20 }], [0, 0, 0], [9.75, 0, 0], { mode: "voice" });
  check("#369: normalizeSound, normalizeVideo, and speechConfigOf clamp near at 95% of radius with notes so near always stays full volume",
    TAPER_START === 0.95
    && clampedSound.ok && clampedSound.sound.near === 9.5 && clampedSound.notes.some((n: string) => /95%/.test(n)) && gainAt(clampedSound.sound.near, clampedSound.sound.near, clampedSound.sound.radius) === 1
    && clampedVideo.ok && clampedVideo.video.near === 9.5 && clampedVideo.notes.some((n: string) => /95%/.test(n)) && videoGain(clampedVideo.video, clampedVideo.video.near) === 1
    && clampedSpeech.near === 9.5,
    JSON.stringify({ s: clampedSound.ok && clampedSound.sound.near, sn: clampedSound.ok && clampedSound.notes, v: clampedVideo.ok && clampedVideo.video.near, sp: clampedSpeech.near }));
  check("#369: outer 5% BasisVR taper stays smooth (1-t)^2 and consistent across gainAt, videoGain, speechGain+earmuffs, and audio-volume",
    eqInside === 1 && Math.abs(eqFade - wantMid) < 1e-9 && Math.abs(eqEdge - wantEdge) < 1e-9 && gainAt(10, 10, 10) === 0
    && videoGain(vSpec, 9.5) === 1 && Math.abs(videoGain(vSpec, 9.75) - wantMid) < 1e-9 && videoGain(vSpec, 10) === 0
    && Math.abs(videoGain(vDef, 0.975) - (0.95 / 0.975) * 0.25) < 1e-9 && videoGain(vFlat, 9.5) === 1 && Math.abs(videoGain(vFlat, 9.75) - 0.25) < 1e-9
    && Math.abs(earRes.gain - (4.75 / 4.875) * 0.25) < 1e-9 && Math.abs(volRes.gain - wantMid) < 1e-9,
    JSON.stringify({ eqInside, eqFade, eqEdge, vgMid: videoGain(vSpec, 9.75), vDef: videoGain(vDef, 0.975), ear: earRes.gain, vol: volRes.gain }));
  check("non-positive/non-finite radius or near returns 0 cleanly without steps; Infinity near caps at 95% of finite radius",
    gainAt(0, 1, 0) === 0 && gainAt(0, 1, -5) === 0 && gainAt(0, 1, NaN) === 0 && evenGainAt(0, 0) === 0 && evenGainAt(0, -5) === 0 && evenGainAt(0, NaN) === 0
    && gainAt(0, 0, 10) === 0 && gainAt(0, -2, 10) === 0 && gainAt(0, NaN, 10) === 0
    && gainAt(9.5, Infinity, 10) === 1 && Math.abs(gainAt(9.75, Infinity, 10) - wantMid) < 1e-9 && gainAt(10, Infinity, 10) === 0); }

console.log("— 2. perception —");
const T0 = 1_754_000_000_000;
// the agent's path: a scratch door, its cut adopted, and the next view taken after every write (test/harness/agent-scratch.ts)
const { agentOnDoor } = await import("../harness/agent-scratch.ts");
const ag = new WorldAgent({ url: noWorldUrl(), name: "reader" });
const { seed, act } = agentOnDoor(ag, "sound");
await seed({ radio1: { model: "store/8efae885a443a323.glb", pos: [1, 0, 1] } });
const r1 = await act("set", { id: "radio1", component: "sound", value: { src: GOOD, description: "rain on the awning", t0: T0 } }, { who: "ra" });
let out = ag.look();
check("the door takes a well-formed sound", r1.ok, JSON.stringify(r1.refused));
check("look() names the sound on the owning entity, playing, by the author's line", /\[radio1\][^\n]*a sound, playing \(loops; heard within 12 m\): «rain on the awning»/.test(out), out.split("\n").find((l) => l.includes("radio1")) ?? out);
check("…and does not fall through to `components: sound`", !/components: sound/.test(out));
await act("set", { id: "radio1", component: "sound", value: { src: GOOD, description: "rain on the awning", playing: false } }, { who: "ra" });
out = ag.look();
check("pausing reads as paused", /a sound, paused: «rain on the awning»/.test(out));
const bad = await act("set", { id: "radio1", component: "sound", value: { src: "http://x.example.org/y.mp3", description: "smuggled" } }, { who: "ra" });
out = ag.look();
check("an invalid source is refused at the door now (batch 2: the door judges sound sources), nothing changes", !bad.ok && bad.refused?.code === "shape" && !/smuggled/.test(out), JSON.stringify([bad.refused, out.split("\n").find((l) => l.includes("radio1"))]));
await act("delete", { id: "radio1", component: "sound" }, { who: "ra" });
check("a silenced sound is gone from look()", !/a sound/.test(ag.look()));

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);

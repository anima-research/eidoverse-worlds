// test/client/sound-listener-test.ts — the audio listener follows the camera whether or not a placed sound is playing,
// so a world whose only audio is a video screen hears it from where the viewer stands (#332, in-shape 1). And a page
// with no audio context yet gets none from the tick.
//   bun test/client/sound-listener-test.ts
import path from "node:path";
import { plugin } from "bun";
import { stubResolve } from "../harness/stub.ts";
import { ENGINE } from "../gate/common.ts";
import { suite } from "../gate/suite.ts";

plugin({ name: "sound-listener-stubs", setup(b) {
  for (const m of ["core", "base", "world", "server-clock", "audio/audio-unlock", "audio/voice-consent", "edit/inspect", "ui/ui", "media-prefs"])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: path.join(ENGINE, "test/stubs/sound-listener-stub.mjs") }));
} });

const param = () => ({ value: 0 });
class FakeAudioContext {
  state = "running";
  destination = {};
  listener = { positionX: param(), positionY: param(), positionZ: param(), forwardX: param(), forwardY: param(), forwardZ: param(), upX: param(), upY: param(), upZ: param() };
  createGain() { return { gain: param(), connect() {}, disconnect() {} }; }
  createDynamicsCompressor() { return { threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(), connect() {}, disconnect() {} }; }
  createPanner() { return { panningModel: "", distanceModel: "", refDistance: 1, maxDistance: 100, rolloffFactor: 0, positionX: param(), positionY: param(), positionZ: param(), connect() {}, disconnect() {} }; }
  createMediaElementSource() { return { connect() {}, disconnect() {} }; }
  resume() { return Promise.resolve(); }
}
class FakeAudio {
  src = ""; crossOrigin = ""; preload = ""; loop = false; playbackRate = 1; duration = 10; currentTime = 0; paused = true; muted = false; volume = 1;
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  removeAttribute() {}
  addEventListener() {}
}
const madeAudios: FakeAudio[] = [];
(globalThis as any).window = globalThis;
(globalThis as any).AudioContext = FakeAudioContext;
(globalThis as any).Audio = class extends FakeAudio { constructor() { super(); madeAudios.push(this); } };

const S = suite("sound-listener");
const AC = await import(path.join(ENGINE, "client/lib/audio/audio-ctx.js"));
const SO = await import(path.join(ENGINE, "client/lib/realize/sounds.js"));

SO.tickSounds();
S.check("with no audio context yet, the tick makes none", AC.audioContextState() === "none", AC.audioContextState());

const L = AC.audioContext().listener;
SO.tickSounds();
const at = [L.positionX.value, L.positionY.value, L.positionZ.value], fwd = [L.forwardX.value, L.forwardY.value, L.forwardZ.value], up = [L.upX.value, L.upY.value, L.upZ.value];
S.check("with a context and no sound playing, the listener is at the camera, facing where it faces", at.join() === "1,2,3" && fwd.join() === "0,0,-1" && up.join() === "0,1,0", { at, fwd, up });

// Out-of-earshot sounds pause instead of decoding forever at gain 0, and resync on return.
const ST = await import(path.join(ENGINE, "test/stubs/sound-listener-stub.mjs"));
const atPos = (p: [number, number, number]) => ({ getWorldPosition: (v: any) => v.set(p[0], p[1], p[2]) });
{
  const pos: [number, number, number] = [1, 2, 3];
  ST.entities.set("radio", atPos(pos));
  ST.setServerNow(1000);
  ST.bus.emit("comp", { id: "radio", type: "sound", data: { src: "store/audio/a.mp3", playing: true, loop: true, radius: 10, near: 2, volume: 1, t0: 1000 } });
  const el = madeAudios.at(-1)!;
  SO.tickSounds();
  const heardNear = !el.paused;
  pos[0] = 200; // far beyond radius 10
  ST.setServerNow(4500);
  SO.tickSounds();
  const pausedFar = el.paused;
  pos[0] = 2; // back in earshot at t = 7500 (elapsed 6.5 s of 10 s loop)
  ST.setServerNow(7500);
  SO.tickSounds();
  const resumedAt = !el.paused && Math.abs(el.currentTime - 6.5) < 1e-6;
  S.check("out-of-earshot looping sound pauses and resyncs to server playhead on return",
    heardNear && pausedFar && resumedAt, { heardNear, pausedFar, paused: el.paused, currentTime: el.currentTime });
}
{
  const pos: [number, number, number] = [200, 2, 3];
  ST.entities.set("bell", atPos(pos));
  ST.setServerNow(1000);
  ST.bus.emit("comp", { id: "bell", type: "sound", data: { src: "store/audio/b.mp3", playing: true, loop: false, radius: 10, near: 2, volume: 1, t0: 1000 } });
  const el = madeAudios.at(-1)!;
  SO.tickSounds();
  const pausedFar = el.paused;
  pos[0] = 2; // walk into earshot after the 10 s one-shot has already finished (t = 15000)
  ST.setServerNow(15000);
  SO.tickSounds();
  S.check("one-shot that finished while out of earshot stays paused on return",
    pausedFar && el.paused, { pausedFar, paused: el.paused });
  // Re-rung while still far away, then walked up to: plays at new playhead
  pos[0] = 200;
  ST.setServerNow(20000);
  ST.bus.emit("comp", { id: "bell", type: "sound", data: { src: "store/audio/b.mp3", playing: true, loop: false, radius: 10, near: 2, volume: 1, t0: 20000 } });
  pos[0] = 2;
  ST.setServerNow(22000);
  SO.tickSounds();
  S.check("finished one-shot re-rung while far away plays on return at the new playhead",
    !el.paused && Math.abs(el.currentTime - 2) < 1e-6, { paused: el.paused, currentTime: el.currentTime });
}

// audio-unlock.js: paused (__ewWantPlay=false) drops with no banner/retry; wanted AbortError stays held without banner
{
  const r = Bun.spawnSync(["bun", "-e", `
    const { mock } = await import("bun:test");
    const path = await import("node:path");
    const chats = [], listeners = [];
    mock.module(path.resolve("client/lib/ui/chat.js"), () => ({ logChat: (_w, m) => chats.push(m) }));
    globalThis.addEventListener = (e, fn) => listeners.push({ e, fn });
    globalThis.removeEventListener = () => {};
    const { playWhenAllowed } = await import(path.resolve("client/lib/audio/audio-unlock.js"));
    let farPlays = 0;
    const farAbort = { play: () => { farPlays++; return Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })); } };
    playWhenAllowed(farAbort, "far-radio");
    farAbort.__ewWantPlay = false; // paused while loading
    await Promise.resolve(); await Promise.resolve();
    const afterFar = { chats: chats.length, listeners: listeners.length };
    let voicePlays = 0;
    const wantedAbort = { play: () => { voicePlays++; return voicePlays === 1 ? Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })) : Promise.resolve(); } };
    playWhenAllowed(wantedAbort, "voice");
    await Promise.resolve(); await Promise.resolve();
    const afterWantedAbort = { chats: chats.length, listeners: listeners.length };
    for (const l of listeners.filter((x) => x.e === "click")) l.fn();
    await Promise.resolve();
    console.log(JSON.stringify({ afterFar, afterWantedAbort, farPlays, voicePlays }));
  `], { stdout: "pipe", stderr: "pipe" });
  const got = JSON.parse(r.stdout.toString().trim().split("\n").pop() || "{}");
  S.check("audio-unlock drops paused far sound silently, while wanted AbortError stays held without banner and retries on click",
    got.afterFar?.chats === 0 && got.afterFar?.listeners === 0 && got.afterWantedAbort?.chats === 0 && got.farPlays === 1 && got.voicePlays === 2,
    JSON.stringify(got) + (r.stderr.toString() || ""));
}

console.log(`\n  ${S.pass} passed, ${S.fail} failed`);
if (S.fail) process.exit(1);

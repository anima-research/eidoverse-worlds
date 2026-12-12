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
  for (const m of ["core", "base", "world", "serverclock", "audio/audiounlock", "audio/voiceconsent", "edit/inspect", "ui/ui", "mediaprefs", "ui/markup"])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: path.join(ENGINE, "test/stubs/sound-listener-stub.mjs") }));
} });

const param = () => ({ value: 0 });
class FakeAudioContext {
  state = "running";
  listener = { positionX: param(), positionY: param(), positionZ: param(), forwardX: param(), forwardY: param(), forwardZ: param(), upX: param(), upY: param(), upZ: param() };
  resume() { return Promise.resolve(); }
}
(globalThis as any).window = globalThis;
(globalThis as any).AudioContext = FakeAudioContext;

const S = suite("sound-listener");
const AC = await import(path.join(ENGINE, "client/lib/audio/audioctx.js"));
const SO = await import(path.join(ENGINE, "client/lib/realize/sounds.js"));

SO.tickSounds();
S.check("with no audio context yet, the tick makes none", AC.audioContextState() === "none", AC.audioContextState());

const L = AC.audioContext().listener;
SO.tickSounds();
const at = [L.positionX.value, L.positionY.value, L.positionZ.value], fwd = [L.forwardX.value, L.forwardY.value, L.forwardZ.value], up = [L.upX.value, L.upY.value, L.upZ.value];
S.check("with a context and no sound playing, the listener is at the camera, facing where it faces", at.join() === "1,2,3" && fwd.join() === "0,0,-1" && up.join() === "0,1,0", { at, fwd, up });

console.log(`\n  ${S.pass} passed, ${S.fail} failed`);
if (S.fail) process.exit(1);

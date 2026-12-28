// typing-pill-test — a relayed typing frame reaches the page's pill: net.js's dispatch of {type: "typing", id} sets the
// remote body's nameplate (avatar.js setTyping → nameplate.js setTyping), and the plate's per-frame step draws the pill
// for that window and takes it down after. Last, the plate, pill and bubble sprites' depth settings (what covers what).
// The door's side (mcpl/typing-relay.ts) is typing-relay-test's.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/typing-pill-test.ts
import { fileURLToPath } from "node:url";
import { plugin } from "bun";
import { stubResolve } from "../harness/stub.ts";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({
  name: "typing-pill-stubs",
  setup(b) {
    stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: here("../stubs/core-stub.mjs") }));
    stubResolve(b, /^(\.\.?\/)+assets\.js$/, () => ({ path: here("../stubs/assets-stub.mjs") }));
    stubResolve(b, /^(\.\.?\/)+(render\/)?load-work\.js$/, () => ({ path: here("../stubs/load-work-stub.mjs") }));
  },
});
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";
import { suite } from "../gate/suite.ts";
import { withFakeClock } from "../harness/fake-clock.ts";
GlobalRegistrator.register();
globalThis.fetch = (() => new Promise(() => {})) as any;
(globalThis as any).Path2D ??= class Path2D { constructor(public d?: string) {} roundRect() {} };
const drawn: [string, any[]][] = [];
const ctx2d = new Proxy({}, { get: (_, k) => (k === "measureText" ? () => ({ width: 120, actualBoundingBoxAscent: 30, actualBoundingBoxDescent: 8 })
  : (...a: any[]) => { drawn.push([String(k), a]); }) });   // measureText: the name plate and a bubble size themselves by it
(HTMLCanvasElement.prototype as any).getContext = () => ctx2d;

const { THREE } = await import("../stubs/core-stub.mjs") as any;
const { Avatar } = await import("../../client/lib/avatar/avatar.js");
const { Nameplate } = await import("../../client/lib/avatar/nameplate.js");
const net: any = await import("../../client/lib/net.js");

const S = suite("typing-pill");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// a remote body: the real Avatar's setTyping and the real Nameplate's, on a plate whose placement (measured against a
// rig, plateanchor-test's) is held still
const remoteBody = (id: string) => {
  const a: any = Object.assign(Object.create(Avatar.prototype), { id, root: new THREE.Object3D() });
  const label = new THREE.Sprite(new THREE.SpriteMaterial());
  a.plate = Object.assign(Object.create(Nameplate.prototype), { a, label, bubble: null, typing: null, _typingUntil: 0, _typingDrawAt: 0, _ownClear: 0, _looked: 0, _sight: true, _sightAt: 0, _shown: 1,
    _placePlate() {}, _liftPlateForView() {} });
  a.root.add(label);
  return a;
};
const bo = remoteBody("bo"), mine = remoteBody("me");
const remotes = new Map<string, any>([["bo", { avatar: bo }], ["me", { avatar: mine }]]);
net.wireNet({ participants: { remotes } });
net.net.myId = "me";
const pill = (a: any, now: number) => { a.plate.update(1 / 60, now); return !!a.plate.typing?.visible; };

const t0 = performance.now();
check("(setup) no frame yet: no pill", !pill(bo, t0));
const t1 = performance.now();
withFakeClock(t1, () => net._dispatch({ type: "typing", id: "bo", to: null }));
check("a relayed typing frame puts the pill up over that body", pill(bo, t1), JSON.stringify({ until: bo.plate._typingUntil, typing: !!bo.plate.typing }));
check("…and keeps it up for the frame's window (4 s)", pill(bo, t1 + 3999), bo.plate._typingUntil - t1);
check("…then takes it down when no frame renews it", !pill(bo, t1 + 4000), bo.plate._typingUntil - t1);
const t2 = t1 + 5000; drawn.length = 0;
withFakeClock(t2, () => net._dispatch({ type: "typing", id: "bo", to: null, state: "mic" }));
const micUp = pill(bo, t2);
const waves = drawn.filter(([k, a]) => k === "arc" && a[0] === 2 && a[1] === 0).map(([, a]) => a[2]), dots = drawn.filter(([k, a]) => k === "arc" && a[1] === 28 && a[2] === 5).length, icon = drawn.filter(([k, a]) => k === "stroke" && a[0] instanceof Path2D).length;
check("a frame with state mic shows the mic pill", micUp && bo.plate._typingState === "mic" && icon > 0 && JSON.stringify(waves) === "[15,20]" && dots === 0, JSON.stringify({ state: bo.plate._typingState, icon, waves, dots }));
// the speaker stops: 'off' takes the pill down on the next frame, not after the 4 s window, and shows no composing dots
// (voice-mouths.js sends it as the room stops hearing you)
withFakeClock(t2 + 100, () => net._dispatch({ type: "typing", id: "bo", to: null, state: "off" }));
check("a frame with state off takes the pill down at once (no composing dots for the rest of the 4 s)",
  !pill(bo, t2 + 101) && bo.plate._typingState === null, JSON.stringify({ state: bo.plate._typingState, until: bo.plate._typingUntil - t2 }));
net._dispatch({ type: "typing", id: "me", to: null });
check("your own relayed frame draws no pill over your body (the world echoes it)", !pill(mine, performance.now()) && mine.plate._typingUntil === 0, String(mine.plate._typingUntil));

// What covers what, as far as the sprites' own settings say it (nameplate-card-probe rendered it until 12-06; no gated row
// renders it now): the name plate and the pill test depth, so a wall hides them, write none, and draw at a depth pulled
// toward the eye by plateClear (nameplate.js PLATE_DEPTH), so their own body's head does not cut them; a speech bubble
// skips the depth test, so no wall or body hides it. Whether the pull is ENOUGH, and pixels, are not asserted here.
bo.plate.repaintLabel(); bo.plate.say("hello");
{ const lab = bo.plate.label, pil = bo.plate.typing, bub = bo.plate.bubble;
  const d = (s: any) => s && { test: s.material.depthTest, write: s.material.depthWrite, pull: !!s.material.depthNode, clear: s.userData.plateClear, order: s.renderOrder };
  check("plate depth: the plate and the pill hide behind a wall and are pulled clear of their own body; a bubble skips the depth test",
    lab.material.depthTest === true && lab.material.depthWrite === false && !!lab.material.depthNode && lab.userData.plateClear > 0 && lab.occlusionTest === true
      && pil?.material.depthTest === true && pil.material.depthWrite === false && !!pil.material.depthNode
      && bub?.material.depthTest === false,
    JSON.stringify({ plate: d(lab), pill: d(pil), bubble: d(bub) })); }

// ---- Streaming speech bubble (#33: caption with state streaming / aborted / durable say handoff) ----
{
  const { bus } = await import("../../client/lib/base.js") as any;
  const captions: any[] = [];
  bus.on("caption", (ev: any) => captions.push(ev));
  const t3 = t2 + 10_000;
  withFakeClock(t3, () => {
    net._dispatch({ type: "caption", id: "bo", text: "Hello wor", utt: 4, state: "streaming" });
  });
  check("net caption dispatch forwards utt and state on the bus",
    captions.length === 1 && captions[0].actor === "bo" && captions[0].utt === 4 && captions[0].state === "streaming",
    JSON.stringify(captions));

  drawn.length = 0;
  withFakeClock(t3, () => bo.say("Hello wor", { utt: 4, state: "streaming" }));
  const streamTexts = drawn.filter(([k]) => k === "fillText").map(([, a]) => a[0]);
  check("streaming bubble draws text with cursor and tracks utt/state",
    bo.plate._bubbleState === "streaming" && bo.plate._bubbleUtt === 4 && streamTexts.some((s: string) => s.includes("Hello wor ▍")),
    JSON.stringify({ state: bo.plate._bubbleState, utt: bo.plate._bubbleUtt, texts: streamTexts }));

  // Barge-in / abort with empty text preserves shown text with an interrupted seam, stops lip motion,
  // and draws nothing for a listener who never saw the streaming bubble
  drawn.length = 0;
  withFakeClock(t3 + 200, () => bo.say("", { utt: 4, state: "aborted" }));
  const cancelTexts = drawn.filter(([k]) => k === "fillText").map(([, a]) => a[0]);
  const latecomer = remoteBody("late");
  drawn.length = 0;
  withFakeClock(t3 + 200, () => latecomer.say("", { utt: 4, state: "aborted" }));
  check("empty-text aborted preserves shown text with trailing em-dash (no label), clears speakUntil, and draws nothing for a latecomer",
    bo.plate._bubbleState === "aborted" && bo.speakUntil === 0
      && cancelTexts.some((s: string) => s.includes("Hello wor—"))
      && !cancelTexts.some((s: string) => /interrupted/i.test(s))
      && !latecomer.bubble && drawn.length === 0,
    JSON.stringify({ state: bo.plate._bubbleState, speakUntil: bo.speakUntil, texts: cancelTexts, lateBubble: !!latecomer.bubble }));

  // S1: an abort for another stream (older or non-matching utt) must NOT seam the live streaming bubble
  withFakeClock(t3 + 300, () => bo.say("Live stream two", { utt: 5, state: "streaming" }));
  drawn.length = 0;
  withFakeClock(t3 + 350, () => {
    bo.say("", { utt: 4, state: "aborted" });
    bo.say("", { utt: 99, state: "aborted" });
  });
  check("abort for another stream utt does not seam the active streaming bubble",
    bo.plate._bubbleState === "streaming" && bo.plate._bubbleUtt === 5 && drawn.length === 0,
    JSON.stringify({ state: bo.plate._bubbleState, utt: bo.plate._bubbleUtt, draws: drawn.length }));

  // Canonical durable say (carrying NO utt) cleanly replaces an active streaming bubble,
  // and a subsequent newer stream opens cleanly afterwards
  withFakeClock(t3 + 500, () => bo.say("Thinking...", { utt: 5, state: "streaming" }));
  drawn.length = 0;
  withFakeClock(t3 + 600, () => bo.say("Final canonical reply."));
  const finalTexts = drawn.filter(([k]) => k === "fillText").map(([, a]) => a[0]);
  withFakeClock(t3 + 800, () => bo.say("Next thought", { utt: 6, state: "streaming" }));
  check("durable say (no utt) cleanly replaces a streaming bubble, and a newer stream opens afterwards",
    finalTexts.some((s: string) => s === "Final canonical reply.")
      && bo.plate._bubbleState === "streaming" && bo.plate._bubbleUtt === 6,
    JSON.stringify({ state: bo.plate._bubbleState, utt: bo.plate._bubbleUtt, finalTexts }));

  // Real browser wiring (net._dispatch -> bus 'caption'/'speech' -> client/lib/audio/voice-mouths.js -> Avatar -> Nameplate):
  // proves streaming (▍), empty-text abort (—), durable say replacement (no utt), and 12+ line '▴ …' overflow all work end-to-end.
  const vmBody = remoteBody("vm");
  const vmRemotes = new Map([["vm", { avatar: vmBody }]]);
  const vmSpoke: [string, number][] = [];
  mock.module(here("../../client/lib/audio/mic-state.js"), () => ({ micOn: () => false, isMuted: () => false, micAnalyserLevel: () => 0 }));
  mock.module(here("../../client/lib/player/remotes.js"), () => ({ remotes: vmRemotes, noteSpeaking: (id: string, ms: number) => { vmSpoke.push([id, ms]); } }));
  mock.module(here("../../client/lib/player/my-body.js"), () => ({ getMe: () => null }));
  await import("../../client/lib/audio/voice-mouths.js");

  drawn.length = 0;
  withFakeClock(t3 + 1000, () => net._dispatch({ type: "caption", id: "vm", text: "Hello live", utt: 1, state: "streaming" }));
  const vmStreamTexts = drawn.filter(([k]) => k === "fillText").map(([, a]) => a[0]);
  const vmStreamState = vmBody.plate._bubbleState;

  drawn.length = 0;
  vmSpoke.length = 0;
  withFakeClock(t3 + 1100, () => net._dispatch({ type: "caption", id: "vm", text: "", utt: 1, state: "aborted" }));
  const vmAbortTexts = drawn.filter(([k]) => k === "fillText").map(([, a]) => a[0]);
  const vmAbortState = vmBody.plate._bubbleState;
  const vmAbortSpoke = vmSpoke.length;

  const longStream = Array.from({ length: 14 }, (_, i) => `segment${String(i + 1).padStart(2, "0")} twentysevencharslongword`).join(" ") + " NEWESTWORD";
  drawn.length = 0;
  withFakeClock(t3 + 1200, () => net._dispatch({ type: "caption", id: "vm", text: longStream, utt: 2, state: "streaming" }));
  const longStreamTexts = drawn.filter(([k]) => k === "fillText").map(([, a]) => a[0]);
  // N1: wrong-utt abort through net._dispatch -> voice-mouths.js must NOT seam active utt 2 (pins utt forwarding in voice-mouths.js)
  drawn.length = 0;
  withFakeClock(t3 + 1250, () => net._dispatch({ type: "caption", id: "vm", text: "", utt: 9, state: "aborted" }));
  const wrongUttAbortDraws = drawn.length;
  const stateAfterWrongUtt = vmBody.plate._bubbleState;
  drawn.length = 0;
  withFakeClock(t3 + 1300, () => bus.emit("speech", { actor: "vm", text: longStream }));
  const longFinalTexts = drawn.filter(([k]) => k === "fillText").map(([, a]) => a[0]);
  check("browser wiring (net._dispatch / bus 'speech' -> voicemouths.js -> Nameplate): streaming cursor, utt-guarded abort seam (no noteSpeaking), overflow '▴ …', and durable say replacement",
    vmStreamState === "streaming" && vmStreamTexts.some((s: string) => s.includes("Hello live ▍"))
      && vmAbortState === "aborted" && vmAbortTexts.some((s: string) => s.includes("Hello live—")) && vmAbortSpoke === 0
      && wrongUttAbortDraws === 0 && stateAfterWrongUtt === "streaming"
      && longStreamTexts.length === 9 && longStreamTexts[0] === "▴ …"
      && longStreamTexts.some((s: string) => s.includes("NEWESTWORD ▍"))
      && !longStreamTexts.some((s: string) => s.includes("segment01"))
      && vmBody.plate._bubbleState === null
      && longFinalTexts.length === 9 && longFinalTexts[longFinalTexts.length - 1] === "▾ more in chat"
      && longFinalTexts[0].includes("segment01")
      && !longFinalTexts.some((s: string) => s.includes("NEWESTWORD")),
    JSON.stringify({ vmStreamState, vmStreamTexts, vmAbortState, vmAbortTexts, vmAbortSpoke, wrongUttAbortDraws, stateAfterWrongUtt, longStreamTexts, longFinalTexts }));

  // Nameplate TTL backstop (with no server stream tracker): streaming bubble expires at +18 s, aborted bubble at +5 s.
  const ttlBody = remoteBody("ttl");
  withFakeClock(t3 + 2000, () => ttlBody.say("Still talking", { utt: 1, state: "streaming" }));
  const upAt17 = (() => { ttlBody.plate.update(1 / 60, t3 + 19_000); return !!ttlBody.plate.bubble; })();
  const goneAt19 = (() => { ttlBody.plate.update(1 / 60, t3 + 21_000); return !ttlBody.plate.bubble; })();
  withFakeClock(t3 + 22_000, () => { ttlBody.say("Cut short", { utt: 2, state: "streaming" }); ttlBody.say("", { utt: 2, state: "aborted" }); });
  const abortUpAt4 = (() => { ttlBody.plate.update(1 / 60, t3 + 26_000); return !!ttlBody.plate.bubble; })();
  const abortGoneAt6 = (() => { ttlBody.plate.update(1 / 60, t3 + 28_000); return !ttlBody.plate.bubble; })();
  check("Nameplate TTL expires an unclosed streaming bubble after 18 s and an aborted bubble after 5 s",
    upAt17 && goneAt19 && abortUpAt4 && abortGoneAt6,
    JSON.stringify({ upAt17, goneAt19, abortUpAt4, abortGoneAt6 }));
}

S.done();

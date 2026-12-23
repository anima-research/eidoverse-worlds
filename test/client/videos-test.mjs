// videos.js, executed: what each viewer's own screens do, on a stubbed browser boundary. Moved down from video-probe
// (#367, #499): these rows are client logic with no media in them, and a real appliance and Chrome only made them slow.
//   S1  five screens: four offer, the fifth says blocked and offers nothing; a freed slot goes to the blocked screen
//   S2  one page's offers leave at least OFFER_GAP_MS apart (the sequencer refuses closer ones as too soon)
//   S3  each refusal code: the state and why it shows, and whether (and when) an offer follows
//         spectator → blocked, never again · revoked, not-admitted → error, nothing while the source is gone ·
//         too-soon → again after retryAfterMs · cap → again after the first backoff step
//   S4  a video-state frame admitting the source again reconnects a screen that was waiting for it
//   S5  playing → stalled after STALL_MS with no new frame; a reconnect after STALL_RETRY_MS; a presented frame resets
//       the backoff, so the next stall's reconnect waits the first step again
//   S6  the tick: the gain is videoGain(video, distance); 0 when muted for me (this page only); a `set` of the volume
//       follows without a rebuild; 0 past the radius
//   S7  its width, light and spatial change in place: only another source is dialled
//
// Stubbed: RTCPeerConnection, the <video> element's play and requestVideoFrameCallback (the test presents frames), a
// WebAudio context, net.js's sendJoined (the offers are counted), world.js (the entities), core.js (real three, a camera
// at the origin), and the inspector, hint and world-bus modules as no-ops. videos.js, shared/video.js, media-prefs.js and
// base.js are the shipped modules. Every timer and performance.now run on a virtual clock (v-timers.ts) the test steps.
//
//   bun test/client/videos-test.mjs                 every row
//   bun test/client/videos-test.mjs --only S3,S6    just those
//   bun test/client/videos-test.mjs --tree <dir>    against another checkout's client/lib and shared/ (a mutant)
//   bun test/client/videos-test.mjs --mutants       each named wrong edit in a copy of the tree: its rows go red
// @ts-nocheck
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";
import * as THREE from "three";
import { ENGINE } from "../gate/common.ts";
import { runMutants, mutantTree, selfRunner } from "../gate/mutants.ts";
import { suite } from "../gate/suite.ts";
import { virtualTimers } from "../gate/v-timers.ts";

const argv = process.argv.slice(2);
// [name, file, find, replace, rows that must turn red]
const MUTANTS = [
  ["a blocked screen holds no slot (holdsSlot)", "client/lib/realize/videos.js", "const holdsSlot = (x) => x.state !== 'blocked' && !x.terminal", "const holdsSlot = (x) => !x.terminal", ["S1"]],
  ["offers are paced to the sequencer's gap", "client/lib/realize/videos.js", "while (performance.now() < nextOfferAt) {", "while (false) {", ["S2"]],
  ["a spectator's refusal is final", "shared/video.js", "spectator: 'never',", "spectator: 'later',", ["S3-spectator"]],
  ["a revoked source is waited for, not retried", "shared/video.js", "'not-admitted': 'source', ended: 'source', revoked: 'source',", "'not-admitted': 'source', ended: 'source', revoked: 'later',", ["S3-revoked"]],
  ["too-soon waits what the sequencer said", "client/lib/realize/videos.js", "if (kind === 'after') return retry(s, rev, why, Math.min(Math.max(Number(retryAfterMs) || OFFER_GAP_MS, 0), 30_000));", "if (kind === 'after') return retry(s, rev, why);", ["S3-too-soon"]],
  ["a state frame admitting the source again reconnects a waiting screen", "client/lib/realize/videos.js", "for (const s of screens.values()) if (s.waitingSource && back.has(s.video.source)", "for (const s of screens.values()) if (false && s.waitingSource && back.has(s.video.source)", ["S4"]],
  ["a presented frame resets the backoff", "client/lib/realize/videos.js", "lastMedia = mediaTime; s.lastFrame = performance.now(); s.attempt = 0;", "lastMedia = mediaTime; s.lastFrame = performance.now();", ["S5"]],
  ["a set that keeps the connection still takes the new volume", "client/lib/realize/videos.js", "const was = prev.video; prev.video = n.video;", "const was = prev.video;", ["S6", "S7"]],
  ["only another source is dialled", "client/lib/realize/videos.js", "prev.video.source === n.video.source) {", "prev.video.source === n.video.source && prev.video.width === n.video.width) {", ["S7"]],
  ["mute-for-me silences the screen", "client/lib/realize/videos.js", "if (!root || isMineMuted(s.id)) { s.audio.gain.gain.value = 0; continue; }", "if (!root) { s.audio.gain.gain.value = 0; continue; }", ["S6"]],
  ["control: no edit", "client/lib/realize/videos.js", "export const MAX_SCREENS = 4;", "export const MAX_SCREENS = 4;", []],
];
if (argv.includes("--mutants")) await runMutants("videos-test", MUTANTS, {
  tree: () => mutantTree("videosmut", { copy: ["client/lib", "shared", "package.json", "bunfig.toml"] }),
  run: selfRunner("test/client/videos-test.mjs"),
});
const ti = argv.indexOf("--tree"), ROOT = ti >= 0 ? path.resolve(argv[ti + 1]) : ENGINE.replace(/[\\/]$/, "");
const M = (p) => path.join(ROOT, "client", "lib", p);

GlobalRegistrator.register({ url: "http://localhost/?world=t&name=p" });
HTMLCanvasElement.prototype.getContext = function () { const a = new Proxy(function () {}, { get: () => a, apply: () => a, set: () => true }); return new Proxy({}, { get: () => a, set: () => true }); };
// the <video>: play resolves, and requestVideoFrameCallback holds its callbacks until present() (three's VideoTexture asks too)
HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
HTMLVideoElement.prototype.requestVideoFrameCallback = function (f) { (this._rvfc ??= []).push(f); return this._rvfc.length; };
HTMLVideoElement.prototype.cancelVideoFrameCallback = function () {};
let mediaTime = 0;
const present = (s) => { const fs_ = s.el?._rvfc ?? []; if (s.el) s.el._rvfc = []; const now = performance.now(); mediaTime += 1 / 30; for (const f of fs_) f(now, { mediaTime }); };
// happy-dom's own MediaStream (its srcObject setter takes no other); its addTrack is given plain objects here
if (typeof MediaStream === "function") MediaStream.prototype.addTrack = function (t) { (this._t ??= []).push(t); };
const pcs = [];
globalThis.RTCPeerConnection = class {
  constructor() { this.connectionState = "new"; this.iceGatheringState = "complete"; this.closed = false; pcs.push(this); }
  addTransceiver() {} async createOffer() { return { type: "offer", sdp: "v=0 offer" }; } async setLocalDescription(d) { this.localDescription = d; }
  async setRemoteDescription(d) { this.remote = d; } addEventListener() {} close() { this.closed = true; }
};

const offers = [];   // every video-offer this page sends: { id, req, at }
mock.module(M("net.js"), () => ({ sendJoined: (m) => { if (m.type === "video-offer") offers.push({ id: m.id, req: m.req, at: performance.now() }); return true; } }));
const entities = new Map();
mock.module(M("world.js"), () => ({ entities, componentMapOf: () => null }));
const camera = new THREE.PerspectiveCamera();
mock.module(M("core.js"), () => ({ THREE, camera }));
const node = () => ({ connect() {}, disconnect() {} });
mock.module(M("audio/audio-ctx.js"), () => ({ audioContext: () => ({
  createMediaStreamSource: () => node(), createGain: () => ({ ...node(), gain: { value: 0 } }),
  createPanner: () => ({ ...node(), positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 } }) }) }));
mock.module(M("realize/sounds.js"), () => ({ worldBusNode: () => node() }));
mock.module(M("edit/inspect.js"), () => ({ registerHandler() {}, registerLive() {} }));
mock.module(M("ui/ui.js"), () => ({ flashHint() {} }));

const vt = virtualTimers({ name: "videos-test" });
vt.install();
const { bus } = await import(M("base.js"));
const V = await import(M("realize/videos.js"));
const { toggleMineMuted } = await import(M("media-prefs.js"));
const { videoGain, OFFER_GAP_MS } = await import(path.join(ROOT, "shared", "video.js"));
const S = suite("videos-test"), { ok } = S;

const screen = (id) => V._screens.get(id);
/** A thing with a video `d` m in front of the camera (at the origin), as the world's comp event places it. */
function place(id, video, d = 4) {
  if (!entities.has(id)) { const g = new THREE.Group(); g.position.set(0, 0, -d); entities.set(id, g); }
  bus.emit("comp", { id, type: "video", data: video });
}
const down = (id) => { bus.emit("comp", { id, type: "video", data: null }); entities.delete(id); };
/** The page's offer for `id` is answered, its tracks arrive, and a first frame is presented. */
async function play(id) {
  await vt.runUntil(() => !!screen(id)?.req, 30_000);
  const s = screen(id), pc = s.pc;
  bus.emit("video-answer", { req: s.req, id, session: `sess-${id}-${pcs.length}`, sdp: "v=0 answer" });
  await vt.elapse(0);
  pc.ontrack({ track: { kind: "audio" } }); pc.ontrack({ track: { kind: "video" } });
  present(s); return s;
}
/** Steps the clock `ms` in frames of 100 ms, running the per-frame tick (main.js runs it every other frame). */
async function frames(ms, { feed = [] } = {}) { for (let t = 0; t < ms; t += 100) { await vt.elapse(100); for (const id of feed) present(screen(id)); V.tickVideos(); } }
const refuse = (id, code, extra = {}) => { const s = screen(id); bus.emit("video-error", { req: s.req, code, why: `why: ${code}`, ...extra }); };
const offersOf = (id, from = 0) => offers.slice(from).filter((o) => o.id === id);
const VIDEO = { source: "solstice", width: 2, radius: 15 };
const reset = async () => { V.clearVideos(); for (const id of [...entities.keys()]) entities.delete(id); await vt.elapse(OFFER_GAP_MS + 100); };

try {
  // ---- S1 + S2: five screens, paced, capped, a freed slot taken ----
  const ids = ["a1", "a2", "a3", "a4", "a5"];
  const o0 = offers.length;
  for (const id of ids) place(id, VIDEO);
  await vt.runUntil(() => offers.length - o0 >= 4, 60_000);
  await vt.elapse(1_000);
  const first = offers.slice(o0);
  ok(first.length === 4 && ids.slice(0, 4).every((id) => offersOf(id, o0).length === 1) && screen("a5").state === "blocked" && /at most 4 screens/.test(screen("a5").why) && offersOf("a5", o0).length === 0,
    "S1 five screens: four offer, and the fifth says blocked (at most 4) and offers nothing", { offers: first.map((o) => o.id), a5: [screen("a5").state, screen("a5").why] });
  const gaps = first.slice(1).map((o, i) => o.at - first[i].at);
  ok(gaps.length === 3 && gaps.every((g) => g >= OFFER_GAP_MS), `S2 one page's offers leave at least OFFER_GAP_MS (${OFFER_GAP_MS} ms) apart`, { gaps });
  for (const id of ids.slice(0, 4)) await play(id);
  const o1 = offers.length;
  down("a2");
  await vt.runUntil(() => offersOf("a5", o1).length === 1, 30_000);
  ok(offersOf("a5", o1).length === 1 && screen("a5").state !== "blocked", "S1 …and a freed slot goes to the blocked screen, which offers", { a5: screen("a5")?.state, offers: offersOf("a5", o1).length });
  await reset();

  // ---- S3: each refusal code ----
  const after = async (id, code, extra, waitMs) => {
    place(id, VIDEO); await vt.runUntil(() => !!screen(id)?.req, 30_000);
    const from = offers.length; const t0 = performance.now(); refuse(id, code, extra);
    const state = screen(id).state, why = screen(id).why;
    let againAt = null; await vt.runUntil(() => { if (offersOf(id, from).length && againAt === null) againAt = offersOf(id, from)[0].at - t0; return againAt !== null; }, waitMs);
    return { state, why, again: offersOf(id, from).length, againAt: againAt === null ? null : Math.round(againAt) };
  };
  const sp = await after("sp", "spectator", {}, 120_000);
  ok(sp.state === "blocked" && sp.why === "why: spectator" && sp.again === 0, "S3-spectator a spectator's refusal: blocked, with the reason, and no offer ever again (2 min)", sp);
  for (const code of ["revoked", "not-admitted"]) {
    const r = await after(`w-${code}`, code, {}, 120_000);
    ok(r.state === "error" && r.why === `why: ${code}` && r.again === 0, `S3-${code} ${code}: error, with the reason, and no offer while the source is gone (2 min)`, r);
  }
  const ts = await after("ts", "too-soon", { retryAfterMs: 3_000 }, 60_000);
  ok(ts.state === "error" && ts.againAt !== null && ts.againAt >= 3_000 && ts.againAt < 3_000 + OFFER_GAP_MS + 2_500, "S3-too-soon too-soon: error, and the next offer waits the sequencer's retryAfterMs (3 s), not the backoff", ts);
  const cap = await after("cp", "cap", {}, 60_000);
  ok(cap.state === "error" && cap.againAt !== null && cap.againAt >= 1_000 && cap.againAt < 1_000 + OFFER_GAP_MS + 2_500, "S3-cap cap: error, and an offer again after the first backoff step (1 s)", cap);
  await reset();

  // ---- S4: re-admitted ----
  place("rv", VIDEO); await vt.runUntil(() => !!screen("rv")?.req, 30_000); refuse("rv", "revoked");
  await vt.elapse(30_000);
  const o4 = offers.length;
  bus.emit("video-state", { admitted: ["solstice"], states: [] });
  await vt.runUntil(() => offersOf("rv", o4).length === 1, 30_000);
  ok(offersOf("rv", o4).length === 1, "S4 a video-state frame admitting the source again reconnects the screen that was waiting for it", { state: screen("rv")?.state, offers: offersOf("rv", o4).length });
  await reset();

  // ---- S5: stall, reconnect, and a frame resets the backoff ----
  /** Runs frames (no new picture) until the screen's retries grow; then the wait from that retry to its offer. */
  const stallCycle = async (id) => {
    const r0 = screen(id).retries?.length ?? 0, lastFrame = screen(id).lastFrame;
    let stalledAt = null;
    for (let t = 0; t < 60_000 && (screen(id).retries?.length ?? 0) === r0; t += 100) { await frames(100); if (stalledAt === null && screen(id).state === "stalled") stalledAt = performance.now(); }
    const retry = screen(id).retries?.at(-1), from = offers.length;
    await vt.runUntil(() => offersOf(id, from).length === 1, 60_000);
    const offer = offersOf(id, from)[0];
    return { stalledAfter: stalledAt === null ? null : Math.round(stalledAt - lastFrame), retryAfter: retry ? Math.round(retry.at - lastFrame) : null, why: retry?.why, offerWait: offer && retry ? Math.round(offer.at - retry.at) : null };
  };
  place("st", VIDEO); await play("st"); await frames(1_000, { feed: ["st"] });
  const playing = screen("st").state;
  const c1 = await stallCycle("st");
  await play("st"); await frames(1_000, { feed: ["st"] });
  const back = screen("st").state;
  const c2 = await stallCycle("st");
  const near_ = (x, want) => x !== null && x >= want && x < want + 300;
  ok(playing === "playing" && near_(c1.stalledAfter, V.STALL_MS) && near_(c1.retryAfter, V.STALL_RETRY_MS) && c1.why === "no new frames" && back === "playing"
      && near_(c1.offerWait, 1_000) && near_(c2.offerWait, 1_000),
    `S5 playing → stalled after STALL_MS (${V.STALL_MS} ms) with no new frame, a reconnect after STALL_RETRY_MS (${V.STALL_RETRY_MS} ms); a presented frame resets the backoff, so the next stall's reconnect waits the first step (1 s) again`,
    { playing, c1, back, c2 });
  await reset();

  // ---- S6: the tick's gain ----
  place("g", { ...VIDEO, volume: 0.8 }, 4); await play("g"); await frames(200, { feed: ["g"] });
  const pc6 = screen("g").pc, near = screen("g").audio.gain.gain.value, want = videoGain(screen("g").video, 4);
  toggleMineMuted("g"); await frames(200, { feed: ["g"] }); const muted = screen("g").audio.gain.gain.value; toggleMineMuted("g");
  await frames(200, { feed: ["g"] }); const unmuted = screen("g").audio.gain.gain.value;
  place("g", { ...VIDEO, volume: 0.4 }); await frames(200, { feed: ["g"] });
  const half = screen("g").audio.gain.gain.value, samePc = screen("g").pc === pc6;
  entities.get("g").position.set(0, 0, -40); await frames(200, { feed: ["g"] }); const far = screen("g").audio.gain.gain.value;
  ok(near > 0 && Math.abs(near - want) < 1e-9 && muted === 0 && Math.abs(unmuted - near) < 1e-9 && samePc && Math.abs(half / near - 0.5) < 1e-9 && far === 0,
    "S6 the tick: the gain is videoGain(video, distance); 0 while muted for me, back after; a set of the volume (0.8 → 0.4) halves it without a rebuild; 0 past the radius",
    { near, want, muted, unmuted, half, samePc, far });
  await reset();

  // ---- S7: what an edit of a playing screen costs ----
  place("h", { ...VIDEO, width: 2 }, 4); await play("h"); await frames(200, { feed: ["h"] });
  const s7 = screen("h"), pc7 = s7.pc, o7 = offers.length, wide = () => (s7.quad ? new THREE.Box3().setFromObject(s7.quad).getSize(new THREE.Vector3()) : new THREE.Vector3());
  for (const width of [2.5, 3, 4]) place("h", { ...VIDEO, width }, 4); const size7 = wide();
  place("h", { ...VIDEO, width: 4, lit: "scene", spatial: false }, 4); await frames(200, { feed: ["h"] });
  const lit7 = s7.quad?.userData.mat.isMeshStandardMaterial === true && s7.quad.userData.mat.map === s7.tex, kept = screen("h") === s7 && s7.pc === pc7 && !pc7.closed && offers.length === o7;
  place("h", { ...VIDEO, source: "other" }, 4);
  ok(kept && Math.abs(size7.x - 4) < 1e-6 && Math.abs(size7.y - 4 * s7.aspect) < 1e-6 && lit7 && pc7.closed && screen("h") !== s7,
    "S7 a playing screen dragged wider, lit otherwise or heard otherwise goes on playing: no new offer; another source is dialled anew", { kept, size7, lit7, closed: pc7.closed });
  await reset();
} catch (e) { ok(false, "(run) the suite ran to its end", e?.stack ?? String(e)); }
vt.stop();
S.done();

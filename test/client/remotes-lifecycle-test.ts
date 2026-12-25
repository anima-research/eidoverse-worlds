/**
 * Remotes lifecycle test — #95: a departed participant must die whole, and
 * nothing but an AUTHORITY (arrive, roster) may bring a body into being.
 * Presence — pose, frame, RTC — updates generations; it never creates them.
 *
 * Drives net.js's dispatch directly (the server's per-socket FIFO — proven
 * in the #95 inventory: synchronous handler, interval-driven frames, FIFO
 * ws sends — is the license to sequence messages by hand). Avatar loads are
 * held open and resolved by the test, so every race is forced, never timed.
 *
 * Run: bun run test/client/remotes-lifecycle-test.ts
 *
 * Fail-on-main vectors (each named in the checks): leave→straggler frame /
 * pose (the default-avatar sunflower ghost, and #56's stand-forever race),
 * takeover buffer inheritance, predecessor cleanup vs successor, frame-
 * before-legitimate-arrive, reconnect roster seed, custody-before-dispose
 * ordering. leave→delayed-load and takeover→old-load ride the stale-load
 * guard, asserted here as regressions.
 */

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { DIALECT, VERSION } from "../../shared/protocol/fold.js";
GlobalRegistrator.register();

let failures = 0;
const check = (label: string, ok: boolean, detail?: string) => {
  console.log(ok ? `  \x1b[32m✓\x1b[0m ${label}` : `  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`);
  if (!ok) failures++;
};
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };   // the dispatch's loads are microtasks: a few loop turns, no timer

const stubs = await import("../stubs/remotes-stubs.mjs");
const { mock } = await import("bun:test");
for (const m of ["core", "assets", "world", "ui/chat", "avatar/fp-view", "boot", "ui/ui", "avatar/avatar", "xr/xr-body"]) {   // xrbody: remotes.js imports applyRemoteXR/resetFingers (VR PR); its cone reaches xr.js
  mock.module(`${import.meta.dir}/../../client/lib/${m}.js`, () => stubs);
}
const remotesMod = await import("../../client/lib/player/remotes.js");
const netMod = await import("../../client/lib/net.js");
const { remotes, dropRemote, ensureRemote, pushPose } = remotesMod as any;
const { _dispatch, teardownParticipant, stalePresenceCount } = netMod as any;
(netMod as any).wireNet({ participants: remotesMod });   // the registry is injected (net.js wireNet), as main.js does
const { bus } = await import("../../client/lib/base.js");   // net.js emits on the real bus (base.js is not stubbed)

const DEFAULTISH = (p: string) => /claudesona|default|sunflower/i.test(p) || p == null;
const defaultBuilds = () => stubs.avatarCalls.filter((c: any) => DEFAULTISH(c.path)).length;
const pose = (over = {}) => ({ p: [1, 0, 1], yaw: 0.5, speed: 0, clip: "idle", ...over });

// house review of #260, client/lib I15: a body's seat rides its frames (setBodySeat, presence), so dropping the body must
// clear it, or a leave keeps that person on the seat in avatarMounts (occupied, for every seat check) forever.
// Mutation (must go red): drop the setBodySeat(id, null) line in remotes.js dropRemote.
console.log("\n━━ a dropped body leaves its seat ━━");
{
  await ensureRemote("sitter", "vrms/sitter.vrm");
  pushPose("sitter", pose({ seat: { to: "chair-1" } }), 1);
  check("(setup) its frame sat it down", stubs.seatCalls.some(([id, s]: any) => id === "sitter" && s?.to === "chair-1"), JSON.stringify(stubs.seatCalls));
  dropRemote("sitter");
  check("dropping the body clears its seat", JSON.stringify(stubs.seatCalls.at(-1)) === JSON.stringify(["sitter", null]), JSON.stringify(stubs.seatCalls));
  const live = await ensureRemote("sitter", "vrms/sitter.vrm"); stubs.seatCalls.length = 0;
  dropRemote("sitter", { id: "sitter" });   // a predecessor's stale cleanup: the successor keeps its seat
  check("…but a stale drop that doesn't take the body leaves the seat alone", remotes.get("sitter") === live && stubs.seatCalls.length === 0, JSON.stringify(stubs.seatCalls));
  dropRemote("sitter");
}

console.log("\n━━ the sunflower door: presence never creates a body ━━");
{
  // leave → straggler FRAME (Digi's specimen; #56's race)
  await _dispatch({ type: "arrive", id: "shoalstone", avatar: "vrms/shoalstone.vrm" });
  await settle();
  check("an arrive builds the announced body", remotes.has("shoalstone") && stubs.avatarCalls.at(-1).path === "vrms/shoalstone.vrm");
  await _dispatch({ type: "leave", id: "shoalstone" });
  check("a leave removes it", !remotes.has("shoalstone"));
  const disposedBefore = stubs.disposeCount;
  await _dispatch({ type: "frame", t: 1, poses: { shoalstone: pose() } });
  await settle();
  check("a straggler frame resurrects NOTHING", !remotes.has("shoalstone"), JSON.stringify([...remotes.keys()]));
  check("and no default-avatar body was ever constructed", defaultBuilds() === 0,
    `default-avatar builds: ${defaultBuilds()} (the sunflower ghost, on main)`);
  // leave → straggler POSE (same door, singular shape)
  await _dispatch({ type: "pose", id: "shoalstone", pose: pose(), t: 2 });
  await settle();
  check("a straggler pose resurrects nothing either", !remotes.has("shoalstone") && defaultBuilds() === 0);
  check("the drops are counted for the flight recorder", stalePresenceCount() >= 2, String(stalePresenceCount()));
  check("nothing was double-disposed by the stragglers", stubs.disposeCount === disposedBefore);
}

console.log("\n━━ frame before its authority: dropped, then honestly rebuilt ━━");
{
  stubs.resetAvatarLog();
  await _dispatch({ type: "frame", t: 3, poses: { early: pose() } });
  await settle();
  check("presence for a never-announced id builds nothing", !remotes.has("early") && stubs.avatarCalls.length === 0);
  await _dispatch({ type: "arrive", id: "early", avatar: "vrms/early.vrm" });
  await settle();
  await _dispatch({ type: "frame", t: 4, poses: { early: pose() } });
  check("the arrive then builds exactly one body, with the REAL avatar",
    remotes.has("early") && stubs.avatarCalls.length === 1 && stubs.avatarCalls[0].path === "vrms/early.vrm");
  check("and its post-arrive frames land", remotes.get("early").buf.length === 1);
  await _dispatch({ type: "leave", id: "early" });
}

console.log("\n━━ delayed loads from a departed generation ━━");
{
  stubs.resetAvatarLog();
  stubs.setHoldLoads(true);
  const p = _dispatch({ type: "arrive", id: "digi", avatar: "vrms/digi.vrm" });
  await settle();
  check("the load is in flight", stubs.pendingLoads.length === 1 && remotes.has("digi"));
  await _dispatch({ type: "leave", id: "digi" });                      // leave lands mid-load
  stubs.pendingLoads.shift()!.resolve();                               // …then the load completes
  await p; await settle();
  check("leave→delayed load: the completion disposes instead of attaching",
    !remotes.has("digi") && stubs.disposeCount === 1, `disposed=${stubs.disposeCount}`);

  // takeover → old load: v1 still loading when v2 re-announces
  const p1 = _dispatch({ type: "arrive", id: "fc", avatar: "vrms/fc-v1.vrm" });
  await settle();
  const held = stubs.pendingLoads.shift()!;
  const p2 = _dispatch({ type: "arrive", id: "fc", avatar: "vrms/fc-v2.vrm" });
  await settle();
  const held2 = stubs.pendingLoads.shift()!;
  held.resolve();                                                       // predecessor's load completes late
  held2.resolve();
  await p1; await p2; await settle();
  stubs.setHoldLoads(false);
  const fc = remotes.get("fc");
  check("takeover→old load: one body stands, wearing the successor's avatar",
    !!fc && fc.avatarPath === "vrms/fc-v2.vrm" && remotes.size === 1, JSON.stringify({ path: fc?.avatarPath, size: remotes.size }));
  await _dispatch({ type: "leave", id: "fc" });
}

console.log("\n━━ takeover: a successor inherits nothing, and outlives its predecessor's cleanup ━━");
{
  await _dispatch({ type: "arrive", id: "helen", avatar: "vrms/helen.vrm" });
  await settle();
  await _dispatch({ type: "frame", t: 10, poses: { helen: pose({ p: [9, 0, 9] }) } });
  const pre = remotes.get("helen");                                     // the TRUE predecessor record (#97 B2)
  check("the predecessor holds streamed poses", pre.buf.length === 1);
  const preGen = pre.gen;
  // the takeover must RETIRE the predecessor generation whole: the same
  // generation-end event a leave emits (custody + voice listen to it),
  // fired while the id is STILL PRESENT — the roster sweep cannot do this
  const retire: string[] = [];
  bus.on("participant-teardown", (id: string) => retire.push(id));
  // same avatar re-announced = server-suppressed-leave takeover
  await _dispatch({ type: "arrive", id: "helen", avatar: "vrms/helen.vrm" });
  await settle();
  check("the takeover fires generation-end, id still present throughout",
    retire.length === 1 && retire[0] === "helen" && remotes.has("helen"),
    `retire=${JSON.stringify(retire)} (on the prior head: nothing fired — custody and the voice peer survived)`);
  const post = remotes.get("helen");
  check("the mesh's transient expressions were reset before transplant",
    (pre.avatar?.transientResets ?? 0) === 1,
    `resets=${pre.avatar?.transientResets} (typing pill, bubble, held pose, limp, gaze)`);
  check("the successor is a FRESH RECORD OBJECT", post !== pre,
    "on the reviewed head the record was reused, so predecessor references passed as current");
  check("…with a fresh generation", typeof post.gen === "number" && post.gen === preGen + 1,
    `gen ${preGen} → ${post.gen} (on main: no generations, buffer inherited)`);
  check("…the predecessor's pose buffer is NOT inherited", post.buf.length === 0, `buf=${post.buf.length}`);
  check("…and the mesh transplanted without a reload flicker", post.avatar === pre.avatar && !post.loading);
  // predecessor cleanup — holding the REAL predecessor record — is a
  // COMPLETE no-op: no drop, no custody event, no side effect at all
  const events: string[] = [];
  bus.on("participant-teardown", (id: string) => events.push(id));
  const dropped = dropRemote("helen", pre);
  check("the predecessor's own record cannot drop the successor", dropped === null && remotes.has("helen"));
  const dropped2 = teardownParticipant("helen", pre);
  check("…and through the funnel it is a COMPLETE no-op: no custody event",
    dropped2 === null && remotes.has("helen") && events.length === 0,
    `events=${JSON.stringify(events)} (on the reviewed head the event fired and stripped the successor's custody)`);
  await _dispatch({ type: "leave", id: "helen" });
  check("a genuine leave still lands (idempotent, unconditional)", !remotes.has("helen") && events.includes("helen"));
}

console.log("\n━━ takeover mid-load: ownership moves, the old load dies unattached ━━");
{
  stubs.resetAvatarLog();
  stubs.setHoldLoads(true);
  const p1 = _dispatch({ type: "arrive", id: "sill", avatar: "vrms/sill.vrm" });
  await settle();
  const pre = remotes.get("sill");
  const oldLoad = stubs.pendingLoads.shift()!;
  const p2 = _dispatch({ type: "arrive", id: "sill", avatar: "vrms/sill.vrm" });   // same avatar, mid-load
  await settle();
  const successorLoad = stubs.pendingLoads.shift()!;
  check("the successor started its OWN load (no avatar to transplant yet)", !!successorLoad && remotes.get("sill") !== pre);
  oldLoad.resolve();                                                     // predecessor's load completes late
  successorLoad.resolve();
  await p1; await p2; await settle();
  stubs.setHoldLoads(false);
  const post = remotes.get("sill");
  check("the departed generation's load disposed instead of attaching",
    stubs.disposeCount >= 1 && !!post?.avatar && !post.loading, `disposed=${stubs.disposeCount}`);
  await _dispatch({ type: "leave", id: "sill" });
}

console.log("\n━━ reconnect roster seed: the snapshot prunes through the funnel ━━");
{
  stubs.resetAvatarLog();
  await _dispatch({ type: "arrive", id: "stays", avatar: "vrms/stays.vrm" });
  await _dispatch({ type: "arrive", id: "ghost", avatar: "vrms/ghost.vrm" });
  await settle();
  const torn: string[] = [];
  let disposedAtTeardown = -1;
  bus.on("participant-teardown", (id: string) => { torn.push(id); if (id === "ghost") disposedAtTeardown = stubs.disposeCount; });
  const disposedBefore = stubs.disposeCount;
  const genBefore = remotes.get("stays")?.gen;
  await _dispatch({ type: "snapshot", you: "tester", yourRights: { role: "basic" },
    present: [{ id: "stays", avatar: "vrms/stays.vrm" }], state: {}, dialect: DIALECT, v: VERSION, entries: [], throughSeq: 0 });
  await settle();
  check("the absent id is torn down THROUGH the funnel", torn.includes("ghost"),
    `teardown events: ${JSON.stringify(torn)} (on main: raw dropRemote, no event)`);
  check("custody released BEFORE the body was disposed (ordering contract)",
    torn.includes("ghost") && disposedAtTeardown === disposedBefore && stubs.disposeCount > disposedBefore,
    `disposed at teardown ${disposedAtTeardown}, before ${disposedBefore}: the bodydrag listener depends on this order`);
  check("the present id survives, generation fresh", remotes.has("stays") && !remotes.has("ghost")
    && remotes.get("stays").gen > genBefore, `gen ${genBefore} -> ${remotes.get("stays")?.gen}`);
  await _dispatch({ type: "leave", id: "stays" });
}

// Somebody who was lying down when I came sends nothing new, so the body must learn it from the snapshot as it loads, or
// it appears standing. Mutation (must go red): push the snapshot's poses only once each body has loaded.
{
  stubs.resetAvatarLog(); stubs.setHoldLoads(true);
  await _dispatch({ type: "snapshot", you: "tester", yourRights: { role: "basic" },
    present: [{ id: "lounger", avatar: "vrms/lounger.vrm", pose: pose({ clip: "lie" }) }], state: {}, dialect: DIALECT, v: VERSION, entries: [], throughSeq: 0 });
  await settle();
  const load = stubs.avatarCalls.find((c: any) => c.id === "lounger");
  check("a body still loading knows the clip its person is in", load?.posture?.() === "lie", String(load?.posture?.()));
  stubs.setHoldLoads(false); for (const l of stubs.pendingLoads) l.resolve();
  await settle(); teardownParticipant("lounger");
}

console.log("\n━━ hidden by me: a grey figure stays, and nothing they send gets past net.js ━━");
{
  const H = await import("../../client/lib/hidden.js") as any;
  const heard: any[] = [];
  for (const ev of ["caption", "puppet", "bodydrag"]) bus.on(ev, (m: any) => heard.push([ev, m.actor ?? m.by]));
  const typed: string[] = [], played: string[] = [];
  const everything = async (id: string) => {
    for (const m of [{ type: "caption", id, text: "x", utt: 1 }, { type: "typing", id }, { type: "anim", id, dur: 1, tracks: {} }, { type: "puppet", by: id, pose: {} }, { type: "bodydrag", by: id, grab: { joint: "hips" } }]) await _dispatch({ ...m, byActor: `u-${id}` });
  };
  for (const [id, actorId] of [["pest", "u-pest"], ["pal", "u-pal"]]) { await _dispatch({ type: "arrive", id, avatar: `vrms/${id}.vrm`, actorId }); await settle(); pushPose(id, pose({ scale: 3 }), 1); }
  const spy = (id: string) => { const a = remotes.get(id).avatar; a.setTyping = () => typed.push(id); a.playAnimation = () => played.push(id); };
  H.setHidden("u-pest", "hide", true, "pest"); await settle();
  spy("pest"); spy("pal");
  const r = remotes.get("pest");
  check("the hidden person is still here, as the plain figure, where they stood and without their size", r?.avatar?.isCapsule === true && JSON.stringify(r.buf.at(-1)?.p) === "[1,0,1]" && r.buf.at(-1).scale === undefined, JSON.stringify(r?.buf));
  await everything("pest"); await everything("pal");
  check("captions, typing, gestures, posing and drags: someone else's get through, the hidden person's don't",
    JSON.stringify([heard.map((x) => x.join(" ")), typed, played]) === JSON.stringify([["caption pal", "puppet pal", "bodydrag pal"], ["pal"], ["pal"]]), JSON.stringify([heard, typed, played]));
  await _dispatch({ type: "bodydrag", by: "pest", byActor: "u-pest", end: true });
  check("…but the end of a hidden person's drag still lets go of me", heard.at(-1)?.join(" ") === "bodydrag pest");
  const live: string[] = []; const off = bus.on("live-entry", (e: any) => live.push(e.actor));
  const seq = (netMod as any).replica.seq + 1, line = (actor: string) => ({ kind: "say", actor, ts: 1, body: { text: "@tester hello" } });
  await _dispatch({ type: "log", from: seq, entries: [line("u-pal"), line("u-pest"), line("u-pal")], names: { "u-pest": "pest", "u-pal": "pal" } }); off();
  check("what a hidden person says is never a live line here (no chat, bubble, ping or turned head); someone else's is", live.includes("pal") && !live.includes("pest"), live.join());
  const { noteSpeaking } = remotesMod as any; for (const id of ["pest", "pal"]) { remotes.get(id).speakingUntil = 0; noteSpeaking(id); }
  check("a hidden person is never the one speaking, so nobody's head turns to them", remotes.get("pest").speakingUntil === 0 && remotes.get("pal").speakingUntil > 0);
  stubs.chatLines.length = 0;
  await _dispatch({ type: "leave", id: "pest" }); await _dispatch({ type: "arrive", id: "pest-2", avatar: "vrms/pest.vrm", actorId: "u-pest", byActor: "u-pest" }); await settle();
  check("they come back under a new name: still the plain figure, with no line in chat", remotes.get("pest-2")?.avatar?.isCapsule === true && !stubs.chatLines.length, JSON.stringify(stubs.chatLines));
  H.setHidden("u-pest", "hide", false, "pest-2"); await settle();
  check("unhidden, they wear their own avatar again", stubs.avatarCalls.at(-1)?.path === "vrms/pest.vrm" && !remotes.get("pest-2")?.avatar?.isCapsule);
  for (const id of ["pest-2", "pal"]) await _dispatch({ type: "leave", id });
}

console.log("\n━━ kick/ban: the expel's leave broadcast walks the same funnel ━━");
{
  // the server accompanies every 4006 expel with an ordinary leave broadcast
  // (server/server.ts expel, verified in the #95 inventory) — so moderation removal
  // IS the leave path; this pins that the funnel treats it as such
  const torn: string[] = [];
  bus.on("participant-teardown", (id: string) => torn.push(id));
  await _dispatch({ type: "arrive", id: "banned", avatar: "vrms/banned.vrm" });
  await settle();
  await _dispatch({ type: "leave", id: "banned" });
  check("the moderation leave tears down whole", torn.includes("banned") && !remotes.has("banned"));
  await _dispatch({ type: "frame", t: 99, poses: { banned: pose() } });
  await settle();
  check("and the expelled body cannot be resurrected by stragglers", !remotes.has("banned"));
}

console.log("\n━━ #530: ping→pong, server presence stalled transitions, snapshot parity, and buffered pose isolation ━━");
{
  const sent: string[] = [];
  const { net } = await import("../../client/lib/net.js");
  const prevWs = net.ws;
  net.ws = { readyState: 1, send: (d: string) => sent.push(d) };
  await _dispatch({ type: "ping" });
  check("net.js answers server ping with pong", sent.some((d) => JSON.parse(d).type === "pong"), sent);
  net.ws = prevWs;

  let rosterTicks = 0;
  bus.on("roster", () => { rosterTicks++; });
  await _dispatch({ type: "arrive", id: "peer530", avatar: "vrms/peer.vrm" });
  await settle();
  await _dispatch({ type: "frame", t: 200, poses: { peer530: { ...pose(), presence: "present" } } });
  await _dispatch({ type: "frame", t: 266, poses: { peer530: { ...pose(), presence: "busy" } } });
  check("frame updates remote presence to busy immediately", remotes.get("peer530")?.presence === "busy", remotes.get("peer530")?.presence);

  const before = rosterTicks;
  await _dispatch({ type: "presence", id: "peer530", stalled: true });
  check("presence {stalled: true} sets stalled without clobbering busy and emits roster",
    remotes.get("peer530")?.stalled === true && remotes.get("peer530")?.presence === "busy" && rosterTicks > before,
    { stalled: remotes.get("peer530")?.stalled, presence: remotes.get("peer530")?.presence, rosterTicks, before });
  await _dispatch({ type: "avatar-updated", path: "vrms/peer.vrm", name: "peer", v: 2 });
  await settle();
  check("non-authority avatar rebuild preserves stalled and voluntary presence without present flicker",
    remotes.get("peer530")?.stalled === true && remotes.get("peer530")?.presence === "busy",
    { stalled: remotes.get("peer530")?.stalled, presence: remotes.get("peer530")?.presence });
  await _dispatch({ type: "presence", id: "peer530", stalled: false });
  check("presence {stalled: false} clears stalled and preserves busy",
    remotes.get("peer530")?.stalled === false && remotes.get("peer530")?.presence === "busy");
  await _dispatch({ type: "arrive", id: "peer530", avatar: "vrms/peer.vrm" });
  await settle();
  await _dispatch({ type: "presence", id: "peer530", stalled: true });
  await _dispatch({ type: "arrive", id: "peer530", avatar: "vrms/peer.vrm" });
  await settle();
  check("authority arrive takeover resets predecessor stalled state in 3D remotes",
    remotes.get("peer530")?.stalled === false);
  await _dispatch({ type: "leave", id: "peer530" });
  await _dispatch({
    type: "snapshot", world: "testworld", you: "tester", seq: 1,
    state: { v: 2, entities: {} },
    present: [{ id: "snap530", avatar: "vrms/peer.vrm", stalled: true, pose: { ...pose(), presence: "busy" } }],
  });
  check("onSnapshot forwards p.stalled and p.pose.presence synchronously before avatar load finishes",
    remotes.get("snap530")?.stalled === true && remotes.get("snap530")?.presence === "busy",
    { stalled: remotes.get("snap530")?.stalled, presence: remotes.get("snap530")?.presence });
  await settle();
  await _dispatch({ type: "leave", id: "snap530" });
}

console.log("\n━━ distance guard (#559): 1.0 m from viewer head, headset/agent xr hands & desktop body, nameplate + ghost marker, VR exit, rotation, toggle off ━━");
{
  const { updateRemotes, pushPose, serverNow } = await import("../../client/lib/player/remotes.js") as any;
  const { setDistanceGuard, distanceGuard, intrudesDistanceGuard, DISTANCE_GUARD_M } = await import("../../client/lib/player/distance-guard.js") as any;
  const viewer = { head: [0, 1.5, 0] };

  check("distance guard uses its own fixed ~1.0 m radius separate from #524's 0.35 m reach margin", DISTANCE_GUARD_M === 1.0, DISTANCE_GUARD_M);
  // Direct geometry boundary & fallback checks
  check("intrudesDistanceGuard checks 1.0 m boundary, viewer.pos fallback, rotated xr.l, and rejects non-finite coords",
    intrudesDistanceGuard({ pos: [0, 0, 0], yaw: 0 }, { pos: [1.05, 0, 0], yaw: 0 }) === false
    && intrudesDistanceGuard({ pos: [0, 0, 0], yaw: 0 }, { pos: [0.95, 0, 0], yaw: 0 }) === true
    && intrudesDistanceGuard(viewer, { pos: [0, 0, 1.4], yaw: Math.PI / 2, xr: { l: [0.7, 1.5, 0, 0, 0, 0, 1] } }) === true
    && intrudesDistanceGuard(viewer, { pos: [NaN, 0, 0], yaw: 0 }) === false);

  setDistanceGuard(true);
  // 1) Headset peer stands outside 1.0 m (1.4 m) and puts xr.r hand within 1.0 m of viewer's head ([0.6, 1.5, 0], d = 0.6 m)
  // 2) Agent peer stands outside 1.0 m (1.4 m) and streams xr.r hand within 1.0 m ([0.8, 1.5, 0], d = 0.8 m)
  // 3) Desktop peer walks to 0.85 m (inside 1.0 m guard, proving 1.0 m radius rather than 0.65 m reach bubble)
  // 4) Rotated peer at [0, 0, 1.4] with yaw = Math.PI/2 puts xr.l at [0.7, 1.5, 0] -> world [0, 1.5, 0.7] (0.7 m from viewer head)
  await _dispatch({ type: "arrive", id: "vrPeer", avatar: "vrms/vr.vrm" });
  await _dispatch({ type: "arrive", id: "agentPeer", avatar: "vrms/agent.vrm" });
  await _dispatch({ type: "arrive", id: "deskPeer", avatar: "vrms/desk.vrm" });
  await _dispatch({ type: "arrive", id: "rotPeer", avatar: "vrms/rot.vrm" });
  await settle();
  const vrXr = { h: [0, 0, 0, 1], r: [-0.8, 1.5, 0, 0, 0, 0, 1], l: [0.3, 1.0, 0, 0, 0, 0, 1], c: [0, 0, 0, 0] };
  const agentXrIn = { h: [0, 0, 0, 1], r: [-0.6, 1.5, 0, 0, 0, 0, 1] };
  const now0 = serverNow();
  pushPose("vrPeer", pose({ p: [1.4, 0, 0], yaw: 0, xr: vrXr }), now0);
  pushPose("agentPeer", pose({ p: [1.4, 0, 0], yaw: 0, xr: agentXrIn }), now0);
  pushPose("deskPeer", pose({ p: [0.85, 0, 0], yaw: 0 }), now0);
  pushPose("rotPeer", pose({ p: [0, 0, 1.4], yaw: Math.PI / 2, xr: { h: [0, 0, 0, 1], l: [0.7, 1.5, 0, 0, 0, 0, 1] } }), now0);
  const vrRec = remotes.get("vrPeer"), agRec = remotes.get("agentPeer"), dkRec = remotes.get("deskPeer"), rotRec = remotes.get("rotPeer");
  updateRemotes(1 / 60, performance.now(), viewer);
  check("headset xr hand within 1 m of viewer head hides body, keeps nameplate & ghost marker visible, and leaves sender pose untouched",
    vrRec.avatar.vrm.scene.visible === false && vrRec.avatar.shadow.visible === false
    && vrRec.avatar.root.visible === true && vrRec.avatar.label.visible === true && vrRec.avatar._ghost.visible === true
    && vrRec.buf[0].xr.r[0] === -0.8 && vrRec.xrSample.r[0] === -0.8,
    JSON.stringify({ hidden: vrRec.avatar._bodyHidden, vis: vrRec.avatar.vrm.scene.visible, ghost: vrRec.avatar._ghost.visible, label: vrRec.avatar.label.visible, xr: vrRec.xrSample }));
  check("agent xr hand, rotated xr.l hand, and desktop body within 1 m are hidden identically with nameplate and ghost marker up (parity across all body types)",
    agRec.avatar.vrm.scene.visible === false && agRec.avatar.shadow.visible === false && agRec.avatar.root.visible === true && agRec.avatar.label.visible === true && agRec.avatar._ghost.visible === true
    && dkRec.avatar.vrm.scene.visible === false && dkRec.avatar.shadow.visible === false && dkRec.avatar.root.visible === true && dkRec.avatar.label.visible === true && dkRec.avatar._ghost.visible === true
    && rotRec.avatar.vrm.scene.visible === false && rotRec.avatar._ghost.visible === true,
    JSON.stringify({ agentVis: agRec.avatar.vrm.scene.visible, deskVis: dkRec.avatar.vrm.scene.visible, rotVis: rotRec.avatar.vrm.scene.visible }));

  // Pulling agent xr hand back out, desktop stepping past 1.0 m, and rotPeer exiting VR (no xr field -> clears stale xrSample) restore visibility
  const agOut = pose({ p: [1.4, 0, 0], yaw: 0, xr: { h: [0, 0, 0, 1], r: [0.3, 1.1, 0, 0, 0, 0, 1] } });
  const dkOut = pose({ p: [1.5, 0, 0], yaw: 0 });
  const rotExitVr = pose({ p: [0, 0, 1.4], yaw: Math.PI / 2 });
  const origPerfNow = performance.now.bind(performance);
  try {
    let fakeNow = origPerfNow() + 100;
    performance.now = () => fakeNow;
    pushPose("agentPeer", agOut, serverNow());
    pushPose("deskPeer", dkOut, serverNow());
    pushPose("rotPeer", rotExitVr, serverNow());
    fakeNow += 300;
    pushPose("agentPeer", agOut, serverNow());
    pushPose("deskPeer", dkOut, serverNow());
    pushPose("rotPeer", rotExitVr, serverNow());
    fakeNow += 200;
    updateRemotes(1 / 60, fakeNow, viewer);
    check("leaving 1 m radius or exiting VR (clearing stale xrSample) restores body visibility and hides ghost marker while intruder stays hidden",
      agRec.avatar.vrm.scene.visible === true && agRec.avatar._ghost.visible === false
      && dkRec.avatar.vrm.scene.visible === true && dkRec.avatar._ghost.visible === false
      && rotRec.avatar.vrm.scene.visible === true && rotRec.avatar._ghost.visible === false && rotRec.xrOn === false && rotRec.xrSample === null
      && vrRec.avatar.vrm.scene.visible === false && vrRec.avatar._ghost.visible === true,
      JSON.stringify({ agentVis: agRec.avatar.vrm.scene.visible, deskVis: dkRec.avatar.vrm.scene.visible, rotVis: rotRec.avatar.vrm.scene.visible, rotXrOn: rotRec.xrOn, rotXrSample: rotRec.xrSample, vrVis: vrRec.avatar.vrm.scene.visible }));

    // viewer === null unhides previously hidden avatar cleanly, then viewer restores hide
    updateRemotes(1 / 60, fakeNow + 16, null);
    const visWhenNoViewer = vrRec.avatar.vrm.scene.visible;
    updateRemotes(1 / 60, fakeNow + 32, viewer);
    const hiddenAgain = vrRec.avatar.vrm.scene.visible === false;
    check("null viewer unhides safely and re-hides once viewer returns", visWhenNoViewer === true && hiddenAgain,
      JSON.stringify({ visWhenNoViewer, hiddenAgain }));

    // Toggling distance guard off makes the intruding headset avatar visible again immediately and hides its ghost marker
    setDistanceGuard(false);
    updateRemotes(1 / 60, fakeNow + 48, viewer);
    check("toggling distance guard off makes intruding avatar visible again immediately and hides ghost marker",
      distanceGuard() === false && vrRec.avatar.vrm.scene.visible === true && vrRec.avatar.shadow.visible === true && vrRec.avatar._ghost.visible === false,
      JSON.stringify({ on: distanceGuard(), vrVis: vrRec.avatar.vrm.scene.visible, vrShadow: vrRec.avatar.shadow.visible, vrGhost: vrRec.avatar._ghost.visible }));
  } finally {
    performance.now = origPerfNow;
  }

  await _dispatch({ type: "leave", id: "vrPeer" });
  await _dispatch({ type: "leave", id: "agentPeer" });
  await _dispatch({ type: "leave", id: "deskPeer" });
  await _dispatch({ type: "leave", id: "rotPeer" });
}

console.log("");
process.exit(failures ? 1 : 0);

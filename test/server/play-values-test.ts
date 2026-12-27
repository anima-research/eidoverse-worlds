// test/server/play-values-test.ts — Components C-2 Play Overlay, server/play-values.ts,
// reset-play, LASTIX_PLAY, Sight.onPlaySolidFlip & core render unit tests (+5 fast -test rows).
//   PATH=/home/gemini/.bun/bin:$PATH BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/play-values-test.ts

import fs from "node:fs";
import path from "node:path";
import { scratch } from "../gate/common.ts";
import { suite } from "../gate/suite.ts";
import { scratchWorld, worldObject } from "../harness/scratch-world.ts";
import { forkCopy } from "../../shared/protocol/authority.js";
import {
  createPlayStore,
  effectiveState,
  effectiveValue,
  mayRead,
  schemaSigOf,
} from "../../shared/protocol/play.js";
import { makeClock, playhead } from "../../shared/play-clock.js";
import { spatial, spatialPlay, playIndexStats } from "../../shared/protocol/authority/spatial.js";
import { PlayValues } from "../../server/play-values.ts";
import { Sight } from "../../server/sight.ts";
import { createClientPlayStore } from "../../client/lib/play-values.js";
import { applyRenderFlags } from "../../client/lib/realize/render-flags.js";

const S = suite("play-values");

// 1. seenBy: "nobody" leaks 0 bytes across WS, non-owner inspect, log, and fork
{
  const secret = "TOP-SECRET-PUZZLE-PIN-994182";
  const dir = scratch("play-nobody");
  const pv = new PlayValues(dir);
  const W = scratchWorld("play-nobody-w", { owner: "olive" });
  const w = worldObject(W);
  w.play = pv.store;

  W.call("create", { id: "vault-1", model: "crate", components: { label: "Vault" } });
  // Grant a non-owner inspector (builder)
  W.call("set", { id: "@world", component: "roles:u-builder00000000000000", value: { role: "builder" } });

  const setRes = pv.store.set("vault-1/var:pin.value", secret, {
    keep: "world",
    per: "world",
    seenBy: "nobody",
  });
  pv.flush();

  // WS join & dirty drain for both non-owner and owner viewers
  const viewers = [
    { actorId: "u-builder00000000000000", role: "builder", team: null },
    { actorId: "olive", role: "owner", team: null },
    { actorId: null, role: "basic", team: null },
  ];
  const joinPayload = JSON.stringify(viewers.map((v) => pv.joinMessagesFor(v, [])));
  const drainPayload = JSON.stringify([...pv.drainMessagesFor(viewers).messages.values()]);

  // Non-owner inspect
  const insp = W.call("inspect", { id: "vault-1" }, "u-builder00000000000000");
  const inspStr = JSON.stringify(insp);

  // World log entries
  const logStr = JSON.stringify(W.entries());

  // Fork world (forkCopy copies authored entities only — never w.play)
  const W2 = scratchWorld("play-nobody-fork", { owner: "olive" });
  const w2 = worldObject(W2);
  const forkRes = forkCopy(w2, "olive", {
    requests: [{ verb: "create", args: { id: "vault-1", model: "crate", components: { label: "Vault" } } }],
  });
  const forkStr = JSON.stringify({ forkRes, entries: W2.entries(), playSize: w2.play.size });

  const leaked =
    joinPayload.includes(secret) ||
    drainPayload.includes(secret) ||
    inspStr.includes(secret) ||
    logStr.includes(secret) ||
    forkStr.includes(secret);

  pv.close();
  S.check(
    "PV1 seenBy: 'nobody' leaks 0 bytes across WS, non-owner inspect, log, and fork",
    setRes.ok && !leaked && insp.ok === true && forkRes.ok === true && w2.play.size === 0,
    JSON.stringify({ setOk: setRes.ok, leaked, inspOk: insp.ok, forkOk: forkRes.ok, forkPlaySize: w2.play.size }),
  );
}

// 2. openable/disabled play flips write 0 world.jsonl lines, refresh Sight.baseKinds,
//    update LASTIX_PLAY in O(|dirty|) with > 500 overrides in a 10k-entity world,
//    and clear cleanly via reset-play (plus restore: true & core render Law 2 checks)
{
  const W = scratchWorld("play-solid", { owner: "olive" });
  const w = worldObject(W);

  W.call("create", {
    id: "door-1",
    model: "crate",
    components: {
      openable: { open: false, locked: false },
      reactions: { open: { kind: "toggle", component: "openable", field: "open", unless: "locked" } },
    },
  });

  // Core render Law 2 check: solid thing refuses non-identity render.offset with solid-field
  const solidOffRes = W.call("set", { id: "door-1", component: "render", value: { offset: { pos: [0, 0.2, 0] } } });
  // Non-solid thing accepts <= 1.0 m render.offset and refuses > 1.0 m with bounds
  W.call("create", { id: "deco-1", model: "crate", components: { collider: { enabled: false } } });
  const okOffRes = W.call("set", { id: "deco-1", component: "render", value: { visible: true, opacity: 0.5, offset: { pos: [0, 0.5, 0] } } });
  const bigOffRes = W.call("set", { id: "deco-1", component: "render", value: { offset: { pos: [2, 0, 0] } } });

  // Verify client/lib/realize/render-flags.js applies visible/opacity/offset cleanly
  const mockMat: any = { opacity: 1, transparent: false, needsUpdate: false, userData: {} };
  const mockObj: any = {
    visible: true,
    isMesh: true,
    material: mockMat,
    children: [],
    position: { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; } },
    quaternion: { x: 0, y: 0, z: 0, w: 1, set(x: number, y: number, z: number, w: number) { this.x = x; this.y = y; this.z = z; this.w = w; } },
    scale: { x: 1, y: 1, z: 1, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; } },
    userData: { entityId: "deco-1", base: { pos: [1, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } },
  };
  applyRenderFlags(mockObj, { visible: false, opacity: 0.5, offset: { pos: [0, 0.5, 0] } });
  const renderFlagsOk = mockObj.visible === false && mockMat.opacity === 0.5 && mockMat.transparent === true && Math.abs(mockObj.position.y - 0.5) < 1e-6;

  // openable play flip via `use` writes 0 world.jsonl lines and stamps server-side audit metadata (by, ts)
  const linesBefore = W.entries().length;
  const useRes = W.call("use", { id: "door-1", action: "open" });
  const linesAfter = W.entries().length;
  const openEntry = w.play.get("door-1/openable.open");
  const openedInPlay = effectiveValue(w.state(), w.play, "door-1", "openable", "open") === true && openEntry?.by === "olive" && typeof openEntry?.ts === "number";

  // disabled play flip refreshes Sight.baseKinds via Sight.onPlaySolidFlip
  const mockClient: any = { id: "c1", actorId: "u-guest000000000000000", sightAll: false, ws: { send() {} } };
  const mockWorld: any = {
    log: { live: w, rightsOf: () => ({ can: { inspect: false } }), clientSnapshot: () => ({ seq: 0, state: {} }) },
    clients: new Set([mockClient]),
  };
  const sight = new Sight(mockWorld);
  sight.snapshotFor(mockClient, { seq: 0, state: {} });
  w.play.set("door-1/disabled.value", true, { state: w.state() });
  const flips = sight.onPlaySolidFlip("door-1");
  sight.flush();

  // reset-play clears both overrides and keeps one restore point
  const resetRes = W.call("reset-play", { id: "door-1" });
  const clearedOk =
    resetRes.ok === true &&
    resetRes.cleared === 2 &&
    effectiveValue(w.state(), w.play, "door-1", "openable", "open") === false &&
    effectiveValue(w.state(), w.play, "door-1", "disabled", "value") === false;
  const restoreRes = W.call("reset-play", { id: "door-1", restore: true });
  const restoredOk =
    restoreRes.ok === true &&
    restoreRes.restored === 2 &&
    effectiveValue(w.state(), w.play, "door-1", "openable", "open") === true;
  // Builder edit clears stale play override on the edited field (so authored edit is never masked)
  W.call("set", { id: "door-1", component: "openable", value: { open: false }, merge: true });
  const builderClearOk = w.play.get("door-1/openable.open") === null && w.play.get("door-1/disabled.value") !== null;

  // LASTIX_PLAY O(|dirty|) check on a 10,000-entity world with > 500 active overrides
  const bigEntities: Record<string, any> = { "@world": { born: 0, c: {} } };
  for (let i = 0; i < 10_000; i++) {
    bigEntities[`e-${i}`] = {
      born: 1,
      c: {
        mesh: { shape: "box", size: [1, 1, 1] },
        transform: { pos: [(i % 100) * 2, 0, Math.floor(i / 100) * 2], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      },
    };
  }
  const bigSt: any = { status: "ok", entities: bigEntities };
  const bigPlay = createPlayStore();
  for (let i = 0; i < 520; i++) {
    bigPlay.set(`e-${i}/disabled.value`, true, { state: bigSt });
  }
  spatial(bigSt);
  const ix0 = spatialPlay(bigSt, bigPlay);
  const incBefore = playIndexStats.incrementalUpdates;
  const rebBefore = playIndexStats.rebuilds;
  // Flip just 3 entities — must perform an incremental update touching only 3 entities, 0 rebuilds!
  bigPlay.set("e-600/disabled.value", true, { state: bigSt });
  bigPlay.set("e-601/collider.enabled", false, { state: bigSt });
  bigPlay.set("e-0/disabled.value", false, { state: bigSt }); // pruned back to default -> re-indexed!
  const ix1 = spatialPlay(bigSt, bigPlay);
  const incOk =
    ix1 === ix0 &&
    playIndexStats.rebuilds === rebBefore &&
    playIndexStats.incrementalUpdates === incBefore + 1 &&
    playIndexStats.lastDirtyCount === 3 &&
    !ix1.rec.has("e-600") &&
    !ix1.rec.has("e-601") &&
    ix1.rec.has("e-0");

  S.check(
    "PV2 openable/disabled flips write 0 log lines, refresh Sight, update LASTIX_PLAY in O(|dirty|) on 10k entities, clear via reset-play, and enforce render Law 2",
    !solidOffRes.ok &&
      solidOffRes.refused.code === "solid-field" &&
      okOffRes.ok === true &&
      !bigOffRes.ok &&
      bigOffRes.refused.code === "bounds" &&
      renderFlagsOk &&
      useRes.ok === true &&
      linesAfter === linesBefore &&
      openedInPlay &&
      flips > 0 &&
      clearedOk &&
      restoredOk &&
      builderClearOk &&
      incOk,
    JSON.stringify({
      solidOff: solidOffRes.refused?.code,
      okOff: okOffRes.ok,
      bigOff: bigOffRes.refused?.code,
      renderFlagsOk,
      logDelta: linesAfter - linesBefore,
      openedInPlay,
      flips,
      clearedOk,
      restoredOk,
      incOk,
      lastDirtyCount: playIndexStats.lastDirtyCount,
    }),
  );
}

// 3. [address, value, actorId] delivers 4 present friends' public per:"person" scores while isolating "self" hands,
//    fails closed on "team*" when viewerTeam == null, auto-prunes defaults, and forgetActor purges RAM before disk
{
  const dir = scratch("play-person");
  const pv = new PlayValues(dir);
  const friends = [
    "u-alice000000000000000",
    "u-bob00000000000000000",
    "u-carol000000000000000",
    "u-dave0000000000000000",
  ];
  const sigPublic = schemaSigOf({ type: "number", keep: "world", per: "person", seenBy: "everyone" });

  friends.forEach((actorId, idx) => {
    pv.store.set("hole-1/var:strokes.value", idx + 2, {
      per: "person",
      actorId,
      keep: "world",
      seenBy: "everyone",
      defaultValue: 0,
      schemaSig: sigPublic,
    });
    pv.store.set("table-1/var:hand.value", [`card-${idx}`], {
      per: "person",
      actorId,
      keep: "world",
      seenBy: "self",
    });
    pv.store.set("flag-1/var:intel.value", "flank-left", {
      per: "person",
      actorId,
      keep: "live",
      seenBy: "team",
      team: "red",
    });
  });
  pv.flush();

  // Alice joins: sees all 4 public scores as 3-element tuples, ONLY her own hand, and 0 team entries when viewerTeam == null
  const aliceFrames = pv.joinMessagesFor({ actorId: friends[0], role: "basic", team: null }, friends);
  const aliceTuples = aliceFrames.flatMap((f) => f.values);
  const publicScores = aliceTuples.filter((t) => t[0] === "hole-1/var:strokes.value");
  const hands = aliceTuples.filter((t) => t[0] === "table-1/var:hand.value");
  const teamLeaked = aliceTuples.some((t) => t[0] === "flag-1/var:intel.value");
  const tagTeamFailClosed = !mayRead({ seenBy: "tag:team:red", per: "world" }, friends[0], "basic", null);

  // Auto-pruning: returning Dave's strokes to default (0) deletes the key
  const countBeforePrune = pv.store.personCount(friends[3]);
  const pruneRes = pv.store.set("hole-1/var:strokes.value", 0, {
    per: "person",
    actorId: friends[3],
    keep: "world",
    seenBy: "everyone",
    defaultValue: 0,
  });
  const countAfterPrune = pv.store.personCount(friends[3]);

  // forgetActor(bob): must purge RAM before disk unlink; verify file gone and RAM empty
  const bobFile = path.join(pv.playersDir, `${friends[1]}.json`);
  const bobFileExisted = fs.existsSync(bobFile);
  const forgetRes = pv.forgetActor(friends[1]);
  const bobRamGone = pv.store.personCount(friends[1]) === 0;
  const bobFileGone = !fs.existsSync(bobFile);

  // Disconnect grace (120 s) for per:"person" keep:"live" entries:
  // Carol disconnects at t=1000 -> still alive at +60 s; Alice disconnects & reconnects -> spared;
  // at +121 s Carol's keep:"live" entry is swept while her keep:"world" strokes remain!
  const tDisc = 1_700_000_000_000;
  pv.markDisconnected(friends[2], tDisc);
  pv.markDisconnected(friends[0], tDisc);
  pv.markConnected(friends[0]);
  const sweepEarly = pv.sweepDisconnected(tDisc + 60_000);
  const carolLiveStillThere = pv.store.get("flag-1/var:intel.value", friends[2]) !== null;
  const sweepLate = pv.sweepDisconnected(tDisc + 121_000);
  const graceOk =
    aliceFrames[0]?.full === true &&
    sweepEarly.removedEntries === 0 &&
    carolLiveStillThere &&
    sweepLate.sweptActors.includes(friends[2]) &&
    pv.store.get("flag-1/var:intel.value", friends[2]) === null &&
    pv.store.get("hole-1/var:strokes.value", friends[2]) !== null &&
    pv.store.get("flag-1/var:intel.value", friends[0]) !== null;

  pv.close();
  S.check(
    "PV3 [address, value, actorId] streams 4 friends' public scores, isolates 'self', fails closed on 'team*', auto-prunes defaults, honors 120 s disconnect grace, and forgetActor purges RAM + disk",
    publicScores.length === 4 &&
      publicScores.every((t) => t.length === 3) &&
      hands.length === 1 &&
      hands[0][2] === friends[0] &&
      !teamLeaked &&
      tagTeamFailClosed &&
      pruneRes.pruned === true &&
      countAfterPrune === countBeforePrune - 1 &&
      bobFileExisted &&
      forgetRes.ramRemoved >= 2 &&
      forgetRes.fileRemoved === true &&
      bobRamGone &&
      bobFileGone &&
      graceOk,
    JSON.stringify({
      publicScores: publicScores.length,
      hands: hands.length,
      teamLeaked,
      tagTeamFailClosed,
      pruned: pruneRes.pruned,
      bobFileExisted,
      forgetRes,
      bobRamGone,
      bobFileGone,
    }),
  );
}

// 4. 5,000 rapid writes to one key coalesce cleanly, and under > 200 dirty pose keys,
//    discrete non-pose keys drain first ahead of round-robin pose updates with more: true
{
  const store = createPlayStore();
  // 5,000 rapid writes to one key
  for (let i = 0; i < 5_000; i++) {
    store.set("counter-1/var:n.value", i, { keep: "live" });
  }
  const coalescedCount = store.dirtyCount;
  const firstDrain = store.drainDirty(100);
  const coalescedOk =
    coalescedCount === 1 &&
    firstDrain.values.length === 1 &&
    firstDrain.values[0][0] === "counter-1/var:n.value" &&
    firstDrain.values[0][1] === 4_999 &&
    firstDrain.more === false;

  // Now dirty 220 pose keys FIRST, then 15 discrete non-pose keys AFTER
  for (let i = 0; i < 220; i++) {
    store.set(`prop-${i}/grabbable.pose`, { pos: [i, 0, 0], q: [0, 0, 0, 1] }, { keep: "live" });
  }
  for (let i = 0; i < 15; i++) {
    store.set(`door-${i}/openable.open`, true, { keep: "world" });
  }

  const tick1 = store.drainDirty(100);
  const first15AreDiscrete = tick1.values.slice(0, 15).every(([addr]) => addr.endsWith("/openable.open"));
  const rest85ArePose = tick1.values.slice(15).every(([addr]) => addr.endsWith(".pose"));

  const tick2 = store.drainDirty(100);
  const tick3 = store.drainDirty(100);

  // Client store applies drained messages cleanly and clears stale entries on full: true reconnect snapshot
  const clientStore = createClientPlayStore();
  clientStore.applyMessage({ type: "play", values: tick1.values, at: Date.now(), more: tick1.more });
  const beforeFull = clientStore.getField("door-0", "openable", "open") === true && clientStore.size === 100;
  clientStore.applyMessage({ type: "play", full: true, values: [["door-99/openable.open", true]], at: Date.now() });
  const clientAppliedOk =
    beforeFull &&
    clientStore.size === 1 &&
    clientStore.getField("door-0", "openable", "open") === undefined &&
    clientStore.getField("door-99", "openable", "open") === true;

  S.check(
    "PV4 5,000 rapid writes coalesce to 1 tuple; discrete non-pose keys drain ahead of > 200 dirty pose keys with more: true",
    coalescedOk &&
      tick1.values.length === 100 &&
      tick1.more === true &&
      first15AreDiscrete &&
      rest85ArePose &&
      tick2.values.length === 100 &&
      tick2.more === true &&
      tick3.values.length === 35 &&
      tick3.more === false &&
      clientAppliedOk,
    JSON.stringify({
      coalescedOk,
      t1: [tick1.values.length, tick1.more, first15AreDiscrete, rest85ArePose],
      t2: [tick2.values.length, tick2.more],
      t3: [tick3.values.length, tick3.more],
      clientAppliedOk,
    }),
  );
}

// 5. Server restart restores keep: "world" (openable.open, text.text) from 0600 files and resets keep: "live" clocks
{
  const dir = scratch("play-restart");
  const pv1 = new PlayValues(dir);
  const now = 1_700_000_500_000;
  pv1.store.set("door-1/openable.open", true, { keep: "world" });
  pv1.store.set("sign-1/text.text", "Welcome!", { keep: "world" });
  pv1.store.set("clock-1/timer:round.clock", makeClock({ t0: now, offset: 12, playing: true, speed: 1 }), { keep: "live" });
  pv1.close();

  const stat = fs.statSync(pv1.worldFile);
  const modeOk = process.platform === "win32" || (stat.mode & 0o777) === 0o600;

  // Simulate server restart by opening a fresh PlayValues on the same worldDir
  const pv2 = new PlayValues(dir);
  const doorRestored = pv2.store.getValue("door-1/openable.open") === true;
  const textRestored = pv2.store.getValue("sign-1/text.text") === "Welcome!";
  const clockReset = pv2.store.get("clock-1/timer:round.clock") === null;
  const clockFallbackZero = playhead(pv2.store.getValue("clock-1/timer:round.clock"), now + 5000) === 0;
  pv2.close();

  S.check(
    "PV5 server restart restores keep: 'world' (openable.open, text.text) from 0600 play.json and resets keep: 'live' clocks",
    modeOk && doorRestored && textRestored && clockReset && clockFallbackZero,
    JSON.stringify({ mode: (stat.mode & 0o777).toString(8), doorRestored, textRestored, clockReset }),
  );
}

S.done();

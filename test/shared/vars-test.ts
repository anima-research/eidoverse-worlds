// test/shared/vars-test.ts — Components C-3: Orthogonal Variables (`var:<k>`),
// lexical lookup, dynamic write permissions, per-copy `saveKey`, `schemaSig` invalidation,
// `varSeen` projection, and `var` + `my-world-data` ephemeral verbs (+4 fast -test rows).
//   PATH=/home/gemini/.bun/bin:$PATH BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/vars-test.ts

import { scratch } from "../gate/common.ts";
import { suite } from "../gate/suite.ts";
import { scratchWorld, worldObject } from "../harness/scratch-world.ts";
import {
  canonicalVarKey,
  expectedVarSigForState,
  resolveVar,
  validateVarValue,
  varCompName,
  varExprIdent,
  varSaveAddress,
  varSchemaSig,
  varSeen,
} from "../../shared/vars.js";
import { perceivedRecord } from "../../shared/protocol/perceive.js";
import { PlayValues } from "../../server/play-values.ts";

const S = suite("vars");

// Row 1: 1-part lamp holds var:lit without object-root; lexical lookup from child button's
// object-root reads/writes parent machine's var, stops at socket (continuing to @world),
// and hard-stops before @world at a plot wall.
{
  const W = scratchWorld("vars-r1", { owner: "olive" });
  const w = worldObject(W);

  // 1-part lamp without object-root (part: true omits object-root)
  const mkLamp = W.call("create", {
    id: "lamp-1",
    model: "crate",
    part: true,
    components: {
      "var:lit": { type: "bool", start: false, changedBy: "basic" },
    },
  });
  const lampNoRoot = W.state().entities["lamp-1"]?.c?.["object-root"] === undefined;
  const lampRes = resolveVar(W.state(), "lamp-1", "lit");
  const lampWrite = W.call("var", { id: "lamp-1", name: "lit", value: true }, "olive");

  // Parent machine (object-root) with var:coins + child button (own object-root)
  W.call("create", {
    id: "machine-1",
    model: "crate",
    components: {
      "object-root": {},
      "var:coins": { type: "int", start: 0, changedBy: "basic" },
    },
  });
  W.call("create", {
    id: "btn-1",
    model: "crate",
    components: {
      "object-root": {},
      parent: { to: "machine-1" },
    },
  });
  const btnRes = resolveVar(W.state(), "btn-1", "coins");
  const btnWrite = W.call("var", { id: "btn-1", name: "coins", value: 5 }, "olive");
  const machineCoins = w.play.getValue("machine-1/var:coins.value");

  // Socket boundary: prop under a socket on machine-1 skips machine-1's var:coins and continues to @world
  W.call("set", {
    id: "@world",
    component: "var:coins",
    value: { type: "int", start: 99, changedBy: "basic" },
  });
  W.call("create", {
    id: "sock-1",
    components: {
      parent: { to: "machine-1" },
      socket: { name: "slot-a" },
    },
  });
  W.call("create", {
    id: "prop-1",
    model: "crate",
    components: {
      parent: { to: "sock-1" },
    },
  });
  const sockRes = resolveVar(W.state(), "prop-1", "coins");

  // Plot wall: entity inside a plot hard-stops before @world (does not resolve @world.var:coins)
  const plotState = {
    entities: {
      "@world": { c: { "var:coins": { type: "int", start: 99, changedBy: "basic" } } },
      "plot-1": { c: { plot: { size: [10, 10] } } },
      "plot-lamp": { c: { parent: { to: "plot-1" }, "var:local-flag": { type: "bool", start: false } } },
    },
  };
  const plotOwn = resolveVar(plotState, "plot-lamp", "local-flag");
  const plotBlocked = resolveVar(plotState, "plot-lamp", "coins");

  S.check(
    "V1 lexical scope: 1-part lamp without object-root, child button -> parent machine, socket -> @world, plot hard-stop",
    mkLamp.ok &&
      lampNoRoot &&
      lampRes?.entityId === "lamp-1" &&
      lampWrite.ok &&
      w.play.getValue("lamp-1/var:lit.value") === true &&
      btnRes?.entityId === "machine-1" &&
      btnWrite.ok &&
      btnWrite.id === "machine-1" &&
      machineCoins === 5 &&
      sockRes?.entityId === "@world" &&
      plotOwn?.entityId === "plot-lamp" &&
      plotBlocked === null,
    JSON.stringify({
      mkLampOk: mkLamp.ok,
      lampNoRoot,
      lampRes: lampRes?.entityId,
      lampWrite: lampWrite.ok,
      btnRes: btnRes?.entityId,
      btnWrite,
      machineCoins,
      sockRes: sockRes?.entityId,
      plotOwn: plotOwn?.entityId,
      plotBlocked,
    }),
  );
}

// Row 2: my_score <-> var:my-score, @time (> 1.8e9) unclamped, keep: "local" defaults
// changedBy: "basic" (refusing "rules"), bare seenBy: "team" on per: "world" refuses shape,
// and omitted saveKey gives duplicated copies independent save addresses.
{
  const W = scratchWorld("vars-r2", { owner: "olive" });
  const w = worldObject(W);

  // Snake/kebab canonicalization
  const canonOk =
    canonicalVarKey("my_score") === "my-score" &&
    canonicalVarKey("var:my_score") === "my-score" &&
    varCompName("my_score") === "var:my-score" &&
    varExprIdent("my-score") === "my_score";

  // @time > 1.8e9 round-trips unclamped when min/max omitted
  const stamp = 1_893_456_789.25;
  W.call("set", {
    id: "@world",
    component: "var:my-score",
    value: { type: "number", changedBy: "basic" },
  });
  const writeSnake = W.call("var", { name: "my_score", value: stamp }, "olive");
  const readBack = w.play.getValue("@world/var:my-score.value");

  // keep: "local" defaults changedBy to "basic" and refuses changedBy: "rules" with conflict
  const localOk = W.call("set", {
    id: "@world",
    component: "var:pref-fov",
    value: { type: "number", keep: "local", per: "person", seenBy: "self" },
  });
  const localDef = W.state().entities["@world"]?.c?.["var:pref-fov"];
  const localRulesBad = W.call("set", {
    id: "@world",
    component: "var:pref-bad",
    value: { type: "number", keep: "local", per: "person", seenBy: "self", changedBy: "rules" },
  });

  // bare seenBy: "team" on per: "world" refuses shape
  const teamWorldBad = W.call("set", {
    id: "@world",
    component: "var:team-bad",
    value: { type: "int", per: "world", seenBy: "team" },
  });

  // Omitted saveKey gives duplicated copies independent save addresses (18 golf holes)
  W.call("create", {
    id: "hole-1",
    model: "crate",
    components: {
      "var:strokes": { type: "int", keep: "world", per: "person", changedBy: "basic" },
    },
  });
  const dup = W.call("create", { id: "hole-2", from: "hole-1" });
  const def1 = W.state().entities["hole-1"]?.c?.["var:strokes"];
  const def2 = W.state().entities["hole-2"]?.c?.["var:strokes"];
  const addr1 = varSaveAddress("hole-1", "strokes", def1);
  const addr2 = varSaveAddress("hole-2", "strokes", def2);
  const w1 = W.call("var", { id: "hole-1", name: "strokes", value: 3 }, "olive");
  const w2 = W.call("var", { id: "hole-2", name: "strokes", value: 5 }, "olive");
  const v1 = w.play.getValue(addr1, "olive");
  const v2 = w.play.getValue(addr2, "olive");

  // Explicit saveKey produces stable shared save address independent of entityId
  const explicitAddrA = varSaveAddress("copy-a", "best", { type: "int", keep: "world", per: "person", saveKey: "course-best" });
  const explicitAddrB = varSaveAddress("copy-b", "best", { type: "int", keep: "world", per: "person", saveKey: "course-best" });

  // Clamping only when min/max are explicitly set
  const clamped = validateVarValue({ type: "number", min: 0, max: 10 }, 42);
  const unclamped = validateVarValue({ type: "number" }, stamp);

  S.check(
    "V2 snake/kebab, @time > 1.8e9 unclamped, keep:local default/conflict, team on per:world shape, omitted saveKey independence",
    canonOk &&
      writeSnake.ok &&
      readBack === stamp &&
      localOk.ok &&
      localDef?.changedBy === "basic" &&
      !localRulesBad.ok &&
      localRulesBad.refused?.code === "conflict" &&
      !teamWorldBad.ok &&
      teamWorldBad.refused?.code === "shape" &&
      dup.ok &&
      addr1 !== addr2 &&
      w1.ok &&
      w2.ok &&
      v1 === 3 &&
      v2 === 5 &&
      explicitAddrA === explicitAddrB &&
      clamped.ok &&
      clamped.value === 10 &&
      unclamped.ok &&
      unclamped.value === stamp,
    JSON.stringify({
      canonOk,
      writeSnake: writeSnake.ok,
      readBack,
      localOk: localOk.ok,
      localChangedBy: localDef?.changedBy,
      localRulesBad: localRulesBad.refused?.code,
      teamWorldBad: teamWorldBad.refused?.code,
      addr1,
      addr2,
      v1,
      v2,
      explicitAddrA,
      explicitAddrB,
    }),
  );
}

// Row 3: read-only-var and muted refusals on var, plus varSeen strips non-public start from "see" viewers.
{
  const W = scratchWorld("vars-r3", { owner: "olive" });
  const bob = "u-bob000000000000000000";
  W.call("set", { id: "@world", component: "roles:" + bob, value: { role: "basic" } });

  W.call("create", {
    id: "board-1",
    model: "crate",
    components: {
      "var:rules-only": { type: "int", start: 1, changedBy: "rules" },
      "var:public-note": { type: "text", start: "hi", seenBy: "everyone", changedBy: "basic" },
      "var:private-note": { type: "text", start: "secret-hand", per: "person", seenBy: "self", changedBy: "basic" },
      "var:local-note": { type: "text", start: "local-pref", keep: "local", per: "person", seenBy: "self" },
    },
  });

  // read-only-var refusal when changedBy is "rules"
  const roRes = W.call("var", { id: "board-1", name: "rules-only", value: 99 }, bob);

  // Mute bob in chat: non-"self" text var refuses muted, while "self" text var still succeeds
  const muteRes = W.call("mute", { who: bob, minutes: 10, channels: ["chat"], reason: "test" }, "olive");
  const mutedPub = W.call("var", { id: "board-1", name: "public-note", value: "spam" }, bob);
  const mutedSelf = W.call("var", { id: "board-1", name: "private-note", value: "my own note" }, bob);

  // varSeen strips start unless seenBy === "everyone" || keep === "local"
  const seen = perceivedRecord(W.state(), "board-1");
  const directStrip = varSeen({ type: "text", start: "hidden", per: "person", seenBy: "self" });
  const directKeep = varSeen({ type: "text", start: "shown", keep: "local", per: "person", seenBy: "self" });

  S.check(
    "V3 read-only-var & muted refusals on var, and varSeen strips non-public start from 'see' viewers",
    !roRes.ok &&
      roRes.refused?.code === "read-only-var" &&
      muteRes.ok &&
      !mutedPub.ok &&
      mutedPub.refused?.code === "muted" &&
      mutedSelf.ok &&
      seen?.["var:public-note"]?.start === "hi" &&
      !("start" in (seen?.["var:private-note"] ?? {})) &&
      seen?.["var:local-note"]?.start === "local-pref" &&
      !("start" in directStrip) &&
      directKeep.start === "shown",
    JSON.stringify({
      roCode: roRes.refused?.code,
      muteOk: muteRes.ok,
      mutedPubCode: mutedPub.refused?.code,
      mutedSelfOk: mutedSelf.ok,
      seenPubStart: seen?.["var:public-note"]?.start,
      seenPrivHasStart: "start" in (seen?.["var:private-note"] ?? {}),
      seenLocalStart: seen?.["var:local-note"]?.start,
    }),
  );
}

// Row 4: Changing type or widening seenBy: "self" -> "everyone" invalidates cold players/<id>.json
// entries via schemaSig, and my-world-data read + erase round-trip cleanly.
{
  const dir = scratch("vars-r4");
  const W = scratchWorld("vars-r4-w", { owner: "olive" });
  const w = worldObject(W);
  const pv1 = new PlayValues(dir);
  w.play = pv1.store;
  w.playValues = pv1;

  const alice = "u-alice0000000000000000";
  W.call("set", { id: "@world", component: "roles:" + alice, value: { role: "basic" } });

  // Author two persisted per-person vars: one whose type will change, one whose seenBy will widen self -> everyone
  W.call("set", {
    id: "@world",
    component: "var:rank-num",
    value: { type: "int", keep: "world", per: "person", seenBy: "everyone", changedBy: "basic" },
  });
  W.call("set", {
    id: "@world",
    component: "var:secret-hand",
    value: { type: "text", keep: "world", per: "person", seenBy: "self", changedBy: "basic" },
  });
  W.call("set", {
    id: "@world",
    component: "var:stable-score",
    value: { type: "int", keep: "world", per: "person", seenBy: "everyone", changedBy: "basic" },
  });

  // Alice writes all three + add a leaderboard row for alice
  W.call("var", { name: "rank-num", value: 7 }, alice);
  W.call("var", { name: "secret-hand", value: "ace-of-spades" }, alice);
  W.call("var", { name: "stable-score", value: 42 }, alice);
  pv1.store.set("@world/leaderboard:speed.entries", [{ actorId: alice, score: 120, at: 1000 }], {
    per: "world",
    keep: "world",
    seenBy: "everyone",
  });
  pv1.flush();

  // my-world-data read returns alice's vars and leaderboard entry
  const readBefore = W.call("my-world-data", { op: "read" }, alice);
  const readBeforeOk =
    readBefore.ok &&
    readBefore.vars?.["@world/var:rank-num.value"] === 7 &&
    readBefore.vars?.["@world/var:secret-hand.value"] === "ace-of-spades" &&
    readBefore.vars?.["@world/var:stable-score.value"] === 42 &&
    readBefore.leaderboards?.speed?.score === 120 &&
    readBefore.leaderboards?.speed?.rank === 1;

  // Owner changes rank-num type (int -> text) and widens secret-hand seenBy (self -> everyone)
  const sigBefore1 = varSchemaSig(W.state().entities["@world"].c["var:rank-num"]);
  const sigBefore2 = varSchemaSig(W.state().entities["@world"].c["var:secret-hand"]);
  const chgType = W.call("set", {
    id: "@world",
    component: "var:rank-num",
    value: { type: "text", keep: "world", per: "person", seenBy: "everyone", changedBy: "basic" },
  });
  const chgSeen = W.call("set", {
    id: "@world",
    component: "var:secret-hand",
    value: { seenBy: "everyone" },
    merge: true,
  });
  const sigAfter1 = varSchemaSig(W.state().entities["@world"].c["var:rank-num"]);
  const sigAfter2 = varSchemaSig(W.state().entities["@world"].c["var:secret-hand"]);

  // Live RAM values for changed vars were cleared immediately, while stable-score remains
  const liveClearedOk =
    pv1.store.getValue("@world/var:rank-num.value", alice) === undefined &&
    pv1.store.getValue("@world/var:secret-hand.value", alice) === undefined &&
    pv1.store.getValue("@world/var:stable-score.value", alice) === 42;

  // Cold restart: do NOT flush pv1 after schema change — simulate cold players/<alice>.json from before the edit
  const pv2 = new PlayValues(dir);
  const loadedCount = pv2.loadActor(alice, expectedVarSigForState(W.state()));
  const coldInvalidatedOk =
    loadedCount === 1 &&
    pv2.store.getValue("@world/var:rank-num.value", alice) === undefined &&
    pv2.store.getValue("@world/var:secret-hand.value", alice) === undefined &&
    pv2.store.getValue("@world/var:stable-score.value", alice) === 42;

  // Attach pv2 to w and test my-world-data erase
  w.play = pv2.store;
  w.playValues = pv2;
  const eraseRes = W.call("my-world-data", { op: "erase" }, alice);
  const readAfter = W.call("my-world-data", { op: "read" }, alice);
  const eraseOk =
    eraseRes.ok &&
    eraseRes.cleared >= 1 &&
    readAfter.ok &&
    Object.keys(readAfter.vars ?? {}).length === 0 &&
    Object.keys(readAfter.leaderboards ?? {}).length === 0;

  pv1.close();
  pv2.close();

  S.check(
    "V4 schemaSig invalidates live + cold players/<id>.json on type/seenBy change, and my-world-data read + erase round-trip",
    readBeforeOk &&
      chgType.ok &&
      chgSeen.ok &&
      sigBefore1 !== sigAfter1 &&
      sigBefore2 !== sigAfter2 &&
      liveClearedOk &&
      coldInvalidatedOk &&
      eraseOk,
    JSON.stringify({
      readBeforeOk,
      chgTypeOk: chgType.ok,
      chgSeenOk: chgSeen.ok,
      liveClearedOk,
      loadedCount,
      coldInvalidatedOk,
      eraseOk,
      readAfter,
    }),
  );
}

S.done();

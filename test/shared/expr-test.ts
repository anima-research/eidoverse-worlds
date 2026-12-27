// gate: lane=core
// test/shared/expr-test.ts — fast unit test rows for strict CEL-like shared/expr.js, bind:<k>, and timeline:<k>.
//   PATH=/home/gemini/.bun/bin:$PATH BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/expr-test.ts
import { suite } from "../gate/suite.ts";
import {
  ExprError,
  MAX_JOIN_BYTES,
  validateExpr,
  evalExpr,
  lexicalRootOf,
  identToSlug,
} from "../../shared/expr.js";
import { utf8Len } from "../../shared/protocol/fold.js";
import { createPlayStore } from "../../shared/play.js";
import { splitBindField, normalizeBindField, evalBindingsFor } from "../../shared/bindings.js";
import { evaluateBoundComponents } from "../../mcpl/agent-senses.ts";
import { parseKey, evalValueTrack, mapLoopTime, evalTimelineValues } from "../../shared/timeline.js";

const { check, done } = suite("expr-test");

// Row E1: operator precedence, escapes, JCS deep == / !=, contains, at, str, len(codepoints), round(half-away-from-zero), and syntax/depth/node refusal.
{
  const prec = evalExpr("2 + 3 * 4 == 14 && (2 + 3) * 4 == 20 && !false && -5 + 8 == 3");
  const tern = evalExpr("1 > 2 ? 'no' : 3 >= 3 ? 'yes' : 'never'");
  const esc = evalExpr('"line1\\n\\t\\"ok\\""');
  const deepEq = evalExpr("[1, 2, 3] == [1, 2, 3] && [1, 2] != [2, 1]");
  const contArr = evalExpr("contains([1, 2, 9], 2)");
  const contStr = evalExpr("contains('mini-golf', 'golf')");
  const atArr = evalExpr("at([10, 20, 30], 1) == 20 && at([10], 5) == null");
  const emojiLen = evalExpr("len('🙂') == 1 && len('abc') == 3 && len([1, 2]) == 2");
  const roundHalf = evalExpr("round(-2.5) == -3 && round(2.5) == 3");
  const strBuilt = evalExpr("'score=' + str(42) + ',' + str(true)");

  const badSyn = validateExpr("1 + * 2");
  const badTerm = validateExpr("'unterminated");
  const badHex = validateExpr("0xff8800");
  const badObj = validateExpr("{ a: 1 }");
  const badIdx = validateExpr("[1, 2][0]");
  const badDepth = validateExpr("(".repeat(40) + "1" + ")".repeat(40));
  const badNodes = validateExpr(Array.from({ length: 40 }, () => "1").join(" + "));
  const badBigInt = validateExpr("9007199254740993");

  check(
    "E1 precedence, escapes, deep ==/!=, contains, at(), str(), codepoint len(), round(-2.5)==-3, and syntax/bounds refusal",
    prec === true &&
      tern === "yes" &&
      esc === 'line1\n\t"ok"' &&
      deepEq === true &&
      contArr === true &&
      contStr === true &&
      atArr === true &&
      emojiLen === true &&
      roundHalf === true &&
      strBuilt === "score=42,true" &&
      !badSyn.ok && badSyn.code === "syntax" &&
      !badTerm.ok && badTerm.code === "syntax" &&
      !badHex.ok && badHex.code === "syntax" &&
      !badObj.ok && badObj.code === "syntax" &&
      !badIdx.ok && badIdx.code === "syntax" &&
      !badDepth.ok && badDepth.code === "syntax" &&
      !badNodes.ok && badNodes.code === "syntax" &&
      !badBigInt.ok && badBigInt.code === "syntax",
    { prec, tern, esc, deepEq, contArr, contStr, atArr, emojiLen, roundHalf, strBuilt, badSyn, badTerm, badHex, badObj, badIdx, badDepth, badNodes, badBigInt },
  );
}

// Row E2: strict CEL typing (no JS coercions!), parse-time @/arity/varOf-literal checks, nested list refusal, join cap, nameOf, random/smooth guards.
{
  const debugEvents: any[] = [];
  const ctx: any = {
    mode: "rule",
    selfId: "hole-1",
    ruleKey: "score",
    by: "u-aaaaaaaaaaaaaaaaaaaa",
    thing: "ball-1",
    from: "cup-1",
    time: 12.5,
    data: { speed: 7.5 },
    nameOf: (id: string) => (id === "u-aaaaaaaaaaaaaaaaaaaa" ? "Rowan" : id),
    readTimer: (slug: string) => (slug === "shot-clock" ? { left: 4.5, elapsed: 5.5, running: true, progress: 0.55 } : null),
    random: () => 0.42,
    onDebug: (e: any) => debugEvents.push(e),
  };

  // Every JS coercion footgun from C5-cold-read #8 throws ExprError("type" | "math")
  const mustThrow = (expr: string, code?: string) => {
    try { evalExpr(expr, ctx); return false; }
    catch (e) { return e instanceof ExprError && (!code || e.code === code); }
  };
  const noCoerce =
    mustThrow("1 + '1'", "type") &&
    mustThrow("'10' < '9'", "type") &&
    mustThrow("null < 1", "type") &&
    mustThrow("'5' * '2'", "type") &&
    mustThrow("true + true", "type") &&
    mustThrow("1 < 2 < 3", "type") &&
    mustThrow("3 > 2 > 1", "type") &&
    mustThrow("nosuchvar + 1", "type") &&
    mustThrow("10 / 0", "math") &&
    mustThrow("5 % 0", "math") &&
    mustThrow("[[1, 2]]", "bounds");

  // Parse-time checks: unknown @name, wrong arity, quoted id in varOf()
  const badAt = validateExpr("@tiem");
  const badClamp = validateExpr("clamp(5)");
  const badRandArgs = validateExpr("random(1, 6)");
  const badVarOfLit = validateExpr("varOf('e-123', 'score')");
  const badVarOfPlaceholder = validateExpr("varOf('$q', 'n')");

  // join 1024 B UTF-8 cap + timer props + nameOf
  const bigList = Array.from({ length: 400 }, () => "golf⛳");
  const joined = evalExpr("join(@data.items, ',')", { ...ctx, data: { items: bigList } });
  const joinedBytes = utf8Len(joined);
  const timerOk = evalExpr("shot_clock.running && shot_clock.left == 4.5 && shot_clock.progress == 0.55", ctx);
  const nameOk = evalExpr("nameOf(@by) == 'Rowan'", ctx);

  // random() rule-only & smooth() viewer-bind-only guards
  const randInRule = evalExpr("random()", ctx) === 0.42;
  const smoothInRuleVal = validateExpr("smooth(x, 0.2)", { mode: "rule" });
  const randInBindVal = validateExpr("random()", { mode: "bind" });
  const smoothInBind = evalExpr("smooth(10, 0.2)", { mode: "bind", smooth: (x: number, h: number) => x * h }) === 2;
  let randBindThrew = false;
  try { evalExpr("random()", { mode: "bind" }); } catch (e) { randBindThrew = e instanceof ExprError && e.code === "mode"; }
  let smoothRuleThrew = false;
  try { evalExpr("smooth(1, 0.1)", { mode: "rule" }); } catch (e) { smoothRuleThrew = e instanceof ExprError && e.code === "mode"; }

  check(
    "E2 strict CEL typing (0 JS coercions), parse-time @/arity/varOf checks, nested list refusal, join cap, nameOf, random/smooth guards",
    noCoerce &&
      !badAt.ok && !badClamp.ok && !badRandArgs.ok && !badVarOfLit.ok && !badVarOfPlaceholder.ok &&
      joinedBytes <= MAX_JOIN_BYTES && joinedBytes > 0 && debugEvents.some((e) => e.code === "bounds") &&
      timerOk === true && nameOk === true &&
      randInRule && !smoothInRuleVal.ok && !randInBindVal.ok && smoothInBind && randBindThrew && smoothRuleThrew,
    { noCoerce, badAt, badClamp, badRandArgs, badVarOfLit, badVarOfPlaceholder, joinedBytes, timerOk, nameOk },
  );
}

// Row E3: lexicalRootOf walk stops at socket and plot boundaries + bare snake_case <-> kebab-case var resolution.
{
  const st = {
    entities: {
      "@world": { c: { "var:global-score": { type: "int", start: 99 } } },
      "machine": { c: { "object-root": {}, "var:my-score": { type: "int", start: 7 } } },
      "part-a": { c: { parent: { to: "machine" } } },
      "sock-1": { c: { parent: { to: "machine" }, socket: { name: "slot" } } },
      "in-sock": { c: { parent: { to: "sock-1" } } },
      "plot-1": { c: { parent: { to: "machine" }, plot: { owner: "u-bbbbbbbbbbbbbbbbbbbb" } } },
      "in-plot": { c: { parent: { to: "plot-1" } } },
    },
  };

  const rPart = lexicalRootOf(st, "part-a");
  const rSock = lexicalRootOf(st, "in-sock");
  const rPlot = lexicalRootOf(st, "in-plot");
  const slugOk = identToSlug("my_score") === "my-score";
  const evalVars = evalExpr("my_score + @world.global_score", {
    mode: "rule",
    selfId: "part-a",
    readVar: (id: string, slug: string) => {
      if (id === "@world" && slug === "global-score") return 99;
      if (id === "part-a" && slug === "my-score") return 7;
      return null;
    },
  });

  check(
    "E3 lexicalRootOf climbs to object-root, stops at socket and plot boundaries, and maps snake_case <-> var:kebab-case",
    rPart === "machine" && rSock === "in-sock" && rPlot === "in-plot" && slugOk && evalVars === 106,
    { rPart, rSock, rPlot, slugOk, evalVars },
  );
}

// Row B1: @world sky + environment bind:<k> evaluation + "anim-layer:rest.pose.Arm_L.001" first-dot path split + material alias normalization.
{
  const split = splitBindField("anim-layer:rest.pose.Arm_L.001");
  const normColor = normalizeBindField("material.color");
  const normMetal = normalizeBindField("material:trim.metalness");

  const play = createPlayStore();
  play.set("@world/var:storm", 0.75, { actor: null, keep: "live", seenBy: "everyone" });
  const st = {
    entities: {
      "@world": {
        c: {
          "var:storm": { type: "number", start: 0 },
          sky: { hours: 12 },
          environment: { fogDensity: 0.01 },
          "bind:sky-hour": { field: "sky.hours", value: "12 + storm * 8" },
          "bind:fog": { field: "environment.fogDensity", inputs: { h: { of: "@world", field: "sky.hours" } }, value: "h > 16 ? 0.08 : 0.01" },
        },
      },
    },
  };
  const bound = evalBindingsFor(st, play, "@world", { id: "u-aaaaaaaaaaaaaaaaaaaa" });

  check(
    "B1 @world sky + environment bind:<k> evaluation + 'anim-layer:rest.pose.Arm_L.001' first-dot path split + material normalization",
    split?.comp === "anim-layer:rest" &&
      split?.base === "anim-layer" &&
      split?.slot === "rest" &&
      split?.path === "pose.Arm_L.001" &&
      normColor === "material.baseColor" &&
      normMetal === "material:trim.metallic" &&
      bound["sky.hours"] === 18 &&
      bound["environment.fogDensity"] === 0.08,
    { split, normColor, normMetal, bound },
  );
}

// Row B2: per-reader seenBy:"self" bound text.text evaluation + direct play text.text override for two viewers (@viewer) in agent-senses.
{
  const ALICE = "u-aaaaaaaaaaaaaaaaaaaa";
  const BOB = "u-bbbbbbbbbbbbbbbbbbbb";
  const play = createPlayStore();
  play.set("board-1/var:my-score", 42, { actor: ALICE, keep: "live", seenBy: "self" });
  play.set("board-1/var:my-score", 7, { actor: BOB, keep: "live", seenBy: "self" });
  play.set("sign-1/text.text", "Rung 3 times", { actor: null, keep: "live", seenBy: "everyone" });

  const st = {
    entities: {
      "@world": { c: {} },
      "board-1": {
        c: {
          "var:my-score": { type: "int", per: "person", seenBy: "self", start: 0 },
          text: { text: "" },
          "bind:score-sign": {
            field: "text.text",
            value: "join(['Viewer ', @viewer.id, ': ', my_score], '')",
          },
        },
      },
      "sign-1": {
        c: { text: { text: "zero" } },
      },
    },
  };

  const aliceComps = evaluateBoundComponents(st, play, "board-1", st.entities["board-1"].c, { id: ALICE });
  const bobComps = evaluateBoundComponents(st, play, "board-1", st.entities["board-1"].c, { id: BOB });
  const anonComps = evaluateBoundComponents(st, play, "board-1", st.entities["board-1"].c, { id: "u-cccccccccccccccccccc" });
  const signComps = evaluateBoundComponents(st, play, "sign-1", st.entities["sign-1"].c, { id: ALICE });

  check(
    "B2 per-reader seenBy:'self' bound text.text + direct play text.text override in evalBindingsFor / agent-senses",
    aliceComps.text?.text === `Viewer ${ALICE}: 42` &&
      bobComps.text?.text === `Viewer ${BOB}: 7` &&
      anonComps.text?.text === "Viewer u-cccccccccccccccccccc: 0" &&
      signComps.text?.text === "Rung 3 times",
    { alice: aliceComps.text?.text, bob: bobComps.text?.text, anon: anonComps.text?.text, sign: signComps.text?.text },
  );
}

// Row B3: timeline pingpong/loop/hold + Unified Key object/tuple parity.
{
  const tupleKeys = [
    [0, 0, "linear"],
    [2, 10, "step"],
    [4, 20, "flat"],
    [6, 30, "linear", null, null, null, null, "hold"],
    [8, 40],
  ];
  const objKeys = [
    { t: 0, val: 0, ease: "linear" },
    { t: 2, val: 10, ease: "step" },
    { t: 4, val: 20, ease: "flat" },
    { t: 6, val: 30, ease: "linear", kind: "hold" },
    { t: 8, val: 40 },
  ];
  const samples = [0, 1, 2.5, 3.9, 5, 7, 8];
  const parity = samples.every((t) => Math.abs((evalValueTrack(tupleKeys, t) as number) - (evalValueTrack(objKeys, t) as number)) < 1e-9);
  const stepOk = evalValueTrack(objKeys, 3.5) === 10;
  const holdKindOk = evalValueTrack(objKeys, 7.5) === 30;
  const flatMid = evalValueTrack(objKeys, 5) === 25;

  const lpLoop = Math.abs(mapLoopTime(13, 10, "loop") - 3) < 1e-9;
  const lpPingForward = Math.abs(mapLoopTime(4, 10, "pingpong") - 4) < 1e-9;
  const lpPingBack = Math.abs(mapLoopTime(13, 10, "pingpong") - 7) < 1e-9;
  const lpHold = Math.abs(mapLoopTime(25, 10, "hold") - 10) < 1e-9;

  const tlDef = {
    duration: 10,
    loop: "pingpong",
    tracks: [{ kind: "value", field: "light.intensity", keys: [{ t: 0, val: 0 }, { t: 10, val: 100 }] }],
  };
  const tlVals = evalTimelineValues(tlDef, { running: true, startMs: 0, durationMs: 10000, elapsedMs: 0, loop: "pingpong" }, 13000, "lamp-1");
  const pingValOk = tlVals.length === 1 && Math.abs(tlVals[0].value - 70) < 1e-6;
  const parsedObj = parseKey({ t: 1, val: 5, kind: "breakdown" });

  check(
    "B3 timeline pingpong/loop/hold + Unified Key object/tuple parity",
    parity && stepOk && holdKindOk && flatMid && lpLoop && lpPingForward && lpPingBack && lpHold && pingValOk && parsedObj.ok && parsedObj.key.kind === "breakdown",
    { parity, stepOk, holdKindOk, flatMid, lpLoop, lpPingForward, lpPingBack, lpHold, pingValOk, tlVals, parsedObj },
  );
}

done();

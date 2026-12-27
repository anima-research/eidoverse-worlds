// gate: lane=core
// test/shared/expr-test.ts — 3 fast unit test rows for pure deterministic shared/expr.js.
//   PATH=/home/gemini/.bun/bin:$PATH BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/expr-test.ts
import { suite } from "../gate/suite.ts";
import {
  ExprError,
  MAX_JOIN_BYTES,
  parseExpr,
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

// Row E1: operator precedence, string escapes, JCS deep == / !=, contains, at, and syntax/depth/node refusal.
{
  const prec = evalExpr("2 + 3 * 4 == 14 && (2 + 3) * 4 == 20 && !false && -5 + 8 == 3");
  const tern = evalExpr("1 > 2 ? 'no' : 3 >= 3 ? 'yes' : 'never'");
  const esc = evalExpr('"line1\\n\\t\\"ok\\"\\u0021"');
  const deepObj = evalExpr("{ b: 2, a: [1, { y: 4, x: 3 }] } == { a: [1, { x: 3, y: 4 }], b: 2 }");
  const deepNeq = evalExpr("[1, 2] != [2, 1]");
  const contArr = evalExpr("contains([{ b: 1, a: 2 }, 9], { a: 2, b: 1 })");
  const contStr = evalExpr("contains('mini-golf', 'golf')");
  const atObj = evalExpr("at({ foo: 42 }, 'foo') == 42 && at([10, 20, 30], 1) == 20 && at({}, '__proto__') == null");

  const badSyn = validateExpr("1 + * 2");
  const badTerm = validateExpr("'unterminated");
  // Depth > 32
  const deepSrc = "(".repeat(40) + "1" + ")".repeat(40);
  const badDepth = validateExpr(deepSrc);
  // Node count > 256
  const hugeSrc = Array.from({ length: 150 }, () => "1").join(" + ");
  const badNodes = validateExpr(hugeSrc);

  check(
    "E1 precedence, escapes, JCS deep ==/!=, contains, at(), and syntax/depth/node-count refusal",
    prec === true &&
      tern === "yes" &&
      esc === 'line1\n\t"ok"!' &&
      deepObj === true &&
      deepNeq === true &&
      contArr === true &&
      contStr === true &&
      atObj === true &&
      !badSyn.ok && badSyn.code === "syntax" &&
      !badTerm.ok && badTerm.code === "syntax" &&
      !badDepth.ok && badDepth.code === "syntax" &&
      !badNodes.ok && badNodes.code === "syntax",
    { prec, tern, esc, deepObj, deepNeq, contArr, contStr, atObj, badSyn, badTerm, badDepth, badNodes },
  );
}

// Row E2: join 1024 B UTF-8 cap, quatAxisAngle, posOf, 0xff8800, NaN fallback logging, random/smooth context guards, timer props.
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
    posOf: (ref: string) => (ref === "ball-1" ? [1, 2, 3] : null),
    readTimer: (slug: string) => (slug === "shot-clock" ? { left: 4.5, elapsed: 5.5, running: true, progress: 0.55 } : null),
    random: () => 0.42,
    onDebug: (e: any) => debugEvents.push(e),
  };

  // join 1024 B UTF-8 cap (with multi-byte emoji)
  const bigList = Array.from({ length: 400 }, () => "golf⛳");
  const joined = evalExpr("join(@data.items, ',')", { ...ctx, data: { items: bigList } });
  const joinedBytes = utf8Len(joined);

  // quatAxisAngle
  const q = evalExpr("quatAxisAngle([0, 1, 0], 1.5707963267948966)", ctx);
  const qOk = Array.isArray(q) && q.length === 4 && Math.abs(q[1] - Math.SQRT1_2) < 1e-5 && Math.abs(q[3] - Math.SQRT1_2) < 1e-5;

  // posOf + hex color + timer properties
  const pos = evalExpr("posOf(@thing)[1] == 2", ctx);
  const hex = evalExpr("0xff8800 == 16746496", ctx);
  const timerOk = evalExpr("shot_clock.running && shot_clock.left == 4.5 && shot_clock.progress == 0.55", ctx);

  // NaN / div-by-zero fallback logs to world_debug
  const div0 = evalExpr("10 / 0", ctx);
  const mod0 = evalExpr("5 % 0", ctx);
  const nanLogged = debugEvents.filter((e) => e.code === "nan").length >= 2;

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
    "E2 join 1024 B cap, quatAxisAngle, posOf, 0xff8800, timer fields, NaN fallback debug log, random/smooth guards",
    joinedBytes <= MAX_JOIN_BYTES &&
      joinedBytes > 0 &&
      debugEvents.some((e) => e.code === "bounds") &&
      qOk && pos === true && hex === true && timerOk === true &&
      div0 === 0 && mod0 === 0 && nanLogged &&
      randInRule &&
      !smoothInRuleVal.ok &&
      !randInBindVal.ok &&
      smoothInBind &&
      randBindThrew &&
      smoothRuleThrew,
    { joinedBytes, qOk, pos, hex, timerOk, div0, mod0, nanLogged, randInRule, smoothInRuleVal, randInBindVal, smoothInBind, randBindThrew, smoothRuleThrew },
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

  const rPart = lexicalRootOf(st, "part-a"); // climbs to "machine"
  const rSock = lexicalRootOf(st, "in-sock"); // stops at socket -> "in-sock"
  const rPlot = lexicalRootOf(st, "in-plot"); // stops at plot -> "in-plot"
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

// Row B2: per-reader seenBy:"self" bound text.text evaluation for two different viewers (@viewer) in evalBindingsFor / agent-senses.
{
  const ALICE = "u-aaaaaaaaaaaaaaaaaaaa";
  const BOB = "u-bbbbbbbbbbbbbbbbbbbb";
  const play = createPlayStore();
  play.set("board-1/var:my-score", 42, { actor: ALICE, keep: "live", seenBy: "self" });
  play.set("board-1/var:my-score", 7, { actor: BOB, keep: "live", seenBy: "self" });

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
    },
  };

  const aliceComps = evaluateBoundComponents(st, play, "board-1", st.entities["board-1"].c, { id: ALICE });
  const bobComps = evaluateBoundComponents(st, play, "board-1", st.entities["board-1"].c, { id: BOB });
  const anonComps = evaluateBoundComponents(st, play, "board-1", st.entities["board-1"].c, { id: "u-cccccccccccccccccccc" });

  check(
    "B2 per-reader seenBy:'self' bound text.text evaluates distinctly per @viewer in evalBindingsFor / agent-senses",
    aliceComps.text?.text === `Viewer ${ALICE}: 42` &&
      bobComps.text?.text === `Viewer ${BOB}: 7` &&
      anonComps.text?.text === "Viewer u-cccccccccccccccccccc: 0",
    { alice: aliceComps.text?.text, bob: bobComps.text?.text, anon: anonComps.text?.text },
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

  // Loop modes
  const lpLoop = Math.abs(mapLoopTime(13, 10, "loop") - 3) < 1e-9;
  const lpPingForward = Math.abs(mapLoopTime(4, 10, "pingpong") - 4) < 1e-9;
  const lpPingBack = Math.abs(mapLoopTime(13, 10, "pingpong") - 7) < 1e-9;
  const lpHold = Math.abs(mapLoopTime(25, 10, "hold") - 10) < 1e-9;

  // evalTimelineValues with pingpong clock at t = 13 s (duration 10 s -> local t = 7 s -> linear 0..100 = 70)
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

// gate: lane=core
// test/protocol/rules-check.ts — 5 fast protocol -check rows + 1 real-server end-to-end Mini-Golf + Tag smoke row.
//   PATH=/home/gemini/.bun/bin:$PATH BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/protocol/rules-check.ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";
import { until } from "../gate/wait.ts";
import { startServer, createTestWorlds, requester, ROOT } from "../harness/harness.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import { request, worldOf } from "../../shared/protocol/authority.js";
import { ENGINES } from "../../shared/protocol/sim-layer.js";
import { perceivedRecord, rulesSeen, fsmSeen } from "../../shared/protocol/perceive.js";
import { createClock, startClock, advanceClock } from "../../shared/play-clock.js";
import { RuleEngine, TimerEngine, getWorldDebug } from "../../shared/rules.js";
import { StateMachineEngine } from "../../shared/state-machine.js";
import { TimelineEngine, evalTimelineValues } from "../../shared/timeline.js";
import { evalBindingsFor } from "../../shared/bindings.js";
import { PlayValues } from "../../server/play-values.ts";

const { check, done } = suite("rules-check");

const FOUNDER = "u-aaaaaaaaaaaaaaaaaaaa";
const BUILDER_A = "u-bbbbbbbbbbbbbbbbbbbb";
const BUILDER_B = "u-cccccccccccccccccccc";
const PLAYER1 = "u-dddddddddddddddddddd";

const fakeCustody = {
  operator: () => "ed25519:" + Buffer.alloc(32, 1).toString("base64url"),
  sequencer: () => "ed25519:" + Buffer.alloc(32, 2).toString("base64url"),
};

function makeRuleWorld() {
  let clock = 1000;
  const blobs = new Map<string, any>();
  const tells: Array<{ to: string; msg: any }> = [];
  const pushes: Array<{ id: string; vel: any }> = [];
  const w: any = worldOf({
    name: "c5-test",
    entries: [],
    getBlob: (h: string) => blobs.get(h),
    putBlob: (v: any) => { const h = `sha256:${"0".repeat(64)}`; blobs.set(h, v); return h; },
    writeLine: () => {},
    now: () => clock,
    custody: fakeCustody,
    knownActor: () => true,
  });
  const timers = new TimerEngine(w);
  const timelines = new TimelineEngine(w);
  const stateMachines = new StateMachineEngine(w);
  const rules = new RuleEngine(w, {
    timers,
    timelines,
    stateMachines,
    onTell: (to: string, msg: any) => tells.push({ to, msg }),
    onPush: (id: string, vel: any) => pushes.push({ id, vel }),
    random: () => 0.25,
  });
  stateMachines.rules = rules;
  w.onEvent = (ev: any) => {
    stateMachines.onEvent(ev);
    rules.onEvent(ev);
  };
  const r0 = request(w, FOUNDER, "create-world", { title: "C5 Test" });
  if (!r0.ok) throw new Error(`create-world failed: ${JSON.stringify(r0)}`);
  const engineKey = Object.keys(ENGINES)[0];
  request(w, FOUNDER, "set", { id: "@world", component: "physics-engine", value: { engine: engineKey } });
  return { w, timers, timelines, stateMachines, rules, tells, pushes, setNow: (ms: number) => { clock = ms; } };
}

// ── R1: Repeating timer + budgeted `push` drain + `world_debug` + 0-budget pure w.play actions ──
{
  const { w, timers, pushes, setNow } = makeRuleWorld();
  // Set @world.script-settings.budget = 3 so only 3 dynamic pushes are allowed!
  const bSet = request(w, FOUNDER, "set", { id: "@world", component: "script-settings", value: { budget: 3 } });
  const ballR = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: {
      label: "KickerBall",
      mesh: { shape: "sphere", size: [0.2, 0.2, 0.2] },
      physics: { kind: "dynamic" },
      "var:ticks": { type: "int", start: 0 },
      "timer:kick": { seconds: 0.5, repeat: true, auto: true },
      "rule:on-tick": {
        when: { on: "done", key: "kick" },
        do: [
          { do: "add", var: "ticks", by: 1 },
          { do: "push", velocity: [1, 0, 0] },
        ],
      },
    },
  });
  const ballId = ballR.refs?.[0]?.id;
  timers.syncAuto(1000);
  // Step 5 periods (500ms each)
  for (let i = 1; i <= 5; i++) {
    setNow(1000 + i * 500);
    timers.step(1000 + i * 500);
  }
  const ticks = w.play.getValue(`${ballId}/var:ticks`, null);
  const budgetLogs = getWorldDebug(w).filter((d: any) => d.code === "budget");

  check(
    "R1 repeating timer + push drains script-settings.budget (3 pushes then halts with world_debug 'budget'), while w.play add drains 0 budget",
    bSet.ok && ballR.ok && pushes.length === 3 && ticks === 5 && budgetLogs.length === 2,
    { bSet: bSet.ok, ballR: ballR.ok, pushes: pushes.length, ticks, budgetLogs: budgetLogs.length },
  );
}

// ── R2: draw (headroom clamp & empty->null), list (add/remove/set/reverse+into/next+into), reset (sparing per:'person'), sequential do, tell ──
{
  const { w, tells } = makeRuleWorld();
  const deckR = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: {
      label: "Deck",
      "var:deck": { type: "list", of: "text", start: ["A", "B", "C"] },
      "var:hand": { type: "list", of: "text", maxLen: 2, start: [] },
      "var:picked": { type: "text", start: "init" },
      "var:turn": { type: "text", start: "" },
      "var:order": { type: "list", of: "text", start: ["p1", "p2", "p3"] },
      "var:my-score": { type: "int", per: "person", start: 0 },
      "var:round": { type: "int", per: "world", start: 1 },
      "rule:deal": {
        when: { on: "use", action: "deal" },
        do: [
          { do: "draw", from: "deck", to: "hand", count: 5 }, // headroom clamps to 2!
          { do: "list", op: "add", var: "order", value: "p4" },
          { do: "list", op: "remove", var: "order", value: "p2" },
          { do: "list", op: "set", var: "order", index: 0, value: "P1" },
          { do: "list", op: "reverse", var: "order", into: "turn" }, // order=["p4","p3","P1"], turn="p4"
          { do: "list", op: "next", var: "order", into: "turn" },    // order=["p3","P1","p4"], turn="p3"
          { do: "set", var: "round", to: 9 },
          { do: "set", var: "my-score", for: "@by", to: 42 },
          // Sequential visibility: read `turn` and `round` written in earlier steps of the same `do`!
          { do: "tell", for: "@by", textExpr: "'turn=' + turn + ',round=' + round" },
        ],
      },
      "rule:empty-draw": {
        when: { on: "use", action: "empty" },
        do: [
          { do: "list", op: "clear", var: "deck" },
          { do: "draw", from: "deck", to: "picked" }, // empty source -> scalar type zero ("")
        ],
      },
      "rule:do-reset": {
        when: { on: "use", action: "reset" },
        do: [{ do: "reset" }],
      },
    },
  });
  const deckId = deckR.refs?.[0]?.id;
  const u1 = request(w, PLAYER1, "use", { id: deckId, action: "deal" });
  const handAfter = w.play.getValue(`${deckId}/var:hand`, null);
  const deckAfter = w.play.getValue(`${deckId}/var:deck`, null);
  const orderAfter = w.play.getValue(`${deckId}/var:order`, null);
  const turnAfter = w.play.getValue(`${deckId}/var:turn`, null);
  const tellMsg = tells.find((t) => t.to === PLAYER1)?.msg?.text;
  const inboxTell = (w.presence.inbox?.[PLAYER1] ?? []).find((m: any) => m.type === "tell")?.text;

  // Empty draw sets scalar to type zero
  const u2 = request(w, PLAYER1, "use", { id: deckId, action: "empty" });
  const pickedAfter = w.play.getValue(`${deckId}/var:picked`, null);

  // Reset restores per:"world" (`round` -> 1) while SPARING per:"person" (`my-score` stays 42)!
  const u3 = request(w, PLAYER1, "use", { id: deckId, action: "reset" });
  const roundReset = w.play.getValue(`${deckId}/var:round`, null);
  const myScoreAfterReset = w.play.getValue(`${deckId}/var:my-score`, PLAYER1);

  check(
    "R2 draw headroom clamp & empty->zero, list ops+into, sequential do visibility, tell (WS+inbox), reset spares per:'person'",
    deckR.ok && u1.ok && u2.ok && u3.ok &&
      JSON.stringify(handAfter) === '["A","B"]' &&
      JSON.stringify(deckAfter) === '["C"]' &&
      JSON.stringify(orderAfter) === '["p3","P1","p4"]' &&
      turnAfter === "p3" &&
      tellMsg === "turn=p3,round=9" &&
      inboxTell === "turn=p3,round=9" &&
      pickedAfter === "" &&
      roundReset === 1 &&
      myScoreAfterReset === 42,
    { deckR: deckR.ok, handAfter, deckAfter, orderAfter, turnAfter, tellMsg, inboxTell, pickedAfter, roundReset, myScoreAfterReset },
  );
}

// ── R3: rulesSeen stripping + cross-builder rights refusal (static & runtime varOf) + consent.move: false ──
{
  const { w } = makeRuleWorld();
  // Grant BUILDER_A and BUILDER_B the builder role with editOthers: false (cannot edit each other's things)
  request(w, FOUNDER, "set", { id: "@world", component: `roles:${BUILDER_A}`, value: { role: "builder", can: { editOthers: false } } });
  request(w, FOUNDER, "set", { id: "@world", component: `roles:${BUILDER_B}`, value: { role: "builder", can: { editOthers: false } } });

  // Builder A creates a vault with a secret var (`seenBy: "nobody"`) and a rule with `if` passcode + `hint: false`
  const vaultR = request(w, BUILDER_A, "create", {
    at: [0, 1, 0],
    components: {
      label: "Vault",
      "var:secret": { type: "text", seenBy: "nobody" },
      "rule:unlock": {
        when: [
          { on: "use", action: "open", who: "basic" },
          { on: "use", action: "backdoor", hint: false },
        ],
        if: "@data.code == '9999'",
        do: [{ do: "tell", for: "@by", text: "opened" }],
      },
    },
  });
  const vaultId = vaultR.refs?.[0]?.id;
  w.play.set(`${vaultId}/var:secret`, "TOPSECRET", { actor: null, keep: "live", seenBy: "nobody", ts: 1000 });

  // Verify `rulesSeen` / `perceivedRecord` strips `if`, `do`, and `hint: false` while keeping visible `on: "use"`
  const seen = perceivedRecord(w.state(), vaultId);
  const seenRule = seen?.["rule:unlock"];
  const rulesSeenOk =
    seenRule &&
    !("if" in seenRule) &&
    !("do" in seenRule) &&
    Array.isArray(seenRule.when) &&
    seenRule.when.length === 1 &&
    seenRule.when[0].on === "use" &&
    seenRule.when[0].action === "open" &&
    seenRule.when[0].who === "basic" &&
    rulesSeen({ enabled: false, when: { on: "use" }, do: [] }) === undefined;

  // Cross-builder static rights refusal: Builder B tries to read Vault's private var via static varOf
  const badStaticRead = request(w, BUILDER_B, "create", {
    at: [2, 1, 0],
    components: {
      label: "Spy",
      "rule:steal": {
        when: { on: "use" },
        if: `varOf('${vaultId}', 'secret') == 'TOPSECRET'`,
        do: [{ do: "tell", for: "@by", text: "stolen" }],
      },
    },
  });
  // Cross-builder static write refusal: Builder B tries to write Vault's entity
  const badStaticWrite = request(w, BUILDER_B, "create", {
    at: [3, 1, 0],
    components: {
      label: "Vandal",
      "rule:vandalize": {
        when: { on: "use" },
        do: [{ do: "set", target: vaultId, var: "secret", to: "hacked" }],
      },
    },
  });

  // Dynamic runtime varOf refusal: Builder B passes vaultId dynamically via @data.t -> returns type zero ("") + logs rights
  const dynSpyR = request(w, BUILDER_B, "create", {
    at: [4, 1, 0],
    components: {
      label: "DynSpy",
      "var:leaked": { type: "text", start: "none" },
      "rule:peek": {
        when: { on: "peek" },
        do: [{ do: "set", var: "leaked", toExpr: "varOf(@data.t, 'secret')" }],
      },
    },
  });
  const dynSpyId = dynSpyR.refs?.[0]?.id;
  w.emitEvent({ event: "peek", from: dynSpyId, thing: dynSpyId, by: BUILDER_B, data: { t: vaultId }, ts: 2000 });
  const leaked = w.play.getValue(`${dynSpyId}/var:leaked`, null);
  const rightsLogged = getWorldDebug(w).some((d: any) => d.code === "rights" && d.entity === dynSpyId);

  // consent.move: false blocks `move` action
  w.presence.bodies[PLAYER1] = { at: [0, 0, 0] };
  request(w, PLAYER1, "consent", { move: false });
  const teleR = request(w, FOUNDER, "create", {
    at: [5, 1, 0],
    components: {
      label: "Teleporter",
      "rule:tp": {
        when: { on: "use" },
        do: [{ do: "move", for: "@by", to: [10, 0, 10] }],
      },
    },
  });
  const teleId = teleR.refs?.[0]?.id;
  request(w, PLAYER1, "use", { id: teleId });
  const bodyPos = w.presence.bodies[PLAYER1]?.at;
  const consentLogged = getWorldDebug(w).some((d: any) => d.code === "consent" && d.target === PLAYER1);

  check(
    "R3 rulesSeen strips if/do/hint:false, cross-builder static & dynamic rights refused, and consent.move:false blocks move",
    rulesSeenOk &&
      !badStaticRead.ok && badStaticRead.refused?.code === "rights" &&
      !badStaticWrite.ok && badStaticWrite.refused?.code === "rights" &&
      dynSpyR.ok && leaked === "" && rightsLogged &&
      JSON.stringify(bodyPos) === "[0,0,0]" && consentLogged,
    { rulesSeenOk, badStaticRead: badStaticRead.refused?.code, badStaticWrite: badStaticWrite.refused?.code, leaked, rightsLogged, bodyPos, consentLogged },
  );
}

// ── R4: changed + emit depth-8 cycle stop & 1-rule 2-lever `and-door` ──
{
  const { w } = makeRuleWorld();
  // Cycle: A emits ping -> B emits pong -> A emits ping (must halt cleanly at depth 8!)
  const cycR = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: {
      label: "Looper",
      "var:hops": { type: "int", start: 0 },
      "rule:ping": {
        when: { on: "ping" },
        do: [
          { do: "add", var: "hops", by: 1 },
          { do: "emit", event: "pong" },
        ],
      },
      "rule:pong": {
        when: { on: "pong" },
        do: [
          { do: "add", var: "hops", by: 1 },
          { do: "emit", event: "ping" },
        ],
      },
    },
  });
  const cycId = cycR.refs?.[0]?.id;
  w.emitEvent({ event: "ping", from: cycId, thing: cycId, by: PLAYER1, data: {}, ts: 1000 });
  const hops = w.play.getValue(`${cycId}/var:hops`, null);
  const depthLogged = getWorldDebug(w).some((d: any) => d.code === "depth" && d.entity === cycId);

  // 1-rule 2-lever `and-door`!
  const l1 = request(w, FOUNDER, "create", {
    at: [1, 1, 0],
    components: {
      label: "LeverA",
      "var:pulled": { type: "bool", start: false },
      "rule:pull": { when: { on: "use" }, do: [{ do: "toggle", var: "pulled" }] },
    },
  }).refs?.[0]?.id;
  const l2 = request(w, FOUNDER, "create", {
    at: [2, 1, 0],
    components: {
      label: "LeverB",
      "var:pulled": { type: "bool", start: false },
      "rule:pull": { when: { on: "use" }, do: [{ do: "toggle", var: "pulled" }] },
    },
  }).refs?.[0]?.id;
  const door = request(w, FOUNDER, "create", {
    at: [3, 1, 0],
    components: {
      label: "AndDoor",
      "var:open": { type: "bool", start: false },
      "rule:and-door": {
        when: [
          { on: "changed", from: l1, var: "pulled" },
          { on: "changed", from: l2, var: "pulled" },
        ],
        do: [{ do: "set", var: "open", toExpr: `varOf('${l1}', 'pulled') && varOf('${l2}', 'pulled')` }],
      },
    },
  }).refs?.[0]?.id;

  request(w, PLAYER1, "use", { id: l1 });
  const openAfter1 = w.play.getValue(`${door}/var:open`, null) ?? false;
  request(w, PLAYER1, "use", { id: l2 });
  const openAfter2 = w.play.getValue(`${door}/var:open`, null);
  request(w, PLAYER1, "use", { id: l1 });
  const openAfterUnpull = w.play.getValue(`${door}/var:open`, null);

  check(
    "R4 changed+emit stops cleanly at cascade depth 8 (world_debug 'depth') & 1-rule 2-lever and-door works",
    hops === 8 && depthLogged && openAfter1 === false && openAfter2 === true && openAfterUnpull === false,
    { hops, depthLogged, openAfter1, openAfter2, openAfterUnpull },
  );
}

// ── R5: timer 0 ms drift over 1,000 periods + duplicate mapRefs preserving from:"@world" ──
{
  const t0 = 1000;
  let clk = startClock(createClock(0.5, { repeat: true }), t0);
  let totalFires = 0;
  let lastFireTime = 0;
  // Simulate 1,000 periods with deterministic jitter (+1..+97 ms each tick)
  for (let p = 1; p <= 1000; p++) {
    const jitter = (p * 37) % 97 + 1;
    const now = t0 + p * 500 + jitter;
    const adv = advanceClock(clk, now);
    clk = adv.clock;
    totalFires += adv.fired;
    if (adv.fireTimes.length) lastFireTime = adv.fireTimes.at(-1)!;
  }
  const driftMs = lastFireTime - (t0 + 1000 * 500);

  // Duplicate a game machine (root + child sensor) and verify `mapRefs` rebinds child ref while keeping `from: "@world"`!
  const { w } = makeRuleWorld();
  const rootR = request(w, FOUNDER, "create", {
    at: [0, 0, 0],
    components: { label: "Hole1", "object-root": {} },
  });
  const rootId = rootR.refs?.[0]?.id;
  const sensR = request(w, FOUNDER, "create", {
    at: [0, 0, 1],
    components: { label: "Cup1", parent: { to: rootId } },
  });
  const sensId = sensR.refs?.[0]?.id;
  const setRule = request(w, FOUNDER, "set", {
    id: rootId,
    component: "rule:hole",
    value: {
      when: [
        { on: "wake", from: "@world" },
        { on: "enter", from: sensId },
      ],
      do: [
        { do: "reset", id: sensId },
        { do: "emit", event: "scored", id: "@world" },
      ],
    },
  });
  const dupR = request(w, FOUNDER, "create", { from: rootId, at: { pos: [10, 0, 0] } });
  const dupIds = (dupR.refs ?? []).map((r: any) => r.id);
  const st = w.state();
  const dupRoot = dupIds.find((id: string) => st.entities[id]?.c?.["rule:hole"]);
  const dupSens = dupIds.find((id: string) => st.entities[id]?.c?.parent?.to === dupRoot);
  const dupRule = st.entities[dupRoot]?.c?.["rule:hole"];
  const mapRefsOk =
    dupR.ok &&
    dupRoot && dupSens && dupRoot !== rootId && dupSens !== sensId &&
    dupRule?.when?.[0]?.from === "@world" &&
    dupRule?.when?.[1]?.from === sensId === false &&
    dupRule?.when?.[1]?.from === dupSens &&
    dupRule?.do?.[0]?.id === dupSens &&
    dupRule?.do?.[1]?.id === "@world";

  check(
    "R5 timer has 0 ms cumulative drift over 1,000 jittered periods & duplicate mapRefs rebinds internal refs while preserving '@world'",
    totalFires === 1000 && driftMs === 0 && setRule.ok && mapRefsOk,
    { totalFires, driftMs, dupR, dupRoot, dupSens, dupRule },
  );
}

// ── R6: Real-Server End-to-End Mini-Golf + Tag Smoke Row (★ M1) ──
{
  const SCRATCH = mkdtempSync(join(process.env.PROTOCOL_SCRATCH || tmpdir(), "ew-c5-m1-"));
  const WORLDS_DIR = join(SCRATCH, "worlds");
  const TOKENS_PATH = join(SCRATCH, "tokens.json");
  const WORLD = "golf-tag";
  const PEOPLE = ["Rowan", "Wren"];

  writeFileSync(TOKENS_PATH, JSON.stringify(Object.fromEntries(PEOPLE.map((id) => [`tok-${id}`, { id }]))));
  createTestWorlds(WORLDS_DIR, [WORLD], "agent:token:rowan");

  const EIDOVERSE_DIR = process.env.EIDOVERSE_DIR ?? join(ROOT, "..", "eidoverse-video");
  const env: Record<string, string> = {
    ...process.env as Record<string, string>,
    JOIN_TOKEN: "",
    EIDOVERSE_DIR,
    WORLDS_DIR,
    AGENT_TOKENS_PATH: TOKENS_PATH,
    SKIP_OPT_SWEEP: "1",
  };

  async function connect(port: number, name: string) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const msgs: any[] = [];
    ws.onmessage = (ev) => { try { msgs.push(JSON.parse(String(ev.data))); } catch { } };
    const { request: req } = requester(ws);
    await until(`${name} open`, () => ws.readyState === WebSocket.OPEN, { ms: 8000 });
    ws.send(JSON.stringify({ type: "join", world: WORLD, id: name, agentToken: `tok-${name}`, avatar: "", replica: true, hello: helloOf() }));
    const snap = await until(`${name} snap`, () => msgs.find((m) => m.type === "snapshot" || m.type === "error"), { ms: 8000 });
    if (snap.type === "error") throw new Error(`${name} join error: ${snap.error}`);
    await until(`${name} play snap`, () => msgs.some((m) => m.type === "play" && m.full === true), { ms: 8000 });
    return { ws, msgs, request: req, id: snap.actor as string, close: () => { try { ws.close(); } catch { } } };
  }

  let srv: Awaited<ReturnType<typeof startServer>> | null = null;
  let rowan: Awaited<ReturnType<typeof connect>> | null = null;
  let wren: Awaited<ReturnType<typeof connect>> | null = null;
  try {
    srv = await startServer(env, SCRATCH, { from: 9740, tag: "c5-m1", ms: 25_000 });
    if (srv.dead) throw new Error("server failed to start");

    rowan = await connect(srv.port, "Rowan");
    const engineKey = Object.keys(ENGINES)[0];
    await rowan.request("set", { id: "@world", component: "physics-engine", value: { engine: engineKey } });
    await rowan.request("set", { id: "@world", component: "default-role", value: { role: "basic" } });
    wren = await connect(srv.port, "Wren");

    // 1. Build Mini-Golf Hole: ball + cup trigger + hole controller (var:strokes, timer:reset-hole, rules)
    const ballId = (await rowan.request("create", {
      at: [0, 0.05, 0],
      components: {
        label: "GolfBall",
        mesh: { shape: "sphere", size: [0.08, 0.08, 0.08] },
        physics: { kind: "dynamic" },
        tags: ["ball"],
      },
    })).refs?.[0]?.id as string;

    const cupId = (await rowan.request("create", {
      at: [1.5, 0.05, 0],
      components: {
        label: "Cup",
        zone: { shape: "cylinder", radius: 0.35, height: 0.4 },
        trigger: { detect: ["things"], tags: ["ball"], cooldown: 0.1 },
      },
    })).refs?.[0]?.id as string;

    const holeId = (await rowan.request("create", {
      at: [0, 0, 0],
      components: {
        label: "Hole1",
        "var:strokes": { type: "int", keep: "live", start: 0 },
        "timer:reset-hole": { seconds: 0.3 },
        "rule:on-punt": {
          when: { on: "punt", from: ballId },
          do: [{ do: "add", var: "strokes", by: 1 }],
        },
        "rule:on-cup": {
          when: { on: "enter", from: cupId },
          do: [
            { do: "tell", for: "@by", textExpr: "'Hole in ' + strokes + '!'" },
            { do: "timer", op: "start", clock: "reset-hole" },
          ],
        },
        "rule:on-reset": {
          when: { on: "done", key: "reset-hole" },
          do: [{ do: "reset" }],
        },
      },
    })).refs?.[0]?.id as string;

    // 2. Build Tag Stone: rule:on-tag sets tag "it" on @by and tells them "You are IT!"
    const tagStoneId = (await rowan.request("create", {
      at: [0, 0.5, 2],
      components: {
        label: "TagStone",
        "rule:on-tag": {
          when: { on: "use", action: "tag" },
          do: [
            { do: "tag", for: "@by", tag: "it" },
            { do: "tell", for: "@by", text: "You are IT!" },
          ],
        },
      },
    })).refs?.[0]?.id as string;

    // Play Mini-Golf: Wren stands near ball and punts it into the cup!
    await wren.request("move", { to: [0, 0, 0] });
    const puntRes = await wren.request("punt", { id: ballId, v: [4, 0, 0] });

    // Verify strokes incremented to 1 over real WS play delta
    const gotStroke1 = await until("strokes == 1", () =>
      wren!.msgs.some((m) => m.type === "play" && m.values?.some((v: any) => v.addr === `${holeId}/var:strokes` && v.value === 1)),
      { ms: 5000 },
    );

    // Verify ball sweeps into cup, Wren gets real WS `tell` "Hole in 1!", and timer resets strokes back to 0!
    const gotGolfTell = await until("golf tell", () =>
      wren!.msgs.find((m) => m.type === "tell" && m.text === "Hole in 1!"),
      { ms: 6000 },
    );
    const gotStrokeReset = await until("strokes reset to 0", () =>
      wren!.msgs.some((m) => m.type === "play" && !m.full && m.values?.some((v: any) => v.addr === `${holeId}/var:strokes` && v.value === 0)),
      { ms: 6000 },
    );

    // Play Tag: Wren uses the TagStone -> gets tag "it" in w.play (Rowan sees it!) + WS `tell` "You are IT!"
    const tagUse = await wren.request("use", { id: tagStoneId, action: "tag" });
    const gotTagPlay = await until("Rowan sees Wren has tag it", () =>
      rowan!.msgs.some((m) => m.type === "play" && m.values?.some((v: any) => v.addr === `@person:${wren!.id}/tags.value` && Array.isArray(v.value) && v.value.includes("it"))),
      { ms: 5000 },
    );
    const gotTagTell = await until("Wren gets tag tell", () =>
      wren!.msgs.find((m) => m.type === "tell" && m.text === "You are IT!"),
      { ms: 5000 },
    );

    check(
      "R6 real-server end-to-end Mini-Golf (punt->strokes->swept cup->tell->timer reset) + Tag (use->tag:it->tell) over two real WS clients",
      puntRes.ok && !!gotStroke1 && !!gotGolfTell && !!gotStrokeReset && tagUse.ok && !!gotTagPlay && !!gotTagTell,
      { puntRes: puntRes.ok, gotStroke1: !!gotStroke1, gotGolfTell: gotGolfTell?.text, gotStrokeReset: !!gotStrokeReset, tagUse: tagUse.ok, gotTagPlay: !!gotTagPlay, gotTagTell: gotTagTell?.text },
    );
  } finally {
    rowan?.close();
    wren?.close();
    if (srv) await srv.close();
    try { rmSync(SCRATCH, { recursive: true, force: true }); } catch { }
  }
}

// ── C6-1: state-machine:<k> early exit cancels after, fsmSeen strips guards/actions, <fsm>.state reads in expr/bind, keep:'world' restart skips enter ──
{
  const SCRATCH_FSM = mkdtempSync(join(tmpdir(), "eido-c6-fsm-"));
  try {
    const { w, stateMachines, rules, setNow } = makeRuleWorld();
    const pv = new PlayValues(SCRATCH_FSM);
    w.play = pv.store;
    w.playValues = pv;

    const gateR = request(w, FOUNDER, "create", {
      at: [0, 1, 0],
      components: {
        label: "Airlock",
        "var:enter-count": { type: "int", keep: "world", start: 0 },
        "var:leave-count": { type: "int", keep: "world", start: 0 },
        text: { text: "" },
        "state-machine:airlock": {
          start: "closed",
          keep: "world",
          states: {
            closed: {
              go: [{ when: { on: "use", action: "open" }, if: "true", to: "opening" }],
            },
            opening: {
              after: { seconds: 5, to: "open" },
              go: [{ when: { on: "use", action: "abort" }, to: "closed" }],
              enter: [{ do: "add", var: "enter-count", by: 1 }],
              leave: [{ do: "add", var: "leave-count", by: 1 }],
            },
            open: {
              enter: [{ do: "add", var: "enter-count", by: 10 }],
            },
          },
        },
        "bind:status": {
          field: "text.text",
          value: "airlock.state",
        },
      },
    });
    const gateId = gateR.refs?.[0]?.id;
    stateMachines.syncStart(1000);

    // 1. Perceive projection via fsmSeen strips go/if/after/enter/leave while keeping start + state names
    const seen = perceivedRecord(w.state(), gateId);
    const fsmProj = seen?.["state-machine:airlock"];
    const fsmSeenOk =
      fsmProj?.start === "closed" &&
      Object.keys(fsmProj?.states ?? {}).sort().join(",") === "closed,open,opening" &&
      Object.keys(fsmProj?.states?.opening ?? {}).length === 0 &&
      fsmSeen(w.state().entities[gateId].c["state-machine:airlock"])?.start === "closed";

    // 2. Open -> enter opening (enter-count = 1), then early abort at t=2s cancels 5s `after` timer!
    w.emitEvent({ event: "use", from: gateId, thing: gateId, by: PLAYER1, data: { action: "open" }, ts: 1000 });
    const afterOpen = w.play.getValue(`${gateId}/state-machine:airlock.state`, null);
    setNow(2000);
    w.emitEvent({ event: "use", from: gateId, thing: gateId, by: PLAYER1, data: { action: "abort" }, ts: 2000 });
    // Advance well past original 5s `after` deadline (t=10s): must stay "closed"!
    setNow(10000);
    stateMachines.step(10000);
    const afterAbortAndWait = w.play.getValue(`${gateId}/state-machine:airlock.state`, null);

    // 3. Re-open and let `after` fire cleanly -> state becomes "open" (enter-count = 1 + 1 + 10 = 12)
    w.emitEvent({ event: "use", from: gateId, thing: gateId, by: PLAYER1, data: { action: "open" }, ts: 10000 });
    setNow(15000);
    stateMachines.step(15000);
    const inOpen = w.play.getValue(`${gateId}/state-machine:airlock.state`, null);
    const boundInOpen = evalBindingsFor(w.state(), w.play, gateId, { id: PLAYER1 });
    const enterBeforeRestart = w.play.getValue(`${gateId}/var:enter-count`, null);

    // 4. Flush keep:'world' to disk and simulate server restart: restores "open" WITHOUT re-firing `enter`!
    pv.flush(w.state());
    const pv2 = new PlayValues(SCRATCH_FSM);
    pv2.loadWorld(w.state());
    const w2: any = { ...w, play: pv2.store, playValues: pv2, state: () => w.state(), now: () => 20000, emitEvent: () => {} };
    const sm2 = new StateMachineEngine(w2, { rules });
    sm2.syncStart(20000);
    const restoredState = pv2.store.getValue(`${gateId}/state-machine:airlock.state`, null);
    const enterAfterRestart = pv2.store.getValue(`${gateId}/var:enter-count`, null);

    check(
      "C6-1 state-machine:<k> early exit cancels after, fsmSeen strips guards/actions, <fsm>.state reads in bind, keep:'world' restart skips enter",
      gateR.ok &&
        fsmSeenOk &&
        afterOpen?.state === "opening" &&
        afterAbortAndWait?.state === "closed" &&
        inOpen?.state === "open" &&
        boundInOpen["text.text"] === "open" &&
        enterBeforeRestart === 12 &&
        restoredState?.state === "open" &&
        enterAfterRestart === 12,
      { gateOk: gateR.ok, fsmSeenOk, afterOpen, afterAbortAndWait, inOpen, boundInOpen, enterBeforeRestart, restoredState, enterAfterRestart },
    );
  } finally {
    try { rmSync(SCRATCH_FSM, { recursive: true, force: true }); } catch { }
  }
}

// ── C6-2: 1,200 s timeline:<k> fires emit once live, 0 on scrub/late-join, applies outgoing ease + object Key, rewrites tracks[].id / trackRefs on duplicate ──
{
  const { w, timelines, setNow } = makeRuleWorld();
  const emitted: any[] = [];
  const origOnEvent = w.onEvent;
  w.onEvent = (ev: any) => {
    if (ev.event === "chime") emitted.push(ev);
    origOnEvent(ev);
  };

  const lampR = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: { label: "StageLamp", light: { kind: "point", intensity: 1, range: 5 } },
  });
  const lampId = lampR.refs?.[0]?.id;

  const showR = request(w, FOUNDER, "create", {
    at: [1, 1, 0],
    components: {
      label: "StageShow",
      parent: { to: lampId },
      "timeline:show": {
        duration: 1200,
        loop: "once",
        tracks: [
          {
            kind: "value",
            id: lampId,
            field: "light.intensity",
            keys: [
              [0, 0, "step"],
              { t: 300, val: 10, ease: "linear" },
              { t: 900, val: 70, ease: "auto" },
              [1200, 100],
            ],
          },
          {
            kind: "emit",
            id: "@world",
            cues: [
              { at: 100, event: "chime", data: { step: 1 } },
              { at: 600, event: "chime", data: { step: 2 } },
            ],
          },
        ],
        trackRefs: [lampId, "@world"],
      },
    },
  });
  const showId = showR.refs?.[0]?.id;

  // Start at t=1000ms and advance to +150s -> cue at 100s fires ONCE!
  setNow(1000);
  timelines.control(showId, "show", "play", {}, 1000);
  setNow(151_000);
  timelines.step(151_000);
  const after150 = emitted.length;

  // Step again at +151s -> still 1 (never double-fires)
  setNow(152_000);
  timelines.step(152_000);
  const after151 = emitted.length;

  // Scrub (seek) past 600s to 700s -> ZERO past emit cues fire!
  timelines.control(showId, "show", "seek", { at: 700 }, 152_000);
  setNow(153_000);
  timelines.step(153_000);
  const afterScrub = emitted.length;

  // Late-join engine sees existing clock at 701s -> ZERO past emit cues fire!
  const lateEngine = new TimelineEngine(w);
  lateEngine.step(153_000);
  const afterLateJoin = emitted.length;

  // Value track evaluation: t=150s is in [0,300] with outgoing ease "step" -> 0; t=600s is midpoint of [300,900] linear 10..70 -> 40
  const tlDef = w.state().entities[showId].c["timeline:show"];
  const valStep = evalTimelineValues(tlDef, { running: false, elapsedMs: 150_000, durationMs: 1_200_000 }, 0, showId)[0]?.value;
  const valLin = evalTimelineValues(tlDef, { running: false, elapsedMs: 600_000, durationMs: 1_200_000 }, 0, showId)[0]?.value;

  // Duplicate lampId (with child showId) -> tracks[0].id and trackRefs[0] rewrite to new lamp copy while "@world" stays "@world"!
  const dupR = request(w, FOUNDER, "create", { from: lampId, at: { pos: [10, 1, 0] } });
  const copiedIds = (dupR.refs ?? []).map((r: any) => r.id);
  const newLampId = copiedIds.find((cid: string) => w.state().entities[cid]?.c?.label === "StageLamp");
  const newShowId = copiedIds.find((cid: string) => w.state().entities[cid]?.c?.label === "StageShow");
  const dupTl = newShowId ? w.state().entities[newShowId]?.c?.["timeline:show"] : null;
  const dupRewroteOk =
    !!newLampId &&
    newLampId !== lampId &&
    dupTl?.tracks?.[0]?.id === newLampId &&
    dupTl?.tracks?.[1]?.id === "@world" &&
    dupTl?.trackRefs?.[0] === newLampId &&
    dupTl?.trackRefs?.[1] === "@world";

  check(
    "C6-2 1,200 s timeline:<k> fires emit once live, 0 on scrub/late-join, outgoing ease + object Key, duplicate rewrites tracks[].id & trackRefs",
    lampR.ok &&
      showR.ok &&
      after150 === 1 &&
      after151 === 1 &&
      afterScrub === 1 &&
      afterLateJoin === 1 &&
      valStep === 0 &&
      Math.abs((valLin as number) - 40) < 1e-6 &&
      dupR.ok &&
      dupRewroteOk,
    { after150, after151, afterScrub, afterLateJoin, valStep, valLin, dupOk: dupR.ok, dupRewroteOk, dupTl },
  );
}

// ── C6-3: solid-field (water.level & solid render.offset), duplicate-bind, and seenBy:'nobody' bind conflict refusals ──
{
  const { w } = makeRuleWorld();

  // 1. water.level bind refusal -> solid-field
  const waterBindRef = request(w, FOUNDER, "set", {
    id: "@world",
    component: "bind:bad-water",
    value: { field: "water.level", value: "2.5" },
  });

  // 2. Solid entity render.offset refusal -> solid-field; non-solid (collider.enabled: false) -> ok!
  const solidBox = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: {
      label: "SolidCrate",
      mesh: { shape: "box", size: [1, 1, 1] },
      collider: { shape: "box", enabled: true },
    },
  });
  const solidId = solidBox.refs?.[0]?.id;
  const solidOffsetRef = request(w, FOUNDER, "set", {
    id: solidId,
    component: "bind:bad-offset",
    value: { field: "render.offset.y", value: "0.5" },
  });

  const ghostBox = request(w, FOUNDER, "create", {
    at: [2, 1, 0],
    components: {
      label: "GhostHolo",
      mesh: { shape: "box", size: [1, 1, 1] },
      collider: { shape: "box", enabled: false },
      "var:secret": { type: "int", seenBy: "nobody" },
      text: { text: "" },
    },
  });
  const ghostId = ghostBox.refs?.[0]?.id;
  const ghostOffsetOk = request(w, FOUNDER, "set", {
    id: ghostId,
    component: "bind:ok-offset",
    value: { field: "render.offset.y", value: "0.5" },
  });

  // 3. duplicate-bind refusal (two binds targeting text.text on same entity)
  const bind1 = request(w, FOUNDER, "set", {
    id: ghostId,
    component: "bind:t1",
    value: { field: "text.text", value: "'A'" },
  });
  const dupBindRef = request(w, FOUNDER, "set", {
    id: ghostId,
    component: "bind:t2",
    value: { field: "text.text", value: "'B'" },
  });

  // 4. seenBy:'nobody' bind refusal -> conflict
  const nobodyBindRef = request(w, FOUNDER, "set", {
    id: ghostId,
    component: "bind:secret-leak",
    value: { field: "render.visible", value: "secret > 0" },
  });

  check(
    "C6-3 solid-field (water.level & solid render.offset), duplicate-bind, and seenBy:'nobody' conflict refusals fire cleanly",
    !waterBindRef.ok && waterBindRef.refused?.code === "solid-field" &&
      !solidOffsetRef.ok && solidOffsetRef.refused?.code === "solid-field" &&
      ghostOffsetOk.ok &&
      bind1.ok &&
      !dupBindRef.ok && dupBindRef.refused?.code === "duplicate-bind" &&
      !nobodyBindRef.ok && nobodyBindRef.refused?.code === "conflict",
    {
      waterCode: waterBindRef.refused?.code,
      solidCode: solidOffsetRef.refused?.code,
      ghostOffsetOk: ghostOffsetOk.ok,
      dupCode: dupBindRef.refused?.code,
      nobodyCode: nobodyBindRef.refused?.code,
    },
  );
}

done();

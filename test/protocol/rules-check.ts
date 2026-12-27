// gate: lane=core
// test/protocol/rules-check.ts — protocol -check rows for hardened C-5 rules/timers, C-6 FSM/timelines/binds,
// real-server Mini-Golf + Tag smoke, and all 10 C5-cold-read adversarial regression tests.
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
import { perceivedRecord, perceivedReply, rulesSeen, fsmSeen } from "../../shared/protocol/perceive.js";
import { createClock, startClock, advanceClock } from "../../shared/play-clock.js";
import { RuleEngine, TimerEngine, getWorldDebug, MAX_RULE_EVALS, MAX_TELLS_PER_SEC } from "../../shared/rules.js";
import { StateMachineEngine } from "../../shared/state-machine.js";
import { TimelineEngine, evalTimelineValues } from "../../shared/timeline.js";
import { StopsEngine } from "../../shared/stops.js";
import { evalBindingsFor } from "../../shared/bindings.js";
import { evalExpr } from "../../shared/expr.js";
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
  const stops = new StopsEngine(w);
  const stateMachines = new StateMachineEngine(w);
  const rules = new RuleEngine(w, {
    timers,
    timelines,
    stops,
    stateMachines,
    onTell: (to: string, msg: any) => tells.push({ to, msg }),
    random: () => 0.25,
  });
  stateMachines.rules = rules;
  w.onEvent = (ev: any) => {
    rules.onEvent(ev);
  };
  const r0 = request(w, FOUNDER, "create-world", { title: "C5 Test" });
  if (!r0.ok) throw new Error(`create-world failed: ${JSON.stringify(r0)}`);
  const engineKey = Object.keys(ENGINES)[0];
  request(w, FOUNDER, "set", { id: "@world", component: "physics-engine", value: { engine: engineKey } });
  return { w, timers, timelines, stops, stateMachines, rules, tells, setNow: (ms: number) => { clock = ms; } };
}

// ── R1: Repeating One-Clock timer (Law 4: 0 play writes while ticking between fires!) ──
{
  const { w, timers, setNow } = makeRuleWorld();
  const ballR = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: {
      label: "Ticker",
      "var:ticks": { type: "int", start: 0 },
      "timer:kick": { seconds: 0.5, repeat: true, auto: true },
      "rule:on-tick": {
        when: { on: "done", key: "kick" },
        do: [{ do: "add", var: "ticks", by: 1 }],
      },
    },
  });
  const ballId = ballR.refs?.[0]?.id;
  // Auto-start at t=1000
  timers.step(1000);
  w.play.takePending(); // drain initial start frame
  // Step 40 times at +10ms intervals BEFORE first fire at 1500 -> must emit 0 play writes!
  let idleWrites = 0;
  for (let ms = 1010; ms < 1500; ms += 10) {
    setNow(ms);
    timers.step(ms);
    if (w.play.hasPending()) {
      idleWrites += w.play.takePending().length;
    }
  }
  // Step 5 periods (500ms each)
  for (let i = 1; i <= 5; i++) {
    setNow(1000 + i * 500);
    timers.step(1000 + i * 500);
  }
  const ticks = w.play.getValue(`${ballId}/var:ticks`, null);

  check(
    "R1 repeating Law-4 timer emits 0 play writes while idle-ticking and fires exact 5 periods",
    ballR.ok && idleWrites === 0 && ticks === 5,
    { ballR: ballR.ok, idleWrites, ticks },
  );
}

// ── R2: Sequential do visibility, else branch, per:'person' vars, tell (WS + inbox), and unified changed event (no value) ──
{
  const { w, tells } = makeRuleWorld();
  w.presence.bodies[PLAYER1] = { at: [0, 0, 0] };
  const changedPayloads: any[] = [];
  const origEmit = w.onEvent;
  w.onEvent = (ev: any) => {
    if (ev.event === "changed") changedPayloads.push(ev.data);
    origEmit(ev);
  };

  const shopR = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: {
      label: "Shop",
      "var:coins": { type: "int", per: "person", start: 5, changedBy: "basic" },
      "var:sales": { type: "int", start: 0 },
      "var:seen-change": { type: "int", start: 0 },
      "rule:buy": {
        when: { on: "use", action: "buy" },
        if: "coins >= 3",
        do: [
          { do: "add", var: "coins", by: -3, for: "@by" },
          { do: "add", var: "sales", by: 1 },
          { do: "tell", for: "@by", textExpr: "'sold! left=' + str(coins) + ',sales=' + str(sales)" },
        ],
        else: [
          { do: "tell", for: "@by", textExpr: "'need 3, have ' + str(coins)" },
        ],
      },
      "rule:on-coins-changed": {
        when: { on: "changed", var: "coins" },
        do: [{ do: "add", var: "seen-change", by: 1 }],
      },
    },
  });
  const shopId = shopR.refs?.[0]?.id;

  // Buy 1: 5 coins -> 2 coins, sales = 1, tells "sold! left=2,sales=1"
  const u1 = request(w, PLAYER1, "use", { id: shopId, action: "buy" });
  // Buy 2: 2 coins -> else branch runs, tells "need 3, have 2"
  const u2 = request(w, PLAYER1, "use", { id: shopId, action: "buy" });
  // Direct `var` verb also fires `when: { on: "changed", var: "coins" }` without leaking `value`!
  const vSet = request(w, PLAYER1, "var", { id: shopId, name: "coins", value: 10, for: PLAYER1 });

  const msg1 = tells[0]?.msg?.text;
  const msg2 = tells[1]?.msg?.text;
  const inboxTell = (w.presence.inbox?.[PLAYER1] ?? []).find((m: any) => m.type === "tell")?.text;
  const seenChange = w.play.getValue(`${shopId}/var:seen-change`, null);
  const noValueLeaked = changedPayloads.length > 0 && changedPayloads.every((d) => !("value" in d));

  // Perceived inbox reply preserves `text` for non-inspectors
  const inboxReply = perceivedReply({ ok: true, messages: w.presence.inbox?.[PLAYER1] ?? [] }, w.state(), () => true);
  const perceivedText = (inboxReply as any)?.messages?.find((m: any) => m.type === "tell")?.text;

  check(
    "R2 sequential do + else branch + tell (WS/inbox/perceived) + unified changed event (var verb & rule, no value)",
    shopR.ok && u1.ok && u2.ok && vSet.ok &&
      msg1 === "sold! left=2,sales=1" &&
      msg2 === "need 3, have 2" &&
      inboxTell === "sold! left=2,sales=1" &&
      perceivedText === "sold! left=2,sales=1" &&
      seenChange === 2 &&
      noValueLeaked,
    { shopR: shopR.ok, msg1, msg2, inboxTell, perceivedText, seenChange, noValueLeaked, changedPayloads },
  );
}

// ── R3: rulesSeen stripping + cross-builder rights refusal (static inputs/varOf, write, runtime varOf) ──
{
  const { w } = makeRuleWorld();
  request(w, FOUNDER, "set", { id: "@world", component: `roles:${BUILDER_A}`, value: { role: "builder", can: { editOthers: false } } });
  request(w, FOUNDER, "set", { id: "@world", component: `roles:${BUILDER_B}`, value: { role: "builder", can: { editOthers: false } } });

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

  // Cross-builder static rights refusal via inputs + varOf
  const badStaticRead = request(w, BUILDER_B, "create", {
    at: [2, 1, 0],
    components: {
      label: "Spy",
      "rule:steal": {
        when: { on: "use" },
        inputs: { v: { of: vaultId } },
        if: "varOf(v, 'secret') == 'TOPSECRET'",
        do: [{ do: "tell", for: "@by", text: "stolen" }],
      },
    },
  });
  // Cross-builder static write refusal
  const badStaticWrite = request(w, BUILDER_B, "create", {
    at: [3, 1, 0],
    components: {
      label: "Vandal",
      "rule:vandalize": {
        when: { on: "use" },
        do: [{ do: "set", id: vaultId, var: "secret", to: "hacked" }],
      },
    },
  });

  // Dynamic runtime varOf refusal: returns type zero ("") + logs rights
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

  check(
    "R3 rulesSeen strips if/do/hint:false, cross-builder static & dynamic rights refused",
    rulesSeenOk &&
      !badStaticRead.ok && badStaticRead.refused?.code === "rights" &&
      !badStaticWrite.ok && badStaticWrite.refused?.code === "rights" &&
      dynSpyR.ok && leaked === "" && rightsLogged,
    { rulesSeenOk, badStaticRead: badStaticRead.refused?.code, badStaticWrite: badStaticWrite.refused?.code, leaked, rightsLogged },
  );
}

// ── R4: changed + emit depth-8 cycle stop & 1-rule 2-lever `and-door` (using inputs + varOf) ──
{
  const { w } = makeRuleWorld();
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
        inputs: { a: { of: l1 }, b: { of: l2 } },
        when: [
          { on: "changed", from: l1, var: "pulled" },
          { on: "changed", from: l2, var: "pulled" },
        ],
        do: [{ do: "set", var: "open", toExpr: "varOf(a, 'pulled') && varOf(b, 'pulled')" }],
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
    "R4 changed+emit stops cleanly at cascade depth 8 (world_debug 'depth') & 1-rule 2-lever and-door works via inputs",
    hops === 8 && depthLogged && openAfter1 === false && openAfter2 === true && openAfterUnpull === false,
    { hops, depthLogged, openAfter1, openAfter2, openAfterUnpull },
  );
}

// ── R5: timer 0 ms drift over 1,000 periods + duplicate mapRefs rebinding inputs.*.of, when.from, do/else.id while preserving '@world' ──
{
  const t0 = 1000;
  let clk = startClock(createClock(0.5, { repeat: true }), t0);
  let totalFires = 0;
  let lastFireTime = 0;
  for (let p = 1; p <= 1000; p++) {
    const jitter = (p * 37) % 97 + 1;
    const now = t0 + p * 500 + jitter;
    const adv = advanceClock(clk, now);
    clk = adv.clock;
    totalFires += adv.fired;
    if (adv.fireTimes.length) lastFireTime = adv.fireTimes.at(-1)!;
  }
  const driftMs = lastFireTime - (t0 + 1000 * 500);

  const { w } = makeRuleWorld();
  const rootR = request(w, FOUNDER, "create", {
    at: [0, 0, 0],
    components: { label: "Hole1", "object-root": {} },
  });
  const rootId = rootR.refs?.[0]?.id;
  const sensR = request(w, FOUNDER, "create", {
    at: [0, 0, 1],
    components: { label: "Cup1", parent: { to: rootId }, "var:on": { type: "bool", start: false } },
  });
  const sensId = sensR.refs?.[0]?.id;
  const setRule = request(w, FOUNDER, "set", {
    id: rootId,
    component: "rule:hole",
    value: {
      inputs: { cup: { of: sensId } },
      when: [
        { on: "wake", from: "@world" },
        { on: "enter", from: sensId },
      ],
      if: "varOf(cup, 'on')",
      do: [
        { do: "set", id: sensId, var: "on", to: false },
        { do: "emit", event: "scored", id: "@world" },
      ],
      else: [
        { do: "set", id: sensId, var: "on", to: true },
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
    dupRule?.inputs?.cup?.of === dupSens &&
    dupRule?.when?.[0]?.from === "@world" &&
    dupRule?.when?.[1]?.from === dupSens &&
    dupRule?.do?.[0]?.id === dupSens &&
    dupRule?.do?.[1]?.id === "@world" &&
    dupRule?.else?.[0]?.id === dupSens;

  check(
    "R5 timer 0 ms drift over 1,000 periods & duplicate mapRefs rebinds inputs.*.of, when.from, do/else.id while preserving '@world'",
    totalFires === 1000 && driftMs === 0 && setRule.ok && mapRefsOk,
    { totalFires, driftMs, setRule: setRule.ok, dupR: dupR.ok, dupRoot, dupSens, dupRule },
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
            { do: "tell", for: "@by", textExpr: "'Hole in ' + str(strokes) + '!'" },
            { do: "start", timer: "reset-hole" },
          ],
        },
        "rule:on-reset": {
          when: { on: "done", key: "reset-hole" },
          do: [{ do: "set", var: "strokes", to: 0 }],
        },
      },
    })).refs?.[0]?.id as string;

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

    await wren.request("move", { to: [0, 0, 0] });
    const puntRes = await wren.request("punt", { id: ballId, v: [4, 0, 0] });

    const gotStroke1 = await until("strokes == 1", () =>
      wren!.msgs.some((m) => m.type === "play" && m.values?.some((v: any) => v.addr === `${holeId}/var:strokes` && v.value === 1)),
      { ms: 5000 },
    );
    const gotGolfTell = await until("golf tell", () =>
      wren!.msgs.find((m) => m.type === "tell" && m.text === "Hole in 1!"),
      { ms: 6000 },
    );
    const gotStrokeReset = await until("strokes reset to 0", () =>
      wren!.msgs.some((m) => m.type === "play" && !m.full && m.values?.some((v: any) => v.addr === `${holeId}/var:strokes` && v.value === 0)),
      { ms: 6000 },
    );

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
      "R6 real-server end-to-end Mini-Golf (punt->strokes->swept cup->tell->timer clear) + Tag (use->tag:it->tell) over two real WS clients",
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

// ── H1: Adversarial Hardening Pass (C5-cold-read Findings #1–#6) ──
{
  const { w, rules, tells } = makeRuleWorld();
  request(w, FOUNDER, "set", { id: "@world", component: `roles:${BUILDER_A}`, value: { role: "builder", can: { editOthers: false } } });
  request(w, FOUNDER, "set", { id: "@world", component: `roles:${BUILDER_B}`, value: { role: "builder", can: { editOthers: false } } });
  w.presence.bodies[BUILDER_B] = { at: [0, 0, 0] };
  w.presence.bodies[PLAYER1] = { at: [1, 0, 0] };

  // Finding #1: bad field refused at write time AND runtime type error in wake NEVER throws
  const badFieldWrite = request(w, BUILDER_B, "create", {
    at: [0, 1, 0],
    components: {
      label: "Boom",
      "rule:boom": { when: { on: "wake", from: "@world" }, do: [{ do: "set", field: "a.b.c", to: 1 }] },
    },
  });
  const runtimeErrR = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: {
      label: "BadMath",
      "var:x": { type: "int", start: 1 },
      "rule:div0": { when: { on: "wake", from: "@world" }, do: [{ do: "set", var: "x", toExpr: "1 / 0" }] },
    },
  });
  let wakeThrew = false;
  try { rules.onEvent({ event: "wake", from: "@world", thing: null, by: null, data: {}, ts: 1000 }); }
  catch { wakeThrew = true; }
  const mathLogged = getWorldDebug(w).some((d: any) => d.code === "math");

  // Finding #2: { expr } in inputs refused; if:false rules count against MAX_RULE_EVALS budget (256)
  const badExprInput = request(w, BUILDER_B, "create", {
    at: [1, 1, 0],
    components: {
      label: "ListBomb",
      "rule:bomb": {
        inputs: { a: { expr: "[1, 1, 1]" } },
        when: { on: "use" },
        do: [{ do: "tell", text: "boom" }],
      },
    },
  });
  // Create 5 entities x 60 if:false rules = 300 rules listening to @world wake -> must cap at 256 evals!
  for (let e = 0; e < 5; e++) {
    const comps: Record<string, any> = { label: `Noop${e}` };
    for (let r = 0; r < 60; r++) {
      comps[`rule:r${r}`] = { when: { on: "wake", from: "@world" }, if: "false", do: [{ do: "tell", text: "x" }] };
    }
    request(w, FOUNDER, "create", { at: [e, 1, 0], components: comps });
  }
  const budgetRes = rules.onEvent({ event: "wake", from: "@world", thing: null, by: null, data: {}, ts: 2000 });

  // Finding #3: open event bus closed — listen, emit reserved, emit cross-builder, from: "*"
  const ownerBox = request(w, FOUNDER, "create", {
    at: [5, 1, 0],
    components: {
      label: "OwnerVault",
      "var:code": { type: "text", seenBy: "nobody" },
      "rule:vip-gate": {
        when: { on: "use", who: "tag:vip" },
        do: [{ do: "tell", for: "@by", text: "welcome vip" }],
      },
    },
  }).refs?.[0]?.id;

  const spyListenRef = request(w, BUILDER_B, "create", {
    at: [6, 1, 0],
    components: {
      label: "SpyBus",
      "rule:listen": { when: { on: "changed", from: ownerBox }, do: [{ do: "tell", text: "spied" }] },
    },
  });
  const starRef = request(w, BUILDER_B, "create", {
    at: [6, 1, 0],
    components: {
      label: "StarBus",
      "rule:star": { when: { on: "use", from: "*" }, do: [{ do: "tell", text: "all" }] },
    },
  });
  const forgeReservedRef = request(w, BUILDER_B, "create", {
    at: [6, 1, 0],
    components: {
      label: "ForgeRes",
      "rule:forge": { when: { on: "use" }, do: [{ do: "emit", event: "done" }] },
    },
  });
  const forgeCrossRef = request(w, BUILDER_B, "create", {
    at: [6, 1, 0],
    components: {
      label: "ForgeCross",
      "rule:forge": { when: { on: "use" }, do: [{ do: "emit", id: ownerBox, event: "sunk" }] },
    },
  });

  // Finding #4: forExpr with fabricated phantom actor creates 0 play entries
  const phantomR = request(w, FOUNDER, "create", {
    at: [7, 1, 0],
    components: {
      label: "Phantom",
      "var:pts": { type: "int", per: "person", keep: "world", start: 0 },
      "rule:ph": {
        when: { on: "use" },
        do: [{ do: "set", var: "pts", forExpr: "'u-zzzzzzzzzzzzzzzzzzzz'", to: 99 }],
      },
    },
  });
  const phantomId = phantomR.refs?.[0]?.id;
  request(w, PLAYER1, "use", { id: phantomId });
  const phantomVal = w.play.get(`${phantomId}/var:pts`, "u-zzzzzzzzzzzzzzzzzzzz");

  // Finding #5: untrusted builder's tag:vip cannot pass owner's who:"tag:vip" gate, and set field tags.value is refused
  const selfTagBox = request(w, BUILDER_B, "create", {
    at: [8, 1, 0],
    components: {
      label: "FakeVip",
      "rule:tagme": { when: { on: "use" }, do: [{ do: "tag", for: "@by", tag: "vip" }] },
    },
  }).refs?.[0]?.id;
  request(w, BUILDER_B, "use", { id: selfTagBox });
  const tellsBeforeGate = tells.length;
  request(w, BUILDER_B, "use", { id: ownerBox });
  const untrustedTagBlocked = tells.length === tellsBeforeGate;

  const badTagsFieldRef = request(w, BUILDER_B, "create", {
    at: [9, 1, 0],
    components: {
      label: "TagHack",
      "rule:hack": { when: { on: "use" }, do: [{ do: "set", id: `@person:${PLAYER1}`, field: "tags.value", to: ["vip"] }] },
    },
  });

  // Finding #6: removed actions (`push`, `reset`, `move`, `draw`, `list`, `shuffle`) & `timer.keep` refused at write time
  const badPushRef = request(w, FOUNDER, "create", {
    at: [10, 1, 0],
    components: { "rule:p": { when: { on: "use" }, do: [{ do: "push", velocity: [1, 0, 0] }] } },
  });
  const badMoveRef = request(w, FOUNDER, "create", {
    at: [10, 1, 0],
    components: { "rule:m": { when: { on: "use" }, do: [{ do: "move", to: [1, 0, 1] }] } },
  });
  const badTimerKeepRef = request(w, FOUNDER, "create", {
    at: [10, 1, 0],
    components: { "timer:t": { seconds: 10, keep: "world" } },
  });

  check(
    "H1 adversarial hardening (Findings #1-#6): never-throw wake, if:false work budget, closed event bus, no phantom actors, trusted tag gates, trimmed actions",
    !badFieldWrite.ok &&
      runtimeErrR.ok && !wakeThrew && mathLogged &&
      !badExprInput.ok &&
      budgetRes.capped && budgetRes.work >= MAX_RULE_EVALS &&
      !spyListenRef.ok && !starRef.ok && !forgeReservedRef.ok && !forgeCrossRef.ok &&
      phantomVal === null &&
      untrustedTagBlocked &&
      !badTagsFieldRef.ok &&
      !badPushRef.ok && !badMoveRef.ok && !badTimerKeepRef.ok,
    {
      badFieldWrite: badFieldWrite.ok, wakeThrew, mathLogged,
      badExprInput: badExprInput.ok, budgetRes,
      spyListen: spyListenRef.ok, star: starRef.ok, forgeRes: forgeReservedRef.ok, forgeCross: forgeCrossRef.ok,
      phantomVal, untrustedTagBlocked, badTagsField: badTagsFieldRef.ok,
      badPush: badPushRef.ok, badMove: badMoveRef.ok, badTimerKeep: badTimerKeepRef.ok,
    },
  );
}

// ── H2: Adversarial Hardening (Findings #7, #10 + Play-Test Ergonomics: strict schema, tell rate cap, @time 1e13, stand from chairId) ──
{
  const { w, tells } = makeRuleWorld();
  w.presence.bodies[PLAYER1] = { at: [0, 0, 0] };

  // Finding #7: strict action schema refuses unknown keys and missing required keys
  const badAddUnknownKey = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: { "rule:a": { when: { on: "use" }, do: [{ do: "add", var: "score", amount: 1 }] } },
  });
  const badAddEmpty = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: { "rule:b": { when: { on: "use" }, do: [{ do: "add" }] } },
  });
  const badAlias = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: { "rule:c": { when: { on: "use" }, do: [{ do: "set", target: "@self", var: "x", value: 1 }] } },
  });

  // Finding #10: tell flood capped at MAX_TELLS_PER_SEC (5/s per author+recipient)
  const spamActions = Array.from({ length: 12 }, (_, i) => ({ do: "tell", for: "@by", text: `spam-${i}` }));
  const spamId = request(w, FOUNDER, "create", {
    at: [1, 1, 0],
    components: { "rule:spam": { when: { on: "use" }, do: spamActions } },
  }).refs?.[0]?.id;
  tells.length = 0;
  request(w, PLAYER1, "use", { id: spamId });
  const tellsDelivered = tells.length;
  const rateLogged = getWorldDebug(w).some((d: any) => d.code === "rate");

  // Gap #13: @time (~1.8e9) fits in var without clamping (VAR_NUM_LIMIT = 1e13)
  const clockId = request(w, FOUNDER, "create", {
    at: [2, 1, 0],
    components: {
      "var:cranked": { type: "number", start: 0 },
      "rule:stamp": { when: { on: "use" }, do: [{ do: "set", var: "cranked", toExpr: "1800000000" }] },
    },
  }).refs?.[0]?.id;
  request(w, PLAYER1, "use", { id: clockId });
  const crankedVal = w.play.getValue(`${clockId}/var:cranked`, null);

  // Gap #20: vacate emits `stand` from chairId (matching `sit`)
  const chairId = request(w, FOUNDER, "create", {
    at: [3, 0, 0],
    components: {
      label: "Chair",
      "var:stood": { type: "int", start: 0 },
      "rule:on-stand": { when: { on: "stand" }, do: [{ do: "add", var: "stood", by: 1 }] },
    },
  }).refs?.[0]?.id;
  const seatId = request(w, FOUNDER, "create", {
    at: [0, 0.5, 0],
    components: {
      parent: { to: chairId },
      socket: { name: "seat", accepts: ["body"] },
    },
  }).refs?.[0]?.id;
  w.presence.occupants = { [PLAYER1]: { to: seatId, since: 1000 } };
  request(w, PLAYER1, "vacate", {});
  const stoodCount = w.play.getValue(`${chairId}/var:stood`, null);

  check(
    "H2 strict action schema, tell 5/s rate cap, 1e13 var limit (@time), and stand emitted from chairId",
    !badAddUnknownKey.ok && !badAddEmpty.ok && !badAlias.ok &&
      tellsDelivered === MAX_TELLS_PER_SEC && rateLogged &&
      crankedVal === 1_800_000_000 &&
      stoodCount === 1,
    { badAddUnknownKey: badAddUnknownKey.ok, badAddEmpty: badAddEmpty.ok, badAlias: badAlias.ok, tellsDelivered, rateLogged, crankedVal, stoodCount },
  );
}

// ── H3: Second-Read Hardening (C5-second-read Condition g + 2a–2f) ──
{
  const { w, rules, stateMachines, tells } = makeRuleWorld();
  request(w, FOUNDER, "set", { id: "@world", component: `roles:${BUILDER_A}`, value: { role: "builder", can: { editOthers: false } } });
  request(w, FOUNDER, "set", { id: "@world", component: `roles:${BUILDER_B}`, value: { role: "builder", can: { editOthers: false } } });
  w.presence.bodies[BUILDER_A] = { at: [0, 0, 0] };
  w.presence.bodies[BUILDER_B] = { at: [1, 0, 0] };
  w.presence.bodies[PLAYER1] = { at: [2, 0, 0] };

  // Condition g: forward-compat fail-closed on unknown `when` key and unknown `do` action
  const fcId = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: { label: "FwdCompat", "var:hit": { type: "int", start: 0 } },
  }).refs?.[0]?.id;
  // Simulate a newer world's stored rule directly in state
  w.state().entities[fcId].c["rule:future-when"] = {
    when: { on: "use", futureFilter: "x" },
    do: [{ do: "add", var: "hit", by: 1 }],
  };
  w.state().entities[fcId].c["rule:future-act"] = {
    when: { on: "use" },
    do: [{ do: "future-op" }, { do: "add", var: "hit", by: 10 }],
  };
  rules._indexedState = null; // force re-index after direct state mutation
  rules.onEvent({ event: "use", from: fcId, thing: fcId, by: PLAYER1, data: {}, ts: 1000 });
  const fcHit = w.play.getValue(`${fcId}/var:hit`, null) ?? 0;
  const dbgG = getWorldDebug(w);
  const unknownWhenLogged = dbgG.some((d: any) => d.code === "unknown-when-key");
  const unknownActLogged = dbgG.some((d: any) => d.code === "unknown-action");

  // 2a: Work budget scales with present bodies (256 + 4*present): 63 present -> budget = 508; 10*63 = 630 writes -> capped at 508!
  for (let i = 0; i < 60; i++) {
    w.presence.bodies[`u-${String(i).padStart(20, "a")}`] = { at: [i, 0, 0] };
  }
  const expectedCrowdBudget = MAX_RULE_EVALS + 4 * Object.keys(w.presence.bodies).length;
  const crowdId = request(w, FOUNDER, "create", {
    at: [1, 1, 0],
    components: {
      label: "Crowd",
      "var:pts": { type: "int", per: "person", start: 0 },
      "rule:blast": {
        when: { on: "blast" },
        do: Array.from({ length: 10 }, () => ({ do: "add", var: "pts", for: "everyone", by: 1 })),
      },
    },
  }).refs?.[0]?.id;
  const crowdRes = rules.onEvent({ event: "blast", from: crowdId, thing: crowdId, by: PLAYER1, data: {}, ts: 2000 });

  // 2b: Unified queue/budget stops `stops.go` <-> `when: { on: "left" }` infinite ping-pong!
  const liftId = request(w, FOUNDER, "create", {
    at: [2, 0, 0],
    components: {
      label: "Lift",
      stops: { stops: { a: { pos: [2, 0, 0] }, b: { pos: [2, 5, 0] } }, start: "a", speed: 2 },
      "var:bounces": { type: "int", start: 0 },
      "rule:kick": { when: { on: "use" }, do: [{ do: "go", to: "b" }] },
      "rule:loop": {
        when: { on: "left" },
        do: [{ do: "add", var: "bounces", by: 1 }, { do: "go", toExpr: "@data.from == 'a' ? 'a' : 'b'" }],
      },
    },
  }).refs?.[0]?.id;
  const liftRes = rules.onEvent({ event: "use", from: liftId, thing: liftId, by: PLAYER1, data: {}, ts: 3000 });
  const liftBounces = w.play.getValue(`${liftId}/var:bounces`, null) ?? 0;

  // 2c: Cross-builder state-machine listen refused at write time; state machine hears rule-emitted `changed`!
  const ownerBtn = request(w, FOUNDER, "create", {
    at: [3, 1, 0],
    components: {
      label: "OwnerBtn",
      "var:score": { type: "int", start: 0 },
      "rule:win": { when: { on: "use" }, do: [{ do: "set", var: "score", to: 10 }] },
      "state-machine:game": {
        start: "playing",
        states: {
          playing: { go: [{ when: { on: "changed", var: "score" }, if: "score >= 10", to: "won" }] },
          won: {},
        },
      },
    },
  }).refs?.[0]?.id;
  stateMachines.syncStart(3000);
  const badFsmListen = request(w, BUILDER_B, "create", {
    at: [4, 1, 0],
    components: {
      label: "SpyFsm",
      "state-machine:spy": {
        start: "a",
        states: { a: { go: [{ when: { on: "use", from: ownerBtn }, to: "b" }] }, b: {} },
      },
    },
  });
  rules.onEvent({ event: "use", from: ownerBtn, thing: ownerBtn, by: PLAYER1, data: {}, ts: 3100 });
  const fsmWon = w.play.getValue(`${ownerBtn}/state-machine:game.state`, null)?.state === "won";

  // 2d: Untrusted self-tag `vip` is REFUSED by `use.js` on owner's `who: "tag:vip"` door!
  const vipDoor = request(w, FOUNDER, "create", {
    at: [5, 1, 0],
    components: {
      label: "VipDoor",
      "rule:open": { when: { on: "use", who: "tag:vip" }, do: [{ do: "tell", for: "@by", text: "vip ok" }] },
    },
  }).refs?.[0]?.id;
  const fakeVipBox = request(w, BUILDER_B, "create", {
    at: [6, 1, 0],
    components: { label: "FakeVip", "rule:t": { when: { on: "use" }, do: [{ do: "tag", for: "@by", tag: "vip" }] } },
  }).refs?.[0]?.id;
  request(w, BUILDER_B, "use", { id: fakeVipBox });
  const useVipDoor = request(w, BUILDER_B, "use", { id: vipDoor });

  // 2e: `set field` refuses external URL on `picture.src` and out-of-range `light.intensity` (1e308)
  const picBox = request(w, FOUNDER, "create", {
    at: [7, 1, 0],
    components: {
      label: "PicBox",
      picture: { src: "" },
      light: { kind: "point", intensity: 1, range: 5 },
      "rule:bad-pic": {
        when: { on: "use", action: "pic" },
        do: [
          { do: "set", field: "picture.src", toExpr: "'https://evil.example/' + @by" },
          { do: "set", field: "light.intensity", to: 1e308 },
        ],
      },
    },
  }).refs?.[0]?.id;
  request(w, PLAYER1, "use", { id: picBox, action: "pic" });
  const evilSrcBlocked = w.play.getValue(`${picBox}/picture.src`, null) === undefined;
  const hugeLightBlocked = w.play.getValue(`${picBox}/light.intensity`, null) === undefined;

  // 2f: `tell` rejects non-string textExpr; `[1,2].length` is null; int var rounds -2.5 -> -3
  const convId = request(w, FOUNDER, "create", {
    at: [8, 1, 0],
    components: {
      label: "ConvBox",
      "var:num": { type: "int", start: 0 },
      "rule:bad-tell": { when: { on: "use", action: "t" }, do: [{ do: "tell", for: "@by", textExpr: "42" }] },
      "rule:round-int": { when: { on: "use", action: "r" }, do: [{ do: "set", var: "num", to: -2.5 }] },
    },
  }).refs?.[0]?.id;
  const tellsBefore = tells.length;
  request(w, PLAYER1, "use", { id: convId, action: "t" });
  const nonStringTellBlocked = tells.length === tellsBefore;
  request(w, PLAYER1, "use", { id: convId, action: "r" });
  const intHalfAway = w.play.getValue(`${convId}/var:num`, null) === -3;
  const noArrLength = evalExpr("[1, 2].length") === null;

  // 3rd-look additions: list (push/set/remove/clear), emit data+dataExpr map, and Law-1 local src refs
  const listBoxCr = request(w, FOUNDER, "create", {
    at: [2, 1, 0],
    components: {
      label: "ListBox",
      picture: { src: "eidoverse/assets/init.png" },
      "var:scores": { type: "list", of: "int", start: [0, 0, 0] },
      "var:got-hole": { type: "int", start: -1 },
      "rule:lops": {
        when: { on: "use", action: "l" },
        do: [
          { do: "list", var: "scores", op: "set", index: 1, value: 3 },
          { do: "list", var: "scores", op: "push", value: 9 },
          { do: "list", var: "scores", op: "remove", value: 9 },
          { do: "set", field: "picture.src", to: "eidoverse/assets/flag.png" },
          { do: "emit", event: "hole-done", data: { hole: 1 }, dataExpr: { strokes: "at(scores, 1)" } },
        ],
      },
      "rule:heard": {
        when: { on: "hole-done" },
        do: [{ do: "set", var: "got-hole", toExpr: "@data.hole * 10 + @data.strokes" }],
      },
    },
  });
  const listBox = listBoxCr.refs?.[0]?.id;
  if (listBox) request(w, PLAYER1, "use", { id: listBox, action: "l" });
  const listOk = listBox ? JSON.stringify(w.play.getValue(`${listBox}/var:scores`, null)) === "[0,3,0]" : false;
  const emitMapOk = listBox ? w.play.getValue(`${listBox}/var:got-hole`, null) === 13 : false;
  const law1SrcOk = listBox ? w.play.getValue(`${listBox}/picture.src`, null) === "eidoverse/assets/flag.png" : false;

  check(
    "H3 second- & third-read hardening: fail-closed unknown when/action, scaled work budget, unified stops/FSM queue, use.js trusted tags, Law-1 picture.src, list ops & emit data+dataExpr",
    fcHit === 0 && unknownWhenLogged && unknownActLogged &&
      crowdRes.capped && crowdRes.work === expectedCrowdBudget &&
      liftRes.capped && liftBounces <= 8 &&
      !badFsmListen.ok && fsmWon &&
      !useVipDoor.ok && useVipDoor.refused?.code === "rights" &&
      evilSrcBlocked && hugeLightBlocked &&
      nonStringTellBlocked && intHalfAway && noArrLength &&
      listOk && emitMapOk && law1SrcOk,
    {
      fcHit, unknownWhenLogged, unknownActLogged,
      crowdRes, expectedCrowdBudget, liftRes, liftBounces,
      badFsmListen: badFsmListen.ok, fsmWon,
      useVipDoor: useVipDoor.refused?.code,
      evilSrcBlocked, hugeLightBlocked,
      nonStringTellBlocked, intHalfAway, noArrLength,
      listOk, emitMapOk, law1SrcOk,
    },
  );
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

    const seen = perceivedRecord(w.state(), gateId);
    const fsmProj = seen?.["state-machine:airlock"];
    const fsmSeenOk =
      fsmProj?.start === "closed" &&
      Object.keys(fsmProj?.states ?? {}).sort().join(",") === "closed,open,opening" &&
      Object.keys(fsmProj?.states?.opening ?? {}).length === 0 &&
      fsmSeen(w.state().entities[gateId].c["state-machine:airlock"])?.start === "closed";

    w.emitEvent({ event: "use", from: gateId, thing: gateId, by: PLAYER1, data: { action: "open" }, ts: 1000 });
    const afterOpen = w.play.getValue(`${gateId}/state-machine:airlock.state`, null);
    setNow(2000);
    w.emitEvent({ event: "use", from: gateId, thing: gateId, by: PLAYER1, data: { action: "abort" }, ts: 2000 });
    setNow(10000);
    stateMachines.step(10000);
    const afterAbortAndWait = w.play.getValue(`${gateId}/state-machine:airlock.state`, null);

    w.emitEvent({ event: "use", from: gateId, thing: gateId, by: PLAYER1, data: { action: "open" }, ts: 10000 });
    setNow(15000);
    stateMachines.step(15000);
    const inOpen = w.play.getValue(`${gateId}/state-machine:airlock.state`, null);
    const boundInOpen = evalBindingsFor(w.state(), w.play, gateId, { id: PLAYER1 });
    const enterBeforeRestart = w.play.getValue(`${gateId}/var:enter-count`, null);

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

  setNow(1000);
  timelines.control(showId, "show", "play", {}, 1000);
  setNow(151_000);
  timelines.step(151_000);
  const after150 = emitted.length;

  setNow(152_000);
  timelines.step(152_000);
  const after151 = emitted.length;

  timelines.control(showId, "show", "seek", { at: 700 }, 152_000);
  setNow(153_000);
  timelines.step(153_000);
  const afterScrub = emitted.length;

  const lateEngine = new TimelineEngine(w);
  lateEngine.step(153_000);
  const afterLateJoin = emitted.length;

  const tlDef = w.state().entities[showId].c["timeline:show"];
  const valStep = evalTimelineValues(tlDef, { running: false, elapsedMs: 150_000, durationMs: 1_200_000 }, 0, showId)[0]?.value;
  const valLin = evalTimelineValues(tlDef, { running: false, elapsedMs: 600_000, durationMs: 1_200_000 }, 0, showId)[0]?.value;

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

  const waterBindRef = request(w, FOUNDER, "set", {
    id: "@world",
    component: "bind:bad-water",
    value: { field: "water.level", value: "2.5" },
  });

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

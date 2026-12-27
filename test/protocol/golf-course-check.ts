// test/protocol/golf-course-check.ts — End-to-end 3-Hole Mini-Golf Course on a REAL child-process server!
// Exercises: @world.surface:<k> (fairway/bumper), dynamic golf balls (tags: ["golf-ball"]),
// REAL physics punt rolls into 10 Hz swept cup triggers, per-person keep:"world" strokes/holes vars,
// stops moving gate, instrument victory chime, @world.leaderboard:golf-par (asc/best),
// ui-canvas Clubhouse Scoreboard, live tell feedback, and persistence across a full server restart!
// @ts-nocheck
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, createTestWorlds, requester, ROOT } from "../harness/harness.ts";
import { until } from "../gate/wait.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import { ENGINES } from "../../shared/protocol/sim-layer.js";

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "eido-golf-course-"));
const WORLDS_DIR = path.join(SCRATCH, "worlds");
const TOKENS_PATH = path.join(SCRATCH, "tokens.json");
const WORLD = "cyllene-links";
const PEOPLE = ["Tycho", "Hesperus"];

fs.writeFileSync(TOKENS_PATH, JSON.stringify(Object.fromEntries(PEOPLE.map((id) => [`tok-${id}`, { id }]))));
createTestWorlds(WORLDS_DIR, [WORLD], "agent:token:tycho");

const EIDOVERSE_DIR = process.env.EIDOVERSE_DIR ?? path.join(ROOT, "..", "eidoverse-video");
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
  const tells: any[] = [];
  ws.onmessage = (ev) => {
    try {
      const m = JSON.parse(String(ev.data));
      msgs.push(m);
      if (m.type === "tell") tells.push(m);
    } catch {}
  };
  const { request } = requester(ws);
  await until(`${name} open`, () => ws.readyState === WebSocket.OPEN, { ms: 8000 });
  ws.send(JSON.stringify({ type: "join", world: WORLD, id: name, agentToken: `tok-${name}`, avatar: "", replica: true, hello: helloOf() }));
  const snap = await until(`${name} snap`, () => msgs.find((m) => m.type === "snapshot" || m.type === "error"), { ms: 8000 });
  if (snap.type === "error") throw new Error(`${name} join error: ${snap.error}`);
  await until(`${name} play snap`, () => msgs.some((m) => m.type === "play" && m.full === true), { ms: 8000 });
  const latestPlay = (addr: string, actor?: string | null) => {
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.type === "play" && Array.isArray(m.values)) {
        for (let j = m.values.length - 1; j >= 0; j--) {
          const entry = m.values[j];
          if (entry?.addr === addr && (actor === undefined || entry.actor === actor)) return entry.value;
        }
      }
    }
    return undefined;
  };
  return { ws, msgs, tells, request, id: snap.actor as string, latestPlay, close: () => { try { ws.close(); } catch {} } };
}

let passed = 0;
function check(name: string, cond: boolean, detail?: any) {
  assert.equal(cond, true, `${name}: ${JSON.stringify(detail)}`);
  passed++;
  console.log(`ok   ${name}`);
}

let srv1: any = null;
let srv2: any = null;
let tycho: any = null;
let hesperus: any = null;

try {
  // ── 1. Boot Server #1 and construct the 3-Hole Mini-Golf Course ──
  srv1 = await startServer(env, SCRATCH, { from: 9760, tag: "golf1", ms: 25_000 });
  if (srv1.dead) throw new Error("server #1 failed to start");

  tycho = await connect(srv1.port, "Tycho");
  const engineKey = Object.keys(ENGINES)[0];
  const setupOps: [string, any][] = [
    ["set", { id: "@world", component: "physics-engine", value: { engine: engineKey } }],
    ["set", { id: "@world", component: "default-role", value: { role: "basic" } }],
    ["set", { id: "@world", component: "about", value: { name: "Cyllene Links — 3-Hole Mini-Golf", text: "Par 7 sunlit 3-hole links with a moving gate on Hole 2 and a live Clubhouse leaderboard." } }],
    ["set", { id: "@world", component: "surface:fairway", value: { friction: 0.45, bounce: 0.2 } }],
    ["set", { id: "@world", component: "surface:bumper", value: { friction: 0.15, bounce: 0.85 } }],
    ["set", { id: "@world", component: "leaderboard:golf-par", value: { title: "Cyllene Links Record", order: "asc", update: "best", unit: "strokes", maxEntries: 25 } }],
    ["set", { id: "@world", component: "var:strokes", value: { type: "int", per: "person", keep: "world", start: 0 } }],
    ["set", { id: "@world", component: "var:holes-done", value: { type: "int", per: "person", keep: "world", start: 0 } }],
    ["set", { id: "@world", component: "var:last-striker", value: { type: "person", start: null } }],
  ];
  for (const [verb, args] of setupOps) {
    const r = await tycho.request(verb, args);
    assert.equal(r.ok, true, `setup ${JSON.stringify(args)} failed: ${JSON.stringify(r)}`);
  }

  // Clubhouse: live scoreboard ui-canvas + celebration chime instrument + Fresh Round button
  const clubCr = await tycho.request("create", {
    at: [0, 1.5, -4],
    components: {
      label: "Cyllene Links Scoreboard",
      text: { text: "Cyllene Links — Par 7" },
      instrument: { patch: "bell", scale: "pentatonic", rootNote: 0, interactive: false },
      "ui-canvas": {
        space: "world",
        theme: "parchment",
        maxRange: 8,
        doc: {
          root: {
            id: "board",
            kind: "flex",
            children: [
              { id: "title", kind: "label", text: "Cyllene Links — 3-Hole Mini-Golf (Par 7)" },
              { id: "card", kind: "label", bindText: "'Your scorecard: ' + str(strokes) + ' strokes (' + str(holes_done) + '/3 holes)'" },
              { id: "leaders", kind: "table", rowsFrom: "leaderboard:golf-par" },
              { id: "new-round", kind: "button", text: "Start Fresh Round", action: "new-round" },
            ],
          },
        },
      },
      "rule:new-round": {
        when: { on: "ui", action: "new-round" },
        do: [
          { do: "set", id: "@world", var: "strokes", for: "@by", to: 0 },
          { do: "set", id: "@world", var: "holes-done", for: "@by", to: 0 },
          { do: "tell", for: "@by", text: "Fresh scorecard ready — tee off at Hole 1!" },
        ],
      },
    },
  });
  assert.equal(clubCr.ok, true, `clubhouse failed: ${JSON.stringify(clubCr)}`);
  const clubId = clubCr.refs[0].id;

  // Hole 2 moving windmill/gate obstacle using `stops`
  const gateCr = await tycho.request("create", {
    at: [10, 0.5, 4],
    components: {
      label: "Hole 2 Moving Gate",
      mesh: { shape: "box", size: [1.5, 1.0, 0.2] },
      material: { color: 0xd98a3c },
      stops: {
        stops: {
          left: { pos: [8.5, 0.5, 4] },
          right: { pos: [11.5, 0.5, 4] },
        },
        start: "left",
        speed: 1.5,
      },
      "rule:patrol": {
        when: { on: "arrived" },
        do: [{ do: "go", toExpr: "@data.stop == 'left' ? 'right' : 'left'" }],
      },
    },
  });
  assert.equal(gateCr.ok, true, `hole2-gate failed: ${JSON.stringify(gateCr)}`);

  // Build 3 holes (each with dynamic golf ball + swept cup trigger + chime + sink rule)
  const HOLES = [
    { n: 1, name: "Hole 1 — Meadow Straight (Par 2)", x: 0, zBall: 0, zCup: 2.0 },
    { n: 2, name: "Hole 2 — Moving Gate (Par 3)", x: 10, zBall: 0, zCup: 2.0 },
    { n: 3, name: "Hole 3 — Sunset Bank (Par 2)", x: 20, zBall: 0, zCup: 2.0 },
  ];
  const ballIds: string[] = [];

  for (const h of HOLES) {
    const ballCr = await tycho.request("create", {
      at: [h.x, 0.08, h.zBall],
      components: {
        label: `Hole ${h.n} Golf Ball`,
        tags: ["golf-ball", `hole-${h.n}`],
        mesh: { shape: "sphere", size: [0.16, 0.16, 0.16] },
        material: { color: 0xf8f8f5 },
        physics: { kind: "dynamic", mass: 0.4 },
        "rule:stroke": {
          when: { on: "punt" },
          do: [
            { do: "add", id: "@world", var: "strokes", for: "@by", by: 1 },
            { do: "set", id: "@world", var: "last-striker", toExpr: "@by" },
          ],
        },
      },
    });
    assert.equal(ballCr.ok, true, `ball-h${h.n} failed: ${JSON.stringify(ballCr)}`);
    ballIds.push(ballCr.refs[0].id);

    const cupCr = await tycho.request("create", {
      at: [h.x, 0.08, h.zCup],
      components: {
        label: h.name,
        mesh: { shape: "cylinder", size: [0.5, 0.04, 0.5] },
        material: { color: 0x1e2420 },
        zone: { shape: "cylinder", radius: 0.75, height: 1.0 },
        trigger: { detect: ["things"], tags: ["golf-ball"], cooldown: 0.5 },
        "rule:sink": {
          when: { on: "enter" },
          if: "last_striker != null",
          do: [
            { do: "add", id: "@world", var: "holes-done", forExpr: "last_striker", by: 1 },
            { do: "play", id: clubId, note: 60 + h.n * 4, velocity: 0.9 },
            { do: "tell", forExpr: "last_striker", textExpr: "'Sunk Hole " + String(h.n) + "! Total strokes: ' + str(varOf(@world, 'strokes', last_striker))" },
          ],
        },
        ...(h.n === 3 ? {
          "rule:finish": {
            order: 10,
            when: { on: "enter" },
            if: "last_striker != null",
            do: [
              { do: "score", board: "golf-par", valueExpr: "varOf(@world, 'strokes', last_striker)", forExpr: "last_striker" },
              { do: "tell", forExpr: "last_striker", textExpr: "'Round complete! Posted ' + str(varOf(@world, 'strokes', last_striker)) + ' strokes to Cyllene Links Record!'" },
            ],
          },
        } : {}),
      },
    });
    assert.equal(cupCr.ok, true, `cup-h${h.n} failed: ${JSON.stringify(cupCr)}`);
  }

  hesperus = await connect(srv1.port, "Hesperus");
  check("G1 constructed 3-hole Mini-Golf course on real server (surfaces, moving gate, 3 balls + swept cups, Clubhouse UI & leaderboard)", true);

  // ── 2. Play a REAL 3-hole round with REAL physics punts! ──
  // Tycho shoots 5 strokes (2 + 2 + 1); Hesperus the Caddy shoots 4 strokes (1 + 2 + 1) and takes #1!
  const playHole = async (player: any, holeIdx: number, extraPutts: number) => {
    const h = HOLES[holeIdx];
    const ballId = ballIds[holeIdx];
    // Walk player to the tee and reset ball cleanly
    const mvR = await player.request("move", { to: [h.x, 0, h.zBall - 0.5], teleport: true });
    assert.equal(mvR.ok, true, `move to tee failed: ${JSON.stringify(mvR)}`);
    await until(`ball-h${h.n} rests & resets to tee`, async () => {
      const r = await tycho.request("set", { id: ballId, component: "transform", value: { pos: [h.x, 0.08, h.zBall], q: [0, 0, 0, 1], scale: [1, 1, 1] } });
      return r.ok;
    }, { ms: 6000, step: 150 });
    for (let i = 0; i < extraPutts; i++) {
      const p = await player.request("punt", { id: ballId, v: [0, 0, 0.15] });
      assert.equal(p.ok, true, `soft putt failed: ${JSON.stringify(p)}`);
    }
    const beforeTells = player.tells.length;
    const sinkPutt = await player.request("punt", { id: ballId, v: [0, 0, 5.5] });
    assert.equal(sinkPutt.ok, true, `sink putt failed: ${JSON.stringify(sinkPutt)}`);
    await until(`Hole ${h.n} real-physics cup sink`, () => player.tells.length > beforeTells, { ms: 6000 });
  };

  // Tycho: Hole 1 (2 strokes), Hole 2 (2 strokes), Hole 3 (1 stroke) = 5 strokes
  await playHole(tycho, 0, 1);
  await playHole(tycho, 1, 1);
  await playHole(tycho, 2, 0);
  await until("Tycho round complete tell", () => tycho.tells.some((t: any) => t.text.includes("Posted 5 strokes")), { ms: 4000 });

  // Hesperus: Hole 1 (1 stroke), Hole 2 (2 strokes), Hole 3 (1 stroke) = 4 strokes!
  await playHole(hesperus, 0, 0);
  await playHole(hesperus, 1, 1);
  await playHole(hesperus, 2, 0);
  await until("Hesperus round complete tell", () => hesperus.tells.some((t: any) => t.text.includes("Posted 4 strokes")), { ms: 4000 });

  await until("Leaderboard synced over WS play", () => {
    const lb = tycho.latestPlay("@world/leaderboard:golf-par.entries");
    return Array.isArray(lb) && lb.length === 2;
  }, { ms: 4000 });
  const lbBefore = tycho.latestPlay("@world/leaderboard:golf-par.entries");

  check(
    "G2 real-physics 3-hole round: Tycho (5) & Hesperus (4) sink all 3 cups, receive live tells, and rank #1 Hesperus (4) / #2 Tycho (5) on leaderboard",
    Array.isArray(lbBefore) && lbBefore.length === 2 &&
      lbBefore[0].actor === hesperus.id && lbBefore[0].score === 4 &&
      lbBefore[1].actor === tycho.id && lbBefore[1].score === 5,
    { lbBefore, tyTells: tycho.tells.map((t: any) => t.text), hepTells: hesperus.tells.map((t: any) => t.text) },
  );

  // ── 3. Kill Server #1, boot Server #2, and confirm the Cyllene Links Record & scorecards survive! ──
  tycho.close();
  hesperus.close();
  await srv1.close();
  srv1 = null;

  srv2 = await startServer(env, SCRATCH, { from: 9770, tag: "golf2", ms: 25_000 });
  if (srv2.dead) throw new Error("server #2 failed to start");
  tycho = await connect(srv2.port, "Tycho");
  const lbAfter = tycho.latestPlay("@world/leaderboard:golf-par.entries");
  const tyStrokesAfter = tycho.latestPlay("@world/var:strokes", tycho.id);

  check(
    "G3 full server restart preserves Cyllene Links Record (#1 Hesperus 4, #2 Tycho 5) and Tycho's persistent scorecard (5 strokes) on disk",
    Array.isArray(lbAfter) && lbAfter.length === 2 &&
      lbAfter[0].actor === hesperus.id && lbAfter[0].score === 4 &&
      lbAfter[1].actor === tycho.id && lbAfter[1].score === 5 &&
      tyStrokesAfter === 5,
    { lbAfter, tyStrokesAfter },
  );

  console.log(`[golf-course-check] ${passed} passed, 0 failed`);
} finally {
  if (tycho) tycho.close();
  if (hesperus) hesperus.close();
  if (srv1) await srv1.close();
  if (srv2) await srv2.close();
  fs.rmSync(SCRATCH, { recursive: true, force: true });
}

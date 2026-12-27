// test/shared/c13-leaderboard-ui-test.ts — C-13 leaderboard:<k>, ui-canvas[:<k>], ui-act, do: "score" & safety guards.
// @ts-nocheck
import assert from "node:assert/strict";
import { worldOf, request } from "../../shared/protocol/authority.js";
import { createPlayStore } from "../../shared/play.js";
import { RuleEngine } from "../../shared/rules.js";
import { recordScore, readLeaderboard, forgetLeaderboardActor } from "../../shared/leaderboard.js";
import { evalUiCanvas, formatUiReadout } from "../../shared/ui-canvas.js";

const FOUNDER = "u-aaaaaaaaaaaaaaaaaaaa";
const PLAYER1 = "u-bbbbbbbbbbbbbbbbbbbb";
const PLAYER2 = "u-cccccccccccccccccccc";

const NAMES: Record<string, string> = {
  [FOUNDER]: "Tycho",
  [PLAYER1]: "Hesperus",
  [PLAYER2]: "Moss",
};

function makeWorld() {
  let clock = 1_700_000_000_000;
  const w: any = worldOf({
    name: "c13-test",
    entries: [],
    getBlob: () => undefined,
    putBlob: () => `sha256:${"0".repeat(64)}`,
    writeLine: () => {},
    now: () => clock,
    custody: {
      operator: () => "ed25519:" + Buffer.alloc(32, 1).toString("base64url"),
      sequencer: () => "ed25519:" + Buffer.alloc(32, 2).toString("base64url"),
    },
  });
  w.play = createPlayStore();
  w.presence = { bodies: {} };
  const rules = new RuleEngine(w);
  w.emitEvent = (ev: any) => rules.onEvent(ev);
  assert.equal(request(w, FOUNDER, "create-world", { title: "C13 Test" }).ok, true);
  return { w, rules, setNow: (ms: number) => { clock = ms; } };
}

let passed = 0;
function check(name: string, cond: boolean, detail?: any) {
  assert.equal(cond, true, `${name}: ${JSON.stringify(detail)}`);
  passed++;
  console.log(`ok   ${name}`);
}

// 1. leaderboard:<k> asc/best (Golf strokes!) + forgetActor purge
{
  const { w } = makeWorld();
  const r = request(w, FOUNDER, "set", {
    id: "@world",
    component: "leaderboard:golf-par",
    value: { title: "Course Record", order: "asc", update: "best", unit: "strokes", maxEntries: 10 },
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  const def = w.state().entities["@world"].c["leaderboard:golf-par"];

  recordScore(w.play, "golf-par", def, PLAYER1, 9, 1000);
  recordScore(w.play, "golf-par", def, PLAYER2, 7, 2000);
  recordScore(w.play, "golf-par", def, PLAYER1, 11, 3000); // worse -> ignored under best/asc
  recordScore(w.play, "golf-par", def, PLAYER1, 6, 4000);  // new personal best!

  const rows = readLeaderboard(w.play, "golf-par", def, (id: string) => NAMES[id] ?? id);
  const purged = forgetLeaderboardActor(w.play, w.state(), PLAYER2, 5000);
  const afterPurge = readLeaderboard(w.play, "golf-par", def, (id: string) => NAMES[id] ?? id);

  check(
    "1. leaderboard:<k> asc/best ranks lower scores first, ignores worse attempts, resolves live names, and purges on forgetActor",
    rows.length === 2 && rows[0].name === "Hesperus" && rows[0].score === 6 && rows[0].formatted === "6 strokes" &&
      rows[1].name === "Moss" && rows[1].score === 7 &&
      purged === 1 && afterPurge.length === 1 && afterPurge[0].actor === PLAYER1,
    { rows, purged, afterPurge },
  );
}

// 2. ui-canvas repeat + value + leaderboard table readout + do: "score"
{
  const { w } = makeWorld();
  request(w, FOUNDER, "set", {
    id: "@world",
    component: "leaderboard:golf-par",
    value: { title: "3-Hole Course", order: "asc", update: "best", unit: "strokes" },
  });
  const boardCr = request(w, FOUNDER, "create", {
    at: [0, 1.5, 0],
    components: {
      label: "Clubhouse Board",
      "var:hand": { type: "list", of: "text", start: ["Putter", "Wedge", "Driver"] },
      "var:strokes": { type: "int", per: "person", start: 5 },
      "ui-canvas": {
        space: "world",
        maxRange: 4,
        doc: {
          root: {
            id: "root",
            kind: "flex",
            children: [
              { id: "hdr", kind: "label", bindText: "'Your strokes: ' + str(strokes)" },
              { id: "club", kind: "button", repeat: "hand", bindText: "@item", value: "@item", action: "pick-club" },
              { id: "tbl", kind: "table", rowsFrom: "leaderboard:golf-par" },
              { id: "finish-btn", kind: "button", text: "Post Score", action: "post-score" },
            ],
          },
        },
      },
      "rule:post": {
        when: { on: "ui", action: "post-score" },
        do: [{ do: "score", board: "golf-par", valueExpr: "strokes", for: "@by" }],
      },
    },
  });
  assert.equal(boardCr.ok, true, `boardCr failed: ${JSON.stringify(boardCr)}`);
  const boardId = boardCr.refs?.[0]?.id;

  w.presence.bodies[PLAYER1] = { at: [0, 0, 2] }; // within 4 m
  const actRes = request(w, PLAYER1, "ui-act", { id: boardId, node: "finish-btn" });
  const evalTree = evalUiCanvas(w, w.state(), boardId, w.state().entities[boardId].c["ui-canvas"], PLAYER1, {
    resolveName: (id: string) => NAMES[id] ?? id,
  });
  const readout = formatUiReadout(evalTree);

  check(
    "2. ui-act fires ui event -> rule do:'score' updates @world.leaderboard:<k>; evalUiCanvas expands repeat (@item) and formats live leaderboard readout",
    actRes.ok &&
      readout.includes("Your strokes: 5") &&
      readout.includes("[Putter] = Putter") &&
      readout.includes("[Driver] = Driver") &&
      readout.includes("#1 Hesperus: 5 strokes"),
    { actRes, readout },
  );
}

// 3. ui-act enforces maxRange (out-of-reach) and muted refusal on text-input
{
  const { w } = makeWorld();
  const kioskId = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: {
      label: "Sign-in Kiosk",
      "ui-canvas": {
        space: "world",
        maxRange: 3,
        doc: {
          root: { id: "guestbook", kind: "text-input", text: "Guestbook note", action: "sign" },
        },
      },
    },
  }).refs?.[0]?.id;

  // Far away -> out-of-reach
  w.presence.bodies[PLAYER1] = { at: [10, 0, 0] };
  const tooFar = request(w, PLAYER1, "ui-act", { id: kioskId, node: "guestbook", value: "hi" });

  // Close but muted -> muted refusal
  w.presence.bodies[PLAYER1] = { at: [0, 0, 1] };
  w.mod.push({ verb: "mute", who: PLAYER1 });
  const mutedRes = request(w, PLAYER1, "ui-act", { id: kioskId, node: "guestbook", value: "hi" });

  check(
    "3. ui-act refuses out-of-reach beyond maxRange and refuses muted caller on text-input",
    !tooFar.ok && tooFar.refused?.code === "out-of-reach" &&
      !mutedRes.ok && mutedRes.refused?.code === "muted",
    { tooFar: tooFar.refused?.code, mutedRes: mutedRes.refused?.code },
  );
}

// 4. Safety guards: phishing text-input, space:'hud' inside plot, invalid rowsFrom
{
  const { w } = makeWorld();
  const phish = request(w, FOUNDER, "create", {
    at: [0, 1, 0],
    components: {
      "ui-canvas": {
        doc: { root: { id: "pw", kind: "text-input", text: "Enter your password" } },
      },
    },
  });
  const plotCr = request(w, FOUNDER, "create", {
    at: [5, 0, 5],
    components: {
      zone: { shape: "box", size: [4, 4, 4] },
      plot: { who: "basic" },
    },
  });
  assert.equal(plotCr.ok, true, JSON.stringify(plotCr));
  const plotId = plotCr.refs?.[0]?.id;
  const plotHud = request(w, FOUNDER, "set", {
    id: plotId,
    component: "ui-canvas",
    value: { space: "hud", markdown: "Sneaky HUD" },
  });
  const badRows = request(w, FOUNDER, "create", {
    at: [1, 1, 0],
    components: {
      "ui-canvas": {
        doc: { root: { id: "t", kind: "table", rowsFrom: "http://evil.example/rows" } },
      },
    },
  });

  check(
    "4. Safety guards refuse phishing text-input (shape), hud inside plot (plot-restricted), and external rowsFrom (shape)",
    !phish.ok && phish.refused?.code === "shape" &&
      !plotHud.ok && plotHud.refused?.code === "plot-restricted" &&
      !badRows.ok && badRows.refused?.code === "shape",
    { phish: phish.refused?.code, plotHud: plotHud.refused?.code, badRows: badRows.refused?.code },
  );
}

console.log(`[c13-leaderboard-ui-test] ${passed} passed, 0 failed`);

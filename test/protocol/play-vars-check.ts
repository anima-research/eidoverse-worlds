// test/protocol/play-vars-check.ts — end-to-end real-server test for the play overlay and var:<name>.
// Boots a real server/server.ts with real WebSocket clients — nothing plugged in by hand — and verifies live pushes,
// join snapshots, persistence across restart and hard kill, per-person privacy, copy independence, and refusals.
//   bun test/protocol/play-vars-check.ts
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer, createTestWorlds, requester, ROOT } from "../harness/harness.ts";
import { until, pause } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import { applyPlayMessage, getPlayValue, hasPlayValue, resetPlayValues } from "../../client/lib/play-values.js";
import { formatSignText, readVarDef, saidValue } from "../../shared/vars.js";
import { PlayValues } from "../../server/play-values.ts";

const S = suite("play-vars");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const SCRATCH = mkdtempSync(join(process.env.PROTOCOL_SCRATCH || tmpdir(), "ew-play-vars-"));
const WORLDS_DIR = join(SCRATCH, "worlds");
const TOKENS_PATH = join(SCRATCH, "tokens.json");
const WORLD = "arena";
const PEOPLE = ["Rowan", "Wren", "Moss"];

writeFileSync(TOKENS_PATH, JSON.stringify(Object.fromEntries(PEOPLE.map((id) => [`tok-${id}`, { id }]))));
createTestWorlds(WORLDS_DIR, [WORLD], "agent:token:rowan");

const EIDOVERSE_DIR = process.env.EIDOVERSE_DIR ?? join(ROOT, "..", "eidoverse-video");
const baseEnv: Record<string, string> = {
  ...process.env as Record<string, string>,
  JOIN_TOKEN: "",
  EIDOVERSE_DIR,
  WORLDS_DIR,
  AGENT_TOKENS_PATH: TOKENS_PATH,
  SKIP_OPT_SWEEP: "1",
};

type ClientConn = {
  ws: WebSocket;
  msgs: any[];
  request: (verb: string, args?: Record<string, unknown>) => Promise<any>;
  name: string;
  id: string;
  playMsgs: () => any[];
  close: () => void;
};

async function connectClient(port: number, name: string): Promise<ClientConn> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const msgs: any[] = [];
  ws.onmessage = (ev) => {
    try { msgs.push(JSON.parse(String(ev.data))); } catch { }
  };
  const { request } = requester(ws);
  await until(`${name} socket opens`, () => ws.readyState === WebSocket.OPEN, { ms: 8000 });
  ws.send(JSON.stringify({
    type: "join",
    world: WORLD,
    id: name,
    agentToken: `tok-${name}`,
    avatar: "",
    replica: true,
    hello: helloOf(),
  }));
  const snap = await until(`${name} snapshot`, () => msgs.find((m) => m.type === "snapshot" || m.type === "error"), { ms: 8000 });
  if (snap.type === "error") throw new Error(`${name} join error: ${snap.error}`);
  await until(`${name} initial play snapshot`, () => msgs.some((m) => m.type === "play" && m.full === true), { ms: 8000 });
  return {
    ws,
    msgs,
    request,
    name,
    id: snap.actor as string,
    playMsgs: () => msgs.filter((m) => m.type === "play"),
    close: () => { try { ws.close(); } catch { } },
  };
}

let srv1: Awaited<ReturnType<typeof startServer>> | null = null;
let srv2: Awaited<ReturnType<typeof startServer>> | null = null;
const openClients: ClientConn[] = [];

try {
  // ---- Boot Server #1 ----
  srv1 = await startServer(baseEnv, SCRATCH, { from: 9710, tag: "srv1", ms: 25_000 });
  if (srv1.dead) throw new Error("server #1 failed to start");

  const rowan = await connectClient(srv1.port, "Rowan"); openClients.push(rowan);
  // Make default-role basic so Wren and Moss are basic visitors while Rowan is owner.
  const dr = await rowan.request("set", { id: "@world", component: "default-role", value: { role: "basic" } });
  if (!dr.ok) throw new Error(`set default-role failed: ${JSON.stringify(dr)}`);

  const wren = await connectClient(srv1.port, "Wren"); openClients.push(wren);

  // ---- 1. Rowan makes a scoreboard with var:score {type:"int", keep:"world"} and sets it to 3. Wren sees 3. ----
  const mkBoard = await rowan.request("create", {
    components: {
      label: "Scoreboard",
      "var:score": { type: "int", keep: "world" },
      "var:ephemeral": { type: "int", keep: "live" },
    },
  });
  const boardId = mkBoard.refs?.[0]?.id as string;
  const boardInspect = await rowan.request("inspect", { id: boardId });
  const storedScoreDef = boardInspect.components?.["var:score"];
  const noMaterializedDefaults =
    storedScoreDef &&
    Object.keys(storedScoreDef).sort().join(",") === "keep,type";

  // Set explicit 0 first to confirm "set to 0" is kept (distinct from never set), then set to 3.
  const set0 = await rowan.request("var", { id: boardId, name: "score", value: 0 });
  await until("Wren receives 0", () => wren.playMsgs().some((m) => !m.full && m.values?.some((v: any) => v.addr === `${boardId}/var:score` && v.value === 0)));
  const set3 = await rowan.request("var", { id: boardId, name: "score", value: 3 });
  const setEph = await rowan.request("var", { id: boardId, name: "ephemeral", value: 42 });
  const wrenDelta3 = await until("Wren receives 3", () =>
    wren.playMsgs().find((m) => !m.full && m.values?.some((v: any) => v.addr === `${boardId}/var:score` && v.value === 3)),
  );
  const scoreItem = wrenDelta3.values.find((v: any) => v.addr === `${boardId}/var:score`);
  const noAuditOnWire = !("by" in scoreItem) && !("ts" in scoreItem);
  // Also exercise client/lib/play-values.js directly on the real WS frame.
  resetPlayValues();
  applyPlayMessage(wrenDelta3);
  const clientStoreOk = hasPlayValue(`${boardId}/var:score`) && getPlayValue(`${boardId}/var:score`) === 3;

  check(
    "1. Rowan makes scoreboard var:score (no defaults materialized), sets 0 then 3 -> Wren receives 3 live over WS (no by/ts on wire)",
    mkBoard.ok && noMaterializedDefaults && set0.ok && set3.ok && set3.changed === true && setEph.ok && scoreItem?.value === 3 && noAuditOnWire && clientStoreOk,
    { storedScoreDef, set0, set3, scoreItem, clientStoreOk },
  );

  // ---- 2. Moss joins afterwards and sees 3 on join (full: true). ----
  const moss = await connectClient(srv1.port, "Moss"); openClients.push(moss);
  const mossInit = moss.playMsgs().find((m) => m.full === true);
  const mossHas3 = mossInit?.values?.some((v: any) => v.addr === `${boardId}/var:score` && v.value === 3);
  const mossHasEph = mossInit?.values?.some((v: any) => v.addr === `${boardId}/var:ephemeral` && v.value === 42);
  check(
    "2. Moss joins afterwards and receives 3 in full:true play snapshot",
    !!mossInit && mossHas3 && mossHasEph,
    { mossInit },
  );

  // ---- 4. Wren may not change it (read-only-var) and is told why. Rowan may. ----
  const wrenWrite = await wren.request("var", { id: boardId, name: "score", value: 99 });
  const rowanWrite = await rowan.request("var", { id: boardId, name: "score", value: 5 });
  const rowanBack = await rowan.request("var", { id: boardId, name: "score", value: 3 });
  check(
    "4. Wren is refused read-only-var with a clear reason; Rowan (editor) may write changedBy:'rules' var",
    !wrenWrite.ok && wrenWrite.refused?.code === "read-only-var" && typeof wrenWrite.refused?.reason === "string" && wrenWrite.refused.reason.length > 10 && rowanWrite.ok && rowanWrite.value === 5 && rowanBack.ok && rowanBack.value === 3,
    { wrenWrite, rowanWrite, rowanBack },
  );

  // ---- 5. per:"person", seenBy:"self" reaches Wren and nobody else by ANY road. ----
  const mkVault = await rowan.request("create", {
    components: {
      label: "Vault",
      "var:secret": { type: "text", per: "person", seenBy: "self", keep: "world", changedBy: "basic" },
    },
  });
  const vaultId = mkVault.refs?.[0]?.id as string;
  const SECRET = "wren-only-secret-99";
  const rowanPlayCountBefore = rowan.playMsgs().length;
  const mossPlayCountBefore = moss.playMsgs().length;

  const wrenSetSecret = await wren.request("var", { id: vaultId, name: "secret", value: SECRET });
  const wrenGotSecret = await until("Wren receives own secret", () =>
    wren.playMsgs().find((m) => !m.full && m.values?.some((v: any) => v.addr === `${vaultId}/var:secret` && v.actor === wren.id && v.value === SECRET)),
  );
  // Give a brief window for any erroneous broadcast to arrive on Rowan/Moss.
  await pause("window for any erroneous broadcast to arrive on Rowan/Moss", 100);
  const rowanGotLiveLeak = rowan.playMsgs().slice(rowanPlayCountBefore).some((m) => JSON.stringify(m).includes(SECRET));
  const mossGotLiveLeak = moss.playMsgs().slice(mossPlayCountBefore).some((m) => JSON.stringify(m).includes(SECRET));

  const rowanLook = await rowan.request("look", {});
  const mossLook = await moss.request("look", {});
  const rowanInspectVault = await rowan.request("inspect", { id: vaultId });
  const mossForWrenRefusal = await moss.request("var", { id: vaultId, name: "secret", for: wren.id, value: "overwrite" });
  // Rowan (owner) writes for Wren: reply MUST omit `changed` and `value` because Rowan may not read Wren's `seenBy: "self"` value!
  const rowanWriteForWren = await rowan.request("var", { id: vaultId, name: "secret", for: wren.id, value: SECRET });
  const replyOmitsChanged = rowanWriteForWren.ok && !("changed" in rowanWriteForWren) && !("value" in rowanWriteForWren);

  const noLeakRoads =
    !rowanGotLiveLeak &&
    !mossGotLiveLeak &&
    !JSON.stringify(rowanLook).includes(SECRET) &&
    !JSON.stringify(mossLook).includes(SECRET) &&
    !JSON.stringify(rowanInspectVault).includes(SECRET) &&
    !JSON.stringify(mossForWrenRefusal).includes(SECRET);

  check(
    "5. per:'person', seenBy:'self' reaches Wren and nobody else by live update, look, inspect, refusal, or reply",
    mkVault.ok && wrenSetSecret.ok && !!wrenGotSecret && noLeakRoads && replyOmitsChanged,
    { wrenSetSecret, rowanGotLiveLeak, mossGotLiveLeak, rowanInspectPlay: rowanInspectVault.play, rowanWriteForWren },
  );

  // ---- 6. Machine made of parts, copied twice: each copy has its own independent value; delete clears ref start. ----
  const mkMachine = await rowan.request("batch", {
    requests: [
      { verb: "create", args: { id: "$root", components: { label: "Machine", "object-root": {}, "var:count": { type: "int", changedBy: "basic", start: 0 }, "var:parts": { type: "list", of: "ref", start: ["$lever"] } } } },
      { verb: "create", args: { id: "$lever", part: true, components: { label: "Lever", parent: { to: "$root" } } } },
    ],
  });
  const m0Root = mkMachine.ids?.["$root"] as string;
  const m0Lever = mkMachine.ids?.["$lever"] as string;
  const cp1 = await rowan.request("create", { from: m0Root });
  const cp2 = await rowan.request("create", { from: m0Root });
  const m1Root = cp1.refs?.[0]?.id as string;
  const m2Root = cp2.refs?.[0]?.id as string;
  const m1Insp = await rowan.request("inspect", { id: m1Root });
  const m2Insp = await rowan.request("inspect", { id: m2Root });
  const m1Lever = m1Insp.children?.[0] as string;
  const m2Lever = m2Insp.children?.[0] as string;

  // Write via each copy's child lever: resolves to that copy's object-root and reports foundOn!
  const w1 = await wren.request("var", { id: m1Lever, name: "count", value: 7 });
  const w2 = await wren.request("var", { id: m2Lever, name: "count", value: 11 });
  const w0 = await wren.request("var", { id: m0Lever, name: "count", value: 1 });
  const m1After = await rowan.request("inspect", { id: m1Root });
  const m2After = await rowan.request("inspect", { id: m2Root });
  const m0After = await rowan.request("inspect", { id: m0Root });

  // Deleting m0Lever clears it out of m0Root's var:parts.start
  const delLever = await rowan.request("delete", { id: m0Lever });
  const m0AfterDel = await rowan.request("inspect", { id: m0Root });
  const startCleared = Array.isArray(m0AfterDel.components?.["var:parts"]?.start) && m0AfterDel.components["var:parts"].start.length === 0;

  check(
    "6. Machine made of parts copied twice: each copy has its own value (foundOn reported) and deleting a part clears var.start",
    mkMachine.ok && cp1.ok && cp2.ok &&
    w1.ok && w1.foundOn === m1Root && w2.ok && w2.foundOn === m2Root && w0.ok && w0.foundOn === m0Root &&
    m1After.play?.[`${m1Root}/var:count`] === 7 &&
    m2After.play?.[`${m2Root}/var:count`] === 11 &&
    m0After.play?.[`${m0Root}/var:count`] === 1 &&
    delLever.ok && startCleared,
    { w1, w2, w0, m1Play: m1After.play, m2Play: m2After.play, m0Parts: m0AfterDel.components?.["var:parts"] },
  );

  // ---- 7. Refusals, unsupported forms, bounds, maxLen UTF-8 bytes, def-change reset, rate limit ----
  const mkCheck = await rowan.request("create", {
    components: {
      label: "Guard",
      "var:hidden": { type: "int", seenBy: "nobody", changedBy: "basic" },
      "var:bounded": { type: "int", min: 0, max: 10, start: 5, changedBy: "basic" },
      "var:short": { type: "text", maxLen: 4, changedBy: "basic" },
    },
  });
  const guardId = mkCheck.refs?.[0]?.id as string;

  const badForRights = await moss.request("var", { id: vaultId, name: "secret", for: wren.id, value: "nope" });
  const badForGhost = await rowan.request("var", { id: vaultId, name: "secret", for: "u-aaaaaaaaaaaaaaaaaaaa", value: "ghost" });
  const nobodyStart = await rowan.request("set", { id: guardId, component: "var:bad-nobody", value: { type: "int", seenBy: "nobody", start: 1 } });
  const nobodyWrite = await wren.request("var", { id: guardId, name: "hidden", value: 123 });
  const nobodyInspect = await rowan.request("inspect", { id: guardId });
  const wrongType = await wren.request("var", { id: guardId, name: "bounded", value: "not-int" });
  const outBounds = await wren.request("var", { id: guardId, name: "bounded", value: 99 });
  const badVec3 = await rowan.request("set", { id: guardId, component: "var:u1", value: { type: "vec3" } });
  const badLocal = await rowan.request("set", { id: guardId, component: "var:u2", value: { type: "int", keep: "local" } });
  const badTeam = await rowan.request("set", { id: guardId, component: "var:u3", value: { type: "int", seenBy: "team" } });
  const badHolder = await rowan.request("set", { id: guardId, component: "var:u4", value: { type: "int", changedBy: "holder" } });
  const badSaveKey = await rowan.request("set", { id: guardId, component: "var:u5", value: { type: "int", saveKey: "purse" } });
  const badStart = await rowan.request("set", { id: guardId, component: "var:u6", value: { type: "int", min: 0, max: 5, start: 10 } });

  // maxLen UTF-8 byte consistency: "éé" is 4 UTF-8 bytes (accepted), "ééa" is 5 UTF-8 bytes (refused)
  const utf8Ok = await wren.request("var", { id: guardId, name: "short", value: "éé" });
  const utf8TooLong = await wren.request("var", { id: guardId, name: "short", value: "ééa" });

  // Tightening max below current live value resets it, and undoing restores the stashed value
  await wren.request("var", { id: guardId, name: "bounded", value: 8 });
  const tightenAct = await rowan.request("set", { id: guardId, component: "var:bounded", value: { type: "int", min: 0, max: 5, start: 2, changedBy: "basic" } });
  const guardAfterTighten = await rowan.request("inspect", { id: guardId });
  const resetAfterTighten = !(guardAfterTighten.play && `${guardId}/var:bounded` in guardAfterTighten.play);
  const undoTighten = await rowan.request("undo", { act: tightenAct.act });
  const guardAfterUndoTighten = await rowan.request("inspect", { id: guardId });
  const restoredAfterUndoTighten = guardAfterUndoTighten.play?.[`${guardId}/var:bounded`] === 8;

  // Deleting an entity and undoing restores its var values too
  const delGuard = await rowan.request("delete", { id: guardId });
  const undoDelGuard = await rowan.request("undo", { act: delGuard.act });
  const guardAfterUndoDel = await rowan.request("inspect", { id: guardId });
  const restoredAfterUndoDel = guardAfterUndoDel.play?.[`${guardId}/var:bounded`] === 8;

  // Type change + undo restores score; changing seenBy:'self' -> 'everyone' (+ extra edit) NEVER leaks stashed secret
  const changeType = await rowan.request("set", { id: guardId, component: "var:bounded", value: { type: "number", min: 0, max: 10, start: 5, changedBy: "basic" } });
  const undoType = await rowan.request("undo", { act: changeType.act });
  const guardAfterUndoType = await rowan.request("inspect", { id: guardId });
  const restoredAfterUndoType = guardAfterUndoType.play?.[`${guardId}/var:bounded`] === 8;

  const mkSec = await rowan.request("create", {
    components: { label: "Diary", "var:note": { type: "text", per: "person", seenBy: "self", changedBy: "basic" } },
  });
  const secId = mkSec.refs?.[0]?.id as string;
  const DIARY_SECRET = "my-private-diary-entry-77";
  await rowan.request("var", { id: secId, name: "note", value: DIARY_SECRET });
  await rowan.request("set", { id: secId, component: "var:note", value: { type: "text", per: "person", seenBy: "everyone", changedBy: "basic" } });
  await rowan.request("set", { id: secId, component: "var:note", value: { type: "text", per: "person", seenBy: "everyone", changedBy: "basic", maxLen: 500 } });
  const secAfterWiden = await rowan.request("inspect", { id: secId });
  const secretNotLeakedOnWiden = !JSON.stringify(secAfterWiden).includes(DIARY_SECRET) && !JSON.stringify(wren.playMsgs()).includes(DIARY_SECRET);

  // Aligned limits: ±1e9 numbers, 32 choice options, no '_' in name refusal, 16 KB MAX_ENTRY_BYTES
  const mkLimits = await rowan.request("create", {
    components: {
      label: "Limits",
      "var:num": { type: "number", changedBy: "basic" },
      "var:biglist": { type: "list", of: "text", changedBy: "basic" },
    },
  });
  const limitsId = mkLimits.refs?.[0]?.id as string;
  const bigNumRefused = await wren.request("var", { id: limitsId, name: "num", value: 5e12 });
  const tooManyChoices = await rowan.request("set", { id: limitsId, component: "var:ch", value: { type: "choice", options: Array.from({ length: 33 }, (_, i) => `o${i}`) } });
  const badUnderscore = await rowan.request("set", { id: limitsId, component: "var:bad_name", value: { type: "int" } });
  const hugeList = await wren.request("var", { id: limitsId, name: "biglist", value: Array.from({ length: 25 }, () => "x".repeat(900)) });

  // Rate limit: > 20 writes/s on same (person, thing, name) -> refused `rate`
  let rateRefused: any = null;
  for (let i = 0; i < 25; i++) {
    const r = await wren.request("var", { id: guardId, name: "bounded", value: i % 5 });
    if (!r.ok) { rateRefused = r; break; }
  }

  // Formatting checks: live sign interpolation + AI saidValue quoting & defaults
  const signRendered = formatSignText(
    "Score: {{score}} ({{champ}}, {{mode}}) {{missing}}",
    (n: string) => n === "score" ? { def: readVarDef({ type: "int" }), value: 7 }
      : n === "champ" ? { def: readVarDef({ type: "person" }), value: wren.id }
      : n === "mode" ? { def: readVarDef({ type: "choice", options: ["fast", "slow"] }), value: "fast" }
      : null,
    (id: string) => id === wren.id ? "Wren" : null,
  );
  const saidChoice = saidValue(readVarDef({ type: "choice", options: ["red", "blue"] }), "red");
  const saidPerson = saidValue(readVarDef({ type: "person" }), wren.id, (id: string) => id === wren.id ? "Wren" : null);
  const defaultZero = readVarDef({ type: "int" })?.start === 0;

  check(
    "7. Refusals: unauthorized for, unknown for, seenBy:nobody hides changed/value/inspect, wrong type/bounds, unsupported forms, UTF-8 maxLen, def-change reset, 20/s rate limit",
    mkCheck.ok &&
    badForRights.refused?.code === "rights" &&
    badForGhost.refused?.code === "not-here" &&
    nobodyStart.refused?.code === "conflict" &&
    nobodyWrite.ok && !("changed" in nobodyWrite) && !("value" in nobodyWrite) &&
    !(nobodyInspect.play && `${guardId}/var:hidden` in nobodyInspect.play) &&
    wrongType.refused?.code === "shape" &&
    outBounds.refused?.code === "bounds" &&
    !badVec3.ok && !badLocal.ok && !badTeam.ok && !badHolder.ok && !badSaveKey.ok && !badStart.ok &&
    utf8Ok.ok && utf8TooLong.refused?.code === "bounds" &&
    resetAfterTighten &&
    rateRefused?.refused?.code === "rate",
    {
      badForRights: badForRights.refused?.code,
      badForGhost: badForGhost.refused?.code,
      nobodyStart: nobodyStart.refused?.code,
      nobodyWrite,
      wrongType: wrongType.refused?.code,
      outBounds: outBounds.refused?.code,
      unsupported: [badVec3.ok, badLocal.ok, badTeam.ok, badHolder.ok, badSaveKey.ok, badStart.ok],
      utf8: [utf8Ok.ok, utf8TooLong.refused?.code],
      resetAfterTighten,
      rateRefused: rateRefused?.refused?.code,
    },
  );
  check(
    "8. Undo restores stashed scores (tighten + delete + type), secret never leaks on seenBy widen, aligned limits (±1e9, 32 options, 16KB list), and sign/AI formatting",
    undoTighten.ok && restoredAfterUndoTighten &&
    delGuard.ok && undoDelGuard.ok && restoredAfterUndoDel &&
    changeType.ok && undoType.ok && restoredAfterUndoType &&
    mkSec.ok && secretNotLeakedOnWiden &&
    mkLimits.ok && bigNumRefused.refused?.code === "bounds" && tooManyChoices.refused?.code === "shape" &&
    !badUnderscore.ok && !String(badUnderscore.refused?.reason ?? "").includes("or _") &&
    hugeList.refused?.code === "bounds" &&
    signRendered === "Score: 7 (Wren, fast) {{missing}}" &&
    saidChoice === "«red»" && saidPerson === "«Wren»" && defaultZero,
    {
      undo: { undoTighten: undoTighten.ok, restoredAfterUndoTighten, delGuard: delGuard.ok, undoDelGuard: undoDelGuard.ok, restoredAfterUndoDel, restoredAfterUndoType, secretNotLeakedOnWiden },
      limits: { mkLimits: mkLimits.ok, bigNum: bigNumRefused.refused?.code, tooManyChoices: tooManyChoices.refused?.code, badUnderscore: badUnderscore.refused?.reason, hugeList: hugeList.refused?.code },
      fmt: { signRendered, saidChoice, saidPerson, defaultZero },
    },
  );

  // Check batched disk flush & 0600 permissions before restart
  const playFile = join(WORLDS_DIR, WORLD, "play.json");
  const wrenPlayerFile = join(WORLDS_DIR, WORLD, "players", `${wren.id}.json`);
  const filesOnDisk = await until("batched play files flushed to disk", () => existsSync(playFile) && existsSync(wrenPlayerFile), { ms: 4000 });
  const modesOk = filesOnDisk && (process.platform === "win32" || ((statSync(playFile).mode & 0o777) === 0o600 && (statSync(wrenPlayerFile).mode & 0o777) === 0o600));

  // ---- 3. Server restarts: score is still 3, ephemeral is gone, Wren's secret is still Wren-only ----
  for (const c of openClients.splice(0)) c.close();
  await srv1.close();
  srv1 = null;

  srv2 = await startServer(baseEnv, SCRATCH, { from: 9740, tag: "srv2", ms: 25_000 });
  if (srv2.dead) throw new Error("server #2 failed to start");

  const moss2 = await connectClient(srv2.port, "Moss"); openClients.push(moss2);
  const wren2 = await connectClient(srv2.port, "Wren"); openClients.push(wren2);
  const moss2Init = moss2.playMsgs().find((m) => m.full === true);
  const wren2Init = wren2.playMsgs().find((m) => m.full === true);

  const persistedScore = moss2Init?.values?.some((v: any) => v.addr === `${boardId}/var:score` && v.value === 3);
  const ephemeralGone = !moss2Init?.values?.some((v: any) => v.addr === `${boardId}/var:ephemeral`);
  const wrenHasPersistedSecret = wren2Init?.values?.some((v: any) => v.addr === `${vaultId}/var:secret` && v.actor === wren2.id && v.value === SECRET);
  const mossNoSecretAfterRestart = !JSON.stringify(moss2Init).includes(SECRET);

  check(
    "3. Server restarts: keep:'world' score is still 3 (0600 on disk), keep:'live' is gone, and Wren's self secret persists only for Wren",
    filesOnDisk && modesOk && persistedScore && ephemeralGone && wrenHasPersistedSecret && mossNoSecretAfterRestart,
    { filesOnDisk, modesOk, moss2Init, wren2Init },
  );

  // ---- 9. a persisted variable write is on disk before a hard crash, and says neither who changed it nor when ----
  for (const c of openClients.splice(0)) c.close();
  await srv2.close(); srv2 = await startServer(baseEnv, SCRATCH, { from: 9750, tag: "srv3", ms: 25_000 }); if (srv2.dead) throw new Error("server #3 failed to start");
  const rowan3 = await connectClient(srv2.port, "Rowan"); openClients.push(rowan3);
  const gate = (await rowan3.request("create", { at: [20, 1, 0], components: { label: "turnstile", "var:walked": { type: "int", keep: "world", changedBy: "basic" } } })).refs[0].id;
  const wren3 = await connectClient(srv2.port, "Wren"); openClients.push(wren3);
  const setWalked = await wren3.request("var", { id: gate, name: "walked", value: 1 });
  const counted = await until("the turnstile count broadcasts", () => rowan3.playMsgs().some((m) => m.values?.some((v: any) => v.addr === `${gate}/var:walked` && v.value === 1)), { ms: 5000 });
  const flushedOnDisk = await until("batched play.json flush lands", () => {
    try { return JSON.parse(readFileSync(playFile, "utf8"))?.values?.[`${gate}/var:walked`]?.value === 1; } catch { return false; }
  }, { ms: 4000 });
  for (const c of openClients.splice(0)) c.close(); srv2.proc.kill("SIGKILL"); await srv2.proc.exited; const onDisk = JSON.parse(readFileSync(playFile, "utf8")); await srv2.close();
  srv2 = await startServer(baseEnv, SCRATCH, { from: 9760, tag: "srv4", ms: 25_000 }); if (srv2.dead) throw new Error("server #4 failed to start");
  const moss4 = await connectClient(srv2.port, "Moss"); openClients.push(moss4); const after = moss4.playMsgs().find((m) => m.full === true)?.values?.find((v: any) => v.addr === `${gate}/var:walked`);
  check("9. a persisted counter survives a hard kill after the 1s batch flush", setWalked.ok && counted && flushedOnDisk && after?.value === 1, { setWalked, counted, flushedOnDisk, after, onDisk });
  check("10. what everybody shares is kept without who changed it last, when, or seenBy", Object.keys(onDisk.values).length > 1 && !JSON.stringify(onDisk).includes(wren.id) && Object.values<any>(onDisk.values).every((x) => !("by" in x) && !("ts" in x) && !("seenBy" in x)), onDisk);

  // ---- 11. Shutdown mid-flush saves all pending + in-flight scopes; retired world never writes stale file ----
  const shutDir = join(SCRATCH, "mid-shutdown");
  const pvShut = new PlayValues(shutDir);
  const shutActors = Array.from({ length: 16 }, (_, i) => `u-${"a".repeat(18)}${String(i).padStart(2, "0")}`);
  for (let i = 0; i < shutActors.length; i++) {
    pvShut.store.set("@world/var:pts", i + 1, { actor: shutActors[i], keep: "world", seenBy: "self", silent: true });
    pvShut.markDirty("world", shutActors[i]);
  }
  const shutAsync = pvShut.flushAsync();
  pvShut.flush();
  await shutAsync;
  const shutSaved = shutActors.every((a, i) => {
    try { return JSON.parse(readFileSync(join(shutDir, "players", `${a}.json`), "utf8"))?.values?.["@world/var:pts"]?.value === i + 1; } catch { return false; }
  });
  check("11. shutdown flush mid-async-write saves every pending and in-flight player file", shutSaved, { count: shutActors.length });

  const retDir = join(SCRATCH, "retired-world");
  const pvRet = new PlayValues(retDir);
  pvRet.store.set("@world/var:score", 99, { actor: null, keep: "world", seenBy: "everyone", silent: true });
  pvRet.markDirty("world", null);
  const retAsync = pvRet.flushAsync();
  pvRet.close();
  await retAsync;
  check("12. retired world (close() mid-flush) does not write stale play.json", !existsSync(join(retDir, "play.json")));
} finally {
  for (const c of openClients) c.close();
  if (srv1) await srv1.close();
  if (srv2) await srv2.close();
  if (!process.env.PROTOCOL_KEEP) {
    try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 3 }); } catch { }
  }
}

S.done();

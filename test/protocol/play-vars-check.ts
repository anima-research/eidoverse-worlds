// test/protocol/play-vars-check.ts — end-to-end real-server test for the play overlay and var:<name>.
// Boots a real server/server.ts with real WebSocket clients and a real WorldAgent to verify live pushes,
// join snapshots, live signs & AI look, per-person privacy, copy/ref/role-carry semantics, mute/bounds/rate refusals,
// undo-only stashing, 1s batched persistence (restart, hard kill, resetWorld, mid-flush shutdown, retire).
//   bun test/protocol/play-vars-check.ts
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer, createTestWorlds, requester, ROOT } from "../harness/harness.ts";
import { until } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import { applyPlayMessage, getPlayValue, hasPlayValue, resetPlayValues } from "../../client/lib/play-values.js";
import { PlayValues } from "../../server/play-values.ts";
import { openLive } from "../../server/live-host.ts";
import { WorldAgent } from "../../mcpl/agent.ts";
import { forkCopy } from "../../shared/protocol/authority.js";

const S = suite("play-vars");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const SCRATCH = mkdtempSync(join(process.env.PROTOCOL_SCRATCH || tmpdir(), "ew-play-vars-"));
const WORLDS_DIR = join(SCRATCH, "worlds");
const TOKENS_PATH = join(SCRATCH, "tokens.json");
const WORLD = "arena";

const PEOPLE = ["rowan", "wren", "moss", "agent"] as const;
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
  id: string;
  name: string;
  request: (verb: string, args?: any) => Promise<any>;
  playMsgs: () => any[];
  close: () => void;
};

async function connectClient(port: number, name: string, guest = false): Promise<ClientConn> {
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
    ...(guest ? {} : { agentToken: `tok-${name}` }),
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

let srv1: any = null;
let srv2: any = null;
const openClients: ClientConn[] = [];

try {
  srv1 = await startServer(baseEnv, SCRATCH, { from: 9730, tag: "srv1", ms: 25_000 });
  if (srv1.dead) throw new Error("server #1 failed to start");

  const rowan = await connectClient(srv1.port, "rowan"); openClients.push(rowan);
  await rowan.request("set", { id: "@world", component: "default-role", value: { role: "basic" } });
  const wren = await connectClient(srv1.port, "wren"); openClients.push(wren);

  // ---- 1. Live push, late-joiner snapshot, and real WorldAgent look() with live {{var}} sign ----
  const mkBoard = await rowan.request("create", {
    components: {
      label: "Scoreboard",
      text: { text: "Score: {{score}} ({{mode}}, {{champ}})" },
      "var:score": { type: "int", keep: "world", changedBy: "basic" },
      "var:mode": { type: "choice", options: ["fast", "slow"], changedBy: "basic" },
      "var:champ": { type: "person", changedBy: "basic" },
      "var:ephemeral": { type: "int", keep: "live", changedBy: "basic" },
    },
  });
  const boardId = mkBoard.refs?.[0]?.id as string;
  const boardInsp0 = await rowan.request("inspect", { id: boardId });
  const storedScoreDef = boardInsp0.components?.["var:score"];
  const noDefaultsMaterialized =
    storedScoreDef &&
    !("per" in storedScoreDef) && !("seenBy" in storedScoreDef) && !("start" in storedScoreDef);

  const setZero = await rowan.request("var", { id: boardId, name: "score", value: 0 });
  const setThree = await rowan.request("var", { id: boardId, name: "score", value: 3 });
  await rowan.request("var", { id: boardId, name: "mode", value: "fast" });
  await rowan.request("var", { id: boardId, name: "champ", value: wren.id });
  await rowan.request("var", { id: boardId, name: "ephemeral", value: 99 });

  const wrenGot3 = await until("Wren receives score 3", () =>
    wren.playMsgs().some((m) => !m.full && m.values?.some((v: any) => v.addr === `${boardId}/var:score` && v.value === 3)),
    { ms: 5000 },
  );
  const wireHasNoByTs = wren.playMsgs().every((m) =>
    (m.values ?? []).every((v: any) => !("by" in v) && !("ts" in v) && !("seenBy" in v) && !("keep" in v)),
  );

  resetPlayValues();
  for (const m of wren.playMsgs()) applyPlayMessage(m);
  const clientCacheHas3 = hasPlayValue(`${boardId}/var:score`) && getPlayValue(`${boardId}/var:score`) === 3;

  const moss = await connectClient(srv1.port, "moss"); openClients.push(moss);
  const mossInit = moss.playMsgs().find((m) => m.full === true);
  const mossGot3OnJoin = mossInit?.values?.some((v: any) => v.addr === `${boardId}/var:score` && v.value === 3);

  // Real WorldAgent look() reads live var values (choice in «…», person as «wren») AND live {{var}} sign!
  const agent = new WorldAgent({ url: `ws://127.0.0.1:${srv1.port}/ws`, world: WORLD, name: "agent", agentToken: "tok-agent" });
  await agent.connect();
  await until("agent received play snapshot", () => agent.getPlayValue(`${boardId}/var:score`) === 3, { ms: 5000 });
  const agentLook = agent.look();
  agent.close();

  check(
    "1. Live push (no materialized defaults, no by/ts), late-joiner snapshot, and real AI look() with live {{var}} sign",
    mkBoard.ok && noDefaultsMaterialized && setZero.ok && setThree.ok &&
    wrenGot3 && wireHasNoByTs && clientCacheHas3 && mossGot3OnJoin &&
    agentLook.includes("Score: 3 (fast, wren)") &&
    agentLook.includes("score=3") && agentLook.includes("mode=«fast»") && agentLook.includes("champ=«wren»"),
    { noDefaultsMaterialized, wrenGot3, clientCacheHas3, mossGot3OnJoin, agentLook: agentLook.slice(0, 600) },
  );

  // ---- 2. per:'person', seenBy:'self' privacy across wire, look, inspect, refusal, and reply ----
  const mkVault = await rowan.request("create", {
    components: {
      label: "Vault",
      "var:secret": { type: "text", keep: "world", per: "person", seenBy: "self", changedBy: "basic" },
    },
  });
  const vaultId = mkVault.refs?.[0]?.id as string;
  const SECRET = "wren-private-code-9981";
  const wrenSetSecret = await wren.request("var", { id: vaultId, name: "secret", value: SECRET });
  const wrenSawOwn = await until("Wren receives own secret", () =>
    wren.playMsgs().some((m) => m.values?.some((v: any) => v.addr === `${vaultId}/var:secret` && v.actor === wren.id && v.value === SECRET)),
    { ms: 5000 },
  );
  const mossSawSecret = moss.playMsgs().some((m) => JSON.stringify(m).includes(SECRET));
  const rowanSawSecret = rowan.playMsgs().some((m) => JSON.stringify(m).includes(SECRET));
  const rowanInspectVault = await rowan.request("inspect", { id: vaultId });
  const mossLookVault = await moss.request("look", {});
  const badSecretType = await moss.request("var", { id: vaultId, name: "secret", value: 12345 });

  check(
    "2. per:'person', seenBy:'self' reaches Wren and nobody else by live update, look, inspect, or refusal",
    mkVault.ok && wrenSetSecret.ok && wrenSawOwn && !mossSawSecret && !rowanSawSecret &&
    !JSON.stringify(rowanInspectVault).includes(SECRET) &&
    !JSON.stringify(mossLookVault).includes(SECRET) &&
    !JSON.stringify(badSecretType).includes(SECRET),
    { wrenSawOwn, mossSawSecret, rowanSawSecret },
  );

  // ---- 3. Copy independence (foundOn), deleted-ref pruning (start + live list<ref>), and fork-copy with removed role ----
  const mkMachine = await rowan.request("batch", {
    requests: [
      { verb: "create", args: { id: "$root", components: {
        label: "Machine", "object-root": {},
        "var:count": { type: "int", changedBy: "basic", start: 0 },
        "var:parts": { type: "list", of: "ref", keep: "world", changedBy: "basic", start: ["$lever"] },
      } } },
      { verb: "create", args: { id: "$lever", part: true, components: { label: "Lever", parent: { to: "$root" } } } },
    ],
  });
  const m0Root = mkMachine.ids?.["$root"] as string;
  const m0Lever = mkMachine.ids?.["$lever"] as string;
  const keepProp = (await rowan.request("create", { components: { label: "KeepProp" } })).refs?.[0]?.id as string;
  await rowan.request("var", { id: m0Root, name: "parts", value: [m0Lever, keepProp] });

  const cp1 = await rowan.request("create", { from: m0Root });
  const cp2 = await rowan.request("create", { from: m0Root });
  const m1Root = cp1.refs?.find((r: any) => cp1.after?.[r.id]?.["object-root"])?.id as string;
  const m2Root = cp2.refs?.find((r: any) => cp2.after?.[r.id]?.["object-root"])?.id as string;
  const m1Lever = (await rowan.request("inspect", { id: m1Root })).children?.[0] as string;
  const m2Lever = (await rowan.request("inspect", { id: m2Root })).children?.[0] as string;

  const w1 = await wren.request("var", { id: m1Lever, name: "count", value: 7 });
  const w2 = await wren.request("var", { id: m2Lever, name: "count", value: 11 });
  const w0 = await wren.request("var", { id: m0Lever, name: "count", value: 1 });
  const m1After = await rowan.request("inspect", { id: m1Root });
  const m2After = await rowan.request("inspect", { id: m2Root });

  // Deleting m0Lever clears it from var:parts.start AND prunes only m0Lever from live var:parts (keepProp survives!)
  const delLever = await rowan.request("delete", { id: m0Lever });
  const m0AfterDel = await rowan.request("inspect", { id: m0Root });
  const startCleared = Array.isArray(m0AfterDel.components?.["var:parts"]?.start) && m0AfterDel.components["var:parts"].start.length === 0;
  const liveListPruned = JSON.stringify(m0AfterDel.play?.[`${m0Root}/var:parts`]) === JSON.stringify([keepProp]);

  // Fork-copying a world carrying a var whose role was removed still succeeds (carry: true skips role check)
  createTestWorlds(WORLDS_DIR, ["fork-test"], "agent:token:rowan");
  const fw = openLive(join(WORLDS_DIR, "fork-test"), "fork-test");
  const forkCopyRes = forkCopy(fw, rowan.id, {
    requests: [
      { verb: "create", args: { id: "board-old", components: { label: "OldBoard", "var:vip-score": { type: "int", seenBy: "removed-role", changedBy: "removed-role" } } } },
    ],
  });

  check(
    "3. Copy independence (foundOn), fork-copy with removed role, and deleting a part prunes var.start + live list<ref>",
    mkMachine.ok && cp1.ok && cp2.ok && forkCopyRes.ok &&
    w1.ok && w1.foundOn === m1Root && w2.ok && w2.foundOn === m2Root && w0.ok && w0.foundOn === m0Root &&
    m1After.play?.[`${m1Root}/var:count`] === 7 && m2After.play?.[`${m2Root}/var:count`] === 11 &&
    delLever.ok && startCleared && liveListPruned,
    { cp1: cp1.ok, cp2: cp2.ok, forkCopyRes, w1, w2, startCleared, liveListPruned, liveParts: m0AfterDel.play?.[`${m0Root}/var:parts`] },
  );

  // ---- 4. Refusals, mute gate, character maxLen, maxItems, 16KB list cap, safe ints, and rate limit ----
  const mkGuard = await rowan.request("create", {
    components: {
      label: "Guard",
      "var:ro": { type: "int", changedBy: "rules" },
      "var:hidden": { type: "int", seenBy: "nobody", changedBy: "basic" },
      "var:bounded": { type: "int", min: 0, max: 10, start: 5, changedBy: "basic" },
      "var:short": { type: "text", maxLen: 12, changedBy: "basic" },
      "var:bigtime": { type: "int", changedBy: "basic" },
      "var:items": { type: "list", of: "text", maxItems: 3, changedBy: "basic" },
      "var:biglist": { type: "list", of: "text", changedBy: "basic" },
    },
  });
  const guardId = mkGuard.refs?.[0]?.id as string;

  const wrenRo = await wren.request("var", { id: guardId, name: "ro", value: 1 });
  const rowanRo = await rowan.request("var", { id: guardId, name: "ro", value: 1 });
  const badForRights = await moss.request("var", { id: vaultId, name: "secret", for: wren.id, value: "nope" });
  const badForGhost = await rowan.request("var", { id: vaultId, name: "secret", for: "u-aaaaaaaaaaaaaaaaaaaa", value: "ghost" });
  const nobodyStart = await rowan.request("set", { id: guardId, component: "var:bad-nobody", value: { type: "int", seenBy: "nobody", start: 1 } });
  const nobodyWrite = await wren.request("var", { id: guardId, name: "hidden", value: 123 });
  const nobodyInspect = await rowan.request("inspect", { id: guardId });
  const wrongType = await wren.request("var", { id: guardId, name: "bounded", value: "not-int" });
  const outBounds = await wren.request("var", { id: guardId, name: "bounded", value: 99 });

  // Grapheme maxLen: 7 Japanese chars & 12 sunflowers (24 UTF-16 units) fit in maxLen: 12; 13 chars refused!
  const jpOk = await wren.request("var", { id: guardId, name: "short", value: "こんにちは世界" });
  const emojiOk = await wren.request("var", { id: guardId, name: "short", value: "🌻".repeat(12) });
  const jpTooLong = await wren.request("var", { id: guardId, name: "short", value: "あいうえおかきくけこさしす" });
  // Safe integers up to 2^53-1 (timestamps work!)
  const tsOk = await wren.request("var", { id: guardId, name: "bigtime", value: Date.now() });
  // maxItems + 16 KB MAX_ENTRY_BYTES
  const tooManyItems = await wren.request("var", { id: guardId, name: "items", value: ["a", "b", "c", "d"] });
  const hugeList = await wren.request("var", { id: guardId, name: "biglist", value: Array.from({ length: 25 }, () => "x".repeat(900)) });

  // Muted writer refused `muted` on public text & list<text>, still allowed on seenBy:'self'
  await rowan.request("mute", { who: wren.id, minutes: 5, channels: ["chat"], reason: "test" });
  const mutedText = await wren.request("var", { id: guardId, name: "short", value: "hi" });
  const mutedList = await wren.request("var", { id: guardId, name: "items", value: ["hi"] });
  const mutedSelfOk = await wren.request("var", { id: vaultId, name: "secret", value: SECRET });
  await rowan.request("unmute", { who: wren.id });

  // Rate limit: > 20 writes/s on same (person, thing, name) -> refused `rate`
  let rateRefused: any = null;
  for (let i = 0; i < 25; i++) {
    const r = await wren.request("var", { id: guardId, name: "bounded", value: i % 5 });
    if (!r.ok) { rateRefused = r; break; }
  }

  check(
    "4. Refusals: read-only-var, for-auth, seenBy:nobody, muted public text, char maxLen (JP), maxItems, 16KB list, timestamps, rate",
    mkGuard.ok &&
    wrenRo.refused?.code === "read-only-var" && rowanRo.ok &&
    badForRights.refused?.code === "rights" && badForGhost.refused?.code === "not-here" &&
    nobodyStart.refused?.code === "conflict" &&
    nobodyWrite.ok && !("changed" in nobodyWrite) && !("value" in nobodyWrite) &&
    !(nobodyInspect.play && `${guardId}/var:hidden` in nobodyInspect.play) &&
    wrongType.refused?.code === "shape" && outBounds.refused?.code === "bounds" &&
    jpOk.ok && emojiOk.ok && jpTooLong.refused?.code === "bounds" &&
    tsOk.ok && tooManyItems.refused?.code === "bounds" && hugeList.refused?.code === "bounds" &&
    mutedText.refused?.code === "muted" && mutedList.refused?.code === "muted" && mutedSelfOk.ok &&
    rateRefused?.refused?.code === "rate",
    {
      mkGuard: mkGuard.ok, wrenRo: wrenRo.refused?.code, rowanRo: rowanRo.ok,
      badForRights: badForRights.refused?.code, badForGhost: badForGhost.refused?.code,
      nobodyStart: nobodyStart.refused?.code, nobodyWrite,
      wrongType: wrongType.refused?.code, outBounds: outBounds.refused?.code,
      jp: [jpOk.ok, jpTooLong.refused?.code], tsOk: tsOk.ok,
      tooManyItems: tooManyItems.refused?.code, hugeList: hugeList.refused?.code,
      muted: [mutedText.refused?.code, mutedList.refused?.code, mutedSelfOk.ok],
      rateRefused: rateRefused?.refused?.code,
    },
  );

  // ---- 5. Undo-only stash: restores on undo (tighten/delete/type), NOT on delete+recreate, never leaks seenBy:'self' ----
  await rowan.request("var", { id: guardId, name: "bounded", value: 8 });
  const tightenAct = await rowan.request("set", { id: guardId, component: "var:bounded", value: { type: "int", min: 0, max: 5, start: 2, changedBy: "basic" } });
  const resetAfterTighten = !((await rowan.request("inspect", { id: guardId })).play?.[`${guardId}/var:bounded`] !== undefined);
  await rowan.request("undo", { act: tightenAct.act });
  const restoredTighten = (await rowan.request("inspect", { id: guardId })).play?.[`${guardId}/var:bounded`] === 8;

  const delGuard = await rowan.request("delete", { id: guardId });
  await rowan.request("undo", { act: delGuard.act });
  const restoredDel = (await rowan.request("inspect", { id: guardId })).play?.[`${guardId}/var:bounded`] === 8;

  const changeType = await rowan.request("set", { id: guardId, component: "var:bounded", value: { type: "number", min: 0, max: 10, start: 5, changedBy: "basic" } });
  await rowan.request("undo", { act: changeType.act });
  const restoredType = (await rowan.request("inspect", { id: guardId })).play?.[`${guardId}/var:bounded`] === 8;

  // Deliberately deleting a var and re-creating it clears the scoreboard (does NOT restore stashed value!)
  await rowan.request("delete", { id: guardId, component: "var:bounded" });
  await rowan.request("set", { id: guardId, component: "var:bounded", value: { type: "int", min: 0, max: 10, start: 5, changedBy: "basic" } });
  const clearedOnRecreate = (await rowan.request("inspect", { id: guardId })).play?.[`${guardId}/var:bounded`] === undefined;

  // Widening seenBy:'self' -> 'everyone' (+ extra edit) never leaks stashed secret
  const mkSec = await rowan.request("create", { components: { label: "Diary", "var:note": { type: "text", per: "person", seenBy: "self", changedBy: "basic" } } });
  const secId = mkSec.refs?.[0]?.id as string;
  const DIARY = "private-diary-entry-77";
  await rowan.request("var", { id: secId, name: "note", value: DIARY });
  await rowan.request("set", { id: secId, component: "var:note", value: { type: "text", per: "person", seenBy: "everyone", changedBy: "basic" } });
  await rowan.request("set", { id: secId, component: "var:note", value: { type: "text", per: "person", seenBy: "everyone", changedBy: "basic", maxLen: 500 } });
  const secretNotLeaked = !JSON.stringify(await rowan.request("inspect", { id: secId })).includes(DIARY) && !JSON.stringify(wren.playMsgs()).includes(DIARY);

  // Guest's value on a keep:'world' per:'person' var stays keep:'live' across delete+undo (never written to disk!)
  const mkGuestBox = await rowan.request("create", { components: { label: "GuestBox", "var:note": { type: "text", keep: "world", per: "person", changedBy: "basic" } } });
  const guestBoxId = mkGuestBox.refs?.[0]?.id as string;
  const guest = await connectClient(srv1.port, "guest-undo", true); openClients.push(guest);
  const guestWrite = await guest.request("var", { id: guestBoxId, name: "note", value: "ephemeral-guest-note" });
  const delGuestVar = await rowan.request("delete", { id: guestBoxId, component: "var:note" });
  await rowan.request("undo", { act: delGuestVar.act });
  // Several files are written at once, so Rowan saves twice after the undo: her second save only starts when the batch
  // that would have held the guest's value is finished.
  const rowanFile = join(WORLDS_DIR, WORLD, "players", `${rowan.id}.json`);
  for (const text of ["after-undo-one", "after-undo-two"]) {
    await rowan.request("var", { id: guestBoxId, name: "note", value: text });
    await until(`Rowan's "${text}" is saved`, () => existsSync(rowanFile) && readFileSync(rowanFile, "utf8").includes(text), { ms: 8000 });
  }
  const guestSaved = existsSync(join(WORLDS_DIR, WORLD, "players", `${guest.id}.json`));
  await guest.request("leave", {});
  guest.close();

  check(
    "5. Undo-only stash: restores on undo (tighten/delete/type), clears on delete+recreate, never leaks seenBy:'self' or writes guest to disk",
    resetAfterTighten && restoredTighten && restoredDel && restoredType && clearedOnRecreate && secretNotLeaked && guestWrite.ok && !guestSaved,
    { resetAfterTighten, restoredTighten, restoredDel, restoredType, clearedOnRecreate, secretNotLeaked, guestWrite: guestWrite.ok, guestSaved },
  );

  // ---- 6. Persistence across restart, hard kill, resetWorld archive, and clean 0600 disk format ----
  const playFile = join(WORLDS_DIR, WORLD, "play.json");
  const wrenPlayerFile = join(WORLDS_DIR, WORLD, "players", `${wren.id}.json`);
  const filesOnDisk = await until("batched play files flushed to disk", () => {
    if (!existsSync(playFile) || !existsSync(wrenPlayerFile)) return false;
    try { return JSON.stringify(JSON.parse(readFileSync(playFile, "utf8"))?.values?.[`${m0Root}/var:parts`]?.value) === JSON.stringify([keepProp]); } catch { return false; }
  }, { ms: 4000 });
  const modesOk = filesOnDisk && (process.platform === "win32" || ((statSync(playFile).mode & 0o777) === 0o600 && (statSync(wrenPlayerFile).mode & 0o777) === 0o600));
  const diskBefore = filesOnDisk ? JSON.parse(readFileSync(playFile, "utf8")) : { values: {} };
  const diskClean = Object.keys(diskBefore.values).length > 1 && !JSON.stringify(diskBefore).includes(wren.id) &&
    Object.values<any>(diskBefore.values).every((x) => !("by" in x) && !("ts" in x) && !("seenBy" in x));

  for (const c of openClients.splice(0)) c.close();
  await srv1.close(); srv1 = null;

  srv2 = await startServer(baseEnv, SCRATCH, { from: 9740, tag: "srv2", ms: 25_000 });
  if (srv2.dead) throw new Error("server #2 failed to start");
  const moss2 = await connectClient(srv2.port, "moss"); openClients.push(moss2);
  const wren2 = await connectClient(srv2.port, "wren"); openClients.push(wren2);
  const rowan2 = await connectClient(srv2.port, "rowan"); openClients.push(rowan2);
  const moss2Init = moss2.playMsgs().find((m) => m.full === true);
  const wren2Init = wren2.playMsgs().find((m) => m.full === true);

  const persistedScore = moss2Init?.values?.some((v: any) => v.addr === `${boardId}/var:score` && v.value === 3);
  const persistedPrunedList = moss2Init?.values?.some((v: any) => v.addr === `${m0Root}/var:parts` && JSON.stringify(v.value) === JSON.stringify([keepProp]));
  const ephemeralGone = !moss2Init?.values?.some((v: any) => v.addr === `${boardId}/var:ephemeral`);
  const wrenHasSecret = wren2Init?.values?.some((v: any) => v.addr === `${vaultId}/var:secret` && v.actor === wren2.id && v.value === SECRET);
  const mossNoSecret = !JSON.stringify(moss2Init).includes(SECRET);

  // Hard kill after 1s batched flush
  const gate = (await rowan2.request("create", { at: [20, 1, 0], components: { label: "turnstile", "var:walked": { type: "int", keep: "world", changedBy: "basic" } } })).refs[0].id;
  await wren2.request("var", { id: gate, name: "walked", value: 1 });
  const flushedHard = await until("turnstile flushed before SIGKILL", () => {
    try { return JSON.parse(readFileSync(playFile, "utf8"))?.values?.[`${gate}/var:walked`]?.value === 1; } catch { return false; }
  }, { ms: 4000 });
  for (const c of openClients.splice(0)) c.close();
  srv2.proc.kill("SIGKILL"); await srv2.proc.exited; await srv2.close(); srv2 = null;

  srv2 = await startServer(baseEnv, SCRATCH, { from: 9750, tag: "srv3", ms: 25_000 });
  if (srv2.dead) throw new Error("server #3 failed to start");
  const moss3 = await connectClient(srv2.port, "moss"); openClients.push(moss3);
  const rowan3 = await connectClient(srv2.port, "rowan"); openClients.push(rowan3);
  const hardKillOk = moss3.playMsgs().find((m) => m.full === true)?.values?.some((v: any) => v.addr === `${gate}/var:walked` && v.value === 1);

  // world-reset archives play.json + players/ so old values do NOT survive reset + restart
  rowan3.ws.send(JSON.stringify({ type: "world-reset", name: WORLD }));
  const resetDone = await until("world-reset archived play files", () => !existsSync(playFile) && !existsSync(join(WORLDS_DIR, WORLD, "players")), { ms: 5000 });
  for (const c of openClients.splice(0)) c.close();
  await srv2.close(); srv2 = null;

  srv2 = await startServer(baseEnv, SCRATCH, { from: 9760, tag: "srv4", ms: 25_000 });
  if (srv2.dead) throw new Error("server #4 failed to start");
  const moss4 = await connectClient(srv2.port, "moss"); openClients.push(moss4);
  const resetCleanAfterRestart = (moss4.playMsgs().find((m) => m.full === true)?.values ?? []).length === 0;
  for (const c of openClients.splice(0)) c.close();
  await srv2.close(); srv2 = null;

  check(
    "6. Persistence: 0600 clean disk (no by/ts/seenBy), restart (score + pruned list + self secret), hard kill, and world-reset archives play files",
    filesOnDisk && modesOk && diskClean && persistedScore && persistedPrunedList && ephemeralGone && wrenHasSecret && mossNoSecret && flushedHard && hardKillOk && resetDone && resetCleanAfterRestart,
    { filesOnDisk, modesOk, diskClean, persistedScore, persistedPrunedList, ephemeralGone, wrenHasSecret, mossNoSecret, flushedHard, hardKillOk, resetDone, resetCleanAfterRestart },
  );

  // ---- 7. Shutdown mid-flush saves all pending + in-flight scopes; retired world never writes stale file ----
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

  const retDir = join(SCRATCH, "retired-world");
  const pvRet = new PlayValues(retDir);
  pvRet.store.set("@world/var:score", 99, { actor: null, keep: "world", seenBy: "everyone", silent: true });
  pvRet.markDirty("world", null);
  const retAsync = pvRet.flushAsync();
  pvRet.close();
  await retAsync;
  check("7. Mid-flush shutdown saves all pending/in-flight files, and close() mid-flush writes no stale play.json", shutSaved && !existsSync(join(retDir, "play.json")), { shutSaved });
} finally {
  for (const c of openClients) c.close();
  if (srv1) await srv1.close();
  if (srv2) await srv2.close();
  if (!process.env.PROTOCOL_KEEP) {
    try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 3 }); } catch { }
  }
}

S.done();

// reports-test — a report (server/reports.ts) against a real server: what goes in it is the server's own copy of what the
// reporter could read, only the right people can read or close it, and its limits hold for a guest who comes back as a new one.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/reports-test.ts
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchSequencer, requester } from "../harness/harness.ts";
import { until } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
import { helloOf } from "../../shared/protocol/hello.js";

const S = suite("reports"), check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const WORLD = "plaza", FAR = "elsewhere";
// someone with a token has an account; a name without one is a guest
const PEOPLE = ["Olive", "Moss", "Mint", "Wren", "Pest", "Rook", "Opal"];
const serverEnv: Record<string, string> = { SERVER_OPERATORS: "agent:token:opal", SKIP_OPT_SWEEP: "1" };
const h = await scratchSequencer("reports", { worlds: [WORLD, FAR], owner: "agent:token:olive", serverEnv, prepare: (scratch) => {
  serverEnv.AGENT_TOKENS_PATH = join(scratch, "tokens.json"); writeFileSync(serverEnv.AGENT_TOKENS_PATH, JSON.stringify(Object.fromEntries(PEOPLE.map((id) => [`tok-${id}`, { id }])))); } });
async function join_(name: string, world = WORLD, addr = "203.0.113.1") {
  const ws = new WebSocket(h.BASE.replace("http", "ws") + "/ws", { headers: { "x-real-ip": addr } } as any), msgs: any[] = [];
  ws.onmessage = (ev) => msgs.push(JSON.parse(String(ev.data)));
  const { request } = requester(ws);
  await until(`${name}'s socket opens`, () => ws.readyState === WebSocket.OPEN, { ms: 8000 });
  ws.send(JSON.stringify({ type: "join", world, id: name, ...(PEOPLE.includes(name) ? { agentToken: `tok-${name}` } : {}), avatar: "", replica: true, hello: helloOf() }));
  const snap = await until(`${name} joins`, () => msgs.find((m) => m.type === "snapshot" || m.type === "error"), { ms: 8000 });
  if (snap.type === "error") throw new Error(`${name}: ${snap.error}`);
  return { ws, msgs, request, name, id: snap.actor as string, guest: !!snap.guest, open: () => msgs.filter((m) => m.type === "reports-open").at(-1)?.n };
}
const names = (r: any) => (r?.reports ?? []).map((x: any) => `${x.who.name}:${x.reason}`).sort().join();

try {
  const olive = await join_("Olive"), mod = await join_("Moss"), mod2 = await join_("Mint"), wren = await join_("Wren");
  for (const m of [mod, mod2]) await olive.request("set", { id: "@world", component: `roles:${m.id}`, value: { role: "moderator" } });
  const opalHere = await join_("Opal"); await opalHere.request("say", { text: "hello" }); opalHere.ws.close();
  const pest = await join_("Pest");
  await pest.request("say", { text: "said before Rook came" });
  const early = pest.msgs.flatMap((m) => (m.type === "log" ? m.entries.map((e: any, i: number) => [m.from + i, e]) : [])).find(([, e]: any) => e.kind === "say")[0];
  const rook = await join_("Rook");
  await pest.request("say", { text: "something cruel" });
  await until("Rook hears it", () => rook.msgs.some((m) => m.type === "log" && JSON.stringify(m).includes("something cruel")));

  // what goes in it
  const shown = await rook.request("report", { who: pest.id, reason: "harassment", words: "please look", chat: true, dry: true });
  const forged = await rook.request("report", { who: pest.id, reason: "harassment", chat: [{ seq: 1, text: "never said" }], dry: true });
  const unread = await rook.request("report", { who: pest.id, reason: "harassment", chat: [early, 0, 99999], dry: true });
  check("a dry report shows the lines the server has, keeps nothing, and takes no text and no line the reporter couldn't read",
    shown.report.lines.map((l: any) => `${l.name}: ${l.text}`).join() === "Pest: something cruel" && names(await olive.request("reports")) === "" && forged.refused?.code === "shape" && unread.ok && unread.report.lines.length === 0, { shown, forged, unread });
  const sent = await rook.request("report", { who: pest.id, reason: "harassment", words: "please look", chat: shown.report.lines.map((l: any) => l.seq) });
  const same = ({ id: _i, ts: _t, ...r }: any) => JSON.stringify(r);
  const kept = (await mod.request("reports")).reports[0];
  check("what is kept and what a moderator reads is what the reporter was shown", sent.ok && same(sent.report) === same(shown.report) && same(kept) === same(shown.report), { shown: shown.report, kept });

  // who can read it
  await rook.request("report", { who: mod.id, reason: "harassment" });
  await rook.request("report", { who: olive.id, reason: "other" });
  await rook.request("report", { who: pest.id, reason: "illegal" });
  const aboutOpal = await rook.request("report", { who: opalHere.id, reason: "illegal" }), aboutOlive = await rook.request("report", { who: olive.id, reason: "other", dry: true });
  const opal = await join_("Opal", FAR), away = await join_("Olive", FAR);
  const seen = Object.fromEntries(await Promise.all([["Olive", olive], ["Moss", mod], ["Mint", mod2], ["Wren", wren], ["Pest", pest], ["Rook", rook], ["Opal", opal], ["Olive elsewhere", away]].map(async ([n, c]: any) => [n, names(await c.request("reports"))])));
  const pestOnly = "Pest:harassment,Pest:illegal";
  check("each reads only what they may: a moderator about people below them, an owner or the operator not about themselves, the operator only about those who moderate or something illegal, nobody else any, and none from another world",
    JSON.stringify(seen) === JSON.stringify({ Olive: `Moss:harassment,Opal:illegal,${pestOnly}`, Moss: `Opal:illegal,${pestOnly}`, Mint: `Opal:illegal,${pestOnly}`, Wren: "", Pest: "", Rook: "", Opal: "Moss:harassment,Olive:other,Pest:illegal", "Olive elsewhere": "" }), seen);
  check("the reporter is told who can read it: about the operator or a builder, the moderators only; about the owner, the operator only", JSON.stringify([aboutOpal.to, shown.to, aboutOlive.to]) === JSON.stringify([{ moderators: true, operator: false }, { moderators: true, operator: false }, { moderators: false, operator: true }]), [aboutOpal.to, shown.to, aboutOlive.to]);
  const aboutMoss = (await opal.request("reports")).reports.find((r: any) => r.who.name === "Moss").id;
  const tried = [await mod.request("close-report", { id: aboutMoss }), await mod2.request("close-report", { id: aboutMoss }), await rook.request("close-report", { id: aboutMoss }), await mod.request("close-report", { id: "none" })];
  check("a moderator can't close a report about themselves, and is answered as if there were none", tried.every((r) => !r.ok && JSON.stringify(r.refused) === JSON.stringify(tried[3].refused)), tried);
  check("moderators and the operator are told how many are open; nobody else is told anything", olive.open() === 4 && mod.open() === 3 && opal.open() === 3 && ![pest, wren, rook].some((c) => c.msgs.some((m) => m.type === "reports-open")), [olive.open(), mod.open(), opal.open()]);
  await olive.request("set", { id: "@world", component: `roles:${mod2.id}`, value: { role: "builder" } });
  await until("Mint is told they read none now", () => mod2.open() === null);

  // a picture: kept beside the reports, read only by who may read its report
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(900_000, 7)]).toString("base64"), pics = join(h.SCRATCH, "worlds", ".reports.json.pictures");
  const withPicture = await rook.request("report", { who: pest.id, reason: "other", picture: jpg });
  const asked = { id: withPicture.report?.id }, got = await mod.request("report-picture", asked);
  const no = [await wren.request("report-picture", asked), await pest.request("report-picture", asked), await rook.request("report-picture", asked), await mod.request("report-picture", { id: kept.id }), await mod.request("report-picture", { id: "../.reports.json" })];
  const bad = [Buffer.from("<svg onload=alert(1)>").toString("base64"), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1_000_100)]).toString("base64"), 5];
  const badly = []; for (const picture of bad) badly.push((await rook.request("report", { who: pest.id, reason: "other", picture })).refused?.code);
  check("a moderator above them can open a report's picture and nobody else can, not even who sent it; only an image within the size is taken",
    withPicture.report?.picture === 900_004 && got.picture?.type === "image/jpeg" && got.picture.data === jpg && no.every((r) => r.refused?.code === "not-found") && badly.join() === "shape,shape,shape" && readdirSync(pics).join() === asked.id,
    { sent: withPicture.report ?? withPicture, got: got.ok, no, badly });
  await mod.request("close-report", asked);

  // closing: the reporter is told it was looked at, even if away; the reported person hears nothing
  rook.ws.close(); await until("Rook left", () => wren.msgs.some((m) => m.type === "leave" && m.id === "Rook"));
  await mod.request("close-report", { id: kept.id });
  const back = await join_("Rook"), told = await until("Rook is told", () => back.msgs.find((m) => m.type === "notice"));
  back.ws.close(); const again = await join_("Rook"); await again.request("reports");
  check("the reporter is told once that it was looked at, without a name or an outcome; the reported person is told nothing",
    told.text === "Your report about ⟨Pest⟩ has been looked at." && !again.msgs.some((m) => m.type === "notice") && !/report/i.test(JSON.stringify(pest.msgs.filter((m) => m.type !== "reply"))), told);

  // limits
  const file = join(h.SCRATCH, "worlds", ".reports.json"), count = () => JSON.parse(readFileSync(file, "utf8")).reports.length;
  let last: any; for (let i = 0; i < 9; i++) last = await wren.request("report", { who: pest.id, reason: "other" });
  const ninth = last.ok; await wren.request("report", { who: pest.id, reason: "other" }); const eleventh = await wren.request("report", { who: pest.id, reason: "other" });
  const guests: any[] = [];   // five guests in turn from one IPv6 host: a new identity and a new address in its /64 each time
  for (let i = 0; i < 5; i++) { const g = await join_(`guest-a${i}zz`, WORLD, `2001:db8:1:2::${i + 1}`); guests.push([g.guest, (await g.request("report", { who: pest.id, reason: "other" })).refused?.code ?? "ok"]); g.ws.close(); }
  const other = await join_("guest-b0zz", WORLD, "2001:db8:9:9::1");
  check("ten a day for an account; three for a guest's address, whatever name, identity or address in its /64 they come back with, and another guest may still report",
    ninth && eleventh.refused?.code === "rate" && guests.map((g) => g.join()).join(" ") === "true,ok true,ok true,ok true,rate true,rate" && (await other.request("report", { who: pest.id, reason: "other" })).ok, { ninth, eleventh, guests });
  check("the world's log holds nothing of a report", count() > 10 && !/report|please look/.test(readFileSync(join(h.SCRATCH, "worlds", WORLD, "world.jsonl"), "utf8")));
} catch (e) { check("the suite ran to its end", false, String((e as Error)?.stack ?? e)); }

// the file's size: an open report is never dropped to make room
{ process.env.WORLDS_DIR = h.SCRATCH; const { Reports } = await import("../../server/reports.ts");
  let t = 1; const f = join(h.SCRATCH, "small.json"), R = new Reports(f, () => t, 6000);
  const rec = (n: number, o: any = {}) => ({ id: `r${n}`, ts: t, world: "w", by: { id: `u-${n}`, name: "n" }, who: { id: "u-x", name: "x" }, reason: "other", words: "x".repeat(900), lines: [], rank: 0, forOperator: false, ...o });
  for (let i = 0; i < 5; i++) R.send(rec(i) as any, false);
  const full = R.send(rec(5) as any, false) as any; R.close("r3", "m", () => true); const room = R.send(rec(6) as any, false) as any;
  const ids = () => new Reports(f, () => t, 6000).list(() => true).map((r) => r.id).sort().join();
  check("a full file refuses a new report and says so; closing one makes room", full.refused?.code === "unavailable" && room.ok && ids() === "r0,r1,r2,r4,r6" && statSync(f).size <= 6100, { full, ids: ids() });
  R.close("r0", "m", () => true); t += 91 * 24 * 3600 * 1000; R.close("r1", "m", () => true);
  check("a closed one goes after 90 days", ids() === "r1,r2,r4,r6", ids());
  const p = join(h.SCRATCH, "pics.json"), P = new Reports(p, () => t, 6000, 1000), files = () => readdirSync(`${p}.pictures`).sort().join(), pic = new Uint8Array(400);
  const sent = [P.send(rec(1, { words: "" }) as any, false, undefined, pic), P.send(rec(2, { words: "" }) as any, false, undefined, pic), P.send(rec(3, { words: "" }) as any, false, undefined, pic), P.send(rec(4, { by: { id: "u-g", name: "g", guest: true }, words: "" }) as any, false, undefined, new Uint8Array(501))].map((r: any) => r.refused?.code ?? "ok");
  const held = files(); P.close("r1", "m", () => true); t += 91 * 24 * 3600 * 1000; P.close("r2", "m", () => true);
  check("pictures have a limit of their own, half of it for guests, and one goes with its report", sent.join() === "ok,ok,unavailable,unavailable" && held === "r1,r2" && files() === "r2", { sent, held, now: files() }); }
await h.cleanup(S.fail ? 1 : 0);
S.done();

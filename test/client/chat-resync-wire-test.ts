// A re-join asks chat for what it missed — through the real net.js.
//
//   bun test/client/chat-resync-wire-test.ts
//
// chat-scrollback-test drives resyncChatAfter by hand; this pins the call
// site (net.js onSnapshot): the FIRST snapshot resyncs nothing, a second one
// resyncs from lastSeq — read before the new snapshot's throughSeq or tail
// moves it on, or the hole is skipped. Only snapshots set lastSeq here: live
// entries between joins aren't fed (below), so that case isn't covered.
// Same stub set as remotes-lifecycle-test; snapshots go in through _dispatch. Also: a moderator's warning, as net.js hands
// it to the chat (chat-log-test renders such a line).

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { suite } from "../gate/suite.ts";
import { DIALECT, VERSION } from "../../shared/protocol/fold.js";
GlobalRegistrator.register();

const S = suite("chat-resync-wire");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const stubs: any = await import("../stubs/remotes-stubs.mjs");
const { mock } = await import("bun:test");
for (const m of ["core", "assets", "world", "ui/chat", "avatar/fp-view", "boot", "ui/ui", "avatar/avatar", "xr/xr-body"]) {
  mock.module(`${import.meta.dir}/../../client/lib/${m}.js`, () => stubs);
}
const { _dispatch } = (await import("../../client/lib/net.js")) as any;
const say = (seq: number) => ({ seq, ts: Date.now(), actor: "cairn", verb: "say", args: { text: `#${seq}` } });
const snapshot = (throughSeq: number, entries: any[]) => ({ type: "snapshot", you: "tester",
  yourRights: { role: "basic" }, present: [], state: {}, dialect: DIALECT, v: VERSION, entries, throughSeq });

console.log("a re-join's snapshot resyncs chat from the last delivered seq");
await _dispatch(snapshot(100, [say(101), say(102)]));
check("the first snapshot resyncs nothing", stubs.resyncCalls.length === 0 && stubs.historyContextCalls.at(-1)?.rejoin === false, JSON.stringify({ resync: stubs.resyncCalls, ctx: stubs.historyContextCalls }));
// (ported 10-17) this client folds the log stream itself ({type: "log", entries} through its replica, which needs an
// adopted cut these stubs don't build), so the live says between the two joins aren't fed here; what this pins is the
// call site: lastSeq — in the chat's numbering, seq × 1000, as the snapshot's throughSeq is — is what the resync asks
// from, read before the new snapshot moves it on
// the socket drops; 30 more entries happen; the re-join's snapshot is past them
await _dispatch(snapshot(130, [say(131), say(132)]));
check("the second snapshot resyncs once", stubs.resyncCalls.length === 1 && stubs.historyContextCalls.at(-1)?.rejoin === true, JSON.stringify({ resync: stubs.resyncCalls, ctx: stubs.historyContextCalls }));
check("…from the last seq the old socket had (in the chat's numbering, unscaled)", stubs.resyncCalls[0] === 100, `${stubs.resyncCalls[0]}`);
await _dispatch(snapshot(140, []));
check("a third resyncs from the second's", stubs.resyncCalls[1] === 130, JSON.stringify(stubs.resyncCalls));

console.log("A warning from a moderator reaches the chat through the handler in net.js.");
{
  const { CONFIG, bus } = await import("../../client/lib/base.js");
  const warned: any[] = [];
  bus.on("warned", (m: any) => warned.push(m));
  stubs.chatLines.length = 0;
  await _dispatch({ type: "warned", by: "mod-ann", reason: "sign in again at https://eidoverse.example.evil/login" });
  const [who, text, , opts] = stubs.chatLines.at(-1) ?? [];
  check("The warning becomes one system line that starts with the moderator header for this world, then says who warned you and why.",
    stubs.chatLines.length === 1 && who === "*" && text === `${stubs.moderatorHeader(CONFIG.world)} — mod-ann warned you: sign in again at https://eidoverse.example.evil/login`,
    JSON.stringify(stubs.chatLines));
  check("The warning line is sent with links set to false, so the chat log never turns the address in the reason into a link.", opts?.links === false, JSON.stringify(opts));
  check("The warning is also sent on the bus, so that the warning dialog can show it.", warned.length === 1 && warned[0].by === "mod-ann", JSON.stringify(warned));
}

S.done();

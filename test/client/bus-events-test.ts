import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { suite } from "../gate/suite.ts";
// bus-events-test: a gesture's key hint and the lantern's open and close ride the module bus (base.js), so a mod or probe
// listening there hears them; no window CustomEvent carries a client event (one-binding-test's row). The dock grip's
// 'dock-moved' is dock-test's (it builds the real dock).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/bus-events-test.ts
GlobalRegistrator.register();
const { bus } = await import("../../client/lib/base.js");
const kh = await import("../../client/lib/edit/keyhints.js");
const L = await import("../../client/lib/ui/commandbar.js");
const S = suite("bus-events");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const heard: any[] = [];
bus.on("keyhint", (h: any) => heard.push(h == null ? null : String(h)));
check("the setup: scrub has a during line", !!kh.KEYHINTS.scrub.during);
kh.engage("scrub"); kh.release();
check("engage puts the gesture's keys on the bus, release clears them", heard.length === 2 && /Shift/.test(heard[0] ?? "") && heard[1] === null, JSON.stringify(heard));

const lit: boolean[] = [];
bus.on("lantern", () => lit.push(L.isLanternOpen()));
L.initLantern({ submit: () => {} });
L.openLantern();
check("Opening the lantern sends one event on the bus, and the lantern is already open when it arrives.", lit.length === 1 && lit[0] === true, JSON.stringify(lit));
L.closeLantern();
check("Closing the lantern also sends one event, and the lantern is already closed when it arrives.", lit.length === 2 && lit[1] === false, JSON.stringify(lit));
L.closeLantern();
check("Closing a lantern that is already closed sends no event.", lit.length === 2, JSON.stringify(lit));
S.done();

// accesspanel-member-test — World Settings › Who may come in › Listed here, painted under happy-dom with net/ui mocked: an old
// world's grant stored as member is listed and offered as basic (roles.js canonRole; PROTOCOL §7).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/accesspanel-member-test.ts
// Mutation (must go red): in client/lib/ui/accesspanel.js paintListed, spread `role: v.role` instead of R.canonRole(v.role).
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register({ width: 800, height: 600 });
import { mock } from "bun:test";
const S = suite("accesspanel-member");
const L = "../../client/lib/";
const replica: any = { st: { entities: { "@world": { c: {} } } } };
const net: any = { you: "u-owner", myRights: { role: "owner", rank: 255, permissions: [] } };
mock.module(L + "net.js", () => ({ net, replica, identities: new Map(), presentName: () => null, personName: (id: string) => id, sendRequest: async () => ({ ok: true }) }));
mock.module(L + "base.js", () => ({ bus: { on() {}, emit() {} }, report() {}, CONFIG: { params: new URLSearchParams("world=t") } }));
mock.module(L + "ui/ui.js", () => ({ toast() {} }));
const { paintListed } = await import(L + "ui/accesspanel.js");

const old = "u-aaaaaaaaaaaaaaaaaaaa";
replica.st.entities["@world"].c = { "roles:u-owner": { role: "owner" }, [`roles:${old}`]: { role: "member" } };
const b = document.createElement("div"); document.body.append(b); paintListed(b);
// the option marked selected (happy-dom's select.value ignores a `selected` set through innerHTML)
const row = b.querySelector(`.ap-row[data-who="${old}"]`), picked = row?.querySelector("select.ap-role option[selected]")?.getAttribute("value");
const words = row?.querySelector(".rp-dim")?.textContent ?? "";
S.check("AP1 a grant stored as member is listed as basic: its words say basic, and its role picker has basic selected",
  !!row && /^basic\b/.test(words) && !/member/.test(words) && picked === "basic", JSON.stringify({ words, picked }));
S.done();

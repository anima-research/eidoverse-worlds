// people-menu-test — the desktop person menu (people.js menuAt), painted under happy-dom with net and chat mocked.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/people-menu-test.ts
// Mutation (must go red): in client/lib/ui/people.js menuAt, dim the button whose text starts "they're" (the old wording).
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register({ width: 1000, height: 700 });
import { mock } from "bun:test";
const S = suite("people-menu");
const L = "../../client/lib/";
const replica: any = { st: { entities: { "@world": { c: { "roles:u-oooooooooooooooooooo": { role: "owner" }, "roles:u-mmmmmmmmmmmmmmmmmmmm": { role: "moderator" } } } } } };
const net: any = { you: "u-nnnnnnnnnnnnnnnnnnnn", myRights: { role: "moderator", rank: 200, permissions: ["warn", "mute", "kick", "ban"] } };
mock.module(L + "net.js", () => ({ net, replica, identities: new Map([["Mo2", "u-mmmmmmmmmmmmmmmmmmmm"]]), guests: new Set(), sendRequest: async () => ({ ok: true }), personName: (id: string) => id, requestHistory() {} }));
mock.module(L + "base.js", () => ({ bus: { on() {}, emit() {} }, report() {}, CONFIG: { name: "Mo1", world: "t", params: new URLSearchParams("world=t") } }));
mock.module(L + "ui/chat.js", () => ({ moderatorHeader: (w: string) => w }));
const { menuAt } = await import(L + "ui/people.js");

// bot 3 (#448 df26e33): a moderator's menu for an equal rank shows the rank line dimmed and disabled, whatever its wording
{
  const m = menuAt("Mo2", 10, 10); const bs = [...(m?.querySelectorAll(".sp-ctx-item") ?? [])] as any[];
  const line = bs.find((b) => /you can't act on equal or higher ranks/.test(b.textContent));
  S.check("PM1 the rank line for an equal-ranked moderator is dimmed and disabled, matched by its id, not its words (the consent rows' heading is the only other disabled row)",
    !!line && line.disabled === true && line.classList.contains("dim") && bs.filter((b) => b.disabled && b !== line).map((b) => b.textContent).join() === "Let Mo2 touch and move you:", JSON.stringify(bs.map((b) => [b.textContent, b.disabled])));
}
S.done();

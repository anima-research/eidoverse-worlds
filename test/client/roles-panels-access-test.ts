// rolespanels-access-test — World Settings › People & roles, painted under happy-dom with net/ui mocked (333-cm bugs a1, a2).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/roles-panels-access-test.ts
// Mutations (must go red): in client/lib/ui/roles-panels.js paintAccess, send the door batch as `{ ops }`; read `dr.gen` in the warning; say "Everyone who arrives" (a2b);
// in refreshCard, compare each field with its defaultValue even after a Save (not with what was sent); a toggle sends `name: r.name` (R11b).
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { suite } from "../gate/suite.ts";
import { pause } from "../gate/wait.ts";
GlobalRegistrator.register({ width: 800, height: 600 });
import { mock } from "bun:test";
const S = suite("rolespanels-access");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const L = "../../client/lib/";
const sent: any[] = [];
let reply: any = { ok: true };   // what sendRequest answers
const replica: any = { st: { entities: { "@world": { c: {} } } } };
const net: any = { you: "u-owner", myRights: { role: "owner", rank: 100, permissions: [] } };
mock.module(L + "net.js", () => ({ net, replica, identities: new Map(), personName: (id: string) => id,
  sendRequest: async (verb: string, args: any) => { sent.push({ verb, args }); return reply; } }));
const on: Record<string, Function[]> = {};   // bus listeners, so a row can fire 'log-applied' as the fold does
mock.module(L + "base.js", () => ({ bus: { on(k: string, f: Function) { (on[k] ??= []).push(f); }, emit() {} }, report() {}, CONFIG: { params: new URLSearchParams("world=t") } }));
// a World Settings section: open only for the Card (the one the repaint row watches)
const made: Record<string, any> = {};
const dockState: Record<string, boolean> = {};
mock.module(L + "ui/ui.js", () => ({ makeSection: (_t: string, _p: unknown, o: any = {}) => (made[o.id] = { key: o.id, host: o.host, isOpen: o.id === "ws-card", body: document.createElement("div"), remove() { delete made[o.id]; } }),
  moderationFrame: () => null, worldSettingsFrame: () => null, toast() {} }));
mock.module(L + "ui/dock.js", () => ({ setDockEntry(entry: any, on: boolean) { dockState[entry.id] = !!on; } }));
mock.module(L + "ui/access-panel.js", () => ({ paintListed() {} }));
const { _test } = await import(L + "ui/roles-panels.js");
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

// a1: a two-write door (open, public) goes as ONE batch, spelt {requests} (shared/protocol/authority/verbs.js refuses {ops})
for (const door of ["open", "public"]) {
  replica.st.entities["@world"].c = { access: { join: "listed" } }; sent.length = 0;
  const b = document.createElement("div"); document.body.append(b); _test.paintAccess(b);
  (b.querySelector(`button[data-access-mode="${door}"]`) as any).click(); await settle();
  const r = sent[0];
  check(`a1 the ${door} door sends one batch whose args are {requests: [2 sets]}, not {ops}`,
    sent.length === 1 && r.verb === "batch" && Array.isArray(r.args.requests) && r.args.requests.length === 2 && !("ops" in r.args), JSON.stringify(sent));
  b.remove();
}
// a2: the newcomer warning names generation when only the default-role's own exception grants it
{
  replica.st.entities["@world"].c = { "default-role": { role: "basic", can: { generate: true } } };
  const b = document.createElement("div"); document.body.append(b); _test.paintAccess(b);
  const w = b.querySelector(".rp-warn")?.textContent ?? "";
  check("a2 a default-role with can.generate warns that arrivals spend the world's generation credit", /generation credit/.test(w), JSON.stringify(w));
  check("a2b the warning is about signed-in arrivals: guests have their own role (#448 minor 26)", /^Everyone signed in who arrives holds /.test(w), JSON.stringify(w));
  b.remove();
}
// G2-047: the card's cap is the authority's, in graphemes (checks.js), never the browser's maxlength (UTF-16 units)
{
  replica.st.entities["@world"].c = { about: { name: "", text: "" } }; sent.length = 0;
  const b = document.createElement("div"); document.body.append(b); _test.paintCard(b);
  const name = b.querySelector("[data-k=name]") as any, text = b.querySelector("[data-k=text]") as any;
  check("G2-047 the card's name and description carry no maxlength", !name.hasAttribute("maxlength") && !text.hasAttribute("maxlength"), name.outerHTML.slice(0, 80));
  // with no maxlength an overlong draft reaches the authority: its refusal must not repaint the draft away
  reply = { ok: false, refused: { code: "bounds", reason: "about.text is 2,001 characters; it must be ≤ 2000" } };
  name.value = "Draft name"; text.value = "é".repeat(2001);
  (b.querySelector("[data-save]") as any).click(); await settle();
  const n2 = b.querySelector("[data-k=name]") as any, t2 = b.querySelector("[data-k=text]") as any;
  check("G2-047 a refused save keeps the draft in both fields", sent.length === 1 && n2.value === "Draft name" && t2.value === "é".repeat(2001), JSON.stringify({ sent: sent.length, name: n2.value, text: t2.value.length }));
  reply = { ok: true };
  // …and an accepted save shows what the authority now holds
  replica.st.entities["@world"].c = { about: { name: "Folded name", text: "folded blurb" } };
  (b.querySelector("[data-save]") as any).click(); await settle();
  const n3 = b.querySelector("[data-k=name]") as any, t3 = b.querySelector("[data-k=text]") as any;
  check("G2-047 an accepted save shows the card from the fold", n3.value === "Folded name" && t3.value === "folded blurb", JSON.stringify({ name: n3?.value, text: t3?.value }));
  b.remove();
}
// G2-047 (bot #391 3, and bots 1 and 6 of cad74b399's review): a world log entry, or a Save's ok, puts the fold into
// each Card field nobody has typed in since, and leaves a field with unsaved text alone
{
  const { initRolesPanels } = await import(L + "ui/roles-panels.js");
  initRolesPanels();
  const card = made["ws-card"]; document.body.append(card.body);
  replica.st.entities["@world"].c = { about: { name: "Old", text: "old blurb" } };
  _test.paintCard(card.body);
  const fire = async () => { for (const f of on["log-applied"] ?? []) f(); await pause("the repaint's 150 ms debounce, and a frame", 200); };
  const field = (k: string) => (card.body.querySelector(`[data-k=${k}]`) as any)?.value;
  replica.st.entities["@world"].c = { about: { name: "Theirs", text: "their blurb" } };
  await fire();
  check("G2-047 control: an untouched open Card follows the fold on a log entry", field("name") === "Theirs" && field("text") === "their blurb", JSON.stringify({ name: field("name"), text: field("text") }));
  reply = { ok: false, refused: { code: "bounds", reason: "about.text is too long" } };
  (card.body.querySelector("[data-k=text]") as any).value = "my draft";
  (card.body.querySelector("[data-save]") as any).click(); await settle();
  (document.activeElement as any)?.blur?.();   // a click elsewhere: nothing in the Card has focus
  replica.st.entities["@world"].c = { about: { name: "Later", text: "a later write" } };
  await fire();
  check("G2-047 a draft kept after a refusal survives the next log entry, focused or not, and the untouched name follows the fold (bot 1)", field("text") === "my draft" && field("name") === "Later", JSON.stringify({ name: field("name"), text: field("text") }));
  reply = { ok: true };
  _test.paintCard(card.body);
  // bot 1's case: only the name is edited, then someone else writes the description; Save sends theirs, not the one painted
  (card.body.querySelector("[data-k=name]") as any).value = "My name"; (document.activeElement as any)?.blur?.();
  replica.st.entities["@world"].c = { about: { name: "Later", text: "their new blurb" } };
  await fire(); sent.length = 0;
  (card.body.querySelector("[data-save]") as any).click(); await settle();
  check("bot 1 Save after someone else's description sends their description with my name", sent[0]?.args?.value?.name === "My name" && sent[0]?.args?.value?.text === "their new blurb", JSON.stringify(sent[0]?.args?.value));
  // bot 6: the ok of a Save arrives after more typing; the reply is held until the typing is done
  replica.st.entities["@world"].c = { about: { name: "My name", text: "their new blurb" } }; _test.paintCard(card.body);
  let answer: (r: unknown) => void = () => {}; reply = new Promise((r) => { answer = r; });
  (card.body.querySelector("[data-k=text]") as any).value = "saved blurb";
  (card.body.querySelector("[data-save]") as any).click(); await settle();
  (card.body.querySelector("[data-k=name]") as any).value = "Typed in flight";
  replica.st.entities["@world"].c = { about: { name: "My name", text: "saved blurb" } };
  answer({ ok: true }); await settle();
  check("bot 6 an ok reply keeps what was typed while the Save was in flight, and shows the saved field from the fold", field("name") === "Typed in flight" && field("text") === "saved blurb", JSON.stringify({ name: field("name"), text: field("text") }));
  replica.st.entities["@world"].c = { about: { name: "My name", text: "a newer blurb" } };
  await fire();
  check("bot 6 …and the next log entry keeps it too, while the saved description follows the fold", field("name") === "Typed in flight" && field("text") === "a newer blurb", JSON.stringify({ name: field("name"), text: field("text") }));
  reply = { ok: true };
  card.body.remove();
}
// a role whose name reads as owner is shown "Owner (crew)" (roles.js shownName); a toggle resends the STORED name, never the shown one
{
  replica.st.entities["@world"].c = { "role-defs": { crew: { name: "Owner", rank: 150 } } }; sent.length = 0;
  const b = document.createElement("div"); document.body.append(b); _test.paintRoles(b);
  const cb = b.querySelector('input[type=checkbox][data-r="crew"][data-k="fly"]') as any; cb.checked = true; cb.onchange(); await settle();
  check("R11b a toggle on a role shown as 'Owner (crew)' stores its name as written", sent[0]?.args?.value?.crew?.name === "Owner" && sent[0]?.args?.value?.crew?.can?.fly === true, JSON.stringify(sent[0]?.args));
  b.remove();
}
// Permission-gated dock entries (Debug + Manage world) and Moderation tabs folded into Manage world (PR #552 R3)
{
  const prevRights = net.myRights;
  net.myRights = { role: "basic", rank: 0, permissions: [] };
  _test.syncRoleDock();
  check("R3 dock gating: basic sees neither Debug nor Manage world", dockState.debug === false && dockState["world-settings"] === false && !("moderation" in dockState), JSON.stringify(dockState));

  net.myRights = { role: "builder", rank: 100, permissions: ["build", "inspect"] };
  _test.syncRoleDock();
  check("R3 dock gating: builder (build|inspect) gets Debug only", dockState.debug === true && dockState["world-settings"] === false, JSON.stringify(dockState));

  net.myRights = { role: "decorator", rank: 50, permissions: ["editWorld"] };
  _test.syncRoleDock();
  check("R3 dock gating: custom editWorld role gets Manage world without Debug or mod tabs", dockState.debug === false && dockState["world-settings"] === true && !made["mod-bans"], JSON.stringify({ dockState, bans: !!made["mod-bans"] }));

  net.myRights = { role: "moderator", rank: 150, permissions: ["ban", "mute", "kick", "pauseScripts", "grantRoles"] };
  _test.syncRoleDock();
  check("R3 dock gating + folded moderation: moderator gets Manage world with Bans/Log/Scripts hosted on world-settings",
    dockState.debug === false && dockState["world-settings"] === true
    && made["mod-bans"]?.host === "world-settings" && made["mod-log"]?.host === "world-settings" && made["mod-scripts"]?.host === "world-settings",
    JSON.stringify({ dockState, hosts: { bans: made["mod-bans"]?.host, log: made["mod-log"]?.host, scripts: made["mod-scripts"]?.host } }));

  net.myRights = { role: "basic", rank: 0, permissions: [] };
  _test.syncRoleDock();
  check("R3 dock gating: losing powers removes Debug, Manage world, and folded mod tabs",
    dockState.debug === false && dockState["world-settings"] === false && !made["mod-bans"] && !made["mod-log"] && !made["mod-scripts"],
    JSON.stringify({ dockState, bans: !!made["mod-bans"] }));
  net.myRights = prevRights;
}
// Manage world full pass: active door button carries .rp-on + aria-pressed="true", and all tabs share .sec-card
{
  replica.st.entities["@world"].c = { access: { join: "anyone" }, "default-role": { role: "builder" } };
  const b = document.createElement("div"); document.body.append(b); _test.paintAccess(b);
  const openBtn = b.querySelector('button[data-access-mode="open"]');
  const pubBtn = b.querySelector('button[data-access-mode="public"]');
  check("Manage world: active door preset gets .rp-on and aria-pressed=true (others do not)",
    openBtn?.classList.contains("rp-on") && openBtn?.getAttribute("aria-pressed") === "true"
    && !pubBtn?.classList.contains("rp-on") && pubBtn?.getAttribute("aria-pressed") === "false",
    JSON.stringify({ open: openBtn?.outerHTML, pub: pubBtn?.outerHTML }));
  b.remove();

  const carded = (fn: (el: HTMLElement) => void) => {
    const el = document.createElement("div"); document.body.append(el); fn(el);
    const ok = !!el.querySelector(".sec-card"); el.remove(); return ok;
  };
  check("Manage world: Roles, Access, World, Card, and Places all render inside .sec-card",
    carded(_test.paintRoles) && carded(_test.paintAccess) && carded(_test.paintWorld)
    && carded(_test.paintCard) && carded(_test.paintPlaces),
    "one or more tabs rendered without .sec-card");
}
S.done();

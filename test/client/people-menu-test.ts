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
const net: any = { you: "u-nnnnnnnnnnnnnnnnnnnn", myRights: { role: "moderator", roleName: "Moderator", rank: 200, permissions: ["warn", "mute", "kick", "ban"] } };
mock.module(L + "net.js", () => ({ net, replica, identities: new Map([["Mo2", "u-mmmmmmmmmmmmmmmmmmmm"], ["Gus", "u-gggggggggggggggggggg"], ["Ola", "u-oooooooooooooooooooo"]]), guests: new Set(["Gus"]), sendRequest: async () => ({ ok: true }), personName: (id: string) => id, requestHistory() {} }));
mock.module(L + "base.js", () => ({ bus: { on() {}, emit() {} }, report() {}, CONFIG: { name: "Mo1", world: "t", params: new URLSearchParams("world=t") } }));
mock.module(L + "ui/chat.js", () => ({ moderatorHeader: (w: string) => w }));
const { menuAt, initPeople, act, statusOf, crownHtml } = await import(L + "ui/people.js");

// bot 3 (#448 df26e33): a moderator's menu for an equal rank shows the rank line dimmed and disabled, whatever its wording
{
  const m = menuAt("Mo2", 10, 10); const bs = [...(m?.querySelectorAll(".sp-ctx-item") ?? [])] as any[];
  const line = bs.find((b) => /you can't act on equal or higher ranks/.test(b.textContent));
  S.check("PM1 the rank line for an equal-ranked moderator is dimmed and disabled, matched by its id, not its words (their role and the consent rows' heading are the only other disabled rows)",
    !!line && line.disabled === true && line.classList.contains("dim") && bs.filter((b) => b.disabled && b !== line).map((b) => b.textContent).join() === "Role: Moderator,Let Mo2 touch and move you:", JSON.stringify(bs.map((b) => [b.textContent, b.disabled])));
}

// Item 7 (#555): right-click Reach & Touch menu reads body tags for both reacher limbs and target points
{
  let limbs = ["antenna", "mitten_l", "mitten_r"];
  let defLimb: string | null = "mitten_r";
  let active: { limb: string; point: string | null }[] = [];
  const started: [string, string, string][] = [];
  const released: string[] = [];
  const cloudSpecs: Record<string, any> = {
    cloud_top: { tier: "social" },
    core: { tier: "intimate" },
  };
  initPeople({
    reach: {
      limbs: () => limbs,
      defaultLimb: () => defLimb,
      limbLabel: (l: string) => l.replace(/_/g, " "),
      specsOf: (who: string) => (who === "Cloudy" ? cloudSpecs : null),
      activeAt: () => active,
      start: (l: string, w: string, pt: string) => started.push([l, w, pt]),
      release: (w: string) => released.push(w),
    },
  });

  const m0 = menuAt("Cloudy", 25, 35);
  const rows0 = [...(m0?.querySelectorAll(".sp-ctx-item") ?? [])] as any[];
  const touchBtn = rows0.find((b) => b.textContent === "Touch / Reach ▸");
  touchBtn?.click();
  const limbBtns = [...(document.querySelector(".sp-ctx")?.querySelectorAll(".sp-ctx-item") ?? [])] as any[];
  const limbLabels = limbBtns.map((b) => b.textContent);
  limbBtns[0]?.click();
  const ptBtns = [...(document.querySelector(".sp-ctx")?.querySelectorAll(".sp-ctx-item") ?? [])] as any[];
  const ptLabels = ptBtns.map((b) => b.textContent);
  ptBtns[0]?.click();
  S.check("PM2 cloud Reach/Touch menu lists tag limbs (mittens, no hardcoded right hand) and target contact points, then starts reach",
    !!touchBtn
    && JSON.stringify(limbLabels) === JSON.stringify(["mitten r ▸", "antenna ▸", "mitten l ▸"])
    && JSON.stringify(ptLabels) === JSON.stringify(["cloud top", "core (intimate)"])
    && JSON.stringify(started) === JSON.stringify([["mitten_r", "Cloudy", "cloud_top"]]),
    JSON.stringify({ limbLabels, ptLabels, started }));

  active = [{ limb: "mitten_r", point: "cloud_top" }];
  const mRef = menuAt("Cloudy", 25, 35);
  const refBtns = [...(mRef?.querySelectorAll(".sp-ctx-item") ?? [])] as any[];
  const relBtn = refBtns.find((b) => b.textContent === "Let go (mitten r from cloud top)");
  relBtn?.click();

  active = []; limbs = []; defLimb = null;
  const mEmpty = menuAt("Cloudy", 25, 35);
  const emptyBtns = [...(mEmpty?.querySelectorAll(".sp-ctx-item") ?? [])] as any[];
  const noneLine = emptyBtns.find((b) => b.textContent === "This body has nothing to reach with");
  S.check("PM3 active reach offers release, and empty chains show dimmed notice",
    !!relBtn && JSON.stringify(released) === JSON.stringify(["Cloudy"])
    && !!noneLine && noneLine.disabled === true,
    JSON.stringify({ released, noneDisabled: noneLine?.disabled }));
}

// a guest's ban or mute goes by address, so it reaches other guests from the same home: the form says so before you press it
{
  const words = (item: string, who: string) => { const host = document.createElement("div"); act(item, who, { strip: host } as any); return host.querySelector(".pm-who p")?.textContent ?? ""; };
  const got = { banGuest: words("ban", "Gus"), muteGuest: words("mute", "Gus"), banMember: words("ban", "Mo2") };
  S.check("PM4 banning or muting a guest says it lasts a day at most and reaches other guests from there; an account's ban doesn't",
    /a day at most.*other guests/.test(got.banGuest) && /a day at most.*other guests/.test(got.muteGuest) && !!got.banMember && !/guest/.test(got.banMember), JSON.stringify(got));
}

// the card says what you've set for somebody, once; blocking them covers the rest
{
  const { setHidden } = await import(L + "hidden.js"), { setListed } = await import(L + "player/consent.js"), id = "u-mmmmmmmmmmmmmmmmmmmm", { setGate } = await import(L + "player/consent.js"), say = () => { const s = statusOf("Mo2"); return [...s.said, s.lets ? `${s.lets.touch}/${s.lets.move}` : "-"].join("|"); }, got = [say()];
  setListed(id, "allow", "Mo2"); got.push(say()); setListed(id, "block", "Mo2"); got.push(say()); setListed(id, null, "Mo2");
  setGate("touch", true); setGate("move", false); got.push(say()); setGate("touch", false); setGate("move", true);
  net.modMuted = { [id]: true }; got.push(say()); setHidden(id, "mute", true, "Mo2"); got.push(say()); setHidden(id, "hide", true, "Mo2"); got.push(say());
  S.check("PM5 statusOf: your own two switches, always and never from the lists, each switch by itself, a moderator's mute, your own mute, and only 'blocked by you' once blocked",
    JSON.stringify(got) === JSON.stringify(["off/on", "always/always", "never/never", "on/off", "muted by a moderator|off/on", "muted by you|muted by a moderator|off/on", "blocked by you|-"]), JSON.stringify(got));
}
// everybody's role is in their menu; a list of names marks only an owner, and a card says it unless it's basic
{
  const names = ["Ola", "Mo2", "Gus", "Mo1"], first = (n: string) => (menuAt(n, 10, 10)?.querySelector(".sp-ctx-item") as any)?.textContent, card = (n: string) => { const s = statusOf(n); return `${s.role}/${s.owner}`; };
  const got = { menu: names.map(first), crowned: names.filter((n) => /aria-label="Owner"/.test(crownHtml(n))), card: names.slice(0, 3).map(card) };
  S.check("PM6 the menu's first line is their role, for everybody; only an owner wears the crown; the card's word is the role unless it's basic",
    JSON.stringify(got) === JSON.stringify({ menu: ["Role: Owner", "Role: Moderator", "Role: Basic (a guest)", "Role: Moderator"], crowned: ["Ola"], card: ["owner/true", "moderator/false", "guest/false"] }), JSON.stringify(got));
}
S.done();

// test/client/client-dom-ui-test.ts — Happy-DOM client UI unit checks consolidated from first-name-account,
// toast-group, and bus-events.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/client-dom-ui-test.ts
// @ts-nocheck
import path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { ENGINE } from "../gate/common.ts";
import { suite } from "../gate/suite.ts";
import { tryUntil } from "../gate/wait.ts";

GlobalRegistrator.register({ url: "http://localhost/?world=t" });
localStorage.clear();

const S = suite("client-dom-ui");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// ---- 1. first-name-account (runs FIRST while localStorage is empty before base.js reads CONFIG) ----
{
  const { CONFIG, setName, setToken } = await import("../../client/lib/base.js");
  check("a first visit is a guest with no account (the premise)", /^guest-/.test(CONFIG.name) && CONFIG.account == null, JSON.stringify([CONFIG.name, CONFIG.account]));
  setName("Rab");
  check("the door's name becomes the account, kept only once a server lets it in", CONFIG.account === "Rab" && localStorage.getItem("ew-account") === null, JSON.stringify([CONFIG.account, localStorage.getItem("ew-account")]));
  setName("Rabbit");
  check("…and a later rename leaves the account where it is", CONFIG.name === "Rabbit" && CONFIG.account === "Rab", JSON.stringify([CONFIG.name, CONFIG.account]));

  const realSetItem = localStorage.setItem;
  Object.defineProperty(localStorage, "setItem", { value: () => { throw new Error("QuotaExceededError"); }, configurable: true });
  try {
    let threw: unknown = null;
    try { setName("Hare"); setToken("tok"); } catch (e) { threw = e; }
    check("a store that throws on write doesn't make a rename (or a token) throw", threw === null && CONFIG.name === "Hare" && CONFIG.token === "tok", String(threw));

    localStorage.clear();
    const fresh = await import("../../client/lib/base.js?fresh-account");
    let threw2: unknown = null;
    const premise = /^guest-/.test(fresh.CONFIG.name) && fresh.CONFIG.account == null;
    try { fresh.setName("Fox"); } catch (e) { threw2 = e; }
    check("a first name on a store that throws still becomes the account, without throwing", premise && threw2 === null && fresh.CONFIG.account === "Fox", JSON.stringify({ premise, threw: String(threw2), account: fresh.CONFIG.account }));
  } finally {
    Object.defineProperty(localStorage, "setItem", { value: realSetItem, configurable: true, writable: true });
    localStorage.clear();
  }
}

// ---- 2. toast-group (ui.js errorToast grouping) ----
{
  document.body.innerHTML = ["toasts", "menu-button", "loading", "hintbar", "join-screen", "help", "dock", "touch"].map((id) => `<div id="${id}"></div>`).join("");
  const warns: string[] = []; const warn0 = console.warn; console.warn = (...a: any[]) => { warns.push(a.map(String).join(" ")); };
  try {
    const { errorToast } = await import(path.join(ENGINE, "client/lib/ui/ui.js"));
    const toasts = () => [...document.querySelectorAll("#toasts .toast:not(.out)")].map((t) => t.textContent ?? "");

    for (const n of ["water-terrain", "water-habitat", "water-submarine"]) for (let i = 0; i < 3; i++) errorToast("realize spawn " + n, "fetch /library/store/models/" + n + ".glb: 404");
    const grouped = toasts().filter((t) => /couldn't load|realize spawn/.test(t));
    S.ok(grouped.length === 1 && /^3 things couldn't load \(not on this server\)/.test(grouped[0] ?? ""), "TG1 three things failing 404 nine times are ONE toast that counts three things", grouped);
    S.ok(["water-terrain", "water-habitat", "water-submarine"].every((n) => warns.filter((w) => w.includes(n)).length === 3), "TG2 each failure is on the console", warns.slice(0, 4));
    (document.querySelector("#toasts .toast:not(.out)") as any)?.click();
    const gone = !toasts().some((t) => /couldn't load/.test(t));
    errorToast("realize spawn water-platform", "fetch /library/store/models/p.glb: 404");
    const afterDismiss = toasts();
    S.ok(gone && !afterDismiss.some((t) => /couldn't load/.test(t)) && warns.some((w) => w.includes("water-platform")), "TG3 dismissed, that kind stays quiet for the session (still logged)", [gone, afterDismiss]);
    for (const n of ["net-a", "net-b", "net-c"]) errorToast("realize spawn " + n, "fetch /library/store/models/" + n + ".glb: net");
    const net = toasts().filter((t) => /couldn't load|realize spawn net-/.test(t));
    S.ok(net.length === 1 && /^3 things couldn't load \(no answer from the network\)/.test(net[0] ?? ""), "TG5 three things failing on the network are ONE toast that counts three things", net);
    ([...document.querySelectorAll("#toasts .toast:not(.out)")].find((t) => /couldn't load/.test(t.textContent ?? "")) as any)?.click();
    errorToast("upload x", String(new TypeError("Failed to fetch")));
    const up = toasts();
    S.ok(!up.some((t) => /couldn't load/.test(t)) && up.filter((t) => t.startsWith("upload x: TypeError: Failed to fetch")).length === 1, "TG6 a non-load network failure still toasts on its own, after a dismissed load group", up);
    for (const n of ["garden chair", "park bench"]) errorToast("realize spawn " + n, "fetch /library/store/models/" + n + ".glb: 503");
    const spaced = toasts().filter((t) => /couldn't load|realize spawn (garden|park)/.test(t));
    S.ok(spaced.length === 1 && /^2 things couldn't load \(the server answered 503\)/.test(spaced[0] ?? ""), "TG8 two paths with spaces failing alike are ONE toast that counts two things", spaced);
    errorToast("realize spawn water-gate", "fetch /library/store/models/g.glb: 500");
    errorToast("sky", "shader compile failed"); errorToast("realize spawn lamp", "Failed to fetch");
    const other = toasts();
    S.ok(other.filter((t) => t.startsWith("sky: shader compile failed")).length === 1 && other.filter((t) => /^1 thing couldn't load \(the server answered 500\)/.test(t)).length === 1
      && other.filter((t) => t.startsWith("realize spawn lamp: Failed to fetch")).length === 1,
      "TG4 an error of another kind still toasts on its own, in its own words; another status is its own group; a network error isn't grouped", other);
  } finally {
    console.warn = warn0;
  }
}

// ---- 2b. the join screen when the server refused the name ----
{
  document.getElementById("join-screen")!.innerHTML = '<div class="sheet"></div>';
  const { openJoinScreen } = await import("../../client/lib/ui/join-screen.js");
  const { CONFIG } = await import("../../client/lib/base.js");
  let entered = "";
  openJoinScreen({ refused: { text: '"Fox" is <taken>', hint: "" }, onEnter: ({ name }) => { entered = name; } });
  const box = document.getElementById("d-name") as HTMLInputElement;
  const focused = await tryUntil("the box has the focus", () => document.activeElement === box, { ms: 2000, step: 10 }), why = document.querySelector('#join-screen [role="alert"]')?.textContent;
  box.value = "Vixen"; box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  S.ok(why === '"Fox" is <taken>' && !!focused && entered === "Vixen" && !document.querySelector("#join-screen.open") && CONFIG.name !== "Vixen",
    "JS1 a refused name: the reason is an alert, the box has the focus, and Enter hands the new name on (net.js takes it, once the old name's seat is given up)", { why, focused, entered });
}

// ---- the page speaks: what a screen reader is told (ui/announce.js), and who has the keys (ui/keys-focus.js) ----
{
  const { announce } = await import("../../client/lib/ui/announce.js");
  const { flashHint, setAmbientHint } = await import("../../client/lib/ui/ui.js");
  const { focusedControl, focusWorld } = await import("../../client/lib/ui/keys-focus.js");
  const { openJoinScreen } = await import("../../client/lib/ui/join-screen.js");
  const { pause } = await import("../gate/wait.ts");
  const said = () => [...document.querySelectorAll("#said > div")].map((x) => x.textContent), fresh = () => document.getElementById("said")?.replaceChildren();

  const now = Date.now; let later = 0; Date.now = () => now() + later;   // quiet spells without the waiting
  later += 6000; announce("ready"); fresh();
  setAmbientHint("E open the door"); setAmbientHint("X sit on the chair"); await pause("the hint settles", 450);
  setAmbientHint(null); setAmbientHint("X sit on the chair"); await pause("the same hint settles again", 450); setAmbientHint(null);
  flashHint("Ada is 3m away"); await pause("the answer settles", 450);
  check("walking past two things says the hint it settled on, once, and an answer to something you did", said().join("|") === "X sit on the chair|Ada is 3m away", said());

  later += 6000; fresh(); for (let i = 0; i < 9; i++) announce(`line ${i}`); announce("Bo: Jo, watch out", { sure: true });
  check("in a crowd six lines are said, and still the one that names you", said().length === 7 && said().at(-1) === "Bo: Jo, watch out", said());
  Date.now = now;

  const world = document.createElement("canvas"); world.tabIndex = 0; world.setAttribute("role", "application"); const b = document.createElement("button"); document.body.append(world, b);
  b.dispatchEvent(new Event("pointerdown", { bubbles: true })); b.focus(); b.dispatchEvent(new KeyboardEvent("keydown", { key: "w", bubbles: true }));
  const clicked = focusedControl(); focusWorld(); const onWorld = document.activeElement === world && focusedControl() === null; b.focus();
  check("a button reached by keyboard keeps its Enter and Tab; one only clicked leaves them to the world, and so does the world", clicked === null && onWorld && focusedControl() === b, { clicked: String(clicked), onWorld });
  world.remove(); b.remove();

  openJoinScreen({ roster: [{ name: "claude", path: "a" }, { name: "wren", path: "b" }], onEnter: () => {} } as any);
  const cards = [...document.querySelectorAll<HTMLElement>('#d-roster [role="radio"]')]; cards[0].focus();
  cards[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  check("choosing a body with the arrows marks it chosen and keeps your place on it (it rebuilt every card, which dropped the focus)",
    document.activeElement === cards[1] && cards.map((c) => c.getAttribute("aria-checked")).join() === "false,true" && cards.map((c) => c.tabIndex).join() === "-1,0", document.activeElement?.outerHTML?.slice(0, 200));
  document.getElementById("join-screen")!.classList.remove("open");
}

// ---- 3. bus-events (keyhint & lantern events on module bus) ----
{
  const { bus } = await import("../../client/lib/base.js");
  const kh = await import("../../client/lib/edit/key-hints.js");
  const L = await import("../../client/lib/ui/command-bar.js");
  const heard: any[] = [];
  bus.on("keyhint", (h: any) => heard.push(h == null ? null : String(h)));
  check("the setup: scrub has a during line", !!kh.KEYHINTS.scrub.during);
  kh.engage("scrub"); kh.release();
  check("engage puts the gesture's keys on the bus, release clears them", heard.length === 2 && /Shift/.test(heard[0] ?? "") && heard[1] === null, JSON.stringify(heard));

  const lit: boolean[] = [];
  bus.on("command-bar", () => lit.push(L.isCommandBarOpen()));
  L.initCommandBar({ submit: () => {} });
  L.openCommandBar();
  check("Opening the lantern sends one event on the bus, and the lantern is already open when it arrives.", lit.length === 1 && lit[0] === true, JSON.stringify(lit));
  L.closeCommandBar();
  check("Closing the lantern also sends one event, and the lantern is already closed when it arrives.", lit.length === 2 && lit[1] === false, JSON.stringify(lit));
  L.closeCommandBar();
  check("Closing a lantern that is already closed sends no event.", lit.length === 2, JSON.stringify(lit));
}

S.done();

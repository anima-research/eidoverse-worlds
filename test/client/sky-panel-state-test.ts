// skypanel — the "world:" / "you:" lines, against the REAL panel over a stubbed sky.
//
//   bun test/client/sky-panel-state-test.ts
//
// The lines say what the log has and, only while this client shows something else, what and why; which controls show
// by sky, clock and headset. The sky is test/stubs/sky-panel-stub.mjs.

import { fileURLToPath } from "node:url";
import { tryUntil, pause } from "../gate/wait.ts";
import { plugin } from "bun";
import { stubResolve } from "../harness/stub.ts";
const stub = fileURLToPath(new URL("../stubs/sky-panel-stub.mjs", import.meta.url));
plugin({
  name: "skypanel-stubs",
  setup(b) {
    stubResolve(b, /^\.\.?\/(base|defs|net|(?:ui\/)?ui|(?:sky\/)?sky|terrain|(?:render\/)?lod-policy|realize\/models|writes)\.js$/, () => ({ path: stub }));
  },
});

import { GlobalRegistrator } from "@happy-dom/global-registrator";
GlobalRegistrator.register({ width: 1000, height: 700 });
// happy-dom has no Option constructor
(globalThis as any).Option ??= function (text = "", value = text) { const o = document.createElement("option"); o.textContent = text; o.value = value; return o; };

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ""}`); }
};

const { S, logSky, logEnvironment, previewSky, bus } = await import("../stubs/sky-panel-stub.mjs");
const { paintSky } = await import("../../client/lib/edit/sky-panel.js");

const body = document.createElement("div");
document.body.append(body);
const world = () => body.querySelector(".state-world")?.textContent ?? "";
const you = () => { const y = body.querySelector(".state-you") as HTMLElement | null; return y && !y.hidden ? y.textContent ?? "" : ""; };

console.log("SKY PANEL — the clouds the detailed sky actually draws");
S.cloudQuality = "off";
logSky({ hours: 18.5, rate: 0, weather: "clear" });   // no clouds authored: the detailed sky builds cumulus
paintSky(body);
check("a log with no clouds reads as the cumulus the detailed sky draws", world() === "world: 18:30 · clear · clouds cumulus", world());
check("...and the viewer's clouds off says so against it", /no clouds \(your clouds setting in Video settings is off\)/.test(you()), you());
S.cloudsOffByBudget = true; bus.emit("sky-state");
check("...but clouds turned off by the shader limit say that, not the viewer's choice", /no clouds \(the shader limit: see the sky chip\)/.test(you()) && !/your clouds setting in Video settings is off/.test(you()), you());
S.cloudsOffByBudget = false; bus.emit("sky-state");
logSky({ hours: 18.5, rate: 0, weather: "clear", clouds: "nimbus" });
check("an unknown clouds value reads as cumulus too", world() === "world: 18:30 · clear · clouds cumulus", world());
logSky({ hours: 18.5, rate: 0, weather: "clear", system: "skymesh" });
check("the basic sky with none authored names none", world() === "world: basic sky · 18:30 · clear", world());
logSky({ hours: 18.5, rate: 0, weather: "clear", system: "skymesh", clouds: "stratus" });
check("...an authored value is still the log's to name", world() === "world: basic sky · 18:30 · clear · clouds stratus", world());
check("...and the clouds note is not about the basic sky, which draws none", !/your clouds setting/.test(you()), you());
logSky({ hours: 18.5, rate: 0, weather: "clear", clouds: "clear" });
check("authored clear: no note either", !/your clouds setting/.test(you()), you());
S.cloudQuality = "medium";

console.log("SKY PANEL — the clock line names what drives the sun");
logSky({ clock: "real", weather: "clear", clouds: "clear" });
check("the old spelling clock: 'real' with no tz is read no more (S6): no real clock, the authored hour", !/real clock/.test(world()) && /^world: 12:00/.test(world()), world());
logSky({ tz: "Europe/Paris", weather: "clear", clouds: "clear" });
check("a real clock names its tz", world().startsWith("world: real clock (Europe/Paris)"), world());
logSky({ tz: "Nowhere/Typo", hours: 9, rate: 0, weather: "clear", clouds: "clear" });
check("an unresolvable tz is not called a real clock", !/real clock/.test(world()), world());
check("...the parked clock's hour shows, and the tz is named as unrecognised",
  /^world: 09:00 .*Nowhere\/Typo/.test(world()), world());

console.log("SKY PANEL — a new log over your unsaved preview");
logSky({ hours: 12, rate: 0, weather: "clear", clouds: "clear" });
const slider = body.querySelector('input[type="range"]') as HTMLInputElement;
slider.value = "7"; slider.dispatchEvent(new Event("input"));
check("a slider edit previews", /previewing \(not logged\)/.test(you()), you());
logSky({ hours: 15, rate: 0, weather: "rain", clouds: "stratus" });   // someone else logs
check("...a log landing on it says your edits aren't shown", /unsaved edits aren't shown/.test(you()), you());
check("...and the slider still holds your edit", slider.value === "7", slider.value);
slider.value = "8"; slider.dispatchEvent(new Event("input"));
check("touching a slider previews your edits again", /previewing \(not logged\)/.test(you()) && !/unsaved/.test(you()), you());
(body.querySelector("button.dirty") as HTMLButtonElement).click();
logSky({ ...S.sent.at(-1)[1] });   // your own commit comes back as the log
check("after ✓ your log is the sky: nothing to say", you() === "", you());
logSky({ hours: 20, rate: 0, weather: "clear", clouds: "clear" });
check("with nothing unsaved a new log is simply followed", you() === "" && slider.value === "20", `${you()} slider=${slider.value}`);

// R 10-28 (item 13's bonus bug): the "world" select saved nothing (the sky stores no world since the 10-16 shape audit). Every
// world control in the panel must commit what it shows: each option chosen, then ✓, is in what is sent. Local ones are exempt.
console.log("SKY PANEL — every shared select commits what it shows");
{ const local = (sel: Element) => /local/i.test(sel.getAttribute("aria-label") ?? "") || /local/i.test((sel.closest(".row") as HTMLElement | null)?.title ?? "");
  // fillClocks fills the clock select from defsRegistry() (async): wait for the stub's clock to land
  await tryUntil("the clock select filled", () => [...body.querySelectorAll("option")].some((o) => (o as HTMLOptionElement).value === "Europe/Paris"), { ms: 3000 });
  const dead: string[] = []; const tried: string[] = [];
  for (const sel of [...body.querySelectorAll("select")] as HTMLSelectElement[]) { if (local(sel) || sel.closest(".gradient-field")) continue;   // the sky colour's own row writes as it is let go, not with ✓: the bar's row below
    const name = (sel.closest(".row")?.querySelector(".nm")?.textContent ?? "?").toLowerCase();
    for (const o of [...sel.options].map((x) => x.value)) {
      sel.value = o; sel.dispatchEvent(new Event("change")); (body.querySelector("button.dirty") as HTMLButtonElement | null)?.click();
      const sent = S.sent.at(-1)?.[1] ?? {}; tried.push(`${name}=${o}`);
      // the clock's '' is "authored (slider)": the commit carries no clock and no tz (sky-panel.js ck.onchange)
      const ok = o === "" ? sent.clock === undefined && sent.tz === undefined : JSON.stringify(sent).includes(JSON.stringify(o));
      if (!ok) dead.push(`${name}=${o}`); } }
  check("(setup) the clock select offers the stub's clock and the authored option, among ≥ 6 options tried", tried.includes("clock=Europe/Paris") && tried.includes("clock=") && tried.length >= 6, tried.join(", "));
  check("no select whose choice the commit drops (the world select is gone: earth is the only sky world, and it isn't stored)", dead.length === 0, dead.join(", ")); }

// sun and fill are registered sky fields; their sliders commit what they show
console.log("SKY PANEL — the sun and fill sliders commit");
{ const got: Record<string, unknown> = {};
  for (const key of ["sun", "fill"]) { const row = [...body.querySelectorAll(".row")].find((r) => (r.querySelector(".nm")?.textContent ?? "").toLowerCase() === key);
    const inp = row?.querySelector('input[type="range"]') as HTMLInputElement | null; if (!inp) { got[key] = "no slider"; continue; }
    inp.value = "1.5"; inp.dispatchEvent(new Event("input")); (body.querySelector("button.dirty") as HTMLButtonElement | null)?.click(); got[key] = S.sent.at(-1)?.[1]?.[key]; }
  check("sun 1.5 and fill 1.5 are in what ✓ sends", got.sun === 1.5 && got.fill === 1.5, JSON.stringify(got)); }

// exposure and fog are the world's environment (12-07): their sliders preview it and ✓ writes a merge of only what moved,
// beside the sky; the sky's args carry neither, not even an old stored one
console.log("SKY PANEL — the exposure and fog sliders write the environment, not the sky");
{ logSky({ ...S.args, exposure: 0.7, fog: 2 });   // a sky stored before the move still carries the old fields
  logEnvironment({ ambientLightSkyContribution: 0.5 });
  const row = (nm: string) => [...body.querySelectorAll(".row")].find((r) => r.querySelector(".nm")?.textContent === nm)?.querySelector('input[type="range"]') as HTMLInputElement | null;
  const ex = row("Exposure"), fg = row("Fog");
  const n0 = S.sent.length;
  if (ex) { ex.value = "1.5"; ex.dispatchEvent(new Event("input")); }
  const pv = S.envPreview;
  (body.querySelector("button.dirty") as HTMLButtonElement | null)?.click();
  const sent = S.sent.slice(n0), sky = sent.find(([v]) => v === "sky")?.[1] ?? {}, env = sent.find(([v, a]) => v === "set" && a.component === "environment")?.[1];
  check("(setup) the panel has an exposure and a fog slider", !!ex && !!fg, `${!!ex} ${!!fg}`);
  check("moving exposure previews the environment over the logged one", JSON.stringify(pv) === JSON.stringify({ ambientLightSkyContribution: 0.5, tonemapExposure: 1.5 }), JSON.stringify(pv));
  check("✓ sends the sky and ONE merge of only the moved field into @world environment", !!env && env.id === "@world" && env.merge === true && JSON.stringify(env.value) === JSON.stringify({ tonemapExposure: 1.5 }), JSON.stringify(sent));
  check("…and the sky's args carry no exposure or fog (the stored old ones are not resent)", !("exposure" in sky) && !("fog" in sky) && "hours" in sky, JSON.stringify(sky));
  const n1 = S.sent.length; logEnvironment({ tonemapExposure: 1.5 });
  const h = row("time"); if (h) { h.value = "9"; h.dispatchEvent(new Event("input")); } (body.querySelector("button.dirty") as HTMLButtonElement | null)?.click();
  check("a sky edit alone writes no environment", S.sent.slice(n1).every(([v]) => v === "sky"), JSON.stringify(S.sent.slice(n1)));
  check("the sliders follow the world's environment (exposure 1.5 shown)", ex?.value === "1.5", ex?.value ?? "none"); }


console.log("SKY PANEL — each you: cause, on each sky, says itself only while it applies");
const fresh = () => { const b = document.createElement("div"); document.body.append(b); paintSky(b); return b; };
const youOf = (b: HTMLElement) => { const y = b.querySelector(".state-you") as HTMLElement | null; return y && !y.hidden ? y.textContent ?? "" : ""; };
const CASES: [boolean, string, string, (b: HTMLElement) => Promise<void> | void, RegExp | null][] = [
  [false, "cumulus", "nothing", () => {}, null],
  [false, "cumulus", "loading", () => { S.rendering = true; bus.emit("sky-state"); }, /loading…/],
  [false, "cumulus", "previewing", () => previewSky({ ...S.args, hours: 7 }), /previewing \(not logged\)/],
  [false, "cumulus", "unsaved edits under a new log", (b) => { const r = b.querySelector('input[type="range"]') as HTMLInputElement; r.value = "7";
    r.dispatchEvent(new Event("input")); logSky({ ...S.args, hours: 15 }); }, /unsaved edits aren't shown/],
  [false, "cumulus", "clouds off (the viewer's)", () => { S.cloudQuality = "off"; bus.emit("sky-state"); }, /no clouds \(your clouds setting in Video settings is off\)/],
  [true, "cumulus", "clouds off (the viewer's)", () => { S.cloudQuality = "off"; bus.emit("sky-state"); }, null],
  [false, "cumulus", "degraded GPU", () => { S.degraded = true; bus.emit("sky-degraded"); }, /the basic sky \(this GPU can't run the full one\)/],
  [true, "cumulus", "degraded GPU", () => { S.degraded = true; bus.emit("sky-degraded"); }, null],
];
for (const [basic, clouds, cause, apply, w] of CASES) {
  Object.assign(S, { rendering: false, degraded: false, cloudQuality: "medium", impl: basic ? "skymesh" : "eidoverse" });
  logSky({ hours: 12, rate: 0, weather: "clear", clouds, ...(basic ? { system: "skymesh" } : {}) });
  const b = fresh(); await apply(b);
  const got = youOf(b);
  check(`${basic ? "basic" : "detailed"} sky, clouds ${clouds}, ${cause}: ${w ? `says ${w.source}` : "says nothing"}`, w ? w.test(got) : got === "", got);
  b.remove();
}
Object.assign(S, { rendering: false, degraded: false, cloudQuality: "medium", impl: "eidoverse" });

console.log("SKY PANEL — which controls show: azimuth by the sky, time and rate by the clock");
const ranges = (b: HTMLElement) => [...b.querySelectorAll('input[type="range"]')] as HTMLInputElement[];
const shown = (i: HTMLInputElement) => (i.parentNode as HTMLElement).style.display !== "none" && !i.disabled;
const controls = (b: HTMLElement) => { const [hours, rate, azimuth] = ranges(b); return { hours: shown(hours), rate: shown(rate), azimuth: shown(azimuth) }; };
for (const impl of ["eidoverse", "skymesh"]) for (const real of [false, true]) {
  S.impl = impl;
  logSky({ hours: 12, rate: 0, weather: "clear", clouds: "clear", ...(impl === "skymesh" ? { system: "skymesh" } : {}), ...(real ? { clock: "real", tz: "Europe/Paris" } : {}) });
  const b = fresh(), c = controls(b);
  check(`${impl}, ${real ? "real" : "authored"} clock: azimuth ${impl === "skymesh" ? "shown" : "hidden"}, time and rate ${real ? "hidden" : "shown"}`,
    c.azimuth === (impl === "skymesh") && c.hours === !real && c.rate === !real, JSON.stringify(c));
  b.remove();
}
{
  S.impl = "eidoverse"; logSky({ hours: 12, rate: 0, weather: "clear", clouds: "clear" });
  const b = fresh();
  S.impl = "skymesh"; bus.emit("sky-state"); const onBasic = controls(b).azimuth;
  S.impl = "eidoverse"; bus.emit("sky-state"); const back = controls(b).azimuth;
  check("panel left open: the sky switching to basic shows azimuth, and back hides it", onBasic && !back, JSON.stringify({ onBasic, back }));
  // your own committed real clock must not outlive a remote return to the authored clock
  await Bun.sleep(0);   // fillClocks resolves on a microtask
  const sel = [...b.querySelectorAll("select")].find((x) => [...(x as HTMLSelectElement).options].some((o) => o.value === "Europe/Paris")) as HTMLSelectElement;
  sel.value = "Europe/Paris"; sel.dispatchEvent(new Event("change"));
  (b.querySelector("button.dirty") as HTMLButtonElement).click();
  logSky({ ...S.sent.at(-1)[1] });
  const mine = controls(b);
  logSky({ hours: 12, rate: 0, weather: "clear", clouds: "clear" });
  const remote = controls(b);
  check("after you commit a real clock time and rate hide; a remote return to authored brings them back",
    !mine.hours && !mine.rate && remote.hours && remote.rate, JSON.stringify({ mine, remote }));
  // refreshes that change nothing (the 30 s tick, a degrade notice with no degrade) write nothing: a VR panel re-rasters on each
  const el = b.querySelector(".sky-state")!; let n = 0;
  const mo = new MutationObserver((l) => { n += l.length; }); mo.observe(el, { childList: true, characterData: true, subtree: true, attributes: true });
  for (let i = 0; i < 3; i++) { bus.emit("sky-degraded", { msg: "no-op" }); bus.emit("sky-state"); }
  n += mo.takeRecords().length; mo.disconnect();
  check("no-op refreshes leave the readout untouched (0 mutations)", n === 0, String(n));
  b.remove();
}

// G2-084: ✓ says "logged" only when the authority took the write; a refusal leaves the edit unsaved (dirty) to try again
console.log("SKY PANEL — ✓ says logged only once the write landed");
for (const ok of [true, false]) {
  const b = fresh();
  S.reply = ok ? { ok: true, act: 1 } : { ok: false, refused: { code: "rights", reason: "the sky takes editWorld" } };
  const sl = b.querySelector('input[type="range"]') as HTMLInputElement;
  sl.value = "9"; sl.dispatchEvent(new Event("input"));
  const btn = b.querySelector("button.dirty") as HTMLButtonElement;
  btn.click();
  await tryUntil("the commit's reply is handled", () => (ok ? /^✓ logged$/i.test(btn.textContent ?? "") : btn.classList.contains("dirty")) || null, { ms: 1000 });
  if (ok) check("G2-084 control: a write the authority took reads ✓ logged", /^✓ logged$/i.test(btn.textContent ?? "") && !btn.classList.contains("dirty"), `${btn.textContent} dirty=${btn.classList.contains("dirty")}`);
  else check("G2-084 a refused write never reads ✓ logged, and stays unsaved", !/^✓ logged$/i.test(btn.textContent ?? "") && btn.classList.contains("dirty"), `${btn.textContent} dirty=${btn.classList.contains("dirty")}`);
  b.remove();
}
S.reply = { ok: true };
// G2-084 races: a reply that isn't ok but comes after a log landed: a timed-out write that landed (its own echo), or a
// refusal while someone else's sky arrived. Either way the log speaks now: never marked unsaved over it.
for (const [what, echo] of [["a timed-out write that landed (its own echo first)", "own"], ["a refusal while someone else's sky lands", "theirs"], ["a refusal while the world's first sky lands", "first"]] as const) {
  if (echo === "first") S.logged = null;   // a world with no sky logged yet: the panel has read none
  const b = fresh();
  S.reply = echo === "own" ? { ok: false, refused: { code: "timeout", reason: "no answer in 15 s", mayHaveLanded: true } } : { ok: false, refused: { code: "rights", reason: "no" } };
  S.beforeReply = () => { logSky(echo === "own" ? { ...S.sent.at(-1)[1] } : { hours: 3, rate: 0, weather: "rain", clouds: "stratus" }); };
  const sl = b.querySelector('input[type="range"]') as HTMLInputElement;
  sl.value = "10"; sl.dispatchEvent(new Event("input"));
  const btn = b.querySelector("button.dirty") as HTMLButtonElement;
  btn.click();
  await pause("one macrotask: the stub's reply and the click handler behind it", 0);
  // the log speaks now: the sliders follow it (a refused value left in them would read as the world's), nothing unsaved
  check(`G2-084 ${what}: not marked unsaved, and the panel follows the log`, !btn.classList.contains("dirty") && !/^✓ logged$/i.test(btn.textContent ?? "") && (echo === "own" || sl.value === "3"),
    `${btn.textContent} dirty=${btn.classList.contains("dirty")} slider=${sl.value}`);
  S.beforeReply = undefined;
  b.remove();
}
S.reply = { ok: true };
// G2-084 (bot #391 6): a second commit inside the first one's 1.2 s "✓ logged" window, refused, must not still read logged
{
  const b = fresh();
  const sl = b.querySelector('input[type="range"]') as HTMLInputElement;
  sl.value = "7"; sl.dispatchEvent(new Event("input"));
  const btn = b.querySelector("button.dirty") as HTMLButtonElement;
  S.reply = { ok: true, act: 1 }; btn.click();
  await tryUntil("the first commit reads logged", () => /^✓ logged$/i.test(btn.textContent ?? "") || null, { ms: 1000 });
  sl.value = "8"; sl.dispatchEvent(new Event("input"));
  S.reply = { ok: false, refused: { code: "rights", reason: "the sky takes editWorld" } }; btn.click();
  await tryUntil("the refusal is handled", () => btn.classList.contains("dirty") || null, { ms: 1000 });
  check("G2-084 a refusal inside the last success's ✓ logged window doesn't read logged", !/^✓ logged$/i.test(btn.textContent ?? "") && btn.classList.contains("dirty"), `${btn.textContent} dirty=${btn.classList.contains("dirty")}`);
  await pause("the first success's 1.2 s label timer", 1300);
  b.remove();
}
S.reply = { ok: true };
// …nor when two commits are in flight and the later one is refused after the earlier one's ok (cold read)
{
  const b = fresh();
  const sl = b.querySelector('input[type="range"]') as HTMLInputElement;
  sl.value = "5"; sl.dispatchEvent(new Event("input"));
  const btn = b.querySelector("button.dirty") as HTMLButtonElement;
  S.reply = { ok: true, act: 1 }; btn.click();
  S.reply = { ok: false, refused: { code: "rights", reason: "no" } }; btn.click();   // before the first reply is handled
  await pause("both replies handled", 50);
  check("G2-084 a refusal answered after an earlier in-flight ok doesn't read logged", !/^✓ logged$/i.test(btn.textContent ?? ""), `${btn.textContent} dirty=${btn.classList.contains("dirty")}`);
  await pause("any 1.2 s label timer", 1300);
  b.remove();
}
S.reply = { ok: true };
// bot 7 of cad74b399's review: only the latest write's reply may label ✓. Each reply is held, then answered in the order named
for (const [what, order] of [["an earlier write's ok while the later one is still in flight", "A"], ["an earlier write's ok after the later one's refusal", "BA"]] as const) {
  const b = fresh();
  const sl = b.querySelector('input[type="range"]') as HTMLInputElement;
  const held: Record<string, (r: unknown) => void> = {};
  const hold = (k: string) => new Promise((r) => { held[k] = r; });
  sl.value = "4"; sl.dispatchEvent(new Event("input"));
  const btn = b.querySelector("button.dirty") as HTMLButtonElement;
  S.reply = hold("A"); btn.click();
  sl.value = "6"; sl.dispatchEvent(new Event("input")); S.reply = hold("B"); btn.click();
  const answer = { A: { ok: true, act: 1 }, B: { ok: false, refused: { code: "rights", reason: "no" } } } as Record<string, unknown>;
  for (const k of order) { held[k](answer[k]); await pause("one macrotask: that reply's handler", 0); }
  check(`bot 7 ${what} doesn't read ✓ logged`, !/^✓ logged$/i.test(btn.textContent ?? "") && (order === "A" || btn.classList.contains("dirty")), `${btn.textContent} dirty=${btn.classList.contains("dirty")}`);
  held.B?.(answer.B); await pause("one macrotask", 0);
  b.remove();
}
S.reply = { ok: true };

// #551 Step 2: when optional -extras sky modules are absent, skypanel stays calm (never blames the GPU) and shows gradient skies cleanly
console.log("SKY PANEL — #551 optional -extras absent and gradient sky");
{
  Object.assign(S, { rendering: false, degraded: false, extrasAvailable: false, cloudQuality: "off", impl: "skymesh" });
  logSky({ hours: 12, rate: 0, weather: "clear" });
  const b = fresh();
  const sy = [...b.querySelectorAll("select")].find((s) => [...(s as HTMLSelectElement).options].some((o) => o.value === "skymesh")) as HTMLSelectElement;
  const detOpt = [...sy.options].find((o) => o.value === "eidoverse") as HTMLOptionElement;
  check("#551 absent -extras with unset system: no GPU-fault note, no clouds⚙ nag, Sky select shows skymesh and disables eidoverse",
    youOf(b) === "" && sy.value === "skymesh" && detOpt?.disabled === true,
    JSON.stringify({ you: youOf(b), sy: sy.value, disabled: detOpt?.disabled }));
  logSky({ hours: 12, rate: 0, system: "eidoverse" });
  check("#551 absent -extras with explicit system: eidoverse says extras not installed (never blames GPU)",
    /extras not installed/.test(youOf(b)) && !/GPU/.test(youOf(b)), youOf(b));
  logSky({ hours: 12, rate: 0, color: { stops: [{ at: 0, color: 0xff7ab8 }, { at: 1, color: 0x4a2a8a }], blend: "linear", space: "oklab" } });
  const wLine = b.querySelector(".state-world")?.textContent ?? "";
  check("a sky with a gradient says so in the world line",
    wLine.includes("gradient"), JSON.stringify({ wLine, you: youOf(b) }));
  {
    const strip = b.querySelector(".gradient-bar canvas") as HTMLCanvasElement, wrap = strip.parentElement!; strip.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
    const ev = (t: string, x: number) => wrap.dispatchEvent(Object.assign(new Event(t, { bubbles: true, cancelable: true }), { button: 0, pointerId: 1, clientX: x }));
    S.sent.length = 0; ev("pointerdown", 50); for (const x of [45, 40, 30]) ev("pointermove", x); const during = S.sent.length; ev("pointerup", 30); await pause("the write's reply", 0);
    const a = S.sent[0]?.[1];
    check("a press on the gradient bar adds a colour and drags it: nothing is written until it is let go, then one merge of color alone, its stops in order",
      during === 0 && S.sent.length === 1 && S.sent[0][0] === "set" && a.merge === true && Object.keys(a.value).join() === "color" && a.value.color.stops.map((s: any) => s.at).join() === "0,0.3,1", JSON.stringify({ during, sent: S.sent }));
  }
  // Opening panel while extrasAvailable is true, then 404 arrives: Sky select flips from disabled eidoverse -> skymesh
  Object.assign(S, { extrasAvailable: true, impl: "eidoverse" });
  logSky({ hours: 12, rate: 0 });
  const b2 = fresh();
  const sy2 = [...b2.querySelectorAll("select")].find((s) => [...(s as HTMLSelectElement).options].some((o) => o.value === "skymesh")) as HTMLSelectElement;
  S.extrasAvailable = false; S.impl = "skymesh"; bus.emit("sky-state");
  check("#551 panel open across first 404 flips unset Sky select from disabled eidoverse to skymesh",
    sy2.value === "skymesh", sy2.value);
  b2.remove();
  b.remove();
  Object.assign(S, { extrasAvailable: true, cloudQuality: "medium", impl: "eidoverse" });
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);

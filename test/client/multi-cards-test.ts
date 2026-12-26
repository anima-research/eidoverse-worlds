// multi-cards — several things selected: the Inspector's cards for all of them (client/lib/edit/panels.js), headless on the
// real authority (test/harness/inspect-harness.ts). Real: panels.js, field-panels.js, inspect.js, writes.js, the schema, the
// selection, the authority. The rest of what panels.js imports from the page answers nothing.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/multi-cards-test.ts
// @ts-nocheck
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { plugin } from "bun";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { inspectHarness } from "../harness/inspect-harness.ts";
import { stubResolve } from "../harness/stub.ts";
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register({ width: 800, height: 600 });
let frames = []; globalThis.requestAnimationFrame = (f) => frames.push(f);
const paint = () => { const now = frames; frames = []; for (const f of now) f(0); };
const H = inspectHarness("multi-cards");

// paths compared and written with forward slashes: on Windows they come with backslashes, which match no name here and are escapes in the source below
const fwd = (p) => p.replace(/\\/g, "/"), LIB = fwd(fileURLToPath(new URL("../../client/lib/", import.meta.url)));
const REAL = new Set(["base", "state", "edit/history-rows", "edit/field-panels", "edit/selection", "edit/latest-read", "edit/backoff", "edit/inspect", "edit/writes", "edit/my-view", "edit/key-hints", "realize/models-field"].map((f) => `${LIB}${f}.js`));
const OWN = {
  build: "export const workspaceMode = () => 'edit', getTool = () => 'move';",
  'scene-graph': `import * as Sel from "${LIB}edit/selection.js"; export const sceneSelect = (id) => Sel.set([id]), sceneSelected = () => { const s = Sel.selection(); return s.kind === 'things' ? s.ids[0] ?? null : null; };`,
  controller: "export const myState = { pos: { x: 0, y: 0, z: 0 } };",
  defs: "export const defsRegistry = async () => ({});",
};
plugin({ name: "multi-cards-page", setup(b) {
  stubResolve(b, /^\.\.?\/.*\.js$/, (a) => { const file = fwd(path.resolve(path.dirname(a.importer), a.path));
    return fwd(a.importer).endsWith("/edit/panels.js") && file.startsWith(LIB) && !REAL.has(file) ? { path: file, namespace: "page" } : undefined; });
  b.onLoad({ filter: /.*/, namespace: "page" }, (a) => { const own = OWN[path.basename(a.path, ".js")] ?? "", src = readFileSync(a.path, "utf8");
    const names = new Set([...src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([\w$]+)/gm)].map((m) => m[1]).concat([...src.matchAll(/^export\s*\{([^}]*)\}/gm)].flatMap((m) => m[1].split(",").map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean))));
    return { loader: "js", contents: `${own}\n${[...names].filter((n) => !new RegExp(`[ ,]${n} = `).test(own)).map((n) => `export const ${n} = () => {};`).join("\n")}` }; });
} });

const P = await import("../../client/lib/edit/panels.js"), Sel = await import("../../client/lib/edit/selection.js"), Edits = await import("../../client/lib/edit/writes.js");
const { bus } = await import("../../client/lib/base.js"), { Object3D } = await import("../../client/node_modules/three/build/three.module.js");
P.initEditPanels();
const { check, done } = suite("multi-cards");
const c = (id) => H.W.state().entities[id]?.c, I = P._test.panel("inspector"), tree = () => P._test.panel("hierarchy").fields();
const row = (path) => I.fields().find((f) => f.path === path || f.k === path), more = () => I.fields().find((f) => f.cls === "sp-more")?.value;
/** The world as given, all of it drawn but what is switched off, and all of it selected; the last clicked is the active one. */
const pick = (things) => { H.W.seed(things); H.sync(); drawn(Object.keys(things)); Sel.set(Object.keys(things), "things", Object.keys(things).at(-1)); H.sent.length = H.hints.length = H.toasts.length = 0; };
const drawn = (ids) => { for (const id of ids) if (c(id)?.disabled) H.entities.delete(id); else H.entities.set(id, new Object3D()); };
const act = async (f) => { f(); await H.flush(); };
const key = (code, mods) => bus.emit("key", { code, preventDefault() {}, ...mods });
const box = { shape: "box", size: [1, 1, 1] }, J = JSON.stringify;

console.log("switching off, together:");
{ let ids = ["a1", "a2"]; const off = () => ids.map((id) => c(id).disabled === true).join();
  pick({ a1: { mesh: box, pos: [1, 0, 0] }, a2: { mesh: box, pos: [2, 0, 0] } });
  await act(() => I.dispatch("henabled", false)); drawn(ids);
  const mid = { off: off(), more: more(), on: row("henabled")?.value, sent: H.sent.length };
  await act(() => I.dispatch("henabled", true)); drawn(ids);
  check("MC1 two things switched off stay selected, so one tick switches both back on (it brought back only the first)", mid.off === "true,true" && mid.more === "+ 1 more" && mid.on === false && mid.sent === 1 && off() === "false,false", J([mid, off()]));

  pick({ a3: { mesh: box }, a4: { mesh: box } }); ids = ["a3", "a4"];
  await act(() => key("KeyA", { altKey: true, shiftKey: true })); const one = H.sent.length, both = off(); await act(() => Edits.undo());
  check("MC2 Alt+Shift+A on several is one act, which one Ctrl+Z takes back", one === 1 && both === "true,true" && off() === "false,false", J([one, both, off()])); }

console.log("reset transform, together:");
{ pick({ b1: { mesh: box, pos: [1, 0, 0] }, b2: { mesh: box, pos: [2, 0, 0] } });
  const xs = () => ["b1", "b2"].map((id) => c(id).transform.pos[0]).join();
  await act(() => bus.emit("edit-reset", "all")); const one = H.sent.length, at = xs(); await act(() => Edits.undo());
  check("MC3 a reset of several is one act, which one Ctrl+Z takes back, as its hint says", one === 1 && at === "0,0" && xs() === "1,2", J([one, at, xs()])); }

console.log("a closed panel:");
{ const { getFrame } = await import("../../client/lib/ui/windows.js"), h = getFrame("hierarchy"), shows = () => h.body.textContent.includes("late-crate");
  pick({ lc: { mesh: box, label: "late-crate" } }); bus.emit("entity", {}); paint(); const closed = shows();
  h.show(); paint(); const open = shows(); h.hide();
  check("MC9 isn't painted when the world changes, and is when it opens", !closed && open, J([closed, open])); }

console.log("a row is shared only where it is the same field:");
{ pick({ o: { mesh: box, motion: { type: "oscillate", amp: 0.5, period: 2 } }, p: { mesh: box, motion: { type: "pendulum", amp: 0.5, period: 2 } } });
  check("MC4 an Oscillate (metres) and a Pendulum (degrees) share no card: a number typed for both would mean two things", !row("motion.amp") && !!row("pos.x"), J(row("motion.amp")));
  pick({ g: { zone: { shape: "box", size: [2, 2, 2] }, "gi-volume": {} }, z: { zone: { shape: "box", size: [3, 3, 3] } } });
  check("MC5 a zone and a GI volume's zone offer only the shapes both can take", row("zone.shape")?.options.map((o) => o.v).join() === "box", J(row("zone.shape")));
  const heard = (sound) => ({ transform: {}, sound }), src = "store/audio/0123456789abcdef.mp3";
  pick({ s1: heard({ src }) }); const alone = !!row("sound.mute");
  pick({ s2: heard({ src }), s3: heard({ src }) });
  check("MC6 mute for me is your own client's and no value of the sound: several share its other fields, and it is not offered for a write the door has no field for", alone && !!row("sound.src") && !row("sound.mute"), J([alone, row("sound.src"), row("sound.mute")])); }

console.log("the padlock, together:");
{ pick({ l1: { mesh: box }, l2: { mesh: box }, l3: { mesh: box } });
  H.W.call("set", { id: "l1", component: "lock", value: true }); H.sync(); H.actor = "bob"; H.myRights = { role: "builder", permissions: ["build", "inspect"] };
  const locks = () => ["l1", "l2", "l3"].map((id) => !!c(id).lock).join();
  tree(); await H.flush();   // the Hierarchy's padlocks ask how strong each lock is
  await act(() => I.dispatch("hlock")); const on = locks(); tree(); await H.flush();
  await act(() => I.dispatch("hlock"));
  check("MC7 a builder's padlock locks what isn't locked, and unlocks all but the owner's: that one refused both ways, and the rest with it", on === "true,true,true" && locks() === "true,false,false" && H.toasts.length === 0 && /1 of 3/.test(H.hints.join()), J([on, locks(), H.toasts, H.hints]));

  H.actor = "olive"; pick({ m1: { mesh: box }, m2: { mesh: box } });
  H.W.call("set", { id: "m1", component: "lock", value: true }); H.actor = "bob"; H.W.call("set", { id: "m2", component: "lock", value: true }, "bob"); H.sync(); H.hints.length = H.toasts.length = 0;
  await act(() => I.dispatch("hlock"));
  check("MC8 the first click unlocks what it may, though nothing on the page has asked yet how strong the locks are", !!c("m1").lock && !c("m2").lock && H.toasts.length === 0 && /1 of 2/.test(H.hints.join()), J([!!c("m1").lock, !!c("m2").lock, H.toasts, H.hints])); }
done();

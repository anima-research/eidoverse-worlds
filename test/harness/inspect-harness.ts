// test/harness/inspect-harness.ts — the client's edit path (client/lib/edit/inspect.js → edit/writes.js) headless, against the REAL
// door on a scratch world (test/harness/scratch-world.ts). state.js is real too, fed the authority's state as the view after every request. Call inspectHarness() BEFORE importing client/lib/edit/inspect.js:
// the call registers the Bun plugin that stubs the page around them (importing this file alone doesn't). What is real: inspect.js, edit/writes.js (send, expect, the
// lock dialog's three answers, undo/redo by act), the shared planners, the authority. What is stubbed, from client/lib:
//   net.js     sendRequest → the scratch world, as the signed-in person `actor`; replica.st = the authority's state (kept in
//              sync after every request, as the live client's fold is); replicaActive → true; sendDrag and sendDragged record
//   world.js   the realized objects (a Map the test fills)
//   ui.js, confirm-center.js   toasts and hints recorded; the lock dialog answers `H.choose`
//   xr-ask.js   a headset is never presenting (the ask goes to confirmcenter)
//   realize/models.js (from inspect.js)  boxOf → null (the realizer is three.js and the GPU; not under test)
//   core.js    three.js without a renderer (inspect.js reads THREE; nothing here draws)
//   emitters.js, material-draft.js   no stored effect document is loaded; a realized object's materials → none
// client/lib/render/load-work.js (reached through realize/structure.js) starts a frame-gap watch on requestAnimationFrame at import:
// headless, the clock never answers (a timer-backed shim would re-arm forever and hold the process open).
// @ts-nocheck
import { fileURLToPath } from "node:url";
import { plugin } from "bun";
import { stubResolve } from "./stub.ts";
import path from "node:path";
import { scratchWorld } from "./scratch-world.ts";
import { viewState } from "../../shared/protocol/view.js";

const ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));

export function inspectHarness(tag = "inspect", { actor = "olive" } = {}) {
  globalThis.requestAnimationFrame ??= () => 0;
  const S = require(path.join(ROOT, "client/lib/state.js"));
  const W = scratchWorld(tag, { owner: "olive" });
  W.call("set", { id: "@world", component: "roles:bob", value: { role: "builder" } });   // the "someone else" of H.other
  const H = globalThis.__ih = {
    W, actor, myRights: { role: "owner" }, sent: [], toasts: [], hints: [], status: [], asked: [], drags: [], samples: [], choose: "cancel",
    /** a slow connection: an array holds every request, in order, and each one's call is the authority taking it, the log coming back, then its reply */
    wire: null,
    entities: new Map(), state: S.state, replica: { st: W.state() },
    sync() { H.replica.st = W.state(); S.applyView(viewState(W.state())); },
    /** settle the async sends (sendRequest answers at once; the lock dialog is a promise) */
    flush: () => new Promise((r) => setTimeout(r, 10)),
    /** someone else writes (another person at the authority) */
    other(verb, args, who = "bob") { const r = W.call(verb, args, who); if (!r.ok) throw new Error(`H.other: ${who}'s ${verb} refused: ${JSON.stringify(r.refused)}`); H.sync(); return r; },
  };
  H.sync();
  plugin({
    name: "inspect-harness",
    setup(b) {
      // importers compared with forward slashes: on Windows they arrive with backslashes, and "/realize/" never matched, so the
      // realizer's own modules were handed the stub core.js (no grid)
      const fwd = (p: string) => p.replace(/\\/g, "/"), LIB = fwd(path.join(ROOT, "client/lib/"));
      stubResolve(b, /^\.\.?\/(?:edit\/|realize\/|xr\/|ui\/)?(world|net|ui|confirm-center|xr-ask|core|emitters|material-draft)\.js$/, (a) =>
        (fwd(a.importer).startsWith(LIB) && !fwd(a.importer).includes("/realize/") ? { path: a.path, namespace: "inspect-harness" } : undefined));
      // the realizer (three.js, the GPU paths) is not under test: inspect.js asks it for a model's box
      stubResolve(b, /^\.\.\/realize\/models\.js$/, (a) => (fwd(a.importer).endsWith("/client/lib/edit/inspect.js") ? { path: "realize-models", namespace: "inspect-harness" } : undefined));
      b.onLoad({ filter: /.*/, namespace: "inspect-harness" }, (a) => {
        if (a.path === "realize-models") return { contents: "export const boxOf = () => null;", loader: "js" };
        const m = a.path.match(/(world|net|ui|confirm-center|xr-ask|core|emitters|material-draft)/)[1];
        // the names the edit path's modules import from these exist (no-ops where it never calls them); not all of client/lib's (vehicles.js's sendDrive isn't here)
        const noop = (names) => names.map((n) => `export const ${n} = () => {};`).join(" ");
        const src = {
          world: `const H = globalThis.__ih; export const entities = H.entities; export const componentMapOf = (id) => H.replica.st?.entities?.[id]?.c ?? null; import { drawnRecord } from ${JSON.stringify(path.join(ROOT, "client/lib/state.js"))}; export const drawnBagOf = (id) => drawnRecord(id, componentMapOf(id)); export function* bags() { for (const [k, e] of Object.entries(H.replica.st?.entities ?? {})) if (k !== '@world') yield [k, e.c]; } export const metaOf = () => null; export const avatarMounts = new Map(); export const editHolds = new Map(); export const onEditHold = () => {}; export const isEditHeld = () => false; export const behaviors = new Map();
            export const findPart = () => null; export const drawnModelOf = (id) => componentMapOf(id)?.model ?? null; export const objectNameOf = (id) => componentMapOf(id)?.label ?? id; ${noop(["mountTransform", "setBodySeat", "socketWorldPos"])}`,
          net: `const H = globalThis.__ih;
            export const net = { get myId() { return H.actor; }, get myRights() { return H.myRights; } };
            export const replica = H.replica; export const replicaActive = () => true;
            export const sendDrag = (...a) => { H.drags.push(a); };
            export const sendDragged = (ops, end = false) => { H.samples.push(JSON.parse(JSON.stringify({ ops, end }))); };
            export const dragsOf = (id) => H.drags.filter((a) => a[0] === id).length;
            export const dragsSnapshot = () => { const m = new Map(); for (const [id] of H.drags) m.set(id, (m.get(id) ?? 0) + 1); return m; };
            export const sendRequest = async (verb, args) => { H.sent.push({ verb, args: JSON.parse(JSON.stringify(args ?? {})) }); const land = () => { const r = H.W.call(verb, args, H.actor); H.sync(); return r; }; return H.wire ? new Promise((res) => H.wire.push(() => res(land()))) : land(); };
            ${noop(["requestDebug", "requestHistory", "say", "sendAnim", "sendBodyDrag", "sendLease", "sendRelayCredRequest", "sendTyping", "sendVoiceConsent"])}`,
          ui: `const H = globalThis.__ih; export const flashHint = (t) => H.hints.push(t); export const toast = (t) => H.toasts.push(t); export const escapeHtml = (s) => String(s); export const isOverlayOpen = () => false; export const html = (s, ...v) => String.raw({ raw: s }, ...v);
            export const claimStatus = (id, o = {}) => H.status.push({ id, ...o }); export const releaseStatus = (id) => { H.status = H.status.filter((c) => c.id !== id) }; export const statusShown = () => H.status.at(-1)?.id ?? null;
            ${noop(["collapseAll", "dockPins", "makeSection", "paintRangesIn", "panelFrame", "setAmbientHint"])}`,
          'confirm-center': "const H = globalThis.__ih; export const chooseCenter = async (q) => { H.asked.push(q); return H.choose; }; export const confirmCenter = async () => false; export const askCenter = async () => null;",
          core: `import * as THREE_ from ${JSON.stringify(path.join(ROOT, "client/node_modules/three/build/three.module.js"))}; export const THREE = { ...THREE_, MeshBasicNodeMaterial: THREE_.MeshBasicMaterial, LineBasicNodeMaterial: THREE_.LineBasicMaterial }; export const scene = new THREE_.Scene(); export const camera = new THREE_.PerspectiveCamera();
            export const renderer = { info: { memory: { total: 0 } }, domElement: null, xr: {} }; export const canvas = null; export const CONFIG = {}; export const report = () => {}; export const sun = null; export const ground = null; export const TSL = {}; export const BASE_PIXEL_RATIO = 1; export const XR_BOOT = false;`,
          emitters: "export const effectLookup = () => null;",
          'material-draft': "export const materialsOf = () => [];",
          'xr-ask': `export const xrActive = () => false; export const chooseXR = async () => null; export const xrAskState = () => null; ${noop(["initXRAsk", "xrAnswer"])}`,
        }[m];
        return { contents: src, loader: "js" };
      });
    },
  });
  return H;
}

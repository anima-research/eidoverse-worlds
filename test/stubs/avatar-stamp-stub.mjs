// avatar-stamp-test substitutes this for what client/lib/avatar/avatar-thumbnail.js imports: the perf stamp needs only a
// bus, the page's storage and fetch (happy-dom and the test's own), and perfscope's statsOf, which here reads the numbers
// the test put on the fake body's scene. The portrait half (a render) is never reached: the test marks it done.
const handlers = new Map();
export const bus = {
  on(t, f) { (handlers.get(t) ?? handlers.set(t, []).get(t)).push(f); },
  emit(t, p) { for (const f of handlers.get(t) ?? []) f(p); },
};
export const tee = () => {};
export const THREE = {};
export const renderer = {};
export const backendName = () => 'webgl';
export const clipFor = () => null;
export const beginWork = () => ({ phase() {}, done() {} });
export const enqueue = (f) => f();
export const renderAside = () => {};
/** perfscope.js statsOf, as the stamp calls it: the live body's numbers (the real statsOf is perfscope-test's statsOf row) */
export const statsOf = (scene) => scene.stats;
// …and for client/lib/edit/catalog.js, whose avatar section paints the rank pill: ui.js makeSection as the guard-label
// stub has it (toggle(true) runs the painter into a real element), and empty seams for the rest
export const sections = new Map();
export function makeSection(title, onOpen, { id = '' } = {}) {
  const body = document.createElement('div'); document.body.appendChild(body);
  const api = { body, isOpen: false, async toggle(force) { api.isOpen = force ?? !api.isOpen; if (api.isOpen) await onOpen?.(body); } };
  sections.set(id, api); return api;
}
export const CONFIG = { params: new URLSearchParams() };
export const report = () => {};
export const toast = () => {};
export const RIGHTS_WARNING = '';
export const flashHint = () => {};
export const libLabels = new Map();
export const sendOps = async () => ({ ok: true });
export const holdGhost = () => {};
export const createBookAtLook = async () => null;
export const paintGround = () => {};
export const paintSky = () => {};

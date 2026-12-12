// platecard-test's stand-in for base.js and xr/domquad.js: a bus that delivers, a CONFIG, and no XR quad material
export const prepareQuadMaterial = () => {};
const handlers = new Map();
export const bus = { on(t, f) { (handlers.get(t) ?? handlers.set(t, []).get(t)).push(f); }, emit(t, p) { for (const f of handlers.get(t) ?? []) f(p); } };
export const CONFIG = { name: 'tester', world: 'w', token: '', params: new URLSearchParams() };
export const tee = () => {}; export const report = () => {};

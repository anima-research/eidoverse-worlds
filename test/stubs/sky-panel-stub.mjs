// skypanel-state-test substitutes this for every module sky-panel.js imports except rows.js, override-status.js and
// shared/forecast.js (pure, used for real). `S` is the sky the test drives.
const handlers = new Map();
export const bus = {
  on(t, f) { (handlers.get(t) ?? handlers.set(t, []).get(t)).push(f); return () => {}; },
  emit(t, p) { for (const f of handlers.get(t) ?? []) f(p); },
};
export const report = (what, e) => { throw new Error(`${what}: ${e}`); };
export const defsRegistry = async () => ({ skyPresets: {}, skyClocks: { paris: { tz: 'Europe/Paris', label: 'Paris' } } });   // one clock, so the clock select has a real option to try
// edit/writes.js: the panel's commit is ONE request (sendOps([{verb: 'sky', args}])), recorded as [verb, args]
export const sendOps = async (ops) => { for (const o of [].concat(ops)) S.sent.push([o.verb, o.args]); S.beforeReply?.(); return S.reply; };   // S.reply: the authority's answer; S.beforeReply: a log that lands first
export const flashHint = () => {};

export const S = { logged: null, args: {}, previewing: false, impl: 'eidoverse', cloudQuality: 'medium', choice: null, sent: [], reply: { ok: true },
  rendering: false, degraded: false, extrasAvailable: true, cap: null, inXR: false };
/** what applySky does to the state the panel reads */
export function logSky(args) {
  S.args = { ...args }; S.logged = { args: S.args, t0: args.ts ?? Date.now() }; S.previewing = false;
  bus.emit('sky-state');
}
export const previewSky = async (args) => { S.args = { ...args }; S.previewing = true; bus.emit('sky-state'); };
export const skyArgs = () => S.args;
export const skyImpl = () => S.impl;
export const loggedSky = () => S.logged;
export const skyPreviewing = () => S.previewing;
export const skyRendering = () => S.rendering;
export const skyDegraded = () => S.degraded;
export const skyExtrasAvailable = () => S.extrasAvailable !== false;
export const getCloudQuality = () => S.cloudQuality;
export const cloudsOffByBudget = () => S.cloudsOffByBudget ?? false;
export const WEATHERS = ['clear', 'fair', 'overcast', 'rain', 'storm'];
export const CLOUDS = ['clear', 'cumulus', 'stratus', 'cirrus'];
export const SKY_WORLDS = ['earth'];
// the world's environment (sky.js applyEnvironment / previewEnvironment): S.env is what is logged, S.envPreview the panel's look
export const loggedEnvironment = () => S.env ?? {};
export const previewEnvironment = (e) => { S.envPreview = e; };
export function logEnvironment(e) { S.env = e; S.envPreview = null; bus.emit('environment-state'); }

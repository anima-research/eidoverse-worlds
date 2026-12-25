// Test stand-in for the renderer-bound edge of the settings panels' import cone — see
// test/client/settings-panels-test.ts. ONE file answers for core.js, base.js, materials.js,
// xr-panels.js, net.js, catalog.js, avatar.js, controller.js, cap-notice.js,
// assets.js and mic-toggle.js (the names never collide), so the suite drives the REAL
// ui.js / windows.js / edit/field-panels.js / presence.js / style-panel.js / video-panel.js /
// profile.js / bodies.js / my-body.js against a recorder instead of a GPU.
//
// core-stub's bus is inert (`on() {}`); these panels are wired THROUGH the bus
// (presence:me → the dock dot, avatar-worn → the bodies list), so this one is real.
export * from './core-stub.mjs';

// ---- base.js: a real bus, a named person in a named world
const handlers = new Map();
export const bus = {
  on(t, f) { (handlers.get(t) ?? handlers.set(t, []).get(t)).push(f); return () => { const l = handlers.get(t); const i = l.indexOf(f); if (i >= 0) l.splice(i, 1); }; },
  emit(t, p) { emitted.push([t, p]); for (const f of [...(handlers.get(t) ?? [])]) f(p); },
};
export const emitted = [];   // every bus.emit, in order — the suite counts xr:repaint / avatar-worn here
export const CONFIG = { params: new URLSearchParams(), name: 'tester', world: 'testworld', token: 't' };   // the real CONFIG (base.js) carries no avatar field — a stub that invents one hid a wrong header

// ---- the recorder: every setter the panels are supposed to reach lands here
export const calls = [];
const rec = (name) => (...a) => { calls.push([name, ...a]); };

// ---- xr-panels.js: the quad registry, kept so the suite can drive a panel's dispatch
export const xrPanels = new Map();
export const registerXRPanel = (p) => { xrPanels.set(p.id, p); calls.push(['registerXRPanel', p.id]); };

// ---- net.js
export const net = { joined: false };   // `avatars` arrives on the join snapshot (net.js) — the suite sets it when it simulates one
export const sendJoin = rec('sendJoin');
export const requestHistory = async () => ({ entries: [], hasMore: false });
export const replies = {};   // verb → the authority's answer (consentpanel reads the refused tries on open)
export const sendRequest = async (verb) => replies[verb] ?? { ok: false };
export const presentName = () => null;
export const personName = (id) => id;
export const guests = new Set();
export const identities = new Map();
export const remotes = new Map();
export const incomingReaches = () => [];

// ---- catalog.js
let onSwitch = null;
export const wireAvatarSwitch = (fn) => { onSwitch = fn; };
export const switchAvatar = (path, name) => { calls.push(['switchAvatar', path, name]); return onSwitch?.(path, name); };
export const setMyAvatarPath = rec('setMyAvatarPath');

// ---- upload.js
export const chooseAvatars = rec('chooseAvatars');

// ---- avatar.js
// the real Avatar (avatar.js) carries id/vrm/root — NO name, NO path; a stub that invented them hid a dead emit (review 2/5)
export const makeAvatar = async (who, path) => ({ id: who, vrm: { scene: { traverse() {} } }, root: {}, dispose() {} });
export const contributeThumbnail = rec('contributeThumbnail');

// ---- controller.js
export const armFlightForBody = () => '';   // my-body.js arms flight through this (it returns the toast to show)
export const folded = () => false;

// ---- cap-notice.js

// ---- assets.js (ui.js reads the byte ledger for the splash; video-panel.js asks whether reduced tiers can be fetched)
export const loadingItems = () => [];
export const lod = { askable: true };
export const lodNegotiable = () => lod.askable;

// ---- mic-toggle.js (ui.js's dock glyphs; nothing here toggles a real mic)
export const flipMic = rec('flipMic');
export const flipEar = rec('flipEar');
export const micLive = () => false;
export const earOn = () => false;
export const glyphPinned = () => false;
export const setGlyphPinned = rec('setGlyphPinned');
export const micGlyph = () => '';
export const micIndicatorState = () => 'off';   // main-menu.js keys the mic row's repaint on it
export const micIndicator = () => ({ state: 'off', svg: () => '' });   // main-menu.js takes the mic row's key and glyph from one read
export const earGlyph = () => '';
export const xrGlyph = () => '';
export const xrGlyphAvailable = () => false;
export const xrLive = () => false;
export const flipXr = rec('flipXr');

// base.js's 'avatar-worn' normaliser — profile.js → bodies.js reads it through this stub (VR PR)
export { wornNameOf } from '../../client/lib/base.js';
// light-rig.js: the shadowed-lamps row marks a count this GPU cannot bind (a 16-unit context: dial 8 does not fit)

import { CONFIG } from './base.js';
import { classifyDevice } from './render/device-class.js';
export const TIERS = ['low', 'medium', 'high', 'ultra'];
const KEY = 'ew-settings';
const on = { 1: true, 0: false };

/** The viewer's render settings, one row each. A row: `type` 'bool' | 'enum' (`values` cheapest first);
 *  `tiers` {low, medium, high, ultra} or one `default`; `overrides` {condition: value}, a default while a
 *  condition holds; `reload` read once when the renderer is built; `shed` {floor}, how far the governor may
 *  move an unset row; `was` / `wasMap` the old localStorage key and its spellings; `label`, `hint`, `showIf`,
 *  `hidden` for the panel. Medium is main's default for every row. */
export const SETTINGS = {
  tier: { type: 'enum', values: ['auto', ...TIERS], default: 'auto', label: 'Quality',
    hint: 'One choice for everything here that is still on Auto. Low suits phones, headsets and older laptops; High and Ultra want a strong graphics card. Anything you set yourself stays as you set it. Auto is Medium for now, on every device. A few rows need a reload, and say so.' },
  'render.backend': { type: 'enum', values: ['auto', 'webgl', 'webgpu'], default: 'auto', reload: true, was: 'ew-backend',
    label: 'Renderer' },
  'quality.fullDetail': { type: 'bool', default: false, was: 'ew-full-detail', wasMap: on,
    label: 'Keep full detail',
    hint: 'Disables automatic quality scaling when frame rate drops.' },
  'render.scale': { type: 'enum', values: [0.7, 0.85, 1], tiers: { low: 0.7, medium: 1, high: 1, ultra: 1 },
    was: 'ew-render-scale', label: 'Render scale',
    hint: 'Internal rendering resolution relative to your screen. Auto adjusts under load.' },
  'shadows.enabled': { type: 'bool', default: true, was: 'ew-shadows', wasMap: { on: true, off: false },
    label: 'Shadows',
    hint: 'Turn off cast shadows for the biggest frame-rate gain on slower GPUs.' },
  'shadows.sunResolution': { type: 'enum', values: [1024, 2048, 4096], tiers: { low: 1024, medium: 2048, high: 2048, ultra: 4096 },
    was: 'ew-shadow-res', label: 'Shadow resolution', showIf: 'shadows.enabled',
    hint: 'Sharpness of cast shadows. Changes live.' },
  'shadows.casters': { type: 'enum', values: [6, 12, 24, 48, 96], tiers: { low: 6, medium: 24, high: 48, ultra: 96 },
    was: 'ew-shadow-casters', label: 'Shadow casters', showIf: 'shadows.enabled',
    hint: 'About how many nearby objects and bodies cast shadows at once.' },
  'shadows.spotResolution': { type: 'enum', values: [512, 1024, 2048], tiers: { low: 512, medium: 1024, high: 2048, ultra: 2048 },
    shed: { floor: 512 },
    label: 'Spotlight shadow resolution', showIf: 'shadows.enabled',
    hint: 'Detail of the shadows that spotlights cast, as the size of each spot’s shadow map. 1024 is the default, and 2048 sharpens the edges at four times the memory. auto lets the engine lower it while the frame rate is struggling. Changes live.' },
  'shadows.soft': { type: 'bool', tiers: { low: false, medium: true, high: true, ultra: true }, label: 'Soft shadows by light size', showIf: 'shadows.enabled',
    hint: 'A light that a builder has given a size throws a shadow that is sharp where it touches and softer further away. Off draws those lights with the same edge as every other shadow, which costs less. It works with the WebGPU renderer only. Changes live, after a moment.' },
  'shadows.lampCount': { type: 'enum', values: [1, 2, 4, 8], tiers: { low: 1, medium: 1, high: 2, ultra: 4 }, reload: true,
    was: 'ew-lamp-shadows', label: 'Shadowed lamps', showIf: 'shadows.enabled',
    hint: 'How many lamps cast shadows at once, of the ones the world asks to (those whose light reaches the view first, then important ones; the rest still light). Each costs a shadow pass of everything its light reaches: six views for a point light, one for a spot. Set when the renderer is built, so it applies on reload.' },
  // Godot's directional_shadow_max_distance (its default 100), the viewer's here: the sun is not a thing with a setting of its own
  'shadows.sunDistance': { type: 'enum', values: [50, 100, 200], default: 100, reload: true, label: 'Sun shadow distance', showIf: 'shadows.enabled',
    hint: 'How far from you the sun still casts shadows. Nearer makes them sharper, farther lets distant buildings keep theirs. Applies on reload.' },
  'shadows.groundCue': { type: 'enum', values: ['blob', 'real'], tiers: { low: 'blob', medium: 'real', high: 'real', ultra: 'real' },
    label: 'Body shadows', showIf: 'shadows.enabled',
    hint: 'How people’s bodies meet the ground. real: each body casts a real shadow from the sun and from spotlights, chosen like any other shadow caster (see shadow casters). blob: a soft dark patch that lies on the ground under each body instead, the cheapest. A body that casts no real shadow always gets the patch. Changes live.' },
  // VRChat gives its viewers the sharpness of mirrors (Mirror Resolution) and leaves people-only to each world's maker; here both
  // are the viewer's, in one row. In a headset every mirror is drawn twice more, so it starts at people there
  'render.mirrors': { type: 'enum', values: ['off', 'people', 'half', 'full'], tiers: { low: 'people', medium: 'half', high: 'full', ultra: 'full' }, overrides: { xr: 'people' },
    label: 'Mirrors',
    hint: 'What you see in a mirror. full draws the whole room again, sharp. half does that at half the sharpness. people shows only you and the others, with plain polished metal behind. off leaves the metal alone, and costs nothing. A mirror costs something only while you are near and looking at it, and at most two work at once. In a headset, Auto shows people.' },
  // comfort, not cost alone: a world's post effects are the owner's look, and each viewer may turn them down or off (the
  // world cannot turn them back on). Applied on top of the world's values (render/post.js). The standing rule: every
  // world post effect gets a viewer control here that can only reduce it, and post.enabled off covers all of them
  'post.enabled': { type: 'bool', default: true, label: 'Post effects',
    hint: 'Screen effects a world asks for, such as glow round bright lamps and fire. Off draws every world plain: cheaper, and kinder to eyes that find them too much. A world never turns them back on for you. In a headset only glow is drawn, and only on a PC.' },
  'post.glow': { type: 'enum', values: [0, 25, 50, 75, 100], default: 100, label: 'Glow', showIf: 'post.enabled',
    hint: 'How strongly you see the glow a world asks for, as a share of what it asks: 100% is the owner\'s look, 0% none (and costs nothing). A world that asks for no glow looks the same at every setting. In a PC headset it comes in after a few smooth seconds and goes for that visit if frames drop; standalone headsets draw none.' },
  // ambient occlusion: a share of the world's ssaoIntensity, like glow's; 0% builds nothing. Off on the low tier: the pre-pass
  // draws the opaque scene a second time (one override material, but every draw call again), and WebGL 2's frame tracks
  // draw calls (render lab, 11-27). Worlds must look right without it, as with every post effect
  'post.ao': { type: 'enum', values: [0, 25, 50, 75, 100], tiers: { low: 0, medium: 100, high: 100, ultra: 100 }, label: 'Ambient occlusion', showIf: 'post.enabled',
    hint: 'How strongly you see the soft shadows a world asks for where things meet: corners, under tables, the creases of a body. A share of what it asks: 100% is the owner\'s look, 0% none, and costs nothing. It draws the scene a second time, so it costs more than glow. A world that asks for none looks the same at every setting.' },
  // screen-space bounce light: a share of the world's ssilIntensity. Off below high: 48 samples a pixel at full resolution
  // and a denoise, on top of the pre-pass AO also draws (render/ssil.js)
  'post.ssil': { type: 'enum', values: [0, 25, 50, 75, 100], tiers: { low: 0, medium: 0, high: 100, ultra: 100 }, label: 'Bounce light', showIf: 'post.enabled',
    hint: 'How strongly you see the light a world bounces from what is on screen onto what is near it (a sunlit floor tinting a wall). A share of what it asks: 100% is the owner\'s look, 0% none, and costs nothing. The most costly screen effect. A world that asks for none looks the same at every setting.' },
  // screen-space reflections: a ray a pixel on polished surfaces, and the pre-pass AO also draws. half: marched at half resolution
  'post.ssr': { type: 'enum', values: ['off', 'half', 'full'], tiers: { low: 'off', medium: 'off', high: 'half', ultra: 'full' }, label: 'Screen reflections', showIf: 'post.enabled',
    hint: 'In worlds that ask for it, polished floors and metal reflect the people and things you can see on screen. half and full set how sharply. off keeps the reflections every world has, of the sky and the room, and costs nothing. Not drawn in a headset. A world that does not ask looks the same at every setting.' },
  // the baked light of a world's gi-volume (render/gi.js). Not a post effect: a grid is a light. Off on every tier until
  // drawing it has been measured on real devices, headsets among them (cold read of 11-27)
  'gi.enabled': { type: 'bool', default: false, label: 'Global illumination',
    hint: 'Shows light from lamps bouncing off walls, floors and furniture, in rooms where a builder has baked it. Where a builder has set lamps to static, those lamps are then drawn from the bake and cost you almost nothing; with this off they are drawn live. Your browser downloads the baked light: a few kilobytes, or up to some megabytes for a room with a lightmap. It never bakes by itself. Off by default for now, because we have not measured it on headsets and laptops yet. Some graphics cards need a reload to make room for it, and then fewer lamps cast shadows. A world with no baked light looks the same either way.' },
  // a client may skip auto exposure (the low tier does: a pipeline and its measurement are a cost); worlds must look right
  // without it, which is exposure fixed at tonemapExposure × the sky's (render/autoexposure.js)
  'post.autoExposure': { type: 'bool', tiers: { low: false, medium: true, high: true, ultra: true }, label: 'Auto exposure', showIf: 'post.enabled',
    hint: 'Some worlds adapt their brightness to what you look at, as an eye does: darker towards a bright sky, brighter in a dark room, easing over a few seconds. Off keeps the world at its owner\'s fixed brightness, and costs less. A world that does not adapt looks the same either way. Not drawn in a headset.' },
  // the viewer's own brightness, in stops, on top of whatever the world and auto exposure give; not a post effect, so
  // post.enabled off leaves it in place. A world never sees or sets it. ±2 stops (R 12-09; Firestorm's exposure runs 0.5..4)
  'view.brightness': { type: 'enum', values: [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2], default: 0, label: 'Brightness',
    hint: 'Your own brightness in every world, in stops. One stop up is twice as bright, and two stops up is four times as bright. Only your view changes, and the change is live.' },
  // anisotropic filtering (render/anisotropy.js, #449): a ceiling on every texture's level, as Godot's
  // rendering/textures/default_filters/anisotropic_filtering_level and Unity's QualitySettings.anisotropicFiltering are. 4 on
  // every tier, #449's default; read once at boot so the caches only ever hold one level
  'textures.anisotropy': { type: 'enum', values: [1, 2, 4, 8, 16], default: 4, reload: true,
    was: 'ew-anisotropy', label: 'Texture filtering',
    hint: 'Keeps angled textures sharp. Default is 4×; applies on reload.' },
  'particles.density': { type: 'enum', values: ['low', 'med', 'full'], tiers: { low: 'low', medium: 'full', high: 'full', ultra: 'full' },
    shed: { floor: 'low' }, was: 'ew-particles', label: 'Particles',
    hint: 'Particle density. Auto thins effects under load.' },
  'foliage.blend': { type: 'enum', values: ['fast', 'soft'], tiers: { low: 'fast', medium: 'soft', high: 'soft', ultra: 'soft' },
    overrides: { xr: 'fast' }, was: 'ew-foliage', label: 'Foliage blending',
    hint: 'Soft blends edges smoothly; Fast skips hidden layers; Auto uses Fast in VR and Soft on desktop.' },
  'avatars.updateRate': { type: 'enum', values: ['low', 'half', 'full'], tiers: { low: 'half', medium: 'full', high: 'full', ultra: 'full' },
    shed: { floor: 'half' }, was: 'ew-avatar-detail', label: 'Avatar detail',
    hint: 'How often distant avatars update.' },
  'render.msaa': { type: 'bool', tiers: { low: false, medium: true, high: true, ultra: true }, reload: true, early: true,   // early: read before the GPU is known (core.js builds the renderer with it)
    was: 'ew-msaa', wasMap: on, label: 'Antialiasing',
    hint: '4× MSAA edge smoothing. Applies on reload.' },
  // Godot keeps MSAA and screen-space AA as two settings (rendering/anti_aliasing/quality/msaa_3d, screen_space_aa) and draws
  // the second after the tone curve, on top of the first: render/post.js draws three's SMAANode there
  // on for high and ultra: its three passes measured 0.13-0.18 ms a frame at 1920 × 1080 on an RTX 4080 (Edge WebGPU, 12-09)
  // taa (render/taa.js): off on every tier: on the 4080 it beat MSAA+SMAA at ultra on shadow crawl and edge sparkle for ~+0.5 ms, mixed at high, softer textures in motion (12-10)
  'render.screenSpaceAA': { type: 'enum', values: ['off', 'smaa', 'taa'], tiers: { low: 'off', medium: 'off', high: 'smaa', ultra: 'smaa' },
    label: 'Screen-space antialiasing',
    hint: 'smaa, on top of MSAA: finds edges in the finished picture and smooths them, so it also reaches what MSAA cannot: thin outlines, bright speckles, the grain at a soft shadow\'s edge. Costs a little each frame. taa: blends each frame with the last ones, each drawn a fraction of a pixel apart (in place of MSAA). Steadier shadow edges and less sparkle on bright edges, for about half a millisecond more; textures soften while things move, and a fast movement can leave a faint trail. Not drawn in a headset.' },
  // Godot's use_debanding, Bevy's DebandDither: on everywhere, a few ALU per pixel in the last pass (render/deband.js)
  'render.debanding': { type: 'bool', default: true, label: 'Debanding',
    hint: 'Adds a fine, still grain to the finished picture so smooth dark gradients (a floor fading into shadow, a dusk sky) show no steps. It costs almost nothing. Off shows the raw 8-bit colour steps.' },
  'sky.detail': { type: 'enum', values: ['balanced', 'high'], tiers: { low: 'balanced', medium: 'balanced', high: 'high', ultra: 'high' },
    reload: true, was: 'ew-sky-quality', label: 'Sky detail',
    hint: 'This sets how finely the sky is drawn, and high costs more than balanced. Reload the page to see the change.' },
  'sky.clouds': { type: 'enum', values: ['off', 'low', 'medium', 'high'], tiers: { low: 'low', medium: 'medium', high: 'medium', ultra: 'high' },
    was: 'ew-cloud-quality', wasMap: { off: 'off', low: 'low', medium: 'medium', high: 'high', live: 'high' }, label: 'Clouds',
    hint: 'This sets how the clouds are drawn. High draws them live in every frame and costs the most, medium and low redraw them about every ten seconds, and off draws no clouds at all. The picture may freeze for a few seconds the first time you use a setting.' },
  'grass.density': { type: 'enum', values: ['off', 'low', 'medium', 'full'], tiers: { low: 'low', medium: 'full', high: 'full', ultra: 'full' },
    was: 'ew-grass-quality', label: 'Grass',
    hint: 'This sets how much of the world’s grass is drawn. When the frame rate drops, the engine may also thin the grass, and the field then draws whichever amount is lower.' },
  'models.detail': { type: 'enum', values: ['eco', 'balanced', 'full'], tiers: { low: 'eco', medium: 'balanced', high: 'balanced', ultra: 'full' },
    shed: { floor: 'eco' }, was: 'ew-model-quality', label: 'Model detail',
    hint: 'This sets how soon models at middle distance switch to a lighter version of themselves. Eco switches sooner, and full detail never switches. Auto lets the engine switch sooner while the frame rate is low.' },
};

/** How many point lamps and spotlights are lit at once, and how many lamps may redraw their shadows in a frame, by quality tier.
 *  Not rows: how lights are drawn is about to change what these count, so nobody's choice of one is stored. ?slots=, ?spots= and
 *  ?shadowbudget= set them for a lab. The two counts are read once, when the renderer is built: every lit pixel pays for each. */
export const LIGHT_BUDGET = Object.freeze({
  low: Object.freeze({ lamps: 4, spots: 2, shadowUpdates: 1 }), medium: Object.freeze({ lamps: 8, spots: 2, shadowUpdates: 2 }),
  high: Object.freeze({ lamps: 8, spots: 2, shadowUpdates: 2 }), ultra: Object.freeze({ lamps: 8, spots: 2, shadowUpdates: 4 }),
});
export const lightBudget = () => LIGHT_BUDGET[settings.tier()];

const storeGet = (store, k) => { try { return store?.getItem(k) ?? null; } catch { return null; } };
const storePut = (store, k, v) => { try { store?.setItem(k, v); } catch { /* private mode: held for the session */ } };

export function validFor(row, v) {
  if (!row) return false;
  if (row.type === 'bool') return typeof v === 'boolean';
  return row.values.includes(v);
}

function fromOld(row, raw) {
  if (raw == null || raw === 'auto') return undefined;
  const v = row.wasMap ? row.wasMap[raw] : row.values?.find((x) => String(x) === raw);
  return validFor(row, v) ? v : undefined;
}

function readOldKeys(store) {
  const set = {};
  for (const [id, row] of Object.entries(SETTINGS)) {
    if (!row.was) continue;
    const v = fromOld(row, storeGet(store, row.was));
    if (v !== undefined) set[id] = v;
  }
  return set;
}

function parse(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}
const ours = (doc) => doc?.v === 1 && doc.set && typeof doc.set === 'object' && !Array.isArray(doc.set);

function load(store) {
  const raw = storeGet(store, KEY);
  const doc = raw == null ? null : parse(raw);
  if (ours(doc)) return doc;
  if (doc?.v != null && doc.v !== 1) return { v: doc.v, set: {} };
  const fresh = { v: 1, set: readOldKeys(store) };
  storePut(store, KEY, JSON.stringify(fresh));
  return fresh;
}

/** The settings for one page. `store` has getItem/setItem (localStorage, or a fake); `conditions` the named
 *  conditions an `overrides` entry may name ({xr: bool}); `autoTier` where Auto starts (foundDevice may move it). subscribe(id, fn) fires when effective(id) changes, and
 *  also when the source flips between viewer and tier at the same value. */
export function makeSettings({ store = null, conditions = {}, urlTier = null, autoTier = 'medium' } = {}) {
  const doc = load(store);
  const set = {};
  for (const [id, v] of Object.entries(doc.set)) if (validFor(SETTINGS[id], v)) set[id] = v;
  const cond = { ...conditions };
  const shedBy = {};
  const subs = new Map();
  const last = {};

  // a page's ?tier= (a test link for a phone or headset) wins for that load and is never stored
  let pageTier = TIERS.includes(urlTier) ? urlTier : null;
  const resolveTier = () => pageTier ?? (set.tier && set.tier !== 'auto' ? set.tier : autoTier);
  let tier = resolveTier();

  const row = (id) => {
    const r = SETTINGS[id];
    if (!r) throw new Error(`no setting ${id}`);
    return r;
  };
  const defaultOf = (id) => {
    const r = row(id);
    for (const [c, v] of Object.entries(r.overrides ?? {})) if (cond[c]) return v;
    return r.tiers ? r.tiers[tier] : r.default;
  };
  // hold(): a stack of scoped overrides (a screenshot's quality, render/shotlook.js), over the viewer's and the tier's; the newest wins
  const holds = [];
  const heldOf = (id) => { for (let i = holds.length - 1; i >= 0; i--) if (id in holds[i].values) return holds[i]; return null; };
  const get = (id) => { const h = heldOf(id); return h ? h.values[id] : id in set ? set[id] : defaultOf(id); };
  const effective = (id) => {
    const r = row(id), d = get(id);
    if (heldOf(id)) return d;
    if (id in set || !r.shed || !shedBy[id]) return d;
    return r.values[r.values.indexOf(d) - shedBy[id]];
  };
  const booted = {};
  for (const [id, r] of Object.entries(SETTINGS)) if (r.reload) booted[id] = get(id);
  const seen = (id) => `${id in set ? 'viewer' : 'tier'}:${effective(id)}:${effective(id) !== get(id)}`;
  for (const id of Object.keys(SETTINGS)) last[id] = seen(id);

  const save = (id) => {
    const now = parse(storeGet(store, KEY));
    if (now?.v != null && now.v !== 1) return;
    const out = ours(now) ? now : { v: 1, set: {} };
    if (id in set) out.set[id] = set[id]; else delete out.set[id];
    storePut(store, KEY, JSON.stringify(out));
  };
  // every subscriber runs, and every row's last value is recorded, before the first throw is rethrown (a throwing subscriber left
  // the rest unnotified and a hold unreleased: cold read S2)
  const notify = () => {
    let thrown = null;
    for (const id of Object.keys(SETTINGS)) {
      if (seen(id) === last[id]) continue;
      last[id] = seen(id);
      for (const fn of subs.get(id) ?? []) { try { fn(effective(id)); } catch (e) { thrown ??= e; } }
    }
    if (thrown) throw thrown;
  };

  return {
    get,
    effective,
    source(id) {
      row(id);
      return id in set ? 'viewer' : 'tier';
    },
    tier: () => tier,
    /** The tier Auto stands for on this device. */
    autoTier: () => autoTier,
    /** The GPU is known now: Auto starts at its class (render/device-class.js). Rows read only after this have booted with it;
     *  an `early` row that differs waits for a reload, and says so. */
    foundDevice(t) {
      if (!TIERS.includes(t) || t === autoTier) return;
      autoTier = t; tier = resolveTier();
      for (const [id, r] of Object.entries(SETTINGS)) if (r.reload && !r.early) booted[id] = get(id);
      notify();
    },
    pendingReload: (id) => !!row(id).reload && get(id) !== booted[id],
    set(id, v) {
      const r = row(id);
      if (v == null) delete set[id];
      else if (validFor(r, v)) set[id] = v;
      else return false;
      if (id === 'tier') {
        for (const k of Object.keys(shedBy)) delete shedBy[k];
        pageTier = null;   // the viewer's own choice ends the page's
        tier = resolveTier();
      }
      save(id);
      notify();
      return true;
    },
    shed(id) {
      const r = row(id);
      if (!r.shed || id in set || get('quality.fullDetail')) return false;
      const now = effective(id);
      if (r.values.indexOf(now) <= r.values.indexOf(r.shed.floor)) return false;
      shedBy[id] = (shedBy[id] ?? 0) + 1;
      notify();
      return true;
    },
    restore(id) {
      if (!shedBy[id]) return false;
      shedBy[id]--;
      notify();
      return true;
    },
    /** Hold these values over everything until the returned release (a screenshot at a tier: render/shotlook.js). Holds stack:
     *  the newest wins, and a release takes only its own away. `label` names it (held()); `ms` releases it by itself after that
     *  long. A reload row and an invalid value are never held. The release exists before any subscriber runs. */
    hold(values, { label = null, ms = 0 } = {}) {
      const h = { values: {}, label };
      for (const [id, v] of Object.entries(values ?? {})) if (SETTINGS[id] && !SETTINGS[id].reload && validFor(SETTINGS[id], v)) h.values[id] = v;
      let timer = null;
      const release = () => { if (timer) clearTimeout(timer); timer = null; const i = holds.indexOf(h); if (i < 0) return; holds.splice(i, 1); notify(); };
      holds.push(h);
      if (ms > 0) timer = setTimeout(release, ms);
      release.isTop = () => holds.at(-1) === h;   // is this hold the one in force now (the newest)?
      try { notify(); } catch (e) { release(); throw e; }
      return release;
    },
    /** The newest hold's label, or null with none. */
    held: () => holds.at(-1)?.label ?? null,
    /** A setting's value on a tier (its tier value, else its default). */
    onTier: (id, t) => { const r = row(id); return r.tiers ? r.tiers[t] : r.default; },
    setCondition(name, value) {
      cond[name] = !!value;
      notify();
    },
    subscribe(id, fn) {
      row(id);
      const l = subs.get(id) ?? subs.set(id, []).get(id);
      l.push(fn);
      return () => { const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); };
    },
  };
}

const localStore = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };
/** ?autotier=1: Auto picks low, medium or high from the device instead of medium everywhere (off until Rab has seen it, 12-22). */
export const AUTO_TIER = CONFIG.params?.get('autotier') === '1' && !CONFIG.renderer;
export const settings = makeSettings({ store: localStore(), urlTier: CONFIG.params.get('tier'),
  autoTier: AUTO_TIER ? classifyDevice({ userAgent: globalThis.navigator?.userAgent }) : 'medium' });

// bun test/client/settings-test.ts — the viewer-settings registry (client/lib/settings.js) as a pure module over a fake
// store: the medium tier is main's default for every row, an old ew-* key is read once and left in place, and the
// governor's shed / restore keep to the rows' floors and never move a row the viewer set.
import { suite } from "../gate/suite.ts";
import { makeSettings, SETTINGS, TIERS } from "../../client/lib/settings.js";

const T = suite("settings");
const check = (n: string, ok: unknown, d?: unknown) => T.check(n, ok, d);
const memStore = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); } };
};

// What main drew with when nothing was stored, read off main's own code (each key's reader at anima/main 7d35b2502).
const MAIN: Record<string, { was: string; value: unknown }> = {
  "quality.fullDetail": { was: "ew-full-detail", value: false },      // governor.js: === '1'
  "render.backend": { was: "ew-backend", value: "auto" },              // videopanel.js: || 'auto'
  "render.scale": { was: "ew-render-scale", value: 1 },                // governor.js: 'auto' draws at BASE_PIXEL_RATIO × 1
  "render.msaa": { was: "ew-msaa", value: true },                      // core.js: !== '0'
  "shadows.enabled": { was: "ew-shadows", value: true },               // lightrig.js: !== 'off'
  "shadows.sunResolution": { was: "ew-shadow-res", value: 2048 },      // lightrig.js: : 2048
  "shadows.casters": { was: "ew-shadow-casters", value: 24 },          // lightrig.js: : 24
  "shadows.lampCount": { was: "ew-lamp-shadows", value: 1 },          // lightrig.js: one casting slot (the chain's LAMP_SHADOWS_DEFAULT)
  "particles.density": { was: "ew-particles", value: "full" },         // governor.js: 'auto' = every sprite
  "avatars.updateRate": { was: "ew-avatar-detail", value: "full" },    // governor.js: 'auto' = lodBias 1
  "foliage.blend": { was: "ew-foliage", value: "soft" },               // foliage.js: 'auto' is soft off a headset
  "sky.detail": { was: "ew-sky-quality", value: "balanced" },          // sky.js: === 'high' ? 'high' : 'balanced'
  "sky.clouds": { was: "ew-cloud-quality", value: "medium" },          // sky.js: ?? 'medium'
  "grass.density": { was: "ew-grass-quality", value: "full" },         // grass_quality.js: : 'full'
  "textures.anisotropy": { was: "ew-anisotropy", value: 4 },           // anisotropy.js (#449): ANISO_DEFAULT
  "models.detail": { was: "ew-model-quality", value: "balanced" },     // lod_policy.js: 'auto' is the plain distance band
};

console.log("MEDIUM — a viewer who set nothing draws with main's defaults");
{ const s = makeSettings({ store: memStore() });
  check("no stored settings and no tier chosen: the tier is medium", s.tier() === "medium", s.tier());
  const off = Object.entries(MAIN).filter(([id, { value }]) => s.get(id) !== value || s.effective(id) !== value).map(([id]) => `${id}=${JSON.stringify(s.get(id))}`);
  check("every row's medium default is main's", off.length === 0, off);
  // ?tier= (R's phone and Quest links): the page's tier for this load only; a stored choice is not touched, a bad value is ignored
  { const st = memStore({ "ew-settings": JSON.stringify({ v: 1, set: { tier: "high" } }) }), before = st.getItem("ew-settings");
    const u = makeSettings({ store: st, urlTier: "low" }), bad = makeSettings({ store: st, urlTier: "ultraviolet" });
    check("a ?tier= on the page sets the tier for that load (low over a stored high), leaves the store as it was, and an unknown one is ignored",
      u.tier() === "low" && u.get("shadows.sunResolution") === 1024 && bad.tier() === "high" && st.getItem("ew-settings") === before, { u: u.tier(), bad: bad.tier() });
    u.set("tier", "medium"); check("…and the viewer choosing a tier in the panel then wins over it", u.tier() === "medium", u.tier()); }
  // Auto from the device (render/device-class.js, ?autotier=1): known after the renderer is built, so what the renderer itself was
  // built with (MSAA) waits for a reload, and what is read later has the new tier already; a viewer's own tier is not moved
  { const u = makeSettings({ store: memStore() }), mine = makeSettings({ store: memStore({ "ew-settings": JSON.stringify({ v: 1, set: { tier: "high" } }) }) }), strong = makeSettings({ store: memStore() }), heard: any[] = [];
    strong.foundDevice("high"); u.subscribe("shadows.casters", (v: any) => heard.push(v)); u.foundDevice("low"); mine.foundDevice("low");
    check("the device's class moves Auto, live; only what the renderer was built with waits for a reload; a tier the viewer chose stays",
      u.tier() === "low" && heard.join() === "6" && u.pendingReload("render.msaa") && strong.get("shadows.lampCount") === 2 && !strong.pendingReload("shadows.lampCount") && mine.tier() === "high" && mine.autoTier() === "low",
      { tier: u.tier(), heard, msaa: u.pendingReload("render.msaa"), lamps: [strong.get("shadows.lampCount"), strong.pendingReload("shadows.lampCount")], mine: mine.tier() }); }
  const viewer = Object.keys(MAIN).filter((id) => s.source(id) !== "tier");
  check("…and comes from the tier, not the viewer", viewer.length === 0, viewer);
  const owned = Object.entries(SETTINGS).filter(([, r]: any) => r.was).map(([id]) => id);
  const untested = owned.filter((id) => !(id in MAIN));
  check("every row with an old key has a main default above", untested.length === 0, untested);
  const tierless = Object.entries(SETTINGS).filter(([, r]: any) => r.tiers && !TIERS.every((t) => t in r.tiers)).map(([id]) => id);
  check("every tiered row names all four tiers", tierless.length === 0, tierless);
}

console.log("OLD KEYS — each old spelling is read once into ew-settings and left where it was");
{ const OLD: [string, string, string, unknown][] = [   // id, old key, raw, read as
    ["quality.fullDetail", "ew-full-detail", "1", true],
    ["render.backend", "ew-backend", "webgl", "webgl"],
    ["render.scale", "ew-render-scale", "0.85", 0.85],
    ["render.msaa", "ew-msaa", "0", false],
    ["shadows.enabled", "ew-shadows", "off", false],
    ["shadows.sunResolution", "ew-shadow-res", "4096", 4096],
    ["shadows.casters", "ew-shadow-casters", "48", 48],
    ["shadows.lampCount", "ew-lamp-shadows", "4", 4],
    ["particles.density", "ew-particles", "med", "med"],
    ["avatars.updateRate", "ew-avatar-detail", "half", "half"],
    ["foliage.blend", "ew-foliage", "fast", "fast"],
    ["sky.detail", "ew-sky-quality", "high", "high"],
    ["sky.clouds", "ew-cloud-quality", "off", "off"],
    ["sky.clouds", "ew-cloud-quality", "live", "high"],
    ["grass.density", "ew-grass-quality", "low", "low"],
    ["models.detail", "ew-model-quality", "eco", "eco"],
  ];
  const moved: string[] = [];
  for (const [id, key, raw, want] of OLD) {
    const st = memStore({ [key]: raw });
    const s = makeSettings({ store: st });
    check(`${key}=${raw} becomes the viewer's ${id} = ${JSON.stringify(want)}`, s.get(id) === want && s.source(id) === "viewer", [s.get(id), s.source(id)]);
    if (st.m.get(key) !== raw) moved.push(key);
  }
  check("every old key is left in place after the read (a rollback still finds it)", moved.length === 0, moved);
  { const st = memStore({ "ew-settings": JSON.stringify({ v: 1, set: {} }), ...Object.fromEntries(OLD.map(([, key, raw]) => [key, raw])) });
    const s = makeSettings({ store: st });
    const read = Object.keys(MAIN).filter((id) => s.source(id) !== "tier");
    check("once ew-settings exists no old key is read again, even for a row it leaves unset (every old key present, every row from the tier)", read.length === 0, read); }
  for (const [key, raw, id] of [["ew-render-scale", "auto", "render.scale"], ["ew-particles", "auto", "particles.density"], ["ew-avatar-detail", "auto", "avatars.updateRate"], ["ew-shadow-res", "333", "shadows.sunResolution"], ["ew-backend", "auto", "render.backend"], ["ew-foliage", "auto", "foliage.blend"], ["ew-model-quality", "auto", "models.detail"]]) {
    const s = makeSettings({ store: memStore({ [key]: raw }) });
    check(`${key}=${raw} is "not set": the row follows its tier`, s.source(id) === "tier" && s.get(id) === MAIN[id].value, [s.source(id), s.get(id)]);
  }
  { const v2 = JSON.stringify({ v: 2, rows: { "shadows.casters": 96 } });
    const st = memStore({ "ew-settings": v2, "ew-shadow-casters": "48" });
    const s = makeSettings({ store: st });
    check("an ew-settings of another version is left untouched, and no old key is read over it", st.m.get("ew-settings") === v2 && s.get("shadows.casters") === 24 && s.source("shadows.casters") === "tier", [st.m.get("ew-settings"), s.get("shadows.casters")]);
    s.set("shadows.casters", 6);
    check("…a choice this page makes holds for the session and is not written over it", s.get("shadows.casters") === 6 && st.m.get("ew-settings") === v2, st.m.get("ew-settings")); }
  { const st = memStore();
    const s = makeSettings({ store: st });
    const v2 = JSON.stringify({ v: 2, rows: {} });
    st.m.set("ew-settings", v2);
    s.set("shadows.casters", 6);
    check("an ew-settings of another version written after this page loaded (a newer tab) survives this page's set", st.m.get("ew-settings") === v2, st.m.get("ew-settings")); }
  { const st = memStore({ "ew-settings": JSON.stringify({ v: 1, set: [] }), "ew-shadows": "off" });
    check("an ew-settings whose set is a list is unreadable: read as a first visit", makeSettings({ store: st }).get("shadows.enabled") === false); }
  { const st = memStore({ "ew-settings": "{not json", "ew-shadows": "off" });
    check("an unreadable ew-settings is read as a first visit", makeSettings({ store: st }).get("shadows.enabled") === false); }
}

console.log("SET — checked against the row, persisted, and null goes back to the tier");
{ const st = memStore();
  const s = makeSettings({ store: st });
  check("a value outside the row is refused", s.set("shadows.casters", 7) === false && s.get("shadows.casters") === 24);
  check("a string for a number row is refused", s.set("shadows.casters", "48" as any) === false);
  check("a valid value is taken", s.set("shadows.casters", 96) === true && s.get("shadows.casters") === 96);
  check("…and persists", makeSettings({ store: st }).get("shadows.casters") === 96, st.m.get("ew-settings"));
  check("…and writes no old key", !st.m.has("ew-shadow-casters"));
  const heard: unknown[] = [];
  s.subscribe("render.scale", (v) => heard.push(v));
  s.set("render.scale", 1);
  check("a subscriber hears the viewer pin the tier's own value (the governor's cruise keys on it)", heard.length === 1 && s.source("render.scale") === "viewer", heard);
  s.set("render.scale", null);
  check("…and hears it cleared", heard.length === 2 && s.source("render.scale") === "tier", heard);
  s.set("shadows.casters", null);
  { const shared = memStore();
    const tabA = makeSettings({ store: shared }), tabB = makeSettings({ store: shared });
    tabA.set("shadows.casters", 96);
    tabB.set("render.scale", 0.85);
    const next = makeSettings({ store: shared });
    check("two tabs each set a different row: the next load keeps both choices", next.get("shadows.casters") === 96 && next.get("render.scale") === 0.85, shared.m.get("ew-settings"));
    tabB.set("render.scale", null);
    check("…and a tab clearing its row clears only that row", makeSettings({ store: shared }).get("shadows.casters") === 96 && makeSettings({ store: shared }).source("render.scale") === "tier", shared.m.get("ew-settings")); }
  check("null clears it: back to the tier", s.source("shadows.casters") === "tier" && makeSettings({ store: st }).source("shadows.casters") === "tier");
  const thrower = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  const p = makeSettings({ store: thrower });
  check("a store that throws: defaults, and values held for the session", p.get("render.msaa") === true && p.set("render.msaa", false) && p.get("render.msaa") === false);
}

console.log("SHED — the governor moves only unset rows with a floor, one notch at a time, and never below it");
{ const s = makeSettings({ store: memStore() });
  const heard: unknown[] = [];
  s.subscribe("particles.density", (v) => heard.push(v));
  check("a row without a floor is never shed", s.shed("shadows.enabled") === false && s.shed("render.scale") === false);
  check("particles shed one notch: full → med", s.shed("particles.density") && s.effective("particles.density") === "med");
  check("…get() still says the tier's value", s.get("particles.density") === "full");
  check("…to the floor: med → low", s.shed("particles.density") && s.effective("particles.density") === "low");
  check("…and no further", s.shed("particles.density") === false && s.effective("particles.density") === "low");
  check("subscribers heard each move", JSON.stringify(heard) === '["med","low"]', heard);
  check("restore climbs back one notch", s.restore("particles.density") && s.effective("particles.density") === "med");
  check("…to the tier default and stops", s.restore("particles.density") && s.restore("particles.density") === false && s.effective("particles.density") === "full");
  check("avatars stop at half", s.shed("avatars.updateRate") && s.shed("avatars.updateRate") === false && s.effective("avatars.updateRate") === "half");
  s.set("avatars.updateRate", "full");
  check("a viewer's value wins over the shed", s.effective("avatars.updateRate") === "full");
  check("a row the viewer set is never shed", s.shed("avatars.updateRate") === false);
  s.set("avatars.updateRate", null);
  check("unset while the governor holds a shed: the row goes back to the shed (avatars → half, main's 'auto' mid-shed), until the governor restores it", s.effective("avatars.updateRate") === "half", s.effective("avatars.updateRate"));
  s.shed("particles.density"); s.shed("avatars.updateRate");
  s.set("quality.fullDetail", true);
  check("keep full detail: nothing sheds while it is on (governor.js restores what was shed, lever by lever)", s.shed("models.detail") === false);
  check("…and restore still works, so the governor can give back", s.restore("particles.density") && s.effective("particles.density") === "full");
  s.set("quality.fullDetail", null);
  s.set("tier", "low");
  check("a tier change ends every shed", s.effective("avatars.updateRate") === s.get("avatars.updateRate"), [s.effective("avatars.updateRate"), s.get("avatars.updateRate")]);
}

console.log("OVERRIDES — a condition moves a default, never a viewer's value");
{ const s = makeSettings({ store: memStore() });
  const heard: unknown[] = [];
  s.subscribe("foliage.blend", (v) => heard.push(v));
  s.setCondition("xr", true);
  check("in a headset textured transparency defaults to fast (main: auto is fast while presenting)", s.effective("foliage.blend") === "fast" && heard.join() === "fast", heard);
  s.setCondition("xr", false);
  check("…and soft again after", s.effective("foliage.blend") === "soft");
  s.set("foliage.blend", "soft"); s.setCondition("xr", true);
  check("a viewer's soft stays soft in a headset", s.effective("foliage.blend") === "soft");
}

console.log("RELOAD — a reload row says when what is stored differs from what this page booted with");
{ const s = makeSettings({ store: memStore() });
  check("nothing pending at boot", !s.pendingReload("render.msaa") && !s.pendingReload("render.backend"));
  s.set("render.msaa", false);
  check("msaa off is pending", s.pendingReload("render.msaa"));
  s.set("render.msaa", true);
  check("…and back to the booted value is not", !s.pendingReload("render.msaa"));
  s.set("shadows.casters", 6);
  check("a live row is never pending", !s.pendingReload("shadows.casters"));
}


// hold (an agent's screenshot quality, render/shotlook.js): held values win over the viewer's and the tier's, live; a reload row
// is never held; the release puts back exactly what was there, and fires the subscribers both ways
{ const s = makeSettings({ store: memStore() }); s.set("post.ssil", 25);
  const seen: unknown[] = []; s.subscribe("post.ssil", (v) => seen.push(v));
  const release = s.hold({ "post.ssil": s.onTier("post.ssil", "ultra"), "render.msaa": false, "post.ao": 999 });
  const during = [s.effective("post.ssil"), s.get("render.msaa"), s.effective("post.ao")];
  release();
  check("hold: the ultra tier's bounce light over the viewer's 25% until released, then 25% again; a reload row (MSAA) and an invalid value are not held",
    during[0] === SETTINGS["post.ssil"].tiers.ultra && during[0] !== 25 && during[1] === SETTINGS["render.msaa"].tiers.medium && during[2] === SETTINGS["post.ao"].tiers.medium
      && s.effective("post.ssil") === 25 && JSON.stringify(seen) === JSON.stringify([SETTINGS["post.ssil"].tiers.ultra, 25]), JSON.stringify({ during, after: s.effective("post.ssil"), seen })); }


// holds stack (cold read S2, S8): the newest wins, a release takes only its own away, a timed one lets go by itself, and a
// subscriber that throws leaves no hold behind (the hold throws, released)
{ const s = makeSettings({ store: memStore() }); const base = s.effective("post.ssil");
  const a = s.hold({ "post.ssil": 25 }, { label: "low" }), b = s.hold({ "post.ssil": 75 }, { label: "ultra" });
  const both = [s.effective("post.ssil"), s.held()]; a(); const afterA = [s.effective("post.ssil"), s.held()]; b(); const afterB = [s.effective("post.ssil"), s.held()];
  s.hold({ "post.ssil": 50 }, { label: "high", ms: 20 }); const timed = s.effective("post.ssil");
  await (await import("../gate/wait.ts")).tryUntil("the timed hold lets go", async () => (s.held() === null ? true : undefined), { ms: 5000, step: 10 }).catch(() => null);
  const lapsed = [s.effective("post.ssil"), s.held()];
  const off = s.subscribe("post.ao", () => { throw new Error("boom"); }); let threw = false;
  try { s.hold({ "post.ao": s.effective("post.ao") === 0 ? 50 : 0 }, { label: "x" }); } catch { threw = true; } off();
  check("holds stack: the newest wins, releasing the older keeps the newer, a timed hold lets go by itself, and a throwing subscriber leaves nothing held",
    both[0] === 75 && both[1] === "ultra" && afterA[0] === 75 && afterA[1] === "ultra" && afterB[0] === base && afterB[1] === null && timed === 50 && lapsed[0] === base && lapsed[1] === null && threw && s.held() === null,
    JSON.stringify({ base, both, afterA, afterB, timed, lapsed, threw, held: s.held() })); }


// notify (cold read S-3): a subscriber that throws doesn't keep the next one from hearing the change, and the throw still surfaces
{ const s = makeSettings({ store: memStore() }); const heard: unknown[] = []; let surfaced = false;
  s.subscribe("post.glow", () => { throw new Error("first"); }); s.subscribe("post.glow", (v) => heard.push(v));
  try { s.set("post.glow", 50); } catch { surfaced = true; }
  check("notify: with the first subscriber throwing, the second still hears 50, and the throw surfaces", JSON.stringify(heard) === "[50]" && surfaced && s.effective("post.glow") === 50, JSON.stringify({ heard, surfaced })); }

T.done();

import { dec } from "./names.js";
import { qNorm, qHeading } from "../rot.js";
import { skyWithColor } from "../gradient.js";

export const idOut = (id) => dec(id) ?? id;
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const HIDDEN_WORLD = new Set(["physics-engine", "about", "bounds", "spawn"]);
const IMP = "imported:", IMP_BANS = "imported-bans:";
/** The record's derived fields (and its stamps): not components. None is a registered name, so the authority refuses a component named like one. */
export const DERIVED = new Set(["id", "pos", "q", "yaw", "scale", "scale3", "born", "actor", "ts", "placer"]);
export const fillsFromImported = (n) => !DERIVED.has(n) && n !== "parent";
/** The components on a record (its facts), without the derived fields. */
export const recordComponents = (rec) => { const out = {}; for (const k in rec ?? {}) if (!DERIVED.has(k)) out[k] = rec[k]; return out; };
export const emptyView = () => ({ entities: {}, terrain: null, terrainFeatures: {}, terrainTiles: {}, grass: null, sky: null, environment: null, ground: null, water: null, speech: null, assets: [], recentChat: [], chatTotal: 0, roles: {}, bans: {} });

/** The fold record's transform as readers hold it: {pos, q, yaw, scale (one number), scale3? ([x,y,z] when non-uniform)}.
 *  A missing or malformed part is its default (the origin, no turn, unit scale), never undefined. */
export function tf(c) {
  const t = c?.transform ?? {};
  const pos = Array.isArray(t.pos) && t.pos.length === 3 ? t.pos.slice() : [0, 0, 0];
  const q = qNorm(t.q) ?? [0, 0, 0, 1];
  const s = Array.isArray(t.scale) && t.scale.length === 3 ? t.scale : [1, 1, 1];
  const uniform = s[0] === s[1] && s[1] === s[2];
  return { pos, q, yaw: qHeading(q), scale: uniform ? s[0] : s[1], ...(uniform ? {} : { scale3: s.slice() }) };
}
/** The fold record's parent as readers hold it: {to (names.dec'd)}, or null when it stands on its own. */
export function parentOf(c) {
  const p = c?.parent;
  return p && typeof p.to === "string" ? { to: idOut(p.to) } : null;
}
/** Is this key of a fold record a component (not its model/transform/parent, not an imported:* field)? */
export const isCompKey = (k) => k !== "model" && k !== "transform" && k !== "parent" && !k.startsWith(IMP);
/** The record's component keys, as the fold spells them. */
export const compKeys = (c) => Object.keys(c ?? {}).filter(isCompKey);
/** …and its [key, value] pairs. */
export const compEntries = (c) => Object.entries(c ?? {}).filter(([k]) => isCompKey(k));
/** The record's component bag (every key but model/transform/parent/imported:*), keys names.dec'd, values cloned; undefined when empty. */
export function compOf(c) {
  let comp;
  for (const [k, v] of Object.entries(c ?? {})) {
    if (!isCompKey(k)) continue;
    (comp ??= {})[idOut(k)] = clone(v);
  }
  return comp;
}

/** The one-line adapter the editor's entry points stand behind: a fold record `c` ({transform?, model?, parent?,
 *  …components}) reads as its view; a view record (the suites' fixtures, an agent's foldRecord) passes through. A view
 *  is told by ITS invariant — viewOf always writes `pos` — never by the fold's spelling: the authority accepts
 *  `delete {component: "transform"}`, so a record may be {label} alone. The limit: a world naming a
 *  component `pos` (the door refuses the bare name: DERIVED) would be misread. */
export const isFoldRecord = (x) => !!x && typeof x === "object" && !Array.isArray(x) && x.pos === undefined;
/** A record either way: a fold record (component keys flat on it) is projected through viewOf; anything else — the OLD test
 *  shape, {pos, yaw, lib, comp: {...}} — is returned as it is. Test fixtures still build the old shape; nothing at runtime
 *  does (vocab-check pins that for shared/ client/ server/ mcpl/). An agent's foldRecord is a view (it has `pos`) and passes
 *  through too, so the fallback can't simply be deleted once the fixtures are flat. */
export const recordOf = (x, id = "") => (isFoldRecord(x) ? viewOf(id, x) : x);

export function viewOf(id, c) {
  const rec = {};
  const t = tf(c);
  rec.pos = t.pos; rec.yaw = t.yaw; rec.q = t.q; rec.scale = t.scale;
  if (t.scale3) rec.scale3 = t.scale3;
  const p = parentOf(c);
  if (p) rec.parent = p;
  for (const [k, v] of Object.entries(c)) {
    if (k === "transform" || k === "parent" || k.startsWith(IMP)) continue;
    rec[idOut(k)] = clone(v);
  }
  for (const [k, v] of Object.entries(c)) if (k.startsWith(IMP)) { const n = idOut(k.slice(IMP.length)); if (!(n in rec) && fillsFromImported(n)) rec[n] = clone(v); }
  return rec;
}

/** The world's look with a sky's retired `exposure` and `fog` read where `env` doesn't set their fields: exposure as it is, fog ×
 *  0.018 per metre (worlds stored before environment existed still hold them; the door refuses a new write). 1 was the old
 *  default and is absent's look, so it adds nothing. The translator writes an old world's environment by this too (shapes.js). */
export function environmentWithOldSky(env, sky) {
  if (env != null && (typeof env !== "object" || Array.isArray(env))) return env;
  const { exposure, fog } = sky && typeof sky === "object" ? sky : {}, add = {};
  if (Number.isFinite(exposure) && exposure !== 1 && env?.tonemapExposure === undefined) add.tonemapExposure = Math.min(16, Math.max(0, exposure));
  if (Number.isFinite(fog) && fog !== 1 && env?.fogDensity === undefined) add.fogDensity = Math.min(1, Math.max(0, Math.round(fog * 0.018 * 1e9) / 1e9));
  return Object.keys(add).length ? { ...env, ...add } : env ?? null;
}

/** The whole fold as the world view. chat: an optional recentChat window to carry (chat isn't in the fold). */
export function viewState(folded, { recentChat = [], chatTotal = 0 } = {}) {
  const st = emptyView();
  st.recentChat = clone(recentChat); st.chatTotal = chatTotal;
  for (const id of Object.keys(folded.entities ?? {})) {
    const c = folded.entities[id].c;
    if (id === "@world") {
      for (const [k, v] of Object.entries(c)) {
        if (HIDDEN_WORLD.has(k) || k.startsWith("imported-behavior:")) continue;
        if (k === "sky" || k === "environment" || k === "terrain" || k === "ground" || k === "grass" || k === "water" || k === "speech") st[k] = clone(v);
        else if (k.startsWith("terrain-feature:")) st.terrainFeatures[k.slice(16)] = clone(v);
        else if (k.startsWith("terrain-tile:")) { if (Array.isArray(v?.mm)) st.terrainTiles[k.slice(13)] = v.mm; }
        else if (k === "default-role") st.roles["*"] = clone(v);
        else if (k.startsWith("roles:")) st.roles[idOut(k.slice(6))] = clone(v);
        else if (k.startsWith(IMP_BANS)) st.bans[idOut(k.slice(IMP_BANS.length))] = clone(v);
        else if (k.startsWith("assets:")) st.assets.push(v && typeof v === "object" && Object.keys(v).length ? clone(v) : idOut(k.slice("assets:".length)));
      }
      for (const [k, v] of Object.entries(c)) if (k.startsWith(IMP)) { const n = idOut(k.slice(IMP.length)); if (st[n] == null) st[n] = clone(v); }
      st.environment = environmentWithOldSky(st.environment, st.sky); st.sky = skyWithColor(st.sky);
      continue;
    }
    st.entities[idOut(id)] = { ...viewOf(id, c), born: folded.entities[id].born };
  }
  return st;
}

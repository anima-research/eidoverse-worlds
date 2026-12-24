// gibake — a gi-volume's stored bake: the file (its reader and writer) and what makes it out of date. Pure: the server checks an
// upload with it, a page writes, reads and judges one with it, an agent's inspect judges one. The why is docs/design/STORED-GI-BAKE.md.
//
// Little-endian: 'EIGI'; u16 version; u16 how many things are listed; u16 × 3 probes along x, y, z; u16 0; 8 bytes, the volume's
// settings hashed; 8 bytes each listed thing; then each probe (x fastest, then y, then z), nine L2 spherical harmonic
// coefficients of r, g, b as half floats, in the frame of the thing that holds the volume.
// Version 2, written only by a bake that holds a static lamp (light.bakeMode): the u16 that was 0 counts the static lamps whose
// own light is in the probes; after the settings come 32 bytes, the sha256 of the bake's lightmap (shared/gilightmap.js; zeros:
// none); and after the listed things, 8 bytes for each of those lamps (its hash, one of the listed). The count's top bit: every lamp
// in the bake burns by day (light.daytime full), so its light is drawn at noon too; without it the light dims by day.
import { sha256Bytes } from "./protocol/hash.js";
import { r3 } from "./protocol/round.js";   // a millimetre; JSON writes -0 as 0
import { worldPose, offChain } from "./protocol/simlayer.js";
import { qRotate, qConj, qMul } from "./rot.js";

export const MAGIC = "EIGI", VERSION = 2, COEFFICIENTS = 27, MAX_PROBES = 1000, MAX_LISTED = 4096;
const HEAD = 24, MAP = 32, headOf = (version) => HEAD + (version === 2 ? MAP : 0), BURNS = 0x8000;
/** The longest file there can be, in bytes: what the server reads of one before it says no. */
export const MAX_BYTES = HEAD + MAP + 2 * 8 * MAX_LISTED + 2 * COEFFICIENTS * MAX_PROBES;
const enc = new TextEncoder(), hash8 = (s) => sha256Bytes(enc.encode(s)).slice(0, 16);   // 8 bytes, as hex

/** {counts: [x, y, z], settings, listed: [hash], sh: Uint16Array (probes × 27), direct?: [hash] (the static lamps whose own light
 *  the probes hold), lightmap?: "sha256:<hex>", burns?: every lamp in it burns by day} → the file's bytes: version 1 unless it holds one of the last three. */
export function encodeBake({ counts, settings, listed, sh, direct = [], lightmap = null, burns = false }) {
  const version = direct.length || lightmap || burns ? 2 : 1, head = headOf(version);
  const out = new Uint8Array(head + 8 * (listed.length + direct.length) + 2 * sh.length), v = new DataView(out.buffer);
  const put = (hexes, at) => hexes.forEach((h, i) => { for (let k = 0; k < h.length / 2; k++) out[at + (h.length / 2) * i + k] = parseInt(h.slice(2 * k, 2 * k + 2), 16); });
  out.set(enc.encode(MAGIC)); v.setUint16(4, version, true); v.setUint16(6, listed.length, true); counts.forEach((n, i) => v.setUint16(8 + 2 * i, n, true)); v.setUint16(14, direct.length | (burns ? BURNS : 0), true);
  put([settings], 16); if (lightmap) put([lightmap.slice(7)], HEAD); put(listed, head); put(direct, head + 8 * listed.length);
  sh.forEach((x, i) => v.setUint16(head + 8 * (listed.length + direct.length) + 2 * i, x, true));
  return out;
}
/** The file at `address` ("sha256:<hex>") from its bytes: {bake} | {error}. */
export function readBake(bytes, address) {
  if (`sha256:${sha256Bytes(bytes)}` !== address) return { error: "its file is not the one it names" };
  const bake = decodeBake(bytes); return bake.error ? { error: bake.error } : { bake };
}
/** The bytes read back as encodeBake took them ({counts, settings, listed, sh, direct, lightmap, burns}), or {error}. Everything is
 *  checked: a file is a stranger's until then. */
export function decodeBake(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEAD || String.fromCharCode(...bytes.subarray(0, 4)) !== MAGIC) return { error: "not a baked light file" };
  const version = v.getUint16(4, true); if (version !== 1 && version !== 2) return { error: `baked light of version ${version}; this reads 1 and ${VERSION}` };
  const n = v.getUint16(6, true), counts = [8, 10, 12].map((o) => v.getUint16(o, true)), probes = counts[0] * counts[1] * counts[2], tail = v.getUint16(14, true), d = tail & ~BURNS, head = headOf(version);
  if (counts.some((c) => c < 2) || probes > MAX_PROBES) return { error: `${counts.join(" × ")} light probes: at least 2 a side, at most ${MAX_PROBES} in all` };
  if (n > MAX_LISTED || d > n || (version === 1 && tail !== 0) || bytes.length !== head + 8 * (n + d) + 2 * COEFFICIENTS * probes) return { error: "its length is not what its header says" };
  const hex = (o, len = 8) => Array.from(bytes.subarray(o, o + len), (b) => b.toString(16).padStart(2, "0")).join(""), at = head + 8 * (n + d);
  const sh = new Uint16Array(COEFFICIENTS * probes); for (let i = 0; i < sh.length; i++) { sh[i] = v.getUint16(at + 2 * i, true); if ((sh[i] & 0x7c00) === 0x7c00) return { error: "a light value in it is not a finite number" }; }
  const listed = Array.from({ length: n }, (_, i) => hex(head + 8 * i)), direct = Array.from({ length: d }, (_, i) => hex(head + 8 * (n + i)));
  if (direct.some((h) => !listed.includes(h))) return { error: "it names a lamp it does not list" };
  const map = version === 2 ? hex(HEAD, MAP) : "";
  return { counts, settings: hex(16), listed, sh, direct, lightmap: /[^0]/.test(map) ? `sha256:${map}` : null, burns: tail !== d };
}

// ---- what moves is in no bake ----
const isMotion = (k) => k === "motion" || k.startsWith("motion:");
/** Do these components move the whole thing (carried, simulated, opened, in motion)? An openable that names a part and a motion
 *  that names a node move only that. Godot's gi_mode has the maker say Static or Dynamic; here the components already do. */
export const movesWhole = (c) => !!c && ((c.grabbable !== undefined && c.grabbable?.enabled !== false) || (c.openable !== undefined && typeof c.openable?.part !== "string")
  || c.physics?.kind === "dynamic" || c.physics?.kind === "kinematic" || Object.keys(c).some((k) => isMotion(k) && typeof c[k]?.node !== "string"));
/** Does thing `id` move, by itself or with what it hangs under? `things`: the view's (or fold components) by id. */
export function moves(things, id) { for (let k = id, n = 0; k && n < 33; k = things?.[k]?.parent?.to, n++) if (movesWhole(things?.[k])) return true; return false; }
/** The names of a thing's nodes that move while it stands still. */
export const movingParts = (c) => [...(typeof c?.openable?.part === "string" ? [c.openable.part] : []), ...Object.keys(c ?? {}).filter((k) => isMotion(k) && typeof c[k]?.node === "string").map((k) => c[k].node)];

// ---- the volumes ----
const fin = Number.isFinite, vec = (x, n) => Array.isArray(x) && x.length === n && x.every(fin);
const clamp = (x, lo, hi, d) => (fin(x) ? Math.min(hi, Math.max(lo, x)) : d);   // the registry's ranges (componentspec gi-volume)
/** The volumes in a fold (zone.js foldOfView): [{id, center, q, size, energy, spacing, bounces, blend, bake}]. `size` is the
 *  zone's box as it stands, along its own axes, `q` its turn. */
export function giVolumesOf(st) {
  const out = [];
  for (const id of Object.keys(st?.entities ?? {}).sort()) {
    const c = st.entities[id].c, g = c["gi-volume"];
    if (id === "@world" || !g || typeof g !== "object" || c.zone?.shape !== "box" || c.zone.global === true || !vec(c.zone.size, 3) || offChain(st, id)) continue;
    const pose = worldPose(st, id); if (!pose) continue;
    const scale = vec(pose.scale, 3) ? pose.scale.map(Math.abs) : [1, 1, 1];
    out.push({ id, center: [...pose.pos], q: vec(pose.q, 4) ? pose.q : [0, 0, 0, 1], size: c.zone.size.map((x, i) => Math.abs(x) * scale[i]), bake: typeof g.bake === "string" ? g.bake : null,
      energy: clamp(g.energy, 0, 16, 1), spacing: clamp(g.spacing, 0.25, 8, 1.5), bounces: Math.round(clamp(g.bounces, 0, 2, 1)), blend: clamp(c.zone.blend, 0, 1e3, 0) });
  }
  return out;
}

// ---- what a bake saw, and whether it is still so ----
/** The drafts that change how a surface looks, `shader` under its name now and the one it is promoted to. */
export const LOOK_DRAFT = /^(hesperus\/material|(antra\/)?shader)(:|$)/;
const LOOKS = new Set(["model", "mesh", "structure", "material", "picture"]);
const LIGHT = ["kind", "color", "intensity", "range", "decay", "angle", "inner"];   // what of a lamp the bake reads; and, where it is full, its daytime
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const MARGIN = 1;   // m round the box, as the bake's own reach for meshes (static-room.js)

/** The volume's settings a bake is made with, hashed: a change to any asks for a new one. Not energy: that is × the finished bake. */
export const settingsOf = ({ size, spacing, bounces }) => hash8(JSON.stringify([size.map(r3), spacing, bounces]));
/** The box alone, hashed: on every bake's list, so one whose spacing or bounces changed is known to fit its box still. */
const boxHash = ({ size }) => hash8(JSON.stringify(["box", size.map(r3)]));
/** Every still thing that could be in a volume's bake, as the world's data has it: [{id, hash, sure}].
 *  `vol`: one of giVolumesOf's. `hash`: where the thing stands in the volume's frame and what it is, never
 *  its id (a copy of a room is the same room). `sure`: from the data alone it is in the bake: it stands in the box or near it,
 *  or its light reaches it. A lamp whose bakeMode is disabled is no lamp here. `lamp`: null, or its bakeMode ("dynamic" | "static"), `inside`:
 *  its origin is in the box; a static lamp that shines through a picture counts as dynamic, since a bake cannot draw the picture; a static one hashes apart from a dynamic one (a bake made while it was dynamic holds none of its direct light). */
export function roomThings(st, { center, q: turn, size }) {
  const out = [], es = st?.entities ?? {}, back = qConj(turn), still = new Map();
  const stands = (id) => { if (!still.has(id)) { still.set(id, true); const c = es[id]?.c, up = c?.parent?.to; still.set(id, !movesWhole(c) && c?.hidden !== true && (!up || !es[up] || stands(up))); } return still.get(id); };
  for (const id of Object.keys(es)) {
    const c = es[id].c; if (id === "@world") continue;
    const looks = Object.keys(c).filter((k) => LOOKS.has(k) || LOOK_DRAFT.test(k)).sort(), lamp = c.light && c.light.kind !== "directional" && c.light.bakeMode !== "disabled" ? c.light : null;
    if (!lamp && !looks.some((k) => k === "model" || k === "mesh" || k === "structure" || k === "picture")) continue;
    if (!stands(id) || offChain(st, id)) continue;
    const p = worldPose(st, id); if (!p) continue;
    const d = qRotate(back, p.pos.map((x, i) => x - center[i])), away = Math.hypot(...d.map((x, i) => Math.max(0, Math.abs(x) - size[i] / 2)));
    let q = qMul(back, p.q ?? [0, 0, 0, 1]).map(r3); const lead = q.find((x) => x !== 0); if (lead < 0) q = q.map((x) => (x === 0 ? 0 : -x));   // a turn has two spellings
    const what = [d.map(r3), q, (p.scale ?? [1, 1, 1]).map(r3), looks.map((k) => [k, sorted(c[k])]), lamp && LIGHT.map((k) => lamp[k] ?? null), movingParts(c), ...(lamp?.bakeMode === "static" ? ["static"] : []), ...(lamp?.projector ? [["projector", lamp.projector]] : []), ...(lamp?.daytime === "full" ? ["full"] : [])];
    out.push({ id, hash: hash8(JSON.stringify(what)), lamp: lamp ? (lamp.bakeMode === "static" && !lamp.projector ? "static" : "dynamic") : null, inside: away === 0, sure: (looks.length > 0 && away <= MARGIN) || (!!lamp && away <= (lamp.range ?? 10) + MARGIN) });
  }
  return out;
}
/** The ids of the static lamps whose light a bake holds as they stand now: listed in it, unchanged. Only these may go undrawn where it is shown. */
export const bakedLamps = (things, bake) => { const then = new Set(bake.direct ?? []); return things.filter((t) => t.lamp === "static" && then.has(t.hash)).map((t) => t.id); };
/** The static lamps a new bake takes whole, direct light and all: [{id, hash}]. One standing outside the box is baked as a dynamic
 *  lamp is: the probes end at the box, and what it lights beyond them would go dark. */
export const lampsToBake = (things) => things.filter((t) => t.lamp === "static" && t.inside);
/** The list a new bake carries: its box, every sure thing, and whatever else it saw (`seen`: ids, a big model whose origin is far off). */
export const listFor = (vol, things, seen) => [...new Set([boxHash(vol), ...things.filter((t) => t.sure || seen.has(t.id)).map((t) => t.hash)])].sort();
/** Can a bake be drawn in this volume, out of date or not? Its light probes stand where the box was when it was made. */
export const fitsBox = (bake, vol) => bake.settings === settingsOf(vol) || bake.listed.includes(boxHash(vol));
/** Where volume `id`'s stored bake stands, for its card and an agent's inspect: {is: "none" | "baked" | "stale" (still drawn) |
 *  "refused" (not drawn), why?}. `file`: readBake's answer. */
export function bakeStanding(st, id, file) {
  if (!st.entities[id]?.c["gi-volume"]?.bake) return { is: "none" };
  const vol = giVolumesOf(st).find((v) => v.id === id); if (!vol) return { is: "refused", why: "it is switched off" };
  if (file.error) return { is: "refused", why: file.error };
  const { bake } = file; if (!fitsBox(bake, vol)) return { is: "refused", why: "its box was resized" };
  if (bake.settings !== settingsOf(vol)) return { is: "stale", why: "probe settings changed" };
  const things = roomThings(st, vol), now = new Set([boxHash(vol), ...things.map((t) => t.hash)]), then = new Set(bake.listed);
  if (bake.listed.some((h) => !now.has(h))) return { is: "stale", why: "something changed or is gone" };
  return things.some((t) => t.sure && !then.has(t.hash)) ? { is: "stale", why: "something new is there" } : { is: "baked" };
}

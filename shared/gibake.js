// gibake — a gi-volume's stored bake: the file (its reader and writer) and what makes it out of date. Pure: the server checks an
// upload with it, a page writes, reads and judges one with it. The why is docs/design/STORED-GI-BAKE.md.
//
// Little-endian: 'EIGI'; u16 version; u16 how many things are listed; u16 × 3 probes along x, y, z; u16 0; 8 bytes, the volume's
// settings hashed; 8 bytes each listed thing; then each probe (x fastest, then y, then z), nine L2 spherical harmonic
// coefficients of r, g, b as half floats, in the frame of the thing that holds the volume.
import { sha256Bytes } from "./protocol/hash.js";
import { r3 } from "./protocol/round.js";   // a millimetre; JSON writes -0 as 0
import { worldPose, offChain } from "./protocol/simlayer.js";
import { qRotate, qConj, qMul } from "./rot.js";

export const MAGIC = "EIGI", VERSION = 1, COEFFICIENTS = 27, MAX_PROBES = 1000, MAX_LISTED = 4096;
const HEAD = 24;
/** The longest file there can be, in bytes: what the server reads of one before it says no. */
export const MAX_BYTES = HEAD + 8 * MAX_LISTED + 2 * COEFFICIENTS * MAX_PROBES;
const enc = new TextEncoder(), hash8 = (s) => sha256Bytes(enc.encode(s)).slice(0, 16);   // 8 bytes, as hex

/** {counts: [x, y, z], settings, listed: [hash], sh: Uint16Array (probes × 27)} → the file's bytes. */
export function encodeBake({ counts, settings, listed, sh }) {
  const out = new Uint8Array(HEAD + 8 * listed.length + 2 * sh.length), v = new DataView(out.buffer);
  out.set(enc.encode(MAGIC)); v.setUint16(4, VERSION, true); v.setUint16(6, listed.length, true); counts.forEach((n, i) => v.setUint16(8 + 2 * i, n, true));
  [settings, ...listed].forEach((h, i) => { for (let k = 0; k < 8; k++) out[HEAD - 8 + 8 * i + k] = parseInt(h.slice(2 * k, 2 * k + 2), 16); });
  sh.forEach((x, i) => v.setUint16(HEAD + 8 * listed.length + 2 * i, x, true));
  return out;
}
/** The bytes read back as encodeBake took them, or {error}. Everything is checked: a file is a stranger's until then. */
export function decodeBake(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEAD || String.fromCharCode(...bytes.subarray(0, 4)) !== MAGIC) return { error: "not a baked light file" };
  if (v.getUint16(4, true) !== VERSION) return { error: `baked light of version ${v.getUint16(4, true)}; this reads ${VERSION}` };
  const n = v.getUint16(6, true), counts = [8, 10, 12].map((o) => v.getUint16(o, true)), probes = counts[0] * counts[1] * counts[2];
  if (counts.some((c) => c < 2) || probes > MAX_PROBES) return { error: `${counts.join(" × ")} light probes: at least 2 a side, at most ${MAX_PROBES} in all` };
  if (n > MAX_LISTED || v.getUint16(14, true) !== 0 || bytes.length !== HEAD + 8 * n + 2 * COEFFICIENTS * probes) return { error: "its length is not what its header says" };
  const hex = (o) => Array.from(bytes.subarray(o, o + 8), (b) => b.toString(16).padStart(2, "0")).join("");
  const sh = new Uint16Array(COEFFICIENTS * probes); for (let i = 0; i < sh.length; i++) { sh[i] = v.getUint16(HEAD + 8 * n + 2 * i, true); if ((sh[i] & 0x7c00) === 0x7c00) return { error: "a light value in it is not a finite number" }; }
  return { counts, settings: hex(16), listed: Array.from({ length: n }, (_, i) => hex(HEAD + 8 * i)), sh };
}

// ---- what moves is in no bake ----
const isMotion = (k) => k === "motion" || k.startsWith("motion:");
/** Do these components move the whole thing (carried, simulated, opened, in motion)? An openable that names a part and a motion
 *  that names a node move only that. Godot's gi_mode has the maker say Static or Dynamic; here the components already do. */
export const movesWhole = (c) => !!c && ((c.grabbable !== undefined && c.grabbable?.enabled !== false) || (c.openable !== undefined && typeof c.openable?.part !== "string")
  || c.physics?.kind === "dynamic" || c.physics?.kind === "kinematic" || Object.keys(c).some((k) => isMotion(k) && typeof c[k]?.node !== "string"));
/** The names of a thing's nodes that move while it stands still. */
export const movingParts = (c) => [...(typeof c?.openable?.part === "string" ? [c.openable.part] : []), ...Object.keys(c ?? {}).filter((k) => isMotion(k) && typeof c[k]?.node === "string").map((k) => c[k].node)];

// ---- what a bake saw, and whether it is still so ----
/** The drafts that change how a surface looks, `shader` under its name now and the one it is promoted to. */
export const LOOK_DRAFT = /^(hesperus\/material|(antra\/)?shader)(:|$)/;
const LOOKS = new Set(["model", "mesh", "structure", "material", "picture"]);
const LIGHT = ["kind", "color", "intensity", "range", "decay", "angle", "inner"];   // what of a lamp the bake reads (daytime dims it when it is drawn)
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const MARGIN = 1;   // m round the box, as the bake's own reach for meshes (static-room.js)

/** The volume's settings a bake is made with, hashed: a change to any asks for a new one. `size`: its box in metres, as it stands. Not energy: that is × the finished bake. */
export const settingsOf = ({ size, spacing, bounces }) => hash8(JSON.stringify([size.map(r3), spacing, bounces]));
/** Every still thing that could be in a volume's bake, as the world's data has it: [{id, hash, sure}]. `at`: the volume's {pos, q}, `size`
 *  its box. `hash`: where the thing stands in the volume's frame and what it is, never its id (a copy of a room is the same
 *  room). `sure`: from the data alone it is in the bake: it stands in the box or near it, or its light reaches it. */
export function roomThings(st, at, size) {
  const out = [], es = st?.entities ?? {}, back = qConj(at.q), still = new Map();
  const stands = (id) => { if (!still.has(id)) { still.set(id, true); const c = es[id]?.c, up = c?.parent?.to; still.set(id, !movesWhole(c) && c?.hidden !== true && (!up || !es[up] || stands(up))); } return still.get(id); };
  for (const id of Object.keys(es)) {
    const c = es[id].c; if (id === "@world") continue;
    const looks = Object.keys(c).filter((k) => LOOKS.has(k) || LOOK_DRAFT.test(k)).sort(), lamp = c.light && c.light.kind !== "directional" ? c.light : null;
    if (!lamp && !looks.some((k) => k === "model" || k === "mesh" || k === "structure" || k === "picture")) continue;
    if (!stands(id) || offChain(st, id)) continue;
    const p = worldPose(st, id); if (!p) continue;
    const d = qRotate(back, p.pos.map((x, i) => x - at.pos[i])), away = Math.hypot(...d.map((x, i) => Math.max(0, Math.abs(x) - size[i] / 2)));
    let q = qMul(back, p.q ?? [0, 0, 0, 1]).map(r3); const lead = q.find((x) => x !== 0); if (lead < 0) q = q.map((x) => (x === 0 ? 0 : -x));   // a turn has two spellings
    const what = [d.map(r3), q, (p.scale ?? [1, 1, 1]).map(r3), looks.map((k) => [k, sorted(c[k])]), lamp && LIGHT.map((k) => lamp[k] ?? null), movingParts(c)];
    out.push({ id, hash: hash8(JSON.stringify(what)), sure: (looks.length > 0 && away <= MARGIN) || (!!lamp && away <= (lamp.range ?? 10) + MARGIN) });
  }
  return out;
}
/** The list a new bake carries: every sure thing, and whatever else it saw (`seen`: ids, a big model whose origin is far off). */
export const listFor = (things, seen) => [...new Set(things.filter((t) => t.sure || seen.has(t.id)).map((t) => t.hash))].sort();
/** Is a bake still the room's? null: yes; else why not. */
export function whyStale(bake, settings, things) {
  if (bake.settings !== settings) return "the volume's own settings changed";
  const now = new Set(things.map((t) => t.hash)), then = new Set(bake.listed);
  if (bake.listed.some((h) => !now.has(h))) return "something in it changed or is gone";
  return things.some((t) => t.sure && !then.has(t.hash)) ? "something new stands in it" : null;
}

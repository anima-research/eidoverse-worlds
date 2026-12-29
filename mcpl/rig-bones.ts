import { glbJson, humanBones, stature, GLB_MAX_JSON } from "./rig.ts";
import { CONTACT_POINTS, contactsFromGltf, gltfMeshBox, bodyHalfWidthFromGltf, type ContactPoint } from "../shared/contact.js";
import { bodyTagsFromGltf, taggedBodyMeshHeight } from "../shared/body-tags.js";
import { nameFromAvatarPath } from "../shared/seat-core.js";
import { setOwn } from "../shared/humanoid.js";
import { WORLD_READ_MS } from "./agent-result.ts";

export type RigBones = {
  /** every skin joint, humanoid bone, or named node (for unskinned non-humanoid GLBs), by node name */
  bones: string[];
  /** raw node name -> VRM humanoid name, for the rig's humanoid bones */
  humanoidOf: Record<string, string>;
  /** the ancestors of hips (Root, Armature): placed from hips every frame, not poseable */
  aboveHips: string[];
};

/** What the door reads from a body's header: its rig and its stature, from one read, and the parsed glTF JSON they
 *  came from (physics.ts builds its stand-in skeleton from it: the skeleton is in the JSON, never in the BIN chunk). */
type Reading = {
  rig: RigBones | null;
  height: number | null;
  halfWidth: number | null;
  gltf: any | null;
  contacts: Record<string, ContactPoint> | null;
  bodyTags: ReturnType<typeof bodyTagsFromGltf> | null;
};
const NOTHING: Reading = { rig: null, height: null, halfWidth: null, gltf: null, contacts: null, bodyTags: null };
/** Maximum cached header readings per process (LRU): bounds memory across re-exports and reconnects (#330). */
export const READINGS_CAP = 64;
const readings = new Map<string, Promise<Reading>>();
const settledNow = new Map<string, Reading>();

/** Stable refusal for a malformed or truncated model: kept for this version instead of re-fetched on every call. */
export class ModelRefusal extends Error {}

function readingOf(httpBase: string, avatarPath: string): Promise<Reading> {
  const path = avatarPath.split("?")[0];
  if (!path) return Promise.resolve(NOTHING);
  const key = `${httpBase}/library/${avatarPath}`;
  let p = readings.get(key);
  if (p) {
    readings.delete(key);
    readings.set(key, p);
    return p;
  }
  const read = headerAndJson(`${httpBase}/library/${path}`).then((buf) => {
    let g: any = null;
    try { g = buf && glbJson(buf); } catch { }
    if (!g || typeof g !== "object") return NOTHING;
    const or = <T,>(f: () => T) => { try { return f(); } catch { return null; } };
    const bodyTags = or(() => bodyTagsFromGltf(g));
    const height = or(() => stature(g)) ?? taggedBodyMeshHeight(bodyTags, or(() => gltfMeshBox(g)));
    const halfWidth = or(() => bodyHalfWidthFromGltf(g));
    return { rig: or(() => rigFromGltf(g)), height, halfWidth, gltf: g, contacts: or(() => contactsFromGltf(g)), bodyTags };
  });
  const settled: Promise<Reading> = read.then((r) => {
    if (readings.get(key) === settled) settledNow.set(key, r);
    return r;
  }, (e) => {
    if (!(e instanceof ModelRefusal) && readings.get(key) === settled) readings.delete(key);
    throw e;
  });
  while (readings.size >= READINGS_CAP) {
    const oldest = readings.keys().next().value;
    if (oldest === undefined) break;
    readings.delete(oldest);
    settledNow.delete(oldest);
  }
  readings.set(key, p = settled);
  return p;
}

/** Forget every reading of this server's avatar `name` (or its exact `avatarPath`, catching def-repointed and .glb bodies): its bytes changed (avatar-updated). */
export function forgetReadings(httpBase: string, name: string, avatarPath?: string) {
  const prefix = `${httpBase}/library/`;
  const bare = avatarPath ? avatarPath.split("?")[0] : "";
  for (const key of readings.keys()) {
    if (!key.startsWith(prefix)) continue;
    const rel = key.slice(prefix.length).split("?")[0];
    if ((bare && rel === bare) || (name && nameFromAvatarPath(key) === name)) {
      readings.delete(key);
      settledNow.delete(key);
    }
  }
}

/** Synchronous peek of a cached avatar's unscaled horizontal half-width (null if not yet fetched). */
export function cachedBodyHalfWidth(httpBase: string, avatarPath: string): number | null {
  if (!avatarPath || !httpBase) return null;
  return settledNow.get(`${httpBase}/library/${avatarPath}`)?.halfWidth ?? null;
}

/** Synchronous peek of what shared/reach-order.js needs to know of a cached avatar: its contact points and its reach chains (the
 *  humanoid points while it isn't fetched). */
export function cachedReachProfile(httpBase: string, avatarPath: string) {
  const r = settledNow.get(`${httpBase}/library/${avatarPath}`);
  return { specs: r?.contacts ?? CONTACT_POINTS, chains: r?.bodyTags?.ok ? r.bodyTags.chains : null };
}

export function bodyHalfWidthFor(httpBase: string, avatarPath: string): Promise<number | null> {
  return readingOf(httpBase, avatarPath).then((r) => r.halfWidth, () => null);
}

/** The parsed glTF JSON of this server's avatar file, from the same cached read as its rig and stature: null for a
 *  file with none (kept); rejects when the download fails, which may pass (not kept, so the next call asks again). */
export function gltfFor(httpBase: string, avatarPath: string): Promise<any | null> {
  return readingOf(httpBase, avatarPath).then((r) => r.gltf);
}

export function rigBonesFor(httpBase: string, avatarPath: string): Promise<RigBones | null> {
  return readingOf(httpBase, avatarPath).then((r) => r.rig, () => null);
}

/** Body-advertised contact points (`extras.eidoverse.contacts`, humanoid defaults, or bounds fallback) from the same cached header read. */
export function contactsFor(httpBase: string, avatarPath: string): Promise<Record<string, ContactPoint> | null> {
  return readingOf(httpBase, avatarPath).then((r) => r.contacts, () => null);
}

/** Parsed BodyTagMap (`shared/body-tags.js`) from the same cached header read. */
export function bodyTagsFor(httpBase: string, avatarPath: string): Promise<ReturnType<typeof bodyTagsFromGltf> | null> {
  return readingOf(httpBase, avatarPath).then((r) => r.bodyTags, () => null);
}

/** A GLB's header and JSON chunk, the bytes server/vrm-height.ts reads from disk: 20 bytes say how long the JSON
 *  chunk is, past GLB_MAX_JSON refused. Identity-encoded so /library answers ranged instead of gzipping the whole
 *  file; a server that ignores Range answers 200 (or an oversized 206), of which only the header and JSON chunk are
 *  read off the stream before it is cancelled and aborted, so the deadline and memory never cover a multi-megabyte
 *  body. Throws when the download fails, which may pass; ModelRefusal for a stably truncated body; null for a file
 *  this won't read (or 404/410/416 unless notFoundThrows is set). */
export async function headerAndJson(url: string, opts: { timeoutMs?: number; notFoundThrows?: boolean; cache?: RequestCache } = {}): Promise<Uint8Array | null> {
  const { timeoutMs = WORLD_READ_MS, notFoundThrows = false, cache } = opts;
  const upTo = (end: number) => fetch(url, {
    ...(cache ? { cache } : {}),
    headers: { Range: `bytes=0-${end}`, "Accept-Encoding": "identity" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const head = await upTo(19);
  if (!head.ok) {
    letGo(head);
    if (!notFoundThrows && (head.status === 404 || head.status === 410 || head.status === 416)) return null;
    throw new Error(`the world server answered ${head.status}`);
  }
  if (head.status !== 206) return prefixOf(head);
  const buf = await readAtMost(head, 20);
  if (buf.length < 20) return buf.length >= 4 && new DataView(buf.buffer, buf.byteOffset).getUint32(0, true) !== GLB_MAGIC ? buf : null;
  const dv = new DataView(buf.buffer, buf.byteOffset);
  if (dv.getUint32(0, true) !== GLB_MAGIC) return buf;   // not a GLB: glbJson says what it is
  const len = dv.getUint32(12, true);
  if (len > GLB_MAX_JSON) return null;
  const body = await upTo(19 + len);
  if (!body.ok) { letGo(body); throw new Error(`the world server answered ${body.status}`); }
  const all = body.status === 206 ? await readAtMost(body, 20 + len) : await prefixOf(body);
  if (!all || all.length < 20) throw new Error("the model changed while it was read");
  const dv2 = new DataView(all.buffer, all.byteOffset);
  if (dv2.getUint32(0, true) !== GLB_MAGIC || dv2.getUint32(12, true) !== len) throw new Error("the model changed while it was read");
  if (all.length < 20 + len) throw new ModelRefusal("the file is shorter than its own header says");
  return all;
}
const GLB_MAGIC = 0x46546c67;   // "glTF"
/** An answer this read won't use: its body is cancelled, not left open until the deadline. */
const letGo = (r: Response) => { r.body?.cancel().catch(() => {}); };

/** Read at most `max` bytes off a response stream, cancelling immediately if more bytes remain. */
async function readAtMost(res: Response, max: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader(), parts: Uint8Array[] = [];
  let have = 0, eof = false;
  try {
    while (have < max) {
      const { done, value } = await reader.read();
      if (done) { eof = true; break; }
      const take = Math.min(value.length, max - have);
      parts.push(take === value.length ? value : value.subarray(0, take));
      have += take;
    }
    return concat(parts, have);
  } finally {
    const cl = res.headers.get("content-length");
    if (!eof && !(cl !== null && Number(cl) === have)) reader.cancel().catch(() => {});
  }
}

/** A whole-file answer's header and JSON chunk, read off its stream, which is then cancelled: the rest is the BIN
 *  chunk, which nothing here reads. Null for fewer than a header's bytes (or non-GLB returned for glbJson), or a JSON
 *  chunk past GLB_MAX_JSON; throws for a stream that ends inside its JSON chunk (cut off: asked again). */
async function prefixOf(res: Response): Promise<Uint8Array | null> {
  if (!res.body) return null;
  const reader = res.body.getReader(), parts: Uint8Array[] = [];
  let have = 0, need = 20, eof = false;
  try {
    for (;;) {
      if (have >= need) {
        const buf = concat(parts, have);
        if (need === 20) {
          const dv = new DataView(buf.buffer, buf.byteOffset);
          if (dv.getUint32(0, true) !== GLB_MAGIC) return buf.subarray(0, 20);   // not a GLB: glbJson says what it is
          const len = dv.getUint32(12, true);
          if (len > GLB_MAX_JSON) return null;
          need = 20 + len;
          if (have < need) { parts.length = 0; parts.push(buf); continue; }
        }
        return buf.subarray(0, need);
      }
      const { done, value } = await reader.read();
      if (done) {
        eof = true;
        if (have < 20) {
          const buf = concat(parts, have);
          return have >= 4 && new DataView(buf.buffer, buf.byteOffset).getUint32(0, true) !== GLB_MAGIC ? buf : null;
        }
        throw new Error("the world server stopped sending the file inside its JSON chunk");
      }
      const limit = need > 20 ? need : 20 + GLB_MAX_JSON;
      const cap = Math.max(0, limit - have);
      const take = value.length > cap ? value.subarray(0, cap) : value;
      parts.push(take); have += take.length;
    }
  } finally {
    const cl = res.headers.get("content-length");
    if (!eof && !(cl !== null && Number(cl) === have)) reader.cancel().catch(() => {});
  }
}
const concat = (parts: Uint8Array[], n: number) => {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(n);
  for (let at = 0, i = 0; i < parts.length; at += parts[i++].length) out.set(parts[i], at);
  return out;
};

export function rigFromGltf(g: any): RigBones | null {
  const nodes: any[] = g?.nodes ?? [];
  const hb = humanBones(g) ?? {};
  const idx = new Set<number>();
  for (const s of g?.skins ?? []) for (const j of s.joints ?? []) idx.add(j);
  const humanoidOf: Record<string, string> = {};
  for (const [vrm, i] of Object.entries(hb)) {
    const n = nodes[i as number]?.name;
    if (typeof n === "string" && n) { setOwn(humanoidOf, n, vrm); idx.add(i as number); }
  }
  const parent = new Map<number, number>();
  nodes.forEach((n, i) => (n.children ?? []).forEach((c: number) => parent.set(c, i)));
  const aboveHips: string[] = [];
  const seen = new Set<number>([hb.hips as number]);
  for (let i = parent.get(hb.hips as number); i != null && !seen.has(i); i = parent.get(i)) {
    seen.add(i);
    if (nodes[i]?.name) aboveHips.push(nodes[i].name);
  }
  const bones = [...idx].map((i) => nodes[i]?.name).filter((n): n is string => typeof n === "string" && !!n);
  // For unskinned non-humanoid GLBs (e.g. rigid puff/mitten/antenna hierarchies), index all named glTF nodes so
  // pose/tracks/body_state can address them by node name just like skinned bones.
  if (!bones.length) {
    for (const n of nodes) {
      if (typeof n?.name === "string" && n.name.trim()) bones.push(n.name.trim());
    }
  }
  return bones.length ? { bones: [...new Set(bones)], humanoidOf, aboveHips } : null;
}

/** A body's standing height in metres, shared/rig.js's stature() over the same header bytes: the
 *  rule the browser's Avatar.bodyHeight and the roster (server/vrm-height.ts) use. What water depth is
 *  measured against (shared/terrain-shape.js waterStance). Null when the file has no humanoid head; rejects when
 *  the download fails, which may pass. */
export function bodyHeightFor(httpBase: string, avatarPath: string): Promise<number | null> {
  return readingOf(httpBase, avatarPath).then((r) => r.height);
}

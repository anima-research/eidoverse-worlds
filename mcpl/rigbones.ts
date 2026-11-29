// The bones an avatar actually has, by name, for shared/humanoid.js validatePose `rig` (a pose naming a bone the rig
// lacks silently does nothing). Read from the GLB's JSON chunk only, not the multi-megabyte body.
import { glbJson, humanBones, stature, GLB_MAX_JSON } from "./rig.ts";
import { nameFromAvatarPath } from "../shared/seatcore.js";
import { setOwn } from "../shared/humanoid.js";
import { WORLD_READ_MS } from "./agent-result.ts";

export type RigBones = {
  /** every skin joint and humanoid bone, by node name */
  bones: string[];
  /** raw node name -> VRM humanoid name, for the rig's humanoid bones */
  humanoidOf: Record<string, string>;
  /** the ancestors of hips (Root, Armature): placed from hips every frame, not poseable */
  aboveHips: string[];
};

/** What the door reads from a body's header: its rig and its stature, from one read, and the parsed glTF JSON they
 *  came from (physics.ts builds its stand-in skeleton from it: the skeleton is in the JSON, never in the BIN chunk). */
type Reading = { rig: RigBones | null; height: number | null; gltf: any | null };
const NOTHING: Reading = { rig: null, height: null, gltf: null };
// per server, avatar path and version (its ?v=), the promise shared by concurrent calls. A failed download (a 5xx, the
// deadline, a stream cut off) is dropped so the next call tries again; a file with nothing to read (404, 410, or no model)
// is kept, as server/vrmheight.ts keeps its own.
const readings = new Map<string, Promise<Reading>>();

function readingOf(httpBase: string, avatarPath: string): Promise<Reading> {
  const path = avatarPath.split("?")[0];
  if (!path) return Promise.resolve(NOTHING);
  const key = `${httpBase}/library/${avatarPath}`;
  let p = readings.get(key);
  if (!p) {
    const read = headerAndJson(`${httpBase}/library/${path}`).then((buf) => {
      let g: any = null;
      try { g = buf && glbJson(buf); } catch { /* not a model */ }
      if (!g || typeof g !== "object") return NOTHING;   // no model, or JSON that is a bare value
      const or = <T,>(f: () => T) => { try { return f(); } catch { return null; } };   // one failing doesn't lose the other
      return { rig: or(() => rigFromGltf(g)), height: or(() => stature(g)), gltf: g };
    });
    const settled: Promise<Reading> = read.catch((e) => { if (readings.get(key) === settled) readings.delete(key); throw e; });
    readings.set(key, p = settled);
  }
  return p;
}

/** Forget every reading of this server's avatar `name`, worn now or not: its bytes changed (avatar-updated). */
export function forgetReadings(httpBase: string, name: string) {
  for (const key of readings.keys()) if (key.startsWith(`${httpBase}/library/`) && nameFromAvatarPath(key) === name) readings.delete(key);
}

/** The parsed glTF JSON of this server's avatar file, from the same cached read as its rig and stature: null for a
 *  file with none (kept); rejects when the download fails, which may pass (not kept, so the next call asks again). */
export function gltfFor(httpBase: string, avatarPath: string): Promise<any | null> {
  return readingOf(httpBase, avatarPath).then((r) => r.gltf);
}

export function rigBonesFor(httpBase: string, avatarPath: string): Promise<RigBones | null> {
  return readingOf(httpBase, avatarPath).then((r) => r.rig, () => null);
}

/** A GLB's header and JSON chunk, the bytes server/vrmheight.ts reads from disk: 20 bytes say how long the JSON
 *  chunk is, past GLB_MAX_JSON refused. Identity-encoded so /library answers ranged instead of gzipping the whole
 *  file; a server that ignores Range answers 200 with the whole file, of which only the header and JSON chunk are
 *  read off the stream before it is cancelled, so the deadline never covers a multi-megabyte body. Throws when the
 *  download fails, which may pass; null for a file this won't read. Each read has the door's deadline
 *  (WORLD_READ_MS): a server that never finishes fails this one, and the next call asks again. */
async function headerAndJson(url: string): Promise<Uint8Array | null> {
  const upTo = (end: number) => fetch(url, { headers: { Range: `bytes=0-${end}`, "Accept-Encoding": "identity" }, signal: AbortSignal.timeout(WORLD_READ_MS) });
  const head = await upTo(19);
  // 404, 410 and 416 (an empty file) say there is no file to read: kept. Every other failure may pass (a 5xx, a 408, a 429,
  // a refused credential): thrown, so the next call asks again. Neither body is read
  if (!head.ok) { letGo(head); if (head.status === 404 || head.status === 410 || head.status === 416) return null; throw new Error(`the world server answered ${head.status}`); }
  if (head.status !== 206) return prefixOf(head);
  const buf = new Uint8Array(await head.arrayBuffer());
  if (buf.length < 20) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset);
  if (dv.getUint32(0, true) !== GLB_MAGIC) return buf;   // not a GLB: glbJson says what it is
  const len = dv.getUint32(12, true);
  if (len > GLB_MAX_JSON) return null;
  const body = await upTo(19 + len);
  if (!body.ok) { letGo(body); throw new Error(`the world server answered ${body.status}`); }
  // a 200 here (a proxy, or a server changed between the two reads) is read as a first one is: to the JSON's end
  const all = body.status === 206 ? new Uint8Array(await body.arrayBuffer()) : await prefixOf(body);
  // a different header or fewer bytes: the file was replaced between the two reads, so read it again later
  if (!all || all.length < 20 + len || new DataView(all.buffer, all.byteOffset).getUint32(12, true) !== len) throw new Error("the model changed while it was read");
  return all;
}
const GLB_MAGIC = 0x46546c67;   // "glTF"
/** An answer this read won't use: its body is cancelled, not left open until the deadline. */
const letGo = (r: Response) => { r.body?.cancel().catch(() => {}); };

/** A whole-file answer's header and JSON chunk, read off its stream, which is then cancelled: the rest is the BIN
 *  chunk, which nothing here reads. Null for fewer than a header's bytes, or a JSON chunk past GLB_MAX_JSON; throws
 *  for a stream that ends inside its JSON chunk (cut off: asked again). */
async function prefixOf(res: Response): Promise<Uint8Array | null> {
  if (!res.body) return null;
  const reader = res.body.getReader(), parts: Uint8Array[] = [];
  let have = 0, need = 20;
  try {
    for (;;) {
      if (have >= need) {
        const buf = concat(parts, have);
        if (need === 20) {
          const dv = new DataView(buf.buffer, buf.byteOffset);
          if (dv.getUint32(0, true) !== GLB_MAGIC) return buf;   // not a GLB: glbJson says what it is
          const len = dv.getUint32(12, true);
          if (len > GLB_MAX_JSON) return null;
          need = 20 + len;
          if (have < need) { parts.length = 0; parts.push(buf); continue; }
        }
        return buf;
      }
      const { done, value } = await reader.read();
      if (done) { if (have < 20) return null; throw new Error("the world server stopped sending the file inside its JSON chunk"); }
      parts.push(value); have += value.length;
    }
  } finally { reader.cancel().catch(() => {}); }
}
const concat = (parts: Uint8Array[], n: number) => {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(n);
  for (let at = 0, i = 0; i < parts.length; at += parts[i++].length) out.set(parts[i], at);
  return out;
};

/** Exported for tests: the same reading over a parsed glTF. */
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
  const seen = new Set<number>([hb.hips as number]);   // a malformed file's nodes may loop
  for (let i = parent.get(hb.hips as number); i != null && !seen.has(i); i = parent.get(i)) {
    seen.add(i);
    if (nodes[i]?.name) aboveHips.push(nodes[i].name);
  }
  const bones = [...idx].map((i) => nodes[i]?.name).filter((n): n is string => typeof n === "string" && !!n);
  return bones.length ? { bones: [...new Set(bones)], humanoidOf, aboveHips } : null;
}

// ---- stature ------------------------------------------------------------------
/** A body's standing height in metres, shared/rig.js's stature() over the same header bytes: the
 *  rule the browser's Avatar.bodyHeight and the roster (server/vrmheight.ts) use. What water depth is
 *  measured against (shared/terrainshape.js waterStance). Null when the file has no humanoid head; rejects when
 *  the download fails, which may pass. */
export function bodyHeightFor(httpBase: string, avatarPath: string): Promise<number | null> {
  return readingOf(httpBase, avatarPath).then((r) => r.height);
}

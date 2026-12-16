// Write a winged rig's folded pose into its .vrm (or .glb) as a one-frame glTF animation named wings-folded, which
// client/lib/avatar/wings.js reads (FOLD_CLIP): one rotation key per wing bone, the bone's absolute local rotation.
// Only nodes named like a wing bone ([LR]_Wing_(Upper|Lower)[_<n>]) are keyed. Everything else in the file is kept
// byte for byte: the clip's data is appended to the binary chunk.
//
//   bun tools/assets/wing-fold-clip.ts <in> <out> --from <posed.glb>   copy the wings-folded animation of a glb (a
//                                                                        Blender Action exported with the rig), by bone name
//   bun tools/assets/wing-fold-clip.ts <file>                           print the clip a file carries, as rest⁻¹ · key
import { readFileSync, writeFileSync } from "node:fs";
import { CHUNK_BIN, CHUNK_JSON, GLB_MAGIC, align4, parseGlb } from "../../server/glbparse.ts";
import { qConj, qMul, qNorm } from "../../shared/rot.js";
import { WINGS_FOLDED, WING_RE } from "../../shared/wingpresence.js";

export const FOLD_CLIP = WINGS_FOLDED;
type Q = [number, number, number, number];

const isRotation = (q: any): q is Q => {
  if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) return false;
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  return len > 0.5 && len < 2;
};

export function writeGlb(json: any, bin: Uint8Array): Uint8Array {
  const j = new TextEncoder().encode(JSON.stringify(json));
  const jLen = align4(j.length), bLen = align4(bin.length);
  const total = 12 + 8 + jLen + (bin.length ? 8 + bLen : 0);
  const out = new Uint8Array(total), dv = new DataView(out.buffer);
  dv.setUint32(0, GLB_MAGIC, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jLen, true); dv.setUint32(16, CHUNK_JSON, true);
  out.set(j, 20); out.fill(0x20, 20 + j.length, 20 + jLen);
  if (bin.length) {
    const o = 20 + jLen;
    dv.setUint32(o, bLen, true); dv.setUint32(o + 4, CHUNK_BIN, true);
    out.set(bin, o + 8);
  }
  return out;
}

/** The node's local rest rotation in the file (glTF [x, y, z, w]); a node posed by a matrix is refused. */
export function restOf(node: any): Q {
  if (node?.matrix) throw new Error(`${node.name}: posed by a matrix, not a rotation`);
  const r = node?.rotation ?? [0, 0, 0, 1];
  if (!isRotation(r)) throw new Error(`${node?.name}: rest rotation is not a rotation`);
  return qNorm(r) as Q;
}

/** Wing node name -> its index, refusing a repeated name (which bone a key meant would be unknowable). */
export function wingNodes(json: any): Map<string, number> {
  const out = new Map<string, number>();
  (json.nodes ?? []).forEach((n: any, i: number) => {
    if (!WING_RE.test(n?.name ?? "")) return;
    if (out.has(n.name)) throw new Error(`wing node "${n.name}" appears twice`);
    out.set(n.name, i);
  });
  return out;
}

function readFirstQuat(json: any, bin: Uint8Array, index: number, cubic = false): Q {
  const acc = json.accessors?.[index];
  if (!acc || acc.bufferView == null || acc.sparse || acc.type !== "VEC4" || !(acc.count >= (cubic ? 3 : 1))) {
    throw new Error(`accessor ${index}: expected non-empty float32 VEC4`);
  }
  if (acc.componentType !== 5126) {
    throw new Error(`accessor ${index}: expected float32 VEC4 (quantized keys: re-export as float)`);
  }
  const bv = json.bufferViews?.[acc.bufferView];
  if (!bv) throw new Error(`accessor ${index}: missing bufferView ${acc.bufferView}`);
  const stride = bv.byteStride ?? 16;
  const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0) + (cubic ? stride : 0);
  if (start < 0 || start + 16 > bin.byteLength) throw new Error(`accessor ${index}: out of BIN bounds`);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  return [dv.getFloat32(start, true), dv.getFloat32(start + 4, true), dv.getFloat32(start + 8, true), dv.getFloat32(start + 12, true)];
}

/** The wings-folded clip a file carries: wing bone name -> its first rotation key. Null when it carries none. */
export function foldClipOf(json: any, bin: Uint8Array): Map<string, Q> | null {
  const anims = (json.animations ?? []).filter((a: any) => a?.name === FOLD_CLIP);
  if (!anims.length) return null;
  if (anims.length > 1) throw new Error(`more than one ${FOLD_CLIP} clip`);
  wingNodes(json); // refuse repeated wing node names
  const anim = anims[0];
  const out = new Map<string, Q>();
  for (const ch of anim.channels ?? []) {
    const node = json.nodes?.[ch?.target?.node];
    if (ch?.target?.path !== "rotation" || !WING_RE.test(node?.name ?? "")) continue;
    if (out.has(node.name)) throw new Error(`${node.name}: more than one rotation track`);
    const sampler = anim.samplers?.[ch.sampler];
    if (!sampler || sampler.output == null) throw new Error(`${node.name}: missing animation sampler`);
    const q = readFirstQuat(json, bin, sampler.output, sampler.interpolation === "CUBICSPLINE");
    if (!isRotation(q)) throw new Error(`${node.name}: key is not a rotation`);
    out.set(node.name, q);
  }
  if (!out.size) throw new Error(`${FOLD_CLIP}: no wing rotation track`);
  return out;
}

/** Verify --from posed file and target share matching wing bind rests (within 1e-4 rad) before copying absolute keys. */
export function transferFoldKeys(targetJson: any, posedJson: any, posedKeys: Map<string, Q>): Map<string, Q> {
  const targetWings = wingNodes(targetJson), posedWings = wingNodes(posedJson);
  for (const [name] of posedKeys) {
    if (!targetWings.has(name)) throw new Error(`"${name}" is not a wing node of this file`);
    if (!posedWings.has(name)) throw new Error(`"${name}" is not a wing node of the posed file`);
    const rt = restOf(targetJson.nodes[targetWings.get(name)!]);
    const rp = restOf(posedJson.nodes[posedWings.get(name)!]);
    const dot = Math.min(1, Math.abs(rt[0] * rp[0] + rt[1] * rp[1] + rt[2] * rp[2] + rt[3] * rp[3]));
    const ang = 2 * Math.acos(dot);
    if (ang > 1e-4) {
      throw new Error(`${name}: rest differs from posed file by ${(ang * 180 / Math.PI).toFixed(2)}° — export --from a file with matching bind rests`);
    }
  }
  return posedKeys;
}

/** Add the wings-folded clip with these keys (wing bone name -> absolute local rotation). Refuses a file that
 *  already carries one, a name that is not a wing node of this file, and a key that is not a rotation. */
export function addFoldClip(json: any, bin: Uint8Array, keys: Map<string, Q>): { json: any; bin: Uint8Array } {
  if ((json.animations ?? []).some((a: any) => a?.name === FOLD_CLIP)) throw new Error(`the file already carries a ${FOLD_CLIP} clip`);
  if (!keys.size) throw new Error("no wing bone to key");
  const wings = wingNodes(json);
  const out = structuredClone(json);
  const base = align4(bin.length), entries = [...keys];
  const data = new Uint8Array(base + 4 + 16 * entries.length), dv = new DataView(data.buffer);
  data.set(bin, 0);
  dv.setFloat32(base, 0, true);
  entries.forEach(([name, q], k) => {
    if (!wings.has(name)) throw new Error(`"${name}" is not a wing node of this file`);
    if (!isRotation(q)) throw new Error(`${name}: key is not a rotation`);
    const n = qNorm(q) as Q;
    for (let c = 0; c < 4; c++) dv.setFloat32(base + 4 + 16 * k + 4 * c, n[c], true);
  });
  out.buffers ??= [];
  if (!out.buffers.length) out.buffers.push({ byteLength: 0 });
  out.buffers[0].byteLength = data.length;
  out.bufferViews ??= []; out.accessors ??= []; out.animations ??= [];
  const bvIn = out.bufferViews.push({ buffer: 0, byteOffset: base, byteLength: 4 }) - 1;
  const bvOut = out.bufferViews.push({ buffer: 0, byteOffset: base + 4, byteLength: 16 * entries.length }) - 1;
  const accIn = out.accessors.push({ bufferView: bvIn, componentType: 5126, count: 1, type: "SCALAR", min: [0], max: [0] }) - 1;
  const samplers: any[] = [], channels: any[] = [];
  entries.forEach(([name], k) => {
    const accOut = out.accessors.push({ bufferView: bvOut, byteOffset: 16 * k, componentType: 5126, count: 1, type: "VEC4" }) - 1;
    channels.push({ sampler: samplers.push({ input: accIn, output: accOut, interpolation: "LINEAR" }) - 1, target: { node: wings.get(name), path: "rotation" } });
  });
  out.animations.push({ name: FOLD_CLIP, samplers, channels });
  return { json: out, bin: data };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const fromAt = args.indexOf("--from");
  const pos = args.filter((a, i) => !a.startsWith("--") && !(fromAt >= 0 && i === fromAt + 1));
  const [inPath, outPath] = pos;
  if (!inPath) {
    console.error("usage: bun tools/assets/wing-fold-clip.ts <file> | <in> <out> --from <posed.glb>");
    process.exit(2);
  }
  const src = parseGlb(new Uint8Array(readFileSync(inPath)));
  if (!outPath) {
    const clip = foldClipOf(src.json, src.bin), wings = wingNodes(src.json);
    if (!clip) { console.log(`no ${FOLD_CLIP} clip`); process.exit(0); }
    for (const [name, key] of clip) {
      const d = qMul(qConj(restOf(src.json.nodes[wings.get(name)!])), qNorm(key)!);
      console.log(`${name.padEnd(16)} key [${key.map((v) => v.toFixed(6)).join(", ")}]  rest⁻¹·key [${d.map((v) => v.toFixed(6)).join(", ")}]`);
    }
    console.log(`${clip.size} wing bone(s) keyed, of ${wings.size}`);
    process.exit(0);
  }
  if (fromAt < 0 || !args[fromAt + 1]) {
    console.error("writing requires --from <posed.glb>");
    process.exit(2);
  }
  const posed = parseGlb(new Uint8Array(readFileSync(args[fromAt + 1])));
  const rawKeys = foldClipOf(posed.json, posed.bin);
  if (!rawKeys) { console.error(`${args[fromAt + 1]} carries no ${FOLD_CLIP} animation`); process.exit(1); }
  const keys = transferFoldKeys(src.json, posed.json, rawKeys);
  const r = addFoldClip(src.json, src.bin, keys);
  const bytes = writeGlb(r.json, r.bin);
  const back = parseGlb(bytes), clip = foldClipOf(back.json, back.bin)!;
  let worst = 0;
  for (const [name, q] of keys) {
    const n = qNorm(q)!;
    worst = Math.max(worst, ...clip.get(name)!.map((v, c) => Math.abs(v - n[c])));
  }
  if (worst > 1e-5) { console.error(`read-back differs by ${worst}`); process.exit(1); }
  writeFileSync(outPath, bytes);
  console.log(`${outPath}: ${FOLD_CLIP} keys ${keys.size} wing bone(s); read back within ${worst.toExponential(1)}`);
}

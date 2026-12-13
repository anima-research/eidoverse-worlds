// Write a winged rig's folded pose into its .vrm (or .glb) as a one-frame glTF animation named wings-folded, which
// client/lib/avatar/wings.js reads (FOLD_CLIP): one rotation key per wing bone, the bone's absolute local rotation.
// Only nodes named like a wing bone ([LR]_Wing_(Upper|Lower)[_<n>]) are keyed. Everything else in the file is kept
// byte for byte: the clip's data is appended to the binary chunk.
//
//   bun tools/assets/wing-fold-clip.ts <in> <out> --from <posed.glb>   copy the wings-folded animation of a glb (a
//                                                                        Blender Action exported with the rig), by bone name
//   bun tools/assets/wing-fold-clip.ts <in> <out> --from-extras         build it from eidoverse_wing_fold node extras
//                                                                        (key = rest * q), and drop those extras
//                                                                        (--keep-extras leaves them, for a client
//                                                                        that still reads them)
//   bun tools/assets/wing-fold-clip.ts <file>                           print the clip a file carries, as rest⁻¹ · key
import { readFileSync, writeFileSync } from "node:fs";

export const FOLD_CLIP = "wings-folded";
const WING_RE = /^([LR])_Wing_(Upper|Lower)(?:_(\d+))?$/;
const EXTRAS_KEY = "eidoverse_wing_fold";
type Q = [number, number, number, number];

export function readGlb(buf: Uint8Array): { json: any; bin: Uint8Array } {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a GLB");
  let off = 12, json: any = null, bin = new Uint8Array(0);
  while (off + 8 <= dv.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(body));
    else if (type === 0x004e4942) bin = body;
    off += 8 + len;
  }
  if (!json) throw new Error("no JSON chunk");
  return { json, bin };
}

export function writeGlb(json: any, bin: Uint8Array): Uint8Array {
  const pad = (n: number) => (4 - (n % 4)) % 4;
  const j = new TextEncoder().encode(JSON.stringify(json));
  const jLen = j.length + pad(j.length), bLen = bin.length + pad(bin.length);
  const total = 12 + 8 + jLen + (bin.length ? 8 + bLen : 0);
  const out = new Uint8Array(total), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jLen, true); dv.setUint32(16, 0x4e4f534a, true);
  out.set(j, 20); out.fill(0x20, 20 + j.length, 20 + jLen);
  if (bin.length) {
    const o = 20 + jLen;
    dv.setUint32(o, bLen, true); dv.setUint32(o + 4, 0x004e4942, true);
    out.set(bin, o + 8);
  }
  return out;
}

export const qmul = (a: number[], b: number[]): Q => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
export const qinv = (q: number[]): Q => { const n = q[0] ** 2 + q[1] ** 2 + q[2] ** 2 + q[3] ** 2; return [-q[0] / n, -q[1] / n, -q[2] / n, q[3] / n]; };
const qnorm = (q: number[]): Q => { const n = Math.hypot(q[0], q[1], q[2], q[3]); return [q[0] / n, q[1] / n, q[2] / n, q[3] / n]; };
const isRotation = (q: any) => Array.isArray(q) && q.length === 4 && q.every(Number.isFinite) && Math.hypot(...q) > 0.5 && Math.hypot(...q) < 2;

/** The node's local rest rotation in the file (glTF [x, y, z, w]); a node posed by a matrix is refused. */
export function restOf(node: any): Q {
  if (node.matrix) throw new Error(`${node.name}: posed by a matrix, not a rotation`);
  return (node.rotation ?? [0, 0, 0, 1]) as Q;
}

/** Wing node index -> its name, refusing a repeated name (which bone a key meant would be unknowable). */
export function wingNodes(json: any): Map<string, number> {
  const out = new Map<string, number>();
  (json.nodes ?? []).forEach((n: any, i: number) => {
    if (!WING_RE.test(n.name ?? "")) return;
    if (out.has(n.name)) throw new Error(`wing node "${n.name}" appears twice`);
    out.set(n.name, i);
  });
  return out;
}

function readFloats(json: any, bin: Uint8Array, index: number): Float32Array {
  const acc = json.accessors[index], bv = json.bufferViews[acc.bufferView];
  if (acc.componentType !== 5126 || acc.sparse) throw new Error(`accessor ${index}: not plain floats`);
  const n = ({ SCALAR: 1, VEC3: 3, VEC4: 4 } as any)[acc.type];
  const stride = bv.byteStride ?? n * 4, start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength), out = new Float32Array(acc.count * n);
  for (let i = 0; i < acc.count; i++) for (let k = 0; k < n; k++) out[i * n + k] = dv.getFloat32(start + i * stride + k * 4, true);
  return out;
}

/** The wings-folded clip a file carries: wing bone name -> its first rotation key. Null when it carries none. */
export function foldClipOf(json: any, bin: Uint8Array): Map<string, Q> | null {
  const anim = (json.animations ?? []).find((a: any) => a.name === FOLD_CLIP);
  if (!anim) return null;
  const out = new Map<string, Q>();
  for (const ch of anim.channels) {
    const node = json.nodes[ch.target?.node];
    if (ch.target?.path !== "rotation" || !WING_RE.test(node?.name ?? "")) continue;
    const v = readFloats(json, bin, anim.samplers[ch.sampler].output);
    out.set(node.name, [v[0], v[1], v[2], v[3]]);
  }
  return out;
}

/** Keys from eidoverse_wing_fold extras (schema v1, bone-local-delta, q in [x, y, z, w]): key = rest * q. */
export function keysFromExtras(json: any): Map<string, Q> {
  const out = new Map<string, Q>();
  for (const [name, i] of wingNodes(json)) {
    const e = json.nodes[i].extras?.[EXTRAS_KEY];
    if (!e) continue;
    if (e.version !== 1 || e.space !== "bone-local-delta" || !isRotation(e.q)) throw new Error(`${name}: ${EXTRAS_KEY} is not schema v1 with a rotation`);
    out.set(name, qnorm(qmul(restOf(json.nodes[i]), qnorm(e.q))));
  }
  return out;
}

/** Add the wings-folded clip with these keys (wing bone name -> absolute local rotation). Refuses a file that
 *  already carries one, a name that is not a wing node of this file, and a key that is not a rotation. */
export function addFoldClip(json: any, bin: Uint8Array, keys: Map<string, Q>): { json: any; bin: Uint8Array } {
  if ((json.animations ?? []).some((a: any) => a.name === FOLD_CLIP)) throw new Error(`the file already carries a ${FOLD_CLIP} clip`);
  if (!keys.size) throw new Error("no wing bone to key");
  const wings = wingNodes(json);
  const out = structuredClone(json);
  const base = (bin.length + 3) & ~3, entries = [...keys];
  const data = new Uint8Array(base + 4 + 16 * entries.length), dv = new DataView(data.buffer);
  data.set(bin, 0);
  dv.setFloat32(base, 0, true);
  entries.forEach(([name, q], k) => {
    if (!wings.has(name)) throw new Error(`"${name}" is not a wing node of this file`);
    if (!isRotation(q)) throw new Error(`${name}: key is not a rotation`);
    const n = qnorm(q); for (let c = 0; c < 4; c++) dv.setFloat32(base + 4 + 16 * k + 4 * c, n[c], true);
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

/** Drop the eidoverse_wing_fold extras the clip replaces (an emptied extras object goes too). */
export function dropFoldExtras(json: any): number {
  let n = 0;
  for (const node of json.nodes ?? []) {
    if (!node.extras || !(EXTRAS_KEY in node.extras)) continue;
    delete node.extras[EXTRAS_KEY]; n++;
    if (!Object.keys(node.extras).length) delete node.extras;
  }
  return n;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const fromAt = args.indexOf("--from"), fromExtras = args.includes("--from-extras");
  const [inPath, outPath] = args.filter((a, i) => !a.startsWith("--") && !(fromAt >= 0 && i === fromAt + 1));
  const src = readGlb(new Uint8Array(readFileSync(inPath)));
  const show = (json: any, bin: Uint8Array) => {
    const clip = foldClipOf(json, bin), wings = wingNodes(json);
    if (!clip) { console.log(`no ${FOLD_CLIP} clip`); return; }
    for (const [name, key] of clip) {
      const d = qmul(qinv(restOf(json.nodes[wings.get(name)!])), key);
      console.log(`${name.padEnd(16)} key [${key.map((v) => v.toFixed(6)).join(", ")}]  rest⁻¹·key [${d.map((v) => v.toFixed(6)).join(", ")}]`);
    }
    console.log(`${clip.size} wing bone(s) keyed, of ${wings.size}`);
  };
  if (!outPath) { show(src.json, src.bin); process.exit(0); }
  if ((fromAt >= 0) === fromExtras) { console.error("give exactly one of --from <posed.glb> or --from-extras"); process.exit(2); }
  let keys: Map<string, Q>;
  if (fromExtras) keys = keysFromExtras(src.json);
  else {
    const posed = readGlb(new Uint8Array(readFileSync(args[fromAt + 1])));
    const clip = foldClipOf(posed.json, posed.bin);
    if (!clip) { console.error(`${args[fromAt + 1]} carries no ${FOLD_CLIP} animation`); process.exit(1); }
    keys = clip;
  }
  const json = structuredClone(src.json);
  const dropped = fromExtras && !args.includes("--keep-extras") ? dropFoldExtras(json) : 0;
  const r = addFoldClip(json, src.bin, keys);
  const bytes = writeGlb(r.json, r.bin);
  // read back what was written: every key as given, and (from extras) rest⁻¹ · key equal to each q
  const back = readGlb(bytes), clip = foldClipOf(back.json, back.bin)!;
  let worst = 0;
  for (const [name, q] of keys) worst = Math.max(worst, ...clip.get(name)!.map((v, c) => Math.abs(v - qnorm(q)[c])));
  if (fromExtras) for (const [name, i] of wingNodes(src.json)) {
    const e = src.json.nodes[i].extras?.[EXTRAS_KEY]; if (!e) continue;
    const d = qmul(qinv(restOf(src.json.nodes[i])), clip.get(name)!), q = qnorm(e.q), s = Math.sign(d[3] * q[3] + d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) || 1;
    worst = Math.max(worst, ...d.map((v, c) => Math.abs(v * s - q[c])));
  }
  if (worst > 1e-5) { console.error(`read-back differs by ${worst}`); process.exit(1); }
  writeFileSync(outPath, bytes);
  console.log(`${outPath}: ${FOLD_CLIP} keys ${keys.size} wing bone(s)${dropped ? `, ${dropped} ${EXTRAS_KEY} extras dropped` : ""}; read back within ${worst.toExponential(1)}`);
}

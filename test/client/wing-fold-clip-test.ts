// wing-fold-clip — tools/assets/wing-fold-clip.ts writes a rig's folded wings into its file as a one-frame glTF
// animation named wings-folded, which three's GLTFLoader reads back as a clip with one quaternion track per wing bone.
// A tiny GLB is built in memory: twelve wing nodes at varied rests, carrying eidoverse_wing_fold extras, and a chest.
//
//   bun test/client/wing-fold-clip-test.ts
import * as THREE from "../../client/node_modules/three/build/three.module.js";
import { GLTFLoader } from "../../client/node_modules/three/examples/jsm/loaders/GLTFLoader.js";
import { suite } from "../gate/suite.ts";
import { readGlb, writeGlb, addFoldClip, keysFromExtras, dropFoldExtras, foldClipOf, FOLD_CLIP } from "../../tools/assets/wing-fold-clip.ts";
const { check, done } = suite("wing-fold-clip");

const NAMES = ["L_Wing_Upper", "L_Wing_Upper_1", "L_Wing_Upper_2", "L_Wing_Lower", "L_Wing_Lower_1", "L_Wing_Lower_2",
  "R_Wing_Upper", "R_Wing_Upper_1", "R_Wing_Upper_2", "R_Wing_Lower", "R_Wing_Lower_1", "R_Wing_Lower_2"];
const rest = (i: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0.4, 0.2 * i).normalize(), 0.3 + 0.1 * i);
const delta = (i: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0.2, 1, 0.1 * i).normalize(), 2.9 - 0.15 * i);
const rig = (order = NAMES) => {
  const nodes: any[] = [{ name: "Chest", children: order.map((_, k) => k + 1), extras: { eidoverse_wing_fold: { version: 1, space: "bone-local-delta", q: [0, 0, 1, 0] } } }];
  order.forEach((n) => { const i = NAMES.indexOf(n);
    nodes.push({ name: n, rotation: rest(i).toArray(), extras: { eidoverse_wing_fold: { version: 1, space: "bone-local-delta", q: delta(i).toArray() }, other: 1 } }); });
  const json = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes, buffers: [{ byteLength: 8 }], bufferViews: [{ buffer: 0, byteLength: 8 }] };
  return writeGlb(json, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
};
// the angle between two rotations, well conditioned near zero (angleTo's acos turns float32 rounding into ~5e-4 rad)
const between = (a: THREE.Quaternion, b: THREE.Quaternion) => { const d = a.clone().invert().multiply(b); return 2 * Math.asin(Math.min(1, Math.hypot(d.x, d.y, d.z))); };
const load = (bytes: Uint8Array) => new Promise<any>((res, rej) => new GLTFLoader().parse(bytes.slice().buffer, "", res, rej));

const src = readGlb(rig());
const keys = keysFromExtras(src.json);
check("keys from extras: one per wing node, the chest's ignored", keys.size === 12 && !keys.has("Chest"), [...keys.keys()]);
const json = structuredClone(src.json), dropped = dropFoldExtras(json);
const out = addFoldClip(json, src.bin, keys);
const bytes = writeGlb(out.json, out.bin);
check("the extras it replaces are dropped (13), other extras kept", dropped === 13 && out.json.nodes[1].extras?.other === 1 && !("eidoverse_wing_fold" in out.json.nodes[1].extras));
check("the original binary chunk is kept byte for byte, the clip appended after it",
  [...readGlb(bytes).bin.subarray(0, 8)].join() === "1,2,3,4,5,6,7,8" && out.json.bufferViews[0].byteLength === 8);

const gltf = await load(bytes);
const clip = THREE.AnimationClip.findByName(gltf.animations, FOLD_CLIP);
check("GLTFLoader reads it back as a wings-folded clip with a quaternion track per wing bone",
  !!clip && clip.tracks.length === 12 && clip.tracks.every((t: any) => t.name.endsWith(".quaternion") && t.values.length === 4), clip?.tracks.map((t: any) => t.name));
let worst = 0;
for (const t of clip.tracks) {
  const n = t.name.slice(0, t.name.lastIndexOf(".")), i = NAMES.indexOf(n);
  const fold = rest(i).invert().multiply(new THREE.Quaternion().fromArray(t.values));
  worst = Math.max(worst, between(fold, delta(i)));
}
check("...and rest⁻¹ · key is each bone's fold, as wings.js computes it", worst < 1e-5, `${worst.toExponential(2)} rad`);

const shuffled = readGlb(rig([...NAMES].reverse()));
const merged = addFoldClip(shuffled.json, shuffled.bin, foldClipOf(out.json, out.bin)!);
const back = foldClipOf(merged.json, merged.bin)!;
const moved = Math.max(...NAMES.map((n) => between(new THREE.Quaternion().fromArray(back.get(n)!), new THREE.Quaternion().fromArray(keys.get(n)!))));
check("--from: a clip copied into another file of the same rig lands on the same bones by name, whatever the node order", back.size === 12 && moved < 1e-6, moved);

const refuse = (f: () => unknown) => { try { f(); return ""; } catch (e) { return String((e as Error).message); } };
check("a file that already carries the clip is refused", /already carries/.test(refuse(() => addFoldClip(out.json, out.bin, keys))));
check("a key for a bone the file doesn't have is refused", /not a wing node/.test(refuse(() => addFoldClip(src.json, src.bin, new Map([["L_Wing_Upper_7", [0, 0, 0, 1]]])))));
check("a key that is not a rotation is refused", /not a rotation/.test(refuse(() => addFoldClip(src.json, src.bin, new Map([["L_Wing_Upper", [NaN, 0, 0, 1]]])))));
const twice = structuredClone(src.json); twice.nodes.push({ name: "L_Wing_Upper" });
check("a repeated wing-node name is refused", /appears twice/.test(refuse(() => keysFromExtras(twice))));
const v2 = structuredClone(src.json); v2.nodes[1].extras.eidoverse_wing_fold.version = 2;
check("extras that are not schema v1 are refused, not guessed at", /schema v1/.test(refuse(() => keysFromExtras(v2))));
done();

// bun test/client/landmarks-test.ts — actual raycasts plus independent bone FK.
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const STUB = fileURLToPath(new URL('../stubs/core-stub.mjs', import.meta.url));
plugin({ name: 'landmark-core', setup(b) { stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: STUB })); } });
const { THREE } = await import('../stubs/core-stub.mjs');
const { deriveLandmarks, derivePalmAnchor, landmarkWorld } = await import('../../client/lib/avatar/landmarks.js');
const { measureChain, solveChain } = await import('../../client/lib/avatar/reachbone.js');
const { suiteRigs, makeAvatar } = await import('../../tools/assets/rig-load.mjs');

const P = Object.fromEntries(Object.entries({ hips: [0, 1, 0], spine: [0, 1.2, 0],
  chest: [0, 1.4, 0], head: [0, 1.7, 0], leftUpperArm: [.2, 1.4, 0],
  leftLowerArm: [.5, 1.4, 0], leftHand: [.8, 1.4, 0],
  rightUpperArm: [-.2, 1.4, 0], rightLowerArm: [-.5, 1.4, 0], rightHand: [-.8, 1.4, 0],
  leftUpperLeg: [.1, 1, 0], rightUpperLeg: [-.1, 1, 0],
}).map(([k, p]) => [k, new THREE.Vector3(...p)]));
function avatar() {
  const av: any = makeAvatar(P);
  av.vrm.scene = av.root;
  av.vrm.humanoid.update = () => {};
  return av;
}
{
  const av = avatar();
  const far = new THREE.Mesh(new THREE.BoxGeometry(.15, .15, .15), new THREE.MeshBasicMaterial());
  far.position.set(1.5, 1.4, 0); av.root.add(far); av.root.updateMatrixWorld(true);
  const specs = { hand: { bone: 'leftHand', from: [1, 0, 0], radius: .22 } };
  assert.equal(deriveLandmarks(av, specs).get('hand').how, 'fallback', 'unrelated geometry cannot become the hand');
  const hand = new THREE.Mesh(new THREE.BoxGeometry(.08, .04, .06), new THREE.MeshBasicMaterial());
  hand.position.set(.8, 1.4, 0); av.root.add(hand);
  const mark = deriveLandmarks(av, specs).get('hand');
  assert.equal(mark.how, 'surface');
  assert.ok(Math.abs(landmarkWorld(mark).pos.x - .84) < 1e-6, 'known hand surface');
  const palm = derivePalmAnchor(av, 'left');
  assert.ok(palm && Math.abs(palm.offset.y + .02) < 1e-6, 'palm surface measured below wrist');
  const forearm = new THREE.Mesh(new THREE.BoxGeometry(.3, .06, .06), new THREE.MeshBasicMaterial());
  forearm.position.set(.65, 1.4, 0); av.root.add(forearm);
  const arm = deriveLandmarks(av).get('forearm_l');
  assert.equal(arm.how, 'surface');
  assert.ok(Math.abs(landmarkWorld(arm).pos.x - .65) < 1e-6, 'forearm target is halfway to wrist');
}
{
  const av = avatar(), hand = av.nodes.leftHand;
  const geometry = new THREE.BoxGeometry(.08, .04, .06).translate(.8, 1.4, 0);
  const n = geometry.attributes.position.count;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4));
  const weights = new Float32Array(n * 4); for (let i = 0; i < n; i++) weights[i * 4] = 1;
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  av.root.add(mesh); mesh.bind(new THREE.Skeleton([hand]));
  av.nodes.leftUpperArm.rotation.z = 1;
  av.root.updateMatrixWorld(true); mesh.skeleton.update();
  mesh.computeBoundingSphere(); mesh.computeBoundingBox();
  const oldSphere = mesh.boundingSphere, oldBox = mesh.boundingBox;
  const palm = derivePalmAnchor(av, 'left');
  assert.ok(palm && Math.abs(palm.offset.y + .02) < 1e-6, 'stale animated bounds cannot hide rest-pose hand');
  assert.equal(mesh.boundingSphere, oldSphere); assert.equal(mesh.boundingBox, oldBox);
  assert.ok(Math.abs(av.nodes.leftUpperArm.rotation.z - 1) < 1e-6, 'live pose restored');
}
// New named targets: known surfaces, optional eye/toe bones, and wire names.
{
  const { canonicalPoint, pointsUpTo } = await import('../../shared/contact.js');
  const { normalizeReachTarget } = await import('../../shared/reachwire.js');
  const av = avatar();
  function bone(name, position, parent = av.root) {
    const node = new THREE.Object3D(); node.position.fromArray(position); parent.add(node);
    av.nodes[name] = node; av.vrm.humanoid.humanBones[name] = {};
  }
  function box(position, size) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshBasicMaterial());
    mesh.position.fromArray(position); av.root.add(mesh);
  }
  bone('neck', [0, 1.55, 0]);
  box([0, 1.60, 0], [.1, .18, .1]);
  for (const [side, sign] of [['left', 1], ['right', -1]] as const) {
    bone(side + 'Eye', [sign * .035, .08, .04], av.nodes.head);
    box([sign * .035, 1.78, .04], [.04, .04, .04]);
    bone(side + 'Foot', [sign * .1, .08, .02]);
    bone(side + 'Toes', [sign * .1, .08, .18]);
    box([sign * .1, .08, .1], [.12, .06, .24]);
    box([sign * .8, 1.4, 0], [.08, .04, .06]);
  }
  const marks = deriveLandmarks(av);
  for (const name of ['eye_l', 'eye_r', 'foot_l', 'foot_r', 'wrist_l', 'wrist_r', 'neck_back']) {
    assert.equal(marks.get(name)?.how, 'surface', name + ' has a measured surface');
    assert.equal(normalizeReachTarget({ who: 'someone', point: name })?.point, name);
  }
  for (const suffix of ['l', 'r']) {
    assert.ok(Math.abs(landmarkWorld(marks.get('foot_' + suffix)).pos.z - .1) < 1e-6, 'instep lies between ankle and toes');
    assert.ok(Math.abs(landmarkWorld(marks.get('wrist_' + suffix)).pos.y - 1.42) < 1e-6, 'wrist stays at forearm end');
    assert.ok(Math.abs(landmarkWorld(marks.get('eye_' + suffix)).pos.z - .06) < 1e-6, 'eye front surface');
  }
  assert.ok(Math.abs(landmarkWorld(marks.get('neck_back')).pos.z + .05) < 1e-6, 'nape is behind neck');
  const eye = marks.get('eye_l'), before = landmarkWorld(eye).pos.clone();
  av.nodes.leftEye.rotation.y = .8; av.root.updateMatrixWorld(true);
  assert.ok(landmarkWorld(eye).pos.distanceTo(before) < 1e-6, 'gaze does not drag eye target');
  av.nodes.head.rotation.y = .4; av.root.updateMatrixWorld(true);
  assert.ok(landmarkWorld(eye).pos.distanceTo(before) > .001, 'eye target follows head');
  delete av.nodes.leftEye; delete av.nodes.rightEye;
  delete av.nodes.leftToes; delete av.nodes.rightToes;
  const estimated = deriveLandmarks(av);
  for (const name of ['eye_l', 'eye_r', 'foot_l', 'foot_r']) {
    assert.equal(estimated.get(name)?.how, 'fallback', name + ' is explicit when optional bones are absent');
  }
  for (const [alias, name] of [['left eye', 'eye_l'], ['right wrist', 'wrist_r'], ['right foot', 'foot_r'], ['back of the neck', 'neck_back'], ['nape', 'neck_back']]) {
    assert.equal(canonicalPoint(alias), name);
  }
  assert.ok(!pointsUpTo('familiar').includes('eye_l'), 'eyes retain intimate tier');

  // #14: body-advertised contacts on raw glTF nodes, root-anchored boneless bodies, and null-hidden defaults
  const { contactsFromGltf } = await import('../../shared/contact.js');
  const wing = new THREE.Object3D(); wing.name = 'Wing_L'; wing.position.set(0.5, 1.3, -0.1);
  av.vrm.scene.add(wing); av.root.updateMatrixWorld(true);
  av.vrm.userData = {
    contactSpecs: contactsFromGltf({
      asset: { version: '2.0', extras: { eidoverse: { contacts: {
        wing_l: { node: 'Wing_L', offset: [0.2, 0, 0], normal: [0, 1, 0], tier: 'social', tags: ['wing'] },
        hand_l: null,
      } } } },
      nodes: [{ name: 'hips' }, { name: 'Wing_L' }],
      extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 } } } } },
    }),
  };
  const customMarks = deriveLandmarks(av);
  assert.ok(customMarks.has('wing_l'), 'custom node contact added');
  assert.equal(customMarks.get('wing_l')?.how, 'declared');
  assert.deepEqual(customMarks.get('wing_l')?.tags, ['wing']);
  assert.ok(Math.abs(landmarkWorld(customMarks.get('wing_l')).pos.x - 0.7) < 1e-6, 'raw node contact resolves world pos');
  wing.position.x = 0.9; av.root.updateMatrixWorld(true);
  assert.ok(Math.abs(landmarkWorld(customMarks.get('wing_l')).pos.x - 1.1) < 1e-6, 'raw node contact moves with its node');

  // Boneless / non-humanoid body (no vrm.humanoid at all)
  const orbRoot = new THREE.Group();
  const orbAv = {
    root: orbRoot,
    vrm: {
      scene: orbRoot,
      humanoid: null,
      userData: {
        contactSpecs: contactsFromGltf({
          asset: { version: '2.0', extras: { eidoverse: { contacts: {
            halo: { offset: [0, 1.5, 0], normal: [0, 1, 0], tier: 'social', tags: ['head', 'halo'] },
          } } } },
        }),
      },
    },
  };
  orbRoot.position.set(2, 0, -1); orbRoot.updateMatrixWorld(true);
  const orbMarks = deriveLandmarks(orbAv);
  assert.equal(orbMarks.size, 1, 'boneless body advertises only its declared contact');
  const orbWorld = landmarkWorld(orbMarks.get('halo'));
  assert.ok(Math.abs(orbWorld.pos.x - 2) < 1e-6 && Math.abs(orbWorld.pos.y - 1.5) < 1e-6 && Math.abs(orbWorld.pos.z + 1) < 1e-6,
    'boneless root-anchored contact follows body root');

  // M1 + S1: REAL three-vrm (GLTFLoader + VRMLoaderPlugin + VRMUtils.rotateVRM0) parity across VRM0/VRM1 (plain & rest-turned)
  // comparing browser deriveLandmarks/landmarkWorld, server/MCPL headless rig (contactAnchorCtxForGltf), and pure-JSON fallback.
  const { GLTFLoader } = await import('../../client/node_modules/three/examples/jsm/loaders/GLTFLoader.js');
  const { VRMLoaderPlugin, VRMMetaLoaderPlugin, VRMUtils } = await import('../../client/node_modules/@pixiv/three-vrm/lib/three-vrm.module.js');
  const { fixture } = await import('../fixtures/body-fixture.ts');
  const { glbJson, rigMath } = await import('../../shared/rig.js');
  const { bodyProfileFromGltf } = await import('../../shared/contact.js');
  const { pointClass } = await import('../../shared/protocol/consent.js');
  const { contactAnchorCtxForGltf } = rigMath(THREE);
  const turn = (x: number, y: number, z: number, deg: number) => {
    const s = Math.sin(deg * Math.PI / 360) / Math.hypot(x, y, z);
    return [x * s, y * s, z * s, Math.cos(deg * Math.PI / 360)];
  };
  const turns = {
    hips: turn(0, 1, 0, 30), spine: turn(1, 0, 0, 20), chest: turn(0, 1, 1, 47),
    upperChest: turn(0, 1, 0, 55), head: turn(0, 0, 1, 15), leftMiddleProximal: turn(0, 0, 1, 65),
  };
  const patchGlb = (bytes: Uint8Array, mutate: (g: any) => void) => {
    const g = glbJson(bytes);
    mutate(g);
    const dv0 = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const oldJsonLen = dv0.getUint32(12, true);
    const binOffset = 20 + oldJsonLen;
    const binTail = bytes.subarray(binOffset);
    const jb = new TextEncoder().encode(JSON.stringify(g));
    const pad = (4 - (jb.length % 4)) % 4;
    const newJsonLen = jb.length + pad;
    const out = new Uint8Array(20 + newJsonLen + binTail.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
    dv.setUint32(12, newJsonLen, true); dv.setUint32(16, 0x4e4f534a, true);
    out.set(jb, 20); out.fill(0x20, 20 + jb.length, 20 + newJsonLen);
    out.set(binTail, 20 + newJsonLen);
    return { bytes: out, json: g };
  };
  const loadRealVrm = async (bytes: Uint8Array) => {
    const loader = new GLTFLoader();
    loader.register((p: any) => new VRMLoaderPlugin(p, {
      metaPlugin: new VRMMetaLoaderPlugin(p, { acceptLicenseUrls: [p.json.extensions?.VRMC_vrm?.meta?.licenseUrl] }),
    }));
    loader.register(() => ({ name: 'no-texture-upload', loadTexture: async () => new THREE.Texture() }));
    const gltf: any = await new Promise((res, rej) => loader.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '', res, rej));
    const vrm = gltf.userData.vrm;
    VRMUtils.rotateVRM0(vrm);
    const root = new THREE.Object3D();
    root.add(vrm.scene);
    root.updateMatrixWorld(true);
    return { vrm, root };
  };
  for (const [label, baseBytes] of [
    ['VRM0', fixture(1, true)],
    ['VRM0-turned', fixture(1, true, turns)],
    ['VRM1', fixture(1, false)],
    ['VRM1-turned', fixture(1, false, turns)],
  ] as [string, Uint8Array][]) {
    const { bytes, json } = patchGlb(baseBytes, (g) => {
      const hipsIdx = g.extensions?.VRMC_vrm?.humanoid?.humanBones?.hips?.node
        ?? g.extensions?.VRM?.humanoid?.humanBones?.find((h: any) => h.bone === 'hips')?.node;
      const chestIdx = g.extensions?.VRMC_vrm?.humanoid?.humanBones?.chest?.node
        ?? g.extensions?.VRM?.humanoid?.humanBones?.find((h: any) => h.bone === 'chest')?.node;
      const tail1 = g.nodes.length, tailTip = tail1 + 1, wingL = tail1 + 2;
      g.nodes.push(
        { name: 'Tail1', translation: [0, -0.2, 0.4], children: [tailTip] },
        { name: 'TailTip', translation: [0, -0.25, 0.5], extras: { eidoverse: { contact: { name: 'tail_tip', offset: [0, 0, 0.1], tier: 'intimate' } } } },
        { name: 'Wing_L', translation: [1.2, 0.1, -0.15], extras: { eidoverse: { contact: { name: 'wing_tip', tier: 'social' } } } },
      );
      (g.nodes[hipsIdx].children ??= []).push(tail1);
      (g.nodes[chestIdx].children ??= []).push(wingL);
      g.asset = { ...(g.asset ?? {}), extras: { eidoverse: { contacts: {
        hip_tag: { bone: 'hips', offset: [0.1, -0.2, -0.3], tier: 'social' },
        btail: { bone: 'hips', offset: [0, -0.45, -0.9], tier: 'intimate' },
        uc_wing: { bone: 'upperChest', offset: [0.9, 0.1, -0.15], tier: 'intimate' },
        lsh_tag: { bone: 'leftShoulder', offset: [0, 0, -0.6], tier: 'social' },
        lfin_tag: { bone: 'leftMiddleProximal', offset: [0.05, 0.02, -0.1], tier: 'social' },
        halo: { offset: [0, 2.0, 0.2], tier: 'social' },
      } } } };
    });
    const { vrm, root } = await loadRealVrm(bytes);
    const profRig = bodyProfileFromGltf(json, contactAnchorCtxForGltf(json));
    const marks = deriveLandmarks({ root, vrm: Object.assign(vrm, { userData: { ...(vrm.userData ?? {}), contactSpecs: profRig.contacts } }) });
    for (const name of ['tail_tip', 'wing_tip', 'hip_tag', 'btail', 'uc_wing', 'lsh_tag', 'lfin_tag', 'halo']) {
      const browserPos = landmarkWorld(marks.get(name)).pos;
      const rec = profRig.bounds!.receivers.find((r: any) => r.name === name)!;
      assert.ok(rec, `${label} rig produced receiver for ${name}`);
      const d = Math.hypot(browserPos.x - rec.pts[0][0], browserPos.y - rec.pts[0][1], browserPos.z - rec.pts[0][2]);
      assert.ok(d < 1e-4, `${label}/rig three-vrm parity for ${name}: gap=${d}`);
    }
    for (const [name, bone, wantCls] of [
      ['btail', 'hips', 'intimate'],
      ['uc_wing', 'upperChest', 'intimate'],
      ['lsh_tag', 'leftShoulder', 'touch'],
      ['lfin_tag', 'leftMiddleProximal', 'touch'],
    ] as const) {
      const tipPos = landmarkWorld(marks.get(name)).pos;
      const bonePos = vrm.humanoid.getNormalizedBoneNode(bone).getWorldPosition(new THREE.Vector3());
      const midPos = bonePos.clone().lerp(tipPos, 0.5);
      assert.equal(pointClass([0, 0, 0], tipPos.toArray(), profRig.bounds), wantCls, `${label}: drawn ${name} tip gated as ${wantCls}`);
      assert.equal(pointClass([0, 0, 0], midPos.toArray(), profRig.bounds), wantCls, `${label}: drawn ${name} midpoint gated as ${wantCls}`);
    }
  }
  // R9 NIT: duplicate node names resolve in DFS tree order on both browser `getObjectByName` and server `walkGltfGraph`
  {
    const dupJson = {
      asset: { version: '2.0', extras: { eidoverse: { contacts: { dup_tag: { node: 'Tag', offset: [0, 0, 0], tier: 'social' } } } } },
      scene: 0, scenes: [{ nodes: [0] }],
      nodes: [
        { name: 'Root', children: [2, 1] },
        { name: 'Tag', translation: [0.9, 1.0, 0] },  // lower array index, later in DFS tree order
        { name: 'Tag', translation: [-0.4, 1.0, 0] }, // higher array index, FIRST in DFS tree order
      ],
    };
    const root = new THREE.Group(); root.name = 'Root';
    const first = new THREE.Object3D(); first.name = 'Tag'; first.position.set(-0.4, 1.0, 0);
    const second = new THREE.Object3D(); second.name = 'Tag'; second.position.set(0.9, 1.0, 0);
    root.add(first); root.add(second); root.updateMatrixWorld(true);
    const av = { root, vrm: { scene: root, humanoid: null, userData: { contactSpecs: contactsFromGltf(dupJson) } } };
    const lm = deriveLandmarks(av);
    const bPos = landmarkWorld(lm.get('dup_tag')!).pos.toArray();
    const sPos = bodyProfileFromGltf(dupJson, contactAnchorCtxForGltf(dupJson)).bounds!.receivers[0]!.pts[0]!;
    assert.ok(Math.abs(bPos[0] - (-0.4)) < 1e-6 && Math.abs(sPos[0] - bPos[0]) < 1e-6,
      `duplicate node name resolves in DFS tree order on both browser and server: browser=${JSON.stringify(bPos)}, server=${JSON.stringify(sPos)}`);
  }
}
let tested = 0, worst = 0;
const good = suiteRigs(), reached = new Set<string>();   // rig/side pairs with an unbounded palm-down reach
for (const rig of good) for (const side of ['left', 'right']) for (const normal of [[0, -1, 0], [0, 0, -1]]) {
  const av = makeAvatar(rig.P, { realParent: rig.realParent, vrm0: rig.vrm0 });
  const chain: any = measureChain(av, side + 'Hand');
  assert.ok(chain);
  // A known nonzero local palm anchor tests the correction independently of
  // ray placement, across the shipped bone hierarchies (including VRM0).
  chain.palmOffset = [.025, -.018, .012];
  chain.guards = [];
  av.root.rotation.y = .7; av.root.scale.setScalar(1.3); av.root.updateMatrixWorld(true);
  const shoulder = av.root.worldToLocal(chain.nodes.upper.getWorldPosition(new THREE.Vector3()));
  const target = av.root.localToWorld(shoulder.add(new THREE.Vector3(0, -.12, (chain.L1 + chain.L2) * .7)));
  const out: any = solveChain(chain, av, target.toArray(), null, { palm: { dir: normal } });
  assert.ok(out.ok);
  chain.nodes.upper.quaternion.fromArray(out.upper);
  chain.nodes.lower.quaternion.fromArray(out.lower);
  chain.nodes.end.quaternion.fromArray(out.hand);
  av.root.updateMatrixWorld(true);
  const actual = chain.nodes.end.localToWorld(new THREE.Vector3(...chain.palmOffset));
  const gap = actual.distanceTo(target);
  assert.ok(Math.abs(gap - out.res.gap) < 1e-6, `${rig.name}/${side}: reported gap follows actual palm`);
  assert.ok(gap <= Math.hypot(...chain.palmOffset) * 1.3 + 1e-6, 'difficult orientations never worsen the initial palm gap');
  if (normal[1] === -1 && !out.res.bound.length) { worst = Math.max(worst, gap); tested++; reached.add(`${rig.name}/${side}`); }
}
const missed = good.flatMap((r: any) => ['left', 'right'].map((side) => `${r.name}/${side}`)).filter((k: string) => !reached.has(k));
assert.ok(!missed.length, `every rig reaches palm-down, unbounded, with both hands; not ${missed.join(', ')}`);
assert.ok(worst < .005, `palm should land within 5mm, worst ${worst}`);
console.log(`Landmark regressions passed; ${tested} unbounded palm reaches across ${good.length} rigs, worst ${(worst * 1000).toFixed(2)}mm.`);

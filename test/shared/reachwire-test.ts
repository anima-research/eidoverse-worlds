/**
 * reachwire — the descriptor grammar and the event edges, no scene required.
 *
 *   bun test/shared/reachwire-test.ts
 *
 * Everything here is wire-facing: descriptors arrive from OTHER processes and
 * other versions, so the reader must fold garbage to nothing (never throw in
 * a frame loop) and the edge logic must fire each event exactly once.
 */
import {
  REACH_LIMBS, canonicalLimb, normalizeReachTarget, normalizeReachBag,
  reachTargetsWho, sameReach, describeTarget, diffReach, classifyIncomingReach,
} from '../../shared/reachwire.js';

let failures = 0;
const check = (label: string, ok: boolean, detail?: string) => {
  console.log(ok ? `  \x1b[32m✓\x1b[0m ${label}` : `  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ''}\x1b[0m`);
  if (!ok) failures++;
};

console.log('\nlimb names, as people write them');
check("'right' → rightHand", canonicalLimb('right') === 'rightHand');
check("'left hand' → leftHand", canonicalLimb('left hand') === 'leftHand');
check("'LEFT_FOOT' → leftFoot", canonicalLimb('LEFT_FOOT') === 'leftFoot');
check("'tail' → null", canonicalLimb('tail') === null);
check('four limbs', REACH_LIMBS.length === 4);

console.log('\ntargets normalize or fold to nothing');
{
  const lm = normalizeReachTarget({ who: 'mythos', point: 'left shoulder' });
  check('landmark form normalizes identifier on the wire without premature humanoid aliasing', lm?.who === 'mythos' && lm?.point === 'left_shoulder');
  check('declared alias-colliding names like nape / back_neck survive wire normalization intact',
    normalizeReachTarget({ who: 'mythos', point: 'nape' })?.point === 'nape'
    && normalizeReachTarget({ who: 'mythos', point: 'back_neck' })?.point === 'back_neck');
  check('body-advertised custom point passes wire normalization', normalizeReachTarget({ who: 'mythos', point: 'tentacle' })?.point === 'tentacle');
  check('malformed or prototype-key point → null',
    normalizeReachTarget({ who: 'mythos', point: '' }) === null
    && normalizeReachTarget({ who: 'mythos', point: 'bad!point' }) === null
    && normalizeReachTarget({ who: 'mythos', point: 'constructor' }) === null
    && normalizeReachTarget({ who: 'mythos', point: '__proto__' }) === null);
  check('standoff clamps to 0.2', normalizeReachTarget({ who: 'a', point: 'head_top', standoff: 9 })?.standoff === 0.2);
  check('negative standoff drops', normalizeReachTarget({ who: 'a', point: 'head_top', standoff: -1 })?.standoff === undefined);
  { let r; try { r = normalizeReachTarget(JSON.parse('{"who":"a","point":"head_top","standoff":{"valueOf":0,"toString":0}}')); } catch (e) { r = `threw ${e}`; }
    check('a standoff that is an object no Number() can read drops, never throws', r?.who === 'a' && r.standoff === undefined, String(JSON.stringify(r))); }
  const wp = normalizeReachTarget({ p: [1, 2, 3] });
  check('world point form, space omitted', !!wp && wp.space === undefined);
  check("space 'world' normalizes to omitted", normalizeReachTarget({ p: [1, 2, 3], space: 'world' })?.space === undefined);
  check("space 'self' kept", normalizeReachTarget({ p: [0, 1, 0], space: 'self' })?.space === 'self');
  check('avatar space kept', normalizeReachTarget({ p: [0, 1, 0], space: 'mythos' })?.space === 'mythos');
  check('NaN point → null', normalizeReachTarget({ p: [1, NaN, 3] }) === null);
  check('short point → null', normalizeReachTarget({ p: [1, 2] }) === null);
  check('string → null', normalizeReachTarget('shoulder_l' as any) === null);
  check('null → null', normalizeReachTarget(null) === null);
}

console.log('\nbags: unknown limbs and malformed entries drop');
{
  const bag = normalizeReachBag({
    rightHand: { t: { who: 'a', point: 'head_top' }, palm: false, reached: true },
    leftHand: { t: { p: [0, 0, 0], space: 'self' } },
    tail: { t: { p: [0, 0, 0] } },
    leftFoot: { t: { who: 'a', point: 'bad!point' } },
  });
  check('two limbs survive', bag !== null && Object.keys(bag!).length === 2);
  check('palm:false kept', bag?.rightHand?.palm === false);
  check('reached kept', bag?.rightHand?.reached === true);
  check('empty bag → null', normalizeReachBag({ tail: {} }) === null);
  check('non-object → null', normalizeReachBag('x' as any) === null);
  check('reached:"yes" drops (attestation is boolean)', normalizeReachBag({ rightHand: { t: { p: [0, 0, 0] }, reached: 'yes' } })?.rightHand?.reached === undefined);
}

console.log('\nwho a reach is aimed at');
{
  const lm = { t: normalizeReachTarget({ who: 'me', point: 'head_top' })! };
  const sp = { t: normalizeReachTarget({ p: [0, 1, 0], space: 'me' })! };
  const wp = { t: normalizeReachTarget({ p: [0, 1, 0] })! };
  check('landmark on me → me', reachTargetsWho(lm, 'me'));
  check('point in my frame → me', reachTargetsWho(sp, 'me'));
  check('world point → nobody', !reachTargetsWho(wp, 'me'));
  check('landmark on them ≠ me', !reachTargetsWho(lm, 'you'));
}

console.log('\nreach identity ignores the reached flag');
{
  const a = normalizeReachBag({ rightHand: { t: { who: 'x', point: 'head_top' } } })!.rightHand;
  const b = normalizeReachBag({ rightHand: { t: { who: 'x', point: 'head_top' }, reached: true } })!.rightHand;
  const c = normalizeReachBag({ rightHand: { t: { who: 'x', point: 'shoulder_l' } } })!.rightHand;
  const d = normalizeReachBag({ rightHand: { t: { who: 'x', point: 'head_top' }, palm: false } })!.rightHand;
  check('same aim ± reached → same', sameReach(a, b));
  check('different point → different', !sameReach(a, c));
  check('palm opt-out is part of the aim', !sameReach(a, d));
  const p1 = normalizeReachBag({ leftHand: { t: { p: [1, 2, 3] } } })!.leftHand;
  const p2 = normalizeReachBag({ leftHand: { t: { p: [1, 2, 3] } } })!.leftHand;
  const p3 = normalizeReachBag({ leftHand: { t: { p: [1, 2, 3.001] } } })!.leftHand;
  check('same point → same', sameReach(p1, p2));
  check('moved point → different', !sameReach(p1, p3));
}

console.log('\nevents fire on edges, exactly once');
{
  const B = (spec: any) => normalizeReachBag(spec);
  const aiming = B({ rightHand: { t: { who: 'me', point: 'shoulder_l' } } });
  const arrived = B({ rightHand: { t: { who: 'me', point: 'shoulder_l' }, reached: true } });
  const retargeted = B({ rightHand: { t: { who: 'me', point: 'head_top' }, reached: true } });
  const elsewhere = B({ rightHand: { t: { who: 'you', point: 'head_top' } } });

  check('new reach at me → one reach event',
    JSON.stringify(diffReach(null, aiming, 'me').map((e) => e.type)) === '["reach"]');
  check('held aim, no arrival → silence', diffReach(aiming, aiming, 'me').length === 0);
  check('arrival → one touch', JSON.stringify(diffReach(aiming, arrived, 'me').map((e) => e.type)) === '["touch"]');
  check('held touch → silence', diffReach(arrived, arrived, 'me').length === 0);
  check('retarget while touching → reach + touch',
    JSON.stringify(diffReach(arrived, retargeted, 'me').map((e) => e.type).sort()) === '["reach","touch"]');
  check('let go → one release', JSON.stringify(diffReach(arrived, null, 'me').map((e) => e.type)) === '["release"]');
  check('reach at someone else → not my event', diffReach(null, elsewhere, 'me').length === 0);
  check('retarget AWAY from me → my release',
    JSON.stringify(diffReach(arrived, elsewhere, 'me').map((e) => e.type)) === '["release"]');
  check('descriptor arriving already reached → reach + touch (caller seeds baselines)',
    JSON.stringify(diffReach(null, arrived, 'me').map((e) => e.type).sort()) === '["reach","touch"]');
  const twoLimbs = B({
    rightHand: { t: { who: 'me', point: 'shoulder_l' } },
    leftHand: { t: { who: 'me', point: 'shoulder_r' } },
  });
  check('two limbs → two reach events', diffReach(null, twoLimbs, 'me').length === 2);
}

console.log('\nwords');
check("your shoulder", describeTarget(normalizeReachTarget({ who: 'me', point: 'shoulder_l' }), 'me') === 'your shoulder_l');

console.log('\nincoming reach classification (#183)');
{
  const c = classifyIncomingReach({ ok: true, gap: 0.01, bound: [], reached: true }, { t: { who: 'me', point: 'shoulder_l' } });
  const o = classifyIncomingReach({ ok: true, gap: 1.4, bound: ['reach'], reached: false }, { t: { who: 'me', point: 'shoulder_l' } });
  const j = classifyIncomingReach({ ok: true, gap: 0.2, bound: ['cone'], reached: false }, { t: { who: 'me', point: 'shoulder_l' } });
  const cyc = classifyIncomingReach({ ok: false, why: 'cyclic-reach' }, { t: { who: 'me', point: 'shoulder_l' } });
  const att = classifyIncomingReach(undefined, { t: { who: 'me', point: 'shoulder_l' }, reached: true });
  check('solved close → contact', c.contact === true && c.state === 'contact' && c.stateSource === 'solver', JSON.stringify(c));
  check('solved bound reach → out_of_range', o.contact === false && o.state === 'out_of_range' && o.stateSource === 'solver', JSON.stringify(o));
  check('solved joint-bound → tracking', j.contact === false && j.state === 'tracking' && j.stateSource === 'solver', JSON.stringify(j));
  check('unsolved cyclic → tracking with why', cyc.contact === false && cyc.state === 'tracking' && cyc.why === 'cyclic-reach', JSON.stringify(cyc));
  check('attestation fallback → contact', att.contact === true && att.state === 'contact' && att.stateSource === 'reacher_attestation', JSON.stringify(att));
}
check("their shoulder", describeTarget(normalizeReachTarget({ who: 'mythos', point: 'shoulder_l' })) === "mythos's shoulder_l");
check('world point', describeTarget(normalizeReachTarget({ p: [1.234, 0, 2] }))?.startsWith('the point [1.23'));
check('self frame', describeTarget(normalizeReachTarget({ p: [0, 1, 0], space: 'self' }))!.includes('their own frame'));
check('your frame', describeTarget(normalizeReachTarget({ p: [0, 1, 0], space: 'me' }), 'me')!.includes('your frame'));

console.log('\n#14 body-advertised contact points (contactsFromGltf, fail-closed tier, tags, bounds fallback)');
{
  const { contactsFromGltf, bodyProfileFromGltf, canonicalPoint, contactsMatchingTags, pointsUpTo, normalizeContactSpec, normalizeContactTags, BUILTIN_CONTACT_TAGS, MAX_CONTACT_POINTS, MAX_CONTACT_TAGS } = await import('../../shared/contact.js');
  const { namedPointClass, pointClass } = await import('../../shared/protocol/consent.js');
  // 1. Humanoid VRM with asset.extras + per-node extras + null hide + author overrides (tiers stand as written)
  const vrmWithCustom = {
    asset: {
      version: '2.0',
      extras: {
        eidoverse: {
          contacts: {
            wing_l: { node: 'Wing_L', offset: [0.3, 0.1, 0], normal: [0, 1, 0], tier: 'social', tags: ['wing', 'limb', 'WING'] },
            chest_front: { bone: 'chest', offset: [0, 0.1, 0.15], tier: 'social', tags: ['chest'] }, // author override stands
            head_top: { bone: 'head', offset: [0, 0.2, 0], tier: 'social', tags: ['crown', 'head'] }, // author override stands
            shoulder_l: { bone: 'leftUpperArm', offset: [0.1, 0, 0], tier: 'intimate', tags: ['shoulder'] }, // author override stands
            hand_l: null, // hides default
            constructor: { offset: [0, 0, 0], tier: 'social' }, // prototype key ignored
            'bad!name': { offset: [0, 0, 0], tier: 'social' }, // malformed name ignored
          },
        },
      },
    },
    nodes: [
      { name: 'Hips', children: [1, 2] },
      { name: 'Head', extras: { eidoverse: { contact: { name: 'beak', offset: [0, 0, 0.12], normal: [0, 0, 1], tier: 'intimate', tags: ['face', 'beak'] } } } },
      { name: 'Wing_L' },
    ],
    extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 }, head: { node: 1 } } } } },
  };
  const hc = contactsFromGltf(vrmWithCustom);
  check('#14 humanoid merges custom contacts, per-node contact, and hides null default',
    !!hc.wing_l && !!hc.beak && !hc.hand_l && !!hc.shoulder_l && hc.beak.node === 'Head' && hc.wing_l.tags?.join(',') === 'wing,limb');
  // S5: missing or unrecognized tier ALWAYS fails closed to intimate (both tier and consent class)
  const badTiers: unknown[] = [undefined, 'Social', 'none', 'public', '', 0, null, ['social'], {}];
  const badTierResults = badTiers.map((tier, i) => {
    const spec: any = { offset: [0, 1, 0] };
    if (tier !== undefined) spec.tier = tier;
    const c = contactsFromGltf({ asset: { version: '2.0', extras: { eidoverse: { contacts: { [`p_${i}`]: spec } } } } });
    return { tier, gotTier: c[`p_${i}`]?.tier, gotCls: namedPointClass(`p_${i}`, c)?.cls };
  });
  check('#14 missing or unrecognized tier fails closed to intimate across all invalid shapes',
    badTierResults.every((r) => r.gotTier === 'intimate' && r.gotCls === 'intimate'),
    JSON.stringify(badTierResults.filter((r) => r.gotTier !== 'intimate' || r.gotCls !== 'intimate')));
  // S2: single tier===intimate rule across defaults and declared overrides (authors' declared tiers stand as written)
  check('#14 declared override wins over default and uses single tier===intimate rule',
    hc.chest_front?.tier === 'social' && namedPointClass('chest_front', hc)?.cls === 'touch'
    && hc.head_top?.tier === 'social' && namedPointClass('head_top', hc)?.cls === 'touch'
    && hc.shoulder_l?.tier === 'intimate' && namedPointClass('shoulder_l', hc)?.cls === 'intimate'
    && namedPointClass('eye_l')?.cls === 'intimate' && namedPointClass('wing_l', hc)?.cls === 'touch');
  // S3: canonicalPoint prefers exact declared name before humanoid alias fallback
  const withNape = { nape: { offset: [0, 1.5, -0.1], tier: 'social', declared: true }, neck_back: { bone: 'neck', tier: 'familiar' } };
  check('#14 canonicalPoint prefers exact declared name over alias and still resolves humanoid aliases',
    canonicalPoint('nape', withNape) === 'nape'
    && canonicalPoint('nape') === 'neck_back'
    && canonicalPoint('left shoulder') === 'shoulder_l'
    && canonicalPoint('left wing', hc) === 'wing_l'
    && canonicalPoint('hand_l', hc) === null && namedPointClass('hand_l', hc) === null);
  check('#14 pointsUpTo excludes tierless specs', pointsUpTo('social', { x: {} as any }).length === 0);
  // M1 + M2 + S1/S2: single production headless-rig path (contactAnchorCtxForGltf) across VRM0/VRM1, non-humanoid meshBox,
  // 8-joint full parent chain, over-clamp chain clipping, and 0.35 m radius / 64-point caps
  const THREE = await import('three');
  const { rigMath } = await import('../../shared/rig.js');
  const { contactAnchorCtxForGltf } = rigMath(THREE);
  const profileOf = (g: any) => bodyProfileFromGltf(g, contactAnchorCtxForGltf(g));
  let missingCtxThrew = false;
  try { (bodyProfileFromGltf as any)({ nodes: [] }); } catch { missingCtxThrew = true; }
  check('#14 R5 S2 bodyProfileFromGltf requires anchorCtx (no duplicate fallback)', missingCtxThrew);
  const vrm0Tail = profileOf({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'Hips', translation: [0, 0.95, 0], children: [1] },
      { name: 'TailTip', translation: [0, -0.45, 0.9], extras: { eidoverse: { contact: { name: 'tail_tip', tier: 'intimate', tags: ['tail'] } } } },
    ],
    extensions: { VRM: { humanoid: { humanBones: [{ bone: 'hips', node: 0 }] } } },
  });
  check('#14 VRM0 node-anchored tail receiver lands behind wearer (tip + mid-tail), never in front',
    pointClass([0, 0, 0], [0, 0.5, -0.9], vrm0Tail.bounds) === 'intimate'
    && pointClass([0, 0, 0], [0, 0.78, -0.5], vrm0Tail.bounds) === 'intimate'
    && pointClass([0, 0, 0], [0, 0.9, -0.32], vrm0Tail.bounds) === 'intimate'
    && pointClass([0, 0, 0], [0, 0.5, 0.9], vrm0Tail.bounds) === null);
  const vrm1RotBone = profileOf({
    asset: { version: '2.0', extras: { eidoverse: { contacts: { tail_tip: { bone: 'hips', offset: [0, -0.45, -0.9], tier: 'intimate' } } } } },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Hips', translation: [0, 0.95, 0], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] }],
    extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 } } } } },
  });
  check('#14 VRM1 bone-anchored contact uses normalized (unrotated) bone frame, not raw rest rotation',
    pointClass([0, 0, 0], [0, 0.5, -0.9], vrm1RotBone.bounds) === 'intimate'
    && pointClass([0, 0, 0], [-0.9, 0.5, 0], vrm1RotBone.bounds) === null);
  const winged = profileOf({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'Chest', translation: [0, 1.3, 0], children: [1, 2] },
      { name: 'WingL', translation: [1.5, 0.1, -0.2], extras: { eidoverse: { contact: { name: 'wing_l', tier: 'social' } } } },
      { name: 'WingR', translation: [-1.5, 0.1, -0.2], extras: { eidoverse: { contact: { name: 'wing_r', tier: 'social' } } } },
    ],
    extensions: { VRMC_vrm: { humanoid: { humanBones: { chest: { node: 0 } } } } },
  });
  check('#14 receiver capsules cover wings without claiming empty air in front of them',
    pointClass([0, 0, 0], [1.5, 1.4, -0.2], winged.bounds) === 'touch'
    && pointClass([0, 0, 0], [1.2, 1.4, 0.1], winged.bounds) === null);
  const inflatedAcc = profileOf({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Huge', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [-500, -500, -500], max: [500, 500, 500] }],
  });
  const inflatedNode = profileOf({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'Hips', translation: [0, 0.9, 0], children: [1] },
      { name: 'Far', translation: [800, 0, 0], extras: { eidoverse: { contact: { name: 'far_pt', tier: 'social', radius: 99 } } } },
    ],
    extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 } } } } },
  });
  check('#14 M2 clamps inflated accessor boxes and out-of-range nodes so no asset can capture distant world points',
    pointClass([0, 0, 0], [40, 1, 0], inflatedAcc.bounds) === null
    && pointClass([0, 0, 0], [400, 0.1, 0], inflatedNode.bounds) === null
    && pointClass([0, 0, 0], [1.5, 0.5, 0], inflatedNode.bounds) === null);
  // R4 M1: VRM0 bone-anchored contacts flip offset (normalizedHumanBonesRoot sits inside π-turned vrm.scene)
  const vrm0Bone = profileOf({
    asset: { version: '2.0', extras: { eidoverse: { contacts: { hip_tag: { bone: 'hips', offset: [0.1, -0.2, -0.3], tier: 'social' } } } } },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Hips', translation: [0, 1.0, 0] }],
    extensions: { VRM: { humanoid: { humanBones: [{ bone: 'hips', node: 0 }] } } },
  });
  check('#14 R4 M1 VRM0 bone-anchored contact flips offset into browser frame',
    pointClass([0, 0, 0], [-0.1, 0.8, 0.3], vrm0Bone.bounds) === 'touch'
    && pointClass([0, 0, 0], [0.1, 0.8, -0.3], vrm0Bone.bounds) === null);
  // R4 M2: non-humanoids keep clamped meshBox (or core cylinder when meshless) alongside declared contacts
  const crowProf = profileOf({
    asset: { version: '2.0', extras: { eidoverse: { contacts: {
      wing_l: { offset: [0.3, 1.0, 0], tier: 'social' },
      beak: { offset: [0, 1.4, 0.2], tier: 'intimate' },
    } } } },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'CrowMesh', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [-0.3, 0, -0.4], max: [0.3, 1.5, 0.4] }],
  });
  const quadProf = profileOf({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'QuadMesh', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [-0.3, 0, -1.2], max: [0.3, 1.6, 1.2] }],
  });
  const meshlessProf = profileOf({
    asset: { version: '2.0', extras: { eidoverse: { contacts: { orb: { offset: [0, 1.0, 0.8], tier: 'social' } } } } },
    nodes: [{ name: 'Orb' }],
  });
  check('#14 R4 M2 non-humanoid keeps coarse meshBox (and core cylinder when meshless) alongside declared receivers',
    pointClass([0, 0, 0], [0, 0.8, 0], crowProf.bounds) === 'touch'
    && pointClass([0, 0, 0], [0, 0.5, 0], crowProf.bounds) === 'touch'
    && pointClass([0, 0, 0], [0, 1.0, -0.3], crowProf.bounds) === 'touch'
    && pointClass([0, 0, 0], [0, 1.4, 0.2], crowProf.bounds) === 'intimate'
    && pointClass([0, 0, 0], [0, 0.8, 1.0], crowProf.bounds) === null
    && pointClass([0, 0, 0], [0.25, 0.2, 0.9], quadProf.bounds) === 'touch'
    && pointClass([0, 0, 0], [0, 1.4, 0.9], quadProf.bounds) === 'touch'
    && pointClass([0, 0, 0], [0, 1.0, -1.1], quadProf.bounds) === 'touch'
    && pointClass([0, 0, 0], [0, 0.5, 0], meshlessProf.bounds) === 'touch');
  // R4 M3: parent chain walks full depth (8-joint tail base covered all the way to hips)
  const tailNodes: any[] = [{ name: 'Hips', translation: [0, 1.0, 0], children: [1] }];
  for (let i = 1; i <= 8; i++) {
    tailNodes.push({
      name: `Tail${i}`,
      translation: [0, 0, -0.2],
      ...(i < 8 ? { children: [i + 1] } : { extras: { eidoverse: { contact: { name: 'tail_tip', tier: 'social' } } } }),
    });
  }
  const longTail = profileOf({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: tailNodes,
    extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 } } } } },
  });
  check('#14 R4 M3 full parent chain covers base of an 8-joint tail without step<4 cutoff',
    pointClass([0, 0, 0], [0, 1.0, -0.35], longTail.bounds) === 'touch'
    && pointClass([0, 0, 0], [0, 1.0, -0.55], longTail.bounds) === 'touch'
    && pointClass([0, 0, 0], [0, 1.0, -1.6], longTail.bounds) === 'touch');
  // R5 S1: a receiver whose tip extends past ±2.5 m still keeps its in-clamp parent chain segments
  const overTailNodes: any[] = [{ name: 'Hips', translation: [0, 1.0, 0], children: [1] }];
  for (let i = 1; i <= 6; i++) {
    overTailNodes.push({
      name: `OTail${i}`,
      translation: [0, 0, i === 1 ? -1.2 : -0.32], // -1.2, -1.52, -1.84, -2.16, -2.48, -2.80 (past clamp!)
      ...(i < 6 ? { children: [i + 1] } : { extras: { eidoverse: { contact: { name: 'over_tail', tier: 'intimate' } } } }),
    });
  }
  const overTail = profileOf({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: overTailNodes,
    extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 } } } } },
  });
  check('#14 R5 S1 clips out-of-range tail tip while keeping its in-clamp base and mid segments covered',
    pointClass([0, 0, 0], [0, 1.0, -1.45], overTail.bounds) === 'intimate'
    && pointClass([0, 0, 0], [0, 1.0, -2.0], overTail.bounds) === 'intimate'
    && pointClass([0, 0, 0], [0, 1.0, -2.8], overTail.bounds) === null);
  // R7 S1 (clipPolylineToBox): a single segment crossing the clamp boundary (-3.2 m) gates its entire in-clamp span up to -2.5 m
  const crossTail = profileOf({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'Hips', translation: [0, 1.0, 0], children: [1] },
      { name: 'LongTailTip', translation: [0, 0, -3.2], extras: { eidoverse: { contact: { name: 'long_tail', tier: 'intimate' } } } },
    ],
    extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 } } } } },
  });
  check('#14 R7 S1 clipPolylineToBox covers the in-clamp span (-2.0 m, -2.4 m) of a tail whose tip sits at -3.2 m',
    pointClass([0, 0, 0], [0, 1.0, -2.0], crossTail.bounds) === 'intimate'
    && pointClass([0, 0, 0], [0, 1.0, -2.4], crossTail.bounds) === 'intimate'
    && pointClass([0, 0, 0], [0, 1.0, -3.0], crossTail.bounds) === null);
  // R7 S2 (shared walker, no depth-64 cap): a 70-joint tail covers base, mid-shaft, and tip without depth truncation
  const deepNodes: any[] = [{ name: 'Hips', translation: [0, 1.0, 0], children: [1] }];
  for (let i = 1; i <= 70; i++) {
    deepNodes.push({
      name: `DTail${i}`,
      translation: [0, 0, -0.03], // 70 * -0.03 = -2.10 m
      ...(i < 70 ? { children: [i + 1] } : { extras: { eidoverse: { contact: { name: 'deep_tail', tier: 'social' } } } }),
    });
  }
  const deepTail = profileOf({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: deepNodes,
    extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 } } } } },
  });
  check('#14 R7 S2 shared graph walker has no depth-64 cap (70-joint tail covered at base, mid-shaft, and tip)',
    pointClass([0, 0, 0], [0, 1.0, -0.35], deepTail.bounds) === 'touch'
    && pointClass([0, 0, 0], [0, 1.0, -1.05], deepTail.bounds) === 'touch'
    && pointClass([0, 0, 0], [0, 1.0, -2.10], deepTail.bounds) === 'touch');
  // R7 S4 (clipNoFilter): a chain with an ancestor at 400 m stays strictly inside the clamp (never captures 100 m or 3.0 m)
  const anc400 = profileOf({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'Hips', translation: [0, 1.0, 0], children: [1] },
      { name: 'FarAnc', translation: [400, 0, 0], children: [2] },
      { name: 'BackIn', translation: [-399.8, 0, 0], extras: { eidoverse: { contact: { name: 'back_in', tier: 'social' } } } },
    ],
    extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 } } } } },
  });
  check('#14 R7 S4 chain ancestor at 400 m is clipped to the clamp box (100 m and 3.0 m stay null; in-clamp tip stays gated)',
    pointClass([0, 0, 0], [100, 1.0, 0], anc400.bounds) === null
    && pointClass([0, 0, 0], [3.0, 1.0, 0], anc400.bounds) === null
    && pointClass([0, 0, 0], [0.2, 1.0, 0], anc400.bounds) === 'touch');
  // R5 M1: 0.35 m radius cap on in-clamp point (kills all radius-clamp mutants) + 64-point cap
  const bigRad = profileOf({
    asset: { version: '2.0', extras: { eidoverse: { contacts: { big: { offset: [0, 1.0, 0.2], radius: 99, tier: 'social' } } } } },
    nodes: [{ name: 'Root' }],
  });
  const manyPts: Record<string, any> = {};
  for (let i = 0; i < 70; i++) manyPts[`pt_${i}`] = { offset: [0, 1.0, 0.1 + (i % 10) * 0.1], tier: 'social' };
  const cappedPts = profileOf({ asset: { version: '2.0', extras: { eidoverse: { contacts: manyPts } } }, nodes: [{ name: 'Root' }] });
  check('#14 R5 M1 pins 0.35 m radius cap and 64-point cap',
    bigRad.contacts.big?.radius === 0.35
    && bigRad.bounds?.receivers[0]?.radius === 0.35
    && pointClass([0, 0, 0], [0, 1.0, 0.5], bigRad.bounds) === 'touch'
    && pointClass([0, 0, 0], [0, 1.0, 0.6], bigRad.bounds) === null
    && Object.keys(cappedPts.contacts).length === MAX_CONTACT_POINTS
    && (cappedPts.bounds?.receivers.length ?? 0) <= MAX_CONTACT_POINTS);
  check('#14 prototype & malformed keys rejected', !('constructor' in hc) && !('bad!name' in hc));
  check('#14 contactsMatchingTags finds tagged custom + default points',
    contactsMatchingTags(hc, ['wing']).join(',') === 'wing_l'
    && contactsMatchingTags(hc, ['crown']).includes('head_top'));

  // 2. Non-humanoid GLB with declared contacts: NO forged humanoid points, declared `top` wins cleanly
  const octopusGlb = {
    asset: {
      version: '2.0',
      extras: {
        eidoverse: {
          contacts: {
            top: { offset: [0, 0.9, 0], normal: [0, 1, 0], tier: 'social', tags: ['mantle', 'top'] },
            tentacle_1: { offset: [0.4, 0.2, 0.3], tier: 'social', tags: ['tentacle', 'limb'] },
          },
        },
      },
    },
    nodes: [{ name: 'Mantle' }],
  };
  const oc = contactsFromGltf(octopusGlb);
  check('#14 non-humanoid GLB uses only declared contacts (no forged humanoid bones, declared top wins)',
    Object.keys(oc).sort().join(',') === 'tentacle_1,top' && oc.top.declared === true && oc.top.offset?.[1] === 0.9);

  // 3. Non-humanoid GLB with ZERO declared contacts: falls back to mesh bounds { center, top, front, back }
  const bareGlb = {
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Body', mesh: 0, translation: [0, 0.5, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [-0.4, -0.5, -0.3], max: [0.4, 0.5, 0.3] }],
  };
  const bc = contactsFromGltf(bareGlb);
  check('#14 undeclared non-humanoid GLB falls back to root/bounds center, top, front, back',
    Object.keys(bc).sort().join(',') === 'back,center,front,top'
    && Math.abs(bc.top.offset![1] - 1.0) < 1e-6 && Math.abs(bc.center.offset![1] - 0.5) < 1e-6
    && Math.abs(bc.front.offset![2] - 0.3) < 1e-6 && Math.abs(bc.back.offset![2] + 0.3) < 1e-6
    && bc.top.how === 'bounds');

  // 4. Caps enforced (MAX_CONTACT_POINTS, MAX_CONTACT_TAGS) and cyclic node graph never hangs
  const many: Record<string, any> = {};
  for (let i = 0; i < MAX_CONTACT_POINTS + 10; i++) many[`pt_${i}`] = { offset: [0, 0, 0], tier: 'social', tags: Array.from({ length: MAX_CONTACT_TAGS + 5 }, (_, j) => `t${j}`) };
  const capped = contactsFromGltf({ asset: { version: '2.0', extras: { eidoverse: { contacts: many } } }, nodes: [{ children: [1] }, { children: [0] }] });
  check('#14 caps contact points and tags per body safely even on cyclic nodes',
    Object.keys(capped).length === MAX_CONTACT_POINTS && capped.pt_0.tags!.length === MAX_CONTACT_TAGS);

  // 5. Public glTF asset schema narrows strictly to anchor, offset, normal, radius (clamped 0.05..0.35), tier, tags:
  //    internal raycast hints and unknown future fields (shape, sense, pressure) are ignored; VRChat built-in tags map cleanly.
  const narrowed = normalizeContactSpec({
    bone: 'head',
    from: [0, 1, 0], toward: 'neck', along: 0.5, extendFrom: 'chest', atBone: 'leftEye', fallbackOffset: [0, 0, 0.1],
    shape: 'capsule', sense: 'pressure', pressure: [0, 1],
    radius: 3.0, tier: 'social', tags: ['Head', 'HandL', 'FootR', 'FingerL', 'custom-wing'],
  });
  check('#14 R6 public glTF schema ignores internal raycast hints & future fields, clamps radius to 0.35, and normalizes VRChat built-in tags',
    !!narrowed
    && narrowed.how === 'declared'
    && narrowed.radius === 0.35
    && !('from' in narrowed) && !('toward' in narrowed) && !('along' in narrowed)
    && !('extendFrom' in narrowed) && !('atBone' in narrowed) && !('fallbackOffset' in narrowed)
    && !('shape' in narrowed) && !('sense' in narrowed) && !('pressure' in narrowed)
    && narrowed.tags?.join(',') === 'head,hand_l,foot_r,finger_l,custom-wing'
    && BUILTIN_CONTACT_TAGS.includes('head') && BUILTIN_CONTACT_TAGS.includes('hand_l') && BUILTIN_CONTACT_TAGS.includes('finger_r')
    && normalizeContactTags(['Torso', 'HandR', 'FootL']).join(',') === 'torso,hand_r,foot_l');
}

console.log(failures ? `\n\x1b[31m${failures} failing\x1b[0m` : '\n\x1b[32mall passing\x1b[0m');
process.exit(failures ? 1 : 0);

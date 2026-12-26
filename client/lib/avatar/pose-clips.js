import { AnimationClip } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMAnimationLoaderPlugin, createVRMAnimationClip } from '@pixiv/three-vrm-animation';

export async function parsePoseAnimation(bytes) {
  const loader = new GLTFLoader();
  loader.register(parser => new VRMAnimationLoaderPlugin(parser));
  const gltf = await new Promise((resolve, reject) => loader.parse(bytes.slice(0), '', resolve, reject));
  const animation = gltf.userData.vrmAnimations?.[0];
  if (!animation) throw new Error('VRMA has no humanoid animation');
  return animation;
}

const prepared = new WeakMap();   // animation -> Map(rig -> WeakRef(tracks)): kept only while a body uses them
/** An animation's clip for this body. Bodies with the same rig share the keyframes; the clip is each caller's own, so a
 *  mixer gives each its own action. */
export function retargetPoseAnimation(animation, vrm) {
  const { humanoidTracks: h, expressionTracks: e, lookAtTrack } = animation;
  if (lookAtTrack || e.preset.size || e.custom.size) return createVRMAnimationClip(animation, vrm);   // a face's tracks are bound to its own body
  const rig = JSON.stringify([vrm.meta.metaVersion, vrm.humanoid.normalizedRestPose.hips.position[1],   // everything the keyframes are made from
    ...[...h.translation.keys(), ...h.rotation.keys()].map((n) => vrm.humanoid.getNormalizedBoneNode(n)?.name)]);
  if (!prepared.has(animation)) prepared.set(animation, new Map());
  const rigs = prepared.get(animation);
  let tracks = rigs.get(rig)?.deref();
  if (!tracks) rigs.set(rig, new WeakRef(tracks = createVRMAnimationClip(animation, vrm).tracks));
  return new AnimationClip('Clip', animation.duration, tracks);
}

export function syncClipPhase(avatar, sample, stamp) {
  const slot = sample.clipTimeSlot ?? sample.clip;
  if (!Number.isFinite(sample.clipTime) || sample.clipTime < 0 || avatar.currentSlot !== slot || !avatar.current) return false;
  const rate = Number.isFinite(sample.clipRate) && sample.clipRate >= 0 && sample.clipRate <= 3.2 ? sample.clipRate : null;
  if (rate !== null) avatar.current.timeScale = rate;
  if (stamp.time === sample.clipTime && stamp.slot === slot && stamp.rate === rate) return false;
  const duration = avatar.current.getClip().duration;
  avatar.current.time = duration > 0 ? sample.clipTime % duration : 0;
  stamp.time = sample.clipTime; stamp.slot = slot; stamp.rate = rate;
  return true;
}

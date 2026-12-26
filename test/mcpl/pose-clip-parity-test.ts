// gate: needs=EIDOVERSE_DIR
// test/mcpl/pose-clip-parity-test.ts — a headless body's pose clips land every joint where the browser's mixer puts it (within
// 1e-6 m, idle/sit/sitchair/lie at three times; on the committed fixture as VRM 0 and VRM 1, and on two VRM 1 library bodies
// with the library's clips), and syncClipPhase follows a remote clip's phase, pause and slot.
//   EIDOVERSE_DIR=<library checkout> BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/mcpl/pose-clip-parity-test.ts
import {PoseClips} from '../../mcpl/pose-clips.ts';
import {parsePoseAnimation,retargetPoseAnimation,syncClipPhase} from '../../client/lib/avatar/pose-clips.js';
import {ReachBody} from '../../mcpl/physics.ts';
import {glbJson,humanBones,worldPositions} from '../../mcpl/rig.ts';
import {fixture,postureFixture} from '../fixtures/body-fixture.ts';
import * as THREE from '../../client/node_modules/three/build/three.module.js';
import {existsSync,readFileSync} from 'node:fs';
import {join,relative,resolve,sep} from 'node:path';
let fail=0;const check=(s:string,v:boolean)=>{console.log(v?'PASS':'FAIL',s);if(!v)fail++;};
const parity=async(label:string,g:any,vrm0:boolean,animation:any,apply:(animation:any,body:any,time:number)=>void)=>{
 const bones=humanBones(g),wp=worldPositions(g),P:any={};
 for(const [name,index] of Object.entries(bones))P[name]=wp(index);
 Object.defineProperty(P,'__vrm0',{value:vrm0});
 const byNode=new Map(Object.entries(bones).map(([name,index])=>[index,name])),parents=new Map<number,number>();g.nodes.forEach((n:any,i:number)=>(n.children??[]).forEach((c:number)=>parents.set(c,i)));
 const parent:any={};for(const [name,index] of Object.entries(bones)){let up=parents.get(index as number);while(up!=null&&!byNode.has(up))up=parents.get(up);parent[name]=up==null?null:byNode.get(up);}
 const a=await ReachBody.fromSkeleton(P,parent),b=await ReachBody.fromSkeleton(P,parent);if(!a||!b)throw new Error(`${label}: no rig`);
 const browserClip=retargetPoseAnimation(animation,b.av.vrm),mixer=new THREE.AnimationMixer(b.av.root);mixer.clipAction(browserClip).play();
 for(const time of [.1,.37,.88]){
  a.poseAt([1,2,3],.4,null);b.av.root.position.set(1,2,3);b.av.root.rotation.y=.4;
  apply(animation,a,time);mixer.setTime(time);b.av.root.updateMatrixWorld(true);
  const delta=Math.max(...Object.keys(a.av.nodes).map(name=>a.av.nodes[name].getWorldPosition(new THREE.Vector3()).distanceTo(b.av.nodes[name].getWorldPosition(new THREE.Vector3()))));
  check(`${label}, t=${time}: headless joints match browser mixer`,delta<1e-6);
 }
};
const clips=new PoseClips('http://unused.invalid');
for(const vrm0 of [false,true])for(const slot of ['idle','sit','sitchair','lie'] as const){
 const bytes=postureFixture(slot),animation=await parsePoseAnimation(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
 await parity(`${slot}, VRM${vrm0?'0':'1'}`,glbJson(fixture(1,vrm0)),vrm0,animation,(an,body,t)=>clips.apply(an,body,t));
}
// Bodies with one rig share one set of keyframes (0.1 MB a clip each, otherwise); a taller body's hips keep their own height.
{const animation=await parsePoseAnimation(postureFixture('idle').slice().buffer),bodyAt=async(tall:number)=>{const g=glbJson(fixture(tall,false)),wp=worldPositions(g),P:any={};for(const [n,i] of Object.entries(humanBones(g)))P[n]=wp(i as number);return (await ReachBody.fromSkeleton(P,{}))!.av.vrm;};
 const [a,b,tall]=[await bodyAt(1),await bodyAt(1),await bodyAt(1.5)].map(v=>retargetPoseAnimation(animation,v));
 check('two bodies with one rig share keyframes but not the clip; a taller one has its own',a.tracks===b.tracks&&a.uuid!==b.uuid&&a.tracks!==tall.tracks);}
const library=process.env.EIDOVERSE_DIR;
check('EIDOVERSE_DIR names the asset library',!!library&&existsSync(join(library,'eidoverse/assets/vrms')));
if(library){
 const clipRoot=resolve(library,'eidoverse/assets/animations');
 const served=Bun.serve({port:0,hostname:'127.0.0.1',fetch(req){
  const file=resolve(library,decodeURIComponent(new URL(req.url).pathname).replace(/^\/library\//,''));
  if(!file.startsWith(clipRoot+sep))return new Response('outside the clip folder',{status:403});
  return existsSync(file)?new Response(readFileSync(file)):new Response('missing',{status:404});
 }});
 try{
  const escape='eidoverse/assets/animations/'+relative(clipRoot,import.meta.path).split(sep).join('/');
  const outside=await fetch(`http://127.0.0.1:${served.port}/library/${escape.replaceAll('/','%2F')}`);
  check('the clip server refuses a path that climbs out of the library with ../',outside.status===403);
  const real=new PoseClips(`http://127.0.0.1:${served.port}`);
  for(const vrm of ['claude.vrm','aporia.vrm'])for(const slot of ['idle','sit','sitchair','lie'] as const)
   await parity(`library ${vrm} ${slot}`,glbJson(readFileSync(join(library,'eidoverse/assets/vrms',vrm))),false,await real.load(slot),(an,body,t)=>real.apply(an,body,t));
 }finally{served.stop(true);}
}
const stamp:any={},avatar:any={currentSlot:'sit',current:{time:0,getClip:()=>({duration:2})}};
check('new phase sample is applied modulo duration',syncClipPhase(avatar,{clip:'sit',clipTime:5.5},stamp)&&avatar.current.time===1.5);
avatar.current.time+=.1;check('same sample does not freeze animation between packets',!syncClipPhase(avatar,{clip:'sit',clipTime:5.5},stamp)&&avatar.current.time===1.6);
avatar.currentSlot='lie';check('same numeric phase in a new slot still applies',syncClipPhase(avatar,{clip:'lie',clipTime:5.5},stamp)&&avatar.current.time===1.5);
check('unloaded/fallback clip is not assigned the wrong phase',!syncClipPhase(avatar,{clip:'sit',clipTime:1},stamp));
check('a paused owner freezes the matching remote clip',syncClipPhase(avatar,{clip:'lie',clipTime:5.5,clipRate:0},stamp)&&avatar.current.timeScale===0);
avatar.current.timeScale=1;syncClipPhase(avatar,{clip:'lie',clipTime:5.5,clipRate:0},stamp);
check('pause remains applied between duplicate phase samples',avatar.current.timeScale===0);
avatar.currentSlot='sitchair';
check('mount-owned phase can differ from the controller clip',syncClipPhase(avatar,{clip:'idle',clipTimeSlot:'sitchair',clipTime:1.25,clipRate:1},stamp)&&avatar.current.time===1.25);
console.log(fail?`${fail} failed`:'all passed');process.exit(fail?1:0);

import {THREE,frameBody,rigNamed,frame} from '../fixtures/reach-frame-fixture.ts';
import {tryUntil} from '../gate/wait.ts';
const {initReachNet,setMyReach,clearMyReach,myReachBag,applyRemoteReach,reachToward,noteReachRefused,reachRefusedFor,clearReachRefused}=await import('../../client/lib/player/reach-net.js');
let current:any=null;const messages:string[]=[];
const dispatch=await(await import('../fixtures/reach-command-fixture.ts')).commandsFor(()=>current,messages);
let fail=0;function check(n:string,v:boolean){console.log(v?'PASS':'FAIL',n);if(!v)fail++;}
const rig=rigNamed('claude_suit');if(!rig||rig.err)throw new Error(`claude_suit rig required: ${rig?.err}`);console.log(`rig: claude_suit (${rig.fixture?'test/fixtures/claude_suit-rig.json':'on disk'}, ${rig.boneCount} bones)`);
function body(){
 const av=frameBody(rig);av.__marks=new Map(['left','right'].map(side=>['hand_'+side[0],{node:av.nodes[side+'Hand'],offset:new THREE.Vector3(),normal:new THREE.Vector3(0,0,1)}]));
 current=av;
 initReachNet({me:()=>av,myId:()=>'owner',avatarOf:(id:string)=>id==='owner'?av:null});clearMyReach();return av;
}
const results:any[]=[];
for(const order of ['follower-first','producer-first']){
 const av=body();const p={p:[.02,1.12,.24],space:'self'};
 const producer=()=>setMyReach('leftHand',p,{palm:false});const follower=()=>dispatch('touch','self hand_l right');
 if(order==='follower-first'){follower();producer();}else{producer();follower();}
 let used:number[]=[];const liveTarget=av._reach.get('rightHand').target;
 av._reach.get('rightHand').target=()=>{const result=liveTarget();used=Array.isArray(result)?result:result.pos;return result;};
 for(let f=0;f<100;f++)frame(av,f);
 const target=used;const left=av.nodes.leftHand.getWorldPosition(new THREE.Vector3()).toArray();
 check(`${order}: target is the producer's live hand`,Math.hypot(...left.map((v:number,i:number)=>v-target[i]))<.021);
 results.push(av.nodes.rightHand.getWorldPosition(new THREE.Vector3()).toArray());
 setMyReach('leftHand',{p:[.1,1.06,.32],space:'self'},{palm:false});for(let f=100;f<200;f++)frame(av,f);
 const frameTarget=av._reach.get('rightHand').target(),moved=Array.isArray(frameTarget)?frameTarget:frameTarget.pos;
 check(`${order}: retargeting producer moves follower target`,Math.hypot(...moved.map((v:number,i:number)=>v-target[i]))>.03);
 dispatch('letgo','left');for(let f=200;f<260;f++)frame(av,f);
 check(`${order}: single-limb clear preserves the other relation`,!av._reach.has('leftHand')&&av._reach.has('rightHand')&&!!myReachBag()?.rightHand);
}
check('same final relations give insertion-order independent hand position',Math.hypot(...results[0].map((v:number,i:number)=>v-results[1][i]))<1e-5);
const receiptBody=body();setMyReach('leftHand',{p:[.02,1.12,.24],space:'self'},{palm:false});dispatch('touch','self hand_l right');for(let f=0;f<100;f++)frame(receiptBody,f);
await tryUntil('the human receipt is reported',()=>messages.some(m=>m.includes('endpoint gap')),{ms:3000,step:20});
check('human receipt reports endpoint distance rather than rest',messages.some(m=>m.includes('endpoint gap'))&&!messages.some(m=>m.includes('rests on')));
for(const order of ['left-first','right-first'])for(const warmed of [false,true]){
 const av=body(),label=`${order}/${warmed?'previously-solving':'cold'} cycle`;
 if(warmed){
  setMyReach('leftHand',{p:[.02,1.12,.24],space:'self'},{palm:false});
  setMyReach('rightHand',{p:[-.02,1.12,.24],space:'self'},{palm:false});
  for(let f=0;f<100;f++)frame(av,f);
 }
 const commands=order==='left-first'?['self hand_r left','self hand_l right']:['self hand_l right','self hand_r left'];
 for(const command of commands)dispatch('touch',command);
 if(warmed){
  // A paused/sparse clip may not rewrite these bones. Refusing a newly
  // cyclic relation must still withdraw the last successful reach pose.
  av._applyReach(1/60,0);av.root.updateMatrixWorld(true);
  check(`${label}: cyclic retarget restores the paused clip base`,['left','right'].every(side=>['UpperArm','LowerArm','Hand'].every(bone=>av.nodes[side+bone].quaternion.angleTo(new THREE.Quaternion())<1e-6)));
 }
 for(let f=0;f<30;f++)frame(av,f);
 check(`${label}: cyclic refusal clears endpoint attestation`,av._reach.size===2&&[...av._reach.values()].every((r:any)=>r.bound.includes('cyclic-reach')&&r.gap===null)&&!myReachBag()?.leftHand?.reached&&!myReachBag()?.rightHand?.reached);
 const descriptor=myReachBag();
 dispatch('letgo','left');
 for(let f=0;f<200;f++)frame(av,f);
 check(`${label}: release removes private entry and unblocks survivor`,!av._reach.has('leftHand')&&!myReachBag()?.leftHand&&!!myReachBag()?.rightHand&&Number.isFinite(av.reachStatus().rightHand?.gap)&&!av.reachStatus().rightHand?.bound.includes('cyclic-reach'));
 const survivor=av._reach.get('rightHand'),prior=survivor?.solved?.hand?.slice();
 let used:number[]=[];const originalTarget=survivor.target;
 survivor.target=()=>{const result=originalTarget();used=Array.isArray(result)?result:result.pos;return result;};
 av.root.position.x+=.15;for(let f=0;f<30;f++)frame(av,f);
 const target=av.nodes.leftHand.getWorldPosition(new THREE.Vector3()).toArray();
 check(`${label}: survivor updates live target and endpoint receipt`,used.length===3&&Math.hypot(...used.map((v:number,i:number)=>v-target[i]))<.021&&!!prior&&Math.abs(survivor.solved.hand[0]-prior[0]-.15)<1e-5&&Number.isFinite(av.reachStatus().rightHand?.gap));
 // The remote presence door must retire the same private entry when its
 // descriptor disappears, without depending on another explicit command.
 const remote=body(),r:any={id:'owner',avatar:remote};
 if(warmed){
  applyRemoteReach(r,{reach:{leftHand:{t:{p:[.02,1.12,.24],space:'self'},palm:false},rightHand:{t:{p:[-.02,1.12,.24],space:'self'},palm:false}}});
  for(let f=0;f<100;f++)frame(remote,f);
 }
 applyRemoteReach(r,{reach:descriptor});for(let f=0;f<30;f++)frame(remote,f);
 applyRemoteReach(r,{reach:{rightHand:descriptor.rightHand}});for(let f=0;f<200;f++)frame(remote,f);
 check(`${label}: remote descriptor removal unblocks survivor`,!remote._reach.has('leftHand')&&Number.isFinite(remote.reachStatus().rightHand?.gap)&&!remote.reachStatus().rightHand?.bound.includes('cyclic-reach'));
 applyRemoteReach(r,{});for(let f=0;f<200;f++)frame(remote,f);
 check(`${label}: a sample with no reach removes the remaining private entry`,remote._reach.size===0);
 // Recreate through the human door, then clear all without first breaking
 // the cycle. Absence, rather than zero weight, is the release contract.
 const all=body();for(const command of commands)dispatch('touch',command);frame(all,0);
 dispatch('letgo','');for(let f=0;f<200;f++)frame(all,f);
 check(`${label}: letgo all removes every cyclic entry`,all._reach.size===0&&!myReachBag());
}

// Non-humanoid /touch and /letgo (#555): resolve body's advertised reach:* chains (default IK mitten, left/right, explicit chain name, real chat wording, and no-reach refusal).
{
 const makeNonHumanoid=(chains:Record<string,any>)=>{
  const active=new Map<string,any>();
  const av:any={
   bodyTags:{ok:true,fromVrm:false,chains},
   vrm:{userData:{contactSpecs:{cloud_top:{},antenna_tip:{}}}},
   root:{position:new THREE.Vector3()},
   setReach(k:string,t:any,o:any){if(!Object.hasOwn(chains,k))return false;active.set(k,{t,o});return true;},
   clearReach(k:string|null){if(k==null)active.clear();else active.delete(k);},
   reachStatus(){return {};},
   _active:active,
  };
  current=av;
  initReachNet({me:()=>av,myId:()=>'owner',avatarOf:(id:string)=>id==='owner'?av:null});
  clearMyReach();
  return av;
 };
 const cloud=makeNonHumanoid({antenna:{mode:'aim',nodes:['A','B']},mitten_l:{mode:'ik',nodes:['C','D']},mitten_r:{mode:'ik',nodes:['E','F']}});
 const m0=messages.length;
 dispatch('touch','self');
 dispatch('touch','self left');
 dispatch('touch','self antenna');
 const touchMsgs=messages.slice(m0);
 check('non-humanoid /touch picks default mitten_r, left→mitten_l, explicit antenna, and uses real chain names in chat',
  cloud._active.has('mitten_r')&&cloud._active.has('mitten_l')&&cloud._active.has('antenna')
   &&touchMsgs.some(m=>m.includes('(mitten_r)'))&&touchMsgs.some(m=>m.includes('(mitten_l)'))&&touchMsgs.some(m=>m.includes('(antenna)'))
   &&!touchMsgs.some(m=>m.includes('right hand')||m.includes('undefined')));
 const m1=messages.length;
 dispatch('letgo','left');
 dispatch('letgo','antenna');
 dispatch('letgo','bogus');
 const letgoMsgs=messages.slice(m1);
 check('non-humanoid /letgo clears left→mitten_l and explicit antenna with real names, and refuses unknown chain without wiping survivor',
  !cloud._active.has('mitten_l')&&!cloud._active.has('antenna')&&cloud._active.has('mitten_r')
   &&letgoMsgs.some(m=>m.includes('mitten_l'))&&letgoMsgs.some(m=>m.includes('antenna'))
   &&letgoMsgs.some(m=>/no reach chain called "bogus"/.test(m)));
 dispatch('letgo','');

 makeNonHumanoid({});
 const m2=messages.length;
 dispatch('touch','self');
 dispatch('letgo','left');
 const noneMsgs=messages.slice(m2);
 check('body with no reach chains says so plainly on /touch and /letgo',
  noneMsgs.length>=2&&noneMsgs.every(m=>/nothing to reach with/i.test(m)));

 // Non-humanoid /anim (#555): accept body's own loaded gesture clips (e.g. puff), exclude locomotion & missing clips, honor playOnce refusal.
 const animPlayed:string[]=[];
 let animRefuse=false;
 const animCloud:any={
  vrm:{humanoid:null,userData:{bodyTags:{ok:true,fromVrm:false,clips:{idle:'IdleBob',puff:'PuffBounce',cheer:'PuffBounce',ghost:'MissingClip'}}}},
  actions:{idle:{},puff:{},cheer:{}},
  playOnce(n:string){animPlayed.push(n);return animRefuse?{ok:false,applied:false,code:'unsupported'}:{ok:true,applied:true,clip:n};},
 };
 current=animCloud;
 const m3=messages.length;
 dispatch('anim','puff');
 dispatch('anim','wave');
 animRefuse=true;
 dispatch('anim','cheer');
 await Promise.resolve();
 const animMsgs=messages.slice(m3);
 check('non-humanoid /anim plays body clips (puff), refuses wave listing loaded gesture clips (not idle/missing), and logs playOnce refusal',
  animPlayed.includes('puff')&&!animPlayed.includes('wave')
   &&animMsgs.some(m=>m.includes('puff')&&m.includes('cheer')&&!m.includes('idle')&&!m.includes('ghost'))
   &&animMsgs.some(m=>m.includes('doesn\'t have a "cheer"')));
 current={vrm:{humanoid:null,userData:{bodyTags:{ok:true,fromVrm:false,clips:{idle:'IdleBob'}}}},actions:{idle:{}},playOnce:()=>({ok:false})};
 const m4=messages.length;
 dispatch('anim','wave');
 check('non-humanoid body with only locomotion clips says it has no gesture animations on /anim',
  messages.slice(m4).some(m=>/no gesture animations/i.test(m)));

 // Deferred refusal clear (#555): refused at t=0, allowed & retried 5s later (inside 16s throttle window) keeps refusal until window ends, then clears + logs if still held; fresh refusal/drop keeps refusal intact.
 const cloud2=makeNonHumanoid({mitten_r:{mode:'ik',nodes:['E','F']}});
 cloud2.reachStatus=()=>({mitten_r:{gap:0.005,weight:1,bound:[]}});
 const chatLog:string[]=[];
 let fakeNow=1000;
 const pending:{at:number;fn:()=>void}[]=[];
 const fakeSched=(fn:()=>void,ms:number)=>{pending.push({at:fakeNow+ms,fn});};
 const advanceTo=(t:number)=>{fakeNow=t;for(let i=0;i<pending.length;){if(pending[i].at<=fakeNow){const job=pending.splice(i,1)[0];job.fn();}else i++;}};
 clearReachRefused();
 noteReachRefused('sunny','touch',fakeNow);
 fakeNow+=5000;
 reachToward('mitten_r','sunny','cloud_top',(_s:string,m:string)=>chatLog.push(m),{now:()=>fakeNow,schedule:fakeSched});
 advanceTo(fakeNow+600);
 const heldDuringWindow=!!reachRefusedFor('sunny')&&!chatLog.some(m=>m.includes('reaches sunny'))&&pending.length===1;
 advanceTo(1000+16050);
 const clearedAfterWindow=!reachRefusedFor('sunny')&&chatLog.some(m=>m.includes("your mitten_r reaches sunny's cloud_top"));
 // Control: if the reach is dropped by a fresh refusal before the window ends, refusal stays and no false success is logged.
 const cBefore=chatLog.length;
 noteReachRefused('sunny','touch',fakeNow);
 fakeNow+=5000;
 reachToward('mitten_r','sunny','cloud_top',(_s:string,m:string)=>chatLog.push(m),{now:()=>fakeNow,schedule:fakeSched});
 advanceTo(fakeNow+600);
 clearMyReach('mitten_r');
 noteReachRefused('sunny','touch',fakeNow);
 advanceTo(fakeNow+20000);
 const stayedRefused=!!reachRefusedFor('sunny')&&!chatLog.slice(cBefore).some(m=>m.includes('reaches sunny'));
 clearReachRefused();
 check('reachToward retries refusal-clear after 16s throttle window when still held (refused -> allowed 5s later), and stays refused if dropped',
  heldDuringWindow&&clearedAfterWindow&&stayedRefused);

 // Incoming reach/touch/release bus narration (#555): real initCommands() subscriptions format both humanoid and non-humanoid limb labels to chat.
 const m5=messages.length;
 dispatch.emit('reach',{who:'sunny',limb:'leftHand',point:'shoulder_l'});
 dispatch.emit('touch',{who:'sunny',limb:'mitten_r',point:'cloud_top'});
 dispatch.emit('release',{who:'sunny',limb:'mitten_r',point:'cloud_top'});
 const narrMsgs=messages.slice(m5);
 check('incoming reach/touch/release bus events narrate humanoid and non-humanoid limb labels to chat',
  narrMsgs.some(m=>m==="sunny reaches toward your shoulder_l (left hand)")
   &&narrMsgs.some(m=>m==="sunny's mitten_r touches your cloud_top")
   &&narrMsgs.some(m=>m==="sunny withdraws their mitten_r"));
}
console.log(fail?`${fail} failed`:'all passed');process.exit(fail?1:0);

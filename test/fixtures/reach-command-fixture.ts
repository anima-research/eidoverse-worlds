// Isolate unrelated UI/net services while running the actual /touch and
// /letgo registry handlers, reachnet descriptor path and Avatar methods.
import {mock} from 'bun:test';
import {fileURLToPath} from 'node:url';
export async function commandsFor(getMe:()=>any, messages:string[]) {
  const noop=()=>{};
  const listeners=new Map<string,Set<(p:any)=>void>>();
  const bus={
    on(evt:string,fn:(p:any)=>void){if(!listeners.has(evt))listeners.set(evt,new Set());listeners.get(evt)!.add(fn);return()=>listeners.get(evt)?.delete(fn);},
    emit(evt:string,payload:any){for(const fn of listeners.get(evt)??[]){try{fn(payload);}catch(e){console.error(`bus:${evt}`,e);}}},
  };
  const modules:any={
    'base.js':{CONFIG:{name:'owner'},bus,report:noop},
    'render/capture.js':{captureFrame:noop},
    'world.js':{entities:new Map(),avatarMounts:new Map(),componentMapOf:()=>null,roleOf:noop,worldHasOwner:()=>false},   // componentMapOf: handlers.js resolves a thing by its label (R 10-17)
    'net.js':{net:{myId:'owner'},identityOf:()=>null,replica:{st:{entities:{}},active:true},replicaActive:()=>true,sendRequest:async()=>({ok:true}),sendMod:noop,sendPuppet:noop,sendWorldFork:noop,sendWorldFound:noop,sendWorldReset:noop,requestDebug:noop,sendAnim:noop,sendDrag:noop},
    'player/remotes.js':{remotes:new Map()},
    'player/controller.js':{myState:{pos:{x:0,y:0,z:0}},setPosture:noop,loopAnim:()=>false,standUp:noop,sitHere:noop,flightReport:()=>'',flying:()=>false,offGround:()=>null,unstickMe:async()=>({spot:null,ok:false}),respawnAsked:async()=>({ok:false,refused:null})},
    'hand-actions.js':{punt:noop,grab:noop,put:noop,drop:noop,throwHeld:noop},'ui/chat.js':{logChat:(_who:string,text:string)=>messages.push(text)},
    'ui/ui.js':{toggleHelp:noop,flashHint:noop,toast:noop},'scene-graph.js':{sceneAttach:noop,sceneDetach:noop},
    'player/consent.js':{setPushable:noop,pushable:()=>false},'player/local-body.js':{trySitOn:noop,vacateSeat:noop},'player/my-body.js':{getMe},
    // the door (edit/writes.js send) and /panels' stylepanel: handlers.js imports both, and each reaches the whole edit UI
    'edit/writes.js':{send:async()=>({ok:true}),clientLevelFor:()=>'see'},'ui/style-panel.js':{panelAlpha:()=>1,setPanelAlpha:noop},
  };
  for(const [name,exports] of Object.entries(modules))mock.module(fileURLToPath(new URL('../../client/lib/'+name,import.meta.url)),()=>exports as any);
  const {initCommands}=await import('../../client/lib/ui/commands/handlers.js');
  initCommands();
  const {dispatch}=await import('../../client/lib/ui/commands/registry.js');
  return Object.assign(dispatch,{emit:bus.emit});
}

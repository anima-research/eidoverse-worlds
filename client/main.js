import { updateWater, updateWaterView, setWaterObjects, setSkyHider, setGroundFogWearer, waterDebug } from './lib/realize/water-volumes.js';
import { applyWorldLook } from './lib/render/active-sun.js';
import { updateGi, giDebug } from './lib/render/gi.js';
import { updateReflectionProbes, reflectionProbeDebug } from './lib/render/reflection-probe.js';
import { setMirrorHost, mirrorDebug } from './lib/render/mirrors.js';
import { setRoomObjects } from './lib/render/static-room.js';

import { say, identities } from './lib/net.js';
import { setInputAvailable } from './lib/player/input.js';
import { updateHelm, helmHull } from './lib/player/vehicles.js';
import { chooseClient } from './lib/ui/lite-choice.js';
import { THREE, scene, camera, renderer, canvas, groundUnderFog } from './lib/core.js';
import { stillUnmade, drawWhenMade } from './lib/render/shader-prewarm.js';
import { releaseBodyGate, armBodyGate } from './lib/render/body-gate.js';
import { CONFIG, bus, report, tee, colorFor, emptyWorldNotice } from './lib/base.js';
import { versionReady } from './lib/version.js';
import { makeAvatar, makeCapsuleAvatar, settleMeetings, ANIM_ORDER } from './lib/avatar/avatar.js';
import { commandIs, gestureOf, keyLabel } from '../shared/input.js';
import * as Win from './lib/ui/windows.js';
import { contributeThumbnail } from './lib/avatar/avatar-thumbnail.js';
import { updateSky, updateAutoSystems, skyArgs, setCloudQuality, hideSkyForWater } from './lib/sky/sky.js';
import { entities, buildsPending, anyBuildsPending, avatarMounts, roleOf, worldHasOwner, componentMapOf, bags, seatSocket, socketsOn, currentTerrainArgs, terrainPending } from './lib/world.js';
import { presence } from './lib/ui/presence.js';
import { initWorldQuad } from './lib/xr/world-quad.js';
import { foldParity } from './lib/debug/parity.js';
import { tickFarBoxes } from './lib/render/far-boxes.js';
import { initModelsRealizer, reconcileModels, residencyDebug, setResidencyFocus, drainPromoteTail, setPartGate } from './lib/realize/models.js';
import { initEnvironmentRealizer } from './lib/realize/environment.js';
import { initShaderBudget } from './lib/realize/shader-budget.js';
import { initSocialRealizer } from './lib/realize/social.js';
import { initStructureRealizer } from './lib/realize/structure.js';
import { initStructureUI } from './lib/edit/structure-ui.js';
import { initCauses } from './lib/realize/live-chat.js';
import './lib/realize/emitters.js';
import './lib/realize/pictures.js';
import './lib/edit/gi-card.js';
import './lib/realize/material.js';
import { tickSounds } from './lib/realize/sounds.js';
import { tickVideos } from './lib/realize/videos.js';
import { tickMotion } from './lib/motion.js';
import { tickLookAt } from './lib/realize/look-ats.js';
import { tickTexts } from './lib/realize/texts.js';
import { tickDecals } from './lib/realize/decals.js';
import { tickOpenables } from './lib/realize/openable.js';
import {
  myState, updateMe, updateInput, updateSpectator, setCamYaw, setPosture, togglePhotoMode,
  setRightsHook, setMeHook, setFolded, photoMode, setBoundsHook, setRespawnHooks, respawnMe, respawnAsked, flying as flyingNow, capSpeed,
  camView, setCamView, stopAutoWalk,
} from './lib/player/controller.js';
import { initUsePrompt } from './lib/ui/use-prompt.js';
import { setClimbObjects } from './lib/player/climb.js';
import { initClickUse, clickUseApi } from './lib/player/click-use.js';
import { lookAt } from './lib/ui/look-tip.js';
import { remotes, updateRemotes, updateGaze, serverNow } from './lib/player/remotes.js';
import { bodyAvoidRadius } from '../shared/spawn.js';
import { initOccupants } from './lib/player/occupants.js';
import * as participants from './lib/player/remotes.js';
import { capture, setScreenshotReadiness, setScreenshotPrepare, setScreenshotLook } from './lib/render/net-capture.js';
import { holdLook, lookInfo } from './lib/render/screenshot-quality.js';
import { setWaveClock, surfaceHeightAt } from './lib/water.js';
import { updateSplashes, throwWater, splashDebug } from './lib/realize/splashes.js';
import { addRipple } from './lib/realize/ripples.js';
import { myReachBag, myReachLimbs, myDefaultReachLimb, limbLabel, contactSpecsOf, myReachesAt, reachToward, releaseReachAt } from './lib/player/reach-net.js';
import {
  replica, net, connect, enterAs, initIdentity, loginUrl, wireNet, sendRequest, sendPose, sendTyping,
  setPoseOverride, sendPuppet, sendAnim, builtIn, joinWorld,
} from './lib/net.js';
import { poseCommands } from './lib/debug/pose-commands.js';
import { updateBuild, toggleBuildMode, setBuildMode, setReadOnlyMode, isBuilding, isReadOnly, isWorkspaceOpen, workspaceMode, editSurface, mayEdit, maySee, inspectThing, canInspectThing, pickVisibleAt } from './lib/edit/build.js';
import * as EditSel from './lib/edit/selection.js';
import { initWorldTravel, travelTo } from './lib/world-travel.js';
import { evictIdleProtos } from './lib/assets.js';
import { setMicLive } from './lib/audio/mic-state.js';
import { setSTT } from './lib/audio/stt.js';
import { hasBuildRights, plannedView, send as sendEdit } from './lib/edit/writes.js';
import { initPalette } from './lib/edit/catalog.js';
import { initConjure } from './lib/edit/generate.js';
import { state as worldState } from './lib/state.js';
import { micLive, earOn } from './lib/audio/mic-toggle.js';
import { initAudioPanel } from './lib/audio/audio-panel.js';
import { initSceneGraph, sceneSelect } from './lib/scene-graph.js';
import { initEditPanels } from './lib/edit/panels.js';
import { initEditLayout } from './lib/edit/layout.js';
import { initGizmo } from './lib/edit/gizmo.js';
import { initGripEdit } from './lib/edit/grip-edit.js';
import { initMaterialOverrides } from './lib/realize/material-draft.js';
import { initInstances, tickInstances } from './lib/realize/instances-draft.js';
import { initWorldEdge } from './lib/edge.js';
import { initEditGrid } from './lib/edit/edit-grid.js';
import { initXR, updateXR, bindXRSelf, isPresenting, withHeadShown } from './lib/xr/xr.js';
import { initPeople, personOf, isPhone, menuAt as personMenuAt, sheetFor as personSheet, stripFor as personStrip, statusOf as personStatus, crownHtml as personCrown } from './lib/ui/people.js';
import { initRolesPanels, openModeration, mayDebug } from './lib/ui/roles-panels.js';
import { tickXRMirror } from './lib/xr/xr-mirror.js';
import { ensureXRBodyHook, bindXRBodySelf, xrAvatarYaw, xrLookPitch, xrWire, xrSimActive } from './lib/xr/xr-body.js';
import { tickXRVignette } from './lib/xr/xr-vignette.js';
import { initVRPanel } from './lib/xr/vr-panel.js';
import {
  toast, flashHint, buildHelp, toggleHelp,
  togglePeopleHere, panelFrame, settingsFrame, setLoadingItems,
} from './lib/ui/ui.js';
import { initDock, paintPresence } from './lib/ui/dock.js';
import { setMenuSources } from './lib/ui/main-menu.js';
import { openJoinScreen } from './lib/ui/join-screen.js';
import { registerXRPanel } from './lib/xr/xr-panels.js';
import { initDebug, updateDebug, toggleDebug } from './lib/debug/debug.js';

versionReady.then((v) => console.log(v ? `[eidoverse] server build ${v.sha}${v.dirty === true ? ' (DIRTY TREE)' : v.dirty === false ? '' : ' (dirty: unknown)'} (code from ${v.commitTime}), up since ${v.startedAt}` : '[eidoverse] server build unknown (/version unavailable)'));
import { dragSim, updateBodyDrag, dragState } from './lib/ragdoll/body-drag.js';
import { initChat, logChat, chatXRPanel, mentionPerson } from './lib/ui/chat.js';
import { initPlates, updatePlates, plateAt, close as closePlate } from './lib/avatar/plate-card.js';
import { bodyEngine, setBodyEngine, listBodyEngines } from './lib/ragdoll/body-sim.js';
import { initHandActions, physicsApi, simShown, requestWithBody as handActionsRequest, moveTracked, trackedPlace } from './lib/hand-actions.js';
import { initMods, tickMods, modsApi } from './lib/mods.js';
import { initBoot, markPhase, finishBoot, bootDone, setBootAssets, whenBooted } from './lib/boot.js';
import { protoStats, forgetBytes, loadingItems, bootBytes, vrmaBytes, CLIP_SLOTS } from './lib/assets.js';
import { SEAT_CLIP_FILE } from '../shared/clip-defs.js';
import { grassTiles, heightAt, hasTerrain } from './lib/terrain.js';
import { grassDiag } from './lib/debug/grass-diag.js';
import { warmStats } from './lib/render/warm-queue.js';
import { budgetStats } from './lib/render/frame-budget.js';
import { pending, P, onIdle, loadStats } from './lib/render/scheduler.js';
import { laneStats as loadLaneStats } from './lib/render/load-work.js';
import { colliderCacheStats } from './lib/colliders.js';
import { statusChip, paintHud } from './lib/ui/status-chips.js';
import { governPerformance, governorDebug, whenCalm, applyPendingPixelRatio } from './lib/render/governor.js';
import { registerSystem, setSystemEnabled, startFrame, frameDebug } from './lib/render/frame-loop.js';
import { prepareCapture } from './lib/render/capture.js';
import { perf } from './lib/render/perf.js';
import { renderWorld, drawStats, setDrawBatching } from './lib/render/render.js';
import { updateMaterials, materialsDebug } from './lib/render/materials.js';
import { updateRig, rigDebug, setLampShadow, lampShadowState } from './lib/render/light-rig.js';
import { postDebug } from './lib/render/post.js';
import { settings } from './lib/settings.js';
import { startPrefetch } from './lib/prefetch.js';
import {
  getMe, setMe, getMyAvatarPath, getMyAvatarName, resolveMyAvatarPath,
  rosterLazy, chooseAvatar, announceWorn } from './lib/player/my-body.js';
import {
  initLocalBody, isDowned, activeRagdoll, goLimp, getUp, updateGetUp,
  stepRagdoll, updateMountedMe, updateSeatHint, seatLeaving, dismountMe,
} from './lib/player/local-body.js';
import { posable, pushable, setPosable, setPushable } from './lib/player/consent.js';
import { updateVoiceMouths } from './lib/audio/voice-mouths.js';
import { initActionBar, triggerAnim } from './lib/ui/action-bar.js';
import { initXRKeyboard } from './lib/xr/xr-keyboard.js';
import { initXRAsk } from './lib/xr/xr-ask.js';
import { initCommands, saveScreenshot } from './lib/ui/commands/handlers.js';
import { register as registerAction } from './lib/ui/actions.js';
import { initCommandBar } from './lib/ui/command-bar.js';
import { deriveLandmarks, debugMarkers, landmarkWorld } from './lib/avatar/landmarks.js';
import { measureChain, solveChain } from './lib/avatar/reach-bone.js';
import { canonicalPoint } from '../shared/contact.js';
import { initReachNet, setMyReach, clearMyReach } from './lib/player/reach-net.js';
import { DEFAULT_BODY } from '../shared/avatar-defs.js';
import { holdHeightUntilSolid } from './lib/arrival-hold.js';
import { restoreMyBody } from './lib/player/restore.js';
import { keepCamView, takeCamView } from './lib/player/cam-view.js';

if (CONFIG.params.has('mintthumbs')) {
  await (await import('./lib/debug/portraits.js')).mintThumbnails();
} else {

const isViewer = CONFIG.spectate || CONFIG.renderer;
// a page with a body has fetched every clip for itself; one without would show the first person to sit as standing
if (isViewer) for (const slot of [...CLIP_SLOTS, SEAT_CLIP_FILE]) vrmaBytes(slot).catch(() => {});

setResidencyFocus(() => myState?.pos ?? null);
setScreenshotLook({ hold: holdLook, info: lookInfo });   // an agent's screenshot quality (render/screenshot-quality.js)
setScreenshotReadiness(async (follow) => {
  const r = residencyDebug(), warm = warmStats();
  const body = !!remotes.get(follow)?.avatar, builds = anyBuildsPending();
  return { ready: body && !builds && !r.loading && !r.standins, body, builds, models: r.real,
    loading: r.loading + r.standins, compiling: warm.pending + (warm.running ? 1 : 0) };
});
initShaderBudget();
initModelsRealizer();
initEnvironmentRealizer();
initSocialRealizer();
initStructureRealizer();
initStructureUI();
initCauses();

initBoot({ world: CONFIG.world, name: CONFIG.name });
buildHelp();
const chatApi = initChat({
  send: (text) => say(text),
  typing: (to) => { sendTyping(to); getMe()?.setTyping(); },
  people,
  person: { menuAt: personMenuAt, sheetFor: personSheet, stripFor: personStrip, crownHtml: personCrown, muted: (n) => personOf(n).muted, presenting: () => isPresenting() },
});
initPeople({
  mentionPerson,
  presenting: () => isPresenting(),
  toast,
  openModLog: (who) => openModeration({ tab: 'log', who }),
  reach: {
    limbs: myReachLimbs,
    defaultLimb: myDefaultReachLimb,
    limbLabel,
    specsOf: contactSpecsOf,
    activeAt: myReachesAt,
    start: (limb, who, point) => reachToward(limb, who, point, logChat),
    release: (who) => releaseReachAt(who, logChat),
  },
});
initRolesPanels();
initCommandBar({ submit: chatApi.submit });
initActionBar();
initXRKeyboard();
initXRAsk();
initWorldQuad();
initVRPanel();
settingsFrame();
initDock([
  { id: 'chat', label: '💬' },
  { id: 'world', label: '🧱' },
  { id: 'actions', label: '👋' },
  { id: 'settings', label: '⚙️', icon: 'gear-six' },
  {
    id: 'edit', label: '🔧', icon: 'wrench', last: true,
    action: toggleBuildMode,
    active: () => isWorkspaceOpen(),
    title: (on) => (on ? (isReadOnly() ? 'leave inspector (B)' : 'leave builder mode (B)') : (mayEdit() ? 'builder mode (B)' : 'inspect world (B)')),
    gate: () => maySee(),
  },
]);
setMenuSources({ buildRights: () => editSurface() && hasBuildRights(), loginUrl: () => loginUrl() });
paintPresence(presence());
bus.on('presence:me', paintPresence);
initDebug({
  ragdoll: () => dragSim() ?? activeRagdoll(),
  downed: () => !!dragSim() || isDowned(),
  dragging: () => !!dragSim(),
  fps: () => perf.fps,
  perf: () => perf,
  bill: frameDebug,
  reLimp: () => { if (isDowned()) getUp(); goLimp(); },
});
wireNet({ capture });
await initIdentity();

let bodySettled = false;
if (isViewer) releaseBodyGate('viewer — no body expected'); else armBodyGate();
if (isViewer) {
  panelFrame().hide();
  bodySettled = true;
  markPhase('body', 1);
  start();
} else {
  const firstRun = CONFIG.params.has('join') || CONFIG.params.has('door') || (!CONFIG.params.has('name') && localStorage.getItem('ew-name-set') !== '1');
  if (firstRun) {
    rosterLazy().then((roster) => openJoinScreen({
      roster,
      needsKey: CONFIG.params.has('needkey'),
      login: loginUrl(),
      onEnter: ({ avatar, avatarName }) => {
        if (avatar) chooseAvatar(avatar, avatarName, { remember: true });
        start();
      },
    }));
  } else start();
}


if (CONFIG.params.has('sendlayout')) {
  bus.on('booted', () => setTimeout(() => {
    const frames = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith('ew-frame-')) { try { frames[k.slice(9)] = JSON.parse(localStorage.getItem(k)); } catch { } }
    }
    tee(`[layout] ${JSON.stringify({ vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio, locked: localStorage.getItem('ew-ui-locked') === '1', frames })}`);
    toast?.(`layout sent — ${Object.keys(frames).length} panels`, 'info', 4000);
  }, 1500));
}

if (globalThis.__ewLiteWhy === 'retry') statusChip({
  id: 'lite-retry', level: 'attn', label: 'last load stalled',
  title: "This world didn't finish loading last time",
  body: "We're trying the full 3D world again. If it keeps stalling or crashing here, the lite client has chat, the action bar and who's here, with no 3D.",
  actions: [{ label: 'switch to the lite client', run: () => chooseClient(true) }, { label: 'stay in 3D', clear: true }],
});

bus.on('bad-key', () => {
  toast('that join token was refused', 'err', 20000);
  rosterLazy().then((roster) => openJoinScreen({
    roster, needsKey: true, login: loginUrl(),
    onEnter: ({ avatar, avatarName }) => {
      if (avatar) chooseAvatar(avatar, avatarName);
      connect();
    },
  }));
});

bus.on('bad-name', ({ text, hint, login }) => openJoinScreen({ refused: { text, hint }, login, onEnter: ({ name }) => enterAs(name) }));
bus.on('renaming', ({ name }) => { dismountMe('script'); getMe()?.setName(name); });

function start() {
  connect();
  initPalette();
  initConjure();
  window.__voiceTransport = 'pending:sfu';
  import('./lib/audio/voice-sfu-bridge.js').then((m) => { m.initVoiceSfu(CONFIG.name); window.__voiceTransport = 'sfu'; })
    .catch((e) => { window.__voiceTransport = 'failed:sfu'; window.__voiceTransportError = String(e); console.error('voice init failed', e); });
  initAudioPanel();
  import('./lib/audio/tts.js')
    .then((vs) => vs.speakOwnSays(bus, () => net.myId || CONFIG.name))
    .catch((e) => console.warn('[voice] own-say hook not installed:', e));
  initSceneGraph();
  const editPanels = initEditPanels();
  bus.on('build-mode', (_on, m) => editPanels.show(m !== undefined ? m : workspaceMode()));
  initGizmo();
  initGripEdit();
  initMaterialOverrides();
  initInstances();
  initWorldEdge();
  initEditGrid();
  initEditLayout();

  if (!isViewer) {
    const wear = (path) => CONFIG.params.has('capsule') ? Promise.reject(new Error('?capsule=1: body loads refused')) : makeAvatar(CONFIG.name, path, { urgent: true });
    resolveMyAvatarPath()
      .then((path) => wear(path).then((av) => ({ av, path })).catch((e) => {
        report('avatar', e);
        const capsule = () => { toast('no body would load — wearing the capsule until one does. Pick another in Profile.', 'warn', 12000); tee('[body] capsule stand-in (chosen + default failed)'); return { av: makeCapsuleAvatar(CONFIG.name), path: 'capsule' }; };
        if (String(path).startsWith(DEFAULT_BODY)) return capsule();
        try { localStorage.removeItem('ew-avatar-path'); } catch { }
        toast(`your body (${getMyAvatarName()}) failed to load — wearing the default. Pick another in Profile.`, 'warn', 9000);
        chooseAvatar(DEFAULT_BODY, 'claude');
        return wear(DEFAULT_BODY).then((av) => ({ av, path: DEFAULT_BODY })).catch((e2) => { report('avatar default', e2); return capsule(); });      }))
      .then(({ av, path }) => {
        setMe(av);
        if (!av.isCapsule) announceWorn(path.split('/').pop().replace(/\.(?:vrm|glb).*$/i, ''), path);
        bodySettled = true;
        markPhase('body', 1);
        if (!av.isCapsule) whenCalm().then(() => contributeThumbnail(getMyAvatarName(), av.vrm, CONFIG.token, { path: getMyAvatarPath() }));
      })
      .catch((e) => { bodySettled = true; markPhase('body', 1); report('avatar', e); releaseBodyGate('body failed — the world must not wait'); checkReady(); });
  }
}

setLoadingItems(loadingItems);
setBootAssets({ items: loadingItems, bytes: bootBytes });
registerXRPanel(chatXRPanel);

let placed = false;
keepCamView({ world: () => CONFIG.world, camView });
wireNet({
  participants,
  myReachBag,
  toast,
  forgetBytes,
  myAvatarPath: () => getMyAvatarPath(),
  myState,
  me: () => getMe(),
  myVoice: () => ({ mic: micLive(), hear: earOn() }),
  onRestore: (r) => { placed = true; pendingTravelSpawn = null; needsWorldSpawn = false; restoreMyBody(r, { myState, setCamYaw, setPosture, setFolded, holdHeightUntilSolid }); const v = takeCamView({ world: CONFIG.world }); if (v) setCamView(v); },
  onSnapshotDone: () => {},
});

bus.on('sky-degraded', ({ msg, shader }) => { if (!shader) toast(msg, 'warn', 12000); });

initOccupants();

setRightsHook(() => net.myRights);
setMeHook(() => getMe());

setBoundsHook(() => replica.st?.entities?.['@world']?.c?.bounds ?? null);
const remoteScale = (r) => (r.buf?.length ? (r.buf[r.buf.length - 1]?.scale ?? 1) : (r.scale ?? r.avatar?.userScale ?? 1));
const remoteOccupied = (r) => {
  const p = r.buf?.[r.buf.length - 1]?.p ?? (r.buf?.length ? r.avatar?.root?.position?.toArray() : null);
  if (!Array.isArray(p) || p.length !== 3) return null;
  return { x: p[0], y: p[1], z: p[2], r: bodyAvoidRadius(r.avatar?.bodyHalfWidth?.(), remoteScale(r)) };
};
setRespawnHooks({
  fold: () => replica.st ?? null,
  actor: () => replica.you ?? null,
  send: (args) => handActionsRequest('move', args),
  ask: moveTracked,
  tracked: trackedPlace,
  occupied: () => [...remotes.values()].map(remoteOccupied).filter(Boolean),
  liveOccupied: () => [...remotes.values()].filter((r) => !r.stalled).map(remoteOccupied).filter(Boolean),
});
bus.on('arrival-refused', async () => { if ((await respawnAsked()).ok) flashHint("you're back at the start: your old spot couldn't be kept"); });   // hand-actions.js lost()
initHandActions({ aim: () => clickUseApi.aimPoint(), myPos: () => myState.pos, me: () => getMe(), camera, editing: () => isBuilding(), photo: () => photoMode, seated: () => !!myState.seat || !!avatarMounts.get(CONFIG.name)?.to, myState: () => myState, flying: () => flyingNow(), capSpeed: (v, ms) => capSpeed(v, ms), mounts: () => avatarMounts });
initUsePrompt({ myPos: () => myState.pos, camera, editing: () => isBuilding(), busy: () => photoMode || isDowned() });
setInputAvailable(() => net.joined && !CONFIG.renderer);
const _personRay = new THREE.Raycaster(), _personNdc = new THREE.Vector2();
const visibleUpTo = (o, stop) => {
  for (let cur = o; cur; cur = cur.parent) {
    if (!cur.visible) return false;
    if (cur === stop) return true;
  }
  return true;
};
function personAt(clientX, clientY) {
  const lock = document.pointerLockElement === canvas, r = canvas.getBoundingClientRect();
  if (!lock && (!r.width || !r.height)) return null;
  if (lock) _personNdc.set(0, 0);
  else _personNdc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  _personRay.setFromCamera(_personNdc, camera);
  let best = null;
  for (const [id, rem] of remotes) {
    const av = rem?.avatar;
    const target = av?.vrm?.scene;
    if (!av || !target || av._bodyHidden || !av.root?.visible || !target.visible) continue;
    const h = _personRay.intersectObject(target, true).find((x) => x.distance > 0.15 && visibleUpTo(x.object, av.root));
    if (h && (!best || h.distance < best.distance)) best = { id, distance: h.distance };
  }
  return best ?? (lock ? null : plateAt(clientX, clientY));
}
initClickUse({
  editing: () => isWorkspaceOpen(),
  busy: () => photoMode || isDowned(),
  myPos: () => myState.pos,
  personAt,
  openPersonMenu: (who, x, y) => { closePlate(); personMenuAt(who, x, y); },
  canLook: () => maySee(),
  canLookAt: (id) => canInspectThing(id),
  pickLook: (x, y) => pickVisibleAt(x, y),
  look: lookAt,
});
initReachNet({
  me: () => getMe(),
  myId: () => CONFIG.name,
  avatarOf: (id) => (id === CONFIG.name ? getMe() : remotes.get(id)?.avatar ?? null),
  actorOf: (id) => identities.get(id) ?? null,
  remoteOf: (id) => remotes.get(id) ?? null,
});
initMods();
initLocalBody({ logChat });
initCommands();

const MAIN_KEYS = [
  { id: 'key:help', title: 'help — keys and controls', keywords: ['?', 'keys', 'controls', 'how'], group: 'view',
    guard: () => !isBuilding(), run: () => toggleHelp() },
  { id: 'panel:edit', run: () => toggleBuildMode() },
  { id: 'world:inspect', title: 'inspect what\'s in front of you', keywords: ['inspect', 'examine', 'look', 'what is this', 'info', 'object', 'name'], group: 'view', icon: 'info',
    when: () => maySee() && !isWorkspaceOpen(), run: () => { inspectThing(pickVisibleAt()); } },
  { id: 'key:photo', title: 'photo mode (free camera)', keywords: ['camera', 'picture'], group: 'view', guard: () => !isWorkspaceOpen(), run: () => (helmHull() && !photoMode ? flashHint('photo mode needs the controls: get up from the helm first', 4000) : togglePhotoMode()) },
  { id: 'key:screenshot', title: 'save a screenshot', keywords: ['picture', 'capture'], group: 'view', prevent: true, run: () => saveScreenshot() },
  { id: 'panel:debug', title: 'debug panel', group: 'panels', icon: 'bug', detail: 'open / close the panel',
    keywords: ['debug', 'panel'], when: () => mayDebug(), guard: () => mayDebug(), prevent: true, run: () => toggleDebug() },
  { id: 'key:people', title: 'people here', keywords: ['who', 'present', 'roster', 'us'], group: 'panels', icon: 'users',
    plain: true, guard: () => !isBuilding(), run: () => togglePeopleHere() },   // plain: Ctrl+U is the browser's view-source
  { id: 'body:limp', title: 'go limp / get up', keywords: ['ragdoll', 'fall', 'flop'], group: 'body',
    guard: () => !isWorkspaceOpen(), run: () => (isDowned() ? getUp() : goLimp()) },
];
for (const { guard, prevent, plain, ...a } of MAIN_KEYS) registerAction(a.title ? { ...a, key: keyLabel(a.id) } : { id: a.id, key: keyLabel(a.id) });
registerAction({ id: 'key:hidehud', title: 'hide the HUD', keywords: ['interface', 'clean', 'photo'], group: 'view', icon: 'eye-slash', key: keyLabel('key:hidehud'), run: () => Win.toggleHudHidden?.() });
registerAction({ id: 'panel:chat', key: keyLabel('panel:chat') });

bus.on('anim-unsupported', ({ name }) => { toast(`this body doesn't have a "${name}" animation`, 'info', 3000); });
bus.on('key', (e) => {
  if (commandIs(e, 'key:help-anywhere')) { toggleHelp(); return; }
  const k = MAIN_KEYS.find((m) => commandIs(e, m.id) && (!m.plain || !(e.ctrlKey || e.altKey || e.metaKey)) && (!m.guard || m.guard()));
  if (k) { if (k.prevent) e.preventDefault(); k.run(); return; }
  const n = gestureOf(e);
  const me = getMe();
  if (n && me) {
    const name = ANIM_ORDER[n - 1];
    if (!name) return;
    if (triggerAnim(name)) flashHint(name);
  }
});

function people() {
  const list = [{ id: CONFIG.name, me: true, dist: null, presence: presence() }];
  for (const r of remotes.values()) {
    list.push({
      id: r.id, me: false, declares: r.declares ?? null, presence: r.presence ?? 'present', stalled: !!r.stalled,
      dist: r.avatar ? r.avatar.root.position.distanceTo(myState.pos) : null,
    });
  }
  return list;
}

let hydrated = false, propsWait = false;
let pendingTravelSpawn = null, needsWorldSpawn = false;
initWorldTravel({
  isJoined: () => !!net.joined,
  worldAboutName: () => replica.st?.entities?.['@world']?.c?.about?.name ?? null,
  joinWorld: (w, opts) => joinWorld(w, opts),
  closeVoice: async () => {
    try { setSTT(false); } catch { }
    try { setMicLive(false); } catch { }
    try {
      const { sfuClose } = await import('./lib/audio/voice-sfu.js');
      sfuClose({ muteMic: true });
    } catch { }
    bus.emit('audio:mic', false);
  },
  stopMove: () => stopAutoWalk(),
  dismount: () => {
    if (avatarMounts.has(CONFIG.name)) dismountMe('script');
    if (isDowned()) getUp();
  },
  releaseHolds: () => {
    for (const id of physicsApi.mine?.() ?? []) {
      try { physicsApi.drop?.(id); } catch { }
    }
  },
  clearEdit: () => {
    if (isBuilding()) setBuildMode(false, { quiet: true });
    if (isReadOnly()) setReadOnlyMode(false, { quiet: true });
    EditSel.clear();
  },
  clearReach: () => clearMyReach(null),
  isPresenting: () => isPresenting(),
  prepareSpawn: (spawn) => { pendingTravelSpawn = spawn ?? null; },
  afterArrival: () => { void evictIdleProtos().catch(() => {}); },
  notify: (msg, kind) => { toast(msg, kind ?? 'info', 8000); logChat('*', msg); },
});

bus.on('hydrated', () => {
  updateWater();
  if (!placed || pendingTravelSpawn) {
    const snap = net.arrivalSpread ?? { byId: new Map(), arrivingSlot: 0 };
    // Merge by participant id: keep synchronous snapshot poses for remotes still loading, and prefer live
    // positions only once a remote has actually received a pose (avoiding pre-pushPose [0,0,0] artifacts).
    const merged = new Map(snap.byId);
    for (const [id, r] of remotes.entries()) {
      const p = r.buf?.[r.buf.length - 1]?.p;
      if (Array.isArray(p) && p.length === 3) {
        merged.set(id, { x: p[0], y: p[1], z: p[2], r: bodyAvoidRadius(r.avatar?.bodyHalfWidth?.(), remoteScale(r)) });
      }
    }
    const spawn = pendingTravelSpawn;
    const forceSpawn = needsWorldSpawn || Boolean(spawn);
    pendingTravelSpawn = null;
    needsWorldSpawn = false;
    respawnMe(replica.st, undefined, { occupied: [...merged.values()], arrivingSlot: snap.arrivingSlot }, { spawn, forceSpawn });
    net.arrivalSpread = null;
    placed = true;   // a dropped connection or a new body brings this again, and I stay where I am
  }
  hydrated = true; checkReady();
});
bus.on('world-reset', () => { stopAutoWalk(); placed = false; needsWorldSpawn = true; myState.q = undefined; myState.locomotion = undefined; });

bus.on('hydrated', () => {
  if (entities.size > 0 || builtIn(worldState.st)) return;
  logChat('*', emptyWorldNotice(CONFIG), '', { tell: !editSurface() });   // on a phone chat starts closed: its button gets a badge
  const buildKey = keyLabel('panel:edit'), helpKey = keyLabel('key:help-anywhere');
  logChat('*', editSurface() ? `press ${buildKey} to start building, or ${helpKey} for the controls.` : 'open Help from the ∃ menu for the controls.');
  if (editSurface()) toast(`"${CONFIG.world}" is an empty world — press ${buildKey} to build in it`, 'warn', 14000);   // on a phone the notice would cover the controls
});
bus.on('build-queue', checkReady);

function checkReady() {
  if (bootDone()) return;
  if (!bodySettled || !hydrated || buildsPending() > 0 || stillUnmade() > 0) return;
  if (pending(P.FAR) > 0) { if (!propsWait) { propsWait = true; onIdle(() => { propsWait = false; checkReady(); }, P.FAR); } return; }
  requestAnimationFrame(() => requestAnimationFrame(() => finishBoot('ready')));
}

const readyPoll = setInterval(() => {
  if (bootDone()) { clearInterval(readyPoll); return; }
  checkReady();
}, 400);

registerSystem('autos', (dt, t) => updateAutoSystems(t));
registerSystem('motion', () => tickMotion());
registerSystem('lookat', () => tickLookAt());
registerSystem('texts', () => tickTexts());
registerSystem('decals', (dt, t, now) => tickDecals(now));
registerSystem('openable', () => tickOpenables());
registerSystem('sky', (dt, t, now) => { updateSky(now, t); applyWorldLook(); });   // a directional light's sun, over the sky's (render/active-sun.js)
registerSystem('materials', (dt, t, now) => updateMaterials(now));
registerSystem('rig', (dt, t, now) => updateRig(now));
registerSystem('sounds', () => tickSounds(), { every: 2 });
registerSystem('videos', () => tickVideos(), { every: 2 });
setWaterObjects(() => entities);
setClimbObjects(() => entities);
setSkyHider(hideSkyForWater);
setGroundFogWearer(groundUnderFog);
setPartGate(drawWhenMade);
registerSystem('water', updateWater);
setRoomObjects(() => entities);
// in a mirror I am as others see me: whole where first person hides my body, and with the head a headset takes off
setMirrorHost({ objects: () => entities, shown: (fn) => { const me = getMe(), body = me?._bodyHidden ? null : me?.vrm?.scene, was = body?.visible; if (body) body.visible = true;
  try { return withHeadShown(fn); } finally { if (body) body.visible = was; } } });
registerSystem('gi', updateGi);
registerSystem('reflection-probe', updateReflectionProbes);
registerSystem('me-drive', (dt) => {
  updateInput(dt);
  updateGetUp();
  if (CONFIG.renderer) { }
  else if (CONFIG.spectate) updateSpectator(dt, CONFIG.follow ? remotes.get(CONFIG.follow) : null);
  else if (isDowned()) { myState.q = undefined; myState.locomotion = undefined; const me = getMe(); if (me) me.locomotion = null; stepRagdoll(dt); }
  else if (avatarMounts.has(CONFIG.name) || seatLeaving()) { if (updateHelm(dt) && photoMode) togglePhotoMode(); updateMountedMe(dt); }
  else updateMe(dt, getMe());
  updateSeatHint(dt);
});
registerSystem('held-pose', () => {
  const me = getMe();
  if (!isDowned() && me && myState.pose !== me._poseSig) {
    me._poseSig = myState.pose;
    if (myState.pose) me.setPose(myState.pose); else me.clearPose();
  }
});
// XR body before me-update: humanoid bone writes must precede vrm.update or they never reach the skeleton
registerSystem('xrbody', () => ensureXRBodyHook());
registerSystem('me-update', (dt, t, now) => {
  updateVoiceMouths();
  getMe()?.update(dt, now);
});
registerSystem('bodydrag', (dt, t, now) => updateBodyDrag(dt, now));
registerSystem('mods', (dt, t, now) => tickMods(dt, now));
const _dgViewerHead = new THREE.Vector3();
registerSystem('remotes', (dt, t, now) => {
  const me = getMe();
  let viewer = null;
  if (isPresenting()) {
    camera.getWorldPosition(_dgViewerHead);
    viewer = { head: [_dgViewerHead.x, _dgViewerHead.y, _dgViewerHead.z] };
  } else if (me?.root) {
    const hv = me.headWorldPosition?.(_dgViewerHead) ?? (me.head?.getWorldPosition ? me.head.getWorldPosition(_dgViewerHead) : null);
    const head = hv ? [hv.x, hv.y, hv.z] : null;
    viewer = {
      pos: [me.root.position.x, me.root.position.y, me.root.position.z],
      q: [me.root.quaternion.x, me.root.quaternion.y, me.root.quaternion.z, me.root.quaternion.w],
      scale: me.userScale ?? 1,
      ...(head ? { head } : {}),
    };
  }
  updateRemotes(dt, now, viewer);
  settleMeetings();
});
registerSystem('splashes', (dt) => updateSplashes(dt));   // after every body has moved: wakes, rings, thrown water
registerSystem('gaze', (dt, t, now) => updateGaze(myState.pos, getMe(), CONFIG.name, now));
initPlates({ camera, canvas, scene, remotes, myPos: () => (getMe() ? myState.pos : null), presenting: () => isPresenting(),
  colorFor, personStatus, personMenu: (n, x, y) => (isPhone() ? personSheet(n) : personMenuAt(n, x, y)), personStrip });
registerSystem('plates', (dt, t, now) => updatePlates(now));
registerSystem('build', () => updateBuild());
registerSystem('promote-tail', () => drainPromoteTail());
registerSystem('far-boxes', () => tickFarBoxes());   // after what moves things and what takes a stand-in's place
registerSystem('debug', (dt, t, now) => updateDebug(now));
registerSystem('send-pose', (dt, t, now) => sendPose(now));
registerSystem('xr', (dt) => updateXR(dt));
registerSystem('water-view', () => updateWaterView());
registerSystem('xrvignette', (dt) => tickXRVignette(dt));
registerSystem('pixel-ratio', () => applyPendingPixelRatio());   // a resize clears the canvas: before the draw, never after
registerSystem('instances', () => tickInstances());
registerSystem('render', renderWorld);
// a session that draws on demand (?renderer, unless ?draw=always) draws only inside a capture (capture.js), at full
// detail for this page (otherwise the governor would judge detail by an fps that no longer includes drawing)
if (CONFIG.drawOnDemand) { setSystemEnabled('render', false); settings.hold({ 'quality.fullDetail': true }); setScreenshotPrepare(prepareCapture); }
registerSystem('xrmirror', () => tickXRMirror());
bus.on('xr:mic', async () => { const { xrMicPress } = await import('./lib/xr/vr-mic.js'); await xrMicPress(); });
bus.on('xr:select', (id) => sceneSelect(id));
globalThis.__waterDebug = waterDebug;
let _pulseAt = 0;
registerSystem('pulse', (dt, t, now) => {
  if (now - _pulseAt < 1000) return;
  _pulseAt = now;
  governPerformance(perf.fps);
  paintHud(net.status, net.downSince);
});

startFrame();
initXR();
bindXRSelf(() => getMe());
bindXRBodySelf(() => getMe());
setPoseOverride(() => ((isPresenting() || xrSimActive()) && !isDowned() ? { yaw: xrAvatarYaw() ?? undefined, pitch: xrLookPitch(), xr: xrWire() ?? undefined } : null));

startPrefetch().catch((e) => report('prefetch', e));

async function setVoice(name) {
  if (!name) {
    const { setTtsSource, setTtsEnabled } = await import('./lib/audio/tts.js');
    setTtsSource(null); setTtsEnabled(false);
    return { ok: true, voice: null };
  }
  const base = new URL(`voices/${name}`, location.href).href;
  const [onnx, cfg] = await Promise.all([
    fetch(`${base}.onnx`).then((r) => { if (!r.ok) throw new Error(`${name}.onnx: ${r.status}`); return r.blob(); }),
    fetch(`${base}.onnx.json`).then((r) => { if (!r.ok) throw new Error(`${name}.onnx.json: ${r.status}`); return r.blob(); }),
  ]);
  const files = [new File([onnx], `${name}.onnx`), new File([cfg], `${name}.onnx.json`)];
  const { loadFromFiles } = await import('./lib/audio/voice-engines.js');
  await import('./lib/audio/engines.js');
  const { label } = await loadFromFiles(files, (p) =>
    console.log(`[voice] ${p.text || p.phase || 'loading'}`));
  const { setTtsEnabled } = await import('./lib/audio/tts.js');
  setTtsEnabled(true);
  console.log(`[voice] speaking with ${label} — loaded from disk, no server`);
  return { ok: true, voice: label };
}
if (typeof window !== 'undefined') window.setVoice = setVoice;
{
  const want = CONFIG.params.get('voice');
  if (want) setVoice(want).catch((e) => console.warn('[voice] ?voice failed:', e));
}

{
  const q = CONFIG.params;
  if (q.has('tts')) {
    const port = Number(q.get('tts')) || 8927;
    whenBooted()   // the browser may ask the person first: not behind the loading screen, which hides why
      .then(() => import('./lib/audio/piper-bridge.js'))
      .then((m) => m.initPiperVoice({ port }))
      .then(async (ok) => {
        console.log(ok ? `[voice] synthesized voice ready on :${port}`
                       : `[voice] no synthesizer on :${port} — falling back to browser speech`);
        if (!ok) {
          try {
            const { speechSynthesis } = window;
            if (!speechSynthesis) { console.warn('[voice] no speechSynthesis — microphone only'); return; }
            const vs0 = await import('./lib/audio/tts.js');
            // Web Speech renders to the speakers, not to PCM for the mic lane: audible locally, not transmitted
            vs0.setTtsSource(async (text) => {
              try { speechSynthesis.speak(new SpeechSynthesisUtterance(text)); } catch {}
              return { pcm: new Int16Array(0), sampleRate: 22050, localOnly: true };
            }, 'browser speech (local only — peers will NOT hear this)');
            vs0.setTtsEnabled(true);
            console.warn('[voice] FALLBACK: browser speech. Audible to YOU, not to peers.'
                       + ` Start a synthesizer on :${port} for transmitted voice.`);
          } catch (e) { console.warn('[voice] browser-speech fallback failed:', e); return; }
        }
        const vs = await import('./lib/audio/tts.js');
        globalThis.__voiceProbe = () => ({ ...vs.mouthInfo(), track: vs.genTrackInfo() });
        globalThis.__voiceSpeak = (t) => vs.speak(t);
        const { toggleMic, micOn } = await import('./lib/audio/mic-state.js');
        if (typeof window.__sfuMic === 'function') {
          if (!window.__sfuMicOn?.()) await window.__sfuMic();
        } else if (!micOn()) {
          await toggleMic();
        }
        console.log('[voice] TTS wiring complete');
      })
      .catch((e) => console.error('[voice] TTS wiring failed:', e?.message || e));
  }
}

globalThis.__me = () => getMe();
globalThis.__bodies = () => [
  ...(getMe() ? [['me', getMe()]] : []),
  ...[...remotes.entries()].map(([id, r]) => [id, r.avatar]),
].filter(([, av]) => av).map(([who, av]) => ({
  who,
  limp: !!av._limp,
  clip: av.currentSlot ?? null,
  simOwnsDressing: !!av.__simHair,
  springbonesRunning: !av.__simHair && !!av.vrm?.springBoneManager,
  avatar: av,
}));
setWaveClock(() => participants.serverNow());

const EW = globalThis.EW = {
  me: () => getMe(), remotes, entities, myState, THREE, net, scene, camera, renderer, bus, sendRequest, travelTo,
  avatarMounts, serverNow, componentMapOf, bags,
  seatSocket, socketsOn,
  skyArgs, setPosable, get posable() { return posable(); },
  ...poseCommands({ state: myState, sendPuppet, play: (a) => { getMe()?.playAnimation(a); sendAnim(a); } }),
  terrain: (patch = {}) => {
    const cur = plannedView().terrain ?? { seed: 7, size: 160, segments: 200, amplitude: 2.6, flatRadius: 16 };
    const next = { ...cur, ...patch };
    sendEdit({ verb: 'set', args: { id: '@world', component: 'terrain', value: next } }, { what: 'terrain' });
    return next;
  },
  get terrainArgs() { return currentTerrainArgs(); },
  // water fx, this page only: EW.splash(x, z, power 0..1) rings and throws the water there, EW.ripple(x, z, strength) rings it, EW.waterFx() counts
  splash: (x, z, power = 0.8) => { const y = surfaceHeightAt(x, z); if (y == null) return false; addRipple(x, z, Math.max(0.5, power)); return throwWater(x, y, z, power); },
  ripple: (x, z, strength = 0.6) => addRipple(x, z, strength),
  waterFx: () => splashDebug(),
  sculpt: (args = {}) => sendRequest('sculpt', args),
  feature: (name, value) => (value == null ? sendRequest('delete', { id: '@world', component: `terrain-feature:${name}` }) : sendRequest('set', { id: '@world', component: `terrain-feature:${name}`, value })),
  groundAt: (x, z) => heightAt(x, z), get hasTerrain() { return hasTerrain(); },
  get terrainPending() { return terrainPending(); },
  setPushable, get pushable() { return pushable(); }, dragState,
  reach: (key, target, opts) => {
    if (typeof target === 'function') return getMe()?.setReach(key, target, opts);
    const err = setMyReach(key, target, opts);
    if (err) { console.warn(`[reach] ${err}`); return false; }
    return true;
  },
  landmarks: (who) => {
    const av = who ? remotes.get(who)?.avatar : getMe();
    if (!av) return null;
    av.__marks ??= deriveLandmarks(av);
    return av.__marks;
  },
  contactAt: (who, name, standoff = 0.02) => {
    const av = who ? remotes.get(who)?.avatar : getMe();
    if (!av) return null;
    av.__marks ??= deriveLandmarks(av);
    const e = av.__marks.get(canonicalPoint(name, av.__marks) ?? name);
    const hit = e && landmarkWorld(e, standoff);
    return hit ? hit.pos.toArray() : null;
  },
  reachVersion: 'reach-6 contact-allowance 2026-08-20',
  get avatarPath() { try { return getMyAvatarPath() || '(unknown)'; } catch { return '(unknown)'; } },
  reachAudit: (who, standoff = 0.02) => {
    const av = getMe();
    const subject = who ? remotes.get(who)?.avatar : av;
    if (!av || !subject) return null;
    subject.__marks ??= deriveLandmarks(subject);
    const self = subject === av;
    const rows = [];
    for (const [name, e] of subject.__marks) {
      const hit = landmarkWorld(e, standoff);
      if (!hit) continue;
      const t = hit.pos.toArray();
      const best = { hand: null, gap: Infinity, bound: [] };
      for (const key of ['leftHand', 'rightHand']) {
        const ch = measureChain(av, key);
        if (!ch) continue;
        if (self && (ch.spec.root === e.bone || ch.spec.mid === e.bone || ch.spec.end === e.bone)) continue;
        const out = solveChain(ch, av, t, null);
        if (!out?.ok) continue;
        if (out.res.gap < best.gap) { best.hand = key === 'leftHand' ? 'L' : 'R'; best.gap = out.res.gap; best.bound = out.res.bound; }
      }
      rows.push({ point: name, tier: e.tier, hand: best.hand ?? '-',
                  mm: Number.isFinite(best.gap) ? Math.round(best.gap * 1000) : null,
                  bound: best.bound.join(',') || '-' });
    }
    rows.sort((a, b) => (a.mm ?? 1e9) - (b.mm ?? 1e9));
    return rows;
  },
  contactFrame: (who, name, standoff = 0.02) => {
    const av = who ? remotes.get(who)?.avatar : getMe();
    if (!av) return null;
    av.__marks ??= deriveLandmarks(av);
    const e = av.__marks.get(canonicalPoint(name, av.__marks) ?? name);
    const hit = e && landmarkWorld(e, standoff);
    return hit ? { pos: hit.pos.toArray(), normal: hit.normal.toArray() } : null;
  },
  showPalm: (on = true, key = 'rightHand') => {
    const me = getMe(); if (!me) return null;
    const ch = me._chains?.get(key);
    if (!ch) return 'reach something first, so the chain is measured';
    const node = ch.nodes.end;
    const NAME = '__palmDisc';
    const old = node.getObjectByName(NAME);
    if (old) { node.remove(old); old.geometry.dispose(); old.material.dispose(); }
    if (!on) return 'off';
    const qH0 = new THREE.Quaternion(...ch.restQ.qH);
    const aPalm = new THREE.Vector3(...ch.palmRest).applyQuaternion(qH0.clone().invert());
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(0.035, 20),
      new THREE.MeshBasicMaterial({ color: 0x33ff66, side: THREE.DoubleSide, depthTest: false }));
    disc.name = NAME;
    disc.renderOrder = 999;
    disc.position.copy(aPalm).multiplyScalar(0.03);
    disc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), aPalm.clone().normalize());
    node.add(disc);
    return 'green disc marks the palm side';
  },
  showLandmarks: (on = true, who) => {
    const av = who ? remotes.get(who)?.avatar : getMe();
    if (!av) return null;
    av.__marks ??= deriveLandmarks(av);
    debugMarkers(av, av.__marks, scene, on);
    return [...av.__marks].map(([n, e]) => `${n}:${e.how}`).join(' ');
  },
  clearReach: (key) => clearMyReach(key ?? null),
  reachStatus: () => getMe()?.reachStatus(),
  physics: physicsApi,
  mods: modsApi,
  bodysim: { engine: bodyEngine, setEngine: setBodyEngine, list: listBodyEngines },
  foldParity,
  reconcileModels,
  materials: materialsDebug,
  lightrig: rigDebug,
  post: postDebug,             // the post pipeline: active, why not, the world's glow
  lampShadow: lampShadowState,
  setLampShadow,

  governor: governorDebug,
  residency: residencyDebug,
  gpu: () => ({ ...renderer.info.memory, ...protoStats() }),
  draws: drawStats,
  foliage: () => import('./lib/vegetation/foliage.js').then((m) => m.foliageDebug()),
  overdraw: (opts) => import('./lib/debug/overdraw.js').then((m) => m.overdrawCapture(opts)),
  setDrawBatching,
  frame: frameDebug,
  grass: grassTiles,
  simShown,
  grassDiag,
  setCloudQuality,
  water: waterDebug,
  gi: giDebug, reflections: reflectionProbeDebug, mirrors: mirrorDebug,
  warm: warmStats,
  budget: budgetStats,
  lanes: () => ({ sched: loadStats(), load: loadLaneStats() }),
  colliderCache: colliderCacheStats,
};

}

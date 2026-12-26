import { THREE, TSL, scene, camera, sun, renderer } from '../core.js';
import { warm, P_AMBIENT } from '../render/warm-queue.js';
import { warmTwin, alsoReady } from '../render/shader-prewarm.js';
import { report } from '../base.js';
import { state, onWorldChange } from '../state.js';
import { MAX_WATER, MAX_AIR, mediumAt } from '../../../shared/water.js';
import { zonesOf, waterVolumes, physicsVolumesOf, speedFactorAt, zoneChangeTouches, foldOfView, fogSlots, worldLevelAt, waterBox, headingOf } from '../../../shared/zone.js';
import { worldPose } from '../../../shared/protocol/sim-layer.js';
import { levelWaterInfo, surfaceHeightAt, waterAt as levelWaterAt, showUnderside } from '../water.js';
import { serverNow } from '../server-clock.js';
import { airFogNode } from '../render/air-fog.js';
let hideSkyForWater = (_on) => {};
export function setSkyHider(fn) { hideSkyForWater = typeof fn === 'function' ? fn : () => {}; }
// the default ground fogs itself, so the scene's fog node never meets it: it is handed the water's fog as a wrapper
// round the air's (core.js groundUnderFog), wired in beside the sky hider
let groundUnderFog = (_wrap) => {};   // .stands(wrap): the grounds as they would wear it, for their programs
export function setGroundFogWearer(fn) { groundUnderFog = typeof fn === 'function' ? fn : () => {}; }
const { uniform, uniformArray, positionWorld, cameraPosition, output, Fn, Loop, If, Break, Continue, float, int, bool, vec2, vec3, vec4,
  array, select, min, max, exp, distance, all } = TSL;
let objects = () => new Map();
export function setWaterObjects(fn) { objects = fn; }
const waters = [], airs = [], airMasks = [], surfaces = [];
let zonesNow = { bodies: [], exclusions: [] }, volumesNow = { waters: [], airs: [] }, physicsNow = [];
const clock = uniform(0), waterCount = uniform(0,'int'), airCount = uniform(0,'int');
const SLOTS = MAX_WATER + 1;
const mins = uniformArray(Array.from({length:SLOTS},()=>new THREE.Vector4()));
const maxs = uniformArray(Array.from({length:SLOTS},()=>new THREE.Vector4()));
const absorption = uniformArray(Array.from({length:SLOTS},()=>new THREE.Vector4()));
const scatter = uniformArray(Array.from({length:SLOTS},()=>new THREE.Vector4()));
const dryInverse = uniformArray(Array.from({length:MAX_AIR},()=>new THREE.Matrix4()));
const dryExtent = uniformArray(Array.from({length:MAX_AIR},()=>new THREE.Vector4()));
// bit s of a fogSlots mask, in integers: a float exp2 is approximate on a GPU (macOS CI's WP7 named 32; water-cross WP8)
export const clears = (mask, s) => int(mask).shiftRight(int(s)).bitAnd(int(1)).equal(int(1));
// Portable TSL (not raw WGSL): the same shader must compile on the WebGL backend too (a headset without WebGPU-XR
// forces WebGL, backend-choice.js).
// Segment a→b clipped to the box lo..hi, as [t0, t1] along the segment; t1 <= t0 means a miss.
const rayBox = Fn(([a, b, lo, hi]) => {
  const t0 = float(0).toVar(), t1 = float(1).toVar(), miss = bool(false).toVar();
  for (const c of ['x', 'y', 'z']) {
    const d = b[c].sub(a[c]).toVar();
    If(d.abs().lessThan(0.0000001), () => {
      If(a[c].lessThan(lo[c]).or(a[c].greaterThan(hi[c])), () => { miss.assign(true); });
    }).Else(() => {
      const x = lo[c].sub(a[c]).div(d), y = hi[c].sub(a[c]).div(d);
      t0.assign(max(t0, min(x, y))); t1.assign(min(t1, max(x, y)));
    });
  }
  return select(miss, vec2(1, 0), vec2(t0, t1));
});
const SPANS = MAX_AIR + MAX_WATER;
const fogFn = Fn(([color, a, b]) => {
  const out = vec4(color).toVar();
  If(waterCount.greaterThan(0), () => {
    const optical = vec3(0).toVar(), source = vec3(0).toVar(), total = float(0).toVar();
    const spans = array('vec2', SPANS).toVar();
    Loop({ start: int(0), end: waterCount, type: 'int', name: 'w' }, ({ w }) => {
      const wet = rayBox(a, b, mins.element(w).xyz, maxs.element(w).xyz).toVar();
      If(wet.y.lessThanEqual(wet.x), () => { Continue(); });
      const count = int(0).toVar();
      Loop({ start: int(0), end: airCount, type: 'int', name: 'j' }, ({ j }) => {
        If(clears(dryExtent.element(j).w, w).not(), () => { Continue(); });
        const m = dryInverse.element(j), e = dryExtent.element(j).xyz;
        const v = rayBox(m.mul(vec4(a, 1)).xyz, m.mul(vec4(b, 1)).xyz, e.negate(), e);
        spans.element(count).assign(vec2(max(wet.x, v.x), min(wet.y, v.y))); count.addAssign(1);
      });
      Loop({ start: w.add(1), end: waterCount, type: 'int', name: 'j2' }, ({ j2 }) => {
        const v = rayBox(a, b, mins.element(j2).xyz, maxs.element(j2).xyz);
        spans.element(count).assign(vec2(max(wet.x, v.x), min(wet.y, v.y))); count.addAssign(1);
      });
      Loop({ start: int(1), end: count, type: 'int', name: 's' }, ({ s }) => {
        const v = spans.element(s).toVar(), k = s.toVar();
        Loop(k.greaterThan(0), () => {
          If(spans.element(k.sub(1)).x.lessThanEqual(v.x), () => { Break(); });
          spans.element(k).assign(spans.element(k.sub(1))); k.subAssign(1);
        });
        spans.element(k).assign(v);
      });
      const dry = float(0).toVar(), end = float(wet.x).toVar();
      Loop({ start: int(0), end: count, type: 'int', name: 'u' }, ({ u }) => {
        const v = spans.element(u).toVar();
        If(v.y.greaterThan(v.x), () => { dry.addAssign(max(0, v.y.sub(max(end, v.x)))); end.assign(max(end, v.y)); });
      });
      const len = max(0, wet.y.sub(wet.x).sub(dry)).mul(distance(a, b));
      optical.addAssign(absorption.element(w).xyz.mul(len)); source.addAssign(scatter.element(w).xyz.mul(len)); total.addAssign(len);
    });
    const trans = exp(optical.negate());
    out.assign(vec4(out.rgb.mul(trans).add(source.div(max(total, 0.000001)).mul(vec3(1).sub(trans))), out.a));
  });
  return out;
});
let installed = false, dirty = true, fold = { entities: {} };
const warned=new Set();
function warn(message){if(!warned.has(message)){warned.add(message);report('water',new Error(message));}}
const _p = new THREE.Vector3(), _q = new THREE.Quaternion();
export function waterAt(p) { return mediumAt(Array.isArray(p)?p:[p.x,p.y,p.z],volumesNow.waters,volumesNow.airs,clock.value); }
/** @world's `level` at p, or null in a pocket that keeps it out (zone.js worldLevelAt: mediumOf) */
export function levelAt(p, level) { return worldLevelAt(Array.isArray(p)?p:[p.x,p.y,p.z],zonesNow,level,{volumes:volumesNow}); }
export function waterTime() { return clock.value; }
/** × a body's own speed at p: a physics-volume {kind: speed} (zone.js speedFactorAt, the authority's and the agent's reading) */
export function speedAt(p, mode) { return speedFactorAt(physicsNow,Array.isArray(p)?p:[p.x,p.y,p.z],mode); }
let rebuilds = 0;
export function waterDebug() { return { waters:waters.length, air:airs.length, enabled:installed, time:clock.value, rebuilds, slots:waterCount.value, under:underLevelNow, background:backgroundOn, dryPocket:dryIdx.value }; }
const _s = new THREE.Vector3();
function poseFor(fold,id) {
  const obj=objects().get(id);
  if(!obj) return worldPose(fold,id);
  obj.updateWorldMatrix(true,false);obj.matrixWorld.decompose(_p,_q,_s);
  return {pos:_p.toArray(),q:_q.toArray(),scale:_s.toArray()};
}
/** One 1 × 1 m sheet for every body, its lines closer in the middle: a surface sizes and turns it in its shader. Never disposed. */
let sheet = null;
function unitSheet() {
  if (sheet) return sheet;
  sheet = new THREE.PlaneGeometry(1, 1, 256, 256).rotateX(-Math.PI / 2);
  const at = sheet.attributes.position, out = (v) => Math.sign(v) * (2 * v) ** 2 / 2;
  for (let i = 0; i < at.count; i++) at.setXYZ(i, out(at.getX(i)), 0, out(at.getZ(i)));
  return sheet;
}
const dropSurface = (o) => { scene.remove(o); o.material.dispose(); };
/** A body's surface. Only how many waves it has is built in: its size, heading, colour, opacity and each wave are numbers
 *  fitSurface sets, so an edit of one (or a drag, or a scaled zone) compiles and uploads nothing. */
function makeSurface(n) {
  const material=new THREE.MeshStandardNodeMaterial({metalness:.12,roughness:.19,side:THREE.DoubleSide,transparent:true,depthWrite:false});
  // plain uniforms share one buffer: a uniformArray is a buffer each, and a lit material under the water's fog has no room for more (12 a stage)
  const u={centre:uniform(new THREE.Vector2()),size:uniform(new THREE.Vector2(1,1)),turn:uniform(new THREE.Vector2(1,0)),
    slot:uniform(1,'int'),opacity:uniform(.72),
    waves:Array.from({length:n},()=>({along:uniform(new THREE.Vector2()),k:uniform(0),amplitude:uniform(0),rate:uniform(0),phase:uniform(0)}))};
  const wave=(p)=>{
    let h=float(0),dx=float(0),dz=float(0);
    for(const v of u.waves){
      const phase=p.x.add(u.centre.x).mul(v.along.x.mul(v.k)).add(p.z.add(u.centre.y).mul(v.along.y.mul(v.k))).sub(clock.mul(v.rate)).add(v.phase);
      h=h.add(phase.sin().mul(v.amplitude));
      dx=dx.add(phase.cos().mul(v.amplitude.mul(v.k).mul(v.along.x)));
      dz=dz.add(phase.cos().mul(v.amplitude.mul(v.k).mul(v.along.y)));
    }
    return {h,dx,dz};
  };
  const g=TSL.positionGeometry.xz.mul(u.size),c=u.turn.x,s=u.turn.y;
  const laid=vec3(g.x.mul(c).add(g.y.mul(s)),0,g.y.mul(c).sub(g.x.mul(s)));
  material.positionNode=laid.add(vec3(0,wave(laid).h,0));
  const p=TSL.positionLocal,{dx,dz}=wave(p);
  const ripple=p.x.mul(2.1).add(p.z.mul(1.7)).add(clock).sin().mul(.035);
  material.normalNode=TSL.transformNormalToView(vec3(dx.negate().add(ripple),1,dz.negate().sub(ripple)).normalize());
  material.opacityNode=u.opacity.mul(float(1).sub(dryAt(positionWorld,u.slot)));
  const o=new THREE.Mesh(unitSheet(),material);
  o.userData.skyExempt=true;o.userData.noWet=true;o.userData.noCloudShadow=true;o.userData.waves=n;o.userData.u=u;
  o.frustumCulled=false;scene.add(o);return o;
}
function fitSurface(o,w,slot) {
  const {u}=o.userData,turn=headingOf(w.q);
  o.position.set(w.center[0],w.top,w.center[2]);u.centre.value.set(w.center[0],w.center[2]);
  u.size.value.set(w.size[0],w.size[2]);u.turn.value.set(Math.cos(turn),Math.sin(turn));
  u.slot.value=slot;
  const op=Number.isFinite(w.opacity)?w.opacity:.72;
  u.opacity.value=op;o.material.opacity=op;
  o.material.color.setHex(Number.isInteger(w.color)?w.color:0x235363);
  w.waves.forEach((v,i)=>{const k=2*Math.PI/v.wavelength;const x=u.waves[i];x.along.value.set(v.direction[0],v.direction[1]);x.k.value=k;x.amplitude.value=v.amplitude;x.rate.value=Math.sqrt(9.81*k);x.phase.value=v.phase;});
}
const LEVEL_OPTICS = { still: { vis: 8, tint: [0.42, 0.6, 0.52] }, river: { vis: 3.5, tint: [0.4, 0.42, 0.28] }, ocean: { vis: 15, tint: [0.1, 0.36, 0.55] } };
const _cam = new THREE.Vector3(), _lc = new THREE.Color();
let underLevelNow = false;
export const underLevel = () => underLevelNow;
function levelSlot() {
  const info = levelWaterInfo(); if (!info) return null;
  camera.getWorldPosition(_cam);
  const top = surfaceHeightAt(_cam.x, _cam.z); if (top == null || !(_cam.y < top)) return null;
  const o = LEVEL_OPTICS[levelWaterAt(_cam.x, _cam.z)?.kind] ?? LEVEL_OPTICS.still;
  const sigma = 3.9 / o.vis, half = info.size / 2;
  const day = Math.min(1, Math.max(0.06, sun.intensity / 2.6));
  _lc.set(info.color);
  const scatterRGB = [0, 1, 2].map((i) => (_lc.toArray()[i] * 0.5 + o.tint[i] * 0.5) * day * 0.9);
  return { min: [-half, top - 2000, -half], max: [half, top, half], absorption: [sigma * 1.5, sigma, sigma * 0.75], scatter: scatterRGB, day };
}
const underColor = uniform(new THREE.Color(0, 0, 0)), underDay = uniform(0);
const lvlTop = uniform(0), dryIdx = uniform(-1, 'int');
const underBackground = (() => {
  const d = TSL.positionWorldDirection, up = d.y, c = vec3(underColor);
  const glow = c.mul(3.2).add(vec3(0.16, 0.2, 0.2).mul(underDay));
  const water = TSL.mix(TSL.mix(c, c.mul(1.8), TSL.smoothstep(0.0, 0.6, up)), glow, TSL.smoothstep(0.6, 0.72, up));
  const k = TSL.max(dryIdx, int(0)), m = dryInverse.element(k), e = dryExtent.element(k).xyz, far = float(1000);
  const a = m.mul(vec4(cameraPosition, 1)).xyz, b = m.mul(vec4(cameraPosition.add(d.mul(far)), 1)).xyz;
  const leaveY = cameraPosition.y.add(d.y.mul(rayBox(a, b, e.negate(), e).y.mul(far)));
  const skyward = TSL.step(float(0), float(dryIdx)).mul(TSL.step(lvlTop, leaveY));
  const gradient = TSL.mix(vec3(0.62, 0.74, 0.84), vec3(0.28, 0.48, 0.78), TSL.smoothstep(0.0, 0.8, up)).mul(underDay.max(0.15));
  return TSL.mix(water, gradient, skyward);
})();
let backgroundSaved = null, backgroundOn = false;
function placeUnderBackground(lvl) {
  if (lvl) {
    underColor.value.setRGB(lvl.scatter[0], lvl.scatter[1], lvl.scatter[2]); underDay.value = lvl.day;
    if (!backgroundOn) { backgroundSaved = scene.backgroundNode ?? null; scene.backgroundNode = underBackground; backgroundOn = true; }
    hideSkyForWater(true);
  } else if (backgroundOn) { scene.backgroundNode = backgroundSaved; backgroundSaved = null; backgroundOn = false; hideSkyForWater(false); }
}
// the under-water background's pipeline, compiled once a level water exists so the first dive builds nothing (#306)
let backgroundWarmed = false;
const NOTHING = new THREE.Group();
function warmUnderBackground() {
  if (backgroundWarmed || typeof renderer?.compileAsync !== 'function') return;
  backgroundWarmed = true;
  const compile = async () => {
    const saved = scene.backgroundNode; let compiled;
    try { scene.backgroundNode = underBackground; compiled = renderer.compileAsync(NOTHING, camera, scene); }
    finally { scene.backgroundNode = saved; }
    await compiled?.catch(() => {});
  };
  warm('water background', async () => {
    if (backgroundOn) return;
    const key = underBackground.getCacheKey();
    await compile();
    // the node's cache key moves on its first build, and three's Background rebuilds on a key change: once more (#306)
    if (!backgroundOn && underBackground.getCacheKey() !== key) await compile();
  }, { p: P_AMBIENT });
}
// three draws a background with a mesh it keeps for the scene, and only this one is a node here: once compiled above, it is made ahead of a change as
// the sheet's underside is (the first water in a dry world: both were made under the air's fog, then again in the frame of the first dive)
alsoReady(() => (backgroundWarmed ? renderer._background?.get(scene).backgroundMesh : null));
const NO_WATER = [1e7, 1e7, 1e7];
function cameraDryBox() {
  camera.getWorldPosition(_cam);
  for (let i = 0; i < airs.length; i++) { if (!(airMasks[i] & 1)) continue; const a = airs[i], q = a.toLocal([_cam.x, _cam.y, _cam.z]); if (Math.abs(q[0]) <= a.size[0] / 2 && Math.abs(q[1]) <= a.size[1] / 2 && Math.abs(q[2]) <= a.size[2] / 2) return i; }
  return -1;
}
/** The camera-dependent half of the optics: the level's fog slot, the under-water background and sky, the sheet's
 *  underside, and the fog's install. main.js runs it AFTER this frame's movement (and XR), so crossing the surface
 *  never renders a frame with the previous position's water. */
export function updateWaterView() {
  const lvl = levelSlot(); underLevelNow = !!lvl;
  if (lvl) { mins.array[0].set(...lvl.min, 0); maxs.array[0].set(...lvl.max, 0); absorption.array[0].set(...lvl.absorption, 0); scatter.array[0].set(...lvl.scatter, 0); }
  else { mins.array[0].set(...NO_WATER, 0); maxs.array[0].set(...NO_WATER, 0); }
  dryIdx.value = lvl ? cameraDryBox() : -1;
  if (lvl) lvlTop.value = lvl.max[1];
  if (!backgroundWarmed && levelWaterInfo()) warmUnderBackground();
  placeUnderBackground(lvl);
  camera.getWorldPosition(_cam); showUnderside(_cam.y);
  waterCount.value = waters.length > 0 || lvl ? 1 + waters.length : 0;
  fogFor(zonesNow.bodies.length > 0 || !!levelWaterInfo());
}
// Another fog node is another program for everything the fog reaches. So it is worn for the life of the water, never swapped at the surface
// (#306); a world that has water has it in its first picture, by what the world says and not once its sheet is made (12-24, the Wake: every
// wall made twice, 6 s in one frame); and when the first water is poured into a dry world, or the last taken out, the programs are made ahead.
let wantsWater = false, arriving = true, waterFog = null, change = 0;
onWorldChange((ev) => { if (ev.type === 'hydrated' || ev.type === 'reset') arriving = true; });
function fogFor(water) {
  if (water !== wantsWater) {
    wantsWater = water; const mine = ++change;   // by number: water poured, drained and poured again woke the first pour's job, its skipped shaders unmade
    const node = water ? (waterFog ??= fogFn(airFogNode(scene.fog), cameraPosition, positionWorld)) : airFogNode(scene.fog);
    const wrap = water ? (air) => fogFn(air, cameraPosition, positionWorld) : null;
    const wear = () => { if (mine !== change || installed === water) return; scene.fogNode = node; installed = water; groundUnderFog(wrap); };
    if (arriving) wear(); else if (installed !== water) { const live = () => mine === change, stands = groundUnderFog.stands?.(wrap) ?? [];
      void warmTwin({ fogNode: node, stands }, live).catch(() => {}).then(wear).then(() => requestAnimationFrame(() => requestAnimationFrame(() => stands.forEach((m) => m.material.dispose())))); }
  }
  if (state.hydrated) arriving = false;
}
export function updateWater() {
  clock.value=(serverNow()%3600000)/1000;
  const rebuild=dirty;dirty=false;
  const old=rebuild?surfaces.splice(0):[];
  if(rebuild){rebuilds++;volumeIds.clear();}
  waters.length=0;airs.length=0;airMasks.length=0;
  if(rebuild)fold=foldOfView(state.st);
  const zones=zonesOf(fold,{poseOf:id=>poseFor(fold,id)});
  physicsNow=physicsVolumesOf(fold,{poseOf:id=>poseFor(fold,id)});
  if(rebuild){for(const z of [...zones.bodies,...zones.exclusions])if(!z.global)volumeIds.add(z.id);for(const a of physicsNow)volumeIds.add(a.id);}
  const vol=waterVolumes(zones);zonesNow=zones;volumesNow=vol;
  const fog=fogSlots(vol);
  if(vol.waters.length>MAX_WATER)warn(`Water renderer draws ${MAX_WATER} water volumes; the extras, lowest priority first, aren't drawn or fogged, though bodies still swim in them`);
  for(const w of fog.waters) {
    const i=waters.length;waters.push(w);
    const slot=i+1;
    const bx=waterBox(w);
    mins.array[slot].set(bx.min[0],w.bottom,bx.min[2],0);
    maxs.array[slot].set(bx.max[0],w.top,bx.max[2],0);
    absorption.array[slot].set(...w.absorption,0);scatter.array[slot].set(...w.scatter,0);
    if(rebuild){const at=old.findIndex((o)=>o.userData.waves===w.waves.length);surfaces.push(at<0?makeSurface(w.waves.length):old.splice(at,1)[0]);}
    if(surfaces[i])fitSurface(surfaces[i],w,slot);
  }
  old.forEach(dropSurface);
  if(vol.airs.length>MAX_AIR)warn(`Water renderer clears fog for ${MAX_AIR} dry volumes; the extras, lowest priority first, still keep water out but are fogged as if wet`);
  fog.airs.forEach((a,i)=>{
    const inv=new THREE.Matrix4().compose(new THREE.Vector3(...a.center),new THREE.Quaternion().fromArray(a.q).normalize(),new THREE.Vector3(1,1,1)).invert();
    const mask=fog.masks[i];dryInverse.array[i].copy(inv);dryExtent.array[i].set(a.size[0]/2,a.size[1]/2,a.size[2]/2,mask);
    airs.push(a);airMasks.push(mask);
  });
  airCount.value=airs.length;
  updateWaterView();
}
const volumeIds = new Set();
onWorldChange(ev=>{ if(zoneChangeTouches(ev,state.st.entities,volumeIds))dirty=true; });

/** 1 where a point is inside one of the MAX_AIR dry boxes the shader holds that clears `slot` (0 = @world's level,
 *  1..MAX_WATER = placed waters; fogSlots' order; the extras read 0), else 0 (portable TSL). water.js masks the level's
 *  sheet with slot 0 and makeSurface masks each placed water's sheet with its slot: a dry shaft or room reaching up
 *  through the surface has no water across its mouth. */
export const dryAt = Fn(([p, slot = int(0)]) => {
  const dry = float(0).toVar();
  Loop({ start: int(0), end: airCount, type: 'int', name: 'j' }, ({ j }) => {
    const q = dryInverse.element(j).mul(vec4(p, 1)).xyz;
    If(clears(dryExtent.element(j).w, slot).and(all(q.abs().lessThanEqual(dryExtent.element(j).xyz))), () => { dry.assign(1); Break(); });
  });
  return dry;
});

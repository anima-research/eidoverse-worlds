import { THREE, TSL, scene, camera, sun, renderer } from '../core.js';
import { warm, P_AMBIENT } from '../render/warmqueue.js';
import { report } from '../base.js';
import { state, onWorldChange } from '../state.js';
import { MAX_WATER, MAX_AIR, mediumAt } from '../../../shared/water.js';
import { zonesOf, waterVolumes, physicsVolumesOf, speedFactorAt, zoneChangeTouches, foldOfView, fogSlots, worldLevelAt, lookOf, lookChangeTouches, waterBox, headingOf } from '../../../shared/zone.js';
import { worldPose } from '../../../shared/protocol/simlayer.js';
import { levelWaterInfo, surfaceHeightAt, waterAt as levelWaterAt, showUnderside } from '../water.js';
import { serverNow } from '../serverclock.js';
let hideSkyForWater = (_on) => {};
export function setSkyHider(fn) { hideSkyForWater = typeof fn === 'function' ? fn : () => {}; }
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
// forces WebGL, backend_choice.js).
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
function airFog() {
  if (scene.fogNode) return scene.fogNode;
  const f = scene.fog, ref = (k, t) => TSL.reference(k, t, f).setGroup(TSL.renderGroup);
  if (f?.isFogExp2) return TSL.fog(ref('color', 'color'), TSL.densityFogFactor(ref('density', 'float')));
  if (f?.isFog) return TSL.fog(ref('color', 'color'), TSL.rangeFogFactor(ref('near', 'float'), ref('far', 'float')));
  return output;
}
let previousFog = null, installed = false, dirty = true, fold = { entities: {} };
let skyDome=null, skySaved=null;
const warned=new Set();
function warn(message){if(!warned.has(message)){warned.add(message);report('water',new Error(message));}}
function updateEnvironmentSky(look) {
  if(skyDome){scene.remove(skyDome);skyDome.geometry.dispose();skyDome.material.dispose();skyDome=null;}
  if(look?.gradient){
    const g=look.gradient,c=(v)=>new THREE.Color().setRGB(v[0],v[1],v[2],THREE.LinearSRGBColorSpace);
    const mat=new THREE.MeshBasicNodeMaterial({side:THREE.BackSide,depthWrite:false}),y=TSL.positionLocal.y.div(18000);
    mat.colorNode=TSL.mix(TSL.mix(TSL.color(c(g.horizon)),TSL.color(c(g.top)),y.max(0).pow(.45)),TSL.color(c(g.bottom??g.horizon)),y.negate().max(0).pow(.45));
    skyDome=new THREE.Mesh(new THREE.SphereGeometry(18000,32,16),mat);
    skyDome.userData.skyExempt=true;skyDome.userData.noWet=true;skyDome.userData.noCloudShadow=true;skyDome.renderOrder=-100;
    scene.add(skyDome);
  }
  if(!look?.sun){
    envLight=null;
    if(skySaved){sun.color.copy(skySaved.sunColor);sun.intensity=skySaved.sunIntensity;sun.position.copy(skySaved.sunPosition);skySaved=null;}
    return;
  }
  skySaved ??= {sunColor:sun.color.clone(),sunIntensity:sun.intensity,sunPosition:sun.position.clone()};
  envLight={color:new THREE.Color(look.sun.color),intensity:Math.max(0,look.sun.intensity),
    position:new THREE.Vector3().fromArray(look.sun.toward).normalize().multiplyScalar(60)};
  applyEnvLight();
}
let envLight=null;
export function applyEnvLight(){if(!envLight)return;sun.color.copy(envLight.color);sun.intensity=envLight.intensity;sun.position.copy(envLight.position);}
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
function clearSurfaces() { for(const o of surfaces){scene.remove(o);o.geometry.dispose();o.material.dispose();} surfaces.length=0; }
function makeSurface(w) {
  const material=new THREE.MeshStandardNodeMaterial({color:Number.isInteger(w.color)?w.color:0x235363,metalness:.12,roughness:.19,side:THREE.DoubleSide,transparent:true,opacity:Number.isFinite(w.opacity)?w.opacity:.72,depthWrite:false});
  const geo=new THREE.PlaneGeometry(w.size[0],w.size[2],256,256).rotateX(-Math.PI/2);
  const positions=geo.attributes.position;
  for(let i=0;i<positions.count;i++){
    const x=positions.getX(i)/(w.size[0]/2),z=positions.getZ(i)/(w.size[2]/2);
    positions.setXYZ(i,Math.sign(x)*Math.pow(Math.abs(x),2)*(w.size[0]/2),0,Math.sign(z)*Math.pow(Math.abs(z),2)*(w.size[2]/2));
  }
  geo.rotateY(headingOf(w.q));
  const p=TSL.positionLocal;
  const centre=uniform(new THREE.Vector2(w.center[0],w.center[2]));
  let h=TSL.float(0),dx=TSL.float(0),dz=TSL.float(0);
  for(const wave of w.waves){
    const k=2*Math.PI/wave.wavelength;
    const phase=p.x.add(centre.x).mul(wave.direction[0]*k).add(p.z.add(centre.y).mul(wave.direction[1]*k))
      .sub(clock.mul(Math.sqrt(9.81*k))).add(wave.phase);
    h=h.add(phase.sin().mul(wave.amplitude));
    dx=dx.add(phase.cos().mul(wave.amplitude*k*wave.direction[0]));
    dz=dz.add(phase.cos().mul(wave.amplitude*k*wave.direction[1]));
  }
  material.positionNode=p.add(TSL.vec3(0,h,0));
  const ripple=p.x.mul(2.1).add(p.z.mul(1.7)).add(clock).sin().mul(.035);
  material.normalNode=TSL.transformNormalToView(TSL.vec3(dx.negate().add(ripple),1,dz.negate().sub(ripple)).normalize());
  const o=new THREE.Mesh(geo,material);o.position.set(w.center[0],w.top,w.center[2]);
  o.userData.skyExempt=true;o.userData.noWet=true;o.userData.noCloudShadow=true;o.userData.centre=centre;
  o.frustumCulled=false;scene.add(o);surfaces.push(o);return o;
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
  // installed for the life of the water, never swapped at the surface: a new fog node rebuilds every pipeline (#306)
  const on = waters.length > 0 || !!levelWaterInfo();
  if (on && !installed) { previousFog = scene.fogNode; scene.fogNode = fogFn(airFog(), cameraPosition, positionWorld); installed = true; }
  if (!on && installed) { scene.fogNode = previousFog; installed = false; }
}
export function updateWater() {
  clock.value=(serverNow()%3600000)/1000;
  const rebuild=dirty;dirty=false;
  if(rebuild){rebuilds++;clearSurfaces();volumeIds.clear();}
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
    if(rebuild)makeSurface(w);
    else if(surfaces[i]){surfaces[i].position.set(w.center[0],w.top,w.center[2]);surfaces[i].userData.centre?.value.set(w.center[0],w.center[2]);}
  }
  if(vol.airs.length>MAX_AIR)warn(`Water renderer clears fog for ${MAX_AIR} dry volumes; the extras, lowest priority first, still keep water out but are fogged as if wet`);
  fog.airs.forEach((a,i)=>{
    const inv=new THREE.Matrix4().compose(new THREE.Vector3(...a.center),new THREE.Quaternion().fromArray(a.q).normalize(),new THREE.Vector3(1,1,1)).invert();
    const mask=fog.masks[i];dryInverse.array[i].copy(inv);dryExtent.array[i].set(a.size[0]/2,a.size[1]/2,a.size[2]/2,mask);
    airs.push(a);airMasks.push(mask);
  });
  airCount.value=airs.length;
  updateWaterView();
  if(lookDirty){lookDirty=false;const f=foldOfView(state.st),look=lookOf(f,state.st.sky,{poseOf:id=>poseFor(f,id)});lookIds.clear();if(look.sun)lookIds.add(look.sun.id);updateEnvironmentSky(look);}
  if(skyDome)skyDome.position.copy(camera.position);
}
const volumeIds = new Set();
onWorldChange(ev=>{ if(zoneChangeTouches(ev,state.st.entities,volumeIds))dirty=true; if(lookChangeTouches(ev,lookIds))lookDirty=true; });
let lookDirty=true;const lookIds=new Set();

/** 1 where a point is inside one of the MAX_AIR dry boxes the shader holds that clears @world's level (mask bit 0;
 *  fogSlots' order; the extras read 0), else 0 (portable TSL). water.js masks the level's sheet with it: a dry
 *  shaft or room reaching up through the surface has no water across its mouth. */
export const dryAt = Fn(([p]) => {
  const dry = float(0).toVar();
  Loop({ start: int(0), end: airCount, type: 'int', name: 'j' }, ({ j }) => {
    const q = dryInverse.element(j).mul(vec4(p, 1)).xyz;
    If(clears(dryExtent.element(j).w, int(0)).and(all(q.abs().lessThanEqual(dryExtent.element(j).xyz))), () => { dry.assign(1); Break(); });
  });
  return dry;
});

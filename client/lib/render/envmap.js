// envmap — the reflection map: the one texture that metal and ambient light read (scene.environment), and everything that
// writes it: a copy of a finished bake (copyEnvironment), a sky's own shader laid flat (paintSkyEnvironment) and the dim
// gradient of a world with no sky (paintEnvironment). docs/design/SKY-SERVICES.md.
import { THREE, TSL, scene, renderer } from '../core.js';

// scene.environment is a dedicated small target each fresh bake is blitted into (PMREM from the full bake stalled).
// Persistent, never replaced: a different texture object on scene.environment recompiles every PBR material.
let envRT = null;
let blitScene = null;
let blitTexNode = null;
let blitGeo = null;
let blitMat = null;
let blitCam = null;

function ensureEnvRig() {
  if (envRT) return;
  envRT = new THREE.RenderTarget(512, 256, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat,
    depthBuffer: false, stencilBuffer: false,
  });
  envRT.texture.mapping = THREE.EquirectangularReflectionMapping;
  envRT.texture.minFilter = THREE.LinearFilter;
  envRT.texture.magFilter = THREE.LinearFilter;
  envRT.texture.colorSpace = THREE.LinearSRGBColorSpace;
  envRT.texture.name = 'sky_baked_env';
  envRT.texture.userData._pmremPreInit = true;
  blitCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  blitCam.position.z = 0.5;
  blitScene = new THREE.Scene();
  blitGeo = new THREE.PlaneGeometry(2, 2);
  // three samples a render-target texture top-down on both backends: uv v reads what was drawn at clip y = 1 − 2v. A
  // texel drawn at clip y must sample its source at that v, or the copy is upside down (test/client/sky-env-upright-test.mjs)
  const uv = blitGeo.attributes.uv;
  for (let j = 0; j < uv.count; j++) uv.setY(j, 1 - uv.getY(j));
  blitMat = new THREE.MeshBasicNodeMaterial();
  blitMat.toneMapped = false;
  blitTexNode = TSL.texture(envRT.texture);
  blitMat.colorNode = blitTexNode;
  blitScene.add(new THREE.Mesh(blitGeo, blitMat));
}

/** The persistent environment texture: assign it to scene.environment at boot and never assign anything else. */
export function envTexture() {
  ensureEnvRig();
  return envRT.texture;
}

/** The environment of a world with no sky (sky.js clearSky): a dim gradient painted into the same texture, `top` overhead,
 *  `horizon` at the horizon, `bottom` underfoot (each a linear [r, g, b]), so that ambient light and reflections have
 *  something to come from. The object stays; only its content changes. */
let paintScene = null, paintTop = null, paintHorizon = null, paintBottom = null;
export function paintEnvironment(top, horizon, bottom) {
  ensureEnvRig();
  if (!paintScene) {
    paintTop = TSL.uniform(new THREE.Vector3()); paintHorizon = TSL.uniform(new THREE.Vector3()); paintBottom = TSL.uniform(new THREE.Vector3());
    // equirectangular, and drawn the way the blit above is: three samples a render target top-down, so overhead is the
    // quad's v = 0 edge and underfoot its v = 1
    const up = TSL.sin(TSL.float(0.5).sub(TSL.uv().y).mul(Math.PI));
    const mat = new THREE.MeshBasicNodeMaterial(); mat.toneMapped = false; mat.name = 'construct env';
    // (1 − smoothstep with its edges in order: a smoothstep whose first edge is the greater is undefined in GLSL ES)
    mat.colorNode = TSL.mix(TSL.mix(paintHorizon, paintTop, TSL.smoothstep(0, 0.6, up)), paintBottom, TSL.float(1).sub(TSL.smoothstep(-0.08, 0, up)));
    paintScene = new THREE.Scene(); paintScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  }
  paintTop.value.set(...top); paintHorizon.value.set(...horizon); paintBottom.value.set(...bottom);
  const prev = renderer.getRenderTarget();
  try { renderer.setRenderTarget(envRT); renderer.render(paintScene, blitCam); }
  finally { renderer.setRenderTarget(prev ?? null); }   // a throw must not leave the renderer drawing into the environment
  envRT.texture.needsPMREMUpdate = true;
  scene.environment = envRT.texture;
}

// The basic skies' reflections (sky.js reflectSky): the sky as it is drawn, painted into the same texture. `color` is the
// sky's own colour node, read by world direction: the mesh is a sphere of directions, laid flat on the target by its vertex
// stage, so a sky's shader is used as it stands and nothing is written twice. `first` runs the sky's own vertex node, where
// three's SkyMesh works out its sun. Under the horizon is `below`, a linear [r, g, b]. The brightest channel is held to 1, its
// hue kept: SkyMesh's dome is 9 to 20 at noon, many times the light it casts, and a rough metal under that is a lamp.
const skyPaints = new Map();
export function paintSkyEnvironment(name, color, { first = null, below }) {
  ensureEnvRig();
  let p = skyPaints.get(name);
  if (p && p.color !== color) { p.m.geometry.dispose(); p.m.material.dispose(); p = null; }   // a sky mesh made anew has nodes of its own
  if (!p) {
    const geo = new THREE.PlaneGeometry(2, 2, 32, 32), at = geo.attributes.position, uv = geo.attributes.uv, map = new Float32Array(at.count * 2);
    // the inverse of three's equirectUV (u = atan2(z, x) / 2π + 0.5, v = asin(y) / π + 0.5), drawn at clip y = 1 − 2v (ensureEnvRig)
    for (let i = 0; i < at.count; i++) { const u = uv.getX(i), v = uv.getY(i), a = (u - 0.5) * 2 * Math.PI, e = (v - 0.5) * Math.PI;
      map[2 * i] = 2 * u - 1; map[2 * i + 1] = 1 - 2 * v; at.setXYZ(i, Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)); }
    geo.setAttribute('mapAt', new THREE.BufferAttribute(map, 2));
    const uBelow = TSL.uniform(new THREE.Vector3());
    const mat = new THREE.NodeMaterial(); mat.name = `${name} env`; mat.toneMapped = mat.fog = mat.depthTest = mat.depthWrite = false; mat.side = THREE.DoubleSide;
    mat.vertexNode = TSL.Fn(() => { if (first) first.toVar(); return TSL.vec4(TSL.attribute('mapAt', 'vec2'), 0, 1); })();
    const c = color.rgb.toVar(), top = TSL.max(c.r, TSL.max(c.g, c.b));
    mat.colorNode = TSL.vec4(TSL.mix(uBelow, c.div(TSL.max(top, 1)), TSL.smoothstep(-0.02, 0.02, TSL.positionWorld.normalize().y)), 1);
    const m = new THREE.Mesh(geo, mat); m.frustumCulled = false;
    p = { m, color, sc: new THREE.Scene().add(m), uBelow, cam: new THREE.PerspectiveCamera() }; skyPaints.set(name, p);
  }
  p.uBelow.value.set(...below);
  const xr = renderer.xr, was = xr?.enabled, prev = renderer.getRenderTarget();
  if (xr?.isPresenting) xr.enabled = false;   // while presenting, three would draw this from the eyes (render.js renderAside)
  try { renderer.setRenderTarget(envRT); renderer.render(p.sc, p.cam); }
  finally { renderer.setRenderTarget(prev ?? null); if (xr?.isPresenting) xr.enabled = was; }
  envRT.texture.needsPMREMUpdate = true;
  scene.environment = envRT.texture;
}

/** What the environment holds, read the way a material reads it: [overhead, horizon, underfoot], each a linear [r, g, b],
 *  sampled from the texture at the equirectangular v of looking up, level and down (not rows read off the target, whose
 *  order differs by backend). For tests: a paint that is missing, or upside down, shows here. */
let probeScene = null, probeRT = null;
export async function environmentProbe() {
  ensureEnvRig();
  if (!probeScene) {
    const x = TSL.uv().x, v = TSL.select(x.lessThan(1 / 3), 0.97, TSL.select(x.lessThan(2 / 3), 0.5, 0.03));
    const mat = new THREE.MeshBasicNodeMaterial(); mat.toneMapped = false; mat.name = 'env probe';
    mat.colorNode = TSL.texture(envRT.texture, TSL.vec2(0.5, v));
    probeScene = new THREE.Scene(); probeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
    probeRT = new THREE.RenderTarget(3, 1, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false });
    probeRT.texture.colorSpace = THREE.LinearSRGBColorSpace; probeRT.texture.minFilter = probeRT.texture.magFilter = THREE.NearestFilter;
  }
  const prev = renderer.getRenderTarget();
  try { renderer.setRenderTarget(probeRT); renderer.render(probeScene, blitCam); }
  finally { renderer.setRenderTarget(prev ?? null); }
  const px = await renderer.readRenderTargetPixelsAsync(probeRT, 0, 0, 3, 1);
  const f = (i) => (px instanceof Uint16Array ? THREE.DataUtils.fromHalfFloat(px[i]) : px[i]);
  return [0, 1, 2].map((k) => [f(k * 4), f(k * 4 + 1), f(k * 4 + 2)]);
}

/** If anything assigned a different texture to scene.environment, blit its content into the persistent target and put
 *  the persistent texture back, so the material graphs never see the object change. Idempotent. */
export function adoptEnvironment() {
  ensureEnvRig();
  const cur = scene.environment;
  if (!cur) { scene.environment = envRT.texture; return; }
  if (cur === envRT.texture) return;
  copyEnvironment(cur);
  scene.environment = envRT.texture;
}

/** Copy an equirectangular picture into the map. What scene.environment points at is left alone (adoptEnvironment). */
export function copyEnvironment(texture) {
  ensureEnvRig();
  blitTexNode.value = texture;
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(envRT);
  renderer.render(blitScene, blitCam);
  renderer.setRenderTarget(prev ?? null);
  envRT.texture.needsPMREMUpdate = true;
}

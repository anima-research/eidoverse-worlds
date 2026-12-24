import { THREE, TSL, camera } from '../core.js';
import { makeSim, stretchOf, quadAxes, drawOrder } from '../../../shared/particle-sim.js';
import { surfaceHeightAt } from '../water.js';
import { heightAt } from '../terrain.js';

export const FAR = 90;
/** What a colliding particle meets (an effect's `collision`): this viewer's water surface, then its ground. */
// water is two-sided (solid: false): met crossing it either way (rain going in, bubbles coming out); the ground is solid
export const WORLD_COLLIDERS = Object.freeze([{ name: 'water', solid: false, heightAt: (x, z) => surfaceHeightAt(x, z) }, { name: 'ground', heightAt: (x, z) => heightAt(x, z) }]);
const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _st = [0, 1], _ra = [1, 0, 0], _ua = [0, 1, 0], _cr = [1, 0, 0], _cu = [0, 1, 0], _qr = [1, 0, 0], _qu = [0, 1, 0], _cp = [0, 0, 0];

/**
 * Build the mesh for one resolved emitter. opts: {map (a texture or null), seed, name, budget () => 0..1 (the share
 * of particles this viewer has born: sim.ratio), colliders (default the world's) and
 * onCollision (makeSim's, for em.collision), far (m from the camera past which it isn't stepped or drawn; null: always, a world-wide pool)}.
 * Returns {mesh, sim, update(nowMs), setEmitting(on), retune(em), dispose()}; update is what the frame loop calls, and retune
 * takes the same emitter with other numbers (particle-sim.js retunable) without a new material: nothing is compiled.
 */
export function buildEmitter(em, { map = null, seed = 0, name = 'particles', budget = () => 1, colliders = WORLD_COLLIDERS, onCollision = null, far = FAR } = {}) {
  const { Fn, vec2, vec3, vec4, float, attribute, uniform, uv, texture, positionLocal, clamp, max, smoothstep, sin, cos, floor, mod } = TSL;
  const sim = makeSim(em, { seed, colliders, onCollision });
  const stretched = em.render.mode === 'stretched', sorted = em.render.sort !== 'index';
  let order, keys, geo, aPos, aCol, aSa;   // aSa: size, angle, flipbook frame, length (× size along the quad's y: stretched)
  /** The quads for as many particles as the sim has room for. */
  const makeRoom = () => {
    const n = sim.capacity, A = (k) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(n * k), k); a.setUsage(THREE.DynamicDrawUsage); return a; };
    order = new Uint32Array(n); keys = sorted ? new Float32Array(n) : null; geo = new THREE.PlaneGeometry(1, 1);
    geo.setAttribute('iPos', aPos = A(3)); geo.setAttribute('iCol', aCol = A(4)); geo.setAttribute('iSa', aSa = A(4)); return geo;
  };
  makeRoom();
  const additive = em.render.blend === 'add';
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, toneMapped: !additive });
  // no mrtNode: a merged MRT output drew nothing on the WebGL 2 backend, and nothing here needs an MRT pass
  const uRight = uniform(new THREE.Vector3(1, 0, 0)), uUp = uniform(new THREE.Vector3(0, 1, 0));
  const fb = em.render.flipbook, frames = fb.h * fb.v;
  mat.positionNode = Fn(() => {
    const c = attribute('iPos'), sa = attribute('iSa');
    const sz = sa.x, ang = sa.y, py = positionLocal.y.mul(sa.w);
    const ca = cos(ang).toVar(), sn = sin(ang).toVar();
    const lx = positionLocal.x.mul(ca).sub(py.mul(sn)), ly = positionLocal.x.mul(sn).add(py.mul(ca));
    return c.add(uRight.mul(lx.mul(sz))).add(uUp.mul(ly.mul(sz)));
  })();
  const uvOf = () => {
    if (frames <= 1) return uv();
    const f = attribute('iSa').z;
    const k = fb.loop ? mod(floor(f.mul(frames)), float(frames)) : clamp(floor(f.mul(frames)), 0, frames - 1);
    const col = mod(k, float(fb.h)), row = floor(k.div(fb.h));
    // three's uv() runs bottom-up; a sheet's first frame is its top-left
    return vec2(uv().x.add(col).div(fb.h), uv().y.add(float(fb.v - 1).sub(row)).div(fb.v));
  };
  mat.colorNode = Fn(() => { const c = attribute('iCol').xyz; return map ? c.mul(texture(map, uvOf()).rgb) : c; })();
  mat.opacityNode = Fn(() => {
    let a = attribute('iCol').w;
    if (map) {
      a = a.mul(texture(map, uvOf()).a);
      const b = uv().sub(0.5).abs(); a = a.mul(smoothstep(float(0.5), float(0.44), max(b.x, b.y)));
    } else a = a.mul(smoothstep(float(0.5), float(0.12), uv().sub(0.5).length()));
    return a.sub(0.004).max(0.0);
  })();
  const mesh = new THREE.Mesh(geo, mat);   // drawn `count` times. Not an InstancedMesh: its matrices would build the pool's size into the shader
  mesh.frustumCulled = false; mesh.count = 0; mesh.name = name;
  mesh.userData.noSupportCheck = true; mesh.userData.noClippingCheck = true; mesh.userData.noCamCollide = mesh.userData.noMaterialOverride = true;

  let last = null;
  const update = (nowMs = performance.now()) => {
    const dt = last == null ? 0 : (nowMs - last) / 1000; last = nowMs;
    if (!sim.active && !sim.emitting && mesh.count === 0) { sim.skipFrame(); return; }   // nothing alive or drawn (an idle burst pool): only the clock moves
    mesh.getWorldPosition(_p);
    const cam = camera;
    if (!mesh.parent || (far != null && _p.distanceTo(cam.getWorldPosition(_v)) > far)) { mesh.visible = false; sim.skipFrame(); return; }
    mesh.visible = true;
    mesh.matrixWorld.decompose(_p, _q, _s); _qi.copy(_q).invert();
    sim.setFrame(mesh.matrixWorld.elements);   // where it is: its gravity, its colliders, a world-space emitter's births
    sim.ratio = Math.min(em.spawn.ratio, budget());
    sim.step(dt);
    cam.updateMatrixWorld();
    // the quad's axes in the world for its mode (quadAxes), then into the emitter's frame, where it is drawn
    _v.setFromMatrixColumn(cam.matrixWorld, 0).normalize().toArray(_cr); _v.setFromMatrixColumn(cam.matrixWorld, 1).normalize().toArray(_cu);
    quadAxes(em.render.mode, _cr, _cu, _qr, _qu);
    uRight.value.fromArray(_qr).applyQuaternion(_qi); uUp.value.fromArray(_qu).applyQuaternion(_qi);
    if (stretched) { uRight.value.toArray(_ra); uUp.value.toArray(_ua); }
    const P = aPos.array, C = aCol.array, S = aSa.array; let k = 0;
    const m = drawOrder(sim, em.render.sort, mesh.matrixWorld.elements, cam.getWorldPosition(_v).toArray(_cp), order, keys);   // the quality share was applied at birth (sim.ratio)
    for (let j = 0; j < m; j++) { const i = order[j];
      P[k * 3] = sim.pos[i * 3]; P[k * 3 + 1] = sim.pos[i * 3 + 1]; P[k * 3 + 2] = sim.pos[i * 3 + 2];
      C[k * 4] = sim.color[i * 4]; C[k * 4 + 1] = sim.color[i * 4 + 1]; C[k * 4 + 2] = sim.color[i * 4 + 2]; C[k * 4 + 3] = sim.color[i * 4 + 3];
      if (stretched) stretchOf(sim.vel[i * 3], sim.vel[i * 3 + 1], sim.vel[i * 3 + 2], _ra, _ua, em.render.stretch, _st);
      S[k * 4] = sim.size[i]; S[k * 4 + 1] = stretched ? _st[0] : sim.angle[i]; S[k * 4 + 2] = sim.frame[i]; S[k * 4 + 3] = stretched ? _st[1] : 1;
      k++;
    }
    mesh.count = k;
    aPos.needsUpdate = true; aCol.needsUpdate = true; aSa.needsUpdate = true;
  };
  return {
    mesh, sim, update,
    setEmitting: (on) => sim.setEmitting(on),
    retune(next) { em = next; sim.retune(next); if (sim.capacity > order.length) { const old = geo; mesh.geometry = makeRoom(); mesh.count = 0; old.dispose(); } },
    dispose() { mesh.parent?.remove(mesh); geo.dispose(); mat.dispose(); },
  };
}

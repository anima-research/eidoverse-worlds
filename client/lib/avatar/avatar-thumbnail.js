import { THREE, renderer, backendName } from '../core.js';
import { bus, tee } from '../base.js';
import { clipFor } from '../assets.js';
import { beginWork, enqueue } from '../render/load-work.js';
import { renderAside } from '../render/render.js';

const refused = new Set();   // bodies whose picture the server didn't take this visit
const thumbAuth = (token) => (token ? { authorization: `Bearer ${token}` } : {});

async function stampAvatarPerf(name, vrm, token, path) {
  const v = /[?&]v=(\d+)/.exec(path ?? '')?.[1];
  if (!v || !vrm?.scene) return;
  const key = `ew-perf1-${name}-${v}`;
  if (localStorage.getItem(key)) return;
  const { statsOf } = await import('../debug/perf-scope.js');
  const s = statsOf(vrm.scene, name);
  const q = new URLSearchParams({ name, v, perf: JSON.stringify({ tris: s.tris, draws: s.draws, mats: s.mats, alpha: s.alpha, bones: s.bones, texMB: s.texMB }) });
  const r = await fetch(`/thumb?${q}`, { method: 'POST', headers: thumbAuth(token) });
  const j = r.ok ? await r.json().catch(() => null) : null;
  if (j?.perf === true) { localStorage.setItem(key, '1'); bus.emit('avatar-perf', { name }); }
}

/** Have three draw every part of `root`, wherever it last saw it, until the function this returns is called. */
function cullNothing(root) {
  const culled = [];
  root.traverse((o) => { if (o.frustumCulled) { culled.push(o); o.frustumCulled = false; } });
  return () => { for (const o of culled) o.frustumCulled = true; };
}

/** @returns {Promise<boolean>} true when the server holds a portrait after this call (found, or posted); false when it skipped (#225) */
export async function contributeThumbnail(name, vrm, token = '', { force = false, path = null } = {}) {
  try {
    if (!name) return false;
    try { await stampAvatarPerf(name, vrm, token, path); } catch (e) { console.warn('avatar perf stamp skipped', e); }
    // 3: until 12-27 a picture the server refused was marked here as sent
    if (!force && (refused.has(name) || localStorage.getItem(`ew-thumb3-${name}`))) return false;
    if (!force) {
      const head = await fetch(`/thumb/${encodeURIComponent(name)}.png`, { method: 'HEAD' });
      if (head.ok) { localStorage.setItem(`ew-thumb3-${name}`, '1'); return true; }
    }

    const size = 256;
    const rt = new THREE.RenderTarget(size, size);
    const cam = new THREE.PerspectiveCamera(28, 1, 0.05, 12);
    const sub = new THREE.Scene();
    // a render target gets no tone mapping, so the lights are linear-safe levels, not the world's
    sub.add(new THREE.HemisphereLight(0xffffff, 0x445566, 0.9));
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(1.4, 2.2, 2.4);
    sub.add(key);

    // pose it first, before the precompile (pose and render in the compile's frame draw the compile-time pose):
    // one frame of the idle clip, since a VRM at rest is a T-pose
    let poseMixer = null;
    try {
      const clip = await clipFor(vrm, 'idle');
      poseMixer = new THREE.AnimationMixer(vrm.scene);
      const act = poseMixer.clipAction(clip);
      act.play();
      poseMixer.update(0.6);
      vrm.update(0.6);
      const arm = vrm.humanoid.getRawBoneNode('leftUpperArm');
      const deg = arm ? Math.round(arm.quaternion.angleTo(new THREE.Quaternion()) * 180 / Math.PI) : -1;
      tee(`[thumb] ${name}: posed (${clip.tracks.length} tracks, raw arm ${deg}°, autoUpdate ${vrm.humanoid.autoUpdateHumanBones})`);
    } catch (e) { tee(`[thumb] ${name}: pose failed — ${e?.message ?? e}`); }

    // precompile the portrait's pipelines before borrowing the body (a new pipeline context; compiling inside the
    // synchronous render() is a seconds-long stall). compileAsync captures its render context synchronously.
    {
      const work = beginWork(`thumb ${name}`);
      try {
        work.phase('queued');
        await enqueue(() => {
          work.phase('compile');
          const prev = renderer.getRenderTarget();
          renderer.setRenderTarget(rt);
          const cullAgain = cullNothing(vrm.scene), compiled = renderer.compileAsync(vrm.scene, cam, sub);
          cullAgain(); renderer.setRenderTarget(prev);
          return compiled.catch(() => {});
        }, { lane: 'gpu', priority: 0 });
      } finally { work.end(); }
    }

    // deep-cloning a VRM is not safe (MToon node materials, spring/lookAt proxies), so the real body is borrowed
    // for one frame and put straight back
    const home = vrm.scene.parent;
    const homeIndex = home ? home.children.indexOf(vrm.scene) : -1;
    const keptPos = vrm.scene.position.clone();
    const keptRot = vrm.scene.rotation.clone();

    const bbox = new THREE.Box3().setFromObject(vrm.scene);
    const dims = new THREE.Vector3();
    bbox.getSize(dims);
    let height = dims.y;
    try {
      const rootY = vrm.scene.getWorldPosition(new THREE.Vector3()).y;
      const headY = vrm.humanoid.getNormalizedBoneNode('head').getWorldPosition(new THREE.Vector3()).y;
      const stature = headY - rootY + 0.13;
      if (stature > 0.2) height = Math.min(Math.max(stature, dims.y), stature * 1.6);
    } catch { }
    const fov = 30;
    const extent = Math.max(height, dims.x, 0.4) * 0.55;
    const dist = (extent / Math.tan((fov * Math.PI / 180) / 2)) * 1.0;
    cam.fov = fov;
    cam.updateProjectionMatrix();
    cam.position.set(dist * 0.16, height * 0.56, dist);
    cam.lookAt(0, height * 0.5, 0);

    // where the bones are, and what is in view, are worked out once a frame, and the world has had this frame's: without these the
    // body is drawn where it stands in the world, or not at all
    const cullAgain = cullNothing(vrm.scene);
    const moveBones = () => { vrm.scene.updateMatrixWorld(true); vrm.scene.traverse((o) => o.skeleton?.update()); };
    const prevTarget = renderer.getRenderTarget();
    try {
      sub.add(vrm.scene);
      vrm.scene.position.set(0, 0, 0);
      // keep the loader's VRM0 normalization (rotation.y = π), or every VRM0 body is photographed from behind
      vrm.scene.rotation.set(0, vrm.meta?.metaVersion === '0' ? Math.PI : 0, 0);
      moveBones();
      renderAside(sub, cam, rt);   // never through renderer.render while presenting: a parentless camera rewrites the stereo eyes (render.js)
    } finally {
      renderer.setRenderTarget(prevTarget);
      poseMixer?.stopAllAction();
      vrm.scene.position.copy(keptPos);
      vrm.scene.rotation.copy(keptRot);
      if (home) {
        home.add(vrm.scene);
        if (homeIndex >= 0 && homeIndex < home.children.length - 1) {
          home.children.splice(home.children.indexOf(vrm.scene), 1);
          home.children.splice(homeIndex, 0, vrm.scene);
        }
      }
      moveBones(); cullAgain();
    }

    const buf = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, size, size);
    { let opaque = 0; for (let i = 3; i < size * size * 4; i += 16) if (buf[i] > 10) opaque++;
      const frac = opaque / (size * size / 4);
      if (frac < 0.02) { tee(`[thumb] blank readback (${backendName()}) for ${name} — not posted`); rt.dispose(); return false; } }
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(size, size);
    // WebGPU hands rows back top-down, WebGL bottom-up
    if (backendName() === 'webgl') {
      const row = size * 4;
      for (let y = 0; y < size; y++) img.data.set(buf.subarray((size - 1 - y) * row, (size - y) * row), y * row);
    } else {
      img.data.set(buf.subarray(0, size * size * 4));
    }
    // the target holds linear light and a PNG is shown as sRGB: encode, or the portraits read dark
    { const d = img.data; const lut = new Uint8Array(256);
      for (let i = 0; i < 256; i++) { const l = i / 255; lut[i] = Math.round(255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055)); }
      for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; } }
    ctx.putImageData(img, 0, 0);
    rt.dispose();

    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    if (!blob) return false;
    const q = new URLSearchParams({ name, height: height.toFixed(2) });
    if (force) q.set('force', '1');
    const res = await fetch(`/thumb?${q}`, { method: 'POST', body: blob, headers: thumbAuth(token) });
    if (res.ok) localStorage.setItem(`ew-thumb3-${name}`, '1');
    else { refused.add(name); tee(`[thumb] ${name} refused (${res.status}): trying again next visit`); }
    return res.ok;
  } catch (e) {
    console.warn('thumbnail contribution skipped', e);
    return false;
  }
}

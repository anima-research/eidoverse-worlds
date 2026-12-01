import { THREE, camera, renderer } from '../core.js';
import { bus } from '../base.js';
import { quadMaterial } from './quadcolour.js';
import { micIndicator } from '../audio/mictoggle.js';

const MIC_ICON = { x: -0.17, y: -0.15, z: -0.6, size: 0.032 };
const LOOK = { off: { opacity: 0.9, scale: 1 }, on: { opacity: 0.45, scale: 0.8 }, muted: { opacity: 0.9, scale: 1 },
  hot: { opacity: 1, scale: 1 }, 'hot-synth': { opacity: 1, scale: 1 }, 'hot-off': { opacity: 1, scale: 1 } };
let mesh = null, cv = null, tex = null, state = null, timer = null, painted = 0;

function paint({ state: st, svg }) {
  const g = cv.getContext('2d'), css = getComputedStyle(document.documentElement);
  const panel = (css.getPropertyValue('--panel-rgb').trim() || '5 20 20').split(/\s+/).join(',');
  g.clearRect(0, 0, 128, 128);
  g.beginPath(); g.arc(64, 64, 60, 0, Math.PI * 2); g.fillStyle = `rgba(${panel},0.85)`; g.fill();
  const img = new Image(), mine = ++painted;
  img.onload = () => { if (mine !== painted) return; g.drawImage(img, 22, 22, 84, 84); tex.needsUpdate = true; };
  img.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg(84));
  tex.needsUpdate = true;
  const look = LOOK[st] ?? LOOK.off;
  mesh.material.opacity = look.opacity; mesh.scale.setScalar(look.scale);
}
function tick() { const ind = micIndicator(); if (ind.state !== state) { state = ind.state; paint(ind); } }
function show() {
  if (!mesh) {
    cv = document.createElement('canvas'); cv.width = cv.height = 128;
    tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    mesh = new THREE.Mesh(new THREE.PlaneGeometry(MIC_ICON.size, MIC_ICON.size),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
    quadMaterial(mesh, renderer);
    mesh.renderOrder = 2999; mesh.frustumCulled = false; mesh.name = 'xr-mic-icon';
  }
  mesh.position.set(MIC_ICON.x, MIC_ICON.y, MIC_ICON.z);
  camera.add(mesh); state = null; tick();
  clearInterval(timer); timer = setInterval(tick, 125);
}
for (const ev of ['audio:mic', 'audio:mute', 'audio:ptt-held', 'audio:ptt-tail-end']) bus.on(ev, () => { if (timer) tick(); });
function hide() { clearInterval(timer); timer = null; mesh?.removeFromParent(); state = null; }
bus.on('xr:state', (on) => (on ? show() : hide()));

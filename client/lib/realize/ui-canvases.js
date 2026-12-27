// client/lib/realize/ui-canvases.js — 3D world-space ui-canvas[:<k>] renderer backed by evalUiCanvas + CanvasTexture.
// Re-paints automatically on play-value deltas (e.g. live leaderboard / scorecard updates).
import { THREE, camera, renderer } from '../core.js';
import { textureAnisotropy } from '../render/anisotropy.js';
import { bus, CONFIG } from '../base.js';
import { entities, drawnBagOf } from '../world.js';
import { state } from '../state.js';
import { getPlayValue, onPlayChange } from '../play-values.js';
import { evalUiCanvas, formatUiReadout } from '../../../shared/ui-canvas.js';

const THEMES = {
  'system-dark':  { bg: '#151c20', border: '#2f454f', fg: '#eef5f7', accent: '#7ce0b3' },
  'system-light': { bg: '#f5f7f8', border: '#c4cfd6', fg: '#172126', accent: '#1b6d4f' },
  'parchment':    { bg: '#f6eed9', border: '#8c6d46', fg: '#2b2114', accent: '#8b3a1a' },
  'arcade-neon':  { bg: '#0b0a1a', border: '#38f2ff', fg: '#e8faff', accent: '#ff4fd8' },
  'glass':        { bg: 'rgba(18, 28, 34, 0.78)', border: 'rgba(180, 220, 235, 0.35)', fg: '#f0f8fa', accent: '#8be9fd' },
};

const panels = new Map();   // key = `${id}|${comp}` -> { id, comp, def, group, geo, tex, mats }
const pending = new Map();  // key -> { id, comp, def }
export const _uiCanvases = panels;

const playProxy = {
  getValue: (addr, actor) => getPlayValue(addr, actor),
};

function paintCanvas(def, readout) {
  const theme = THEMES[def.theme] ?? THEMES['system-dark'];
  const [wM, hM] = Array.isArray(def.size) && def.size.length === 2 ? def.size : [1.6, 1.0];
  const ppm = Math.max(120, Math.min(600, def.pointsPerMetre ?? 320));
  const W = Math.min(1024, Math.max(256, Math.round(wM * ppm)));
  const H = Math.min(1024, Math.max(192, Math.round(hM * ppm)));
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  const pad = Math.round(Math.min(W, H) * 0.06);

  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = theme.bg;
  ctx.beginPath();
  ctx.roundRect?.(4, 4, W - 8, H - 8, 16) ?? ctx.rect(4, 4, W - 8, H - 8);
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = theme.border;
  ctx.stroke();

  const lines = (readout || '').split('\n').filter((l) => l.length > 0);
  const lineH = Math.max(22, Math.min(40, Math.floor((H - pad * 2) / Math.max(lines.length, 4))));
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  lines.forEach((line, i) => {
    const y = pad + i * (lineH + 6);
    if (y + lineH > H - pad) return;
    const isHdr = i === 0 || line.startsWith('==');
    const isBtn = line.startsWith('[') && line.includes(']');
    ctx.font = `${isHdr ? '700' : '500'} ${Math.round(lineH * (isHdr ? 0.85 : 0.72))}px system-ui, "Segoe UI", sans-serif`;
    ctx.fillStyle = isHdr || isBtn ? theme.accent : theme.fg;
    ctx.fillText(line.slice(0, 96), pad, y, W - pad * 2);
  });

  return { canvas: cv, w: wM, h: hM };
}

function drop(key) {
  const p = panels.get(key);
  if (!p) return;
  panels.delete(key);
  p.group.parent?.remove(p.group);
  p.geo.dispose();
  p.tex.dispose();
  for (const m of p.mats) m.dispose();
}

function renderOne(id, comp, def) {
  const key = `${id}|${comp}`;
  const space = def?.space ?? (id === '@world' ? 'hud' : 'world');
  if (space !== 'world' || id === '@world') { drop(key); return; }
  const root = entities.get(id);
  if (!root) { pending.set(key, { id, comp, def }); return; }
  pending.delete(key);

  const evalTree = evalUiCanvas({ play: playProxy, now: () => Date.now() }, state.st, id, def, CONFIG.name ?? null);
  if (!evalTree?.active) { drop(key); return; }
  const readout = formatUiReadout(evalTree);
  const painted = paintCanvas(def, readout);
  const tex = new THREE.CanvasTexture(painted.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = textureAnisotropy(renderer, 4);

  const was = panels.get(key);
  if (was && was.group.parent === root) {
    const geo = new THREE.PlaneGeometry(painted.w, painted.h);
    for (const m of was.group.children) m.geometry = geo;
    was.mats[0].map = tex;
    was.mats[0].needsUpdate = true;
    was.geo.dispose();
    was.tex.dispose();
    Object.assign(was, { def, tex, geo, readout });
    return;
  }
  drop(key);
  const geo = new THREE.PlaneGeometry(painted.w, painted.h);
  const Mat = (def.lit ?? 'self') === 'scene' ? THREE.MeshStandardMaterial : THREE.MeshBasicMaterial;
  const mat = new Mat({ map: tex, transparent: true, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData = { uiCanvas: true, entityId: id, comp };
  const group = new THREE.Group();
  group.add(mesh);
  root.add(group);
  panels.set(key, { id, comp, def, group, geo, tex, mats: [mat], readout });
}

export function tickUiCanvases() {
  for (const p of panels.values()) {
    if (p.def.shape === 'billboard') p.group.quaternion.copy(camera.quaternion);
  }
}

bus.on('comp', ({ id, type, data }) => {
  if (type !== 'ui-canvas' && !type.startsWith('ui-canvas:')) return;
  const key = `${id}|${type}`;
  if (data == null) { pending.delete(key); drop(key); return; }
  renderOne(id, type, data);
});

bus.on('entity', ({ id, kind }) => {
  if (kind === 'remove') {
    for (const key of [...panels.keys()]) if (key.startsWith(`${id}|`)) drop(key);
    for (const key of [...pending.keys()]) if (key.startsWith(`${id}|`)) pending.delete(key);
  } else if (kind === 'spawn') {
    for (const [key, item] of [...pending.entries()]) {
      const { id: pid, comp: compKey, def } = item;
      if (pid === id) renderOne(pid, compKey, def);
    }
  }
});

bus.on('world-reset', () => {
  pending.clear();
  for (const key of [...panels.keys()]) drop(key);
});

onPlayChange(() => {
  for (const p of [...panels.values()]) {
    const { id: pid, comp: compKey, def } = p;
    const bag = drawnBagOf(pid);
    const liveDef = bag?.[compKey] ?? def;
    renderOne(pid, compKey, liveDef);
  }
});

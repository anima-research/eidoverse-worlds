import { THREE, scene } from '../core.js';
import { bus } from '../base.js';
import { registerXRPanel, xrPanelOpen } from '../xr/xr-panels.js';
import { gpuLine, shadowPassLine, setGpuTimer, gpuTimerOn, gpuTimerState, measureShadowPass } from './gpu-time.js';
import { perf } from '../render/perf.js';
import { drawStats } from '../render/render.js';
import { MODES, setMode, activeMode, setSolid, isSolid } from './perf-scope.js';
import { MeshBVHHelper } from 'three-mesh-bvh';
import { colliders, frameOf } from '../colliders.js';
import { closestParams, TUNING } from '../ragdoll/ragdoll.js';
import { JOINT_SPECS, HAIR_TUNING, WING_TUNING } from '../ragdoll/ammo-ragdoll-tuning.js';
import { BLINK, WING_IDLE, LIMP_SPRINGS } from '../avatar/avatar.js';
import { makeFrame, fitTabStrip } from '../ui/windows.js';
import { sliderTable, checkRow, selectRow, btn, sectionHead } from '../edit/rows.js';
import { toast, paintRangesIn } from '../ui/ui.js';

const KIND_COLOR = { box: 0x4fd8ff, pillar: 0xffb347, exact: 0x8fe8c8 };
const RAG_COLOR = { joint: 0xff8fb0, bone: 0xffd166, hit: 0xff3b3b };

const _c = new THREE.Vector3();
const _ca = new THREE.Vector3();
const _cb = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _pr = { s: 0, t: 0 };
const _up = new THREE.Vector3(0, 1, 0);
const _Y = new THREE.Vector3(0, 1, 0);

let frame = null, providers = {}, statsEl = null, framePre = null, statsAt = 0, lastRun = null, lastRag = null;
const on = { colliders: false, ragdoll: false };

let unitBox = null, unitBall = null;
const lineMats = new Map();
const lineMat = (color) => {
  if (!lineMats.has(color)) {
    lineMats.set(color, new THREE.LineBasicMaterial({
      color, transparent: true, opacity: 0.9, depthWrite: false, depthTest: false,
    }));
  }
  return lineMats.get(color);
};
const onTop = (o) => { o.renderOrder = 999; o.frustumCulled = false; return o; };

let collGroup = null, ragGroup = null;
const collViews = new Map();
let ragJoints = null, ragCaps = null;

function ensureGroups() {
  if (!unitBox) unitBox = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
  if (!unitBall) unitBall = new THREE.WireframeGeometry(new THREE.SphereGeometry(1, 8, 5));
  if (!collGroup) {
    collGroup = new THREE.Group();
    collGroup.name = 'debug:colliders';
    collGroup.userData.isDebug = collGroup.userData.overlay = true;
    scene.add(collGroup);
  }
  if (!ragGroup) {
    ragGroup = new THREE.Group();
    ragGroup.name = 'debug:ragdoll';
    ragGroup.userData.isDebug = ragGroup.userData.overlay = true;
    scene.add(ragGroup);
  }
}

function kindOf(e) { return e.exact ? 'exact' : e.pillar ? 'pillar' : 'box'; }

function exactView(entry) {
  try {
    const geo = entry.exact.bvh.geometry;
    const mesh = new THREE.Mesh(geo);
    mesh.geometry.boundsTree = entry.exact.bvh;
    const helper = new MeshBVHHelper(mesh, 8);
    helper.color.set(KIND_COLOR.exact);
    helper.opacity = 0.5;
    helper.depth = 8;
    helper.update?.();
    // the helper's updateMatrixWorld copies the source mesh's matrix over its own, so sync moves this mesh, not the helper
    helper.userData.source = mesh;
    return helper;
  } catch {
    return new THREE.LineSegments(unitBox, lineMat(KIND_COLOR.exact));
  }
}

function syncColliders() {
  const seen = new Set();
  for (const [id, e] of colliders) {
    const F = frameOf(e); const kind = kindOf(F);
    seen.add(id);
    let view = collViews.get(id);
    if (!view || view.kind !== kind) {
      if (view) collGroup.remove(view.node);
      const node = onTop(kind === 'exact'
        ? exactView(e)
        : new THREE.LineSegments(unitBox, lineMat(KIND_COLOR[kind])));
      node.traverse?.((o) => { o.renderOrder = 999; });
      collGroup.add(node);
      view = { kind, node };
      collViews.set(id, view);
    }
    const { obj } = e; const box = F.box;
    const s = obj.scale?.x || 1;
    view.node.quaternion.setFromAxisAngle(_up, F.yaw);
    if (kind === 'exact') {
      const src = view.node.userData?.source;
      if (src) {
        src.position.copy(obj.position);
        src.quaternion.setFromAxisAngle(_up, F.yaw);
        src.scale.setScalar(s);
        src.updateMatrixWorld(true);
      } else {
        view.node.position.copy(obj.position);
        view.node.scale.setScalar(s);
      }
      continue;
    }
    const half = kind === 'pillar' ? 0.25 : null;
    const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
    _c.set(half ? cx : cx, (box.min.y + box.max.y) / 2, half ? cz : cz)
      .multiplyScalar(s).applyAxisAngle(_up, F.yaw).add(obj.position);
    view.node.position.copy(_c);
    view.node.scale.set(
      (half ? half * 2 : box.max.x - box.min.x) * s,
      (box.max.y - box.min.y) * s,
      (half ? half * 2 : box.max.z - box.min.z) * s,
    );
  }
  for (const [id, view] of collViews) {
    if (seen.has(id)) continue;
    collGroup.remove(view.node);
    collViews.delete(id);
  }
}

function buildCapsules(rd) {
  disposeCapsules();
  const items = [];
  for (const c of rd.caps ?? []) {
    const len = rd.p[c.a].distanceTo(rd.p[c.b]);
    // CapsuleGeometry's `length` is the cylinder, hemispheres added: a cylinder of |ab| puts the cap centres on the joints
    const mesh = onTop(new THREE.LineSegments(
      new THREE.WireframeGeometry(new THREE.CapsuleGeometry(c.r, len, 2, 8)),
      lineMat(RAG_COLOR.bone)));
    ragGroup.add(mesh);
    items.push({ mesh, cap: c });
  }
  ragCaps = { rd, items, byCap: new Map(items.map((it) => [it.cap, it])) };
}
function disposeCapsules() {
  for (const it of ragCaps?.items ?? []) { ragGroup?.remove(it.mesh); it.mesh.geometry.dispose(); }
  ragCaps = null;
}

let ragVols = null;
function syncVolumes(vols) {
  if (!ragVols || ragVols.items.length !== vols.length) {
    disposeVolumes();
    const items = vols.map(() => {
      const mesh = onTop(new THREE.LineSegments(unitBoxWire(), lineMat(RAG_COLOR.bone)));
      ragGroup.add(mesh);
      return mesh;
    });
    ragVols = { items };
  }
  vols.forEach((v, i) => {
    const m = ragVols.items[i];
    m.position.copy(v.p);
    m.quaternion.copy(v.q);
    m.scale.set(v.he.x * 2, v.he.y * 2, v.he.z * 2);
  });
}
function disposeVolumes() {
  for (const m of ragVols?.items ?? []) ragGroup?.remove(m);
  ragVols = null;
}
let _boxWire = null;
const unitBoxWire = () => (_boxWire ??= new THREE.WireframeGeometry(new THREE.BoxGeometry(1, 1, 1)));

function syncRagdoll(rd) {
  const joints = Object.keys(rd.p);
  if (!ragJoints || ragJoints.count !== joints.length) {
    if (ragJoints) ragGroup.remove(ragJoints.mesh);
    const mesh = onTop(new THREE.InstancedMesh(unitBall, lineMat(RAG_COLOR.joint), joints.length));
    ragGroup.add(mesh);
    ragJoints = { mesh, count: joints.length };
  }
  joints.forEach((j, i) => {
    const r = rd.radius?.[j] ?? 0.04;
    _m.compose(rd.p[j], _q.identity(), _c.set(r, r, r));
    ragJoints.mesh.setMatrixAt(i, _m);
  });
  ragJoints.mesh.instanceMatrix.needsUpdate = true;

  const vols = rd.volumes?.() ?? [];
  if (vols.length) syncVolumes(vols); else disposeVolumes();

  if (!rd.caps) return;
  if (ragCaps?.rd !== rd) buildCapsules(rd);
  for (const it of ragCaps.items) {
    const pa = rd.p[it.cap.a], pb = rd.p[it.cap.b];
    _dir.copy(pb).sub(pa);
    const len = _dir.length() || 1e-6;
    it.mesh.position.copy(pa).addScaledVector(_dir, 0.5);
    it.mesh.quaternion.setFromUnitVectors(_Y, _dir.divideScalar(len));
    it.hit = false;
  }
  for (const { A, B, min } of rd.pairs ?? []) {
    closestParams(rd.p[A.a], rd.p[A.b], rd.p[B.a], rd.p[B.b], _pr);
    _ca.copy(rd.p[A.a]).lerp(rd.p[A.b], _pr.s);
    _cb.copy(rd.p[B.a]).lerp(rd.p[B.b], _pr.t);
    if (_ca.distanceTo(_cb) >= min) continue;
    const ia = ragCaps.byCap.get(A), ib = ragCaps.byCap.get(B);
    if (ia) ia.hit = true;
    if (ib) ib.hit = true;
  }
  for (const it of ragCaps.items) {
    it.mesh.material = lineMat(it.hit ? RAG_COLOR.hit : RAG_COLOR.bone);
  }
}

const SWITCHES = [
  ['ON_FLEX', 'spine/neck bend'], ['ON_CONE', 'shoulder/hip cone'],
  ['ON_BEHIND', 'behind-body stop'], ['ON_HINGE', 'knee/elbow hinge'],
  ['ON_CAPSULE', 'self-collision'], ['ON_BRACE', 'torso bracing'],
  ['ON_TWIST', 'twist state'], ['ON_GROUND', 'ground + props'],
  ['PIN_VEL', 'pins carry velocity'],
];
const DIALS = [
  ['YIELD', 0, 1, 0.05], ['CAPSULE_SOFT', 0, 1, 0.05],
  ['SUBSTEPS', 1, 8, 1], ['ITER', 1, 8, 1],
  ['DAMP', 0.8, 1, 0.005], ['SLEEP_DAMP', 0.5, 1, 0.01],
  ['TWIST_LAG', 0, 1, 0.05], ['TWIST_STIFF', 0, 80, 2], ['TWIST_DAMP', 0.5, 1, 0.01],
  ['GRAVITY', -20, 0, 0.5], ['SETTLE_V', 0, 0.4, 0.01], ['DEADLINE', 1, 30, 1],
];
const DEFAULTS = {};

const LIMIT_FIELDS = [
  ['flex', 0, 180, 1], ['ext', 0, 180, 1],
  ['twist', 0, 90, 1],
  ['x0', -180, 0, 1], ['x1', 0, 180, 1],
  ['z0', -180, 0, 1], ['z1', 0, 180, 1],
];
const getF = (S, f) => (f === 'x0' ? S.x?.[0] : f === 'x1' ? S.x?.[1]
  : f === 'z0' ? S.z?.[0] : f === 'z1' ? S.z?.[1] : S[f]);
const setF = (S, f, v) => {
  if (f === 'x0') S.x[0] = v; else if (f === 'x1') S.x[1] = v;
  else if (f === 'z0') S.z[0] = v; else if (f === 'z1') S.z[1] = v;
  else S[f] = v;
};

const retune = (method) => () => { providers.ragdoll?.()?.[method]?.(); };

function copyBtn(label, make) {
  return btn(label, async () => {
    const out = make();
    try { await navigator.clipboard.writeText(out); toastLike(`${label.replace(/^copy /, '')} copied`); }
    catch { console.log(out); toastLike(`${label.replace(/^copy /, '')} logged to console`); }
  });
}

function buildJointPanel(stack) {
  const jointDefaults = JSON.parse(JSON.stringify(JOINT_SPECS));
  const apply = retune('retune');

  const { row: head, select: pick } = selectRow('joint', Object.keys(JOINT_SPECS), null, () => table.repaint());
  head.querySelector('.nm').style.width = '42px';

  const table = sliderTable(LIMIT_FIELDS, null, {
    get: (f) => getF(JOINT_SPECS[pick.value], f),
    set: (f, v) => setF(JOINT_SPECS[pick.value], f, v),
    fmt: (f, v) => `${v}°`, onSet: apply, vW: '34px',
  });

  const btns = document.createElement('div');
  btns.className = 'row btn-row';
  btns.append(
    btn('reset joint', () => {
      Object.assign(JOINT_SPECS[pick.value], JSON.parse(JSON.stringify(jointDefaults[pick.value])));
      table.repaint(); apply(); paintRangesIn(stack);
    }),
    copyBtn('copy table', () => {
      const txt = Object.entries(JOINT_SPECS).map(([k, S]) => {
        const parts = [`ref: '${S.ref}'`];
        if (S.flex != null) parts.push(`flex: ${S.flex}`, `ext: ${S.ext}`, `want: '${S.want}'`);
        else parts.push(`x: [${S.x[0]}, ${S.x[1]}]`);
        parts.push(`twist: ${S.twist}`, `z: [${S.z[0]}, ${S.z[1]}]`);
        return `  ${k}: { ${parts.join(', ')} },`;
      }).join('\n');
      return `const JOINT_SPECS = {\n${txt}\n};`;
    }),
  );
  stack.append(head, table.el, btns);
}

const BLINK_FIELDS = [
  ['closed', -2, 2, 0.02],
  ['lower', -2, 2, 0.02],
  ['dur', 0.05, 0.8, 0.01],
  ['hz', 0.2, 4, 0.1],
  ['eyeMax', 0, 1.2, 0.02],
  ['axis', 0, 2, 1],
];

const HAIR_FIELDS = [
  ['mass', 0.001, 0.05, 0.001],
  ['tension', 0, 24, 0.25],
  ['damping', 0, 0.6, 0.01],
  ['gravity', 0, 1.5, 0.05],
  ['limit', 0, 90, 1],
  ['rootExp', 0.2, 3, 0.1],
];

function buildBlinkPanel(stack) {
  stack.appendChild(sliderTable(BLINK_FIELDS, BLINK, {
    fmt: (f, v) => (f === 'closed' || f === 'lower' || f === 'eyeMax'
      ? `${(v * 180 / Math.PI).toFixed(0)}°`
      : f === 'dur' ? `${(v * 1000).toFixed(0)}ms`
        : f === 'axis' ? ['x', 'y', 'z'][v] ?? '?' : `${v}x`),
  }).el);
}

const LIMP_FIELDS = [
  ['stiffness', 0, 1, 0.02],
  ['gravity', 0, 1.5, 0.05],
];

function buildLimpPanel(stack) {
  stack.appendChild(sliderTable(LIMP_FIELDS, LIMP_SPRINGS, {
    fmt: (f, v) => (f === 'stiffness' ? `${v}x` : String(v)),
  }).el);
}

const tableLiteral = (name, o) => `export const ${name} = {\n`
  + Object.entries(o).map(([k, v]) => `  ${k}: ${v},`).join('\n') + '\n};';

function buildHairPanel(stack) {
  const defaults = { ...HAIR_TUNING };
  const apply = retune('retuneHair');
  const table = sliderTable(HAIR_FIELDS, HAIR_TUNING, {
    fmt: (f, v) => (f === 'mass' ? `${(v * 1000).toFixed(1)}g`
      : f === 'limit' ? `${v}°` : String(v)),
    onSet: apply,
  });
  const btns = document.createElement('div');
  btns.className = 'row btn-row';
  btns.append(
    btn('reset hair', () => { Object.assign(HAIR_TUNING, defaults); table.repaint(); apply(); paintRangesIn(stack); }),
    copyBtn('copy hair', () => tableLiteral('HAIR_TUNING', HAIR_TUNING)),
  );
  stack.append(table.el, btns);
}

const WING_IDLE_FIELDS = [
  ['deg', 0, 60, 1],
  ['hz', 0, 3, 0.02],
  ['bias', -40, 40, 1],
  ['tip', 0, 1.5, 0.05],
  ['lag', 0, 0.5, 0.01],
  ['sweep', 0, 40, 1],
  ['sweepPhase', 0, 0.5, 0.01],
  ['recover', 0.05, 2, 0.05],
];
const WING_SIM_FIELDS = [
  ['mass', 0.02, 3, 0.01],
  ['tension', 0, 400, 5],
  ['damping', 0, 1, 0.02],
  ['gravity', 0, 2, 0.05],
  ['limit', 0, 90, 1],
  ['rootExp', 0.2, 3, 0.1],
];

function buildWingPanel(stack) {
  const idleDefaults = { ...WING_IDLE };
  const simDefaults = { ...WING_TUNING };
  const apply = retune('retuneWings');
  const idle = sliderTable(WING_IDLE_FIELDS, WING_IDLE, {
    fmt: (f, v) => (f === 'deg' || f === 'bias' || f === 'sweep' ? `${v}°`
      : f === 'hz' ? `${+(+v).toFixed(2)}Hz`
        : f === 'recover' ? `${(v * 1000).toFixed(0)}ms` : String(+(+v).toFixed(3))),
  });
  const sim = sliderTable(WING_SIM_FIELDS, WING_TUNING, {
    fmt: (f, v) => (f === 'mass' ? `${(v * 1000).toFixed(0)}g`
      : f === 'limit' ? `${v}°` : String(v)),
    onSet: apply,
  });
  const sub = (text) => {
    const h = document.createElement('div');
    h.className = 'nm'; h.style.cssText = 'opacity:0.6;margin-top:4px';
    h.textContent = text;
    return h;
  };
  const btns = document.createElement('div');
  btns.className = 'row btn-row';
  btns.append(
    btn('reset wings', () => {
      Object.assign(WING_IDLE, idleDefaults);
      Object.assign(WING_TUNING, simDefaults);
      idle.repaint(); sim.repaint(); apply(); paintRangesIn(stack);
    }),
    copyBtn('copy wings', () =>
      `${tableLiteral('WING_IDLE', WING_IDLE)}\n\n${tableLiteral('WING_TUNING', WING_TUNING)}`),
  );
  stack.append(sub('flap (live)'), idle.el, sub('limp (needs a ragdoll)'), sim.el, btns);
}

const toastLike = (msg) => toast(msg);

const viewRow = (label, key, onChange) => checkRow(label,
  () => on[key], (v) => { on[key] = v; onChange?.(v); }, { className: 'row wide dbg-row' });

/** @param p { ragdoll(), downed(), perf(), bill(), reLimp() }, passed in rather than imported, so this module stays a leaf. */
export function initDebug(p = {}) {
  providers = p;
  frame = makeFrame('debug', {
    title: 'debug', x: -270, y: -165, w: 250, h: 460, minW: 210, hidden: true,
  });
  const stack = document.createElement('div');
  stack.className = 'stack';
  framePre = document.createElement('pre');
  framePre.className = 'dbg-stats';
  framePre.style.cssText = 'flex:none;margin:0 0 4px';
  stack.appendChild(framePre);
  const tabs = dbgTabs(stack, ['physics', 'body', 'perf'], () => frame.visible);
  frame.onShow(tabs.flush);
  const phys = tabs.pane('physics');
  phys.append(
    viewRow('collider volumes', 'colliders', (v) => { if (!v) clearColliders(); }),
    viewRow('ragdoll skeleton', 'ragdoll', (v) => { if (!v) clearRagdoll(); }),
  );
  for (const [k] of DIALS) DEFAULTS[k] = TUNING[k];
  for (const [k] of SWITCHES) DEFAULTS[k] = TUNING[k];

  const btns = document.createElement('div');
  btns.className = 'row btn-row';
  const mk = (label, fn) => {
    const b = document.createElement('button');
    b.textContent = label; b.onclick = fn;
    return b;
  };
  const pause = mk('pause', () => {
    TUNING.PAUSED = TUNING.PAUSED ? 0 : 1;
    pause.textContent = TUNING.PAUSED ? '▶ resume' : 'pause';
  });
  btns.append(
    btn('re-drop', () => providers.reLimp?.()),
    pause,
    btn('reset', () => {
      for (const [k] of [...DIALS, ...SWITCHES]) TUNING[k] = DEFAULTS[k];
      dials.repaint(); repaintSwitches();
    }),
  );
  phys.appendChild(btns);

  const swBox = document.createElement('div');
  swBox.style.cssText = 'display:flex;flex-direction:column;gap:4px';
  for (const [k, label] of SWITCHES) {
    swBox.appendChild(checkRow(label,
      () => !!TUNING[k], (v) => { TUNING[k] = v ? 1 : 0; }, { className: 'row wide dbg-row' }));
  }
  const repaintSwitches = () => {
    [...swBox.querySelectorAll('input')].forEach((cb, i) => { cb.checked = !!TUNING[SWITCHES[i][0]]; });
  };
  phys.appendChild(swBox);

  const dials = sliderTable(DIALS, TUNING, {
    label: (k) => k.toLowerCase().replace(/_/g, ' '),
    vW: '46px',
  });
  phys.appendChild(dials.el);


  tabs.group('physics', 'joint limits', (body) => buildJointPanel(body));
  tabs.group('body', 'blink', (body) => buildBlinkPanel(body));
  tabs.group('body', 'hair (while ragdolled)', (body) => buildHairPanel(body));
  tabs.group('body', 'limp hair (no local sim)', (body) => buildLimpPanel(body));
  tabs.group('body', 'wings', (body) => buildWingPanel(body));
  import('./perf-scope.js').then((m) => m.mountPerfPanel(stack, { toast: toastLike, section: (_parent, title, build) => tabs.group('perf', title, build) })).catch(() => {});

  tabs.group('perf', 'gpu timer', (body) => {
    const out = document.createElement('pre'); out.className = 'dbg-stats'; out.style.whiteSpace = 'pre-wrap';
    const paint = () => { out.textContent = [gpuLine(), shadowPassLine()].join('\n'); };
    const row = checkRow('time the world pass on the GPU', () => gpuTimerOn(), (on) => { setGpuTimer(on); paint(); }, { className: 'row wide dbg-row' });
    const cb = row.querySelector('input');
    const b = btn('measure shadow pass', () => { measureShadowPass().then((r) => { if (r?.error) toastLike(`gpu timer: ${r.error}`); cb.checked = gpuTimerOn(); paint(); }); paint(); });
    body.append(row, b, out);
    setInterval(() => { let x = false; try { x = xrPanelOpen('debug'); } catch { } if (body.isConnected && (body.offsetParent || x)) paint(); }, 1000);
    if (!gpuTimerState().supported) { cb.disabled = true; b.disabled = true; }
    paint();
  });

  statsEl = document.createElement('pre');
  statsEl.className = 'dbg-stats';
  tabs.group('physics', 'ragdoll readout', (body) => body.appendChild(statsEl));
  tabs.choose();
  frame.body.appendChild(stack);
  return frame;
}

function dbgTabs(parent, names, shown) {
  const LS = 'ew-tab-debug';
  const strip = document.createElement('div');
  strip.className = 'pf-tabs dbg-tabs'; strip.setAttribute('role', 'tablist');
  parent.appendChild(strip);
  const fitStrip = () => fitTabStrip(strip);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fitStrip).observe(strip);
  const tabs = new Map();
  let current = null;
  const flush = () => { fitStrip(); if (current && shown()) for (const g of tabs.get(current).pending.splice(0)) g(); };
  const show = (name) => {
    current = name;
    for (const [n, t] of tabs) {
      const on = n === name;
      t.btn.classList.toggle('on', on); t.btn.setAttribute('aria-selected', String(on)); t.pane.classList.toggle('open', on);
    }
    flush();
    try { localStorage.setItem(LS, name); } catch {}
  };
  for (const name of names) {
    const btn = document.createElement('button');
    btn.className = 'pf-tab'; btn.setAttribute('role', 'tab'); btn.dataset.tab = name; btn.textContent = name;
    btn.onclick = () => show(name);
    const pane = document.createElement('div');
    pane.className = 'dbg-pane'; pane.dataset.tab = name; pane.setAttribute('role', 'tabpanel');
    strip.appendChild(btn); parent.appendChild(pane);
    tabs.set(name, { btn, pane, pending: [] });
  }
  return {
    pane: (name) => tabs.get(name).pane,
    group(name, title, build) {
      const t = tabs.get(name);
      const cap = document.createElement('div'); cap.className = 'dbg-group'; cap.textContent = title;
      const body = document.createElement('div'); body.className = 'dbg-group-body';
      body.style.cssText = 'display:flex;flex-direction:column;gap:4px';
      t.pane.append(cap, body);
      const run = () => build(body);
      if (current === name && shown()) run(); else t.pending.push(run);
      return body;
    },
    flush,
    choose() { let want = null; try { want = localStorage.getItem(LS); } catch {} show(tabs.has(want) ? want : names[0]); },
  };
}

export function toggleDebug() { frame?.toggle(); }

function clearColliders() {
  for (const [, v] of collViews) collGroup?.remove(v.node);
  collViews.clear();
}
function clearRagdoll() {
  if (ragJoints) { ragGroup?.remove(ragJoints.mesh); ragJoints = null; }
  disposeCapsules();
  disposeVolumes();
}

const fmt = (n, d = 2) => (Number.isFinite(n) ? n.toFixed(d) : '--');

export function updateDebug(now = performance.now()) {
  if (!frame) return;
  let inXR = false; try { inXR = xrPanelOpen('debug'); } catch { }
  const hidden = (!frame.visible && !inXR) || document.body.classList.contains('photo');
  ensureGroups();
  collGroup.visible = !hidden && on.colliders;
  ragGroup.visible = !hidden && on.ragdoll;
  if (hidden) return;

  if (on.colliders) syncColliders();

  const live = providers.ragdoll?.();
  if (live?.p) lastRag = live;
  if (!providers.downed?.()) lastRag = null;
  const rd = lastRag;
  if (on.ragdoll && rd?.p) syncRagdoll(rd); else if (!rd) clearRagdoll();

  if (now - statsAt < 200) return;
  statsAt = now;
  let box = 0, pillar = 0, exact = 0;
  for (const [, e] of colliders) {
    const k = kindOf(e);
    if (k === 'box') box++; else if (k === 'pillar') pillar++; else exact++;
  }
  const p = providers.perf?.();
  if (framePre && p) {
    const bill = (providers.bill?.() ?? [])
      .filter((s) => s.ms > 0.05)
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 5);
    framePre.textContent = [
      `frame  ${String(p.fps).padStart(4)} fps  ${p.ms.toFixed(1)}ms  worst ${Math.round(p.worst)}ms`,
      ...bill.map((s) => `  ${s.name.padEnd(12)} ${s.ms.toFixed(2).padStart(6)}ms${s.every > 1 ? ` /${s.every}f` : ''}`),
      ...(gpuTimerOn() ? [gpuLine()] : []),
    ].join('\n');
  }
  const lines = [
    `things   ${String(colliders.size).padStart(5)}`,
    `  box    ${String(box).padStart(5)}   walk on top, solid between`,
    `  pillar ${String(pillar).padStart(5)}   slim column, pass under`,
    `  exact  ${String(exact).padStart(5)}   trimesh (BVH)`,
  ];
  if (rd?.p) {
    lastRun = [
      `  speed  ${fmt(rd.maxV, 3).padStart(5)} m/s`,
      `  still  ${fmt(rd.settledFor, 2).padStart(5)} s`,
      `  age    ${fmt(rd.elapsed, 2).padStart(5)} s`,
      `  hipsΔ  ${fmt(rd.hipsOffset, 3).padStart(5)} m  (rig constant)`,
      `  rootY  ${fmt(rd.avatar?.root?.position?.y, 3).padStart(5)} m`,
      `  steps  ${String(rd.steps ?? 0).padStart(5)} / ${rd.frames ?? 0} substeps`,
      `  joints ${String(Object.keys(rd.p).length).padStart(5)}`,
      `  pairs  ${String(rd.pairs?.length ?? 0).padStart(5)}   capsule tests`,
      `  pins   ${String(rd.pins?.size ?? 0).padStart(5)}${rd.pins?.size ? '   ' + [...rd.pins.keys()].join(' ') : ''}`,
    ];
  }
  if (lastRun) lines.push('', `ragdoll  ${rd?.p ? 'active' : 'settled (last)'}`, ...lastRun);

  if (rd?.drive && rd.pose) {
    lines.push('', 'twist about each bone (deg)');
    for (const d of rd.drive) {
      const q = rd.pose[d.bone];
      const child = rd.nodes?.[d.child];
      if (!q || !child) continue;
      _c.copy(child.position);
      if (_c.lengthSq() < 1e-9) continue;
      _c.normalize();
      const along = q[0] * _c.x + q[1] * _c.y + q[2] * _c.z;
      _q.set(_c.x * along, _c.y * along, _c.z * along, q[3]);
      if (_q.lengthSq() < 1e-12) continue;
      _q.normalize();
      let a = 2 * Math.acos(Math.min(1, Math.max(-1, _q.w))) * 180 / Math.PI;
      if (a > 180) a -= 360;
      lines.push(`  ${d.bone.padEnd(14)}${Math.abs(a).toFixed(0).padStart(4)}`);
    }
  }
  statsEl.textContent = lines.join('\n');
}

function debugFields() {
  const r = drawStats().render ?? {};
  const cur = activeMode();
  return [
    { t: 'info', label: 'fps', value: `${perf.fps}` },
    { t: 'info', label: 'frame', value: `${(+perf.ms).toFixed(1)} ms · worst ${(+perf.worst).toFixed(0)} · spikes ${perf.spikes}` },
    { t: 'info', label: 'draws', value: `${r.drawCalls ?? '—'} calls · ${((r.triangles ?? 0) / 1000).toFixed(0)}k tris` },
    { t: 'list', label: 'perfscope', rows: Object.entries(MODES).map(([k, m]) => ({ id: k, label: m.label, active: k === cur, actions: k === cur ? [] : [{ k: 'mode', label: 'use' }] })) },
    { t: 'check', k: 'solid', label: 'solid tint', value: isSolid() },
    { t: 'check', k: 'gputimer', label: 'gpu timer', value: gpuTimerOn() },
    { t: 'info', label: 'gpu', value: gpuLine().replace(/^gpu:? ?/, '') },
    { t: 'list', label: 'shadow pass', rows: [{ id: 'shadowab', label: shadowPassLine().replace(/^shadow pass:? ?/, ''), actions: [{ k: 'shadowab', label: 'measure' }] }] },
  ];
}
function debugDispatch(k, v) {
  if (k === 'mode') setMode(v);
  else if (k === 'solid') setSolid(!!v);
  else if (k === 'gputimer') setGpuTimer(!!v);
  else if (k === 'shadowab') measureShadowPass().then(() => bus.emit('xr:repaint'));
  else return;
  bus.emit('xr:repaint');
}
registerXRPanel({ id: 'debug', title: 'debug', fields: debugFields, dispatch: debugDispatch });
setInterval(() => { try { if (xrPanelOpen('debug')) bus.emit('xr:repaint'); } catch { } }, 1000);

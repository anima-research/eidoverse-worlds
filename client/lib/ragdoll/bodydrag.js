import { THREE, camera, canvas, scene } from '../core.js';
import { bus } from '../base.js';
import { remotes, draggedLocal } from '../player/remotes.js';
import { JOINTS } from './ragdoll.js';
import { makeRagdoll } from './bodysim.js';
import { sendBodyDrag } from '../net.js';
import { validateDragTarget } from '../../../shared/bodytags.js';
import { flashHint, toast } from '../ui/ui.js';
import { isWorkspaceOpen } from '../edit/build.js';
import { DRAG_SILENCE_MS } from '../../../shared/protocol/physconst.js';
import { commandIs, keyLabel } from '../../../shared/input.js';

const GRAB_RANGE = 5;
const STREAM_MS = 66;

let hooks = null;
export function initBodyDrag(h) { hooks = h; }

let drag = null;
const _ray = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _pt = new THREE.Vector3();
const _tmp = new THREE.Vector3();

function grabbables() {
  const out = [];
  for (const r of remotes.values()) {
    if (r.avatar && r.lastClip === 'ragdoll') out.push(r);
  }
  return out;
}

// Picking tests JOINT positions, not the skinned mesh: a SkinnedMesh raycast tests the bind pose (standing), while
// a grabbable body is lying in some other shape.
const PICK_R = 0.3;

function pickBody(ndc) {
  _ray.setFromCamera(ndc, camera);
  let best = null;
  for (const r of grabbables()) {
    const h = r.avatar.vrm?.humanoid;
    const candidates = [];
    if (h) {
      for (const j of JOINTS) {
        const node = h.getNormalizedBoneNode?.(j);
        if (node) candidates.push([j, node]);
      }
    } else {
      const core = r.avatar.tagNode?.('pelvis') ?? r.avatar.tagNode?.('root') ?? r.avatar.root;
      if (core) candidates.push(['hips', core]);
      const head = r.avatar.tagNode?.('head');
      if (head && head !== core) candidates.push(['head', head]);
      const bt = r.avatar.bodyTags;
      if (bt?.ok) {
        for (const [name, ch] of Object.entries(bt.chains ?? {})) {
          const tip = ch.nodes?.[ch.nodes.length - 1];
          const tn = tip ? r.avatar._nodeByName?.(tip) : null;
          if (tn) candidates.push([name, tn]);
        }
      }
    }
    for (const [j, node] of candidates) {
      node.getWorldPosition(_tmp);
      const offRay = _ray.ray.distanceToPoint(_tmp);
      if (offRay > PICK_R) continue;
      const along = _tmp.sub(_ray.ray.origin).dot(_ray.ray.direction);
      if (along <= 0) continue;
      if (!best || along < best.along - 0.4 || (r === best.r && offRay < best.offRay)) {
        best = { r, joint: j, along, offRay };
      }
    }
  }
  return best;
}

const markers = new Map();
let _markerGeo = null, _markerMat = null;
function syncMarkers(wanted) {
  if (!_markerGeo) {
    _markerGeo = new THREE.SphereGeometry(0.055, 12, 10);
    _markerMat = new THREE.MeshBasicMaterial({ color: 0xffd166 });
  }
  for (const [key, at] of wanted) {
    let m = markers.get(key);
    if (!m) {
      m = new THREE.Mesh(_markerGeo, _markerMat);
      m.renderOrder = 2;
      m.userData.isBody = true;
      markers.set(key, m);
      scene.add(m);
    }
    m.position.set(at[0], at[1], at[2]);
  }
  for (const [key, m] of markers) if (!wanted.has(key)) { scene.remove(m); markers.delete(key); }
}

function pickMarker() {
  let best = null;
  for (const [key, m] of markers) {
    const d = _ray.ray.distanceToPoint(m.position);
    if (d < 0.13 && (!best || d < best.d)) best = { key, d };
  }
  return best;
}

function pinCurrent() {
  if (!drag) return;
  const r = remotes.get(drag.id);
  const t = drag.rd.p?.[drag.joint] ?? drag.rd.pins?.get(drag.joint);
  if (!t) return;
  sendBodyDrag(drag.id, {
    end: true,
    pinAt: { joint: drag.joint, at: [t.x, t.y, t.z] },
    ...(drag.rd.pose ? { pose: drag.rd.pose } : {}),
    sim: drag.rd.snapshot(),
    ...(r?.avatar ? {
      p: r.avatar.root.position.toArray(),
      yaw: r.avatar.root.rotation.y,
    } : {}),
  });
  drag.rd.setPin(null);
  drag.rd.dispose?.();
  draggedLocal.delete(drag.id);
  flashHint(`${drag.joint} nailed in place — click the pin to pull it`);
  drag = null;
}

addEventListener('keydown', (e) => {
  if (commandIs(e, 'body:pin') && drag) { e.stopImmediatePropagation(); pinCurrent(); }
}, true);

function beginGrab(e) {
  if (e.button !== 0 || isWorkspaceOpen() || drag || !hooks) return;
  _ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  _ray.setFromCamera(_ndc, camera);
  const mk = pickMarker();
  if (mk) {
    const [id, joint] = mk.key.split(':');
    if (id === 'me') hooks.removePin(joint);
    else sendBodyDrag(id, { unpin: { joint } });
    e.stopImmediatePropagation();
    e.preventDefault();
    return;
  }
  const hit = pickBody(_ndc);
  if (!hit) return;
  const { r: hitR, joint } = hit;
  const me = hooks.myPos();
  if (me && hitR.avatar.root.position.distanceTo(me) > GRAB_RANGE) {
    flashHint(`${hitR.id} is too far away to grab`);
    return;
  }

  hitR.avatar.root.updateMatrixWorld(true);
  const rd = makeRagdoll(hitR.avatar, null, hitR.avatar.restBonePositions());
  const jn = hitR.avatar.vrm?.humanoid?.getNormalizedBoneNode?.(joint)
    ?? hitR.avatar.tagNode?.(joint)
    ?? hitR.avatar._nodeByName?.(joint)
    ?? ((joint === 'hips' || joint === 'root') ? hitR.avatar.root : null);
  if (!jn) {
    rd.dispose?.();
    flashHint(`can't grab ${hitR.id}: no "${joint}" target on that body`);
    return;
  }
  const off = new THREE.Vector3();
  if (jn) {
    off.copy(_ray.ray.origin).addScaledVector(_ray.ray.direction, hit.along);
    off.subVectors(jn.getWorldPosition(_tmp), off);
  }
  drag = { id: hitR.id, rd, joint, depth: hit.along, off, sentAt: 0 };
  draggedLocal.add(hitR.id);
  sendBodyDrag(hitR.id, { grab: { joint } });
  flashHint(`dragging ${hitR.id} by the ${joint} — release to drop · ${keyLabel('body:pin')} to nail it here`);
  e.stopImmediatePropagation();
  e.preventDefault();
}

function endGrab() {
  if (!drag) return;
  const r = remotes.get(drag.id);
  drag.rd.setPin(null);
  sendBodyDrag(drag.id, {
    end: true,
    ...(drag.rd.pose ? { pose: drag.rd.pose } : {}),
    sim: drag.rd.snapshot(),
    ...(r?.avatar ? {
      p: r.avatar.root.position.toArray(),
      yaw: r.avatar.root.rotation.y,
    } : {}),
  });
  drag.rd.dispose?.();
  draggedLocal.delete(drag.id);
  drag = null;
}

bus.on('participant-teardown', (id) => {
  if (drag?.id === id) {
    drag.rd.setPin(null);
    drag.rd.dispose?.();
    drag = null;
  }
  draggedLocal.delete(id);
});

canvas.addEventListener('mousedown', beginGrab, true);
addEventListener('mouseup', endGrab);
addEventListener('mousemove', (e) => {
  if (drag) _ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
});
canvas.addEventListener('wheel', (e) => {
  if (drag) { drag.depth = THREE.MathUtils.clamp(drag.depth - e.deltaY * 0.01, 1, 30); e.stopImmediatePropagation(); }
}, true);

let draggedBy = null;
let lastSampleAt = 0;

/** True while someone else's sim owns this body — localbody.js consults it. */
export function beingDragged() { return draggedBy != null; }

/** Break free (movement key, getUp): tell the dragger and take myself back. */
export function revokeDragged() {
  if (!draggedBy) return;
  sendBodyDrag(draggedBy, { end: true });
  draggedBy = null;
}

bus.on('bodydrag', (msg) => {
  if (!hooks) return;
  const { by } = msg;
  if (msg.grab != null) {
    console.debug('[bodydrag] grab from', by,
      { pushable: hooks.pushable(), downed: hooks.isDowned(), draggedBy });
    if (!hooks.isDowned()) { sendBodyDrag(by, { end: true }); return; }
    if (draggedBy && draggedBy !== by) { sendBodyDrag(by, { end: true }); return; }
    if (msg.grab.joint && msg.grab.joint !== 'hips') {
      const av = hooks.myAvatar?.();
      if (!av) { sendBodyDrag(by, { end: true, reason: 'no-avatar' }); return; }
      const v = validateDragTarget(av.bodyTags ?? null, String(msg.grab.joint), { humanoidJoints: av.vrm?.humanoid ? JOINTS : null });
      if (!v.ok) { sendBodyDrag(by, { end: true, reason: 'unknown-target' }); return; }
    }
    draggedBy = by;
    lastSampleAt = performance.now();
    hooks.beginDragged(by);
    if (msg.grab.joint) hooks.removePin?.(String(msg.grab.joint));
    const pins = hooks.getPins?.() ?? [];
    if (pins.length) sendBodyDrag(by, { pins });
    return;
  }
  if (msg.unpin != null) {
    hooks.removePin?.(String(msg.unpin.joint ?? ''));
    return;
  }
  if (Array.isArray(msg.pins)) {
    if (drag && drag.id === by) {
      for (const p of msg.pins) {
        if (p?.j && Array.isArray(p.at) && p.at.length === 3) {
          drag.rd.setPin(String(p.j), _tmp.set(p.at[0], p.at[1], p.at[2]), true);
        }
      }
    }
    return;
  }
  if (msg.end != null) {
    if (draggedBy === by) {
      draggedBy = null;
      if (msg.pinAt?.joint && Array.isArray(msg.pinAt.at)) hooks.addPin?.(String(msg.pinAt.joint), msg.pinAt.at);
      hooks.endDragged(msg);
      if (msg.reason === 'out-of-reach') flashHint(`${by} lost hold of you: out of reach`);
    }
    else if (drag && drag.id === by) {
      drag.rd.setPin(null);
      drag.rd.dispose?.();
      draggedLocal.delete(drag.id);
      drag = null;
      flashHint(msg.reason === 'out-of-reach' ? `${by} slipped out of reach` : `${by} broke free`);
    }
    return;
  }
  if (draggedBy === by && msg.pose) {
    lastSampleAt = performance.now();
    hooks.applyDragged(msg);
  }
});

/** The takeover sim while a body is in your hand — a different Ragdoll from your own, for the debug panel. */
export function dragSim() { return drag?.rd ?? null; }

export function dragState() {
  return { dragging: drag ? { id: drag.id, joint: drag.joint, depth: +drag.depth.toFixed(2) } : null, draggedBy };
}

export function updateBodyDrag(dt, now = performance.now()) {
  if (drag) {
    const r = remotes.get(drag.id);
    if (!r?.avatar) { endGrab(); return; }
    const newest = r.buf[r.buf.length - 1];
    if (newest?.clip && newest.clip !== 'ragdoll') {
      drag.rd.setPin(null);
      drag.rd.dispose?.();
      draggedLocal.delete(drag.id);
      flashHint(`${drag.id} broke free`);
      drag = null;
      return;
    }
    _ray.setFromCamera(_ndc, camera);
    _pt.copy(_ray.ray.direction).multiplyScalar(drag.depth).add(_ray.ray.origin).add(drag.off);
    drag.rd.setPin(drag.joint, _pt);
    drag.rd.step(dt);
    if (now - drag.sentAt >= STREAM_MS && drag.rd.pose) {
      drag.sentAt = now;
      sendBodyDrag(drag.id, {
        pose: drag.rd.pose,
        p: r.avatar.root.position.toArray(),
        yaw: r.avatar.root.rotation.y,
      });
    }
  }
  if (draggedBy && now - lastSampleAt > DRAG_SILENCE_MS) {
    draggedBy = null;
    hooks?.endDragged({});
  }

  const wanted = new Map();
  for (const r of remotes.values()) {
    const pins = r.buf?.[r.buf.length - 1]?.pins;
    if (Array.isArray(pins)) {
      for (const p of pins) {
        if (p?.j && Array.isArray(p.at) && p.at.length === 3) wanted.set(`${r.id}:${p.j}`, p.at);
      }
    }
  }
  for (const p of hooks?.getPins?.() ?? []) wanted.set(`me:${p.j}`, p.at);
  syncMarkers(wanted);
}

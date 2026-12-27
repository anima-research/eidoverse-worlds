// client/lib/realize/render-flags.js — Applies core `render` ({ visible, opacity, offset })
// cleanly to Three.js Object3Ds while keeping colliders/triggers/rules untouched.
// Visual offset composes around pivot: T_transform * T_pivot * T_offset * T_pivot^-1.

import { qMul, qRotate } from "../../../shared/rot.js";

const IDENTITY_Q = [0, 0, 0, 1];
const UNIT_SCALE = [1, 1, 1];
const ZERO_POS = [0, 0, 0];

function applyOpacityToMaterial(mat, opacity) {
  if (!mat || typeof mat !== "object") return;
  const ud = (mat.userData ??= {});
  if (ud._renderBaseOpacity === undefined) {
    ud._renderBaseOpacity = typeof mat.opacity === "number" ? mat.opacity : 1;
    ud._renderBaseTransparent = Boolean(mat.transparent);
  }
  const nextOpacity = ud._renderBaseOpacity * opacity;
  const nextTransparent = ud._renderBaseTransparent || nextOpacity < 1;
  if (mat.opacity !== nextOpacity || mat.transparent !== nextTransparent) {
    mat.opacity = nextOpacity;
    mat.transparent = nextTransparent;
    mat.needsUpdate = true;
  }
}

function applyOpacityRecursive(root, entityId, opacity) {
  if (!root) return;
  const walk = (node) => {
    if (!node) return;
    if (node !== root && entityId != null && node.userData?.entityId != null && node.userData.entityId !== entityId) {
      return;
    }
    if (node.isMesh && node.material) {
      if (Array.isArray(node.material)) {
        for (const m of node.material) applyOpacityToMaterial(m, opacity);
      } else {
        applyOpacityToMaterial(node.material, opacity);
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child);
    }
  };
  walk(root);
}

/** Compose local transform `base` with `offset` around `pivot`:
 *  T_local = T_base * T_pivot * T_offset * T_pivot^-1 */
export function composeRenderOffset(base, offset, pivot = ZERO_POS) {
  const bPos = base?.pos ?? ZERO_POS;
  const bQ = Array.isArray(base?.q) && base.q.length === 4 ? base.q : IDENTITY_Q;
  const bScale = Array.isArray(base?.scale) && base.scale.length === 3 ? base.scale : UNIT_SCALE;

  if (!offset || typeof offset !== "object") {
    return { pos: bPos.slice(), q: bQ.slice(), scale: bScale.slice() };
  }

  const oPos = Array.isArray(offset.pos) && offset.pos.length === 3 ? offset.pos : ZERO_POS;
  const oQ = Array.isArray(offset.q) && offset.q.length === 4 ? offset.q : IDENTITY_Q;
  const oScale = Array.isArray(offset.scale) && offset.scale.length === 3 ? offset.scale : UNIT_SCALE;
  const p = Array.isArray(pivot) && pivot.length === 3 ? pivot : ZERO_POS;

  // T_pivot * T_offset * T_pivot^-1 on a point x:
  //   x' = p + oPos + R(oQ) * (oScale * (x - p))
  // Translation of T_pivot * T_offset * T_pivot^-1 in entity-local space:
  const negPScaled = [-p[0] * oScale[0], -p[1] * oScale[1], -p[2] * oScale[2]];
  const rotNegP = qRotate(oQ, negPScaled);
  const localDelta = [
    p[0] + oPos[0] + rotNegP[0],
    p[1] + oPos[1] + rotNegP[1],
    p[2] + oPos[2] + rotNegP[2],
  ];

  // Compose with T_base: pos = bPos + R(bQ) * (bScale * localDelta)
  const scaledDelta = [
    localDelta[0] * bScale[0],
    localDelta[1] * bScale[1],
    localDelta[2] * bScale[2],
  ];
  const worldDelta = qRotate(bQ, scaledDelta);
  const pos = [bPos[0] + worldDelta[0], bPos[1] + worldDelta[1], bPos[2] + worldDelta[2]];
  const q = qMul(bQ, oQ);
  const scale = [bScale[0] * oScale[0], bScale[1] * oScale[1], bScale[2] * oScale[2]];

  return { pos, q, scale };
}

/** Apply `render` ({ visible, opacity, offset }) to a Three.js Object3D and optional sibling visual outputs. */
export function applyRenderFlags(obj, render, { pivot = null, base = null, siblings = null } = {}) {
  if (!obj) return;
  const visible = render?.visible !== false;
  obj.visible = visible;
  if (Array.isArray(siblings)) {
    for (const s of siblings) {
      if (s && typeof s === "object" && "visible" in s) s.visible = visible;
    }
  }

  const rawOpacity = typeof render?.opacity === "number" && Number.isFinite(render.opacity) ? render.opacity : 1;
  const opacity = Math.max(0, Math.min(1, rawOpacity));
  applyOpacityRecursive(obj, obj.userData?.entityId ?? null, opacity);

  const rest = base ?? obj.userData?.base ?? null;
  if (rest && (render?.offset || obj.userData?._renderOffsetApplied)) {
    const composed = composeRenderOffset(rest, render?.offset ?? null, pivot ?? ZERO_POS);
    obj.position?.set?.(composed.pos[0], composed.pos[1], composed.pos[2]);
    obj.quaternion?.set?.(composed.q[0], composed.q[1], composed.q[2], composed.q[3]);
    obj.scale?.set?.(composed.scale[0], composed.scale[1], composed.scale[2]);
    if (obj.userData) obj.userData._renderOffsetApplied = Boolean(render?.offset);
  }
}

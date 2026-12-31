// VR panel quad colour: WebGPURenderer ignores material.toneMapped (tonemapping runs in a single output pass),
// so quads mark their pixels for render/ui-tonemap-bypass.js and apply a VR-only sRGB saturation/contrast grade
// (JS twin in quad-grade.js).
import * as THREE from 'three';
import { GRADE_DEFAULT, GRADE_RANGE, LUMA, loadGrade, clampTo, storeGrade } from './quad-grade.js';
import { markPanel } from '../render/ui-tonemap-bypass.js';
import { vec3, texture, uniform, sRGBTransferOETF, sRGBTransferEOTF, dot, mix, clamp } from 'three/tsl';

const uSat = uniform(1), uCon = uniform(1);
export function setGrade(g, persist = true) {
  const cur = loadGrade();
  const next = { saturation: clampTo(Number(g.saturation ?? cur.saturation), GRADE_RANGE.saturation, cur.saturation),
    contrast: clampTo(Number(g.contrast ?? cur.contrast), GRADE_RANGE.contrast, cur.contrast) };
  uSat.value = next.saturation; uCon.value = next.contrast;
  if (persist) storeGrade(next);
  return next;
}
export { GRADE_DEFAULT, GRADE_RANGE };
export const currentGrade = () => ({ saturation: uSat.value, contrast: uCon.value });
setGrade(loadGrade(), false);

/** Swap a textured quad's material (an HTMLMesh's, or a head-locked canvas plate's) for one whose output is the
 *  authored (graded) colour after the renderer's output pass. Blending and depth settings carry over. */
export function quadMaterial(mesh, _renderer) {
  const old = mesh.material, map = old.map;
  const m = new THREE.MeshBasicNodeMaterial({ map, transparent: old.transparent, alphaTest: old.alphaTest, side: old.side,
    depthTest: old.depthTest, depthWrite: old.depthWrite, fog: false });
  const t = texture(map);
  const s = sRGBTransferOETF(t.rgb);
  const y = dot(s, vec3(...LUMA));
  const graded = clamp(mix(vec3(y), s, uSat).sub(0.5).mul(uCon).add(0.5), 0, 1);
  const lin = sRGBTransferEOTF(graded);
  // the map stays the diffuse colour, so alphaTest still cuts the rounded corners from the texture's alpha
  markPanel(m, lin, t.a);
  m.toneMapped = false;   // honoured by the classic WebGLRenderer only; kept so the intent reads the same
  mesh.material = m; old.dispose();
  // HTMLMesh.dispose() disposes `material` from its closure (the old one) — keep ours from leaking
  const dispose = mesh.dispose; if (dispose) mesh.dispose = function () { m.dispose(); return dispose.call(this); };
  return m;
}

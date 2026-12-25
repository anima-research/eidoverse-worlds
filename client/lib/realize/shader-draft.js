import * as core from '../core.js';
import { report } from '../base.js';
import { serverNow } from '../server-clock.js';
import { compileShader, uniformValue } from '../../../shared/shader-lang.js';
import { emitShader } from '../render/shader-emit.js';
import { registerDraft } from '../../../shared/drafts.js';

export const SHADER = 'antra/shader';
export const isShaderKey = (k) => k === SHADER || String(k).startsWith(`${SHADER}:`);
registerDraft(SHADER, { title: 'Shader', summary: 'draw it with code: colour, glow, roughness, opacity and the surface\'s shape, per pixel (a draft this client reads)', category: 'Look',
  blank: { code: 'color = baseColor;' }, applies: (ent) => ent?.model != null || (ent?.mesh && typeof ent.mesh === 'object') });

// the world's clock in seconds, wrapped hourly so it stays exact in a 32-bit float: one uniform for every shader
let clock = null;
const time = () => (clock ??= core.TSL.uniform(0).onRenderUpdate(() => (serverNow() / 1000) % 3600));

const graphs = new Map();
function graphOf(code) {
  if (graphs.has(code)) return graphs.get(code);
  const r = compileShader(code); const g = r.ok ? r : null;
  if (graphs.size >= 128) graphs.delete(graphs.keys().next().value);
  graphs.set(code, g);
  return g;
}
const refusedCode = new Set();
export function refuseShaderCode(code) { if (typeof code === 'string') refusedCode.add(code); }
const read = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.code !== 'string' || refusedCode.has(v.code)) return null;   // keys: none — a shader's source, not a key code
  const graph = graphOf(v.code); if (!graph) return null;
  return { code: v.code, graph, params: v.params && typeof v.params === 'object' && !Array.isArray(v.params) ? v.params : null };
};
/** The shader a material slot wears: the slot's own over the thing's; null when it has none that compiles. */
export function shaderFor(bag, slot) { return (slot ? read(bag?.[`${SHADER}:${slot}`]) : null) ?? read(bag?.[SHADER]); }

// a model's materials are three's classic ones (the renderer makes their node twins itself); a shader needs the node
// class, so the copy is built the way the renderer builds its twin: the same class of material, every property carried over
const nodeClass = (m) => { const { THREE } = core; return m.isMeshPhysicalMaterial ? THREE.MeshPhysicalNodeMaterial : m.isMeshStandardMaterial ? THREE.MeshStandardNodeMaterial
  : m.isMeshBasicMaterial ? THREE.MeshBasicNodeMaterial : m.isMeshLambertMaterial ? THREE.MeshLambertNodeMaterial : m.isMeshPhongMaterial ? THREE.MeshPhongNodeMaterial : null; };
function nodeCopy(mat) {
  if (mat.isNodeMaterial) return mat.clone();
  const Cls = nodeClass(mat); if (!Cls) return null;
  const from = mat.clone(), c = new Cls();
  for (const k in from) if (k !== 'uuid' && k !== 'type' && k !== 'version') c[k] = from[k];
  return c;
}

// One set of nodes for everything that wears the same code: three names a program by its nodes' ids, so with nodes of its own every
// piece had the same shader built again (12-24, the Wake: 152 times over, 44 s). What differs is each piece's own numbers: they are
// on its material and read as it is drawn, in a shadow or depth pass from the material the pass stands in for.
const emitted = new WeakMap();
const numbersOf = ({ material, renderer }) => (material?.__params ? material : renderer?._currentSourceMaterial)?.__params;
function nodesOf(graph, mesh) {
  const { THREE, TSL } = core, has = (name) => !!mesh?.geometry?.attributes?.[name], key = `${has('uv')} ${has('color')}`;   // what shaderInputs asks of a geometry
  const made = emitted.get(graph) ?? emitted.set(graph, {}).get(graph); if (made[key]) return made[key];
  const { outputs: o, discard, uniforms } = emitShader({ TSL, THREE }, graph, time(), has);
  for (const [name, u] of uniforms) u.node.onObjectUpdate((frame) => numbersOf(frame)?.[name]);
  return made[key] = { ...o, color: o.color && TSL.vec4(o.color, TSL.materialColor.a), normal: o.normal && TSL.transformNormalToView(TSL.normalize(o.normal)), keep: discard?.not(), uniforms };
}
/** Give a material its numbers; a copy of it (a lightmapped one, a ghost) reads the same ones. Not enumerable: three's program key looks through the rest. */
const withNumbers = (m, params) => Object.defineProperties(m, { __params: { value: params }, clone: { value() { return withNumbers(Object.getPrototypeOf(this).clone.call(this), params); } } });

/** A copy of `mat` for `mesh`, drawn by the shader, or null if it can't be built (the caller keeps the plain copy). */
export function dressShader(mat, sh, mesh) {
  try {
    const { TSL } = core; if (!TSL) return null;
    const c = nodeCopy(mat); if (!c) return null;
    const o = nodesOf(sh.graph, mesh);
    const wrapped = !!mat.userData?.envWrapped;
    if (o.color || o.roughness || o.metalness) {
      if (wrapped) { c.colorNode = null; c.roughnessNode = null; c.metalnessNode = null; delete c.userData.envWrapped; }
      if (o.color) c.colorNode = o.color;
      if (o.roughness) c.roughnessNode = o.roughness;
      if (o.metalness) c.metalnessNode = o.metalness;
    }
    if (o.emissive) c.emissiveNode = o.emissive;
    if (o.opacity) c.opacityNode = o.opacity;
    if (o.position) c.positionNode = o.position;
    if (o.normal) c.normalNode = o.normal;
    if (o.keep) {
      c.maskNode = c.maskNode ? TSL.bool(c.maskNode).and(o.keep) : o.keep;
      if (wrapped) { c.maskShadowNode = null; delete c.userData.shadowFade; }
    }
    c.__uniforms = o.uniforms; c.__seeThrough = !!o.opacity;
    return withNumbers(c, {});
  } catch (e) { report?.('shader draft', e); return null; }
}
/** Write a dressed copy's numbers from the component's params and the thing's own. */
export function writeShaderUniforms(c, sh, thingParams) {
  if (!c?.__uniforms) return;
  for (const [name, u] of c.__uniforms) {
    const v = uniformValue({ name, type: u.type }, sh.params, thingParams);
    if (u.type === 'float') c.__params[name] = v[0]; else (c.__params[name] ??= u.node.value.clone()).fromArray(v);
  }
  if (c.__seeThrough) c.transparent = true;
}

import { defsRegistry } from '../defs.js';
import { makeBodyRuntime, defForBody } from './body-runtime-core.js';

const LOADERS = Object.freeze({
  'claude-robot-dof': async () => {
    const [mod, joints] = await Promise.all([
      import('./body-runtimes/claude-robot-dof.js'),
      import('./body-runtimes/claude-robot-joints.js'),
    ]);
    return { mod, joints: joints.default };
  },
});
const modules = new Map();

/** The avatar def the body at libPath belongs to ({ name, def }), or null. */
export async function bodyDefFor(libPath) {
  const reg = await defsRegistry().catch(() => null);
  return defForBody(reg?.avatars, libPath);
}

/** Cap a body's emissive strength (its def's `emissiveMax`): every material of the VRM, once per load. */
export function capEmissive(vrm, max) {
  if (typeof max !== 'number' || !vrm?.scene) return;
  vrm.scene.traverse((o) => {
    for (const m of [].concat(o.material ?? [])) {
      if (typeof m?.emissiveIntensity === 'number' && m.emissiveIntensity > max) m.emissiveIntensity = max;
    }
  });
}

/** Load the declared body runtime for `libPath`, or return `null` if its def declares none.
 *  Throws if a declared runtime fails to load so the body never loads without its joint limits. */
export async function bodyRuntimeFor(libPath, report, hit) {
  hit ??= await bodyDefFor(libPath);
  const rt = hit?.def?.runtime;
  if (!rt) return null;
  const load = LOADERS[rt.kind];
  if (!load) throw new Error(`body runtime kind is not built into this client: ${rt.kind}`);
  let p = modules.get(rt.kind);
  if (!p) {
    p = load();
    modules.set(rt.kind, p);
    p.catch(() => modules.delete(rt.kind));
  }
  let loaded;
  try { loaded = await p; }
  catch (e) { report?.(`body runtime ${rt.kind} failed to load`, e); throw e; }
  const skip = Array.isArray(rt.skip) ? [...rt.skip] : [];
  return makeBodyRuntime(rt.kind, loaded.mod, { joints: loaded.joints, report, skip });
}

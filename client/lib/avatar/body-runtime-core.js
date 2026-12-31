// Pure headless core for avatar body runtimes (shared/avatar-defs.js `runtime`).
// For 'claude-robot-dof', runs writeAll + keepArmPose after mixer.update (Three's PropertyMixer.apply skips unchanged
// held keys), then hardware DOF/crown limits before vrm.update. Any throwing step is reported once and skipped.

/** Write every active binding's current value, as PropertyMixer.apply would if the value had changed. */
export function writeAll(mixer) {
  const b = mixer?._bindings;
  if (!b) return;
  const n = mixer._nActiveBindings ?? 0, k = (mixer._accuIndex ?? 0) + 1;
  for (let i = 0; i < n; i++) b[i].binding.setValue(b[i].buffer, k * b[i].valueSize);
}

const INITED = new WeakSet();
const TAKEN = new WeakMap();

/** @param {string} kind @param {Record<string, any>} mod the imported module
 *  @param {{ joints?: any, report?: (msg: string, err?: unknown) => void, skip?: string[] }} [opts]
 *  @returns {{ kind: string, init(vrm: any): void, setLimp(vrm: any, on: boolean): void, dispose(vrm: any): void,
 *             afterMixer(vrm: any, mixer: any): void, beforeVrmUpdate(vrm: any, dt: number): void,
 *             stats: Record<string, number>, dead: Set<string> } | null} */
export function makeBodyRuntime(kind, mod, { joints = null, report = (m, e) => console.warn(m, e), skip = [] } = {}) {
  if (kind !== 'claude-robot-dof' || !mod) return null;
  const stats = {};
  const dead = new Set(skip);
  const hinges = joints?.hinges;
  const setLimpState = (vrm, on) => {
    const mgr = vrm?.nodeConstraintManager;
    const taken = TAKEN.get(vrm) ?? [];
    if (!mgr || !taken.length) return;
    for (const c of taken) {
      if (on) { if (mgr.addConstraint) mgr.addConstraint(c); else mgr.constraints.add(c); }
      else if (mgr.deleteConstraint) mgr.deleteConstraint(c);
      else mgr.constraints.delete(c);
    }
  };
  const step = (name, ...args) => {
    const fn = mod[name];
    if (dead.has(name) || typeof fn !== 'function') return;
    try { fn(...args); } catch (e) { dead.add(name); report(`body runtime: ${name} threw; skipped from now on`, e); }
  };
  return {
    kind, stats, dead,
    init(vrm) {
      if (!vrm) return;
      if (INITED.has(vrm)) { setLimpState(vrm, false); return; }
      INITED.add(vrm);
      step('initArmDOF', vrm, hinges);
      step('setupHandDOF', vrm, hinges);
      const mgr = vrm.nodeConstraintManager;
      const before = mgr ? [...mgr.constraints] : [];
      step('setupLegDOF', vrm);
      const after = new Set(mgr ? mgr.constraints : []);
      TAKEN.set(vrm, before.filter((c) => !after.has(c)));
      step('setupCrown', vrm);
    },
    /** Limp (avatar.setLimp): the sim owns the bones and this runtime stops, so the nodes it solves would be left
     *  where they were while the limbs flew (a thigh shell on a hip stage stays with the hips). The constraints it took
     *  are handed back for as long as the body is limp: three-vrm runs them inside vrm.update, which goes on while
     *  limp. Taken again when it stands. */
    setLimp(vrm, on) { setLimpState(vrm, on); },
    dispose(vrm) { setLimpState(vrm, false); step('disposeBodyRuntime', vrm); },
    afterMixer(vrm, mixer) {
      if (!dead.has('writeAll')) {
        try { writeAll(mixer); } catch (e) { dead.add('writeAll'); report('body runtime: writeAll threw; skipped from now on', e); }
      }
      step('keepArmPose', vrm);
    },
    beforeVrmUpdate(vrm, dt) {
      step('rehomeBody', vrm, stats);
      if (mod.LEG_JOINTS) step('applyHardwareDOF', vrm, mod.LEG_JOINTS, stats);
      step('applyLegClearance', vrm, stats, dt);
      step('applyArmDOF', vrm, stats, dt);
      step('applyHandDOF', vrm, stats);
      step('applyHeadExpression', vrm, dt);
      step('applyCrown', vrm, dt);
    },
  };
}

/** The avatar def a body's library path belongs to: one declaring that `vrm`, else the one named for the file. */
export function defForBody(avatars, libPath) {
  if (!avatars || typeof libPath !== 'string') return null;
  const path = libPath.split('?')[0];
  for (const [name, d] of Object.entries(avatars)) if (d?.vrm === path) return { name, def: d };
  const name = path.split('/').pop().replace(/\.(?:vrm|glb)$/, '');
  return avatars[name] ? { name, def: avatars[name] } : null;
}

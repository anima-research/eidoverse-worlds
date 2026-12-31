// Release per-object Three.js RenderObject state for dropped/retired model clones without touching shared proto assets.
// Three r186 retains uniform buffers, pipeline refs, and listeners until each object emits 'dispose' (Object3D.dispose()
// does not recurse). Stops at re-homed child entities, mesh parts, and gizmos. Pure (no imports) for headless tests.

// The keeper (assets.js) may take a model object instead: one parked clone per cached model keeps the pipelines only a
// drawn frame builds (three cannot build some of them ahead), as the leak did on main, bounded. Pure: assets sets it.
let keeper = null;
export function setKeeper(fn) { keeper = fn; }

/** Let go of `root`: parked by the keeper if it takes it, else discardNow. */
export function discardObject(root) {
  if (!root || keeper?.(root)) return;
  discardNow(root);
}
/** Dispatch three's object 'dispose' on `root` and its own descendants. */
export function discardNow(root) {
  if (!root) return;
  const visit = (o) => {
    if (o !== root && (o.userData?.entityId != null || o.userData?.meshPart || o.userData?.isGizmo)) return;
    o.dispatchEvent({ type: 'dispose' });
    for (const c of o.children) visit(c);
  };
  visit(root);
}

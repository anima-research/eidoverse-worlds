// shared/protocol/authority/lint.js — component-level lint warnings (e.g. `look-at` default `+Z` beside `-Z` camera/light).

const isDefaultForwardZ = (fwd) => {
  if (fwd === undefined || fwd === "z") return true;
  return Array.isArray(fwd) && fwd.length === 3 && Math.abs(fwd[0]) < 1e-6 && Math.abs(fwd[1]) < 1e-6 && Math.abs(fwd[2] - 1) < 1e-6;
};

/** Emit helpful lint warnings when `look-at` with default `forward: [0, 0, 1]` sits beside a `-Z` `camera`
 *  or a `spot`/`directional` `light`. */
export function lookAtLintWarnings(st, ids) {
  const out = [];
  for (const id of ids) {
    const c = st?.entities?.[id]?.c;
    if (!c) continue;
    const hasCamera = c.camera !== undefined;
    const hasDirOrSpotLight = c.light && typeof c.light === "object" && (c.light.kind === "spot" || c.light.kind === "directional");
    if (!hasCamera && !hasDirOrSpotLight) continue;
    for (const [comp, val] of Object.entries(c)) {
      if (comp !== "look-at" && !comp.startsWith("look-at:")) continue;
      if (!val || typeof val !== "object") continue;
      if (!isDefaultForwardZ(val.forward)) continue;
      const partner = hasCamera ? "camera" : `${c.light.kind} light`;
      out.push({
        id,
        kind: "look-at-forward",
        component: comp,
        why: `${id} pairs ${comp} (default forward [0, 0, 1], +Z) with a ${partner} (which points along -Z)`,
        fix: `set ${comp}.forward to [0, 0, -1] so the ${partner} points toward the target`,
      });
    }
  }
  return out;
}

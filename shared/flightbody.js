/** The wing chains, as the rig authors them: <side>_Wing_<row> then _1, _2 outward. Two rows per side, three deep. */
export const WING_RE = /^([LR])_Wing_(Upper|Lower)(?:_(\d+))?$/;

/**
 * @param {string[]} boneNames  every node name in the body (the renderer, client/lib/avatar/wings.js _findWings, moves
 *   any node whose name matches WING_RE, bone or not), in any order
 * @returns {{ canAnimateWings: boolean, chains: Record<string, string[]>, wingCount: number, notes: string[] }}
 *   canAnimateWings: the renderer finds at least one wing to move (and so to fold)
 */
export function inspectBody(boneNames) {
  const names = Array.isArray(boneNames) ? boneNames : [];
  const chains = /** @type {Record<string, string[]>} */ ({});
  for (const n of names) {
    const m = WING_RE.exec(n);
    if (!m) continue;
    const key = `${m[1]}_${m[2]}`;
    (chains[key] ??= []).push(n);
  }
  for (const k of Object.keys(chains)) {
    chains[k].sort((a, b) => depthOf(a) - depthOf(b));
  }
  const wingCount = Object.values(chains).reduce((n, c) => n + c.length, 0);

  const notes = [];
  const canAnimateWings = wingCount > 0;
  if (!canAnimateWings) notes.push('no [LR]_Wing_Upper / [LR]_Wing_Lower[_n] bones: wings will not animate');
  const depths = [...new Set(Object.values(chains).map(c => c.length))];
  if (depths.length > 1) notes.push(`wing chains have uneven depth (${depths.join('/')})`);

  return { canAnimateWings, chains, wingCount, notes };
}

/** Why a fold was released on a body: said the same way by the agent and the browser. It names the convention rather
 *  than claiming the body is wingless, since its wings may just be named otherwise. */
export const FOLD_RELEASED = 'folded-wing posture released — this body has no bones named L_Wing_Upper / L_Wing_Lower or R_Wing_Upper / R_Wing_Lower (then _1, _2 outward) for the fold to move';

function depthOf(name) {
  const m = WING_RE.exec(name);
  return m && m[3] ? Number(m[3]) : 0;
}

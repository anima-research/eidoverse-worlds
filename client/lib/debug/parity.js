import { state } from '../state.js';
import { entities, childrenOf, ancestorsOf } from '../world.js';
import { realizedAs } from '../realize/models.js';
import { childrenOf as scanChildren, ancestors as scanAncestors } from '../../../shared/hierarchy.js';


export function foldParity() {
  const fold = state.st;
  const out = { hydrated: state.hydrated, lastSeq: state.lastSeq,
    checked: 0, onlyFold: [], onlyScene: [], compDiffs: [], mountDiffs: [],
    identityDiffs: [], parentDiffs: [], mountPoseDiffs: [], edgeDiffs: [] };

  const sceneIds = new Set(entities.keys());
  const foldIds = new Set(Object.keys(fold.entities));
  for (const id of foldIds) if (!sceneIds.has(id)) out.onlyFold.push(id);
  for (const id of sceneIds) if (!foldIds.has(id)) out.onlyScene.push(id);

  for (const id of foldIds) {
    if (!sceneIds.has(id)) continue;
    out.checked++;
    const meta = realizedAs(id);
    if (meta) {
      const ent = fold.entities[id];
      const foldModel = typeof ent?.model === 'string' ? ent.model : null;
      if ((meta.model ?? null) !== foldModel) out.identityDiffs.push({ id, scene: { model: meta.model ?? null }, fold: { model: foldModel } });
    }
  }

  for (const id of foldIds) {
    if (!sceneIds.has(id)) continue;
    const rel = fold.entities[id].parent ?? null;
    const obj = entities.get(id);
    if (!obj) continue;
    const got = obj.userData?.mountedTo ?? null;
    const want = rel?.to ?? null;
    if (want !== got) { out.parentDiffs.push({ id, scene: got, fold: want }); continue; }
    if (rel && got) {
      if (typeof fold.entities[id]?.socket?.part !== 'string') {
        const off = rel.offset ?? fold.entities[id].pos ?? [0, 0, 0];
        const d = Math.hypot(obj.position.x - off[0], obj.position.y - off[1], obj.position.z - off[2]);
        if (d > 0.05) out.mountPoseDiffs.push({ id, expected: off, actual: obj.position.toArray(), d: +d.toFixed(3) });
      }
    }
  }

  for (const id of foldIds) {
    const kids = childrenOf(id), want = scanChildren(fold.entities, id);
    if (kids.join('\n') !== want.join('\n')) out.edgeDiffs.push({ id, index: kids, view: want });
    const up = ancestorsOf(id), wantUp = scanAncestors(fold.entities, id);
    if (up.join('\n') !== wantUp.join('\n')) out.edgeDiffs.push({ id, indexUp: up, viewUp: wantUp });
  }

  out.ok = !out.onlyFold.length && !out.onlyScene.length
    && !out.compDiffs.length && !out.mountDiffs.length && !out.identityDiffs.length
    && !out.parentDiffs.length && !out.mountPoseDiffs.length && !out.edgeDiffs.length;
  console.log(`[parity] ${out.ok ? '✓ fold and scene agree' : '✗ DRIFT'} — ` +
    `${out.checked} entities checked, +${out.onlyFold.length} fold-only, ` +
    `+${out.onlyScene.length} scene-only, ${out.compDiffs.length} comp diffs, ` +
    `${out.mountDiffs.length} mount diffs, ${out.identityDiffs.length} identity diffs, ` +
    `${out.parentDiffs.length} parent diffs, ${out.mountPoseDiffs.length} mount-pose diffs, ${out.edgeDiffs.length} edge diffs ` +
    `(seq ${out.lastSeq})`);
  return out;
}

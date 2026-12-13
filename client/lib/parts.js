/** Named mesh parts under `root`, in traversal order. */
export function namedParts(root) {
  const out = [];
  root?.traverse?.((c) => { if (c !== root && c.isMesh && c.name && c.material && !out.includes(c.name)) out.push(c.name); });
  return out;
}

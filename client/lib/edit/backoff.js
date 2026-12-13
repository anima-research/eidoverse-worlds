export function backoff(first = 2000, cap = 30000) {
  let next = first;
  return { next() { const w = next; next = Math.min(next * 2, cap); return w; }, reset() { next = first; } };
}

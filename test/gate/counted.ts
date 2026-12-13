// test/gate/counted.ts — counted work: what a call does to a big world, the same number on every host. A gate row judges
// these counts, not milliseconds (a wall time on a shared runner isn't repeatable; a ratio of two wall times is still wall time).
//   reads   an Object.keys/values/entries at least n long: one pass over the whole world
//   copies  an Object.assign from a source that large (fold.js cowState), or a JSON.stringify or structuredClone of one (a
//           deep copy): "that large" is n own keys, or an `entities` map of n
// A scan that replaces an index query reads the world whole, so `reads` sees it where a work meter (which only counts what
// calls spend()) stays flat; a copy made by a loop over Object.keys (fold.js cloneState) shows as a read. Not seen: for…in,
// Map iteration. A row keeps one generous wall-clock bound for a hang, and that bound is what covers those.
// The globals are wrapped only while `f` runs, and put back even on a throw.

export type Counted<T> = { r: T; ms: number; reads: number; copies: number; where: string[] };

export function counted<T>(n: number, f: () => T): Counted<T> {
  const O = { keys: Object.keys, values: Object.values, entries: Object.entries, assign: Object.assign };
  const J = JSON.stringify, SC = globalThis.structuredClone;
  const where: string[] = []; let reads = 0, copies = 0;
  const big = (x: any) => !!x && typeof x === "object" && (O.keys(x).length >= n || (!!x.entities && typeof x.entities === "object" && O.keys(x.entities).length >= n));
  // the caller's frame, `up` frames above this one (the stack's line 0 is "Error")
  const at = (up: number) => new Error().stack?.split("\n")[1 + up]?.trim().replace(/\(.*\//, "(") ?? "";
  const read = (k: "keys" | "values" | "entries") => function (o: any) { const r = (O[k] as any)(o); if (r.length >= n) { reads++; where.push(`read (${k}) ${at(2)}`); } return r; };
  const copy = (how: string, x: any) => { if (big(x)) { copies++; where.push(`copy (${how}) ${at(3)}`); } };
  try {
    Object.keys = read("keys"); Object.values = read("values") as any; Object.entries = read("entries") as any;
    Object.assign = function (t: any, ...src: any[]) { for (const x of src) copy("assign", x); return O.assign(t, ...src); } as any;
    JSON.stringify = function (x: any, ...rest: any[]) { copy("JSON.stringify", x); return (J as any)(x, ...rest); } as any;
    if (SC) globalThis.structuredClone = function (x: any, ...rest: any[]) { copy("structuredClone", x); return (SC as any)(x, ...rest); } as any;
    const t0 = performance.now(); const r = f();
    return { r, ms: performance.now() - t0, reads, copies, where };
  } finally { O.assign(Object, O); JSON.stringify = J; if (SC) globalThis.structuredClone = SC; }
}

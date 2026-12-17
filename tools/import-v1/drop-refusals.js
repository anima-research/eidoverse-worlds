// A current-dialect log without its refused requests (R 2026-12-16: "stop appending refusals"). Until then the authority
// appended each refused write as a request entry {argNames, refused: {code}}; it no longer does, and this drops the ones
// a log already holds. Every later entry moves down, so every reference to a seq is renumbered with it: an entry's
// `cause`, an undo's `undoes`, a redaction's targets and a sim checkpoint's `seq`. Then the caller re-seals the chain
// with the world's sequencer key (authority.js seal), as the v1 translation's writer does.
//
// It refuses (throws, naming the entry) where renumbering can't stay true:
//   - a governance entry that would move: its signatures cover its seq, and the keys that made them aren't the host's;
//   - a reference to a refused request (nothing should name one: it changed nothing).
// A request's `args` are left as they were sent (a record of the request, not a reference this log resolves).

/** Is this entry a refused request as the authority wrote them before 2026-12-16? */
export const isRefusedRequest = (e) => !!e && e.kind === "request" && !!e.body && typeof e.body === "object" && !Array.isArray(e.body)
  && !!e.body.refused && typeof e.body.refused === "object";

/** `entries` (a parsed log, genesis first) without its refused requests, every seq reference renumbered; null when
 *  there are none. Returns { entries, map, dropped }: `map[old]` is the new seq (undefined for a dropped one). Chain
 *  fields (head, sig) are removed: seal the result. */
export function dropRefusals(entries) {
  const map = []; const dropped = []; let n = 0;
  entries.forEach((e, i) => { if (i > 0 && isRefusedRequest(e)) { dropped.push(i); return; } map[i] = n++; });
  if (!dropped.length) return null;
  const to = (seq, where) => {
    if (!Number.isInteger(seq)) return seq;
    if (seq < 0 || seq >= entries.length) return seq;   // out of range already: the fold diagnoses it as it did
    if (map[seq] === undefined) throw new Error(`${where} names seq ${seq}, a refused request: nothing can name one`);
    return map[seq]; };
  const out = [];
  entries.forEach((e0, i) => {
    if (map[i] === undefined) return;
    const e = JSON.parse(JSON.stringify(e0)); delete e.head; delete e.sig;
    const at = `seq ${i}`;
    if (e.kind === "governance" && map[i] !== i) throw new Error(`${at} is a governance entry that would move to ${map[i]}: its signatures cover its seq, and this host can't make them again`);
    if (e.cause !== undefined) e.cause = to(e.cause, `${at}'s cause`);
    if (e.kind === "request" && e.body && typeof e.body === "object" && e.body.undoes !== undefined) e.body.undoes = to(e.body.undoes, `${at}'s undoes`);
    if (e.kind === "redaction" && Array.isArray(e.body?.values)) e.body.values = e.body.values.map((t) => (t && typeof t === "object" && !Array.isArray(t) && Number.isInteger(t.seq) ? { ...t, seq: to(t.seq, `${at}'s redaction target`) } : t));
    // a checkpoint is the world as of a seq: a refused request changed nothing, so one at it is the world as of the last
    // entry kept before it
    if (e.kind === "physics" && e.verb === "checkpoint" && Number.isInteger(e.body?.seq)) { let s = e.body.seq; while (s > 0 && s < entries.length && map[s] === undefined) s--; e.body.seq = to(s, `${at}'s checkpoint`); }
    out.push(e);
  });
  return { entries: out, map, dropped };
}

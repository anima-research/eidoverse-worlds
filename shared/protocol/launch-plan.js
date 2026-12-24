import { r3, noNeg0 } from "./round.js";
export function planVelocity(v, g, maxSpeed, verb) {
  const notes = []; let out = v;
  if (g && typeof g.throw === "number" && g.throw !== 1 && verb === "throw") { out = out.map((n) => n * g.throw); notes.push({ field: "v", sent: v, kept: out.map(r3), why: `×${g.throw} (its grabbable.throw)` }); }
  const sp = Math.hypot(...out);
  if (Number.isFinite(maxSpeed) && sp > maxSpeed) { const was = out; out = out.map((n) => n * maxSpeed / sp); notes.push({ field: "v", sent: was, kept: out.map(r3), why: `capped at ${maxSpeed} m/s` }); }
  return { v: out, notes };
}
// The launch entry's body as the engine folds it, from a release as a hand has it: p and q as let go, v shaped by
// planVelocity, w as sent; every number scrubbed of −0, since the log is I-JSON and a client's prediction must be the
// same bits a reader of the log folds (test/shared/phys-const-test.ts A). The authority adds yaw and handled; the client folds it as is.
export function planLaunch({ id, p, q, v, w }, g, maxSpeed, verb) {
  const plan = planVelocity(v, g, maxSpeed, verb);
  return { id, p: p.map(noNeg0), ...(q ? { q: q.map(noNeg0) } : {}), v: plan.v.map(noNeg0), ...(w ? { w: w.map(noNeg0) } : {}), notes: plan.notes };
}

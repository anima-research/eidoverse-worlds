// create's `at` as {pos, yaw | q, scale}: one checker for a plain create (writes.js createAt) and a create from a blueprint
// or a copy (blueprints.js buildCreateFrom), so each refusal names the part that is wrong the same way at both.
import { UP } from "./ctx.js";
import { refuse } from "./refuse.js";

const KEYS = ["pos", "yaw", "q", "scale"];
const nums = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
/** Refuses an object at whose parts are wrong (an unknown key, pos not [x, y, z], a yaw that isn't a number, yaw with q). */
export function checkAtObject(at, fix) {
  const keys = Object.keys(at);
  if (!keys.length) refuse("shape", `create's at {} names nothing: give pos, yaw, q or scale`, fix);
  const odd = keys.find((k) => !KEYS.includes(k));
  if (odd !== undefined) refuse("shape", `create's at: ${JSON.stringify(odd).slice(0, 40)} isn't one of pos, yaw, q, scale`, fix, { didYouMean: UP.guess(odd, KEYS) });
  if (at.pos !== undefined && !nums(at.pos, 3)) refuse("shape", `create's at: pos is three numbers [x, y, z]: got ${JSON.stringify(at.pos)?.slice(0, 60)}`, fix);
  if (at.yaw !== undefined && !Number.isFinite(at.yaw)) refuse("shape", `create's at: yaw is a number (radians): got ${JSON.stringify(at.yaw)?.slice(0, 40)}`, fix);
  if (at.yaw !== undefined && at.q !== undefined) refuse("shape", "create's at: yaw or q, not both", fix);
}

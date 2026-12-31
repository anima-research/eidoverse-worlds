// Live-drag preview gate shared by browser and server (docs/reference/WIRE.md `drag`).
// Only numeric/colour changes stream live; water shoreline rebuilds, grass past 2× planted capacity, and
// height-0 ground re-seating wait for the logged release.
import { baseOf } from "./protocol/component-spec.js";
import { schemaRefusal } from "./protocol/schema-check.js";
import { isComponent } from "./protocol/fold.js";
import { isObj } from "./protocol/is.js";
import { qNorm } from "./rot.js";

/** The most one sample holds, as JSON. A drag of more is seen only by whoever drags. */
export const SAMPLE_BYTES = 16384;
/** How often a drag is sent, and how often one held still is said again (a receiver drops a drag silent for CLAIM_MS). */
export const SAMPLE_MS = 66, REPEAT_MS = 500, CLAIM_MS = 1500;
/** How long a released value stays shown while the log's own is on its way. */
export const SETTLE_MS = 1000;

const WORLD = new Set(["sky", "environment", "terrain", "grass"]);

/** Is `now` the logged `was` with only numbers changed, added or dropped? What a drag can do; and nobody can be shown words or
 *  pictures, or a switch turned, by a message that leaves no trace in the log. */
function onlyNumbers(was, now) {
  if (typeof now === "number") return Number.isFinite(now) && (was == null || typeof was === "number" || (Array.isArray(was) && was.every((n) => typeof n === "number")));
  if (Array.isArray(now)) return (was == null || (Array.isArray(was) && was.length === now.length)) && now.every((v, i) => onlyNumbers(was?.[i], v));
  if (isObj(now)) {
    const had = (k) => (was != null && Object.hasOwn(was, k) ? was[k] : undefined);
    return (was == null || isObj(was)) && Object.keys(now).every((k) => k !== "__proto__" && onlyNumbers(had(k), now[k]))
      && Object.keys(was ?? {}).every((k) => Object.hasOwn(now, k) || allNumbers(was[k]));
  }
  return now === was;
}
/** Nothing but numbers all the way down: what a drag may drop. */
const allNumbers = (v) => typeof v === "number" || (Array.isArray(v) ? v.every(allNumbers) : isObj(v) && Object.keys(v).length > 0 && Object.values(v).every(allNumbers));
const vec = (a, ok) => Array.isArray(a) && a.length === 3 && a.every((n) => Number.isFinite(n) && ok(Math.abs(n)));
const poseOk = (t) => vec(t?.pos, (n) => n <= 1e5) && vec(t.scale, (n) => n >= 1e-4 && n <= 1000) && qNorm(t.q) !== null;

/** May {id, comp, value} be shown over `c`, the record the log holds of that thing? What a drag can change; whether this person may
 *  write it is the authority's to say (shared/protocol/authority.js wouldTake), and the server asks both. */
export function showable(c, { id, comp, value }) {
  if (!c || !isComponent(comp) || !isObj(value)) return false;
  if (id === "@world" ? !WORLD.has(comp) : baseOf(comp) === "script" || !Object.hasOwn(c, comp)) return false;   // a drag changes what is there: it adds no component
  return onlyNumbers(c[comp], value) && (comp === "transform" ? poseOk(value) : schemaRefusal(comp, value) === null);
}

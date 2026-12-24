import { dec } from "../names.js";
import { Refusal, refuse } from "../refusal.js";
import { CTX } from "./ctx.js";
import { actorSeen } from "../perceive.js";
/** Is `id` a thing the asker can't perceive (a reader without inspect: authority.js askerSees)? A missing id isn't. */
const unseen = (id) => !!CTX.seen && !CTX.seen(id) && Object.hasOwn(CTX.mintW?.state?.()?.entities ?? {}, id);
/** A thing's id as a reply's text names it: "something" when the asker can't perceive it. */
const idSaid = (id) => (unseen(String(id)) ? "something" : String(id));
/** A person, or a script acting (script:<id>), as text names them (perceive.js actorSeen). */
const said = (id) => { const s = String(id), a = CTX.seen ? actorSeen(s, CTX.seen) : s; return a !== s ? a : CTX.nameOf?.(s) ?? dec(s) ?? s; };
/** The one line a reader without inspect gets when a handler or a locked thing can't run: what stopped it is how the
 *  world is made. `real` (a lock: "locked") stays off the wire, for the authority's own record (body-verbs.js leave). */
const notRun = (id, action, real) => { const e = new Refusal("rights", `${id ? `${idSaid(id)}'s ` : ""}'${action}' can't run right now`, "what stops it is how the world is made, which takes inspect to read; a builder can see why");
  if (real && real !== "rights") Object.defineProperty(e, "real", { value: real }); return e; };
const cantRun = (...a) => { throw notRun(...a); };
export { Refusal, cantRun, idSaid, notRun, refuse, said, unseen };

import { dec } from "../names.js";
import { Refusal, refuse } from "../refusal.js";
import { CTX } from "./ctx.js";
import { WORLD_SCRIPT } from "../perceive.js";
/** Is `id` a thing the asker can't perceive (a reader without inspect: authority.js askerSees)? A missing id isn't. */
const unseen = (id) => !!CTX.seen && !CTX.seen(id) && Object.hasOwn(CTX.mintW?.state?.()?.entities ?? {}, id);
/** A thing's id as a reply's text names it: "something" when the asker can't perceive it (a hidden wall they walked into
 *  is there, but not what it is called), else the id. */
const idSaid = (id) => (unseen(String(id)) ? "something" : String(id));
/** Is `id` a thing whose script the asker can't perceive: one they can't perceive, there or deleted (a deleted trap's script
 *  stays @world's, as perceive.js actorSeen tells it on the wire). An id no thing ever had is a word, said as it is. */
const scriptUnseen = (id) => !!CTX.seen && id !== "@world" && !CTX.seen(id)
  && (Object.hasOwn(CTX.mintW?.state?.()?.entities ?? {}, id) || !!CTX.mintW?.everIds?.().has(id));
/** A person, or a script acting (script:<id>), as text names them; a script on a thing the asker can't perceive is
 *  @world's (perceive.js WORLD_SCRIPT). */
const said = (id) => { const s = String(id); if (s.startsWith("script:") && scriptUnseen(s.slice(7))) return WORLD_SCRIPT;
  return CTX.nameOf?.(s) ?? dec(s) ?? s; };
/** A handler that didn't run, to a reader without inspect: one line, whatever stopped it (a lock, a target's home, the
 *  rules for what it would write are how the world is made, which takes inspect to read). gate.js admit, use.js reset. */
/** `real`: the code that actually stopped it (a lock: "locked"), and `viaHandler`: a handler the request set off was
 *  refused. Both kept off the wire (not enumerable) for the authority's own records, which hold what is true, not what
 *  this reader was told (bodyverbs.js leave's return-held, authority.js logRefusal); perceive.js ownBody softens them
 *  where such a reader reads their own entry. */
const cantRun = (id, action, real, viaHandler = false) => { const e = new Refusal("rights", `${idSaid(id)}'s '${action}' can't run right now`, "what stops it is how the world is made, which takes inspect to read; a builder can see why");
  if (real && real !== "rights") Object.defineProperty(e, "real", { value: real });
  if (viaHandler) markHandler(e); throw e; };
/** A refusal met by a handler's write (gate.js admit), for every reader alike: the record says so. */
const markHandler = (e) => { if (!Object.hasOwn(e, "viaHandler")) Object.defineProperty(e, "viaHandler", { value: true }); return e; };
export { Refusal, cantRun, idSaid, markHandler, refuse, said, unseen };

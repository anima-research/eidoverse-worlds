import { dec } from "../names.js";
import { Refusal, refuse } from "../refusal.js";
import { CTX } from "./ctx.js";
import { WORLD_SCRIPT } from "../perceive.js";
/** Is `id` a thing the asker can't perceive (a reader without inspect: authority.js askerSees)? A missing id isn't. */
const unseen = (id) => !!CTX.seen && !CTX.seen(id) && Object.hasOwn(CTX.mintW?.state?.()?.entities ?? {}, id);
/** A thing's id as a reply's text names it: "something" when the asker can't perceive it (a hidden wall they walked into
 *  is there, but not what it is called), else the id. */
const idSaid = (id) => (unseen(String(id)) ? "something" : String(id));
/** A person, or a script acting (script:<id>), as text names them; a script on a thing the asker can't perceive is
 *  @world's (perceive.js WORLD_SCRIPT). */
const said = (id) => { const s = String(id); if (s.startsWith("script:") && unseen(s.slice(7))) return WORLD_SCRIPT;
  return CTX.nameOf?.(s) ?? dec(s) ?? s; };
export { Refusal, idSaid, refuse, said, unseen };

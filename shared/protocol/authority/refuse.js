import { dec } from "../names.js";
import { Refusal, refuse } from "../refusal.js";
import { CTX } from "./ctx.js";
const said = (id) => CTX.nameOf?.(String(id)) ?? dec(String(id)) ?? String(id);
export { Refusal, refuse, said };

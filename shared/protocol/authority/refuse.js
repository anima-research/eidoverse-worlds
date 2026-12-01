import { dec } from "../names.js";
import { CTX } from "./ctx.js";
class Refusal extends Error { constructor(code, reason, fix, extra = {}) { super(reason); Object.assign(this, { code, reason, fix, ...extra }); } }
const refuse = (code, reason, fix, extra) => { throw new Refusal(code, reason, fix, extra); };
const said = (id) => CTX.nameOf?.(String(id)) ?? dec(String(id)) ?? String(id);
export { Refusal, refuse, said };

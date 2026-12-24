// test/harness/lab-host.ts — openLive for the suites: the lab's hand-written models (./lab-models.js) as the catalogue, the
// sim's models left as the host's ({} unless a suite names them). The runtime's openLive knows no model it isn't handed.
import { openLive as hostOpen, type LiveOpts } from "../../server/live-host.ts";
import { LAB_CATALOGUE } from "./lab-models.js";
export * from "../../server/live-host.ts";
export const openLive = (dir: string, name: string, opts: LiveOpts = {}) => hostOpen(dir, name, { catalogue: LAB_CATALOGUE, ...opts });

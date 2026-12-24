import { shapeReady, shapeParams, requestGrid, groundArgs } from "../terrain-shape.js";

export const SIM_INPUTS = {
  heightmap: {
    module: "shared/terrain-shape.js",
    missing: (st) => { const t = groundArgs(st?.entities?.["@world"]?.c); const shape = t && typeof t === "object" ? shapeParams(t) : null;
      return shape?.heightmap && !shapeReady(shape) ? [shape.heightmap.grid] : []; },
    request: (ref) => requestGrid(ref),
  },
};

/** The outside inputs the sim would read from `st` that this machine doesn't hold yet, as [{kind, ref}] ([] when it can fold as written). */
export const simInputsMissing = (st) => Object.entries(SIM_INPUTS).flatMap(([kind, i]) => i.missing(st).map((ref) => ({ kind, ref })));
/** Ask for them (each kind fetches its own way, once at a time); what lands is seen by the next simInputsMissing. */
export const requestSimInputs = (miss) => { for (const { kind, ref } of miss) void SIM_INPUTS[kind].request(ref); };

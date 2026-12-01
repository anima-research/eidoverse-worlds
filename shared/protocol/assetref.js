import { isLegacyArgs, mapGrassArgs, presetStrokes } from "../flora_args.js";
import { FLORA_PRESETS } from "../flora-presets.js";
import { isObj } from "./is.js";


/** A grass value in its one stored spelling (and the note for what was rewritten). Throws on an unknown preset. */
export function grassAtWrite(v) {
  if (!isObj(v)) return { value: v, notes: [] };
  const notes = []; let out = v;
  if (isLegacyArgs(out)) { const m = mapGrassArgs(out); notes.push({ sent: "bladeHeight/spacing/perCell/colorTip/an int colour", kept: "the flora spelling", why: "the first protocol's makeGrass knobs, mapped once (flora_args mapGrassArgs)" });
    const LEG = new Set(["bladeHeight", "spacing", "perCell", "colorTip", "windSpeed", "lean", "fade", "fadeStart", "fadeEnd", "fadeColor", "backlight"]);
    out = { ...Object.fromEntries(Object.entries(out).filter(([k]) => !LEG.has(k) && !(k in m) && k !== "color")), ...m }; }
  if (out.preset != null && !(Array.isArray(out.strokes) && out.strokes.length)) presetStrokes(out, FLORA_PRESETS);
  return { value: out, notes };
}

/** What a write of `comp` stores: {value, notes}. Everything but grass is stored as written. */
export function atWrite(comp, value) {
  if (String(comp).split(":")[0] === "grass") return grassAtWrite(value);
  return { value, notes: [] };
}

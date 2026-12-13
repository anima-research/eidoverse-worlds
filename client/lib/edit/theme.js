export const EDIT = Object.freeze({
  bg0: '#161618',
  bg1: '#1e1e21',
  bg2: '#26262a',
  well: '#121214',
  line: '#2f2f35',
  hover: '#2c2c31',
  press: '#36363c',
  text: '#d8d8dc',
  dim: '#8e8e96',
  faint: '#5e5e66',
  accent: '#4d8ae0',
  accentBg: 'rgba(77,138,224,.18)',
  x: '#e06a62', y: '#82c45e', z: '#5f95e8',
  danger: '#e07a72',
  driven: '#c9a24a',
  drivenEdge: 'rgba(201,162,74,.45)',
  mine: '#b08ad8',
});

/** The CSS custom property a token is written to: accentBg → --e-accent-bg. */
export const cssVar = (k) => `--e-${k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}`;

/** The VR painter's floor: canvas px at 900 px/m. */
export const EDIT_VR = Object.freeze({
  rowH: 46,
  minHit: 34,
  minLine: 2,     // a 1-px line shimmers on a resampled quad
  minText: 17,
  pad: 12,
  labelFrac: 0.38, labelMin: 72, labelMax: 170, gutter: 8,
});

/** Pictographs in edit chrome strings → the icons.js glyph drawn in their place. A canvas emoji with
 *  no font glyph paints nothing, silently; the DOM wears the same glyphs so the surfaces agree. */
export const PICTO_ICON = Object.freeze({
  '🔒': 'lock', '🔓': 'lockOpen', '🛡': 'shield', '📜': 'scrollText', '🧍': 'personStanding',
  '🚪': 'doorOpen', '🪟': 'appWindow',
});
const PICTO_RE = /(\u{1F512}|\u{1F513}|\u{1F6E1}\u{FE0F}?|\u{1F4DC}|\u{1F9CD}|\u{1F6AA}|\u{1FA9F})/u;

/** Split text into runs: strings, and {icon} for a mapped pictograph. */
export function pictoRuns(s) {
  const out = [];
  for (const part of String(s ?? '').split(PICTO_RE)) {
    if (!part) continue;
    const icon = PICTO_ICON[part.replace('\u{FE0F}', '')];
    out.push(icon ? { icon } : part);
  }
  return out;
}
export const hasPicto = (s) => PICTO_RE.test(String(s ?? ''));

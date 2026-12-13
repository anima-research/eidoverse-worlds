const BRAND = Symbol('markup');
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Escape a value for HTML text or a double/single-quoted attribute. */
export const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
/** Wrap a string WE wrote (static markup, an svg from icons.js) as markup. Never call it on anything that came in. */
export const markup = (s) => Object.freeze({ [BRAND]: true, html: String(s ?? ''), toString() { return this.html; } });
const isMarkup = (v) => !!v && typeof v === 'object' && v[BRAND] === true;
/** Tagged template: the literal parts are markup, every ${value} is escaped unless it is itself markup. */
export function html(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += (isMarkup(vals[i]) ? vals[i].html : escapeHtml(vals[i])) + strings[i + 1];
  return markup(out);
}
/** Put a line into an element: markup as HTML, anything else as text. */
export function paint(node, content) {
  if (isMarkup(content)) node.innerHTML = content.html;
  else node.textContent = content == null ? '' : String(content);
}
/** A stable key for "is this the same line" comparisons (two html`` calls make two objects). */
export const lineKey = (content) => content == null ? null : isMarkup(content) ? `h:${content.html}` : `t:${content}`;

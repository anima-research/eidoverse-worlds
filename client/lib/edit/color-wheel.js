// colorwheel — any colour, as Unity's picker: a ring of hue, a square inside it for saturation (across) and brightness (up), then
// red, green and blue to type. All of it DOM and CSS, so it works in a headset's page panel too, where the browser's own does not.
const clamp01 = (x) => Math.min(1, Math.max(0, x));
/** 0xRRGGBB → [hue 0..1, saturation, value]. */
export function toHsv(c) {
  const r = (c >> 16 & 255) / 255, g = (c >> 8 & 255) / 255, b = (c & 255) / 255, v = Math.max(r, g, b), d = v - Math.min(r, g, b);
  const h = d === 0 ? 0 : v === r ? ((g - b) / d + 6) % 6 : v === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, v === 0 ? 0 : d / v, v];
}
/** [hue 0..1, saturation, value] → 0xRRGGBB. */
export function fromHsv([h, s, v]) {
  const f = (n) => { const k = (n + h * 6) % 6; return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255); };
  return f(5) << 16 | f(3) << 8 | f(1);
}
const RING = 0.82;   // the ring's inner edge, of its radius
/** The wheel for one colour. `pick(c, done)` hears every step of a drag (done false), its end (done true), and an Esc in it (done
 *  null, `c` the colour it began on). `onEscape`: key-hints.js. */
export function makeColorWheel(el, pick, onEscape) {
  const root = el('div', 'sp-wheel'), ring = el('div', 'sp-wheel-ring'), sq = el('div', 'sp-wheel-sq'), hueDot = el('div', 'sp-wheel-dot'), svDot = el('div', 'sp-wheel-dot');
  root.append(ring, sq, hueDot, svDot); root.tabIndex = 0;
  root.setAttribute('aria-label', 'colour wheel: the ring is the hue; arrow keys change saturation and brightness, with Shift the hue');
  let hsv = [0, 0, 1], off = false, held = null, from = null, unlisten = null;
  const half = 50 * RING * Math.SQRT1_2 * 0.96;   // half the square's side, % of the wheel
  const put = (d, x, y, c) => { d.style.left = `${x}%`; d.style.top = `${y}%`; d.style.background = `#${c.toString(16).padStart(6, '0')}`; };
  function paint() {
    const [h, s, v] = hsv, a = h * 2 * Math.PI, r = 50 * (1 + RING) / 2;
    sq.style.setProperty('--hue', `#${fromHsv([h, 1, 1]).toString(16).padStart(6, '0')}`);
    put(hueDot, 50 + Math.sin(a) * r, 50 - Math.cos(a) * r, fromHsv([h, 1, 1]));
    put(svDot, 50 - half + s * half * 2, 50 + half - v * half * 2, fromHsv(hsv));
  }
  function at(e) {
    const b = root.getBoundingClientRect(), x = (e.clientX - b.left) / b.width * 100 - 50, y = (e.clientY - b.top) / b.height * 100 - 50;
    held ??= Math.hypot(x, y) > 50 * RING ? 'hue' : 'sv';
    if (held === 'hue') hsv = [((Math.atan2(x, -y) / (2 * Math.PI)) + 1) % 1, hsv[1], hsv[2]];
    else hsv = [hsv[0], clamp01((x + half) / (half * 2)), clamp01((half - y) / (half * 2))];
    paint();
  }
  function cancel() { if (!held) return; held = null; unlisten(); hsv = from; paint(); pick(fromHsv(hsv), null); }
  root.onpointerdown = (e) => { if (off || e.button) return; e.preventDefault(); root.focus(); held = null; from = hsv; unlisten = onEscape(cancel); try { root.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ } at(e); pick(fromHsv(hsv), false); };
  root.onpointermove = (e) => { if (!held) return; at(e); pick(fromHsv(hsv), false); };
  root.onpointerup = () => { if (!held) return; held = null; unlisten(); pick(fromHsv(hsv), true); };
  root.onpointercancel = cancel;
  root.onkeydown = (e) => {   // keys: none — a focused wheel's own arrows (a slider's keys)
    const x = { ArrowLeft: -1, ArrowRight: 1 }[e.key] ?? 0, y = { ArrowDown: -1, ArrowUp: 1 }[e.key] ?? 0; if (off || !(x || y)) return;
    e.preventDefault(); e.stopPropagation();
    hsv = e.shiftKey ? [(hsv[0] + (x || y) / 72 + 1) % 1, hsv[1], hsv[2]] : [hsv[0], clamp01(hsv[1] + x * 0.02), clamp01(hsv[2] + y * 0.02)];
    paint(); pick(fromHsv(hsv), true);
  };
  return { root, busy: () => held !== null,
    /** Show colour `c`. Grey and black have no hue of their own: the ring stays where it was. */
    show(c, disabled = false) { off = disabled; root.classList.toggle('off', off); if (held || fromHsv(hsv) === c) { paint(); return; } const n = toHsv(c); hsv = [n[1] && n[2] ? n[0] : hsv[0], n[2] ? n[1] : hsv[1], n[2]]; paint(); } };
}

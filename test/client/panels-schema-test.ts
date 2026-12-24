// panels (client/lib/edit/field-panels.js): one schema, two renderers. renderDOM builds the desktop rows and wires each control to
// edit(k, payload); renderCanvas paints the VR quad and returns hit REGIONS carrying the same (action, payload);
// hitRegion turns a laser UV into one of them, snapping a slider to its step. The REAL module under happy-dom with a
// recording 2D context. `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/panels-schema-test.ts`
// The product lines that would silence each block:
//   hitRegion returning the unsnapped slider value   → "slider hit snaps to step" goes red
//   check region payload no longer !value            → "check region payload is the flipped value" goes red
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { tryUntil } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register();
(globalThis as any).Path2D ??= class Path2D { constructor(public d?: string) {} };   // the edit painter strokes icons

// a 2D context that records what was painted and accepts every property write
const paintLog: string[] = [];
const painted: string[] = [];
HTMLCanvasElement.prototype.getContext = function () {
  return new Proxy({}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : (...a: any[]) => {
      if (k === 'fillText') painted.push(String(a[0]));
      paintLog.push(`${String(k)}(${a.map((x) => typeof x === 'string' ? JSON.stringify(x) : x).join(',')})`);
    }),
    set: () => true,
  }) as any;
};

(globalThis as any).Option ??= function (text: string, value: string) { const o = document.createElement('option'); o.textContent = text; o.value = value; return o; };
const { renderDOM, renderCanvas, hitRegion, makeSchemaFrame, sharedRow, DIFFERS } = await import('../../client/lib/edit/field-panels.js');

const S = suite("panels-schema");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const edits: any[][] = [];
const edit = (...a: any[]) => { edits.push(a); };
// edit(k, value, field?, opts?): field = Godot's axis index, opts.live = a preview. Trailing empty args aren't asserted;
// a meaningful one (an axis, {live}) is
const last = () => { const a = [...(edits.at(-1) ?? [])]; while (a.length && a.at(-1) == null) a.pop(); return JSON.stringify(a); };
const FIELDS = [
  { t: 'info', label: 'world', value: 'garden' },
  { t: 'text', k: 'name', label: 'name', value: 'lamp', placeholder: 'a name' },
  { t: 'num', k: 'h', label: 'height', value: 1.5, step: 0.5, dp: 1, min: 0, max: 2 },
  { t: 'range', k: 'vol', label: 'volume', value: 0.25, min: 0, max: 1, step: 0.05, dp: 2, unit: '×' },
  { t: 'check', k: 'lit', label: 'lit', value: true },
  { t: 'check', k: 'dim', label: 'dim', value: false },
  { t: 'btn', k: 'del', label: 'remove', danger: true },
  { t: 'vec3', k: 'pos', label: 'pos', value: [1, 2, 3], step: 1, dp: 0 },
  { t: 'list', label: 'seats', rows: [{ id: 's1', label: 'bench', sub: 'north', active: true, actions: [{ k: 'sit', label: 'sit' }, { k: 'rm', label: 'x', danger: true }] }] },
];

console.log('PANELS — renderDOM: one row per field, each control wired to edit(k, payload)');
const body = document.createElement('div'); document.body.append(body);
renderDOM(body, FIELDS, edit);
const rows = [...body.children] as HTMLElement[];
check('nine rows, classed sp-f-<type>', rows.length === 9 && rows.every((r, i) => r.classList.contains(`sp-f-${FIELDS[i].t}`)), rows.map((r) => r.className).join('|'));
check('info shows the value as text', rows[0].querySelector('.sp-info')?.textContent === 'garden');
{ const inp = rows[1].querySelector('input.sp-text') as HTMLInputElement;
  check('text: an <input> with value + placeholder', inp?.value === 'lamp' && inp.placeholder === 'a name');
  inp.value = 'lantern'; inp.onchange!(new Event('change'));
  check('text change → edit("name", "lantern")', last() === '["name","lantern"]', last()); }
{ const num = rows[2].querySelector('input.sp-num') as HTMLInputElement, [minus, , plus] = [...rows[2].querySelectorAll('.sp-step > *')] as HTMLButtonElement[];
  check('number: stepper shows value at dp', num?.value === '1.5' && minus.className === 'sp-bump' && plus.className === 'sp-bump');
  plus.onclick!(new Event('click'));
  check('+ steps by step and clamps to max: edit("h", 2)', last() === '["h",2]', last());
  minus.onclick!(new Event('click'));
  // the stepper shows what it just set: + then − returns to the start, 1.5 (two clicks that should cancel must not move it)
  check('− steps down from the SHOWN value (+ then − cancel): edit("h", 1.5)', last() === '["h",1.5]', last());
  num.value = '-4'; num.onchange!(new Event('change'));
  // refused, never clamped (D4a): the row's min is the slider's; the editor refuses what the door would and says why, so
  // the stepper hands on what was typed
  check('a typed value is handed on as typed, not clamped to min: edit("h", -4)', last() === '["h",-4]', last());
  num.value = 'nope'; const n = edits.length; num.onchange!(new Event('change'));
  check('a non-number is ignored', edits.length === n); }
{ const sl = rows[3].querySelector('input.sp-range') as HTMLInputElement, out = rows[3].querySelector('input.sp-num') as HTMLInputElement;
  check('slider: type=range with min/max/step and a unit readout', sl?.type === 'range' && sl.min === '0' && sl.max === '1' && sl.step === '0.05' && out.value === '0.25' && rows[3].querySelector('.sp-unit')?.textContent === '×', `${sl?.type} ${sl?.min}..${sl?.max}/${sl?.step} "${out.value}"`);
  check('progress fill --p follows the value', sl.style.getPropertyValue('--p') === '25%', sl.style.getPropertyValue('--p'));
  sl.value = '0.6'; sl.oninput!(new Event('input'));
  check('slider drag PREVIEWS: edit("vol", 0.6, null, {live}) as a NUMBER, readout repainted', last() === '["vol",0.6,null,{"live":true}]' && out.value === '0.6', `${last()} "${out.value}"`);
  sl.onchange!(new Event('change'));
  check('slider release COMMITS once: edit("vol", 0.6)', last() === '["vol",0.6]', last());
  out.value = '3'; out.onchange!(new Event('change'));
  check('its number is typed too, past the bar\'s end: edit("vol", 3), the bar full', last() === '["vol",3]' && sl.value === '1' && sl.style.getPropertyValue('--p') === '100%', `${last()} ${sl.value}`); }
console.log('PANELS — a row that stands for several things (sharedRow), and what each widget does with one that differs (mixed)');
{ const r: any = { t: 'num', k: 'a', path: 'a', label: 'a', value: 2, unit: 'm', def: 2, step: 1, dp: 1, compact: true }, twin = (more = {}) => sharedRow(r, [{ ...r, ...more }]);
  check('another type, unit or conversion is another field, and a default they do not share is none', [{ t: 'range' }, { unit: 's' }, { deg: true }].every((x) => twin(x) === null) && sharedRow(r, [undefined]) === null
    && twin().def === 2 && twin({ def: 3 }).def === undefined && twin().mixed === false && twin({ value: 9 }).mixed === true);
  const at = (e: any, x: number, type: string) => e.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, button: 0, bubbles: true })), esc = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  const shown = (fields: any[]) => { const b = document.createElement('div'); document.body.append(b); renderDOM(b, fields, edit, { icons: true }); edits.length = 0; return [...b.children] as any[]; }, face = (x: any) => x.querySelector('.sp-num').value;
  const mixed = twin({ value: 9 });
  { const [a, b] = shown([mixed, { ...mixed, k: 'b' }]); for (const x of [a, b]) x.classList.add('chan-sel');
    const n = a.querySelector('.sp-num'); at(n, 0, 'pointerdown'); at(n, 50, 'pointermove'); const dragged = [face(a), face(b)]; esc();
    check('Esc in a drag of two channels that differ: both show — again', !dragged.includes('—') && face(a) === '—' && face(b) === '—', JSON.stringify([dragged, face(a), face(b)])); }
  { const [a] = shown([mixed]), n = a.querySelector('.sp-num'); at(n, 0, 'pointerdown'); at(n, 50, 'pointermove'); at(n, 0, 'pointermove'); at(n, 0, 'pointerup');
    check('a differing number dragged out and back to where the active one stands is written: every one is shown there', last() === '["a",2]', last()); }
  { const bar = { ...mixed, t: 'range', softMax: 10 }, [a] = shown([bar]), sl = a.querySelector('.sp-range'), slide = (v: string) => { sl.value = v; sl.oninput(new Event('input')); };
    sl.onpointerdown(); slide('5'); esc(); const back = face(a); sl.onpointerup(); sl.onpointerdown(); slide('5'); slide('2'); sl.onpointerup(); await tryUntil('the let-go slider answers', () => !/"live":true/.test(last()), { ms: 2000, step: 1 });
    check('…and so with a slider: Esc gives the — back, out and back is written', back === '—' && last() === '["a",2]', JSON.stringify([back, last()])); }
  { const [a] = shown([mixed]); check('↺ shows while they differ, though the active one stands at its default', a.querySelector('.sp-revert').hidden === false && shown([twin()])[0].querySelector('.sp-revert').hidden === true);
    const items = (x: any) => { x.oncontextmenu(new MouseEvent('contextmenu', { cancelable: true })); return [...document.querySelectorAll('.sp-ctx-item')].map((i) => i.textContent).join(); }, pick = { ...r, t: 'enum', unit: undefined, options: [{ v: 2, label: 'x' }, { v: 9, label: 'y' }] };
    const menu = items(shown([sharedRow(pick, [{ ...pick, value: 9 }])])[0]);
    check('…and its menu resets it, and has no value to copy (a choice that differs copied its placeholder)', /reset/.test(menu) && !/copy value/.test(menu) && /copy value/.test(items(shown([twin()])[0])), menu); }
}
{ const { barEnd, FACTS } = await import('../../client/lib/edit/widgets.js');
  check('R 12-23: a slider with a soft end stretches to what was typed (1000 in brightness: 0 to 1000), and one with a real limit never does',
    [[64, 20], [64, 64], [64, 70], [64, 1000], [64, 1001], [0.1, 0.3]].map((a) => barEnd(...a)).join() === '64,64,100,1000,2000,0.5' && FACTS.range({ softMax: 64, value: 1000 }).hi === 1000 && FACTS.range({ max: 180, value: 500 }).hi === 180 && Number.isFinite(barEnd(64, 1.5e308)));
  const { frame, set } = makeSchemaFrame('t-soft', {}), lamp = (value: number) => [{ t: 'range', k: 'b', label: 'brightness', value, min: 0, softMax: 64, step: 1, dp: 0 }];
  const end = () => (frame.body.querySelector('input.sp-range') as HTMLInputElement).max; set(lamp(5000), edit, 'lamp a'); const a = end(); set(lamp(300), edit, 'lamp a'); const still = end(); set(lamp(3), edit, 'lamp b'); const lampEnd = end();
  const sun = [{ ...lamp(3)[0], softMax: 8, step: 0.1, dp: 1 }]; set(sun, edit, 'sun'); const bar = frame.body.querySelector('input.sp-range') as HTMLInputElement;
  check('…it stays stretched for the same thing, and another picked gets a bar of its own: its end, and its step', a === '5000' && still === '5000' && lampEnd === '64' && bar.max === '8' && bar.step === '0.1', [a, still, lampEnd, bar.max, bar.step].join()); }
{ const on = rows[4].querySelector('input[type=checkbox]') as HTMLInputElement, off = rows[5].querySelector('input[type=checkbox]') as HTMLInputElement;
  check('check: checkbox reflects value', on?.checked === true && off?.checked === false);
  on.checked = false; on.onchange!(new Event('change'));
  check('unticking → edit("lit", false)', last() === '["lit",false]', last());
  off.checked = true; off.onchange!(new Event('change'));
  check('ticking → edit("dim", true)', last() === '["dim",true]', last()); }
{ const b = rows[6].querySelector('button.sp-btn') as HTMLButtonElement;
  check('button: label is the button, danger classed, no separate label', b?.textContent === 'remove' && b.classList.contains('danger') && !rows[6].querySelector('.sp-label'));
  b.onclick!(new Event('click'));
  check('click → edit("del") with no payload', last() === '["del"]', last()); }
{ const steps = [...rows[7].querySelectorAll('.sp-step')];
  check('vec3: three steppers', steps.length === 3);
  (steps[1].lastElementChild as HTMLButtonElement).onclick!(new Event('click'));
  check('bumping y → edit("pos", [1,3,3], 1) — the axis rides along for multi-select', last() === '["pos",[1,3,3],1]', last()); }
{ const item = rows[8].querySelector('.sp-item') as HTMLElement;
  check('list: row is active, label + sub', item?.classList.contains('active') && item.querySelector('.sp-item-label')?.textContent === 'bench' && item.querySelector('.sp-item-sub')?.textContent === 'north');
  (item.querySelector('.sp-item-main') as HTMLElement).onclick!(new Event('click'));
  check('row click → edit("row", "s1")', last() === '["row","s1"]', last());
  const [sit, rm] = [...item.querySelectorAll('button.sp-mini')] as HTMLButtonElement[];
  rm.onclick!(Object.assign(new Event('click'), { stopPropagation() {} }));
  check('row action → edit("rm", "s1"), danger classed', last() === '["rm","s1"]' && rm.classList.contains('danger') && sit.textContent === 'sit', last());
  renderDOM(body, [{ t: 'list', label: 'x', rows: [], empty: 'no seats' }], edit);
  check('an empty list shows its empty text', body.querySelector('.sp-empty')?.textContent === 'no seats'); }

console.log('PANELS — makeSchemaFrame holds a refresh while an input is focused');
{ const { frame, set } = makeSchemaFrame('t', {});
  set([{ t: 'text', k: 'a', label: 'a', value: 'one' }], edit);
  const scroll = frame.body.querySelector('.schema-scroll')!;
  const inp = scroll.querySelector('input') as HTMLInputElement; inp.focus();
  set([{ t: 'text', k: 'a', label: 'a', value: 'two' }], edit);
  check('focused: the old input survives (caret kept)', scroll.querySelector('input') === inp && inp.value === 'one');
  inp.blur();   // the queued state paints a tick after the blur (edit/field-panels.js holdUntilBlur), so the focus move lands first
  check('blur: the queued state paints', await tryUntil('the queued state paints', () => (scroll.querySelector('input') as HTMLInputElement)?.value === 'two', { ms: 2000, step: 5 })); }

console.log('PANELS — renderCanvas: regions carry the same action/payload');
const cv = document.createElement('canvas');
const W = 512, ROW = 44, PAD = 12;
const regions = renderCanvas(cv, FIELDS, { width: W, rowH: ROW, pad: PAD, title: 'lamp' });
const rowsPainted = FIELDS.length + 1;  // + one list row
check('canvas sized to header + rows + padding', cv.width === W && cv.height === 30 + rowsPainted * ROW + PAD * 2, `${cv.width}×${cv.height}`);
check('title painted upper-cased', paintLog.some((l) => l.startsWith('fillText("LAMP"')));
const byAction = (a: string) => regions.filter((r: any) => r.action === a);
check('info/text paint but claim no region', byAction('name').length === 0 && !regions.some((r: any) => r.action === undefined));
check('btn: one region, action "del", no payload', byAction('del').length === 1 && !('payload' in byAction('del')[0]));
check('check region payload is the flipped value: lit(true)→false, dim(false)→true', byAction('lit')[0]?.payload === false && byAction('dim')[0]?.payload === true, JSON.stringify([byAction('lit')[0]?.payload, byAction('dim')[0]?.payload]));
check('check region is a square inside its row', (() => { const r = byAction('lit')[0]; return r && r.w === r.h && r.w === ROW - 16; })());
check('num: two bump regions with ±step, axis null', byAction('h').length === 2 && byAction('h').map((r: any) => r.payload.delta).join() === '-0.5,0.5' && byAction('h').every((r: any) => r.payload.axis === null));
check('vec3: six bumps, axes 0,0,1,1,2,2', byAction('pos').length === 6 && byAction('pos').map((r: any) => r.payload.axis).join() === '0,0,1,1,2,2');
check('list: row region + one region per action, payload = row id', byAction('row')[0]?.payload === 's1' && byAction('sit')[0]?.payload === 's1' && byAction('rm')[0]?.payload === 's1');
const slider = byAction('vol')[0];
check('range: ONE track region carrying {lo,hi,st}', byAction('vol').length === 1 && JSON.stringify(slider.slider) === '{"lo":0,"hi":1,"st":0.05}', JSON.stringify(slider?.slider));
check('rows stack: every region lies inside the canvas', regions.every((r: any) => r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= cv.height));

// every field type is ONE entry in widgets.js's WIDGETS table, read by the desktop and both quads: one row per entry
console.log('PANELS — every WIDGETS entry draws on every surface: the desktop, the legacy quad, the edit quad');
{
  const { WIDGETS } = await import('../../client/lib/edit/widgets.js');
  // a sample per type, and the action(s) its quad target dispatches ([]: painted, takes no hit)
  const SAMPLE: Record<string, [any, string[]]> = {
    info: [{ t: 'info', k: 'i', label: 'i', value: 'info-value' }, []], log: [{ t: 'log', k: 'lg', lines: ['log-line-a'] }, []],
    num: [{ t: 'num', k: 'n', label: 'n', value: 37 }, ['n']], range: [{ t: 'range', k: 'rg', label: 'r', value: 0.5 }, ['rg']],
    vec3: [{ t: 'vec3', k: 'v3', label: 'v', value: [1, 2, 3] }, ['v3']],
    enum: [{ t: 'enum', k: 'en', label: 'e', value: 'a', options: [{ v: 'a', label: 'a' }, { v: 'b', label: 'b' }] }, ['en']],
    color: [{ t: 'color', k: 'co', label: 'c', value: 0xff0000 }, ['co']], check: [{ t: 'check', k: 'ck', label: 'c', value: true }, ['ck']],
    text: [{ t: 'text', k: 'tx', label: 't', value: 'text-value' }, []], json: [{ t: 'json', k: 'js', label: 'j', value: '{}' }, []],
    ref: [{ t: 'ref', k: 'rf', label: 'r', value: 'id1' }, ['rf']], btn: [{ t: 'btn', k: 'bt', label: 'b' }, ['bt']],
    pop: [{ t: 'pop', k: 'pp', label: 'pop-label', items: [] }, []], tiles: [{ t: 'tiles', k: 'tl', value: 'a', options: [{ v: 'a', label: 'a' }] }, ['tl']],
    group: [{ t: 'group', k: 'gp', label: 'g', open: true }, ['fold']],
    list: [{ t: 'list', k: 'ls', label: 'l', rows: [{ id: 'r1', label: 'r', actions: [{ k: 'la', label: 'a' }] }] }, ['la']],
    tree: [{ t: 'tree', k: 'tr', rows: [{ id: 't1', label: 't', depth: 0, kids: 1, locked: false }] }, ['open', 'lock']],
  };
  const types = Object.keys(WIDGETS), missing = types.filter((t) => !SAMPLE[t]), stale = Object.keys(SAMPLE).filter((t) => !(t in WIDGETS));
  check(`every one of the ${types.length} WIDGETS entries has a sample row here, and no row names a type that's gone`, missing.length === 0 && stale.length === 0, `missing ${missing} stale ${stale}`);
  const ALL = types.filter((t) => SAMPLE[t]).map((t) => SAMPLE[t]![0]);
  const b2 = document.createElement('div'); document.body.append(b2);
  renderDOM(b2, ALL, edit);
  const CHROME = new Set(['sp-label', 'sp-ctxbtn', 'sp-revert']);
  const bare = ALL.filter((f, i) => ![...(b2.children[i]?.children ?? [])].some((c: any) => ![...c.classList].some((x) => CHROME.has(x))));
  check(`DOM: every one of the ${ALL.length} field types builds a control in its row`, bare.length === 0, bare.map((f) => f.t).join(','));
  const hasText = (want: string) => paintLog.some((l) => { const m = /^fillText\(("(?:[^"\\]|\\.)*")/.exec(l); return !!m && JSON.parse(m[1]).includes(want); });
  for (const theme of [null, 'edit']) {
    const opts = { width: W, rowH: ROW, pad: PAD, ...(theme ? { theme } : {}) };
    const R = renderCanvas(document.createElement('canvas'), ALL, opts);
    const issues = types.flatMap((t) => {
      const entry = SAMPLE[t]; if (!entry) return [];
      const [field, actions] = entry;
      const bad = actions.filter((a) => !R.some((r: any) => r.action === a)).map((a) => `${t}:target:${a}`);
      // a row's scalar value (color paints a swatch) or, with no target, its first line / label must paint
      const want = t !== 'color' && ['string', 'number'].includes(typeof field.value) ? String(field.value)
        : !actions.length ? (field.lines?.[0] ?? field.label ?? null) : null;
      if (want != null) {
        paintLog.length = 0; renderCanvas(document.createElement('canvas'), [field], opts);
        if (!hasText(want)) bad.push(`${t}:text:${want}`);
      }
      return bad;
    });
    check(`${theme ?? 'legacy'} quad: every WIDGETS entry paints its target, value or words`, issues.length === 0, issues.join(','));
  }
}

console.log('PANELS — hitRegion: UV → region; a slider hit is its snapped value');
const uvAt = (r: any, fx = 0.5, fy = 0.5) => [(r.x + r.w * fx) / cv.width, (r.y + r.h * fy) / cv.height];
{ const [u, v] = uvAt(byAction('del')[0]);
  check('a UV inside the button resolves to it', hitRegion(regions, cv, u, v)?.action === 'del'); }
check('a UV in the padding resolves to null', hitRegion(regions, cv, 0.5, 0.001) === null);
{ const [u, v] = uvAt(byAction('dim')[0]);
  check('a check hit hands back the flipped payload', hitRegion(regions, cv, u, v)?.payload === true); }
// the track proper is the region inset 6px each side, frac measured along it; the inset is DERIVED from the emitted
// geometry (value column at width * 0.34), so a mutation can't move with the test
const VX = W * 0.34;                       // the product's own value-column origin
const INSET = VX - slider.x;               // what renderCanvas actually inset by
check('the slider region is inset by exactly 6px each side (derived from the emitted region, not restated)', INSET === 6, `derived inset=${INSET} (x=${slider.x}, vx=${VX})`);
const trackU = (frac: number) => (slider.x + INSET + frac * (slider.w - INSET * 2)) / cv.width;
const vMid = (slider.y + slider.h / 2) / cv.height;
check('slider hit snaps to step: frac 0.333 → 0.35 (not 0.333)', hitRegion(regions, cv, trackU(0.333), vMid)?.payload === 0.35, String(hitRegion(regions, cv, trackU(0.333), vMid)?.payload));
check('slider hit: frac 0.5 → 0.5', hitRegion(regions, cv, trackU(0.5), vMid)?.payload === 0.5);
check('slider hit: frac 0.9 → 0.9', hitRegion(regions, cv, trackU(0.9), vMid)?.payload === 0.9, String(hitRegion(regions, cv, trackU(0.9), vMid)?.payload));
check('left edge (in the 6px inset) → lo', hitRegion(regions, cv, (slider.x + 1) / cv.width, vMid)?.payload === 0);
check('right edge (in the 6px inset) → hi', hitRegion(regions, cv, (slider.x + slider.w - 1) / cv.width, vMid)?.payload === 1);
{ const r2 = renderCanvas(cv, [{ t: 'range', k: 'deg', label: 'turn', value: 90, min: -180, max: 180, step: 15 }], {});
  const s = r2[0];
  check('a wide range with a coarse step: frac 0.6 → 36 snaps to 30, never 36', hitRegion(r2, cv, (s.x + 6 + 0.6 * (s.w - 12)) / cv.width, (s.y + s.h / 2) / cv.height)?.payload === 30, String(hitRegion(r2, cv, (s.x + 6 + 0.6 * (s.w - 12)) / cv.width, (s.y + s.h / 2) / cv.height)?.payload));
  check('no region past the track', s.x + s.w <= cv.width);
  paintLog.length = 0; renderCanvas(cv, [{ t: 'range', k: 'deg', label: 'turn', value: 500, min: -180, max: 180, step: 15 }], {});
  const txt = paintLog.filter((l) => l.startsWith('fillText('));
  check('value clamps into [min,max] before painting (500 paints as 180)', txt.some((l) => l.startsWith('fillText("180')) && !txt.some((l) => l.startsWith('fillText("500')), txt); }


console.log('PANELS — a region OWNS its outer boundary (the laser lands on those pixels)');
{ const b = byAction('del')[0];
  const at = (x: number, y: number) => hitRegion(regions, cv, x / cv.width, y / cv.height);
  check('the left/top edge pixel is INSIDE the region', at(b.x, b.y)?.action === 'del', String(at(b.x, b.y)?.action));
  check('the right/bottom edge pixel is INSIDE the region', at(b.x + b.w, b.y + b.h)?.action === 'del', String(at(b.x + b.w, b.y + b.h)?.action));
  check('one pixel past the right edge is NOT', at(b.x + b.w + 1, b.y + b.h / 2)?.action !== 'del');
  check('one pixel above the top edge is NOT', at(b.x + b.w / 2, b.y - 1)?.action !== 'del'); }

// ---- editquad (folded from editquad-test.ts): tree padlock regions & trimmed range faces
{
  const qRows = [{ id: 'high', label: 'high', locked: true, lockable: false }, { id: 'mine', label: 'mine', locked: true }, { id: 'free', label: 'free', locked: false }];
  for (const theme of ['edit', null]) {
    const qRegions: any[] = renderCanvas(document.createElement('canvas'), [{ t: 'tree', k: 'sel', rows: qRows }], { theme }) ?? [];
    const locks = qRegions.filter((r) => r.action === 'lock').map((r) => r.payload);
    check(`a9 ${theme ?? 'legacy'} quad: a lock region for the rows this viewer may lock or lift, none for one locked above their rank`,
      locks.length === 2 && locks.includes('mine') && locks.includes('free') && !locks.includes('high'), JSON.stringify(locks));
  }
  for (const theme of ['edit', null]) {
    painted.length = 0;
    renderCanvas(document.createElement('canvas'), [{ t: 'range', k: 'mix', label: 'mix', value: 0.3, unit: '×' }], { theme });
    check(`${theme ?? 'legacy'} quad: a range's value is faced trimmed (0.3×, as the desktop row shows it), not 0.30×`, painted.includes('0.3×') && !painted.includes('0.30×'), JSON.stringify(painted));
  }
}

S.done();

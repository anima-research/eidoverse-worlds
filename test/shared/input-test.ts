import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  createPadInput, stick, standardPad, actions, moving, neutralLatch, MOVE_MIN, BINDINGS, commandIs, gestureOf, keyLabel, fillKeys,
} from '../../shared/input.js';

const pad = { index: 0, id: 'Xbox', connected: true, mapping: 'standard',
  axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false })) };
assert.deepEqual(stick(0.1, -0.1), [0, 0]);
assert.deepEqual(stick(NaN, Infinity), [0, 0]);
assert(Math.abs(Math.hypot(...stick(1, 1)) - 1) < 1e-9);
assert(Math.abs(stick(0.59, 0)[0] - 0.5) < 1e-9);
assert.equal(standardPad({ ...pad, mapping: '' }).moveX, 0);
const input = createPadInput();
pad.buttons[2].pressed = true;
assert.equal(input.sample([null, pad]).edges.use, false, 'discovery must not activate held use');
pad.buttons[2].pressed = false; input.sample([pad]);
pad.buttons[2].pressed = true;
assert.equal(input.sample([pad]).edges.use, true);
for (let i = 0; i < 120; i++) assert.equal(input.sample([pad]).edges.use, false);
input.sample([pad], false);
assert.equal(input.sample([pad]).use, false, 'return from modal requires neutral');
pad.buttons[2].pressed = false; input.sample([pad]);
pad.axes = [1, -1, 0.5, -0.5];
let value = input.sample([pad]);
assert(value.moveX > 0 && value.moveZ < 0 && value.lookX > 0 && value.lookY < 0);
assert.equal(input.sample([]).moveX, 0);
assert.equal(input.sample([pad]).moveX, 0, 'reconnect requires neutral sticks');
pad.axes.fill(0); input.sample([pad]);
pad.buttons[0].pressed = true; pad.buttons[1].pressed = true;
value = input.sample([pad]); assert(value.edges.jump && value.edges.cancel);
input.clear(); assert.equal(input.sample([pad]).jump, false);
pad.buttons.forEach(b => b.pressed = false);
const neutral = standardPad(pad);
const keyboard = actions(new Set(['KeyW', 'KeyD', 'Space']), { moveX: 0, moveZ: 0 }, neutral);
assert(Math.abs(Math.hypot(keyboard.moveX, keyboard.moveZ) - 1) < 1e-9);
assert(keyboard.jump && keyboard.moveZ < 0);
assert.equal(actions(new Set(), { moveX: 0.5, moveZ: 0 }, neutral).moveX, 0.5);
assert.equal(actions(new Set(['KeyW']), { moveX: 0, moveZ: 0 }, { ...neutral, moveX: 0.05, moveZ: 0.05 }).moveZ, -1, 'a resting pad inside noise never overrides a held key');

const scratch: any = { moveX: 9, moveZ: 9, jump: true, run: true, creep: true };
assert.equal(actions(new Set(['KeyW']), { moveX: 0, moveZ: 0 }, neutral, undefined, scratch), scratch, 'out-parameter is returned');
assert.equal(scratch.moveZ, -1);
assert.equal(scratch.jump, false, 'every field is overwritten');
assert.equal(scratch.run, false); assert.equal(scratch.creep, false);
actions(new Set(['KeyS']), { moveX: 0, moveZ: 0 }, neutral, undefined, scratch);
assert.equal(scratch.moveZ, 1, 'scratch is overwritten, not merged');
const a = actions(new Set(), { moveX: 0, moveZ: 0 }, neutral);
const b = actions(new Set(), { moveX: 0, moveZ: 0 }, neutral);
assert.notEqual(a, b, 'omitting scratch returns a fresh object');
input.clear(); input.sample([pad]);
const second = { ...pad, index: 1, id: 'PlayStation', axes: [1, 0, 0, 0] };
assert.equal(input.sample([second, pad]).moveX, 0, 'retain selected pad despite list order');
assert.equal(input.sample([second]).moveX, 0, 'replacement must return to neutral');
second.axes[0] = 0; input.sample([second]);
second.axes[0] = 1; assert.equal(input.sample([second]).moveX, 1);

assert.equal(MOVE_MIN, 0.08);
const drift = stick(0.19, 0)[0];
assert(drift > 0 && drift < MOVE_MIN);
assert.equal(moving({ moveX: drift, moveZ: 0 }), false, 'stick drift is not walking');
assert.equal(moving({ moveX: 0, moveZ: -0.5 }), true);
assert.equal(moving(undefined as any), false);

const latch = neutralLatch();
for (let i = 0; i < 5; i++) assert.equal(latch.edge(true), false, 'input held through disarm is not a press');
assert.equal(latch.edge(false), false, 'neutral frame only re-arms');
assert.equal(latch.edge(true), true);
assert.equal(latch.edge(true), true);
latch.disarm();
assert.equal(latch.edge(true), false, 'second disarm needs another neutral frame');

// ---- #481: one action state. The keyboard map is the one every mode had before (same keys, same things) ----
const pressed = (code: string) => {
  const a: any = actions(new Set([code]));
  return Object.keys(a).filter(k => a[k] === true).sort().join(' ');
};
const OLD_KEYBOARD: Record<string, string> = {   // written out, not read from BINDINGS: changing a binding must be a decision
  Space: 'jump rise', ShiftLeft: 'camFast run', ShiftRight: 'run', AltLeft: 'camFine creep', AltRight: 'creep',
  KeyC: 'dive', ControlLeft: 'dive', ControlRight: 'dive', KeyX: 'leave rehearseDown', KeyR: 'rehearseRecover',
  KeyE: 'camUp', KeyQ: 'camDown', BracketLeft: 'zoomIn', BracketRight: 'zoomOut', KeyF: '', KeyZ: '',
};
for (const [code, want] of Object.entries(OLD_KEYBOARD)) assert.equal(pressed(code), want, `${code} is ${want || 'no held action'}`);
const wd: any = actions(new Set(['KeyW', 'KeyD']));
assert.deepEqual([wd.axisX, wd.axisZ], [1, -1], 'per-axis (helm, seat, flight, photo): W+D is full throttle AND full steer');
assert(Math.abs(wd.moveX - Math.SQRT1_2) < 1e-9 && Math.abs(wd.moveZ + Math.SQRT1_2) < 1e-9, 'the walk vector stays normalized');
assert.deepEqual([actions(new Set(['ArrowLeft'])).axisX, actions(new Set(['ArrowDown'])).axisZ], [-1, 1]);
const up: any = actions(new Set(), { moveX: 0, moveZ: 0, rise: true, dive: false });
assert(up.jump && up.rise && !up.dive, 'the touch ⤒ button is jump and rise, as Space is');
assert.equal((actions(new Set(), { moveX: 0, moveZ: 0, rise: false, dive: true }) as any).dive, true, 'the touch ⤓ button dives');
const padA: any = actions(new Set(), undefined, { ...neutral, jump: true });
assert(padA.jump && padA.rise, 'pad A rises in water, as it jumps on land');
assert.equal((actions(new Set(), undefined, { ...neutral, cancel: true }) as any).leave, true, 'pad B / ○ held is the held leave');
const xr = { active: true, fwd: 0.9, strafe: 0, jump: true };
const vr: any = actions(new Set(['KeyS']), undefined, neutral, xr);
assert(vr.moveZ < -0.8 && vr.axisZ < -0.8 && vr.jump && vr.rise, 'a headset stick overrides keys; its A jumps and rises');
const nudge: any = actions(new Set(['KeyS']), undefined, neutral, { ...xr, fwd: 0.05, jump: false });
assert.equal(nudge.axisZ, -0.05, 'xr.js has already applied its dead zone and rescaled: any non-zero stick is a push, even below MOVE_MIN');
assert.equal((actions(new Set(['KeyS']), undefined, neutral, { ...xr, fwd: 0, jump: false }) as any).axisZ, 1, 'a centred headset stick leaves the keys');
const off: any = actions(new Set(), undefined, neutral, { ...xr, active: false });
assert(!off.jump && off.moveZ === 0, 'outside a session the XR state is ignored');
const bad: any = actions(new Set(), undefined, neutral, { ...xr, fwd: 0.5, strafe: NaN, jump: false });
assert.deepEqual([bad.axisX, bad.axisZ, bad.moveX, bad.moveZ], [0, -0.5, 0, -0.5], 'one NaN axis is read as centred and does not poison its partner');

// ---- #481: the discrete commands' keys, written out as each handler had them, and the labels printed for them ----
const OLD_COMMANDS: Record<string, string> = {
  Escape: 'cancel', Enter: 'panel:chat', NumpadEnter: 'panel:chat', KeyE: 'body:use', KeyX: 'body:sit', KeyF: 'body:fly', KeyZ: 'body:lie',
  KeyG: 'body:fold', KeyT: 'body:take', KeyQ: 'body:throw', KeyR: 'body:limp', KeyP: 'body:pin key:photo', KeyH: 'key:help',
  KeyB: 'panel:edit', F1: 'key:hidehud', F2: 'key:screenshot', F3: 'panel:debug', KeyU: 'key:people', KeyN: 'key:names', KeyV: 'voice:mic',
  KeyM: 'view:mouselook', KeyK: '', Slash: '', KeyW: '', Space: '',
};
const HELD_IDS = new Set(Object.keys(actions(new Set())));   // one table: commandIs answers for held actions too, compared above
const ids = (e: object) => Object.keys(BINDINGS).filter((id) => !HELD_IDS.has(id) && !['left', 'right', 'forward', 'back'].includes(id) && commandIs(e, id)).sort().join(' ');
for (const [code, want] of Object.entries(OLD_COMMANDS)) assert.equal(ids({ code }), want, `${code} runs ${want || 'no command'}`);
assert.deepEqual([{ ctrlKey: true }, { metaKey: true }].map((m) => ids({ code: 'KeyK', ...m })), ['key:command-bar', 'key:command-bar'], 'Ctrl+K or ⌘K opens the command bar (Mod+ in the table), bare K does not');
assert(commandIs({ code: 'Space' }, 'jump') && commandIs({ code: 'ArrowUp' }, 'forward') && !commandIs({ code: 'KeyX' }, 'jump'), 'commandIs reads any id in the one table');
assert.deepEqual([keyLabel('key:command-bar'), keyLabel('key:command-bar', { mac: true })], ['Ctrl K', '⌘K'], 'the chord prints as the command bar printed it');
assert.equal(ids({ code: 'Slash', shiftKey: true }), 'key:help-anywhere', '? (Shift+/) opens help');
assert.deepEqual([gestureOf({ code: 'Digit1' }), gestureOf({ code: 'Digit9' }), gestureOf({ code: 'Digit0' })], [1, 9, 0], 'digits 1-9 play the gestures');
assert.deepEqual(['body:sit', 'body:use', 'cancel', 'key:help-anywhere', 'key:hidehud', 'run', 'zoomIn'].map((id) => keyLabel(id)), ['X', 'E', 'Esc', '?', 'F1', 'Shift', '['], 'labels as the hints printed them');
assert.equal(keyLabel('dive', { all: true }), 'C / Ctrl');
{ // the help sheet renders from the table, and reads as it did before the table
  const help = JSON.parse(readFileSync(path.join(import.meta.dir, '../../defs/ui/_help.json'), 'utf8'));
  const rows = Object.fromEntries(help.keys.map(([l, k]: string[]) => [l, fillKeys(k, { mac: false })]));
  const secs = (help.sections ?? []).map((s: any) => fillKeys(s.html, { mac: false }));
  assert.equal([...Object.values(rows), ...secs].filter((v: any) => v.includes('{{')).length, 0, 'every {{token}} in the help sheet (keys and sections) names a binding');
  assert.equal(rows['Swim'], '<kbd>WASD</kbd> move · <kbd>Space</kbd> rise · <kbd>C</kbd> / <kbd>Ctrl</kbd> dive · <kbd>Shift</kbd> faster');
  assert.equal(rows['This help'], '<kbd>?</kbd> or <kbd>H</kbd>');
  assert.equal(rows['Vehicle helm'], '<kbd>E</kbd> at a helm to pilot / exit · <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> or arrows thrust and steer · <kbd>Space</kbd> rise · <kbd>C</kbd> / <kbd>Ctrl</kbd> dive', 'the helm row names the arrows and Ctrl, which drive it now');
  assert.equal(rows['Undo'], '<kbd>Ctrl Z</kbd> — your own edits, newest first');
  assert.equal(fillKeys('{{edit:undo}}', { mac: true }), '<kbd>⌘Z</kbd>', 'fillKeys respects mac for Mod+ bindings');
}

// ---- #481 guard: only the translator reads physical key codes for held state ----
const root = path.join(import.meta.dir, '../..');
const TRANSLATOR = new Set(['client/lib/player/input.js', 'shared/input.js']);
// Each file is scanned whole, so a match may span lines (a multiline import). Structural reads, no opt-out:
const RAW = [
  /import\s*\{[^}]*\b(?:keys|xrIntent)\b[^}]*\}\s*from\s*['"][^'"]*\/controller\.js['"]/,
  /import\s*\{[^}]*\bkeys\b[^}]*\}\s*from\s*['"][^'"]*\/input\.js['"]/,
  /import\s*\*\s*as\s+[\w$]+\s+from\s*['"][^'"]*\/(?:input|controller)\.js['"]/,   // a namespace import reaches keys too
  /\bxrIntent\.active\s*=(?!=)/,   // setXrSession() is the one writer: a session starts and ends neutral (#503 review)
];
// discrete commands too: a handler matches commandIs(e, id), never a code. A key name that only a .code carries (KeyQ,
// Digit1, Space, ShiftLeft, …), quoted or as an object key, is a physical read wherever it is: a table, a Set, a
// `{ KeyQ: … }[e.code]` map, a destructured `code` compared with it. Names .key shares (Escape, Enter, Tab, arrows, F1)
// are a read when compared with a .code or a bare `code`, cased, or put in a `code:` table; a lookup by any .code
// (.has / .get / .includes / [ ]), .keyCode / .which, a .key compared with a letter, an arrow or Space, a Digit regex
// and reading a gamepad (getGamepads, .buttons[…]) are physical input. A site that reads its own keys on purpose (the
// editor's tools, a text box's ↑↓, a dropdown's arrows, the headset's own buttons; Unity's scene view and Godot's editor
// keep theirs outside the game's input map too) says so on the line where the read starts: `// keys: <key-hints.js id>`
// or `// keys: none — <why>`, the convention edit-chrome-test already lints.
// (a line that builds a KeyboardEvent is a sender, not a reader: the VR keyboard types Enter)
const CODE_ONLY = String.raw`(?:Key[A-Z]|Digit\d|Numpad\w+|Space|Slash|Backslash|Comma|Period|Minus|Equal|Backquote|Quote|Semicolon|(?:Shift|Control|Alt|Meta)(?:Left|Right)|Bracket(?:Left|Right))`;
const KEY = String.raw`['"](?:${CODE_ONLY}|F\d{1,2}|Escape|Enter|Tab|Backspace|Delete|Arrow(?:Up|Down|Left|Right))['"]`;
const CHAR = String.raw`['"](?:[A-Za-z?\/ ]|Arrow(?:Up|Down|Left|Right))['"]`;
const CODE = String.raw`(?:[\w$\])]\??\.code|(?<![\w$.])code)\b`;   // e.code, e?.code, or a destructured code
const COMMAND_RAW = [
  new RegExp(String.raw`['"]${CODE_ONLY}['"]|[{,]\s*${CODE_ONLY}\s*:`),
  new RegExp(String.raw`${CODE}\s*[!=]==?\s*${KEY}|${KEY}\s*[!=]==?\s*${CODE}`),
  /(?:\.(?:has|get|includes)\(|\[)\s*[\w$]+\??\.code\s*[)\]]/,
  /\.(?:keyCode|which)\s*[!=]==?\s*\d|\d\s*[!=]==?\s*[\w$]+\??\.(?:keyCode|which)\b/,
  new RegExp(String.raw`\bcase\s+${KEY}|\bcode:\s*${KEY}|\.has\(\s*${KEY}`), /\/\^Digit/,
  new RegExp(String.raw`[\w$]\??\.key\s*[!=]==?\s*${CHAR}|${CHAR}\s*[!=]==?\s*[\w$]+\??\.key\b`),
  /\bgetGamepads\b|\.buttons\??\.?\[/,
];
const HINT_IDS = new Set([...readFileSync(path.join(root, 'client/lib/edit/key-hints.js'), 'utf8').matchAll(/^\s+(\w+):\s*\{\s*before:/gm)].map((m) => m[1]));
assert(HINT_IDS.has('toolKeys') && HINT_IDS.size > 10, 'fixture: the keyhints.js ids are read');
const optedOut = (line: string) => { const t = /\/\/\s*keys:\s*([A-Za-z]+)(.*)$/.exec(line); return !!t && (t[1] === 'none' ? /^\s+—\s*\S/.test(t[2]) : HINT_IDS.has(t[1])); };
const offendersIn = (src: string, rel: string) => {
  const lines = src.split('\n'), hits = new Set<number>();
  const at = (i: number) => src.slice(0, i).split('\n').length - 1;
  for (const r of RAW) for (const m of src.matchAll(new RegExp(r, 'g'))) hits.add(at(m.index!));
  for (const r of COMMAND_RAW) for (const m of src.matchAll(new RegExp(r, 'g'))) {
    const n = at(m.index!); if (!/new KeyboardEvent\(/.test(lines[n]) && !optedOut(lines[n])) hits.add(n);
  }
  return [...hits].sort((a, b) => a - b).map((n) => `${rel}:${n + 1}: ${lines[n].trim().slice(0, 120)}`);
};
const EVASIONS: Record<string, string> = {   // each form a reviewer found slipping past the line-by-line guard (#503); paths real from here (mv-module resolves them)
  'a multiline import of keys': "import {\n  readActions,\n  keys,\n} from '../../client/lib/player/input.js';",
  'a namespace import of the translator': "import * as inp from '../../client/lib/player/input.js';",
  'an object-literal key map': "const TOOLS = { KeyQ: 'select', KeyG: 'move' };",
  'a destructured code': "const { code } = e; if (code === 'Escape') close();",
  'a Set of codes read by any event name': "if (CLOSE.has(evt.code)) close();",
  'a Map lookup by code': "const f = handlers.get(e.code);",
  'a second writer of xrIntent.active': 'xrIntent.active = true;',
};
for (const [what, src] of Object.entries(EVASIONS)) assert.equal(offendersIn(src, 'f.js').length, 1, `the guard sees ${what}`);
assert.deepEqual(offendersIn("const t = { KeyQ: 'select' }[e.code];   // keys: toolKeys", 'f.js'), [], 'the opt-out tag on the line clears it');
const offenders: string[] = [];
const scan = (rel: string) => offenders.push(...offendersIn(readFileSync(path.join(root, rel), 'utf8'), rel));
const walk = (dir: string) => {
  for (const n of readdirSync(path.join(root, dir))) {
    const rel = `${dir}/${n}`;
    if (n === 'node_modules') continue;
    if (statSync(path.join(root, rel)).isDirectory()) walk(rel);
    else if (rel.endsWith('.js') && !TRANSLATOR.has(rel)) scan(rel);
  }
};
const clientTop = readdirSync(path.join(root, 'client')).filter((n) => n.endsWith('.js')).map((n) => `client/${n}`);
assert(clientTop.includes('client/main.js') && clientTop.includes('client/lite.js'), 'fixture: client/*.js is scanned');
walk('client/lib'); walk('shared'); clientTop.forEach(scan);
{ // every id a handler or hint names is in the table (a typo would bind nothing, silently)
  const namedIn = (src: string) => [...src.matchAll(/\b(?:commandIs\([^,()]+,\s*|(?:keyLabel|deviceLabel)\()(['"])([\w:-]+)\1/g)].map((m) => m[2]);
  assert.deepEqual(namedIn(`commandIs(ev, "a:b"); deviceLabel('c'); keyLabel('d', { all: true })`), ['a:b', 'c', 'd'], 'any event name, either quote, and deviceLabel are read');
  const named: string[] = [];
  const all = (dir: string): string[] => readdirSync(path.join(root, dir)).flatMap((n) => n === 'node_modules' ? [] : statSync(path.join(root, dir, n)).isDirectory() ? all(`${dir}/${n}`) : n.endsWith('.js') ? [`${dir}/${n}`] : []);
  [...all('client/lib'), ...all('shared'), ...clientTop].forEach((rel) => { for (const id of namedIn(readFileSync(path.join(root, rel), 'utf8'))) named.push(`${rel}: ${id}`); });
  const unknown = named.filter((n) => { const id = n.split(': ')[1]; return !(id in BINDINGS) && id !== 'move'; });   // 'move' is deviceLabel's stick or walk keys
  assert(named.length > 40, `fixture: the handlers and hints name their commands (${named.length})`);
  assert.deepEqual(unknown, [], 'every commandIs / keyLabel / deviceLabel id is bound in the table');
}
assert.equal(offenders.join('\n'), '', 'gameplay reads actions (client/lib/player/input.js readActions), never held key codes');
assert.equal(/export const xrIntent/.test(readFileSync(path.join(root, 'client/lib/player/controller.js'), 'utf8')), false, 'xrIntent lives in the translator');

// ---- static guard: UI copy reads keyLabel / deviceLabel / fillKeys, never hand-typed key phrases ----
{
  const HAND_TYPED = /\b(?:press|hold|holding)\s+(?:<kbd>)?[A-Z](?:<\/kbd>)?\b|\bCtrl\+Z\b|<kbd>Ctrl<\/kbd>\+<kbd>Z<\/kbd>|<kbd>(?:Esc|Tab|Shift)<\/kbd>/;
  const stripComments = (src: string, rel: string) => rel.endsWith('.json') ? src
    : src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
      .split('\n').map((l) => /^\s*(\/\/|\*)/.test(l) ? '' : l.replace(/(^|[^:'"\\])\/\/.*$/, '$1')).join('\n');
  const hardcodedIn = (src: string, rel: string) => stripComments(src, rel).split('\n')
    .flatMap((l, i) => HAND_TYPED.test(l) ? [`${rel}:${i + 1}: ${l.trim().slice(0, 120)}`] : []);
  // control: catches each forbidden form
  for (const bad of ['flashHint("press B to build")', 'tip("hold V to talk")', 'tip("holding V")', 'tip("Ctrl+Z undo")', 'html`<kbd>Esc</kbd>`']) {
    assert.equal(hardcodedIn(bad, 'f.js').length, 1, `hardcoded-key guard catches ${bad}`);
  }
  // Remaining PR 2 / PR 3 files to burn down — remove each entry as its PR lands.
  const BURN_DOWN = new Set([
    'client/lib/audio/audio-panel.js',
    'client/lib/ui/main-menu.js',
    'client/lib/ui/command-bar.js',
    'client/lib/edit/key-hints.js',
    'client/lib/edit/layout.js',
    'client/lib/edit/panels.js',
    'client/lib/edit/socket-edit.js',
  ]);
  const allJs = (dir: string): string[] => readdirSync(path.join(root, dir)).flatMap((n) => n === 'node_modules' ? [] : statSync(path.join(root, dir, n)).isDirectory() ? allJs(`${dir}/${n}`) : n.endsWith('.js') ? [`${dir}/${n}`] : []);
  const targets = [...allJs('client/lib'), 'client/main.js', 'shared/socket-body.js', 'defs/ui/_help.json'].filter((f) => !BURN_DOWN.has(f));
  const copyHits = targets.flatMap((rel) => hardcodedIn(readFileSync(path.join(root, rel), 'utf8'), rel));
  assert.equal(copyHits.join('\n'), '', 'UI sentences use keyLabel / deviceLabel / fillKeys instead of hand-typed key names');
}

console.log('Input normalization and edge checks passed');

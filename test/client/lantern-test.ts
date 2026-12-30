// lantern (client/lib/ui/command-bar.js) — the keys' contract, against the REAL module and the real action
// registry, in happy-dom. This pins the logic:
//   Enter SAYS what you typed (unless it starts with "/" or the person moved the highlight)
//   Tab DOES the highlighted action — and never says, even when nothing matches
//   a command that names its target fills the line instead of running with a default
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/lantern-test.ts
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { pause, tryUntil } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register();

const A = await import('../../client/lib/ui/actions.js');
const L = await import('../../client/lib/ui/command-bar.js');

const S = suite("lantern");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const said: string[] = [];
const ran: string[] = [];
A.clear();
A.register({ id: 'body:sit', title: 'sit', group: 'body', key: 'X', run: () => ran.push('body:sit') });
A.register({ id: 'bar:wave', title: 'wave', group: 'action bar', key: '1', run: () => ran.push('bar:wave') });
A.register({ id: 'cmd:anim', title: '/anim', group: 'commands', keywords: ['clip'], detail: '/anim <name> — play an anim once', fill: '/anim ' });
A.register({ id: 'cmd:who', title: '/who', group: 'commands', detail: 'list everyone present', run: () => ran.push('cmd:who') });

const hint = document.createElement('div'); hint.id = 'hintbar'; document.body.append(hint);
const before = document.createElement('input'); before.id = 'before'; document.body.append(before);   // the chat line, say
L.initCommandBar({ submit: (q: string) => said.push(q) });
const root = document.getElementById('command-bar')!;
const input = root.querySelector('.ln-input') as HTMLInputElement;
const key = (k: string, o: KeyboardEventInit = {}) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
const reset = () => { said.length = 0; ran.length = 0; };
const rowKinds = () => [...root.querySelectorAll('.ln-row')].map((r) => r.className.split(' ')[1]);

console.log('LANTERN — Enter says, Tab does');
reset(); L.openCommandBar('sit');
check('"sit": the say row first, then the action', rowKinds().join() === 'say,action', rowKinds().join());
check('…the action is highlighted, wearing Tab', root.querySelector('.ln-row.sel .ln-do')?.textContent === 'Tab');
key('Enter');
check('"sit" + Enter says "sit" and sits nobody', said.join() === 'sit' && ran.length === 0, JSON.stringify({ said, ran }));
check('…and closes', !L.isCommandBarOpen());
reset(); L.openCommandBar('sit'); key('Tab');
check('"sit" + Tab sits and says nothing', ran.join() === 'body:sit' && said.length === 0, JSON.stringify({ said, ran }));

console.log('LANTERN — Tab never says');
reset(); L.openCommandBar('zzqx');
check('"zzqx": only the say row', rowKinds().join() === 'say', rowKinds().join());
key('Tab');
check('"zzqx" + Tab says nothing and runs nothing', said.length === 0 && ran.length === 0, JSON.stringify({ said, ran }));
check('…and the lantern stays open with the text', L.isCommandBarOpen() && input.value === 'zzqx');
key('Enter');
check('…Enter still says it', said.join() === 'zzqx');
reset(); L.openCommandBar('sit'); key('ArrowUp'); key('Tab');
check('Tab on a say row the person moved to says nothing either', said.length === 0 && ran.length === 0 && L.isCommandBarOpen(), JSON.stringify({ said, ran }));
L.closeCommandBar();

console.log('LANTERN — a moved highlight, commands, fill');
reset(); L.openCommandBar('sit'); key('ArrowUp'); key('ArrowDown'); key('Enter');
check('a highlight moved back onto the action: Enter runs it', ran.join() === 'body:sit' && said.length === 0, JSON.stringify({ said, ran }));
reset(); L.openCommandBar('/who');
check('"/who": the pass-through row first', rowKinds()[0] === 'raw', rowKinds().join());
key('Enter');
check('"/who" + Enter goes through the command path', said.join() === '/who' && ran.length === 0, JSON.stringify({ said, ran }));
reset(); L.openCommandBar('clip'); key('Tab');
check('a fill command on Tab fills the line and stays open', input.value === '/anim ' && L.isCommandBarOpen() && said.length === 0, JSON.stringify({ v: input.value, said }));
L.closeCommandBar();

const pointed = () => document.getElementById(input.getAttribute('aria-activedescendant') ?? '');
L.openCommandBar('sit'); const first = input.getAttribute('aria-activedescendant'), one = pointed()?.dataset.title; input.value = 'wave'; input.dispatchEvent(new Event('input'));
const next = input.getAttribute('aria-activedescendant'), two = pointed()?.dataset.title; key('ArrowUp');
check('a screen reader is pointed at the chosen row: as you type (a new row each time, though its place is the same), and as you move', one === 'sit' && two === 'wave' && first !== next && pointed()?.className === 'ln-row say sel' && pointed()?.getAttribute('aria-selected') === 'true',
  JSON.stringify({ first, one, next, two, now: pointed()?.className }));
L.closeCommandBar();

console.log('LANTERN — the hint bar steps aside while it is open');
L.openCommandBar('');
check('open: body.command-bar-open (the hint bar would sit on the footer: both bottom 24px)', document.body.classList.contains('command-bar-open'));
L.closeCommandBar();
check('closed: the class is gone, the hint bar is back', !document.body.classList.contains('command-bar-open'));

console.log('LANTERN — a click inside it keeps it open');
L.openCommandBar('');
const pd = new Event('pointerdown', { bubbles: true, cancelable: true });
root.querySelector('.ln-foot')!.dispatchEvent(pd);
check('a pointerdown on the footer keeps the caret in the line (default prevented: no blur, no close 120 ms later)', pd.defaultPrevented);
const ph = new Event('pointerdown', { bubbles: true, cancelable: true });
root.querySelector('.ln-head')!.dispatchEvent(ph);
check('…on the head around the line too', ph.defaultPrevented);
const pi = new Event('pointerdown', { bubbles: true, cancelable: true });
input.dispatchEvent(pi);
check('…but not on the line itself (placing the caret is the line\'s own business)', !pi.defaultPrevented);
L.closeCommandBar();

console.log('LANTERN — closing gives focus back');
before.focus(); L.openCommandBar('');
check('open: the line has focus', document.activeElement === input);
key('Escape');
check('Esc closes and focus goes back to the field that had it', !L.isCommandBarOpen() && document.activeElement === before, document.activeElement?.id || String(document.activeElement));
before.focus(); L.openCommandBar('sit'); key('Tab');
check('…after Tab runs an action too', document.activeElement === before, document.activeElement?.id || String(document.activeElement));
const other = document.createElement('button'); other.id = 'other'; document.body.append(other);
before.focus(); L.openCommandBar('');
other.focus(); L.closeCommandBar();
check('focus that already left the lantern is not pulled back', document.activeElement === other, document.activeElement?.id || String(document.activeElement));
before.focus(); L.openCommandBar('');
before.remove(); key('Escape');
check('a previously focused node that is gone is not focused (no throw)', !L.isCommandBarOpen());
document.body.append(before);
const btn = document.createElement('button'); btn.id = 'btn'; document.body.append(btn);
btn.focus(); L.openCommandBar(''); key('Escape');
check('a button that had focus (the pill, a rail entry) is not refocused: its Enter/Space would click it', document.activeElement !== btn,
  document.activeElement?.id || String(document.activeElement));

console.log('LANTERN — a slow click on a toggle closes it (the rail\'s search, the ∃ menu\'s rows)');
{ // Measured in the browser (10-01): mousedown focuses the button, the line's blur closes the lantern 120 ms later,
  // and a click released after that found it closed and OPENED it again — "sometimes a bit off".
  const tog = document.createElement('button'); tog.dataset.commandBarToggle = '';
  tog.onclick = () => (L.isCommandBarOpen() ? L.closeCommandBar() : L.openCommandBar());
  document.body.append(tog);
  L.openCommandBar('');
  tog.focus();                                   // what the mousedown does
  await pause("a held click", 200);  // a held click
  tog.click();
  check('a toggle clicked after a 200 ms hold closes the lantern (the blur leaves it to the click)', !L.isCommandBarOpen());
  await pause("a held click", 200);
  check('…and it stays closed', !L.isCommandBarOpen());
  L.openCommandBar('');
  tog.focus(); tog.click();
  await pause("a held click", 200);
  check('a quick click closes it too, and nothing reopens it', !L.isCommandBarOpen());
  const plain = document.createElement('button'); document.body.append(plain);
  L.openCommandBar(''); plain.focus();
  await tryUntil("the blur closes the lantern", () => !L.isCommandBarOpen(), { ms: 2000, step: 10 });
  check('focus moving to anything that is not a toggle still closes it', !L.isCommandBarOpen());
  check('the resting pill is a toggle', document.getElementById('command-bar-pill')!.hasAttribute('data-command-bar-toggle'));
  tog.remove(); plain.remove();
}

console.log('LANTERN — Ctrl+K from inside the line');
L.openCommandBar('');
key('k', { code: 'KeyK', ctrlKey: true });
check('Ctrl+K in the line closes it (the window\'s capture handler owns the chord)', !L.isCommandBarOpen());

console.log('LANTERN — the resting line pins from the ∃ menu, and goes quiet with the panels (owner, 10-01)');
{ const pill = document.getElementById('command-bar-pill')!;
  // hidden = a class the sheet turns into display:none (index.html) — the pill's own `display:flex` beats [hidden]
  const resting = () => !pill.classList.contains('unpinned') && !pill.classList.contains('quiet');
  check('pinned by default: the pill rests', L.pillPinned() === true && resting(), pill.className);
  L.setPillPinned(false);
  check('unpinned: no resting pill', !L.pillPinned() && pill.classList.contains('unpinned'), pill.className);
  check('…and the choice is remembered', localStorage.getItem('ew-command-bar-pinned') === '0', String(localStorage.getItem('ew-command-bar-pinned')));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }));
  check('unpinned, Ctrl+K still opens the lantern (unpinning hides its resting place, not the command line)', L.isCommandBarOpen());
  L.closeCommandBar();
  L.openCommandBar('');
  check('…and openCommandBar() (the rail\'s search entry) does too', L.isCommandBarOpen());
  L.closeCommandBar();
  L.setPillPinned(true);
  check('pinned again: the pill rests again', resting() && localStorage.getItem('ew-command-bar-pinned') === '1', pill.className);

  L.setPillQuiet(true);
  check('Tab put the panels away: the pill goes with them', L.pillQuiet() && pill.classList.contains('quiet'), pill.className);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }));
  check('quiet, Ctrl+K still opens the lantern', L.isCommandBarOpen());
  key('Escape');
  check('…and Esc in the line closes the lantern first (the panels stay put away)', !L.isCommandBarOpen() && L.pillQuiet());
  L.setPillQuiet(false);
  check('the panels come back: so does the pill', resting(), pill.className);
  L.setPillPinned(false); L.setPillQuiet(true); L.setPillQuiet(false);
  check('an unpinned pill stays away when the panels come back', pill.classList.contains('unpinned') && !pill.classList.contains('quiet'), pill.className);
  L.setPillPinned(true);
}

console.log('LANTERN — the resting line moves in HUD layout mode (owner, 10-01: "enable grabbing and moving the lantern")');
{ const pill = document.getElementById('command-bar-pill')!;
  const root = document.documentElement;
  const v = (k: string) => root.style.getPropertyValue(k);
  const drag = (dx: number, dy: number) => {
    const at = { x: 500, y: 600 };
    pill.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: at.x, clientY: at.y, pointerId: 1 }));
    for (let i = 1; i <= 4; i++) pill.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: at.x + (dx * i) / 4, clientY: at.y + (dy * i) / 4, pointerId: 1 }));
    pill.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: at.x + dx, clientY: at.y + dy, pointerId: 1 }));
    pill.click();   // the browser follows a press-and-release on the same element with a click
  };
  L.closeCommandBar();
  const x0 = v('--ln-x');
  drag(-200, -100);
  check('outside layout mode a drag on the pill moves nothing (and its click still opens the lantern)', v('--ln-x') === x0 && !localStorage.getItem('ew-command-bar-pos') && L.isCommandBarOpen(), `${x0} → ${v('--ln-x')}`);
  L.closeCommandBar();
  document.body.classList.add('arranging');
  drag(-200, -100);
  const pos = JSON.parse(localStorage.getItem('ew-command-bar-pos') ?? 'null');
  check('in layout mode a drag moves the pill: its centre and its bottom ride --ln-x / --ln-b', parseFloat(v('--ln-x')) === innerWidth / 2 - 200 && v('--ln-b') === '124px', `${v('--ln-x')} ${v('--ln-b')}`);
  check('…the spot is saved (centre as a fraction of the width, bottom in px)', !!pos && Math.abs(pos.x - (innerWidth / 2 - 200) / innerWidth) < 0.002 && pos.b === 124, JSON.stringify(pos));
  check('…and the click that ends a drag does not open the lantern', !L.isCommandBarOpen());
  pill.click();
  check('a plain click in layout mode still opens it', L.isCommandBarOpen());
  L.closeCommandBar();
  drag(5000, 5000);
  check('a drag past the edge keeps the pill on screen', parseFloat(v('--ln-x')) <= innerWidth - 8 && parseFloat(v('--ln-b')) >= 8, `${v('--ln-x')} ${v('--ln-b')}`);
  drag(-5000, -5000);
  check('…every edge', parseFloat(v('--ln-x')) >= 8 && parseFloat(v('--ln-b')) <= innerHeight - 8, `${v('--ln-x')} ${v('--ln-b')}`);
  L.openCommandBar('');
  const lnRoot = document.getElementById('command-bar')!;
  check('moved into the top half, the open lantern hangs DOWN from the pill (it would grow off the top)', lnRoot.classList.contains('down'), lnRoot.className);
  const W = Math.min(580, innerWidth - 24);
  check('…and its own centre is clamped so the whole panel is on screen', parseFloat(v('--ln-px')) >= W / 2 + 12, v('--ln-px'));
  L.closeCommandBar();
  document.body.classList.add('ui-locked');
  const locked = v('--ln-x');
  drag(300, 0);
  check('a locked layout does not move it', v('--ln-x') === locked);
  document.body.classList.remove('ui-locked');
  L.closeCommandBar();
  L.resetPillPlace();
  check('reset layout puts it back: no saved spot, the default axis and bottom', !localStorage.getItem('ew-command-bar-pos') && !v('--ln-b') && parseFloat(v('--ln-x')) === innerWidth / 2, `${v('--ln-x')} b=${v('--ln-b')}`);
  L.openCommandBar('');
  check('…and the open lantern grows up from the bottom again', !lnRoot.classList.contains('down'));
  L.closeCommandBar();
  drag(-150, -40);
  document.body.classList.remove('arranging');
  // a new page: the saved spot comes back (a fresh module instance over the same localStorage)
  for (const id of ['command-bar', 'command-bar-pill']) document.getElementById(id)?.remove();
  root.style.removeProperty('--ln-x'); root.style.removeProperty('--ln-b');
  const L2 = await import('../../client/lib/ui/command-bar.js?reload');
  L2.initCommandBar({});
  check('after a reload the pill comes back where it was moved', parseFloat(v('--ln-x')) === innerWidth / 2 - 150 && v('--ln-b') === '64px', `${v('--ln-x')} ${v('--ln-b')}`);
}

S.done();

// Godot-style Settings reset-to-defaults: per-field ↺ (shown only when modified, in a reserved 20px gutter
// so controls never jump), right-click "Reset to default" shortcut, and per-tab "Reset this tab" with an
// Undo toast instead of a confirmation dialog. User Settings tabs only — never Manage world.
import { contextMenu } from '../edit/field-panels.js';
import * as ui from './ui.js';

const defaultEq = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-4 : a === b);

/** Create a reset controller for one Settings tab.
 *  Each bound row gains a reserved inline ↺ button right beside its control (hidden when at default so
 *  rows never jump) and a right-click "Reset to default" menu item when modified. footer() builds the
 *  bottom "Reset this tab" bar. */
export function createResetGroup(tabLabel) {
  const fields = [];
  let footBtn = null;
  let undoGen = 0;
  let activeUndo = null;

  const dropUndo = () => {
    undoGen++;
    if (activeUndo) { const h = activeUndo; activeUndo = null; h.dismiss?.(); }
  };

  const isClean = (f) => {
    const defVal = typeof f.def === 'function' ? f.def() : f.def;
    return (f.eq ?? defaultEq)(f.get(), defVal);
  };

  const isDisabled = (f) => !!(typeof f.disabled === 'function' ? f.disabled() : f.disabled);

  const paintOne = (f) => {
    const clean = isClean(f);
    const off = clean || isDisabled(f);
    f.btn.classList.toggle('clean', clean);
    f.btn.disabled = off;
    f.btn.setAttribute('aria-hidden', clean ? 'true' : 'false');
    f.btn.tabIndex = off ? -1 : 0;
    return !clean;
  };

  const sync = () => {
    let anyChanged = false;
    for (const f of fields) if (paintOne(f)) anyChanged = true;
    if (footBtn) footBtn.disabled = !anyChanged;
    return anyChanged;
  };

  const resetOne = (f) => {
    if (isClean(f) || isDisabled(f)) return false;
    dropUndo();
    const hadFocus = document.activeElement === f.btn;
    const defVal = typeof f.def === 'function' ? f.def() : f.def;
    f.set(defVal);
    f.repaint?.();
    sync();
    if (hadFocus) f.row.querySelector('.dd, input, select')?.focus?.();
    return true;
  };

  const bind = (row, spec) => {
    row.classList.add('has-revert');
    const nameText = spec.label ?? row.querySelector('.nm')?.textContent?.trim() ?? 'setting';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'row-revert clean';
    b.textContent = '↺';
    b.title = `Reset ${nameText} to default`;
    b.setAttribute('aria-label', `Reset ${nameText} to default`);
    b.setAttribute('aria-hidden', 'true');
    b.disabled = true;
    b.tabIndex = -1;
    const ctl = row.querySelector('.ctl');
    (ctl ?? row).appendChild(b);

    const entry = { row, btn: b, ...spec };
    fields.push(entry);

    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      resetOne(entry);
    });
    row.addEventListener('contextmenu', (e) => {
      if (isClean(entry) || isDisabled(entry)) return;
      e.preventDefault();
      e.stopPropagation();
      let x = e.clientX, y = e.clientY;
      if (x === 0 && y === 0) {
        const r = row.getBoundingClientRect();
        x = r.left + r.width * 0.5;
        y = r.bottom;
      }
      contextMenu(x, y, [{ k: 'reset', label: 'Reset to default' }], () => {
        resetOne(entry);
      });
    });
    const onEdit = () => { dropUndo(); queueMicrotask(sync); };
    row.addEventListener('input', onEdit);
    row.addEventListener('change', onEdit);
    paintOne(entry);
    return entry;
  };

  const resetTab = () => {
    const changed = fields.filter((f) => !isClean(f));
    if (!changed.length) return false;
    dropUndo();
    const gen = undoGen;
    const snapshot = changed.map((f) => [f, f.get()]);
    for (const f of changed) {
      const defVal = typeof f.def === 'function' ? f.def() : f.def;
      f.set(defVal);
      f.repaint?.();
    }
    sync();
    activeUndo = ui.toast?.(`Reset ${tabLabel} settings to defaults`, 'info', 7000, {
      label: 'Undo',
      onClick: () => {
        if (gen !== undoGen) return;
        activeUndo = null;
        for (const [f, prev] of snapshot) {
          f.set(prev);
          f.repaint?.();
        }
        sync();
      },
    }) ?? null;
    return true;
  };

  const footer = () => {
    const wrap = document.createElement('div');
    wrap.className = 'tab-reset-foot';
    footBtn = document.createElement('button');
    footBtn.type = 'button';
    footBtn.className = 'tab-reset-btn';
    footBtn.textContent = 'Reset this tab';
    footBtn.onclick = () => resetTab();
    wrap.appendChild(footBtn);
    sync();
    return wrap;
  };

  return { bind, sync, footer, resetTab, dropUndo, fields };
}

// test/client/edit-chrome-test.mjs — build-mode editor tabs & modifier keyhint contracts (edit/tabs.js, edit/key-hints.js).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/edit-chrome-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { canon } from '../../shared/components.js';
import { TABS, openingTab, useTab, TAB_V } from '../../client/lib/edit/tabs.js';
import { KEYHINTS } from '../../client/lib/edit/key-hints.js';
import { suite } from '../gate/suite.ts';

const S = suite('edit-chrome');
const check = (name, cond, detail) => S.check(name, cond, detail);

// ---- 1. edit-tabs (client/lib/edit/tabs.js) ----
console.log('\nthe left column\'s tab memory (edit/tabs.js):');
{
  check('two tabs, Build first', canon(TABS.map(([id]) => id)) === canon(['build', 'hierarchy']));
  check('nothing stored: B opens on Build', openingTab(null) === 'build' && openingTab(undefined) === 'build');
  check('a layout saved before Build existed (leftTab hierarchy or the retired create, no tabV) opens on Build once', openingTab({ leftW: 280, leftTab: 'hierarchy' }) === 'build' && openingTab({ leftTab: 'create' }) === 'build');
  const used = useTab({ leftW: 280, leftTab: 'build' }, 'hierarchy');
  check('after the viewer picks Hierarchy, that is what opens next time (the rest of the layout kept)', openingTab(JSON.parse(JSON.stringify(used))) === 'hierarchy' && used.leftW === 280 && used.tabV === TAB_V);
  check('…and Build again after picking Build', openingTab(useTab(used, 'build')) === 'build');
  const before = canon(used);
  check('an unknown tab changes nothing; a stored unknown tab opens on Build', canon(useTab(used, 'create')) === before && canon(used) === before && openingTab({ leftTab: 'create', tabV: TAB_V }) === 'build');
}

// ---- 2. keyhints (client/lib/edit/key-hints.js source check) ----
{
  const ROOT = path.resolve(import.meta.dir, '..', '..');
  const FILES = ['edit/build', 'edit/gizmo', 'edit/field-panels', 'edit/panels', 'edit/layout', 'edit/socket-edit', 'edit/structure-ui', 'edit/tabs', 'edit/paint', 'edit/widgets', 'player/controller']
    .map((f) => `client/lib/${f}.js`);
  const MOD = /\be\.(shiftKey|ctrlKey|altKey|metaKey)\b|\bkey\s*===\s*['"](Control|Shift|Alt|Meta)['"]/;
  const untagged = [], badIds = [], shownIds = new Set();
  for (const f of FILES) {
    const lines = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n');
    lines.forEach((line, i) => {
      const tag = /\/\/\s*keys:\s*([A-Za-z]+)/.exec(line)?.[1];
      if (MOD.test(line)) { if (!tag) untagged.push(`${f}:${i + 1}: ${line.trim().slice(0, 100)}`); else if (tag === 'none' ? !/keys:\s*none\s+—\s*\S/.test(line) : !(tag in KEYHINTS)) badIds.push(`${f}:${i + 1}: ${tag}`); }
      const code = line.replace(/\/\/\s*keys:.*$/, '');
      for (const m of code.matchAll(/engage\(\s*['"](\w+)['"]|withKeys\([^)]*['"](\w+)['"]\s*\)|KEYHINTS\.(\w+)/g)) shownIds.add(m[1] ?? m[2] ?? m[3]);
      if (/withKeys\(/.test(code)) {
        for (const m of code.matchAll(/,\s*['"](\w+)['"]\s*\)/g)) shownIds.add(m[1]);
        if (/\{[^}]*:\s*'\w+'/.test(code)) for (const m of code.matchAll(/:\s*'(\w+)'/g)) shownIds.add(m[1]);
      }
    });
  }
  check('1 every modifier read in build-mode code is tagged `// keys: <id>`', untagged.length === 0, untagged);
  check('1b …and every tag names a keyhints.js entry', badIds.length === 0, badIds);
  const empty = Object.entries(KEYHINTS).filter(([, h]) => !h.before).map(([k]) => k);
  check('2 every entry has words to show (before)', empty.length === 0, empty);
  const never = Object.keys(KEYHINTS).filter((k) => !shownIds.has(k));
  check('3 every entry is shown somewhere (a tooltip via withKeys/KEYHINTS, or the status line via engage)', never.length === 0, never);
}

S.done();

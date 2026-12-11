// edit-tabs-test — the Build tab's memory (client/lib/edit/tabs.js): Build the first time (and for a pre-Build layout),
// then whatever was used last.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/edit-tabs-test.ts
import { canon } from '../../shared/components.js';
import { TABS, openingTab, useTab, TAB_V } from '../../client/lib/edit/tabs.js';
import { suite } from "../gate/suite.ts";

const S = suite("edit-tabs");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

console.log('the left column\'s tab memory (edit/tabs.js):');
check('two tabs, Build first', canon(TABS.map(([id]) => id)) === canon(['build', 'hierarchy']));
check('nothing stored: B opens on Build', openingTab(null) === 'build' && openingTab(undefined) === 'build');
check('a layout saved before Build existed (leftTab hierarchy or the retired create, no tabV) opens on Build once', openingTab({ leftW: 280, leftTab: 'hierarchy' }) === 'build' && openingTab({ leftTab: 'create' }) === 'build');
const used = useTab({ leftW: 280, leftTab: 'build' }, 'hierarchy');
check('after the viewer picks Hierarchy, that is what opens next time (the rest of the layout kept)', openingTab(JSON.parse(JSON.stringify(used))) === 'hierarchy' && used.leftW === 280 && used.tabV === TAB_V);
check('…and Build again after picking Build', openingTab(useTab(used, 'build')) === 'build');
const before = canon(used);
check('an unknown tab changes nothing; a stored unknown tab opens on Build', canon(useTab(used, 'create')) === before && canon(used) === before && openingTab({ leftTab: 'create', tabV: TAB_V }) === 'build');
S.done();

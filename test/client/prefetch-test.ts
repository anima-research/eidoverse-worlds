import { mock } from 'bun:test';
import { suite } from '../gate/suite.ts';

mock.module('../../client/lib/base.js', () => ({ bus: { on() {} }, CONFIG: { renderer: false, params: new URLSearchParams() }, report() {} }));
mock.module('../../client/lib/boot.js', () => ({ whenBooted: async () => {} }));
mock.module('../../client/lib/render/governor.js', () => ({ whenCalm: async () => {} }));
mock.module('../../client/lib/assets.js', () => ({ demandState: () => ({ active: false, last: 0 }), listLibrary: async () => [], ktx2Capable: () => false, ktx2KeyReady: Promise.resolve(null) }));

const { prefetchSkip } = await import('../../client/lib/prefetch.js');
const S = suite('prefetch');

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36';
const CASES: Array<[string, Record<string, unknown>, boolean, string | null]> = [
  ['desktop broadband (8 GB, 4g)', { userAgent: DESKTOP_UA, deviceMemory: 8, connection: { effectiveType: '4g', type: 'wifi', saveData: false } }, false, null],
  ['desktop Safari/Firefox (no deviceMemory/connection APIs)', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Safari/605.1.15' }, false, null],
  ['phone UA (iPhone)', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148', deviceMemory: 8 }, false, 'phone or headset'],
  ['iPad calling itself a Mac (coarse pointer)', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15' }, true, 'phone or headset'],
  ['Quest standalone headset', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 OculusBrowser/34.0 Chrome/126.0', deviceMemory: 8 }, false, 'phone or headset'],
  ['4 GB laptop', { userAgent: DESKTOP_UA, deviceMemory: 4 }, false, 'little memory'],
  ['mobile data (cellular)', { userAgent: DESKTOP_UA, deviceMemory: 8, connection: { type: 'cellular', effectiveType: '4g' } }, false, 'metered or slow connection'],
  ['Save-Data enabled', { userAgent: DESKTOP_UA, deviceMemory: 8, connection: { saveData: true, effectiveType: '4g' } }, false, 'metered or slow connection'],
  ['3g connection', { userAgent: DESKTOP_UA, deviceMemory: 8, connection: { effectiveType: '3g' } }, false, 'metered or slow connection'],
];

for (const [label, nav, coarse, want] of CASES) {
  const got = prefetchSkip(nav as any, coarse);
  S.check(label, got === want, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

S.done();

// Background library prefetch policy (client/lib/prefetch-policy.js): never crawl up to 600 MB of
// server-wide GLBs/VRMs on phones, standalone headsets, cellular/metered links, or low-memory devices.
// Pure unit test: no browser, no DOM, no Three.js.
//   bun test/client/prefetch-test.ts
import {
  LOW_MEMORY_GB,
  NARROW_VIEWPORT_PX,
  prefetchSkipReason,
  shouldSkipPrefetch,
  prefetchAllowed,
  gatherPrefetchEnv,
} from '../../client/lib/prefetch-policy.js';
import { suite } from '../gate/suite.ts';

const S = suite('prefetch');
const check = (name: string, ok: boolean, note?: unknown) => S.check(name, ok, note);

const WIN_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const LINUX_CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const QUEST = 'Mozilla/5.0 (Linux; Android 12; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/35.0.0.0 Mobile VR Safari/537.36';
const QUEST_DESKTOP_MODE = 'Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/35.0 Chrome/130.0.0.0 VR Safari/537.36';
const PICO = 'Mozilla/5.0 (Linux; Android 10; Pico Neo3 Link) AppleWebKit/537.36 Chrome/105 Mobile VR Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID_PHONE = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

const DESKTOP_BROADBAND = {
  renderer: false,
  param: null,
  connection: { saveData: false, type: 'wifi', effectiveType: '4g' },
  deviceMemory: 8,
  userAgent: WIN_CHROME,
  coarsePointer: false,
  viewportWidth: 1440,
};

// ---- desktop broadband remains allowed
check('desktop broadband (Wi-Fi, 4g, 8 GB, 1440px, fine pointer) is allowed',
  prefetchAllowed(DESKTOP_BROADBAND) && !shouldSkipPrefetch(DESKTOP_BROADBAND) && prefetchSkipReason(DESKTOP_BROADBAND) === null,
  prefetchSkipReason(DESKTOP_BROADBAND));
check('desktop Safari without navigator.connection or deviceMemory is allowed',
  prefetchAllowed({ userAgent: MAC_SAFARI, viewportWidth: 1280, coarsePointer: false }),
  prefetchSkipReason({ userAgent: MAC_SAFARI, viewportWidth: 1280, coarsePointer: false }));
check('desktop Linux Chrome on ethernet is allowed',
  prefetchAllowed({ ...DESKTOP_BROADBAND, userAgent: LINUX_CHROME, connection: { saveData: false, type: 'ethernet', effectiveType: '4g' } }));
check('empty / missing env defaults to allowed',
  prefetchAllowed({}) && prefetchAllowed(undefined));

// ---- explicit flags
check('renderer mode always skips, even with ?prefetch=1',
  prefetchSkipReason({ ...DESKTOP_BROADBAND, renderer: true, param: '1' }) === 'renderer');
check('?prefetch=0 skips on desktop broadband',
  prefetchSkipReason({ ...DESKTOP_BROADBAND, param: '0' }) === 'param' && shouldSkipPrefetch({ ...DESKTOP_BROADBAND, param: '0' }));
check('?prefetch=1 overrides automatic device/network heuristics (for manual testing)',
  prefetchAllowed({ ...DESKTOP_BROADBAND, param: '1', userAgent: IPHONE, deviceMemory: 2, connection: { saveData: true, type: 'cellular', effectiveType: '3g' } }));

// ---- metered / cellular / slow connections
check('connection.saveData skips',
  prefetchSkipReason({ ...DESKTOP_BROADBAND, connection: { saveData: true, type: 'wifi', effectiveType: '4g' } }) === 'save-data');
check('connection.type === "cellular" skips (case-insensitive)',
  prefetchSkipReason({ ...DESKTOP_BROADBAND, connection: { saveData: false, type: 'cellular', effectiveType: '4g' } }) === 'cellular'
  && prefetchSkipReason({ ...DESKTOP_BROADBAND, connection: { saveData: false, type: 'CELLULAR', effectiveType: '4g' } }) === 'cellular');
for (const eff of ['slow-2g', '2g', '3g']) {
  check(`connection.effectiveType "${eff}" skips`,
    prefetchSkipReason({ ...DESKTOP_BROADBAND, connection: { saveData: false, type: 'wifi', effectiveType: eff } }) === 'slow-connection');
}
check('connection.effectiveType "4g" without cellular/saveData is allowed',
  prefetchAllowed({ ...DESKTOP_BROADBAND, connection: { saveData: false, type: '', effectiveType: '4g' } }));

// ---- low-memory devices
check(`deviceMemory <= ${LOW_MEMORY_GB} GB skips (0.5, 2, 4 GB)`,
  prefetchSkipReason({ ...DESKTOP_BROADBAND, deviceMemory: 0.5 }) === 'low-memory'
  && prefetchSkipReason({ ...DESKTOP_BROADBAND, deviceMemory: 2 }) === 'low-memory'
  && prefetchSkipReason({ ...DESKTOP_BROADBAND, deviceMemory: LOW_MEMORY_GB }) === 'low-memory');
check(`deviceMemory > ${LOW_MEMORY_GB} GB (8 GB) or unknown (null/undefined) is allowed`,
  prefetchAllowed({ ...DESKTOP_BROADBAND, deviceMemory: 8 })
  && prefetchAllowed({ ...DESKTOP_BROADBAND, deviceMemory: null })
  && prefetchAllowed({ ...DESKTOP_BROADBAND, deviceMemory: undefined }));

// ---- standalone headsets & mobile UAs
check('standalone headsets (Quest, Quest desktop-mode, Pico) and Android skip as standalone-ua',
  prefetchSkipReason({ ...DESKTOP_BROADBAND, userAgent: QUEST }) === 'standalone-ua'
  && prefetchSkipReason({ ...DESKTOP_BROADBAND, userAgent: QUEST_DESKTOP_MODE }) === 'standalone-ua'
  && prefetchSkipReason({ ...DESKTOP_BROADBAND, userAgent: PICO }) === 'standalone-ua'
  && prefetchSkipReason({ ...DESKTOP_BROADBAND, userAgent: ANDROID_PHONE }) === 'standalone-ua');
check('iOS/iPadOS and generic Mobile UAs skip as mobile-ua',
  prefetchSkipReason({ ...DESKTOP_BROADBAND, userAgent: IPHONE }) === 'mobile-ua'
  && prefetchSkipReason({ ...DESKTOP_BROADBAND, userAgent: IPAD }) === 'mobile-ua');

// ---- coarse pointer & narrow viewport
check('coarse primary pointer skips',
  prefetchSkipReason({ ...DESKTOP_BROADBAND, coarsePointer: true }) === 'coarse-pointer');
check(`narrow viewport <= ${NARROW_VIEWPORT_PX}px skips (390px and ${NARROW_VIEWPORT_PX}px)`,
  prefetchSkipReason({ ...DESKTOP_BROADBAND, viewportWidth: 390 }) === 'narrow-viewport'
  && prefetchSkipReason({ ...DESKTOP_BROADBAND, viewportWidth: NARROW_VIEWPORT_PX }) === 'narrow-viewport');
check(`viewport > ${NARROW_VIEWPORT_PX}px (${NARROW_VIEWPORT_PX + 1}px) or 0 is allowed`,
  prefetchAllowed({ ...DESKTOP_BROADBAND, viewportWidth: NARROW_VIEWPORT_PX + 1 })
  && prefetchAllowed({ ...DESKTOP_BROADBAND, viewportWidth: 0 }));

// ---- gatherPrefetchEnv
{
  const env = gatherPrefetchEnv({
    renderer: false,
    param: null,
    nav: {
      userAgent: ANDROID_PHONE,
      deviceMemory: 4,
      connection: { saveData: false, type: 'cellular', effectiveType: '4g' },
    } as any,
    win: {
      innerWidth: 412,
      matchMedia: (q: string) => ({ matches: q === '(pointer: coarse)' }),
    } as any,
  });
  check('gatherPrefetchEnv reads connection, deviceMemory, userAgent, coarsePointer, and viewportWidth',
    env.connection?.type === 'cellular'
    && env.deviceMemory === 4
    && env.userAgent === ANDROID_PHONE
    && env.coarsePointer === true
    && env.viewportWidth === 412
    && prefetchSkipReason(env) === 'cellular',
    env);

  const throwingNav = {
    get connection() { throw new Error('blocked'); },
    get deviceMemory() { throw new Error('blocked'); },
    get userAgent() { throw new Error('blocked'); },
  };
  const throwingWin = {
    matchMedia() { throw new Error('blocked'); },
    get innerWidth() { throw new Error('blocked'); },
  };
  const safe = gatherPrefetchEnv({ nav: throwingNav as any, win: throwingWin as any });
  check('gatherPrefetchEnv tolerates throwing getters without crashing',
    safe.connection === null && safe.deviceMemory === null && safe.userAgent === '' && safe.coarsePointer === false && safe.viewportWidth === null && prefetchAllowed(safe),
    safe);
}

S.done();

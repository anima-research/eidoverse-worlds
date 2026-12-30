// client/lib/play-values.js — browser play-overlay cache backed by shared/play.js createPlayCache.
import { createPlayCache } from '../../shared/play.js';

const cache = createPlayCache();
export const applyPlayMessage = (msg) => cache.apply(msg);
export const getPlayValue = (addr, actor = null) => cache.get(addr, actor);
export const hasPlayValue = (addr, actor = null) => cache.has(addr, actor);
export const nameSent = (id) => cache.nameOf(id);
export const resetPlayValues = () => cache.reset();
export const onPlayChange = (fn) => cache.onChange(fn);

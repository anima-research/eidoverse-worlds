export const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const OPEN = '(?<![\\w@-])';
const CLOSE = '(?![\\w-])';

/** @name, with the MCPL server's boundary (mcpl/mention.ts). A bare name mentions nobody. */
export function mentionRx(name) {
  return new RegExp(`${OPEN}@${escapeRx(name)}${CLOSE}`, 'i');
}

/** The pattern a chat line renders with: group 1 is a link, group 2 a mention of one of `names`. Longer names are tried
 *  first, so `Ann Lee` wins over `Ann` and `cairn-bridge` over `cairn` whatever the roster order. links:false never
 *  matches a link (a moderator's words, spoofing item 1). bare:true takes a name without its @ too (a system line's). */
export function mentionPattern(names, { links = true, bare = false } = {}) {
  return new RegExp(
    `(${links ? 'https?://[^\\s]+' : '(?!)'})|(${OPEN}@${bare ? '?' : ''}(?:${[...names].sort((a, b) => b.length - a.length).map(escapeRx).join('|') || '(?!)'})${CLOSE})`,
    'gi',
  );
}

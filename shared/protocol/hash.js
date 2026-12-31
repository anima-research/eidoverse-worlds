// Synchronous SHA-256 (lowercase hex) for chain verification (awaiting WebCrypto per entry is ~18× slower).
// Uses Bun.CryptoHasher on server and pure-JS ../sha256.js in browser; no `node:` imports.
import { sha256hex, sha256hexBytes } from '../sha256.js';

const BunHasher = typeof globalThis.Bun !== 'undefined' ? globalThis.Bun.CryptoHasher : null;

/** @param {string} s @returns {string} 64 lowercase hex */
export const sha256 = BunHasher
  ? (s) => new BunHasher('sha256').update(s, 'utf8').digest('hex')
  : sha256hex;

/** SHA-256 of raw bytes (Uint8Array) as lowercase hex: the §2.4 chain step, head(i-1) ‖ sha256(skeleton). */
export const sha256Bytes = BunHasher
  ? (b) => new BunHasher('sha256').update(b).digest('hex')
  : sha256hexBytes;

export const sha256Portable = sha256hex;

/** hex string → bytes */
export const hexBytes = (h) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

/** Lowercase hex of a string's UTF-8 bytes (what node's Buffer.from(s).toString("hex") gives). */
export function utf8Hex(s) {
  let out = '';
  for (const b of new TextEncoder().encode(s)) out += b.toString(16).padStart(2, '0');
  return out;
}

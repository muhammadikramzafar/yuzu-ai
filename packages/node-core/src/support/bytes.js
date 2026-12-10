// @ts-check
/**
 * Byte helpers for the shared core: UTF-8, hex, base64 and constant-time comparison, built on
 * TextEncoder/TextDecoder, btoa/atob and Uint8Array only (no Buffer, no node:crypto).
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');
const fatalDecoder = new TextDecoder('utf-8', { fatal: true });

/**
 * UTF-8 bytes of a string (lone surrogates become U+FFFD, as TextEncoder does).
 * @param {string} s
 * @returns {Uint8Array}
 */
export function utf8(s) {
  return encoder.encode(s);
}

/**
 * Decodes UTF-8 with replacement characters for invalid sequences (what PHP's /u PCRE and
 * json_decode effectively see once the bytes are valid text).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function utf8Decode(bytes) {
  return decoder.decode(bytes);
}

/**
 * Decodes UTF-8 strictly: null when the bytes are not valid UTF-8 (PHP's json_decode fails there).
 * @param {Uint8Array} bytes
 * @returns {string|null}
 */
export function utf8DecodeStrict(bytes) {
  try {
    return fatalDecoder.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Lower-case hex of bytes (PHP bin2hex).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function toHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
  }
  return out;
}

/**
 * Bytes of a hex string (PHP hex2bin); null for odd length or a non-hex character.
 * @param {string} hex
 * @returns {Uint8Array|null}
 */
export function fromHex(hex) {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Concatenates byte arrays.
 * @param {...Uint8Array} parts
 * @returns {Uint8Array}
 */
export function concatBytes(...parts) {
  let len = 0;
  for (const p of parts) {
    len += p.length;
  }
  const out = new Uint8Array(len);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Standard base64 with padding (PHP base64_encode).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function base64Encode(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
  }
  return btoa(bin);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** @type {Int16Array} */
const B64_INDEX = (() => {
  const t = new Int16Array(256).fill(-1);
  for (let i = 0; i < B64.length; i++) {
    t[B64.charCodeAt(i)] = i;
  }
  return t;
})();

/**
 * PHP `base64_decode($s, true)`, exactly (ext/standard/base64.c, strict mode):
 * - any character outside the alphabet, '=' and ASCII whitespace fails; whitespace is skipped;
 * - padding: at most 2 '=', only at the end (characters after '=' other than '=' and whitespace fail);
 * - a lone final character (length ≡ 1 mod 4 after removing padding) fails;
 * - when padding is present, its count must complete the last group (e.g. "QQ=" fails, "QQ==" works);
 * - missing padding is accepted ("QQ" decodes to "A");
 * - non-zero unused bits in the last character are accepted (PHP doesn't check them).
 * Input is a JS string; characters above U+00FF fail (their UTF-8 bytes would be outside the alphabet).
 * @param {string} s
 * @returns {Uint8Array|null}
 */
export function phpBase64DecodeStrict(s) {
  const out = new Uint8Array(Math.floor((s.length * 3) / 4) + 3);
  let j = 0;
  let i = 0;
  let padding = 0;
  let ch;
  for (let k = 0; k < s.length; k++) {
    ch = s.charCodeAt(k);
    if (ch === 0x3d) { // '='
      padding++;
      continue;
    }
    if (ch > 0xff) {
      return null;
    }
    const v = B64_INDEX[ch];
    if (v === -1) {
      // PHP strict mode skips whitespace (space, \t, \r, \n) and fails on anything else
      if (ch === 0x20 || ch === 0x09 || ch === 0x0d || ch === 0x0a) {
        continue;
      }
      return null;
    }
    if (padding) {
      // a data character after '=' fails in strict mode
      return null;
    }
    switch (i % 4) {
      case 0:
        out[j] = v << 2;
        break;
      case 1:
        out[j++] |= v >> 4;
        out[j] = (v & 0x0f) << 4;
        break;
      case 2:
        out[j++] |= v >> 2;
        out[j] = (v & 0x03) << 6;
        break;
      case 3:
        out[j++] |= v;
        break;
    }
    i++;
  }
  // fail if the input is truncated (only one char in the last group)
  if (i % 4 === 1) {
    return null;
  }
  // fail if the padding length is wrong (not VV==, VVV=), but accept zero padding
  if (padding && (padding > 2 || (i + padding) % 4 !== 0)) {
    return null;
  }
  return out.slice(0, j);
}

/**
 * Constant-time equality (PHP hash_equals): the time depends only on the length of `known`.
 * Strings are compared as UTF-8 bytes.
 * @param {string|Uint8Array} known
 * @param {string|Uint8Array} user
 * @returns {boolean}
 */
export function timingSafeEqual(known, user) {
  const a = typeof known === 'string' ? utf8(known) : known;
  const b = typeof user === 'string' ? utf8(user) : user;
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ (b.length > 0 ? b[i % b.length] : 0);
  }
  return diff === 0;
}

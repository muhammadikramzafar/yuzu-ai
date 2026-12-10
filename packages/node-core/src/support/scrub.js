// @ts-check
/**
 * Port of Support\Scrub: removes secrets from provider error text before it is logged, stored or
 * shown. Every adapter and the model lister pass provider text through here. Pinned by the `scrub`
 * group of spec/fixtures/core.json.
 */

import { utf8 } from './bytes.js';
import { phpJsonEncode, JSON_UNESCAPED_UNICODE } from './json.js';
import { byteLength, mbSubstr, phpArrayUnique, phpTrim } from './php.js';

/**
 * Key-shaped tokens, removed even when the exact secret isn't known. Longest prefixes first.
 * PHP's patterns have no /u: `\s` and `\S` are the ASCII classes and /i folds ASCII only, so the
 * case-insensitive "Bearer" is spelled out (JS `iu` would also fold U+017F and U+212A).
 */
const PATTERNS = Object.freeze([
  /sk-ant-[A-Za-z0-9_-]{12,}/gu,
  /sk-[A-Za-z0-9_-]{12,}/gu,
  /gsk_[A-Za-z0-9]{12,}/gu,
  /xai-[A-Za-z0-9]{12,}/gu,
  /hf_[A-Za-z0-9]{12,}/gu,
  /AIza[0-9A-Za-z_-]{30,}/gu,
  /[Bb][Ee][Aa][Rr][Ee][Rr][ \t\n\x0B\f\r]+[^ \t\n\x0B\f\r]+/gu,
]);

/** Secrets shorter than this (bytes) are not replaced verbatim; key shapes still are. */
const MIN_SECRET = 4;

const HEX = '0123456789ABCDEF';

/**
 * PHP rawurlencode() (RFC 3986) over UTF-8 bytes: everything except A-Z a-z 0-9 - _ . ~ is %XX.
 * @param {string} s
 * @returns {string}
 */
export function rawUrlEncode(s) {
  return percentEncode(s, false);
}

/**
 * PHP urlencode(): like rawurlencode, but a space is "+" and "~" is encoded.
 * @param {string} s
 * @returns {string}
 */
export function urlEncode(s) {
  return percentEncode(s, true);
}

/**
 * @param {string} s
 * @param {boolean} form urlencode() rules
 * @returns {string}
 */
function percentEncode(s, form) {
  let out = '';
  for (const b of utf8(s)) {
    const safe = (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a)
      || b === 0x2d || b === 0x5f || b === 0x2e || (!form && b === 0x7e);
    if (safe) {
      out += String.fromCharCode(b);
    } else if (form && b === 0x20) {
      out += '+';
    } else {
      out += '%' + HEX[b >> 4] + HEX[b & 15];
    }
  }
  return out;
}

/**
 * The UTF-8 bytes of s as a string of code units 0–255, so a JavaScript RegExp **without** the
 * `u` flag sees what PCRE sees without /u: one character per byte (`.` and `{n}` count bytes;
 * `i` folds ASCII only, because non-u case folding never maps a code unit >= 128 to ASCII). Used
 * for PHP patterns that have no /u (provider error text, catalog patterns).
 * @param {string} s
 * @returns {string}
 */
export function binaryString(s) {
  const bytes = utf8(s);
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return out;
}

/**
 * PHP str_replace() with a list of needles and one replacement: each needle in turn, over the
 * result of the previous one.
 * @param {string[]} needles
 * @param {string} replacement
 * @param {string} subject
 * @returns {string}
 */
function strReplaceAll(needles, replacement, subject) {
  let text = subject;
  for (const needle of needles) {
    if (needle !== '') {
      text = text.split(needle).join(replacement);
    }
  }
  return text;
}

export class Scrub {
  static MAX = 255;

  /**
   * @param {string} text
   * @param {unknown[]} [secrets] every credential value of the provider (key, account, …); non-strings are skipped
   * @returns {string}
   */
  static secrets(text, secrets = []) {
    /** @type {string[]} */
    let values = [];
    for (const raw of secrets) {
      if (typeof raw !== 'string') {
        continue;
      }
      const secret = phpTrim(raw);
      if (byteLength(secret) < MIN_SECRET) {
        continue;
      }
      values.push(secret, rawUrlEncode(secret), urlEncode(secret));
      // substr(json_encode($secret, JSON_UNESCAPED_UNICODE), 1, -1); false (invalid UTF-8) gives ''
      const json = phpJsonEncode(secret, JSON_UNESCAPED_UNICODE);
      values.push(typeof json === 'string' && json.length >= 2 ? json.slice(1, -1) : '');
    }
    values = phpArrayUnique(values.filter((v) => v !== ''));
    // Longest first (bytes; stable, as PHP 8's usort), so a secret that contains another is removed whole
    values.sort((a, b) => byteLength(b) - byteLength(a));
    let out = strReplaceAll(values, '[key]', text);
    for (const pattern of PATTERNS) {
      pattern.lastIndex = 0;
      out = out.replace(pattern, '[key]');
    }
    return mbSubstr(out, 0, Scrub.MAX);
  }
}

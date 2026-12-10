// @ts-check
/**
 * PHP filter_var($x, FILTER_VALIDATE_EMAIL) without flags (spec/v0.3.md 3.2): PHP's own regular
 * expression (ext/filter/logical_filters.c, php_filter_validate_email, the non-Unicode "regexp1"
 * with flags /iD, by Michael Rushton) and PHP's 320-byte limit.
 *
 * PHP matches bytes (no /u). The address is turned into a "byte string" (one UTF-16 unit per UTF-8
 * byte, U+0000–U+00FF) before matching, so non-ASCII input behaves exactly as in PHP.
 *
 * Port notes (each keeps the accepted language identical to PHP's pattern):
 * - The two leading look-aheads, (?!X{255,}) and (?!X{65,}@) with
 *   X = "?\\[\x00-\x7E]"? | "?[^\\"]"?, are computed by dynamic programming (localUnits()): as a
 *   regex they backtrack exponentially over the optional quotes.
 * - That backtracking is real in PHP: PCRE2 stops at pcre.backtrack_limit (1,000,000) and
 *   filter_var() then returns false, so PHP rejects valid addresses with many quoted words
 *   ("a"."b"."c"."d"."e"."f"."g"."h"@b.c). For an address the rest of the pattern accepts, the
 *   two look-aheads cost PCRE2 10.40's JIT exactly 8·N − 4 + 2·W steps (N = nodes of the search
 *   tree, W = those of them at a '"'; fitted with zero error on ~6,000 addresses, PHP 8.2 Windows,
 *   by bisecting pcre.backtrack_limit); the rest of the pattern costs 17 to ~1,000 steps, which
 *   restCost() only estimates. So results can differ from PHP's within ~±300 steps of the limit,
 *   and on PHP builds without the JIT or with another PCRE2 whose JIT counts differently.
 * - Domain labels: (?:(?:xn--)?L\.){1,126}){1,} with L = [a-z0-9]+(?:-+[a-z0-9]+)* is written
 *   (?:L\.)+ (the "xn--" prefix and the nested counts add no strings, only backtracking); the
 *   top-level label's "xn--[a-z0-9]+" alternative is likewise covered by [a-z][a-z0-9]*(?:-+…)*.
 * - PCRE's "." (no /s, LF newline) is written [^\n]: JS "." also excludes \r.
 * - /i: JS "iu" case folding equals PCRE's C-locale ASCII folding over U+0000–U+00FF (no Latin-1
 *   character folds to an ASCII one).
 * - /D: JS "$" without /m only matches at the very end, as PCRE's "$" with D does.
 * - The input is capped at 320 bytes before matching (PHP's own limit, checked first).
 */

import { utf8 } from './bytes.js';
import { byteLength, phpString } from './php.js';

const ATOM = '[\\x21\\x23-\\x27\\x2A\\x2B\\x2D\\x2F-\\x39\\x3D\\x3F\\x5E-\\x7E]+';
const QUOTED = '\\x22(?:[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x21\\x23-\\x5B\\x5D-\\x7F]|(?:\\x5C[\\x00-\\x7F]))*\\x22';
const WORD = '(?:(?:' + ATOM + ')|(?:' + QUOTED + '))';
const LABEL = '[a-z0-9]+(?:-+[a-z0-9]+)*';
const OCTET = '(?:(?:25[0-5])|(?:2[0-4][0-9])|(?:1[0-9]{2})|(?:[1-9]?[0-9]))';
const HEX = '[a-f0-9]{1,4}';

/** PHP's pattern without its two leading look-aheads (see localUnits()). */
const EMAIL_PATTERN = new RegExp(
  '^' + WORD + '(?:\\.' + WORD + ')*'
  + '@(?:'
  // domain name
  + '(?:(?![^\\n]*[^.]{64,})(?:' + LABEL + '\\.)+[a-z][a-z0-9]*(?:-+[a-z0-9]+)*)'
  // address literal
  + '|(?:\\[(?:'
  + '(?:IPv6:(?:(?:' + HEX + '(?::' + HEX + '){7})'
  + '|(?:(?!(?:[^\\n]*[a-f0-9][:\\]]){7,})(?:' + HEX + '(?::' + HEX + '){0,5})?::(?:' + HEX + '(?::' + HEX + '){0,5})?)))'
  + '|(?:(?:IPv6:(?:(?:' + HEX + '(?::' + HEX + '){5}:)'
  + '|(?:(?!(?:[^\\n]*[a-f0-9]:){5,})(?:' + HEX + '(?::' + HEX + '){0,3})?::(?:' + HEX + '(?::' + HEX + '){0,3}:)?)))?'
  + OCTET + '(?:\\.' + OCTET + '){3})'
  + ')\\]))$',
  'iu',
);

/** PHP's limit: "The maximum length of an e-mail address is 320 octets, per RFC 2821." */
const MAX_BYTES = 320;

/** pcre.backtrack_limit default, which PHP passes to PCRE2 as the match limit. */
const MATCH_LIMIT = 1000000;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const AT = 0x40;

/**
 * Walks every way of splitting the start of the bytes into units
 * X = "?\\[\x00-\x7E]"? | "?[^\\"]"? (the unit of PHP's two look-aheads).
 * @param {Uint8Array} s
 * @returns {{ tooMany: boolean, steps: number }} tooMany: (?!X{255,}) or (?!X{65,}@) fails;
 *   steps: PCRE2 JIT match-limit steps of both look-aheads when neither fails (8·N − 4 + 2·W).
 */
function localUnits(s) {
  const n = s.length;
  const ways = new Float64Array(n + 2);
  const most = new Int32Array(n + 2).fill(-1);
  ways[0] = 1;
  most[0] = 0;
  let nodes = 0;
  let atQuote = 0;
  let tooMany = false;
  for (let p = 0; p <= n; p++) {
    if (most[p] < 0) {
      continue;
    }
    nodes += ways[p];
    if (s[p] === QUOTE) {
      atQuote += ways[p];
    }
    if (most[p] >= 255 || (most[p] >= 65 && s[p] === AT)) {
      tooMany = true;
    }
    for (let pre = 0; pre < 2; pre++) {
      let i = p;
      if (pre === 0) {
        if (s[i] !== QUOTE) {
          continue;
        }
        i++;
      }
      let j = -1;
      if (s[i] === BACKSLASH) {
        if (i + 1 < n && s[i + 1] <= 0x7e) {
          j = i + 2;
        }
      } else if (i < n && s[i] !== QUOTE) {
        j = i + 1;
      }
      if (j < 0) {
        continue;
      }
      const ends = s[j] === QUOTE ? [j, j + 1] : [j];
      for (const e of ends) {
        ways[e] += ways[p];
        most[e] = Math.max(most[e], most[p] + 1);
      }
    }
  }
  return { tooMany, steps: 8 * nodes - 4 + 2 * atQuote };
}

/**
 * Estimated PCRE2 JIT steps of the pattern after the look-aheads, for an address it accepts
 * (measured: 17–30 for short names, ~650 for a 255-byte name, 100–1,200 for address literals).
 * @param {string} bytes byte string
 * @returns {number}
 */
function restCost(bytes) {
  const domain = bytes.length - bytes.lastIndexOf('@') - 1;
  return bytes.endsWith(']') ? 17 + 12 * domain : 17 + 2.5 * domain;
}

/**
 * PHP filter_var($value, FILTER_VALIDATE_EMAIL): the address (as a string) when valid, else null
 * (PHP false). Scalars are converted as PHP converts them (phpString); arrays, objects, null and
 * undefined give null.
 * @param {unknown} value
 * @returns {string|null}
 */
export function phpValidateEmail(value) {
  if (value === null || value === undefined || typeof value === 'object' || typeof value === 'function'
    || typeof value === 'symbol') {
    return null;
  }
  const s = phpString(value);
  if (s === '' || byteLength(s) > MAX_BYTES) {
    return null;
  }
  const raw = utf8(s);
  let bytes = '';
  for (const b of raw) {
    bytes += String.fromCharCode(b);
  }
  if (!EMAIL_PATTERN.test(bytes)) {
    return null;
  }
  const { tooMany, steps } = localUnits(raw);
  if (tooMany || steps + restCost(bytes) > MATCH_LIMIT) {
    return null;
  }
  return s;
}

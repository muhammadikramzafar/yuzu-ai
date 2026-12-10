// @ts-check
/**
 * PHP semantics in JavaScript (spec/v0.3.md section 3). Ported code uses these helpers wherever
 * a PHP built-in and the JavaScript one disagree silently; reviews reject the raw built-in there.
 * Every helper is pinned by spec/fixtures/php.json (test/php-helpers.test.js).
 *
 * Conventions:
 * - PHP arrays are modelled as JS arrays (lists), plain objects or Maps (associative arrays).
 *   An empty plain object is an empty PHP array (a list), as json_decode('{}', true) gives [].
 * - PHP `false` returns for "failed" become `null` here (phpValidateInt, mbStrrpos, …).
 */

import { InvalidArgumentError } from './errors.js';
import { utf8 } from './bytes.js';

export { timingSafeEqual } from './bytes.js';

// ---------------------------------------------------------------------------------------------
// Strings
// ---------------------------------------------------------------------------------------------

/**
 * PHP strlen(): UTF-8 byte length.
 * @param {string} s
 * @returns {number}
 */
export function byteLength(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) {
      n += 1;
    } else if (c < 0x800) {
      n += 2;
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else {
        n += 3; // lone surrogate: TextEncoder writes U+FFFD (3 bytes)
      }
    } else {
      n += 3;
    }
  }
  return n;
}

/**
 * Code points of a string (astral characters are one element, as in mb_* functions).
 * @param {string} s
 * @returns {string[]}
 */
export function codePoints(s) {
  return Array.from(s);
}

/**
 * PHP mb_strlen() (UTF-8): number of code points.
 * @param {string} s
 * @returns {number}
 */
export function mbStrlen(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        i++;
      }
    }
    n++;
  }
  return n;
}

/**
 * PHP mb_substr($s, $start, $length) (UTF-8, PHP 8 semantics): code point offsets; a negative
 * start counts from the end; a negative length leaves that many characters off the end;
 * null length = to the end.
 * @param {string} s
 * @param {number} start
 * @param {number|null} [length]
 * @returns {string}
 */
export function mbSubstr(s, start, length = null) {
  const cps = Array.from(s);
  const n = cps.length;
  let from = start < 0 ? Math.max(0, n + start) : Math.min(start, n);
  let to;
  if (length === null || length === undefined) {
    to = n;
  } else if (length < 0) {
    to = Math.max(from, n + length);
  } else {
    to = Math.min(n, from + length);
  }
  if (from > n) {
    from = n;
  }
  return cps.slice(from, to).join('');
}

/**
 * PHP mb_strrpos($haystack, $needle, $offset): position (in code points) of the last
 * occurrence, or null (PHP false). A negative offset stops the search that many characters
 * from the end, as PHP. Throws InvalidArgumentError when the offset is outside the string
 * (PHP throws ValueError).
 * @param {string} haystack
 * @param {string} needle
 * @param {number} [offset]
 * @returns {number|null}
 */
export function mbStrrpos(haystack, needle, offset = 0) {
  const h = Array.from(haystack);
  const nd = Array.from(needle);
  const n = h.length;
  if (offset > n || -offset > n) {
    throw new InvalidArgumentError('mb_strrpos(): Argument #3 ($offset) must be contained in argument #1 ($haystack)');
  }
  let lo;
  let hi;
  if (offset >= 0) {
    lo = offset;
    hi = n - nd.length;
  } else {
    lo = 0;
    // PHP: with a negative offset the needle may start at most at n + offset (and must fit)
    hi = Math.min(n + offset, n - nd.length);
  }
  for (let i = hi; i >= lo; i--) {
    let ok = true;
    for (let k = 0; k < nd.length; k++) {
      if (h[i + k] !== nd[k]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      return i;
    }
  }
  return null;
}

const DEFAULT_TRIM = ' \t\n\r\0\x0B';

/**
 * The set of characters in a PHP trim() character list, with "a..z" ranges (php_charmask).
 * @param {string} chars
 * @returns {Set<string>}
 */
function charMask(chars) {
  const cps = Array.from(chars);
  const set = new Set();
  for (let i = 0; i < cps.length; i++) {
    if (i + 3 < cps.length && cps[i + 1] === '.' && cps[i + 2] === '.' && (cps[i + 3].codePointAt(0) ?? 0) >= (cps[i].codePointAt(0) ?? 0)) {
      const from = cps[i].codePointAt(0) ?? 0;
      const to = cps[i + 3].codePointAt(0) ?? 0;
      for (let c = from; c <= to; c++) {
        set.add(String.fromCodePoint(c));
      }
      i += 3;
    } else {
      set.add(cps[i]);
    }
  }
  return set;
}

/**
 * @param {string} s
 * @param {string} chars
 * @param {boolean} left
 * @param {boolean} right
 * @returns {string}
 */
function trimWith(s, chars, left, right) {
  if (chars === DEFAULT_TRIM) {
    let a = 0;
    let b = s.length;
    if (left) {
      while (a < b && DEFAULT_TRIM.includes(s[a])) {
        a++;
      }
    }
    if (right) {
      while (b > a && DEFAULT_TRIM.includes(s[b - 1])) {
        b--;
      }
    }
    return s.slice(a, b);
  }
  const mask = charMask(chars);
  const cps = Array.from(s);
  let a = 0;
  let b = cps.length;
  if (left) {
    while (a < b && mask.has(cps[a])) {
      a++;
    }
  }
  if (right) {
    while (b > a && mask.has(cps[b - 1])) {
      b--;
    }
  }
  return cps.slice(a, b).join('');
}

/**
 * PHP trim($s[, $chars]). Without $chars only " \t\n\r\0\x0B" are stripped (JS trim() also strips
 * NBSP, U+FEFF, U+2028…). Character lists support PHP's "a..z" ranges. Lists are matched per code
 * point (callers use ASCII lists, where that equals PHP's per-byte matching).
 * @param {string} s
 * @param {string} [chars]
 * @returns {string}
 */
export function phpTrim(s, chars = DEFAULT_TRIM) {
  return trimWith(s, chars, true, true);
}

/**
 * PHP ltrim().
 * @param {string} s
 * @param {string} [chars]
 * @returns {string}
 */
export function phpLtrim(s, chars = DEFAULT_TRIM) {
  return trimWith(s, chars, true, false);
}

/**
 * PHP rtrim().
 * @param {string} s
 * @param {string} [chars]
 * @returns {string}
 */
export function phpRtrim(s, chars = DEFAULT_TRIM) {
  return trimWith(s, chars, false, true);
}

/**
 * PHP 8 strtolower(): ASCII only.
 * @param {string} s
 * @returns {string}
 */
export function asciiLower(s) {
  return s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

/**
 * PHP 8 strtoupper(): ASCII only.
 * @param {string} s
 * @returns {string}
 */
export function asciiUpper(s) {
  return s.replace(/[a-z]+/g, (m) => m.toUpperCase());
}

/**
 * PHP 8 ucfirst(): ASCII only.
 * @param {string} s
 * @returns {string}
 */
export function asciiUcfirst(s) {
  const c = s.charCodeAt(0);
  return c >= 0x61 && c <= 0x7a ? s[0].toUpperCase() + s.slice(1) : s;
}

/**
 * PHP strcmp() / `<=>` on strings: compares UTF-8 bytes. Returns -1, 0 or 1.
 * (UTF-8 byte order equals code point order, which differs from JS `<` on UTF-16 units.)
 * @param {string} a
 * @param {string} b
 * @returns {-1|0|1}
 */
export function phpStrcmp(a, b) {
  if (a === b) {
    return 0;
  }
  const ba = utf8(a);
  const bb = utf8(b);
  const n = Math.min(ba.length, bb.length);
  for (let i = 0; i < n; i++) {
    if (ba[i] !== bb[i]) {
      return ba[i] < bb[i] ? -1 : 1;
    }
  }
  return ba.length === bb.length ? 0 : ba.length < bb.length ? -1 : 1;
}

/**
 * PHP explode($delimiter, $string, $limit): with a positive limit the last piece keeps the rest
 * (JS split() drops it); a negative limit removes that many pieces from the end; 0 counts as 1.
 * Throws InvalidArgumentError for an empty delimiter (PHP ValueError).
 * @param {string} delimiter
 * @param {string} s
 * @param {number} [limit]
 * @returns {string[]}
 */
export function phpExplode(delimiter, s, limit = Number.MAX_SAFE_INTEGER) {
  if (delimiter === '') {
    throw new InvalidArgumentError('explode(): Argument #1 ($separator) cannot be empty');
  }
  const parts = s.split(delimiter);
  if (limit < 0) {
    return parts.slice(0, Math.max(0, parts.length + limit));
  }
  const max = limit === 0 ? 1 : limit;
  if (parts.length <= max) {
    return parts;
  }
  const head = parts.slice(0, max - 1);
  head.push(parts.slice(max - 1).join(delimiter));
  return head;
}

/**
 * PHP number_format($num, $decimals, $decPoint, $thousandsSep). Rounds with phpRound(); "-0" is
 * written as "0", as PHP 8.
 * @param {number} num
 * @param {number} [decimals]
 * @param {string} [decPoint]
 * @param {string} [thousandsSep]
 * @returns {string}
 */
export function phpNumberFormat(num, decimals = 0, decPoint = '.', thousandsSep = ',') {
  const dec = Math.max(0, Math.trunc(decimals));
  const rounded = phpRound(num, dec);
  if (!Number.isFinite(rounded)) {
    return rounded > 0 ? 'inf' : rounded < 0 ? '-inf' : 'nan';
  }
  let fixed = Math.abs(rounded).toFixed(dec);
  const negative = rounded < 0 && /[1-9]/.test(fixed);
  const [intPart, frac] = fixed.split('.');
  let grouped = '';
  for (let i = 0; i < intPart.length; i++) {
    if (i > 0 && (intPart.length - i) % 3 === 0) {
      grouped += thousandsSep;
    }
    grouped += intPart[i];
  }
  fixed = grouped + (dec > 0 ? decPoint + frac : '');
  return (negative ? '-' : '') + fixed;
}

// ---------------------------------------------------------------------------------------------
// Numbers and casts
// ---------------------------------------------------------------------------------------------

const WS = ' \t\n\r\x0B\f';
const TWO63 = 9223372036854775808;

/**
 * PHP's is_numeric_string(): the numeric prefix of a string.
 * Leading whitespace (" \t\n\r\v\f") is allowed, then an optional sign, digits with an optional
 * fraction, an optional exponent; trailing whitespace is allowed (PHP 8).
 * @param {string} s
 * @returns {{ value: number, isFloat: boolean, whole: boolean }|null} null = no numeric prefix;
 *   whole = the entire string is numeric (is_numeric), else only a prefix ("12abc")
 */
function numericPrefix(s) {
  let i = 0;
  while (i < s.length && WS.includes(s[i])) {
    i++;
  }
  const start = i;
  if (s[i] === '+' || s[i] === '-') {
    i++;
  }
  const intStart = i;
  while (i < s.length && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57) {
    i++;
  }
  let digits = i - intStart;
  let isFloat = false;
  if (s[i] === '.') {
    const fracStart = i + 1;
    let j = fracStart;
    while (j < s.length && s.charCodeAt(j) >= 48 && s.charCodeAt(j) <= 57) {
      j++;
    }
    if (digits > 0 || j > fracStart) {
      digits += j - fracStart;
      i = j;
      isFloat = true;
    }
  }
  if (digits === 0) {
    return null;
  }
  if (s[i] === 'e' || s[i] === 'E') {
    let j = i + 1;
    if (s[j] === '+' || s[j] === '-') {
      j++;
    }
    const expStart = j;
    while (j < s.length && s.charCodeAt(j) >= 48 && s.charCodeAt(j) <= 57) {
      j++;
    }
    if (j > expStart) {
      i = j;
      isFloat = true;
    }
  }
  const text = s.slice(start, i);
  let k = i;
  while (k < s.length && WS.includes(s[k])) {
    k++;
  }
  const whole = k === s.length;
  const value = Number(text);
  if (!isFloat && Math.abs(value) >= TWO63) {
    isFloat = true; // integer overflow: PHP makes it a float
  }
  return { value, isFloat, whole };
}

/**
 * A float to PHP int (zend_dval_to_lval): NaN and ±INF → 0; out of the 64-bit range → modular
 * (PHP 8 on 64-bit platforms); otherwise truncated toward zero.
 * @param {number} d
 * @returns {number}
 */
function floatToInt(d) {
  if (!Number.isFinite(d)) {
    return 0;
  }
  if (Math.abs(d) < TWO63) {
    return Math.trunc(d) || 0;
  }
  // modular arithmetic as zend_dval_to_lval on 64-bit (dmod = fmod(d, 2^64), then two's complement)
  const two64 = 18446744073709551616n;
  let big = BigInt(Math.trunc(d)) % two64;
  if (big < 0n) {
    big += two64;
  }
  if (big >= 9223372036854775808n) {
    big -= two64;
  }
  return Number(big);
}

/**
 * Number of elements of a value used as a PHP array (list, plain object or Map).
 * @param {unknown} x
 * @returns {number|null} null when x is not an array-like value
 */
function arraySize(x) {
  if (Array.isArray(x)) {
    return x.length;
  }
  if (x instanceof Map) {
    return x.size;
  }
  if (isPlainObject(x)) {
    return Object.keys(/** @type {object} */ (x)).length;
  }
  return null;
}

/**
 * True for a plain object (object literal, JSON.parse result or Object.create(null)).
 * @param {unknown} x
 * @returns {x is Record<string, unknown>}
 */
export function isPlainObject(x) {
  if (x === null || typeof x !== 'object' || Array.isArray(x)) {
    return false;
  }
  const proto = Object.getPrototypeOf(x);
  return proto === null || proto === Object.prototype;
}

/**
 * PHP (int) cast: '12abc' → 12, 'abc' → 0, ' 7' → 7, '1e3' → 1000, '0x1A' → 0, true → 1,
 * null → 0, 3.99 → 3, NaN/INF → 0; a non-empty array → 1, an empty one → 0.
 * @param {unknown} x
 * @returns {number}
 */
export function phpInt(x) {
  if (x === null || x === undefined || x === false) {
    return 0;
  }
  if (x === true) {
    return 1;
  }
  if (typeof x === 'number') {
    return floatToInt(x);
  }
  if (typeof x === 'bigint') {
    return Number(BigInt.asIntN(64, x));
  }
  if (typeof x === 'string') {
    const p = numericPrefix(x);
    if (p === null) {
      return 0;
    }
    if (p.isFloat) {
      // strings use the capped conversion (zend_dval_to_lval_cap)
      if (Number.isNaN(p.value)) {
        return 0;
      }
      if (p.value >= TWO63) {
        return 9223372036854775807;
      }
      if (p.value <= -TWO63) {
        return -9223372036854775808;
      }
      return Math.trunc(p.value) || 0;
    }
    return p.value || 0;
  }
  const size = arraySize(x);
  if (size !== null) {
    return size > 0 ? 1 : 0;
  }
  return 1; // objects
}

/**
 * PHP (float) cast.
 * @param {unknown} x
 * @returns {number}
 */
export function phpFloat(x) {
  if (x === null || x === undefined || x === false) {
    return 0;
  }
  if (x === true) {
    return 1;
  }
  if (typeof x === 'number') {
    return x;
  }
  if (typeof x === 'bigint') {
    return Number(x);
  }
  if (typeof x === 'string') {
    const p = numericPrefix(x);
    return p === null ? 0 : p.value;
  }
  const size = arraySize(x);
  if (size !== null) {
    return size > 0 ? 1 : 0;
  }
  return 1;
}

/**
 * A float as PHP's (string) cast writes it (precision = 14, zend_gcvt): 0.1 + 0.2 → '0.3',
 * 1.0 → '1', 1e25 → '1.0E+25', 0.00001 → '1.0E-5', -0.0 → '-0', 1/3 → '0.33333333333333'.
 * @param {number} d
 * @returns {string}
 */
export function phpFloatToString(d) {
  return gcvt(d, 14, 'E');
}

/**
 * zend_gcvt()/smart_str_append_double() layout of a float with `precision` significant digits
 * (0 = shortest round-trip digits, as serialize_precision -1 with 17 as the layout width).
 * @param {number} d
 * @param {number} precision
 * @param {'E'|'e'} expChar
 * @returns {string}
 */
export function gcvt(d, precision, expChar) {
  if (Number.isNaN(d)) {
    return 'NAN';
  }
  if (!Number.isFinite(d)) {
    return d > 0 ? 'INF' : '-INF';
  }
  if (d === 0) {
    return Object.is(d, -0) ? '-0' : '0';
  }
  const negative = d < 0;
  const abs = Math.abs(d);
  // significant digits and decimal exponent
  const exp = precision === 0 ? abs.toExponential() : abs.toExponential(precision - 1);
  const [mant, e] = exp.split('e');
  let digits = mant.replace('.', '').replace(/0+$/, '');
  if (digits === '') {
    digits = '0';
  }
  const decpt = Number(e) + 1; // value = 0.DIGITS × 10^decpt
  const ndigit = precision === 0 ? 17 : precision;
  let out;
  if (decpt < 0 ? decpt < -3 : decpt > ndigit) {
    // exponential format: d.ddd E±x ("1.0E+25" when only one digit)
    const ex = decpt - 1;
    out = digits[0] + '.' + (digits.length > 1 ? digits.slice(1) : '0') + expChar + (ex < 0 ? '-' : '+') + Math.abs(ex);
  } else if (decpt <= 0) {
    out = '0.' + '0'.repeat(-decpt) + digits;
  } else if (digits.length <= decpt) {
    out = digits + '0'.repeat(decpt - digits.length);
  } else {
    out = digits.slice(0, decpt) + '.' + digits.slice(decpt);
  }
  return (negative ? '-' : '') + out;
}

/**
 * PHP (string) cast: true → '1', false/null → '', integers as digits, floats with
 * phpFloatToString(), arrays → 'Array'. A JS number that is a safe integer is taken as a PHP int.
 * @param {unknown} x
 * @returns {string}
 */
export function phpString(x) {
  if (x === null || x === undefined || x === false) {
    return '';
  }
  if (x === true) {
    return '1';
  }
  if (typeof x === 'string') {
    return x;
  }
  if (typeof x === 'number') {
    if (Number.isSafeInteger(x)) {
      return Object.is(x, -0) ? '-0' : String(x);
    }
    return phpFloatToString(x);
  }
  if (typeof x === 'bigint') {
    return x.toString();
  }
  if (arraySize(x) !== null) {
    return 'Array';
  }
  return String(x);
}

/**
 * PHP (bool) cast: '' and '0' are false, 0 and 0.0 are false, empty arrays are false, null is
 * false; everything else (NaN, '0.0', ' ', 'false') is true.
 * @param {unknown} x
 * @returns {boolean}
 */
export function phpBool(x) {
  if (x === null || x === undefined) {
    return false;
  }
  if (typeof x === 'boolean') {
    return x;
  }
  if (typeof x === 'number') {
    return x !== 0; // NaN is true in PHP, and NaN !== 0
  }
  if (typeof x === 'bigint') {
    return x !== 0n;
  }
  if (typeof x === 'string') {
    return x !== '' && x !== '0';
  }
  const size = arraySize(x);
  if (size !== null) {
    return size > 0;
  }
  return true;
}

/**
 * PHP round($x, $places) with half away from zero, after PHP's pre-rounding of the scaled value
 * to 15 significant digits (so round(1.955, 2) = 1.96 and round(0.285, 2) = 0.29, as PHP).
 * @param {number} x
 * @param {number} [places]
 * @returns {number}
 */
export function phpRound(x, places = 0) {
  if (!Number.isFinite(x) || x === 0) {
    return x;
  }
  const p = Math.trunc(places);
  const f = 10 ** Math.abs(p);
  let tmp = p >= 0 ? x * f : x / f;
  if (!Number.isFinite(tmp)) {
    return x;
  }
  // beyond 15 significant digits rounding is pointless (PHP returns the value unchanged)
  if (Math.abs(tmp) >= 1e15) {
    return x;
  }
  tmp = Number(tmp.toPrecision(15));
  const r = tmp >= 0 ? Math.floor(tmp + 0.5) : Math.ceil(tmp - 0.5);
  const out = p >= 0 ? r / f : r * f;
  return Number.isFinite(out) ? out : x;
}

/**
 * PHP is_numeric(): numbers, and strings that are entirely numeric (leading and trailing
 * whitespace allowed; no hex, no "1e", no "."); booleans and null are not numeric.
 * @param {unknown} x
 * @returns {boolean}
 */
export function phpIsNumeric(x) {
  if (typeof x === 'number' || typeof x === 'bigint') {
    return true;
  }
  if (typeof x !== 'string') {
    return false;
  }
  const p = numericPrefix(x);
  return p !== null && p.whole;
}

const FILTER_TRIM = ' \t\r\x0B\n';

/**
 * The string filter_var() sees for a scalar, or null for arrays and objects.
 * @param {unknown} x
 * @returns {string|null}
 */
function filterInput(x) {
  if (x === null || x === undefined || typeof x === 'string' || typeof x === 'boolean' || typeof x === 'number' || typeof x === 'bigint') {
    return phpString(x);
  }
  return null;
}

/**
 * PHP filter_var($x, FILTER_VALIDATE_INT[, ['options' => ['min_range' =>…, 'max_range' =>…]]]):
 * the int, or null (PHP false). Whitespace " \t\r\v\n" around is allowed; "+"/"-" sign; no
 * leading zeros ("01" fails, "0" and "-0" pass); no fraction or exponent; 64-bit range.
 * @param {unknown} x
 * @param {{ min?: number, max?: number }} [range]
 * @returns {number|null}
 */
export function phpValidateInt(x, range = {}) {
  const s0 = filterInput(x);
  if (s0 === null) {
    return null;
  }
  const s = phpTrim(s0, FILTER_TRIM);
  const m = /^([+-]?)(0|[1-9][0-9]*)$/.exec(s);
  if (!m) {
    return null;
  }
  const big = BigInt(m[1] + m[2]);
  if (big > 9223372036854775807n || big < -9223372036854775808n) {
    return null;
  }
  const n = Number(big) || 0;
  if ((range.min !== undefined && n < range.min) || (range.max !== undefined && n > range.max)) {
    return null;
  }
  return n;
}

/**
 * PHP filter_var($x, FILTER_VALIDATE_FLOAT): the float, or null (PHP false).
 * As PHP, a non-string scalar is cast to string first (phpString: a float with 14 significant
 * digits, so 0.1 + 0.2 gives 0.3 and INF fails), and an integer string is read as an int, then
 * made a float ("-0" → 0, while "-0.0" → -0).
 * @param {unknown} x
 * @returns {number|null}
 */
export function phpValidateFloat(x) {
  const s0 = filterInput(x);
  if (s0 === null) {
    return null;
  }
  const s = phpTrim(s0, FILTER_TRIM);
  if (!/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(s)) {
    return null;
  }
  const v = Number(s);
  if (!Number.isFinite(v)) {
    return null;
  }
  return /^[+-]?[0-9]+$/.test(s) ? v + 0 : v; // integer form: PHP has no -0 int
}

/**
 * PHP filter_var($x, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE): true for
 * "1", "true", "on", "yes"; false for "0", "false", "off", "no", ""; null otherwise
 * (case-insensitive, surrounding whitespace allowed). Arrays give null.
 * @param {unknown} x
 * @returns {boolean|null}
 */
export function phpValidateBool(x) {
  if (typeof x === 'boolean') {
    return x;
  }
  const s0 = filterInput(x);
  if (s0 === null) {
    return null;
  }
  const s = asciiLower(phpTrim(s0, FILTER_TRIM));
  if (s === '1' || s === 'true' || s === 'on' || s === 'yes') {
    return true;
  }
  if (s === '0' || s === 'false' || s === 'off' || s === 'no' || s === '') {
    return false;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Arrays
// ---------------------------------------------------------------------------------------------

/**
 * PHP array_is_list() for the JS shapes of a PHP array: arrays are lists; a plain object or Map
 * is a list when its keys are exactly 0, 1, … n-1 in order (an empty one is a list).
 * Scalars give false.
 * @param {unknown} x
 * @returns {boolean}
 */
export function phpIsList(x) {
  if (Array.isArray(x)) {
    return true;
  }
  /** @type {Iterable<unknown>|null} */
  let keys = null;
  if (x instanceof Map) {
    keys = x.keys();
  } else if (isPlainObject(x)) {
    keys = Object.keys(x);
  }
  if (keys === null) {
    return false;
  }
  let i = 0;
  for (const k of keys) {
    if (k !== i && k !== String(i)) {
      return false;
    }
    i++;
  }
  return true;
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * False for keys that must never be used on a plain object built from user data
 * (`__proto__`, `constructor`, `prototype`: spec/v0.3.md 19, item 35).
 * @param {unknown} key
 * @returns {boolean}
 */
export function safeKey(key) {
  return typeof key === 'string' ? !UNSAFE_KEYS.has(key) : typeof key === 'number';
}

/**
 * PHP array_unique() on a list of strings: the first occurrence is kept (string comparison).
 * @template T
 * @param {T[]} list
 * @returns {T[]}
 */
export function phpArrayUnique(list) {
  const seen = new Set();
  /** @type {T[]} */
  const out = [];
  for (const v of list) {
    const k = phpString(v);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(v);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------------------------

/**
 * gmdate('Y-m-d H:i:s', $sec): the stored UTC time format.
 * @param {number} sec Unix seconds
 * @returns {string}
 */
export function utcStamp(sec) {
  const d = new Date(Math.floor(sec) * 1000);
  const p = (/** @type {number} */ n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getUTCFullYear(), 4)}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

/**
 * strtotime($stamp . ' UTC') for a stored stamp "YYYY-MM-DD HH:MM:SS" (or "YYYY-MM-DD",
 * "YYYY-MM-DD HH:MM"): Unix seconds, or null when it isn't one (PHP false).
 * @param {string} stamp
 * @returns {number|null}
 */
export function parseUtcStamp(stamp) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(phpTrim(stamp));
  if (!m) {
    return null;
  }
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4] ?? '0', m[5] ?? '0', m[6] ?? '0'].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 24 || mi > 59 || s > 60) {
    return null;
  }
  return Math.floor(Date.UTC(y, mo - 1, d, h, mi, s) / 1000);
}

/**
 * Unix seconds from a runtime clock in milliseconds (time()).
 * @param {number} ms
 * @returns {number}
 */
export function unixSeconds(ms) {
  return Math.floor(ms / 1000);
}

// ---------------------------------------------------------------------------------------------
// Regular expressions (spec/v0.3.md 3.2): PCRE classes as JS `u`-flag pattern source
// ---------------------------------------------------------------------------------------------

/**
 * PCRE classes as pattern source for `u`/`v`-flag JS regular expressions. `*_CHARS` are the
 * class contents (to combine inside another class), the others complete classes or assertions.
 * U_ = PHP pattern with /u (UTF + UCP); A_ = PHP pattern without /u (ASCII).
 */
export const PCRE = Object.freeze({
  /** `\s` with /u: PCRE2 UCP space (JS `\s` also matches U+FEFF) */
  U_SPACE_CHARS: '\\t\\n\\x0B\\f\\r\\p{Z}',
  U_SPACE: '[\\t\\n\\x0B\\f\\r\\p{Z}]',
  U_NOT_SPACE: '[^\\t\\n\\x0B\\f\\r\\p{Z}]',
  /** `\d` with /u */
  U_DIGIT: '\\p{Nd}',
  /** `\w` with /u */
  U_WORD_CHARS: '\\p{L}\\p{N}_',
  U_WORD: '[\\p{L}\\p{N}_]',
  U_NOT_WORD: '[^\\p{L}\\p{N}_]',
  /** `\b` with /u, at the start and at the end of a word */
  U_WORD_START: '(?<![\\p{L}\\p{N}_])(?=[\\p{L}\\p{N}_])',
  U_WORD_END: '(?<=[\\p{L}\\p{N}_])(?![\\p{L}\\p{N}_])',
  /** `\b` with /u (either side) */
  U_BOUNDARY: '(?:(?<![\\p{L}\\p{N}_])(?=[\\p{L}\\p{N}_])|(?<=[\\p{L}\\p{N}_])(?![\\p{L}\\p{N}_]))',
  /**
   * `\p{Arabic}`. PCRE2 10.40+ (bundled with PHP 8.2+, and the system PCRE2 of current Linux
   * distributions) matches script names by Script_Extensions, so Common-script characters used
   * by Arabic (tatweel U+0640, Arabic comma U+060C, U+061F question mark…) match too. The spec's
   * `\p{Script=Arabic}` is the pre-10.40 behaviour (spec/v0.3-notes/F.md).
   */
  U_ARABIC: '\\p{Script_Extensions=Arabic}',
  /** `\s` without /u */
  A_SPACE_CHARS: ' \\t\\n\\x0B\\f\\r',
  A_SPACE: '[ \\t\\n\\x0B\\f\\r]',
  A_NOT_SPACE: '[^ \\t\\n\\x0B\\f\\r]',
  /** `\d` without /u */
  A_DIGIT: '[0-9]',
  /** `\w` without /u */
  A_WORD_CHARS: 'A-Za-z0-9_',
  A_WORD: '[A-Za-z0-9_]',
  A_NOT_WORD: '[^A-Za-z0-9_]',
  /** PCRE `$` without the D flag: the end, or before a final "\n" */
  END: '(?=\\n?$)',
});

/**
 * preg_split($pattern, $s, -1, PREG_SPLIT_NO_EMPTY): split, then drop empty pieces.
 * @param {RegExp} pattern
 * @param {string} s
 * @returns {string[]}
 */
export function splitNoEmpty(pattern, s) {
  return s.split(pattern).filter((p) => p !== '' && p !== undefined);
}

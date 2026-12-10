// @ts-check
/**
 * PHP json_encode()/json_decode() where the bytes matter (spec/v0.3.md 3.4).
 *
 * phpJsonEncode is used in exactly four places: the Index::put() content hash
 * (JSON_UNESCAPED_UNICODE), Cost::messageTokens() structured content and Settings::save()
 * (JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), and the `models:<provider>` cache in {state}.
 * HTTP response bodies use JSON.stringify.
 */

import { gcvt, isPlainObject, phpIsList } from './php.js';

export const JSON_HEX_TAG = 1;
export const JSON_HEX_AMP = 2;
export const JSON_HEX_APOS = 4;
export const JSON_HEX_QUOT = 8;
export const JSON_FORCE_OBJECT = 16;
export const JSON_UNESCAPED_SLASHES = 64;
export const JSON_UNESCAPED_UNICODE = 256;
export const JSON_PRESERVE_ZERO_FRACTION = 1024;
export const JSON_UNESCAPED_LINE_TERMINATORS = 2048;

/** PHP's default depth for json_encode and json_decode. */
export const JSON_MAX_DEPTH = 512;

class EncodeError extends Error {}

/**
 * @param {string} s
 * @param {number} flags
 * @returns {string}
 */
function encodeString(s, flags) {
  const unicode = (flags & JSON_UNESCAPED_UNICODE) !== 0;
  const slashes = (flags & JSON_UNESCAPED_SLASHES) !== 0;
  const lineTerminators = (flags & JSON_UNESCAPED_LINE_TERMINATORS) !== 0;
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdfff) {
      // a surrogate pair is one character; a lone surrogate is invalid UTF-8 for PHP
      const d = s.charCodeAt(i + 1);
      if (c > 0xdbff || !(d >= 0xdc00 && d <= 0xdfff)) {
        throw new EncodeError('Malformed UTF-8 characters');
      }
      if (unicode) {
        out += s[i] + s[i + 1];
      } else {
        out += '\\u' + c.toString(16) + '\\u' + d.toString(16);
      }
      i++;
      continue;
    }
    switch (c) {
      case 0x22: out += (flags & JSON_HEX_QUOT) ? '\\u0022' : '\\"'; continue;
      case 0x5c: out += '\\\\'; continue;
      case 0x2f: out += slashes ? '/' : '\\/'; continue;
      case 0x08: out += '\\b'; continue;
      case 0x0c: out += '\\f'; continue;
      case 0x0a: out += '\\n'; continue;
      case 0x0d: out += '\\r'; continue;
      case 0x09: out += '\\t'; continue;
      case 0x3c: out += (flags & JSON_HEX_TAG) ? '\\u003C' : '<'; continue;
      case 0x3e: out += (flags & JSON_HEX_TAG) ? '\\u003E' : '>'; continue;
      case 0x26: out += (flags & JSON_HEX_AMP) ? '\\u0026' : '&'; continue;
      case 0x27: out += (flags & JSON_HEX_APOS) ? '\\u0027' : "'"; continue;
    }
    if (c < 0x20) {
      out += '\\u' + c.toString(16).padStart(4, '0');
    } else if (c < 0x80) {
      out += s[i];
    } else if ((c === 0x2028 || c === 0x2029) && !lineTerminators) {
      out += '\\u' + c.toString(16);
    } else if (unicode) {
      out += s[i];
    } else {
      out += '\\u' + c.toString(16).padStart(4, '0');
    }
  }
  return out + '"';
}

/**
 * @param {number} n
 * @param {number} flags
 * @returns {string}
 */
function encodeNumber(n, flags) {
  if (!Number.isFinite(n)) {
    throw new EncodeError('Inf and NaN cannot be JSON encoded');
  }
  if (Number.isSafeInteger(n) && !Object.is(n, -0)) {
    return String(n);
  }
  // a PHP float: serialize_precision -1 (shortest round-trip digits), layout width 17
  const s = gcvt(n, 0, 'e');
  if ((flags & JSON_PRESERVE_ZERO_FRACTION) && /^-?\d+$/.test(s)) {
    return s + '.0';
  }
  return s;
}

/**
 * @param {unknown} value
 * @param {number} flags
 * @param {number} depth
 * @returns {string}
 */
function encode(value, flags, depth) {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (value === true) {
    return 'true';
  }
  if (value === false) {
    return 'false';
  }
  if (typeof value === 'string') {
    return encodeString(value, flags);
  }
  if (typeof value === 'number') {
    return encodeNumber(value, flags);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (depth >= JSON_MAX_DEPTH) {
    throw new EncodeError('Maximum stack depth exceeded');
  }
  /** @type {[string, unknown][]} */
  let entries;
  if (Array.isArray(value)) {
    entries = value.map((v, i) => [String(i), v]);
  } else if (value instanceof Map) {
    entries = Array.from(value.entries(), ([k, v]) => [String(k), v]);
  } else if (isPlainObject(value)) {
    entries = Object.entries(value);
  } else if (typeof value === 'object' && typeof (/** @type {{ toJSON?: unknown }} */ (value).toJSON) === 'function') {
    return encode(/** @type {{ toJSON: () => unknown }} */ (value).toJSON(), flags, depth);
  } else if (typeof value === 'object') {
    entries = Object.entries(value);
  } else {
    throw new EncodeError('Type is not supported');
  }
  const asList = !(flags & JSON_FORCE_OBJECT) && (Array.isArray(value) || phpIsList(value));
  if (asList) {
    return '[' + entries.map(([, v]) => encode(v, flags, depth + 1)).join(',') + ']';
  }
  return '{' + entries.map(([k, v]) => encodeString(k, flags) + ':' + encode(v, flags, depth + 1)).join(',') + '}';
}

/**
 * PHP json_encode($value, $flags): the same bytes as PHP for JSON data (strings, numbers,
 * booleans, null, arrays, plain objects, Maps). Returns false where PHP fails (a lone surrogate,
 * which PHP sees as invalid UTF-8; NaN/INF; depth over 512).
 *
 * - "/" is written as "\/" unless JSON_UNESCAPED_SLASHES;
 * - non-ASCII as \uXXXX (lower-case hex, surrogate pairs) unless JSON_UNESCAPED_UNICODE;
 * - U+2028/U+2029 always escaped unless JSON_UNESCAPED_LINE_TERMINATORS;
 * - safe integers as integers; other numbers as PHP floats (1e25 → 1.0e+25, 0.1 → 0.1);
 * - arrays, and plain objects or Maps whose keys are 0..n-1, as lists; an empty {} as [].
 * @param {unknown} value
 * @param {number} [flags]
 * @returns {string|false}
 */
export function phpJsonEncode(value, flags = 0) {
  try {
    return encode(value, flags, 0);
  } catch (e) {
    if (e instanceof EncodeError) {
      return false;
    }
    throw e;
  }
}

/**
 * Nesting depth of a JSON text (arrays and objects), ignoring brackets inside strings.
 * @param {string} s
 * @returns {number}
 */
function nestingDepth(s) {
  let depth = 0;
  let max = 0;
  let inString = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) {
        i++;
      } else if (c === 0x22) {
        inString = false;
      }
      continue;
    }
    if (c === 0x22) {
      inString = true;
    } else if (c === 0x5b || c === 0x7b) {
      depth++;
      if (depth > max) {
        max = depth;
      }
    } else if (c === 0x5d || c === 0x7d) {
      depth--;
    }
  }
  return max;
}

/**
 * True when a decoded JSON value holds a lone UTF-16 surrogate in a string or key.
 * @param {unknown} v
 * @returns {boolean}
 */
function hasLoneSurrogate(v) {
  if (typeof v === 'string') {
    return /\p{Cs}/u.test(v);
  }
  if (Array.isArray(v)) {
    return v.some(hasLoneSurrogate);
  }
  if (v !== null && typeof v === 'object') {
    return Object.entries(v).some(([k, x]) => hasLoneSurrogate(k) || hasLoneSurrogate(x));
  }
  return false;
}

/**
 * JSON.parse reviver: the integer literal "-0" becomes 0, as PHP decodes it to int(0).
 * @param {string} _key
 * @param {unknown} value
 * @param {{ source?: string }} [context] source text of a primitive (JSON.parse source access)
 * @returns {unknown}
 */
function intNegativeZero(_key, value, context) {
  return Object.is(value, -0) && context?.source === '-0' ? 0 : value;
}

/**
 * PHP json_decode($s, true): the decoded value, or null on any failure (syntax, 512 or more
 * nested arrays/objects, a lone surrogate such as "\ud800": JSON_ERROR_UTF16). Objects come back
 * as plain objects (JSON.parse keeps "__proto__" as an own key, so the result is safe to read;
 * never merge it into another object without safeKey()).
 * As in PHP, a valid "null" also gives null. The integer literal -0 decodes to 0 (a PHP int has no
 * negative zero), while -0.0 and -0e0 stay -0 (PHP floats); this uses JSON.parse's source text
 * (reviver context), and only runs when the text contains "-0".
 * @param {string} s
 * @returns {unknown}
 */
export function phpJsonDecode(s) {
  if (typeof s !== 'string' || s === '') {
    return null;
  }
  // PHP's default depth 512 counts the scalar level too: 511 nested arrays decode, 512 fail
  if (nestingDepth(s) >= JSON_MAX_DEPTH) {
    return null;
  }
  try {
    const value = s.includes('-0') ? JSON.parse(s, intNegativeZero) : JSON.parse(s);
    return hasLoneSurrogate(value) ? null : value;
  } catch {
    return null;
  }
}

// @ts-check
/**
 * The parts of an incoming request the API needs (port of Http\Request, spec/v0.3.md 6.1).
 * Adapters build it with fromWebRequest(); tests and hosts may construct it directly.
 */

import { asciiLower, asciiUpper, phpLtrim, phpRtrim, safeKey } from '../support/php.js';
import { utf8, utf8Decode, utf8DecodeStrict } from '../support/bytes.js';
import { phpJsonDecode } from '../support/json.js';
import { unmapIpv4 } from '../support/inet.js';

/** PHP reads php://input with this limit (Request::fromGlobals). */
export const MAX_BODY_BYTES = 65536;

/** PHP's max_input_vars default. */
const MAX_INPUT_VARS = 1000;

/** PHP's max_input_nesting_level default. */
const MAX_INPUT_NESTING = 64;

/**
 * @typedef {object} YuzuRequestInit
 * @property {string} method
 * @property {string} path
 * @property {Record<string, string>} [headers] names are lower-cased on construction
 * @property {string} [body]
 * @property {string} [ip] default '0.0.0.0'
 * @property {Record<string, unknown>} [query] the parsed query string (parseQuery), default {}
 * @property {boolean} [https] whether the request came over HTTPS, default false
 * @property {string|null} [country] ISO 3166-1 alpha-2 from a trusted host source; null = not set
 */

/** @type {(r: YuzuRequest) => void} */
let markInvalidUtf8;

/**
 * An incoming request. Immutable (frozen), like PHP's readonly properties.
 */
export class YuzuRequest {
  /** @type {boolean} the body bytes were not valid UTF-8: json() answers {} as PHP's json_decode fails */
  #invalidUtf8 = false;

  static {
    markInvalidUtf8 = (r) => {
      r.#invalidUtf8 = true;
    };
  }

  /**
   * @param {YuzuRequestInit} init
   */
  constructor(init) {
    /** @type {string} */
    this.method = init.method;
    /** @type {string} */
    this.path = init.path;
    /** @type {Readonly<Record<string, string>>} lower-case names (null-prototype object) */
    this.headers = lowerCaseHeaders(init.headers ?? {});
    /** @type {string} */
    this.body = init.body ?? '';
    /** @type {string} */
    this.ip = init.ip ?? '0.0.0.0';
    /** @type {Readonly<Record<string, unknown>>} */
    this.query = init.query ?? {};
    /** @type {boolean} */
    this.https = init.https ?? false;
    /** @type {string|null} */
    this.country = init.country ?? null;
    Object.freeze(this);
  }

  /**
   * A header by name (case-insensitive), null when absent.
   * @param {string} name
   * @returns {string|null}
   */
  header(name) {
    return this.headers[asciiLower(name)] ?? null;
  }

  /**
   * The JSON body: the decoded object or array (a top-level JSON list is returned as the array,
   * where field lookups find nothing, as in PHP), or {} when the body is not JSON, is a JSON
   * scalar, nests deeper than 512, or its bytes were not valid UTF-8 (PHP's json_decode fails).
   * @returns {Record<string, unknown>|unknown[]}
   */
  json() {
    if (this.#invalidUtf8) {
      return {};
    }
    const data = phpJsonDecode(this.body);
    return data !== null && typeof data === 'object' ? /** @type {Record<string, unknown>|unknown[]} */ (data) : {};
  }
}

/**
 * @param {Record<string, string>} headers
 * @returns {Readonly<Record<string, string>>}
 */
function lowerCaseHeaders(headers) {
  /** @type {Record<string, string>} */
  const out = Object.create(null);
  for (const [name, value] of Object.entries(headers)) {
    out[asciiLower(name)] = String(value);
  }
  return Object.freeze(out);
}

/**
 * @typedef {object} FromWebRequestOptions
 * @property {string} [basePath] the URL prefix Yuzu is mounted under, e.g. "/yuzu"
 * @property {string} [ip] the client address the adapter trusts; default '0.0.0.0'
 * @property {boolean} [https] default false
 * @property {string|null} [country] default null
 */

/**
 * Converts a Web Request mounted at basePath (spec 6.1, rules 1–7; every adapter goes through here).
 *
 * - path: the raw path text of `request.url` (between the authority and `?`/`#`), not
 *   percent-decoded and not re-parsed with `new URL()`. Note the Request constructor has already
 *   serialised the URL once (dot segments resolved, spaces and non-ASCII percent-encoded, `\` → `/`
 *   for http(s)): what was sent on the wire before that is not recoverable here. As in PHP's
 *   parse_url(), a path starting with `//` loses its first segment (read as an authority).
 * - basePath (trailing slashes removed) is stripped when the path starts with it, as PHP's
 *   str_starts_with(): base "/yuzu" also strips from "/yuzu-admin" ("/-admin").
 * - headers: lower-case names, repeats as Headers joins them (", "; undici joins `cookie` with "; ").
 * - body: at most 65,536 bytes; the stream is cancelled once the cap is reached. Invalid UTF-8
 *   is kept as text with U+FFFD and makes json() answer {}.
 * - query: parseQuery() of the raw query string.
 * @param {Request} request
 * @param {FromWebRequestOptions} [opts]
 * @returns {Promise<YuzuRequest>}
 */
export async function fromWebRequest(request, opts = {}) {
  const { path: rawPath, query: rawQuery } = splitUrl(request.url);
  let uri = phpParseUrlPath(rawPath, rawQuery);
  const base = phpRtrim(opts.basePath ?? '', '/');
  if (base !== '' && uri.startsWith(base)) {
    uri = uri.slice(base.length);
  }

  /** @type {Record<string, string>} */
  const headers = Object.create(null);
  for (const [name, value] of request.headers) {
    const key = asciiLower(name);
    // Headers iteration yields each name once, except set-cookie (not a request header)
    headers[key] = key in headers ? headers[key] + ', ' + value : value;
  }

  const bytes = await readCapped(request.body, MAX_BODY_BYTES);
  const strict = utf8DecodeStrict(bytes);

  const req = new YuzuRequest({
    method: asciiUpper(request.method),
    path: '/' + phpLtrim(uri, '/'),
    headers,
    body: strict ?? utf8Decode(bytes),
    ip: unmapIpv4(opts.ip ?? '0.0.0.0'),
    query: parseQuery(rawQuery ?? ''),
    https: opts.https ?? false,
    country: opts.country ?? null,
  });
  if (strict === null) {
    markInvalidUtf8(req);
  }
  return req;
}

/**
 * Splits an absolute URL's text into its raw path and query, without normalising anything.
 * @param {string} url
 * @returns {{ path: string, query: string|null }}
 */
function splitUrl(url) {
  let rest = url;
  const hash = rest.indexOf('#');
  if (hash !== -1) {
    rest = rest.slice(0, hash);
  }
  /** @type {string|null} */
  let query = null;
  const q = rest.indexOf('?');
  if (q !== -1) {
    query = rest.slice(q + 1);
    rest = rest.slice(0, q);
  }
  const scheme = rest.indexOf('://');
  if (scheme !== -1) {
    const slash = rest.indexOf('/', scheme + 3);
    rest = slash === -1 ? '' : rest.slice(slash);
  }
  return { path: rest, query };
}

/**
 * (string) parse_url($uri, PHP_URL_PATH) for a request target (path, then "?query" when present),
 * with the PHP 8.2 quirks a path can hit (checked against php.exe; false and null become ''):
 * - a leading "//" starts an authority, dropped up to the next "/" ("//foo/bar" → "/bar",
 *   "//foo" → ''); "//" alone or "///…" fail;
 * - the first ":" of the target, when it is in the path and followed by 1–5 digits and then "/" or
 *   the end of the target, is read as a port and parse_url fails ("/yuzu/x:1" → '',
 *   "/a:1?x" → "/a:1", "/a:123456" → "/a:123456").
 * @param {string} path
 * @param {string|null} query the raw query, null when the target has no "?"
 * @returns {string}
 */
function phpParseUrlPath(path, query) {
  if (path.startsWith('//')) {
    if (path.length === 2 || path[2] === '/') {
      return '';
    }
    const slash = path.indexOf('/', 2);
    return slash === -1 ? '' : path.slice(slash);
  }
  const colon = path.indexOf(':');
  if (colon !== -1) {
    const m = /^[0-9]{1,5}/.exec(path.slice(colon + 1));
    if (m !== null) {
      const after = colon + 1 + m[0].length;
      if (path[after] === '/' || (after === path.length && query === null)) {
        return '';
      }
    }
  }
  return path;
}

/**
 * Reads at most `cap` bytes of a body stream, then cancels it (the rest is never pulled).
 * @param {ReadableStream<Uint8Array>|null} body
 * @param {number} cap
 * @returns {Promise<Uint8Array>}
 */
async function readCapped(body, cap) {
  if (body === null) {
    return new Uint8Array(0);
  }
  const reader = body.getReader();
  const out = new Uint8Array(cap);
  let len = 0;
  try {
    while (len < cap) {
      const { done, value } = await reader.read();
      if (done) {
        return out.slice(0, len);
      }
      const take = Math.min(value.length, cap - len);
      out.set(take === value.length ? value : value.subarray(0, take), len);
      len += take;
    }
    await reader.cancel().catch(() => {});
    return out;
  } finally {
    reader.releaseLock();
  }
}

// ---------------------------------------------------------------------------------------------
// parse_str() / $_GET (main/php_variables.c: php_default_treat_data + php_register_variable_ex)
// ---------------------------------------------------------------------------------------------

/**
 * A PHP array while parsing: insertion-ordered keys and the next free index. Integer-like keys
 * ("5", "-3") are already in PHP's canonical decimal form, so one Map key stands for one PHP key.
 * @typedef {{ map: Map<string, PhpValue>, next: bigint|null }} PhpArray
 * @typedef {string|PhpArray} PhpValue
 */

const LONG_MAX = 9223372036854775807n;
const LONG_MIN = -9223372036854775808n;

/**
 * @returns {PhpArray}
 */
function newArray() {
  return { map: new Map(), next: null }; // array_init(): nNextFreeElement = ZEND_LONG_MIN
}

/**
 * The integer a PHP symtable key turns into (ZEND_HANDLE_NUMERIC_STR), or null.
 * @param {string} key
 * @returns {bigint|null}
 */
function numericKey(key) {
  if (!/^(0|-?[1-9][0-9]{0,19})$/.test(key)) {
    return null;
  }
  const n = BigInt(key);
  return n > LONG_MAX || n < LONG_MIN ? null : n;
}

/**
 * Keeps PHP's nNextFreeElement: the first integer key, or one at or above it, moves it to key + 1
 * (so `a[-5]=1&a[]=2` appends at -4, as parse_str does on PHP 8.2).
 * @param {PhpArray} arr
 * @param {string} key
 */
function bumpNext(arr, key) {
  const n = numericKey(key);
  if (n !== null && (arr.next === null || n >= arr.next)) {
    arr.next = n < LONG_MAX ? n + 1n : LONG_MAX;
  }
}

/**
 * zend_hash_next_index_insert: the next free integer key, or null when the array is full.
 * @param {PhpArray} arr
 * @returns {string|null}
 */
function nextKey(arr) {
  const k = String(arr.next ?? 0n);
  return arr.map.has(k) ? null : k;
}

/**
 * PHP urldecode() over bytes: '+' is a space, %XX (two hex digits) a byte, any other '%' literal.
 * The bytes are read as UTF-8 with U+FFFD for invalid sequences (PHP would keep the raw bytes).
 * @param {string} s
 * @returns {string}
 */
function urlDecode(s) {
  if (!/[%+]/.test(s)) {
    return s;
  }
  const src = utf8(s);
  const out = new Uint8Array(src.length);
  let j = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === 0x2b) {
      out[j++] = 0x20;
    } else if (c === 0x25 && isHex(src[i + 1]) && isHex(src[i + 2])) {
      out[j++] = (hexVal(src[i + 1]) << 4) | hexVal(src[i + 2]);
      i += 2;
    } else {
      out[j++] = c;
    }
  }
  return utf8Decode(out.subarray(0, j));
}

/**
 * @param {number|undefined} c
 * @returns {boolean}
 */
function isHex(c) {
  return c !== undefined && ((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66));
}

/**
 * @param {number} c
 * @returns {number}
 */
function hexVal(c) {
  return c <= 0x39 ? c - 0x30 : (c | 0x20) - 0x57;
}

/**
 * C isspace() in the "C" locale: space, TAB, LF, VT, FF, CR.
 * @param {number} c
 * @returns {boolean}
 */
function isSpace(c) {
  return c === 0x20 || (c >= 0x09 && c <= 0x0d);
}

/**
 * php_register_variable_ex's name parsing: the top-level name and the bracket keys
 * (null = "[]", append). Returns null to skip the variable, or { drop } when the nesting limit
 * removes the whole top-level variable.
 * @param {string} name the decoded name, already cut at its first NUL
 * @returns {{ top: string, keys: (string|null)[] } | { drop: string } | null}
 */
function parseName(name) {
  let start = 0;
  while (name.charCodeAt(start) === 0x20) {
    start++;
  }
  const s = name.slice(start);
  let top = '';
  let p = 0;
  for (; p < s.length; p++) {
    const c = s[p];
    if (c === ' ' || c === '.') {
      top += '_';
    } else if (c === '[') {
      break;
    } else {
      top += c;
    }
  }
  if (top === '') {
    return null;
  }
  if (p === s.length) {
    return { top, keys: [] };
  }
  /** @type {(string|null)[]} */
  const keys = [];
  let ip = p; // at a '['
  let nest = 0;
  for (;;) {
    if (++nest > MAX_INPUT_NESTING) {
      return { drop: top };
    }
    ip++;
    const indexStart = ip;
    if (isSpace(s.charCodeAt(ip))) { // isspace(): one whitespace character is skipped
      ip++;
    }
    /** @type {string|null} */
    let key;
    if (s[ip] === ']') {
      key = null;
    } else {
      const close = s.indexOf(']', ip);
      if (close === -1) {
        // not an index: at the first level the '[' and the rest become part of the name
        if (keys.length === 0) {
          top += '_' + s.slice(indexStart).replace(/[ .[]/g, '_');
        }
        return { top, keys };
      }
      key = s.slice(indexStart, close);
      ip = close;
    }
    keys.push(key);
    ip++;
    if (s[ip] !== '[') {
      return { top, keys };
    }
  }
}

/**
 * Registers one variable into the result (php_register_variable_ex on a PHP array).
 * @param {PhpArray} root
 * @param {string} name
 * @param {string} value
 */
function register(root, name, value) {
  const nul = name.indexOf('\0');
  const parsed = parseName(nul === -1 ? name : name.slice(0, nul));
  if (parsed === null) {
    return;
  }
  if ('drop' in parsed) {
    root.map.delete(parsed.drop);
    return;
  }
  const { top, keys } = parsed;
  // prototype pollution guard (spec 19, item 35): drop the variable when any key is unsafe
  if (!safeKey(top) || keys.some((k) => k !== null && !safeKey(k))) {
    return;
  }
  if (keys.length === 0) {
    setKey(root, top, value);
    return;
  }
  let arr = root;
  /** @type {string|null} */
  let index = top;
  for (const key of keys) {
    // descend into arr[index] (created, or replaced when not an array)
    /** @type {PhpArray} */
    let child;
    if (index === null) {
      const k = nextKey(arr);
      if (k === null) {
        return;
      }
      child = newArray();
      arr.map.set(k, child);
      bumpNext(arr, k);
    } else {
      const existing = arr.map.get(index);
      if (existing !== undefined && typeof existing !== 'string') {
        child = existing;
      } else {
        child = newArray();
        setKey(arr, index, child);
      }
    }
    arr = child;
    index = key;
  }
  if (index === null) {
    const k = nextKey(arr);
    if (k !== null) {
      arr.map.set(k, value);
      bumpNext(arr, k);
    }
  } else {
    setKey(arr, index, value);
  }
}

/**
 * @param {PhpArray} arr
 * @param {string} key
 * @param {PhpValue} value
 */
function setKey(arr, key, value) {
  arr.map.set(key, value);
  bumpNext(arr, key);
}

/**
 * A PHP array as JavaScript: a list (keys 0..n-1 in order) as an array, anything else as a
 * null-prototype object (integer-like keys then come first, in JavaScript's order).
 * @param {PhpArray} arr
 * @param {boolean} topLevel
 * @returns {Record<string, unknown>|unknown[]}
 */
function toJs(arr, topLevel) {
  if (!topLevel) {
    let i = 0;
    let list = true;
    for (const k of arr.map.keys()) {
      if (k !== String(i++)) {
        list = false;
        break;
      }
    }
    if (list) {
      return Array.from(arr.map.values(), (v) => (typeof v === 'string' ? v : toJs(v, false)));
    }
  }
  /** @type {Record<string, unknown>} */
  const out = Object.create(null);
  for (const [k, v] of arr.map) {
    out[k] = typeof v === 'string' ? v : toJs(v, false);
  }
  return out;
}

/**
 * PHP parse_str() / $_GET of a raw query string (without the "?"):
 * `a=1&a=2` → { a: '2' }; `a[]=1&a[]=2` → { a: ['1', '2'] }; `a[x]=1` → { a: { x: '1' } };
 * '.' and ' ' in top-level names become '_'; '+' and %XX decoded as urldecode(); bracket keys
 * nest (`a[x][y]`), up to 64 levels (deeper drops the whole variable); at most 1,000 variables
 * (the rest ignored); names cut at a NUL; empty names skipped; an unterminated '[' turns into '_'.
 *
 * Differences from PHP, by design: names or keys `__proto__`, `constructor`, `prototype` drop the
 * variable; objects are null-prototype; integer-like keys of a non-list array come first in
 * JavaScript order; invalid UTF-8 after decoding becomes U+FFFD.
 * @param {string} qs
 * @returns {Record<string, unknown>}
 */
export function parseQuery(qs) {
  const root = newArray();
  let count = 0;
  for (const part of qs.split('&')) {
    if (part === '') {
      continue; // strtok() skips empty tokens
    }
    if (++count > MAX_INPUT_VARS) {
      break;
    }
    const eq = part.indexOf('=');
    const name = eq === -1 ? part : part.slice(0, eq);
    const value = eq === -1 ? '' : urlDecode(part.slice(eq + 1));
    register(root, urlDecode(name), value);
  }
  return /** @type {Record<string, unknown>} */ (toJs(root, true));
}

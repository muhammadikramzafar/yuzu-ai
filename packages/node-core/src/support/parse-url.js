// @ts-check
/**
 * Port of PHP's parse_url() (ext/standard/url.c, php_url_parse_ex2, PHP 8.x), for the components
 * Yuzu reads. PHP works on bytes: the port runs on the UTF-8 bytes of the input (as a one-byte-
 * per-unit string), so length limits such as "a port has at most 5 characters" count bytes as
 * PHP does, and decodes each component back to text. Pinned by spec/fixtures/url.json
 * (`parse_url` group, generated from PHP).
 *
 * Quirks kept on purpose (they are PHP's): a port above 65535 or a non-numeric port fails the
 * whole URL; "//host/x" gives a host without a scheme; "host:80" is read as a host and port;
 * "?" or "#" at the end give an empty query or fragment (PHP 8); control characters in a
 * component become "_".
 */

/**
 * @typedef {object} ParsedUrl
 * @property {string} [scheme]
 * @property {string} [host]
 * @property {number} [port]
 * @property {string} [user]
 * @property {string} [pass]
 * @property {string} [path]
 * @property {string} [query]
 * @property {string} [fragment]
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

/**
 * UTF-8 bytes of a string as a string of code units 0..255.
 * @param {string} s
 * @returns {string}
 */
function toBinary(s) {
  // ASCII fast path
  if (!/[^\x00-\x7f]/.test(s)) {
    return s;
  }
  const bytes = encoder.encode(s);
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return out;
}

/**
 * Back from a binary string to text (UTF-8, invalid sequences replaced).
 * @param {string} b
 * @returns {string}
 */
function fromBinary(b) {
  if (!/[^\x00-\x7f]/.test(b)) {
    return b;
  }
  const bytes = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) {
    bytes[i] = b.charCodeAt(i);
  }
  return decoder.decode(bytes);
}

/**
 * php_replace_controlchars_ex(): every byte iscntrl() (0x00-0x1F, 0x7F) becomes "_".
 * @param {string} s
 * @returns {string}
 */
function ctrl(s) {
  return s.replace(/[\x00-\x1f\x7f]/g, '_');
}

/** @param {string} c */
const isDigit = (c) => c !== undefined && c >= '0' && c <= '9';
/** @param {string} c */
const isAlpha = (c) => c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'));

/**
 * C strtol(buf, &end, 10) on a short port buffer: [value, consumed anything].
 * @param {string} buf
 * @returns {[number, boolean]}
 */
function strtol(buf) {
  const m = /^[ \t\n\v\f\r]*([+-]?)([0-9]+)/.exec(buf);
  if (!m) {
    return [0, false];
  }
  const v = Number(m[2]);
  return [m[1] === '-' ? -v : v, true];
}

/**
 * PHP parse_url($url): the components, or null where PHP returns false.
 * @param {string} url
 * @returns {ParsedUrl|null}
 */
export function parseUrl(url) {
  const str = toBinary(url);
  const raw = parseBinary(str);
  if (raw === null) {
    return null;
  }
  /** @type {ParsedUrl} */
  const out = {};
  for (const key of /** @type {const} */ (['scheme', 'host', 'user', 'pass', 'path', 'query', 'fragment'])) {
    const v = raw[key];
    if (v !== undefined) {
      out[key] = fromBinary(v);
    }
  }
  if (raw.port !== undefined) {
    out.port = raw.port;
  }
  // PHP's array order: scheme, host, port, user, pass, path, query, fragment
  /** @type {ParsedUrl} */
  const ordered = {};
  for (const key of /** @type {const} */ (['scheme', 'host', 'port', 'user', 'pass', 'path', 'query', 'fragment'])) {
    if (out[key] !== undefined) {
      /** @type {any} */ (ordered)[key] = out[key];
    }
  }
  return ordered;
}

/**
 * The byte-level parser (php_url_parse_ex2).
 * @param {string} str binary string
 * @returns {ParsedUrl|null}
 */
function parseBinary(str) {
  /** @type {ParsedUrl} */
  const ret = {};
  const ue = str.length;
  let s = 0;
  let hasPort = false;
  /**
   * strcspn from `from` up to the end.
   * @param {number} from
   * @param {string} chars
   */
  const cspn = (from, chars) => {
    let i = from;
    while (i < ue && !chars.includes(str[i])) {
      i++;
    }
    return i;
  };

  /** @type {'port'|'host'|'path'|'start'} */
  let next = 'start';
  let e = str.indexOf(':');

  if (e !== -1 && e !== 0) {
    // parse scheme: validate it
    let valid = true;
    for (let p = 0; p < e; p++) {
      const c = str[p];
      if (!isAlpha(c) && !isDigit(c) && c !== '+' && c !== '.' && c !== '-') {
        valid = false;
        if (e + 1 < ue && e < cspn(s, '?#')) {
          next = 'port';
        } else if (s + 1 < ue && str[s] === '/' && str[s + 1] === '/') {
          s += 2;
          e = -1;
          next = 'host';
        } else {
          next = 'path';
        }
        break;
      }
    }
    if (valid) {
      if (e + 1 === ue) {
        // only the scheme is there
        ret.scheme = ctrl(str.slice(s, e));
        return ret;
      }
      if (str[e + 1] !== '/') {
        // "a.com:80" is a host and port; mailto: and other schemes need no "/"
        let p = e + 1;
        while (p < ue && isDigit(str[p])) {
          p++;
        }
        if ((p === ue || str[p] === '/') && p - e < 7) {
          next = 'port';
        } else {
          ret.scheme = ctrl(str.slice(s, e));
          s = e + 1;
          next = 'path';
        }
      } else {
        ret.scheme = ctrl(str.slice(s, e));
        if (e + 2 < ue && str[e + 2] === '/') {
          s = e + 3;
          next = 'host';
          if (ret.scheme.toLowerCase() === 'file' && e + 3 < ue && str[e + 3] === '/') {
            // file:///c:/dir (Windows drive letters)
            if (e + 5 < ue && str[e + 5] === ':') {
              s = e + 4;
            }
            next = 'path';
          }
        } else {
          s = e + 1;
          next = 'path';
        }
      }
    }
  } else if (e === 0) {
    next = 'port';
  } else if (s + 1 < ue && str[s] === '/' && str[s + 1] === '/') {
    s += 2;
    next = 'host';
  } else {
    next = 'path';
  }

  if (next === 'port') {
    const p = e + 1;
    let pp = p;
    while (pp < ue && pp - p < 6 && isDigit(str[pp])) {
      pp++;
    }
    if (pp - p > 0 && pp - p < 6 && (pp === ue || str[pp] === '/')) {
      const [port, ok] = strtol(str.slice(p, pp));
      if (ok && port >= 0 && port <= 65535) {
        hasPort = true;
        ret.port = port;
        if (s + 1 < ue && str[s] === '/' && str[s + 1] === '/') {
          s += 2;
        }
      } else {
        return null;
      }
    } else if (p === pp && pp === ue) {
      return null;
    } else if (s + 1 < ue && str[s] === '/' && str[s + 1] === '/') {
      s += 2;
    } else {
      next = 'path';
    }
    if (next === 'port') {
      next = 'host';
    }
  }

  if (next === 'host') {
    e = cspn(s, '/?#');
    // user and password
    const at = str.lastIndexOf('@', e - 1);
    if (at >= s) {
      const colon = str.indexOf(':', s);
      if (colon !== -1 && colon < at) {
        ret.user = ctrl(str.slice(s, colon));
        ret.pass = ctrl(str.slice(colon + 1, at));
      } else {
        ret.user = ctrl(str.slice(s, at));
      }
      s = at + 1;
    }
    /** @type {number} */
    let p;
    if (s < ue && str[s] === '[' && str[e - 1] === ']') {
      // an IPv6 literal: no port scan inside it
      p = e;
    } else {
      const colon = str.lastIndexOf(':', e - 1);
      if (colon >= s) {
        p = colon;
        if (!hasPort) {
          const from = colon + 1;
          if (e - from > 5) {
            return null;
          } else if (e - from > 0) {
            const [port, ok] = strtol(str.slice(from, e));
            if (ok && port >= 0 && port <= 65535) {
              hasPort = true;
              ret.port = port;
            } else {
              return null;
            }
          }
        }
      } else {
        p = e;
      }
    }
    if (p - s < 1) {
      return null;
    }
    ret.host = ctrl(str.slice(s, p));
    if (e === ue) {
      return ret;
    }
    s = e;
  }

  // just_path
  let end = ue;
  const hash = str.indexOf('#', s);
  if (hash !== -1 && hash < end) {
    ret.fragment = hash + 1 < end ? ctrl(str.slice(hash + 1, end)) : '';
    end = hash;
  }
  const q = str.indexOf('?', s);
  if (q !== -1 && q < end) {
    ret.query = q + 1 < end ? ctrl(str.slice(q + 1, end)) : '';
    end = q;
  }
  if (s < end || s === ue) {
    ret.path = ctrl(str.slice(s, end));
  }
  return ret;
}

/**
 * parse_url($url, PHP_URL_HOST) etc.: one component, or null when absent or unparseable.
 * @template {keyof ParsedUrl} K
 * @param {string} url
 * @param {K} component
 * @returns {ParsedUrl[K]|null}
 */
export function parseUrlComponent(url, component) {
  const p = parseUrl(url);
  if (p === null) {
    return null;
  }
  const v = p[component];
  return v === undefined ? null : v;
}

/**
 * PHP rawurldecode() on the UTF-8 bytes of a string, as a binary string (one code unit per byte:
 * "%E9" gives "\xE9"; "+" stays "+").
 * @param {string} s
 * @returns {string}
 */
export function rawurldecodeBinary(s) {
  return toBinary(s).replace(/%([0-9A-Fa-f]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * PHP urldecode() as a binary string ("+" is a space).
 * @param {string} s
 * @returns {string}
 */
export function urldecodeBinary(s) {
  return toBinary(s).replace(/\+/g, ' ').replace(/%([0-9A-Fa-f]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}

export { toBinary, fromBinary };

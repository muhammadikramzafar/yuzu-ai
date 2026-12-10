// @ts-check
/**
 * Port of Support\Text (packages/php-core/src/Support/Text.php). Pinned by spec/fixtures/text.json
 * (test/text.test.js) and the `pages`, `no_info` and `messages` groups of spec/fixtures/core.json.
 */

import { PCRE, asciiLower, phpTrim } from './php.js';

const CLEAN = /[^\P{C}\n\t]+/gu;
// '~^/[^\s?#]{0,250}$~u': PCRE's `$` (no D flag) also matches before a final "\n"
const PAGE = new RegExp(`^/[^${PCRE.U_SPACE_CHARS}?#]{0,250}\\n?$`, 'u');
const ARABIC = new RegExp(PCRE.U_ARABIC, 'u');

/**
 * The scheme, host and port parts of PHP's parse_url() (ext/standard/url.c,
 * php_url_parse_ex2), enough for Text.origin(). null where parse_url() returns false.
 * The full port of parse_url() is support/parse-url.js (package N3).
 * @param {string} str
 * @returns {{ scheme?: string, host?: string, port?: number }|null}
 */
function parseUrlAuthority(str) {
  /** @type {{ scheme?: string, host?: string, port?: number }} */
  const ret = {};
  const ue = str.length;
  let s = 0;
  let hasPort = false;
  const isDigit = (/** @type {number} */ i) => i < ue && str.charCodeAt(i) >= 48 && str.charCodeAt(i) <= 57;
  const isAlnum = (/** @type {number} */ i) => /^[A-Za-z0-9]$/.test(str[i]);
  const ctrl = (/** @type {string} */ v) => v.replace(/[\x00-\x1f\x7f]/g, '_');
  const cspn = (/** @type {number} */ from, /** @type {string} */ chars) => {
    let i = from;
    while (i < ue && !chars.includes(str[i])) {
      i++;
    }
    return i;
  };
  /**
   * C strtol(buf, &end, 10) on a port buffer: [value, consumed anything].
   * @param {string} buf
   * @returns {[number, boolean]}
   */
  const strtol = (buf) => {
    const m = /^[ \t\n\v\f\r]*([+-]?)([0-9]+)/.exec(buf);
    if (!m) {
      return [0, false];
    }
    const v = Number(m[2]);
    return [m[1] === '-' ? -v : v, true];
  };
  /** @type {'port'|'host'|'path'|null} */
  let next = null;
  let e = str.indexOf(':');
  if (e > 0) {
    for (let p = 0; p < e; p++) {
      if (!isAlnum(p) && str[p] !== '+' && str[p] !== '.' && str[p] !== '-') {
        if (e + 1 < ue && e < cspn(s, '?#')) {
          next = 'port';
        } else if (s + 1 < ue && str[s] === '/' && str[s + 1] === '/') {
          s += 2;
          e = -1;
          next = 'host';
        } else {
          return ret; // just_path
        }
        break;
      }
    }
    if (next === null) {
      if (e + 1 === ue) {
        ret.scheme = ctrl(str.slice(s, e));
        return ret;
      }
      if (str[e + 1] !== '/') {
        let p = e + 1;
        while (isDigit(p)) {
          p++;
        }
        if ((p === ue || str[p] === '/') && p - e < 7) {
          next = 'port';
        } else {
          ret.scheme = ctrl(str.slice(s, e));
          return ret; // just_path
        }
      } else {
        ret.scheme = ctrl(str.slice(s, e));
        if (e + 2 < ue && str[e + 2] === '/') {
          s = e + 3;
          if (asciiLower(ret.scheme) === 'file' && e + 3 < ue && str[e + 3] === '/') {
            return ret; // just_path
          }
          next = 'host';
        } else {
          return ret; // just_path
        }
      }
    }
  } else if (e === 0) {
    next = 'port';
  } else if (s + 1 < ue && str[s] === '/' && str[s + 1] === '/') {
    s += 2;
    next = 'host';
  } else {
    return ret;
  }

  if (next === 'port') {
    const p = e + 1;
    let pp = p;
    while (pp < ue && pp - p < 6 && isDigit(pp)) {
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
      return ret; // just_path
    }
  }

  // parse_host
  e = cspn(s, '/?#');
  const at = str.lastIndexOf('@', e - 1);
  if (at >= s) {
    s = at + 1;
  }
  /** @type {number} */
  let p;
  const colon = str.lastIndexOf(':', e - 1);
  if (s < ue && str[s] === '[' && str[e - 1] === ']') {
    p = e;
  } else if (colon >= s) {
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
  if (p - s < 1) {
    return null;
  }
  ret.host = ctrl(str.slice(s, p));
  return ret;
}

/** Port of Support\Text. */
export class Text {
  /**
   * Visitor input: remove control characters (keep newlines and tabs), trim.
   * @param {string} s
   * @returns {string}
   */
  static clean(s) {
    return phpTrim(s.replace(CLEAN, ''));
  }

  /**
   * "/path" up to 250 chars without spaces, "?" or "#"; anything else is rejected (null).
   * @param {string|null|undefined} page
   * @returns {string|null}
   */
  static validPage(page) {
    if (page === null || page === undefined || page === '') {
      return null;
    }
    // the pattern can't match more than 252 code units' worth of input: no need to scan more
    if (page.length > 1100) {
      return null;
    }
    return PAGE.test(page) ? page : null;
  }

  /**
   * @param {string} s
   * @returns {boolean}
   */
  static isArabic(s) {
    return ARABIC.test(s);
  }

  /**
   * Reply language for system messages: the message's script wins over the UI hint.
   * @param {string} message
   * @param {string|null} [hint]
   * @returns {'en'|'ar'}
   */
  static lang(message, hint = null) {
    if (Text.isArabic(message)) {
      return 'ar';
    }
    if (message === '' && (hint === 'en' || hint === 'ar')) {
      return hint;
    }
    return 'en';
  }

  /**
   * Removes the [[no-info]] marker; returns [clean text, whether it was there].
   * @param {string} reply
   * @returns {[string, boolean]}
   */
  static stripNoInfo(reply) {
    const found = reply.includes('[[no-info]]');
    return [phpTrim(reply.split('[[no-info]]').join('')), found];
  }

  /**
   * Removes the [[lead]] marker (the visitor wants to be contacted); returns [clean text, whether it was there].
   * @param {string} reply
   * @returns {[string, boolean]}
   */
  static stripLead(reply) {
    const found = reply.includes('[[lead]]');
    // preg_replace('/[ \t]*\[\[lead\]\][ \t]*/', '', $reply) without a regex: V8 would scan a long
    // run of spaces once per start position (quadratic); split and strip give the same result.
    const pieces = reply.split('[[lead]]');
    const last = pieces.length - 1;
    const blank = (/** @type {string} */ c) => c === ' ' || c === '\t';
    const out = pieces.map((p, i) => {
      let a = 0;
      let b = p.length;
      if (i > 0) {
        while (a < b && blank(p[a])) {
          a++;
        }
      }
      if (i < last) {
        while (b > a && blank(p[b - 1])) {
          b--;
        }
      }
      return p.slice(a, b);
    });
    return [phpTrim(out.join('')), found];
  }

  /**
   * Scheme + host (+ port) of a URL, lower-case, or null.
   * @param {string} url
   * @returns {string|null}
   */
  static origin(url) {
    const p = parseUrlAuthority(phpTrim(url));
    // PHP empty(): '' and '0' are empty
    if (p === null || !p.scheme || p.scheme === '0' || !p.host || p.host === '0') {
      return null;
    }
    const scheme = asciiLower(p.scheme);
    if (scheme !== 'http' && scheme !== 'https') {
      return null;
    }
    let origin = scheme + '://' + asciiLower(p.host);
    const port = p.port ?? null;
    // Browsers leave out the default port, so https://x.com:443 must equal https://x.com
    if (port !== null && !(scheme === 'https' && port === 443) && !(scheme === 'http' && port === 80)) {
      origin += ':' + port;
    }
    return origin;
  }
}

// @ts-check
/**
 * Port of Crawl\Url (packages/php-core/src/Crawl/Url.php): resolving relative links and
 * normalising to one form per page. Built on the parse_url() port (support/parse-url.js), not on
 * `new URL()`, which normalises paths, punycodes hosts and treats "\" differently.
 * Pinned by spec/fixtures/url.json.
 */

import { asciiLower, phpTrim, phpRtrim, phpExplode } from '../support/php.js';
import { parseUrl, urldecodeBinary } from '../support/parse-url.js';

/** Query parameters that only track visitors and never change the page. */
const TRACKING = ['gclid', 'fbclid', 'ref'];

// '#^([a-z][a-z0-9+.\-]*):#i' (no /u: ASCII case folding)
const SCHEME = /^([a-z][a-z0-9+.\-]*):/i;
// '/^[a-z0-9.\-\[\]:]+$/' (PCRE $ also before a final "\n")
const HOST = /^[a-z0-9.\-\[\]:]+\n?$/;

/** Port of Crawl\Url. */
export class Url {
  /**
   * Resolves `href` against `base` (RFC 3986). Null for anything that is not http(s): mailto:,
   * tel:, javascript:, data:, empty or broken values.
   * @param {string} base
   * @param {string} href
   * @returns {string|null}
   */
  static resolve(base, href) {
    href = phpTrim(href.replace(/[\r\n\t]/g, ''));
    if (href === '') {
      return null;
    }
    const m = SCHEME.exec(href);
    if (m) {
      const scheme = asciiLower(m[1]);
      return scheme === 'http' || scheme === 'https' ? href : null;
    }
    const b = parseUrl(base);
    if (b === null || b.scheme === undefined || b.host === undefined) {
      return null;
    }
    const scheme = asciiLower(b.scheme);
    const authority = b.host + (b.port !== undefined ? ':' + b.port : '');

    if (href.startsWith('//')) {
      return scheme + ':' + href;
    }
    const basePath = b.path ?? '/';
    const baseQuery = b.query !== undefined ? '?' + b.query : '';

    if (href[0] === '#') {
      return scheme + '://' + authority + basePath + baseQuery;
    }
    if (href[0] === '?') {
      return scheme + '://' + authority + basePath + href;
    }

    // Split off query and fragment so dot segments are only removed from the path
    let rest = '';
    let cut = 0;
    while (cut < href.length && href[cut] !== '?' && href[cut] !== '#') {
      cut++;
    }
    if (cut < href.length) {
      rest = href.slice(cut);
      href = href.slice(0, cut);
    }
    /** @type {string} */
    let path;
    if (href.startsWith('/')) {
      path = href;
    } else {
      // substr($basePath, 0, (int) strrpos($basePath, '/') + 1): strrpos false → (int) 0, so 1 character
      const slash = basePath.lastIndexOf('/');
      const dir = basePath.slice(0, (slash === -1 ? 0 : slash) + 1);
      path = (dir === '' ? '/' : dir) + href;
    }
    return scheme + '://' + authority + Url.removeDots(path) + rest;
  }

  /**
   * One form per page: lower-case scheme and host, no fragment, no default port, no user info,
   * query dropped (or, with `keepQuery`, only tracking parameters dropped), spaces percent-encoded.
   * The trailing slash is kept as given. Null if not http(s).
   * @param {string} url
   * @param {boolean} [keepQuery]
   * @returns {string|null}
   */
  static normalize(url, keepQuery = false) {
    url = phpTrim(url);
    const p = parseUrl(url);
    if (p === null || p.scheme === undefined || p.host === undefined) {
      return null;
    }
    const scheme = asciiLower(p.scheme);
    if (scheme !== 'http' && scheme !== 'https') {
      return null;
    }
    const host = asciiLower(phpRtrim(p.host, '.'));
    if (host === '' || !HOST.test(host)) {
      return null;
    }
    /** @type {number|null} */
    let port = p.port ?? null;
    if ((scheme === 'http' && port === 80) || (scheme === 'https' && port === 443)) {
      port = null;
    }
    let path = p.path ?? '';
    path = path === '' ? '/' : Url.removeDots(path);
    path = path.replaceAll(' ', '%20');

    let query = '';
    if (keepQuery && p.query !== undefined && p.query !== '') {
      /** @type {string[]} */
      const keep = [];
      for (const pair of p.query.split('&')) {
        if (pair === '') {
          continue;
        }
        // strtolower(urldecode(name)): bytes, ASCII case folding; only ASCII prefixes are compared
        const name = asciiLower(urldecodeBinary(phpExplode('=', pair, 2)[0]));
        if (name.startsWith('utm_') || TRACKING.includes(name)) {
          continue;
        }
        keep.push(pair.replaceAll(' ', '%20'));
      }
      query = keep.length > 0 ? '?' + keep.join('&') : '';
    }
    return scheme + '://' + host + (port !== null ? ':' + port : '') + path + query;
  }

  /**
   * strtolower(parse_url($url, PHP_URL_HOST)), '' when there is none.
   * @param {string} url
   * @returns {string}
   */
  static host(url) {
    const p = parseUrl(url);
    return asciiLower(p?.host ?? '');
  }

  /**
   * Path plus "?query" (if any), the part robots.txt rules and exclude patterns look at.
   * @param {string} url
   * @returns {string}
   */
  static pathAndQuery(url) {
    const p = parseUrl(url);
    if (p === null) {
      return '/';
    }
    const path = (p.path ?? '') === '' ? '/' : /** @type {string} */ (p.path);
    return path + (p.query !== undefined && p.query !== '' ? '?' + p.query : '');
  }

  /**
   * The www / non-www twin of a host.
   * @param {string} host
   * @returns {string}
   */
  static twin(host) {
    return host.startsWith('www.') ? host.slice(4) : 'www.' + host;
  }

  /**
   * Removes "." and ".." segments (Url::removeDots).
   * @param {string} path
   * @returns {string}
   */
  static removeDots(path) {
    if (!path.includes('.')) {
      return path;
    }
    /** @type {string[]} */
    const out = [];
    const segments = path.split('/');
    const last = segments.length - 1;
    segments.forEach((seg, i) => {
      if (seg === '.') {
        if (i === last) {
          out.push('');
        }
        return;
      }
      if (seg === '..') {
        if (out.length > 1) {
          out.pop();
        }
        if (i === last) {
          out.push('');
        }
        return;
      }
      out.push(seg);
    });
    const result = out.join('/');
    return result.startsWith('/') ? result : '/' + result;
  }
}

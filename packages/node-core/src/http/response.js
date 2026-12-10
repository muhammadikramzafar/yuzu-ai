// @ts-check
/**
 * An outgoing response (port of Http\Response, spec/v0.3.md 6.2) and its conversion to a Web
 * Response. Immutable like PHP's readonly class: with*() return new instances.
 */

import { asciiLower } from '../support/php.js';
import { utf8DecodeStrict } from '../support/bytes.js';
import { phpJsonDecode } from '../support/json.js';

/**
 * PHP array_merge() of string-keyed header arrays: a later name equal byte for byte replaces the
 * value in place; a name differing only in case is a new entry.
 * @param {Readonly<Record<string, string>>} a
 * @param {Readonly<Record<string, string>>} b
 * @returns {Record<string, string>}
 */
function mergeHeaders(a, b) {
  // fromEntries defines own properties, so a "__proto__" name stays a plain key
  return Object.fromEntries([...Object.entries(a), ...Object.entries(b)]);
}

export class YuzuResponse {
  /**
   * @param {number} status
   * @param {Readonly<Record<string, string>>} [headers] names keep the case given
   * @param {string|Uint8Array} [body]
   */
  constructor(status, headers = {}, body = '') {
    /** @type {number} */
    this.status = status;
    /** @type {Readonly<Record<string, string>>} */
    this.headers = Object.freeze(mergeHeaders({}, headers));
    /** @type {string|Uint8Array} */
    this.body = body;
    Object.freeze(this);
  }

  /**
   * A JSON response (`Content-Type: application/json; charset=utf-8`); the body is
   * JSON.stringify(data) (spec 3.4: clients parse it, PHP's escaping differences don't matter).
   * @param {number} status
   * @param {Record<string, unknown>|unknown[]} data
   * @returns {YuzuResponse}
   */
  static json(status, data) {
    return new YuzuResponse(status, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify(data));
  }

  /**
   * 204 with no headers and no body.
   * @returns {YuzuResponse}
   */
  static noContent() {
    return new YuzuResponse(204);
  }

  /**
   * A copy with one header added or replaced (exact-name match, as array_merge).
   * @param {string} name
   * @param {string} value
   * @returns {YuzuResponse}
   */
  withHeader(name, value) {
    return new YuzuResponse(this.status, mergeHeaders(this.headers, Object.fromEntries([[name, value]])), this.body);
  }

  /**
   * A copy with headers added or replaced (exact-name match, as array_merge).
   * @param {Readonly<Record<string, string>>} headers
   * @returns {YuzuResponse}
   */
  withHeaders(headers) {
    return new YuzuResponse(this.status, mergeHeaders(this.headers, headers), this.body);
  }

  /**
   * The body decoded as JSON when it is an object or array (a list comes back as an array),
   * else null. A Uint8Array body must be valid UTF-8.
   * @returns {Record<string, unknown>|unknown[]|null}
   */
  data() {
    const text = typeof this.body === 'string' ? this.body : utf8DecodeStrict(this.body);
    if (text === null) {
      return null;
    }
    const d = phpJsonDecode(text);
    return d !== null && typeof d === 'object' ? /** @type {Record<string, unknown>|unknown[]} */ (d) : null;
  }
}

/**
 * Builds a Web Response. Each `Set-Cookie` entry (any case) is appended, never joined: PHP code
 * puts one cookie per Set-Cookie header value (AdminApi login/logout). Other names are set, so a
 * later entry differing only in case replaces an earlier one, as PHP's header() does.
 * With `head`, the same headers and an empty body; 204, 205 and 304 always have a null body.
 * @param {YuzuResponse} r
 * @param {{ head?: boolean }} [opts]
 * @returns {Response}
 */
export function toWebResponse(r, opts = {}) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(r.headers)) {
    if (asciiLower(name) === 'set-cookie') {
      headers.append(name, value);
    } else {
      headers.set(name, value);
    }
  }
  const nullBody = opts.head === true || r.status === 204 || r.status === 304 || r.status === 205;
  /** @type {BodyInit|null} */
  let body = null;
  if (!nullBody) {
    body = typeof r.body === 'string' ? r.body : /** @type {Uint8Array<ArrayBuffer>} */ (r.body);
  }
  // without a Content-Type, a string body gets "text/plain;charset=UTF-8" from the Response
  // constructor (PHP would send its default_mimetype, text/html): every Yuzu body sets its own type
  return new Response(body, { status: r.status, headers });
}

// @ts-check
/**
 * Outgoing HTTP (port of Http\Transport and Http\PinnableTransport, spec/v0.3.md 5.2).
 *
 * One `send()` covers both PHP interfaces: per-request options (`pin`, `checkIp`, `maxBytes`)
 * are fields of the request. `get()` and `post()` take PHP's argument order and seconds, so
 * ported call sites read like the PHP ones:
 *
 *   PHP:  $this->transport->post($url, $headers, $body, $connectTimeout, $timeout)
 *   Node: await post(this.transport, url, headers, body, connectTimeout, timeout)
 *
 * Implementations: NodeTransport and FetchTransport (N7), fakeTransport() (tests, runtime.js).
 */

/**
 * @typedef {object} OutRequest
 * @property {'GET'|'POST'} method
 * @property {string} url
 * @property {Record<string, string>} headers
 * @property {string|null} body
 * @property {number} connectTimeoutMs
 * @property {number} timeoutMs                total, like CURLOPT_TIMEOUT
 * @property {number} [maxBytes]               GET: cut the decoded body here (default 2,000,000)
 * @property {string[]} [pin]                  "host:port:addr[,addr]" (CURLOPT_RESOLVE syntax; IPv6 in brackets)
 * @property {(ip: string) => boolean} [checkIp] the connected address must pass, checked before sending
 */

/**
 * @typedef {object} OutResponse
 * @property {number} status                   0 = no response (see error / timedOut)
 * @property {Record<string, string>} headers  lower-case names; repeated headers joined with ", "
 * @property {string} body                     UTF-8 decoded
 * @property {string|null} error
 * @property {boolean} timedOut
 */

/**
 * @typedef {object} Transport
 * @property {(req: OutRequest) => Promise<OutResponse>} send
 */

/**
 * Per-request options of PinnableTransport::send() ('pin', 'check_ip', 'max_bytes' in PHP).
 * @typedef {object} SendOptions
 * @property {string[]} [pin]
 * @property {(ip: string) => boolean} [checkIp]
 * @property {number} [maxBytes]
 */

/** Default GET body cap (PHP: 2_000_000). */
export const DEFAULT_MAX_BYTES = 2_000_000;

/**
 * A failed exchange: status 0 with an error (as CurlTransport returns).
 * @param {string} error
 * @param {boolean} [timedOut]
 * @returns {OutResponse}
 */
export function noResponse(error, timedOut = false) {
  return { status: 0, headers: {}, body: '', error, timedOut };
}

/**
 * PinnableTransport::send() with PHP's arguments (timeouts in seconds).
 * @param {Transport} transport
 * @param {'GET'|'POST'} method
 * @param {string} url
 * @param {Record<string, string>} headers
 * @param {string|null} body
 * @param {number} connectTimeout seconds
 * @param {number} timeout seconds
 * @param {SendOptions} [options]
 * @returns {Promise<OutResponse>}
 */
export function send(transport, method, url, headers, body, connectTimeout, timeout, options = {}) {
  /** @type {OutRequest} */
  const req = {
    method,
    url,
    headers,
    body,
    connectTimeoutMs: Math.max(0, connectTimeout) * 1000,
    timeoutMs: Math.max(0, timeout) * 1000,
  };
  if (options.maxBytes !== undefined) {
    req.maxBytes = options.maxBytes;
  } else if (method === 'GET') {
    req.maxBytes = DEFAULT_MAX_BYTES;
  }
  if (options.pin !== undefined) {
    req.pin = options.pin;
  }
  if (options.checkIp !== undefined) {
    req.checkIp = options.checkIp;
  }
  return transport.send(req);
}

/**
 * Transport::post() (timeouts in seconds).
 * @param {Transport} transport
 * @param {string} url
 * @param {Record<string, string>} headers
 * @param {string} body
 * @param {number} connectTimeout seconds
 * @param {number} timeout seconds
 * @param {SendOptions} [options] pin / checkIp (PinnableTransport)
 * @returns {Promise<OutResponse>}
 */
export function post(transport, url, headers, body, connectTimeout, timeout, options = {}) {
  return send(transport, 'POST', url, headers, body, connectTimeout, timeout, options);
}

/**
 * Transport::get() without following redirects; the body is cut at maxBytes (timeouts in seconds).
 * @param {Transport} transport
 * @param {string} url
 * @param {Record<string, string>} headers
 * @param {number} connectTimeout seconds
 * @param {number} timeout seconds
 * @param {number} [maxBytes]
 * @param {SendOptions} [options] pin / checkIp (PinnableTransport)
 * @returns {Promise<OutResponse>}
 */
export function get(transport, url, headers, connectTimeout, timeout, maxBytes = DEFAULT_MAX_BYTES, options = {}) {
  return send(transport, 'GET', url, headers, null, connectTimeout, timeout, { ...options, maxBytes });
}

/** Alias of post() under the module map's name (spec/v0.3.md 4). */
export const postVia = post;
/** Alias of get() under the module map's name (spec/v0.3.md 4). */
export const getVia = get;

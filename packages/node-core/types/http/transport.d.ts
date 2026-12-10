/**
 * A failed exchange: status 0 with an error (as CurlTransport returns).
 * @param {string} error
 * @param {boolean} [timedOut]
 * @returns {OutResponse}
 */
export function noResponse(error: string, timedOut?: boolean): OutResponse;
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
export function send(transport: Transport, method: "GET" | "POST", url: string, headers: Record<string, string>, body: string | null, connectTimeout: number, timeout: number, options?: SendOptions): Promise<OutResponse>;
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
export function post(transport: Transport, url: string, headers: Record<string, string>, body: string, connectTimeout: number, timeout: number, options?: SendOptions): Promise<OutResponse>;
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
export function get(transport: Transport, url: string, headers: Record<string, string>, connectTimeout: number, timeout: number, maxBytes?: number, options?: SendOptions): Promise<OutResponse>;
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
export const DEFAULT_MAX_BYTES: 2000000;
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
export function postVia(transport: Transport, url: string, headers: Record<string, string>, body: string, connectTimeout: number, timeout: number, options?: SendOptions): Promise<OutResponse>;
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
export function getVia(transport: Transport, url: string, headers: Record<string, string>, connectTimeout: number, timeout: number, maxBytes?: number, options?: SendOptions): Promise<OutResponse>;
export type OutRequest = {
    method: "GET" | "POST";
    url: string;
    headers: Record<string, string>;
    body: string | null;
    connectTimeoutMs: number;
    /**
     * total, like CURLOPT_TIMEOUT
     */
    timeoutMs: number;
    /**
     * GET: cut the decoded body here (default 2,000,000)
     */
    maxBytes?: number | undefined;
    /**
     * "host:port:addr[,addr]" (CURLOPT_RESOLVE syntax; IPv6 in brackets)
     */
    pin?: string[] | undefined;
    /**
     * the connected address must pass, checked before sending
     */
    checkIp?: ((ip: string) => boolean) | undefined;
};
export type OutResponse = {
    /**
     * 0 = no response (see error / timedOut)
     */
    status: number;
    /**
     * lower-case names; repeated headers joined with ", "
     */
    headers: Record<string, string>;
    /**
     * UTF-8 decoded
     */
    body: string;
    error: string | null;
    timedOut: boolean;
};
export type Transport = {
    send: (req: OutRequest) => Promise<OutResponse>;
};
/**
 * Per-request options of PinnableTransport::send() ('pin', 'check_ip', 'max_bytes' in PHP).
 */
export type SendOptions = {
    pin?: string[] | undefined;
    checkIp?: ((ip: string) => boolean) | undefined;
    maxBytes?: number | undefined;
};

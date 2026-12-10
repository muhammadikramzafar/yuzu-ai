// @ts-check
/**
 * Outgoing HTTP over `fetch` (spec/v0.3.md 5.2), for Cloudflare Workers. Shared core: no Node API.
 *
 * - Refuses `pin` and `checkIp` with `{ status: 0, error: 'pinning not supported' }`: a Worker
 *   can't choose the address it connects to (5.4 explains why it is still safe: no private
 *   egress). Callers check `runtime.capabilities.pinning` and don't send them.
 * - `redirect: 'manual'`: a 3xx comes back with its `location` header.
 * - http and https only; certificates are verified by the platform; no proxy.
 * - Only the total timeout applies (`fetch` has no connect timeout; spec 23).
 * - The platform decodes gzip/deflate/brotli; `maxBytes` caps the decoded body (GET default
 *   2,000,000, POST 8,000,000) and the stream is cancelled once it is reached.
 * - `bytes` (the decoded body) is set on GET responses, for the crawler.
 * - Headers: lower-case names; repeats come joined with ", " by `fetch` (X-Robots-Tag too, where
 *   the PHP and Node transports join it with "\n"; spec 23 candidate).
 */

import { DEFAULT_MAX_BYTES, noResponse } from '../../http/transport.js';

/** @typedef {import('../../http/transport.js').OutRequest} OutRequest */
/** @typedef {import('../../http/transport.js').OutResponse} OutResponse */
/** @typedef {OutResponse & { bytes?: Uint8Array }} FetchOutResponse */

/** POST responses are capped here unless the request sets maxBytes. */
export const POST_MAX_BYTES = 8_000_000;

export const PINNING_NOT_SUPPORTED = 'pinning not supported';

/**
 * @typedef {object} FetchTransportOptions
 * @property {typeof fetch} [fetch] default globalThis.fetch
 */

/**
 * Reads at most `cap` bytes of a body, then cancels the stream.
 * @param {ReadableStream<Uint8Array>|null} body
 * @param {number} cap
 * @returns {Promise<Uint8Array>}
 */
export async function readBodyCapped(body, cap) {
  if (body === null) {
    return new Uint8Array(0);
  }
  const reader = body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      if (size >= cap) {
        await reader.cancel().catch(() => {});
        break;
      }
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const take = Math.min(value.length, cap - size);
      chunks.push(take === value.length ? value : value.subarray(0, take));
      size += take;
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export class FetchTransport {
  /** @type {typeof fetch} */
  #fetch;

  /**
   * @param {FetchTransportOptions} [opts]
   */
  constructor(opts = {}) {
    this.#fetch = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  /**
   * @param {OutRequest} req
   * @returns {Promise<FetchOutResponse>}
   */
  async send(req) {
    if (req.pin !== undefined || req.checkIp !== undefined) {
      return noResponse(PINNING_NOT_SUPPORTED);
    }
    /** @type {URL} */
    let url;
    try {
      url = new URL(req.url);
    } catch {
      return noResponse('cURL error 3');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return noResponse('cURL error 1');
    }
    const isGet = req.method === 'GET';
    const cap = Math.max(0, Math.floor(req.maxBytes ?? (isGet ? DEFAULT_MAX_BYTES : POST_MAX_BYTES)));
    const totalMs = req.timeoutMs > 0 ? req.timeoutMs : 1000;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, totalMs);

    /** @type {Record<string, string>} */
    const headers = {};
    for (const [name, value] of Object.entries(req.headers ?? {})) {
      const lower = name.toLowerCase();
      if (lower === 'content-length' || lower === 'transfer-encoding' || lower === 'connection' || lower === 'host') {
        continue;
      }
      headers[name] = String(value);
    }
    try {
      const res = await this.#fetch(url.href, {
        method: req.method,
        headers,
        body: isGet ? undefined : (req.body ?? ''),
        redirect: 'manual',
        signal: controller.signal,
      });
      /** @type {Record<string, string>} */
      const outHeaders = Object.create(null);
      for (const [name, value] of res.headers) {
        outHeaders[name.toLowerCase()] = value;
      }
      const bytes = await readBodyCapped(res.body, cap);
      /** @type {FetchOutResponse} */
      const out = {
        status: res.status,
        headers: outHeaders,
        body: new TextDecoder('utf-8').decode(bytes),
        error: null,
        timedOut: false,
      };
      if (isGet) {
        out.bytes = bytes;
      }
      return out;
    } catch (e) {
      if (timedOut) {
        return noResponse('cURL error 28', true);
      }
      return noResponse('fetch failed (' + (e instanceof Error ? e.name : typeof e) + ')');
    } finally {
      clearTimeout(timer);
    }
  }
}

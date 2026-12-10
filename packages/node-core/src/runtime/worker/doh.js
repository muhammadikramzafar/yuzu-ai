// @ts-check
/**
 * runtime.resolve for Workers (spec/v0.3.md 5.1, 5.4): DNS over HTTPS with Cloudflare's JSON API
 * (`https://cloudflare-dns.com/dns-query?name=…&type=A` and `AAAA`, `accept: application/dns-json`,
 * 3 s timeout). Shared core: only `fetch`.
 *
 * Same answers as the Node resolver for what the guards need: A then AAAA addresses, duplicates
 * removed; an IPv4 literal resolves to itself, an IPv6 literal to nothing; `localhost` is never
 * sent anywhere (127.0.0.1); [] on any failure (fail closed: callers refuse what doesn't resolve).
 * CNAME chains are followed by the DoH server; only A (1) and AAAA (28) records are kept.
 */

import { inetNtop, inetPton } from '../../support/inet.js';
import { readBodyCapped } from './transport.js';

export const DOH_ENDPOINT = 'https://cloudflare-dns.com/dns-query';

/**
 * @typedef {object} DohOptions
 * @property {typeof fetch} [fetch] default globalThis.fetch
 * @property {string} [endpoint] default DOH_ENDPOINT
 * @property {number} [timeoutMs] per query (default 3000)
 */

/** @param {string} s */
function isIpv4Literal(s) {
  return /^[0-9.]+$/.test(s) && inetPton(s)?.length === 4;
}

/**
 * @param {DohOptions} [opts]
 * @returns {(host: string) => Promise<string[]>}
 */
export function dohResolver(opts = {}) {
  const doFetch = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const endpoint = opts.endpoint ?? DOH_ENDPOINT;
  const timeoutMs = opts.timeoutMs ?? 3000;

  /**
   * @param {string} name
   * @param {'A'|'AAAA'} type
   * @returns {Promise<string[]>}
   */
  async function query(name, type) {
    const want = type === 'A' ? 1 : 28;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(`${endpoint}?name=${encodeURIComponent(name)}&type=${type}`, {
        headers: { accept: 'application/dns-json' },
        redirect: 'manual',
        signal: controller.signal,
      });
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => {});
        return [];
      }
      const text = new TextDecoder().decode(await readBodyCapped(res.body, 65536));
      const data = JSON.parse(text);
      if (data === null || typeof data !== 'object' || data.Status !== 0 || !Array.isArray(data.Answer)) {
        return [];
      }
      /** @type {string[]} */
      const out = [];
      for (const rr of data.Answer) {
        if (rr === null || typeof rr !== 'object' || rr.type !== want || typeof rr.data !== 'string') {
          continue;
        }
        const packed = inetPton(rr.data.trim());
        if (packed !== null && packed.length === (want === 1 ? 4 : 16)) {
          out.push(/** @type {string} */ (inetNtop(packed)));
        }
      }
      return out;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  return async function resolve(host) {
    if (typeof host !== 'string') {
      return [];
    }
    const name = host.trim().toLowerCase().replace(/\.$/, '');
    if (name === '' || name.length > 253 || /[\s/?#@\\]/.test(name)) {
      return [];
    }
    if (isIpv4Literal(name)) {
      return [name];
    }
    if (name.includes(':') || name.startsWith('[')) {
      return [];
    }
    if (name === 'localhost' || name.endsWith('.localhost')) {
      return ['127.0.0.1'];
    }
    const [a, aaaa] = await Promise.all([query(name, 'A'), query(name, 'AAAA')]);
    return [...new Set([...a, ...aaaa])];
  };
}

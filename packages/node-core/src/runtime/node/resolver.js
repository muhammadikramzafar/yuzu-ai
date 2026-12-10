// @ts-check
/**
 * runtime.resolve for Node (spec/v0.3.md 5.1): the addresses a host name has, as the PHP core's
 * `gethostbynamel($host)` + `dns_get_record($host, DNS_AAAA)` find them.
 *
 * - IPv4: the system resolver (`dns.lookup`, family 4), which reads /etc/hosts like
 *   gethostbynamel().
 * - IPv6: a DNS AAAA query (`resolve6`), which skips /etc/hosts like dns_get_record().
 * - `localhost` (and names under `.localhost`) is never looked up: 127.0.0.1, as the hosts file
 *   gives gethostbynamel(); no AAAA query leaves the machine for it.
 * - An IPv4 literal resolves to itself (gethostbynamel does); an IPv6 literal to nothing (both PHP
 *   calls fail on it). Callers handle literals before resolving.
 * - Duplicates are removed (array_unique); IPv4 addresses come first. [] when nothing resolves.
 */

import dns from 'node:dns/promises';
import net from 'node:net';

/**
 * @typedef {object} NodeResolverOptions
 * @property {number} [timeoutMs] per AAAA query attempt (default 3000)
 * @property {(host: string) => Promise<string[]>} [lookup4] IPv4 lookup (tests)
 * @property {(host: string) => Promise<string[]>} [resolve6] AAAA query (tests)
 */

/**
 * Builds a resolver.
 * @param {NodeResolverOptions} [opts]
 * @returns {(host: string) => Promise<string[]>}
 */
export function nodeResolver(opts = {}) {
  const resolver = new dns.Resolver({ timeout: opts.timeoutMs ?? 3000, tries: 2 });
  const lookup4 = opts.lookup4 ?? (async (/** @type {string} */ host) => {
    const list = await dns.lookup(host, { all: true, family: 4 });
    return list.map((a) => a.address);
  });
  const resolve6 = opts.resolve6 ?? ((/** @type {string} */ host) => resolver.resolve6(host));

  return async function resolve(host) {
    if (typeof host !== 'string') {
      return [];
    }
    const name = host.trim().toLowerCase().replace(/\.$/, '');
    if (name === '' || name.length > 253) {
      return [];
    }
    const kind = net.isIP(name);
    if (kind === 4) {
      return [name];
    }
    if (kind === 6 || name.startsWith('[')) {
      return [];
    }
    if (name === 'localhost' || name.endsWith('.localhost')) {
      return ['127.0.0.1'];
    }
    const [v4, v6] = await Promise.all([
      lookup4(name).catch(() => /** @type {string[]} */ ([])),
      resolve6(name).catch(() => /** @type {string[]} */ ([])),
    ]);
    return [...new Set([...v4, ...v6])];
  };
}

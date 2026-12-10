// @ts-check
/**
 * Which addresses outgoing requests (webhooks, the crawler) may connect to. Port of
 * packages/php-core/src/Support/IpGuard.php; pinned by spec/fixtures/ip.json.
 *
 * IpGuard.isPrivate(ip) is true for anything that is not a plain public unicast address:
 * loopback, private, link-local, CGNAT, multicast, reserved and documentation ranges, and the
 * IPv6 forms that carry or tunnel an IPv4 address (IPv4-compatible ::a.b.c.d, SIIT
 * ::ffff:0:a.b.c.d, NAT64, 6to4 2002::/16, Teredo 2001::/32). An IPv4-mapped address
 * (::ffff:a.b.c.d) is judged by the IPv4 address inside it.
 * Unparseable input counts as private.
 */

import { inetPton, inetNtop } from './inet.js';
import { phpTrim } from './php.js';

const BLOCKED4 = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
  '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
];

const BLOCKED6 = [
  // IPv4-mapped ::ffff:a.b.c.d is decided by the IPv4 inside it
  '::/96', // unspecified, loopback and IPv4-compatible (deprecated, never routed)
  '::ffff:0:0:0/96', // SIIT (IPv4-translated)
  '64:ff9b::/96', // NAT64
  '64:ff9b:1::/48', // local-use NAT64
  '100::/64', // discard
  '2001::/23', // IETF protocol assignments, Teredo 2001::/32 included
  '2001:db8::/32', // documentation
  '2002::/16', // 6to4
  'fc00::/7', // unique local
  'fe80::/10', // link-local
  'fec0::/10', // site-local (deprecated)
  'ff00::/8', // multicast
];

/**
 * @typedef {{ net: Uint8Array, bits: number }} Cidr
 */

/**
 * @param {string[]} list
 * @returns {Cidr[]}
 */
function parseCidrs(list) {
  return list.map((cidr) => {
    const [net, bits] = cidr.split('/');
    const packed = inetPton(net);
    if (packed === null) {
      throw new Error(`bad CIDR ${cidr}`);
    }
    return { net: packed, bits: Number(bits) };
  });
}

const CIDRS4 = parseCidrs(BLOCKED4);
const CIDRS6 = parseCidrs(BLOCKED6);

/**
 * @param {Uint8Array} packed
 * @param {Cidr} cidr
 * @returns {boolean}
 */
function inCidr(packed, cidr) {
  const { net, bits } = cidr;
  if (net.length !== packed.length) {
    return false;
  }
  const bytes = Math.floor(bits / 8);
  for (let i = 0; i < bytes; i++) {
    if (packed[i] !== net[i]) {
      return false;
    }
  }
  const rest = bits % 8;
  if (rest === 0) {
    return true;
  }
  const mask = (0xff << (8 - rest)) & 0xff;
  return (packed[bytes] & mask) === (net[bytes] & mask);
}

/**
 * The IPv4 address inside an IPv4-compatible, mapped or SIIT IPv6 address, else null.
 * @param {Uint8Array} packed 16 bytes
 * @returns {string|null}
 */
function embeddedIpv4(packed) {
  /** @param {number} n */
  const zeros = (n) => {
    for (let i = 0; i < n; i++) {
      if (packed[i] !== 0) {
        return false;
      }
    }
    return true;
  };
  if (zeros(12)
    || (zeros(10) && packed[10] === 0xff && packed[11] === 0xff)
    || (zeros(8) && packed[8] === 0xff && packed[9] === 0xff && packed[10] === 0 && packed[11] === 0)) {
    return inetNtop(packed.subarray(12)) ?? '';
  }
  return null;
}

/** Port of Yuzu\Support\IpGuard: static checks only, no state. */
export class IpGuard {
  /**
   * True for addresses an outgoing request must never reach (also for anything unparseable).
   * Spaces, tabs and square brackets around the address are ignored (PHP trim($ip, " \t[]")).
   * @param {string} ip
   * @returns {boolean}
   */
  static isPrivate(ip) {
    if (typeof ip !== 'string') {
      return true;
    }
    const packed = inetPton(phpTrim(ip, ' \t[]'));
    if (packed === null) {
      return true;
    }
    if (packed.length === 16) {
      const embedded = embeddedIpv4(packed);
      if (embedded !== null && IpGuard.isPrivate(embedded)) {
        return true;
      }
      return CIDRS6.some((cidr) => inCidr(packed, cidr));
    }
    return CIDRS4.some((cidr) => inCidr(packed, cidr));
  }

  /**
   * The opposite of isPrivate().
   * @param {string} ip
   * @returns {boolean}
   */
  static isPublic(ip) {
    return !IpGuard.isPrivate(ip);
  }
}

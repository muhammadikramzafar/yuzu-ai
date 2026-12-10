// @ts-check
/**
 * Port of Providers\EndpointGuard: checks and pins the base URL of the "custom" provider
 * (spec/v0.2.md 1.7), the same family of rules as webhooks and the crawler: https only, no
 * credentials, query or fragment, every resolved address public. With ai.custom.allow_private
 * (host config only) or dev mode, a server on the owner's own network is allowed (loopback,
 * private and unique-local addresses, and plain http to localhost), but link-local addresses
 * (169.254.0.0/16, fe80::/10: cloud metadata services) never are.
 *
 * Runtimes (spec/v0.3.md 5.4, 11):
 * - Node (capabilities.pinning): pin() returns `{ pin, checkIp }`; the transport connects only to
 *   the checked addresses and checks the connected address before sending.
 * - Worker (no pinning, no private egress): allow_private and dev are forced off; pin() returns
 *   `{}` after the same resolve-and-check (DNS-over-HTTPS through runtime.resolve). The Worker
 *   has no route to private, loopback or link-local addresses, so an unpinned request can only
 *   reach the public internet.
 * - A runtime with neither (`pinnable()` false): pin() throws, so the endpoint is never called,
 *   as PHP refuses a transport that can't pin.
 */

import { IpGuard } from '../support/ip-guard.js';
import { inetNtop, inetPton, phpValidateIp } from '../support/inet.js';
import { asciiLower, byteLength, phpArrayUnique, phpTrim } from '../support/php.js';

/** @typedef {import('../http/transport.js').SendOptions} SendOptions */

/**
 * host → addresses (A and AAAA); [] when unresolved. runtime.resolve fits.
 * @typedef {(host: string) => (string[]|Promise<string[]>)} Resolver
 */

/** @typedef {{ pinning: boolean, privateEgress: boolean }} GuardCapabilities */

/** Ranges a local server may use when private addresses are allowed. */
const LOCAL_RANGES = Object.freeze(['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '::1/128', 'fc00::/7']);

/** Never reachable, whatever the settings. */
const LINK_LOCAL = Object.freeze(['169.254.0.0/16', 'fe80::/10']);

/** '/[\s<>"\'\\\\\x00-\x1f\x7f]/' without /u: ASCII \s. */
const UNSAFE = /[ \t\n\x0B\f\r<>"'\\\x00-\x1f\x7f]/u;

export class EndpointGuard {
  static MAX_LENGTH = 300;

  /**
   * @param {boolean} allowPrivate ai.custom.allow_private (host config only)
   * @param {boolean} dev
   * @param {Resolver|null} [resolver] runtime.resolve; null = nothing resolves (every host name is refused)
   * @param {Partial<GuardCapabilities>} [capabilities] runtime.capabilities (default: Node's, both true)
   */
  constructor(allowPrivate, dev, resolver = null, capabilities = {}) {
    const caps = { pinning: true, privateEgress: true, ...capabilities };
    /** @private @readonly */
    this.caps = Object.freeze({ pinning: caps.pinning === true, privateEgress: caps.privateEgress === true });
    // Without pinning, a private address can't be guaranteed: local servers are refused (5.4)
    /** @private @readonly */
    this.allowPrivate = allowPrivate === true && this.caps.pinning;
    /** @private @readonly */
    this.dev = dev === true && this.caps.pinning;
    /** @private @readonly @type {Resolver} */
    this.resolver = resolver ?? (() => []);
  }

  /**
   * A guard for a runtime: its resolver and capabilities.
   * @param {{ resolve: Resolver, capabilities: GuardCapabilities }} runtime
   * @param {boolean} allowPrivate
   * @param {boolean} dev
   * @returns {EndpointGuard}
   */
  static forRuntime(runtime, allowPrivate, dev) {
    return new EndpointGuard(allowPrivate, dev, (host) => runtime.resolve(host), runtime.capabilities);
  }

  /**
   * True when a checked endpoint can be called safely on this runtime: the transport pins (Node)
   * or the runtime has no private egress (Worker). False: the endpoint is never called.
   * @returns {boolean}
   */
  pinnable() {
    return this.caps.pinning || !this.caps.privateEgress;
  }

  /**
   * The form a base URL is stored and used in: trimmed, path ending with "/". Returns the input
   * trimmed when it can't be parsed (check() then refuses it).
   * @param {string} baseUrl
   * @returns {string}
   */
  static normalise(baseUrl) {
    const url = phpTrim(baseUrl);
    const p = parseUrl(url);
    if (p === null || p.query !== undefined || p.fragment !== undefined || url.includes('?') || url.includes('#')) {
      return url;
    }
    const path = p.path ?? '';
    return path === '' || !path.endsWith('/') ? url + '/' : url;
  }

  /**
   * null when the base URL may be used, else 'not https', 'credentials in url', 'query or
   * fragment', 'unresolved' or 'blocked'.
   * @param {string} baseUrl
   * @returns {Promise<string|null>}
   */
  async check(baseUrl) {
    return (await this.vet(baseUrl)).problem;
  }

  /**
   * Resolves once and returns the transport options, so the request connects only to the
   * addresses checked here (no second DNS lookup). `{}` on a runtime without pinning (Worker).
   * @param {string} baseUrl
   * @returns {Promise<SendOptions>}
   * @throws {Error} when check() fails or this runtime can't call the endpoint safely
   */
  async pin(baseUrl) {
    if (!this.pinnable()) {
      throw new Error('Yuzu: custom endpoint not allowed (transport cannot pin)');
    }
    const v = await this.vet(baseUrl);
    if (v.problem !== null) {
      throw new Error('Yuzu: custom endpoint not allowed (' + v.problem + ')');
    }
    if (!this.caps.pinning) {
      return {};
    }
    const packed = v.addresses.map((a) => inetPton(phpTrim(a, '[]')));
    /** @type {SendOptions} */
    const options = {
      checkIp: (ip) => {
        const got = inetPton(phpTrim(String(ip), ' []'));
        if (got === null) {
          return false;
        }
        for (const a of packed) {
          if (a !== null && sameBytes(a, got)) {
            return this.ipAllowed(String(ip));
          }
        }
        return false;
      },
    };
    if (v.pin !== null) {
      options.pin = [v.pin];
    }
    return options;
  }

  /**
   * True when a request may connect to this address under the current settings.
   * @param {string} address
   * @returns {boolean}
   */
  ipAllowed(address) {
    const ip = phpTrim(address, ' \t[]');
    const packed = inetPton(ip);
    if (packed === null) {
      return false;
    }
    const v4 = embeddedIpv4(packed);
    const v4Packed = v4 !== null ? inetPton(v4) : null;
    for (const cidr of LINK_LOCAL) {
      if (inCidr(packed, cidr) || (v4Packed !== null && inCidr(v4Packed, cidr))) {
        return false;
      }
    }
    if (IpGuard.isPublic(ip)) {
      return true;
    }
    if (!this.localAllowed()) {
      return false;
    }
    const check = v4Packed ?? packed;
    for (const cidr of LOCAL_RANGES) {
      if (inCidr(check, cidr)) {
        return true;
      }
    }
    return false;
  }

  /** @private */
  localAllowed() {
    return this.allowPrivate || this.dev;
  }

  /**
   * @private
   * @param {string} baseUrl
   * @returns {Promise<{ problem: string|null, pin: string|null, addresses: string[] }>}
   */
  async vet(baseUrl) {
    const fail = (/** @type {string} */ problem) => ({ problem, pin: null, addresses: [] });
    const url = EndpointGuard.normalise(baseUrl);
    if (url === '' || byteLength(url) > EndpointGuard.MAX_LENGTH || UNSAFE.test(url)) {
      return fail('not https');
    }
    const p = parseUrl(url);
    if (p === null || p.host === undefined || p.host === '' || p.scheme === undefined) {
      return fail('not https');
    }
    if (p.user !== undefined || p.pass !== undefined || url.replace(/^[A-Za-z]+:\/\//u, '').includes('@')) {
      return fail('credentials in url');
    }
    if (p.query !== undefined || p.fragment !== undefined || url.includes('?') || url.includes('#')) {
      return fail('query or fragment');
    }
    const scheme = asciiLower(p.scheme);
    const host = asciiLower(phpTrim(p.host, '[]'));
    const isLocalName = host === 'localhost' || host.endsWith('.localhost');
    const literal = phpValidateIp(host) !== null;

    if (scheme === 'http') {
      // Plain http only to this machine, and only when local servers are allowed
      const hostPacked = literal ? inetPton(host) : null;
      const loopbackLiteral = literal && (host === '::1' || (hostPacked !== null && inCidr(hostPacked, '127.0.0.0/8')));
      if (!this.localAllowed() || (!isLocalName && !loopbackLiteral) || (isLocalName && host !== 'localhost')) {
        return fail('not https');
      }
    } else if (scheme !== 'https') {
      return fail('not https');
    }

    /** @type {string[]} */
    let ips;
    if (isLocalName) {
      if (!this.localAllowed()) {
        return fail('blocked');
      }
      ips = ['127.0.0.1', '::1']; // never looked up: always this machine
    } else if (literal) {
      ips = [host];
    } else {
      /** @type {unknown} */
      let resolved;
      try {
        resolved = await this.resolver(host);
      } catch {
        resolved = [];
      }
      ips = Array.isArray(resolved) ? resolved.filter((ip) => typeof ip === 'string') : [];
    }
    if (ips.length === 0) {
      return fail('unresolved');
    }
    /** @type {string[]} */
    let addresses = [];
    for (const ip of ips) {
      if (!this.ipAllowed(ip)) {
        return fail('blocked');
      }
      addresses.push(ip.includes(':') ? '[' + ip + ']' : ip);
    }
    addresses = phpArrayUnique(addresses);
    const port = p.port ?? (scheme === 'http' ? 80 : 443);
    return {
      problem: null,
      pin: literal ? null : host + ':' + port + ':' + addresses.join(','),
      addresses,
    };
  }
}

/**
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 * @returns {boolean}
 */
function sameBytes(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * The IPv4 address inside an IPv4-mapped, -compatible or SIIT IPv6 address, else null.
 * @param {Uint8Array} packed
 * @returns {string|null}
 */
function embeddedIpv4(packed) {
  if (packed.length !== 16) {
    return null;
  }
  const zeros = (/** @type {number} */ from, /** @type {number} */ to) => {
    for (let i = from; i < to; i++) {
      if (packed[i] !== 0) {
        return false;
      }
    }
    return true;
  };
  const tail = packed.subarray(12);
  const tailIs = (/** @type {number} */ last) => tail[0] === 0 && tail[1] === 0 && tail[2] === 0 && tail[3] === last;
  const mapped = zeros(0, 10) && packed[10] === 0xff && packed[11] === 0xff;
  const siit = zeros(0, 8) && packed[8] === 0xff && packed[9] === 0xff && packed[10] === 0 && packed[11] === 0;
  const compatible = zeros(0, 12) && !tailIs(0) && !tailIs(1);
  if (mapped || siit || compatible) {
    return inetNtop(tail.slice());
  }
  return null;
}

/**
 * @param {Uint8Array} packed
 * @param {string} cidr
 * @returns {boolean}
 */
function inCidr(packed, cidr) {
  const [net, bitsText] = cidr.split('/');
  const netPacked = inetPton(net);
  if (netPacked === null || netPacked.length !== packed.length) {
    return false;
  }
  const bits = Number(bitsText);
  const bytes = Math.trunc(bits / 8);
  for (let i = 0; i < bytes; i++) {
    if (packed[i] !== netPacked[i]) {
      return false;
    }
  }
  const rest = bits % 8;
  if (rest === 0) {
    return true;
  }
  const mask = (0xff << (8 - rest)) & 0xff;
  return (packed[bytes] & mask) === (netPacked[bytes] & mask);
}

/**
 * @typedef {object} ParsedUrl
 * @property {string} [scheme]
 * @property {string} [user]
 * @property {string} [pass]
 * @property {string} [host]
 * @property {number} [port]
 * @property {string} [path]
 * @property {string} [query]
 * @property {string} [fragment]
 */

/**
 * PHP's parse_url() (ext/standard/url.c, php_url_parse_ex2), all components; null where PHP
 * returns false. A private copy: N3's support/parse-url.js is the shared port; this one can
 * switch to it once it lands (spec/v0.3-notes/N4.md).
 * @param {string} str
 * @returns {ParsedUrl|null}
 */
export function parseUrl(str) {
  /** @type {ParsedUrl} */
  const ret = {};
  const ue = str.length;
  let s = 0;
  let hasPort = false;
  const isDigit = (/** @type {number} */ i) => i < ue && str.charCodeAt(i) >= 48 && str.charCodeAt(i) <= 57;
  const isAlnum = (/** @type {number} */ i) => /^[A-Za-z0-9]$/u.test(str[i]);
  const ctrl = (/** @type {string} */ v) => v.replace(/[\x00-\x1f\x7f]/gu, '_');
  const cspn = (/** @type {number} */ from, /** @type {string} */ chars) => {
    let i = from;
    while (i < ue && !chars.includes(str[i])) {
      i++;
    }
    return i;
  };
  /**
   * C strtol(buf, &end, 10): [value, consumed anything].
   * @param {string} buf
   * @returns {[number, boolean]}
   */
  const strtol = (buf) => {
    const m = /^[ \t\n\v\f\r]*([+-]?)([0-9]+)/u.exec(buf);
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
          next = 'path';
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
          s = e + 1;
          next = 'path';
        }
      } else {
        ret.scheme = ctrl(str.slice(s, e));
        if (e + 2 < ue && str[e + 2] === '/') {
          s = e + 3;
          next = 'host';
          if (asciiLower(ret.scheme) === 'file' && e + 3 < ue && str[e + 3] === '/') {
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
        next = 'host';
      } else {
        return null;
      }
    } else if (p === pp && pp === ue) {
      return null;
    } else if (s + 1 < ue && str[s] === '/' && str[s + 1] === '/') {
      s += 2;
      next = 'host';
    } else {
      next = 'path';
    }
  }

  if (next === 'host') {
    e = cspn(s, '/?#');
    const at = e - 1 >= s ? str.lastIndexOf('@', e - 1) : -1;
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
    const colon = e - 1 >= s ? str.lastIndexOf(':', e - 1) : -1;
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
    if (e === ue) {
      return ret;
    }
    s = e;
  }

  // just_path
  let end = ue;
  const hash = str.indexOf('#', s);
  if (hash !== -1) {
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
